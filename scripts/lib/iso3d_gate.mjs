// scripts/lib/iso3d_gate.mjs
//
// Stage 1 3D (2.5D axonometric) gate: judges a styled 2.5D axonometric tile
// against its source tile and class masks. It replaces the flat 2D gate and is
// calibrated for the 2.5D conventions: short extruded side facades and cast
// shadows extend built structure roughly one block ring beyond the footprint
// (builtMaskTolerance 2), the inland water cap is the shared 3D cap
// (INLAND_MAX_GEN_WATER = 0.05), and a built tile whose structure collapses
// below minBuiltRetentionFrac is rejected as flattened (S3-built-dropped).
//
// Reused contracts:
//  - water_composite.mjs: evaluateCompositeGuard + WATER_COMPOSITE_MASK_DELTA;
//  - render_gates.mjs GATE_LIMITS (forest built cap);
//  - cover_classify.mjs coverBlocks / classifyRenderCover / RENDER_FOREST_CV_MIN;
//  - post_render.mjs pixelIsStylizedWater / pixelIsForest for pixel classes.
//
// The gate REJECTS, it never repairs: a failing tile is reported for retry or
// withheld, matching render_gates.mjs ("Rejection, never repair").

import sharp from "sharp";
import {
  evaluateCompositeGuard,
  WATER_COMPOSITE_MASK_DELTA,
} from "./water_composite.mjs";
import { GATE_LIMITS } from "./render_gates.mjs";
import {
  COASTAL_PROMPT_MIN_WATER,
  FOREST_MIN_COVER,
  FOREST_MAX_SOURCE_BUILT,
  INLAND_MAX_GEN_WATER,
} from "./preflight.mjs";
import { PURE_WATER_MAX_GEN_BUILT } from "./water_policy_gate.mjs";
import { pixelIsStylizedWater, pixelIsForest } from "./post_render.mjs";
import {
  COVER_GRID,
  COVER_FLOATS,
  KIND_WATER,
  RENDER_FOREST_CV_MIN,
  classifyRenderCover,
  coverBlocks,
} from "./cover_classify.mjs";
import { ISO3D_STYLES } from "./iso3d_prompts.mjs";

export const ISO3D_GATE_LIMITS = Object.freeze({
  // Hallucinated water on a dry cell: the shared 3D inland cap (0.05). The 2D
  // gate used 0.03 because a flat mask stays pixel-aligned; 2.5D side facades
  // and shadows add teal-toned edges that read as water specks, so the 3D cap
  // applies.
  maxHallucinatedWaterFrac: INLAND_MAX_GEN_WATER,
  // Rendered water may differ from a verified water claim by the same delta
  // compositeVerifiedOpenSea enforces.
  waterAgreementDelta: WATER_COMPOSITE_MASK_DELTA,
  // Built structure on a tile with no building footprints: same cap the render
  // gate applies to structures on pure open water.
  maxBuiltOnEmptyLandFrac: PURE_WATER_MAX_GEN_BUILT,
  // Tiles with buildings may restyle / redraw within this margin over source.
  // 2.5D extrusion adds textured side facades and cast shadows around the
  // built footprint, so the margin is wider than the flat 2D 0.15.
  maxBuiltMargin: 0.25,
  // Relative built-growth cap: a sparse tile may grow rendered structure only
  // to 2x its source built share or source + 0.10, whichever is larger, and
  // the absolute margin above still caps the result. On a low-built tile
  // (rainforest z15/29155_12953: source built 0.137) the 0.25 absolute margin
  // passed an invented terracotta compound at 0.340; the relative cap limits
  // it to 0.273. Dense tiles (source built >= 0.25) stay on the absolute
  // margin because 2x exceeds source + 0.25.
  maxBuiltGrowthRatio: 2.0,
  maxBuiltGrowthBase: 0.10,
  // A built tile whose rendered structure collapses below this share of the
  // source structure has been flattened to a 2D plate; reject it.
  minBuiltRetentionFrac: 0.5,
  // Forest tiles use the existing 3D forest built cap.
  forestMaxBuiltFrac: GATE_LIMITS.forestMaxGenBuilt,
  // Below this source building fraction the tile counts as having no buildings.
  builtEmptyMaxSourceFrac: 0.02,
  // Positional masks are dilated before the outside-mask counts. Water keeps
  // the one-block restyle tolerance; built gets three blocks (footprint plus
  // side facade and cast shadow). On the 50-call iso3d batch the 2-block ring
  // left dense tiles 8-12 blocks over the 0.03 cap (0.031-0.047) while real
  // over-build read 0.047-0.48; 3 blocks clears the near-threshold ring and
  // keeps every real over-build (0.051-0.16 at radius 3) rejected.
  waterMaskTolerance: 1,
  builtMaskTolerance: 3,
  // One-block halo rule (S3-built-halo): structure blocks outside the source
  // built mask dilated by builtHaloTolerance (1 block: side facade / cast
  // shadow) may not exceed max(builtHaloBaseFrac, builtHaloRatio * srcBuilt).
  // On sparse tile z15/7325_14549 (8 source blocks, srcBuilt 0.031) the
  // radius-3 positional ring hid an invented terracotta compound parked 1-3
  // blocks from the village (10-11 blocks outside the 1-block ring). Dense
  // tiles keep headroom because the allowance scales with srcBuilt (worst
  // passing halo ratio across the 3-set and 2 bench runs was 0.37).
  builtHaloTolerance: 1,
  builtHaloBaseFrac: 0.03,
  builtHaloRatio: 0.75,
  // A block with this water share counts as a clear water block for the
  // positional water check, and the share of clear water blocks allowed
  // outside the source footprint (S3-water-outside-mask).
  waterBodyBlockShare: 0.5,
  maxHallucinatedWaterBlocksFrac: 0.03,
});

