// scripts/lib/iso3d_proxy_qa.mjs
//
// Fast post-proxy QA assertions that run BEFORE any paid FLUX call:
//   FAIL_SEMANTIC_COLOR_DRIFT  mean hue / saturation inside VEG_MASK and
//                              WATER_MASK for every style column; fails when
//                              green leaves 75..155 deg, water leaves 180..240
//                              deg, or saturation collapses (greyscale overwrite).
//   FAIL_MISSING_BOXES         when the source has building_count > 0, the
//                              rendered proxy must keep non-zero edge/ink pixel
//                              density inside BUILT_MASK and zero solid
//                              letterbox padding rows.
import sharp from "sharp";
import {
  ISO3D_SEMANTIC_QA_BANDS,
  ISO3D_SEMANTIC_MIN_SAT,
  ISO3D_SEMANTIC_MIN_HUE_BAND_FRACTION,
  rgbToHsv,
  resampleMaskNearest,
} from "./iso3d_semantic_color.mjs";

export const ISO3D_PROXY_QA_FAILURE_CODES = Object.freeze({
  semanticColorDrift: "FAIL_SEMANTIC_COLOR_DRIFT",
  missingBoxes: "FAIL_MISSING_BOXES",
  borderSeam: "FAIL_BORDER_SEAM",
});

export const ISO3D_PROXY_QA_LIMITS = Object.freeze({
  greenHueMin: 75,
  greenHueMax: 155,
  waterHueMin: 180,
  waterHueMax: 240,
  minSaturation: 0.08,
  minHueBandFraction: 0.80,
  // A handful of pixels (e.g. 8 px antialias specks from a 1024 -> 512
  // downsample) cannot carry a statistically meaningful hue; real VEG/WATER
  // regions are far larger. Tiny masks are reported but not failed.
  minMaskPixels: 16,
  minEdgeInkDensity: 0.01,
  minBuiltPixels: 1,
  inkLumaMax: 105,
  edgeLumaDelta: 38,
  maxLetterboxRows: 0,
  minLetterboxBandRows: 2,
  letterboxNeutralChannelDelta: 6,
  letterboxDarkLumaMax: 48,
  letterboxBrightLumaMin: 240,
  // v26 border-seam / dark-quadrant guard: no full-height/full-width flat
  // charcoal band (invalid nodata quadrant or sub-tile stitch mismatch) may
  // survive compositing. Pixels in VEG/WATER/BUILT masks are exempt.
  darkNeutralLumaMax: 68,
  darkNeutralChromaMax: 14,
  minDarkBorderBandFrac: 0.06,
  darkBorderRowCoverMin: 0.92,
  seamLumaDelta: 44,
  seamCoverMin: 0.90,
  seamDarkSideFracMin: 0.85,
  seamSideSamplePx: 4,
});

