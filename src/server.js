const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { db, DIRS } = require('./db');
const { ingestFile, removePhotoFiles, isSupported } = require('./ingest');
const { parseQuery } = require('./search');

const PORT = +process.env.PORT || 3000;
const PASSWORD = process.env.PICTURD_PASSWORD || '';
const MAX_UPLOAD_MB = +process.env.MAX_UPLOAD_MB || 200;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { req.body ??= {}; next(); });

// Optional single-password protection (HTTP Basic auth, any username).
if (PASSWORD) {
  const expected = crypto.createHash('sha256').update(PASSWORD).digest();
  app.use((req, res, next) => {
    if (req.path === '/healthz') return next();
    const hdr = req.headers.authorization || '';
    const [scheme, b64] = hdr.split(' ');
    if (scheme === 'Basic' && b64) {
      const pass = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
      const got = crypto.createHash('sha256').update(pass).digest();
      if (crypto.timingSafeEqual(got, expected)) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="Picturd"').status(401).send('Authentication required');
  });
}

app.get('/healthz', (req, res) => res.json({ ok: true }));

const upload = multer({
  dest: DIRS.tmp,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
});

function publicPhoto(p) {
  if (!p) return p;
  const { sha256, stored_name, ...rest } = p;
  return { ...rest, favorite: !!p.favorite };
}

// ---------- Photos ----------
app.post('/api/photos', upload.array('files', 500), async (req, res) => {
  const results = [];
  // multer gives filenames as latin1; decode to utf8
  const mtimes = [].concat(req.body?.lastModified || []);
  for (const [i, f] of (req.files || []).entries()) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const mtime = +mtimes[i] || undefined;
    const r = await ingestFile(f.path, name, { move: true, mtime });
    results.push({ status: r.status, name: r.name, error: r.error, photo: publicPhoto(r.photo) });
  }
  const albumId = +req.body?.albumId;
  if (albumId) {
    const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
    for (const r of results) if (r.photo) add.run(albumId, r.photo.id);
  }
  res.json({ results });
});

