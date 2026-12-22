// scripts/lib/iso3d_tiers.mjs
//
// v24 six-tier tileset routing. Between the sparse coastal proxy and the
// dense high-rise canyon proxy the pipeline needs four intermediate tileset
// tiers so style conditioning cannot flatten height, merge individual houses
// into compounds, lose the street grid, or paint sand over water.
//
//   SPARSE_COASTAL          built < 0.05, scattered structures
//                           unmerged inked huts + scale cap (styled inked proxy)
//   SUBURBAN_LOWRISE        0.05 <= built < 0.25
//                           unmerged footprint polygons, thin ink outlines,
//                           1-2 story extrusion clamped by sqrt(area), neutral
//                           low-contrast ground with olive yard/roadside cues
//   URBAN_MIDRISE_GRID      0.25 <= built < 0.55
//                           block-level perimeter massing with 2-6 story
//                           stepped luminance bands, clean street troughs,
//                           neutral greyscale/AO plate
//   MIXED_WATERFRONT_CANAL  0.15 <= water < 0.75 with adjacent built blocks
//                           hard-clipped water mask, erased footprints touching
//                           water, 2-4 px seawall/embankment ink contour,
//                           neutral flat water plane
//   DENSE_HIGHRISE          built >= 0.55
//                           neutral canyon/massing proxy + elevation bands
//   PURE_WATER_OPEN_TERRAIN built < 0.05 with zero structures
//                           FLUX bypass: deterministic palette-matched plate
//                           with zero structures and a 16-32 px border collar
//
// v25 additional tileset tiers:
//   FOREST_CANOPY           built < 0.05, zero structures, green >= 0.50
//                           FLUX bypass: deterministic canopy plate
//   BARREN_OPEN_TERRAIN     built < 0.05, zero structures, green <= 0.15,
//                           water <= 0.05 -> deterministic barren terrain plate
//   WATER_DOMINANT_ARCHIPELAGO water >= 0.75 with built >= 0.05
//                           hard water clip, land-only island/pier footprints
//   LOGISTICS_INDUSTRIAL_PORT built >= 0.15, large flat roofs dominant, no towers
//                           low flat-shed massing, aprons, container/rail rows
//   INSTITUTIONAL_CAMPUS    0.10 <= built < 0.45, large pavilions, green lawns
//   HISTORIC_ROW_LOWRISE    0.25 <= built < 0.55, many small roofs, no towers
//
// Precedence: pure/sparse/canopy/barren (built < 0.05), then water-dominant
// archipelago, logistics, waterfront, campus, historic row, then dense ->
// midrise -> suburban.
// The legacy routeIso3dProxyMode() in lib/iso3d_canyon_proxy.mjs is unchanged
// for existing callers; this module is the six-tier router.
import { coverBlocks, RENDER_FOREST_CV_MIN, COVER_FLOATS } from "./cover_classify.mjs";
import { pixelIsIso3dWater, pixelIsStyleWater } from "./iso3d_gate.mjs";
import { pixelIsForest } from "./post_render.mjs";
import { evaluateIso3dUnrenderedGate } from "./iso3d_fanout_qa.mjs";

export const ISO3D_TIER_NAMES = Object.freeze([
  "SPARSE_COASTAL",
  "SUBURBAN_LOWRISE",
  "URBAN_MIDRISE_GRID",
  "MIXED_WATERFRONT_CANAL",
  "DENSE_HIGHRISE",
  "PURE_WATER_OPEN_TERRAIN",
  "FOREST_CANOPY",
  "LOGISTICS_INDUSTRIAL_PORT",
  "BARREN_OPEN_TERRAIN",
  "INSTITUTIONAL_CAMPUS",
  "HISTORIC_ROW_LOWRISE",
  "WATER_DOMINANT_ARCHIPELAGO",
]);

