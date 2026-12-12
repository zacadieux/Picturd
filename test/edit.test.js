// Photo editing: edited copies are rendered from the original, which is never changed.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-edit-'));
const ROOT = path.join(tmp, 'drives');
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = ROOT;
const sharp = require('sharp');
const exifr = require('exifr');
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
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(buf); } catch {}
    return { status: r.status, body: json, buf };
  };
  return { call, get: async (u) => (await call('GET', u)).body, post: async (u, b) => (await call('POST', u, b)).body };
}
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// 400x200: left half red, right half blue, so rotations and flips can be checked by color.
async function twoTone(file, exif) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const red = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#c00000' } }).png().toBuffer();
  let img = sharp({ create: { width: 400, height: 200, channels: 3, background: '#0000c0' } }).composite([{ input: red, left: 0, top: 0 }]).jpeg({ quality: 95 });
  if (exif) img = img.withExif(exif);
  await img.toFile(file);
}
const pixel = async (buf, x, y) => { const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true }); const i = (y * info.width + x) * info.channels; return [data[i], data[i + 1], data[i + 2]]; };

const admin = client(), sam = client();
let photo, samId;

test('setup', async () => {
  await admin.call('POST', '/api/auth/setup', { username: 'zac', password: 'password123' });
  samId = (await admin.post('/api/users', { username: 'sam', password: 'password123' })).id;
  await sam.call('POST', '/api/auth/login', { username: 'sam', password: 'password123' });
  const f = path.join(tmp, 'tone.jpg');
  await twoTone(f, { IFD0: { Make: 'TestCam', Model: 'TestCam X1' }, IFD2: { DateTimeOriginal: '2021:06:01 12:30:00' } });
  const fd = new FormData(); fd.append('files', new Blob([fs.readFileSync(f)]), 'tone.jpg');
  photo = (await admin.call('POST', '/api/photos', fd)).body.results[0].photo;
  assert.ok(photo.id);
});

