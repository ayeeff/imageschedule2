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
import { synthesizeIso3dTexturePatches } from "./iso3d_texture_patch.mjs";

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

  // Continuous local ground recovery for off-footprint invented water.
  //
  // The old implementation replaced each offending pixel with the flat mean
  // colour of its 16x16 block; large invented lakes / teal washes therefore
  // became visible 64px squares (the v26 mosaic-block artefact). Instead solve
  // a smooth ground field from the render pixels that are neither style water
  // nor inside the source-water footprint:
  //   1. build a coarse-to-fine pyramid of area-weighted ground colours,
  //   2. pull it back down (known pixels stay exact, unknown pixels are
  //      bilinearly initialised from the coarser level),
  //   3. relax the unknown pixels with alternating Gauss-Seidel sweeps of the
  //      4-neighbour Laplace equation so the fill joins the surrounding ground
  //      continuously with no block quantisation.
  // Only pixels that the off-footprint style-water test selects are written
  // back, so all other render pixels remain byte-identical.
  const N = W * H;
  const known = new Uint8Array(N);
  let gr = 0, gg = 0, gb = 0, gn = 0, offFootprintWater = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const bi = blockIdx[p];
      const i = p * 3;
      const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
      const inFoot = inFootprint(bi, x, y);
      const isWater = pixelIsStyleWater(style, r, g, b);
      if (isWater || inFoot) {
        if (isWater && !inFoot) offFootprintWater++;
        continue;
      }
      known[p] = 1;
      gr += r; gg += g; gb += b; gn++;
    }
  }
  const fallback = gn > 0 ? [gr / gn, gg / gn, gb / gn] : [150, 160, 150];
  const fallbackLum = 0.299 * fallback[0] + 0.587 * fallback[1] + 0.114 * fallback[2];
  let groundField = null;
  let knownTextureStd = 0;
  let hfRes = null;
  let hfCount = 0;
  if (offFootprintWater > 0) {
    // Measure high-frequency ground micro-texture on known pixels and collect
    // real render residuals so large off-footprint replacements retain crisp
    // style brushwork/grain instead of reading as a flat harmonic smudge.
    if (gn > 16) {
      const maxRes = 4096;
      hfRes = new Float32Array(maxRes * 3);
      let hfSumSq = 0;
      for (let y = 2; y + 2 < H; y += 2) {
        for (let x = 2; x + 2 < W; x += 2) {
          const p = y * W + x;
          if (!known[p] || !known[p - 1] || !known[p + 1] || !known[p - W] || !known[p + W]) continue;
          const i = p * 3;
          const lC = 0.299 * renderRgb.data[i] + 0.587 * renderRgb.data[i + 1] + 0.114 * renderRgb.data[i + 2];
          if (lC < fallbackLum - 55) continue;
          const mR = (renderRgb.data[i - 3] + renderRgb.data[i + 3] + renderRgb.data[i - W * 3] + renderRgb.data[i + W * 3]) * 0.25;
          const mG = (renderRgb.data[i - 2] + renderRgb.data[i + 4] + renderRgb.data[i - W * 3 + 1] + renderRgb.data[i + W * 3 + 1]) * 0.25;
          const mB = (renderRgb.data[i - 1] + renderRgb.data[i + 5] + renderRgb.data[i - W * 3 + 2] + renderRgb.data[i + W * 3 + 2]) * 0.25;
          const dR = renderRgb.data[i] - mR, dG = renderRgb.data[i + 1] - mG, dB = renderRgb.data[i + 2] - mB;
          const dL = 0.299 * dR + 0.587 * dG + 0.114 * dB;
          hfSumSq += dL * dL;
          if (hfCount < maxRes) {
            const ri = hfCount * 3;
            hfRes[ri] = dR; hfRes[ri + 1] = dG; hfRes[ri + 2] = dB;
          }
          hfCount++;
        }
      }
      hfCount = Math.min(hfCount, maxRes);
      if (hfCount > 0) knownTextureStd = Math.max(3, Math.min(14, Math.sqrt(hfSumSq / hfCount) * 1.35));
    }
    const levels = [];
    {
      const r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N), wt = new Float32Array(N);
      for (let p = 0; p < N; p++) {
        if (!known[p]) continue;
        const i = p * 3;
        const lum = 0.299 * renderRgb.data[i] + 0.587 * renderRgb.data[i + 1] + 0.114 * renderRgb.data[i + 2];
        // Downweight dark building-roof edges when solving the open-ground field
        // so dark structures don't bleed a grey shadow across large sand flats.
        const w = (gn > 256 && lum < fallbackLum - 45) ? 0.08 : 1.0;
        r[p] = renderRgb.data[i]; g[p] = renderRgb.data[i + 1]; b[p] = renderRgb.data[i + 2];
        wt[p] = w;
      }
      levels.push({ w: W, h: H, r, g, b, wt });
    }
    while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
      const lo = levels[levels.length - 1];
      const pw = Math.max(1, Math.ceil(lo.w / 2));
      const ph = Math.max(1, Math.ceil(lo.h / 2));
      const r = new Float32Array(pw * ph), g = new Float32Array(pw * ph), b = new Float32Array(pw * ph), wt = new Float32Array(pw * ph);
      for (let y = 0; y < lo.h; y++) {
        const py = y >> 1;
        for (let x = 0; x < lo.w; x++) {
          const p = y * lo.w + x;
          const w = lo.wt[p];
          if (!w) continue;
          const q = py * pw + (x >> 1);
          r[q] += lo.r[p] * w; g[q] += lo.g[p] * w; b[q] += lo.b[p] * w; wt[q] += w;
        }
      }
      for (let p = 0; p < pw * ph; p++) {
        if (wt[p] > 0) { r[p] /= wt[p]; g[p] /= wt[p]; b[p] /= wt[p]; }
      }
      levels.push({ w: pw, h: ph, r, g, b, wt });
    }
    for (let li = levels.length - 1; li >= 0; li--) {
      const lv = levels[li];
      if (li === levels.length - 1) {
        let sr = 0, sg = 0, sb = 0, sw = 0;
        for (let p = 0; p < lv.w * lv.h; p++) {
          const w = lv.wt[p];
          if (w > 0) { sr += lv.r[p] * w; sg += lv.g[p] * w; sb += lv.b[p] * w; sw += w; }
        }
        const fr = sw > 0 ? sr / sw : fallback[0];
        const fg = sw > 0 ? sg / sw : fallback[1];
        const fb = sw > 0 ? sb / sw : fallback[2];
        for (let p = 0; p < lv.w * lv.h; p++) {
          if (lv.wt[p] > 0) continue;
          lv.r[p] = fr; lv.g[p] = fg; lv.b[p] = fb;
        }
      } else {
        const up = levels[li + 1];
        for (let y = 0; y < lv.h; y++) {
          const fy = Math.max(0, Math.min(up.h - 1, ((y + 0.5) * up.h) / lv.h - 0.5));
          const y0 = Math.floor(fy), y1 = Math.min(up.h - 1, y0 + 1), ty = fy - y0;
          for (let x = 0; x < lv.w; x++) {
            const p = y * lv.w + x;
            if (lv.wt[p] > 0) continue;
            const fx = Math.max(0, Math.min(up.w - 1, ((x + 0.5) * up.w) / lv.w - 0.5));
            const x0 = Math.floor(fx), x1 = Math.min(up.w - 1, x0 + 1), tx = fx - x0;
            const i00 = y0 * up.w + x0, i10 = y0 * up.w + x1, i01 = y1 * up.w + x0, i11 = y1 * up.w + x1;
            const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
            lv.r[p] = up.r[i00] * w00 + up.r[i10] * w10 + up.r[i01] * w01 + up.r[i11] * w11;
            lv.g[p] = up.g[i00] * w00 + up.g[i10] * w10 + up.g[i01] * w01 + up.g[i11] * w11;
            lv.b[p] = up.b[i00] * w00 + up.b[i10] * w10 + up.b[i01] * w01 + up.b[i11] * w11;
          }
        }
      }
    }
    groundField = levels[0];
    const jacobiSweeps = 20;
    for (let pass = 0; pass < jacobiSweeps; pass++) {
      const forward = (pass & 1) === 0;
      for (let yi = 0; yi < H; yi++) {
        const y = forward ? yi : H - 1 - yi;
        for (let xi = 0; xi < W; xi++) {
          const x = forward ? xi : W - 1 - xi;
          const p = y * W + x;
          if (known[p]) continue;
          let sr = 0, sg = 0, sb = 0, cn = 0;
          if (x > 0) { const q = p - 1; sr += groundField.r[q]; sg += groundField.g[q]; sb += groundField.b[q]; cn++; }
          if (x + 1 < W) { const q = p + 1; sr += groundField.r[q]; sg += groundField.g[q]; sb += groundField.b[q]; cn++; }
          if (y > 0) { const q = p - W; sr += groundField.r[q]; sg += groundField.g[q]; sb += groundField.b[q]; cn++; }
          if (y + 1 < H) { const q = p + W; sr += groundField.r[q]; sg += groundField.g[q]; sb += groundField.b[q]; cn++; }
          if (cn > 0) { groundField.r[p] = sr / cn; groundField.g[p] = sg / cn; groundField.b[p] = sb / cn; }
        }
      }
    }
  }
  const hash2 = (ix, iy) => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295 - 0.5;
  };
  const smoothNoise = (x, y, step) => {
    const fx = x / step, fy = y / step;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const n00 = hash2(x0, y0), n10 = hash2(x0 + 1, y0), n01 = hash2(x0, y0 + 1), n11 = hash2(x0 + 1, y0 + 1);
    return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
  };
  const safeGround = (p, x, y) => {
    const grain = knownTextureStd > 0
      ? (smoothNoise(x, y, 4) * 0.60 + smoothNoise(x + 17, y + 31, 12) * 0.40) * knownTextureStd * 1.9
      : 0;
    let resR = 0, resG = 0, resB = 0;
    if (hfRes && hfCount > 0) {
      const idx = Math.floor((hash2(x, y) + 0.5) * hfCount) % hfCount;
      const ri = idx * 3;
      resR = hfRes[ri] * 0.75; resG = hfRes[ri + 1] * 0.75; resB = hfRes[ri + 2] * 0.75;
    }
    let r = Math.max(0, Math.min(255, Math.round((groundField ? groundField.r[p] : fallback[0]) + grain + resR)));
    let g = Math.max(0, Math.min(255, Math.round((groundField ? groundField.g[p] : fallback[1]) + grain * 0.95 + resG)));
    let b = Math.max(0, Math.min(255, Math.round((groundField ? groundField.b[p] : fallback[2]) + grain * 0.85 + resB)));
    if (pixelIsStyleWater(style, r, g, b)) {
      r = Math.max(0, Math.min(255, Math.round(fallback[0])));
      g = Math.max(0, Math.min(255, Math.round(fallback[1])));
      b = Math.max(0, Math.min(255, Math.round(fallback[2])));
      if (pixelIsStyleWater(style, r, g, b)) { r = 150; g = 160; b = 150; }
    }
    return [r, g, b];
  };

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

  let painted = 0, filled = 0, hueShifted = 0;
  const filledMask = new Uint8Array(N);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / H));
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
      } else if (pixelIsStyleWater(style, r, g, b) && !(style === "sinosphere" && ((g > b + 24 && b < r + 22) || b < r + 14)) && (style !== "cyberpunk" || ((0.299 * r + 0.587 * g + 0.114 * b) >= 112 && b >= r + 28))) {
        const sx = Math.min(srcW - 1, Math.floor((x * srcW) / W));
        const si = (sy * srcW + sx) * 3;
        const sr = sourceRgb.data[si], sg = sourceRgb.data[si + 1], sb = sourceRgb.data[si + 2];
        const sl = 0.299 * sr + 0.587 * sg + 0.114 * sb;
        const srcIsGreen = sg >= sr + 4 && sg >= sb + 10 && sl > 60;
        if (srcIsGreen && g >= b - 4) {
          // Preserve original render detail/texture on green park tiles whose
          // pale-sage foliage touches the style water hue boundary; shift hue
          // gently out of the water envelope in place instead of flattening.
          let nr = Math.min(255, r + 10), ng = Math.min(255, g + 2), nb = Math.max(0, b - 18);
          if (pixelIsStyleWater(style, nr, ng, nb)) {
            nr = Math.min(255, nr + 12);
            nb = Math.max(0, nb - 18);
          }
          if (!pixelIsStyleWater(style, nr, ng, nb)) {
            out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
            hueShifted++;
            filled++;
            continue;
          }
        }
        const [fr, fg, fb] = safeGround(y * W + x, x, y);
        out[i] = fr;
        out[i + 1] = fg;
        out[i + 2] = fb;
        filledMask[y * W + x] = 1;
        filled++;
      }
    }
  }
  // Smooth out bright cyan fringe pixels (just above the style-water luma
  // cutoff) adjacent to filled off-footprint regions so no salt-and-pepper
  // speckles remain.
  if (filled > 0) {
    for (let y = 1; y + 1 < H; y++) {
      for (let x = 1; x + 1 < W; x++) {
        const p = y * W + x;
        if (filledMask[p]) continue;
        const bi = blockIdx[p];
        if (inFootprint(bi, x, y)) continue;
        if (!filledMask[p - 1] && !filledMask[p + 1] && !filledMask[p - W] && !filledMask[p + W]) continue;
        const i = p * 3;
        const r = out[i], g = out[i + 1], b = out[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (b > r + 6 && g > r + 4 && lum > 185) {
          filledMask[p] = 1;
        }
      }
    }
  }
  let textureStats = { synthesized: 0, exemplarPatches: 0 };
  if (filled > 0 && W >= 64 && H >= 64) {
    const validGround = new Uint8Array(N);
    for (let p = 0; p < N; p++) {
      if (!known[p]) continue;
      const i = p * 3;
      const lum = 0.299 * renderRgb.data[i] + 0.587 * renderRgb.data[i + 1] + 0.114 * renderRgb.data[i + 2];
      if (gn <= 256 || lum >= fallbackLum - 45) validGround[p] = 1;
    }
    textureStats = synthesizeIso3dTexturePatches({
      srcData: renderRgb.data,
      outData: out,
      width: W,
      height: H,
      targetMask: filledMask,
      validMask: validGround,
      baseRgbAt: (p) => [
        groundField ? groundField.r[p] : fallback[0],
        groundField ? groundField.g[p] : fallback[1],
        groundField ? groundField.b[p] : fallback[2],
      ],
      isUnsafeColor: (r, g, b) => pixelIsStyleWater(style, r, g, b),
      patchSize: 16,
      detailGain: 1.0,
      fallbackClumpAmp: Math.max(8, knownTextureStd || 10),
    });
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
      hueShiftedPixels: hueShifted,
      exemplarPatches: textureStats.exemplarPatches,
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
