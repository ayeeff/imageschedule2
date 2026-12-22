// scripts/lib/iso3d_tier_proxy.mjs
//
// v24 deterministic proxy plates for the four intermediate tileset tiers plus
// the zero-structure pure terrain plate. Every builder is pure RGB (no
// network, no paid call), deterministic for identical input, and reuses the
// base-tile analysis masks from lib/iso3d_tile_proxy.mjs.
//   SUBURBAN_LOWRISE        unmerged footprint polygons, thin dark ink outline,
//                           1-2 story extrusion clamped by sqrt(area), neutral
//                           low-contrast ground with olive yard/roadside cues
//   URBAN_MIDRISE_GRID      16x16 block perimeter massing, 2-6 story stepped
//                           luminance bands, flat suppressed courtyards, clean
//                           street-canyon troughs, neutral greyscale/AO
//   MIXED_WATERFRONT_CANAL  hard-clipped flat water plane, footprints touching
//                           water erased, kept boxes on land only, 2-4 px
//                           seawall/embankment ink contour
//   PURE_WATER_OPEN_TERRAIN deterministic palette plate with zero structures
//                           and a border-zeroing collar
import { detHash2, ISO3D_DETERMINISTIC_DEFAULTS, renderIso3dDeterministicRgb } from "./iso3d_deterministic.mjs";
import { applyIso3dSemanticColorRgb, assertIso3dProxyShapes, ISO3D_SEMANTIC_DEFAULT_STYLE } from "./iso3d_semantic_color.mjs";

export const ISO3D_TIER_PROXY_DEFAULTS = Object.freeze({
  // Suburban
  outlinePx: 2,
  suburbanStoryTwoMinFrac: 0.035,
  suburbanMaxStories: 2,
  suburbanStoryPx: 3,
  suburbanGrassRingPx: 6,
  suburbanOliveRgb: Object.freeze([104, 116, 84]),
  suburbanGroundTone: 152,
  suburbanRoofTone: 198,
  suburbanWallTone: 164,
  suburbanInkRgb: Object.freeze([38, 42, 46]),
  // Midrise
  midriseBlockGrid: 16,
  midriseBlockBuiltMin: 0.10,
  midriseInsetFrac: 0.14,
  midriseMinStories: 2,
  midriseMaxStories: 6,
  midrisePerimeterFrac: 0.34,
  // v26 lowered band contrast so block massing reads as silhouettes/troughs
  // instead of a high-contrast checkerboard.
  midriseStoryLow: 104,
  midriseStoryHigh: 178,
  midriseCourtyardTone: 164,
  midriseGroundTone: 148,
  midriseStreetTone: 92,
  midriseWaterTone: 196,
  midriseGreenTone: 162,
  // Waterfront
  waterfrontWaterTone: 174,
  waterfrontLandTone: 150,
  waterfrontSeawallPx: 3,
  waterfrontSeawallRgb: Object.freeze([36, 40, 44]),
  waterfrontRoofTone: 200,
  waterfrontWallTone: 164,
  waterfrontInkRgb: Object.freeze([42, 46, 50]),
  waterfrontMaxStories: 4,
  // Logistics / industrial port
  logisticsGroundTone: 138,
  logisticsApronTone: 126,
  logisticsRoofTone: 190,
  logisticsWallTone: 156,
  logisticsInkRgb: Object.freeze([42, 46, 50]),
  // v25 semantic source colors: flat blue water, park/forest green, dark gray
  // road/path lines so the AI renderer receives color + road cues on the plate.
  logisticsWaterRgb: Object.freeze([116, 160, 198]),
  logisticsGreenRgb: Object.freeze([108, 148, 94]),
  logisticsRoadRgb: Object.freeze([84, 88, 94]),
  logisticsMaxStories: 2,
  logisticsStoryPx: 3,
  logisticsApronPadPx: 8,
  logisticsContainerTone: 112,
  // Institutional campus
  campusGroundTone: 150,
  campusLawnRgb: Object.freeze([112, 128, 96]),
  campusWaterRgb: Object.freeze([116, 160, 198]),
  campusGreenRgb: Object.freeze([112, 152, 98]),
  campusRoadRgb: Object.freeze([104, 108, 112]),
  campusRoofTone: 192,
  campusWallTone: 160,
  campusInkRgb: Object.freeze([40, 44, 48]),
  campusCourtTone: 168,
  campusMaxStories: 4,
  campusStoryPx: 3,
  campusLawnRingPx: 7,
  campusMinCourtSidePx: 28,
  // Historic row lowrise
  historicGroundTone: 146,
  historicWaterRgb: Object.freeze([116, 160, 198]),
  historicGreenRgb: Object.freeze([112, 150, 96]),
  historicRoadRgb: Object.freeze([96, 100, 104]),
  historicRoofTone: 196,
  historicWallTone: 162,
  historicInkRgb: Object.freeze([38, 42, 46]),
  historicMaxStories: 3,
  historicStoryPx: 3,
  historicOutlinePx: 2,
  // Water-dominant archipelago
  archipelagoWaterRgb: Object.freeze([116, 160, 198]),
  archipelagoLandRgb: Object.freeze([162, 158, 148]),
  archipelagoGreenRgb: Object.freeze([112, 150, 96]),
  archipelagoRoadRgb: Object.freeze([88, 92, 98]),
  archipelagoRoofTone: 196,
  archipelagoWallTone: 162,
  archipelagoInkRgb: Object.freeze([36, 40, 44]),
  archipelagoMaxStories: 4,
  archipelagoOutlinePx: 2,
  archipelagoSeawallPx: 3,
  // Pure terrain
  pureBorderCollarPx: 24,
  pureGrid: 16,
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

// v25 semantic lock: applied after the greyscale/AO geometry pass and before
// returning. BUILT_MASK pixels are skipped so roofs/walls/ink boxes keep their
// tones; VEG_MASK and WATER_MASK take the style hue with value/sat modulation.
function finalizeSemanticPlate({ out, W, H, masks, stats, style, options = {} }) {
  assertIso3dProxyShapes({ rawLength: out.length, width: W, height: H, masks, label: "iso3d-tier-proxy" });
  const locked = applyIso3dSemanticColorRgb({
    data: out,
    width: W,
    height: H,
    masks: { water: masks.water, green: masks.green, building: masks.building },
    style,
    options: {
      preserveWaterLuma: options.preserveWaterLuma === true,
      preserveGreenLuma: options.preserveGreenLuma !== false,
    },
  });
  return {
    data: locked.data,
    width: W,
    height: H,
    masks: { ...masks, width: W, height: H },
    stats: {
      ...stats,
      style: locked.stats.semanticColorStyle,
      geometryStyleNeutral: true,
      styleNeutral: stats && typeof stats.styleNeutral === "boolean" ? stats.styleNeutral : true,
      semanticColorLocked: true,
      semanticColorStyle: locked.stats.semanticColorStyle,
      semanticStyleModulated: locked.stats.semanticStyleModulated,
      greenPixels: locked.stats.semanticGreenPixels,
      waterPixels: locked.stats.semanticWaterPixels,
      greenRgb: locked.stats.greenRgb,
      waterRgb: locked.stats.waterRgb,
      greenHue: locked.stats.greenHue,
      waterHue: locked.stats.waterHue,
      greenSat: locked.stats.greenSat,
      waterSat: locked.stats.waterSat,
    },
  };
}

function outlinePxFor(basePx, scale, options = {}) {
  const downscale = Math.max(1, Number(options.outputDownscale) || 1);
  return Math.max(1, Math.round(basePx * Math.max(0.5, scale) * downscale));
}

function smooth2(x, y, period, seed) {
  const px = x / period, py = y / period;
  const gx = Math.floor(px), gy = Math.floor(py);
  const fx = px - gx, fy = py - gy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = detHash2(gx, gy, seed), b = detHash2(gx + 1, gy, seed);
  const c = detHash2(gx, gy + 1, seed), d = detHash2(gx + 1, gy + 1, seed);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v;
}

function fillRgb(out, p, r, g, b) {
  const i = p * 3;
  out[i] = clampByte(r); out[i + 1] = clampByte(g); out[i + 2] = clampByte(b);
}

function markRect(mask, W, H, x0, y0, x1, y1, value = 1) {
  const ax0 = Math.max(0, Math.floor(x0)), ay0 = Math.max(0, Math.floor(y0));
  const ax1 = Math.min(W, Math.ceil(x1)), ay1 = Math.min(H, Math.ceil(y1));
  for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++) mask[y * W + x] = value;
}

function interfaceBand(water, W, H, radius) {
  const band = new Uint8Array(W * H);
  const boundary = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const w = water[p] > 0;
      const l = x > 0 && water[p - 1] === 0 || x < W - 1 && water[p + 1] === 0
        || y > 0 && water[p - W] === 0 || y < H - 1 && water[p + W] === 0;
      if (w && l) boundary[p] = 1;
    }
  }
  const r = Math.max(0, Math.round(radius));
  let boundaryPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!boundary[p]) continue;
      boundaryPixels++;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > r) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          band[yy * W + xx] = 1;
        }
      }
    }
  }
  return { band, boundaryPixels };
}

