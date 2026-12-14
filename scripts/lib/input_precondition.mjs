// scripts/lib/input_precondition.mjs
//
// Pre-conditions input_image_0 (satellite reference) using verified per-pixel
// Land/Forest/Water masks BEFORE calling FLUX.2 Klein 4B, instead of pasting
// flat 2D water cutouts after rendering.
//
// - Verified WATER (eroded 3px, feathered 5px): smooths out boats/wakes/murky
//   harbour noise and blends toward the target style's calm open-water colour.
// - Verified FOREST (feathered 4px): gently lifts dark shadows and shifts hue
//   toward clear emerald/moss green while preserving ridge & canopy texture.
// - BUILT / LAND / bridges / piers / UNKNOWN: left untouched.
//
// Only the conditioning input sent to FLUX is modified; all gate measurements
// (G1 cSat, waterScreen, measureRender) continue to score against rawSatBuf.

import sharp from "sharp";
import { LFW_CLASSES, buildZ14LandForestWaterMasks } from "./land_forest_water_mask.mjs";
import { loadSatelliteMaskAt } from "./water_composite.mjs";

export const STYLE_WATER_RGB = Object.freeze({
  sinosphere: [50, 126, 124],
  isometric: [72, 148, 172],
  studioghibli: [77, 179, 162],
  cyberpunk: [43, 87, 105],
  rainforest: [58, 158, 146],
});

/** Separable 1D binary erosion (returns 0/1 Uint8Array). */
function erodeBinaryMask(mask, size, radius) {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(size * size);
  const out = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      let ok = 1;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(size - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) {
        if (!mask[row + kx]) { ok = 0; break; }
      }
      tmp[row + x] = ok;
    }
  }
  for (let y = 0; y < size; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(size - 1, y + radius);
    for (let x = 0; x < size; x++) {
      let ok = 1;
      for (let ky = y0; ky <= y1; ky++) {
        if (!tmp[ky * size + x]) { ok = 0; break; }
      }
      out[y * size + x] = ok;
    }
  }
  return out;
}

/** Separable 1D box blur on a 0..1 mask -> Float32Array in [0, 1]. */
function boxBlurAlpha(mask, size, radius) {
  if (radius <= 0) {
    const out = new Float32Array(size * size);
    for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 1 : 0;
    return out;
  }
  const tmp = new Float32Array(size * size);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    let sum = 0;
    let count = 0;
    for (let kx = 0; kx <= Math.min(size - 1, radius); kx++) {
      sum += mask[row + kx] ? 1 : 0;
      count++;
    }
    for (let x = 0; x < size; x++) {
      tmp[row + x] = sum / count;
      const addX = x + radius + 1;
      const subX = x - radius;
      if (addX < size) { sum += mask[row + addX] ? 1 : 0; count++; }
      if (subX >= 0) { sum -= mask[row + subX] ? 1 : 0; count--; }
    }
  }
  for (let x = 0; x < size; x++) {
    let sum = 0;
    let count = 0;
    for (let ky = 0; ky <= Math.min(size - 1, radius); ky++) {
      sum += tmp[ky * size + x];
      count++;
    }
    for (let y = 0; y < size; y++) {
      out[y * size + x] = sum / count;
      const addY = y + radius + 1;
      const subY = y - radius;
      if (addY < size) { sum += tmp[addY * size + x]; count++; }
      if (subY >= 0) { sum -= tmp[subY * size + x]; count--; }
    }
  }
  return out;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Pre-condition `satBuf` using verified LFW masks so FLUX clearly distinguishes
 * calm open water from dark forested hills without altering built land/piers.
 */