export const ISO3D_TIER_THRESHOLDS = Object.freeze({
  pureBuiltMax: 0.05,
  sparseBuiltMax: 0.05,
  suburbanBuiltMin: 0.05,
  suburbanBuiltMax: 0.25,
  midriseBuiltMin: 0.25,
  midriseBuiltMax: 0.55,
  denseBuiltMin: 0.55,
  waterfrontWaterMin: 0.15,
  waterfrontWaterMax: 0.75,
  waterfrontBuiltMin: 0.05,
  pureStructureMax: 0,
  // v25 bypass guard: building_count > 0 on the unpadded source BUILT_MASK
  // (even a few tiny boxes on a coastal strip) must never fall back to the
  // empty PURE/FOREST/BARREN plate.
  pureBuildingMax: 0,
  // v25 tiers
  forestCanopyForestMin: 0.50,
  barrenGreenMax: 0.25,
  barrenWaterMax: 0.05,
  archipelagoWaterMin: 0.75,
  logisticsBuiltMin: 0.15,
  logisticsLargeRoofShareMin: 0.55,
  logisticsMedianRoofAreaMin: 0.001,
  logisticsTowerRatioMax: 0.04,
  campusBuiltMin: 0.10,
  campusBuiltMax: 0.40,
  campusLargeRoofShareMin: 0.55,
  campusMedianRoofAreaMin: 0.001,
  campusTowerRatioMax: 0.04,
  campusGreenMin: 0.15,
  historicBuiltMin: 0.10,
  historicBuiltMax: 0.55,
  historicMinBoxCount: 40,
  historicMedianRoofAreaMax: 0.0006,
  historicLargeRoofShareMax: 0.35,
  historicTowerRatioMax: 0.05,
});

export const ISO3D_TIER_SPECS = Object.freeze({
  SPARSE_COASTAL: Object.freeze({
    tier: "SPARSE_COASTAL",
    proxyMode: "inked_proxy",
    styleNeutral: false,
    fluxBypass: false,
    postComposite: "vector_overlay_roads_water",
    promptTier: "SPARSE_COASTAL",
  }),
  SUBURBAN_LOWRISE: Object.freeze({
    tier: "SUBURBAN_LOWRISE",
    proxyMode: "suburban_lowrise_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "road_centerlines_only",
    promptTier: "SUBURBAN_LOWRISE",
  }),
  URBAN_MIDRISE_GRID: Object.freeze({
    tier: "URBAN_MIDRISE_GRID",
    proxyMode: "midrise_grid_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "avenue_intersection_lock",
    promptTier: "URBAN_MIDRISE_GRID",
  }),
  MIXED_WATERFRONT_CANAL: Object.freeze({
    tier: "MIXED_WATERFRONT_CANAL",
    proxyMode: "waterfront_canal_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "water_mask_feather_lock",
    promptTier: "MIXED_WATERFRONT_CANAL",
  }),
  DENSE_HIGHRISE: Object.freeze({
    tier: "DENSE_HIGHRISE",
    proxyMode: "canyon_massing",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "dense_structure_lock",
    promptTier: "DENSE_HIGHRISE",
  }),
  PURE_WATER_OPEN_TERRAIN: Object.freeze({
    tier: "PURE_WATER_OPEN_TERRAIN",
    proxyMode: "deterministic_pure",
    styleNeutral: false,
    fluxBypass: true,
    postComposite: "none",
    promptTier: "PURE_WATER_OPEN_TERRAIN",
  }),
  FOREST_CANOPY: Object.freeze({
    tier: "FOREST_CANOPY",
    proxyMode: "deterministic_forest",
    styleNeutral: false,
    fluxBypass: true,
    postComposite: "none",
    promptTier: "FOREST_CANOPY",
  }),
  LOGISTICS_INDUSTRIAL_PORT: Object.freeze({
    tier: "LOGISTICS_INDUSTRIAL_PORT",
    proxyMode: "logistics_industrial_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "apron_road_lock",
    promptTier: "LOGISTICS_INDUSTRIAL_PORT",
  }),
  BARREN_OPEN_TERRAIN: Object.freeze({
    tier: "BARREN_OPEN_TERRAIN",
    proxyMode: "deterministic_barren",
    styleNeutral: false,
    fluxBypass: true,
    postComposite: "none",
    promptTier: "BARREN_OPEN_TERRAIN",
  }),
  INSTITUTIONAL_CAMPUS: Object.freeze({
    tier: "INSTITUTIONAL_CAMPUS",
    proxyMode: "campus_institutional_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "path_road_lock",
    promptTier: "INSTITUTIONAL_CAMPUS",
  }),
  HISTORIC_ROW_LOWRISE: Object.freeze({
    tier: "HISTORIC_ROW_LOWRISE",
    proxyMode: "historic_row_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "road_centerlines_only",
    promptTier: "HISTORIC_ROW_LOWRISE",
  }),
  WATER_DOMINANT_ARCHIPELAGO: Object.freeze({
    tier: "WATER_DOMINANT_ARCHIPELAGO",
    proxyMode: "archipelago_proxy",
    styleNeutral: true,
    fluxBypass: false,
    postComposite: "water_mask_feather_lock",
    promptTier: "WATER_DOMINANT_ARCHIPELAGO",
  }),
});