function boundaryBand(water, W, H, width) {
  const band = new Uint8Array(W * H);
  const nx = new Uint8Array(W * H);
  const ny = new Uint8Array(W * H);
  let boundaryPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p] > 0) {
        if (x > 0 && water[p - 1] === 0) { nx[p] = -1; ny[p] = 0; boundaryPixels++; }
        else if (x < W - 1 && water[p + 1] === 0) { nx[p] = 1; ny[p] = 0; boundaryPixels++; }
        else if (y > 0 && water[p - W] === 0) { nx[p] = 0; ny[p] = -1; boundaryPixels++; }
        else if (y < H - 1 && water[p + W] === 0) { nx[p] = 0; ny[p] = 1; boundaryPixels++; }
      }
    }
  }
  const w = Math.max(1, Math.round(width));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p] === 0) continue;
      if (nx[p] === 0 && ny[p] === 0) continue;
      for (let k = 0; k < w; k++) {
        const xx = x + nx[p] * k, yy = y + ny[p] * k;
        if (xx < 0 || xx >= W || yy < 0 || yy >= H) break;
        const q = yy * W + xx;
        if (water[q] === 0) break;
        band[q] = 1;
      }
    }
  }
  return { band, boundaryPixels };
}

// v25 land-side seawall/embankment band: dilate from water into land only for
// `width` px so the water plane itself stays flat and ink-free.
function landSeawallBand(water, W, H, width) {
  const N = W * H;
  const w = Math.max(1, Math.min(4, Math.round(width)));
  let boundaryPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!water[p]) continue;
      if ((x > 0 && !water[p - 1]) || (x < W - 1 && !water[p + 1]) || (y > 0 && !water[p - W]) || (y < H - 1 && !water[p + W])) boundaryPixels++;
    }
  }
  let reach = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (water[p]) reach[p] = 1;
  const band = new Uint8Array(N);
  for (let k = 1; k <= w; k++) {
    const next = Uint8Array.from(reach);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (reach[p] || water[p]) continue;
        const adj = (x > 0 && reach[p - 1]) || (x < W - 1 && reach[p + 1]) || (y > 0 && reach[p - W]) || (y < H - 1 && reach[p + W]);
        if (!adj) continue;
        next[p] = 1;
        band[p] = 1;
      }
    }
    reach = next;
  }
  return { band, boundaryPixels, width: w };
}

// ---------------------------------------------------------------------------
// SUBURBAN_LOWRISE
// ---------------------------------------------------------------------------
export function buildIso3dSuburbanProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const boxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const dark = analysis.dark || new Uint8Array(N);
  const cream = analysis.cream || new Uint8Array(N);
  const seed = 0x5b41c3;
  const scale = W / 1024;
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const grassCue = new Uint8Array(N);
  const groundTone = O.suburbanGroundTone;

  // 1) Neutral low-contrast ground plane (R=G=B), subtle deterministic drift.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      let tone = groundTone + (smooth2(x, y, Math.max(8, 96 * scale), seed) - 0.5) * 7;
      tone += (detHash2(x, y, seed ^ 0x31) - 0.5) * 3;
      if (water[p]) tone = 196;
      if (green[p] && !water[p]) tone -= 18;
      fillRgb(out, p, tone, tone, tone);
    }
  }

  // 2) Subtle olive/grass edge cues anchored strictly to yard rings around
  // each footprint and to neutral roadside/dark ground bands (never open land).
  const olive = O.suburbanOliveRgb;
  const ringPx = Math.max(2, Math.round(O.suburbanGrassRingPx * Math.max(0.5, scale)));
  let grassCuePixels = 0;
  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor(box.x) - ringPx), y0 = Math.max(0, Math.floor(box.y) - ringPx);
    const x1 = Math.min(W, Math.ceil(box.x + box.w) + ringPx), y1 = Math.min(H, Math.ceil(box.y + box.h) + ringPx);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const p = y * W + x;
        if (water[p]) continue;
        const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
        if (inside) continue;
        const h = detHash2(x, y, seed ^ 0x6a2f);
        const density = 0.34 * (0.55 + 0.45 * smooth2(x, y, Math.max(4, 24 * scale), seed ^ 0x7b30));
        if (h > density) continue;
        const a = 0.34 + 0.32 * detHash2(x + 3, y + 5, seed ^ 0x8c41);
        fillRgb(out, p,
          out[p * 3] * (1 - a) + olive[0] * a,
          out[p * 3 + 1] * (1 - a) + olive[1] * a,
          out[p * 3 + 2] * (1 - a) + olive[2] * a);
        grassCue[p] = 1;
        grassCuePixels++;
      }
    }
  }
  // Roadside cues: neutral low-saturation ground strips (asphalt/kerb band)
  // derived from the source tile, excluding buildings/water/green/cream.
  const roadCand = new Uint8Array(N);
  let roadCandCount = 0;
  for (let p = 0; p < N; p++) {
    if (water[p] || green[p] || dark[p] || cream[p]) continue;
    const i = p * 3, r = raw[i], g = raw[i + 1], b = raw[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (l >= 90 && l <= 190 && mx - mn < 26) { roadCand[p] = 1; roadCandCount++; }
  }
  if (roadCandCount > 0 && roadCandCount < N * 0.5) {
    const rad = Math.max(1, Math.round(2 * Math.max(0.5, scale)));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!roadCand[p]) continue;
        // roadside flecks sit in the immediate kerb strip next to the road
        for (let dy = -rad; dy <= rad; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -rad; dx <= rad; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            const q = yy * W + xx;
            if (water[q] || grassCue[q]) continue;
            if (detHash2(xx, yy, seed ^ 0x9d52) > 0.10) continue;
            const a = 0.26 + 0.20 * detHash2(xx + 1, yy + 2, seed ^ 0xae63);
            fillRgb(out, q,
              out[q * 3] * (1 - a) + olive[0] * a,
              out[q * 3 + 1] * (1 - a) + olive[1] * a,
              out[q * 3 + 2] * (1 - a) + olive[2] * a);
            grassCue[q] = 1;
            grassCuePixels++;
          }
        }
      }
    }
  }

  // 3) Individual unmerged footprint polygons: each box is one detached
  // low-rise house; roofs are never merged into compounds. Extrusion is 1-2
  // stories clamped proportionally to sqrt(area).
  const ink = O.suburbanInkRgb;
  const outline = outlinePxFor(O.outlinePx, scale, O);
  const storyTwoMin = Math.max(1.5, O.suburbanStoryTwoMinFrac * W);
  const storyPx = Math.max(1, Math.round(O.suburbanStoryPx * Math.max(0.5, scale)));
  let storiesMin = Infinity, storiesMax = 0, storiesSum = 0, buildingsDrawn = 0;
  const roofRectMask = new Uint8Array(N);
  for (let bi = 0; bi < boxes.length; bi++) {
    const box = boxes[bi];
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w)));
    const bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    if (bw < 1 || bh < 1) continue;
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(Math.round(O.suburbanMaxStories), Math.round(Math.sqrt(area) / storyTwoMin)));
    storiesMin = Math.min(storiesMin, stories); storiesMax = Math.max(storiesMax, stories);
    storiesSum += stories;
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.06));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const roofVariant = (detHash2(bx, by, seed ^ 0xb174) - 0.5) * 16;
    const roofTone = O.suburbanRoofTone + roofVariant;
    const wallTone = O.suburbanWallTone + roofVariant * 0.5;
    const off = stories * storyPx;
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    // wall / footprint body
    for (let y = fy0; y < fy1; y++) {
      for (let x = fx0; x < fx1; x++) {
        const p = y * W + x;
        if (water[p]) continue;
        fillRgb(out, p, wallTone, wallTone, wallTone);
        building[p] = 1;
      }
    }
    // extruded roof plane (shifted up-left by stories * storyPx)
    for (let y = ry0; y < ry1; y++) {
      for (let x = rx0; x < rx1; x++) {
        const p = y * W + x;
        if (water[p]) continue;
        const shade = (x - rx0 + (ry1 - 1 - y)) * 0.12;
        const tone = roofTone + shade;
        fillRgb(out, p, tone, tone, tone);
        building[p] = 1;
        roofRectMask[p] = 1;
      }
    }
    // thin dark-ink outlines (footprint + roof), kept strictly per box
    const strokeRect = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
          if (!onEdge) continue;
          const p = y * W + x;
          if (water[p]) continue;
          fillRgb(out, p, ink[0], ink[1], ink[2]);
        }
      }
    };
    strokeRect(rx0, ry0, rx1, ry1);
    strokeRect(fx0, fy0, fx1, fy1);
    buildingsDrawn++;
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), building, grassCue, roof: roofRectMask, shoreline: boundaryBand(water, W, H, 2).band, width: W, height: H },
    stats: {
      deterministic: true,
      mandatory: true,
      proxyMode: "suburban_lowrise_proxy",
      tier: "SUBURBAN_LOWRISE",
      styleNeutral: true,
      paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length,
      buildingsDrawn,
      mergedCompounds: 0,
      storiesMin: buildingsDrawn ? storiesMin : 0,
      storiesMax,
      storiesMean: buildingsDrawn ? +(storiesSum / buildingsDrawn).toFixed(2) : 0,
      storyMaxClamp: Math.round(O.suburbanMaxStories),
      outlinePx: outline,
      grassCuePixels,
      grassCueAnchored: true,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0,
      denseUrban: false,
      groundTone: Math.round(groundTone),
    },
  });
}

