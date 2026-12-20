const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.PICTURD_DRIVES_ROOT = path.join(tmp, 'no-drives-mounted');
const sharp = require('sharp');
const app = require('../src/server');

let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// Minimal cookie-jar client, one per user.
function client() {
  let cookie = '';
  const req = async (method, url, body) => {
    const opts = { method, headers: { cookie } };
    if (body instanceof FormData) opts.body = body;
    else if (body instanceof URLSearchParams) { opts.body = body.toString(); opts.headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    const r = await fetch(base + url, opts);
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return r;
  };
  const json = async (method, url, body) => { const r = await req(method, url, body); return { status: r.status, body: await r.json().catch(() => null), res: r }; };
  return {
    req, json,
    get: async (u) => (await json('GET', u)).body,
    post: async (u, b) => (await json('POST', u, b)).body,
    async upload(files, extra = {}) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(extra)) fd.append(k, v);
      for (const f of files) fd.append('files', new Blob([fs.readFileSync(f)]), path.basename(f));
      const r = await json('POST', '/api/photos', fd);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    },
  };
}

async function makeJpeg(name, { date, w = 640, h = 480, color = '#3a7' } = {}) {
  let img = sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg();
  if (date) img = img.withExif({ IFD0: { Make: 'TestCam', Model: 'TestCam X1' }, IFD2: { DateTimeOriginal: date, FNumber: '28/10' } });
  const file = path.join(tmp, name);
  await img.toFile(file);
  return file;
}
function makeVideo(name, creation) {
  const file = path.join(tmp, name);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264',
    '-metadata', `creation_time=${creation}`, '-y', file]);
  return file;
}

const zac = client(), sam = client(), anon = client();

