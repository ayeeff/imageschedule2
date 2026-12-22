// scripts/lib/iso3d_canyon_proxy.mjs
//
// v23 dense high-rise canyon/massing proxy. The sparse inked-proxy sticker
// plate works on low-rise coastal tiles, but on dense city cores it discards
// verticality, street canyons and figure-ground contrast. This module routes a
// base tile by density + height class before proxy generation:
//   sparse / low-rise  -> inked_proxy (lib/iso3d_inked_proxy.mjs, style palette)
//   dense / high-rise  -> canyon_massing (neutral AO/value massing plate)
//
// The canyon proxy is style-neutral: it keeps the 3D base tile's tower masses,
// stepped height bands, occlusion, dark street/shadow troughs and crisp
// shoreline from the base tile, banded into neutral greys with ink silhouette
// edges (no per-footprint sticker outlines, no palette tint). Style colour is
// owned by the palette swatch card + prompt (input_image_1).
//
// Also exports lockIso3dDenseStructureRgb(): the post-pass street/shoreline
// lock for dense renders (re-composites dark trough + crisp shoreline masks at
// low opacity without re-introducing per-building ink outlines).
import sharp from "sharp";
import { analyzeIso3dBaseTileRgb, ISO3D_TILE_PROXY_DEFAULTS } from "./iso3d_tile_proxy.mjs";
import { applyIso3dSemanticColorRgb, assertIso3dProxyShapes, ISO3D_SEMANTIC_DEFAULT_STYLE } from "./iso3d_semantic_color.mjs";

export const ISO3D_CANYON_PROXY_DEFAULTS = Object.freeze({
  levels: 7,
  toneLow: 58,
  toneHigh: 238,
  waterTone: 196,
  greenMinTone: 150,
  greenMaxTone: 178,
  creamMinTone: 214,
  smoothRadius: 1,
  edgeBlurRadius: 2,
  edgePercentile: 0.88,
  edgeMinGradient: 0,
  edgeInk: 34,
  inkAlphaMin: 0.25,
  inkAlphaMax: 0.62,
  shorelineWidth: 2,
  shorelineRgb: Object.freeze([28, 32, 36]),
  shorelineAlpha: 0.65,
  troughDarken: 0.88,
  streetVarianceMax: 80,
  nearCreamRadius: 2,
  highRiseMinTowers: 3,
  highRiseMinRatio: 0.08,
});

export const ISO3D_DENSE_STREET_LOCK_DEFAULTS = Object.freeze({
  streetOpacity: 0.24,
  streetRgb: Object.freeze([44, 50, 56]),
  shorelineOpacity: 0.42,
  shorelineRgb: Object.freeze([32, 38, 44]),
});

const clampByte = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Density + height-class routing before proxy generation. */
export function routeIso3dProxyMode(analysis, options = {}) {
  const O = { ...ISO3D_CANYON_PROXY_DEFAULTS, ...options };
  const st = analysis && analysis.stats ? analysis.stats : (analysis || {});
  const dense = st.denseUrban === true || st.mode === "dense";
  const boxes = Math.max(0, Number(st.boxes) || 0);
  const towers = Math.max(0, Number(st.towerFlags) || 0);
  const towerRatio = boxes > 0 ? towers / boxes : 0;
  const highRise = dense && (towers >= O.highRiseMinTowers || towerRatio >= O.highRiseMinRatio);
  return {
    densityClass: dense ? "dense" : "sparse",
    heightClass: dense ? (highRise ? "highrise" : "urban_dense") : "lowrise",
    proxyMode: dense ? "canyon_massing" : "inked_proxy",
    styleNeutral: dense,
    towerRatio: +towerRatio.toFixed(4),
    towers,
    boxes,
  };
}