// ---------------------------------------------------------------------------
// URBAN_MIDRISE_GRID
// ---------------------------------------------------------------------------
export function buildIso3dMidriseProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const st = analysis.stats || {};
  const dense = st.denseUrban === true || st.mode === "dense";
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  // v26 strict BUILT_MASK source: block activation and massing pixels are
  // gated by the source built mask (fallback to legacy roof masks if absent).
  const builtMask = analysis.building && analysis.building.length >= N
    ? analysis.building
    : (analysis.builtMask && analysis.builtMask.length >= N ? analysis.builtMask : null);
  const builtPix = builtMask || (dense ? (analysis.cream || new Uint8Array(N)) : (analysis.dark || new Uint8Array(N)));
  // v26 street troughs follow the source road mask when present (faithful
  // street network, no synthetic repeating lattice); synthetic fixtures with
  // no road mask fall back to the block-gap trough lattice.
  const roadMask = analysis.road && analysis.road.length >= N ? analysis.road : null;
  let roadMaskPixels = 0;
  if (roadMask) for (let p = 0; p < N; p++) if (roadMask[p]) roadMaskPixels++;
  const useRoadMaskForStreets = roadMask != null && roadMaskPixels >= Math.max(16, N * 0.01);
  const G = Math.max(4, Math.round(O.midriseBlockGrid));
  // Rectangular-safe block grid: dual tiles (e.g. 1024x512) use bsX/bsY so
  // the massing never spills past the source height.
  const bsX = W / G, bsY = H / G;
  const bs = Math.min(bsX, bsY);
  const seed = 0x6c52d4;
  const scale = W / 1024;
  // Built share per block on the gate block grid.
  const share = new Float32Array(G * G);
  const count = new Uint32Array(G * G);
  for (let y = 0; y < H; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / H));
    for (let x = 0; x < W; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / W));
      const i = by * G + bx;
      count[i]++;
      if (builtPix[y * W + x]) share[i]++;
    }
  }
  for (let i = 0; i < G * G; i++) share[i] = count[i] ? share[i] / count[i] : 0;
  const density = new Float32Array(G * G);
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = by + dy;
        if (yy < 0 || yy >= G) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = bx + dx;
          if (xx < 0 || xx >= G) continue;
          s += share[yy * G + xx]; n++;
        }
      }
      density[by * G + bx] = n ? s / n : 0;
    }
  }
  const built = new Uint8Array(G * G);
  const stories = new Uint8Array(G * G);
  let builtBlocks = 0;
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      const i = by * G + bx;
      // v26: gate block activation strictly by BUILT_MASK share (no neighbor
      // density spill) so blocks without source buildings never become a
      // uniform checkerboard over streets and parks.
      if (share[i] < O.midriseBlockBuiltMin) continue;
      built[i] = 1;
      builtBlocks++;
      const jitter = (detHash2(bx, by, seed ^ 0x1a27) - 0.5) * 0.8;
      const s = Math.round(2 + density[i] * 4 + jitter);
      stories[i] = Math.max(O.midriseMinStories, Math.min(O.midriseMaxStories, s));
    }
  }
  const inset = Math.max(1, Math.round(bs * O.midriseInsetFrac));
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const street = new Uint8Array(N);
  const intersections = new Uint8Array(N);
  const courtyard = new Uint8Array(N);
  let streetPixels = 0, intersectionPixels = 0, buildingPixels = 0, courtyardSuppressed = 0, bandPixels = 0;
  let storiesMin = Infinity, storiesMax = 0, storiesSum = 0;
  const storyLow = O.midriseStoryLow, storyHigh = O.midriseStoryHigh;
  for (let y = 0; y < H; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / H));
    const cy0 = by * bsY, cy1 = (by + 1) * bsY;
    const localY = y - cy0;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) { fillRgb(out, p, O.midriseWaterTone, O.midriseWaterTone, O.midriseWaterTone); continue; }
      if (green[p]) { fillRgb(out, p, O.midriseGreenTone, O.midriseGreenTone, O.midriseGreenTone); continue; }
      const bx = Math.min(G - 1, Math.floor((x * G) / W));
      const bi = by * G + bx;
      const groundTone = O.midriseGroundTone + (smooth2(x, y, Math.max(8, 88 * scale), seed ^ 0x2b38) - 0.5) * 6;
      if (!built[bi]) {
        // v26: blocks without BUILT_MASK content stay continuous neutral
        // ground (no grid, no street lattice over parks/open land).
        fillRgb(out, p, groundTone, groundTone, groundTone);
        continue;
      }
      const cx0 = bx * bsX, cx1 = (bx + 1) * bsX;
      const localX = x - cx0;
      const gapX = localX < inset || localX >= bsX - inset;
      const gapY = localY < inset || localY >= bsY - inset;
      if (gapX || gapY) {
        if (useRoadMaskForStreets && !roadMask[p]) {
          fillRgb(out, p, groundTone, groundTone, groundTone);
          continue;
        }
        street[p] = 1; streetPixels++;
        const isIntersection = gapX && gapY;
        if (isIntersection) { intersections[p] = 1; intersectionPixels++; }
        // clean street-canyon trough: darker near block edges, neutral grey
        const gx = gapX ? Math.min(localX, (bsX - inset) - localX) : inset;
        const gy = gapY ? Math.min(localY, (bsY - inset) - localY) : inset;
        const depth = Math.max(0, Math.min(1, Math.min(gx, gy) / Math.max(1, inset)));
        const tone = O.midriseStreetTone + depth * 14;
        fillRgb(out, p, tone, tone, tone);
        continue;
      }
      // v26 strict BUILT_MASK gating: the massing pattern only paints pixels
      // inside BUILT_MASK; non-built pixels inside an active block stay
      // low-contrast ground so VEG/WATER polygons remain intact.
      if (!builtPix[p]) {
        fillRgb(out, p, groundTone, groundTone, groundTone);
        continue;
      }
      // Block-level perimeter massing with stepped luminance bands.
      const rx0 = cx0 + inset, ry0 = cy0 + inset, rx1 = cx1 - inset, ry1 = cy1 - inset;
      const rw = rx1 - rx0, rh = ry1 - ry0;
      const d = Math.min(x - rx0, rx1 - 1 - x, y - ry0, ry1 - 1 - y);
      const perim = Math.max(2, Math.round(Math.min(rw, rh) * O.midrisePerimeterFrac));
      if (d >= perim) {
        // Suppressed interior courtyard: flat neutral tone, no noise or lines.
        fillRgb(out, p, O.midriseCourtyardTone, O.midriseCourtyardTone, O.midriseCourtyardTone);
        courtyard[p] = 1;
        building[p] = 1;
        buildingPixels++;
        continue;
      }
      const s = Math.max(O.midriseMinStories, stories[bi]);
      const step = Math.max(1, perim / s);
      const band = Math.min(s - 1, Math.floor(d / step));
      const t = s > 1 ? band / (s - 1) : 1;
      let tone = storyLow + (storyHigh - storyLow) * t;
      // Stepped band boundary crispening + south/east AO shadow.
      const boundary = Math.abs(d - (band + 1) * step) < 0.75 && band < s - 1;
      if (boundary) tone *= 0.82;
      const ao = 1 - 0.16 * Math.max(0, Math.min(1, (x - rx0) / Math.max(1, rw) * 0.45 + (y - ry0) / Math.max(1, rh) * 0.55));
      tone *= ao;
      fillRgb(out, p, tone, tone, tone);
      building[p] = 1;
      buildingPixels++;
      bandPixels++;
    }
  }
  for (let i = 0; i < G * G; i++) {
    if (!built[i]) continue;
    storiesMin = Math.min(storiesMin, stories[i]);
    storiesMax = Math.max(storiesMax, stories[i]);
    storiesSum += stories[i];
    courtyardSuppressed++;
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), building, street, intersections, courtyard, shoreline: boundaryBand(water, W, H, 2).band, width: W, height: H },
    stats: {
      deterministic: true,
      mandatory: true,
      proxyMode: "midrise_grid_proxy",
      tier: "URBAN_MIDRISE_GRID",
      styleNeutral: true,
      paletteSource: "neutral",
      width: W, height: H,
      blockGrid: G,
      blockSize: +bs.toFixed(2),
      blockSizeX: +bsX.toFixed(2),
      blockSizeY: +bsY.toFixed(2),
      builtBlocks,
      massingGatedByBuiltMask: true,
      streetSource: useRoadMaskForStreets ? "road-mask" : "block-gap",
      footprintBoxes: st.boxes || 0,
      buildingsDrawn: builtBlocks,
      storiesMin: builtBlocks ? storiesMin : 0,
      storiesMax,
      storiesMean: builtBlocks ? +(storiesSum / builtBlocks).toFixed(2) : 0,
      storyBandMin: O.midriseMinStories,
      storyBandMax: O.midriseMaxStories,
      courtyardSuppressedBlocks: courtyardSuppressed,
      courtyardPixels: courtyard.reduce((n, v) => n + (v ? 1 : 0), 0),
      streetPixels,
      intersectionPixels,
      buildingPixels,
      bandPixels,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: builtBlocks, tower: 0 },
      towerCount: 0,
      denseUrban: dense,
    },
  });
}

