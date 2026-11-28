const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const exifr = require('exifr');
const { db, DIRS } = require('./db');

const SUPPORTED = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.avif']);
const THUMB_SIZE = 480;
const PREVIEW_SIZE = 2048;

function isSupported(name) {
  return SUPPORTED.has(path.extname(name).toLowerCase());
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// EXIF dates have no timezone; exifr returns them as Date in the server's local zone.
// We store them as a naive local timestamp so "taken at 14:00" stays 14:00 wherever the server runs.
function toNaiveIso(d) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatExposure(t) {
  if (!t) return null;
  if (t >= 1) return `${Math.round(t * 10) / 10}s`;
  return `1/${Math.round(1 / t)}s`;
}

async function readExif(file) {
  try {
    const e = await exifr.parse(file, {
      tiff: true, exif: true, gps: true,
      pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate', 'Make', 'Model', 'LensModel',
        'ISO', 'FNumber', 'ExposureTime', 'FocalLength', 'latitude', 'longitude'],
    });
    return e || {};
  } catch {
    return {};
  }
}

const insertStmt = db.prepare(`
  INSERT INTO photos (stored_name, original_name, mime, size, width, height, taken_at, taken_at_source,
    camera, lens, iso, aperture, exposure, focal_length, latitude, longitude, sha256)
  VALUES (@stored_name, @original_name, @mime, @size, @width, @height, @taken_at, @taken_at_source,
    @camera, @lens, @iso, @aperture, @exposure, @focal_length, @latitude, @longitude, @sha256)
`);

/**
 * Import one image file. The source file is moved (if move=true) or copied into the library.
 * Returns { status: 'added' | 'duplicate' | 'unsupported' | 'error', photo?, error? }
 */
async function ingestFile(srcPath, originalName, { move = false, mtime } = {}) {
  if (!isSupported(originalName)) return { status: 'unsupported', name: originalName };
  try {
    const hash = await sha256File(srcPath);
    const existing = db.prepare('SELECT * FROM photos WHERE sha256 = ?').get(hash);
    if (existing) {
      if (move) fs.rmSync(srcPath, { force: true });
      return { status: 'duplicate', photo: existing, name: originalName };
    }

    const meta = await sharp(srcPath, { failOn: 'none' }).metadata();
    const exif = await readExif(srcPath);
    // Account for EXIF orientation when reporting dimensions.
    const rotated = meta.orientation && meta.orientation >= 5;
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;

    const exifDate = exif.DateTimeOriginal || exif.CreateDate;
    let takenAt, source;
    if (exifDate instanceof Date && !isNaN(exifDate)) {
      takenAt = toNaiveIso(exifDate); source = 'exif';
    } else {
      const stat = fs.statSync(srcPath);
      takenAt = toNaiveIso(mtime ? new Date(mtime) : stat.mtime); source = 'file';
    }

    const ext = path.extname(originalName).toLowerCase();
    const storedName = `${takenAt.slice(0, 7)}/${hash.slice(0, 16)}${ext}`;
    const dest = path.join(DIRS.originals, storedName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });

    await makeDerivatives(srcPath, hash);

    if (move) {
      try { fs.renameSync(srcPath, dest); } catch { fs.copyFileSync(srcPath, dest); fs.rmSync(srcPath, { force: true }); }
    } else {
      fs.copyFileSync(srcPath, dest);
    }

    const camera = [exif.Make, exif.Model].filter(Boolean).join(' ').trim() || null;
    const row = {
      stored_name: storedName,
      original_name: originalName,
      mime: `image/${meta.format === 'jpeg' ? 'jpeg' : meta.format}`,
      size: fs.statSync(dest).size,
      width, height,
      taken_at: takenAt,
      taken_at_source: source,
      camera: camera && exif.Model && exif.Make && exif.Model.startsWith(exif.Make) ? exif.Model : camera,
      lens: exif.LensModel || null,
      iso: exif.ISO || null,
      aperture: exif.FNumber || null,
      exposure: formatExposure(exif.ExposureTime),
      focal_length: exif.FocalLength || null,
      latitude: typeof exif.latitude === 'number' ? exif.latitude : null,
      longitude: typeof exif.longitude === 'number' ? exif.longitude : null,
      sha256: hash,
    };
    const info = insertStmt.run(row);
    return { status: 'added', photo: { id: info.lastInsertRowid, ...row }, name: originalName };
  } catch (err) {
    if (move) fs.rmSync(srcPath, { force: true });
    return { status: 'error', name: originalName, error: err.message };
  }
}

async function makeDerivatives(src, hash) {
  const base = sharp(src, { failOn: 'none', animated: false }).rotate();
  await base.clone().resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 }).toFile(path.join(DIRS.thumbs, `${hash}.webp`));
  await base.clone().resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 }).toFile(path.join(DIRS.previews, `${hash}.webp`));
}

function removePhotoFiles(photo) {
  fs.rmSync(path.join(DIRS.originals, photo.stored_name), { force: true });
  fs.rmSync(path.join(DIRS.thumbs, `${photo.sha256}.webp`), { force: true });
  fs.rmSync(path.join(DIRS.previews, `${photo.sha256}.webp`), { force: true });
}

module.exports = { ingestFile, isSupported, removePhotoFiles, makeDerivatives, SUPPORTED };
