// scripts/lib/iso3d_pregrain.mjs
//
// Deterministic PRE-ENCODE micro-texture for sparse built tiles. Flat beige /
// green ground gives the VAE almost no texture to preserve, and the Klein 4B
// endpoint has no mask / denoise / strength control, so on a 3%-built tile the
// model filled the empty ground with invented town fabric (z15/7325_14549 and
// 19187_13540). This pass injects a subtle tileable luminance grain into FLAT
// non-water ground pixels of input_image_0 only (never the source tile the
// gate compares against), giving the encoder a texture to hold on to without
// adding any object. Deterministic per pixel from a seed; water and already
// textured pixels are left untouched.
import sharp from "sharp";
import { pixelIsIso3dWater } from "./iso3d_gate.mjs";

export const ISO3D_PRE_GRAIN_DEFAULTS = Object.freeze({
  amplitude: 7,     // max +/- RGB level shift of the smooth grain
  fineAmplitude: 3, // extra per-pixel grain
  flatRange: 12,    // 3x3 luma range at/below which a pixel is flat ground
  period: 32,       // tileable noise period in pixels (divisible by cell)
  cell: 8,          // lattice cell size for the smooth octave
  seed: 0x9e3779b1,
});

export function preGrainHash2(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, y, { period, cell, seed }) {
  const cells = Math.max(1, Math.round(period / cell));
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = (x - gx * cell) / cell;
  const fy = (y - gy * cell) / cell;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const n = (ix, iy) => preGrainHash2(((ix % cells) + cells) % cells, ((iy % cells) + cells) % cells, seed);
  const a = n(gx, gy), b = n(gx + 1, gy), c = n(gx, gy + 1), d = n(gx + 1, gy + 1);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v;
}

/**
 * Pure core: rgb { data, width, height } RGB bytes -> grained copy + stats.
 * Only pixels whose 3x3 luma range is <= flatRange (flat ground) and that are
 * not water are shifted, and the same luminance delta is added to R, G and B
 * (no hue change).
 */
export function applyIso3dPreGrainRgb({
  rgb,
  seed = ISO3D_PRE_GRAIN_DEFAULTS.seed,
  amplitude = ISO3D_PRE_GRAIN_DEFAULTS.amplitude,
  fineAmplitude = ISO3D_PRE_GRAIN_DEFAULTS.fineAmplitude,
  flatRange = ISO3D_PRE_GRAIN_DEFAULTS.flatRange,
  period = ISO3D_PRE_GRAIN_DEFAULTS.period,
  cell = ISO3D_PRE_GRAIN_DEFAULTS.cell,
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-pregrain: missing rgb");
  const { data, width, height } = rgb;
  const n = width * height;
  const out = Buffer.from(data);
  const luma = new Float32Array(n);
  const water = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    if (pixelIsIso3dWater(r, g, b)) water[i] = 1;
  }
  let grained = 0, sumAbs = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (water[i]) continue;
      let lo = Infinity, hi = -Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const v = luma[yy * width + xx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (hi - lo > flatRange) continue;
      const smooth = (smoothNoise(x, y, { period, cell, seed }) - 0.5) * 2 * amplitude;
      const fine = (preGrainHash2(x, y, seed ^ 0x55aa) - 0.5) * 2 * fineAmplitude;
      const d = Math.round(smooth + fine);
      if (d === 0) continue;
      const o = i * 3;
      out[o] = Math.max(0, Math.min(255, data[o] + d));
      out[o + 1] = Math.max(0, Math.min(255, data[o + 1] + d));
      out[o + 2] = Math.max(0, Math.min(255, data[o + 2] + d));
      grained++;
      sumAbs += Math.abs(d);
    }
  }
  const applied = grained > 0;
  return {
    rgb: { data: applied ? out : Buffer.from(data), width, height },
    applied,
    stats: {
      applied,
      pixels: grained,
      fracGrained: +(grained / n).toFixed(4),
      meanAbsDelta: grained ? +(sumAbs / grained).toFixed(2) : 0,
      amplitude, fineAmplitude, flatRange, period, cell, seed: seed >>> 0,
    },
  };
}

/** Buffer wrapper: decode, grain, re-encode PNG. Returns { buf, applied, stats }. */
export async function applyIso3dPreGrain({ inputBuf, seed, amplitude, fineAmplitude, flatRange, period, cell } = {}) {
  const { data, info } = await sharp(inputBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-pregrain: expected 3 channels, got " + info.channels);
  const core = applyIso3dPreGrainRgb({ rgb: { data, width: info.width, height: info.height }, seed, amplitude, fineAmplitude, flatRange, period, cell });
  if (!core.applied) return { buf: inputBuf, applied: false, stats: core.stats };
  const buf = await sharp(Buffer.from(core.rgb.data), {
    raw: { width: info.width, height: info.height, channels: 3 },
  }).png().toBuffer();
  return { buf, applied: true, stats: core.stats };
}
