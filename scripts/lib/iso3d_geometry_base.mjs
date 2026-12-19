// scripts/lib/iso3d_geometry_base.mjs
//
// v20 deterministic Stage-1 geometry base (no paid call): rasterizes the
// resolved individual footprints, source water mask and road strokes into a
// clean neutral 2.5D base plate (ground, water fill, road lanes, roof fills,
// capped wall bands and thin outlines) that is pixel-aligned with qa_mask.png.
// It replaces the FLUX geometry pass, whose output drifted from the source
// footprints (edge IoU 0.10-0.34, box ratios 15-20) before style conditioning.
// Pure JS on RGB buffers + binary masks, so the smoke suite exercises it directly.

export const ISO3D_GEOMETRY_BASE_DEFAULTS = Object.freeze({
  ground: Object.freeze([238, 236, 230]),
  waterFill: Object.freeze([221, 232, 238]),
  waterLine: Object.freeze([112, 144, 160]),
  roadLine: Object.freeze([96, 100, 106]),
  // v20: warm, non-neutral building colours (chroma > 18) so outlines/walls
  // are not misread as neutral asphalt bands by the alignment road detector.
  roofFill: Object.freeze([235, 229, 214]),
  wallFill: Object.freeze([214, 202, 184]),
  outline: Object.freeze([92, 78, 62]),
  grainAmp: 6,
  outlinePx: 2,
  borderClearPx: 0,
  extrusionK: 0.06,
  minExtrusionPx: 1,
  maxExtrusionPx: 12,
});

const clampByte = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

function setPx(data, W, H, x, y, c) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
}

/**
 * Render the deterministic geometry base.
 * Inputs are all local:
 *   - width/height
 *   - qaMaskRgb (R=building, G=road stroke, B=water boundary) optional when
 *     channels are supplied
 *   - channels { building, roadStroke, water, waterBoundary } (0/1 masks)
 *   - waterMask binary water mask (fallback when channels.water is absent)
 *   - footprintBoxes resolved non-overlapping individual boxes [{x,y,w,h,area}]
 *   - activeMask perimeter-guard mask (optional); inactive pixels stay ground
 *   - scaleCap { extrusionK, minExtrusionPx, maxExtrusionPx } (optional)
 */
