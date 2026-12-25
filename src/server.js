const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const { db, DIRS, dbVersion } = require('./db');
const { ingestFile, ingestToDrive, removePhotoFiles, derivativePath, indexDriveFile, pickDriveName, moveInto } = require('./ingest');
const { renderEdited } = require('./edit');
const drives = require('./drives');
const { parseQuery } = require('./search');
const auth = require('./auth');
const { planZip, streamZip } = require('./zip');
const dupes = require('./dupes');
const { gzipResponses, staticGzip } = require('./compress');
const updater = require('./updater');
const backup = require('./backup');
const libcheck = require('./libcheck');

const PORT = +process.env.PORT || 3000;
// Subquery: ids of enabled drives a user (bound parameter) can see.
const ACCESSIBLE_SOURCES = `SELECT sa.source_id FROM source_access sa JOIN sources s2 ON s2.id = sa.source_id WHERE sa.user_id = ? AND s2.enabled = 1`;
const MAX_UPLOAD_MB = +process.env.MAX_UPLOAD_MB || 4096;
// Deleted uploads stay in the trash this many days, then are removed for good.
const TRASH_DAYS = Math.max(1, +process.env.TRASH_DAYS || 30);
const VERSION = require('../package.json').version;

const app = express();
app.disable('x-powered-by');
// Behind a reverse proxy (Nginx Proxy Manager, Traefik, Caddy, a Cloudflare tunnel) every request
// arrives from the proxy, so without trusting it all sign-ins shared one rate limit (10 wrong
// passwords from anyone locked everyone out) and cookies weren't marked Secure. By default Picturd
// trusts a proxy on this machine or a private network, which is where Docker puts one.
// TRUST_PROXY overrides it: a hop count (1), addresses or subnets, or "off".
const TRUST_DEFAULT = 'loopback, linklocal, uniquelocal';
const trustProxy = (() => {
  const v = String(process.env.TRUST_PROXY || '').trim();
  if (!v) return TRUST_DEFAULT;
  if (/^(off|false|no|none)$/i.test(v)) return false;
  if (/^(true|yes|on)$/i.test(v)) return true;
  return /^\d+$/.test(v) ? +v : v;
})();
app.set('trust proxy', trustProxy);
// Settings > Server warns when a proxy's headers arrive from an address Picturd doesn't trust.
const proxySeen = { untrusted_at: null, untrusted_from: null, trusted_at: null };
app.use((req, res, next) => {
  if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto']) {
    const from = req.socket.remoteAddress;
    if (app.get('trust proxy fn')(from, 0)) proxySeen.trusted_at = Date.now();
    else { proxySeen.untrusted_at = Date.now(); proxySeen.untrusted_from = from; }
  }
  next();
});
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'", 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(gzipResponses);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use(auth.sameOrigin);
app.use(auth.loadUser);

// The version lets the web page notice when an update has restarted the server.
app.get('/healthz', (req, res) => res.json({ ok: true, version: VERSION }));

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
  const ok = auth.verifyPassword(String(req.body.password || ''), u?.password_hash); // always hashes, even for unknown names
  if (!u || !ok) {
    req.countAttempt();
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  req.clearAttempts();
  auth.createSession(res, req, u.id);
  res.json({ user: auth.publicUser(u) });
});

// The Android app signs in here and gets a long-lived token for background backups.
app.post('/api/auth/device', auth.loginLimiter, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(req.body.username || '').trim());
  const ok = auth.verifyPassword(String(req.body.password || ''), u?.password_hash);
  if (!u || !ok) {
    req.countAttempt();
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  req.clearAttempts();
  res.json({ ...auth.createDeviceToken(u.id, req.body.device), user: auth.publicUser(u), version: VERSION });
});

app.post('/api/auth/logout', (req, res) => { auth.destroySession(req, res); res.json({ ok: true }); });

// Everything below needs a signed-in user.
app.use(['/api', '/media'], auth.requireUser);

// ---------- Profile ----------
// Answers that only change with the database, kept until it does (dbVersion), per key.
const memoCache = new Map();
function memo(key, fn) {
  const version = dbVersion(), hit = memoCache.get(key);
  if (hit?.version === version) return hit.value;
  if (memoCache.size > 500) memoCache.clear();
  const value = fn();
  memoCache.set(key, { version, value });
  return value;
}
// Counting a big library takes tens of ms, so the answer is kept until the database changes.
const statsCache = new Map();
function userStats(uid) {
  const version = dbVersion(), hit = statsCache.get(uid);
  if (hit?.version === version) return hit.stats;
  if (statsCache.size > 200) statsCache.clear();
  const stats = countUserStats(uid);
  statsCache.set(uid, { version, stats });
  return stats;
}
function countUserStats(uid) {
  const own = db.prepare(`SELECT COUNT(*) FILTER (WHERE media_type = 'image') AS photos, COUNT(*) FILTER (WHERE media_type = 'video') AS videos,
    IFNULL(SUM(size), 0) AS bytes, (SELECT COUNT(*) FROM albums WHERE user_id = ?) AS albums FROM photos WHERE user_id = ? AND deleted_at IS NULL`).get(uid, uid);
  const drive = db.prepare(`SELECT COUNT(*) AS n FROM photos WHERE source_id IN (${ACCESSIBLE_SOURCES})`).get(uid);
  const trash = db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(size), 0) AS bytes FROM photos p WHERE ${MY_TRASH}`).get(uid, uid);
  return { ...own, drive_items: drive.n, trash: trash.n, trash_bytes: trash.bytes };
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
    for (const k of ['timelineDrives', 'autoplay', 'confirmDelete']) if (typeof b.settings[k] === 'boolean') next[k] = b.settings[k];
    if (['timeline', 'albums', 'favorites', 'videos'].includes(b.settings.startPage)) next.startPage = b.settings.startPage;
    db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(next), id);
  }
  if (b.new_password !== undefined) {
    if (!auth.verifyPassword(String(b.current_password || ''), req.user.password_hash)) return res.status(400).json({ error: 'Current password is wrong' });
    if (String(b.new_password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(b.new_password), id);
    auth.destroyOtherSessions(req, id); // sign out other devices, keep this one
  }
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.json({ ...auth.publicUser(u), stats: userStats(id) });
});

// Signed-in devices.
app.get('/api/me/sessions', (req, res) => res.json({ sessions: auth.listSessions(req, req.user.id) }));
app.post('/api/me/sessions/sign-out-others', (req, res) => { auth.destroyOtherSessions(req, req.user.id); res.json({ sessions: auth.listSessions(req, req.user.id) }); });
app.delete('/api/me/sessions/:id', (req, res) => {
  if (!auth.destroySessionById(req.user.id, req.params.id)) return res.status(404).json({ error: 'Not found' });
  res.json({ sessions: auth.listSessions(req, req.user.id) });
});

// Server overview for the admin settings page.
app.get('/api/server', auth.requireAdmin, (req, res) => {
  let disk = null;
  try { const s = fs.statfsSync(DIRS.root); disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch {}
  const totals = db.prepare(`SELECT COUNT(*) FILTER (WHERE source_id IS NULL) AS uploads, COUNT(*) FILTER (WHERE source_id IS NOT NULL) AS drive_items,
    IFNULL(SUM(size) FILTER (WHERE source_id IS NULL), 0) AS upload_bytes FROM photos`).get();
  res.json({
    version: VERSION, node: process.version, data_dir: DIRS.root, drive_roots: drives.ROOTS, trash_days: TRASH_DAYS,
    max_upload_mb: MAX_UPLOAD_MB, disk, ...totals,
    proxy: {
      setting: process.env.TRUST_PROXY || null, default: TRUST_DEFAULT, secure: req.secure,
      // Proxy headers from an untrusted address in the last day: client IPs and HTTPS aren't seen.
      untrusted: proxySeen.untrusted_at && Date.now() - proxySeen.untrusted_at < 864e5 ? { at: new Date(proxySeen.untrusted_at).toISOString(), from: proxySeen.untrusted_from } : null,
      trusted_at: proxySeen.trusted_at && new Date(proxySeen.trusted_at).toISOString(),
    },
    users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    // Recent writes sit in picturd.db-wal until SQLite folds them in, so count both files.
    db_bytes: ['', '-wal'].reduce((n, ext) => { try { return n + fs.statSync(path.join(DIRS.root, `picturd.db${ext}`)).size; } catch { return n; } }, 0) || null,
  });
});

// ---------- Database backups and library check (admins) ----------
app.get('/api/backups', auth.requireAdmin, (req, res) => res.json(backup.status()));
app.post('/api/backups', auth.requireAdmin, async (req, res) => {
  try { await backup.run(); res.json(backup.status()); }
  catch (e) { res.status(e.status || 500).json({ error: `The backup didn't work: ${e.message}` }); }
});
// A copy holds every account's password hash (scrypt), so only admins can download one.
app.get('/api/backups/:name', auth.requireAdmin, (req, res) => {
  const file = backup.filePath(req.params.name);
  if (!file) return res.status(404).json({ error: 'Not found' });
  res.download(file, req.params.name);
});
app.get('/api/library-check', auth.requireAdmin, (req, res) => res.json(libcheck.status()));
app.post('/api/library-check', auth.requireAdmin, async (req, res) => res.json(await libcheck.run(originalPath)));
// Uploads whose original file is gone go to their owner's trash, where they can still be restored.
app.post('/api/library-check/trash', auth.requireAdmin, (req, res) => {
  const get = db.prepare('SELECT * FROM photos WHERE id = ? AND source_id IS NULL AND deleted_at IS NULL');
  const ids = libcheck.missingIds().filter((id) => { const p = get.get(id); return p && !fs.existsSync(originalPath(p)); });
  trashIds(ids);
  libcheck.markTrashed(ids);
  res.json({ count: ids.length, trash_days: TRASH_DAYS, check: libcheck.status() });
});

