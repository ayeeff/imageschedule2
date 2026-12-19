// scripts/lib/iso3d_photo.mjs
//
// Photographic surface-signal + post-pass grading for the iso3d pipeline.
//
// The source tiles are hard-edged flat-colour vector plates, so Klein sees
// flat fills and reproduces flat illustration shading. This module adds the
// physical surface cues before encoding and the lighting/atmosphere grading
// after diffusion, without touching footprint positions, counts or the gate's
// classification thresholds:
//
//   1. enhanceIso3dInputSurfaceRgb (pre-diffusion, applied to input_image_0):
//        - material-aware micro-texture (subtle multi-octave luminance grain +
//          tiny chroma variation) on flat grass, asphalt/road, concrete/ground
//          polygons; water and already-textured pixels stay untouched;
//        - selective softening of hard dark vector outlines (blend dark
//          high-gradient pixels toward a small local blur) so Klein is not
//          told "black ink outline";
//        - baked contact ambient occlusion around building footprints and road
//          curbs, a short directional cast shadow (sun upper-left -> shadow
//          lower-right) and a gentle hillshade height-field term so the plate
//          reads as 3D elevation instead of pasted stickers.
//   2. gradeIso3dPhotoRgb (post-pass per style, inside style transfer before
//      signature verification / on the canonical base render):
//        - tone-dependent split grading: shadows get a cooler blue-grey sky
//          fill, highlights get a slightly warmer sun-lit shift, mid-tones stay
//          neutral (no uniform cyan/olive/ochre white-balance wash);
//        - micro-contrast from a low-pass luminance layer and a soft highlight
//          roll-off instead of global sharpening;
//        - water pixels are skipped so the style water tone is preserved.
//   3. refineIso3dDetailRgb (optional very light final detail pass):
//        - coarse local-contrast clarity + soft highlight roll-off at fixed
//          low variance to unify atmospheric depth across tiles.
//
// All functions are deterministic, pure RGB math (sharp only in the buffer
// wrappers) and unit-testable in iso3d_smoke.mjs.
import sharp from "sharp";
import { pixelIsIso3dWater, pixelIsStyleWater } from "./iso3d_gate.mjs";

export const ISO3D_PHOTO_DEFAULTS = Object.freeze({
  // --- material-aware micro-texture (RGB levels 0..255) ---
  grainAmplitude: 4.5,
  grainFine: 3.0,
  grassGrain: 5.5,
  asphaltGrain: 3.2,
  concreteGrain: 4.0,
  roofGrainScale: 0.7,
  grainPeriod: 32,
  grainCell: 8,
  grainPeriod2: 48,
  grainCell2: 12,
  flatRange: 14,
  chromaVariation: 1.5,
  // --- selective dark-outline softening ---
  outlineLumaMax: 96,
  outlineGradientMin: 22,
  outlineBlurAlpha: 0.55,
  // --- AO / directional shadow / hillshade / curb AO ---
  aoRadius: 12,
  aoStrength: 0.16,
  curbRadius: 4,
  curbStrength: 0.075,
  shadowOffset: 5,
  shadowBlur: 6,
  shadowStrength: 0.20,
  hillshadeStrength: 0.11,
  hillshadeHeightRadius: 2,
  hillshadeScale: 3.2,
  sunAzimuthDeg: 315,
  waterProtect: true,
  // --- shared proxy-plate vegetation hint (muted olive-green anchor) ---
  vegetationHint: false,
  vegetationHintStrength: 0.42,
  vegetationHintDensity: 0.48,
  vegetationHintCellFrac: 1 / 26,
  vegetationHintBandFrac: 0.04,
  vegetationHintColor: [106, 132, 86],
  vegetationHintCoreColor: [82, 106, 66],
  // --- feature-mask derivation when no proxy mask is supplied ---
  darkRatio: 0.33,
  darkLumaMin: 40,
  darkLumaMax: 90,
  // --- post-pass grading (OKLab a/b shifts; L micro-contrast) ---
  gradeMicroContrast: 0.15,
  gradeRolloff: 0.10,
  gradeRolloffStart: 0.86,
  // --- optional final detail refinement ---
  refineStrength: 0.5,
  refineRadiusFrac: 1 / 64,
  refineRolloff: 0.08,
  seed: 0x5f3a9c1d,
});