function boxBlurSeparable(src, W, H, rad) {
  const r = Math.max(0, Math.round(Number(rad) || 0));
  if (r <= 0) return Float32Array.from(src);
  const win = r * 2 + 1;
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + Math.max(0, Math.min(W - 1, k))];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = sum / win;
      const add = Math.min(W - 1, x + r + 1), sub = Math.max(0, x - r);
      sum += src[row + add] - src[row + sub];
    }
  }
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.max(0, Math.min(H - 1, k)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = sum / win;
      const add = Math.min(H - 1, y + r + 1), sub = Math.max(0, y - r);
      sum += tmp[add * W + x] - tmp[sub * W + x];
    }
  }
  return out;
}

/**
 * Build the neutral dense canyon/massing proxy from an RGB tile buffer.
 * Input raw must be RGB (3 bytes/px) at width*height; analysis is the result
 * of analyzeIso3dBaseTileRgb at the same size (computed when omitted).
 */
export function buildIso3dCanyonProxyRgb({ raw, width, height, analysis = null, style = null, options = {} } = {}) {
  const O = { ...ISO3D_CANYON_PROXY_DEFAULTS, ...options };
  const W = Math.max(1, Math.round(Number(width) || 0));
  const H = Math.max(1, Math.round(Number(height) || 0));
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-canyon-proxy: rgb buffer/size mismatch");
  const an = analysis || analyzeIso3dBaseTileRgb(raw, W, H, ISO3D_TILE_PROXY_DEFAULTS);
  assertIso3dProxyShapes({ raw, rawLength: raw.length, width: W, height: H, masks: an, label: "iso3d-canyon-proxy" });
  const water = an.water, green = an.green, dark = an.dark, cream = an.cream;

  // 1) Luminance + smoothed/AO fields.
  const L = new Float32Array(N);
  for (let p = 0; p < N; p++) {
    const i = p * 3;
    L[p] = 0.299 * raw[i] + 0.587 * raw[i + 1] + 0.114 * raw[i + 2];
  }
  const smooth = boxBlurSeparable(L, W, H, O.smoothRadius);
  const edgeBlur = boxBlurSeparable(L, W, H, O.edgeBlurRadius);
  const grad = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      const gx = edgeBlur[p + 1] - edgeBlur[p - 1];
      const gy = edgeBlur[p + W] - edgeBlur[p - W];
      grad[p] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  const gradLand = [];
  for (let p = 0; p < N; p++) if (!water[p] && grad[p] > 0) gradLand.push(grad[p]);
  let gThr = O.edgeMinGradient || 0;
  if (gradLand.length) {
    gradLand.sort((a, b) => a - b);
    const q = Math.max(0, Math.min(1, Number(O.edgePercentile) || 0));
    gThr = Math.max(gThr, gradLand[Math.min(gradLand.length - 1, Math.floor(gradLand.length * q))]);
  }

  // 2) Street/shadow trough mask: dark, low local variance, away from roofs.
  const L2 = new Float32Array(N);
  for (let p = 0; p < N; p++) L2[p] = L[p] * L[p];
  const m1 = boxBlurSeparable(L, W, H, 2);
  const m2 = boxBlurSeparable(L2, W, H, 2);
  const cr = Math.max(0, Math.round(O.nearCreamRadius));
  const nearCream = new Uint8Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!cream[y * W + x]) continue;
      const y0 = Math.max(0, y - cr), y1 = Math.min(H - 1, y + cr);
      const x0 = Math.max(0, x - cr), x1 = Math.min(W - 1, x + cr);
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) nearCream[yy * W + xx] = 1;
    }
  }
  const street = new Uint8Array(N);
  let streetPixels = 0;
  for (let p = 0; p < N; p++) {
    if (water[p] || green[p] || cream[p] || nearCream[p]) continue;
    const variance = Math.max(0, m2[p] - m1[p] * m1[p]);
    if (dark[p] && variance < O.streetVarianceMax) { street[p] = 1; streetPixels++; }
  }

  // 3) Shoreline band (water / land interface within shorelineWidth px).
  const sw = Math.max(1, Math.round(O.shorelineWidth));
  const shoreline = new Uint8Array(N);
  let shorelinePixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const w = water[p] ? 1 : 0;
      let edge = false;
      if (x - sw >= 0 && (water[p - sw] ? 1 : 0) !== w) edge = true;
      else if (x + sw < W && (water[p + sw] ? 1 : 0) !== w) edge = true;
      else if (y - sw >= 0 && (water[p - sw * W] ? 1 : 0) !== w) edge = true;
      else if (y + sw < H && (water[p + sw * W] ? 1 : 0) !== w) edge = true;
      else if (x - sw >= 0 && y - sw >= 0 && (water[p - sw * W - sw] ? 1 : 0) !== w) edge = true;
      else if (x + sw < W && y - sw >= 0 && (water[p - sw * W + sw] ? 1 : 0) !== w) edge = true;
      else if (x - sw >= 0 && y + sw < H && (water[p + sw * W - sw] ? 1 : 0) !== w) edge = true;
      else if (x + sw < W && y + sw < H && (water[p + sw * W + sw] ? 1 : 0) !== w) edge = true;
      if (edge) { shoreline[p] = 1; shorelinePixels++; }
    }
  }

  // 4) Neutral banded massing plate (no palette tint: R=G=B).
  const out = Buffer.alloc(N * 3);
  const levels = Math.max(2, Math.round(O.levels));
  const lo = Number(O.toneLow), hi = Math.max(lo + 1, Number(O.toneHigh));
  let waterPixels = 0;
  for (let p = 0; p < N; p++) {
    const i = p * 3;
    let v;
    if (water[p]) { v = O.waterTone; waterPixels++; }
    else if (an.nodata && an.nodata[p]) {
      // v26 dark satellite/canopy quadrant (invalid mask input): keep canopy
      // texture as a green-lock base instead of banding it to charcoal. The
      // semantic lock below maps this luma ramp into the locked green hue.
      v = Math.max(46, Math.min(206, L[p] * 2.0 + 24));
    } else if (green[p]) {
      v = Math.max(O.greenMinTone, Math.min(O.greenMaxTone, O.greenMinTone + (smooth[p] - 100) * 0.25));
    } else {
      const q = Math.max(0, Math.min(1, (smooth[p] - lo) / (hi - lo)));
      const band = Math.round(q * (levels - 1)) / (levels - 1);
      v = lo + band * (hi - lo);
      if (cream[p]) v = Math.max(v, O.creamMinTone);
    }
    v = clampByte(v);
    out[i] = v; out[i + 1] = v; out[i + 2] = v;
  }

  // 5) Selective ink silhouette edges (mass edges only, from smoothed gradient).
  let edgePixels = 0, inkPixels = 0;
  const ink = O.edgeInk;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      // AO/ink shading is restricted to built/road ground: leave VEG_MASK and
      // WATER_MASK untouched until the semantic hue lock below.
      if (water[p] || green[p]) continue;
      const g = grad[p];
      if (g <= gThr) continue;
      edgePixels++;
      const a = Math.min(O.inkAlphaMax, O.inkAlphaMin + ((g - gThr) / (g + gThr + 1)) * 0.8);
      const i = p * 3;
      const before = out[i];
      for (let c = 0; c < 3; c++) out[i + c] = clampByte(out[i + c] * (1 - a) + ink * a);
      if (out[i] !== before) inkPixels++;
    }
  }

  // 6) Crisp shoreline ink + subtle trough darkening.
  const shRgb = O.shorelineRgb, shA = Math.max(0, Math.min(1, Number(O.shorelineAlpha) || 0));
  const trough = Math.max(0, Math.min(1, Number(O.troughDarken)));
  for (let p = 0; p < N; p++) {
    const i = p * 3;
    if (street[p]) for (let c = 0; c < 3; c++) out[i + c] = clampByte(out[i + c] * trough);
    // Seawall ink stays on the LAND side so the water plane keeps its blue hue.
    if (shoreline[p] && !water[p]) for (let c = 0; c < 3; c++) out[i + c] = clampByte(out[i + c] * (1 - shA) + shRgb[c] * shA);
  }

  // v25 semantic lock: VEG_MASK / WATER_MASK take the style hue (value/sat
  // modulated); BUILT_MASK (cream roofs) keeps neutral roof tones.
  const building = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (cream[p]) building[p] = 1;
  const locked = applyIso3dSemanticColorRgb({
    data: out,
    width: W,
    height: H,
    masks: { water, green, building },
    style,
    options: { preserveWaterLuma: false, preserveGreenLuma: true },
  });
  const data = locked.data;

  // v25 footprint boxes drawn LAST on top of ground / VEG_MASK / WATER_MASK
  // with a >= 1-2 px ink stroke (scaled for analysis -> output downscale) so
  // tiny coastal or dual-tile footprints are never wiped out by background
  // fills or downscaling.
  const outlineBoxes = Array.isArray(an.roofBoxes) && an.roofBoxes.length ? an.roofBoxes : (Array.isArray(an.boxes) ? an.boxes : []);
  const outlineScale = Math.max(0.5, W / 1024);
  const downscale = Math.max(1, Number(options.outputDownscale) || 1);
  const boxStroke = Math.max(2, Math.round(2 * outlineScale * downscale));
  const boxInk = [28, 32, 36];
  let boxesDrawn = 0, footprintBoxInkPixels = 0;
  const boxLimit = Math.min(outlineBoxes.length, 2500);
  for (let bi = 0; bi < boxLimit; bi++) {
    const box = outlineBoxes[bi];
    const bx0 = Math.max(0, Math.floor(box.x));
    const by0 = Math.max(0, Math.floor(box.y));
    const bx1 = Math.min(W, Math.ceil(box.x + box.w));
    const by1 = Math.min(H, Math.ceil(box.y + box.h));
    if (bx1 - bx0 < 2 || by1 - by0 < 2) continue;
    let inkThis = 0;
    for (let y = by0; y < by1; y++) {
      for (let x = bx0; x < bx1; x++) {
        const onEdge = x < bx0 + boxStroke || x >= bx1 - boxStroke || y < by0 + boxStroke || y >= by1 - boxStroke;
        if (!onEdge) continue;
        const i = (y * W + x) * 3;
        data[i] = boxInk[0]; data[i + 1] = boxInk[1]; data[i + 2] = boxInk[2];
        building[y * W + x] = 1;
        inkThis++;
      }
    }
    if (inkThis > 0) { boxesDrawn++; footprintBoxInkPixels += inkThis; }
  }

  return {
    data,
    width: W,
    height: H,
    masks: { ...locked.masks, water, green, cream, dark, building, shoreline, street, width: W, height: H },
    stats: {
      ...locked.stats,
      deterministic: true,
      mandatory: true,
      proxyMode: "canyon_massing",
      style: locked.stats.semanticColorStyle,
      geometryStyleNeutral: true,
      styleNeutral: true,
      paletteSource: "neutral",
      width: W,
      height: H,
      levels,
      toneLow: lo,
      toneHigh: hi,
      edgeThreshold: +gThr.toFixed(2),
      edgePixels: edgePixels,
      inkPixels: inkPixels + footprintBoxInkPixels,
      shorelinePixels,
      streetPixels,
      waterPixels: locked.stats.semanticWaterPixels,
      greenPixels: locked.stats.semanticGreenPixels,
      footprintBoxes: an.boxes ? an.boxes.length : 0,
      roofBoxes: outlineBoxes.length,
      buildingsDrawn: boxesDrawn,
      footprintOutlinePx: boxStroke,
      footprintBoxInkPixels,
      nodataPixels: an.stats ? an.stats.nodataPixels || 0 : 0,
      towerFlags: an.stats ? an.stats.towerFlags : 0,
    },
  };
}

