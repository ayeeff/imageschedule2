// scripts/lib/iso3d_mask_isolation.mjs
//
// Stage 3 v17 mask isolation: keeps the generated render strictly inside the
// tile's active interior mask. WATER and OPEN_GROUND zones are clamped to a
// low-variance blurred base (extreme outlier structures are pulled back while
// the style's ground texture survives so FAIL_UNRENDERED stays green), and the
// 16px zero + 16px feather perimeter guard replaces generated border pixels
// with the zone base so no roof, wall or shoreline crosses a tile seam.
import { ISO3D_WATER_LOCK_RGB } from "./iso3d_vector_composite.mjs";

export const ISO3D_MASK_ISOLATION_DEFAULTS = Object.freeze({
  borderMarginPx: 16,
  borderFeatherPx: 16,
  borderRefSize: 1024,
  varianceBlurPx: 3,
  varianceBlurRef: 256,
  openGroundVarianceMix: 0,
  waterVarianceMix: 0,
  openGroundMaxDelta: 180,
  waterMaxDelta: 180,
  borderBaseBlurMix: 0,
  channelThreshold: 128,
  baseSampleStride: 4,
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function maskChannels(qaMask) {
  if (!qaMask) return null;
  if (qaMask.channels && qaMask.channels.building) {
    return { building: qaMask.channels.building, width: qaMask.width, height: qaMask.height };
  }
  if (!qaMask.data) return null;
  const mw = qaMask.width, mh = qaMask.height;
  const building = new Uint8Array(mw * mh);
  const channels = qaMask.channelsCount || 3;
  for (let p = 0; p < mw * mh; p++) building[p] = qaMask.data[p * channels] || 0;
  return { building, width: mw, height: mh };
}

function separableBlurRgb(src, W, H, radius) {
  const r = Math.max(0, Math.floor(radius));
  const n = W * H;
  const tmp = new Float32Array(n * 3);
  const out = new Float32Array(n * 3);
  const win = 2 * r + 1;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < H; y++) {
      let sum = 0;
      for (let x = -r; x <= r; x++) if (x >= 0 && x < W) sum += src[(y * W + x) * 3 + c];
      for (let x = 0; x < W; x++) {
        tmp[(y * W + x) * 3 + c] = sum / win;
        const add = x + r + 1, sub = x - r;
        if (add < W) sum += src[(y * W + add) * 3 + c];
        if (sub >= 0) sum -= src[(y * W + sub) * 3 + c];
      }
    }
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) if (y >= 0 && y < H) sum += tmp[(y * W + x) * 3 + c];
      for (let y = 0; y < H; y++) {
        out[(y * W + x) * 3 + c] = sum / win;
        const add = y + r + 1, sub = y - r;
        if (add < H) sum += tmp[(add * W + x) * 3 + c];
        if (sub >= 0) sum -= tmp[(sub * W + x) * 3 + c];
      }
    }
  }
  return out;
}

