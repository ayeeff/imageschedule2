// scripts/lib/iso3d_tile_proxy.mjs
//
// v22 R2 base-tile -> deterministic inked proxy converter. Reads a 3D base
// tile (512px PNG from the R2 globe bucket) and renders the deterministic
// inked proxy for every iso3d style (the geometry pass is shared; only the
// palette changes per style, taken from lib/iso3d_swatches.mjs).
//
// Tile mode is chosen from the raster itself:
//   dense  - dark ground with cream/light building roofs (Manhattan-style
//            city cores): footprint boxes come from the cream components and
//            tall boxes are flagged as towers (ISO3D_INKED_PROXY_CLASSES tower).
//   sparse - light ground with dark building roofs: footprint boxes come from
//            the dark components (no towers, standard classes only).
// Detection is pure RGB analysis (no network, no paid call) and deterministic.
import sharp from "sharp";
import { ISO3D_STYLES } from "./iso3d_prompts.mjs";
import { renderIso3dInkedProxySvg, ISO3D_INKED_PROXY_DEFAULTS } from "./iso3d_inked_proxy.mjs";
import { classifyIso3dTierFromAnalysis } from "./iso3d_tiers.mjs";
import { pixelIsForest } from "./post_render.mjs";
import { applyIso3dSemanticColorRgb, assertIso3dProxyShapes } from "./iso3d_semantic_color.mjs";
import { evaluateIso3dProxyQa } from "./iso3d_proxy_qa.mjs";
import { buildIso3dSuburbanProxyRgb, buildIso3dMidriseProxyRgb, buildIso3dWaterfrontProxyRgb, buildIso3dPureTerrainRgb, buildIso3dForestProxyRgb, buildIso3dBarrenProxyRgb, buildIso3dLogisticsProxyRgb, buildIso3dCampusProxyRgb, buildIso3dHistoricRowProxyRgb, buildIso3dArchipelagoProxyRgb } from "./iso3d_tier_proxy.mjs";

export const ISO3D_TILE_PROXY_DEFAULTS = Object.freeze({
  analyzeSize: 1024,
  // Dense mode: dark share of non-water/non-green land >= threshold and the
  // dark pixels cover at least denseDarkFracMin of the whole tile.
  denseDarkLandMin: 0.45,
  denseDarkFracMin: 0.12,
  denseMinArea: 48,
  denseMinFill: 0.18,
  denseMinSide: 4,
  denseMaxAreaFrac: 0.12,
  towerMinHeight: 36,
  towerMinAspect: 1.25,
  towerMinArea: 700,
  sparseMinArea: 20,
  sparseMinFill: 0.3,
  sparseMinSide: 3,
  sparseMaxSide: 160,
  sparseMaxArea: 6000,
  // v24 built share: sparse-mode dark building roofs are counted outside a
  // small green (canopy/shadow) exclusion radius so tree clumps next to forest
  // never inflate the built share of open/wooded tiles.
  builtGreenExcludeRadius: 2,
  // v25 large-roof metric: roof components at least this share of the tile are
  // counted as large flat roofs (warehouses, big-box, terminals, campus halls).
  largeRoofMinAreaFrac: 0.0025,
  // v25 building_count metric on the unpadded source BUILT_MASK (dense roofs =
  // cream components; sparse roofs = dark pixels outside the green exclusion
  // radius). Any component >= buildingMinArea keeps coastal strips with only a
  // few small boxes out of the empty PURE/FOREST/BARREN bypass.
  buildingMinArea: 6,
  buildingMinFill: 0.35,
  buildingMinSide: 2,
  // v26 dark satellite/canopy quadrant (nodata) detection: very dark
  // forest-like pixels fall below the vector green classifier (l > 60) and
  // would otherwise be banded to solid charcoal. They are flagged as invalid
  // mask input and painted with the locked semantic vegetation hue instead.
  nodataForestLumaMax: 56,
});

