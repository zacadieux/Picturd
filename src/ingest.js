const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const sharp = require('sharp');
const exifr = require('exifr');
const { db, DIRS } = require('./db');
const { quickHash, lookHash } = require('./fingerprint');
const { isHeic, heicSupported, decodeHeic } = require('./heic');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.avif']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.3gp', '.mpg', '.mpeg']);
const VIDEO_MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.3gp': 'video/3gpp', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg' };
const THUMB_SIZE = 480;
const PREVIEW_SIZE = 2048;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const mediaType = (name) => {
  const ext = path.extname(name).toLowerCase();
  if (isHeic(name)) return heicSupported() ? 'image' : null;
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

// HEIC pixels decoded by readMedia, kept for buildDerivatives so the file is decoded only once.
const decodedHeic = new WeakMap();

async function writeDerivatives(input, storedName, { upright = false } = {}) {
  const thumb = derivativePath('thumb', storedName), preview = derivativePath('preview', storedName);
  fs.mkdirSync(path.dirname(thumb), { recursive: true });
  fs.mkdirSync(path.dirname(preview), { recursive: true });
  // Decode the original once, down to preview size, and make both files from those pixels. It used
  // to be decoded twice, which also meant reading it twice from a drive (about 25% slower).
  // upright: already turned the right way (decoded HEIC), so don't apply the EXIF orientation again.
  const img = sharp(input, { failOn: 'none', animated: false });
  const { data, info } = await (upright ? img : img.rotate())
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
    .raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } };
  await Promise.all([
    sharp(data, raw).webp({ quality: 85 }).toFile(preview),
    sharp(data, raw).resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toFile(thumb),
  ]);
}

const insertStmt = db.prepare(`
  INSERT INTO photos (user_id, source_id, rel_path, file_mtime, media_type, stored_name, original_name, mime, size, width, height, duration, video_codec,
    taken_at, taken_at_source, camera, lens, iso, aperture, exposure, focal_length, latitude, longitude, sha256, qhash, phash)
  VALUES (@user_id, @source_id, @rel_path, @file_mtime, @media_type, @stored_name, @original_name, @mime, @size, @width, @height, @duration, @video_codec,
    @taken_at, @taken_at_source, @camera, @lens, @iso, @aperture, @exposure, @focal_length, @latitude, @longitude, @sha256, @qhash, @phash)
`);

