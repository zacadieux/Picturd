// Fingerprints used to find duplicates.
const fs = require('fs');
const crypto = require('crypto');
const sharp = require('sharp');

const EDGE = 64 * 1024;

/**
 * "Same file" fingerprint: the size plus the first and last 64 KB. Reading 128 KB instead of
 * the whole file keeps it cheap on a NAS with large videos, and two different photos or videos
 * practically never share size, start and end.
 */
async function quickHash(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const h = crypto.createHash('sha1').update(`${size}:`);
    const head = Buffer.alloc(Math.min(EDGE, size));
    await fh.read(head, 0, head.length, 0);
    h.update(head);
    if (size > EDGE) {
      const tail = Buffer.alloc(Math.min(EDGE, size - EDGE));
      await fh.read(tail, 0, tail.length, size - tail.length);
      h.update(tail);
    }
    return h.digest('hex').slice(0, 32);
  } finally { await fh.close(); }
}

/**
 * "Looks the same" fingerprint: a difference hash (dHash). The image is shrunk to 9x8 grey
 * pixels and each bit says whether a pixel is brighter than its right-hand neighbour. Resized,
 * recompressed or lightly edited copies land within a few bits of each other. 16 hex chars.
 */
async function lookHash(imageFile) {
  const px = await sharp(imageFile, { failOn: 'none' }).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits = (bits << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  return bits.toString(16).padStart(16, '0');
}

// Number of differing bits between two look hashes.
function distance(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
  while (x) { x &= x - 1n; n++; }
  return n;
}

module.exports = { quickHash, lookHash, distance };
