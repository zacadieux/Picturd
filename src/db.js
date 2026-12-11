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
// WAL with synchronous=NORMAL is SQLite's recommended pairing: no corruption on a crash, and a
// commit no longer waits for a disk flush, which made drive scans and big uploads slow.
db.pragma('synchronous = NORMAL');
db.pragma('temp_store = MEMORY');
db.pragma('cache_size = -32000'); // 32 MB page cache (default is 2 MB)

const SCHEMA_VERSION = 9;

const PHOTOS_TABLE = `
CREATE TABLE photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL DEFAULT 'image',   -- 'image' | 'video'
  stored_name TEXT NOT NULL,                  -- path under originals/; derivatives use the same stem
  original_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  width INTEGER,
  height INTEGER,
  duration REAL,                              -- seconds, videos only
  video_codec TEXT,
  taken_at TEXT NOT NULL,                     -- naive local ISO timestamp
  taken_at_source TEXT NOT NULL,              -- 'exif' | 'metadata' | 'file' | 'manual'
  camera TEXT,
  lens TEXT,
  iso INTEGER,
  aperture REAL,
  exposure TEXT,
  focal_length REAL,
  latitude REAL,
  longitude REAL,
  sha256 TEXT NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, sha256)
)`;

function migrateV2() {
  const version = db.pragma('user_version', { simple: true });
  if (version >= 2) return;
  const hasPhotos = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='photos'").get();

  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '#1f7a78',
    settings TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  const tx = db.transaction(() => {
    if (!hasPhotos) {
      db.exec(PHOTOS_TABLE);
      db.exec(`CREATE TABLE albums (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE album_photos (
        album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
        photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
        added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (album_id, photo_id)
      );`);
    } else {
      // v1 -> v2: photos gain owner + video columns, and dedupe becomes per user.
      // Rows keep user_id NULL until the first account is created, which then claims them.
      // Standard SQLite table rebuild: create new, copy, drop old, rename new (keeps child FKs pointing at "photos").
      db.exec(PHOTOS_TABLE.replace('CREATE TABLE photos', 'CREATE TABLE photos_v2'));
      db.exec(`INSERT INTO photos_v2 (id, stored_name, original_name, mime, size, width, height, taken_at, taken_at_source,
          camera, lens, iso, aperture, exposure, focal_length, latitude, longitude, sha256, favorite, uploaded_at)
        SELECT id, stored_name, original_name, mime, size, width, height, taken_at, taken_at_source,
          camera, lens, iso, aperture, exposure, focal_length, latitude, longitude, sha256, favorite, uploaded_at FROM photos`);
      db.exec('DROP INDEX IF EXISTS idx_photos_taken; DROP INDEX IF EXISTS idx_photos_name; DROP TABLE photos');
      db.exec('ALTER TABLE photos_v2 RENAME TO photos');
      db.exec('ALTER TABLE albums ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
      // v1 kept derivatives as <sha256>.webp; v2 names them after stored_name.
      for (const p of db.prepare('SELECT stored_name, sha256 FROM photos').all()) {
        for (const dir of [DIRS.thumbs, DIRS.previews]) {
          const from = path.join(dir, `${p.sha256}.webp`);
          const to = path.join(dir, p.stored_name.replace(/\.[^./]+$/, '') + '.webp');
          if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); }
        }
      }
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_photos_user_taken ON photos(user_id, taken_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_albums_user ON albums(user_id);
      CREATE INDEX IF NOT EXISTS idx_album_photos_photo ON album_photos(photo_id);
    `);
    db.pragma('user_version = 2');
  });
  // Table rebuilds need FK enforcement off; the pragma is ignored inside a transaction.
  db.pragma('foreign_keys = OFF');
  try { tx(); } finally { db.pragma('foreign_keys = ON'); }
}

// v2 -> v3: drives (folders indexed in place), per-user drive access, per-user favorites.
function migrateV3() {
  if (db.pragma('user_version', { simple: true }) >= 3) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 1,
        scan_interval_min INTEGER NOT NULL DEFAULT 360,   -- 0 = manual only
        last_scan_at TEXT,
        last_scan_status TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE source_access (
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (source_id, user_id)
      );
      CREATE INDEX idx_source_access_user ON source_access(user_id);
      CREATE TABLE favorites (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, photo_id)
      );
      CREATE INDEX idx_favorites_photo ON favorites(photo_id);
      ALTER TABLE photos ADD COLUMN source_id INTEGER REFERENCES sources(id) ON DELETE CASCADE;
      ALTER TABLE photos ADD COLUMN rel_path TEXT;          -- path inside the drive
      ALTER TABLE photos ADD COLUMN file_mtime REAL;        -- for change detection on rescans
      CREATE UNIQUE INDEX idx_photos_source_path ON photos(source_id, rel_path) WHERE source_id IS NOT NULL;
      CREATE INDEX idx_photos_source_taken ON photos(source_id, taken_at DESC, id DESC) WHERE source_id IS NOT NULL;
      INSERT INTO favorites (user_id, photo_id) SELECT user_id, id FROM photos WHERE favorite = 1 AND user_id IS NOT NULL;
    `);
    db.pragma('user_version = 3');
  })();
}

