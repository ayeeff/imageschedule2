// scripts/lib/iso3d_fanout_qa.mjs
//
// Stage 4 of the 4-stage decoupled fan-out pipeline: per-style QA and
// normalization checks plus the inter-style divergence metric.
//
//   geometry  edge/contour overlap of the rendered tile against qa_mask.png
//   styleMatch  LAB histogram + mean colour distance against the style's
//               *_ref.jpg reference image
//   seam      LAB mean/std match between the re-composited vector strokes and
//             their surrounding render inside the same style column
//   divergence  pairwise LAB histogram distance between the style columns of
//               one tile; too-close styles flag FAIL_STYLE_COLLAPSE even when
//               the geometry gate passes
import { rgbToLab, computeIso3dEdgeOverlap, computeIso3dEdgeMask } from "./iso3d_proxy.mjs";
import { analyzeIso3dBlockSignature, pixelIsStyleWater } from "./iso3d_gate.mjs";

export const ISO3D_FANOUT_QA_LIMITS = Object.freeze({
  minGeometryRecall: 0.35,
  // Calibrated on the five *_ref.jpg pairs (min pairwise ref distance 0.171) and
  // earlier paid FLUX renders (style hist distance 0.23-0.84, mean deltaE 8-62).
  maxStyleHistDistance: 0.8,
  maxStyleMeanDeltaE: 65,
  maxSeamMeanDelta: 20,
  minSeamStdRatio: 0.25,
  maxSeamStdRatio: 3.5,
  minStyleDivergence: 0.08,
});

// FAIL_UNRENDERED: a tile that collapsed into a flat line drawing (or a flat
// single-colour wash) is caught by its mean local contrast and LAB chroma
// inside the LAND / WATER zones. Floors are ratios of the style's master
// *_ref.jpg values measured at QA resolution, so every style has its own floor.
export const ISO3D_UNRENDERED_LIMITS = Object.freeze({
  minLandContrastRatio: 0.45,
  minLandSaturationRatio: 0.5,
  minWaterContrastRatio: 0.2,
  minWaterSaturationRatio: 0.35,
  minZonePixels: 512,
});

// v17 isolation diagnostics (new limits, existing QA/gate/C1/benchmark limits
// untouched): max_box_area_ratio compares the largest rendered structure box
// matched to a source footprint against that source box; border_edge_energy
// measures mean luminance gradient in the outer 3% border band.
export const ISO3D_ISOLATION_LIMITS = Object.freeze({
  maxBoxAreaRatio: 4.0,
  maxBorderEdgeEnergy: 20.0,
  maxBorderInteriorRatio: 1.05,
  minBorderEnergyForRatio: 4.0,
  boxGrid: 16,
  boxPadBlocks: 2,
  boxMinShare: 0.25,
  borderBandFrac: 0.03,
  minBorderBandPx: 2,
});

// v18 footprint alignment verification: tolerant edge/corner IoU per region
// (upper cluster + isolated lower boxes) and road/asphalt crossings inside
// enclosed building polygons. New limits only; existing QA/gate limits stay.
export const ISO3D_ALIGNMENT_LIMITS = Object.freeze({
  refSize: 256,
  minEdgeIou: 0.25,
  minCornerIou: 0.4,
  edgeTolerancePx: 3,
  cornerTolerancePx: 4,
  edgeThreshold: 28,
  upperClusterMaxYFrac: 0.30,
  minComponentPixels: 2,
  maxRoadCrossings: 0,
  roadChromaMax: 18,
  roadLumaMin: 30,
  roadLumaMax: 165,
  roadSpanFrac: 0.55,
  roadNarrowFrac: 0.50,
  roadMaxAreaFrac: 0.65,
});

// v19 structure hallucination QA: merged individual footprints, invented
// asphalt/roads on open ground, invented water ponds, and hero structures that
// exceed the bounding area of their source footprint. New limits only; the
// existing gate/C1/fanout/QA limits above stay unchanged.
export const ISO3D_HALLUCINATION_LIMITS = Object.freeze({
  structureGrid: 32,
  minComponentPixels: 2,
  sourceBlockShareMin: 0.02,
  sourceRoadShareMin: 0.12,
  sourceWaterShareMin: 0.30,
  mergeMatchShare: 0.25,
  minMergedSourceLabels: 2,
  heroMinBlocks: 3,
  maxHeroAreaRatio: 2.5,
  roadChromaMax: 18,
  roadLumaMin: 30,
  roadLumaMax: 165,
  roadTolerancePx: 3,
  maxHallucinatedRoadFrac: 0.02,
  waterTolerancePx: 3,
  maxHallucinatedWaterFrac: 0.02,
  minHallucinatedPixels: 24,
});

const round = (v, d = 4) => (Number.isFinite(v) ? +v.toFixed(d) : null);

export function labHistogramFromRgb(rgb, { bins = 6, stride = 2 } = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-fanout-qa: rgb required");
  const { data, width: W, height: H } = rgb;
  const hist = new Float64Array(bins * bins * bins);
  let n = 0;
  const step = Math.max(1, stride | 0);
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 3;
      const [L, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
      const lb = Math.max(0, Math.min(bins - 1, Math.floor((L / 100) * bins)));
      const ab = Math.max(0, Math.min(bins - 1, Math.floor(((a + 60) / 120) * bins)));
      const bb = Math.max(0, Math.min(bins - 1, Math.floor(((b + 60) / 120) * bins)));
      hist[(lb * bins + ab) * bins + bb]++;
      n++;
    }
  }
  if (n > 0) for (let i = 0; i < hist.length; i++) hist[i] /= n;
  return { bins, hist, count: n };
}

function histArray(h) {
  if (!h) return null;
  if (h.hist) return h.hist;
  if (h instanceof Float32Array || h instanceof Float64Array || Array.isArray(h)) return h;
  return null;
}

/** Bhattacharyya distance between two LAB histograms (0 identical .. 1 disjoint). */
export function labHistogramDistance(a, b) {
  const ha = histArray(a), hb = histArray(b);
  if (!ha || !hb || ha.length !== hb.length) throw new Error("iso3d-fanout-qa: matching histograms required");
  let bc = 0;
  for (let i = 0; i < ha.length; i++) bc += Math.sqrt(Math.max(0, ha[i]) * Math.max(0, hb[i]));
  return round(Math.max(0, Math.min(1, 1 - bc)));
}

