// Photo edit math, shared by the editor's live preview (public/app.js) and the server,
// which renders the saved copy from the full-size original (src/edit.js). Both use the
// same color matrix, so what you see while editing is what gets saved.

export const FILTERS = [
  ['none', 'Original'], ['vivid', 'Vivid'], ['warm', 'Warm'], ['cool', 'Cool'],
  ['fade', 'Fade'], ['mono', 'Mono'], ['noir', 'Noir'], ['sepia', 'Sepia'],
];
// [key, label, min]: sliders go from min to 100.
export const ADJUSTMENTS = [
  ['brightness', 'Brightness', -100], ['contrast', 'Contrast', -100], ['highlights', 'Highlights', -100], ['shadows', 'Shadows', -100],
  ['saturation', 'Saturation', -100], ['warmth', 'Warmth', -100], ['vignette', 'Vignette', -100], ['sharpness', 'Sharpness', 0],
];
export const MAX_STRAIGHTEN = 45;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, lo, hi) => (Number.isFinite(+v) ? clamp(+v, lo, hi) : 0);

/** Clean up an edit description from the client: unknown fields dropped, numbers clamped. */
export function normalizeEdits(e = {}) {
  const out = {
    rotate: ((Math.round(num(e.rotate, -360, 360) / 90) * 90) % 360 + 360) % 360,
    flipH: !!e.flipH, flipV: !!e.flipV,
    filter: FILTERS.some(([k]) => k === e.filter) ? e.filter : 'none',
    crop: null,
  };
  for (const [k, , min] of ADJUSTMENTS) out[k] = Math.round(num(e[k], min, 100));
  out.straighten = Math.round(num(e.straighten, -MAX_STRAIGHTEN, MAX_STRAIGHTEN) * 10) / 10;
  const c = e.crop;
  if (c && typeof c === 'object') {
    const x = num(c.x, 0, 1), y = num(c.y, 0, 1);
    const w = num(c.w, 0, 1 - x), h = num(c.h, 0, 1 - y);
    // A crop that is (almost) the whole picture is no crop.
    if (w > 0.005 && h > 0.005 && (x > 0.0005 || y > 0.0005 || w < 0.999 || h < 0.999)) out.crop = { x, y, w, h };
  }
  return out;
}

export const isIdentity = (e) => {
  const n = normalizeEdits(e);
  return !n.rotate && !n.flipH && !n.flipV && !n.straighten && !n.crop && n.filter === 'none' && ADJUSTMENTS.every(([k]) => !n[k]);
};

// An affine color transform on 0..1 RGB: out = M * in + o. M is row-major 3x3.
const ID = () => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] });
function then(a, b) { // apply a, then b
  const m = [], o = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) m[r * 3 + c] = b.m[r * 3] * a.m[c] + b.m[r * 3 + 1] * a.m[3 + c] + b.m[r * 3 + 2] * a.m[6 + c];
    o[r] = b.m[r * 3] * a.o[0] + b.m[r * 3 + 1] * a.o[1] + b.m[r * 3 + 2] * a.o[2] + b.o[r];
  }
  return { m, o };
}
const scale = (k) => ({ m: [k, 0, 0, 0, k, 0, 0, 0, k], o: [0, 0, 0] });
const contrast = (k) => ({ m: scale(k).m, o: [0.5 * (1 - k), 0.5 * (1 - k), 0.5 * (1 - k)] });
const lift = (v) => ({ m: ID().m, o: [v, v, v] });
// The same saturation and sepia matrices browsers use for CSS saturate() and sepia().
const saturate = (s) => ({ m: [
  0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
  0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
  0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s], o: [0, 0, 0] });
const SEPIA = { m: [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131], o: [0, 0, 0] };
const tint = (t) => ({ m: [1 + 0.16 * t, 0, 0, 0, 1 + 0.03 * t, 0, 0, 0, 1 - 0.16 * t], o: [0, 0, 0] }); // t in -1..1, warm > 0

const FILTER_FX = {
  none: [],
  vivid: [saturate(1.4), contrast(1.1)],
  warm: [tint(0.55), saturate(1.08)],
  cool: [tint(-0.55)],
  fade: [contrast(0.82), lift(0.06), saturate(0.8)],
  mono: [saturate(0)],
  noir: [saturate(0), contrast(1.4)],
  sepia: [SEPIA],
};

/** The whole color part of an edit as one affine transform { m, o }. */
export function colorMatrix(edits) {
  const e = normalizeEdits(edits);
  const steps = [
    scale(2 ** (e.brightness / 100)),                              // up to one stop either way
    contrast(e.contrast >= 0 ? 1 + e.contrast / 100 : 1 + e.contrast / 140),
    saturate(1 + e.saturation / 100),
    tint(e.warmth / 100),
    ...FILTER_FX[e.filter],
  ];
  return steps.reduce(then, ID());
}

// Highlights and shadows: one tone curve, as a lookup table for 0..255.
function toneCurve(e) {
  if (!e.highlights && !e.shadows) return null;
  const h = e.highlights / 100, sh = e.shadows / 100, lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const x = v / 255;
    const y = x + sh * 1.6 * x * (1 - x) * (1 - x) + h * 1.6 * x * x * (1 - x);
    lut[v] = y <= 0 ? 0 : y >= 1 ? 255 : Math.round(y * 255);
  }
  return lut;
}