const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/** Pure six-tier classifier on measured built/water shares and structure count. */
export function classifyIso3dTier({
  builtFrac = 0,
  waterFrac = 0,
  structureCount = 0,
  buildingCount = null,
  greenFrac = null,
  forestFrac = null,
  largeRoofShare = 0,
  medianRoofAreaFrac = 0,
  towerRatio = 0,
  boxCount = 0,
  options = {},
} = {}) {
  const O = { ...ISO3D_TIER_THRESHOLDS, ...options };
  const built = clamp01(Number(builtFrac) || 0);
  const water = clamp01(Number(waterFrac) || 0);
  const structures = Math.max(0, Math.floor(Number(structureCount) || 0));
  // buildingCount is the low-threshold source BUILT_MASK count; when omitted
  // (legacy synthetic callers) it mirrors structureCount so old boundaries hold.
  const buildings = buildingCount == null
    ? structures
    : Math.max(0, Math.floor(Number(buildingCount) || 0));
  const greenKnown = greenFrac != null && Number.isFinite(Number(greenFrac));
  const green = greenKnown ? clamp01(Number(greenFrac) || 0) : 0;
  const forestKnown = forestFrac != null && Number.isFinite(Number(forestFrac));
  const forest = forestKnown ? clamp01(Number(forestFrac) || 0) : 0;
  const largeShare = Math.max(0, Number(largeRoofShare) || 0);
  const medianRoof = Math.max(0, Number(medianRoofAreaFrac) || 0);
  const towers = Math.max(0, Number(towerRatio) || 0);
  const boxes = Math.max(0, Math.floor(Number(boxCount) || 0));
  const base = {
    builtFrac: +built.toFixed(4),
    waterFrac: +water.toFixed(4),
    greenFrac: greenKnown ? +green.toFixed(4) : null,
    forestFrac: forestKnown ? +forest.toFixed(4) : null,
    structureCount: structures,
    buildingCount: buildings,
    largeRoofShare: +largeShare.toFixed(4),
    medianRoofAreaFrac: +medianRoof.toFixed(5),
    towerRatio: +towers.toFixed(4),
    boxCount: boxes,
    thresholds: O,
  };
  const pick = (tier, reasons) => ({ tier, reasons, ...ISO3D_TIER_SPECS[tier], ...base });
  if (built < O.sparseBuiltMax) {
    if (structures <= O.pureStructureMax && buildings <= O.pureBuildingMax) {
      if (forestKnown && forest >= O.forestCanopyForestMin) return pick("FOREST_CANOPY", ["built<0.05", "zero-structures", "forest-canopy"]);
      if (greenKnown && green <= O.barrenGreenMax && water <= O.barrenWaterMax) return pick("BARREN_OPEN_TERRAIN", ["built<0.05", "zero-structures", "barren-terrain"]);
      return pick("PURE_WATER_OPEN_TERRAIN", ["built<0.05", "zero-structures"]);
    }
    return pick("SPARSE_COASTAL", ["built<0.05", buildings > 0 && structures <= 0 ? "building-count>0" : "scattered-dots"]);
  }
  if (water >= O.archipelagoWaterMin && built >= O.waterfrontBuiltMin) {
    return pick("WATER_DOMINANT_ARCHIPELAGO", ["water>=0.75", "island-built"]);
  }
  if (built >= O.logisticsBuiltMin && largeShare >= O.logisticsLargeRoofShareMin && medianRoof >= O.logisticsMedianRoofAreaMin && towers <= O.logisticsTowerRatioMax &&
      (water >= O.waterfrontWaterMin || !greenKnown || green < O.campusGreenMin)) {
    return pick("LOGISTICS_INDUSTRIAL_PORT", ["large-flat-roofs", water >= O.waterfrontWaterMin ? "port-water" : "industrial-yard"]);
  }
  if (water >= O.waterfrontWaterMin && water < O.waterfrontWaterMax && built >= O.waterfrontBuiltMin) {
    return pick("MIXED_WATERFRONT_CANAL", ["water-canal", "adjacent-built"]);
  }
  if (built >= O.campusBuiltMin && built < O.campusBuiltMax && greenKnown && green >= O.campusGreenMin &&
      largeShare >= O.campusLargeRoofShareMin && medianRoof >= O.campusMedianRoofAreaMin && towers <= O.campusTowerRatioMax) {
    return pick("INSTITUTIONAL_CAMPUS", ["large-pavilions", "campus-lawns"]);
  }
  if (built >= O.historicBuiltMin && built < O.historicBuiltMax && boxes >= O.historicMinBoxCount &&
      medianRoof <= O.historicMedianRoofAreaMax && largeShare <= O.historicLargeRoofShareMax && towers <= O.historicTowerRatioMax) {
    return pick("HISTORIC_ROW_LOWRISE", ["small-row-roofs", "no-towers"]);
  }
  if (built >= O.denseBuiltMin) return pick("DENSE_HIGHRISE", ["built>=0.55"]);
  if (built >= O.midriseBuiltMin) return pick("URBAN_MIDRISE_GRID", ["built-midrise"]);
  return pick("SUBURBAN_LOWRISE", ["built-suburban"]);
}

