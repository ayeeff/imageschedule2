// scripts/lib/iso3d_semantic_map.mjs
//
// Unified Stage-1 semantic label map shared across conditioning, Stage-3
// compositing, and Stage-4 QA so every stage operates on the exact same
// pixel-level truth:
//   0 = DRY_EARTH
//   1 = WATER
//   2 = VEG_PARK
//   3 = ROAD
//   4 = BUILT_ROOF
//
// Pure module: no sharp, no network, no IO.

export const ISO3D_SEMANTIC_CLASSES = Object.freeze({
  DRY_EARTH: 0,
  WATER: 1,
  VEG_PARK: 2,
  ROAD: 3,
  BUILT_ROOF: 4,
});

function sampleMask(mask, mw, mh, x, y, W, H, threshold = 1) {
  if (!mask || !mw || !mh) return false;
  const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
  const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
  return mask[my * mw + mx] >= threshold;
}

/**
 * Build a unified semantic label map at render/stage-1 resolution.
 * Priority order: BUILT_ROOF > WATER > ROAD > VEG_PARK > DRY_EARTH.
 */
export function buildIso3dSemanticMap({
  width,
  height,
  qaMaskRgb = null,
  waterMask = null,
  greenMask = null,
  roadMask = null,
  maskWidth = null,
  maskHeight = null,
  channelThreshold = 128,
} = {}) {
  const W = Math.max(1, Math.round(Number(width) || 0));
  const H = Math.max(1, Math.round(Number(height) || 0));
  const N = W * H;
  const labels = new Uint8Array(N);
  const mw = maskWidth || (qaMaskRgb ? qaMaskRgb.width : W);
  const mh = maskHeight || (qaMaskRgb ? qaMaskRgb.height : H);
  const qaW = qaMaskRgb ? qaMaskRgb.width : W;
  const qaH = qaMaskRgb ? qaMaskRgb.height : H;
  const qaData = qaMaskRgb && qaMaskRgb.data ? qaMaskRgb.data : null;
  const qaCh = qaMaskRgb ? (qaMaskRgb.channelsCount || 3) : 3;
  const qaBuild = qaMaskRgb && qaMaskRgb.channels && qaMaskRgb.channels.building ? qaMaskRgb.channels.building : null;
  const qaRoad = qaMaskRgb && qaMaskRgb.channels && (qaMaskRgb.channels.roadStroke || qaMaskRgb.channels.road) ? (qaMaskRgb.channels.roadStroke || qaMaskRgb.channels.road) : null;

  const counts = { dryEarth: 0, water: 0, vegPark: 0, road: 0, builtRoof: 0 };
  for (let y = 0; y < H; y++) {
    const qy = qaH === H ? y : Math.min(qaH - 1, Math.floor((y * qaH) / H));
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const qx = qaW === W ? x : Math.min(qaW - 1, Math.floor((x * qaW) / W));
      const qp = qy * qaW + qx;
      const isBuilt = qaBuild
        ? qaBuild[qp] >= channelThreshold
        : (qaData ? qaData[qp * qaCh] >= channelThreshold : false);
      if (isBuilt) {
        labels[p] = ISO3D_SEMANTIC_CLASSES.BUILT_ROOF;
        counts.builtRoof++;
        continue;
      }
      if (sampleMask(waterMask, mw, mh, x, y, W, H, 1)) {
        labels[p] = ISO3D_SEMANTIC_CLASSES.WATER;
        counts.water++;
        continue;
      }
      const isRoad = sampleMask(roadMask, mw, mh, x, y, W, H, 1)
        || (qaRoad ? qaRoad[qp] >= channelThreshold : (qaData && qaCh >= 2 ? qaData[qp * qaCh + 1] >= channelThreshold : false));
      if (isRoad) {
        labels[p] = ISO3D_SEMANTIC_CLASSES.ROAD;
        counts.road++;
        continue;
      }
      if (sampleMask(greenMask, mw, mh, x, y, W, H, 1)) {
        labels[p] = ISO3D_SEMANTIC_CLASSES.VEG_PARK;
        counts.vegPark++;
        continue;
      }
      labels[p] = ISO3D_SEMANTIC_CLASSES.DRY_EARTH;
      counts.dryEarth++;
    }
  }
  return {
    width: W,
    height: H,
    labels,
    counts,
    fractions: {
      dryEarth: +(counts.dryEarth / N).toFixed(4),
      water: +(counts.water / N).toFixed(4),
      vegPark: +(counts.vegPark / N).toFixed(4),
      road: +(counts.road / N).toFixed(4),
      builtRoof: +(counts.builtRoof / N).toFixed(4),
    },
  };
}