export function labStatsFromRgb(rgb, { stride = 2 } = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-fanout-qa: rgb required");
  const { data, width: W, height: H } = rgb;
  let sl = 0, sa = 0, sb = 0, sl2 = 0, sa2 = 0, sb2 = 0, n = 0;
  const step = Math.max(1, stride | 0);
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 3;
      const [L, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
      sl += L; sa += a; sb += b;
      sl2 += L * L; sa2 += a * a; sb2 += b * b;
      n++;
    }
  }
  if (!n) return { meanL: 0, meanA: 0, meanB: 0, stdL: 0, stdA: 0, stdB: 0, count: 0 };
  const meanL = sl / n, meanA = sa / n, meanB = sb / n;
  const std = (s2, mean) => Math.sqrt(Math.max(0, s2 / n - mean * mean));
  return {
    meanL: round(meanL, 3), meanA: round(meanA, 3), meanB: round(meanB, 3),
    stdL: round(std(sl2, meanL), 3), stdA: round(std(sa2, meanA), 3), stdB: round(std(sb2, meanB), 3),
    count: n,
  };
}

function meanDelta(a, b) {
  return round(Math.hypot(a.meanL - b.meanL, a.meanA - b.meanA, a.meanB - b.meanB), 3);
}

// Mean 3x3 local luminance std (contrast) and mean LAB chroma (saturation)
// over the pixels selected by mask (whole image when mask is null).
export function isoTileQualityMetrics(rgb, mask = null, stride = 1) {
  if (!rgb || !rgb.data) throw new Error("iso3d-unrendered: rgb required");
  const { data, width: W, height: H } = rgb;
  const step = Math.max(1, stride | 0);
  let sumC = 0, sumS = 0, n = 0;
  for (let y = 1; y < H - 1; y += step) {
    for (let x = 1; x < W - 1; x += step) {
      const p = y * W + x;
      if (mask && !mask[p]) continue;
      let sumL = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = ((y + dy) * W + (x + dx)) * 3;
          sumL += 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
        }
      }
      const meanL = sumL / 9;
      let varL = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = ((y + dy) * W + (x + dx)) * 3;
          const l = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
          varL += (l - meanL) * (l - meanL);
        }
      }
      const i = p * 3;
      const lab = rgbToLab(data[i], data[i + 1], data[i + 2]);
      sumC += Math.sqrt(varL / 9);
      sumS += Math.hypot(lab[1], lab[2]);
      n++;
    }
  }
  return {
    localContrast: n ? round(sumC / n, 3) : 0,
    saturation: n ? round(sumS / n, 3) : 0,
    pixels: n,
  };
}

/**
 * FAIL_UNRENDERED gate: compares mean local contrast and LAB chroma inside the
 * LAND and WATER zones against style-specific floors derived from the master
 * *_ref.jpg. Flat unrendered plates (e.g. the collapsed sinosphere sparse tile)
 * drop below the floors even when geometry and style histogram still pass.
 */
export function evaluateIso3dUnrenderedGate({
  renderRgb,
  floorRefRgb = null,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  limits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-unrendered: renderRgb required");
  const L = { ...ISO3D_UNRENDERED_LIMITS, ...limits };
  if (!floorRefRgb || !floorRefRgb.data) return { ok: true, skipped: true, style };
  const refMetrics = isoTileQualityMetrics(floorRefRgb, null, 1);
  const { width: W, height: H } = renderRgb;
  const total = W * H;
  const water = new Uint8Array(total);
  let waterCount = 0;
  if (waterMask && maskWidth && maskHeight) {
    for (let y = 0; y < H; y++) {
      const my = Math.min(maskHeight - 1, Math.floor((y * maskHeight) / H));
      for (let x = 0; x < W; x++) {
        const mx = Math.min(maskWidth - 1, Math.floor((x * maskWidth) / W));
        if (waterMask[my * maskWidth + mx] > 0) { water[y * W + x] = 1; waterCount++; }
      }
    }
  }
  const land = new Uint8Array(total);
  for (let p = 0; p < total; p++) land[p] = water[p] ? 0 : 1;
  const landMetrics = isoTileQualityMetrics(renderRgb, land, 1);
  const waterMetrics = waterCount > 0 ? isoTileQualityMetrics(renderRgb, water, 1) : { localContrast: 0, saturation: 0, pixels: 0 };
  const landFloors = {
    localContrast: round(refMetrics.localContrast * L.minLandContrastRatio, 3),
    saturation: round(refMetrics.saturation * L.minLandSaturationRatio, 3),
  };
  const waterFloors = {
    localContrast: round(refMetrics.localContrast * L.minWaterContrastRatio, 3),
    saturation: round(refMetrics.saturation * L.minWaterSaturationRatio, 3),
  };
  const landChecked = landMetrics.pixels >= L.minZonePixels;
  const landOk = !landChecked || (landMetrics.localContrast >= landFloors.localContrast && landMetrics.saturation >= landFloors.saturation);
  const waterChecked = waterCount >= L.minZonePixels;
  const waterOk = !waterChecked || (waterMetrics.localContrast >= waterFloors.localContrast && waterMetrics.saturation >= waterFloors.saturation);
  const ok = landOk && waterOk;
  return {
    ok,
    style,
    failures: ok ? [] : ["FAIL_UNRENDERED"],
    limits: L,
    reference: refMetrics,
    land: {
      checked: landChecked, ok: landOk, pixels: landMetrics.pixels,
      localContrast: landMetrics.localContrast, saturation: landMetrics.saturation, floors: landFloors,
    },
    water: {
      checked: waterChecked, ok: waterOk, pixels: waterCount,
      localContrast: waterMetrics.localContrast, saturation: waterMetrics.saturation, floors: waterFloors,
    },
  };
}

function qaChannels(qaMask) {
  if (!qaMask) return null;
  if (qaMask.channels && qaMask.channels.building) return qaMask.channels;
  if (!qaMask.data) return null;
  const n = qaMask.width * qaMask.height;
  const building = new Uint8Array(n);
  const road = new Uint8Array(n);
  const waterBoundary = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 3;
    building[p] = qaMask.data[i];
    road[p] = qaMask.data[i + 1];
    waterBoundary[p] = qaMask.data[i + 2];
  }
  return { building, roadCenterline: road, roadStroke: road, waterBoundary };
}

function sampleBinary(mask, mw, mh, x, y, W, H, threshold = 128) {
  const sx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
  const sy = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
  return mask[sy * mw + sx] >= threshold;
}