// ---------- Built-in updater (admins) ----------
const sendUpdate = async (res) => res.json(await updater.status());
app.get('/api/update', auth.requireAdmin, (req, res) => sendUpdate(res));
app.post('/api/update/check', auth.requireAdmin, async (req, res) => { await updater.check(); sendUpdate(res); });
app.post('/api/update/apply', auth.requireAdmin, async (req, res) => {
  try { await updater.apply(); sendUpdate(res); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ---------- User management (admins) ----------
app.get('/api/users', auth.requireAdmin, (req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY created_at').all();
  const access = db.prepare('SELECT source_id FROM source_access WHERE user_id = ?');
  res.json({ users: users.map((u) => ({ ...auth.publicUser(u), stats: userStats(u.id), drive_ids: access.all(u.id).map((r) => r.source_id) })) });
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

// ---------- Drives ----------
// Admins add folders (mounted drives) that Picturd indexes in place, and choose who can see each one.
// Can Picturd write into this folder? Drives mounted with :ro can't take uploads.
const writable = (dir) => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } };
// Per drive, remembered for 30 seconds: photo listings ask this for every drive item.
const writableCache = new Map();
function driveWritable(sourceId) {
  const c = writableCache.get(sourceId);
  if (c && Date.now() - c.t < 30000) return c.ok;
  const s = db.prepare('SELECT path FROM sources WHERE id = ?').get(sourceId);
  const ok = !!s && fs.existsSync(s.path) && writable(s.path);
  writableCache.set(sourceId, { ok, t: Date.now() });
  return ok;
}
function driveInfo(src) {
  const counts = db.prepare(`SELECT COUNT(*) FILTER (WHERE media_type = 'image') AS photos, COUNT(*) FILTER (WHERE media_type = 'video') AS videos,
    IFNULL(SUM(size), 0) AS bytes FROM photos WHERE source_id = ?`).get(src.id);
  const user_ids = db.prepare('SELECT user_id FROM source_access WHERE source_id = ? ORDER BY user_id').all(src.id).map((r) => r.user_id);
  const online = fs.existsSync(src.path);
  return { ...src, enabled: !!src.enabled, allow_uploads: !!src.allow_uploads, ...counts, user_ids, online, writable: online && writable(src.path), scan: drives.scanStatus(src.id) };
}
function setDriveUsers(sourceId, userIds) {
  const valid = db.prepare('SELECT 1 FROM users WHERE id = ?');
  db.transaction(() => {
    db.prepare('DELETE FROM source_access WHERE source_id = ?').run(sourceId);
    const add = db.prepare('INSERT OR IGNORE INTO source_access (source_id, user_id) VALUES (?, ?)');
    for (const uid of (userIds || []).map(Number)) if (valid.get(uid)) add.run(sourceId, uid);
  })();
}
const cleanAutoAlbum = (v) => (drives.AUTO_ALBUM_MODES.includes(v) ? v : null);
const INTERVALS = [0, 15, 60, 360, 1440, 10080];
const cleanInterval = (v, dflt) => (INTERVALS.includes(+v) ? +v : dflt);

// The drives this person can see. For an admin, also the enabled drives they haven't given themselves
// access to (access: false), so the phone app can offer to set one up for backups.
function meDrive({ path: p, allow_uploads, access, ...d }) {
  const w = writable(p);
  // uploads: this person can save new files onto the drive (switched on by an admin, and the folder is writable).
  // allow_uploads and writable say which part is missing, so the phone app can explain (or, for an admin, fix it).
  return { ...d, access: !!access, uploads: !!access && !!allow_uploads && w, allow_uploads: !!allow_uploads, writable: w };
}
app.get('/api/me/drives', (req, res) => {
  const rows = db.prepare(`SELECT s.id, s.name, s.path, s.allow_uploads, (SELECT COUNT(*) FROM photos WHERE source_id = s.id) AS count,
    s.id IN (${ACCESSIBLE_SOURCES}) AS access
    FROM sources s WHERE s.id IN (${ACCESSIBLE_SOURCES}) OR (? AND s.enabled = 1) ORDER BY s.name`).all(req.user.id, req.user.id, req.user.is_admin ? 1 : 0);
  res.json({ drives: rows.map(meDrive) });
});
// Admins, from the phone app: make a drive ready for backups (give yourself access and allow uploads).
app.post('/api/drives/:id/use-for-backup', auth.requireAdmin, (req, res) => {
  const src = db.prepare('SELECT * FROM sources WHERE id = ?').get(+req.params.id);
  if (!src) return res.status(404).json({ error: 'Not found' });
  db.prepare('INSERT OR IGNORE INTO source_access (source_id, user_id) VALUES (?, ?)').run(src.id, req.user.id);
  db.prepare('UPDATE sources SET allow_uploads = 1 WHERE id = ?').run(src.id);
  try { drives.syncAutoAlbums(src.id); } catch {}
  res.json(meDrive({ ...db.prepare('SELECT * FROM sources WHERE id = ?').get(src.id), access: 1 }));
});
app.get('/api/drives', auth.requireAdmin, (req, res) => {
  res.json({ roots: drives.ROOTS, drives: db.prepare('SELECT * FROM sources ORDER BY name').all().map(driveInfo) });
});
app.get('/api/drives/folders', auth.requireAdmin, (req, res) => {
  try { res.json(drives.listFolders(req.query.path || '')); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/drives', auth.requireAdmin, (req, res) => {
  let real;
  try { real = drives.resolveDrivePath(req.body.path); } catch (e) { return res.status(400).json({ error: e.message }); }
  const clash = db.prepare('SELECT name, path FROM sources').all().find((d) => real === d.path || real.startsWith(d.path + path.sep) || d.path.startsWith(real + path.sep));
  if (clash) return res.status(409).json({ error: `That folder overlaps the drive "${clash.name}" (${clash.path})` });
  const name = String(req.body.name || path.basename(real)).trim().slice(0, 80) || path.basename(real);
  const info = db.prepare('INSERT INTO sources (name, path, scan_interval_min, auto_album, allow_uploads) VALUES (?, ?, ?, ?, ?)')
    .run(name, real, cleanInterval(req.body.scan_interval_min, 360), cleanAutoAlbum(req.body.auto_album), req.body.allow_uploads === true ? 1 : 0);
  setDriveUsers(info.lastInsertRowid, req.body.user_ids);
  drives.requestScan(info.lastInsertRowid);
  res.json(driveInfo(db.prepare('SELECT * FROM sources WHERE id = ?').get(info.lastInsertRowid)));
});
app.patch('/api/drives/:id', auth.requireAdmin, (req, res) => {
  const src = db.prepare('SELECT * FROM sources WHERE id = ?').get(+req.params.id);
  if (!src) return res.status(404).json({ error: 'Not found' });
  const b = req.body;
  if (typeof b.name === 'string' && b.name.trim()) db.prepare('UPDATE sources SET name = ? WHERE id = ?').run(b.name.trim().slice(0, 80), src.id);
  if (typeof b.enabled === 'boolean') db.prepare('UPDATE sources SET enabled = ? WHERE id = ?').run(b.enabled ? 1 : 0, src.id);
  if (typeof b.allow_uploads === 'boolean') db.prepare('UPDATE sources SET allow_uploads = ? WHERE id = ?').run(b.allow_uploads ? 1 : 0, src.id);
  if (b.scan_interval_min !== undefined) db.prepare('UPDATE sources SET scan_interval_min = ? WHERE id = ?').run(cleanInterval(b.scan_interval_min, src.scan_interval_min), src.id);
  if (b.auto_album !== undefined) db.prepare('UPDATE sources SET auto_album = ? WHERE id = ?').run(cleanAutoAlbum(b.auto_album), src.id);
  if (Array.isArray(b.user_ids)) setDriveUsers(src.id, b.user_ids);
  if (b.auto_album !== undefined || Array.isArray(b.user_ids)) drives.syncAutoAlbums(src.id);
  res.json(driveInfo(db.prepare('SELECT * FROM sources WHERE id = ?').get(src.id)));
});
app.post('/api/drives/:id/scan', auth.requireAdmin, (req, res) => {
  const src = db.prepare('SELECT * FROM sources WHERE id = ?').get(+req.params.id);
  if (!src) return res.status(404).json({ error: 'Not found' });
  drives.requestScan(src.id);
  res.json(driveInfo(src));
});
app.post('/api/drives/:id/scan/stop', auth.requireAdmin, (req, res) => {
  const src = db.prepare('SELECT * FROM sources WHERE id = ?').get(+req.params.id);
  if (!src) return res.status(404).json({ error: 'Not found' });
  drives.cancelScan(src.id);
  res.json(driveInfo(db.prepare('SELECT * FROM sources WHERE id = ?').get(src.id)));
});
app.delete('/api/drives/:id', auth.requireAdmin, (req, res) => {
  const id = +req.params.id;
  if (drives.scanStatus(id)) return res.status(409).json({ error: 'Wait for the current scan to finish' });
  // Removes Picturd's index and thumbnails only. Files on the drive are never touched.
  const rows = db.prepare('SELECT stored_name, source_id FROM photos WHERE source_id = ?').all(id);
  db.transaction(() => {
    // Albums the drive made itself would be left empty: remove them too.
    db.prepare('DELETE FROM albums WHERE id IN (SELECT album_id FROM auto_albums WHERE source_id = ?)').run(id);
    db.prepare('DELETE FROM sources WHERE id = ?').run(id);
  })();
  rows.forEach(removePhotoFiles);
  fs.rmSync(path.join(DIRS.thumbs, `s${id}`), { recursive: true, force: true });
  fs.rmSync(path.join(DIRS.previews, `s${id}`), { recursive: true, force: true });
  res.json({ ok: true });
});
// Per-user view of the same rules: which drives this person can see.
app.put('/api/users/:id/drives', auth.requireAdmin, (req, res) => {
  const uid = +req.params.id;
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid)) return res.status(404).json({ error: 'Not found' });
  const valid = db.prepare('SELECT 1 FROM sources WHERE id = ?');
  db.transaction(() => {
    db.prepare('DELETE FROM source_access WHERE user_id = ?').run(uid);
    const add = db.prepare('INSERT OR IGNORE INTO source_access (source_id, user_id) VALUES (?, ?)');
    for (const sid of (req.body.source_ids || []).map(Number)) if (valid.get(sid)) add.run(sid, uid);
  })();
  for (const { source_id } of db.prepare('SELECT source_id FROM source_access WHERE user_id = ?').all(uid)) drives.syncAutoAlbums(source_id);
  res.json({ source_ids: db.prepare('SELECT source_id FROM source_access WHERE user_id = ?').all(uid).map((r) => r.source_id) });
});

// ---------- Photos & videos ----------
const upload = multer({ dest: DIRS.tmp, limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 } });

function publicPhoto(p) {
  if (!p) return p;
  const { sha256, stored_name, user_id, file_mtime, fav, favorite, qhash, phash, deleted_by, ...rest } = p;
  // v changes whenever the file does (drive rescans), so cached thumbnails refresh.
  // drive_writable: an admin can delete this drive file through Picturd.
  // owner_id: who uploaded it (null for drive items), so the page offers delete and date edits only to them.
  return { ...rest, owner_id: user_id ?? null, favorite: !!(fav ?? favorite), read_only: !!p.source_id, drive_writable: p.source_id ? driveWritable(p.source_id) : undefined, v: sha256 ? sha256.slice(0, 10) : undefined };
}
// A user sees their own uploads plus everything on drives they've been given access to.
const VISIBLE = `(p.user_id = ? OR p.source_id IN (${ACCESSIBLE_SOURCES}))`;
const PHOTO_SELECT = `SELECT p.*, s.name AS source_name,
  EXISTS(SELECT 1 FROM favorites f WHERE f.photo_id = p.id AND f.user_id = ?) AS fav
  FROM photos p LEFT JOIN sources s ON s.id = p.source_id`;
// Same, minus anything in the trash: what timelines, albums and favorites work with.
const LIVE = `(${VISIBLE} AND p.deleted_at IS NULL)`;
// The same test written so SQLite can't answer it from the user and drive indexes (the leading +).
// It then walks the newest-first index and stops once a page is full, instead of collecting and
// sorting everything the person can see: at 100k items a page went from about 80 ms to about 1 ms.
// That only pays when the person sees a fair share of the library (see walkTimeline).
const LIVE_WALK = `((+p.user_id = ? OR +p.source_id IN (${ACCESSIBLE_SOURCES})) AND p.deleted_at IS NULL)`;
// Items can also be seen through an album: one you own or that's shared with you, as long as
// whoever added the item to it can still see it (2 params: the user id twice).
const VISIBLE_TO = (alias, who) => `${alias}.deleted_at IS NULL AND (${alias}.user_id = ${who} OR ${alias}.source_id IN (SELECT sa.source_id FROM source_access sa
  JOIN sources s2 ON s2.id = sa.source_id WHERE sa.user_id = ${who} AND s2.enabled = 1))`;
const ALBUM_VISIBLE = `EXISTS (SELECT 1 FROM album_photos apv JOIN albums av ON av.id = apv.album_id WHERE apv.photo_id = p.id
  AND (av.user_id = ? OR av.id IN (SELECT album_id FROM album_shares WHERE user_id = ?)) AND ${VISIBLE_TO('p', 'COALESCE(apv.added_by, av.user_id)')})`;
// Prepared once: every thumbnail, preview and original request runs it.
const visiblePhotoStmt = db.prepare(`${PHOTO_SELECT} WHERE p.id = ? AND (${VISIBLE} OR ${ALBUM_VISIBLE})`);
const visiblePhoto = (req, id) => visiblePhotoStmt.get(req.user.id, +id, req.user.id, req.user.id, req.user.id, req.user.id);
// Your role in an album: 'owner', 'contributor' (can add) or 'viewer'; null if you can't see it.
function albumRole(req, id) {
  const a = db.prepare('SELECT * FROM albums WHERE id = ?').get(+id);
  if (!a) return null;
  if (a.user_id === req.user.id) return { album: a, role: 'owner' };
  const sh = db.prepare('SELECT can_add FROM album_shares WHERE album_id = ? AND user_id = ?').get(a.id, req.user.id);
  return sh ? { album: a, role: sh.can_add ? 'contributor' : 'viewer' } : null;
}
const ownedPhoto = (req, id) => db.prepare('SELECT * FROM photos WHERE id = ? AND user_id = ?').get(+id, req.user.id);
const ownAlbum = (req, id) => db.prepare('SELECT * FROM albums WHERE id = ? AND user_id = ?').get(+id, req.user.id);
const visibleIds = (req, ids) => {
  const st = db.prepare(`SELECT p.id FROM photos p WHERE p.id = ? AND ${LIVE}`);
  return (ids || []).map(Number).filter((id) => id && st.get(id, req.user.id, req.user.id));
};
// What you can delete: your own uploads, and for admins, files on drives they can see that are
// mounted writable. In the trash: what you moved there.
const canDeleteDrive = (req, p) => !!(req.user.is_admin && p.source_id && driveWritable(p.source_id));
const ownedIds = (req, ids, trashed = false) => {
  const st = db.prepare(`SELECT p.id, p.user_id, p.source_id, p.deleted_by FROM photos p WHERE p.id = ? AND p.deleted_at IS ${trashed ? 'NOT ' : ''}NULL`);
  const visible = db.prepare(`SELECT 1 FROM photos p WHERE p.id = ? AND ${LIVE}`);
  return (ids || []).map(Number).filter((id) => {
    const p = id && st.get(id);
    if (!p) return false;
    if (p.user_id === req.user.id) return true;
    if (trashed) return p.deleted_by === req.user.id;
    return canDeleteDrive(req, p) && !!visible.get(id, req.user.id, req.user.id);
  });
};
// 2 params: your id twice. Written as a lookup in the trash-only index: as a plain condition, SQLite
// walked the whole timeline index to keep the date order (about 55 ms at 100k items, even with an
// empty trash).
const MY_TRASH = '(p.id IN (SELECT id FROM photos WHERE deleted_at IS NOT NULL AND (user_id = ? OR deleted_by = ?)))';
const trashIds = db.transaction((ids, by = null) => { const st = db.prepare("UPDATE photos SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), deleted_by = ? WHERE id = ?"); ids.forEach((id) => st.run(by, id)); });
const restoreIds = db.transaction((ids) => { const st = db.prepare('UPDATE photos SET deleted_at = NULL, deleted_by = NULL WHERE id = ?'); ids.forEach((id) => st.run(id)); });
// One transaction for the rows (emptying a big trash was one disk sync per item), then the files.
// A drive item deletes the file on the drive too; if that fails (drive offline or read-only now),
// it stays in the trash and is tried again later. Returns how many were deleted.
function purgeIds(ids) {
  const get = db.prepare('SELECT * FROM photos WHERE id = ?'), del = db.prepare('DELETE FROM photos WHERE id = ?');
  const rows = ids.map((id) => get.get(id)).filter(Boolean).filter((p) => {
    if (!p.source_id) return true;
    const file = originalPath(p);
    if (!file) return false;
    try { fs.unlinkSync(file); return true; } catch (e) {
      if (e.code === 'ENOENT') return true;
      console.warn(`Trash: couldn't delete ${file} from its drive (${e.code}); kept in the trash`);
      return false;
    }
  });
  const gone = db.transaction(() => rows.map((p) => (del.run(p.id), p)))();
  gone.forEach(removePhotoFiles);
  return gone.length;
}
// Empty items that have sat in the trash longer than TRASH_DAYS.
function purgeExpiredTrash() {
  const cutoff = new Date(Date.now() - TRASH_DAYS * 864e5).toISOString();
  const ids = db.prepare('SELECT id FROM photos WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(cutoff).map((r) => r.id);
  const n = ids.length ? purgeIds(ids) : 0;
  if (n) console.log(`Trash: removed ${n} item(s) older than ${TRASH_DAYS} days`);
  return n;
}
const setFavorite = db.transaction((uid, ids, on) => {
  const add = db.prepare('INSERT OR IGNORE INTO favorites (user_id, photo_id) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM favorites WHERE user_id = ? AND photo_id = ?');
  for (const id of ids) (on ? add : del).run(uid, id);
});

app.post('/api/photos', upload.array('files', 500), async (req, res) => {
  const results = [];
  const mtimes = [].concat(req.body?.lastModified || []);
  // backup=1 (the phone app): files Picturd can't show yet, like HEIC, are still saved onto the drive.
  const keepUnsupported = req.body?.backup === '1';
  // driveId: save onto that drive's folder instead of the private library.
  let source = null;
  if (req.body?.driveId) {
    source = db.prepare(`SELECT * FROM sources WHERE id = ? AND allow_uploads = 1 AND id IN (${ACCESSIBLE_SOURCES})`).get(+req.body.driveId, req.user.id);
    const why = !source ? "You can't upload to that drive" : !writable(source.path) ? `The drive "${source.name}" is mounted read-only, so it can't take uploads` : null;
    if (why) { (req.files || []).forEach((f) => fs.rmSync(f.path, { force: true })); return res.status(403).json({ error: why }); }
  }
  for (const [i, f] of (req.files || []).entries()) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const mtime = +mtimes[i] || undefined;
    const r = source ? await ingestToDrive(f.path, name, { source, username: req.user.username, mtime, keepUnsupported })
      : await ingestFile(f.path, name, { userId: req.user.id, move: true, mtime });
    // Added to the library, but the same file is already on a drive this person sees: say so.
    const onDrive = !source && r.status === 'added' && r.photo?.qhash
      && !!db.prepare(`SELECT 1 FROM photos p WHERE p.qhash = ? AND p.source_id IN (${ACCESSIBLE_SOURCES}) LIMIT 1`).get(r.photo.qhash, req.user.id);
    results.push({ status: r.status, name: r.name, error: r.error, photo: publicPhoto(r.photo), ...(onDrive && { on_drive: true }) });
  }
  if (source && results.some((r) => r.status === 'added')) drives.syncAutoAlbums(source.id);
  const ar = req.body?.albumId && albumRole(req, req.body.albumId);
  if (ar && ar.role !== 'viewer') {
    const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, ?)');
    for (const r of results) if (r.photo) add.run(ar.album.id, r.photo.id, ar.role === 'owner' ? null : req.user.id);
  }
  res.json({ results });
});