/**
 * Grow a block mask by `radius` blocks (square structuring element). Used to
 * give the positional checks a one-block restyle tolerance.
 */
export function dilateBlockMask(mask, grid, radius = 1) {
  if (!mask || !mask.data || radius <= 0) return mask;
  const G = mask.grid || grid;
  const out = new Uint8Array(G * G);
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      if (!mask.data[y * G + x]) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < G && xx >= 0 && xx < G) out[yy * G + xx] = 255;
        }
      }
    }
  }
  return { grid: G, data: out };
}

/**
 * Allowed rendered structure share for a tile with `srcBuilt` source fabric.
 * Combines the absolute margin (source + maxBuiltMargin) with the relative
 * growth cap (max(ratio * source, source + base)); the tighter one wins.
 */
export function builtGrowthLimitFor(srcBuilt, limits = {}) {
  const L = { ...ISO3D_GATE_LIMITS, ...limits };
  const s = Math.max(0, Number(srcBuilt) || 0);
  return Math.min(s + L.maxBuiltMargin, Math.max(s * L.maxBuiltGrowthRatio, s + L.maxBuiltGrowthBase));
}

/**
 * Allowed rendered structure share outside the one-block halo around the
 * source built mask: max(builtHaloBaseFrac, builtHaloRatio * srcBuilt).
 * Sparse tiles get the flat 0.03 floor; dense tiles scale with their built
 * fabric so facade/shadow bleed across many footprints is tolerated.
 */
export function builtHaloLimitFor(srcBuilt, limits = {}) {
  const L = { ...ISO3D_GATE_LIMITS, ...limits };
  const s = Math.max(0, Number(srcBuilt) || 0);
  return Math.max(L.builtHaloBaseFrac, s * L.builtHaloRatio);
}

function rgbToHsl(r, g, b) {
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: mx ? d / mx : 0, v: mx / 255, l };
}

/**
 * 2.5D-map stylized water, shared classifier: pixelIsStylizedWater OR the
 * wider hue band calibrated on the five style palettes. This is the classifier
 * of the NATURAL source tile (it defines source waterTruth and the block
 * masks). Styled renders are measured with their own palette envelope below.
 */
export function pixelIsIso3dWater(r, g, b) {
  if (pixelIsStylizedWater(r, g, b)) return true;
  const { h, s, v, l } = rgbToHsl(r, g, b);
  // Dark outline inks are teal-ish too (ghibli/sinosphere #1e313d l=48.7,
  // cyberpunk #18212b l=32.7) and must not read as water; stylized water in
  // the tested palettes sits at l >= 60 (mint 215, cyan 155, steel-teal 76).
  if (l <= 60 || l >= 250) return false;
  // hue 140-208 excludes dark navy cyberpunk ground (hue 213-222); b >= r + 10
  // keeps green vegetation (blue << green) out; g - b <= 55 keeps yellow-green
  // grass out while admitting mint/turquoise water.
  return h >= 140 && h <= 208 && s >= 0.15 && v >= 0.15 && b >= r + 10 && (g - b) <= 55;
}

// Palette-aware water envelopes, one per style. Originally calibrated on the
// 15-tile flat2d batch and re-measured on the 50-call iso3d batch (5 styles x
// 10 tiles) by splitting render pixels inside the source water mask from
// palette noise outside it:
//   studioghibli  water #5fc4b0 (h168 s0.52 l164): hue 150-185 and sat >= 0.30
//                 separate it from the slate-teal roofs #739a94 (h171 s0.25
//                 l142) and #405858, and from pale mint-green open fields the
//                 model used to paint when the water tone was pale mint.
//   sinosphere    the model paints the bay steel-blue (128,160,176 h200 s0.27
//                 l152), so hue extends to 205 with luma >= 130, which still
//                 rejects blue-grey roofs #43535c (l79) / #54666f (l98).
//   isometric     water #6ba5a5 (h179 s0.36 l148) / #6f9e9b (h176 l144);
//                 blue-grey roofs #829ba2 (h193) / #6f858c (h194) / #819098
//   rainforest    water #66b09b (h163 s0.42 l152) / #89cbc3 (h172 s0.32 l185);
//                 foliage #608d71 (h143 l124)
//   cyberpunk     water #1c9aa6 (h185 s0.83 l118) renders teal around
//                 (96,160,160 h180 s0.40 l141); hue 172-194, sat >= 0.28 and
//                 luma >= 85 separate it from navy / blue-grey roofs
//                 (#154158 h201 l54, #29526f h205 l76) and dark teal shadows
//                 (48,64,64 l59). On the 50-call v2 renders dry tiles read
//                 0.000-0.013 water and the 56%-water tile reads 0.523.
export const ISO3D_WATER_ENVELOPES = Object.freeze({
  studioghibli: Object.freeze({ hue: [150, 185], sat: [0.30, 0.75], luma: [135, 240] }),
  sinosphere: Object.freeze({ hue: [140, 205], sat: [0.15, 1], luma: [130, 205] }),
  isometric: Object.freeze({ hue: [158, 192], sat: [0.18, 1], luma: [110, 218] }),
  rainforest: Object.freeze({ hue: [148, 188], sat: [0.20, 1], luma: [105, 228] }),
  cyberpunk: Object.freeze({ hue: [172, 194], sat: [0.28, 1], luma: [85, 170] }),
});

/**
 * Palette-aware water test for a styled render. Unknown styles fall back to
 * the shared classifier (ISO3D_WATER_ENVELOPES has an entry for every iso3d
 * style; the S3-water-palette-ambiguous warning remains for a future null).
 */
