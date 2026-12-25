// Proxy trust, database backups and the library check.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-maint-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = path.join(tmp, 'drives');
delete process.env.TRUST_PROXY;
const sharp = require('sharp');
const Database = require('better-sqlite3');
const app = require('../src/server');
const { DIRS } = require('../src/db');
const { derivativePath } = require('../src/ingest');

let base;
const server = app.listen(0);
before(() => new Promise((r) => server.once('listening', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const opts = { method, headers: { cookie, ...headers } };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    const r = await fetch(base + url, opts);
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(buf); } catch {}
    return { status: r.status, body: json, buf, headers: r.headers };
  };
  return { call, get: async (u) => (await call('GET', u)).body, post: async (u, b) => (await call('POST', u, b)).body };
}
const admin = client();
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)); } };

test('setup', async () => {
  assert.equal((await admin.call('POST', '/api/auth/setup', { username: 'admin', password: 'password123' })).status, 200);
});

test('behind a local proxy, each client has its own sign-in limit, and HTTPS cookies are Secure', async () => {
  const login = (ip, password) => fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ username: 'admin', password }) });
  for (let i = 0; i < 10; i++) assert.equal((await login('203.0.113.7', 'wrong-password')).status, 401);
  assert.equal((await login('203.0.113.7', 'wrong-password')).status, 429, 'the guesser is locked out');
  assert.equal((await login('198.51.100.2', 'password123')).status, 200, 'someone else can still sign in');

  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.3', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ username: 'admin', password: 'password123' }) });
  assert.match(r.headers.get('set-cookie'), /;\s*Secure/i);
  const srv = await admin.get('/api/server');
  assert.equal(srv.proxy.untrusted, null);
  assert.ok(srv.proxy.trusted_at);
});

test('database backups: a consistent copy, listed, downloadable by admins only', async () => {
  const before = await admin.get('/api/backups');
  assert.equal(before.enabled, true);
  assert.equal(before.files.length, 0);
  const st = await admin.post('/api/backups');
  assert.equal(st.files.length, 1);
  assert.match(st.files[0].name, /^picturd-\d{4}-\d{2}-\d{2}\.db$/);
  assert.ok(st.last.size > 0 && !st.last.error);
  // The copy is a working database with the account in it.
  const copy = new Database(path.join(st.dir, st.files[0].name), { readonly: true });
  assert.equal(copy.prepare('SELECT username FROM users').get().username, 'admin');
  copy.close();
  // Running again the same day replaces today's copy.
  assert.equal((await admin.post('/api/backups')).files.length, 1);
  const dl = await admin.call('GET', `/api/backups/${st.files[0].name}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.buf.subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal((await admin.call('GET', '/api/backups/..%2Fpicturd.db')).status, 404);
  const anon = await fetch(`${base}/api/backups/${st.files[0].name}`);
  assert.equal(anon.status, 401);
});

test('backups keep only the newest copies', async () => {
  const { dir } = await admin.get('/api/backups');
  for (let d = 1; d <= 9; d++) fs.writeFileSync(path.join(dir, `picturd-2020-01-0${d}.db`), 'old');
  const st = await admin.post('/api/backups');
  assert.equal(st.files.length, 7);
  assert.ok(!st.files.some((f) => f.name === 'picturd-2020-01-01.db'));
});

test('check library: rebuilds lost thumbnails and lists uploads whose original is gone', async () => {
  const fd = new FormData();
  for (const [name, color] of [['keep.jpg', '#c00000'], ['lost.jpg', '#00c000'], ['thumbless.jpg', '#0000c0']]) {
    fd.append('files', new Blob([await sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).jpeg().toBuffer()]), name);
  }
  const photos = Object.fromEntries((await admin.call('POST', '/api/photos', fd)).body.results.map((r) => [r.name, r.photo]));
  const row = (id) => new Database(path.join(DIRS.root, 'picturd.db'), { readonly: true }).prepare('SELECT stored_name FROM photos WHERE id = ?').get(id);
  fs.rmSync(path.join(DIRS.originals, row(photos['lost.jpg'].id).stored_name));
  const thumb = derivativePath('thumb', row(photos['thumbless.jpg'].id).stored_name);
  fs.rmSync(thumb);
  fs.rmSync(derivativePath('preview', row(photos['thumbless.jpg'].id).stored_name));

  await admin.post('/api/library-check');
  const done = await until(async () => { const s = await admin.get('/api/library-check'); return s.state === 'done' && s; });
  assert.equal(done.checked, 3);
  assert.equal(done.rebuilt, 1);
  assert.ok(fs.existsSync(thumb), 'thumbnail made again');
  assert.equal(done.missing_count, 1);
  assert.deepEqual(done.missing.map((m) => m.name), ['lost.jpg']);

  const t = await admin.post('/api/library-check/trash');
  assert.equal(t.count, 1);
  assert.equal(t.check.missing[0].in_trash, true);
  const trash = (await admin.get('/api/photos?trash=1')).photos.map((p) => p.original_name);
  assert.deepEqual(trash, ['lost.jpg']);
  assert.equal((await admin.post('/api/library-check/trash')).count, 0, 'nothing left to move');
});