// v27 composite-tile guard.
//
// Some upstream samples are 1024x512 side-by-side composites: the LEFT half
// is a raw satellite raster and the RIGHT half is an already-rendered 3D
// proxy panel (built by scratch/ny-z15-dual/make_dual*.mjs). Such a file is
// NOT a map tile: analysing it mixes two unrelated scenes, so the proxy
// keeps raw satellite pixels on one side and painted proxy on the other.
//
// Real base tiles in R2 are square (512x512). The guard therefore only fires
// on non-square inputs whose mid-line seam is a hard, full-height colour
// discontinuity: a wide aspect ratio alone (or a dark band) is NOT enough.
// Failure code recorded for a rejected composite tile.
export const ISO3D_COMPOSITE_TILE_FAILURE_CODE = "FAIL_COMPOSITE_TILE";

export const ISO3D_COMPOSITE_TILE_DEFAULTS = Object.freeze({
  // A merged panel is wider (or taller) than a single tile.
  minAspect: 1.5,
  // The seam must sit near the middle of the long axis.
  seamWindowFrac: 0.12,
  // Mean per-channel jump across the seam column/row.
  minSeamScore: 20,
  // Fraction of scan lines that must show the jump (a real panel boundary is
  // continuous top-to-bottom; noise or a road is not).
  minSeamCover: 0.75,
  // The seam must stand out from the tile's own background variation.
  minSeamRatio: 4,
  // Per-line colour jump that counts as "the seam is here".
  lineJumpPx: 10,
});

/**
 * Detect a side-by-side composite tile (raw satellite panel + rendered proxy
 * panel stitched into one raster). Returns null for ordinary tiles.
 *
 * Only wide/tall inputs are considered: real base tiles are square, so a
 * square raster is never flagged. On a wide raster the mid-line column
 * discontinuity is measured; on a tall raster the mid-line row.
 */
export function detectIso3dCompositeTile({ data, width, height, options = {} } = {}) {
  const L = { ...ISO3D_COMPOSITE_TILE_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0);
  const H = Math.round(Number(height) || 0);
  if (!W || !H || !data || data.length < W * H * 3) return null;
  const aspect = W / H;
  const horizontal = aspect >= L.minAspect;
  const vertical = aspect <= 1 / L.minAspect;
  if (!horizontal && !vertical) return null;
  // Scan lines run perpendicular to the seam; positions run along it.
  const lines = horizontal ? H : W;
  const positions = horizontal ? W : H;
  const scores = new Float64Array(positions);
  const covers = new Float64Array(positions);
  for (let p = 1; p < positions; p++) {
    let sum = 0;
    let hits = 0;
    for (let l = 0; l < lines; l++) {
      const a = horizontal ? (l * W + p - 1) * 3 : ((p - 1) * W + l) * 3;
      const b = horizontal ? (l * W + p) * 3 : (p * W + l) * 3;
      const d = (Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2])) / 3;
      sum += d;
      if (d >= L.lineJumpPx) hits++;
    }
    scores[p] = sum / lines;
    covers[p] = hits / lines;
  }
  const centre = positions / 2;
  const window = positions * L.seamWindowFrac;
  let bestPos = -1;
  let bestScore = 0;
  for (let p = 1; p < positions; p++) {
    if (Math.abs(p - centre) > window) continue;
    if (scores[p] > bestScore) { bestScore = scores[p]; bestPos = p; }
  }
  if (bestPos < 0) return null;
  // Background variation: median score outside the seam window.
  const outside = [];
  for (let p = 1; p < positions; p++) if (Math.abs(p - centre) > window) outside.push(scores[p]);
  outside.sort((a, b) => a - b);
  const baseline = outside.length ? outside[Math.floor(outside.length / 2)] : 0;
  const ratio = bestScore / Math.max(baseline, 1.5);
  if (bestScore < L.minSeamScore) return null;
  if (covers[bestPos] < L.minSeamCover) return null;
  if (ratio < L.minSeamRatio) return null;
  return {
    composite: true,
    axis: horizontal ? "vertical" : "horizontal",
    seamAt: bestPos,
    seamFraction: +(bestPos / positions).toFixed(3),
    seamScore: +bestScore.toFixed(2),
    seamCover: +covers[bestPos].toFixed(3),
    seamRatio: +ratio.toFixed(2),
    width: W,
    height: H,
    aspect: +aspect.toFixed(3),
    thresholds: {
      minAspect: L.minAspect,
      minSeamScore: L.minSeamScore,
      minSeamCover: L.minSeamCover,
      minSeamRatio: L.minSeamRatio,
    },
  };
}

