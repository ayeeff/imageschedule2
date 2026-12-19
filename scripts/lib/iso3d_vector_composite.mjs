// scripts/lib/iso3d_vector_composite.mjs
//
// Stage 3 of the 4-stage decoupled fan-out pipeline: selective vector
// re-compositing after diffusion.
//
// Only the crisp road centerline strokes and water boundary strokes stored in
// qa_mask.png (G and B channels) are re-overlaid onto the stylized render at a
// controlled opacity. Building footprints / roofs / facades / foliage are never
// touched (pixels inside the R channel building mask are skipped), so ink
// lines, neon glow and canopy rendering from the model survive intact while
// street topology and water edges stay navigable.
export const ISO3D_VECTOR_OVERLAY_DEFAULTS = Object.freeze({
  opacity: 0.55,
  roadRgb: Object.freeze([62, 66, 72]),
  waterRgb: Object.freeze([86, 124, 142]),
  channelThreshold: 128,
  preserveBuildings: true,
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function maskChannels(qaMask) {
  if (qaMask.channels && qaMask.channels.building) {
    return {
      building: qaMask.channels.building,
      road: qaMask.channels.roadStroke || qaMask.channels.roadCenterline || qaMask.channels.road,
      waterBoundary: qaMask.channels.waterBoundary,
    };
  }
  const data = qaMask.data;
  if (!data) throw new Error("iso3d-vector-overlay: qaMask channels or RGB data required");
  const n = qaMask.width * qaMask.height;
  const building = new Uint8Array(n);
  const road = new Uint8Array(n);
  const waterBoundary = new Uint8Array(n);
  const channels = qaMask.channelsCount || qaMask.channels || 3;
  for (let p = 0; p < n; p++) {
    const i = p * channels;
    building[p] = data[i];
    road[p] = data[i + 1] || 0;
    waterBoundary[p] = data[i + 2] || 0;
  }
  return { building, road, waterBoundary };
}

export function compositeIso3dVectorOverlayRgb({
  renderRgb,
  qaMask,
  opacity = ISO3D_VECTOR_OVERLAY_DEFAULTS.opacity,
  roadRgb = ISO3D_VECTOR_OVERLAY_DEFAULTS.roadRgb,
  waterRgb = ISO3D_VECTOR_OVERLAY_DEFAULTS.waterRgb,
  threshold = ISO3D_VECTOR_OVERLAY_DEFAULTS.channelThreshold,
  preserveBuildings = ISO3D_VECTOR_OVERLAY_DEFAULTS.preserveBuildings,
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-vector-overlay: renderRgb required");
  if (!qaMask) throw new Error("iso3d-vector-overlay: qaMask required");
  const alpha = Math.max(0, Math.min(1, Number(opacity)));
  const { width: W, height: H } = renderRgb;
  const src = renderRgb.data;
  const ch = maskChannels(qaMask);
  const mw = qaMask.width || W, mh = qaMask.height || H;
  const out = Uint8Array.from(src);
  const at = (mask, x, y) => {
    const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
    const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
    return mask && mask[my * mw + mx] >= threshold;
  };
  let roadPixels = 0, waterPixels = 0, skippedBuilding = 0, changed = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const i = p * 3;
      const inBuilding = at(ch.building, x, y);
      if (inBuilding) {
        if ((ch.road && at(ch.road, x, y)) || (ch.waterBoundary && at(ch.waterBoundary, x, y))) skippedBuilding++;
        continue;
      }
      let line = null, kind = 0;
      if (ch.road && at(ch.road, x, y)) { line = roadRgb; kind = 1; }
      else if (ch.waterBoundary && at(ch.waterBoundary, x, y)) { line = waterRgb; kind = 2; }
      if (!line) continue;
      if (kind === 1) roadPixels++; else waterPixels++;
      const r = clampByte(src[i] * (1 - alpha) + line[0] * alpha);
      const g = clampByte(src[i + 1] * (1 - alpha) + line[1] * alpha);
      const b = clampByte(src[i + 2] * (1 - alpha) + line[2] * alpha);
      if (r !== src[i] || g !== src[i + 1] || b !== src[i + 2]) changed++;
      out[i] = r; out[i + 1] = g; out[i + 2] = b;
    }
  }
  const stats = {
    applied: changed > 0,
    opacity: alpha,
    roadPixels,
    waterPixels,
    skippedBuilding,
    changedPixels: changed,
    roadRgb: [...roadRgb],
    waterRgb: [...waterRgb],
  };
  return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: W, height: H, applied: stats.applied, stats };
}

