// Settings > Server > Check library: looks at every item once, in the background.
// - An upload whose original file is gone is listed (it can't be fixed here; it can go to the trash).
// - A missing thumbnail or preview is made again from the original.
// - Items on a drive whose file is gone are only counted: the drive's next scan removes them,
//   and a drive that isn't mounted right now shouldn't lose anything.
const fs = require('fs');
const { db } = require('./db');
const { derivativePath, rebuildDerivatives } = require('./ingest');

const LIST_MAX = 500;
let job = { state: 'idle' };
let missingAll = []; // every missing upload's id (the list in job stops at LIST_MAX)

const fresh = () => ({
  state: 'running', started_at: new Date().toISOString(), finished_at: null, total: 0, checked: 0,
  rebuilt: 0, rebuild_failed: 0, missing_count: 0, missing: [], drive_missing: 0, drives_offline: [], error: null,
});

/** originalPath(photo) -> absolute path of its original (from server.js). */
async function run(originalPath) {
  if (job.state === 'running') return job;
  job = fresh(); missingAll = [];
  const j = job;
  (async () => {
    try {
      j.total = db.prepare('SELECT COUNT(*) AS n FROM photos').get().n;
      const page = db.prepare(`SELECT p.id, p.user_id, p.source_id, p.rel_path, p.stored_name, p.original_name, p.media_type, p.duration,
          p.taken_at, p.deleted_at, u.display_name AS owner FROM photos p LEFT JOIN users u ON u.id = p.user_id WHERE p.id > ? ORDER BY p.id LIMIT 500`);
      const sources = new Map(db.prepare('SELECT id, name, path FROM sources').all().map((s) => [s.id, { ...s, online: fs.existsSync(s.path) }]));
      for (let last = 0; ;) {
        const rows = page.all(last);
        if (!rows.length) break;
        for (const p of rows) {
          last = p.id; j.checked++;
          const src = p.source_id ? sources.get(p.source_id) : null;
          if (src && !src.online) continue; // counted per drive below
          const file = originalPath(p);
          if (!file || !fs.existsSync(file)) {
            if (p.source_id) j.drive_missing++;
            else {
              j.missing_count++;
              if (!p.deleted_at) missingAll.push(p.id);
              if (j.missing.length < LIST_MAX) j.missing.push({ id: p.id, name: p.original_name, owner: p.owner, taken_at: p.taken_at, in_trash: !!p.deleted_at });
            }
            continue;
          }
          if (fs.existsSync(derivativePath('thumb', p.stored_name)) && fs.existsSync(derivativePath('preview', p.stored_name))) continue;
          try { await rebuildDerivatives(file, p); j.rebuilt++; }
          catch (e) { j.rebuild_failed++; console.warn(`Check library: couldn't make a thumbnail for ${p.original_name} (${e.message})`); }
        }
        await new Promise((r) => setImmediate(r)); // let requests through between pages
      }
      j.drives_offline = [...sources.values()].filter((s) => !s.online).map((s) => ({ id: s.id, name: s.name, path: s.path,
        items: db.prepare('SELECT COUNT(*) AS n FROM photos WHERE source_id = ?').get(s.id).n }));
      j.state = 'done';
    } catch (e) {
      j.state = 'failed'; j.error = e.message;
    } finally {
      j.finished_at = new Date().toISOString();
      console.log(`Check library: ${j.checked} items checked, ${j.rebuilt} thumbnails rebuilt, ${j.missing_count} originals missing`);
    }
  })();
  return j;
}

const status = () => job;
/** Ids of uploads whose original is gone, as found by the last check (not yet in the trash). */
const missingIds = () => (job.state === 'done' ? missingAll : []);
/** After those went to the trash. */
function markTrashed(ids) {
  const set = new Set(ids);
  missingAll = missingAll.filter((id) => !set.has(id));
  for (const m of job.missing || []) if (set.has(m.id)) m.in_trash = true;
}

module.exports = { run, status, missingIds, markTrashed };