/**
 * Throw when the raster is a stitched composite panel. Used as a hard
 * pre-flight gate so a merged tile can never reach a proxy, a paid FLUX
 * call, or an R2 upload.
 */
export function assertIso3dSinglePanelTile({ data, width, height, options = {} } = {}) {
  const found = detectIso3dCompositeTile({ data, width, height, options });
  if (found) {
    const err = new Error(
      "iso3d-tile-proxy: composite tile rejected (" +
      found.axis + " seam at " + found.seamFraction + ", score " + found.seamScore +
      ", cover " + found.seamCover + "): raw satellite and proxy panels are merged in one file",
    );
    err.code = "ISO3D_COMPOSITE_TILE";
    err.failureCodes = [ISO3D_COMPOSITE_TILE_FAILURE_CODE];
    err.composite = found;
    throw err;
  }
  return null;
}


function buildComponents(mask, W, H, minArea) {
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  const comps = [];
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || seen[s]) continue;
    let top = 0;
    stack[top++] = s;
    seen[s] = 1;
    let area = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    while (top) {
      const p = stack[--top];
      const x = p % W, y = (p / W) | 0;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < W - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && mask[p - W] && !seen[p - W]) { seen[p - W] = 1; stack[top++] = p - W; }
      if (y < H - 1 && mask[p + W] && !seen[p + W]) { seen[p + W] = 1; stack[top++] = p + W; }
    }
    if (area >= minArea) {
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      comps.push({ area, x: x0, y: y0, w, h, fill: area / (w * h) });
    }
  }
  return comps;
}

/**
 * Pure RGB analysis of an upscaled base tile. Returns per-pixel masks, the
 * footprint boxes for the proxy and a stats summary (no masks in stats).
 */
