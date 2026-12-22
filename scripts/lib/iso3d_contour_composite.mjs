// scripts/lib/iso3d_contour_composite.mjs
//
// Contour-only layered input (experiment): composite the DETERMINISTIC PROXY's
// line work (and the Stage-1 qa_mask geometry) on top of the RAW SATELLITE
// tile, so FLUX.2 [klein] sees the photographic base plus crisp structure
// guides instead of either one alone.
//
// Why contours only (never the proxy fills):
//   - the v26 tier proxies are flat tone plates (ground grey, veg/water fills,
//     soft roof bands). Compositing those fills over satellite muddies the
//     palette (cyberpunk night light, sinosphere pastels) and the VEG/WATER
//     hue lock, so only dark ink strokes are lifted from the proxy.
//   - the Stage-1 qa_mask (R = building fill, G = road centerline,
//     B = water boundary) is the pixel-aligned geometry: its building-outline
//     boundary, road centerlines and water boundary give the sharp rooflines
//     and street topology that the flat plates lack.
//
// Blend mode: MULTIPLY at moderate opacity (0.35-0.65), never opaque strokes.
// A multiply keeps the satellite texture, water/vegetation hue and exposure
// while letting the contour read as an engraved line, so no double-edge or
// pasted-on sticker artefact appears.
//
// Pure module: no sharp, no network, no paid call. Callers pass raw RGB
// buffers of identical dimensions (base, proxy and qa_mask are aligned by the
// caller before this module runs).
export const ISO3D_CONTOUR_COMPOSITE_DEFAULTS = Object.freeze({
  // proxy ink extraction (dark, thin strokes only)
  inkLumaMax: 100,
  inkBrightDelta: 24,
  inkOpacity: 0.55,
  inkRgb: Object.freeze([38, 44, 52]),
  // qa_mask geometry strokes
  builtOpacity: 0.60,
  builtRgb: Object.freeze([42, 46, 54]),
  builtDilatePx: 1,
  roadOpacity: 0.45,
  roadRgb: Object.freeze([46, 52, 60]),
  waterOpacity: 0.35,
  waterRgb: Object.freeze([64, 96, 120]),
  vegStippleOpacity: 0.30,
  vegStippleRgb: Object.freeze([38, 74, 38]),
  vegStippleSpacingPx: 13,
  dryEarthStippleOpacity: 0.28,
  dryEarthStippleRgb: Object.freeze([138, 118, 92]),
  roofTintOpacity: 0.42,
  roofTintRgb: Object.freeze([216, 152, 114]),
  roofTintLumaMin: 220,
  roofTintChromaMax: 55,
  yardTreeOpacity: 0.72,
  yardTreeRgb: Object.freeze([96, 152, 62]),
  yardTreeSpacingPx: 40,
  yardLawnOpacity: 0,
  yardLawnRgb: Object.freeze([142, 178, 96]),
  smallHouse3dOpacity: 0.62,
  smallHouseMinPx: 10,
  smallHouseMaxPx: 56,
  maskThreshold: 128,
  blend: "multiply",
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function assertAligned(name, rgb, width, height) {
  if (!rgb || !rgb.data) throw new Error("iso3d-contour-composite: " + name + " rgb required");
  if (rgb.width !== width || rgb.height !== height) {
    throw new Error(
      "iso3d-contour-composite: " + name + " not aligned (" + rgb.width + "x" + rgb.height + " vs " + width + "x" + height + ")"
    );
  }
  if (rgb.data.length < width * height * 3) throw new Error("iso3d-contour-composite: " + name + " buffer too short");
}

/**
 * Extract thin dark ink strokes from a proxy plate.
 * A pixel qualifies when it is dark (luma <= inkLumaMax) AND sits within one
 * pixel of a bright neighbour (luma >= inkLumaMax + inkBrightDelta). That keeps
 * solid lines up to ~3 px wide, drops flat dark fills and keeps the painted
 * roof/ground bands out of the layer.
 */
export function extractIso3dProxyContourMask({ proxyRgb, limits = {} } = {}) {
  const L = { ...ISO3D_CONTOUR_COMPOSITE_DEFAULTS, ...limits };
  if (!proxyRgb || !proxyRgb.data) throw new Error("iso3d-contour-composite: proxyRgb required");
  const W = proxyRgb.width, H = proxyRgb.height;
  const src = proxyRgb.data;
  const n = W * H;
  const lum = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 3;
    lum[p] = luma(src[i], src[i + 1], src[i + 2]);
  }
  const dark = new Uint8Array(n);
  const boundary = new Uint8Array(n);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (lum[p] > L.inkLumaMax) continue;
      dark[p] = 1;
      let bright = false;
      if (x > 0 && lum[p - 1] >= L.inkLumaMax + L.inkBrightDelta) bright = true;
      else if (x < W - 1 && lum[p + 1] >= L.inkLumaMax + L.inkBrightDelta) bright = true;
      else if (y > 0 && lum[p - W] >= L.inkLumaMax + L.inkBrightDelta) bright = true;
      else if (y < H - 1 && lum[p + W] >= L.inkLumaMax + L.inkBrightDelta) bright = true;
      if (bright) boundary[p] = 1;
    }
  }
  // keep solid thin strokes: dark pixel adjacent to a boundary pixel
  const mask = new Uint8Array(n);
  let strokePixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!dark[p]) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          if (boundary[ny * W + nx]) { near = true; break; }
        }
      }
      if (near) { mask[p] = 1; strokePixels++; }
    }
  }
  return {
    mask,
    width: W,
    height: H,
    stats: {
      strokePixels,
      strokeFrac: n ? strokePixels / n : 0,
      inkLumaMax: L.inkLumaMax,
      inkBrightDelta: L.inkBrightDelta,
    },
  };
}

