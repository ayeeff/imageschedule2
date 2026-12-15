// scripts/lib/macro_inpaint.mjs
//
// Architectural FLUX.2 Klein consistency primitives:
//   A. 2x2 strided macro-tile stitching, slicing, and overlapping core blending
//   B. Feathered binary inpaint mask (128px border locked, 24px feather) + neighbor strip input_image_2
//   C. City-wide satellite stats & global LAB palette match against <style>_ref_master.jpg

import sharp from "sharp";
import { burnVectorRoadGuides, normalizeSatHistogram, rgbToLab, labToRgb, isPureWaterPixel } from "./seamless_tile.mjs";

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Compute a single city-wide RGB mean/std target across a sample of z14 satellite tiles
 * so every tile is normalized to identical exposure and contrast.
 */
export async function computeCitySatTarget(satBuffers) {
  if (!satBuffers || !satBuffers.length) {
    return { mean: [108, 114, 108], std: [42, 40, 38] };
  }
  const sum = [0, 0, 0];
  const sum2 = [0, 0, 0];
  let totalPx = 0;
  for (const buf of satBuffers) {
    const { data, info } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    totalPx += info.width * info.height;
    for (let i = 0; i < data.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        const v = data[i + c];
        sum[c] += v;
        sum2[c] += v * v;
      }
    }
  }
  const mean = sum.map((s) => s / totalPx);
  const std = sum2.map((s2, c) => Math.max(10, Math.sqrt(Math.max(0, s2 / totalPx - mean[c] * mean[c]))));
  return { mean, std };
}

/**
 * Stitch a 2x2 block of adjacent z14 satellite tiles [(x,y), (x+1,y), (x,y+1), (x+1,y+1)]
 * into a single macro-tile conditioning image (default 1024x1024).
 */
