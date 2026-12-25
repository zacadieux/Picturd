// Nightly copies of picturd.db: users, albums, favorites, shares, edits to dates, and what was
// indexed where. Photos and videos themselves are files on disk and are not copied here.
// SQLite's online backup makes a consistent copy while Picturd keeps running.
//
// PICTURD_BACKUPS=off      turn it off
// PICTURD_BACKUP_DIR       where the copies go (default <data>/backups; another disk is better)
// PICTURD_BACKUP_KEEP      how many daily copies to keep (default 7)
// PICTURD_BACKUP_HOUR      the hour of the day it runs, server time (default 3)
const fs = require('fs');
const path = require('path');
const { db, DIRS } = require('./db');

const ENABLED = !/^(off|false|no|0)$/i.test(String(process.env.PICTURD_BACKUPS || ''));
const DIR = path.resolve(process.env.PICTURD_BACKUP_DIR || path.join(DIRS.root, 'backups'));
const KEEP = Math.max(1, Math.round(+process.env.PICTURD_BACKUP_KEEP || 7));
const HOUR = Math.min(23, Math.max(0, Math.round(+(process.env.PICTURD_BACKUP_HOUR ?? 3)) || 0));
const NAME_RE = /^picturd-(\d{4}-\d{2}-\d{2})\.db$/;

const state = { running: false, last: null }; // last: { at, name, size, ms } or { at, error }

const pad = (n) => String(n).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The copies on disk, newest first. */
function list() {
  let names = [];
  try { names = fs.readdirSync(DIR).filter((n) => NAME_RE.test(n)); } catch { return []; }
  return names.sort().reverse().map((name) => {
    const st = fs.statSync(path.join(DIR, name));
    return { name, date: NAME_RE.exec(name)[1], size: st.size, at: st.mtime.toISOString() };
  });
}

/** Copy the database now (today's copy is replaced), then drop copies past KEEP. */
async function run() {
  if (state.running) throw Object.assign(new Error('A backup is already running'), { status: 409 });
  state.running = true;
  const started = Date.now();
  const name = `picturd-${today()}.db`, file = path.join(DIR, name), part = `${file}.part`;
  try {
    fs.mkdirSync(DIR, { recursive: true });
    await db.backup(part);
    fs.renameSync(part, file);
    for (const old of list().slice(KEEP)) fs.rmSync(path.join(DIR, old.name), { force: true });
    state.last = { at: new Date().toISOString(), name, size: fs.statSync(file).size, ms: Date.now() - started };
    console.log(`Backup: saved ${file} (${Math.round(state.last.size / 1024)} KB in ${state.last.ms} ms)`);
    return state.last;
  } catch (e) {
    fs.rmSync(part, { force: true });
    state.last = { at: new Date().toISOString(), error: e.message };
    console.warn(`Backup: failed (${e.message})`);
    throw e;
  } finally {
    state.running = false;
  }
}

// Runs once a day at HOUR, and also soon after start when the newest copy is over a day old
// (the server was off at that hour, or this is the first start with backups).
function due(now = new Date()) {
  const newest = list()[0];
  if (newest?.date === today(now)) return false;
  if (!newest || now - Date.parse(newest.at) > 26 * 3600e3) return true;
  return now.getHours() >= HOUR;
}
function start() {
  if (!ENABLED) return;
  const tick = () => { if (!state.running && due()) run().catch(() => {}); };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 10 * 60e3).unref();
}

const status = () => ({ enabled: ENABLED, dir: DIR, keep: KEEP, hour: HOUR, running: state.running, last: state.last, files: list() });
/** Full path of one copy, for download; null if the name isn't one of ours. */
const filePath = (name) => (NAME_RE.test(String(name)) && fs.existsSync(path.join(DIR, name)) ? path.join(DIR, name) : null);

module.exports = { run, start, status, filePath, list, due };