/**
 * Six-tier route from a base-tile analysis (analyzeIso3dBaseTileRgb result).
 * Falls back to the legacy stats when builtFrac/structureCount are absent so
 * synthetic analyses still classify deterministically.
 */
export function classifyIso3dTierFromAnalysis(analysis, options = {}) {
  const st = analysis && analysis.stats ? analysis.stats : (analysis || {});
  const dense = st.denseUrban === true || st.mode === "dense";
  const built = Number.isFinite(st.builtFrac)
    ? st.builtFrac
    : (dense ? (Number(st.darkLandShare) || 0) : (Number(st.darkFrac) || 0));
  const structures = Number.isFinite(st.structureCount)
    ? st.structureCount
    : (Array.isArray(analysis && analysis.boxes) ? analysis.boxes.length : (Number(st.boxes) || 0));
  const boxes = Math.max(0, Number(st.boxes) || 0);
  const towers = Math.max(0, Number(st.towerFlags) || 0);
  const towerRatio = Number.isFinite(st.towerRatio) ? st.towerRatio : (boxes > 0 ? towers / boxes : 0);
  const res = classifyIso3dTier({
    builtFrac: built,
    waterFrac: st.waterFrac || 0,
    structureCount: structures,
    buildingCount: Number.isFinite(st.buildingCount) ? st.buildingCount : null,
    greenFrac: st.greenFrac,
    forestFrac: st.forestFrac,
    largeRoofShare: st.largeRoofShare || 0,
    medianRoofAreaFrac: st.medianRoofAreaFrac || 0,
    towerRatio,
    boxCount: boxes,
    options,
  });
  const heightClass = res.tier === "DENSE_HIGHRISE"
    ? "highrise"
    : res.tier === "URBAN_MIDRISE_GRID"
      ? "midrise"
      : res.tier === "MIXED_WATERFRONT_CANAL"
        ? "waterfront"
        : res.tier === "PURE_WATER_OPEN_TERRAIN" || res.tier === "BARREN_OPEN_TERRAIN"
          ? "open_terrain"
          : res.tier === "FOREST_CANOPY"
            ? "canopy"
            : res.tier === "LOGISTICS_INDUSTRIAL_PORT"
              ? "industrial_lowrise"
              : res.tier === "INSTITUTIONAL_CAMPUS"
                ? "campus_lowrise"
                : res.tier === "HISTORIC_ROW_LOWRISE"
                  ? "row_lowrise"
                  : res.tier === "WATER_DOMINANT_ARCHIPELAGO"
                    ? "archipelago"
                    : "lowrise";
  return {
    ...res,
    densityClass: dense ? "dense" : "sparse",
    heightClass,
    towers,
    boxes,
    towerRatio: +towerRatio.toFixed(4),
    sourceDenseUrban: dense,
  };
}

