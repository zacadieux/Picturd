const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
const sharp = require('sharp');
const app = require('../src/server');

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function makeJpeg(name, { date, w = 640, h = 480, color = '#3a7' } = {}) {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg();
  if (date) img = img.withExif({ IFD0: { Make: 'TestCam', Model: 'TestCam X1' }, IFD2: { DateTimeOriginal: date, FNumber: '28/10', ISO: '200' } });
  const file = path.join(tmp, name);
  await img.toFile(file);
  return file;
}

async function upload(files, extra = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  for (const f of files) fd.append('files', new Blob([fs.readFileSync(f)]), path.basename(f));
  const r = await fetch(`${base}/api/photos`, { method: 'POST', body: fd });
  assert.equal(r.status, 200);
  return r.json();
}
const get = (u) => fetch(base + u).then((r) => r.json());
const post = (u, body) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

test('upload reads EXIF date, dedupes, and builds thumbnails', async () => {
  const a = await makeJpeg('beach.jpg', { date: '2023:07:14 16:20:00', color: '#e94' });
  const b = await makeJpeg('IMG_0042.jpg', { date: '2024:06:02 09:05:00', w: 480, h: 640 });
  const c = await makeJpeg('scan.png'.replace('png', 'jpg'), {}); // no EXIF -> file date
  const res = await upload([a, b, c, a]);
  assert.deepEqual(res.results.map((r) => r.status), ['added', 'added', 'added', 'duplicate']);
  const beach = res.results[0].photo;
  assert.equal(beach.taken_at, '2023-07-14T16:20:00');
  assert.equal(beach.taken_at_source, 'exif');
  assert.equal(beach.camera, 'TestCam X1');
  assert.equal(res.results[2].photo.taken_at_source, 'file');
  assert.equal(res.results[1].photo.width, 480);

  const thumb = await fetch(`${base}/media/thumb/${beach.id}`);
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('content-type'), /webp/);
  const orig = await fetch(`${base}/media/original/${beach.id}?download=1`);
  assert.match(orig.headers.get('content-disposition'), /beach\.jpg/);
});

test('timeline is newest first and paginates with a cursor', async () => {
  const p1 = await get('/api/photos?limit=2');
  assert.equal(p1.photos.length, 2);
  assert.ok(p1.next);
  const p2 = await get(`/api/photos?limit=2&before=${encodeURIComponent(p1.next)}`);
  assert.equal(p2.photos.length, 1);
  assert.equal(p2.next, null);
  const all = [...p1.photos, ...p2.photos].map((p) => p.taken_at);
  assert.deepEqual(all, [...all].sort().reverse());
});

test('search by year, month name, ISO date, filename and date range', async () => {
  const names = async (q) => (await get(`/api/photos?${q}`)).photos.map((p) => p.original_name).sort();
  assert.deepEqual(await names('q=2023'), ['beach.jpg']);
  assert.deepEqual(await names('q=june 2024'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('q=jul'), ['beach.jpg']);
  assert.deepEqual(await names('q=2024-06-02'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('q=img_00'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('q=testcam'), ['IMG_0042.jpg', 'beach.jpg']);
  assert.deepEqual(await names('from=2023-01-01&to=2023-12-31'), ['beach.jpg']);
  assert.deepEqual(await names('to=2023-07-14'), ['beach.jpg']);
  assert.deepEqual(await names('q=nothing-here'), []);
});

test('albums: create, add, list, cover, remove, delete', async () => {
  const { photos } = await get('/api/photos');
  const album = await post('/api/albums', { name: 'Summer', photoIds: [photos[0].id] });
  assert.equal(album.count, 1);
  await post(`/api/albums/${album.id}/photos`, { photoIds: photos.map((p) => p.id) });
  let a = await get(`/api/albums/${album.id}`);
  assert.equal(a.count, 3);
  assert.equal((await get(`/api/photos?album=${album.id}`)).photos.length, 3);
  assert.equal((await get(`/api/photos?album=${album.id}&q=2023`)).photos.length, 1);
  await post(`/api/albums/${album.id}/photos/remove`, { photoIds: [photos[0].id] });
  a = await get(`/api/albums/${album.id}`);
  assert.equal(a.count, 2);
  const detail = await get(`/api/photos/${photos[1].id}`);
  assert.deepEqual(detail.albums.map((x) => x.name), ['Summer']);

  // upload straight into an album
  const d = await makeJpeg('direct.jpg', { date: '2022:01:01 10:00:00', color: '#a3c' });
  await upload([d], { albumId: album.id });
  assert.equal((await get(`/api/albums/${album.id}`)).count, 3);

  await fetch(`${base}/api/albums/${album.id}`, { method: 'DELETE' });
  assert.equal((await get('/api/albums')).albums.length, 0);
  assert.equal((await get('/api/photos')).photos.length, 4, 'photos survive album deletion');
});

test('favorites and delete', async () => {
  const { photos } = await get('/api/photos');
  await post('/api/photos/bulk', { ids: [photos[0].id], action: 'favorite' });
  assert.equal((await get('/api/photos?favorite=1')).photos.length, 1);
  const r = await fetch(`${base}/api/photos/${photos[0].id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal((await fetch(`${base}/media/thumb/${photos[0].id}`)).status, 404);
  assert.equal((await get('/api/photos')).photos.length, 3);
});

test('SPA fallback serves index.html', async () => {
  const r = await fetch(`${base}/albums`);
  assert.match(await r.text(), /Picturd/);
});
