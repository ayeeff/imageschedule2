// scripts/lib/iso3d_water_composite.mjs
//
// Deterministic water pass for Stage 1 iso3d tiles. The 50-call v2 batch and
// the probe-g1 batch showed the paid model still drops, mis-colours or invents
// water on coastal and dry tiles (8 of 10 remaining probe-g1 failures carried a
// water code). This pass composites water from the SOURCE tile instead of
// asking the model to paint it:
//
//   1. inside the source water footprint (source pixel classifies as flat
//      water AND its block sits in the dilated source water block mask), paint
//      the render with the style's water tone: the tile's own surviving
//      rendered water colour when it classifies inside the style envelope,
//      otherwise the style water hex from ISO3D_WATER_HEX. A small luminance
//      modulation from the render keeps the surface from going dead flat;
//   2. outside the footprint, any rendered pixel the style envelope reads as
//      water (an invented lake / teal wash) is replaced with the flat local
//      block ground colour sampled from non-water pixels, so it neither counts
//      as water nor turns into a textured "structure" block.
//
// The pass only touches water classification; buildings are left untouched and
// judged by the gate as before. compositeIso3dWaterRgb is the pure core (unit
// tested in iso3d_smoke.mjs); compositeIso3dWater wraps it with sharp for PNG
// buffers and is wired into iso3d_batch.mjs (--water-composite) and
// iso3d_rescore.mjs (--water-composite).
import sharp from "sharp";
import {
  loadIso3dRgb,
  buildIso3dSourceMasks,
  dilateBlockMask,
  pixelIsIso3dWater,
  pixelIsStyleWater,
  ISO3D_GATE_LIMITS,
} from "./iso3d_gate.mjs";
import { ISO3D_WATER_HEX } from "./iso3d_prompts.mjs";

function hexToRgb(hex) {
  const h = String(hex || "").replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(h)) return [120, 170, 170];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/**
 * Pure core of the water composite.
 * renderRgb  styled render, native size ({ data, width, height }, RGB)
 * sourceRgb  source tile measured at 256 (same buffer the gate uses)
 * style      iso3d style key
 * Returns { rgb, applied, stats }.
 */
