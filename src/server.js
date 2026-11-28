const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const { db, DIRS } = require('./db');
const { ingestFile, removePhotoFiles, derivativePath } = require('./ingest');
const { parseQuery } = require('./search');
const auth = require('./auth');

const PORT = +process.env.PORT || 3000;
const MAX_UPLOAD_MB = +process.env.MAX_UPLOAD_MB || 4096;

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? +process.env.TRUST_PROXY : process.env.TRUST_PROXY);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use(auth.sameOrigin);
app.use(auth.loadUser);

app.get('/healthz', (req, res) => res.json({ ok: true }));

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/i;
const COLORS = ['#1f7a78', '#c2453d', '#e07a2f', '#7a5cc2', '#2f6fd6', '#3f8f4a', '#b8407e', '#5d6b73'];
function validateNewUser(b) {
  if (!USERNAME_RE.test(b.username || '')) return 'Username must be 2 to 32 letters, numbers, dots, dashes or underscores';
  if (String(b.password || '').length < 8) return 'Password must be at least 8 characters';
  return null;
}
function insertUser({ username, display_name, password, is_admin }) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const info = db.prepare('INSERT INTO users (username, display_name, password_hash, is_admin, color) VALUES (?, ?, ?, ?, ?)')
    .run(username.trim(), String(display_name || username).trim().slice(0, 60), auth.hashPassword(password), is_admin ? 1 : 0, COLORS[count % COLORS.length]);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
}

// ---------- Auth ----------
app.get('/api/auth/state', (req, res) => {
  const setupNeeded = !db.prepare('SELECT 1 FROM users LIMIT 1').get();
  res.json({ setupNeeded, user: auth.publicUser(req.user) });
});

app.post('/api/auth/setup', (req, res) => {
  const create = db.transaction(() => {
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) return { error: 'Setup already done', code: 409 };
    const err = validateNewUser(req.body); if (err) return { error: err, code: 400 };
    const u = insertUser({ ...req.body, is_admin: true });
    // Claim a library left from Picturd v0.1 (no accounts back then).
    db.prepare('UPDATE photos SET user_id = ? WHERE user_id IS NULL').run(u.id);
    db.prepare('UPDATE albums SET user_id = ? WHERE user_id IS NULL').run(u.id);
    return { user: u };
  });
  const r = create();
  if (r.error) return res.status(r.code).json({ error: r.error });
  auth.createSession(res, req, r.user.id);
  res.json({ user: auth.publicUser(r.user) });
});

app.post('/api/auth/login', auth.loginLimiter, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(req.body.username || '').trim());
  if (!u || !auth.verifyPassword(String(req.body.password || ''), u.password_hash)) {
    req.countAttempt();
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  req.clearAttempts();
  auth.createSession(res, req, u.id);
  res.json({ user: auth.publicUser(u) });
});

app.post('/api/auth/logout', (req, res) => { auth.destroySession(req, res); res.json({ ok: true }); });

// Everything below needs a signed-in user.
app.use(['/api', '/media'], auth.requireUser);

// ---------- Profile ----------
function userStats(uid) {
  return db.prepare(`SELECT COUNT(*) FILTER (WHERE media_type = 'image') AS photos, COUNT(*) FILTER (WHERE media_type = 'video') AS videos,
    IFNULL(SUM(size), 0) AS bytes, (SELECT COUNT(*) FROM albums WHERE user_id = ?) AS albums FROM photos WHERE user_id = ?`).get(uid, uid);
}
app.get('/api/me', (req, res) => res.json({ ...auth.publicUser(req.user), stats: userStats(req.user.id) }));
app.patch('/api/me', (req, res) => {
  const b = req.body, id = req.user.id;
  if (typeof b.display_name === 'string' && b.display_name.trim()) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(b.display_name.trim().slice(0, 60), id);
  if (typeof b.color === 'string' && /^#[0-9a-f]{6}$/i.test(b.color)) db.prepare('UPDATE users SET color = ? WHERE id = ?').run(b.color, id);
  if (b.settings && typeof b.settings === 'object') {
    const cur = auth.publicUser(req.user).settings;
    const next = { ...cur };
    if (['system', 'light', 'dark'].includes(b.settings.theme)) next.theme = b.settings.theme;
    if (Number.isFinite(b.settings.tileSize)) next.tileSize = Math.max(100, Math.min(400, Math.round(b.settings.tileSize)));
    db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(next), id);
  }
  if (b.new_password !== undefined) {
    if (!auth.verifyPassword(String(b.current_password || ''), req.user.password_hash)) return res.status(400).json({ error: 'Current password is wrong' });
    if (String(b.new_password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(b.new_password), id);
  }
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.json({ ...auth.publicUser(u), stats: userStats(id) });
});

// ---------- User management (admins) ----------
app.get('/api/users', auth.requireAdmin, (req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY created_at').all();
  res.json({ users: users.map((u) => ({ ...auth.publicUser(u), stats: userStats(u.id) })) });
});
app.post('/api/users', auth.requireAdmin, (req, res) => {
  const err = validateNewUser(req.body); if (err) return res.status(400).json({ error: err });
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(req.body.username.trim())) return res.status(409).json({ error: 'That username is taken' });
  const u = insertUser({ ...req.body, is_admin: !!req.body.is_admin });
  res.json({ ...auth.publicUser(u), stats: userStats(u.id) });
});
app.patch('/api/users/:id', auth.requireAdmin, (req, res) => {
  const id = +req.params.id;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body.is_admin === 'boolean') {
    if (id === req.user.id && !req.body.is_admin) return res.status(400).json({ error: "You can't remove your own admin rights" });
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(req.body.is_admin ? 1 : 0, id);
  }
  if (req.body.password !== undefined) {
    if (String(req.body.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(req.body.password), id);
    if (id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // sign them out everywhere
  }
  if (typeof req.body.display_name === 'string' && req.body.display_name.trim()) db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(req.body.display_name.trim().slice(0, 60), id);
  res.json({ ...auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)), stats: userStats(id) });
});
app.delete('/api/users/:id', auth.requireAdmin, (req, res) => {
  const id = +req.params.id;
  if (id === req.user.id) return res.status(400).json({ error: "You can't delete your own account" });
  const photos = db.prepare('SELECT stored_name FROM photos WHERE user_id = ?').all(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id); // cascades to photos, albums, sessions
  photos.forEach(removePhotoFiles);
  fs.rmSync(path.join(DIRS.originals, `u${id}`), { recursive: true, force: true });
  fs.rmSync(path.join(DIRS.thumbs, `u${id}`), { recursive: true, force: true });
  fs.rmSync(path.join(DIRS.previews, `u${id}`), { recursive: true, force: true });
  res.json({ ok: true });
});