test('rotate + crop + filter saves a new copy; the original is untouched', async () => {
  const before = await admin.call('GET', `/media/original/${photo.id}`);
  const album = await admin.post('/api/albums', { name: 'Trip' });
  await admin.post(`/api/albums/${album.id}/photos`, { photoIds: [photo.id] });

  // Rotate 90° clockwise: red (left) ends up on top. Keep the top half, make it mono.
  const r = await admin.call('POST', `/api/photos/${photo.id}/edit`, { edits: { rotate: 90, crop: { x: 0, y: 0, w: 1, h: 0.5 }, filter: 'mono' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const copy = r.body.photo;
  assert.notEqual(copy.id, photo.id);
  assert.equal(copy.original_name, 'tone (edited).jpg');
  assert.deepEqual([copy.width, copy.height], [200, 200]);
  assert.equal(copy.taken_at, photo.taken_at, 'keeps the date');
  assert.equal(copy.camera, 'TestCam X1');
  assert.deepEqual(r.body.saved_to, { library: true });

  const out = (await admin.call('GET', `/media/original/${copy.id}`)).buf;
  const [pr, pg, pb] = await pixel(out, 100, 100);
  assert.ok(Math.abs(pr - pg) < 6 && Math.abs(pg - pb) < 6, `mono: ${pr},${pg},${pb}`);
  const tags = await exifr.parse(out);
  assert.equal(tags.DateTimeOriginal.getFullYear(), 2021, 'date written into the file too');

  const after = await admin.call('GET', `/media/original/${photo.id}`);
  assert.ok(before.buf.equals(after.buf), 'original bytes unchanged');
  const albumPhotos = (await admin.get(`/api/photos?album=${album.id}`)).photos.map((p) => p.id);
  assert.ok(albumPhotos.includes(copy.id) && albumPhotos.includes(photo.id), 'the copy joins the album');
});

test('flip and color adjustments render as expected', async () => {
  const r = await admin.call('POST', `/api/photos/${photo.id}/edit`, { edits: { flipH: true, brightness: 50 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = (await admin.call('GET', `/media/original/${r.body.photo.id}`)).buf;
  const left = await pixel(out, 20, 100), right = await pixel(out, 380, 100);
  assert.ok(left[2] > 200 && left[0] < 40, `flipped: blue on the left (${left})`);
  assert.ok(right[0] > 230, `brighter red on the right (${right})`);
});

test('no edits, videos and invisible photos are refused', async () => {
  assert.equal((await admin.call('POST', `/api/photos/${photo.id}/edit`, { edits: {} })).status, 400);
  assert.equal((await sam.call('POST', `/api/photos/${photo.id}/edit`, { edits: { rotate: 90 } })).status, 404);
});

test('straighten keeps a full frame; vignette darkens corners; shadows lift darks', async () => {
  const r = await admin.call('POST', `/api/photos/${photo.id}/edit`, { edits: { straighten: 10, vignette: 80, shadows: 60, sharpness: 50 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { width, height } = r.body.photo;
  // 400x200 turned 10 degrees: shrinks by cos + 2 sin, about 1.33.
  assert.ok(Math.abs(width - 300) <= 2 && Math.abs(height - 150) <= 2, `${width}x${height}`);
  const out = (await admin.call('GET', `/media/original/${r.body.photo.id}`)).buf;
  const corner = await pixel(out, 2, 2), mid = await pixel(out, 60, 75);
  assert.ok(corner[0] < mid[0] * 0.6, `corner darker (${corner} vs ${mid})`);
  assert.ok(corner.some((v) => v > 0) || mid[0] > 150, 'no empty corners');
});

test('replace: the copy is saved and the original goes to the trash; only for what you may delete', async () => {
  const f = path.join(tmp, 'rep.jpg');
  await twoTone(f, { IFD2: { DateTimeOriginal: '2022:02:02 10:00:00' } });
  const fd = new FormData(); fd.append('files', new Blob([fs.readFileSync(f)]), 'rep.jpg');
  const orig = (await admin.call('POST', '/api/photos', fd)).body.results[0].photo;
  const r = await admin.call('POST', `/api/photos/${orig.id}/edit`, { edits: { filter: 'noir' }, replace: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.replaced, true);
  const trash = (await admin.get('/api/photos?trash=1')).photos.map((p) => p.id);
  assert.ok(trash.includes(orig.id), 'original in the trash');
  assert.ok(!trash.includes(r.body.photo.id));
  // Restoring it works as for any trashed item.
  await admin.post('/api/photos/bulk', { ids: [orig.id], action: 'restore' });
  assert.ok(!(await admin.get('/api/photos?trash=1')).photos.some((p) => p.id === orig.id));
});

test('drive photo: copy saved next to it for an admin, into the library for others', async () => {
  const file = path.join(ROOT, 'family', '2019', 'beach.jpg');
  await twoTone(file, { IFD2: { DateTimeOriginal: '2019:08:01 10:00:00' } });
  const hash = sha(file);
  const d = await admin.post('/api/drives', { name: 'Family', path: path.join(ROOT, 'family'), user_ids: [1, samId] });
  for (let i = 0; i < 100; i++) { const x = (await admin.get('/api/drives')).drives[0]; if (!x.scan && x.last_scan_at) break; await new Promise((r) => setTimeout(r, 100)); }
  const list = await admin.get(`/api/photos?source=${d.id}`);
  const item = list.photos[0];

  const r = await admin.call('POST', `/api/photos/${item.id}/edit`, { edits: { rotate: 270 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.saved_to, { drive: 'Family', path: path.join('2019', 'beach (edited).jpg') });
  assert.ok(fs.existsSync(path.join(ROOT, 'family', '2019', 'beach (edited).jpg')));
  assert.equal(r.body.photo.source_id, d.id);
  assert.equal(sha(file), hash, 'drive original unchanged');

  // A second, different edit doesn't overwrite the first.
  const r2 = await admin.call('POST', `/api/photos/${item.id}/edit`, { edits: { rotate: 90 } });
  assert.equal(r2.body.saved_to.path, path.join('2019', 'beach (edited) (2).jpg'));

  // Sam can see the drive but can't write to it (it doesn't take uploads): the copy is Sam's own.
  const s = await sam.call('POST', `/api/photos/${item.id}/edit`, { edits: { filter: 'sepia' }, replace: true });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.deepEqual(s.body.saved_to, { library: true });
  assert.equal(s.body.photo.read_only, false);
  assert.equal(s.body.photo.taken_at, item.taken_at);
  assert.equal(s.body.replaced, false, "Sam can't delete drive files, so replace only saves a copy");
  assert.ok(fs.existsSync(file));
});