export function pixelIsStyleWater(style, r, g, b) {
  const env = style && ISO3D_WATER_ENVELOPES[style];
  if (!env) return pixelIsIso3dWater(r, g, b);
  const { h, s, l } = rgbToHsl(r, g, b);
  if (h < env.hue[0] || h > env.hue[1]) return false;
  if (s < env.sat[0] || s > env.sat[1]) return false;
  if (l < env.luma[0] || l > env.luma[1]) return false;
  if (env.minBlueOverRed !== undefined && b < r + env.minBlueOverRed) return false;
  if (env.minGreenOverRed !== undefined && g < r + env.minGreenOverRed) return false;
  return true;
}

/** Decode an image buffer to a square raw RGB buffer { data, width, height }. */
export async function loadIso3dRgb(buf, size = 256) {
  const { data, info } = await sharp(buf)
    .resize(size, size, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`iso3d: expected 3 channels, got ${info.channels}`);
  return { data, width: info.width, height: info.height };
}

function maskMean(mask) {
  if (!mask || !mask.data || !mask.data.length) return null;
  let s = 0;
  for (let i = 0; i < mask.data.length; i++) s += mask.data[i];
  return s / (mask.data.length * 255);
}

/**
 * Measure a 2.5D RGB tile ({ data, width, height }, 3 channels).
 * Optional block masks are byte maps { grid, data } with one 0..255 share per
 * block (same convention as downsampleWaterMask in cover_classify.mjs).
 */
export function analyzeIso3dRgb(rgb, {
  waterMask = null,
  builtMask = null,
  grid = null,
  style = null,
  waterBodyBlockShare = ISO3D_GATE_LIMITS.waterBodyBlockShare,
} = {}) {
  const { data, width, height } = rgb;
  const G = grid || builtMask?.grid || waterMask?.grid || COVER_GRID;
  const totalPx = width * height;
  const waterByBlock = new Uint32Array(G * G);
  const pxByBlock = new Uint32Array(G * G);
  // A styled render is measured with its own palette envelope; the natural
  // source tile (style = null) keeps the shared classifier.
  const isWater = style ? (r, g, b) => pixelIsStyleWater(style, r, g, b) : pixelIsIso3dWater;
  let waterPx = 0, forestPx = 0;
  for (let y = 0; y < height; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / height));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const bx = Math.min(G - 1, Math.floor((x * G) / width));
      const bi = by * G + bx;
      pxByBlock[bi]++;
      if (isWater(r, g, b)) {
        waterPx++;
        waterByBlock[bi]++;
      } else if (pixelIsForest(r, g, b)) {
        forestPx++;
      }
    }
  }

  const blocks = coverBlocks(rgb, { grid: G });
  const kinds = classifyRenderCover(blocks);
  const structureFlags = new Uint8Array(G * G);
  let structureBlocks = 0;
  for (let i = 0; i < G * G; i++) {
    const o = i * COVER_FLOATS;
    const mr = blocks.data[o], mg = blocks.data[o + 1], mb = blocks.data[o + 2];
    const cv = blocks.data[o + 4];
    // A textured water pattern still reads as water pixel-by-pixel, so a block
    // whose pixels are mostly flat water is never a structure block. Without
    // this, a pure-water flat source tile measured structureFrac 0.73.
    const waterShare = pxByBlock[i] ? waterByBlock[i] / pxByBlock[i] : 0;
    const blockWater = kinds[i] === KIND_WATER || waterShare >= 0.30;
    // Green must dominate blue clearly: a cyberpunk roof block of blue-grey
    // buildings over moss-green ground averages mg-mb of 10-20 and was being
    // discarded as canopy (16310_10919: 160 textured blocks, 71 counted).
    const blockGreen = !blockWater && mg >= mr + 5 && mg >= mb + 12;
    if (!blockWater && !blockGreen && cv >= RENDER_FOREST_CV_MIN) {
      structureFlags[i] = 1;
      structureBlocks++;
    }
  }

  let hallucinatedWaterFrac = null;
  let hallucinatedWaterBlocksFrac = null;
  if (waterMask && waterMask.data && waterMask.grid === G) {
    let outside = 0;
    let outsideBlocks = 0;
    for (let i = 0; i < G * G; i++) {
      if (waterMask.data[i] !== 0) continue;
      outside += waterByBlock[i];
      if (pxByBlock[i] && waterByBlock[i] / pxByBlock[i] >= waterBodyBlockShare) outsideBlocks++;
    }
    hallucinatedWaterFrac = outside / totalPx;
    hallucinatedWaterBlocksFrac = outsideBlocks / (G * G);
  }
  let hallucinatedBuiltFrac = null;
  if (builtMask && builtMask.data && builtMask.grid === G) {
    let outside = 0;
    for (let i = 0; i < G * G; i++) if (builtMask.data[i] === 0 && structureFlags[i]) outside++;
    hallucinatedBuiltFrac = outside / (G * G);
  }

  return {
    blockGrid: G,
    waterFrac: waterPx / totalPx,
    forestFrac: forestPx / totalPx,
    structureFrac: structureBlocks / (G * G),
    hallucinatedWaterFrac,
    hallucinatedWaterBlocksFrac,
    hallucinatedBuiltFrac,
    maskWaterFrac: maskMean(waterMask),
    maskBuiltFrac: maskMean(builtMask),
  };
}

/**
 * Evaluate the Stage 1 3D (2.5D axonometric) gate.
 *
 * renderRgb            styled 2.5D axonometric tile, raw RGB { data, width, height }
 * sourceRgb            optional source tile (fallback for class fractions)
 * sourceWaterFrac      verified water fraction of the source cell (0..1)
 * sourceWaterVerified  true when sourceWaterFrac comes from the verified mask
 * sourceBuiltFrac      building footprint share of the source cell (0..1)
 * waterMask / builtMask  optional block byte maps { grid, data } (0..255); the
 *                        render comparison dilates them by the limit tolerance
 * style                style key: selects the palette water envelope for the
 *                      render (SOURCE is always measured with the shared one)
 * forestFrac           optional source forest share (else measured from sourceRgb/render)
 * limits               overrides for ISO3D_GATE_LIMITS
 */