// ---------- Photos & videos ----------
const upload = multer({ dest: DIRS.tmp, limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 } });

function publicPhoto(p) {
  if (!p) return p;
  const { sha256, stored_name, user_id, ...rest } = p;
  return { ...rest, favorite: !!p.favorite };
}
const ownPhoto = (req, id) => db.prepare('SELECT * FROM photos WHERE id = ? AND user_id = ?').get(+id, req.user.id);
const ownAlbum = (req, id) => db.prepare('SELECT * FROM albums WHERE id = ? AND user_id = ?').get(+id, req.user.id);
const ownIds = (req, ids) => {
  const st = db.prepare('SELECT id FROM photos WHERE id = ? AND user_id = ?');
  return (ids || []).map(Number).filter((id) => id && st.get(id, req.user.id));
};

app.post('/api/photos', upload.array('files', 500), async (req, res) => {
  const results = [];
  const mtimes = [].concat(req.body?.lastModified || []);
  for (const [i, f] of (req.files || []).entries()) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const r = await ingestFile(f.path, name, { userId: req.user.id, move: true, mtime: +mtimes[i] || undefined });
    results.push({ status: r.status, name: r.name, error: r.error, photo: publicPhoto(r.photo) });
  }
  const album = req.body?.albumId && ownAlbum(req, req.body.albumId);
  if (album) {
    const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
    for (const r of results) if (r.photo) add.run(album.id, r.photo.id);
  }
  res.json({ results });
});

