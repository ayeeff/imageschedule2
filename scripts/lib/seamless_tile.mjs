// scripts/lib/seamless_tile.mjs
//
// Seamless tile generation & splicing helpers:
//   1. Global satellite histogram normalization (eliminates per-tile color casts)
//   2. Overlapping super-tile context (256px halo from 3x3 neighbors, center-cropped after inference)
//   3. Checkerboard neighbor border compositing (even pass -> odd pass border continuation)
//   4. LAB boundary color-transfer + cosine alpha-feathering for splice_v6_renders_r2.mjs

import sharp from "sharp";
import { extractZ14MajorRoadSvg } from "./land_forest_water_mask.mjs";

const ROAD_STYLE_PALETTE = {
  studioghibli: { fill: "#d6b68b", casing: "#1e313d" },
  isometric: { fill: "#d8c398", casing: "#202830" },
  cyberpunk: { fill: "#2f3844", casing: "#18212b" },
  sinosphere: { fill: "#b8b2a6", casing: "#24282e" },
  rainforest: { fill: "#c9b38c", casing: "#1f2e24" },
};

const DEFAULT_SAT_TARGET = {
  mean: [108, 114, 108],
  std: [42, 40, 38],
};

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Normalize a satellite tile's RGB channels to a shared city-wide mean/std
 * so shallow bay turbidity or local exposure differences do not cause hue shifts.
 */
export async function normalizeSatHistogram(satBuf, target = DEFAULT_SAT_TARGET) {
  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const sum = [0, 0, 0];
  const sum2 = [0, 0, 0];
  for (let i = 0; i < data.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      const v = data[i + c];
      sum[c] += v;
      sum2[c] += v * v;
    }
  }
  const mean = sum.map((s) => s / n);
  const std = sum2.map((s2, c) => Math.max(8, Math.sqrt(Math.max(0, s2 / n - mean[c] * mean[c]))));
  const out = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      const z = (data[i + c] - mean[c]) / std[c];
      out[i + c] = clamp255(z * target.std[c] + target.mean[c]);
    }
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Build an overlapping super-tile conditioning image by stitching the 3x3 z14
 * satellite neighborhood and extracting (coreSize + 2 * haloPx) centered on (x, y).
 * Falls back to mirror-padding if any neighbor tile is unavailable.
 */