function lumaAt(data, i) {
  return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

/** Circular mean hue + mean saturation inside a binary mask. */
export function evaluateSemanticMaskColor({
  data,
  width,
  height,
  mask,
  skipMask = null,
  band,
  kind = "green",
  limits = {},
} = {}) {
  const L = { ...ISO3D_PROXY_QA_LIMITS, ...limits };
  const qaBand = band || ISO3D_SEMANTIC_QA_BANDS[kind] || ISO3D_SEMANTIC_QA_BANDS.green;
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  let pixels = 0, satSum = 0, sx = 0, sy = 0, inBand = 0, satSamples = 0;
  if (mask && mask.length >= N) {
    for (let p = 0; p < N; p++) {
      if (!mask[p]) continue;
      if (skipMask && skipMask[p]) continue;
      const i = p * 3;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      const rad = (hsv.hue * Math.PI) / 180;
      sx += Math.cos(rad); sy += Math.sin(rad);
      satSum += hsv.sat; pixels++;
      if (hsv.sat >= 0.05) satSamples++;
      if (hsv.hue >= qaBand[0] && hsv.hue <= qaBand[1] && hsv.sat >= 0.05) inBand++;
    }
  }
  let meanHue = null, meanSat = null, hueBandFraction = null;
  if (pixels) {
    meanHue = (Math.atan2(sy, sx) * 180) / Math.PI;
    if (meanHue < 0) meanHue += 360;
    meanHue = Math.round(meanHue * 100) / 100;
    meanSat = Math.round((satSum / pixels) * 1000) / 1000;
    hueBandFraction = Math.round((inBand / pixels) * 1000) / 1000;
  }
  const evaluated = pixels >= L.minMaskPixels;
  const ok = !evaluated || (
    meanHue >= qaBand[0] && meanHue <= qaBand[1] &&
    meanSat >= L.minSaturation &&
    hueBandFraction >= L.minHueBandFraction
  );
  return {
    kind,
    checked: pixels > 0,
    evaluated,
    skippedTinyMask: pixels > 0 && !evaluated,
    ok,
    pixels,
    band: [qaBand[0], qaBand[1]],
    meanHue,
    meanSat,
    hueBandFraction,
    saturatedFraction: pixels ? Math.round((satSamples / pixels) * 1000) / 1000 : null,
  };
}

function rowSolidNeutral(data, width, y, L) {
  const i0 = y * width * 3;
  const r0 = data[i0], g0 = data[i0 + 1], b0 = data[i0 + 2];
  const mx0 = Math.max(r0, g0, b0), mn0 = Math.min(r0, g0, b0);
  if (mx0 - mn0 > L.letterboxNeutralChannelDelta) return false;
  const l = lumaAt(data, i0);
  const dark = l <= L.letterboxDarkLumaMax;
  const bright = l >= L.letterboxBrightLumaMin;
  if (!dark && !bright) return false;
  for (let x = 1; x < width; x++) {
    const i = (y * width + x) * 3;
    if (Math.abs(data[i] - r0) > 2 || Math.abs(data[i + 1] - g0) > 2 || Math.abs(data[i + 2] - b0) > 2) return false;
  }
  return true;
}

/** Detect solid neutral dark/bright letterbox padding rows at top/bottom. */
export function detectLetterboxRows({ data, width, height, limits = {} } = {}) {
  const L = { ...ISO3D_PROXY_QA_LIMITS, ...limits };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  if (!W || !H || !data || data.length < W * H * 3) return { top: 0, bottom: 0, count: 0 };
  let topRun = 0;
  while (topRun < H && rowSolidNeutral(data, W, topRun, L)) topRun++;
  let bottomRun = 0;
  while (bottomRun < H - topRun && rowSolidNeutral(data, W, H - 1 - bottomRun, L)) bottomRun++;
  const minBand = Math.max(1, Math.round(L.minLetterboxBandRows));
  const top = topRun >= minBand ? topRun : 0;
  const bottom = bottomRun >= minBand ? bottomRun : 0;
  return { top, bottom, count: top + bottom };
}

/**
 * Border-seam / dark-quadrant guard. Flags (a) solid dark-neutral bands touching
 * any tile border and (b) sharp full-height/full-width seams with a dark-neutral
 * side (sub-tile quadrant / stride mismatch or nodata painted as charcoal).
 * Pixels inside VEG_MASK, WATER_MASK or BUILT_MASK are exempt.
 */
export function evaluateBorderSeamQa({ data, width, height, masks = {}, limits = {} } = {}) {
  const L = { ...ISO3D_PROXY_QA_LIMITS, ...limits };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0), N = W * H;
  const thresholds = {
    darkNeutralLumaMax: L.darkNeutralLumaMax,
    darkNeutralChromaMax: L.darkNeutralChromaMax,
    minDarkBorderBandFrac: L.minDarkBorderBandFrac,
    seamLumaDelta: L.seamLumaDelta,
    seamCoverMin: L.seamCoverMin,
    seamDarkSideFracMin: L.seamDarkSideFracMin,
  };
  if (!W || !H || !data || data.length < N * 3) {
    return { ok: true, checked: false, darkBorderBands: [], interiorSeams: [], thresholds };
  }
  const maskOf = (name) => (masks && masks[name] && masks[name].length >= N ? masks[name] : null);
  const bMask = maskOf("building"), wMask = maskOf("water"), gMask = maskOf("green");
  const lum = new Float32Array(N);
  const colDark = new Uint32Array(W), rowDark = new Uint32Array(H);
  let darkPixels = 0;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const p = row + x, i = p * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[p] = l;
      if ((bMask && bMask[p]) || (wMask && wMask[p]) || (gMask && gMask[p])) continue;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma <= L.darkNeutralChromaMax && l <= L.darkNeutralLumaMax) {
        colDark[x]++; rowDark[y]++; darkPixels++;
      }
    }
  }
  const darkBorderBands = [];
  const minBandW = Math.max(2, Math.ceil(W * L.minDarkBorderBandFrac));
  const minBandH = Math.max(2, Math.ceil(H * L.minDarkBorderBandFrac));
  let xl = 0;
  while (xl < W && colDark[xl] / H >= L.darkBorderRowCoverMin) xl++;
  if (xl >= minBandW) darkBorderBands.push({ side: "left", width: xl, start: 0, end: xl });
  let xr = W - 1;
  while (xr >= 0 && colDark[xr] / H >= L.darkBorderRowCoverMin) xr--;
  const rightW = W - 1 - xr;
  if (rightW >= minBandW) darkBorderBands.push({ side: "right", width: rightW, start: xr + 1, end: W });
  let yt = 0;
  while (yt < H && rowDark[yt] / W >= L.darkBorderRowCoverMin) yt++;
  if (yt >= minBandH) darkBorderBands.push({ side: "top", height: yt, start: 0, end: yt });
  let yb = H - 1;
  while (yb >= 0 && rowDark[yb] / W >= L.darkBorderRowCoverMin) yb--;
  const bottomH = H - 1 - yb;
  if (bottomH >= minBandH) darkBorderBands.push({ side: "bottom", height: bottomH, start: yb + 1, end: H });

  const sample = Math.max(1, Math.min(Math.round(L.seamSideSamplePx), Math.floor(Math.min(W, H) / 4)));
  const colDarkFracRange = (xa, xb) => {
    const a = Math.max(0, xa), b = Math.min(W - 1, xb);
    if (b < a) return 0;
    let sum = 0;
    for (let x = a; x <= b; x++) sum += colDark[x] / H;
    return sum / (b - a + 1);
  };
  const rowDarkFracRange = (ya, yb2) => {
    const a = Math.max(0, ya), b = Math.min(H - 1, yb2);
    if (b < a) return 0;
    let sum = 0;
    for (let y = a; y <= b; y++) sum += rowDark[y] / W;
    return sum / (b - a + 1);
  };
  const interiorSeams = [];
  let lastV = -Infinity;
  for (let x = 1; x < W; x++) {
    if (x - lastV <= sample) continue;
    let cover = 0;
    for (let y = 0; y < H; y++) {
      const p = y * W + x;
      if (Math.abs(lum[p] - lum[p - 1]) >= L.seamLumaDelta) cover++;
    }
    cover /= H;
    if (cover < L.seamCoverMin) continue;
    const leftDark = colDarkFracRange(x - sample, x - 1);
    const rightDark = colDarkFracRange(x, x + sample - 1);
    if (leftDark >= L.seamDarkSideFracMin || rightDark >= L.seamDarkSideFracMin) {
      interiorSeams.push({
        axis: "vertical", at: x, atFrac: +(x / W).toFixed(4), coverFrac: +cover.toFixed(4),
        leftDarkFrac: +leftDark.toFixed(3), rightDarkFrac: +rightDark.toFixed(3),
      });
      lastV = x;
    }
  }
  let lastH = -Infinity;
  for (let y = 1; y < H; y++) {
    if (y - lastH <= sample) continue;
    let cover = 0;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (Math.abs(lum[p] - lum[p - W]) >= L.seamLumaDelta) cover++;
    }
    cover /= W;
    if (cover < L.seamCoverMin) continue;
    const topDark = rowDarkFracRange(y - sample, y - 1);
    const bottomDark = rowDarkFracRange(y, y + sample - 1);
    if (topDark >= L.seamDarkSideFracMin || bottomDark >= L.seamDarkSideFracMin) {
      interiorSeams.push({
        axis: "horizontal", at: y, atFrac: +(y / H).toFixed(4), coverFrac: +cover.toFixed(4),
        topDarkFrac: +topDark.toFixed(3), bottomDarkFrac: +bottomDark.toFixed(3),
      });
      lastH = y;
    }
  }
  return {
    ok: darkBorderBands.length === 0 && interiorSeams.length === 0,
    checked: true,
    darkNeutralPixels: darkPixels,
    darkBorderBands,
    interiorSeams,
    thresholds,
  };
}