// Per-style split-tone grades. Shadows move toward cool blue-grey (sky fill),
// highlights toward slightly warm sunlight; mid-tones are left neutral so the
// image is not washed by one global white-balance tint. Values are OKLab a/b
// offsets at full shadow/highlight weight, scaled by strength.
export const ISO3D_PHOTO_GRADES = Object.freeze({
  isometric: Object.freeze({
    shadowCoolA: -0.004, shadowCoolB: -0.013,
    highlightWarmA: 0.003, highlightWarmB: 0.011,
    microContrast: 0.17, rolloff: 0.10,
  }),
  studioghibli: Object.freeze({
    shadowCoolA: -0.003, shadowCoolB: -0.010,
    highlightWarmA: 0.005, highlightWarmB: 0.015,
    microContrast: 0.14, rolloff: 0.09,
  }),
  cyberpunk: Object.freeze({
    shadowCoolA: -0.006, shadowCoolB: -0.016,
    highlightWarmA: 0.001, highlightWarmB: 0.004,
    microContrast: 0.18, rolloff: 0.11,
  }),
  sinosphere: Object.freeze({
    shadowCoolA: -0.004, shadowCoolB: -0.011,
    highlightWarmA: 0.004, highlightWarmB: 0.012,
    microContrast: 0.16, rolloff: 0.10,
  }),
  rainforest: Object.freeze({
    shadowCoolA: -0.003, shadowCoolB: -0.009,
    highlightWarmA: 0.005, highlightWarmB: 0.013,
    microContrast: 0.15, rolloff: 0.09,
  }),
});

export function photoHash2(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothPhotoNoise(x, y, { period, cell, seed }) {
  const cells = Math.max(1, Math.round(period / cell));
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = (x - gx * cell) / cell;
  const fy = (y - gy * cell) / cell;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const n = (ix, iy) => photoHash2(((ix % cells) + cells) % cells, ((iy % cells) + cells) % cells, seed);
  const a = n(gx, gy), b = n(gx + 1, gy), c = n(gx, gy + 1), d = n(gx + 1, gy + 1);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

function boxBlurFloat(src, w, h, radius) {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return Float32Array.from(src);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      sum += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return out;
}

function blurRgbRadius(data, w, h, radius, passes = 2) {
  const n = w * h;
  const out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(n);
    for (let p = 0; p < n; p++) ch[p] = data[p * 3 + c];
    let cur = ch;
    for (let k = 0; k < passes; k++) cur = boxBlurFloat(cur, w, h, radius);
    for (let p = 0; p < n; p++) out[p * 3 + c] = cur[p];
  }
  return out;
}

function lumaAt(data, p) {
  return 0.299 * data[p * 3] + 0.587 * data[p * 3 + 1] + 0.114 * data[p * 3 + 2];
}

/**
 * Derive a pixel feature mask (dark building cores inside built blocks) from a
 * raw input plate when no proxy building mask is available.
 * Returns { mask: Uint8Array 0/1, groundLuma, threshold, pixels }.
 */
export function deriveIso3dPhotoFeatureMask({
  rgb,
  builtBlockMask = null,
  grid = 16,
  options = {},
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-photo: rgb required");
  const O = { ...ISO3D_PHOTO_DEFAULTS, ...options };
  const { data, width: w, height: h } = rgb;
  const n = w * h;
  const lum = new Float32Array(n);
  const groundSamples = [];
  for (let p = 0; p < n; p++) {
    const l = lumaAt(data, p);
    lum[p] = l;
    if ((p & 3) === 0 && !pixelIsIso3dWater(data[p * 3], data[p * 3 + 1], data[p * 3 + 2])) groundSamples.push(l);
  }
  groundSamples.sort((a, b) => a - b);
  const groundLuma = groundSamples.length ? groundSamples[Math.floor(groundSamples.length / 2)] : 190;
  const threshold = clamp(Math.round(groundLuma * O.darkRatio), O.darkLumaMin, O.darkLumaMax);
  const mask = new Uint8Array(n);
  let pixels = 0;
  const G = grid;
  for (let y = 0; y < h; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / h));
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (lum[p] >= threshold) continue;
      const r = data[p * 3], g = data[p * 3 + 1], b = data[p * 3 + 2];
      if (pixelIsIso3dWater(r, g, b)) continue;
      if (builtBlockMask) {
        const bx = Math.min(G - 1, Math.floor((x * G) / w));
        if (!builtBlockMask[by * G + bx]) continue;
      }
      mask[p] = 1;
      pixels++;
    }
  }
  return { mask, groundLuma: +groundLuma.toFixed(1), threshold, pixels };
}