app.get('/api/photos', (req, res) => {
  const uid = req.user.id;
  const { where, params } = parseQuery(req.query.q);
  let join = '';
  const joinParams = [];
  if (req.query.album) {
    // An album shows what each item's adder can see, the same for every member.
    if (!albumRole(req, req.query.album)) return res.json({ photos: [], next: null });
    join = 'JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ? JOIN albums a ON a.id = ap.album_id'; joinParams.push(+req.query.album);
    where.unshift(VISIBLE_TO('p', 'COALESCE(ap.added_by, a.user_id)'));
  } else if (req.query.trash === '1') { where.unshift(MY_TRASH); params.unshift(uid, uid); }
  else {
    const walk = !req.query.favorite && !req.query.source && (req.query.type === 'video' || walkTimeline(uid, Math.min(+req.query.limit || 200, 2000)));
    where.unshift(walk ? LIVE_WALK : LIVE); params.unshift(uid, uid);
  }
  // Favorites are few next to a whole library, so start from them: walking the timeline index and
  // checking each item took about 35 ms at 100k items; this takes about 3 ms.
  if (req.query.favorite === '1') { where.push('p.id IN (SELECT photo_id FROM favorites WHERE user_id = ?)'); params.push(uid); }
  // Written out (not a ? parameter) so SQLite can use the videos-only index.
  if (req.query.type === 'video') where.push("media_type = 'video'");
  else if (req.query.type === 'image') where.push("media_type = 'image'");
  if (req.query.source === 'uploads') { where.push('p.user_id = ?'); params.push(uid); }
  else if (req.query.source) { where.push('p.source_id = ?'); params.push(+req.query.source); }
  if (req.query.from) { where.push('taken_at >= ?'); params.push(req.query.from); }
  if (req.query.to) { where.push('taken_at < ?'); params.push(nextDay(req.query.to)); }
  if (req.query.before) {
    const [t, id] = String(req.query.before).split('|');
    where.push('(taken_at < ? OR (taken_at = ? AND p.id < ?))'); params.push(t, t, +id || 0);
  }
  const limit = Math.min(+req.query.limit || 200, 2000);
  const sql = `${PHOTO_SELECT.replace('SELECT p.*,', `SELECT p.*,${req.query.album ? ' ap.added_by AS album_added_by,' : ''}`)} ${join} WHERE ${where.join(' AND ')} ORDER BY taken_at DESC, p.id DESC LIMIT ?`;
  const rows = db.prepare(sql).all(uid, ...joinParams, ...params, limit + 1);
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

// GET ?ids=1,2,3 is for the Android app, whose download manager can only fetch a link.
app.get('/api/photos/zip', (req, res) => zipIds(req, res, req.query.ids));
app.get('/api/photos/:id', (req, res) => {
  const p = visiblePhoto(req, req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const albums = db.prepare('SELECT a.id, a.name FROM albums a JOIN album_photos ap ON ap.album_id = a.id WHERE ap.photo_id = ? AND a.user_id = ? ORDER BY a.name').all(p.id, req.user.id);
  res.json({ ...publicPhoto(p), albums });
});

app.patch('/api/photos/:id', (req, res) => {
  const p = visiblePhoto(req, req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body.favorite === 'boolean' && visibleIds(req, [p.id]).length) setFavorite(req.user.id, [p.id], req.body.favorite);
  if (typeof req.body.taken_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(req.body.taken_at)) {
    if (p.source_id) return res.status(403).json({ error: 'Items on a drive are read-only' });
    if (p.user_id !== req.user.id) return res.status(403).json({ error: "Only the person who uploaded this can change its date" });
    db.prepare("UPDATE photos SET taken_at = ?, taken_at_source = 'manual' WHERE id = ?").run(req.body.taken_at.slice(0, 19).padEnd(19, ':00'), p.id);
  }
  res.json(publicPhoto(visiblePhoto(req, p.id)));
});

// Save an edited copy. The original is never changed. A drive photo's copy goes next to it
// when this person may write to that drive (an admin, or a drive that takes uploads);
// anything else goes into their own library. The copy keeps the date, place and camera,
// and joins the albums of yours the original is in. With replace, the original then moves to the trash.
app.post('/api/photos/:id/edit', async (req, res) => {
  const p = visiblePhoto(req, req.params.id);
  if (!p || p.deleted_at) return res.status(404).json({ error: 'Not found' });
  if (p.media_type !== 'image') return res.status(400).json({ error: 'Only photos can be edited' });
  const src = originalPath(p);
  if (!src || !fs.existsSync(src)) return res.status(409).json({ error: "The original file isn't available. Is its drive connected?" });
  let out;
  try { out = await renderEdited(src, p, req.body?.edits); }
  catch (e) { return res.status(e.status || 500).json({ error: e.status ? e.message : `Couldn't edit this photo: ${e.message}` }); }

  let source = null;
  if (p.source_id && req.body?.saveTo !== 'library') {
    const s = db.prepare(`SELECT * FROM sources WHERE id = ? AND enabled = 1 AND id IN (${ACCESSIBLE_SOURCES})`).get(p.source_id, req.user.id);
    if (s && (req.user.is_admin || s.allow_uploads) && fs.existsSync(s.path) && writable(path.join(s.path, path.dirname(p.rel_path)))) source = s;
  }
  let id, status = 'added';
  try {
    if (source) {
      const { rel, same } = await pickDriveName(out.tmp, source, path.dirname(p.rel_path), out.name);
      const dest = path.join(source.path, rel);
      const existing = same && db.prepare('SELECT id FROM photos WHERE source_id = ? AND rel_path = ?').get(source.id, rel);
      if (existing) { fs.rmSync(out.tmp, { force: true }); id = existing.id; status = 'duplicate'; }
      else {
        if (same) fs.rmSync(out.tmp, { force: true }); else moveInto(out.tmp, dest);
        id = await indexDriveFile(source.id, source.path, rel, fs.statSync(dest));
      }
      writableCache.delete(source.id);
    } else {
      const r = await ingestFile(out.tmp, out.name, { userId: req.user.id, move: true });
      if (r.status === 'error') throw new Error(r.error);
      id = r.photo.id; status = r.status;
    }
  } catch (e) {
    fs.rmSync(out.tmp, { force: true });
    return res.status(500).json({ error: `Couldn't save the edited copy: ${e.message}` });
  }
  // What Picturd knows about the original wins over what the copy's file says.
  db.prepare(`UPDATE photos SET taken_at = @taken_at, taken_at_source = @taken_at_source, camera = @camera, lens = @lens, iso = @iso,
    aperture = @aperture, exposure = @exposure, focal_length = @focal_length, latitude = @latitude, longitude = @longitude WHERE id = @id`).run({ ...p, id });
  const addAlbum = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, NULL)');
  for (const a of db.prepare('SELECT a.id FROM albums a JOIN album_photos ap ON ap.album_id = a.id WHERE ap.photo_id = ? AND a.user_id = ?').all(p.id, req.user.id)) addAlbum.run(a.id, id);
  if (source) drives.syncAutoAlbums(source.id);
  // replace: the original goes to the trash (restorable for TRASH_DAYS), for what you may delete.
  let replaced = false;
  if (req.body?.replace === true && id !== p.id && ownedIds(req, [p.id]).length) { trashIds([p.id], req.user.id); replaced = true; }
  const saved = visiblePhoto(req, id);
  res.json({ status, replaced, trash_days: TRASH_DAYS, photo: publicPhoto(saved), saved_to: source ? { drive: source.name, path: saved.rel_path } : { library: true } });
});

app.post('/api/photos/bulk', (req, res) => {
  const action = req.body.action;
  if (action === 'delete') {
    // Moves your own uploads to the trash, and for an admin, files on writable drives.
    const ids = ownedIds(req, req.body.ids);
    trashIds(ids, req.user.id);
    return res.json({ ok: true, count: ids.length, skipped: (req.body.ids || []).length - ids.length, trash_days: TRASH_DAYS });
  }
  if (action === 'restore') {
    const ids = ownedIds(req, req.body.ids, true);
    restoreIds(ids);
    return res.json({ ok: true, count: ids.length });
  }
  if (action === 'purge') {
    // Delete forever: only items already in the trash.
    const ids = ownedIds(req, req.body.ids, true);
    const count = purgeIds(ids);
    return res.json({ ok: true, count, kept: ids.length - count });
  }
  if (action === 'favorite' || action === 'unfavorite') {
    const ids = visibleIds(req, req.body.ids);
    setFavorite(req.user.id, ids, action === 'favorite');
    return res.json({ ok: true, count: ids.length });
  }
  res.status(400).json({ error: 'Unknown action' });
});

// Moves an upload to the trash. If it's already in the trash, deletes it forever.
app.delete('/api/photos/:id', (req, res) => {
  const id = +req.params.id;
  const p = ownedIds(req, [id]).length || ownedIds(req, [id], true).length ? db.prepare('SELECT * FROM photos WHERE id = ?').get(id) : null;
  if (!p) {
    const v = visiblePhoto(req, req.params.id);
    return res.status(v ? 403 : 404).json({ error: !v ? 'Not found' : v.source_id ? (req.user.is_admin ? 'This drive is mounted read-only, so its files can\'t be deleted here' : 'Only an admin can delete files on a drive') : 'Only the person who uploaded this can delete it' });
  }
  if (p.deleted_at) {
    if (!purgeIds([p.id])) return res.status(409).json({ error: "Couldn't delete the file from its drive. Is the drive connected and writable?" });
    return res.json({ ok: true, purged: true });
  }
  trashIds([p.id], req.user.id);
  res.json({ ok: true, trashed: true, trash_days: TRASH_DAYS });
});
app.post('/api/trash/empty', (req, res) => {
  const ids = db.prepare(`SELECT p.id FROM photos p WHERE ${MY_TRASH}`).all(req.user.id, req.user.id).map((r) => r.id);
  const count = purgeIds(ids);
  res.json({ ok: true, count, kept: ids.length - count });
});

// Months that have items, for the timeline scrubber.
// Counting every item by month reads the whole library (about 27 ms at 100k items) and the timeline
// asks on every visit, so answers are kept until the database changes.
const timelineStmts = {
  all: db.prepare(`SELECT substr(taken_at,1,7) AS month, COUNT(*) AS count FROM photos p WHERE ${LIVE} GROUP BY month ORDER BY month DESC`),
  uploads: db.prepare(`SELECT substr(taken_at,1,7) AS month, COUNT(*) AS count FROM photos p WHERE ${LIVE} AND p.source_id IS NULL GROUP BY month ORDER BY month DESC`),
};
const timelineCache = new Map();
function timeline(uid, kind = 'all') {
  const key = `${uid}:${kind}`, version = dbVersion();
  let hit = timelineCache.get(key);
  if (!hit || hit.version !== version) {
    const rows = timelineStmts[kind].all(uid, uid);
    hit = { version, body: { months: rows, total: rows.reduce((s, r) => s + r.count, 0) } };
    if (timelineCache.size > 200) timelineCache.clear();
    timelineCache.set(key, hit);
  }
  return hit.body;
}
app.get('/api/timeline', (req, res) => res.json(timeline(req.user.id, req.query.source === 'uploads' ? 'uploads' : 'all')));
// Walking the whole library newest first reads about (library size / what you see) rows per item
// shown; sorting what you see reads all of it once. Walk when that's cheaper, e.g. one person's
// library or shared drives, and sort for someone who sees a small corner of a big server.
const maxIdStmt = db.prepare('SELECT MAX(id) AS n FROM photos');
function walkTimeline(uid, limit) {
  const seen = timeline(uid).total, all = maxIdStmt.get().n || 0;
  return seen > 0 && seen * seen >= limit * all;
}

// ---------- Duplicates ----------
// Groups of items that are the same file, or look the same, among what this person can see.
const groupKey = (g) => g.map((p) => p.id).sort((a, b) => a - b).join(',');
const dupeLiteStmt = db.prepare(`SELECT p.id, p.qhash, p.phash, p.media_type FROM photos p WHERE ${LIVE}`);
const dupeRowsStmt = db.prepare('SELECT p.*, s.name AS source_name FROM photos p LEFT JOIN sources s ON s.id = p.source_id WHERE p.id IN (SELECT value FROM json_each(?))');
const unfingerprintedStmt = db.prepare('SELECT 1 FROM photos WHERE qhash IS NULL OR phash IS NULL LIMIT 1');
app.get('/api/duplicates', (req, res) => {
  // Kept until the database changes: grouping a big library takes a few hundred ms.
  const body = memo(`dupes:${req.user.id}:${+req.query.limit || 300}`, () => {
    if (!dupes.backfill.running && unfingerprintedStmt.get()) dupes.runBackfill();
    return duplicatesFor(req);
  });
  res.json({ ...body, checking: dupes.backfill.running ? { done: dupes.backfill.done, total: dupes.backfill.total } : null });
});
function duplicatesFor(req) {
  const uid = req.user.id;
  // Group on just the fingerprints, then load full rows for the few items that are in a group:
  // reading every column of every item took most of the time at 100k items.
  const found = dupes.groupDuplicates(dupeLiteStmt.all(uid, uid));
  const full = new Map(dupeRowsStmt.all(JSON.stringify(found.flat().map((r) => r.id))).map((r) => [r.id, r]));
  const dismissed = new Set(db.prepare('SELECT group_key FROM duplicate_dismissals WHERE user_id = ?').all(uid).map((r) => r.group_key));
  const favs = new Set(db.prepare('SELECT photo_id FROM favorites WHERE user_id = ?').all(uid).map((r) => r.photo_id));
  const groups = found.map((lite) => {
    const g = lite.map((r) => full.get(r.id)).filter(Boolean);
    const keep = dupes.pickKeeper(g);
    const exact = g.every((p) => p.qhash && p.qhash === g[0].qhash);
    // What "keep one" would move to the trash: what you can delete (your uploads; for admins,
    // copies on writable drives) other than the keeper.
    const canDel = (p) => p.user_id === uid || canDeleteDrive(req, p);
    const removable = g.filter((p) => p.id !== keep.id && canDel(p));
    return {
      key: groupKey(g), kind: exact ? 'exact' : 'similar', keep: keep.id,
      removable: removable.map((p) => p.id), reclaim: removable.reduce((n, p) => n + (p.size || 0), 0),
      photos: g.sort((a, b) => (a.id === keep.id ? -1 : b.id === keep.id ? 1 : a.id - b.id))
        .map((p) => ({ ...publicPhoto({ ...p, fav: favs.has(p.id) }), rel_path: p.rel_path, mine: canDel(p) })),
    };
  }).filter((g) => !dismissed.has(g.key))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'exact' ? -1 : 1) || b.reclaim - a.reclaim || (a.photos[0].taken_at < b.photos[0].taken_at ? 1 : -1));
  const sum = (k, f) => groups.filter((g) => !k || g.kind === k).reduce((n, g) => n + f(g), 0);
  const limit = +req.query.limit || 300;
  return {
    groups: groups.slice(0, limit),
    total: groups.length,
    exact: { groups: sum('exact', () => 1), removable: sum('exact', (g) => g.removable.length), bytes: sum('exact', (g) => g.reclaim) },
    similar: { groups: sum('similar', () => 1), removable: sum('similar', (g) => g.removable.length), bytes: sum('similar', (g) => g.reclaim) },
    // Sets only on drives (nothing of yours to trash), and what "delete all" would trash in sets past the limit.
    drive_only: groups.filter((g) => !g.removable.length).length,
    more: groups.slice(limit).map((g) => ({ kind: g.kind, removable: g.removable })),
  };
}
// "These aren't duplicates": hide this exact group from now on.
app.post('/api/duplicates/dismiss', (req, res) => {
  const key = String(req.body.key || '');
  if (!/^\d+(,\d+)+$/.test(key)) return res.status(400).json({ error: 'Bad group' });
  db.prepare('INSERT OR IGNORE INTO duplicate_dismissals (user_id, group_key) VALUES (?, ?)').run(req.user.id, key);
  res.json({ ok: true });
});
app.post('/api/duplicates/reset-dismissed', (req, res) => {
  const n = db.prepare('DELETE FROM duplicate_dismissals WHERE user_id = ?').run(req.user.id).changes;
  res.json({ ok: true, count: n });
});