/**
 * Extract the three qa_mask geometry layers as 0/1 masks:
 *   building = R channel fill, road = G centerline, water = B boundary.
 */
export function extractIso3dQaMaskContours({ qaMask, limits = {} } = {}) {
  const L = { ...ISO3D_CONTOUR_COMPOSITE_DEFAULTS, ...limits };
  if (!qaMask || !qaMask.data) throw new Error("iso3d-contour-composite: qaMask required");
  const W = qaMask.width, H = qaMask.height;
  const n = W * H;
  const data = qaMask.data;
  const channels = qaMask.channelsCount || qaMask.channels || 3;
  const building = new Uint8Array(n);
  const road = new Uint8Array(n);
  const water = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * channels;
    building[p] = data[i] >= L.maskThreshold ? 1 : 0;
    road[p] = (data[i + 1] || 0) >= L.maskThreshold ? 1 : 0;
    water[p] = (data[i + 2] || 0) >= L.maskThreshold ? 1 : 0;
  }
  // building outline = boundary of the building fill
  const outline = new Uint8Array(n);
  let outlinePixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!building[p]) continue;
      const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
        !building[p - 1] || !building[p + 1] || !building[p - W] || !building[p + W];
      if (edge) { outline[p] = 1; outlinePixels++; }
    }
  }
  let roadPixels = 0, waterPixels = 0;
  for (let p = 0; p < n; p++) { if (road[p]) roadPixels++; if (water[p]) waterPixels++; }
  return {
    building: outline,
    road,
    water,
    width: W,
    height: H,
    stats: {
      outlinePixels,
      outlineFrac: n ? outlinePixels / n : 0,
      roadPixels,
      waterPixels,
      maskThreshold: L.maskThreshold,
    },
  };
}

/** Square dilation of a 0/1 mask (radius in pixels). */
export function dilateIso3dMask(mask, width, height, radius = 1) {
  if (!radius || radius < 1) return mask;
  const n = width * height;
  const out = new Uint8Array(n);
  const r = Math.round(radius);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!mask[p]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          out[ny * width + nx] = 1;
        }
      }
    }
  }
  return out;
}

/** Multiply blend of a constant colour over the base pixel at given opacity. */
function blendMultiply(base, offset, rgb, alpha) {
  for (let c = 0; c < 3; c++) {
    const f = 1 - alpha + alpha * (rgb[c] / 255);
    base[offset + c] = clampByte(base[offset + c] * f);
  }
}

/**
 * Build the layered composite: raw satellite base + proxy ink strokes +
 * qa_mask building outlines / road centerlines / water boundary.
 * All inputs must share the same dimensions.
 */
