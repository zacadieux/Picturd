// Drives: folders indexed in place, visible only to the users given access.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-drives-'));
const ROOT = path.join(tmp, 'drives');
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = ROOT;
// These tests cover what happens to files Picturd can't show, so HEIC stays one of them (see heic.test.js).
process.env.HEIF_DECODER = 'off';
const sharp = require('sharp');
const app = require('../src/server');

let base;
const server = app.listen(0);
before(() => new Promise((r) => server.once('listening', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const opts = { method, headers: { cookie } };
    if (body instanceof FormData) opts.body = body;
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    const r = await fetch(base + url, opts);
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, body: await r.json().catch(() => null), res: r };
  };
  return { call, get: async (u) => (await call('GET', u)).body, post: async (u, b) => (await call('POST', u, b)).body };
}
const jpeg = (file, date, color = '#48a') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return sharp({ create: { width: 300, height: 200, channels: 3, background: color } }).jpeg()
    .withExif({ IFD2: { DateTimeOriginal: date } }).toFile(file);
};
async function waitForScan(admin, id) {
  for (let i = 0; i < 100; i++) {
    const d = (await admin.get('/api/drives')).drives.find((x) => x.id === id);
    if (!d.scan && d.last_scan_at) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('scan did not finish');
}

const admin = client(), sam = client(), kim = client();
let family, samId, kimId;

test('setup users and a drive folder', async () => {
  await admin.call('POST', '/api/auth/setup', { username: 'zac', password: 'password123' });
  samId = (await admin.post('/api/users', { username: 'sam', password: 'password123' })).id;
  kimId = (await admin.post('/api/users', { username: 'kim', password: 'password123' })).id;
  await sam.call('POST', '/api/auth/login', { username: 'sam', password: 'password123' });
  await kim.call('POST', '/api/auth/login', { username: 'kim', password: 'password123' });
  await jpeg(path.join(ROOT, 'family', '2019', 'beach.jpg'), '2019:08:01 10:00:00');
  await jpeg(path.join(ROOT, 'family', '2020', 'snow.jpg'), '2020:01:05 09:00:00', '#eee');
  await jpeg(path.join(ROOT, 'family', '.hidden', 'skip.jpg'), '2020:01:05 09:00:00');
  fs.writeFileSync(path.join(ROOT, 'family', 'notes.txt'), 'not media');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-y', path.join(ROOT, 'family', 'clip.mp4')]);
  fs.mkdirSync(path.join(ROOT, 'work'), { recursive: true });
});

test('only admins manage drives; paths must be inside the drives root', async () => {
  assert.equal((await sam.call('GET', '/api/drives')).status, 403);
  assert.equal((await sam.call('POST', '/api/drives', { path: path.join(ROOT, 'family') })).status, 403);
  assert.equal((await admin.call('POST', '/api/drives', { path: tmp })).status, 400, 'outside the root');
  assert.equal((await admin.call('POST', '/api/drives', { path: path.join(ROOT, 'family', '..', '..') })).status, 400, 'no escaping with ..');
  const folders = await admin.get(`/api/drives/folders?path=${encodeURIComponent(ROOT)}`);
  assert.deepEqual(folders.folders.map((f) => f.name), ['family', 'work']);
  assert.equal(folders.root, true); assert.equal(folders.parent, null, 'one root: no Up from it');
  const fam = await admin.get(`/api/drives/folders?path=${encodeURIComponent(path.join(ROOT, 'family'))}`);
  assert.deepEqual(fam.folders.map((f) => f.name), ['2019', '2020'], 'hidden folders are skipped');
  assert.equal(fam.media, 1, 'clip.mp4 sits directly in the folder; notes.txt is not media');
  assert.equal(fam.parent, ROOT);
});

test('adding a drive scans it in place and only granted users see it', async () => {
  const r = await admin.call('POST', '/api/drives', { name: 'Family', path: path.join(ROOT, 'family'), user_ids: [samId] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  family = r.body.id;
  const d = await waitForScan(admin, family);
  assert.match(d.last_scan_status, /^ok: 3 items, 3 new/);
  assert.equal(d.photos, 2); assert.equal(d.videos, 1);
  assert.equal((await admin.call('POST', '/api/drives', { path: path.join(ROOT, 'family', '2019') })).status, 409, 'overlapping drive');
  // Nothing was copied into the library.
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'originals', `s${family}`)), false);

  const samSees = (await sam.get('/api/photos')).photos;
  assert.deepEqual(samSees.map((p) => p.original_name).sort(), ['beach.jpg', 'clip.mp4', 'snow.jpg']);
  assert.ok(samSees.every((p) => p.read_only && p.source_name === 'Family'));
  assert.equal((await kim.get('/api/photos')).photos.length, 0, 'kim has no access');
  assert.equal((await admin.get('/api/photos')).photos.length, 0, 'admins need access too');
  const beach = samSees.find((p) => p.original_name === 'beach.jpg');
  assert.equal(beach.rel_path, path.join('2019', 'beach.jpg'));
  assert.equal((await kim.call('GET', `/api/photos/${beach.id}`)).status, 404);
  assert.equal((await kim.call('GET', `/media/thumb/${beach.id}`)).status, 404);
  const orig = await sam.call('GET', `/media/original/${beach.id}`);
  assert.equal(orig.res.status, 200);
  assert.equal((await sam.get('/api/me/drives')).drives[0].count, 3);
  assert.equal((await sam.get(`/api/photos?source=${family}&q=2020`)).photos.length, 1);
});