export function applyIso3dMaskIsolationRgb({
  renderRgb,
  qaMaskRgb = null,
  waterMask = null,
  maskWidth = null,
  maskHeight = null,
  style = null,
  options = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-mask-isolation: renderRgb required");
  const O = { ...ISO3D_MASK_ISOLATION_DEFAULTS, ...options };
  const { width: W, height: H } = renderRgb;
  const src = renderRgb.data;
  const total = W * H;
  const scale = Math.min(W, H) / Math.max(1, O.borderRefSize || 1024);
  const marginPx = Math.max(0, Math.round((O.borderMarginPx || 0) * scale));
  const featherPx = Math.max(0, Math.round((O.borderFeatherPx || 0) * scale));
  const blurRadius = Math.max(1, Math.round((O.varianceBlurPx || 0) * Math.min(W, H) / Math.max(1, O.varianceBlurRef || 256)));

  // Resolve source masks at render resolution.
  const ch = maskChannels(qaMaskRgb);
  const building = new Uint8Array(total);
  let buildingPixels = 0;
  if (ch) {
    const mw = ch.width || W, mh = ch.height || H;
    for (let y = 0; y < H; y++) {
      const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
      for (let x = 0; x < W; x++) {
        const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
        if (ch.building[my * mw + mx] >= O.channelThreshold) { building[y * W + x] = 1; buildingPixels++; }
      }
    }
  }
  const water = new Uint8Array(total);
  let waterPixels = 0;
  if (waterMask && maskWidth && maskHeight) {
    for (let y = 0; y < H; y++) {
      const my = Math.min(maskHeight - 1, Math.floor((y * maskHeight) / H));
      for (let x = 0; x < W; x++) {
        const mx = Math.min(maskWidth - 1, Math.floor((x * maskWidth) / W));
        if (waterMask[my * maskWidth + mx] > 0) { water[y * W + x] = 1; waterPixels++; }
      }
    }
  }

  // Zone base colours measured on the interior so the border base matches the
  // style's actual rendered palette (water falls back to the style water tone).
  const stride = Math.max(1, Math.round(O.baseSampleStride * Math.min(W, H) / 1024));
  let gr = 0, gg = 0, gb = 0, gn = 0;
  let wr = 0, wg = 0, wb = 0, wn = 0;
  for (let y = marginPx; y < H - marginPx; y += stride) {
    for (let x = marginPx; x < W - marginPx; x += stride) {
      const p = y * W + x;
      if (water[p]) {
        const i = p * 3;
        wr += src[i]; wg += src[i + 1]; wb += src[i + 2]; wn++;
      } else if (!building[p]) {
        const i = p * 3;
        gr += src[i]; gg += src[i + 1]; gb += src[i + 2]; gn++;
      }
    }
  }
  const waterTone = style && ISO3D_WATER_LOCK_RGB[style] ? ISO3D_WATER_LOCK_RGB[style] : [96, 128, 144];
  const groundBase = gn > 0 ? [gr / gn, gg / gn, gb / gn] : [226, 223, 216];
  const waterBase = wn > 0 ? [wr / wn, wg / wn, wb / wn] : waterTone;

  const blurred = separableBlurRgb(src, W, H, blurRadius);
  const out = Uint8Array.from(src);
  let openGroundLockedPixels = 0, waterLockedPixels = 0, changedPixels = 0, sumAbs = 0;
  let borderHardPixels = 0, borderFeatherPixels = 0, interiorPixels = 0;

  for (let y = 0; y < H; y++) {
    const dy = Math.min(y, H - 1 - y);
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const i = p * 3;
      const d = Math.min(x, W - 1 - x, dy);
      let lr = src[i], lg = src[i + 1], lb = src[i + 2];

      // Mask-isolated WATER / OPEN_GROUND variance lock (building pixels are
      // left untouched). Building footprints in the source stay crisp.
      if (!building[p]) {
        const isWater = !!water[p];
        if (isWater) waterLockedPixels++; else openGroundLockedPixels++;
        const m = isWater ? O.waterVarianceMix : O.openGroundVarianceMix;
        const maxD = Math.max(0, isWater ? O.waterMaxDelta : O.openGroundMaxDelta);
        const lockChannel = (v, b) => {
          let out = v + (b - v) * m;
          const d = out - b;
          if (Math.abs(d) > maxD) out = b + Math.sign(d) * maxD;
          return out;
        };
        lr = lockChannel(lr, blurred[i]);
        lg = lockChannel(lg, blurred[i + 1]);
        lb = lockChannel(lb, blurred[i + 2]);
      }

      let nr = lr, ng = lg, nb = lb;
      if (d < marginPx + featherPx) {
        const zone = water[p] ? waterBase : groundBase;
        const bm = O.borderBaseBlurMix;
        const br = zone[0] * (1 - bm) + blurred[i] * bm;
        const bg = zone[1] * (1 - bm) + blurred[i + 1] * bm;
        const bb = zone[2] * (1 - bm) + blurred[i + 2] * bm;
        if (d < marginPx) {
          nr = br; ng = bg; nb = bb;
          borderHardPixels++;
        } else {
          const t = (d - marginPx) / featherPx;
          nr = br + (lr - br) * t;
          ng = bg + (lg - bg) * t;
          nb = bb + (lb - bb) * t;
          borderFeatherPixels++;
        }
      } else {
        interiorPixels++;
      }
      const r = clampByte(nr), g = clampByte(ng), b = clampByte(nb);
      if (r !== src[i] || g !== src[i + 1] || b !== src[i + 2]) { changedPixels++; sumAbs += Math.abs(r - src[i]) + Math.abs(g - src[i + 1]) + Math.abs(b - src[i + 2]); }
      out[i] = r; out[i + 1] = g; out[i + 2] = b;
    }
  }
  const stats = {
    applied: changedPixels > 0,
    borderMarginPx: marginPx,
    borderFeatherPx: featherPx,
    borderHardPixels,
    borderFeatherPixels,
    interiorPixels,
    openGroundLockedPixels,
    waterLockedPixels,
    buildingPixels,
    waterPixels,
    blurRadius,
    openGroundVarianceMix: O.openGroundVarianceMix,
    waterVarianceMix: O.waterVarianceMix,
    openGroundMaxDelta: O.openGroundMaxDelta,
    waterMaxDelta: O.waterMaxDelta,
    borderBaseBlurMix: O.borderBaseBlurMix,
    groundBase: groundBase.map((v) => +v.toFixed(1)),
    waterBase: waterBase.map((v) => +v.toFixed(1)),
    changedPixels,
    meanAbsDelta: changedPixels ? +(sumAbs / (changedPixels * 3)).toFixed(3) : 0,
  };
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: W,
    height: H,
    applied: stats.applied,
    stats,
  };
}