/**
 * Low-contrast vegetation hint for the proxy conditioning plate: scatters
 * subtle muted olive-green ground patches and tree dots only on non-building,
 * non-road, non-water margins near footprints and roads, so every style
 * workflow shares the same botanical anchor instead of leaving foliage to
 * style priors. Pure RGB math, deterministic per seed.
 * Returns { data, width, height, stats }.
 */
export function injectIso3dVegetationHintRgb({
  rgb,
  featureMask = null,
  seed = ISO3D_PHOTO_DEFAULTS.seed,
  options = {},
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-photo: rgb required for vegetation hint");
  const O = { ...ISO3D_PHOTO_DEFAULTS, ...options };
  const { data, width: w, height: h } = rgb;
  const n = w * h;
  if (data.length < n * 3) throw new Error("iso3d-photo: rgb data too short");
  const out = Uint8Array.from(data.subarray(0, n * 3));
  if (!featureMask || featureMask.length < n) {
    return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: w, height: h, stats: { applied: false, reason: "no-feature-mask" } };
  }
  const scale = w / 1024;
  const lum = new Float32Array(n);
  const blocked = new Uint8Array(n);
  const boundary = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 3;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    lum[p] = l;
    const feat = featureMask[p] > 127;
    const waterPx = pixelIsIso3dWater(r, g, b);
    const alreadyGreen = g >= r + 5 && g >= b + 10;
    if (feat || waterPx || alreadyGreen || l < 110) blocked[p] = 1;
    if (feat) boundary[p] = 1;
  }
  // Neutral grey road bands also anchor the clusters (margins along roads).
  for (let p = 0; p < n; p++) {
    if (boundary[p] > 0 || blocked[p]) continue;
    const i = p * 3;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sat <= 24 && lum[p] >= 55 && lum[p] <= 170) boundary[p] = 1;
  }
  const bandPx = Math.max(3, Math.round(O.vegetationHintBandFrac * w));
  const prox = boxBlurFloat(boundary, w, h, bandPx);
  const cell = Math.max(6, Math.round(w * O.vegetationHintCellFrac));
  const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const maxMix = clamp(Number(O.vegetationHintStrength) || 0, 0, 0.8);
  const density = clamp(Number(O.vegetationHintDensity) || 0, 0, 1);
  const col = O.vegetationHintColor || [106, 132, 86];
  const coreCol = O.vegetationHintCoreColor || [82, 106, 66];
  let patches = 0, dots = 0, hintPixels = 0, mixSum = 0, maxApplied = 0, groundPixels = 0;
  for (let p = 0; p < n; p++) if (!blocked[p]) groundPixels++;
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const h1 = photoHash2(gx + 13, gy + 7, seed ^ 0x1b873593);
      if (h1 > density) continue;
      const h2 = photoHash2(gx + 53, gy + 29, seed ^ 0xcc9e2d51);
      const h3 = photoHash2(gx + 71, gy + 97, seed ^ 0x85ebca6b);
      const h4 = photoHash2(gx + 131, gy + 17, seed ^ 0x27d4eb2f);
      const h5 = photoHash2(gx + 199, gy + 61, seed ^ 0x165667b1);
      const cx = (gx + 0.2 + 0.6 * h2) * cell;
      const cy = (gy + 0.2 + 0.6 * h3) * cell;
      const ci = Math.min(h - 1, Math.max(0, Math.round(cy))) * w + Math.min(w - 1, Math.max(0, Math.round(cx)));
      if (blocked[ci] || prox[ci] < 0.01) continue;
      const isDot = h4 < 0.45;
      const rPix = Math.max(2, (isDot ? 0.2 + 0.26 * h5 : 0.3 + 0.36 * h5) * cell * (0.8 + 0.4 * scale));
      const tint = isDot ? coreCol : col;
      const peak = maxMix * (isDot ? 0.85 + 0.15 * h5 : 0.65 + 0.35 * h5);
      const x0 = Math.max(0, Math.floor(cx - rPix)), x1 = Math.min(w - 1, Math.ceil(cx + rPix));
      const y0 = Math.max(0, Math.floor(cy - rPix)), y1 = Math.min(h - 1, Math.ceil(cy + rPix));
      let wrote = false;
      const r2 = rPix * rPix;
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          const d2 = dx * dx + dy * dy;
          if (d2 >= r2) continue;
          const p = y * w + x;
          if (blocked[p]) continue;
          const fall = 1 - d2 / r2;
          const alpha = peak * fall * fall;
          if (alpha < 0.015) continue;
          const i = p * 3;
          out[i] = clampByte(out[i] * (1 - alpha) + tint[0] * alpha);
          out[i + 1] = clampByte(out[i + 1] * (1 - alpha) + tint[1] * alpha);
          out[i + 2] = clampByte(out[i + 2] * (1 - alpha) + tint[2] * alpha);
          if (alpha > maxApplied) maxApplied = alpha;
          wrote = true;
        }
      }
      if (wrote) { if (isDot) dots++; else patches++; }
    }
  }
  for (let p = 0; p < n; p++) {
    if (blocked[p]) continue;
    const i = p * 3;
    if (out[i] !== data[i] || out[i + 1] !== data[i + 1] || out[i + 2] !== data[i + 2]) {
      hintPixels++;
      const denom = Math.max(1, Math.abs(data[i] - col[0]));
      mixSum += Math.min(1, Math.abs(out[i] - data[i]) / denom);
    }
  }
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: w,
    height: h,
    stats: {
      applied: hintPixels > 0,
      seed: seed >>> 0,
      patches,
      dots,
      hintPixels,
      hintFrac: groundPixels ? +(hintPixels / groundPixels).toFixed(4) : 0,
      nonBuildingPixels: groundPixels,
      bandPx,
      cell,
      maxMix: +maxApplied.toFixed(3),
      meanMix: hintPixels ? +(mixSum / hintPixels).toFixed(3) : 0,
      color: [...col],
      coreColor: [...coreCol],
    },
  };
}
/**
 * Pure core: enrich a flat-colour input plate with photographic surface cues.
 * rgb          { data, width, height } RGB bytes (buffer)
 * featureMask  optional Uint8Array same size: building body pixels (e.g. proxy
 *              building mask); derived from builtBlockMask + dark pixels if absent.
 * options      overrides for ISO3D_PHOTO_DEFAULTS.
 * Returns { data, width, height, stats }.
 */
