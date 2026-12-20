// HEIC/HEIF photos (what iPhones take). sharp's bundled libvips can read the file's header but
// not its HEVC pictures, so the pixels come from libheif's command-line decoder (heif-dec, called
// heif-convert before libheif 1.18), which the Docker image installs. Without it, HEIC stays
// unsupported, as before: the phone app still keeps those files on a drive as a backup.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawnSync } = require('child_process');

const HEIC_EXT = new Set(['.heic', '.heif', '.hif']);
const isHeic = (name) => HEIC_EXT.has(path.extname(String(name)).toLowerCase());

let tool; // undefined: not looked for yet; null: none installed
function decoder() {
  if (tool !== undefined) return tool;
  tool = null;
  if (process.env.HEIF_DECODER === 'off') return tool;
  for (const cmd of [process.env.HEIF_DECODER, 'heif-dec', 'heif-convert'].filter(Boolean)) {
    const r = spawnSync(cmd, ['--version'], { stdio: 'ignore', timeout: 5000 });
    if (!r.error) { tool = cmd; break; }
  }
  return tool;
}
const heicSupported = () => !!decoder();

/**
 * Decode a HEIC file's main picture to a JPEG buffer, already turned upright (libheif applies the
 * file's own rotation and mirroring, so don't rotate it again by its EXIF orientation).
 */
async function decodeHeic(file) {
  const cmd = decoder();
  if (!cmd) throw new Error('HEIC photos need libheif (heif-dec), which is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-heic-'));
  try {
    const out = path.join(dir, 'out.jpg');
    await new Promise((resolve, reject) => {
      execFile(cmd, ['-q', '95', file, out], { timeout: 120e3, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err) reject(new Error(`Could not decode HEIC: ${String(stderr || err.message).trim().split('\n').pop()}`));
        else resolve();
      });
    });
    // Files with several pictures (bursts) come out as out-1.jpg, out-2.jpg...: the first is the main one.
    const made = fs.readdirSync(dir).filter((f) => /^out(-\d+)?\.jpg$/.test(f)).sort((a, b) => a.length - b.length || a.localeCompare(b));
    if (!made.length) throw new Error('Could not decode HEIC: no picture in the file');
    return fs.readFileSync(path.join(dir, made[0]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { HEIC_EXT, isHeic, heicSupported, decodeHeic };