test('drive items are read-only, but can be favorited (per user) and put in albums', async () => {
  const { photos } = await sam.get('/api/photos');
  const snow = photos.find((p) => p.original_name === 'snow.jpg');
  assert.equal((await sam.call('DELETE', `/api/photos/${snow.id}`)).status, 403);
  const bulk = await sam.post('/api/photos/bulk', { ids: [snow.id], action: 'delete' });
  assert.equal(bulk.count, 0);
  assert.ok(fs.existsSync(path.join(ROOT, 'family', '2020', 'snow.jpg')));
  assert.equal((await sam.call('PATCH', `/api/photos/${snow.id}`, { taken_at: '2001-01-01T00:00' })).status, 403);
  assert.equal((await sam.call('PATCH', `/api/photos/${snow.id}`, { favorite: true })).body.favorite, true);
  const album = await sam.post('/api/albums', { name: 'Winter', photoIds: [snow.id] });
  assert.equal(album.count, 1);
  // Kim gets access later: sees the item, but not Sam's favorite.
  await admin.call('PUT', `/api/users/${kimId}/drives`, { source_ids: [family] });
  const kimSnow = (await kim.get('/api/photos')).photos.find((p) => p.id === snow.id);
  assert.equal(kimSnow.favorite, false);
  assert.equal((await kim.get('/api/photos?favorite=1')).photos.length, 0);
  assert.equal((await sam.get('/api/photos?favorite=1')).photos.length, 1);
  assert.deepEqual((await admin.get('/api/users')).users.find((u) => u.id === kimId).drive_ids, [family]);
});

test('rescan picks up new, changed and removed files and keeps favorites', async () => {
  const before = (await sam.get('/api/photos')).photos;
  const snow = before.find((p) => p.original_name === 'snow.jpg');
  await jpeg(path.join(ROOT, 'family', '2021', 'new.jpg'), '2021:03:03 03:03:03');
  fs.rmSync(path.join(ROOT, 'family', '2019', 'beach.jpg'));
  await jpeg(path.join(ROOT, 'family', '2020', 'snow.jpg'), '2020:12:24 18:00:00', '#fff'); // edited in place
  const t = new Date(Date.now() + 5000); fs.utimesSync(path.join(ROOT, 'family', '2020', 'snow.jpg'), t, t);
  await admin.post(`/api/drives/${family}/scan`);
  const d = await waitForScan(admin, family);
  assert.match(d.last_scan_status, /1 new, 1 updated, 1 removed/);
  const after = (await sam.get('/api/photos')).photos;
  assert.deepEqual(after.map((p) => p.original_name).sort(), ['clip.mp4', 'new.jpg', 'snow.jpg']);
  const snow2 = after.find((p) => p.original_name === 'snow.jpg');
  assert.equal(snow2.id, snow.id);
  assert.equal(snow2.taken_at, '2020-12-24T18:00:00');
  assert.equal(snow2.favorite, true);
  assert.notEqual(snow2.v, snow.v, 'version changes so cached thumbnails refresh');
});