export function enhanceIso3dInputSurfaceRgb({
  rgb,
  featureMask = null,
  builtBlockMask = null,
  grid = 16,
  seed = ISO3D_PHOTO_DEFAULTS.seed,
  options = {},
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-photo: rgb required");
  const O = { ...ISO3D_PHOTO_DEFAULTS, ...options };
  const { data, width: w, height: h } = rgb;
  const n = w * h;
  if (data.length < n * 3) throw new Error("iso3d-photo: rgb data too short");
  const scale = w / 1024;
  const out = Uint8Array.from(data.subarray(0, n * 3));
  const lum = new Float32Array(n);
  const water = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    lum[p] = lumaAt(data, p);
    if (O.waterProtect && pixelIsIso3dWater(data[p * 3], data[p * 3 + 1], data[p * 3 + 2])) water[p] = 1;
  }
  let feature = null;
  let featurePixels = 0;
  let derivedThreshold = null;
  let derivedGroundLuma = null;
  if (featureMask && featureMask.length >= n) {
    feature = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      const v = featureMask[p] > 127 ? 1 : 0;
      feature[p] = v;
      featurePixels += v;
    }
  } else {
    const d = deriveIso3dPhotoFeatureMask({ rgb: { data, width: w, height: h }, builtBlockMask, grid, options: O });
    feature = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      feature[p] = d.mask[p];
      featurePixels += d.mask[p];
    }
    derivedThreshold = d.threshold;
    derivedGroundLuma = d.groundLuma;
  }

  // 1) Selective dark-outline softening: blend dark high-contrast outline
  //    pixels toward a small local blur so vector ink becomes a photographic
  //    edge; bright areas and water keep their original pixels.
  let softenedPixels = 0;
  const smoothRgb = blurRgbRadius(data, w, h, 1, 2);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (water[p]) continue;
      const l = lum[p];
      if (l > O.outlineLumaMax) continue;
      const gx = lum[p + 1] - lum[p - 1];
      const gy = lum[p + w] - lum[p - w];
      const grad = Math.hypot(gx, gy);
      if (grad < O.outlineGradientMin) continue;
      const darkW = clamp((O.outlineLumaMax - l) / 48, 0, 1);
      const gradW = clamp((grad - O.outlineGradientMin) / 48, 0, 1);
      const alpha = O.outlineBlurAlpha * clamp(darkW * 0.7 + gradW * 0.5, 0, 1);
      if (alpha <= 0) continue;
      const i = p * 3;
      out[i] = clampByte(out[i] * (1 - alpha) + smoothRgb[i] * alpha);
      out[i + 1] = clampByte(out[i + 1] * (1 - alpha) + smoothRgb[i + 1] * alpha);
      out[i + 2] = clampByte(out[i + 2] * (1 - alpha) + smoothRgb[i + 2] * alpha);
      softenedPixels++;
    }
  }

  // 1b) Optional shared vegetation hint (proxy plate): subtle muted olive-green
  //     ground patches / tree dots anchored along footprint and road margins.
  let vegetationHintStats = { applied: false };
  if (O.vegetationHint) {
    const fm = new Uint8Array(n);
    for (let p = 0; p < n; p++) if (feature[p] > 0) fm[p] = 255;
    const vh = injectIso3dVegetationHintRgb({
      rgb: { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: w, height: h },
      featureMask: fm,
      seed: (seed ^ 0x51ed270b) >>> 0,
      options: O,
    });
    if (vh.stats.applied) out.set(vh.data);
    vegetationHintStats = vh.stats;
  }

  // 2) Material-aware micro-texture on flat polygons. The smooth + fine
  //    noise is zero-mean (luminance preserved) and scaled by material type.
  let grainPixels = 0;
  let grainDeltaSum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (water[p]) continue;
      // flatness gate: 3x3 luma range on the original plate
      let lo = Infinity, hi = -Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const v = lum[yy * w + xx];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (hi - lo > O.flatRange) continue;
      const i = p * 3;
      const r = out[i], g = out[i + 1], b = out[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const green = g >= r + 5 && g >= b + 10;
      const asphalt = !green && sat <= 26 && l < 165;
      let amp;
      if (feature[p] > 0) amp = O.concreteGrain * O.roofGrainScale;
      else if (green) amp = O.grassGrain;
      else if (asphalt) amp = O.asphaltGrain;
      else amp = O.concreteGrain;
      const s1 = smoothPhotoNoise(x, y, { period: O.grainPeriod, cell: O.grainCell, seed });
      const s2 = smoothPhotoNoise(x + 29, y + 43, { period: O.grainPeriod2, cell: O.grainCell2, seed: seed ^ 0x3c6ef372 });
      const smooth = ((s1 * 0.56 + s2 * 0.44) - 0.5) * 2 * amp;
      const fine = (photoHash2(x, y, seed ^ 0x55aa) - 0.5) * 2 * O.grainFine;
      const dL = smooth + fine;
      const n2 = (photoHash2(x + 17, y + 31, seed ^ 0x9e37) - 0.5) * 2 * O.chromaVariation;
      // Material chroma wobble: grass shifts along green/yellow, asphalt cooler,
      // concrete slightly warm/cool mottling.
      let dr = 0, dg = 0, db = 0;
      if (green) { dr = n2 * 0.5; dg = n2 * 0.25; db = n2 * 0.4; }
      else if (asphalt) { dr = n2 * 0.35; dg = n2 * 0.35; db = n2 * 0.55; }
      else { dr = n2 * 0.55; dg = n2 * 0.35; db = n2 * 0.25; }
      const nr = clampByte(r + dL + dr), ng = clampByte(g + dL + dg), nb = clampByte(b + dL + db);
      if (nr !== r || ng !== g || nb !== b) {
        out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
        grainPixels++;
        grainDeltaSum += Math.abs(dL);
      }
    }
  }

  // 3) Contact AO + directional shadow + hillshade + road-curb AO.
  const rAO = Math.max(1, Math.round(O.aoRadius * scale));
  const fBlurAO = boxBlurFloat(feature, w, h, rAO);
  const off = Math.max(1, Math.round(O.shadowOffset * scale));
  const shifted = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const sy = y - off;
    if (sy < 0) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - off;
      if (sx < 0) continue;
      shifted[y * w + x] = feature[sy * w + sx];
    }
  }
  const fBlurShadow = boxBlurFloat(shifted, w, h, Math.max(1, Math.round(O.shadowBlur * scale)));
  const height = boxBlurFloat(feature, w, h, Math.max(1, Math.round(O.hillshadeHeightRadius * scale)));
  // road mask: neutral grey flat surfaces (asphalt/roadway)
  const road = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    if (water[p] || feature[p] > 0) continue;
    const i = p * 3;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = lum[p];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sat <= 24 && l >= 55 && l <= 170) road[p] = 1;
  }
  const roadBlur = boxBlurFloat(road, w, h, Math.max(1, Math.round(O.curbRadius * scale)));
  // light from upper-left: direction toward light lx=-0.707, ly=-0.707
  // Compass bearing (0 = north/up, clockwise): vector pointing from scene to
  // sun in image coordinates (x right, y down). 315deg (NW) -> (-0.707,-0.707).
  const az = (O.sunAzimuthDeg * Math.PI) / 180;
  const lx = Math.sin(az), ly = -Math.cos(az);
  let aoPixels = 0, shadowPixels = 0, curbPixels = 0, hillPixels = 0;
  let hillDeltaSum = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (water[p]) continue;
      const i = p * 3;
      const isFeat = feature[p] > 0;
      let factor = 1;
      let coolShift = 0;
      const ao = clamp(fBlurAO[p], 0, 1);
      if (ao > 0.002) {
        const aow = O.aoStrength * ao * (isFeat ? 0.35 : 1);
        factor *= 1 - aow;
        if (!isFeat) aoPixels++;
      }
      const sh = clamp(fBlurShadow[p], 0, 1);
      if (sh > 0.002 && !isFeat) {
        factor *= 1 - O.shadowStrength * sh;
        coolShift = sh;
        shadowPixels++;
      }
      // hillshade: gradient of blurred feature height field; positive slope
      // facing light? height rises toward feature; light from upper-left means
      // the upper-left rim is lit and the lower-right rim is shaded.
      const gx = height[p + 1] - height[p - 1];
      const gy = height[p + w] - height[p - w];
      const slope = -(gx * lx + gy * ly);
      const hv = clamp(slope * O.hillshadeScale * 4, -1, 1) * O.hillshadeStrength;
      if (Math.abs(hv) > 0.001) {
        factor *= 1 + hv;
        hillPixels++;
        hillDeltaSum += Math.abs(hv);
      }
      if (road[p] === 0 && !isFeat) {
        const rb = clamp(roadBlur[p], 0, 1);
        if (rb > 0.002) {
          factor *= 1 - O.curbStrength * rb;
          curbPixels++;
        }
      }
      if (factor === 1 && coolShift === 0) continue;
      const r = out[i], g = out[i + 1], b = out[i + 2];
      // subtle cool tint inside cast shadows (sky fill); preserves hue elsewhere
      const cool = 1 - 0.03 * coolShift;
      out[i] = clampByte(r * factor * cool);
      out[i + 1] = clampByte(g * factor);
      out[i + 2] = clampByte(b * factor * (1 + 0.02 * coolShift));
    }
  }

  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: w,
    height: h,
    stats: {
      applied: true,
      width: w,
      height: h,
      seed: seed >>> 0,
      featurePixels,
      derivedThreshold,
      derivedGroundLuma,
      waterPixels: water.reduce((s, v) => s + v, 0),
      softenedPixels,
      grainPixels,
      grainFrac: +(grainPixels / n).toFixed(4),
      meanAbsGrainDelta: grainPixels ? +(grainDeltaSum / grainPixels).toFixed(3) : 0,
      aoPixels,
      shadowPixels,
      curbPixels,
      hillPixels,
      meanAbsHillshade: hillPixels ? +(hillDeltaSum / hillPixels).toFixed(4) : 0,
      vegetationHint: vegetationHintStats,
      defaults: {
        grainAmplitude: O.grainAmplitude,
        grassGrain: O.grassGrain,
        asphaltGrain: O.asphaltGrain,
        concreteGrain: O.concreteGrain,
        aoStrength: O.aoStrength,
        shadowStrength: O.shadowStrength,
        hillshadeStrength: O.hillshadeStrength,
        curbStrength: O.curbStrength,
      },
    },
  };
}