function componentBoxes(mask, W, H, diagonal = true) {
  const seen = new Uint8Array(W * H);
  const out = [];
  const nb = diagonal
    ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const stack = [];
  for (let p0 = 0; p0 < W * H; p0++) {
    if (!mask[p0] || seen[p0]) continue;
    stack.length = 0;
    stack.push(p0);
    seen[p0] = 1;
    let px = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    while (stack.length) {
      const p = stack.pop();
      px++;
      const x = p % W, y = (p - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const [dx, dy] of nb) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    out.push({ px, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, bbox: (x1 - x0 + 1) * (y1 - y0 + 1) });
  }
  return out;
}

function qaSourceBuildingChannel(qaMask) {
  const ch = qaChannels(qaMask);
  if (!ch || !ch.building) return null;
  return { building: ch.building, width: qaMask.width, height: qaMask.height };
}

function sourceBlockBoxes(qaMask, grid, minShare) {
  const src = qaSourceBuildingChannel(qaMask);
  if (!src) return { boxes: [], blocks: 0 };
  const mw = src.width, mh = src.height;
  const built = new Uint32Array(grid * grid);
  const total = new Uint32Array(grid * grid);
  for (let y = 0; y < mh; y++) {
    const by = Math.min(grid - 1, Math.floor((y * grid) / mh));
    for (let x = 0; x < mw; x++) {
      const bx = Math.min(grid - 1, Math.floor((x * grid) / mw));
      const bi = by * grid + bx;
      total[bi]++;
      if (src.building[y * mw + x] >= 128) built[bi]++;
    }
  }
  const mask = new Uint8Array(grid * grid);
  let blocks = 0;
  for (let i = 0; i < grid * grid; i++) {
    if (total[i] && built[i] / total[i] >= minShare) { mask[i] = 1; blocks++; }
  }
  const boxes = componentBoxes(mask, grid, grid, true).sort((a, b) => b.bbox - a.bbox);
  return { boxes, blocks };
}

/**
 * v17 isolation diagnostics: box scale inflation and border edge energy.
 * Pure JS, style-aware via the same block structure classifier as the gate.
 */
export function evaluateIso3dIsolationQa({
  renderRgb,
  qaMask = null,
  style = null,
  limits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-isolation: renderRgb required");
  const L = { ...ISO3D_ISOLATION_LIMITS, ...limits };
  const { width: W, height: H } = renderRgb;
  const G = L.boxGrid;
  const sig = analyzeIso3dBlockSignature(renderRgb, { style, grid: G });
  const renderBoxes = componentBoxes(sig.structure, G, G, true).sort((a, b) => b.bbox - a.bbox);
  // v20: any footprint pixel in a block counts as a source block (effective
  // 2% share) so tiny footprints are represented instead of being folded into
  // a neighbour's pad window. The exported boxMinShare limit stays unchanged.
  const src = qaMask ? sourceBlockBoxes(qaMask, G, Math.min(L.boxMinShare, 0.02)) : { boxes: [], blocks: 0 };
  let maxBoxAreaRatio = 0;
  let maxBoxAt = null;
  if (src.boxes.length > 0) {
    const pad = Math.max(0, Math.round(L.boxPadBlocks));
    // v20 attribution fix: assign each rendered structure block to its nearest
    // source box (within the existing pad window) before measuring a box's
    // rendered bounding box, so neighbouring footprints inside a small box's
    // pad window are not counted as inflation of that box.
    const assigned = new Map();
    for (let i = 0; i < G * G; i++) {
      if (!sig.structure[i]) continue;
      const x = i % G, y = (i - x) / G;
      let best = -1, bestDist = 1e9, bestBbox = 1e9;
      for (let bi = 0; bi < src.boxes.length; bi++) {
        const b = src.boxes[bi];
        const dx = x < b.x ? b.x - x : (x > b.x + b.w - 1 ? x - (b.x + b.w - 1) : 0);
        const dy = y < b.y ? b.y - y : (y > b.y + b.h - 1 ? y - (b.y + b.h - 1) : 0);
        const dist = Math.max(dx, dy);
        if (dist > pad) continue;
        if (dist < bestDist || (dist === bestDist && b.bbox < bestBbox)) {
          best = bi; bestDist = dist; bestBbox = b.bbox;
        }
      }
      if (best < 0) continue;
      let box = assigned.get(best);
      if (!box) { box = { rx0: G, ry0: G, rx1: -1, ry1: -1, count: 0 }; assigned.set(best, box); }
      box.count++;
      if (x < box.rx0) box.rx0 = x;
      if (x > box.rx1) box.rx1 = x;
      if (y < box.ry0) box.ry0 = y;
      if (y > box.ry1) box.ry1 = y;
    }
    for (let bi = 0; bi < src.boxes.length; bi++) {
      const sb = src.boxes[bi];
      const ab = assigned.get(bi);
      if (!ab || !ab.count) continue;
      const rb = (ab.rx1 - ab.rx0 + 1) * (ab.ry1 - ab.ry0 + 1);
      const ratio = rb / Math.max(1, sb.bbox);
      if (ratio > maxBoxAreaRatio) {
        maxBoxAreaRatio = ratio;
        maxBoxAt = { source_box: [sb.w, sb.h], render_box: [ab.rx1 - ab.rx0 + 1, ab.ry1 - ab.ry0 + 1], source_blocks: sb.bbox, render_blocks: rb, structure_blocks_in_window: ab.count };
      }
    }
  } else if (renderBoxes.length) {
    // Empty source mask: any rendered structure box is pure inflation.
    maxBoxAreaRatio = renderBoxes[0].bbox;
    maxBoxAt = { source_box: [0, 0], render_box: [renderBoxes[0].w, renderBoxes[0].h], source_blocks: 0, render_blocks: renderBoxes[0].bbox, structure_blocks_in_window: renderBoxes[0].px };
  }
  maxBoxAreaRatio = round(maxBoxAreaRatio, 3);

  // Mean luminance gradient magnitude in the outer border band (and interior).
  const luma = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) luma[p] = 0.299 * renderRgb.data[p * 3] + 0.587 * renderRgb.data[p * 3 + 1] + 0.114 * renderRgb.data[p * 3 + 2];
  const band = Math.max(L.minBorderBandPx, Math.round(Math.min(W, H) * L.borderBandFrac));
  let borderSum = 0, borderN = 0, interiorSum = 0, interiorN = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      const g = Math.hypot(luma[p + 1] - luma[p - 1], luma[p + W] - luma[p - W]);
      const d = Math.min(x, y, W - 1 - x, H - 1 - y);
      if (d <= band) { borderSum += g; borderN++; } else { interiorSum += g; interiorN++; }
    }
  }
  const borderEdgeEnergy = round(borderN ? borderSum / borderN : 0, 3);
  const interiorEdgeEnergy = round(interiorN ? interiorSum / interiorN : 0, 3);
  const borderEdgeRatio = round(borderEdgeEnergy / Math.max(0.001, interiorEdgeEnergy), 3);
  const failures = [];
  if (maxBoxAreaRatio > L.maxBoxAreaRatio) failures.push("FAIL_SCALE_CAP");
  if (borderEdgeEnergy > L.maxBorderEdgeEnergy || (borderEdgeEnergy > L.minBorderEnergyForRatio && borderEdgeRatio > L.maxBorderInteriorRatio)) failures.push("FAIL_BORDER_BLEED");
  const sourceMaxBoxBlocks = src.boxes.length ? src.boxes[0].bbox : 0;
  const renderMaxBoxBlocks = renderBoxes.length ? renderBoxes[0].bbox : 0;
  return {
    ok: failures.length === 0,
    style,
    grid: G,
    max_box_area_ratio: maxBoxAreaRatio,
    border_edge_energy: borderEdgeEnergy,
    border_edge_ratio: borderEdgeRatio,
    interior_edge_energy: interiorEdgeEnergy,
    border_band_px: band,
    source_boxes: src.boxes.length,
    source_built_blocks: src.blocks,
    render_structure_blocks: sig.structureBlocks,
    source_max_box_blocks: sourceMaxBoxBlocks,
    render_max_box_blocks: renderMaxBoxBlocks,
    render_boxes: renderBoxes.length,
    max_box_at: maxBoxAt,
    limits: L,
    failures,
  };
}

