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
