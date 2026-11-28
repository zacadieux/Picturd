const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const sharp = require('sharp');
const exifr = require('exifr');
const { db, DIRS } = require('./db');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.avif']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.3gp', '.mpg', '.mpeg']);
const VIDEO_MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.3gp': 'video/3gpp', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg' };
const THUMB_SIZE = 480;
const PREVIEW_SIZE = 2048;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const mediaType = (name) => {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXT.has(ext) ? 'image' : VIDEO_EXT.has(ext) ? 'video' : null;
};
const isSupported = (name) => mediaType(name) !== null;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// Capture times are stored as naive local timestamps ("taken at 14:00" stays 14:00 wherever the server runs).
function toNaiveIso(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatExposure(t) {
  if (!t) return null;
  if (t >= 1) return `${Math.round(t * 10) / 10}s`;
  return `1/${Math.round(1 / t)}s`;
}

async function readExif(file) {
  try {
    return (await exifr.parse(file, {
      tiff: true, exif: true, gps: true,
      pick: ['DateTimeOriginal', 'CreateDate', 'Make', 'Model', 'LensModel', 'ISO', 'FNumber', 'ExposureTime', 'FocalLength', 'latitude', 'longitude'],
    })) || {};
  } catch { return {}; }
}

function ffprobe(file) {
  return new Promise((resolve, reject) => {
    execFile(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file], { maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return reject(new Error(err.code === 'ENOENT' ? 'ffprobe not installed: video support needs ffmpeg' : 'Could not read video'));
      try { resolve(JSON.parse(out)); } catch (e) { reject(e); }
    });
  });
}

// Grab one frame as PNG on stdout. ffmpeg applies rotation metadata automatically.
function videoFrame(file, atSeconds) {
  return new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG, ['-v', 'error', '-ss', String(atSeconds), '-i', file, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
    const chunks = [];
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg not installed: video support needs ffmpeg' : e.message)));
    ff.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (buf.length) resolve(buf); else reject(new Error(`ffmpeg could not extract a frame (exit ${code})`));
    });
  });
}

// Parse ISO 6709 "+40.7128-074.0060+010.000/" as written by phones.
function parseIso6709(s) {
  const m = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(s || '');
  return m ? { latitude: +m[1], longitude: +m[2] } : {};
}

async function probeVideo(file) {
  const info = await ffprobe(file);
  const v = (info.streams || []).find((s) => s.codec_type === 'video');
  if (!v) throw new Error('No video stream found');
  const tags = { ...(info.format?.tags || {}), ...(v.tags || {}) };
  const rotation = Math.abs(+(tags.rotate || v.side_data_list?.find((d) => d.rotation != null)?.rotation || 0)) % 180;
  const duration = +info.format?.duration || +v.duration || 0;
  // Apple writes local time with offset; most others write UTC creation_time.
  const created = tags['com.apple.quicktime.creationdate'] || tags.creation_time;
  let takenAt = null;
  if (created) {
    const d = new Date(created);
    // 1904/1970 epoch placeholders mean "unset"
    if (!isNaN(d) && d.getFullYear() > 1971) takenAt = toNaiveIso(d);
  }
  const loc = parseIso6709(tags['com.apple.quicktime.location.ISO6709'] || tags.location);
  const make = tags['com.apple.quicktime.make'], model = tags['com.apple.quicktime.model'];
  return {
    width: rotation === 90 ? v.height : v.width,
    height: rotation === 90 ? v.width : v.height,
    duration,
    codec: v.codec_name,
    takenAt,
    camera: [make, model].filter(Boolean).join(' ') || null,
    ...loc,
  };
}

function derivativePath(kind, storedName) {
  return path.join(kind === 'thumb' ? DIRS.thumbs : DIRS.previews, storedName.replace(/\.[^./]+$/, '') + '.webp');
}

async function writeDerivatives(input, storedName) {
  const base = sharp(input, { failOn: 'none', animated: false }).rotate();
  const thumb = derivativePath('thumb', storedName), preview = derivativePath('preview', storedName);
  fs.mkdirSync(path.dirname(thumb), { recursive: true });
  fs.mkdirSync(path.dirname(preview), { recursive: true });
  await base.clone().resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toFile(thumb);
  await base.clone().resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toFile(preview);
}

const insertStmt = db.prepare(`
  INSERT INTO photos (user_id, media_type, stored_name, original_name, mime, size, width, height, duration, video_codec,
    taken_at, taken_at_source, camera, lens, iso, aperture, exposure, focal_length, latitude, longitude, sha256)
  VALUES (@user_id, @media_type, @stored_name, @original_name, @mime, @size, @width, @height, @duration, @video_codec,
    @taken_at, @taken_at_source, @camera, @lens, @iso, @aperture, @exposure, @focal_length, @latitude, @longitude, @sha256)
`);