/** Buffer wrapper: decode, enhance, encode PNG. */
export async function enhanceIso3dInputSurface({ inputBuf, featureMask = null, builtBlockMask = null, grid = 16, seed, options = {} } = {}) {
  const { data, info } = await sharp(inputBuf).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-photo: expected 3 channels, got " + info.channels);
  const core = enhanceIso3dInputSurfaceRgb({
    rgb: { data, width: info.width, height: info.height },
    featureMask, builtBlockMask, grid, seed, options,
  });
  const buf = await sharp(core.data, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
  return { buf, data: core.data, width: info.width, height: info.height, stats: core.stats };
}

// ---------------------------------------------------------------------------
// Post-pass photographic grading (OKLab split tone + micro-contrast + rolloff)
// ---------------------------------------------------------------------------
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function encodeLinear(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}
function oklabFromLinear(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}
function oklabToLinear(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/**
 * Tone-dependent photographic grading for one style.
 * rgb        { data, width, height } RGB bytes
 * style      iso3d style key (selects ISO3D_PHOTO_GRADES)
 * strength   0..1 blend (default 1)
 * skipMask   optional Uint8Array (1 = leave pixel untouched, e.g. water)
 * Returns { data, width, height, applied, stats }.
 */
export function gradeIso3dPhotoRgb({
  rgb,
  style = "isometric",
  strength = 1,
  skipWater = true,
  skipMask = null,
  microContrast = null,
  rolloff = null,
  options = {},
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-photo: rgb required for grading");
  const g = ISO3D_PHOTO_GRADES[style];
  if (!g) throw new Error("iso3d-photo: unknown style: " + style);
  const O = { ...ISO3D_PHOTO_DEFAULTS, ...options };
  const s = clamp(Number.isFinite(Number(strength)) ? Number(strength) : 1, 0, 1);
  const mcK = microContrast !== null && Number.isFinite(Number(microContrast)) ? Number(microContrast) : g.microContrast;
  const roK = rolloff !== null && Number.isFinite(Number(rolloff)) ? Number(rolloff) : g.rolloff;
  const { data, width: w, height: h } = rgb;
  const n = w * h;
  const out = Uint8Array.from(data.subarray(0, n * 3));
  if (s <= 0) {
    return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: w, height: h, applied: false, stats: { style, strength: 0 } };
  }
  const Ls = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const skip = new Uint8Array(n);
  let sumL = 0, meanL0 = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 3;
    const r = data[i], gg = data[i + 1], b = data[i + 2];
    const [L, a, bv] = oklabFromLinear(LIN[r], LIN[gg], LIN[b]);
    Ls[p] = L; A[p] = a; B[p] = bv;
    sumL += L;
    if (skipMask && skipMask[p]) skip[p] = 1;
    else if (skipWater && pixelIsStyleWater(style, r, gg, b)) skip[p] = 1;
  }
  meanL0 = sumL / n;
  let varL = 0;
  for (let p = 0; p < n; p++) { const d = Ls[p] - meanL0; varL += d * d; }
  const spread = Math.max(0.05, Math.sqrt(varL / n) * 1.6 + 0.03);
  const mcRadius = Math.max(2, Math.round(w / 160));
  const Lblur = boxBlurFloat(Ls, w, h, mcRadius);
  const rollStart = O.gradeRolloffStart;
  let meanLAfterSum = 0, shadowPx = 0, highlightPx = 0, mcPx = 0, changed = 0, skipped = 0;
  for (let p = 0; p < n; p++) {
    if (skip[p]) {
      skipped++;
      meanLAfterSum += Ls[p];
      continue;
    }
    const L0 = Ls[p];
    const d = clamp((L0 - meanL0) / spread, -1, 1);
    const ws = d < 0 ? -d : 0;
    const wh = d > 0 ? d : 0;
    if (ws > 0.02) shadowPx++;
    if (wh > 0.02) highlightPx++;
    let L = L0;
    const mc = (L0 - Lblur[p]) * mcK * s;
    if (Math.abs(mc) > 0.0005) { L += mc; mcPx++; }
    // soft highlight roll-off (compresses top highlight tail gently)
    if (L > rollStart) L = rollStart + (L - rollStart) * (1 - roK * s);
    L = clamp(L, 0.004, 0.996);
    const a = A[p] + ws * g.shadowCoolA * s + wh * g.highlightWarmA * s;
    const b = B[p] + ws * g.shadowCoolB * s + wh * g.highlightWarmB * s;
    const [rr, gg2, bb] = oklabToLinear(L, a, b);
    const i = p * 3;
    const nr = encodeLinear(rr), ng = encodeLinear(gg2), nb = encodeLinear(bb);
    if (nr !== out[i] || ng !== out[i + 1] || nb !== out[i + 2]) {
      out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
      changed++;
    }
    meanLAfterSum += L;
  }
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: w,
    height: h,
    applied: true,
    stats: {
      style,
      strength: s,
      applied: true,
      microContrast: +(mcK * s).toFixed(3),
      rolloff: +(roK * s).toFixed(3),
      shadowCool: [+(g.shadowCoolA * s).toFixed(4), +(g.shadowCoolB * s).toFixed(4)],
      highlightWarm: [+(g.highlightWarmA * s).toFixed(4), +(g.highlightWarmB * s).toFixed(4)],
      meanLBefore: +meanL0.toFixed(4),
      meanLAfter: +(meanLAfterSum / n).toFixed(4),
      shadowPixels: shadowPx,
      highlightPixels: highlightPx,
      microContrastPixels: mcPx,
      waterSkipped: skipped,
      changedPixels: changed,
    },
  };
}