export function analyzeIso3dBaseTileRgb(raw, width, height, options = {}) {
  const O = { ...ISO3D_TILE_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0);
  const H = Math.round(Number(height) || 0);
  if (!W || !H || !raw || !(raw.length >= W * H * 3)) throw new Error("iso3d-tile-proxy: rgb buffer/size mismatch");
  const water = new Uint8Array(W * H), green = new Uint8Array(W * H), dark = new Uint8Array(W * H), cream = new Uint8Array(W * H), road = new Uint8Array(W * H), nodata = new Uint8Array(W * H);
  let nw = 0, ng = 0, nd = 0, nc = 0, nf = 0, nr = 0, nq = 0;
  for (let p = 0; p < W * H; p++) {
    const i = p * 3, r = raw[i], g = raw[i + 1], b = raw[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const isW = b >= r + 10 && b >= g + 1 && b > 110;
    const isG = !isW && g >= r + 4 && g >= b + 10 && l > 60;
    const isD = !isW && !isG && l < 85;
    const isC = !isW && !isG && !isD && l > 145 && r >= b + 8 && (mx - mn) < 90;
    // v25 semantic road/path mask: mid-luminance low-chroma gray that is not
    // water, vegetation, dark ink/roof shadow, or cream roof. Captures source
    // streets, service lanes and park paths so neutral proxy plates keep the
    // road network for the AI renderer instead of flattening it to ground.
    const isR = !isW && !isG && !isD && !isC && l >= 80 && l <= 185 && (mx - mn) <= 28;
    const isF = pixelIsForest(r, g, b);
    if (isF) nf++;
    // v26 dark satellite/canopy quadrant: very dark forest pixels below the
    // vector green luma floor are invalid/nodata mask input (marked here so
    // route stats keep using the vector mask counts below).
    if (!isW && l < O.nodataForestLumaMax && isF) { nodata[p] = 1; nq++; }
    if (isW) { water[p] = 1; nw++; }
    else if (isG) { green[p] = 1; ng++; }
    else if (isD) { dark[p] = 1; nd++; }
    else if (isC) { cream[p] = 1; nc++; }
    else if (isR) { road[p] = 1; nr++; }
  }
  const N = W * H;
  const land = Math.max(1, N - nw - ng);
  const darkLandShare = nd / land;
  const darkFrac = nd / N;
  const denseUrban = darkLandShare >= O.denseDarkLandMin && darkFrac >= O.denseDarkFracMin;
  // Green exclusion neighbourhood (shared by sparse building masks and builtFrac).
  const rad = Math.max(0, Math.round(O.builtGreenExcludeRadius));
  const nearGreen = new Uint8Array(N);
  if (rad > 0 && ng > 0) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!green[y * W + x]) continue;
        const y0 = Math.max(0, y - rad), y1 = Math.min(H - 1, y + rad);
        const x0 = Math.max(0, x - rad), x1 = Math.min(W - 1, x + rad);
        for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) nearGreen[yy * W + xx] = 1;
      }
    }
  }
  // v25 explicit BUILT_MASK on the unpadded source tile: dense roof fabric is
  // cream; sparse roofs are dark pixels outside the green exclusion radius so
  // canopy shadows/tree clumps never count as buildings.
  const building = new Uint8Array(N);
  let buildingPixels = 0;
  if (denseUrban) {
    for (let p = 0; p < N; p++) if (cream[p]) { building[p] = 1; buildingPixels++; }
  } else {
    for (let p = 0; p < N; p++) if (dark[p] && !nearGreen[p]) { building[p] = 1; buildingPixels++; }
  }
  let boxes = [];
  let roofBoxes = [];
  let rawComponents = 0;
  if (denseUrban) {
    const all = buildComponents(cream, W, H, O.denseMinArea).filter((c) =>
      c.fill >= O.denseMinFill && c.w >= O.denseMinSide && c.h >= O.denseMinSide && c.area <= 0.2 * N);
    roofBoxes = all.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, area: c.area, fill: +c.fill.toFixed(3) }));
    const comps = all.filter((c) => c.area <= O.denseMaxAreaFrac * N);
    rawComponents = comps.length;
    boxes = comps.map((c) => ({
      x: c.x, y: c.y, w: c.w, h: c.h,
      tower: (c.h >= c.w * O.towerMinAspect && c.h >= O.towerMinHeight) || c.area >= O.towerMinArea,
    }));
  } else {
    const all = buildComponents(dark, W, H, O.sparseMinArea).filter((c) =>
      c.fill >= O.sparseMinFill && c.w >= Math.max(4, O.sparseMinSide) && c.h >= Math.max(4, O.sparseMinSide) &&
      c.w <= W * 0.8 && c.h <= H * 0.8 && c.area <= 0.2 * N);
    roofBoxes = all.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, area: c.area, fill: +c.fill.toFixed(3) }));
    const comps = all.filter((c) =>
      c.w <= O.sparseMaxSide && c.h <= O.sparseMaxSide && c.area <= O.sparseMaxArea);
    rawComponents = comps.length;
    boxes = comps.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h }));
  }
  // v25 source building_count: low-threshold components on BUILT_MASK. 3-5
  // small coastal boxes must trigger box rendering even when built area ratio
  // is below the 0.05 bypass threshold.
  const buildingComps = buildComponents(building, W, H, Math.max(1, Math.round(O.buildingMinArea)))
    .filter((c) => c.fill >= O.buildingMinFill && c.w >= O.buildingMinSide && c.h >= O.buildingMinSide &&
      c.w <= W * 0.8 && c.h <= H * 0.8 && c.area <= 0.2 * N);
  const buildingBoxes = buildingComps.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, area: c.area, fill: +c.fill.toFixed(3) }));
  const buildingCount = buildingBoxes.length;
  // v25 roof-component shape metrics for the logistics / campus / historic-row /
  // water-dominant tiers (pure geometry, no extra pass).
  const largeMinArea = Math.max(4, O.largeRoofMinAreaFrac * N);
  let roofArea = 0, largeArea = 0, largeRoofBoxes = 0;
  const roofAreas = [];
  for (const c of roofBoxes) {
    roofArea += c.area;
    roofAreas.push(c.area);
    if (c.area >= largeMinArea) { largeArea += c.area; largeRoofBoxes++; }
  }
  roofAreas.sort((a, b) => a - b);
  const medianRoofArea = roofAreas.length ? roofAreas[Math.floor((roofAreas.length - 1) / 2)] : 0;
  const maxRoofArea = roofAreas.length ? roofAreas[roofAreas.length - 1] : 0;
  const towerFlags = boxes.filter((b) => b.tower === true).length;
  const towerRatio = boxes.length ? towerFlags / boxes.length : 0;
  // v24 built share for the six-tier router.
  let builtFrac;
  if (denseUrban) {
    builtFrac = (nd + nc) / Math.max(1, N - nw - ng);
  } else {
    let roofPx = 0;
    for (let p = 0; p < N; p++) if (dark[p] && !nearGreen[p]) roofPx++;
    builtFrac = roofPx / N;
  }
  builtFrac = Math.max(0, Math.min(1, builtFrac));
  const stats = {
    width: W, height: H,
    denseUrban, mode: denseUrban ? "dense" : "sparse",
    waterFrac: +(nw / N).toFixed(4),
    greenFrac: +(ng / N).toFixed(4),
    forestFrac: +(nf / N).toFixed(4),
    darkFrac: +darkFrac.toFixed(4),
    creamFrac: +(nc / N).toFixed(4),
    roadFrac: +(nr / N).toFixed(4),
    darkLandShare: +darkLandShare.toFixed(4),
    builtFrac: +builtFrac.toFixed(4),
    builtMetric: denseUrban ? "urban-fabric-land-share" : "dark-roof-coverage",
    structureCount: boxes.length,
    buildingCount,
    buildingPixels,
    buildingBoxes: buildingBoxes.length,
    components: rawComponents,
    boxes: boxes.length,
    towerFlags,
    towerRatio: +towerRatio.toFixed(4),
    roofBoxes: roofBoxes.length,
    largeRoofBoxes,
    roofAreaFrac: +(roofArea / Math.max(1, N)).toFixed(4),
    largeRoofAreaFrac: +(largeArea / Math.max(1, N)).toFixed(4),
    largeRoofShare: +(largeArea / Math.max(1, roofArea)).toFixed(4),
    medianRoofAreaFrac: +(medianRoofArea / N).toFixed(5),
    maxRoofAreaFrac: +(maxRoofArea / N).toFixed(5),
  };
  stats.nodataPixels = nq;
  stats.nodataFrac = +(nq / N).toFixed(4);
  // v26: dark canopy/nodata pixels join the downstream VEG_MASK after route
  // stats and BUILT_MASK are computed, so semantic painting/QA treat them as
  // vegetation (locked green hue) instead of charcoal.
  for (let p = 0; p < N; p++) if (nodata[p] && !green[p]) green[p] = 1;
  return {
    width: W, height: H,
    water: water, green: green,
    // aliases matching the semantic mask names used by the proxy QA gate
    waterMask: water, vegMask: green, builtMask: building,
    dark, cream, road, nodata, boxes, roofBoxes, building, buildingBoxes, stats,
  };
}