// ---------------------------------------------------------------------------
// MIXED_WATERFRONT_CANAL
// ---------------------------------------------------------------------------
export function buildIso3dWaterfrontProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const boxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const seed = 0x7d63e5;
  const scale = W / 1024;
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const land = new Uint8Array(N);
  let landPixels = 0, waterPixels = 0;

  // 1) Hard-clipped water/land split. Water is a flat neutral plane (no cyan
  // or pastel pre-tint, no ripple texture in the proxy).
  const waterTone = O.waterfrontWaterTone;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) {
        fillRgb(out, p, waterTone, waterTone, waterTone);
        waterPixels++;
      } else {
        land[p] = 1;
        landPixels++;
        let tone = O.waterfrontLandTone + (smooth2(x, y, Math.max(8, 104 * scale), seed ^ 0x3c49) - 0.5) * 6;
        if (green[p]) tone -= 14;
        fillRgb(out, p, tone, tone, tone);
      }
    }
  }

  // 2) Coastal footprints: only boxes fully under water are erased; shoreline
  // boxes are kept and clipped to land (ink outline drawn last on landing
  // pixels) so a strip with a few tiny coastal boxes never collapses into an
  // empty grey water bar.
  const boxWaterFrac = (box) => {
    const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(W, Math.ceil(box.x + box.w)), y1 = Math.min(H, Math.ceil(box.y + box.h));
    let total = 0, wet = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { total++; if (water[y * W + x]) wet++; }
    return total ? wet / total : 1;
  };
  const ink = O.waterfrontInkRgb;
  const outline = outlinePxFor(2, scale, O);
  const maxStories = Math.round(O.waterfrontMaxStories);
  const storyMin = Math.max(1.5, 0.032 * W);
  let erased = 0, buildingsDrawn = 0, keptTouching = 0, storiesMaxSeen = 0, coastalClippedBoxes = 0;
  for (const box of boxes) {
    const wf = boxWaterFrac(box);
    if (wf >= 0.98) { erased++; continue; }
    if (wf > 0) coastalClippedBoxes++;
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w)));
    const bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(maxStories, Math.ceil(Math.sqrt(area) / storyMin)));
    storiesMaxSeen = Math.max(storiesMaxSeen, stories);
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.08));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const off = Math.max(1, Math.round(stories * 2.2 * Math.max(0.5, scale)));
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    let drew = false;
    const variant = (detHash2(bx, by, seed ^ 0x4d5a) - 0.5) * 14;
    const wallTone = O.waterfrontWallTone + variant * 0.5;
    const roofTone = O.waterfrontRoofTone + variant;
    for (let y = fy0; y < fy1; y++) {
      for (let x = fx0; x < fx1; x++) {
        const p = y * W + x;
        if (!land[p]) { keptTouching++; continue; }
        fillRgb(out, p, wallTone, wallTone, wallTone);
        building[p] = 1;
        drew = true;
      }
    }
    for (let y = ry0; y < ry1; y++) {
      for (let x = rx0; x < rx1; x++) {
        const p = y * W + x;
        if (!land[p]) { keptTouching++; continue; }
        const shade = (x - rx0 + (ry1 - 1 - y)) * 0.10;
        const tone = roofTone + shade;
        fillRgb(out, p, tone, tone, tone);
        building[p] = 1;
        drew = true;
      }
    }
    const stroke = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
          if (!onEdge) continue;
          const p = y * W + x;
          if (!land[p] || !building[p]) continue;
          fillRgb(out, p, ink[0], ink[1], ink[2]);
        }
      }
    };
    stroke(fx0, fy0, fx1, fy1);
    stroke(rx0, ry0, rx1, ry1);
    if (drew) buildingsDrawn++;
  }

  // 3) 2-4 px seawall / embankment ink contour along the hard water edge.
  // Drawn on the LAND side only so the water plane stays a hard-clipped flat
  // neutral plane with zero ink or cyan bleed on water pixels.
  const seawallWidth = Math.max(2, Math.min(4, Math.round(O.waterfrontSeawallPx)));
  let boundaryPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!water[p]) continue;
      if ((x > 0 && !water[p - 1]) || (x < W - 1 && !water[p + 1]) || (y > 0 && !water[p - W]) || (y < H - 1 && !water[p + W])) boundaryPixels++;
    }
  }
  let reach = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (water[p]) reach[p] = 1;
  const band = new Uint8Array(N);
  for (let k = 1; k <= seawallWidth; k++) {
    const next = Uint8Array.from(reach);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (reach[p] || water[p]) continue;
        const adj = (x > 0 && reach[p - 1]) || (x < W - 1 && reach[p + 1]) || (y > 0 && reach[p - W]) || (y < H - 1 && reach[p + W]);
        if (!adj) continue;
        next[p] = 1;
        band[p] = 1;
      }
    }
    reach = next;
  }
  let seawallPixels = 0;
  for (let p = 0; p < N; p++) {
    if (!band[p] || water[p]) continue;
    fillRgb(out, p, ink[0], ink[1], ink[2]);
    seawallPixels++;
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), land, green: Uint8Array.from(green), building, shoreline: band, seawall: band, width: W, height: H },
    stats: {
      deterministic: true,
      mandatory: true,
      proxyMode: "waterfront_canal_proxy",
      tier: "MIXED_WATERFRONT_CANAL",
      styleNeutral: true,
      paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length,
      buildingsDrawn,
      erasedFootprints: erased,
      erasedTouchingWater: erased,
      coastalClippedBoxes,
      clippedFootprintPixels: keptTouching,
      landPixels,
      waterTone: waterTone,
      waterFlat: true,
      seawallPx: seawallWidth,
      seawallPixels,
      boundaryPixels,
      storiesMax: storiesMaxSeen,
      outlinePx: outline,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0,
      denseUrban: false,
    },
  });
}

