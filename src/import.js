// Bulk-import an existing folder into one user's library:
//   node src/import.js --user <username> /path/to/photos
const fs = require('fs');
const path = require('path');
const { db } = require('./db');
const { ingestFile, isSupported } = require('./ingest');

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith('.')) yield* walk(full); }
    else if (e.isFile() && isSupported(e.name)) yield full;
  }
}

(async () => {
  const args = process.argv.slice(2);
  const ui = args.indexOf('--user');
  const username = ui >= 0 ? args.splice(ui, 2)[1] : null;
  const dir = args[0];
  const users = db.prepare('SELECT id, username FROM users').all();
  const user = username ? db.prepare('SELECT id, username FROM users WHERE username = ?').get(username) : users.length === 1 ? users[0] : null;
  if (!dir || !fs.existsSync(dir) || !user) {
    console.error('Usage: node src/import.js --user <username> <folder>');
    if (!users.length) console.error('No accounts yet: open Picturd in a browser and create the first one.');
    else if (!user) console.error(`Known users: ${users.map((u) => u.username).join(', ')}`);
    process.exit(1);
  }
  console.log(`Importing ${path.resolve(dir)} into ${user.username}'s library…`);
  const counts = { added: 0, duplicate: 0, error: 0, unsupported: 0 };
  for (const file of walk(path.resolve(dir))) {
    const r = await ingestFile(file, path.basename(file), { userId: user.id, move: false });
    counts[r.status]++;
    if (r.status === 'error') console.error(`  ! ${file}: ${r.error}`);
    const n = counts.added + counts.duplicate;
    if (n && n % 50 === 0) console.log(`  ${counts.added} added, ${counts.duplicate} duplicates…`);
  }
  console.log(`Done: ${counts.added} added, ${counts.duplicate} duplicates skipped, ${counts.error} errors.`);
})();
