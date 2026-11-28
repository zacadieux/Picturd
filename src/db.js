const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const DIRS = {
  root: DATA_DIR,
  originals: path.join(DATA_DIR, 'originals'),
  thumbs: path.join(DATA_DIR, 'thumbs'),
  previews: path.join(DATA_DIR, 'previews'),
  tmp: path.join(DATA_DIR, 'tmp'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'picturd.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stored_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  width INTEGER,
  height INTEGER,
  taken_at TEXT NOT NULL,          -- ISO 8601, local time of capture when known
  taken_at_source TEXT NOT NULL,   -- 'exif' | 'file'
  camera TEXT,
  lens TEXT,
  iso INTEGER,
  aperture REAL,
  exposure TEXT,
  focal_length REAL,
  latitude REAL,
  longitude REAL,
  sha256 TEXT NOT NULL UNIQUE,
  favorite INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_photos_taken ON photos(taken_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_photos_name ON photos(original_name);

CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS album_photos (
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (album_id, photo_id)
);
CREATE INDEX IF NOT EXISTS idx_album_photos_photo ON album_photos(photo_id);
`);

module.exports = { db, DIRS };