// ---------- Zip downloads ----------
// Many items at once: the originals, streamed as one zip (stored, not recompressed).
const MAX_ZIP_ITEMS = 20000;
function originalPath(p) {
  if (!p.source_id) return path.join(DIRS.originals, p.stored_name);
  const src = db.prepare('SELECT path FROM sources WHERE id = ?').get(p.source_id);
  return src ? path.join(src.path, p.rel_path) : null;
}
// Download progress: the page names each zip download with a random token, then asks
// how far the server has got sending it. Works for any browser's own download and for
// the Android download manager alike, since both just fetch the link.
const zipProgress = new Map(); // `${userId}:${token}` -> { total, sent, count, done, error, at }
const progressKey = (req, token) => (/^[A-Za-z0-9_-]{8,64}$/.test(String(token || '')) ? `${req.user.id}:${token}` : null);
setInterval(() => { const old = Date.now() - 15 * 60e3; for (const [k, v] of zipProgress) if (v.at < old) zipProgress.delete(k); }, 60e3).unref();
app.get('/api/downloads/:token', (req, res) => {
  const p = zipProgress.get(progressKey(req, req.params.token));
  if (!p) return res.json({ state: 'waiting' });
  res.json({ state: p.error ? 'failed' : p.done ? 'done' : 'sending', total: p.total, sent: p.sent, count: p.count, skipped: p.skipped, error: p.error || undefined });
});
async function sendZip(req, res, rows, filename) {
  // taken_at is a naive local time: parse it as local so the zip shows the same clock time.
  const entries = rows.map((p) => ({ name: p.original_name || `item-${p.id}`, file: originalPath(p) || '', date: new Date(p.taken_at) }));
  const plan = await planZip(entries);
  const key = progressKey(req, req.query.progress || req.body?.progress);
  const prog = key ? { total: plan.size, sent: 0, count: plan.count, skipped: plan.skipped.length, done: false, error: null, at: Date.now() } : null;
  if (key) zipProgress.set(key, prog);
  res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'Content-Length': String(plan.size) });
  res.attachment(filename);
  try {
    await streamZip(res, plan, prog && ((n) => { prog.sent = n; prog.at = Date.now(); }));
    res.end();
    if (prog) prog.done = true;
  } catch (e) {
    const gone = /client went away/.test(e.message);
    if (!gone) console.error('Zip download failed:', e.message);
    if (prog) { prog.error = gone ? 'The download was stopped' : e.message; prog.at = Date.now(); }
    res.destroy();
  }
}
const zipName = (name) => `${String(name).replace(/[\\/:]/g, '-').replace(/[*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Picturd'}.zip`;
// ids come from a form post (so the browser shows its own download progress) or JSON.
app.post('/api/photos/zip', express.urlencoded({ extended: false, limit: '2mb' }), (req, res) => zipIds(req, res, req.body.ids));
async function zipIds(req, res, raw) {
  const ids = [...new Set(String(raw || '').split(',').concat(Array.isArray(raw) ? raw : []).map(Number).filter(Boolean))];
  if (!ids.length) return res.status(400).json({ error: 'No items chosen' });
  if (ids.length > MAX_ZIP_ITEMS) return res.status(400).json({ error: `At most ${MAX_ZIP_ITEMS.toLocaleString('en-US')} items per download` });
  const st = db.prepare(`SELECT p.* FROM photos p WHERE p.id = ? AND (${LIVE} OR ${ALBUM_VISIBLE})`);
  const rows = ids.map((id) => st.get(id, req.user.id, req.user.id, req.user.id, req.user.id)).filter(Boolean)
    .sort((a, b) => (a.taken_at < b.taken_at ? -1 : a.taken_at > b.taken_at ? 1 : a.id - b.id));
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  await sendZip(req, res, rows, zipName(`Picturd ${rows.length} ${rows.length === 1 ? 'item' : 'items'}`));
}
app.get('/api/albums/:id/zip', async (req, res) => {
  const a = albumRole(req, req.params.id)?.album;
  if (!a) return res.status(404).json({ error: 'Not found' });
  const rows = db.prepare(`SELECT p.* FROM photos p JOIN album_photos ap ON ap.photo_id = p.id AND ap.album_id = ? JOIN albums a ON a.id = ap.album_id
    WHERE ${VISIBLE_TO('p', 'COALESCE(ap.added_by, a.user_id)')} ORDER BY p.taken_at, p.id LIMIT ${MAX_ZIP_ITEMS}`).all(a.id);
  if (!rows.length) return res.status(404).json({ error: 'This album is empty' });
  await sendZip(req, res, rows, zipName(a.name));
});

