// Finding duplicates: exact copies (same file) and look-alikes (same picture, resized,
// recompressed or lightly edited), across someone's uploads and the drives they can see.
const fs = require('fs');
const path = require('path');
const { db, DIRS } = require('./db');
const { quickHash, lookHash, distance } = require('./fingerprint');
const { derivativePath } = require('./ingest');

// Look hashes this many bits apart or closer count as the same picture (of 64).
const SIMILAR_BITS = Math.max(0, Math.min(12, +(process.env.DUPLICATE_SIMILARITY ?? 4)));

// ---------- Background fingerprinting for items indexed before fingerprints existed ----------
const backfill = { running: false, done: 0, total: 0 };
const failed = new Set(); // ids that couldn't be read this run (e.g. drive offline): retried after a restart

function originalFile(p) {
  if (!p.source_id) return path.join(DIRS.originals, p.stored_name);
  const src = db.prepare('SELECT path FROM sources WHERE id = ?').get(p.source_id);
  return src ? path.join(src.path, p.rel_path) : null;
}

async function fingerprintRow(p) {
  const set = {};
  if (!p.qhash) { const f = originalFile(p); if (f) set.qhash = await quickHash(f).catch(() => null); }
  if (!p.phash) set.phash = await lookHash(derivativePath('thumb', p.stored_name)).catch(() => null);
  const cols = Object.keys(set).filter((k) => set[k]);
  if (cols.length) db.prepare(`UPDATE photos SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...set, id: p.id });
  if (cols.length < Object.keys(set).length) failed.add(p.id);
}

/** Fingerprint everything still missing one. Safe to call repeatedly; only one run at a time. */
async function runBackfill() {
  if (backfill.running) return;
  backfill.running = true;
  try {
    const pending = () => db.prepare('SELECT COUNT(*) AS n FROM photos WHERE qhash IS NULL OR phash IS NULL').get().n;
    backfill.total = pending() - failed.size; backfill.done = 0;
    const next = db.prepare('SELECT * FROM photos WHERE (qhash IS NULL OR phash IS NULL) AND id > ? ORDER BY id LIMIT 100');
    let last = 0;
    for (;;) {
      const batch = next.all(last);
      if (!batch.length) break;
      last = batch[batch.length - 1].id;
      const rows = batch.filter((r) => !failed.has(r.id));
      for (let i = 0; i < rows.length; i += 2) { // two at a time: gentle on a NAS
        await Promise.all(rows.slice(i, i + 2).map((r) => fingerprintRow(r).catch(() => failed.add(r.id))));
        backfill.done += Math.min(2, rows.length - i);
      }
    }
  } finally { backfill.running = false; backfill.total = 0; backfill.done = 0; }
}

// ---------- Grouping ----------
// rows: { id, qhash, phash, media_type, ... }. Returns arrays of rows that are duplicates.
function groupDuplicates(rows, maxBits = SIMILAR_BITS) {
  const parent = new Map(rows.map((r) => [r.id, r.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };

  // Same file.
  const byQ = new Map();
  for (const r of rows) if (r.qhash) { if (byQ.has(r.qhash)) join(byQ.get(r.qhash), r.id); else byQ.set(r.qhash, r.id); }

  // Looks the same. Two hashes within a few bits must agree exactly on at least one of four
  // 16-bit bands, so only items sharing a band are compared.
  if (maxBits >= 0) {
    const usable = rows.filter((r) => r.phash && flatness(r.phash));
    for (let band = 0; band < 4; band++) {
      const buckets = new Map();
      for (const r of usable) {
        const key = `${r.media_type}:${r.phash.slice(band * 4, band * 4 + 4)}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(r);
      }
      for (const list of buckets.values()) {
        if (list.length < 2 || list.length > 400) continue; // a huge bucket means a degenerate hash
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          if (find(list[i].id) !== find(list[j].id) && distance(list[i].phash, list[j].phash) <= maxBits) join(list[i].id, list[j].id);
        }
      }
    }
  }
  const groups = new Map();
  for (const r of rows) { const g = find(r.id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
  return [...groups.values()].filter((g) => g.length > 1);
}
// Plain images (all black, a clear sky) hash to nearly all 0s or 1s and would match each other.
function flatness(h) {
  let n = 0; for (const c of h) n += [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4][parseInt(c, 16)];
  return n >= 6 && n <= 58;
}

// Which copy to keep: the most pixels, then the biggest file, then one on a drive (those can't
// be deleted from Picturd anyway), then the oldest.
function pickKeeper(group) {
  return [...group].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0))
    || (b.size || 0) - (a.size || 0) || (b.source_id ? 1 : 0) - (a.source_id ? 1 : 0) || a.id - b.id)[0];
}

module.exports = { runBackfill, backfill, groupDuplicates, pickKeeper, SIMILAR_BITS };