app.get('/api/photos', (req, res) => {
  const { where, params } = parseQuery(req.query.q);
  where.unshift('p.user_id = ?'); params.unshift(req.user.id);
  let join = '';
  if (req.query.album) { join = 'JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ?'; params.unshift(+req.query.album); }
  if (req.query.favorite === '1') where.push('favorite = 1');
  if (req.query.type === 'video' || req.query.type === 'image') { where.push('media_type = ?'); params.push(req.query.type); }
  if (req.query.from) { where.push('taken_at >= ?'); params.push(req.query.from); }
  if (req.query.to) { where.push('taken_at < ?'); params.push(nextDay(req.query.to)); }
  if (req.query.before) {
    const [t, id] = String(req.query.before).split('|');
    where.push('(taken_at < ? OR (taken_at = ? AND p.id < ?))'); params.push(t, t, +id || 0);
  }
  const limit = Math.min(+req.query.limit || 200, 2000);
  const sql = `SELECT p.* FROM photos p ${join} WHERE ${where.join(' AND ')} ORDER BY taken_at DESC, p.id DESC LIMIT ?`;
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
  const p = ownPhoto(req, req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const albums = db.prepare('SELECT a.id, a.name FROM albums a JOIN album_photos ap ON ap.album_id = a.id WHERE ap.photo_id = ? ORDER BY a.name').all(p.id);
  res.json({ ...publicPhoto(p), albums });
});

app.patch('/api/photos/:id', (req, res) => {
  const p = ownPhoto(req, req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body.favorite === 'boolean') db.prepare('UPDATE photos SET favorite = ? WHERE id = ?').run(req.body.favorite ? 1 : 0, p.id);
  if (typeof req.body.taken_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(req.body.taken_at)) {
    db.prepare("UPDATE photos SET taken_at = ?, taken_at_source = 'manual' WHERE id = ?").run(req.body.taken_at.slice(0, 19).padEnd(19, ':00'), p.id);
  }
  res.json(publicPhoto(ownPhoto(req, p.id)));
});

app.post('/api/photos/bulk', (req, res) => {
  const ids = ownIds(req, req.body.ids);
  const action = req.body.action;
  if (action === 'delete') {
    const get = db.prepare('SELECT * FROM photos WHERE id = ?');
    const del = db.prepare('DELETE FROM photos WHERE id = ?');
    for (const id of ids) { const p = get.get(id); del.run(id); removePhotoFiles(p); }
  } else if (action === 'favorite' || action === 'unfavorite') {
    const st = db.prepare('UPDATE photos SET favorite = ? WHERE id = ?');
    db.transaction(() => ids.forEach((id) => st.run(action === 'favorite' ? 1 : 0, id)))();
  } else return res.status(400).json({ error: 'Unknown action' });
  res.json({ ok: true, count: ids.length });
});

app.delete('/api/photos/:id', (req, res) => {
  const p = ownPhoto(req, req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM photos WHERE id = ?').run(p.id);
  removePhotoFiles(p);
  res.json({ ok: true });
});

// Months that have items, for the timeline scrubber.
app.get('/api/timeline', (req, res) => {
  const rows = db.prepare("SELECT substr(taken_at,1,7) AS month, COUNT(*) AS count FROM photos WHERE user_id = ? GROUP BY month ORDER BY month DESC").all(req.user.id);
  res.json({ months: rows, total: rows.reduce((s, r) => s + r.count, 0) });
});

// ---------- Media ----------
const mediaCache = { maxAge: '30d', headers: { 'Cache-Control': 'private, max-age=2592000, immutable' } };
function sendMedia(kind) {
  return (req, res) => {
    const p = ownPhoto(req, req.params.id);
    if (!p) return res.status(404).end();
    if (kind === 'original') {
      if (req.query.download) res.attachment(p.original_name);
      res.type(p.mime || 'application/octet-stream');
      return res.sendFile(path.join(DIRS.originals, p.stored_name), mediaCache); // supports Range for video seeking
    }
    res.sendFile(derivativePath(kind, p.stored_name), mediaCache, (err) => { if (err && !res.headersSent) res.status(404).end(); });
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
const getAlbum = (req, id) => db.prepare(`${albumSelect} WHERE a.id = ? AND a.user_id = ? GROUP BY a.id`).get(+id, req.user.id);

app.get('/api/albums', (req, res) => {
  res.json({ albums: db.prepare(`${albumSelect} WHERE a.user_id = ? GROUP BY a.id ORDER BY a.created_at DESC`).all(req.user.id) });
});
app.get('/api/albums/:id', (req, res) => {
  const a = getAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});
app.post('/api/albums', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare('INSERT INTO albums (user_id, name, description) VALUES (?, ?, ?)').run(req.user.id, name.slice(0, 200), req.body.description || null);
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  const ids = ownIds(req, req.body.photoIds);
  db.transaction(() => ids.forEach((id) => add.run(info.lastInsertRowid, id)))();
  res.json(getAlbum(req, info.lastInsertRowid));
});
app.patch('/api/albums/:id', (req, res) => {
  const a = ownAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body.name === 'string' && req.body.name.trim()) db.prepare('UPDATE albums SET name = ? WHERE id = ?').run(req.body.name.trim().slice(0, 200), a.id);
  if ('description' in req.body) db.prepare('UPDATE albums SET description = ? WHERE id = ?').run(req.body.description || null, a.id);
  if ('cover_photo_id' in req.body) {
    const cover = req.body.cover_photo_id ? ownIds(req, [req.body.cover_photo_id])[0] || null : null;
    db.prepare('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(cover, a.id);
  }
  res.json(getAlbum(req, a.id));
});
app.delete('/api/albums/:id', (req, res) => {
  db.prepare('DELETE FROM albums WHERE id = ? AND user_id = ?').run(+req.params.id, req.user.id);
  res.json({ ok: true });
});
app.post('/api/albums/:id/photos', (req, res) => {
  const a = ownAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  const ids = ownIds(req, req.body.photoIds);
  db.transaction(() => ids.forEach((id) => add.run(a.id, id)))();
  res.json({ ok: true });
});
app.post('/api/albums/:id/photos/remove', (req, res) => {
  const a = ownAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  const del = db.prepare('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?');
  db.transaction(() => (req.body.photoIds || []).map(Number).forEach((id) => del.run(a.id, id)))();
  res.json({ ok: true });
});

// ---------- Frontend ----------
const PUBLIC = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC, { index: false, maxAge: '1h' }));
app.get(/^\/(?!api|media).*/, (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `File is larger than ${MAX_UPLOAD_MB} MB` : err.message });
});

for (const f of fs.readdirSync(DIRS.tmp)) fs.rmSync(path.join(DIRS.tmp, f), { force: true, recursive: true });
db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());

if (require.main === module) {
  app.listen(PORT, () => console.log(`Picturd listening on http://0.0.0.0:${PORT} (data: ${DIRS.root})`));
}

module.exports = app;