function scaleMaskToRender(mask, mw, mh, W, H, threshold = 128) {
  const out = new Uint8Array(W * H);
  if (!mask) return out;
  for (let y = 0; y < H; y++) {
    const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
    for (let x = 0; x < W; x++) {
      const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
      if (mask[my * mw + mx] >= threshold) out[y * W + x] = 1;
    }
  }
  return out;
}

function dilateMaskSquare(mask, W, H, r) {
  const rad = Math.max(0, Math.floor(r));
  if (rad <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let last = -1e9;
    for (let x = 0; x < W; x++) {
      if (mask[y * W + x]) last = x;
      if (x - last <= rad) tmp[y * W + x] = 1;
    }
    last = 1e9;
    for (let x = W - 1; x >= 0; x--) {
      if (mask[y * W + x]) last = x;
      if (last - x <= rad) tmp[y * W + x] = 1;
    }
  }
  for (let x = 0; x < W; x++) {
    let last = -1e9;
    for (let y = 0; y < H; y++) {
      if (tmp[y * W + x]) last = y;
      if (y - last <= rad) out[y * W + x] = 1;
    }
    last = 1e9;
    for (let y = H - 1; y >= 0; y--) {
      if (tmp[y * W + x]) last = y;
      if (last - y <= rad) out[y * W + x] = 1;
    }
  }
  return out;
}

function maskContour4(mask, W, H) {
  const contour = new Uint8Array(W * H);
  let count = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!mask[p]) continue;
      const boundary = x === 0 || y === 0 || x === W - 1 || y === H - 1
        || !mask[p - 1] || !mask[p + 1] || !mask[p - W] || !mask[p + W];
      if (boundary) { contour[p] = 1; count++; }
    }
  }
  return { contour, count };
}