export async function buildSuperTileContext({ x, y, loadSatTile, coreSize = 512, haloPx = 256, outSize = 1024 }) {
  const centerRaw = await loadSatTile(x, y);
  if (!centerRaw) return null;
  const center512 = await sharp(centerRaw).resize(coreSize, coreSize, { fit: "fill" }).removeAlpha().toBuffer();

  const composites = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let tileBuf = center512;
      if (dx !== 0 || dy !== 0) {
        const nb = await loadSatTile(x + dx, y + dy);
        if (!nb) return null; // Never mirror-flip missing neighbors (prevents kaleidoscope artifacts)
        tileBuf = await sharp(nb).resize(coreSize, coreSize, { fit: "fill" }).removeAlpha().toBuffer();
      }
      composites.push({ input: tileBuf, left: (dx + 1) * coreSize, top: (dy + 1) * coreSize });
    }
  }

  const gridPx = coreSize * 3;
  const ctxSize = coreSize + haloPx * 2;
  const ctxOffset = coreSize - haloPx;
  return sharp({ create: { width: gridPx, height: gridPx, channels: 3, background: { r: 108, g: 114, b: 108 } } })
    .composite(composites)
    .extract({ left: ctxOffset, top: ctxOffset, width: ctxSize, height: ctxSize })
    .resize(outSize, outSize, { kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Crop the center z14 tile back out of an overlapping super-tile inference output.
 */
export async function cropSuperTileCenter(outBuf, { coreSize = 512, haloPx = 256, outSize = 1024, finalSize = 1024 } = {}) {
  const ctxSize = coreSize + haloPx * 2;
  const cropWidth = Math.round((coreSize / ctxSize) * outSize);
  const cropOffset = Math.floor((outSize - cropWidth) / 2);
  return sharp(outBuf)
    .resize(outSize, outSize, { fit: "fill" })
    .extract({ left: cropOffset, top: cropOffset, width: cropWidth, height: cropWidth })
    .resize(finalSize, finalSize, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Burn crisp vector road guides (motorways, trunks, primary/secondary/minor)
 * from Protomaps/OSM vector tiles onto the conditioning input before inference
 * so roads enter and exit matching exact (x, y) border pixel coordinates.
 */
export async function burnVectorRoadGuides({ condBuf, vectorPm, x, y, styleKey = "studioghibli", size = 1024, opacity = 0.62 }) {
  if (!vectorPm) return condBuf;
  const roadData = await extractZ14MajorRoadSvg(vectorPm, x, y);
  if (!roadData || !roadData.paths.length) return condBuf;

  const pal = ROAD_STYLE_PALETTE[styleKey] || ROAD_STYLE_PALETTE.studioghibli;
  const scale = roadData.vbSize / size;
  const lines = [];
  for (const p of roadData.paths) {
    const fillW = (p.tier === 3 ? 12 : p.tier === 2 ? 8 : 4.5) * scale;
    const caseW = fillW + 3 * scale;
    lines.push(`<path d="${p.d}" fill="none" stroke="${pal.casing}" stroke-width="${caseW.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`);
  }
  for (const p of roadData.paths) {
    const fillW = (p.tier === 3 ? 12 : p.tier === 2 ? 8 : 4.5) * scale;
    lines.push(`<path d="${p.d}" fill="none" stroke="${pal.fill}" stroke-width="${fillW.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${roadData.vbX} ${roadData.vbY} ${roadData.vbSize} ${roadData.vbSize}">${lines.join("")}</svg>`;

  return sharp(condBuf)
    .resize(size, size, { fit: "fill" })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Composite a feathered border (96-128px) from ALL available cardinal and diagonal
 * rendered neighbors (N, S, E, W, NE, NW, SE, SW) onto the conditioning input.
 */
export async function compositeNeighborBorders({ x, y, condBuf, renderedMap, borderPx = 112, size = 1024 }) {
  const { data: base, info } = await sharp(condBuf).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.from(base);
  const dirs = [
    { dx: -1, dy: 0, side: "left" },
    { dx: 1, dy: 0, side: "right" },
    { dx: 0, dy: -1, side: "top" },
    { dx: 0, dy: 1, side: "bottom" },
    { dx: -1, dy: -1, side: "tl" },
    { dx: 1, dy: -1, side: "tr" },
    { dx: -1, dy: 1, side: "bl" },
    { dx: 1, dy: 1, side: "br" },
  ];
  let applied = 0;
  for (const { dx, dy, side } of dirs) {
    const nbBuf = renderedMap.get(`14/${x + dx}/${y + dy}`);
    if (!nbBuf) continue;
    applied++;
    const { data: nb } = await sharp(nbBuf).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        let d = borderPx;
        let sx = px, sy = py;
        if (side === "left") { d = px; sx = size - borderPx + px; }
        else if (side === "right") { d = size - 1 - px; sx = px - (size - borderPx); }
        else if (side === "top") { d = py; sy = size - borderPx + py; }
        else if (side === "bottom") { d = size - 1 - py; sy = py - (size - borderPx); }
        else if (side === "tl" && px < borderPx && py < borderPx) { d = Math.hypot(px, py); sx = size - borderPx + px; sy = size - borderPx + py; }
        else if (side === "tr" && px >= size - borderPx && py < borderPx) { d = Math.hypot(size - 1 - px, py); sx = px - (size - borderPx); sy = size - borderPx + py; }
        else if (side === "bl" && px < borderPx && py >= size - borderPx) { d = Math.hypot(px, size - 1 - py); sx = size - borderPx + px; sy = py - (size - borderPx); }
        else if (side === "br" && px >= size - borderPx && py >= size - borderPx) { d = Math.hypot(size - 1 - px, size - 1 - py); sx = px - (size - borderPx); sy = py - (size - borderPx); }
        if (d >= borderPx) continue;
        const w = 0.5 * (1 + Math.cos((Math.PI * d) / borderPx));
        const di = (py * size + px) * 3;
        const si = (Math.max(0, Math.min(size - 1, sy)) * size + Math.max(0, Math.min(size - 1, sx))) * 3;
        for (let c = 0; c < 3; c++) {
          out[di + c] = clamp255(base[di + c] * (1 - w) + nb[si + c] * w);
        }
      }
    }
  }
  if (!applied) return condBuf;
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Optional deterministic post-splice vector road polish (motorways, trunks,
 * primary, secondary) so major arterials form uninterrupted continuous paths.
 */
export async function applyVectorRoadOverlay({ tileBuf, vectorPm, x, y, styleKey = "studioghibli", tileSize = 512, opacity = 0.35, quality = 90 }) {
  if (!vectorPm) return tileBuf;
  const roadData = await extractZ14MajorRoadSvg(vectorPm, x, y);
  if (!roadData || !roadData.paths.length) return tileBuf;

  const majorPaths = roadData.paths.filter((p) => p.tier >= 2);
  if (!majorPaths.length) return tileBuf;

  const pal = ROAD_STYLE_PALETTE[styleKey] || ROAD_STYLE_PALETTE.studioghibli;
  const scale = roadData.vbSize / tileSize;
  const lines = [];
  for (const p of majorPaths) {
    const fillW = (p.tier === 3 ? 7 : 4.5) * scale;
    const caseW = fillW + 2 * scale;
    lines.push(`<path d="${p.d}" fill="none" stroke="${pal.casing}" stroke-width="${caseW.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`);
  }
  for (const p of majorPaths) {
    const fillW = (p.tier === 3 ? 7 : 4.5) * scale;
    lines.push(`<path d="${p.d}" fill="none" stroke="${pal.fill}" stroke-width="${fillW.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tileSize}" height="${tileSize}" viewBox="${roadData.vbX} ${roadData.vbY} ${roadData.vbSize} ${roadData.vbSize}">${lines.join("")}</svg>`;

  return sharp(tileBuf)
    .resize(tileSize, tileSize, { fit: "fill" })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

// Fast sRGB -> CIE LAB (D65) for lightweight boundary color transfer
export function rgbToLab(r, g, b) {
  let sr = r / 255, sg = g / 255, sb = b / 255;
  sr = sr > 0.04045 ? ((sr + 0.055) / 1.055) ** 2.4 : sr / 12.92;
  sg = sg > 0.04045 ? ((sg + 0.055) / 1.055) ** 2.4 : sg / 12.92;
  sb = sb > 0.04045 ? ((sb + 0.055) / 1.055) ** 2.4 : sb / 12.92;
  const x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
  const y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.0721750);
  const z = (sr * 0.0193339 + sg * 0.1191920 + sb * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L, a, b) {
  const fy = (L + 16) / 116, fx = a / 500 + fy, fz = fy - b / 200;
  const inv = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047, y = inv(fy), z = inv(fz) * 1.08883;
  let r = x * 3.2404542 - y * 1.5371385 - z * 0.4985314;
  let g = -x * 0.9692660 + y * 1.8760108 + z * 0.0415560;
  let bl = x * 0.0556434 - y * 0.2040259 + z * 1.0572252;
  const gc = (u) => (u > 0.0031308 ? 1.055 * (u ** (1 / 2.4)) - 0.055 : 12.92 * u);
  return [clamp255(gc(r) * 255), clamp255(gc(g) * 255), clamp255(gc(bl) * 255)];
}

export function isPureWaterPixel(r, g, b) {
  // Match both blue open-ocean/isometric water and mint/jade/teal stylized water
  // (e.g. Studio Ghibli #4db3a2, Sinosphere #327e7c) while excluding green forest.
  const isBlueWater = b > r + 14 && b >= g - 18 && r < 140;
  const isTealWater = g > r + 25 && b > r + 20 && r < 120 && b >= g * 0.85;
  return isBlueWater || isTealWater;
}

/**
 * Match border LAB mean/std against adjacent already-spliced z14 tiles
 * (excluding pure water pixels) and cosine-feather the seam margin.
 */
export async function featherAndColorMatchTile({ tileBuf, x, y, tileMap, marginPx = 40, tileSize = 512, quality = 90 }) {
  const { data } = await sharp(tileBuf).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const dirs = [
    { dx: -1, dy: 0, side: "left" },
    { dx: 1, dy: 0, side: "right" },
    { dx: 0, dy: -1, side: "top" },
    { dx: 0, dy: 1, side: "bottom" },
  ];
  const nbSum = [0, 0, 0], nbSum2 = [0, 0, 0], selfSum = [0, 0, 0], selfSum2 = [0, 0, 0];
  let nbCount = 0, selfCount = 0;
  const loadedNbs = [];

  for (const d of dirs) {
    const rec = tileMap.get(`14/${x + d.dx}/${y + d.dy}`);
    if (!rec || !rec.data) continue;
    const { data: nb } = await sharp(rec.data).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    loadedNbs.push({ side: d.side, nb });
    const strip = 16;
    for (let i = 0; i < tileSize; i++) {
      for (let s = 0; s < strip; s++) {
        const sx = d.side === "left" ? s : d.side === "right" ? tileSize - 1 - s : i;
        const sy = d.side === "top" ? s : d.side === "bottom" ? tileSize - 1 - s : i;
        const nx = d.side === "left" ? tileSize - 1 - s : d.side === "right" ? s : i;
        const ny = d.side === "top" ? tileSize - 1 - s : d.side === "bottom" ? s : i;
        const si = (sy * tileSize + sx) * 3;
        const ni = (ny * tileSize + nx) * 3;
        if (!isPureWaterPixel(data[si], data[si + 1], data[si + 2])) {
          const [L, a, b] = rgbToLab(data[si], data[si + 1], data[si + 2]);
          selfSum[0] += L; selfSum[1] += a; selfSum[2] += b;
          selfSum2[0] += L * L; selfSum2[1] += a * a; selfSum2[2] += b * b;
          selfCount++;
        }
        if (!isPureWaterPixel(nb[ni], nb[ni + 1], nb[ni + 2])) {
          const [L, a, b] = rgbToLab(nb[ni], nb[ni + 1], nb[ni + 2]);
          nbSum[0] += L; nbSum[1] += a; nbSum[2] += b;
          nbSum2[0] += L * L; nbSum2[1] += a * a; nbSum2[2] += b * b;
          nbCount++;
        }
      }
    }
  }

  const out = Buffer.from(data);
  if (nbCount >= 64 && selfCount >= 64) {
    const sMean = selfSum.map((v) => v / selfCount);
    const nMean = nbSum.map((v) => v / nbCount);
    const sStd = selfSum2.map((v, c) => Math.max(2, Math.sqrt(Math.max(0, v / selfCount - sMean[c] ** 2))));
    const nStd = nbSum2.map((v, c) => Math.max(2, Math.sqrt(Math.max(0, v / nbCount - nMean[c] ** 2))));
    // Damped transfer (0.65) so global tone stays balanced without over-correcting
    for (let i = 0; i < out.length; i += 3) {
      if (isPureWaterPixel(out[i], out[i + 1], out[i + 2])) continue;
      const [L, a, b] = rgbToLab(out[i], out[i + 1], out[i + 2]);
      const tL = ((L - sMean[0]) / sStd[0]) * nStd[0] + nMean[0];
      const ta = ((a - sMean[1]) / sStd[1]) * nStd[1] + nMean[1];
      const tb = ((b - sMean[2]) / sStd[2]) * nStd[2] + nMean[2];
      const [r, g, bl] = labToRgb(L * 0.35 + tL * 0.65, a * 0.35 + ta * 0.65, b * 0.35 + tb * 0.65);
      out[i] = r; out[i + 1] = g; out[i + 2] = bl;
    }
  }

  for (const { side, nb } of loadedNbs) {
    for (let py = 0; py < tileSize; py++) {
      for (let px = 0; px < tileSize; px++) {
        const d = side === "left" ? px : side === "right" ? tileSize - 1 - px : side === "top" ? py : tileSize - 1 - py;
        if (d >= marginPx) continue;
        const nx = side === "left" ? tileSize - 1 - d : side === "right" ? d : px;
        const ny = side === "top" ? tileSize - 1 - d : side === "bottom" ? d : py;
        const w = 0.5 * (1 + Math.cos((Math.PI * d) / marginPx)) * 0.5; // 0.5 at edge -> 0.0 at marginPx
        const di = (py * tileSize + px) * 3;
        const ni = (ny * tileSize + nx) * 3;
        for (let c = 0; c < 3; c++) {
          out[di + c] = clamp255(out[di + c] * (1 - w) + nb[ni + c] * w);
        }
      }
    }
  }

  return sharp(out, { raw: { width: tileSize, height: tileSize, channels: 3 } })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}
