// Drives: folders mounted into the container that Picturd indexes in place (read-only).
const fs = require('fs');
const path = require('path');
const { db } = require('./db');
const { indexDriveFile, isSupported, removePhotoFiles } = require('./ingest');

// Folders an admin may add as drives must live under one of these roots.
// Files indexed at once during a scan. Thumbnailing is the slow part; 2-3 keeps a NAS busy without starving uploads.
const SCAN_CONCURRENCY = Math.max(1, Math.min(8, +process.env.SCAN_CONCURRENCY || 3));
const ROOTS = (process.env.PICTURD_DRIVES_ROOT || '/drives').split(',').map((r) => r.trim()).filter(Boolean).map((r) => path.resolve(r));

function within(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolve a user-supplied folder to a real path inside an allowed root, or throw. */
function resolveDrivePath(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Choose a folder');
  let real;
  try { real = fs.realpathSync(path.resolve(p.trim())); } catch { throw new Error(`Folder not found: ${p}`); }
  if (!fs.statSync(real).isDirectory()) throw new Error('That path is not a folder');
  const roots = ROOTS.map((r) => { try { return fs.realpathSync(r); } catch { return r; } });
  if (!roots.some((r) => within(real, r))) throw new Error(`Drives must be inside ${ROOTS.join(' or ')}. Mount your drive there first.`);
  return real;
}

/** Folder picker: the allowed roots, or the sub-folders of one folder inside them. */
function listFolders(p) {
  if (!p) {
    return { path: null, parent: null, roots: ROOTS, folders: ROOTS.map((r) => ({ name: r, path: r, exists: fs.existsSync(r) })) };
  }
  // A drives root that doesn't exist yet just means nothing has been mounted: not an error.
  const asRoot = ROOTS.find((r) => r === path.resolve(String(p).trim()));
  if (asRoot && !fs.existsSync(asRoot)) return { path: asRoot, parent: ROOTS.length > 1 ? '' : null, root: true, missing: true, folders: [], media: 0, roots: ROOTS };
  const real = resolveDrivePath(p);
  const entries = fs.readdirSync(real, { withFileTypes: true });
  const folders = entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.') && e.name !== '@eaDir' && e.name !== '#recycle')
    .map((e) => ({ name: e.name, path: path.join(real, e.name) }))
    .filter((f) => { try { return fs.statSync(f.path).isDirectory(); } catch { return false; } })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const media = entries.filter((e) => e.isFile() && isSupported(e.name)).length; // directly in this folder
  const isRoot = ROOTS.some((r) => { try { return fs.realpathSync(r) === real; } catch { return false; } });
  return { path: real, parent: isRoot ? (ROOTS.length > 1 ? '' : null) : path.dirname(real), root: isRoot, folders, media, roots: ROOTS };
}

// ---------- Scanning ----------
const progress = new Map(); // sourceId -> live progress of a running or queued scan
const queue = [];
let running = false;

function scanStatus(id) {
  const p = progress.get(id);
  if (!p) return null;
  const { cancel, ...pub } = p;
  return pub;
}

/** Stop a queued or running scan. What was indexed so far is kept; nothing is removed. */
function cancelScan(id) {
  const p = progress.get(id);
  if (!p) return false;
  const i = queue.indexOf(id);
  if (i >= 0) { // not started yet: just drop it
    queue.splice(i, 1);
    progress.delete(id);
    return true;
  }
  p.cancel = true;
  p.state = 'stopping';
  return true;
}

function requestScan(id) {
  if (progress.has(id)) return progress.get(id);
  const p = { state: 'queued', found: 0, added: 0, updated: 0, removed: 0, errors: 0, lastError: null, current: null };
  progress.set(id, p);
  queue.push(id);
  runQueue();
  return p;
}

async function runQueue() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      try { await scanSource(id, progress.get(id)); }
      catch (e) { console.error(`Scan of drive ${id} failed:`, e); }
      finally { progress.delete(id); }
    }
  } finally { running = false; }
}

