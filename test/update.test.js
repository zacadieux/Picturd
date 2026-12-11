const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-update-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = path.join(tmp, 'no-drives');
process.env.DOCKER_SOCKET = path.join(tmp, 'no-docker.sock');

// A stand-in for the release's latest.json.
let manifest = { version: '999.0.0', build: 42, notes: 'Shiny new things', date: '2026-12-11T00:00:00Z' };
const feed = http.createServer((req, res) => {
  if (req.url !== '/latest.json') { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(manifest));
});

let server, base, cookie = '', userCookie = '';
before(async () => {
  await new Promise((r) => feed.listen(0, '127.0.0.1', r));
  process.env.PICTURD_UPDATE_URL = `http://127.0.0.1:${feed.address().port}/latest.json`;
  const app = require('../src/server');
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); feed.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, body, as = cookie) {
  const r = await fetch(base + url, { method, headers: { cookie: as, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie');
  return { status: r.status, body: await r.json().catch(() => null), cookie: set ? set.split(';')[0] : null };
}

test('version comparison', () => {
  const { compareVersions: c } = require('../src/updater');
  assert.equal(c('0.15.0', '0.14.1'), 1);
  assert.equal(c('0.14.1', '0.14.1'), 0);
  assert.equal(c('0.14.10', '0.14.9'), 1);
  assert.equal(c('1.0', '0.99.99'), 1);
  assert.equal(c('0.15.0-beta', '0.15.0'), -1);
  assert.equal(c('v0.15.0', '0.15.0'), 0);
});

test('admins see a newer version and its notes; others cannot', async () => {
  const setup = await call('POST', '/api/auth/setup', { username: 'zac', password: 'password123' });
  assert.equal(setup.status, 200);
  cookie = setup.cookie;
  const healthz = await (await fetch(base + '/healthz')).json();
  assert.equal(healthz.version, require('../package.json').version);

  let u = (await call('GET', '/api/update')).body;
  assert.equal(u.current, require('../package.json').version);
  assert.equal(u.enabled, true);
  assert.equal(u.checked_at, null);

  u = (await call('POST', '/api/update/check')).body;
  assert.equal(u.available, true);
  assert.equal(u.latest.version, '999.0.0');
  assert.equal(u.latest.notes, 'Shiny new things');
  assert.equal(u.apply.method, null, 'no Docker socket and no webhook here');
  assert.equal(u.apply.reason, 'no-docker');

  // Without a way to apply it, "Update now" is refused with a hint.
  const apply = await call('POST', '/api/update/apply');
  assert.equal(apply.status, 409);
  assert.match(apply.body.error, /Portainer/);

  // An older or equal version is not an update; a broken manifest is an error, not a crash.
  manifest = { version: '0.0.1' };
  u = (await call('POST', '/api/update/check')).body;
  assert.equal(u.available, false);
  manifest = { nope: true };
  u = (await call('POST', '/api/update/check')).body;
  assert.match(u.error, /not valid/);

  await call('POST', '/api/users', { username: 'sam', password: 'password123', display_name: 'Sam' });
  const sam = await call('POST', '/api/auth/login', { username: 'sam', password: 'password123' }, '');
  userCookie = sam.cookie;
  assert.equal((await call('GET', '/api/update', undefined, userCookie)).status, 403);
  assert.equal((await call('POST', '/api/update/apply', undefined, userCookie)).status, 403);
});

test('the helper keeps the stack settings but takes the new image defaults', () => {
  const { buildConfig } = require('../src/update-helper');
  const id = 'abcdef123456' + '0'.repeat(52);
  const oldImage = { Id: 'sha256:old', Config: { Env: ['PATH=/usr/bin', 'NODE_VERSION=22.1.0', 'DATA_DIR=/data'], Cmd: ['node', 'src/server.js'], WorkingDir: '/app', Labels: { 'org.opencontainers.image.revision': 'aaa' }, ExposedPorts: { '3000/tcp': {} } } };
  const old = {
    Id: id, Name: '/picturd', Image: 'sha256:old',
    Config: {
      Hostname: 'abcdef123456', Image: 'ghcr.io/zacadieux/picturd:latest',
      Env: ['PATH=/usr/bin', 'NODE_VERSION=22.1.0', 'DATA_DIR=/data', 'TZ=America/Toronto'],
      Cmd: ['node', 'src/server.js'], WorkingDir: '/app', ExposedPorts: { '3000/tcp': {} },
      Labels: { 'org.opencontainers.image.revision': 'aaa', 'com.docker.compose.project': 'picturd' },
    },
    HostConfig: { NetworkMode: 'picturd_default', RestartPolicy: { Name: 'unless-stopped' }, PortBindings: { '3000/tcp': [{ HostPort: '3000' }] }, Binds: ['/var/run/docker.sock:/var/run/docker.sock'] },
    NetworkSettings: { Networks: { picturd_default: { Aliases: ['picturd', 'abcdef123456'] }, proxy: { Aliases: ['photos'] } } },
  };
  const { body, extraNetworks } = buildConfig(old, oldImage);
  assert.equal(body.Hostname, undefined);
  assert.deepEqual(body.Env, ['TZ=America/Toronto']);
  assert.equal(body.Cmd, undefined);
  assert.equal(body.WorkingDir, undefined);
  assert.deepEqual(body.Labels, { 'com.docker.compose.project': 'picturd' });
  assert.deepEqual(body.ExposedPorts, { '3000/tcp': {} });
  assert.equal(body.HostConfig.RestartPolicy.Name, 'unless-stopped');
  assert.deepEqual(Object.keys(body.NetworkingConfig.EndpointsConfig), ['picturd_default']);
  assert.deepEqual(body.NetworkingConfig.EndpointsConfig.picturd_default.Aliases, ['picturd']);
  assert.deepEqual(extraNetworks.map(([n]) => n), ['proxy']);
});

test('image references', () => {
  const { parseRef } = require('../src/docker');
  assert.deepEqual(parseRef('ghcr.io/zacadieux/picturd:latest'), { repo: 'ghcr.io/zacadieux/picturd', tag: 'latest' });
  assert.deepEqual(parseRef('localhost:5000/picturd'), { repo: 'localhost:5000/picturd', tag: 'latest' });
  assert.equal(parseRef('ghcr.io/zacadieux/picturd@sha256:abc'), null);
  assert.equal(parseRef('sha256:abc'), null);
});