export async function preconditionSatInput({
  satBuf,
  x,
  y,
  styleKey = "sinosphere",
  vectorPm,
  satelliteWaterMaskPm,
  size = 1024,
} = {}) {
  if (!satBuf || !vectorPm || !satelliteWaterMaskPm) {
    return { buf: satBuf, applied: false, waterFrac: 0, forestFrac: 0 };
  }
  const satelliteMask = await loadSatelliteMaskAt(satelliteWaterMaskPm, x, y, size);
  if (!satelliteMask) {
    return { buf: satBuf, applied: false, waterFrac: 0, forestFrac: 0 };
  }

  const lfw = await buildZ14LandForestWaterMasks({
    vecPm: vectorPm,
    x14: x,
    y14: y,
    size,
    satelliteMask,
    verifiedSatellite: true,
    includeBuilt: false,
    includeGrassScrubSand: false,
  });
  const classMask = lfw && lfw.classMask;
  if (!classMask || classMask.length !== size * size) {
    return { buf: satBuf, applied: false, waterFrac: 0, forestFrac: 0 };
  }

  const waterBin = new Uint8Array(size * size);
  const forestBin = new Uint8Array(size * size);
  let waterPx = 0;
  let forestPx = 0;
  for (let i = 0; i < classMask.length; i++) {
    if (classMask[i] === LFW_CLASSES.WATER) { waterBin[i] = 1; waterPx++; }
    else if (classMask[i] === LFW_CLASSES.FOREST) { forestBin[i] = 1; forestPx++; }
  }
  if (waterPx === 0 && forestPx === 0) {
    return { buf: satBuf, applied: false, waterFrac: 0, forestFrac: 0 };
  }

  const [{ data: rgb }, { data: smoothRgb }] = await Promise.all([
    sharp(satBuf).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(satBuf).resize(size, size, { fit: "fill" }).blur(8).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);

  const waterAlpha = waterPx > 0 ? boxBlurAlpha(erodeBinaryMask(waterBin, size, 3), size, 5) : null;
  const forestAlpha = forestPx > 0 ? boxBlurAlpha(forestBin, size, 4) : null;
  const target = STYLE_WATER_RGB[styleKey] || STYLE_WATER_RGB.sinosphere;
  const gammaLut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) gammaLut[v] = Math.round(255 * Math.pow(v / 255, 0.78));

  const out = Buffer.from(rgb);
  for (let i = 0; i < classMask.length; i++) {
    const p = i * 3;
    const wA = waterAlpha ? waterAlpha[i] : 0;
    const fA = forestAlpha ? forestAlpha[i] : 0;

    if (wA > 0.005) {
      // Blend toward calm target water colour, retaining 12% smoothed luminance
      // so boats/wakes/noise vanish while large harbour depth remains subtle.
      const k = 0.88 * wA;
      const smL = (0.299 * smoothRgb[p] + 0.587 * smoothRgb[p + 1] + 0.114 * smoothRgb[p + 2]) / 255;
      const baseR = target[0] * (0.90 + 0.20 * smL);
      const baseG = target[1] * (0.90 + 0.20 * smL);
      const baseB = target[2] * (0.90 + 0.20 * smL);
      out[p] = clampByte(rgb[p] * (1 - k) + baseR * k);
      out[p + 1] = clampByte(rgb[p + 1] * (1 - k) + baseG * k);
      out[p + 2] = clampByte(rgb[p + 2] * (1 - k) + baseB * k);
    } else if (fA > 0.005) {
      const k = 0.55 * fA;
      const gr = gammaLut[rgb[p]] * 0.88;
      const gg = Math.min(255, gammaLut[rgb[p + 1]] * 1.14 + 14);
      const gb = gammaLut[rgb[p + 2]] * 0.80;
      out[p] = clampByte(rgb[p] * (1 - k) + gr * k);
      out[p + 1] = clampByte(rgb[p + 1] * (1 - k) + gg * k);
      out[p + 2] = clampByte(rgb[p + 2] * (1 - k) + gb * k);
    }
  }

  const buf = await sharp(out, { raw: { width: size, height: size, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();

  return {
    buf,
    applied: true,
    waterFrac: waterPx / classMask.length,
    forestFrac: forestPx / classMask.length,
  };
}
