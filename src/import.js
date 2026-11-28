// Bulk-import an existing folder: node src/import.js /path/to/photos
const fs = require('fs');
const path = require('path');
const { ingestFile, isSupported } = require('./ingest');

async function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith('.')) yield* walk(full); }
    else if (e.isFile() && isSupported(e.name)) yield full;
  }
}

(async () => {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) { console.error('Usage: node src/import.js <folder>'); process.exit(1); }
  const counts = { added: 0, duplicate: 0, error: 0, unsupported: 0 };
  for await (const file of walk(path.resolve(dir))) {
    const r = await ingestFile(file, path.basename(file), { move: false });
    counts[r.status]++;
    if (r.status === 'error') console.error(`  ! ${file}: ${r.error}`);
    if ((counts.added + counts.duplicate) % 50 === 0) console.log(`  ${counts.added} added, ${counts.duplicate} duplicates…`);
  }
  console.log(`Done: ${counts.added} added, ${counts.duplicate} duplicates skipped, ${counts.error} errors.`);
})();