// ---------------------------------------------------------------------------
// PURE_WATER_OPEN_TERRAIN: deterministic palette-matched terrain/water plate
// with zero structures and a border-zeroing collar.
// ---------------------------------------------------------------------------
export function buildIso3dPureTerrainRgb({ raw, width, height, analysis, style, options = {} } = {}) {
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!style) throw new Error("iso3d-tier-proxy: style required for pure terrain");
  const water = analysis && analysis.water ? analysis.water : new Uint8Array(N);
  const green = analysis && analysis.green ? analysis.green : new Uint8Array(N);
  const buildingMask = new Uint8Array(N);
  const G = Math.max(4, Math.round(ISO3D_TIER_PROXY_DEFAULTS.pureGrid));
  const gridWater = { grid: G, data: new Uint8Array(G * G) };
  const zeroBuilt = { grid: G, data: new Uint8Array(G * G) };
  const zeroTrees = { grid: G, data: new Uint8Array(G * G) };
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      let sum = 0, cnt = 0;
      const y0 = Math.floor((by * H) / G), y1 = Math.floor(((by + 1) * H) / G);
      const x0 = Math.floor((bx * W) / G), x1 = Math.floor(((bx + 1) * W) / G);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { cnt++; if (water[y * W + x]) sum++; }
      if (cnt ? sum / cnt >= 0.5 : false) gridWater.data[by * G + bx] = 255;
    }
  }
  const collarRef = Math.round(Number(options.pureBorderCollarPx ?? ISO3D_TIER_PROXY_DEFAULTS.pureBorderCollarPx));
  const borderCollarPx = Math.max(2, Math.round(collarRef * (W / 1024)));
  const det = renderIso3dDeterministicRgb({
    rgb: { data: raw, width: W, height: H },
    style,
    builtMask: zeroBuilt,
    waterMask: gridWater,
    treeMask: zeroTrees,
    grid: G,
    size: W,
    options: {
      ...ISO3D_DETERMINISTIC_DEFAULTS,
      ...options,
      zeroStructures: true,
      borderCollarPx,
    },
  });
  return finalizeSemanticPlate({
    out: Buffer.from(det.data.buffer, det.data.byteOffset, det.data.byteLength),
    W, H, style,
    options: { ...(options || {}), preserveWaterLuma: true, preserveGreenLuma: true },
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), building: buildingMask, gridWater, width: W, height: H },
    stats: {
      ...det.stats,
      deterministic: true,
      mandatory: true,
      proxyMode: "deterministic_pure",
      tier: "PURE_WATER_OPEN_TERRAIN",
      style,
      paletteSource: "iso3d_det_palette",
      styleNeutral: false,
      width: W, height: H,
      zeroStructures: true,
      structures: 0,
      footprintBoxes: 0,
      buildingsDrawn: 0,
      towerCount: 0,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 },
      borderCollarPx,
      borderCollarRefPx: collarRef,
    },
  });
}
// ---------------------------------------------------------------------------
// v25 helpers
// ---------------------------------------------------------------------------
function majorityGridMask(mask, W, H, G, threshold = 0.5) {
  const data = new Uint8Array(G * G);
  for (let by = 0; by < G; by++) {
    const y0 = Math.floor((by * H) / G), y1 = Math.max(y0 + 1, Math.floor(((by + 1) * H) / G));
    for (let bx = 0; bx < G; bx++) {
      const x0 = Math.floor((bx * W) / G), x1 = Math.max(x0 + 1, Math.floor(((bx + 1) * W) / G));
      let sum = 0, cnt = 0;
      for (let y = y0; y < y1 && y < H; y++) for (let x = x0; x < x1 && x < W; x++) { cnt++; if (mask[y * W + x]) sum++; }
      if (cnt && sum / cnt >= threshold) data[by * G + bx] = 255;
    }
  }
  return { grid: G, data };
}

// ---------------------------------------------------------------------------
// FOREST_CANOPY: deterministic per-style canopy plate, zero built structures
// ---------------------------------------------------------------------------
export function buildIso3dForestProxyRgb({ raw, width, height, analysis, style, options = {} } = {}) {
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required for forest canopy");
  if (!style) throw new Error("iso3d-tier-proxy: style required for forest canopy");
  const G = Math.max(4, Math.round(ISO3D_TIER_PROXY_DEFAULTS.pureGrid));
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const gridWater = majorityGridMask(water, W, H, G, 0.5);
  const treeGrid = majorityGridMask(green, W, H, G, 0.28);
  const zeroBuilt = { grid: G, data: new Uint8Array(G * G) };
  const buildingMask = new Uint8Array(N);
  const collarRef = Math.round(Number(options.pureBorderCollarPx ?? ISO3D_TIER_PROXY_DEFAULTS.pureBorderCollarPx));
  const borderCollarPx = Math.max(2, Math.round(collarRef * (W / 1024)));
  const det = renderIso3dDeterministicRgb({
    rgb: { data: raw, width: W, height: H },
    style,
    builtMask: zeroBuilt,
    waterMask: gridWater,
    treeMask: treeGrid,
    grid: G,
    size: W,
    options: { ...ISO3D_DETERMINISTIC_DEFAULTS, ...options, zeroStructures: false, zeroBuilt: true, barrenMode: false, borderCollarPx },
  });
  return finalizeSemanticPlate({
    out: Buffer.from(det.data.buffer, det.data.byteOffset, det.data.byteLength),
    W, H, style,
    options: { ...(options || {}), preserveWaterLuma: true, preserveGreenLuma: true },
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), building: buildingMask, gridWater, treeGrid, width: W, height: H },
    stats: {
      ...det.stats,
      deterministic: true, mandatory: true,
      proxyMode: "deterministic_forest", tier: "FOREST_CANOPY",
      style, paletteSource: "iso3d_det_palette", styleNeutral: false,
      width: W, height: H,
      zeroStructures: true, zeroBuilt: true, fluxBypass: true,
      structures: 0, footprintBoxes: 0, buildingsDrawn: 0, towerCount: 0,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 },
      forestBlocks: det.stats.treeBlocks + det.stats.canopyBlocks,
      borderCollarPx, borderCollarRefPx: collarRef,
    },
  });
}

// ---------------------------------------------------------------------------
// BARREN_OPEN_TERRAIN: deterministic per-style barren terrain plate, zero
// structures, border collar, natural warm earth palette for the QA exemption.
// ---------------------------------------------------------------------------
export function buildIso3dBarrenProxyRgb({ raw, width, height, analysis, style, options = {} } = {}) {
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required for barren terrain");
  if (!style) throw new Error("iso3d-tier-proxy: style required for barren terrain");
  const G = Math.max(4, Math.round(ISO3D_TIER_PROXY_DEFAULTS.pureGrid));
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const gridWater = majorityGridMask(water, W, H, G, 0.5);
  const zeroBuilt = { grid: G, data: new Uint8Array(G * G) };
  const zeroTrees = { grid: G, data: new Uint8Array(G * G) };
  const buildingMask = new Uint8Array(N);
  const collarRef = Math.round(Number(options.pureBorderCollarPx ?? ISO3D_TIER_PROXY_DEFAULTS.pureBorderCollarPx));
  const borderCollarPx = Math.max(2, Math.round(collarRef * (W / 1024)));
  const det = renderIso3dDeterministicRgb({
    rgb: { data: raw, width: W, height: H },
    style,
    builtMask: zeroBuilt,
    waterMask: gridWater,
    treeMask: zeroTrees,
    grid: G,
    size: W,
    options: { ...ISO3D_DETERMINISTIC_DEFAULTS, ...options, zeroStructures: true, zeroBuilt: false, barrenMode: true, borderCollarPx },
  });
  return finalizeSemanticPlate({
    out: Buffer.from(det.data.buffer, det.data.byteOffset, det.data.byteLength),
    W, H, style,
    options: { ...(options || {}), preserveWaterLuma: true, preserveGreenLuma: true },
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), building: buildingMask, gridWater, width: W, height: H },
    stats: {
      ...det.stats,
      deterministic: true, mandatory: true,
      proxyMode: "deterministic_barren", tier: "BARREN_OPEN_TERRAIN",
      style, paletteSource: "iso3d_det_palette", styleNeutral: false,
      width: W, height: H,
      zeroStructures: true, zeroBuilt: false, barrenMode: true, terrainKind: "barren", fluxBypass: true,
      structures: 0, footprintBoxes: 0, buildingsDrawn: 0, towerCount: 0,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 },
      borderCollarPx, borderCollarRefPx: collarRef,
    },
  });
}