test('a folder that cannot be opened keeps its items instead of removing them', async () => {
  const real = fs.promises.readdir;
  const blocked = path.join(ROOT, 'family', '2020');
  fs.promises.readdir = async (dir, ...rest) => { if (dir === blocked) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return real(dir, ...rest); };
  try {
    await admin.post(`/api/drives/${family}/scan`);
    const d = await waitForScan(admin, family);
    assert.match(d.last_scan_status, /^warning: .*could not open folder 2020/);
  } finally { fs.promises.readdir = real; }
  assert.ok((await sam.get('/api/photos')).photos.some((p) => p.original_name === 'snow.jpg'));
});

test('a scan can be stopped part-way; what was indexed is kept and nothing is removed', async () => {
  for (let i = 0; i < 6; i++) await jpeg(path.join(ROOT, 'work', `w${i}.jpg`), `2022:0${i + 1}:01 12:00:00`);
  const real = fs.promises.stat;
  fs.promises.stat = async (...a) => { await new Promise((r) => setTimeout(r, 150)); return real(...a); }; // slow drive
  try {
    const work = (await admin.post('/api/drives', { name: 'Work', path: path.join(ROOT, 'work'), user_ids: [samId], scan_interval_min: 0 })).id;
    // A second scan request while one is queued or running is a no-op; a queued family scan can be cancelled.
    await admin.post(`/api/drives/${family}/scan`);
    assert.equal((await admin.get('/api/drives')).drives.find((x) => x.id === family).scan.state, 'queued');
    await admin.post(`/api/drives/${family}/scan/stop`);
    assert.equal((await admin.get('/api/drives')).drives.find((x) => x.id === family).scan, null, 'queued scan cancelled');
    for (let i = 0; i < 50; i++) { const d = (await admin.get('/api/drives')).drives.find((x) => x.id === work); if (d.scan?.found >= 2) break; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal((await sam.call('POST', `/api/drives/${work}/scan/stop`)).status, 403);
    const stopping = await admin.post(`/api/drives/${work}/scan/stop`);
    assert.equal(stopping.scan.state, 'stopping');
    const d = await waitForScan(admin, work);
    assert.match(d.last_scan_status, /^stopped: /);
    assert.ok(d.photos > 0 && d.photos < 6, `partial index, got ${d.photos}`);
    // Rescan picks up the rest; nothing was lost.
    fs.promises.stat = real;
    await admin.post(`/api/drives/${work}/scan`);
    const full = await waitForScan(admin, work);
    assert.equal(full.photos, 6);
    assert.equal((await admin.call('DELETE', `/api/drives/${work}`)).status, 200);
  } finally { fs.promises.stat = real; }
});

test('an empty or unmounted drive keeps its index', async () => {
  const moved = path.join(tmp, 'family-away');
  fs.renameSync(path.join(ROOT, 'family'), moved);
  await admin.post(`/api/drives/${family}/scan`);
  let d = await waitForScan(admin, family);
  assert.match(d.last_scan_status, /not found/);
  assert.equal(d.online, false);
  assert.equal((await sam.get('/api/photos')).photos.length, 3);
  fs.renameSync(moved, path.join(ROOT, 'family'));
});

test('disabling hides a drive; removing it deletes only the index', async () => {
  await admin.call('PATCH', `/api/drives/${family}`, { enabled: false });
  assert.equal((await sam.get('/api/photos')).photos.length, 0);
  const winter = (await sam.get('/api/albums')).albums[0];
  assert.equal(winter.count, 0, 'album hides items from a drive the owner can no longer see');
  assert.equal(winter.cover_id, null);
  await admin.call('PATCH', `/api/drives/${family}`, { enabled: true, user_ids: [samId] });
  assert.equal((await sam.get('/api/photos')).photos.length, 3);
  assert.equal((await sam.get('/api/albums')).albums[0].count, 1, 'and shows them again when access returns');
  assert.equal((await kim.get('/api/photos')).photos.length, 0, 'user list replaced');
  assert.equal((await admin.call('DELETE', `/api/drives/${family}`)).status, 200);
  assert.equal((await sam.get('/api/photos')).photos.length, 0);
  assert.equal((await sam.get('/api/albums')).albums[0].count, 0);
  assert.ok(fs.existsSync(path.join(ROOT, 'family', 'clip.mp4')), 'files on the drive are untouched');
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'thumbs', `s${family}`)), false);
});