export async function buildMacroTile2x2({ x, y, loadSatTile, vectorPm = null, styleKey = "studioghibli", cityTarget = null, tileSize = 512, outSize = 1024 }) {
  const quads = [
    { dx: 0, dy: 0 },
    { dx: 1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 1, dy: 1 },
  ];
  const composites = [];
  for (const { dx, dy } of quads) {
    const raw = await loadSatTile(x + dx, y + dy);
    if (!raw) return null;
    let buf = cityTarget ? await normalizeSatHistogram(raw, cityTarget) : raw;
    if (vectorPm) {
      buf = await burnVectorRoadGuides({ condBuf: buf, vectorPm, x: x + dx, y: y + dy, styleKey, size: tileSize, opacity: 0.62 });
    }
    const resized = await sharp(buf).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().toBuffer();
    composites.push({ input: resized, left: dx * tileSize, top: dy * tileSize });
  }
  const full = tileSize * 2;
  return sharp({ create: { width: full, height: full, channels: 3, background: { r: 108, g: 114, b: 108 } } })
    .composite(composites)
    .resize(outSize, outSize, { kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Slice a 2x2 macro-tile output back into 4 individual z14 tiles.
 */
export async function sliceMacroTile2x2(macroBuf, { x, y, tileSize = 512, quality = 90 }) {
  const full = tileSize * 2;
  const base = await sharp(macroBuf).resize(full, full, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const out = new Map();
  const quads = [
    { dx: 0, dy: 0 },
    { dx: 1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 1, dy: 1 },
  ];
  for (const { dx, dy } of quads) {
    const qBuf = await sharp(base, { raw: { width: full, height: full, channels: 3 } })
      .extract({ left: dx * tileSize, top: dy * tileSize, width: tileSize, height: tileSize })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    out.set(`14/${x + dx}/${y + dy}`, qBuf);
  }
  return out;
}

/**
 * Average overlapping z14 outputs produced by 50%-strided 2x2 macro-tiles.
 */
export async function blendOverlappingMacroCrops(candidates, { tileSize = 512, quality = 90 } = {}) {
  if (!candidates || !candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  const decoded = [];
  for (const c of candidates) {
    const { data } = await sharp(c).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    decoded.push(data);
  }
  const out = Buffer.allocUnsafe(tileSize * tileSize * 3);
  const n = decoded.length;
  for (let i = 0; i < out.length; i++) {
    let acc = 0;
    for (let k = 0; k < n; k++) acc += decoded[k][i];
    out[i] = Math.round(acc / n);
  }
  return sharp(out, { raw: { width: tileSize, height: tileSize, channels: 3 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

/**
 * Build a grayscale inpainting mask PNG:
 *   0   = locked Pass-1 neighbor border (outer borderPx - featherPx)
 *   255 = regenerated interior
 *   smooth cosine ramp across featherPx
 */
export async function buildFeatheredInpaintMask({ size = 1024, borderPx = 128, featherPx = 24 } = {}) {
  const buf = Buffer.alloc(size * size);
  const innerStart = Math.max(0, borderPx - featherPx);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      let val = 255;
      if (edgeDist < innerStart) {
        val = 0;
      } else if (edgeDist < borderPx) {
        const t = (edgeDist - innerStart) / Math.max(1, featherPx);
        val = Math.round(255 * 0.5 * (1 - Math.cos(Math.PI * t)));
      }
      buf[y * size + x] = val;
    }
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 1 } }).png().toBuffer();
}

/**
 * Stitch N, S, E, W Pass-1 neighbor border strips into a 1024x1024 reference
 * image (input_image_2) so FLUX.2 Klein matches exact roof color and foliage scale.
 */
export async function buildNeighborStripRef({ x, y, renderedMap, size = 1024, stripPx = 128 }) {
  const dirs = [
    { dx: 0, dy: -1, side: "top" },
    { dx: 0, dy: 1, side: "bottom" },
    { dx: -1, dy: 0, side: "left" },
    { dx: 1, dy: 0, side: "right" },
  ];
  const composites = [];
  for (const { dx, dy, side } of dirs) {
    const nb = renderedMap.get(`14/${x + dx}/${y + dy}`);
    if (!nb) continue;
    const raw = await sharp(nb).resize(size, size, { fit: "fill" }).removeAlpha().toBuffer();
    if (side === "top") {
      composites.push({ input: await sharp(raw).extract({ left: 0, top: size - stripPx, width: size, height: stripPx }).toBuffer(), left: 0, top: 0 });
    } else if (side === "bottom") {
      composites.push({ input: await sharp(raw).extract({ left: 0, top: 0, width: size, height: stripPx }).toBuffer(), left: 0, top: size - stripPx });
    } else if (side === "left") {
      composites.push({ input: await sharp(raw).extract({ left: size - stripPx, top: 0, width: stripPx, height: size }).toBuffer(), left: 0, top: 0 });
    } else if (side === "right") {
      composites.push({ input: await sharp(raw).extract({ left: 0, top: 0, width: stripPx, height: size }).toBuffer(), left: size - stripPx, top: 0 });
    }
  }
  if (!composites.length) return null;
  return sharp({ create: { width: size, height: size, channels: 3, background: { r: 128, g: 128, b: 128 } } })
    .composite(composites)
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Compute global LAB mean/std on a style's master reference image (excluding pure water).
 */
export async function computeRefLabStats(refBuf) {
  const { data } = await sharp(refBuf).resize(256, 256, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sum = [0, 0, 0], sum2 = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (isPureWaterPixel(data[i], data[i + 1], data[i + 2])) continue;
    const [L, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
    sum[0] += L; sum[1] += a; sum[2] += b;
    sum2[0] += L * L; sum2[1] += a * a; sum2[2] += b * b;
    count++;
  }
  if (count < 64) return null;
  const mean = sum.map((v) => v / count);
  const std = sum2.map((v, c) => Math.max(2, Math.sqrt(Math.max(0, v / count - mean[c] ** 2))));
  return { mean, std };
}

/**
 * Grade a z14 tile in LAB space toward the global master reference stats.
 */
export async function applyRefLabGrade(tileBuf, refStats, { tileSize = 512, strength = 0.55, quality = 90 } = {}) {
  if (!refStats) return tileBuf;
  const { data } = await sharp(tileBuf).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sum = [0, 0, 0], sum2 = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (isPureWaterPixel(data[i], data[i + 1], data[i + 2])) continue;
    const [L, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
    sum[0] += L; sum[1] += a; sum[2] += b;
    sum2[0] += L * L; sum2[1] += a * a; sum2[2] += b * b;
    count++;
  }
  if (count < 64) return tileBuf;
  const sMean = sum.map((v) => v / count);
  const sStd = sum2.map((v, c) => Math.max(2, Math.sqrt(Math.max(0, v / count - sMean[c] ** 2))));
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i += 3) {
    if (isPureWaterPixel(out[i], out[i + 1], out[i + 2])) continue;
    const [L, a, b] = rgbToLab(out[i], out[i + 1], out[i + 2]);
    const tL = ((L - sMean[0]) / sStd[0]) * refStats.std[0] + refStats.mean[0];
    const ta = ((a - sMean[1]) / sStd[1]) * refStats.std[1] + refStats.mean[1];
    const tb = ((b - sMean[2]) / sStd[2]) * refStats.std[2] + refStats.mean[2];
    const [r, g, bl] = labToRgb(L * (1 - strength) + tL * strength, a * (1 - strength) + ta * strength, b * (1 - strength) + tb * strength);
    out[i] = clamp255(r); out[i + 1] = clamp255(g); out[i + 2] = clamp255(bl);
  }
  return sharp(out, { raw: { width: tileSize, height: tileSize, channels: 3 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}