export function evaluateIso3dGate({
  renderRgb,
  sourceRgb = null,
  sourceWaterFrac = null,
  sourceWaterVerified = false,
  sourceBuiltFrac = null,
  waterMask = null,
  builtMask = null,
  forestFrac = null,
  style = null,
  grid = null,
  limits = {},
} = {}) {
  const L = { ...ISO3D_GATE_LIMITS, ...limits };
  const failures = [];
  const warnings = [];
  if (!renderRgb || !renderRgb.data) {
    return { ok: false, style, failures: ["S3-missing-render-rgb"], warnings, metrics: null, guard: null };
  }
  const G = grid || builtMask?.grid || waterMask?.grid || COVER_GRID;
  if (style && style in ISO3D_WATER_ENVELOPES && !ISO3D_WATER_ENVELOPES[style]) {
    warnings.push(`S3-water-palette-ambiguous:${style}`);
  }
  const renderWaterMask = waterMask && waterMask.data
    ? dilateBlockMask(waterMask, G, L.waterMaskTolerance)
    : waterMask;
  const renderBuiltMask = builtMask && builtMask.data
    ? dilateBlockMask(builtMask, G, L.builtMaskTolerance)
    : builtMask;
  const render = analyzeIso3dRgb(renderRgb, {
    waterMask: renderWaterMask,
    builtMask: renderBuiltMask,
    grid: G,
    style,
    waterBodyBlockShare: L.waterBodyBlockShare,
  });
  // One-block halo count: rendered structure outside the source built mask
  // dilated by builtHaloTolerance. Enforced as S3-built-halo below.
  let hallucinatedBuiltFracHalo = null;
  if (builtMask && builtMask.data) {
    hallucinatedBuiltFracHalo = analyzeIso3dRgb(renderRgb, {
      waterMask: renderWaterMask,
      builtMask: dilateBlockMask(builtMask, G, L.builtHaloTolerance),
      grid: G,
      style,
      waterBodyBlockShare: L.waterBodyBlockShare,
    }).hallucinatedBuiltFrac;
  }
  const source = sourceRgb ? analyzeIso3dRgb(sourceRgb, { grid: G }) : null;

  let srcWater = sourceWaterFrac;
  if (srcWater === null || srcWater === undefined) srcWater = render.maskWaterFrac;
  if (srcWater === null || srcWater === undefined) srcWater = source ? source.waterFrac : null;
  if (srcWater === null) {
    srcWater = 0;
    warnings.push("S3-source-water-missing-assumed-dry");
  }
  srcWater = Math.max(0, Number(srcWater) || 0);

  let srcBuilt = sourceBuiltFrac;
  if (srcBuilt === null || srcBuilt === undefined) srcBuilt = render.maskBuiltFrac;
  if (srcBuilt !== null && srcBuilt !== undefined) srcBuilt = Math.max(0, Number(srcBuilt) || 0);
  const builtGrowthLimit = srcBuilt === null || srcBuilt === undefined ? null : builtGrowthLimitFor(srcBuilt, L);
  const builtHaloLimit = srcBuilt === null || srcBuilt === undefined ? null : builtHaloLimitFor(srcBuilt, L);
  const forestCover = forestFrac !== null && forestFrac !== undefined
    ? Math.max(0, Number(forestFrac) || 0)
    : (source ? source.forestFrac : render.forestFrac);

  // ---- water ----
  let guard = null;
  const hasSourceWater = srcWater >= COASTAL_PROMPT_MIN_WATER;
  if (hasSourceWater) {
    if (sourceWaterVerified) {
      guard = evaluateCompositeGuard({
        maskWaterFraction: render.waterFrac,
        verifiedWaterFraction: srcWater,
        verified: true,
        limit: L.waterAgreementDelta,
      });
      if (!guard.apply) {
        if (render.waterFrac > srcWater) failures.push(`S3-hallucinated-water:${render.waterFrac.toFixed(3)}>${srcWater.toFixed(3)}`);
        else failures.push(`S3-dropped-water:${render.waterFrac.toFixed(3)}<${srcWater.toFixed(3)}`);
        failures.push(`S3-water-mask-mismatch:${guard.status}:delta=${guard.delta.toFixed(3)}`);
      }
    } else {
      const delta = render.waterFrac - srcWater;
      if (Math.abs(delta) > L.waterAgreementDelta) {
        failures.push(delta > 0
          ? `S3-hallucinated-water:${render.waterFrac.toFixed(3)}>${srcWater.toFixed(3)}`
          : `S3-dropped-water:${render.waterFrac.toFixed(3)}<${srcWater.toFixed(3)}`);
      }
    }
    // Positional water check on whole blocks: a restyle leaves scattered pale
    // edge pixels on roofs and shorelines, but an invented lake is made of
    // clear water blocks outside the (dilated) source footprint.
    if (render.hallucinatedWaterBlocksFrac !== null && render.hallucinatedWaterBlocksFrac > L.maxHallucinatedWaterBlocksFrac) {
      failures.push(`S3-water-outside-mask:${render.hallucinatedWaterBlocksFrac.toFixed(3)}>${L.maxHallucinatedWaterBlocksFrac}`);
    }
  } else {
    const water = render.hallucinatedWaterFrac !== null ? render.hallucinatedWaterFrac : render.waterFrac;
    if (water > L.maxHallucinatedWaterFrac) {
      failures.push(`S3-hallucinated-water:${water.toFixed(3)}>${L.maxHallucinatedWaterFrac}`);
    }
  }

  // ---- built ----
  const noBuiltTruth = (srcBuilt === null || srcBuilt === undefined) && !(builtMask && builtMask.data);
  if (noBuiltTruth) {
    if (forestCover >= FOREST_MIN_COVER) {
      if (render.structureFrac > L.forestMaxBuiltFrac) {
        failures.push(`S3-forest-built:${render.structureFrac.toFixed(3)}>${L.forestMaxBuiltFrac}`);
      }
    } else {
      failures.push("S3-built-truth-missing");
    }
  } else if (srcBuilt !== null && srcBuilt !== undefined) {
    // Same eligibility as routeIso3dClass: a tile with forest cover but too
    // much source built fabric is a mixed / urban tile, not FOREST, and must
    // not be judged by the forest built cap (29060_12867: forest 0.612, built
    // 0.316 routes LAND yet was capped at 0.28 -> unwinnable 5/5).
    if (forestCover >= FOREST_MIN_COVER && srcBuilt <= FOREST_MAX_SOURCE_BUILT) {
      if (render.structureFrac > L.forestMaxBuiltFrac) {
        failures.push(`S3-forest-built:${render.structureFrac.toFixed(3)}>${L.forestMaxBuiltFrac}`);
      }
    } else if (srcBuilt < L.builtEmptyMaxSourceFrac) {
      if (render.structureFrac > L.maxBuiltOnEmptyLandFrac) {
        failures.push(`S3-hallucinated-built:${render.structureFrac.toFixed(3)}>${L.maxBuiltOnEmptyLandFrac}`);
      }
    } else if (render.structureFrac > builtGrowthLimit) {
      failures.push(`S3-built-growth:${render.structureFrac.toFixed(3)}>${builtGrowthLimit.toFixed(3)}`);
    } else if (render.structureFrac < srcBuilt * L.minBuiltRetentionFrac) {
      failures.push(`S3-built-dropped:${render.structureFrac.toFixed(3)}<${(srcBuilt * L.minBuiltRetentionFrac).toFixed(3)}`);
    }
  }
  if (render.hallucinatedBuiltFrac !== null && render.hallucinatedBuiltFrac > L.maxBuiltOnEmptyLandFrac) {
    failures.push(`S3-hallucinated-built-pos:${render.hallucinatedBuiltFrac.toFixed(3)}>${L.maxBuiltOnEmptyLandFrac}`);
  }
  // One-block halo check: structures beyond a single facade/shadow block of
  // the source footprint are inventions. The radius-3 check above keeps the
  // dense-tile dilation tolerance; this one catches compounds parked inside
  // that ring on sparse tiles.
  if (hallucinatedBuiltFracHalo !== null && builtHaloLimit !== null
    && hallucinatedBuiltFracHalo > builtHaloLimit) {
    failures.push(`S3-built-halo:${hallucinatedBuiltFracHalo.toFixed(3)}>${builtHaloLimit.toFixed(3)}`);
  }

  // Undilated outside-mask structure share. The positional check tolerates a
  // three-block ring around the source footprint, which on a sparse tile
  // covers almost the whole grid; this raw count is recorded next to the
  // size cap so a hallucination blind spot stays visible in every report.
  let hallucinatedBuiltFracRaw = null;
  if (builtMask && builtMask.data) {
    hallucinatedBuiltFracRaw = analyzeIso3dRgb(renderRgb, {
      waterMask: renderWaterMask,
      builtMask,
      grid: G,
      style,
      waterBodyBlockShare: L.waterBodyBlockShare,
    }).hallucinatedBuiltFrac;
  }

  const uniq = [...new Set(failures)];
  return {
    ok: uniq.length === 0,
    style,
    failures: uniq,
    warnings,
    guard,
    metrics: {
      renderWaterFrac: +render.waterFrac.toFixed(4),
      sourceWaterFrac: +srcWater.toFixed(4),
      waterDelta: +(render.waterFrac - srcWater).toFixed(4),
      hallucinatedWaterFrac: render.hallucinatedWaterFrac === null ? null : +render.hallucinatedWaterFrac.toFixed(4),
      hallucinatedWaterBlocksFrac: render.hallucinatedWaterBlocksFrac === null ? null : +render.hallucinatedWaterBlocksFrac.toFixed(4),
      renderStructureFrac: +render.structureFrac.toFixed(4),
      sourceBuiltFrac: srcBuilt === null || srcBuilt === undefined ? null : +srcBuilt.toFixed(4),
      hallucinatedBuiltFrac: render.hallucinatedBuiltFrac === null ? null : +render.hallucinatedBuiltFrac.toFixed(4),
      hallucinatedBuiltFracRaw: hallucinatedBuiltFracRaw === null ? null : +hallucinatedBuiltFracRaw.toFixed(4),
      hallucinatedBuiltFracHalo: hallucinatedBuiltFracHalo === null ? null : +hallucinatedBuiltFracHalo.toFixed(4),
      builtGrowthLimit: builtGrowthLimit === null ? null : +builtGrowthLimit.toFixed(4),
      builtHaloLimit: builtHaloLimit === null ? null : +builtHaloLimit.toFixed(4),
      forestFrac: +forestCover.toFixed(4),
      blockGrid: G,
    },
  };
}