function connectedComponentsDetailed(mask, W, H, minPixels = 1) {
  const seen = new Uint8Array(W * H);
  const labels = new Int32Array(W * H).fill(-1);
  const comps = [];
  const stack = [];
  const nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let p0 = 0; p0 < W * H; p0++) {
    if (!mask[p0] || seen[p0]) continue;
    stack.length = 0;
    stack.push(p0);
    seen[p0] = 1;
    const pixels = [];
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    while (stack.length) {
      const p = stack.pop();
      pixels.push(p);
      const x = p % W, y = (p - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const [dx, dy] of nb) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (pixels.length < minPixels) continue;
    const id = comps.length;
    for (const p of pixels) labels[p] = id;
    comps.push({ id, pixels, px: pixels.length, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
  }
  return { comps, labels };
}

function evaluateAlignmentRegion({ comps, regionBuilding, renderEdge, W, H, tol, cornerTol, limits }) {
  if (!comps.length) return { checked: false, ok: true, components: 0, edge_iou: null, corner_iou: null };
  const { contour, count: contourPixels } = maskContour4(regionBuilding, W, H);
  const srcBand = dilateMaskSquare(contour, W, H, tol);
  const nearContour = dilateMaskSquare(contour, W, H, tol * 3);
  const renderNear = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) if (renderEdge[p] && nearContour[p]) renderNear[p] = 1;
  const renderBand = dilateMaskSquare(renderNear, W, H, tol);
  let intersection = 0, union = 0, matchedEdge = 0;
  for (let p = 0; p < W * H; p++) {
    const a = srcBand[p], b = renderBand[p];
    if (a && b) intersection++;
    if (a || b) union++;
    if (contour[p] && renderBand[p]) matchedEdge++;
  }
  const edgeIou = union > 0 ? +(intersection / union).toFixed(4) : 0;
  const renderDil = dilateMaskSquare(renderEdge, W, H, cornerTol);
  const corners = [];
  for (const c of comps) {
    const pts = [[c.x, c.y], [c.x + c.w - 1, c.y], [c.x, c.y + c.h - 1], [c.x + c.w - 1, c.y + c.h - 1]];
    const seen = new Set();
    for (const pt of pts) {
      const key = pt[0] + "," + pt[1];
      if (seen.has(key)) continue;
      seen.add(key);
      corners.push(pt);
    }
  }
  let cornersMatched = 0;
  for (const [x, y] of corners) {
    if (x >= 0 && y >= 0 && x < W && y < H && renderDil[y * W + x]) cornersMatched++;
  }
  const cornerIou = corners.length ? +(cornersMatched / corners.length).toFixed(4) : 0;
  const edgeOk = edgeIou >= limits.minEdgeIou;
  const cornerOk = cornerIou >= limits.minCornerIou;
  return {
    checked: true,
    ok: edgeOk && cornerOk,
    components: comps.length,
    edge_iou: edgeIou,
    corner_iou: cornerIou,
    edge_contour_pixels: contourPixels,
    edge_matched_pixels: matchedEdge,
    corners: corners.length,
    corners_matched: cornersMatched,
    min_edge_iou: limits.minEdgeIou,
    min_corner_iou: limits.minCornerIou,
  };
}

/**
 * v18 footprint alignment QA:
 *   - upper_cluster / isolated_lower: tolerant boundary edge IoU + corner IoU
 *     against the individual-building mask contour;
 *   - road_crossings: source road pixels and rendered neutral asphalt bands
 *     that cross enclosed building polygons (must be zero).
 */
export function evaluateIso3dFootprintAlignmentQa({
  renderRgb,
  qaMask = null,
  style = null,
  limits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-alignment: renderRgb required");
  const L = { ...ISO3D_ALIGNMENT_LIMITS, ...limits };
  const { width: W, height: H } = renderRgb;
  const ch = qaChannels(qaMask);
  if (!ch || !ch.building) return { ok: true, skipped: true, style, failures: [], limits: L };
  const mw = qaMask.width || W, mh = qaMask.height || H;
  const building = scaleMaskToRender(ch.building, mw, mh, W, H, 128);
  const scale = Math.min(W, H) / Math.max(1, L.refSize || 256);
  const tol = Math.max(1, Math.round(L.edgeTolerancePx * scale));
  const cornerTol = Math.max(1, Math.round(L.cornerTolerancePx * scale));
  const { comps, labels } = connectedComponentsDetailed(building, W, H, L.minComponentPixels);
  if (!comps.length) return { ok: true, skipped: true, style, failures: [], limits: L, components: 0 };
  const edgeM = computeIso3dEdgeMask(renderRgb, { edgeThreshold: L.edgeThreshold });
  const renderEdge = edgeM.edge;
  const upper = comps.filter((c) => c.cy < H * L.upperClusterMaxYFrac);
  const lower = comps.filter((c) => c.cy >= H * L.upperClusterMaxYFrac);
  const regionMask = (list) => {
    const m = new Uint8Array(W * H);
    for (const c of list) for (const p of c.pixels) m[p] = 1;
    return m;
  };
  const upperRes = evaluateAlignmentRegion({ comps: upper, regionBuilding: regionMask(upper), renderEdge, W, H, tol, cornerTol, limits: L });
  const lowerRes = evaluateAlignmentRegion({ comps: lower, regionBuilding: regionMask(lower), renderEdge, W, H, tol, cornerTol, limits: L });

  // Road crossing check 1: source road mask pixels inside the building mask.
  const roadSrc = scaleMaskToRender(ch.road, mw, mh, W, H, 128);
  let qaRoadInside = 0;
  for (let p = 0; p < W * H; p++) if (building[p] && roadSrc[p]) qaRoadInside++;

  // Road crossing check 2: rendered neutral asphalt bands inside enclosed
  // building polygons. A crossing band is neutral/low-chroma, spans >= 55% of
  // the component box in one direction, stays narrow (<= 50%) in the other,
  // and covers at most 65% of the polygon area (a uniformly grey roof is not a
  // crossing). v20: ignore a 2px (at 256) boundary band so dark ink outlines
  // along footprint edges are not misread as asphalt crossings.
  const eroR = Math.max(1, Math.round(2 * scale));
  const buildingEroded = new Uint8Array(W * H);
  for (let y = eroR; y < H - eroR; y++) {
    for (let x = eroR; x < W - eroR; x++) {
      const p = y * W + x;
      if (!building[p]) continue;
      let inside = true;
      for (let dy = -eroR; dy <= eroR && inside; dy++) {
        for (let dx = -eroR; dx <= eroR; dx++) {
          if (!building[(y + dy) * W + (x + dx)]) { inside = false; break; }
        }
      }
      if (inside) buildingEroded[p] = 1;
    }
  }
  const roadInside = new Uint8Array(W * H);
  let renderRoadLike = 0;
  for (let p = 0; p < W * H; p++) {
    if (!building[p] || !buildingEroded[p]) continue;
    const i = p * 3;
    const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (mx - mn <= L.roadChromaMax && l >= L.roadLumaMin && l <= L.roadLumaMax) {
      roadInside[p] = 1;
      renderRoadLike++;
    }
  }
  const roadComps = connectedComponentsDetailed(roadInside, W, H, Math.max(2, Math.round(4 * scale * scale))).comps;
  const crossingSegments = [];
  for (const rc of roadComps) {
    const anchor = rc.pixels[0];
    const cid = labels[anchor];
    if (cid < 0 || cid >= comps.length) continue;
    const bc = comps[cid];
    const spanX = rc.w / Math.max(1, bc.w);
    const spanY = rc.h / Math.max(1, bc.h);
    const areaFrac = rc.px / Math.max(1, bc.px);
    const maxSpan = Math.max(spanX, spanY), minSpan = Math.min(spanX, spanY);
    if (maxSpan >= L.roadSpanFrac && minSpan <= L.roadNarrowFrac && areaFrac <= L.roadMaxAreaFrac) {
      crossingSegments.push({ building: cid, px: rc.px, span_x: +spanX.toFixed(3), span_y: +spanY.toFixed(3), area_frac: +areaFrac.toFixed(3) });
    }
  }
  const qaRoadCrossings = qaRoadInside > 0 ? 1 : 0;
  const roadCrossings = qaRoadCrossings + crossingSegments.length;

  const failures = [];
  if (upperRes.checked && upperRes.edge_iou < L.minEdgeIou) failures.push("FAIL_EDGE_IOU");
  if (lowerRes.checked && lowerRes.edge_iou < L.minEdgeIou) failures.push("FAIL_EDGE_IOU");
  if (upperRes.checked && upperRes.corner_iou < L.minCornerIou) failures.push("FAIL_CORNER_IOU");
  if (lowerRes.checked && lowerRes.corner_iou < L.minCornerIou) failures.push("FAIL_CORNER_IOU");
  if (roadCrossings > L.maxRoadCrossings) failures.push("FAIL_ROAD_CROSSING");
  const uniqueFailures = [...new Set(failures)];
  const regions = [];
  if (upperRes.checked) regions.push({ region: "upper_cluster", ...upperRes });
  if (lowerRes.checked) regions.push({ region: "isolated_lower", ...lowerRes });
  return {
    ok: uniqueFailures.length === 0,
    skipped: false,
    style,
    components: comps.length,
    regions,
    upper_cluster: upperRes,
    isolated_lower: lowerRes,
    edge_iou_min: Math.min(...regions.map((r) => r.edge_iou)),
    corner_iou_min: Math.min(...regions.map((r) => r.corner_iou)),
    qa_road_pixels_in_building: qaRoadInside,
    render_road_like_pixels: renderRoadLike,
    render_road_crossings: crossingSegments.length,
    road_crossings: roadCrossings,
    crossing_segments: crossingSegments.slice(0, 10),
    max_road_crossings: L.maxRoadCrossings,
    limits: L,
    failures: uniqueFailures,
  };
}


/**
 * v19 structure hallucination QA (uses the middle-image individual footprint
 * truth in qa_mask.png + source waterMask):
 *   - FAIL_FOOTPRINT_MERGE: one rendered structure component covers blocks from
 *     >= 2 distinct source footprint components (each contributing >= 25% of
 *     its source blocks);
 *   - FAIL_HALLUCINATED_ROAD: neutral asphalt pixels on open ground outside
 *     the source road/building/water masks exceed the allowed land share;
 *   - FAIL_HALLUCINATED_WATER: style-water pixels outside the source water mask
 *     exceed the allowed land share;
 *   - FAIL_HERO_BUILDING: a rendered structure component has no source
 *     footprint overlap, or its bounding box exceeds maxHeroAreaRatio x its
 *     source footprint bounding box.
 */
export function evaluateIso3dStructureHallucinationQa({
  renderRgb,
  qaMask = null,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  limits = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-hallucination: renderRgb required");
  const L = { ...ISO3D_HALLUCINATION_LIMITS, ...limits };
  const { width: W, height: H } = renderRgb;
  const ch = qaChannels(qaMask);
  if (!ch || !ch.building) return { ok: true, skipped: true, style, failures: [], limits: L };
  const mw = qaMask.width || W, mh = qaMask.height || H;
  const building = scaleMaskToRender(ch.building, mw, mh, W, H, 128);
  const roadSrc = scaleMaskToRender(ch.road || ch.roadStroke || ch.roadCenterline, mw, mh, W, H, 128);
  const wmW = maskWidth || mw, wmH = maskHeight || mh;
  const waterSrc = waterMask ? scaleMaskToRender(waterMask, wmW, wmH, W, H, 1) : new Uint8Array(W * H);
  const waterDil = dilateMaskSquare(waterSrc, W, H, Math.max(1, Math.round(L.waterTolerancePx * Math.min(W, H) / 256)));
  const roadBroad = dilateMaskSquare(roadSrc, W, H, Math.max(1, Math.round(L.roadTolerancePx * Math.min(W, H) / 256)));
  const buildingBroad = dilateMaskSquare(building, W, H, Math.max(1, Math.round(L.roadTolerancePx * Math.min(W, H) / 256)));

  // --- hallucinated asphalt/roads and water pixels (pixel-level) ---
  let roadInOpen = 0, openPixels = 0, waterHalluc = 0, landPixels = 0;
  for (let p = 0; p < W * H; p++) {
    const i = p * 3;
    const r = renderRgb.data[i], g = renderRgb.data[i + 1], b = renderRgb.data[i + 2];
    if (!waterDil[p]) {
      landPixels++;
      if (pixelIsStyleWater(style, r, g, b)) waterHalluc++;
    }
    if (waterDil[p] || roadBroad[p] || buildingBroad[p]) continue;
    openPixels++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (mx - mn <= L.roadChromaMax && l >= L.roadLumaMin && l <= L.roadLumaMax) roadInOpen++;
  }
  const hallucinatedRoadFrac = openPixels > 0 ? roadInOpen / openPixels : 0;
  const hallucinatedWaterFrac = landPixels > 0 ? waterHalluc / landPixels : 0;

  // --- merged footprints + hero structures (block-level) ---
  const G = Math.max(8, Math.min(64, Math.round(L.structureGrid || 32)));
  const { comps: srcComps, labels: srcLabels } = connectedComponentsDetailed(building, W, H, L.minComponentPixels);
  const srcGridLabel = new Int32Array(G * G).fill(-1);
  const srcGridSkip = new Uint8Array(G * G);
  for (let by = 0; by < G; by++) {
    const y0 = Math.floor((by * H) / G), y1 = Math.max(y0 + 1, Math.floor(((by + 1) * H) / G));
    for (let bx = 0; bx < G; bx++) {
      const x0 = Math.floor((bx * W) / G), x1 = Math.max(x0 + 1, Math.floor(((bx + 1) * W) / G));
      let total = 0, built = 0, roadPx = 0, waterPx = 0;
      const counts = new Map();
      for (let y = y0; y < Math.min(H, y1); y++) {
        for (let x = x0; x < Math.min(W, x1); x++) {
          total++;
          const p = y * W + x;
          if (roadBroad[p]) roadPx++;
          if (waterDil[p]) waterPx++;
          if (!building[p]) continue;
          built++;
          const lab = srcLabels[p];
          if (lab >= 0) counts.set(lab, (counts.get(lab) || 0) + 1);
        }
      }
      if (total && (roadPx / total >= L.sourceRoadShareMin || waterPx / total >= L.sourceWaterShareMin)) srcGridSkip[by * G + bx] = 1;
      if (!total || built / total < L.sourceBlockShareMin || !counts.size) continue;
      let best = -1, bestN = -1;
      for (const [lab, n] of counts) if (n > bestN) { bestN = n; best = lab; }
      srcGridLabel[by * G + bx] = best;
    }
  }
  const srcCells = new Map();
  for (let i = 0; i < G * G; i++) {
    const lab = srcGridLabel[i];
    if (lab >= 0) srcCells.set(lab, (srcCells.get(lab) || 0) + 1);
  }
  const sig = analyzeIso3dBlockSignature(renderRgb, { style, grid: G });
  const { comps: renderComps } = connectedComponentsDetailed(sig.structure, G, G, 1);
  const mergedDetails = [], heroDetails = [];
  let maxMergedLabels = 0, maxHeroRatio = 0;
  for (const rc of renderComps) {
    let skipCells = 0;
    for (const cell of rc.pixels) if (srcGridSkip[cell]) skipCells++;
    if (skipCells >= Math.ceil(rc.px * 0.5)) continue;
    const labelCells = new Map();
    for (const cell of rc.pixels) {
      const lab = srcGridLabel[cell];
      if (lab >= 0) labelCells.set(lab, (labelCells.get(lab) || 0) + 1);
    }
    let mergeLabels = 0;
    for (const [lab, n] of labelCells) {
      const need = Math.max(1, Math.ceil((srcCells.get(lab) || 0) * L.mergeMatchShare));
      if (n >= need) mergeLabels++;
    }
    if (mergeLabels > maxMergedLabels) maxMergedLabels = mergeLabels;
    if (mergeLabels >= L.minMergedSourceLabels) {
      mergedDetails.push({ render_box: [rc.w, rc.h], render_blocks: rc.px, source_labels: mergeLabels, source_cells: labelCells.size ? [...labelCells.values()].reduce((a, b) => a + b, 0) : 0 });
    }
    if (rc.px < L.heroMinBlocks) continue;
    if (!labelCells.size) {
      heroDetails.push({ render_box: [rc.w, rc.h], render_blocks: rc.px, source_box: [0, 0], source_blocks: 0, area_ratio: null, reason: "no-source-overlap" });
      continue;
    }
    let sx0 = G, sy0 = G, sx1 = -1, sy1 = -1;
    for (let i = 0; i < G * G; i++) {
      const lab = srcGridLabel[i];
      if (lab < 0 || !labelCells.has(lab)) continue;
      const x = i % G, y = (i - x) / G;
      if (x < sx0) sx0 = x;
      if (x > sx1) sx1 = x;
      if (y < sy0) sy0 = y;
      if (y > sy1) sy1 = y;
    }
    const srcBbox = sx1 >= sx0 ? (sx1 - sx0 + 1) * (sy1 - sy0 + 1) : 0;
    const renderBbox = rc.w * rc.h;
    const ratio = srcBbox > 0 ? renderBbox / srcBbox : null;
    if (ratio != null && ratio > maxHeroRatio) maxHeroRatio = ratio;
    if (ratio == null || ratio > L.maxHeroAreaRatio) {
      heroDetails.push({ render_box: [rc.w, rc.h], render_blocks: rc.px, source_box: sx1 >= sx0 ? [sx1 - sx0 + 1, sy1 - sy0 + 1] : [0, 0], source_blocks: srcBbox, area_ratio: ratio == null ? null : round(ratio, 3), reason: ratio == null ? "no-source-box" : "exceeds-source" });
    }
  }
  const failures = [];
  if (mergedDetails.length > 0) failures.push("FAIL_FOOTPRINT_MERGE");
  if (roadInOpen >= L.minHallucinatedPixels && hallucinatedRoadFrac > L.maxHallucinatedRoadFrac) failures.push("FAIL_HALLUCINATED_ROAD");
  if (waterHalluc >= L.minHallucinatedPixels && hallucinatedWaterFrac > L.maxHallucinatedWaterFrac) failures.push("FAIL_HALLUCINATED_WATER");
  if (heroDetails.length > 0) failures.push("FAIL_HERO_BUILDING");
  return {
    ok: failures.length === 0,
    skipped: false,
    style,
    grid: G,
    source_components: srcComps.length,
    render_structure_components: renderComps.length,
    merged_components: mergedDetails.length,
    merged_max_source_labels: maxMergedLabels,
    merged_details: mergedDetails.slice(0, 10),
    hallucinated_road_pixels: roadInOpen,
    hallucinated_road_frac: round(hallucinatedRoadFrac, 4),
    open_ground_pixels: openPixels,
    hallucinated_water_pixels: waterHalluc,
    hallucinated_water_frac: round(hallucinatedWaterFrac, 4),
    land_pixels: landPixels,
    hero_buildings: heroDetails.length,
    hero_max_area_ratio: maxHeroRatio ? round(maxHeroRatio, 3) : null,
    hero_details: heroDetails.slice(0, 10),
    limits: L,
    failures,
  };
}

export function evaluateIso3dFanoutQa({
  renderRgb,
  preOverlayRgb = null,
  qaMask = null,
  refRgb = null,
  floorRefRgb = null,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  limits = {},
  unrenderedLimits = {},
  isolationLimits = {},
  alignmentLimits = {},
  hallucinationLimits = {},
  overlayApplied = true,
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-fanout-qa: renderRgb required");
  const L = { ...ISO3D_FANOUT_QA_LIMITS, ...limits };
  const failures = [];
  const { width: W, height: H } = renderRgb;

  // --- Geometry: edge/contour overlap against qa_mask.png ---
  let geometry = { ok: true, skipped: true };
  const ch = qaChannels(qaMask);
  if (ch) {
    const mw = qaMask.width, mh = qaMask.height;
    let buildingCount = 0;
    for (let p = 0; p < mw * mh; p++) if (ch.building[p] >= 128) buildingCount++;
    let mask, maskKind;
    if (buildingCount > 0) {
      mask = ch.building;
      maskKind = "building";
    } else {
      mask = new Uint8Array(mw * mh);
      for (let p = 0; p < mw * mh; p++) {
        if ((ch.roadStroke && ch.roadStroke[p] >= 128) || (ch.waterBoundary && ch.waterBoundary[p] >= 128)) mask[p] = 255;
      }
      maskKind = "overlay";
    }
    const eo = computeIso3dEdgeOverlap({ renderRgb, mask, maskWidth: mw, maskHeight: mh });
    const ok = eo.contourPixels === 0 ? true : eo.recall >= L.minGeometryRecall;
    geometry = {
      ok,
      maskKind,
      contourPixels: eo.contourPixels,
      coveredPixels: eo.coveredPixels,
      recall: eo.recall,
      edgeDistance: eo.edgeDistance,
      minRecall: L.minGeometryRecall,
    };
    if (!ok) failures.push("FANOUT_GEOMETRY");
  }

  // --- Style: LAB histogram + mean colour distance against *_ref.jpg ---
  let styleMatch = { ok: true, skipped: true };
  if (refRgb && refRgb.data) {
    const rh = labHistogramFromRgb(renderRgb);
    const fh = labHistogramFromRgb(refRgb);
    const histDistance = labHistogramDistance(rh, fh);
    const rs = labStatsFromRgb(renderRgb);
    const fs = labStatsFromRgb(refRgb);
    const meanE = meanDelta(rs, fs);
    const chromaDistance = round(Math.hypot(rs.meanA - fs.meanA, rs.meanB - fs.meanB), 3);
    const ok = histDistance <= L.maxStyleHistDistance && meanE <= L.maxStyleMeanDeltaE;
    styleMatch = {
      ok,
      histDistance,
      meanDeltaE: meanE,
      chromaDistance,
      maxHistDistance: L.maxStyleHistDistance,
      maxMeanDeltaE: L.maxStyleMeanDeltaE,
      renderStats: rs,
      refStats: fs,
    };
    if (!ok) failures.push("FANOUT_STYLE");
  }

  // --- Seam: LAB mean/std of the seam ring around the overlay strokes ---
  // The pixels adjacent to the re-composited vector strokes must keep the same
  // LAB mean/std before and after the overlay (no bleed across the composite
  // seam) inside the same style column. The stroke shift itself is recorded as
  // a diagnostic (strokeMeanDelta) without failing the seam check.
  let seam = { ok: true, skipped: true };
  if (ch && preOverlayRgb && preOverlayRgb.data && overlayApplied && preOverlayRgb.width === W && preOverlayRgb.height === H) {
    const mw = qaMask.width, mh = qaMask.height;
    const strokeMask = new Uint8Array(W * H);
    let strokeCount = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const road = ch.roadStroke ? sampleBinary(ch.roadStroke, mw, mh, x, y, W, H) : false;
        const water = ch.waterBoundary ? sampleBinary(ch.waterBoundary, mw, mh, x, y, W, H) : false;
        const building = sampleBinary(ch.building, mw, mh, x, y, W, H);
        if (!building && (road || water)) { strokeMask[y * W + x] = 1; strokeCount++; }
      }
    }
    if (strokeCount > 0) {
      const ringMask = new Uint8Array(W * H);
      const R = 2;
      let ringCount = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const p = y * W + x;
          if (strokeMask[p]) continue;
          let near = false;
          for (let dy = -R; dy <= R && !near; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= H) continue;
            for (let dx = -R; dx <= R; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= W) continue;
              if (strokeMask[yy * W + xx]) { near = true; break; }
            }
          }
          if (near) { ringMask[p] = 1; ringCount++; }
        }
      }
      const statsFor = (rgb, mask) => {
        let sl = 0, sa = 0, sb = 0, sl2 = 0, sa2 = 0, sb2 = 0, n = 0;
        const data = rgb.data;
        for (let p = 0; p < W * H; p++) {
          if (!mask[p]) continue;
          const i = p * 3;
          const [l, a, b] = rgbToLab(data[i], data[i + 1], data[i + 2]);
          sl += l; sa += a; sb += b; sl2 += l * l; sa2 += a * a; sb2 += b * b; n++;
        }
        if (!n) return null;
        const mL = sl / n, mA = sa / n, mB = sb / n;
        const std = (s2, m) => Math.sqrt(Math.max(0, s2 / n - m * m));
        return { meanL: mL, meanA: mA, meanB: mB, stdL: std(sl2, mL), stdA: std(sa2, mA), stdB: std(sb2, mB) };
      };
      const ringPre = ringCount > 0 ? statsFor(preOverlayRgb, ringMask) : null;
      const ringPost = ringCount > 0 ? statsFor(renderRgb, ringMask) : null;
      const strokePre = statsFor(preOverlayRgb, strokeMask);
      const strokePost = statsFor(renderRgb, strokeMask);
      if (ringPre && ringPost) {
        const deltaMean = round(Math.hypot(ringPost.meanL - ringPre.meanL, ringPost.meanA - ringPre.meanA, ringPost.meanB - ringPre.meanB), 3);
        const stdRatio = round((ringPost.stdL + 1) / (ringPre.stdL + 1), 3);
        const strokeMeanDelta = strokePre && strokePost
          ? round(Math.hypot(strokePost.meanL - strokePre.meanL, strokePost.meanA - strokePre.meanA, strokePost.meanB - strokePre.meanB), 3)
          : null;
        const ok = deltaMean <= L.maxSeamMeanDelta && stdRatio >= L.minSeamStdRatio && stdRatio <= L.maxSeamStdRatio;
        seam = {
          ok,
          column: style,
          strokePixels: strokeCount,
          ringPixels: ringCount,
          meanDelta: deltaMean,
          stdRatio,
          strokeMeanDelta,
          maxSeamMeanDelta: L.maxSeamMeanDelta,
          minSeamStdRatio: L.minSeamStdRatio,
          maxSeamStdRatio: L.maxSeamStdRatio,
        };
        if (!ok) failures.push("FANOUT_SEAM");
      }
    }
  }

  // --- FAIL_UNRENDERED: flat/collapsed render inside LAND or WATER zones ---
  let unrendered = { ok: true, skipped: true };
  if (floorRefRgb && floorRefRgb.data) {
    unrendered = evaluateIso3dUnrenderedGate({
      renderRgb,
      floorRefRgb,
      waterMask,
      maskWidth,
      maskHeight,
      style,
      limits: unrenderedLimits,
    });
    if (!unrendered.ok) failures.push("FAIL_UNRENDERED");
  }

  // --- v17 isolation diagnostics: box scale inflation + border edge energy ---
  let isolation = { ok: true, skipped: true };
  if (ch) {
    isolation = evaluateIso3dIsolationQa({ renderRgb, qaMask, style, limits: isolationLimits });
    if (!isolation.ok) failures.push(...isolation.failures);
  }

  // --- v18 alignment: edge/corner IoU per region + zero road crossings ---
  let alignment = { ok: true, skipped: true };
  if (ch) {
    alignment = evaluateIso3dFootprintAlignmentQa({ renderRgb, qaMask, style, limits: alignmentLimits });
    if (!alignment.ok) failures.push(...alignment.failures);
  }

  // --- v19 hallucination QA: merged footprints, invented roads/water, hero boxes ---
  let hallucination = { ok: true, skipped: true };
  if (ch) {
    hallucination = evaluateIso3dStructureHallucinationQa({
      renderRgb, qaMask, waterMask, maskWidth, maskHeight, style, limits: hallucinationLimits,
    });
    if (!hallucination.ok) failures.push(...hallucination.failures);
  }

  return { style, geometry, styleMatch, seam, unrendered, isolation, alignment, hallucination, ok: failures.length === 0, failures };
}