/** Async convenience: analyze + build the canyon proxy PNG from a tile buffer. */
export async function renderIso3dCanyonProxy({ tileBuf, size = 1024, style = null, options = {} } = {}) {
  if (!tileBuf) throw new Error("iso3d-canyon-proxy: tileBuf required");
  const S = Math.max(64, Math.round(Number(size) || 1024));
  const raw = await sharp(tileBuf)
    .resize(S, S, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .removeAlpha().toColourspace("srgb").raw().toBuffer();
  const analysis = analyzeIso3dBaseTileRgb(raw, S, S, ISO3D_TILE_PROXY_DEFAULTS);
  const built = buildIso3dCanyonProxyRgb({ raw, width: S, height: S, analysis, style, options });
  const buf = await sharp(built.data, { raw: { width: S, height: S, channels: 3 } }).png().toBuffer();
  return { buf, data: built.data, width: S, height: S, stats: built.stats, masks: built.masks, analysis };
}

/**
 * Post-pass street/shoreline lock for dense tiles: re-composite the dark
 * canyon trough mask and crisp shoreline mask over a stylized render at low
 * opacity. Operates on RGB renderRgb { data, width, height } with binary masks
 * from buildIso3dCanyonProxyRgb; never draws per-building outlines.
 */
export function lockIso3dDenseStructureRgb({ renderRgb, width, height, masks, options = {} } = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-dense-street-lock: renderRgb required");
  if (!masks) throw new Error("iso3d-dense-street-lock: masks required");
  const O = { ...ISO3D_DENSE_STREET_LOCK_DEFAULTS, ...options };
  const W = Math.round(Number(width) || renderRgb.width || 0);
  const H = Math.round(Number(height) || renderRgb.height || 0);
  if (!W || !H) throw new Error("iso3d-dense-street-lock: width/height required");
  const mw = Math.round(Number(masks.width) || W), mh = Math.round(Number(masks.height) || H);
  const src = renderRgb.data;
  const out = Uint8Array.from(src);
  const streetA = Math.max(0, Math.min(1, Number(O.streetOpacity) || 0));
  const shoreA = Math.max(0, Math.min(1, Number(O.shorelineOpacity) || 0));
  const street = masks.street || null, shoreline = masks.shoreline || null;
  const at = (mask, x, y) => {
    if (!mask) return false;
    const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
    const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
    return mask[my * mw + mx] > 0;
  };
  let streetPixels = 0, shorelinePixels = 0, changedPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inStreet = at(street, x, y);
      const inShore = at(shoreline, x, y);
      if (!inStreet && !inShore) continue;
      const p = y * W + x, i = p * 3;
      let r = src[i], g = src[i + 1], b = src[i + 2];
      if (inStreet) {
        streetPixels++;
        r = r * (1 - streetA) + O.streetRgb[0] * streetA;
        g = g * (1 - streetA) + O.streetRgb[1] * streetA;
        b = b * (1 - streetA) + O.streetRgb[2] * streetA;
      }
      if (inShore) {
        shorelinePixels++;
        r = r * (1 - shoreA) + O.shorelineRgb[0] * shoreA;
        g = g * (1 - shoreA) + O.shorelineRgb[1] * shoreA;
        b = b * (1 - shoreA) + O.shorelineRgb[2] * shoreA;
      }
      out[i] = clampByte(r); out[i + 1] = clampByte(g); out[i + 2] = clampByte(b);
      if (out[i] !== src[i] || out[i + 1] !== src[i + 1] || out[i + 2] !== src[i + 2]) changedPixels++;
    }
  }
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: W,
    height: H,
    applied: changedPixels > 0,
    stats: {
      proxyMode: "dense_structure_lock",
      streetPixels,
      shorelinePixels,
      changedPixels,
      streetOpacity: streetA,
      shorelineOpacity: shoreA,
      streetRgb: [...O.streetRgb],
      shorelineRgb: [...O.shorelineRgb],
    },
  };
}
