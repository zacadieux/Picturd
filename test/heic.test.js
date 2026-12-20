// HEIC photos: decoded by libheif's heif-dec/heif-convert. Skipped where libheif's tools aren't
// installed (CI installs them; so does the Docker image).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-heic-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = path.join(tmp, 'drives');
const sharp = require('sharp');
const { heicSupported } = require('../src/heic');
const app = require('../src/server');

const canEncode = !spawnSync('heif-enc', ['--version'], { stdio: 'ignore' }).error;
const skip = !heicSupported() || !canEncode ? 'libheif tools (heif-enc, heif-dec) not installed' : false;

let base, cookie = '';
const server = app.listen(0);
before(() => new Promise((r) => server.once('listening', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
async function call(method, url, body) {
  const opts = { method, headers: { cookie } };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(base + url, opts);
  const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null; try { json = JSON.parse(buf); } catch {}
  return { status: r.status, body: json, buf };
}

test('HEIC uploads get a thumbnail, a preview and an edited copy', { skip }, async () => {
  await call('POST', '/api/auth/setup', { username: 'admin', password: 'password123' });
  // 600x300: left half red, right half blue.
  const jpg = path.join(tmp, 'src.jpg'), heic = path.join(tmp, 'IMG_0001.HEIC');
  const red = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#c00000' } }).png().toBuffer();
  await sharp({ create: { width: 600, height: 300, channels: 3, background: '#0000c0' } }).composite([{ input: red, left: 0, top: 0 }]).jpeg({ quality: 95 }).toFile(jpg);
  const enc = spawnSync('heif-enc', ['-q', '90', jpg, '-o', heic]);
  assert.equal(enc.status, 0, String(enc.stderr));

  const fd = new FormData();
  fd.append('files', new Blob([fs.readFileSync(heic)]), 'IMG_0001.HEIC');
  const up = await call('POST', '/api/photos', fd);
  const r = up.body.results[0];
  assert.equal(r.status, 'added', JSON.stringify(r));
  assert.equal(r.photo.mime, 'image/heic');
  assert.equal(r.photo.width, 600);
  assert.equal(r.photo.height, 300);

  const thumb = await call('GET', `/media/thumb/${r.photo.id}`);
  assert.equal(thumb.status, 200);
  const { data, info } = await sharp(thumb.buf).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 480);
  const px = (x) => { const i = (Math.floor(info.height / 2) * info.width + x) * info.channels; return [data[i], data[i + 1], data[i + 2]]; };
  assert.ok(px(20)[0] > 150 && px(20)[2] < 80, `left is red: ${px(20)}`);
  assert.ok(px(info.width - 20)[2] > 150 && px(info.width - 20)[0] < 80, `right is blue: ${px(info.width - 20)}`);
  assert.equal((await call('GET', `/media/preview/${r.photo.id}`)).status, 200);
  // The original stays the HEIC file.
  assert.deepEqual((await call('GET', `/media/original/${r.photo.id}`)).buf, fs.readFileSync(heic));

  // Editing renders from the HEIC original.
  const ed = await call('POST', `/api/photos/${r.photo.id}/edit`, { edits: { rotate: 90 } });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal(ed.body.photo.width, 300);
  assert.equal(ed.body.photo.height, 600);
});

test('a phone backup keeps a HEIC file on the drive even when it cannot be decoded', { skip }, async () => {
  const me = (await call('GET', '/api/me')).body;
  fs.mkdirSync(path.join(tmp, 'drives', 'phone'), { recursive: true });
  const d = (await call('POST', '/api/drives', { name: 'Phone', path: path.join(tmp, 'drives', 'phone'), user_ids: [me.id], scan_interval_min: 0, allow_uploads: true })).body;
  const fd = new FormData();
  fd.append('driveId', String(d.id)); fd.append('backup', '1');
  fd.append('files', new Blob([Buffer.from('not really heic')]), 'IMG_0002.HEIC');
  const r = (await call('POST', '/api/photos', fd)).body.results[0];
  assert.equal(r.status, 'saved', JSON.stringify(r));
  const month = new Date().toISOString().slice(0, 7);
  assert.ok(fs.existsSync(path.join(tmp, 'drives', 'phone', 'Picturd uploads', 'admin', month, 'IMG_0002.HEIC')));
});