// ---------------------------------------------------------------------------
// LOGISTICS_INDUSTRIAL_PORT: low 1-2 story flat-shed massing, paved aprons,
// container/rail dashes, land-side seawall when a port, no towers or grid.
// ---------------------------------------------------------------------------
export function buildIso3dLogisticsProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const road = analysis.road || new Uint8Array(N);
  const rawBoxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const roofBoxes = Array.isArray(analysis.roofBoxes) && analysis.roofBoxes.length ? analysis.roofBoxes : rawBoxes;
  const boxes = roofBoxes.length ? roofBoxes : rawBoxes;
  const seed = 0x6a71c6;
  const scale = Math.max(0.5, W / 1024);
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const apron = new Uint8Array(N);
  const land = new Uint8Array(N);
  const waterRgb = O.logisticsWaterRgb, greenRgb = O.logisticsGreenRgb, roadRgb = O.logisticsRoadRgb;
  let landPixels = 0, waterPixels = 0, greenPixels = 0, roadPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) { fillRgb(out, p, waterRgb[0], waterRgb[1], waterRgb[2]); waterPixels++; continue; }
      land[p] = 1; landPixels++;
      if (green[p]) {
        const gv = (detHash2(x, y, seed ^ 0x2b10) - 0.5) * 6;
        fillRgb(out, p, greenRgb[0] + gv, greenRgb[1] + gv, greenRgb[2] + gv);
        greenPixels++; continue;
      }
      if (road[p]) {
        const rv = (detHash2(x, y, seed ^ 0x3b20) - 0.5) * 4;
        fillRgb(out, p, roadRgb[0] + rv, roadRgb[1] + rv, roadRgb[2] + rv);
        roadPixels++; continue;
      }
      let tone = O.logisticsGroundTone + (smooth2(x, y, Math.max(8, 96 * scale), seed ^ 0x3c11) - 0.5) * 6;
      tone += (detHash2(x, y, seed ^ 0x4d22) - 0.5) * 2.5;
      fillRgb(out, p, tone, tone, tone);
    }
  }
  const pad = Math.max(2, Math.round(O.logisticsApronPadPx * scale));
  let apronPixels = 0;
  for (const box of boxes) {
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w))), bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const ax0 = Math.max(0, bx - pad), ay0 = Math.max(0, by - pad);
    const ax1 = Math.min(W, bx + bw + pad), ay1 = Math.min(H, by + bh + pad);
    for (let y = ay0; y < ay1; y++) {
      for (let x = ax0; x < ax1; x++) {
        const p = y * W + x;
        if (water[p] || building[p] || road[p] || green[p]) continue;
        const t = (detHash2(x, y, seed ^ 0x5e33) - 0.5) * 4;
        fillRgb(out, p, O.logisticsApronTone + t, O.logisticsApronTone + t, O.logisticsApronTone + t);
        if (!apron[p]) { apron[p] = 1; apronPixels++; }
      }
    }
  }
  const ink = O.logisticsInkRgb;
  const outline = outlinePxFor(2, scale, O);
  const storyPx = Math.max(1, Math.round(O.logisticsStoryPx * scale));
  const maxStories = Math.round(O.logisticsMaxStories);
  const storyRef = Math.max(1.5, 0.04 * W);
  const largeMinArea = N * 0.0025;
  let buildingsDrawn = 0, largeRoofBoxes = 0, storiesMin = Infinity, storiesMax = 0, storiesSum = 0;
  for (const box of boxes) {
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w))), bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(maxStories, Math.round(Math.sqrt(area) / storyRef)));
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.05));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const variant = (detHash2(bx, by, seed ^ 0x6f44) - 0.5) * 14;
    const wallTone = O.logisticsWallTone + variant * 0.5;
    const roofTone = O.logisticsRoofTone + variant;
    const off = stories * storyPx;
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    let drew = false;
    for (let y = fy0; y < fy1; y++) for (let x = fx0; x < fx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      fillRgb(out, p, wallTone, wallTone, wallTone);
      building[p] = 1; drew = true;
    }
    for (let y = ry0; y < ry1; y++) for (let x = rx0; x < rx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      const tone = roofTone + (x - rx0 + (ry1 - 1 - y)) * 0.08;
      fillRgb(out, p, tone, tone, tone);
      building[p] = 1; drew = true;
    }
    const stroke = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
        if (!onEdge) continue;
        const p = y * W + x;
        if (water[p]) continue;
        fillRgb(out, p, ink[0], ink[1], ink[2]);
      }
    };
    stroke(rx0, ry0, rx1, ry1);
    stroke(fx0, fy0, fx1, fy1);
    if (drew) {
      buildingsDrawn++;
      if (area >= largeMinArea) largeRoofBoxes++;
      storiesMin = Math.min(storiesMin, stories);
      storiesMax = Math.max(storiesMax, stories);
      storiesSum += stories;
    }
  }
  // Linear container / rail yard dashes on open apron pixels only.
  let containerDashes = 0;
  const stepY = Math.max(3, Math.round(9 * scale)), stepX = Math.max(3, Math.round(8 * scale));
  const dashLen = Math.max(2, Math.round(4 * scale));
  for (let y = Math.max(1, stepY); y < H - 2; y += stepY) {
    for (let x = 1; x < W - dashLen - 1; x += stepX) {
      const p = y * W + x;
      if (!apron[p] || building[p] || water[p] || road[p] || green[p]) continue;
      if (detHash2(x, y, seed ^ 0x7a55) < 0.50) continue;
      const t = O.logisticsContainerTone + (detHash2(x + 2, y + 1, seed ^ 0x8b66) - 0.5) * 16;
      let okDash = true;
      for (let k = 0; k < dashLen; k++) {
        const q = p + k;
        if (water[q] || building[q] || !apron[q]) { okDash = false; break; }
      }
      if (!okDash) continue;
      for (let k = 0; k < dashLen; k++) {
        const q = p + k;
        fillRgb(out, q, t, t, t);
      }
      containerDashes++;
    }
  }
  const waterFrac = analysis.stats && Number.isFinite(analysis.stats.waterFrac) ? analysis.stats.waterFrac : waterPixels / Math.max(1, N);
  const port = waterFrac >= 0.15;
  let seawallPixels = 0, boundaryPixels = 0, seawallPx = 0;
  let band = new Uint8Array(N);
  if (port) {
    const sw = landSeawallBand(water, W, H, O.waterfrontSeawallPx);
    band = sw.band; boundaryPixels = sw.boundaryPixels; seawallPx = sw.width;
    for (let p = 0; p < N; p++) {
      if (!band[p] || water[p]) continue;
      fillRgb(out, p, ink[0], ink[1], ink[2]);
      seawallPixels++;
    }
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), land, green: Uint8Array.from(green), road: Uint8Array.from(road), building, apron, shoreline: band, seawall: band, width: W, height: H },
    stats: {
      deterministic: true, mandatory: true,
      proxyMode: "logistics_industrial_proxy", tier: "LOGISTICS_INDUSTRIAL_PORT",
      styleNeutral: true, paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length, buildingsDrawn, largeRoofBoxes,
      storiesMin: buildingsDrawn ? storiesMin : 0, storiesMax,
      storiesMean: buildingsDrawn ? +(storiesSum / buildingsDrawn).toFixed(2) : 0,
      storyMaxClamp: maxStories,
      port, waterFlat: port, waterRgb: [waterRgb[0], waterRgb[1], waterRgb[2]], waterPixels,
      landPixels, greenPixels, roadPixels, apronPixels,
      containerDashes, containerRows: containerDashes,
      seawallPx, seawallPixels, boundaryPixels,
      outlinePx: outline, groundTone: O.logisticsGroundTone,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0, denseUrban: false,
    },
  });
}