/** Edge/ink pixel density inside BUILT_MASK plus letterbox row check. */
export function evaluateBuiltBoxQa({
  data,
  width,
  height,
  builtMask,
  sourceBuildingCount = 0,
  stats = null,
  limits = {},
} = {}) {
  const L = { ...ISO3D_PROXY_QA_LIMITS, ...limits };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0), N = W * H;
  const sourceCount = Math.max(0, Math.floor(Number(sourceBuildingCount) || 0));
  const letterbox = detectLetterboxRows({ data, width: W, height: H, limits: L });
  let builtPixels = 0, inkPixels = 0, edgePixels = 0, edgeInkPixels = 0;
  if (builtMask && builtMask.length >= N) {
    const Lm = new Float32Array(N);
    for (let p = 0; p < N; p++) Lm[p] = lumaAt(data, p * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!builtMask[p]) continue;
        builtPixels++;
        const l = Lm[p];
        let edge = 0;
        if (x > 0) edge = Math.max(edge, Math.abs(l - Lm[p - 1]));
        if (x < W - 1) edge = Math.max(edge, Math.abs(l - Lm[p + 1]));
        if (y > 0) edge = Math.max(edge, Math.abs(l - Lm[p - W]));
        if (y < H - 1) edge = Math.max(edge, Math.abs(l - Lm[p + W]));
        if (l <= L.inkLumaMax) inkPixels++;
        if (edge >= L.edgeLumaDelta) edgePixels++;
        if (l <= L.inkLumaMax || edge >= L.edgeLumaDelta) edgeInkPixels++;
      }
    }
  }
  const density = builtPixels ? edgeInkPixels / builtPixels : 0;
  const buildingsDrawn = stats && Number.isFinite(Number(stats.buildingsDrawn)) ? Number(stats.buildingsDrawn) : null;
  const drawnOk = buildingsDrawn == null ? true : buildingsDrawn > 0;
  const buildingPixelsOk = sourceCount <= 0 || builtPixels >= L.minBuiltPixels;
  const densityOk = sourceCount <= 0 || density >= L.minEdgeInkDensity;
  const letterboxOk = letterbox.count <= L.maxLetterboxRows;
  // FAIL_MISSING_BOXES is gated on source_building_count > 0: only tiles
  // that actually have footprints must keep ink inside BUILT_MASK and zero
  // letterbox padding rows. Letterbox counts are always reported.
  const ok = sourceCount <= 0 || (buildingPixelsOk && densityOk && drawnOk && letterboxOk);
  return {
    checked: sourceCount > 0,
    ok,
    sourceBuildingCount: sourceCount,
    builtPixels,
    inkPixels,
    edgePixels,
    edgeInkPixels,
    edgeInkDensity: Math.round(density * 10000) / 10000,
    buildingsDrawn,
    drawnOk,
    densityOk,
    buildingPixelsOk,
    letterbox,
    letterboxOk,
    thresholds: {
      minEdgeInkDensity: L.minEdgeInkDensity,
      minBuiltPixels: L.minBuiltPixels,
      maxLetterboxRows: L.maxLetterboxRows,
    },
  };
}