async function* walk(root, dir = root, unreadable = [], skipped = { heic: 0 }) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { unreadable.push(path.relative(root, dir)); return; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '@eaDir' || e.name === '#recycle') continue; // hidden, Synology thumbnails, recycle bins
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(root, full, unreadable, skipped);
    else if (e.isFile() && isSupported(e.name)) yield full;
    else if (e.isFile() && /\.(heic|heif)$/i.test(e.name)) skipped.heic++; // iPhone photos: not readable yet, but say so
  }
}

async function scanSource(id, p) {
  const src = db.prepare('SELECT * FROM sources WHERE id = ?').get(id);
  if (!src) return;
  p.state = 'scanning';
  const finish = (status) => {
    db.prepare("UPDATE sources SET last_scan_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), last_scan_status = ? WHERE id = ?").run(status, id);
    try { syncAutoAlbums(id); } catch (e) { console.error(`Albums for drive ${id}:`, e.message); }
  };
  if (!fs.existsSync(src.path)) return finish('error: folder not found (is the drive mounted?)');

  const known = new Map(db.prepare('SELECT id, rel_path, size, file_mtime, stored_name, source_id FROM photos WHERE source_id = ?').all(id).map((r) => [r.rel_path, r]));
  const seen = new Set();
  const del = db.prepare('DELETE FROM photos WHERE id = ?');

  const unreadable = []; // folders we couldn't list: keep what's indexed under them
  const skipped = { heic: 0 };
  const inflight = new Set();
  for await (const full of walk(src.path, src.path, unreadable, skipped)) {
    if (p.cancel) break;
    const rel = path.relative(src.path, full);
    seen.add(rel); // even if stat fails below, the file is there: don't drop it from the index
    let stat;
    try { stat = await fs.promises.stat(full); } catch { p.errors++; p.lastError = `${rel}: could not read`; continue; }
    p.found++;
    const old = known.get(rel);
    if (old && old.size === stat.size && Math.abs((old.file_mtime || 0) - stat.mtimeMs) < 1) continue;
    p.current = rel;
    const task = (async () => {
      try {
        if (old) {
          // Changed on disk: re-read it, keeping the same row so favorites and albums survive.
          await indexDriveFile(id, src.path, rel, stat, old.id);
          p.updated++;
        } else {
          await indexDriveFile(id, src.path, rel, stat);
          p.added++;
        }
      } catch (e) {
        p.errors++; p.lastError = `${rel}: ${e.message}`;
      }
    })();
    inflight.add(task); task.finally(() => inflight.delete(task));
    if (inflight.size >= SCAN_CONCURRENCY) await Promise.race(inflight);
  }
  await Promise.all(inflight);
  p.current = null;
  if (p.cancel) {
    // Stopped part-way: we haven't seen every file, so don't remove anything.
    const done = [`${p.found} items checked`, p.added && `${p.added} new`, p.updated && `${p.updated} updated`].filter(Boolean);
    return finish(`stopped: ${done.join(', ')} before the scan was stopped`);
  }

  // Files that disappeared. If nothing at all was found but we had items, the drive is
  // probably unmounted or empty by accident: keep the index rather than wiping it.
  if (seen.size === 0 && known.size > 0) return finish(`warning: no files found, kept ${known.size} indexed items (is the drive mounted?)`);
  const underUnreadable = (rel) => unreadable.some((d) => d === '' || rel.startsWith(d + path.sep));
  // One transaction for all the rows (one disk sync instead of one per file), then the thumbnails.
  const gone = [...known].filter(([rel]) => !seen.has(rel) && !underUnreadable(rel)).map(([, row]) => row);
  db.transaction(() => gone.forEach((row) => del.run(row.id)))();
  gone.forEach(removePhotoFiles);
  p.removed += gone.length;
  if (unreadable.length) { p.errors += unreadable.length; p.lastError = `could not open folder ${unreadable[0] || '(drive root)'}`; }
  const parts = [`${p.found} items`, p.added && `${p.added} new`, p.updated && `${p.updated} updated`, p.removed && `${p.removed} removed`, p.errors && `${p.errors} failed`, skipped.heic && `${skipped.heic} HEIC skipped (not supported yet)`].filter(Boolean);
  finish(`${p.errors ? 'warning' : 'ok'}: ${parts.join(', ')}${p.lastError ? ` (last error: ${p.lastError})` : ''}`);
}

