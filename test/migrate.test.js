// A v0.1 library (no accounts) is upgraded in place and claimed by the first account.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

test('v0.1 database migrates and is claimed on setup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-mig-'));
  fs.mkdirSync(path.join(dir, 'originals', '2023-07'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'thumbs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'originals', '2023-07', 'abc.jpg'), 'x');
  fs.writeFileSync(path.join(dir, 'thumbs', 'deadbeef.webp'), 't');
  const old = new Database(path.join(dir, 'picturd.db'));
  old.exec(`
    CREATE TABLE photos (id INTEGER PRIMARY KEY AUTOINCREMENT, stored_name TEXT NOT NULL, original_name TEXT NOT NULL, mime TEXT, size INTEGER,
      width INTEGER, height INTEGER, taken_at TEXT NOT NULL, taken_at_source TEXT NOT NULL, camera TEXT, lens TEXT, iso INTEGER, aperture REAL,
      exposure TEXT, focal_length REAL, latitude REAL, longitude REAL, sha256 TEXT NOT NULL UNIQUE, favorite INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT 'x');
    CREATE TABLE albums (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT,
      cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT 'x');
    CREATE TABLE album_photos (album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
      photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE, added_at TEXT NOT NULL DEFAULT 'x', PRIMARY KEY (album_id, photo_id));
    INSERT INTO photos (stored_name, original_name, taken_at, taken_at_source, sha256) VALUES ('2023-07/abc.jpg', 'a.jpg', '2023-07-01T10:00:00', 'exif', 'deadbeef');
    INSERT INTO albums (name) VALUES ('Old album');
    INSERT INTO album_photos (album_id, photo_id) VALUES (1, 1);`);
  old.close();

  process.env.DATA_DIR = dir;
  const app = require('../src/server');
  const { db } = require('../src/db');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.ok(fs.existsSync(path.join(dir, 'thumbs', '2023-07', 'abc.webp')), 'thumbnail renamed to the new scheme');

  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'password123' }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const photos = await (await fetch(`${base}/api/photos`, { headers: { cookie } })).json();
  assert.equal(photos.photos.length, 1);
  const albums = await (await fetch(`${base}/api/albums`, { headers: { cookie } })).json();
  assert.equal(albums.albums[0].count, 1);
  assert.equal((await fetch(`${base}/media/thumb/1`, { headers: { cookie } })).status, 200);
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