// ---------------------------------------------------------------------------
// INSTITUTIONAL_CAMPUS: unmerged large pavilions with internal courts, muted
// lawn cues anchored around pavilions, neutral ground, no towers/street walls.
// ---------------------------------------------------------------------------
export function buildIso3dCampusProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const road = analysis.road || new Uint8Array(N);
  const rawBoxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const roofBoxes = Array.isArray(analysis.roofBoxes) && analysis.roofBoxes.length ? analysis.roofBoxes : rawBoxes;
  const large = roofBoxes.filter((b) => (b.area || b.w * b.h) >= N * 0.0015);
  const boxes = large.length ? large : (roofBoxes.length ? roofBoxes : rawBoxes);
  const seed = 0x7b82d7;
  const scale = Math.max(0.5, W / 1024);
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const lawn = new Uint8Array(N);
  const courtyard = new Uint8Array(N);
  const waterRgb = O.campusWaterRgb, greenRgb = O.campusGreenRgb, roadRgb = O.campusRoadRgb;
  let landPixels = 0, waterPixels = 0, greenPixels = 0, roadPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) { fillRgb(out, p, waterRgb[0], waterRgb[1], waterRgb[2]); waterPixels++; continue; }
      landPixels++;
      if (green[p]) {
        const gv = (detHash2(x, y, seed ^ 0x2b21) - 0.5) * 6;
        fillRgb(out, p, greenRgb[0] + gv, greenRgb[1] + gv, greenRgb[2] + gv);
        greenPixels++; continue;
      }
      if (road[p]) {
        const rv = (detHash2(x, y, seed ^ 0x3b31) - 0.5) * 4;
        fillRgb(out, p, roadRgb[0] + rv, roadRgb[1] + rv, roadRgb[2] + rv);
        roadPixels++; continue;
      }
      let tone = O.campusGroundTone + (smooth2(x, y, Math.max(8, 100 * scale), seed ^ 0x3c21) - 0.5) * 6;
      tone += (detHash2(x, y, seed ^ 0x4d32) - 0.5) * 2.5;
      fillRgb(out, p, tone, tone, tone);
    }
  }
  const lawnRgb = O.campusLawnRgb;
  const ringPx = Math.max(2, Math.round(O.campusLawnRingPx * scale));
  let lawnCuePixels = 0;
  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor(box.x) - ringPx), y0 = Math.max(0, Math.floor(box.y) - ringPx);
    const x1 = Math.min(W, Math.ceil(box.x + box.w) + ringPx), y1 = Math.min(H, Math.ceil(box.y + box.h) + ringPx);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const p = y * W + x;
      if (water[p] || road[p]) continue;
      const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
      if (inside) continue;
      if (detHash2(x, y, seed ^ 0x6b43) > 0.34) continue;
      const a = 0.36 + 0.30 * detHash2(x + 3, y + 5, seed ^ 0x7c54);
      fillRgb(out, p,
        out[p * 3] * (1 - a) + lawnRgb[0] * a,
        out[p * 3 + 1] * (1 - a) + lawnRgb[1] * a,
        out[p * 3 + 2] * (1 - a) + lawnRgb[2] * a);
      lawn[p] = 1; lawnCuePixels++;
    }
  }
  const ink = O.campusInkRgb;
  const outline = outlinePxFor(2, scale, O);
  const storyPx = Math.max(1, Math.round(O.campusStoryPx * scale));
  const maxStories = Math.round(O.campusMaxStories);
  const storyRef = Math.max(1.5, 0.03 * W);
  const courtMin = Math.max(8, Math.round(O.campusMinCourtSidePx * scale));
  let buildingsDrawn = 0, courtyardPavilions = 0, storiesMin = Infinity, storiesMax = 0, storiesSum = 0;
  for (const box of boxes) {
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w))), bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(maxStories, Math.round(Math.sqrt(area) / storyRef)));
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.05));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const variant = (detHash2(bx, by, seed ^ 0x8d65) - 0.5) * 14;
    const wallTone = O.campusWallTone + variant * 0.5;
    const roofTone = O.campusRoofTone + variant;
    const off = stories * storyPx;
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    let drew = false;
    for (let y = fy0; y < fy1; y++) for (let x = fx0; x < fx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      fillRgb(out, p, wallTone, wallTone, wallTone);
      building[p] = 1; drew = true;
    }
    for (let y = ry0; y < ry1; y++) for (let x = rx0; x < rx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      const tone = roofTone + (x - rx0 + (ry1 - 1 - y)) * 0.08;
      fillRgb(out, p, tone, tone, tone);
      building[p] = 1; drew = true;
    }
    const rw = rx1 - rx0, rh = ry1 - ry0;
    if (rw >= courtMin && rh >= courtMin) {
      const cx0 = rx0 + Math.round(rw * 0.30), cx1 = rx1 - Math.round(rw * 0.30);
      const cy0 = ry0 + Math.round(rh * 0.30), cy1 = ry1 - Math.round(rh * 0.30);
      if (cx1 > cx0 && cy1 > cy0) {
        for (let y = cy0; y < cy1; y++) for (let x = cx0; x < cx1; x++) {
          const p = y * W + x;
          if (water[p]) continue;
          fillRgb(out, p, O.campusCourtTone, O.campusCourtTone, O.campusCourtTone);
          courtyard[p] = 1;
        }
        courtyardPavilions++;
      }
    }
    const stroke = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
        if (!onEdge) continue;
        const p = y * W + x;
        if (water[p] || courtyard[p]) continue;
        fillRgb(out, p, ink[0], ink[1], ink[2]);
      }
    };
    stroke(rx0, ry0, rx1, ry1);
    stroke(fx0, fy0, fx1, fy1);
    if (drew) {
      buildingsDrawn++;
      storiesMin = Math.min(storiesMin, stories);
      storiesMax = Math.max(storiesMax, stories);
      storiesSum += stories;
    }
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), road: Uint8Array.from(road), building, courtyard, lawn, grassCue: lawn, width: W, height: H },
    stats: {
      deterministic: true, mandatory: true,
      proxyMode: "campus_institutional_proxy", tier: "INSTITUTIONAL_CAMPUS",
      styleNeutral: true, paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length, buildingsDrawn, pavilionBoxes: boxes.length,
      courtyardPavilions, courtyardPixels: courtyard.reduce((n, v) => n + (v ? 1 : 0), 0),
      storiesMin: buildingsDrawn ? storiesMin : 0, storiesMax,
      storiesMean: buildingsDrawn ? +(storiesSum / buildingsDrawn).toFixed(2) : 0,
      storyMaxClamp: maxStories,
      lawnCuePixels, lawnCueAnchored: true, lawnPixels: lawnCuePixels,
      greenPixels, roadPixels, waterPixels, landPixels,
      waterRgb: [waterRgb[0], waterRgb[1], waterRgb[2]],
      outlinePx: outline, groundTone: O.campusGroundTone,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0, denseUrban: false,
    },
  });
}

// ---------------------------------------------------------------------------
// HISTORIC_ROW_LOWRISE: attached 1-3 story row roofs, fine grain, party-wall
// ink lines, no towers or merged mega-blocks.
// ---------------------------------------------------------------------------
export function buildIso3dHistoricRowProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const road = analysis.road || new Uint8Array(N);
  const boxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const seed = 0x8c93e8;
  const scale = Math.max(0.5, W / 1024);
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const waterRgb = O.historicWaterRgb, greenRgb = O.historicGreenRgb, roadRgb = O.historicRoadRgb;
  let landPixels = 0, waterPixels = 0, greenPixels = 0, roadPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) { fillRgb(out, p, waterRgb[0], waterRgb[1], waterRgb[2]); waterPixels++; continue; }
      landPixels++;
      if (green[p]) {
        const gv = (detHash2(x, y, seed ^ 0x2b31) - 0.5) * 6;
        fillRgb(out, p, greenRgb[0] + gv, greenRgb[1] + gv, greenRgb[2] + gv);
        greenPixels++; continue;
      }
      if (road[p]) {
        const rv = (detHash2(x, y, seed ^ 0x3b41) - 0.5) * 4;
        fillRgb(out, p, roadRgb[0] + rv, roadRgb[1] + rv, roadRgb[2] + rv);
        roadPixels++; continue;
      }
      let tone = O.historicGroundTone + (smooth2(x, y, Math.max(8, 92 * scale), seed ^ 0x3c31) - 0.5) * 6;
      tone += (detHash2(x, y, seed ^ 0x4d42) - 0.5) * 2.5;
      fillRgb(out, p, tone, tone, tone);
    }
  }
  let partyWallPairs = 0;
  const limit = Math.min(boxes.length, 800);
  for (let i = 0; i < limit; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < limit; j++) {
      const b = boxes[j];
      const aR = a.x + a.w, bR = b.x + b.w, aB = a.y + a.h, bB = b.y + b.h;
      const oy = Math.min(aB, bB) - Math.max(a.y, b.y);
      const ox = Math.min(aR, bR) - Math.max(a.x, b.x);
      const nearX = Math.abs(aR - b.x) <= 2 || Math.abs(bR - a.x) <= 2;
      const nearY = Math.abs(aB - b.y) <= 2 || Math.abs(bB - a.y) <= 2;
      if ((nearX && oy >= Math.min(a.h, b.h) * 0.35) || (nearY && ox >= Math.min(a.w, b.w) * 0.35)) partyWallPairs++;
    }
  }
  const ink = O.historicInkRgb;
  const outline = outlinePxFor(O.historicOutlinePx, scale, O);
  const storyPx = Math.max(1, Math.round(O.historicStoryPx * scale));
  const maxStories = Math.round(O.historicMaxStories);
  const storyRef = Math.max(1.5, 0.03 * W);
  let buildingsDrawn = 0, storiesMin = Infinity, storiesMax = 0, storiesSum = 0;
  for (const box of boxes) {
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w))), bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(maxStories, Math.round(Math.sqrt(area) / storyRef)));
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.05));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const variant = (detHash2(bx, by, seed ^ 0x5e53) - 0.5) * 16;
    const wallTone = O.historicWallTone + variant * 0.5;
    const roofTone = O.historicRoofTone + variant;
    const off = stories * storyPx;
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    let drew = false;
    for (let y = fy0; y < fy1; y++) for (let x = fx0; x < fx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      fillRgb(out, p, wallTone, wallTone, wallTone);
      building[p] = 1; drew = true;
    }
    for (let y = ry0; y < ry1; y++) for (let x = rx0; x < rx1; x++) {
      const p = y * W + x;
      if (water[p]) continue;
      const tone = roofTone + (x - rx0 + (ry1 - 1 - y)) * 0.09;
      fillRgb(out, p, tone, tone, tone);
      building[p] = 1; drew = true;
    }
    const stroke = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
        if (!onEdge) continue;
        const p = y * W + x;
        if (water[p]) continue;
        fillRgb(out, p, ink[0], ink[1], ink[2]);
      }
    };
    stroke(rx0, ry0, rx1, ry1);
    stroke(fx0, fy0, fx1, fy1);
    if (drew) {
      buildingsDrawn++;
      storiesMin = Math.min(storiesMin, stories);
      storiesMax = Math.max(storiesMax, stories);
      storiesSum += stories;
    }
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), green: Uint8Array.from(green), road: Uint8Array.from(road), building, width: W, height: H },
    stats: {
      deterministic: true, mandatory: true,
      proxyMode: "historic_row_proxy", tier: "HISTORIC_ROW_LOWRISE",
      styleNeutral: true, paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length, buildingsDrawn,
      partyWallPairs,
      waterPixels, landPixels, greenPixels, roadPixels,
      waterRgb: [waterRgb[0], waterRgb[1], waterRgb[2]],
      storiesMin: buildingsDrawn ? storiesMin : 0, storiesMax,
      storiesMean: buildingsDrawn ? +(storiesSum / buildingsDrawn).toFixed(2) : 0,
      storyMaxClamp: maxStories,
      outlinePx: outline, groundTone: O.historicGroundTone,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0, denseUrban: false,
    },
  });
}

