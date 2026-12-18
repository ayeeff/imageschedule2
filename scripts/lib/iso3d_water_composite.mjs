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
export function compositeIso3dWaterRgb({ renderRgb, sourceRgb, style, grid = 16 } = {}) {
  const G = grid;
  const W = renderRgb.width, H = renderRgb.height;
  const srcW = sourceRgb.width, srcH = sourceRgb.height;
  const masks = buildIso3dSourceMasks(sourceRgb, G);
  const dil = dilateBlockMask(masks.waterMask, G, ISO3D_GATE_LIMITS.waterMaskTolerance);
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

  // Target tone: the render's own water inside the painted region when it is
  // already in the style envelope, else the style water hex.
  let tr = 0, tg = 0, tb = 0, tn = 0, lumSum = 0, lumN = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bi = blockIdx[y * W + x];
      if (!dil.data[bi]) continue;
      if (!srcWaterAt(x, y)) continue;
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
      if (dil.data[bi] && srcWaterAt(x, y)) continue;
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

  let painted = 0, filled = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const bi = blockIdx[y * W + x];
      const i = (y * W + x) * 3;
      const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
      if (dil.data[bi] && srcWaterAt(x, y)) {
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
    },
  };
}

/**
 * Buffer wrapper: decode render PNG/JPEG, load the source tile at 256 (same
 * measurement the gate uses), run the pure core and re-encode PNG.
 */
export async function compositeIso3dWater({ renderBuf, sourceBuf, style, grid = 16 } = {}) {
  const { data, info } = await sharp(renderBuf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-water-composite: expected 3 channels, got " + info.channels);
  const renderRgb = { data, width: info.width, height: info.height };
  const sourceRgb = await loadIso3dRgb(sourceBuf, 256);
  const core = compositeIso3dWaterRgb({ renderRgb, sourceRgb, style, grid });
  if (!core.applied) return { buf: renderBuf, applied: false, stats: core.stats };
  const buf = await sharp(Buffer.from(core.rgb.data), {
    raw: { width: core.rgb.width, height: core.rgb.height, channels: 3 },
  }).png().toBuffer();
  return { buf, applied: true, stats: core.stats };
}