/** Evaluate one proxy RGB buffer (same dimensions as the output tile). */
export function evaluateStyleProxyQa({
  data,
  width,
  height,
  masks = {},
  style = null,
  sourceBuildingCount = 0,
  stats = null,
  limits = {},
} = {}) {
  const L = { ...ISO3D_PROXY_QA_LIMITS, ...limits };
  const green = evaluateSemanticMaskColor({
    data, width, height, mask: masks.green || null, skipMask: masks.building || null,
    band: [L.greenHueMin, L.greenHueMax], kind: "green", limits: L,
  });
  const water = evaluateSemanticMaskColor({
    data, width, height, mask: masks.water || null, skipMask: masks.building || null,
    band: [L.waterHueMin, L.waterHueMax], kind: "water", limits: L,
  });
  const boxes = evaluateBuiltBoxQa({
    data, width, height, builtMask: masks.building || null,
    sourceBuildingCount, stats, limits: L,
  });
  const seam = evaluateBorderSeamQa({ data, width, height, masks, limits: L });
  const failures = [];
  if (!green.ok || !water.ok) failures.push(ISO3D_PROXY_QA_FAILURE_CODES.semanticColorDrift);
  if (!boxes.ok) failures.push(ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes);
  if (!seam.ok) failures.push(ISO3D_PROXY_QA_FAILURE_CODES.borderSeam);
  return {
    style,
    ok: failures.length === 0,
    failures,
    semanticColor: {
      ok: green.ok && water.ok,
      green,
      water,
      bandGreen: [L.greenHueMin, L.greenHueMax],
      bandWater: [L.waterHueMin, L.waterHueMax],
      minSaturation: L.minSaturation,
      minHueBandFraction: L.minHueBandFraction,
    },
    boxes,
    seam,
    width,
    height,
  };
}