/** Read capture date, dimensions and camera/video details from a file. */
async function readMedia(srcPath, originalName, fileDate) {
  const type = mediaType(originalName);
  const ext = path.extname(originalName).toLowerCase();
  const fileTime = toNaiveIso(fileDate);
  if (type === 'image') {
    const heic = isHeic(originalName) ? await decodeHeic(srcPath) : null;
    const meta = await sharp(heic || srcPath, { failOn: 'none' }).metadata();
    const exif = await readExif(srcPath);
    const rotated = !heic && meta.orientation && meta.orientation >= 5;
    const exifDate = exif.DateTimeOriginal || exif.CreateDate;
    const hasExifDate = exifDate instanceof Date && !isNaN(exifDate);
    const camera = [exif.Make, exif.Model].filter(Boolean).join(' ').trim() || null;
    const row = {
      media_type: 'image',
      mime: heic ? 'image/heic' : ext === '.avif' ? 'image/avif' : meta.format === 'jpeg' || meta.format === 'jpg' ? 'image/jpeg' : `image/${meta.format}`,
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
    if (heic) decodedHeic.set(row, heic);
    return row;
  }
  const v = await probeVideo(srcPath);
  return {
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

/** Make an item's thumbnail and preview again from its original (Check library). */
async function rebuildDerivatives(srcPath, photo) {
  if (photo.media_type === 'image' && isHeic(srcPath)) return writeDerivatives(await decodeHeic(srcPath), photo.stored_name, { upright: true });
  return buildDerivatives(srcPath, { media_type: photo.media_type, duration: photo.duration }, photo.stored_name);
}

// Duplicate fingerprints for a freshly indexed item. A failure here never blocks indexing.
async function fingerprints(file, storedName) {
  const [qhash, phash] = await Promise.all([quickHash(file).catch(() => null), lookHash(derivativePath('thumb', storedName)).catch(() => null)]);
  return { qhash, phash };
}

async function buildDerivatives(srcPath, row, storedName) {
  if (row.media_type === 'image') {
    const heic = decodedHeic.get(row);
    return heic ? writeDerivatives(heic, storedName, { upright: true }) : writeDerivatives(srcPath, storedName);
  }
  const at = row.duration > 2 ? Math.min(1, row.duration / 10) : 0;
  return writeDerivatives(await videoFrame(srcPath, at).catch(() => videoFrame(srcPath, 0)), storedName);
}

/**
 * Import one photo or video into a user's library. The source is moved (move=true) or copied.
 * Returns { status: 'added' | 'duplicate' | 'unsupported' | 'error', photo?, error? }
 */
async function ingestFile(srcPath, originalName, { userId, move = false, mtime } = {}) {
  if (!userId) throw new Error('userId required');
  if (!mediaType(originalName)) { if (move) fs.rmSync(srcPath, { force: true }); return { status: 'unsupported', name: originalName }; }
  let storedName;
  try {
    const hash = await sha256File(srcPath);
    const existing = db.prepare('SELECT * FROM photos WHERE user_id = ? AND sha256 = ?').get(userId, hash);
    if (existing) {
      if (move) fs.rmSync(srcPath, { force: true });
      // Uploading something that's in the trash brings it back.
      if (existing.deleted_at) {
        db.prepare('UPDATE photos SET deleted_at = NULL WHERE id = ?').run(existing.id);
        return { status: 'restored', photo: { ...existing, deleted_at: null }, name: originalName };
      }
      return { status: 'duplicate', photo: existing, name: originalName };
    }
    const row = await readMedia(srcPath, originalName, mtime ? new Date(mtime) : fs.statSync(srcPath).mtime);
    const ext = path.extname(originalName).toLowerCase();
    storedName = `u${userId}/${row.taken_at.slice(0, 7)}/${hash.slice(0, 16)}${ext}`;
    const dest = path.join(DIRS.originals, storedName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await buildDerivatives(srcPath, row, storedName);
    Object.assign(row, await fingerprints(srcPath, storedName));
    if (move) {
      try { fs.renameSync(srcPath, dest); } catch { fs.copyFileSync(srcPath, dest); fs.rmSync(srcPath, { force: true }); }
    } else fs.copyFileSync(srcPath, dest);

    Object.assign(row, { user_id: userId, source_id: null, rel_path: null, file_mtime: null, stored_name: storedName, original_name: originalName, size: fs.statSync(dest).size, sha256: hash });
    const info = insertStmt.run(row);
    return { status: 'added', photo: { id: info.lastInsertRowid, ...row }, name: originalName };
  } catch (err) {
    if (move) fs.rmSync(srcPath, { force: true });
    if (storedName) removeFiles(storedName);
    return { status: 'error', name: originalName, error: err.message };
  }
}

/**
 * Index a file that lives on a drive, without copying it. Only thumbnails and previews are written.
 * stat is the fs.Stats of the file; relPath is relative to the drive root.
 */
async function indexDriveFile(sourceId, root, relPath, stat, existingId = null) {
  const full = path.join(root, relPath);
  const key = crypto.createHash('sha1').update(`${sourceId}:${relPath}`).digest('hex');
  const storedName = `s${sourceId}/${key.slice(0, 2)}/${key.slice(2, 22)}${path.extname(relPath).toLowerCase()}`;
  const row = await readMedia(full, path.basename(relPath), stat.mtime);
  await buildDerivatives(full, row, storedName);
  Object.assign(row, await fingerprints(full, storedName), {
    user_id: null, source_id: sourceId, rel_path: relPath, file_mtime: stat.mtimeMs,
    stored_name: storedName, original_name: path.basename(relPath), size: stat.size,
    sha256: crypto.createHash('sha256').update(`${sourceId}:${relPath}:${stat.size}:${stat.mtimeMs}`).digest('hex'),
  });
  if (existingId) {
    // A file changed on disk: refresh the row in place so favorites and albums keep pointing at it.
    const cols = Object.keys(row).filter((k) => k !== 'user_id' && k !== 'source_id' && k !== 'rel_path');
    db.prepare(`UPDATE photos SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...row, id: existingId });
    return existingId;
  }
  return insertStmt.run(row).lastInsertRowid;
}

function removeDerivatives(storedName) {
  fs.rmSync(derivativePath('thumb', storedName), { force: true });
  fs.rmSync(derivativePath('preview', storedName), { force: true });
}
function removeFiles(storedName) {
  fs.rmSync(path.join(DIRS.originals, storedName), { force: true });
  removeDerivatives(storedName);
}
// Drive items: never touch the original on the drive, only our thumbnails.
const removePhotoFiles = (photo) => (photo.source_id ? removeDerivatives(photo.stored_name) : removeFiles(photo.stored_name));

// Uploads saved onto a drive go into this folder inside it, then <username>/<YYYY-MM>/.
const DRIVE_UPLOAD_DIR = 'Picturd uploads';
// Keep only a plain file name: no folders, no leading dots, no control characters.
const safeName = (name) => path.basename(String(name).replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+/, '').slice(0, 200) || 'file';

// Where an upload goes inside the drive folder. The same file already there (same name and content)
// is a duplicate: { rel, same: true }. Same name, other content: "name (2).jpg".
async function pickDriveName(srcPath, source, dir, name) {
  const size = fs.statSync(srcPath).size;
  fs.mkdirSync(path.join(source.path, dir), { recursive: true });
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let hash;
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    let st = null; try { st = fs.statSync(path.join(source.path, candidate)); } catch {}
    if (!st) return { rel: candidate, same: false };
    if (st.size === size && (hash ??= await sha256File(srcPath)) === await sha256File(path.join(source.path, candidate))) return { rel: candidate, same: true };
  }
}
function moveInto(srcPath, dest, mtime) {
  try { fs.renameSync(srcPath, dest); } catch { fs.copyFileSync(srcPath, dest); fs.rmSync(srcPath, { force: true }); }
  if (mtime) try { fs.utimesSync(dest, new Date(mtime), new Date(mtime)); } catch {} // keep the file's own date
}

/**
 * Save an upload into a drive's folder and index it there, like a scan would.
 * keepUnsupported: a file type Picturd can't show (HEIC, RAW...) is still saved, as a backup, but not indexed.
 * Returns { status: 'added' | 'duplicate' | 'saved' | 'unsupported' | 'error', photo?, error? }
 */
async function ingestToDrive(srcPath, originalName, { source, username, mtime, keepUnsupported = false } = {}) {
  const name = safeName(originalName);
  // Kept on the drive as a plain backup, not shown in Picturd.
  const saveOnly = async () => {
    try {
      const month = new Date(mtime || Date.now()).toISOString().slice(0, 7);
      const { rel, same } = await pickDriveName(srcPath, source, path.join(DRIVE_UPLOAD_DIR, safeName(username), month), name);
      if (same) { fs.rmSync(srcPath, { force: true }); return { status: 'duplicate', name: originalName }; }
      moveInto(srcPath, path.join(source.path, rel), mtime);
      return { status: 'saved', name: originalName };
    } catch (e) {
      fs.rmSync(srcPath, { force: true });
      return { status: 'error', name: originalName, error: e.message };
    }
  };
  if (!mediaType(name)) {
    if (!keepUnsupported) { fs.rmSync(srcPath, { force: true }); return { status: 'unsupported', name: originalName }; }
    return saveOnly();
  }
  try {
    const date = mtime ? new Date(mtime) : new Date();
    let row;
    try { row = await readMedia(srcPath, name, date); } catch (e) {
      // A backup never loses a file because Picturd can't read it (say, a HEIC it can't decode).
      if (keepUnsupported) return saveOnly();
      throw e;
    }
    const dir = path.join(DRIVE_UPLOAD_DIR, safeName(username), row.taken_at.slice(0, 7));
    const { rel, same } = await pickDriveName(srcPath, source, dir, name);
    if (same) {
      fs.rmSync(srcPath, { force: true });
      const existing = db.prepare('SELECT * FROM photos WHERE source_id = ? AND rel_path = ?').get(source.id, rel);
      if (existing) return { status: 'duplicate', photo: existing, name: originalName };
      // on the drive but not indexed yet: index it below
    }
    const dest = path.join(source.path, rel);
    if (fs.existsSync(srcPath)) moveInto(srcPath, dest, mtime);
    const stat = fs.statSync(dest);
    let id;
    try { id = await indexDriveFile(source.id, source.path, rel, stat); }
    catch (e) {
      // A scan running at the same moment may have indexed it first.
      const row2 = db.prepare('SELECT id FROM photos WHERE source_id = ? AND rel_path = ?').get(source.id, rel);
      if (!row2) throw e;
      id = row2.id;
    }
    return { status: 'added', photo: db.prepare('SELECT * FROM photos WHERE id = ?').get(id), name: originalName };
  } catch (e) {
    fs.rmSync(srcPath, { force: true });
    return { status: 'error', name: originalName, error: e.message };
  }
}

module.exports = { ingestFile, ingestToDrive, DRIVE_UPLOAD_DIR, pickDriveName, moveInto, safeName, readExif, indexDriveFile, isSupported, mediaType, removePhotoFiles, removeDerivatives, derivativePath, rebuildDerivatives, IMAGE_EXT, VIDEO_EXT };