/**
 * Import one photo or video into a user's library. The source is moved (move=true) or copied.
 * Returns { status: 'added' | 'duplicate' | 'unsupported' | 'error', photo?, error? }
 */
async function ingestFile(srcPath, originalName, { userId, move = false, mtime } = {}) {
  if (!userId) throw new Error('userId required');
  const type = mediaType(originalName);
  if (!type) { if (move) fs.rmSync(srcPath, { force: true }); return { status: 'unsupported', name: originalName }; }
  let storedName;
  try {
    const hash = await sha256File(srcPath);
    const existing = db.prepare('SELECT * FROM photos WHERE user_id = ? AND sha256 = ?').get(userId, hash);
    if (existing) {
      if (move) fs.rmSync(srcPath, { force: true });
      return { status: 'duplicate', photo: existing, name: originalName };
    }
    const fileTime = toNaiveIso(mtime ? new Date(mtime) : fs.statSync(srcPath).mtime);
    const ext = path.extname(originalName).toLowerCase();
    let row;

    if (type === 'image') {
      const meta = await sharp(srcPath, { failOn: 'none' }).metadata();
      const exif = await readExif(srcPath);
      const rotated = meta.orientation && meta.orientation >= 5;
      const exifDate = exif.DateTimeOriginal || exif.CreateDate;
      const hasExifDate = exifDate instanceof Date && !isNaN(exifDate);
      const camera = [exif.Make, exif.Model].filter(Boolean).join(' ').trim() || null;
      row = {
        media_type: 'image',
        mime: `image/${meta.format}`,
        width: rotated ? meta.height : meta.width,
        height: rotated ? meta.width : meta.height,
        duration: null, video_codec: null,
        taken_at: hasExifDate ? toNaiveIso(exifDate) : fileTime,
        taken_at_source: hasExifDate ? 'exif' : 'file',
        camera: exif.Make && exif.Model && exif.Model.startsWith(exif.Make) ? exif.Model : camera,
        lens: exif.LensModel || null,
        iso: exif.ISO || null,
        aperture: exif.FNumber || null,
        exposure: formatExposure(exif.ExposureTime),
        focal_length: exif.FocalLength || null,
        latitude: typeof exif.latitude === 'number' ? exif.latitude : null,
        longitude: typeof exif.longitude === 'number' ? exif.longitude : null,
      };
    } else {
      const v = await probeVideo(srcPath);
      row = {
        media_type: 'video',
        mime: VIDEO_MIME[ext] || 'video/mp4',
        width: v.width, height: v.height,
        duration: v.duration || null, video_codec: v.codec || null,
        taken_at: v.takenAt || fileTime,
        taken_at_source: v.takenAt ? 'metadata' : 'file',
        camera: v.camera, lens: null, iso: null, aperture: null, exposure: null, focal_length: null,
        latitude: v.latitude ?? null, longitude: v.longitude ?? null,
      };
    }

    storedName = `u${userId}/${row.taken_at.slice(0, 7)}/${hash.slice(0, 16)}${ext}`;
    const dest = path.join(DIRS.originals, storedName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });

    if (type === 'image') await writeDerivatives(srcPath, storedName);
    else {
      const at = row.duration > 2 ? Math.min(1, row.duration / 10) : 0;
      await writeDerivatives(await videoFrame(srcPath, at).catch(() => videoFrame(srcPath, 0)), storedName);
    }

    if (move) {
      try { fs.renameSync(srcPath, dest); } catch { fs.copyFileSync(srcPath, dest); fs.rmSync(srcPath, { force: true }); }
    } else fs.copyFileSync(srcPath, dest);

    Object.assign(row, { user_id: userId, stored_name: storedName, original_name: originalName, size: fs.statSync(dest).size, sha256: hash });
    const info = insertStmt.run(row);
    return { status: 'added', photo: { id: info.lastInsertRowid, favorite: 0, ...row }, name: originalName };
  } catch (err) {
    if (move) fs.rmSync(srcPath, { force: true });
    if (storedName) removeFiles(storedName);
    return { status: 'error', name: originalName, error: err.message };
  }
}

function removeFiles(storedName) {
  fs.rmSync(path.join(DIRS.originals, storedName), { force: true });
  fs.rmSync(derivativePath('thumb', storedName), { force: true });
  fs.rmSync(derivativePath('preview', storedName), { force: true });
}
const removePhotoFiles = (photo) => removeFiles(photo.stored_name);

module.exports = { ingestFile, isSupported, mediaType, removePhotoFiles, derivativePath, IMAGE_EXT, VIDEO_EXT };