function maskFromAnalysis(name, masks, analysis, analysisW, analysisH, W, H) {
  const fromProxy = masks && masks[name] && masks[name].length === W * H ? masks[name] : null;
  if (fromProxy) return fromProxy;
  const src = masks && masks[name] ? masks[name] : (analysis && analysis[name] ? analysis[name] : null);
  if (!src) return null;
  const sw = masks && masks[name] && masks.width ? masks.width : analysisW;
  const sh = masks && masks[name] && masks.height ? masks.height : analysisH;
  if (!sw || !sh) return null;
  if (sw === W && sh === H) return src;
  return resampleMaskNearest(src, sw, sh, W, H);
}

async function decodeProxyEntry(entry) {
  if (!entry) return null;
  if (entry.rgb && entry.rgb.data && entry.rgb.width && entry.rgb.height) {
    return { data: entry.rgb.data, width: entry.rgb.width, height: entry.rgb.height };
  }
  if (entry.data && entry.width && entry.height) {
    return { data: entry.data, width: entry.width, height: entry.height };
  }
  const buf = entry.buf || entry;
  const { data, info } = await sharp(buf).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Async tile-level proxy QA gate. proxies is a map style -> { buf | data, stats,
 * masks }. analysis is the analyzeIso3dBaseTileRgb result at its analysis size.
 * Returns { ok, failures, sourceBuildingCount, styles, limits }.
 */
export async function evaluateIso3dProxyQa({
  proxies = {},
  analysis = null,
  route = null,
  styles = null,
  options = {},
} = {}) {
  const limits = { ...ISO3D_PROXY_QA_LIMITS, ...(options.limits || {}) };
  const list = Array.isArray(styles) && styles.length ? styles.slice() : Object.keys(proxies || {});
  const analysisW = Math.round(Number(analysis && analysis.width) || 0) || Math.round(Number(analysis && analysis.stats && analysis.stats.width) || 0);
  const analysisH = Math.round(Number(analysis && analysis.height) || 0) || Math.round(Number(analysis && analysis.stats && analysis.stats.height) || 0);
  const st = analysis && analysis.stats ? analysis.stats : {};
  const sourceBuildingCount = Number.isFinite(Number(st.buildingCount))
    ? Math.max(0, Math.floor(Number(st.buildingCount)))
    : (Array.isArray(analysis && analysis.boxes) ? analysis.boxes.length : 0);
  const stylesResult = {};
  const failures = new Set();
  for (const style of list) {
    const entry = proxies ? proxies[style] : null;
    if (!entry) {
      failures.add(ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes);
      stylesResult[style] = { style, ok: false, failures: [ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes], error: "missing-proxy" };
      continue;
    }
    const decoded = await decodeProxyEntry(entry);
    if (!decoded || !decoded.data) {
      failures.add(ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes);
      stylesResult[style] = { style, ok: false, failures: [ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes], error: "decode-failed" };
      continue;
    }
    const { data, width, height } = decoded;
    const masks = {
      water: maskFromAnalysis("water", entry.masks, analysis, analysisW, analysisH, width, height),
      green: maskFromAnalysis("green", entry.masks, analysis, analysisW, analysisH, width, height),
      building: maskFromAnalysis("building", entry.masks, analysis, analysisW, analysisH, width, height),
    };
    const res = evaluateStyleProxyQa({
      data, width, height, masks, style,
      sourceBuildingCount,
      stats: entry.stats || null,
      limits,
    });
    res.route = route ? { tier: route.tier || null, proxyMode: route.proxyMode || null, styleNeutral: route.styleNeutral === true } : null;
    stylesResult[style] = res;
    for (const f of res.failures) failures.add(f);
  }
  return {
    ok: failures.size === 0,
    failures: [...failures],
    sourceBuildingCount,
    styles: stylesResult,
    limits,
    bands: { green: [limits.greenHueMin, limits.greenHueMax], water: [limits.waterHueMin, limits.waterHueMax] },
  };
}