/**
 * Optional very light final detail refinement: coarse local-contrast clarity +
 * gentle highlight roll-off at fixed low variance. Preserves mean luminance and
 * leaves water pixels untouched when a style mask is supplied.
 */
export function refineIso3dDetailRgb({
  rgb,
  style = null,
  strength = ISO3D_PHOTO_DEFAULTS.refineStrength,
  skipMask = null,
  options = {},
} = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-photo: rgb required for detail refinement");
  const O = { ...ISO3D_PHOTO_DEFAULTS, ...options };
  const s = clamp(Number.isFinite(Number(strength)) ? Number(strength) : O.refineStrength, 0, 1);
  const { data, width: w, height: h } = rgb;
  const n = w * h;
  const out = Uint8Array.from(data.subarray(0, n * 3));
  if (s <= 0) return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: w, height: h, applied: false, stats: { strength: 0 } };
  const Ls = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const skip = new Uint8Array(n);
  let sumL = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 3;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const [L, a, bv] = oklabFromLinear(LIN[r], LIN[g], LIN[b]);
    Ls[p] = L; A[p] = a; B[p] = bv; sumL += L;
    if (skipMask && skipMask[p]) skip[p] = 1;
    else if (style && pixelIsStyleWater(style, r, g, b)) skip[p] = 1;
  }
  const meanL0 = sumL / n;
  const radius = Math.max(3, Math.round(w * O.refineRadiusFrac));
  const Lblur = boxBlurFloat(Ls, w, h, radius);
  const rollStart = 0.88;
  let changed = 0, skipped = 0, sumLAfter = 0;
  for (let p = 0; p < n; p++) {
    if (skip[p]) { skipped++; sumLAfter += Ls[p]; continue; }
    const L0 = Ls[p];
    let L = L0 + (L0 - Lblur[p]) * 0.22 * s;
    if (L > rollStart) L = rollStart + (L - rollStart) * (1 - O.refineRolloff * s);
    L = clamp(L, 0.004, 0.996);
    const [rr, gg, bb] = oklabToLinear(L, A[p], B[p]);
    const i = p * 3;
    const nr = encodeLinear(rr), ng = encodeLinear(gg), nb = encodeLinear(bb);
    if (nr !== out[i] || ng !== out[i + 1] || nb !== out[i + 2]) {
      out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
      changed++;
    }
    sumLAfter += L;
  }
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: w,
    height: h,
    applied: true,
    stats: {
      applied: true,
      strength: s,
      radius,
      clarity: +(0.22 * s).toFixed(3),
      rolloff: +(O.refineRolloff * s).toFixed(3),
      meanLBefore: +meanL0.toFixed(4),
      meanLAfter: +(sumLAfter / n).toFixed(4),
      waterSkipped: skipped,
      changedPixels: changed,
    },
  };
}