export function compositeIso3dWaterRgb({ renderRgb, sourceRgb, style, grid = 16, preserveBoats = true, thinWater = false, boatMinAreaPx = null, boatMaxAreaFrac = 0.004, boatMaxDimFrac = 0.08, boatShoreMarginFrac = 0.025, boatMinContrast = 45 } = {}) {
  const G = grid;
  const W = renderRgb.width, H = renderRgb.height;
  const srcW = sourceRgb.width, srcH = sourceRgb.height;
  const masks = buildIso3dSourceMasks(sourceRgb, G);
  const dil = dilateBlockMask(masks.waterMask, G, ISO3D_GATE_LIMITS.waterMaskTolerance);
  // Thin-water fallback: when source water is spread so that no 16x16 block
  // reaches the 30% water-mask floor, the block mask is empty. Fall back to
  // the pixel-level source-water footprint (srcWaterAt) so the pass still
  // paints the real thin pond instead of flattening every styled water pixel.
  let maskBlocks = 0;
  for (let i = 0; i < dil.data.length; i++) if (dil.data[i]) maskBlocks++;
  const thinFootprint = thinWater === true && maskBlocks === 0;
  const out = new Uint8ClampedArray(renderRgb.data.length);
  out.set(renderRgb.data);
  const blockIdx = new Int32Array(W * H);
  for (let y = 0; y < H; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / H));
    for (let x = 0; x < W; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / W));
      blockIdx[y * W + x] = by * G + bx;
    }
  }
  const srcWaterAt = (x, y) => {
    const sx = Math.min(srcW - 1, Math.floor((x * srcW) / W));
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / H));
    const si = (sy * srcW + sx) * 3;
    return pixelIsIso3dWater(sourceRgb.data[si], sourceRgb.data[si + 1], sourceRgb.data[si + 2]);
  };
  const inFootprint = (bi, x, y) => srcWaterAt(x, y) && (thinFootprint || dil.data[bi] !== 0);

  // Target tone: the render's own water inside the painted region when it is
  // already in the style envelope, else the style water hex.
  let tr = 0, tg = 0, tb = 0, tn = 0, lumSum = 0, lumN = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bi = blockIdx[y * W + x];
      if (!inFootprint(bi, x, y)) continue;
      const i = (y * W + x) * 3;
      const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
      lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
      lumN++;
      if (pixelIsStyleWater(style, r, g, b)) { tr += r; tg += g; tb += b; tn++; }
    }
  }
  const hex = hexToRgb(ISO3D_WATER_HEX[style]);
  let target = tn >= 40 ? [tr / tn, tg / tn, tb / tn] : hex;
  let targetSource = tn >= 40 ? "render-water" : "style-hex";
  if (!pixelIsStyleWater(style, Math.round(target[0]), Math.round(target[1]), Math.round(target[2]))) {
    target = hex;
    targetSource = "style-hex";
  }
  const meanLum = lumN ? lumSum / lumN : 150;

  // Flat local ground colour per block: mean of render pixels that are neither
  // style water nor source-water footprint; empty blocks borrow the 3x3 ring.
  const sumR = new Float64Array(G * G), sumG = new Float64Array(G * G), sumB = new Float64Array(G * G), cnt = new Uint32Array(G * G);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bi = blockIdx[y * W + x];
      const i = (y * W + x) * 3;
      const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
      if (pixelIsStyleWater(style, r, g, b)) continue;
      if (inFootprint(bi, x, y)) continue;
      sumR[bi] += r; sumG[bi] += g; sumB[bi] += b; cnt[bi]++;
    }
  }
  const ground = new Float64Array(G * G * 3);
  for (let b = 0; b < G * G; b++) {
    let r, g, bl, n = cnt[b];
    if (n > 0) { r = sumR[b] / n; g = sumG[b] / n; bl = sumB[b] / n; }
    else {
      let ar = 0, ag = 0, ab = 0, ac = 0;
      const bx = b % G, by = Math.floor(b / G);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = bx + dx, yy = by + dy;
          if (xx < 0 || yy < 0 || xx >= G || yy >= G) continue;
          const j = yy * G + xx;
          if (!cnt[j]) continue;
          ar += sumR[j]; ag += sumG[j]; ab += sumB[j]; ac += cnt[j];
        }
      }
      if (ac > 0) { r = ar / ac; g = ag / ac; bl = ab / ac; } else { r = 150; g = 160; bl = 150; }
    }
    ground[b * 3] = r; ground[b * 3 + 1] = g; ground[b * 3 + 2] = bl;
  }

  // Boat preservation inside the source water footprint: a painted boat is a
  // small, high-contrast, non-water blob sitting fully in open water away from
  // the shoreline. Without this, the footprint repaint erased every boat the
  // tile prompt asked for. Shore-touching, green or over-large anomalies are
  // not boats and are repainted as before.
  const preserve = new Uint8Array(W * H);
  let boatsPreserved = 0, boatPixels = 0;
  if (preserveBoats) {
    const N = W * H;
    const inFoot = new Uint8Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const bi = blockIdx[y * W + x];
        if (inFootprint(bi, x, y)) inFoot[y * W + x] = 1;
      }
    }
    const marginPx = Math.max(2, Math.round(Math.min(W, H) * boatShoreMarginFrac));
    const shoreDist = new Int16Array(N).fill(32000);
    {
      const queue = new Int32Array(N);
      let head = 0, tail = 0;
      for (let p = 0; p < N; p++) if (!inFoot[p]) { shoreDist[p] = 0; queue[tail++] = p; }
      while (head < tail) {
        const q = queue[head++];
        const d = shoreDist[q] + 1;
        if (d > marginPx) continue;
        const x = q % W, y = (q - x) / W;
        for (let k = 0; k < 4; k++) {
          const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
          const yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
          if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
          const j = yy * W + xx;
          if (shoreDist[j] > d) { shoreDist[j] = d; queue[tail++] = j; }
        }
      }
    }
    const minArea = boatMinAreaPx != null ? boatMinAreaPx : Math.max(12, Math.round(N * 0.00003));
    const maxArea = Math.max(minArea, Math.round(N * boatMaxAreaFrac));
    const maxDim = Math.max(2, Math.round(Math.max(W, H) * boatMaxDimFrac));
    const visited = new Uint8Array(N);
    const stack = new Int32Array(N);
    for (let p0 = 0; p0 < N; p0++) {
      if (visited[p0] || !inFoot[p0]) continue;
      const i0 = p0 * 3;
      if (pixelIsStyleWater(style, renderRgb.data[i0], renderRgb.data[i0 + 1], renderRgb.data[i0 + 2])) continue;
      let sp = 0;
      stack[sp++] = p0;
      visited[p0] = 1;
      let comp = [];
      let minX = W, maxX = 0, minY = H, maxY = 0, minShore = 32000;
      let sumR = 0, sumG = 0, sumB = 0;
      let tooBig = false;
      while (sp > 0) {
        const q = stack[--sp];
        const x = q % W, y = (q - x) / W;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (shoreDist[q] < minShore) minShore = shoreDist[q];
        if (!tooBig) {
          const i = q * 3;
          sumR += renderRgb.data[i]; sumG += renderRgb.data[i + 1]; sumB += renderRgb.data[i + 2];
          comp.push(q);
          if (comp.length > maxArea) { tooBig = true; comp = []; }
        }
        for (let k = 0; k < 4; k++) {
          const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
          const yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
          if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
          const j = yy * W + xx;
          if (visited[j] || !inFoot[j]) continue;
          const ij = j * 3;
          if (pixelIsStyleWater(style, renderRgb.data[ij], renderRgb.data[ij + 1], renderRgb.data[ij + 2])) continue;
          visited[j] = 1;
          stack[sp++] = j;
        }
      }
      if (tooBig || comp.length < minArea) continue;
      if ((maxX - minX + 1) > maxDim || (maxY - minY + 1) > maxDim) continue;
      if (minShore < marginPx) continue;
      const mr = sumR / comp.length, mg = sumG / comp.length, mb = sumB / comp.length;
      if (mg > Math.max(mr, mb) + 10) continue; // green tree fringe, not a boat
      const contrast = Math.hypot(mr - target[0], mg - target[1], mb - target[2]);
      if (contrast < boatMinContrast) continue;
      for (const q of comp) preserve[q] = 1;
      boatsPreserved++;
      boatPixels += comp.length;
    }
  }

  let painted = 0, filled = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bi = blockIdx[y * W + x];
      const i = (y * W + x) * 3;
      const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
      if (inFootprint(bi, x, y)) {
        if (preserve[y * W + x]) continue;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const f = meanLum ? 1 + 0.14 * Math.max(-0.5, Math.min(0.5, (lum - meanLum) / meanLum)) : 1;
        out[i] = Math.max(0, Math.min(255, Math.round(target[0] * f)));
        out[i + 1] = Math.max(0, Math.min(255, Math.round(target[1] * f)));
        out[i + 2] = Math.max(0, Math.min(255, Math.round(target[2] * f)));
        painted++;
      } else if (pixelIsStyleWater(style, r, g, b)) {
        out[i] = Math.round(ground[bi * 3]);
        out[i + 1] = Math.round(ground[bi * 3 + 1]);
        out[i + 2] = Math.round(ground[bi * 3 + 2]);
        filled++;
      }
    }
  }
  const total = W * H;
  return {
    rgb: { data: Buffer.from(out), width: W, height: H },
    applied: painted + filled > 0,
    stats: {
      style: style || null,
      targetRgb: target.map((v) => Math.round(v)),
      targetSource,
      paintedPixels: painted,
      filledPixels: filled,
      paintedFrac: +(painted / total).toFixed(4),
      filledFrac: +(filled / total).toFixed(4),
      boatsPreserved,
      boatPixels,
    },
  };
}

/**
 * Buffer wrapper: decode render PNG/JPEG, load the source tile at 256 (same
 * measurement the gate uses), run the pure core and re-encode PNG.
 */
export async function compositeIso3dWater({ renderBuf, sourceBuf, style, grid = 16, ...opts } = {}) {
  const { data, info } = await sharp(renderBuf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-water-composite: expected 3 channels, got " + info.channels);
  const renderRgb = { data, width: info.width, height: info.height };
  const sourceRgb = await loadIso3dRgb(sourceBuf, 256);
  const core = compositeIso3dWaterRgb({ renderRgb, sourceRgb, style, grid, ...opts });
  if (!core.applied) return { buf: renderBuf, applied: false, stats: core.stats };
  const buf = await sharp(Buffer.from(core.rgb.data), {
    raw: { width: core.rgb.width, height: core.rgb.height, channels: 3 },
  }).png().toBuffer();
  return { buf, applied: true, stats: core.stats };
}