test('a drive can fill albums automatically: per folder, kept in sync, and removals stick', async () => {
  await jpeg(path.join(ROOT, 'trips', 'Rome', 'a.jpg'), '2021:05:01 10:00:00');
  await jpeg(path.join(ROOT, 'trips', 'Rome', 'day2', 'b.jpg'), '2021:05:02 10:00:00', '#a84');
  await jpeg(path.join(ROOT, 'trips', 'Oslo', 'c.jpg'), '2022:02:01 10:00:00', '#4a8');
  await jpeg(path.join(ROOT, 'trips', 'loose.jpg'), '2022:03:01 10:00:00', '#888');
  const d = await admin.post('/api/drives', { name: 'Trips', path: path.join(ROOT, 'trips'), user_ids: [samId], auto_album: 'folders', scan_interval_min: 0 });
  assert.strictEqual(d.auto_album, 'folders');
  await waitForScan(admin, d.id);
  const albums = async (c) => Object.fromEntries((await c.get('/api/albums')).albums.filter((a) => /Trips/.test(a.description || '')).map((a) => [a.name, a]));
  let sa = await albums(sam);
  assert.deepStrictEqual(Object.keys(sa).sort(), ['Oslo', 'Rome', 'Trips']);
  assert.strictEqual(sa.Rome.count, 2); // sub-folders are included
  assert.strictEqual(sa.Trips.count, 1); // files at the top level go in an album named after the drive
  assert.deepStrictEqual(await albums(kim), {}); // no access, no albums

  // Removing a photo from the album sticks across rescans; new files join.
  const rome = (await sam.get(`/api/photos?album=${sa.Rome.id}`)).photos;
  const r = await sam.call('POST', `/api/albums/${sa.Rome.id}/photos/remove`, { photoIds: [rome[0].id] });
  assert.strictEqual(r.status, 200);
  await jpeg(path.join(ROOT, 'trips', 'Rome', 'c.jpg'), '2021:05:03 10:00:00', '#a48');
  await admin.post(`/api/drives/${d.id}/scan`); await waitForScan(admin, d.id);
  sa = await albums(sam);
  assert.strictEqual(sa.Rome.count, 2); // 2 - 1 removed + 1 new

  // A deleted album is not recreated.
  await sam.call('DELETE', `/api/albums/${sa.Oslo.id}`);
  await admin.post(`/api/drives/${d.id}/scan`); await waitForScan(admin, d.id);
  assert.ok(!(await albums(sam)).Oslo);

  // Someone given access later gets their own albums right away.
  await admin.call('PATCH', `/api/drives/${d.id}`, { user_ids: [samId, kimId] });
  const ka = await albums(kim);
  assert.deepStrictEqual(Object.keys(ka).sort(), ['Oslo', 'Rome', 'Trips']);
  assert.strictEqual(ka.Rome.count, 3);

  // Switching to one album for the whole drive keeps the folder albums.
  await admin.call('PATCH', `/api/drives/${d.id}`, { auto_album: 'drive' });
  const kb = (await kim.get('/api/albums')).albums.filter((a) => /Trips/.test(a.description || ''));
  assert.strictEqual(kb.length, 4);
  assert.strictEqual(kb.filter((a) => a.name === 'Trips').map((a) => a.count).sort().join(','), '1,5');
  assert.strictEqual((await admin.call('PATCH', `/api/drives/${d.id}`, { auto_album: 'bogus' })).body.auto_album, null);

  // Removing the drive removes the albums it made.
  await admin.call('DELETE', `/api/drives/${d.id}`);
  assert.deepStrictEqual(await albums(kim), {});
  assert.deepStrictEqual(await albums(sam), {});
});