// ---------------------------------------------------------------------------
// Water mask lock (Stage 3): re-apply the water_mask interior of the source
// tile with clean edge feathering so leaked cyan lines or sand overwrite are
// corrected, while generated shoreline/foam/ripple texture inside the water
// boundary survives (blended towards the style water tone, weighted stronger
// where the render turned warm/sandy).
// ---------------------------------------------------------------------------
export const ISO3D_WATER_LOCK_RGB = Object.freeze({
  isometric: Object.freeze([86, 150, 160]),
  studioghibli: Object.freeze([146, 202, 198]),
  cyberpunk: Object.freeze([43, 87, 105]),
  sinosphere: Object.freeze([70, 150, 146]),
  rainforest: Object.freeze([128, 184, 202]),
});

export const ISO3D_WATER_LOCK_DEFAULTS = Object.freeze({
  opacity: 0.55,
  featherPx: 2,
  coolWeight: 0.25,
  warmRange: 30,
  warmBias: 6,
});

export function lockIso3dWaterRgb({
  renderRgb,
  waterMask,
  maskWidth = null,
  maskHeight = null,
  style = null,
  waterRgb = null,
  opacity = ISO3D_WATER_LOCK_DEFAULTS.opacity,
  featherPx = ISO3D_WATER_LOCK_DEFAULTS.featherPx,
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-water-lock: renderRgb required");
  if (!waterMask) throw new Error("iso3d-water-lock: waterMask required");
  const O = ISO3D_WATER_LOCK_DEFAULTS;
  const alphaMul = Math.max(0, Math.min(1, Number(opacity)));
  const { width: W, height: H } = renderRgb;
  const mw = maskWidth || W, mh = maskHeight || H;
  const raw = new Float32Array(W * H);
  let maskPixels = 0;
  for (let y = 0; y < H; y++) {
    const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
    for (let x = 0; x < W; x++) {
      const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
      if (waterMask[my * mw + mx] >= 128) { raw[y * W + x] = 1; maskPixels++; }
    }
  }
  const target = waterRgb || (style && ISO3D_WATER_LOCK_RGB[style]) || ISO3D_VECTOR_OVERLAY_DEFAULTS.waterRgb;
  const src = renderRgb.data;
  const out = Uint8Array.from(src);
  if (!maskPixels || alphaMul <= 0) {
    return {
      data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: W, height: H, applied: false,
      stats: { applied: false, opacity: alphaMul, featherPx: Math.max(0, Math.floor(featherPx)), waterPixels: maskPixels, tintedPixels: 0, strongPixels: 0, changedPixels: 0, meanAbsDelta: 0, waterRgb: [...target] },
    };
  }
  // Separable box blur turns the binary mask into a feathered alpha that is 1
  // inside the water and fades out over ~featherPx pixels across the edge.
  const r = Math.max(0, Math.floor(featherPx));
  let a = raw;
  if (r > 0) {
    const tmp = new Float32Array(W * H);
    const win = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      let sum = 0;
      for (let x = -r; x <= r; x++) if (x >= 0 && x < W) sum += raw[y * W + x];
      for (let x = 0; x < W; x++) {
        tmp[y * W + x] = sum / win;
        const add = x + r + 1, sub = x - r;
        if (add < W) sum += raw[y * W + add];
        if (sub >= 0) sum -= raw[y * W + sub];
      }
    }
    a = new Float32Array(W * H);
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) if (y >= 0 && y < H) sum += tmp[y * W + x];
      for (let y = 0; y < H; y++) {
        a[y * W + x] = sum / win;
        const add = y + r + 1, sub = y - r;
        if (add < H) sum += tmp[add * W + x];
        if (sub >= 0) sum -= tmp[sub * W + x];
      }
    }
  }
  let tinted = 0, strong = 0, changed = 0, sumAbs = 0;
  for (let p = 0; p < W * H; p++) {
    const alpha = a[p];
    if (alpha <= 0.001) continue;
    const i = p * 3;
    const rr = src[i], gg = src[i + 1], bb = src[i + 2];
    const warm = Math.max(0, Math.min(1, (rr - bb + O.warmBias) / O.warmRange));
    const weight = alphaMul * alpha * (O.coolWeight + (1 - O.coolWeight) * warm);
    if (weight <= 0.001) continue;
    tinted++;
    if (warm >= 0.5) strong++;
    const nr = clampByte(rr + (target[0] - rr) * weight);
    const ng = clampByte(gg + (target[1] - gg) * weight);
    const nb = clampByte(bb + (target[2] - bb) * weight);
    if (nr !== rr || ng !== gg || nb !== bb) {
      changed++;
      sumAbs += Math.abs(nr - rr) + Math.abs(ng - gg) + Math.abs(nb - bb);
      out[i] = nr; out[i + 1] = ng; out[i + 2] = nb;
    }
  }
  const stats = {
    applied: changed > 0,
    opacity: alphaMul,
    featherPx: r,
    waterPixels: maskPixels,
    tintedPixels: tinted,
    strongPixels: strong,
    changedPixels: changed,
    meanAbsDelta: changed ? +(sumAbs / (changed * 3)).toFixed(2) : 0,
    waterRgb: [...target],
  };
  return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: W, height: H, applied: stats.applied, stats };
}