export function buildIso3dContourCompositeRgb({ baseRgb, proxyRgb = null, qaMask = null, vegMask = null, limits = {} } = {}) {
  const L = { ...ISO3D_CONTOUR_COMPOSITE_DEFAULTS, ...limits };
  if (!baseRgb || !baseRgb.data) throw new Error("iso3d-contour-composite: baseRgb required");
  const W = baseRgb.width, H = baseRgb.height;
  assertAligned("baseRgb", baseRgb, W, H);
  if (proxyRgb) assertAligned("proxyRgb", proxyRgb, W, H);
  if (qaMask) assertAligned("qaMask", qaMask, W, H);
  const out = Uint8Array.from(baseRgb.data);
  const n = W * H;
  let inkPixels = 0, builtPixels = 0, roadPixels = 0, waterPixels = 0, vegStipplePixels = 0, roofTintPixels = 0;

  if (proxyRgb) {
    const ink = extractIso3dProxyContourMask({ proxyRgb, limits: L });
    for (let p = 0; p < n; p++) {
      if (!ink.mask[p]) continue;
      inkPixels++;
      blendMultiply(out, p * 3, L.inkRgb, L.inkOpacity);
    }
  }

  let geo = null;
  let outline = null;
  if (qaMask) {
    geo = extractIso3dQaMaskContours({ qaMask, limits: L });
    outline = dilateIso3dMask(geo.building, W, H, L.builtDilatePx);
    const hasBldCh = !!(qaMask.channels && qaMask.channels.building);
    const bldCh = hasBldCh ? qaMask.channels.building : qaMask.data;
    const bldStride = hasBldCh ? 1 : (qaMask.channelsCount || 3);
    for (let p = 0; p < n; p++) {
      const i = p * 3;
      if (outline[p]) { builtPixels++; blendMultiply(out, i, L.builtRgb, L.builtOpacity); }
      else if (geo.road[p]) { roadPixels++; blendMultiply(out, i, L.roadRgb, L.roadOpacity); }
      else if (geo.water[p]) { waterPixels++; blendMultiply(out, i, L.waterRgb, L.waterOpacity); }
      if (L.roofTintOpacity > 0 && !geo.road[p] && !geo.water[p] && bldCh[p * bldStride] > L.maskThreshold) {
        const r = out[i], g = out[i + 1], b = out[i + 2];
        const l = luma(r, g, b);
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (l >= L.roofTintLumaMin && chroma <= L.roofTintChromaMax) {
          roofTintPixels++;
          blendMultiply(out, i, L.roofTintRgb, L.roofTintOpacity);
        }
      }
    }
  }
  // Optional pre-diffusion vegetation canopy stipple inside VEG_MASK (outside
  // building, road, and water) so broad flat green expanses carry foliage cues
  // instead of reading as an empty canvas. On waterfront tiles (geo.water > 0),
  // also add subtle dry-earth stipple on flat non-veg, non-water ground so
  // dry coastal flats are not misread as water.
  if (vegMask && vegMask.length >= n && L.vegStippleOpacity > 0) {
    const sp = Math.max(6, Math.round(L.vegStippleSpacingPx || 11));
    const vegBuiltExclude = geo ? dilateIso3dMask(geo.building, W, H, Math.max(8, Math.round(Math.min(W, H) * 0.025))) : null;
    const hasWaterGeo = !!(geo && geo.stats && geo.stats.waterPixels > 0);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if ((vegBuiltExclude && vegBuiltExclude[p]) || (outline && outline[p]) || (geo && (geo.road[p] || geo.water[p]))) continue;
        if (vegMask[p]) {
          const cx = Math.floor(x / sp), cy = Math.floor(y / sp);
          let h = Math.imul(cx, 374761393) ^ Math.imul(cy, 668265263);
          h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
          if ((h & 3) === 0) continue;
          const jx = (cx + 0.5) * sp + ((h & 7) - 3.5);
          const jy = (cy + 0.5) * sp + (((h >>> 3) & 7) - 3.5);
          const r = 2.5 + ((h >>> 6) % 3);
          const dist = Math.hypot(x - jx, y - jy);
          if (dist >= r - 0.9 && dist <= r + 0.9) {
            vegStipplePixels++;
            blendMultiply(out, p * 3, L.vegStippleRgb, L.vegStippleOpacity);
          }
        } else if (hasWaterGeo && L.dryEarthStippleOpacity > 0) {
          let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
          h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
          if ((h & 15) === 0) {
            blendMultiply(out, p * 3, L.dryEarthStippleRgb, L.dryEarthStippleOpacity);
          }
        }
      }
    }
  }
  // Soft green residential lawn/yard patch + tree canopies around buildings
  // in bare non-veg ground: gives detached houses green yard surroundings
  // across all styles instead of leaving them on bare tan sand.
  if (geo && (L.yardLawnOpacity > 0 || L.yardTreeOpacity > 0)) {
    const bldFill = new Uint8Array(n);
    const hasBldCh2 = !!(qaMask.channels && qaMask.channels.building);
    const bldCh2 = hasBldCh2 ? qaMask.channels.building : qaMask.data;
    const bldStride2 = hasBldCh2 ? 1 : (qaMask.channelsCount || 3);
    for (let p = 0; p < n; p++) if (bldCh2[p * bldStride2] > L.maskThreshold) bldFill[p] = 1;
    const innerExcl = dilateIso3dMask(bldFill, W, H, Math.max(2, Math.round(Math.min(W, H) * 0.002)));
    const outerYard = dilateIso3dMask(bldFill, W, H, Math.max(12, Math.round(Math.min(W, H) * 0.016)));
    const spY = Math.max(22, Math.round(L.yardTreeSpacingPx || 40));
    const lawnA = Math.max(0, Math.min(1, L.yardLawnOpacity || 0));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!outerYard[p] || innerExcl[p] || (outline && outline[p]) || geo.road[p] || geo.water[p]) continue;
        if (vegMask && vegMask.length >= n && vegMask[p]) continue;
        const i = p * 3;
        if (lawnA > 0) {
          vegStipplePixels++;
          for (let c = 0; c < 3; c++) {
            out[i + c] = clampByte(out[i + c] * (1 - lawnA) + L.yardLawnRgb[c] * lawnA);
          }
        }
        if (L.yardTreeOpacity > 0) {
          const cx = Math.floor(x / spY), cy = Math.floor(y / spY);
          let h = Math.imul(cx, 374761393) ^ Math.imul(cy, 668265263);
          h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
          if ((h & 1) !== 0) continue;
          const jx = (cx + 0.5) * spY + ((h & 7) - 3.5);
          const jy = (cy + 0.5) * spY + (((h >>> 3) & 7) - 3.5);
          const r = 6.0 + ((h >>> 6) % 3);
          const dist = Math.hypot(x - jx, y - jy);
          if (dist <= r) {
            const edgeDark = dist >= r - 1.5 ? 0.65 : 1.0;
            const a = L.yardTreeOpacity * (dist >= r - 1.2 ? 0.85 : 1.0);
            for (let c = 0; c < 3; c++) {
              out[i + c] = clampByte(out[i + c] * (1 - a) + (L.yardTreeRgb[c] * edgeDark) * a);
            }
          }
        }
      }
    }
  }
  // 2.5D gable-roof + wall + window pre-shading for small detached houses
  // (10..56px) inside qa_mask.R: softens thick 3-4px black vector outlines
  // and paints a 2-slope pitched roof + cream wall + window cues onto the
  // actual house pixels (never touching 180..212 tan ground inside the bbox).
  if (geo && L.smallHouse3dOpacity > 0) {
    const bld3 = new Uint8Array(n);
    const hasBld3 = !!(qaMask.channels && qaMask.channels.building);
    const bldCh3 = hasBld3 ? qaMask.channels.building : qaMask.data;
    const bldStr3 = hasBld3 ? 1 : (qaMask.channelsCount || 3);
    for (let p = 0; p < n; p++) if (bldCh3[p * bldStr3] > L.maskThreshold) bld3[p] = 1;
    const visited = new Uint8Array(n);
    const queue = new Int32Array(n);
    const minS = Math.max(8, L.smallHouseMinPx || 10);
    const maxS = Math.max(minS, L.smallHouseMaxPx || 56);
    const a3d = Math.max(0, Math.min(1, L.smallHouse3dOpacity));
    for (let start = 0; start < n; start++) {
      if (!bld3[start] || visited[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = W, maxX = -1, minY = H, maxY = -1;
      while (head < tail) {
        const p = queue[head++];
        const x = p % W, y = (p - x) / W;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (x > 0 && bld3[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; queue[tail++] = p - 1; }
        if (x + 1 < W && bld3[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; queue[tail++] = p + 1; }
        if (y > 0 && bld3[p - W] && !visited[p - W]) { visited[p - W] = 1; queue[tail++] = p - W; }
        if (y + 1 < H && bld3[p + W] && !visited[p + W]) { visited[p + W] = 1; queue[tail++] = p + W; }
      }
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      if (bw < minS || bh < minS || bw > maxS || bh > maxS || tail < 64) continue;
      let touchesWater = false;
      for (let k = 0; k < tail; k++) {
        const p = queue[k], x = p % W, y = (p - x) / W;
        if (geo.water[p] || (x > 0 && geo.water[p - 1]) || (x + 1 < W && geo.water[p + 1]) || (y > 0 && geo.water[p - W]) || (y + 1 < H && geo.water[p + W])) {
          touchesWater = true; break;
        }
      }
      if (touchesWater) continue;
      // Find tight bbox of actual house pixels (not 180..214 tan ground)
      let hMinX = maxX, hMaxX = minX, hMinY = maxY, hMaxY = minY, hCount = 0;
      for (let k = 0; k < tail; k++) {
        const p = queue[k], i = p * 3;
        const l = luma(baseRgb.data[i], baseRgb.data[i + 1], baseRgb.data[i + 2]);
        if (l >= 180 && l <= 214) continue;
        const x = p % W, y = (p - x) / W;
        if (x < hMinX) hMinX = x; if (x > hMaxX) hMaxX = x;
        if (y < hMinY) hMinY = y; if (y > hMaxY) hMaxY = y;
        hCount++;
      }
      const hw = hMaxX - hMinX + 1, hh = hMaxY - hMinY + 1;
      if (hCount < 48 || hw < minS || hh < minS) continue;
      for (let k = 0; k < tail; k++) {
        const p = queue[k], i = p * 3;
        if (geo.road[p] || geo.water[p]) continue;
        const l = luma(baseRgb.data[i], baseRgb.data[i + 1], baseRgb.data[i + 2]);
        if (l >= 180 && l <= 214) continue; // preserve tan ground inside bbox
        const x = p % W, y = (p - x) / W;
        const nx = (x - hMinX) / Math.max(1, hw - 1);
        const ny = (y - hMinY) / Math.max(1, hh - 1);
        let tr, tg, tb;
        if (ny < 0.62) {
          // 2-slope pitched gable roof + ridge
          const isRidge = Math.abs(nx - 0.5) * hw <= 0.8;
          if (isRidge) { tr = 122; tg = 74; tb = 52; }
          else if (nx < 0.5) { tr = 222; tg = 152; tb = 104; }
          else { tr = 178; tg = 114; tb = 78; }
        } else {
          // Shaded cream wall + 2 tiny dark windows
          const winY = ny >= 0.72 && ny <= 0.88;
          const winX = (nx >= 0.25 && nx <= 0.40) || (nx >= 0.60 && nx <= 0.75);
          if (winY && winX) { tr = 52; tg = 48; tb = 46; }
          else { tr = 224; tg = 208; tb = 178; }
        }
        // Soften thick black outlines inside the house while keeping crispness
        const effA = l < 90 ? a3d * 0.75 : a3d;
        out[i] = clampByte(out[i] * (1 - effA) + tr * effA);
        out[i + 1] = clampByte(out[i + 1] * (1 - effA) + tg * effA);
        out[i + 2] = clampByte(out[i + 2] * (1 - effA) + tb * effA);
      }
    }
  }

  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: W,
    height: H,
    stats: {
      applied: (inkPixels + builtPixels + roadPixels + waterPixels + vegStipplePixels + roofTintPixels) > 0,
      width: W,
      height: H,
      inkPixels,
      builtPixels,
      roadPixels,
      waterPixels,
      vegStipplePixels,
      roofTintPixels,
      contourPixels: inkPixels + builtPixels + roadPixels + waterPixels,
      contourFrac: n ? (inkPixels + builtPixels + roadPixels + waterPixels) / n : 0,
      inkOpacity: L.inkOpacity,
      builtOpacity: L.builtOpacity,
      roadOpacity: L.roadOpacity,
      waterOpacity: L.waterOpacity,
      blend: "multiply",
    },
  };
}