app.get('/api/photos', (req, res) => {
  const { where, params } = parseQuery(req.query.q);
  let join = '';
  if (req.query.album) { join = 'JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ?'; params.unshift(+req.query.album); }
  if (req.query.favorite === '1') where.push('favorite = 1');
  if (req.query.from) { where.push('taken_at >= ?'); params.push(req.query.from); }
  if (req.query.to) { where.push('taken_at < ?'); params.push(nextDay(req.query.to)); }
  // Cursor pagination over (taken_at DESC, id DESC)
  if (req.query.before) {
    const [t, id] = String(req.query.before).split('|');
    where.push('(taken_at < ? OR (taken_at = ? AND p.id < ?))'); params.push(t, t, +id);
  }
  const limit = Math.min(+req.query.limit || 200, 1000);
  const sql = `SELECT p.* FROM photos p ${join} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY taken_at DESC, p.id DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, limit + 1);
  const more = rows.length > limit;
  const photos = rows.slice(0, limit);
  const last = photos[photos.length - 1];
  res.json({ photos: photos.map(publicPhoto), next: more && last ? `${last.taken_at}|${last.id}` : null });
});

function nextDay(dateStr) {
  const d = new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(d)) return dateStr;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

app.get('/api/photos/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(+req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const albums = db.prepare('SELECT a.id, a.name FROM albums a JOIN album_photos ap ON ap.album_id = a.id WHERE ap.photo_id = ? ORDER BY a.name').all(p.id);
  res.json({ ...publicPhoto(p), albums });
});

app.patch('/api/photos/:id', (req, res) => {
  const id = +req.params.id;
  if (typeof req.body.favorite === 'boolean') db.prepare('UPDATE photos SET favorite = ? WHERE id = ?').run(req.body.favorite ? 1 : 0, id);
  if (typeof req.body.taken_at === 'string' && !isNaN(new Date(req.body.taken_at))) {
    db.prepare("UPDATE photos SET taken_at = ?, taken_at_source = 'manual' WHERE id = ?").run(req.body.taken_at.slice(0, 19), id);
  }
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  res.json(publicPhoto(p));
});

app.post('/api/photos/bulk', (req, res) => {
  const ids = (req.body.ids || []).map(Number).filter(Boolean);
  const action = req.body.action;
  if (action === 'delete') {
    const get = db.prepare('SELECT * FROM photos WHERE id = ?');
    const del = db.prepare('DELETE FROM photos WHERE id = ?');
    for (const id of ids) { const p = get.get(id); if (p) { del.run(id); removePhotoFiles(p); } }
  } else if (action === 'favorite' || action === 'unfavorite') {
    const st = db.prepare('UPDATE photos SET favorite = ? WHERE id = ?');
    db.transaction(() => ids.forEach((id) => st.run(action === 'favorite' ? 1 : 0, id)))();
  } else return res.status(400).json({ error: 'Unknown action' });
  res.json({ ok: true, count: ids.length });
});

app.delete('/api/photos/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(+req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM photos WHERE id = ?').run(p.id);
  removePhotoFiles(p);
  res.json({ ok: true });
});

// Months that have photos, for the timeline scrubber.
app.get('/api/timeline', (req, res) => {
  const rows = db.prepare("SELECT substr(taken_at,1,7) AS month, COUNT(*) AS count FROM photos GROUP BY month ORDER BY month DESC").all();
  res.json({ months: rows, total: rows.reduce((s, r) => s + r.count, 0) });
});

// ---------- Media ----------
const mediaCache = { maxAge: '30d', immutable: true };
function sendMedia(kind) {
  return (req, res) => {
    const p = db.prepare('SELECT stored_name, sha256, original_name FROM photos WHERE id = ?').get(+req.params.id);
    if (!p) return res.status(404).end();
    if (kind === 'original') {
      if (req.query.download) res.attachment(p.original_name);
      return res.sendFile(path.join(DIRS.originals, p.stored_name), mediaCache);
    }
    res.sendFile(path.join(kind === 'thumb' ? DIRS.thumbs : DIRS.previews, `${p.sha256}.webp`), mediaCache);
  };
}
app.get('/media/thumb/:id', sendMedia('thumb'));
app.get('/media/preview/:id', sendMedia('preview'));
app.get('/media/original/:id', sendMedia('original'));

// ---------- Albums ----------
const albumSelect = `
  SELECT a.*, COUNT(ap.photo_id) AS count,
    COALESCE(a.cover_photo_id, (SELECT ap2.photo_id FROM album_photos ap2 JOIN photos p2 ON p2.id = ap2.photo_id
      WHERE ap2.album_id = a.id ORDER BY p2.taken_at DESC LIMIT 1)) AS cover_id,
    MIN(p.taken_at) AS first_taken, MAX(p.taken_at) AS last_taken
  FROM albums a LEFT JOIN album_photos ap ON ap.album_id = a.id LEFT JOIN photos p ON p.id = ap.photo_id`;

app.get('/api/albums', (req, res) => {
  res.json({ albums: db.prepare(`${albumSelect} GROUP BY a.id ORDER BY a.created_at DESC`).all() });
});
app.get('/api/albums/:id', (req, res) => {
  const a = db.prepare(`${albumSelect} WHERE a.id = ? GROUP BY a.id`).get(+req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});
app.post('/api/albums', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare('INSERT INTO albums (name, description) VALUES (?, ?)').run(name.slice(0, 200), req.body.description || null);
  const ids = (req.body.photoIds || []).map(Number).filter(Boolean);
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  db.transaction(() => ids.forEach((id) => add.run(info.lastInsertRowid, id)))();
  res.json(db.prepare(`${albumSelect} WHERE a.id = ? GROUP BY a.id`).get(info.lastInsertRowid));
});
app.patch('/api/albums/:id', (req, res) => {
  const id = +req.params.id;
  if (typeof req.body.name === 'string' && req.body.name.trim()) db.prepare('UPDATE albums SET name = ? WHERE id = ?').run(req.body.name.trim().slice(0, 200), id);
  if ('description' in req.body) db.prepare('UPDATE albums SET description = ? WHERE id = ?').run(req.body.description || null, id);
  if ('cover_photo_id' in req.body) db.prepare('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(req.body.cover_photo_id || null, id);
  const a = db.prepare(`${albumSelect} WHERE a.id = ? GROUP BY a.id`).get(id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});
app.delete('/api/albums/:id', (req, res) => {
  db.prepare('DELETE FROM albums WHERE id = ?').run(+req.params.id);
  res.json({ ok: true });
});
app.post('/api/albums/:id/photos', (req, res) => {
  const albumId = +req.params.id;
  if (!db.prepare('SELECT 1 FROM albums WHERE id = ?').get(albumId)) return res.status(404).json({ error: 'Not found' });
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  const ids = (req.body.photoIds || []).map(Number).filter(Boolean);
  db.transaction(() => ids.forEach((id) => add.run(albumId, id)))();
  res.json({ ok: true });
});
app.post('/api/albums/:id/photos/remove', (req, res) => {
  const del = db.prepare('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?');
  const ids = (req.body.photoIds || []).map(Number).filter(Boolean);
  db.transaction(() => ids.forEach((id) => del.run(+req.params.id, id)))();
  res.json({ ok: true });
});

// ---------- Frontend ----------
const PUBLIC = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC, { index: false, maxAge: '1h' }));
app.get(/^\/(?!api|media).*/, (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.message });
});

// Clean leftovers from interrupted uploads.
for (const f of fs.readdirSync(DIRS.tmp)) fs.rmSync(path.join(DIRS.tmp, f), { force: true, recursive: true });

if (require.main === module) {
  app.listen(PORT, () => console.log(`Picturd listening on http://0.0.0.0:${PORT} (data: ${DIRS.root})${PASSWORD ? ' [password protected]' : ''}`));
}

module.exports = app;