// ---------- Media ----------
const mediaCache = { maxAge: '30d', headers: { 'Cache-Control': 'private, max-age=2592000, immutable' } };
function sendMedia(kind) {
  return (req, res) => {
    const p = visiblePhoto(req, req.params.id);
    if (!p) return res.status(404).end();
    if (kind === 'original') {
      if (req.query.download) res.attachment(p.original_name);
      res.type(p.mime || 'application/octet-stream');
      const file = originalPath(p);
      if (!file) return res.status(404).end();
      // sendFile supports Range requests, which video seeking needs.
      return res.sendFile(file, { ...mediaCache, dotfiles: 'allow' }, (err) => { if (err && !res.headersSent) res.status(404).end(); });
    }
    res.sendFile(derivativePath(kind, p.stored_name), mediaCache, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  };
}
app.get('/media/thumb/:id', sendMedia('thumb'));
app.get('/media/preview/:id', sendMedia('preview'));
app.get('/media/original/:id', sendMedia('original'));

// ---------- Albums ----------
// Counts, dates and covers only include items the owner can still see: if they lose access to a
// drive, its items drop out of their albums (and come back if access is restored).
// Items added by a member count while that member can still see them.
const ADDER = (ap) => `COALESCE(${ap}.added_by, a.user_id)`;
const albumSelect = `
  SELECT a.*, COUNT(p.id) AS count,
    COALESCE((SELECT p3.id FROM photos p3 JOIN album_photos ap3 ON ap3.photo_id = p3.id AND ap3.album_id = a.id
        WHERE p3.id = a.cover_photo_id AND ${VISIBLE_TO('p3', ADDER('ap3'))}),
      (SELECT ap2.photo_id FROM album_photos ap2 JOIN photos p2 ON p2.id = ap2.photo_id
      WHERE ap2.album_id = a.id AND ${VISIBLE_TO('p2', ADDER('ap2'))} ORDER BY p2.taken_at DESC LIMIT 1)) AS cover_id,
    MIN(p.taken_at) AS first_taken, MAX(p.taken_at) AS last_taken,
    (SELECT COUNT(*) FROM album_shares sc WHERE sc.album_id = a.id) AS share_count,
    (SELECT u.display_name FROM users u WHERE u.id = a.user_id) AS owner_name
  FROM albums a LEFT JOIN album_photos ap ON ap.album_id = a.id LEFT JOIN photos p ON p.id = ap.photo_id AND ${VISIBLE_TO('p', ADDER('ap'))}`;
// role: owner / contributor / viewer, for the album list and page.
const ROLE = `CASE WHEN a.user_id = @me THEN 'owner' WHEN (SELECT can_add FROM album_shares WHERE album_id = a.id AND user_id = @me) = 1 THEN 'contributor' ELSE 'viewer' END`;
const MEMBER = `(a.user_id = @me OR a.id IN (SELECT album_id FROM album_shares WHERE user_id = @me))`;
const withRole = (sql) => sql.replace('SELECT a.*,', `SELECT a.*, ${ROLE} AS role,`);
const getAlbum = (req, id) => db.prepare(`${withRole(albumSelect)} WHERE a.id = @id AND ${MEMBER} GROUP BY a.id`).get({ id: +id, me: req.user.id });
// Counting and dating every album checks each item's visibility (about 90 ms with 50k album
// items), so the list is kept until the database changes.
const albumListStmt = db.prepare(`${withRole(albumSelect)} WHERE ${MEMBER} GROUP BY a.id ORDER BY a.user_id = @me DESC, a.created_at DESC`);

app.get('/api/albums', (req, res) => {
  // Yours first (newest first), then albums others shared with you.
  res.json(memo(`albums:${req.user.id}`, () => ({ albums: albumListStmt.all({ me: req.user.id }) })));
});
// People you can share with (everyone else on this server).
app.get('/api/people', (req, res) => {
  res.json({ people: db.prepare('SELECT id, username, display_name, color FROM users WHERE id != ? ORDER BY display_name COLLATE NOCASE').all(req.user.id) });
});
app.get('/api/albums/:id/shares', (req, res) => {
  const r = albumRole(req, req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const owner = db.prepare('SELECT id, username, display_name, color FROM users WHERE id = ?').get(r.album.user_id);
  const members = db.prepare(`SELECT u.id, u.username, u.display_name, u.color, sh.can_add FROM album_shares sh JOIN users u ON u.id = sh.user_id
    WHERE sh.album_id = ? ORDER BY u.display_name COLLATE NOCASE`).all(r.album.id).map((m) => ({ ...m, can_add: !!m.can_add }));
  res.json({ owner, members, role: r.role });
});
// Replace who the album is shared with: { shares: [{ user_id, can_add }] }. Owner only.
app.put('/api/albums/:id/shares', (req, res) => {
  const a = ownAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  const valid = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const list = (Array.isArray(req.body.shares) ? req.body.shares : []).filter((s) => +s.user_id !== a.user_id && valid.get(+s.user_id));
  db.transaction(() => {
    const keep = new Set(list.map((s) => +s.user_id));
    for (const { user_id } of db.prepare('SELECT user_id FROM album_shares WHERE album_id = ?').all(a.id)) {
      if (!keep.has(user_id)) {
        db.prepare('DELETE FROM album_shares WHERE album_id = ? AND user_id = ?').run(a.id, user_id);
        // Someone removed from the album takes the items they added with them.
        db.prepare('DELETE FROM album_photos WHERE album_id = ? AND added_by = ?').run(a.id, user_id);
      }
    }
    const up = db.prepare(`INSERT INTO album_shares (album_id, user_id, can_add) VALUES (?, ?, ?)
      ON CONFLICT(album_id, user_id) DO UPDATE SET can_add = excluded.can_add`);
    for (const s of list) up.run(a.id, +s.user_id, s.can_add ? 1 : 0);
  })();
  res.json(getAlbum(req, a.id));
});
// A member leaves a shared album; the items they added leave with them.
app.post('/api/albums/:id/leave', (req, res) => {
  const r = albumRole(req, req.params.id);
  if (!r || r.role === 'owner') return res.status(400).json({ error: r ? "You own this album. Delete it instead." : 'Not found' });
  db.transaction(() => {
    db.prepare('DELETE FROM album_shares WHERE album_id = ? AND user_id = ?').run(r.album.id, req.user.id);
    db.prepare('DELETE FROM album_photos WHERE album_id = ? AND added_by = ?').run(r.album.id, req.user.id);
  })();
  res.json({ ok: true });
});
app.get('/api/albums/:id', (req, res) => {
  const a = memo(`album:${req.user.id}:${+req.params.id}`, () => getAlbum(req, req.params.id) || null);
  if (!a) return res.status(404).json({ error: 'Not found' });
  res.json(a);
});
app.post('/api/albums', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare('INSERT INTO albums (user_id, name, description) VALUES (?, ?, ?)').run(req.user.id, name.slice(0, 200), cleanDescription(req.body.description));
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  const ids = visibleIds(req, req.body.photoIds);
  db.transaction(() => ids.forEach((id) => add.run(info.lastInsertRowid, id)))();
  res.json(getAlbum(req, info.lastInsertRowid));
});
// A few lines about the album, shown under its name. Blank lines past one are dropped.
const cleanDescription = (d) => (typeof d === 'string' ? d.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000) : '') || null;
app.patch('/api/albums/:id', (req, res) => {
  const a = ownAlbum(req, req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body.name === 'string' && req.body.name.trim()) db.prepare('UPDATE albums SET name = ? WHERE id = ?').run(req.body.name.trim().slice(0, 200), a.id);
  if ('description' in req.body) db.prepare('UPDATE albums SET description = ? WHERE id = ?').run(cleanDescription(req.body.description), a.id);
  if ('cover_photo_id' in req.body) {
    const cover = req.body.cover_photo_id ? visibleIds(req, [req.body.cover_photo_id])[0] || null : null;
    db.prepare('UPDATE albums SET cover_photo_id = ? WHERE id = ?').run(cover, a.id);
  }
  res.json(getAlbum(req, a.id));
});
app.delete('/api/albums/:id', (req, res) => {
  db.prepare('DELETE FROM albums WHERE id = ? AND user_id = ?').run(+req.params.id, req.user.id);
  res.json({ ok: true });
});
app.post('/api/albums/:id/photos', (req, res) => {
  const r = albumRole(req, req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  if (r.role === 'viewer') return res.status(403).json({ error: 'You can view this album but not add to it' });
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_by) VALUES (?, ?, ?)');
  const ids = visibleIds(req, req.body.photoIds);
  db.transaction(() => ids.forEach((id) => add.run(r.album.id, id, r.role === 'owner' ? null : req.user.id)))();
  res.json({ ok: true, count: ids.length });
});
// The owner can remove anything; a member only what they added.
app.post('/api/albums/:id/photos/remove', (req, res) => {
  const r = albumRole(req, req.params.id);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const del = db.prepare(r.role === 'owner' ? 'DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?'
    : 'DELETE FROM album_photos WHERE album_id = ? AND photo_id = ? AND added_by = ?');
  let count = 0;
  db.transaction(() => (req.body.photoIds || []).map(Number).forEach((id) => { count += del.run(r.album.id, id, ...(r.role === 'owner' ? [] : [req.user.id])).changes; }))();
  res.json({ ok: true, count });
});