test('search matches folders on a drive; HEIC files are reported as skipped', async () => {
  await jpeg(path.join(ROOT, 'holiday', 'Lisbon', 'IMG_1.jpg'), '2023:06:01 10:00:00');
  await jpeg(path.join(ROOT, 'holiday', 'Porto', 'IMG_2.jpg'), '2023:06:05 10:00:00');
  fs.writeFileSync(path.join(ROOT, 'holiday', 'Porto', 'IMG_3.HEIC'), 'not really heic');
  const d = await admin.post('/api/drives', { name: 'Holiday', path: path.join(ROOT, 'holiday'), user_ids: [samId], scan_interval_min: 0 });
  const done = await waitForScan(admin, d.id);
  assert.match(done.last_scan_status, /^ok: 2 items, 2 new, 1 HEIC skipped/);
  const hits = (await sam.get('/api/photos?q=lisbon')).photos;
  assert.deepStrictEqual(hits.map((p) => p.original_name), ['IMG_1.jpg']);
  assert.strictEqual((await sam.get('/api/photos?q=porto%202023')).photos.length, 1);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('uploads can be saved onto a drive that allows them', async () => {
  fs.mkdirSync(path.join(ROOT, 'shared'), { recursive: true });
  const d = await admin.post('/api/drives', { name: 'Shared', path: path.join(ROOT, 'shared'), user_ids: [samId], scan_interval_min: 0, auto_album: 'drive' });
  await waitForScan(admin, d.id);
  const pic = path.join(tmp, 'up.jpg');
  await jpeg(pic, '2024:07:04 12:00:00', '#c33');
  const form = (driveId, name = 'Party.jpg') => {
    const fd = new FormData();
    fd.append('driveId', String(driveId));
    fd.append('files', new Blob([fs.readFileSync(pic)]), name);
    return fd;
  };
  // Not allowed until an admin switches it on.
  assert.strictEqual((await sam.call('POST', '/api/photos', form(d.id))).status, 403);
  const before = (await sam.get('/api/me/drives')).drives.find((x) => x.id === d.id);
  assert.strictEqual(before.uploads, false);
  assert.strictEqual(before.allow_uploads, false); assert.strictEqual(before.writable, true, 'says why: switched off, not read-only');
  await admin.call('PATCH', `/api/drives/${d.id}`, { allow_uploads: true });
  assert.strictEqual((await sam.get('/api/me/drives')).drives.find((x) => x.id === d.id).uploads, true);
  assert.strictEqual((await kim.call('POST', '/api/photos', form(d.id))).status, 403, 'no access to the drive');

  const r = await sam.call('POST', '/api/photos', form(d.id));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.results[0].status, 'added');
  const onDisk = path.join(ROOT, 'shared', 'Picturd uploads', 'sam', '2024-07', 'Party.jpg');
  assert.ok(fs.existsSync(onDisk), 'file written into the drive folder');
  const p = r.body.results[0].photo;
  assert.ok(p.read_only && p.source_id === d.id);
  // Same file again: duplicate. Same name, different file: saved as "Party (2).jpg". Path tricks are flattened.
  assert.strictEqual((await sam.call('POST', '/api/photos', form(d.id))).body.results[0].status, 'duplicate');
  await jpeg(pic, '2024:07:04 13:00:00', '#3c3');
  assert.strictEqual((await sam.call('POST', '/api/photos', form(d.id, '../../evil/Party.jpg'))).body.results[0].status, 'added');
  assert.ok(fs.existsSync(path.join(ROOT, 'shared', 'Picturd uploads', 'sam', '2024-07', 'Party (2).jpg')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'evil')));
  // A rescan finds the same files and keeps them; the drive's auto album has both.
  await admin.post(`/api/drives/${d.id}/scan`);
  const done = await waitForScan(admin, d.id);
  assert.match(done.last_scan_status, /^ok: 2 items$/);
  const album = (await sam.get('/api/albums')).albums.find((a) => a.name === 'Shared');
  assert.strictEqual(album.count, 2);
  // Nothing landed in sam's private library.
  assert.strictEqual((await sam.get('/api/photos?source=uploads')).photos.length, 0);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('a drive mounted read-only refuses uploads', async () => {
  fs.mkdirSync(path.join(ROOT, 'locked'), { recursive: true });
  const d = await admin.post('/api/drives', { name: 'Locked', path: path.join(ROOT, 'locked'), user_ids: [samId], scan_interval_min: 0, allow_uploads: true });
  await waitForScan(admin, d.id);
  // Like a :ro mount (chmod wouldn't stop root): writes to this folder fail.
  const locked = path.join(ROOT, 'locked'), access = fs.accessSync;
  fs.accessSync = (p, mode) => { if (p === locked && mode & fs.constants.W_OK) throw Object.assign(new Error('EROFS'), { code: 'EROFS' }); return access(p, mode); };
  try {
    assert.strictEqual((await admin.get('/api/drives')).drives.find((x) => x.id === d.id).writable, false);
    assert.strictEqual((await sam.get('/api/me/drives')).drives.find((x) => x.id === d.id).uploads, false);
    const fd = new FormData(); fd.append('driveId', String(d.id)); fd.append('files', new Blob([Buffer.from('x')]), 'a.jpg');
    const r = await sam.call('POST', '/api/photos', fd);
    assert.strictEqual(r.status, 403); assert.match(r.body.error, /read-only/);
  } finally { fs.accessSync = access; }
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('the phone app signs in with a token and backs up to a drive, keeping files Picturd cannot show', async () => {
  fs.mkdirSync(path.join(ROOT, 'phone'), { recursive: true });
  const d = await admin.post('/api/drives', { name: 'Phone', path: path.join(ROOT, 'phone'), user_ids: [samId], scan_interval_min: 0, allow_uploads: true });
  await waitForScan(admin, d.id);
  const anon = client();
  assert.strictEqual((await anon.call('POST', '/api/auth/device', { username: 'sam', password: 'nope' })).status, 401);
  const r = await anon.call('POST', '/api/auth/device', { username: 'sam', password: 'password123', device: 'Pixel 9' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.token && r.body.user.username === 'sam');
  assert.ok(Date.parse(r.body.expires_at) > Date.now() + 300 * 864e5, 'lasts about a year');
  const bearer = (method, url, body) => fetch(base + url, { method, body, headers: { authorization: `Bearer ${r.body.token}` } });
  // No cookie, only the header. No Origin either, like the app.
  const drivesRes = await (await bearer('GET', '/api/me/drives')).json();
  assert.strictEqual(drivesRes.drives.find((x) => x.id === d.id).uploads, true);
  // It shows up under signed-in devices.
  assert.ok((await sam.get('/api/me/sessions')).sessions.some((s) => s.user_agent === 'Picturd app: Pixel 9'));

  const pic = path.join(tmp, 'phone.jpg');
  await jpeg(pic, '2025:05:05 08:00:00');
  const send = (name, buf, mtime) => {
    const fd = new FormData();
    fd.append('driveId', String(d.id)); fd.append('backup', '1'); fd.append('lastModified', String(mtime));
    fd.append('files', new Blob([buf]), name);
    return bearer('POST', '/api/photos', fd).then((x) => x.json());
  };
  assert.strictEqual((await send('PXL_1.jpg', fs.readFileSync(pic), Date.UTC(2025, 4, 5))).results[0].status, 'added');
  assert.ok(fs.existsSync(path.join(ROOT, 'phone', 'Picturd uploads', 'sam', '2025-05', 'PXL_1.jpg')));
  // HEIC can't be shown yet, but a backup still keeps it on the drive (and only once).
  const heic = Buffer.from('not really heic');
  assert.strictEqual((await send('IMG_2.heic', heic, Date.UTC(2025, 5, 6))).results[0].status, 'saved');
  assert.ok(fs.existsSync(path.join(ROOT, 'phone', 'Picturd uploads', 'sam', '2025-06', 'IMG_2.heic')));
  assert.strictEqual((await send('IMG_2.heic', heic, Date.UTC(2025, 5, 6))).results[0].status, 'duplicate');
  // A plain upload from the web still refuses it.
  const fd = new FormData(); fd.append('driveId', String(d.id)); fd.append('files', new Blob([heic]), 'x.heic');
  assert.strictEqual((await sam.call('POST', '/api/photos', fd)).body.results[0].status, 'unsupported');

  // Signing out from the app's web view ends the token.
  assert.strictEqual((await bearer('POST', '/api/auth/logout')).status, 200);
  assert.strictEqual((await bearer('GET', '/api/me')).status, 401);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('duplicates: exact copies across library and drives, look-alikes, keep suggestion, dismiss, backfill', async () => {
  // Pictures with real detail, so their look hashes aren't degenerate.
  const pattern = (file, seed, w = 600, h = 400) => {
    const px = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = 128 + 120 * Math.sin((x / w) * 6.3 * seed + Math.cos((y / h) * 4.1 * (seed + 1)) * 3);
      px.set([v, (v * seed) % 255, 255 - v], (y * w + x) * 3);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toFile(file);
  };
  const up = (files) => { const fd = new FormData(); for (const f of files) fd.append('files', new Blob([fs.readFileSync(f)]), path.basename(f)); return sam.call('POST', '/api/photos', fd); };
  const A = path.join(tmp, 'dup', 'beach.jpg'), B = path.join(tmp, 'dup', 'dog.jpg'), Bs = path.join(tmp, 'dup', 'dog-small.jpg'), C = path.join(tmp, 'dup', 'tree.jpg');
  await pattern(A, 1); await pattern(B, 2); await pattern(C, 3);
  await sharp(B).resize(300, 200).jpeg({ quality: 70 }).toFile(Bs);
  fs.mkdirSync(path.join(ROOT, 'phone-backup'), { recursive: true });
  fs.copyFileSync(A, path.join(ROOT, 'phone-backup', 'IMG_0001.jpg'));
  const d = await admin.post('/api/drives', { name: 'Phone backup', path: path.join(ROOT, 'phone-backup'), user_ids: [samId], scan_interval_min: 0 });
  await waitForScan(admin, d.id);
  const ur = await up([A, B, Bs, C]);
  assert.equal(ur.status, 200);
  assert.deepEqual(ur.body.results.map((x) => !!x.on_drive), [true, false, false, false], 'upload says beach.jpg is already on a drive');

  const r = await sam.get('/api/duplicates');
  const mine = r.groups.filter((g) => g.photos.some((p) => ['beach.jpg', 'dog.jpg', 'IMG_0001.jpg'].includes(p.original_name)));
  const exact = mine.find((g) => g.kind === 'exact'), similar = mine.find((g) => g.kind === 'similar');
  assert.ok(exact, JSON.stringify(r.groups.map((g) => [g.kind, g.photos.map((p) => p.original_name)])));
  assert.deepEqual(exact.photos.map((p) => p.original_name).sort(), ['IMG_0001.jpg', 'beach.jpg']);
  const drivePhoto = exact.photos.find((p) => p.source_id === d.id), upload = exact.photos.find((p) => !p.source_id);
  assert.equal(exact.keep, drivePhoto.id, 'same size and pixels: keep the drive copy');
  assert.deepEqual(exact.removable, [upload.id]);
  assert.ok(similar);
  assert.deepEqual(similar.photos.map((p) => p.original_name), ['dog.jpg', 'dog-small.jpg'], 'bigger one first, as the keeper');
  assert.equal(r.groups.some((g) => g.photos.some((p) => p.original_name === 'tree.jpg')), false);
  // Totals for "Delete all duplicates" cover look-alikes too, and sets past the limit are listed.
  assert.equal(r.similar.removable, r.groups.filter((g) => g.kind === 'similar').reduce((n, g) => n + g.removable.length, 0));
  const small = await sam.get('/api/duplicates?limit=1');
  assert.equal(small.groups.length + small.more.length, r.total);
  assert.equal(typeof r.drive_only, 'number');
  assert.equal(r.groups.some((g) => g.photos.some((p) => 'qhash' in p || 'phash' in p)), false, 'fingerprints are not sent');
  // Kim can't see sam's uploads or the drive: no groups.
  assert.equal((await kim.get('/api/duplicates')).total, 0);

  // Not duplicates: hidden from then on, and can be shown again.
  await sam.call('POST', '/api/duplicates/dismiss', { key: similar.key });
  assert.equal((await sam.get('/api/duplicates')).groups.some((g) => g.key === similar.key), false);
  await sam.call('POST', '/api/duplicates/reset-dismissed');
  assert.equal((await sam.get('/api/duplicates')).groups.some((g) => g.key === similar.key), true);

  // Items indexed before fingerprints existed get them in the background.
  const { db } = require('../src/db');
  db.prepare('UPDATE photos SET qhash = NULL, phash = NULL').run();
  await require('../src/dupes').runBackfill();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos WHERE qhash IS NULL OR phash IS NULL').get().n, 0);
  assert.equal((await sam.get('/api/duplicates')).groups.filter((g) => g.kind === 'exact' && g.key === exact.key).length, 1);

  // Moving the extra copy to the trash clears the set.
  await sam.call('POST', '/api/photos/bulk', { ids: exact.removable, action: 'delete' });
  assert.equal((await sam.get('/api/duplicates')).groups.some((g) => g.key === exact.key), false);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('an admin sees drives they have no access to yet, and can set one up for phone backups', async () => {
  fs.mkdirSync(path.join(ROOT, 'backups'), { recursive: true });
  const d = await admin.post('/api/drives', { name: 'Backups', path: path.join(ROOT, 'backups'), user_ids: [], scan_interval_min: 0 });
  await waitForScan(admin, d.id);
  const mine = (await admin.get('/api/me/drives')).drives.find((x) => x.id === d.id);
  assert.deepStrictEqual([mine.access, mine.uploads, mine.allow_uploads], [false, false, false]);
  assert.strictEqual((await sam.get('/api/me/drives')).drives.some((x) => x.id === d.id), false, 'not shown to others');
  assert.strictEqual((await sam.call('POST', `/api/drives/${d.id}/use-for-backup`)).status, 403);
  const r = await admin.call('POST', `/api/drives/${d.id}/use-for-backup`);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.access, r.body.uploads], [true, true]);
  assert.strictEqual((await admin.get('/api/me/drives')).drives.find((x) => x.id === d.id).uploads, true);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});

test('an admin can delete drive files: trash first, restore, then deleted from the drive', async () => {
  const dir = path.join(ROOT, 'admin-del');
  await jpeg(path.join(dir, 'a.jpg'), '2021:05:01 10:00:00'); await jpeg(path.join(dir, 'b.jpg'), '2021:05:02 10:00:00', '#a84');
  const me = await admin.get('/api/me');
  const d = await admin.post('/api/drives', { name: 'Deletable', path: dir, user_ids: [me.id, samId], scan_interval_min: 0 });
  await waitForScan(admin, d.id);
  const items = (await admin.get(`/api/photos?source=${d.id}`)).photos;
  assert.equal(items.length, 2);
  assert.equal(items[0].drive_writable, true);
  const a = items.find((p) => p.original_name === 'a.jpg'), b = items.find((p) => p.original_name === 'b.jpg');

  // Not for other users.
  assert.equal((await sam.call('DELETE', `/api/photos/${a.id}`)).status, 403);
  assert.equal((await sam.post('/api/photos/bulk', { ids: [a.id], action: 'delete' })).count, 0);

  // Trash: hidden for everyone, file still there, in the admin's trash, restorable.
  assert.equal((await admin.post('/api/photos/bulk', { ids: [a.id, b.id], action: 'delete' })).count, 2);
  assert.equal((await sam.get(`/api/photos?source=${d.id}`)).photos.length, 0);
  assert.ok(fs.existsSync(path.join(dir, 'a.jpg')));
  assert.deepEqual((await admin.get('/api/photos?trash=1')).photos.map((p) => p.id).sort(), [a.id, b.id].sort());
  assert.equal((await admin.get('/api/me')).stats.trash >= 2, true);
  assert.equal((await sam.post('/api/photos/bulk', { ids: [a.id], action: 'restore' })).count, 0, "only the person who deleted it can restore");
  assert.equal((await admin.post('/api/photos/bulk', { ids: [b.id], action: 'restore' })).count, 1);

  // A rescan while it's in the trash leaves it there.
  await admin.post(`/api/drives/${d.id}/scan`); await waitForScan(admin, d.id);
  assert.equal((await sam.get(`/api/photos?source=${d.id}`)).photos.length, 1);

  // Delete forever removes the file from the drive; the rescan doesn't bring it back.
  assert.equal((await admin.call('DELETE', `/api/photos/${a.id}`)).body.purged, true);
  assert.equal(fs.existsSync(path.join(dir, 'a.jpg')), false);
  assert.ok(fs.existsSync(path.join(dir, 'b.jpg')));
  await admin.post(`/api/drives/${d.id}/scan`); await waitForScan(admin, d.id);
  assert.deepEqual((await admin.get(`/api/photos?source=${d.id}`)).photos.map((p) => p.original_name), ['b.jpg']);
  await admin.call('DELETE', `/api/drives/${d.id}`);
});
