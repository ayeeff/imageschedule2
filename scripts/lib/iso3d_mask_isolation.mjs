// scripts/lib/iso3d_mask_isolation.mjs
//
// Stage 3 v17 mask isolation: keeps the generated render strictly inside the
// tile's active interior mask. WATER and OPEN_GROUND zones are clamped to a
// low-variance blurred base (extreme outlier structures are pulled back while
// the style's ground texture survives so FAIL_UNRENDERED stays green), and the
// 16px zero + 16px feather perimeter guard replaces generated border pixels
// with the zone base so no roof, wall or shoreline crosses a tile seam.
import { ISO3D_WATER_LOCK_RGB } from "./iso3d_vector_composite.mjs";
import { pixelIsStyleWater } from "./iso3d_gate.mjs";
import { pixelIsForest } from "./post_render.mjs";
import { synthesizeIso3dTexturePatches } from "./iso3d_texture_patch.mjs";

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
  vegHallucClampMix: 0.78,
  vegBuildingGuardPx: 8,
  cyberpunkOpenNeonClampMix: 0.75,
  channelThreshold: 128,
  baseSampleStride: 4,
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function maskChannels(qaMask) {
  if (!qaMask) return null;
  if (qaMask.channels && qaMask.channels.building) {
    return {
      building: qaMask.channels.building,
      road: qaMask.channels.roadStroke || qaMask.channels.roadCenterline || qaMask.channels.road || null,
      width: qaMask.width,
      height: qaMask.height,
    };
  }
  if (!qaMask.data) return null;
  const mw = qaMask.width, mh = qaMask.height;
  const building = new Uint8Array(mw * mh);
  const road = new Uint8Array(mw * mh);
  const channels = qaMask.channelsCount || 3;
  for (let p = 0; p < mw * mh; p++) {
    building[p] = qaMask.data[p * channels] || 0;
    road[p] = channels >= 2 ? (qaMask.data[p * channels + 1] || 0) : 0;
  }
  return { building, road, width: mw, height: mh };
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
  greenMask = null,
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
  const road = new Uint8Array(total);
  let buildingPixels = 0;
  if (ch) {
    const mw = ch.width || W, mh = ch.height || H;
    for (let y = 0; y < H; y++) {
      const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
      for (let x = 0; x < W; x++) {
        const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
        const sp = my * mw + mx;
        if (ch.building[sp] >= O.channelThreshold) { building[y * W + x] = 1; buildingPixels++; }
        if (ch.road && ch.road[sp] >= O.channelThreshold) road[y * W + x] = 1;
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

  // Dilate building mask slightly for veg/open-ground anti-hallucination clamps
  // so roof overhangs and tree-fringed facades inside the built cluster are
  // never clamped back to green.
  const bGuardR = Math.max(0, Math.round((O.vegBuildingGuardPx || 0) * scale));
  const buildingGuard = new Uint8Array(building);
  if (bGuardR > 0 && buildingPixels > 0) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!building[y * W + x]) continue;
        const y0 = Math.max(0, y - bGuardR), y1 = Math.min(H - 1, y + bGuardR);
        const x0 = Math.max(0, x - bGuardR), x1 = Math.min(W - 1, x + bGuardR);
        for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) buildingGuard[yy * W + xx] = 1;
      }
    }
  }

  // Compute non-structure, non-water vegetation base colour inside greenMask so
  // hallucinated buildings/roads inside VEG_MASK can be clamped back to foliage
  // without ever shifting into the style's water envelope.
  const veg = new Uint8Array(total);
  let vegPixels = 0, vr = 0, vg = 0, vb = 0, vn = 0;
  const isStrictVegSample = (r, g, b) => {
    if (!pixelIsForest(r, g, b)) return false;
    if (style && pixelIsStyleWater(style, r, g, b)) return false;
    if (style === "cyberpunk" && (g < r + 10 || g < b + 8)) return false;
    return true;
  };
  if (greenMask && maskWidth && maskHeight) {
    for (let y = 0; y < H; y++) {
      const my = Math.min(maskHeight - 1, Math.floor((y * maskHeight) / H));
      for (let x = 0; x < W; x++) {
        const mx = Math.min(maskWidth - 1, Math.floor((x * maskWidth) / W));
        const p = y * W + x;
        if (greenMask[my * maskWidth + mx] > 0 && !buildingGuard[p] && !water[p]) {
          veg[p] = 1;
          vegPixels++;
          const i = p * 3;
          if (isStrictVegSample(src[i], src[i + 1], src[i + 2])) {
            vr += src[i]; vg += src[i + 1]; vb += src[i + 2]; vn++;
          }
        }
      }
    }
  }
  let vegBase = vn > 0 ? [vr / vn, vg / vn, vb / vn] : (style === "cyberpunk" ? [46, 128, 56] : [...groundBase]);
  if (style === "cyberpunk" && (vegBase[1] < Math.max(vegBase[0], vegBase[2]) + 20 || vegBase[2] > vegBase[0] + 10)) {
    vegBase = [46, 128, 56];
  }
  if (style && pixelIsStyleWater(style, Math.round(vegBase[0]), Math.round(vegBase[1]), Math.round(vegBase[2]))) {
    vegBase = style === "cyberpunk" ? [46, 128, 56] : [88, 132, 74];
  }

  const blurred = separableBlurRgb(src, W, H, blurRadius);
  const out = Uint8Array.from(src);
  const hashFoliage = (ix, iy) => {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295 - 0.5;
  };
  const foliageNoise = (x, y, step) => {
    const fx = x / step, fy = y / step;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const n00 = hashFoliage(x0, y0), n10 = hashFoliage(x0 + 1, y0), n01 = hashFoliage(x0, y0 + 1), n11 = hashFoliage(x0 + 1, y0 + 1);
    return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
  };
  const vegTargetMask = new Uint8Array(total);
  const vegValidMask = new Uint8Array(total);
  const cyberOpenMask = new Uint8Array(total);
  const cyberOpenValid = new Uint8Array(total);
  if (vegPixels > 0) {
    for (let p = 0; p < total; p++) {
      if (!veg[p]) continue;
      const i = p * 3;
      if (isStrictVegSample(src[i], src[i + 1], src[i + 2])) {
        vegValidMask[p] = 1;
      }
    }
  }
  let openGroundLockedPixels = 0, waterLockedPixels = 0, vegHallucClampedPixels = 0, changedPixels = 0, sumAbs = 0;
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
        if (veg[p] && style && O.vegHallucClampMix > 0 && (style === "cyberpunk" || !pixelIsStyleWater(style, lr, lg, lb) || (style === "isometric" && lb > lr + 12 && lg > lr + 10)) && !pixelIsForest(lr, lg, lb)) {
          const dist = Math.hypot(lr - vegBase[0], lg - vegBase[1], lb - vegBase[2]);
          const mx = Math.max(lr, lg, lb), mn = Math.min(lr, lg, lb);
          const isIsoCyan = style === "isometric" && lb > lr + 12 && lg > lr + 10;
          const nonGreen = Math.max(lr, lb) > lg + 6 || (0.299 * lr + 0.587 * lg + 0.114 * lb) > 195 || (style === "isometric" && (mx - mn) < 22 && dist >= 38) || isIsoCyan;
          const isCyberDarkPark = style === "cyberpunk" && dist >= 16;
          if ((dist >= 58 && nonGreen) || isCyberDarkPark || isIsoCyan) {
            const vm = (isCyberDarkPark || isIsoCyan) ? 1.0 : Math.max(O.vegHallucClampMix, 0.92);
            const canopyScale = style === "cyberpunk" ? 44 : 28;
            const canopy = (foliageNoise(x, y, 5) * 0.65 + foliageNoise(x + 23, y + 41, 14) * 0.35) * canopyScale;
            const tr = vegBase[0] + canopy * 0.65;
            const tg = vegBase[1] + canopy * 1.15;
            const tb = vegBase[2] + canopy * 0.55;
            lr = lr + (tr - lr) * vm;
            lg = lg + (tg - lg) * vm;
            lb = lb + (tb - lb) * vm;
            if (vm >= 0.95) vegTargetMask[p] = 1;
            vegHallucClampedPixels++;
          }
        } else if (style === "cyberpunk" && !buildingGuard[p] && !road[p] && !water[p] && O.cyberpunkOpenNeonClampMix > 0) {
          const lum = 0.299 * lr + 0.587 * lg + 0.114 * lb;
          const groundLum = 0.299 * groundBase[0] + 0.587 * groundBase[1] + 0.114 * groundBase[2];
          const mx = Math.max(lr, lg, lb), mn = Math.min(lr, lg, lb);
          if (groundLum < 75 && ((lum > 85 && (mx - mn) > 22) || lum < groundLum - 22 || Math.hypot(lr - groundBase[0], lg - groundBase[1], lb - groundBase[2]) > 34)) {
            lr = groundBase[0];
            lg = groundBase[1];
            lb = groundBase[2];
            cyberOpenMask[p] = 1;
          } else {
            cyberOpenValid[p] = 1;
          }
        }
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
  if (vegHallucClampedPixels > 0 && W >= 64 && H >= 64) {
    // Dilate vegTargetMask by 1px inside veg[p] to catch 1px anti-aliased halos
    const dilTarget = new Uint8Array(vegTargetMask);
    for (let y = 1; y + 1 < H; y++) {
      for (let x = 1; x + 1 < W; x++) {
        const p = y * W + x;
        if (!veg[p] || vegTargetMask[p]) continue;
        if (vegTargetMask[p - 1] || vegTargetMask[p + 1] || vegTargetMask[p - W] || vegTargetMask[p + W]) dilTarget[p] = 1;
      }
    }
    synthesizeIso3dTexturePatches({
      srcData: src,
      outData: out,
      width: W,
      height: H,
      targetMask: dilTarget,
      validMask: vegValidMask,
      baseRgbAt: () => vegBase,
      isUnsafeColor: (r, g, b) => !!(style && pixelIsStyleWater(style, r, g, b)),
      patchSize: 16,
      detailGain: 1.0,
      fallbackClumpAmp: 22,
      fallbackMode: style === "cyberpunk" ? "tree_canopy" : "clumps",
    });
  }
  if (style === "cyberpunk" && W >= 64 && H >= 64) {
    let cyberHasTarget = false;
    for (let p = 0; p < total; p++) if (cyberOpenMask[p]) { cyberHasTarget = true; break; }
    if (cyberHasTarget) {
      synthesizeIso3dTexturePatches({
        srcData: src,
        outData: out,
        width: W,
        height: H,
        targetMask: cyberOpenMask,
        validMask: cyberOpenValid,
        baseRgbAt: () => groundBase,
        patchSize: 16,
        detailGain: 1.0,
        fallbackClumpAmp: 12,
      });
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
    vegPixels,
    vegHallucClampedPixels,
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
