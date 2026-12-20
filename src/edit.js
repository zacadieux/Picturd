// Photo editing: render an edited copy from the full-size original.
// Originals are never changed. The copy is saved next to the original when that's a drive
// folder this person may write to, otherwise into their own library.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const sharp = require('sharp');
const { isHeic, decodeHeic } = require('./heic');
const { DIRS } = require('./db');

// The edit math is an ES module shared with the browser, so preview and saved copy match.
let mathP;
const editMath = () => (mathP ??= import(pathToFileURL(path.join(__dirname, '..', 'public', 'editmath.mjs')).href));

const OUT_FORMAT = { '.png': 'png', '.webp': 'webp' }; // everything else is saved as JPEG
const MAX_PIXELS = 300e6;

// EXIF for the copy: capture date (as Picturd knows it, including a manual fix), camera and place.
function exifFor(p) {
  const d = String(p.taken_at || '').replace(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2}).*$/, '$1:$2:$3 $4');
  const IFD0 = { Software: 'Picturd' };
  if (p.camera) IFD0.Model = String(p.camera).slice(0, 120);
  const ifd = { IFD0 };
  if (/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(d)) ifd.IFD2 = { DateTimeOriginal: d, CreateDate: d };
  if (p.latitude != null && p.longitude != null) {
    const dms = (v) => { const a = Math.abs(v), deg = Math.floor(a), min = Math.floor((a - deg) * 60), sec = Math.round(((a - deg) * 60 - min) * 60 * 1000); return `${deg}/1 ${min}/1 ${sec}/1000`; };
    ifd.IFD3 = { GPSLatitudeRef: p.latitude < 0 ? 'S' : 'N', GPSLatitude: dms(p.latitude), GPSLongitudeRef: p.longitude < 0 ? 'W' : 'E', GPSLongitude: dms(p.longitude) };
  }
  return ifd;
}

/**
 * Render the edited image to a temp file. Steps: the original's own orientation, rotate,
 * flip, crop, then color. Geometry runs as separate passes because sharp applies the
 * operations of one pipeline in its own fixed order.
 */
async function renderEdited(srcPath, photo, edits) {
  const { normalizeEdits, applyColor, applySharpen, applyVignette, sharpenRadius, straightenScale, isIdentity } = await editMath();
  const e = normalizeEdits(edits);
  if (isIdentity(e)) throw Object.assign(new Error('Nothing to save: no edits'), { status: 400 });
  const opts = { failOn: 'none', animated: false, limitInputPixels: MAX_PIXELS };
  const raw = async (img) => { const { data, info } = await img.raw().toBuffer({ resolveWithObject: true }); return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }); };

  // A HEIC original is decoded by libheif, which already turns it upright.
  let img = isHeic(srcPath) ? await raw(sharp(await decodeHeic(srcPath), opts)) : await raw(sharp(srcPath, opts).rotate());
  if (e.rotate) img = await raw(img.rotate(e.rotate));
  if (e.flipH || e.flipV) { if (e.flipH) img = img.flop(); if (e.flipV) img = img.flip(); img = await raw(img); }
  let { width, height, channels } = await img.metadata();
  if (e.straighten) {
    // Turn by the angle, then keep the centered part that has no empty corners: the same
    // frame the editor shows (it enlarges the picture by straightenScale instead).
    const k = straightenScale(width, height, e.straighten);
    const rotated = await img.rotate(e.straighten, { background: { r: 0, g: 0, b: 0 } }).raw().toBuffer({ resolveWithObject: true });
    const W = Math.max(1, Math.round(width / k)), H = Math.max(1, Math.round(height / k));
    img = sharp(rotated.data, { raw: { width: rotated.info.width, height: rotated.info.height, channels: rotated.info.channels } });
    img = await raw(img.extract({ left: Math.max(0, Math.round((rotated.info.width - W) / 2)), top: Math.max(0, Math.round((rotated.info.height - H) / 2)), width: Math.min(W, rotated.info.width), height: Math.min(H, rotated.info.height) }));
    ({ width, height, channels } = await img.metadata());
  }
  const radius = sharpenRadius(Math.max(width, height));
  if (e.crop) {
    const left = Math.round(e.crop.x * width), top = Math.round(e.crop.y * height);
    const w = Math.max(1, Math.min(width - left, Math.round(e.crop.w * width))), h = Math.max(1, Math.min(height - top, Math.round(e.crop.h * height)));
    img = await raw(img.extract({ left, top, width: w, height: h }));
  }
  // Color, tone, sharpening and vignette: the very loops the browser preview runs, so the
  // saved copy matches what you saw.
  if (channels <= 2) img = await raw(img.toColourspace('srgb')); // grey pictures can still turn warm or sepia
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  if (!isIdentity({ ...e, rotate: 0, flipH: false, flipV: false, straighten: 0, crop: null, sharpness: 0, vignette: 0 })) applyColor({ data }, e, info.channels);
  applySharpen(data, info.width, info.height, e.sharpness, radius, info.channels);
  applyVignette(data, info.width, info.height, e.vignette, undefined, info.channels);
  img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });

  const ext = path.extname(photo.original_name).toLowerCase();
  const fmt = OUT_FORMAT[ext] || 'jpeg';
  img = img.withExif(exifFor(photo));
  img = fmt === 'png' ? img.png() : fmt === 'webp' ? img.webp({ quality: 92 }) : img.flatten({ background: '#fff' }).jpeg({ quality: 92, mozjpeg: true });
  const tmp = path.join(DIRS.tmp, `edit-${crypto.randomBytes(8).toString('hex')}.${fmt === 'jpeg' ? 'jpg' : fmt}`);
  fs.mkdirSync(DIRS.tmp, { recursive: true });
  await img.toFile(tmp);
  const stem = path.basename(photo.original_name, path.extname(photo.original_name)).replace(/ \(edited(?: \d+)?\)$/, '');
  return { tmp, name: `${stem} (edited).${fmt === 'jpeg' ? (ext === '.jpeg' ? 'jpeg' : 'jpg') : fmt}`, edits: e };
}

module.exports = { renderEdited, editMath };