/**
 * Pairwise LAB histogram distance between the style columns of one tile.
 * Too-close styles flag FAIL_STYLE_COLLAPSE even when geometry IoU is 1.0.
 */
export function evaluateIso3dStyleDivergence({
  renders = [],
  threshold = ISO3D_FANOUT_QA_LIMITS.minStyleDivergence,
} = {}) {
  const entries = (renders || []).filter((r) => r && r.style && r.renderRgb && r.renderRgb.data);
  const hists = entries.map((r) => ({ style: r.style, hist: labHistogramFromRgb(r.renderRgb) }));
  const pairs = [];
  let minDistance = null, minPair = null;
  for (let i = 0; i < hists.length; i++) {
    for (let j = i + 1; j < hists.length; j++) {
      const distance = labHistogramDistance(hists[i].hist, hists[j].hist);
      const pair = { a: hists[i].style, b: hists[j].style, distance };
      pairs.push(pair);
      if (minDistance === null || distance < minDistance) { minDistance = distance; minPair = pair; }
    }
  }
  const ok = entries.length < 2 ? true : minDistance >= threshold;
  return {
    ok,
    threshold,
    styles: hists.map((h) => h.style),
    minDistance,
    minPair,
    pairs,
    failures: ok ? [] : ["FAIL_STYLE_COLLAPSE"],
  };
}

/**
 * Format per-cell Stage-4 fanout QA failure codes for structured console logs
 * so individual failure reasons (e.g. FAIL_EDGE_IOU, FAIL_HALLUCINATED_WATER)
 * are always visible alongside the PASS/FAIL badge.
 */
export function formatIso3dFanoutQaFailures(qa, sep = ",") {
  if (!qa || qa.ok) return "";
  const list = Array.isArray(qa.failures) ? qa.failures.filter(Boolean) : [];
  return list.length ? [...new Set(list)].join(sep) : "FAIL";
}