// Put a drive's photos into albums for everyone who can see it: one album for the whole drive,
// or one per top-level folder. Only photos newer than the last sync are added, so anything a
// person takes out of the album stays out, and an album they delete is not recreated.
const AUTO_ALBUM_MODES = ['drive', 'folders'];
function syncAutoAlbums(sourceId) {
  const src = db.prepare('SELECT id, name, auto_album FROM sources WHERE id = ?').get(sourceId);
  if (!src || !AUTO_ALBUM_MODES.includes(src.auto_album)) return;
  const users = db.prepare('SELECT user_id FROM source_access WHERE source_id = ?').all(sourceId).map((r) => r.user_id);
  if (!users.length) return;
  const groups = new Map(); // folder key -> photo ids, oldest first
  for (const r of db.prepare('SELECT id, rel_path FROM photos WHERE source_id = ? ORDER BY id').all(sourceId)) {
    const rel = (r.rel_path || '').split(path.sep);
    const key = src.auto_album === 'drive' ? '' : rel.length > 1 ? rel[0] : '.';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r.id);
  }
  const getRow = db.prepare('SELECT album_id, last_photo_id FROM auto_albums WHERE source_id = ? AND user_id = ? AND folder = ?');
  const newAlbum = db.prepare('INSERT INTO albums (user_id, name, description) VALUES (?, ?, ?)');
  const newRow = db.prepare('INSERT INTO auto_albums (source_id, user_id, folder, album_id) VALUES (?, ?, ?, ?)');
  const add = db.prepare('INSERT OR IGNORE INTO album_photos (album_id, photo_id) VALUES (?, ?)');
  const mark = db.prepare('UPDATE auto_albums SET last_photo_id = ? WHERE source_id = ? AND user_id = ? AND folder = ?');
  db.transaction(() => {
    for (const uid of users) {
      for (const [key, ids] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
        let row = getRow.get(sourceId, uid, key);
        if (!row) {
          const name = key === '' || key === '.' ? src.name : key;
          const album = newAlbum.run(uid, name.slice(0, 200), `Added automatically from the drive "${src.name}"`).lastInsertRowid;
          newRow.run(sourceId, uid, key, album);
          row = { album_id: album, last_photo_id: 0 };
        }
        if (row.album_id == null) continue; // they deleted it
        let last = row.last_photo_id;
        for (const id of ids) if (id > row.last_photo_id) { add.run(row.album_id, id); last = id; }
        if (last !== row.last_photo_id) mark.run(last, sourceId, uid, key);
      }
    }
  })();
}

// Rescan drives on their schedule. Checked every minute; a scan never overlaps itself.
function startScheduler() {
  const tick = () => {
    const due = db.prepare(`SELECT id FROM sources WHERE enabled = 1 AND scan_interval_min > 0
      AND (last_scan_at IS NULL OR julianday('now') - julianday(last_scan_at) >= scan_interval_min / 1440.0)`).all();
    for (const { id } of due) requestScan(id);
  };
  setTimeout(tick, 5000).unref();
  setInterval(tick, 60e3).unref();
}

module.exports = { ROOTS, resolveDrivePath, listFolders, requestScan, scanStatus, cancelScan, startScheduler, syncAutoAlbums, AUTO_ALBUM_MODES };