// ---------------------------------------------------------------------------
// WATER_DOMINANT_ARCHIPELAGO: hard-clipped flat neutral water plane, island
// and pier footprints clipped to land (never erased), 2-4 px land-side
// seawall ink contour, no road grid overlay.
// ---------------------------------------------------------------------------
export function buildIso3dArchipelagoProxyRgb({ raw, width, height, analysis, style = null, options = {} } = {}) {
  const O = { ...ISO3D_TIER_PROXY_DEFAULTS, ...options };
  const W = Math.round(Number(width) || 0), H = Math.round(Number(height) || 0);
  const N = W * H;
  if (!W || !H || !raw || raw.length < N * 3) throw new Error("iso3d-tier-proxy: rgb buffer/size mismatch");
  if (!analysis) throw new Error("iso3d-tier-proxy: analysis required");
  const water = analysis.water || new Uint8Array(N);
  const green = analysis.green || new Uint8Array(N);
  const road = analysis.road || new Uint8Array(N);
  const boxes = Array.isArray(analysis.boxes) ? analysis.boxes : [];
  const seed = 0x9da4f9;
  const scale = Math.max(0.5, W / 1024);
  const out = Buffer.alloc(N * 3);
  const building = new Uint8Array(N);
  const land = new Uint8Array(N);
  const waterRgb = O.archipelagoWaterRgb, landRgb = O.archipelagoLandRgb;
  const greenRgb = O.archipelagoGreenRgb, roadRgb = O.archipelagoRoadRgb;
  let landPixels = 0, waterPixels = 0, greenPixels = 0, roadPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (water[p]) { fillRgb(out, p, waterRgb[0], waterRgb[1], waterRgb[2]); waterPixels++; continue; }
      land[p] = 1; landPixels++;
      if (green[p]) {
        const gv = (detHash2(x, y, seed ^ 0x2b41) - 0.5) * 6;
        fillRgb(out, p, greenRgb[0] + gv, greenRgb[1] + gv, greenRgb[2] + gv);
        greenPixels++; continue;
      }
      if (road[p]) {
        const rv = (detHash2(x, y, seed ^ 0x3b51) - 0.5) * 4;
        fillRgb(out, p, roadRgb[0] + rv, roadRgb[1] + rv, roadRgb[2] + rv);
        roadPixels++; continue;
      }
      let tone = (detHash2(x, y, seed ^ 0x4d61) - 0.5) * 5;
      let lt = [landRgb[0] + tone, landRgb[1] + tone, landRgb[2] + tone];
      const wv = (smooth2(x, y, Math.max(8, 100 * scale), seed ^ 0x3c41) - 0.5) * 6;
      fillRgb(out, p, lt[0] + wv, lt[1] + wv, lt[2] + wv);
    }
  }
  // Count disconnected land masses (islands/piers) on the hard land mask.
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  let islands = 0;
  const minIsland = Math.max(4, Math.round(N * 0.00002));
  for (let s = 0; s < N; s++) {
    if (!land[s] || seen[s]) continue;
    let top = 0, size = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const p = stack[--top]; size++;
      const x = p % W, y = (p / W) | 0;
      if (x > 0 && land[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[top++] = p - 1; }
      if (x < W - 1 && land[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && land[p - W] && !seen[p - W]) { seen[p - W] = 1; stack[top++] = p - W; }
      if (y < H - 1 && land[p + W] && !seen[p + W]) { seen[p + W] = 1; stack[top++] = p + W; }
    }
    if (size >= minIsland) islands++;
  }
  const ink = O.archipelagoInkRgb;
  const outline = outlinePxFor(O.archipelagoOutlinePx, scale, O);
  const maxStories = Math.round(O.archipelagoMaxStories);
  const storyRef = Math.max(1.5, 0.032 * W);
  const storyPx = Math.max(1, Math.round(3 * scale));
  let buildingsDrawn = 0, clippedFootprintPixels = 0, storiesMaxSeen = 0;
  for (const box of boxes) {
    const bx = Math.max(0, Math.floor(box.x)), by = Math.max(0, Math.floor(box.y));
    const bw = Math.max(1, Math.min(W - bx, Math.round(box.w))), bh = Math.max(1, Math.min(H - by, Math.round(box.h)));
    const area = Math.max(1, box.area || bw * bh);
    const stories = Math.max(1, Math.min(maxStories, Math.round(Math.sqrt(area) / storyRef)));
    const inset = Math.max(0, Math.round(Math.min(bw, bh) * 0.06));
    const fx0 = bx + inset, fy0 = by + inset, fx1 = bx + bw - inset, fy1 = by + bh - inset;
    if (fx1 <= fx0 || fy1 <= fy0) continue;
    const off = Math.max(1, Math.round(stories * 2.4 * scale));
    const rx0 = Math.max(0, fx0 - off), ry0 = Math.max(0, fy0 - off);
    const rx1 = Math.max(rx0 + 1, fx1 - off), ry1 = Math.max(ry0 + 1, fy1 - off);
    const variant = (detHash2(bx, by, seed ^ 0x4d51) - 0.5) * 14;
    const wallTone = O.archipelagoWallTone + variant * 0.5;
    const roofTone = O.archipelagoRoofTone + variant;
    let drew = false;
    for (let y = fy0; y < fy1; y++) for (let x = fx0; x < fx1; x++) {
      const p = y * W + x;
      if (!land[p]) { clippedFootprintPixels++; continue; }
      fillRgb(out, p, wallTone, wallTone, wallTone);
      building[p] = 1; drew = true;
    }
    for (let y = ry0; y < ry1; y++) for (let x = rx0; x < rx1; x++) {
      const p = y * W + x;
      if (!land[p]) { clippedFootprintPixels++; continue; }
      const tone = roofTone + (x - rx0 + (ry1 - 1 - y)) * 0.09;
      fillRgb(out, p, tone, tone, tone);
      building[p] = 1; drew = true;
    }
    const stroke = (x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const onEdge = x < x0 + outline || x >= x1 - outline || y < y0 + outline || y >= y1 - outline;
        if (!onEdge) continue;
        const p = y * W + x;
        if (!land[p] || !building[p]) continue;
        fillRgb(out, p, ink[0], ink[1], ink[2]);
      }
    };
    stroke(fx0, fy0, fx1, fy1);
    stroke(rx0, ry0, rx1, ry1);
    if (drew) { buildingsDrawn++; storiesMaxSeen = Math.max(storiesMaxSeen, stories); }
  }
  const sw = landSeawallBand(water, W, H, O.archipelagoSeawallPx);
  let seawallPixels = 0;
  for (let p = 0; p < N; p++) {
    if (!sw.band[p] || water[p]) continue;
    fillRgb(out, p, ink[0], ink[1], ink[2]);
    seawallPixels++;
  }
  return finalizeSemanticPlate({
    out, W, H, style, options: O,
    masks: { water: Uint8Array.from(water), land, green: Uint8Array.from(green), road: Uint8Array.from(road), building, shoreline: sw.band, seawall: sw.band, width: W, height: H },
    stats: {
      deterministic: true, mandatory: true,
      proxyMode: "archipelago_proxy", tier: "WATER_DOMINANT_ARCHIPELAGO",
      styleNeutral: true, paletteSource: "neutral",
      width: W, height: H,
      footprintBoxes: boxes.length, buildingsDrawn, clippedFootprintPixels,
      islands, waterPixels, landPixels, greenPixels, roadPixels,
      waterRgb: [waterRgb[0], waterRgb[1], waterRgb[2]],
      landRgb: [landRgb[0], landRgb[1], landRgb[2]],
      waterFlat: true, roadOverlay: false, sourceRoads: true,
      seawallPx: sw.width, seawallPixels, boundaryPixels: sw.boundaryPixels,
      storiesMax: storiesMaxSeen, outlinePx: outline,
      classCounts: { vault: 0, dome: 0, vermilion: 0, slate: buildingsDrawn, tower: 0 },
      towerCount: 0, denseUrban: false,
    },
  });
}