/**
 * Positional block masks from a 2.5D SOURCE tile, same block rule as
 * analyzeIso3dRgb: a block is water when >= 30% of its pixels are flat water;
 * a block is built when it is textured, not water, not green (structure flag).
 * Shared by the batch runner and the re-score script so both build identical
 * masks straight from the saved source tile.
 */
export function buildIso3dSourceMasks(rgb, G = 16) {
  const { data, width, height } = rgb;
  const waterPx = new Uint32Array(G * G);
  const total = new Uint32Array(G * G);
  for (let y = 0; y < height; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / height));
    for (let x = 0; x < width; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / width));
      const bi = by * G + bx;
      const i = (y * width + x) * 3;
      total[bi]++;
      if (pixelIsIso3dWater(data[i], data[i + 1], data[i + 2])) waterPx[bi]++;
    }
  }
  const waterData = new Uint8Array(G * G);
  const builtData = new Uint8Array(G * G);
  for (let i = 0; i < G * G; i++) {
    if (total[i] && waterPx[i] / total[i] >= 0.30) waterData[i] = 255;
  }
  const blocks = coverBlocks(rgb, { grid: G });
  const kinds = classifyRenderCover(blocks);
  for (let i = 0; i < G * G; i++) {
    const o = i * COVER_FLOATS;
    const mr = blocks.data[o], mg = blocks.data[o + 1], mb = blocks.data[o + 2];
    const cv = blocks.data[o + 4];
    const blockWater = kinds[i] === KIND_WATER;
    const blockGreen = !blockWater && mg >= mr + 5 && mg >= mb + 12;
    if (!blockWater && !blockGreen && cv >= RENDER_FOREST_CV_MIN) builtData[i] = 255;
  }
  return {
    waterMask: { grid: G, data: waterData },
    builtMask: { grid: G, data: builtData },
  };
}

