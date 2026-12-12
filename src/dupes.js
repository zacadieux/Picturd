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
  // Works on row positions with typed arrays and number keys: at 100k items the version with a
  // Map per id, string bucket keys and a group array for every item took about a second.
  const n = rows.length, parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

  // Same file.
  const byQ = new Map();
  for (let i = 0; i < n; i++) { const q = rows[i].qhash; if (q) { const j = byQ.get(q); if (j === undefined) byQ.set(q, i); else join(j, i); } }

  // Looks the same. Two hashes within a few bits must agree exactly on at least one of four
  // 16-bit bands, so only items sharing a band are compared.
  if (maxBits >= 0) {
    const usable = [], hi = [], lo = [];
    for (let i = 0; i < n; i++) {
      const h = rows[i].phash;
      if (!h || h.length !== 16) continue;
      const a = parseInt(h.slice(0, 8), 16), b = parseInt(h.slice(8), 16), set = popcount(a) + popcount(b);
      // Plain images (all black, a clear sky) hash to nearly all 0s or 1s and would match each other.
      if (set >= 6 && set <= 58) { usable.push(i); hi.push(a); lo.push(b); }
    }
    const m = usable.length, bits = (a, b) => popcount(hi[a] ^ hi[b]) + popcount(lo[a] ^ lo[b]);
    // Per band, sort (band value, kind, position) as one number; equal keys then sit side by side.
    const keys = new Float64Array(m);
    for (let band = 0; band < 4; band++) {
      const shift = band % 2 ? 0 : 16;
      for (let k = 0; k < m; k++) {
        const word = band < 2 ? hi[k] : lo[k];
        keys[k] = ((((word >>> shift) & 0xffff) * 2 + (rows[usable[k]].media_type === 'video' ? 1 : 0)) * 2 ** 22) + k;
      }
      keys.sort();
      for (let s = 0; s < m;) {
        const key = Math.floor(keys[s] / 2 ** 22);
        let e = s + 1; while (e < m && Math.floor(keys[e] / 2 ** 22) === key) e++;
        if (e - s >= 2 && e - s <= 400) { // a huge bucket means a degenerate hash
          for (let i = s; i < e; i++) for (let j = i + 1; j < e; j++) {
            const ki = keys[i] % 2 ** 22, kj = keys[j] % 2 ** 22, a = usable[ki], b = usable[kj];
            if (find(a) !== find(b) && bits(ki, kj) <= maxBits) join(a, b);
          }
        }
        s = e;
      }
    }
  }
  // Only items joined to something end up in a group.
  const size = new Int32Array(n);
  for (let i = 0; i < n; i++) size[find(i)]++;
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i); if (size[r] < 2) continue;
    const g = groups.get(r); if (g) g.push(rows[i]); else groups.set(r, [rows[i]]);
  }
  return [...groups.values()];
}
function popcount(x) {
  x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// Which copy to keep: the most pixels, then the biggest file, then one on a drive (those can't
// be deleted from Picturd anyway), then the oldest.
function pickKeeper(group) {
  return [...group].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0))
    || (b.size || 0) - (a.size || 0) || (b.source_id ? 1 : 0) - (a.source_id ? 1 : 0) || a.id - b.id)[0];
}

module.exports = { runBackfill, backfill, groupDuplicates, pickKeeper, SIMILAR_BITS };