/**
 * Render the deterministic proxy for every requested style from a base tile
 * PNG. Density + height class route the proxy first:
 *   dense high-rise -> neutral canyon/massing proxy (style-neutral; one
 *                      geometry/output reused for every style, palettes live
 *                      on the swatch card input_image_1)
 *   sparse / low-rise -> style-tinted inked proxy (one palette variant per
 *                      style, shared footprint boxes)
 * Output PNGs are downscaled to the source tile dimensions (e.g. 512x512 for
 * R2 base tiles).
 */
export async function buildIso3dTileProxies(tileBuf, { styles = ISO3D_STYLES, options = {} } = {}) {
  const O = { ...ISO3D_TILE_PROXY_DEFAULTS, ...options };
  const list = Array.isArray(styles) ? styles : String(styles).split(",").map((s) => s.trim()).filter(Boolean);
  for (const s of list) if (!ISO3D_STYLES.includes(s)) throw new Error("Unknown iso3d style: " + s);
  if (!list.length) throw new Error("iso3d-tile-proxy: no styles requested");
  const meta = await sharp(tileBuf).metadata();
  const srcW = meta.width || 0, srcH = meta.height || 0;
  if (!srcW || !srcH) throw new Error("iso3d-tile-proxy: bad source tile");
  const S = Math.max(64, Math.round(O.analyzeSize));
  // Aspect-preserving analysis canvas: long side = S, same aspect ratio and
  // pixel origin as the source tile (e.g. 1024x512 dual tiles analyze at
  // 1024x512 instead of being squashed into a square). Rendering maps back to
  // the exact source pixel dimensions with no letterbox padding or crop.
  const aScale = S / Math.max(srcW, srcH);
  const AW = Math.max(64, Math.round(srcW * aScale));
  const AH = Math.max(64, Math.round(srcH * aScale));
  const raw = await sharp(tileBuf)
    .resize(AW, AH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .removeAlpha().toColourspace("srgb").raw().toBuffer();
  // v27: reject side-by-side composite tiles (raw satellite panel + rendered
  // proxy panel stitched into one raster) before any analysis or painting.
  assertIso3dSinglePanelTile({ data: raw, width: AW, height: AH });
  const analysis = analyzeIso3dBaseTileRgb(raw, AW, AH, O);
  // Strict shape/stride invariant before any compositing: analysis canvas keeps
  // the source aspect and every mask matches AW*AH.
  assertIso3dProxyShapes({
    raw, rawLength: raw.length, width: AW, height: AH,
    sourceWidth: srcW, sourceHeight: srcH, masks: analysis,
    label: "iso3d-tile-proxy:analysis",
  });
  // v24/v25 twelve-tier router: pure/forest/barren (building_count guard) ->
  // archipelago -> logistics -> waterfront -> campus -> historic -> dense ->
  // midrise -> suburban -> sparse.
  const route = classifyIso3dTierFromAnalysis(analysis);
  const analysisStats = {
    ...analysis.stats,
    ...route,
    analyzeWidth: AW,
    analyzeHeight: AH,
    sourceWidth: srcW,
    sourceHeight: srcH,
  };
  const builderOptions = { ...O, outputDownscale: Math.max(1, AW / srcW) };
  const proxies = {};
  const resizePng = (data) => sharp(data, { raw: { width: AW, height: AH, channels: 3 } })
    .resize(srcW, srcH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .png().toBuffer();
  const proxyMasks = (masks) => ({
    water: (masks && masks.water) || analysis.water,
    green: (masks && masks.green) || analysis.green,
    building: (masks && masks.building) || analysis.building,
    width: AW,
    height: AH,
  });
  const qualityGate = async () => evaluateIso3dProxyQa({ proxies, analysis, route, styles: list });

  if (route.tier === "DENSE_HIGHRISE") {
    // Dynamic import avoids a static cycle (canyon_proxy imports this analyzer).
    const { buildIso3dCanyonProxyRgb } = await import("./iso3d_canyon_proxy.mjs");
    const canyon = buildIso3dCanyonProxyRgb({ raw, width: AW, height: AH, analysis, style: null, options: builderOptions });
    for (const style of list) {
      const locked = applyIso3dSemanticColorRgb({
        data: canyon.data, width: AW, height: AH, masks: canyon.masks, style,
        options: { preserveWaterLuma: false, preserveGreenLuma: true },
      });
      const buf = await resizePng(locked.data);
      proxies[style] = {
        buf,
        masks: { ...canyon.masks, ...proxyMasks(canyon.masks), width: AW, height: AH },
        stats: {
          ...canyon.stats,
          ...locked.stats,
          style,
          tier: route.tier,
          proxyMode: "canyon_massing",
          styleNeutral: true,
          geometryStyleNeutral: true,
          heightClass: route.heightClass,
          width: AW,
          height: AH,
          footprintBoxes: analysis.stats.boxes,
          buildingsDrawn: canyon.stats.buildingsDrawn,
          classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: route.towers },
          outlinePx: canyon.stats.footprintOutlinePx || 0,
          denseUrban: true,
          towerCount: route.towers,
          paletteSource: "neutral",
          canyon: {
            levels: canyon.stats.levels,
            edgeThreshold: canyon.stats.edgeThreshold,
            inkPixels: canyon.stats.inkPixels,
            shorelinePixels: canyon.stats.shorelinePixels,
            streetPixels: canyon.stats.streetPixels,
          },
        },
      };
    }
    return { source: { width: srcW, height: srcH }, analysis: analysisStats, proxies, route, qa: await qualityGate() };
  }

  if (route.tier === "PURE_WATER_OPEN_TERRAIN") {
    for (const style of list) {
      const pure = buildIso3dPureTerrainRgb({ raw, width: AW, height: AH, analysis, style, options: builderOptions });
      const buf = await resizePng(pure.data);
      proxies[style] = {
        buf,
        masks: { ...pure.masks, ...proxyMasks(pure.masks), width: AW, height: AH },
        stats: {
          ...pure.stats,
          width: AW,
          height: AH,
          style,
          tier: route.tier,
          proxyMode: "deterministic_pure",
          styleNeutral: false,
          heightClass: route.heightClass,
          footprintBoxes: 0,
          buildingsDrawn: 0,
          towerCount: 0,
          classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 },
          outlinePx: 0,
          denseUrban: false,
        },
      };
    }
    return { source: { width: srcW, height: srcH }, analysis: analysisStats, proxies, route, qa: await qualityGate() };
  }

  if (route.tier === "FOREST_CANOPY" || route.tier === "BARREN_OPEN_TERRAIN") {
    for (const style of list) {
      const plate = route.tier === "FOREST_CANOPY"
        ? buildIso3dForestProxyRgb({ raw, width: AW, height: AH, analysis, style, options: builderOptions })
        : buildIso3dBarrenProxyRgb({ raw, width: AW, height: AH, analysis, style, options: builderOptions });
      const buf = await resizePng(plate.data);
      proxies[style] = {
        buf,
        masks: { ...plate.masks, ...proxyMasks(plate.masks), width: AW, height: AH },
        stats: {
          ...plate.stats,
          width: AW, height: AH, style, tier: route.tier,
          proxyMode: plate.stats.proxyMode,
          styleNeutral: false,
          heightClass: route.heightClass,
          footprintBoxes: 0, buildingsDrawn: 0, towerCount: 0,
          classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 },
          outlinePx: 0, denseUrban: false,
        },
      };
    }
    return { source: { width: srcW, height: srcH }, analysis: analysisStats, proxies, route, qa: await qualityGate() };
  }

  if (route.proxyMode === "suburban_lowrise_proxy" || route.proxyMode === "midrise_grid_proxy" || route.proxyMode === "waterfront_canal_proxy" || route.proxyMode === "logistics_industrial_proxy" || route.proxyMode === "campus_institutional_proxy" || route.proxyMode === "historic_row_proxy" || route.proxyMode === "archipelago_proxy") {
    const builders = {
      suburban_lowrise_proxy: buildIso3dSuburbanProxyRgb,
      midrise_grid_proxy: buildIso3dMidriseProxyRgb,
      waterfront_canal_proxy: buildIso3dWaterfrontProxyRgb,
      logistics_industrial_proxy: buildIso3dLogisticsProxyRgb,
      campus_institutional_proxy: buildIso3dCampusProxyRgb,
      historic_row_proxy: buildIso3dHistoricRowProxyRgb,
      archipelago_proxy: buildIso3dArchipelagoProxyRgb,
    };
    // Geometry is built once (style-neutral massing) and semantic VEG/WATER
    // colours are locked per style so every column gets its own value/sat tone
    // while the footprint/road layout stays identical.
    const built = builders[route.proxyMode]({ raw, width: AW, height: AH, analysis, style: null, options: builderOptions });
    for (const style of list) {
      const locked = applyIso3dSemanticColorRgb({
        data: built.data, width: AW, height: AH, masks: built.masks, style,
        options: { preserveWaterLuma: false, preserveGreenLuma: true },
      });
      const buf = await resizePng(locked.data);
      proxies[style] = {
        buf,
        masks: { ...built.masks, ...proxyMasks(built.masks), width: AW, height: AH },
        stats: {
          ...built.stats,
          ...locked.stats,
          style: locked.stats.semanticColorStyle,
          semanticColorStyle: locked.stats.semanticColorStyle,
          greenPixels: locked.stats.semanticGreenPixels,
          waterPixels: locked.stats.semanticWaterPixels,
          greenRgb: locked.stats.greenRgb,
          waterRgb: locked.stats.waterRgb,
          tier: route.tier,
          proxyMode: route.proxyMode,
          styleNeutral: true,
          geometryStyleNeutral: true,
          heightClass: route.heightClass,
          width: AW,
          height: AH,
          paletteSource: "neutral",
          outlinePx: built.stats.outlinePx || 0,
        },
      };
    }
    return { source: { width: srcW, height: srcH }, analysis: analysisStats, proxies, route, qa: await qualityGate() };
  }

  // SPARSE_COASTAL (or any sparse low-rise fallback): per-style inked huts
  // with unmerged outline boxes and the existing scale cap. If the filtered
  // box list is empty but building_count > 0, low-threshold building boxes
  // stand in so small coastal footprints are never dropped.
  const footprintBoxes = analysis.boxes.length ? analysis.boxes : (analysis.buildingBoxes || []);
  const inkedOutlinePx = Math.max(2, ISO3D_INKED_PROXY_DEFAULTS.outlinePx * Math.max(1, AW / srcW) * 0.9);
  assertIso3dProxyShapes({ width: AW, height: AH, masks: { water: analysis.water, green: analysis.green, road: analysis.road, building: analysis.building }, label: "iso3d-tile-proxy:inked-channels" });
  for (const style of list) {
    const { svg, stats } = renderIso3dInkedProxySvg({
      width: AW, height: AH, style,
      footprintBoxes,
      channels: { water: analysis.water, green: analysis.green, road: analysis.road },
      activeMask: null,
      options: { ...ISO3D_INKED_PROXY_DEFAULTS, denseUrban: false, outlinePx: inkedOutlinePx },
    });
    const buf = await sharp(Buffer.from(svg))
      .resize(srcW, srcH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png().toBuffer();
    proxies[style] = {
      buf,
      masks: { water: analysis.water, green: analysis.green, building: analysis.building, width: AW, height: AH },
      stats: {
        ...stats,
        tier: route.tier,
        proxyMode: "inked_proxy",
        styleNeutral: false,
        heightClass: route.heightClass,
        width: AW,
        height: AH,
        footprintBoxes: footprintBoxes.length,
        buildingsDrawn: stats.buildingsDrawn,
      },
    };
  }
  return { source: { width: srcW, height: srcH }, analysis: analysisStats, proxies, route, qa: await qualityGate() };
}