// ---------------------------------------------------------------------------
// Cross-style consistency gate (C1)
// ---------------------------------------------------------------------------
//
// The per-cell gate judges one style against the source tile, so a batch can
// pass every cell while the five styles disagree wildly on how many building
// blocks and tree blocks they drew (50-call paid run: structure spread up to
// 0.54, green spread up to 0.85, structure IoU down to 0.23 between styles on
// the same tile). This gate groups the five styled renders of one tile and
// compares their block signatures using the SAME block classification the
// per-cell gate uses (structure = textured, non-water, non-green block; green =
// green-dominant non-water block; water = KIND_WATER or >=30% water pixels),
// so palette differences do not hide geometry drift:
//   - structure / green / (water on water tiles) block-share spread;
//   - mean pairwise IoU of the structure / green block masks;
//   - max pairwise centroid shift of the structure / green block masks;
//   - every style in the expected set present, all runs on the same seed.
// Defaults are calibrated on the 50-call paid run (all 10 tiles fail the
// limits except the calm dry tiles) and on the deterministic renderer (all
// five styles share identical geometry, so they pass with zero spread).
export const ISO3D_CONSISTENCY_LIMITS = Object.freeze({
  maxStructureSpread: 0.08,
  maxGreenSpread: 0.12,
  maxWaterSpread: 0.10,
  minStructureIoU: 0.5,
  minGreenIoU: 0.5,
  minWaterIoU: 0.5,
  maxCentroidShiftBlocks: 3.0,
});

function maskCentroid(mask, G) {
  let sx = 0, sy = 0, n = 0;
  for (let i = 0; i < G * G; i++) {
    if (!mask[i]) continue;
    sx += i % G;
    sy += Math.floor(i / G);
    n++;
  }
  if (!n) return null;
  return { x: +(sx / n).toFixed(3), y: +(sy / n).toFixed(3), n };
}

function maskIoU(a, b) {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i] ? 1 : 0, bi = b[i] ? 1 : 0;
    if (ai && bi) inter++;
    if (ai || bi) uni++;
  }
  return uni ? inter / uni : 1;
}

function centroidDistance(a, b, G) {
  if (!a && !b) return 0;
  // One style drew nothing where another drew blocks: treat as the grid width
  // so the identity check can never hide an empty-vs-built divergence.
  if (!a || !b) return G;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Per-block signature of one styled render, using the per-cell gate's exact
 * block classification. Returns byte masks over the 16x16 grid plus block
 * counts, shares and centroids.
 */
export function analyzeIso3dBlockSignature(renderRgb, { style = null, grid = 16 } = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d consistency: renderRgb required");
  const { data, width, height } = renderRgb;
  // The batch gate and re-score both measure styled tiles on the 16x16 block
  // grid (GRID = 16), not COVER_GRID = 32; consistency must use the same grid
  // or palette water/green classification shifts at the finer block size.
  const G = grid || 16;
  const pxByBlock = new Uint32Array(G * G);
  const waterByBlock = new Uint32Array(G * G);
  const isWater = style ? (r, g, b) => pixelIsStyleWater(style, r, g, b) : pixelIsIso3dWater;
  for (let y = 0; y < height; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / height));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const bx = Math.min(G - 1, Math.floor((x * G) / width));
      const bi = by * G + bx;
      pxByBlock[bi]++;
      if (isWater(data[i], data[i + 1], data[i + 2])) waterByBlock[bi]++;
    }
  }
  const blocks = coverBlocks(renderRgb, { grid: G });
  const structure = new Uint8Array(G * G);
  const green = new Uint8Array(G * G);
  const water = new Uint8Array(G * G);
  let structureBlocks = 0, greenBlocks = 0, waterBlocks = 0;
  for (let i = 0; i < G * G; i++) {
    const o = i * COVER_FLOATS;
    const mr = blocks.data[o], mg = blocks.data[o + 1], mb = blocks.data[o + 2];
    const cv = blocks.data[o + 4];
    const waterShare = pxByBlock[i] ? waterByBlock[i] / pxByBlock[i] : 0;
    // Water uses the calibrated per-style pixel envelope only: the gate's
    // KIND_WATER floor also tags flat blue-gray dry ground (deterministic
    // cyberpunk ground), which is not water on a dry tile. Style water masks
    // are compared only on water tiles anyway.
    const blockWater = waterShare >= 0.30;
    // Green *canopy* requires texture, so flat green pasture / grass ground
    // (deterministic ghibli and rainforest ground locks) does not count as
    // tree cover; green-coloured textured blocks are canopy, all other
    // textured blocks are structure, mirroring the gate's blockGreen rule.
    const greenColor = !blockWater && mg >= mr + 5 && mg >= mb + 12;
    const textured = cv >= RENDER_FOREST_CV_MIN;
    if (blockWater) {
      water[i] = 1;
      waterBlocks++;
    } else if (textured && greenColor) {
      green[i] = 1;
      greenBlocks++;
    } else if (textured && !greenColor) {
      structure[i] = 1;
      structureBlocks++;
    }
  }
  const total = G * G;
  return {
    grid: G,
    style,
    structure,
    green,
    water,
    structureBlocks,
    greenBlocks,
    waterBlocks,
    structureFrac: structureBlocks / total,
    greenFrac: greenBlocks / total,
    waterFrac: waterBlocks / total,
    structureCentroid: maskCentroid(structure, G),
    greenCentroid: maskCentroid(green, G),
    waterCentroid: maskCentroid(water, G),
  };
}