// ---------- Frontend ----------
const PUBLIC = path.join(__dirname, '..', 'public');
const staticCacheControl = (file) => (/\.(m?js|css)$/.test(file) ? 'no-cache' : 'public, max-age=3600');
// index.html points at app.js and app.css with ?v=<version>, so after an update every browser
// loads the new code at once instead of mixing new HTML with a cached old script.
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
  .replace('href="/app.css"', `href="/app.css?v=${VERSION}"`)
  .replace('src="/app.js"', `src="/app.js?v=${VERSION}"`);
app.use(staticGzip(PUBLIC, staticCacheControl));
app.use(express.static(PUBLIC, { index: false, setHeaders: (res, file) => res.set('Cache-Control', staticCacheControl(file)) }));
app.get(/^\/(?!api|media).*/, (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(INDEX_HTML));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `File is larger than ${MAX_UPLOAD_MB} MB` : err.message });
});

for (const f of fs.readdirSync(DIRS.tmp)) fs.rmSync(path.join(DIRS.tmp, f), { force: true, recursive: true });
auth.pruneSessions();
purgeExpiredTrash();

if (require.main === module) {
  const server = app.listen(PORT, () => console.log(`Picturd listening on http://0.0.0.0:${PORT} (data: ${DIRS.root}, drives under: ${drives.ROOTS.join(', ')})`));
  drives.startScheduler();
  updater.start();
  backup.start();
  setTimeout(() => dupes.runBackfill().catch((e) => console.error('Fingerprinting:', e.message)), 15000).unref();
  setInterval(auth.pruneSessions, 6 * 3600e3).unref();
  setInterval(purgeExpiredTrash, 3600e3).unref();
  // Docker sends SIGTERM on stop/update. Node as PID 1 ignores it by default, so the container
  // waited 10 s and was killed mid-write. Stop accepting requests, close the database, exit.
  const shutdown = (sig) => {
    console.log(`${sig} received, shutting down`);
    const done = () => { if (db.open) db.close(); process.exit(0); };
    server.close(done);
    server.closeIdleConnections?.();
    setTimeout(done, 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

module.exports = app;
module.exports.purgeExpiredTrash = purgeExpiredTrash;