export function renderIso3dGeometryBaseRgb({
  width,
  height,
  qaMaskRgb = null,
  channels = null,
  waterMask = null,
  footprintBoxes = [],
  activeMask = null,
  scaleCap = null,
  options = {},
} = {}) {
  const W = Math.max(1, Math.round(Number(width) || qaMaskRgb?.width || 0));
  const H = Math.max(1, Math.round(Number(height) || qaMaskRgb?.height || 0));
  if (!W || !H) throw new Error("iso3d-geometry-base: width/height required");
  const O = { ...ISO3D_GEOMETRY_BASE_DEFAULTS, ...options };
  const total = W * H;
  const data = new Uint8Array(total * 3);
  const grainAmp = Math.max(0, Math.round(Number(O.grainAmp) || 0));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const i = p * 3;
      // Deterministic low-amplitude ground grain: gives the neutral base a
      // subtle surface texture (keeps block CV below structure threshold and
      // avoids a flat border-energy ratio artifact).
      const h = Math.imul((x + 374761393) | 0, 668265263) ^ Math.imul((y + 1274126177) | 0, 2246822519);
      const g = grainAmp ? (((h >>> 16) & 0xff) / 255 * 2 - 1) * grainAmp : 0;
      data[i] = clampByte(O.ground[0] + g);
      data[i + 1] = clampByte(O.ground[1] + g);
      data[i + 2] = clampByte(O.ground[2] + g);
    }
  }
  let building = channels && channels.building ? channels.building : null;
  let road = channels && (channels.roadStroke || channels.road) ? (channels.roadStroke || channels.road) : null;
  let water = channels && channels.water ? channels.water : waterMask;
  let waterBoundary = channels && (channels.waterBoundary || channels.waterBoundaryStroke)
    ? (channels.waterBoundary || channels.waterBoundaryStroke)
    : null;
  if (qaMaskRgb && qaMaskRgb.data) {
    const q = qaMaskRgb.data;
    if (!building) building = new Uint8Array(total);
    if (!road) road = new Uint8Array(total);
    if (!waterBoundary) waterBoundary = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
      const i = p * 3;
      if (!channels || !channels.building) building[p] = q[p] >= 128 ? 1 : 0;
      if (!channels || !(channels.roadStroke || channels.road)) road[p] = q[p * 3 + 1] >= 128 ? 1 : 0;
      if (!channels || !(channels.waterBoundary || channels.waterBoundaryStroke)) waterBoundary[p] = q[p * 3 + 2] >= 128 ? 1 : 0;
    }
  }
  const borderClear = Math.max(0, Math.round(Number(O.borderClearPx) || 0));
  const activeOk = (p) => {
    if (activeMask && !activeMask[p]) return false;
    if (borderClear > 0) {
      const x = p % W, y = (p - x) / W;
      if (Math.min(x, y, W - 1 - x, H - 1 - y) < borderClear) return false;
    }
    return true;
  };

  // 1) Source water fill (only inside the active interior).
  let waterPixels = 0;
  if (water) {
    for (let p = 0; p < total; p++) {
      if (!water[p] || !activeOk(p)) continue;
      const i = p * 3;
      data[i] = O.waterFill[0]; data[i + 1] = O.waterFill[1]; data[i + 2] = O.waterFill[2];
      waterPixels++;
    }
  }

  // 2) Road lane strokes (already masked out of building footprints upstream).
  let roadPixels = 0;
  if (road) {
    for (let p = 0; p < total; p++) {
      if (!road[p] || !activeOk(p)) continue;
      if (building && building[p]) continue;
      const x = p % W, y = (p - x) / W;
      setPx(data, W, H, x, y, O.roadLine);
      roadPixels++;
    }
  }

  // 3) Water boundary lines.
  let waterLinePixels = 0;
  if (waterBoundary) {
    for (let p = 0; p < total; p++) {
      if (!waterBoundary[p] || !activeOk(p)) continue;
      const x = p % W, y = (p - x) / W;
      setPx(data, W, H, x, y, O.waterLine);
      waterLinePixels++;
    }
  }

  // 4) Individual footprint roof/wall blocks, strictly inside each box.
  const k = Number.isFinite(Number(scaleCap?.extrusionK)) ? Number(scaleCap.extrusionK) : O.extrusionK;
  const minEx = Math.max(0, Math.round(Number.isFinite(Number(scaleCap?.minExtrusionPx)) ? Number(scaleCap.minExtrusionPx) : O.minExtrusionPx));
  const maxEx = Math.max(minEx, Math.round(Number.isFinite(Number(scaleCap?.maxExtrusionPx)) ? Number(scaleCap.maxExtrusionPx) : O.maxExtrusionPx));
  const t = Math.max(1, Math.round(O.outlinePx));
  let activeBoxes = 0, roofPixels = 0, wallPixels = 0, outlinePixels = 0;
  for (const f of footprintBoxes || []) {
    const x0 = Math.max(0, Math.min(W, Math.round(f.x)));
    const y0 = Math.max(0, Math.min(H, Math.round(f.y)));
    const x1 = Math.max(x0, Math.min(W, Math.round(f.x + f.w)));
    const y1 = Math.max(y0, Math.min(H, Math.round(f.y + f.h)));
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 1 || bh < 1) continue;
    const area = Math.max(1, Math.round(Number.isFinite(Number(f.area)) ? Number(f.area) : bw * bh));
    let bandH = Math.max(minEx, Math.min(maxEx, Math.round(k * Math.sqrt(area))));
    const interiorH = Math.max(0, bh - 2 * t);
    bandH = Math.max(0, Math.min(bandH, interiorH));
    let touched = false;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const p = y * W + x;
        if (!activeOk(p)) continue;
        touched = true;
        const edge = x - x0 < t || x1 - 1 - x < t || y - y0 < t || y1 - 1 - y < t;
        const inWall = bandH > 0 && y >= y1 - t - bandH && y < y1 - t;
        if (edge) {
          setPx(data, W, H, x, y, O.outline);
          outlinePixels++;
        } else if (inWall) {
          setPx(data, W, H, x, y, O.wallFill);
          wallPixels++;
        } else {
          setPx(data, W, H, x, y, O.roofFill);
          roofPixels++;
        }
      }
    }
    if (touched) activeBoxes++;
  }

  // Clip everything outside the active interior back to ground (perimeter guard).
  if (activeMask) {
    for (let p = 0; p < total; p++) {
      if (activeMask[p]) continue;
      const x = p % W, y = (p - x) / W;
      const i = p * 3;
      const h = Math.imul((x + 374761393) | 0, 668265263) ^ Math.imul((y + 1274126177) | 0, 2246822519);
      const g = grainAmp ? (((h >>> 16) & 0xff) / 255 * 2 - 1) * grainAmp : 0;
      data[i] = clampByte(O.ground[0] + g);
      data[i + 1] = clampByte(O.ground[1] + g);
      data[i + 2] = clampByte(O.ground[2] + g);
    }
  }

  return {
    width: W,
    height: H,
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    stats: {
      deterministic: true,
      width: W,
      height: H,
      footprintBoxes: (footprintBoxes || []).length,
      activeBoxes,
      waterPixels,
      waterLinePixels,
      roadPixels,
      roofPixels,
      wallPixels,
      outlinePixels,
      groundPixels: total - roofPixels - wallPixels - outlinePixels,
      extrusionK: k,
      grainAmp,
      minExtrusionPx: minEx,
      maxExtrusionPx: maxEx,
      outlinePx: t,
      borderClearPx: borderClear,
    },
  };
}