/**
 * Evaluate cross-style consistency for one tile.
 *
 * renders  array of { style, renderRgb, seed? }; the last entry per style wins
 * styles   expected style keys (default: all five ISO3D_STYLES); any missing
 *          style is a C1-missing-style failure
 * hasWater true when the source tile is a coastal / water class; water checks
 *          only run then because dry tiles produce spurious palette water on
 *          some styles (cyberpunk teal roofs)
 * limits   overrides for ISO3D_CONSISTENCY_LIMITS
 */
export function evaluateIso3dConsistency({
  tile = "",
  renders = [],
  styles = ISO3D_STYLES,
  limits = {},
  hasWater = false,
  grid = 16,
} = {}) {
  const L = { ...ISO3D_CONSISTENCY_LIMITS, ...limits };
  const expected = [...(styles || [])];
  const failures = [];
  const byStyle = new Map();
  const seeds = new Set();
  for (const r of renders || []) {
    if (!r || !r.style || !r.renderRgb || !r.renderRgb.data) continue;
    byStyle.set(r.style, r);
    if (r.seed !== undefined && r.seed !== null) seeds.add(r.seed);
  }
  for (const s of expected) if (!byStyle.has(s)) failures.push(`C1-missing-style:${s}`);
  if (seeds.size > 1) failures.push(`C1-seed-mismatch:${[...seeds].sort((a, b) => a - b).join(",")}`);
  const present = [...byStyle.values()];
  const sigs = present.map((r) => ({ style: r.style, ...analyzeIso3dBlockSignature(r.renderRgb, { style: r.style, grid }) }));
  const base = {
    tile,
    skipped: false,
    failures: [],
    metrics: { styles: sigs.map((s) => s.style) },
  };
  if (expected.length < 2 && sigs.length < 2) {
    return { ...base, ok: failures.length === 0, failures: [...new Set(failures)], skipped: failures.length === 0 };
  }
  if (sigs.length < 2) {
    failures.push("C1-insufficient-styles");
    return { ...base, ok: false, failures: [...new Set(failures)] };
  }
  const G = sigs[0].grid;
  const spreadOf = (f) => Math.max(...sigs.map(f)) - Math.min(...sigs.map(f));
  // Worst-pair (minimum) IoU is the limit metric: one diverged style must not
  // be diluted by the other six identical pairs (mean IoU stayed 0.71 when a
  // single style added 24 structure blocks). The mean is still reported.
  const iouStats = (key) => {
    let sum = 0, n = 0, min = 1;
    for (let i = 0; i < sigs.length; i++) {
      for (let j = i + 1; j < sigs.length; j++) {
        const v = maskIoU(sigs[i][key], sigs[j][key]);
        sum += v;
        if (v < min) min = v;
        n++;
      }
    }
    return n ? { mean: sum / n, min } : { mean: 1, min: 1 };
  };
  const maxShift = (centKey) => {
    let m = 0;
    for (let i = 0; i < sigs.length; i++) {
      for (let j = i + 1; j < sigs.length; j++) {
        m = Math.max(m, centroidDistance(sigs[i][centKey], sigs[j][centKey], G));
      }
    }
    return m;
  };
  const structureSpread = spreadOf((s) => s.structureFrac);
  const greenSpread = spreadOf((s) => s.greenFrac);
  const waterSpread = spreadOf((s) => s.waterFrac);
  const structureIoUStats = iouStats("structure");
  const greenIoUStats = iouStats("green");
  const structureIoU = structureIoUStats.min;
  const greenIoU = greenIoUStats.min;
  const structureCentroidShift = maxShift("structureCentroid");
  const greenCentroidShift = maxShift("greenCentroid");
  const waterIoUStats = hasWater ? iouStats("water") : null;
  const waterIoU = waterIoUStats ? waterIoUStats.min : null;
  const waterCentroidShift = hasWater ? maxShift("waterCentroid") : null;

  if (structureSpread > L.maxStructureSpread) {
    failures.push(`C1-structure-spread:${structureSpread.toFixed(3)}>${L.maxStructureSpread}`);
  }
  if (greenSpread > L.maxGreenSpread) {
    failures.push(`C1-green-spread:${greenSpread.toFixed(3)}>${L.maxGreenSpread}`);
  }
  if (structureIoU < L.minStructureIoU) {
    failures.push(`C1-structure-iou:${structureIoU.toFixed(3)}<${L.minStructureIoU}`);
  }
  if (greenIoU < L.minGreenIoU) {
    failures.push(`C1-green-iou:${greenIoU.toFixed(3)}<${L.minGreenIoU}`);
  }
  if (structureCentroidShift > L.maxCentroidShiftBlocks) {
    failures.push(`C1-structure-centroid:${structureCentroidShift.toFixed(2)}>${L.maxCentroidShiftBlocks}`);
  }
  if (greenCentroidShift > L.maxCentroidShiftBlocks) {
    failures.push(`C1-green-centroid:${greenCentroidShift.toFixed(2)}>${L.maxCentroidShiftBlocks}`);
  }
  if (hasWater) {
    if (waterSpread > L.maxWaterSpread) {
      failures.push(`C1-water-spread:${waterSpread.toFixed(3)}>${L.maxWaterSpread}`);
    }
    if (waterIoU < L.minWaterIoU) {
      failures.push(`C1-water-iou:${waterIoU.toFixed(3)}<${L.minWaterIoU}`);
    }
  }
  const perStyle = {};
  for (const s of sigs) {
    perStyle[s.style] = {
      structureBlocks: s.structureBlocks,
      greenBlocks: s.greenBlocks,
      waterBlocks: s.waterBlocks,
      structureFrac: +s.structureFrac.toFixed(4),
      greenFrac: +s.greenFrac.toFixed(4),
      waterFrac: +s.waterFrac.toFixed(4),
      structureCentroid: s.structureCentroid,
      greenCentroid: s.greenCentroid,
    };
  }
  const uniq = [...new Set(failures)];
  return {
    tile,
    ok: uniq.length === 0,
    skipped: false,
    failures: uniq,
    metrics: {
      styles: sigs.map((s) => s.style),
      hasWater: !!hasWater,
      structureSpread: +structureSpread.toFixed(4),
      greenSpread: +greenSpread.toFixed(4),
      waterSpread: +waterSpread.toFixed(4),
      structureIoU: +structureIoU.toFixed(4),
      greenIoU: +greenIoU.toFixed(4),
      waterIoU: waterIoU === null ? null : +waterIoU.toFixed(4),
      structureIoUMean: +structureIoUStats.mean.toFixed(4),
      greenIoUMean: +greenIoUStats.mean.toFixed(4),
      waterIoUMean: waterIoUStats ? +waterIoUStats.mean.toFixed(4) : null,
      structureCentroidShift: +structureCentroidShift.toFixed(2),
      greenCentroidShift: +greenCentroidShift.toFixed(2),
      waterCentroidShift: waterCentroidShift === null ? null : +waterCentroidShift.toFixed(2),
      perStyle,
    },
  };
}

