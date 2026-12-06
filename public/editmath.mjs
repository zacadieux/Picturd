// Photo edit math, shared by the editor's live preview (public/app.js) and the server,
// which renders the saved copy from the full-size original (src/edit.js). Both use the
// same color matrix, so what you see while editing is what gets saved.

export const FILTERS = [
  ['none', 'Original'], ['vivid', 'Vivid'], ['warm', 'Warm'], ['cool', 'Cool'],
  ['fade', 'Fade'], ['mono', 'Mono'], ['noir', 'Noir'], ['sepia', 'Sepia'],
];
export const ADJUSTMENTS = [
  ['brightness', 'Brightness'], ['contrast', 'Contrast'], ['saturation', 'Saturation'], ['warmth', 'Warmth'],
];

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
  for (const [k] of ADJUSTMENTS) out[k] = Math.round(num(e[k], -100, 100));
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
  return !n.rotate && !n.flipH && !n.flipV && !n.crop && n.filter === 'none' && ADJUSTMENTS.every(([k]) => !n[k]);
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

/**
 * Apply the color transform in place to pixel data with `channels` per pixel (RGBA canvas
 * ImageData by default). The server runs this same loop on the full-size image.
 */
export function applyColor(imageData, edits, channels = 4) {
  const { m, o } = colorMatrix(edits);
  const d = imageData.data, o0 = o[0] * 255, o1 = o[1] * 255, o2 = o[2] * 255;
  const r8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v)); // for plain (non-clamped) buffers
  for (let i = 0; i < d.length; i += channels) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = r8(m[0] * r + m[1] * g + m[2] * b + o0);
    d[i + 1] = r8(m[3] * r + m[4] * g + m[5] * b + o1);
    d[i + 2] = r8(m[6] * r + m[7] * g + m[8] * b + o2);
  }
  return imageData;
}

/** Size of the picture after rotating, before cropping. */
export const rotatedSize = (w, h, rotate) => (rotate % 180 ? [h, w] : [w, h]);