/** Tier-specific post-composite parameters consumed by the batch pipeline. */
export const ISO3D_TIER_POST_DEFAULTS = Object.freeze({
  suburbanRoadOpacity: 0.62,
  midriseRoadOpacity: 0.22,
  midriseIntersectionOpacity: 0.32,
  waterfrontWaterLockOpacity: 0.62,
  waterfrontWaterLockFeatherPx: 3,
  waterfrontPostFeatherPx: 2,
  logisticsRoadOpacity: 0.16,
  campusRoadOpacity: 0.12,
  historicRoadOpacity: 0.55,
  historicIntersectionOpacity: 0.30,
  archipelagoWaterLockOpacity: 0.68,
  archipelagoWaterLockFeatherPx: 3,
  archipelagoPostFeatherPx: 2,
});

// ---------------------------------------------------------------------------
// PURE_WATER_OPEN_TERRAIN QA gate: FAIL_UNRENDERED when any connected
// building/structure region is detected in the render, or when the render
// drops below the existing style-specific local contrast / LAB chroma floors
// (evaluateIso3dUnrenderedGate ratios of the style master reference).
// Structure regions use the same render block rule as the gate: a block that
// is not water, not green canopy, and textured (cv >= RENDER_FOREST_CV_MIN).
// ---------------------------------------------------------------------------
export const ISO3D_PURE_QA_LIMITS = Object.freeze({
  structureGrid: 32,
  waterShareMax: 0.30,
  greenShareMin: 0.25,
  minRegionBlocks: 1,
});