// ---------------------------------------------------------------------------
// Benchmark acceptance gates carried over from the overture20 20x5 run.
// Three gates from the previous benchmark apply unchanged to the current
// pipeline (v11+):
//   1. per-cell gate PASS rate (evaluateIso3dGate) >= 90%;
//   2. OKLab L light-normalize within tolerance rate >= 90% (when enabled);
//   3. cross-style consistency (C1, evaluateIso3dConsistency) tile rate >= 90%.
// evaluateIso3dBenchmarkGates aggregates a finished batch report's results
// (and its consistency block) against those targets; iso3d_batch.mjs stores
// the returned object as report.benchmarkGates and logs iso3d-gates:.
// ---------------------------------------------------------------------------
export const ISO3D_BENCHMARK_GATE_TARGETS = Object.freeze({
  perCellGatePassRate: 0.9,
  lightNormalizeRate: 0.9,
  consistencyTileRate: 0.9,
});

export function evaluateIso3dBenchmarkGates({ results = [], consistency = null, targets = {} } = {}) {
  const T = { ...ISO3D_BENCHMARK_GATE_TARGETS, ...targets };
  const cells = (Array.isArray(results) ? results : []).filter((r) => r && !r.dryRun && r.ok && r.gate);
  const total = cells.length;
  const cellId = (r) => r.tile || `z${r.z}/${r.x}_${r.y}`;
  const gateFailures = cells
    .filter((r) => !(r.gate && r.gate.ok))
    .map((r) => ({
      tile: cellId(r),
      style: r.style || null,
      failures: r.gate && Array.isArray(r.gate.failures) ? [...r.gate.failures] : ["gate-missing"],
    }));
  const gatePassed = total - gateFailures.length;
  const gateRate = total ? gatePassed / total : 0;
  const perCellGate = {
    passed: gatePassed,
    total,
    rate: +gateRate.toFixed(4),
    target: T.perCellGatePassRate,
    ok: total > 0 && gateRate >= T.perCellGatePassRate,
    failures: gateFailures,
  };
  const lightCells = cells.filter((r) => r.lightNormalize && typeof r.lightNormalize.withinTolerance === "boolean");
  const lightApplicable = lightCells.length > 0;
  const lightPassed = lightCells.filter((r) => r.lightNormalize.withinTolerance).length;
  const lightRate = lightApplicable && total ? lightPassed / total : null;
  const lightNormalize = lightApplicable
    ? {
        applicable: true,
        passed: lightPassed,
        total,
        rate: +lightRate.toFixed(4),
        target: T.lightNormalizeRate,
        ok: lightRate >= T.lightNormalizeRate,
        failures: cells
          .filter((r) => !(r.lightNormalize && r.lightNormalize.withinTolerance))
          .map((r) => ({ tile: cellId(r), style: r.style || null })),
      }
    : { applicable: false, passed: 0, total, rate: null, target: T.lightNormalizeRate, ok: true, failures: [] };
  const cs = consistency && consistency.summary ? consistency.summary : null;
  let consistencyGate;
  if (cs && Number(cs.tiles) > 0) {
    const tiles = Number(cs.tiles);
    const passed = Number.isFinite(Number(cs.passed)) ? Number(cs.passed) : tiles;
    const rate = tiles ? passed / tiles : 0;
    consistencyGate = {
      applicable: true,
      tiles,
      passed,
      rate: +rate.toFixed(4),
      target: T.consistencyTileRate,
      ok: rate >= T.consistencyTileRate,
      failures: (Array.isArray(consistency.tiles) ? consistency.tiles : [])
        .filter((t) => t && t.ok === false)
        .map((t) => ({ tile: t.tile || "", failures: Array.isArray(t.failures) ? [...t.failures] : [] })),
    };
  } else {
    consistencyGate = { applicable: false, tiles: 0, passed: 0, rate: null, target: T.consistencyTileRate, ok: true, failures: [] };
  }
  const ok = perCellGate.ok && lightNormalize.ok && consistencyGate.ok;
  return { targets: T, cells: total, perCellGate, lightNormalize, consistency: consistencyGate, ok };
}