test('first run: setup creates an admin, then setup is closed', async () => {
  assert.equal((await anon.get('/api/auth/state')).setupNeeded, true);
  assert.equal((await anon.json('GET', '/api/photos')).status, 401);
  const short = await zac.json('POST', '/api/auth/setup', { username: 'zac', password: 'short' });
  assert.equal(short.status, 400);
  const r = await zac.json('POST', '/api/auth/setup', { username: 'zac', password: 'password123', display_name: 'Zac' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.is_admin, true);
  assert.equal((await anon.json('POST', '/api/auth/setup', { username: 'evil', password: 'password123' })).status, 409);
  assert.equal((await zac.get('/api/auth/state')).user.username, 'zac');
});

test('admin creates a second user who can sign in; non-admins cannot manage users', async () => {
  const r = await zac.json('POST', '/api/users', { username: 'sam', display_name: 'Sam', password: 'password456' });
  assert.equal(r.status, 200);
  assert.equal((await zac.json('POST', '/api/users', { username: 'SAM', password: 'password456' })).status, 409, 'usernames are case-insensitive');
  assert.equal((await sam.json('POST', '/api/auth/login', { username: 'sam', password: 'nope' })).status, 401);
  assert.equal((await sam.json('POST', '/api/auth/login', { username: 'Sam', password: 'password456' })).status, 200);
  assert.equal((await sam.json('GET', '/api/users')).status, 403);
  assert.equal((await zac.get('/api/users')).users.length, 2);
});

test('cross-site POST is rejected', async () => {
  const r = await fetch(`${base}/api/albums`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(r.status, 403);
  const odd = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: 'null', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(odd.status, 403, 'an unparseable Origin is blocked, not a 500');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});

let zacPhotos;
test('upload reads EXIF, dedupes per user, builds thumbnails', async () => {
  const a = await makeJpeg('beach.jpg', { date: '2023:07:14 16:20:00', color: '#e94' });
  const b = await makeJpeg('IMG_0042.jpg', { date: '2024:06:02 09:05:00', w: 480, h: 640 });
  const c = await makeJpeg('scan.jpg', {});
  const res = await zac.upload([a, b, c, a]);
  assert.deepEqual(res.results.map((r) => r.status), ['added', 'added', 'added', 'duplicate']);
  const beach = res.results[0].photo;
  assert.equal(beach.taken_at, '2023-07-14T16:20:00');
  assert.equal(beach.taken_at_source, 'exif');
  assert.equal(beach.camera, 'TestCam X1');
  assert.equal(beach.media_type, 'image');
  assert.equal(res.results[2].photo.taken_at_source, 'file');
  assert.equal(res.results[1].photo.width, 480);
  const thumb = await zac.req('GET', `/media/thumb/${beach.id}`);
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('content-type'), /webp/);
  // The same file uploaded by another user is a separate item in their own library.
  const s = await sam.upload([a]);
  assert.equal(s.results[0].status, 'added');
  zacPhotos = (await zac.get('/api/photos')).photos;
});

test('video upload: metadata date, duration, poster, range streaming', async () => {
  const v = makeVideo('clip.mp4', '2022-05-01T12:30:00Z');
  const res = await zac.upload([v]);
  const clip = res.results[0].photo;
  assert.equal(res.results[0].status, 'added', JSON.stringify(res.results[0]));
  assert.equal(clip.media_type, 'video');
  assert.equal(clip.taken_at_source, 'metadata');
  assert.equal(clip.taken_at, (() => { const d = new Date('2022-05-01T12:30:00Z'); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`; })());
  assert.ok(Math.abs(clip.duration - 3) < 0.2);
  assert.equal(clip.width, 320);
  assert.equal(clip.video_codec, 'h264');
  assert.equal((await zac.req('GET', `/media/thumb/${clip.id}`)).status, 200);
  const ranged = await fetch(`${base}/media/original/${clip.id}`, { headers: { cookie: '', Range: 'bytes=0-99' } });
  assert.equal(ranged.status, 401, 'media needs a session');
  const r = await zac.req('GET', `/media/original/${clip.id}`);
  assert.match(r.headers.get('content-type'), /video\/mp4/);
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal((await zac.get('/api/photos?type=video')).photos.length, 1);
  assert.equal((await zac.get('/api/photos?q=videos')).photos.length, 1);
  assert.equal((await zac.get('/api/me')).stats.videos, 1);
});

test('libraries are private to each user', async () => {
  const samPhotos = (await sam.get('/api/photos')).photos;
  assert.equal(samPhotos.length, 1);
  assert.equal((await zac.get('/api/photos')).photos.length, 4);
  const zacId = zacPhotos[0].id;
  assert.equal((await sam.json('GET', `/api/photos/${zacId}`)).status, 404);
  assert.equal((await sam.req('GET', `/media/original/${zacId}`)).status, 404);
  assert.equal((await sam.json('DELETE', `/api/photos/${zacId}`)).status, 404);
  await sam.post('/api/photos/bulk', { ids: [zacId], action: 'delete' });
  assert.equal((await zac.json('GET', `/api/photos/${zacId}`)).status, 200, "bulk delete ignores other users' ids");
  const album = await sam.post('/api/albums', { name: 'Sneaky', photoIds: [zacId, samPhotos[0].id] });
  assert.equal(album.count, 1, "can't put someone else's photo in your album");
  assert.equal((await zac.json('GET', `/api/albums/${album.id}`)).status, 404);
  assert.equal((await zac.get('/api/albums')).albums.length, 0);
});

test('timeline pagination and search', async () => {
  const p1 = await zac.get('/api/photos?limit=2');
  assert.equal(p1.photos.length, 2);
  const p2 = await zac.get(`/api/photos?limit=2&before=${encodeURIComponent(p1.next)}`);
  assert.equal(p2.photos.length, 2);
  const all = [...p1.photos, ...p2.photos].map((p) => p.taken_at);
  assert.deepEqual(all, [...all].sort().reverse());
  const names = async (q) => (await zac.get(`/api/photos?${q}`)).photos.map((p) => p.original_name).sort();
  assert.deepEqual(await names('q=2023'), ['beach.jpg']);
  assert.deepEqual(await names('q=june 2024'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('q=2024-06-02'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('q=img_00'), ['IMG_0042.jpg']);
  assert.deepEqual(await names('from=2023-01-01&to=2023-12-31'), ['beach.jpg']);
});

test('albums, favorites, edit date, delete', async () => {
  const ids = zacPhotos.map((p) => p.id);
  const album = await zac.post('/api/albums', { name: 'Summer', photoIds: ids });
  assert.equal(album.count, 3);
  await zac.post(`/api/albums/${album.id}/photos/remove`, { photoIds: [ids[0]] });
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 2);
  // A description: tidied (line endings, control characters, long blank runs), and cleared with "".
  const d = (await zac.json('PATCH', `/api/albums/${album.id}`, { description: '  Lisbon\r\n\r\n\r\n\r\nwith Sam\u0007  ' })).body;
  assert.equal(d.description, 'Lisbon\n\nwith Sam');
  assert.equal((await zac.json('PATCH', `/api/albums/${album.id}`, { description: '' })).body.description, null);
  assert.equal((await sam.json('PATCH', `/api/albums/${album.id}`, { description: 'mine now' })).status, 404, 'only the owner edits it');
  await zac.post('/api/photos/bulk', { ids: [ids[0]], action: 'favorite' });
  assert.equal((await zac.get('/api/photos?favorite=1')).photos.length, 1);
  const upd = (await zac.json('PATCH', `/api/photos/${ids[1]}`, { taken_at: '2001-02-03T04:05' })).body;
  assert.equal(upd.taken_at, '2001-02-03T04:05:00');
  assert.equal(upd.taken_at_source, 'manual');
  assert.equal((await zac.json('DELETE', `/api/photos/${ids[0]}`)).status, 200);
  assert.equal((await zac.req('GET', `/media/thumb/${ids[0]}`)).status, 200, 'trashed items keep their files');
  assert.equal((await zac.json('DELETE', `/api/photos/${ids[0]}`)).status, 200, 'deleting from the trash removes it for good');
  assert.equal((await zac.req('GET', `/media/thumb/${ids[0]}`)).status, 404);
});

test('trash: delete moves to trash, restore brings back, purge and empty remove for good', async () => {
  const before = (await zac.get('/api/photos')).photos;
  const [a, b] = before;
  const album = await zac.post('/api/albums', { name: 'Trash test', photoIds: [a.id, b.id] });
  await zac.post('/api/photos/bulk', { ids: [a.id], action: 'favorite' });
  const del = await zac.post('/api/photos/bulk', { ids: [a.id, b.id], action: 'delete' });
  assert.equal(del.count, 2); assert.equal(del.trash_days, 30);
  assert.equal((await zac.get('/api/photos')).photos.length, before.length - 2, 'hidden from the timeline');
  assert.equal((await zac.get('/api/photos?favorite=1')).photos.some((p) => p.id === a.id), false, 'and from favorites');
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 0, 'and from albums');
  const trash = (await zac.get('/api/photos?trash=1')).photos;
  assert.deepEqual(trash.map((p) => p.id).sort(), [a.id, b.id].sort());
  assert.ok(trash.every((p) => p.deleted_at));
  assert.equal((await zac.get('/api/me')).stats.trash, 2);
  assert.equal((await sam.get('/api/photos?trash=1')).photos.length, 0, 'trash is private');
  assert.equal((await sam.post('/api/photos/bulk', { ids: [a.id], action: 'restore' })).count, 0);

  // Restore keeps favorites and album membership.
  assert.equal((await zac.post('/api/photos/bulk', { ids: [a.id], action: 'restore' })).count, 1);
  assert.equal((await zac.get('/api/photos?favorite=1')).photos.some((p) => p.id === a.id), true);
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 1);
  // Purge only works on trashed items.
  assert.equal((await zac.post('/api/photos/bulk', { ids: [a.id], action: 'purge' })).count, 0);
  assert.equal((await zac.post('/api/photos/bulk', { ids: [b.id], action: 'purge' })).count, 1);
  assert.equal((await zac.req('GET', `/media/original/${b.id}`)).status, 404);

  // Old trash expires; empty trash clears the rest.
  await zac.post('/api/photos/bulk', { ids: [a.id], action: 'delete' });
  const { db } = require('../src/db');
  db.prepare("UPDATE photos SET deleted_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(a.id);
  assert.equal(app.purgeExpiredTrash(), 1);
  assert.equal((await zac.get('/api/photos?trash=1')).photos.length, 0);
  const c = (await zac.get('/api/photos')).photos[0];
  await zac.json('DELETE', `/api/photos/${c.id}`);
  assert.equal((await zac.post('/api/trash/empty')).count, 1);
  assert.equal((await zac.get('/api/me')).stats.trash, 0);
});

// Read a zip's central directory and each entry's bytes (stored entries only, which is all we write).
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10), cd = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0, o = cd; i < count; i++) {
    const nameLen = buf.readUInt16LE(o + 28), extraLen = buf.readUInt16LE(o + 30), commentLen = buf.readUInt16LE(o + 32);
    const size = buf.readUInt32LE(o + 24), crc = buf.readUInt32LE(o + 16), local = buf.readUInt32LE(o + 42);
    const name = buf.toString('utf8', o + 46, o + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.push({ name, size, crc, data: buf.subarray(start, start + size) });
    o += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

test('download several items as a zip, and a whole album', async () => {
  const a = await makeJpeg('zip-a.jpg', { date: '2021:04:01 09:00:00', color: '#a33' });
  const b = await makeJpeg('zip-b.jpg', { date: '2021:04:02 09:00:00', color: '#3a3' });
  const up = await zac.upload([a, b]);
  const ids = up.results.map((r) => r.photo.id);
  // A form post, as the browser sends it.
  const r = await zac.req('POST', '/api/photos/zip', undefined);
  assert.equal(r.status, 400);
  const res = await zac.req('POST', '/api/photos/zip', new URLSearchParams({ ids: ids.join(',') }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /attachment; filename="Picturd 2 items.zip"/);
  const entries = readZip(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual(entries.map((e) => e.name), ['zip-a.jpg', 'zip-b.jpg']);
  assert.ok(entries[0].data.equals(fs.readFileSync(a)));
  assert.equal(entries[1].crc, require('zlib').crc32(fs.readFileSync(b)) >>> 0);
  // Someone else's items are left out.
  assert.equal((await sam.json('POST', '/api/photos/zip', { ids })).status, 404);
  // The Android app fetches the same zip as a plain link.
  const g = await zac.req('GET', `/api/photos/zip?ids=${ids.join(',')}`);
  assert.equal(g.status, 200);
  assert.equal(readZip(Buffer.from(await g.arrayBuffer())).length, 2);
  assert.equal((await sam.req('GET', `/api/photos/zip?ids=${ids.join(',')}`)).status, 404);

  const album = await zac.post('/api/albums', { name: 'Spring / 2021', photoIds: ids });
  const ar = await zac.req('GET', `/api/albums/${album.id}/zip`);
  assert.equal(ar.status, 200);
  assert.match(ar.headers.get('content-disposition'), /filename="Spring - 2021.zip"/);
  assert.equal(readZip(Buffer.from(await ar.arrayBuffer())).length, 2);
  assert.equal((await sam.req('GET', `/api/albums/${album.id}/zip`)).status, 404);
});

test('zip downloads have an exact size and report their progress', async () => {
  const a = await makeJpeg('prog-a.jpg', { date: '2021:05:01 09:00:00', color: '#a3a' });
  const b = await makeJpeg('prog-b.jpg', { date: '2021:05:02 09:00:00', color: '#3aa' });
  const ids = (await zac.upload([a, b])).results.map((r) => r.photo.id);
  const token = 'tok_abcdefgh123';
  assert.equal((await zac.get(`/api/downloads/${token}`)).state, 'waiting');
  const res = await zac.req('POST', '/api/photos/zip', new URLSearchParams({ ids: ids.join(','), progress: token }));
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(+res.headers.get('content-length'), buf.length);
  assert.equal(readZip(buf).length, 2);
  const p = await zac.get(`/api/downloads/${token}`);
  assert.equal(p.state, 'done'); assert.equal(p.total, buf.length); assert.equal(p.sent, buf.length); assert.equal(p.count, 2);
  // Only the person downloading can see it.
  assert.equal((await sam.get(`/api/downloads/${token}`)).state, 'waiting');
  // GET (album and Android links) take the token in the query.
  const g = await zac.req('GET', `/api/photos/zip?ids=${ids.join(',')}&progress=tok_second123`);
  assert.equal(+g.headers.get('content-length'), (await g.arrayBuffer()).byteLength);
  assert.equal((await zac.get('/api/downloads/tok_second123')).state, 'done');
});

test('shared albums: view only, then add; members leave; unsharing removes their items', async () => {
  const samId = (await zac.get('/api/people')).people.find((u) => u.username === 'sam').id;
  const a1 = await makeJpeg('share-1.jpg', { date: '2022:07:01 10:00:00', color: '#a63' });
  const a2 = await makeJpeg('share-2.jpg', { date: '2022:07:02 10:00:00', color: '#36a' });
  const ids = (await zac.upload([a1, a2])).results.map((r) => r.photo.id);
  const album = await zac.post('/api/albums', { name: 'Summer house', photoIds: ids });
  assert.equal(album.role, 'owner');
  // Not shared yet: sam can't see the album or its photos.
  assert.equal((await sam.json('GET', `/api/albums/${album.id}`)).status, 404);
  assert.equal((await sam.req('GET', `/media/thumb/${ids[0]}`)).status, 404);

  let r = await zac.json('PUT', `/api/albums/${album.id}/shares`, { shares: [{ user_id: samId, can_add: false }] });
  assert.equal(r.body.share_count, 1);
  const listed = (await sam.get('/api/albums')).albums.find((a) => a.id === album.id);
  assert.equal(listed.role, 'viewer'); assert.equal(listed.owner_name, 'Zac'); assert.equal(listed.count, 2);
  const inAlbum = (await sam.get(`/api/photos?album=${album.id}`)).photos;
  assert.equal(inAlbum.length, 2);
  // owner_id tells the page these are zac's, so sam isn't offered Delete or Edit date.
  const zacId = (await zac.get('/api/me')).id;
  assert.ok(inAlbum.every((p) => p.owner_id === zacId));
  assert.equal((await sam.req('GET', `/media/thumb/${ids[0]}`)).status, 200);
  assert.equal((await sam.req('GET', `/media/original/${ids[0]}`)).status, 200);
  assert.equal((await sam.get(`/api/photos/${ids[0]}`)).id, ids[0]);
  // Shared photos don't spill into sam's own timeline, and stay read-only for sam.
  assert.equal((await sam.get('/api/photos')).photos.some((p) => ids.includes(p.id)), false);
  assert.equal((await sam.json('PATCH', `/api/photos/${ids[0]}`, { taken_at: '2000-01-01T00:00' })).status, 403);
  assert.equal((await sam.json('POST', `/api/albums/${album.id}/photos`, { photoIds: ids })).status, 403);
  assert.equal((await sam.post(`/api/albums/${album.id}/photos/remove`, { photoIds: ids })).count, 0);
  assert.equal((await sam.json('PATCH', `/api/albums/${album.id}`, { name: 'Mine now' })).status, 404);
  assert.equal((await sam.json('PUT', `/api/albums/${album.id}/shares`, { shares: [] })).status, 404);
  assert.equal((await sam.req('GET', `/api/albums/${album.id}/zip`)).status, 200);

  // Can add: sam uploads straight into the album; zac sees sam's photo.
  await zac.json('PUT', `/api/albums/${album.id}/shares`, { shares: [{ user_id: samId, can_add: true }] });
  assert.equal((await sam.get(`/api/albums/${album.id}`)).role, 'contributor');
  const s1 = await makeJpeg('share-sam.jpg', { date: '2022:07:03 10:00:00', color: '#6a3' });
  const samPhoto = (await sam.upload([s1], { albumId: album.id })).results[0].photo.id;
  const zacView = (await zac.get(`/api/photos?album=${album.id}`)).photos;
  assert.equal(zacView.length, 3);
  assert.equal(zacView.find((p) => p.id === samPhoto).album_added_by, samId);
  assert.equal((await zac.req('GET', `/media/thumb/${samPhoto}`)).status, 200);
  // A member removes only what they added.
  assert.equal((await sam.post(`/api/albums/${album.id}/photos/remove`, { photoIds: [ids[0], samPhoto] })).count, 1);
  assert.equal((await sam.post(`/api/albums/${album.id}/photos`, { photoIds: [samPhoto] })).count, 1);
  // Sam trashing their photo hides it from the album for everyone.
  await sam.json('DELETE', `/api/photos/${samPhoto}`);
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 2);
  await sam.post('/api/photos/bulk', { ids: [samPhoto], action: 'restore' });
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 3);

  // Leaving takes sam's items along; the owner can't "leave".
  assert.equal((await zac.json('POST', `/api/albums/${album.id}/leave`)).status, 400);
  await sam.post(`/api/albums/${album.id}/leave`);
  assert.equal((await sam.json('GET', `/api/albums/${album.id}`)).status, 404);
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 2);
  // Unsharing also removes what the member added.
  await zac.json('PUT', `/api/albums/${album.id}/shares`, { shares: [{ user_id: samId, can_add: true }] });
  await sam.post(`/api/albums/${album.id}/photos`, { photoIds: [samPhoto] });
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 3);
  await zac.json('PUT', `/api/albums/${album.id}/shares`, { shares: [] });
  assert.equal((await zac.get(`/api/albums/${album.id}`)).count, 2);
  assert.equal((await sam.req('GET', `/media/thumb/${ids[0]}`)).status, 404);
  const shares = await zac.get(`/api/albums/${album.id}/shares`);
  assert.equal(shares.members.length, 0); assert.equal(shares.owner.username, 'zac');
});

test('sessions: list devices, sign out one or all others', async () => {
  const phone = client();
  await phone.json('POST', '/api/auth/login', { username: 'zac', password: 'password123' });
  const { sessions } = await zac.get('/api/me/sessions');
  assert.ok(sessions.length >= 2);
  assert.equal(sessions.filter((s) => s.current).length, 1);
  const other = sessions.find((s) => !s.current);
  assert.match(other.id, /^[0-9a-f]{16}$/);
  assert.equal((await sam.json('DELETE', `/api/me/sessions/${other.id}`)).status, 404, "can't end someone else's session");
  assert.equal((await zac.json('DELETE', `/api/me/sessions/${other.id}`)).status, 200);
  await phone.json('POST', '/api/auth/login', { username: 'zac', password: 'password123' });
  await zac.post('/api/me/sessions/sign-out-others');
  assert.equal((await phone.json('GET', '/api/me')).status, 401);
  assert.equal((await zac.get('/api/me/sessions')).sessions.length, 1);
  // Nothing mounted yet: the picker gets a 'missing' answer it can explain, not an error.
  const pick = await zac.json('GET', `/api/drives/folders?path=${encodeURIComponent(process.env.PICTURD_DRIVES_ROOT)}`);
  assert.equal(pick.status, 200);
  assert.equal(pick.body.missing, true);
  assert.deepEqual(pick.body.folders, []);
  const srv = await zac.get('/api/server');
  assert.equal(srv.version, require('../package.json').version);
  assert.equal((await sam.json('GET', '/api/server')).status, 403);
});

test('profile: settings, display name, password change', async () => {
  const me = (await sam.json('PATCH', '/api/me', { display_name: 'Samantha', color: '#7a5cc2', settings: { theme: 'dark', tileSize: 9999 } })).body;
  assert.equal(me.display_name, 'Samantha');
  assert.deepEqual(me.settings, { theme: 'dark', tileSize: 400 });
  assert.equal((await sam.json('PATCH', '/api/me', { current_password: 'wrong', new_password: 'newpassword' })).status, 400);
  const otherDevice = client();
  await otherDevice.json('POST', '/api/auth/login', { username: 'sam', password: 'password456' });
  assert.equal((await otherDevice.json('GET', '/api/me')).status, 200);
  assert.equal((await sam.json('PATCH', '/api/me', { current_password: 'password456', new_password: 'newpassword' })).status, 200);
  assert.equal((await otherDevice.json('GET', '/api/me')).status, 401, 'other devices are signed out');
  assert.equal((await sam.json('GET', '/api/me')).status, 200, 'this device stays signed in');
  const fresh = client();
  assert.equal((await fresh.json('POST', '/api/auth/login', { username: 'sam', password: 'newpassword' })).status, 200);
});

test('deleting a user removes their library; admins cannot delete themselves', async () => {
  const users = (await zac.get('/api/users')).users;
  const samId = users.find((u) => u.username === 'sam').id;
  const zacCount = (await zac.get('/api/photos')).photos.length;
  assert.equal((await zac.json('DELETE', `/api/users/${users.find((u) => u.username === 'zac').id}`)).status, 400);
  assert.equal((await zac.json('DELETE', `/api/users/${samId}`)).status, 200);
  assert.equal((await sam.json('GET', '/api/photos')).status, 401, 'their sessions are gone');
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'originals', `u${samId}`)), false);
  assert.equal((await zac.get('/api/photos')).photos.length, zacCount, "other libraries are untouched");
});

test('timeline month counts follow edits (cached until the library changes)', async () => {
  const before = await zac.get('/api/timeline');
  assert.equal(before.total, (await zac.get('/api/photos?limit=500')).photos.length);
  const p = (await zac.get('/api/photos?limit=1')).photos[0];
  const month = p.taken_at.slice(0, 7);
  assert.deepEqual(await zac.get('/api/timeline'), before, 'unchanged library, same answer');
  await zac.json('PATCH', `/api/photos/${p.id}`, { taken_at: '1999-12-31T23:00' });
  const after = await zac.get('/api/timeline');
  assert.equal(after.months.find((m) => m.month === '1999-12')?.count, 1, 'moved item shows in its new month');
  assert.equal(after.months.find((m) => m.month === month)?.count || 0, (before.months.find((m) => m.month === month)?.count || 0) - 1);
  await zac.json('PATCH', `/api/photos/${p.id}`, { taken_at: p.taken_at.slice(0, 16) });
});

test('JSON and the app files are sent gzipped; the app files revalidate with an ETag', async () => {
  const r = await zac.req('GET', '/api/photos?limit=50');
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.ok((await r.json()).photos.length > 0, 'still readable JSON');
  const small = await zac.req('GET', '/api/auth/state');
  assert.equal(small.headers.get('content-encoding'), null, 'tiny bodies are not worth compressing');
  const js = await fetch(`${base}/app.js`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(js.headers.get('content-encoding'), 'gzip');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  assert.ok((await js.text()).includes('function'), 'decodes to the script');
  const again = await fetch(`${base}/app.js`, { headers: { 'accept-encoding': 'gzip', 'if-none-match': js.headers.get('etag') } });
  assert.equal(again.status, 304);
  const plain = await fetch(`${base}/app.js`, { headers: { 'accept-encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null, 'clients without gzip get the plain file');
  assert.equal((await zac.req('GET', `/media/thumb/${(await zac.get('/api/photos?limit=1')).photos[0].id}`)).headers.get('content-encoding'), null, 'images are left alone');
});

test('logout ends the session; SPA fallback serves index.html', async () => {
  await zac.post('/api/auth/logout');
  assert.equal((await zac.json('GET', '/api/photos')).status, 401);
  assert.match(await (await fetch(`${base}/albums`)).text(), /Picturd/);
  // After an update, browsers must load the new script, not a cached old one.
  const page = await fetch(`${base}/`);
  const v = require('../package.json').version;
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const html = await page.text();
  assert.ok(html.includes(`/app.js?v=${v}`) && html.includes(`/app.css?v=${v}`));
  assert.equal((await fetch(`${base}/app.js?v=${v}`)).headers.get('cache-control'), 'no-cache');
});