/**
 * Apply color and tone in place to pixel data with `channels` per pixel (RGBA canvas
 * ImageData by default). The server runs this same loop on the full-size image.
 */
export function applyColor(imageData, edits, channels = 4) {
  const e = normalizeEdits(edits);
  const { m, o } = colorMatrix(e);
  const lut = toneCurve(e);
  const d = imageData.data, o0 = o[0] * 255, o1 = o[1] * 255, o2 = o[2] * 255;
  const r8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v)); // for plain (non-clamped) buffers
  for (let i = 0; i < d.length; i += channels) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    let R = r8(m[0] * r + m[1] * g + m[2] * b + o0), G = r8(m[3] * r + m[4] * g + m[5] * b + o1), B = r8(m[6] * r + m[7] * g + m[8] * b + o2);
    if (lut) { R = lut[R]; G = lut[G]; B = lut[B]; }
    d[i] = R; d[i + 1] = G; d[i + 2] = B;
  }
  return imageData;
}

/** Sharpening radius in pixels for a picture whose long side (before cropping) is `longSide`. */
export const sharpenRadius = (longSide) => Math.max(1, Math.round(longSide / 1400));

/** Unsharp mask with a box blur of the given radius, in place. amount 0..100. */
export function applySharpen(data, w, h, amount, radius = 1, channels = 4) {
  if (!amount) return data;
  const k = (amount / 100) * 1.5, n = w * h, blur = new Float32Array(n), tmp = new Float32Array(n), win = 2 * radius + 1;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) { // horizontal running sum
      let sum = 0; const row = y * w;
      for (let x = -radius; x <= radius; x++) sum += data[(row + Math.min(w - 1, Math.max(0, x))) * channels + c];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / win;
        sum += data[(row + Math.min(w - 1, x + radius + 1)) * channels + c] - data[(row + Math.max(0, x - radius)) * channels + c];
      }
    }
    for (let x = 0; x < w; x++) { // vertical running sum
      let sum = 0;
      for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        blur[y * w + x] = sum / win;
        sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
      }
    }
    for (let i = 0; i < n; i++) {
      const j = i * channels + c, v = data[j] + k * (data[j] - blur[i]);
      data[j] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
    }
  }
  return data;
}

/**
 * Darken (amount > 0) or lighten (amount < 0) the edges, in place. The vignette is centered
 * on `frame` ({ x, y, w, h } in 0..1 of this picture): the crop, so it follows the final framing.
 */
export function applyVignette(data, w, h, amount, frame = { x: 0, y: 0, w: 1, h: 1 }, channels = 4) {
  if (!amount) return data;
  const a = amount / 100, cx = (frame.x + frame.w / 2) * w, cy = (frame.y + frame.h / 2) * h;
  const rx = (frame.w * w) / 2, ry = (frame.h * h) / 2;
  for (let y = 0; y < h; y++) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / rx, r = Math.sqrt((dx * dx + dy * dy) / 2); // 1 at the corners
      if (r <= 0.3) continue;
      const t = Math.min(1, (r - 0.3) / 0.7), f = t * t * (3 - 2 * t);
      const i = (y * w + x) * channels;
      for (let c = 0; c < 3; c++) {
        const v = a > 0 ? data[i + c] * (1 - a * 0.85 * f) : data[i + c] + (255 - data[i + c]) * (-a * 0.85 * f);
        data[i + c] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
      }
    }
  }
  return data;
}

/** How much a straightened picture is enlarged so no empty corners show, for a w x h frame. */
export function straightenScale(w, h, degrees) {
  const t = (Math.abs(degrees) * Math.PI) / 180;
  return Math.cos(t) + Math.sin(t) * Math.max(w / h, h / w);
}

/** Suggested light and color for a picture, from its pixels (RGBA): the Auto button. */
export function autoAdjust(data, channels = 4) {
  const hist = new Uint32Array(256); let n = 0, satSum = 0;
  const step = Math.max(1, Math.floor(data.length / channels / 200000)) * channels;
  for (let i = 0; i < data.length; i += step) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    hist[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++; n++;
    satSum += Math.max(r, g, b) - Math.min(r, g, b);
  }
  const pct = (p) => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= p * n) return v; } return 255; };
  const lo = pct(0.01) / 255, hi = pct(0.99) / 255, mid = pct(0.5) / 255;
  const range = Math.max(0.05, hi - lo);
  // Gentle: a well exposed photo is left alone; dark or washed out ones are nudged.
  const contrast = Math.round(clamp((Math.min(1.4, 0.92 / range) - 1) * 100, 0, 25));
  const brightness = mid < 0.32 ? Math.round(clamp(60 * Math.log2(0.4 / Math.max(0.03, mid)), 0, 35))
    : mid > 0.72 ? Math.round(clamp(60 * Math.log2(0.64 / mid), -25, 0)) : 0;
  const shadows = lo > 0.08 ? 0 : Math.round(clamp((0.25 - mid) * 120, 0, 35));
  const highlights = hi < 0.97 ? 0 : -Math.round(clamp((mid - 0.5) * 100 + 15, 0, 35));
  const sat = satSum / n / 255;
  const saturation = Math.round(clamp((0.32 - sat) * 80, -10, 25));
  return { brightness, contrast, shadows, highlights, saturation };
}

/** Size of the picture after rotating, before cropping. */
export const rotatedSize = (w, h, rotate) => (rotate % 180 ? [h, w] : [w, h]);