export function detectIso3dConnectedStructures(renderRgb, {
  grid = ISO3D_PURE_QA_LIMITS.structureGrid,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  terrainKind = null,
  limits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-tier: renderRgb required");
  const L = { ...ISO3D_PURE_QA_LIMITS, ...limits };
  const { data, width: W, height: H } = renderRgb;
  const G = Math.max(4, Math.round(L.structureGrid));
  const blocks = coverBlocks(renderRgb, { grid: G });
  const isWater = style ? (r, g, b) => pixelIsStyleWater(style, r, g, b) : pixelIsIso3dWater;
  const waterPx = new Uint32Array(G * G);
  const greenPx = new Uint32Array(G * G);
  const totalPx = new Uint32Array(G * G);
  for (let y = 0; y < H; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / H));
    for (let x = 0; x < W; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / W));
      const i = (y * W + x) * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const bi = by * G + bx;
      totalPx[bi]++;
      if (isWater(r, g, b)) waterPx[bi]++;
      else if (pixelIsForest(r, g, b)) greenPx[bi]++;
    }
  }
  const structure = new Uint8Array(G * G);
  let structureBlocks = 0;
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      const i = by * G + bx;
      const o = i * COVER_FLOATS;
      const mr = blocks.data[o], mg = blocks.data[o + 1], mb = blocks.data[o + 2];
      const cv = blocks.data[o + 4];
      const n = totalPx[i] || 1;
      const wShare = waterPx[i] / n;
      const gShare = greenPx[i] / n;
      let maskWater = 0;
      if (waterMask && maskWidth && maskHeight) {
        let sum = 0, cnt = 0;
        const y0 = Math.floor((by * H) / G), y1 = Math.ceil(((by + 1) * H) / G);
        const x0 = Math.floor((bx * W) / G), x1 = Math.ceil(((bx + 1) * W) / G);
        for (let y = y0; y < y1; y++) {
          const my = Math.min(maskHeight - 1, Math.floor((y * maskHeight) / H));
          for (let x = x0; x < x1; x++) {
            const mx = Math.min(maskWidth - 1, Math.floor((x * maskWidth) / W));
            if (waterMask[my * maskWidth + mx] > 0) sum++;
            cnt++;
          }
        }
        maskWater = cnt ? sum / cnt : 0;
      }
      const blockWater = wShare >= L.waterShareMax || maskWater >= 0.5;
      const blockGreen = !blockWater && (mg >= mr + 5 && mg >= mb + 12 || gShare >= L.greenShareMin);
      let naturalBarren = false;
      if (terrainKind === "barren" && !blockWater && !blockGreen) {
        const ml = 0.299 * mr + 0.587 * mg + 0.114 * mb;
        const chroma = Math.max(mr, mg, mb) - Math.min(mr, mg, mb);
        naturalBarren = (mr >= mg + 4 && mg >= mb + 6 && mr >= 85 && ml <= 238) ||
          (mb >= mr + 4 && ml >= 55 && ml <= 205) ||
          (ml >= 195 && chroma <= 30);
      }
      if (!blockWater && !blockGreen && !naturalBarren && cv >= RENDER_FOREST_CV_MIN) {
        structure[i] = 1;
        structureBlocks++;
      }
    }
  }
  const seen = new Uint8Array(G * G);
  const stack = new Int32Array(G * G);
  const regions = [];
  for (let s = 0; s < G * G; s++) {
    if (!structure[s] || seen[s]) continue;
    let top = 0, size = 0, sx = 0, sy = 0;
    stack[top++] = s;
    seen[s] = 1;
    while (top) {
      const p = stack[--top];
      const x = p % G, y = (p / G) | 0;
      size++;
      sx += x; sy += y;
      if (x > 0 && structure[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < G - 1 && structure[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && structure[p - G] && !seen[p - G]) { seen[p - G] = 1; stack[top++] = p - G; }
      if (y < G - 1 && structure[p + G] && !seen[p + G]) { seen[p + G] = 1; stack[top++] = p + G; }
    }
    if (size >= Math.max(1, Math.round(L.minRegionBlocks))) {
      regions.push({ blocks: size, cx: +(sx / size / G).toFixed(3), cy: +(sy / size / G).toFixed(3) });
    }
  }
  regions.sort((a, b) => b.blocks - a.blocks);
  return {
    grid: G,
    structureBlocks,
    structureFrac: +(structureBlocks / (G * G)).toFixed(4),
    regions: regions.length,
    largestRegionBlocks: regions.length ? regions[0].blocks : 0,
    topRegions: regions.slice(0, 5),
    structureMask: structure,
  };
}

export function evaluateIso3dPureTerrainGate({
  renderRgb,
  floorRefRgb = null,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  terrainKind = null,
  limits = {},
  structureLimits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-pure-terrain-gate: renderRgb required");
  const unrendered = evaluateIso3dUnrenderedGate({
    renderRgb,
    floorRefRgb,
    waterMask,
    maskWidth,
    maskHeight,
    style,
    limits,
  });
  const structures = detectIso3dConnectedStructures(renderRgb, {
    waterMask,
    maskWidth,
    maskHeight,
    style,
    terrainKind,
    limits: structureLimits,
  });
  const structureClean = structures.regions === 0;
  const ok = unrendered.ok !== false && structureClean;
  const reasons = [];
  if (!structureClean) reasons.push("structure-region-detected");
  if (unrendered.ok === false) reasons.push(...(unrendered.failures || ["FAIL_UNRENDERED"]));
  return {
    ok,
    style,
    terrainKind: terrainKind || "default",
    failures: ok ? [] : ["FAIL_UNRENDERED"],
    reasons,
    structureClean,
    structures: {
      grid: structures.grid,
      structureBlocks: structures.structureBlocks,
      structureFrac: structures.structureFrac,
      regions: structures.regions,
      largestRegionBlocks: structures.largestRegionBlocks,
      topRegions: structures.topRegions,
    },
    unrendered,
  };
}