// v3 -> v4: trash (soft delete for uploads) and device names for signed-in sessions.
function migrateV4() {
  if (db.pragma('user_version', { simple: true }) >= 4) return;
  db.transaction(() => {
    db.exec(`
      ALTER TABLE photos ADD COLUMN deleted_at TEXT;      -- set when moved to the trash
      CREATE INDEX idx_photos_trash ON photos(user_id, deleted_at) WHERE deleted_at IS NOT NULL;
      ALTER TABLE sessions ADD COLUMN user_agent TEXT;
    `);
    db.pragma('user_version = 4');
  })();
}

// v4 -> v5: drives can put their photos into albums automatically.
// auto_albums remembers which album belongs to each (drive, user, folder) so rescans add to it,
// and the newest photo already added, so photos someone removed from the album stay removed.
function migrateV5() {
  if (db.pragma('user_version', { simple: true }) >= 5) return;
  db.transaction(() => {
    db.exec(`
      ALTER TABLE sources ADD COLUMN auto_album TEXT;     -- NULL | 'drive' | 'folders'
      CREATE TABLE auto_albums (
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        folder TEXT NOT NULL DEFAULT '',                  -- '' = whole drive; '.' = files at the drive's top level
        album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,  -- NULL once the user deletes the album
        last_photo_id INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (source_id, user_id, folder)
      );
    `);
    db.pragma('user_version = 5');
  })();
}

migrateV2();
migrateV3();
migrateV4();
migrateV5();
// v5 -> v6: drives an admin opens for uploads (the folder must also be mounted writable).
if (db.pragma('user_version', { simple: true }) < 6) {
  db.transaction(() => {
    db.exec('ALTER TABLE sources ADD COLUMN allow_uploads INTEGER NOT NULL DEFAULT 0');
    db.pragma('user_version = 6');
  })();
}
// v6 -> v7: fingerprints for finding duplicates. qhash = same file (size plus its first and last
// 64 KB); phash = looks the same (a 64-bit difference hash of the thumbnail). Filled in at
// indexing time, and in the background for items indexed before v7.
if (db.pragma('user_version', { simple: true }) < 7) {
  db.transaction(() => {
    db.exec(`
      ALTER TABLE photos ADD COLUMN qhash TEXT;
      ALTER TABLE photos ADD COLUMN phash TEXT;
      CREATE INDEX idx_photos_qhash ON photos(qhash) WHERE qhash IS NOT NULL;
      CREATE TABLE duplicate_dismissals (           -- "these are not duplicates", per person
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        group_key TEXT NOT NULL,                     -- sorted photo ids of the group
        PRIMARY KEY (user_id, group_key)
      );
    `);
    db.pragma('user_version = 7');
  })();
}
// v7 -> v8: shared albums. Members can view, or also add their own photos (added_by).
if (db.pragma('user_version', { simple: true }) < 8) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE album_shares (
        album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        can_add INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (album_id, user_id)
      );
      CREATE INDEX idx_album_shares_user ON album_shares(user_id);
      ALTER TABLE album_photos ADD COLUMN added_by INTEGER REFERENCES users(id) ON DELETE CASCADE;  -- NULL = the album's owner
    `);
    db.pragma('user_version = 8');
  })();
}
// v8 -> v9: who moved an item to the trash. Admins can trash files on drives (user_id is NULL
// for those), so the trash shows what you deleted, not only what you uploaded.
if (db.pragma('user_version', { simple: true }) < 9) {
  db.transaction(() => {
    db.exec('ALTER TABLE photos ADD COLUMN deleted_by INTEGER');
    db.pragma('user_version = 9');
  })();
}
// The timeline mixes uploads and drives, so it pages through all photos by date. Without this
// index every page sorted the whole table (about 80 ms at 200k items; about 1 ms with it).
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_taken_all ON photos(taken_at DESC, id DESC)');
// The Videos page walks only the videos, newest first, instead of every item looking for them.
db.exec("CREATE INDEX IF NOT EXISTS idx_photos_videos ON photos(taken_at DESC, id DESC) WHERE media_type = 'video'");

// Changes whenever the database does: through this process (total_changes) or another one, such
// as `node src/import.js` (data_version). Cached query results compare it to know they are stale.
const changesStmt = db.prepare('SELECT total_changes() AS n');
const dbVersion = () => `${changesStmt.get().n}:${db.pragma('data_version', { simple: true })}`;

module.exports = { db, DIRS, dbVersion };
