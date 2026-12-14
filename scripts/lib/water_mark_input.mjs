// scripts/lib/water_mark_input.mjs
//
// Marks the VERIFIED open water in the conditioning input (input_image_0).
//
// Why this exists: in the Hong Kong satellite, harbour water and forest are
// nearly the same dark green. The flatness-first classifier tells them apart by
// texture, but the model only sees the image, so it cannot tell where the water
// is - and it paints land over the harbour, or water over the forest. Wording
// cannot fix placement. The preflight artifact already carries the verified
// water map (64x64), so the water can be marked in the input image without
// measuring anything new.
//
// Only verified water is marked: the map is the satellite water mask
// intersected with OSM kind=ocean, so this never establishes a water fraction
// and never marks water the policy does not already accept.
//
// The gates are untouched: they still compare the render against the RAW
// satellite. This changes what the model is shown, never what it is judged on.

import sharp from "sharp";

export const WATER_MARK_DEFAULTS = Object.freeze({
  // A clear teal close to the sinosphere open-water colour, so the marked area
  // already reads as water to the model.
  tint: [38, 122, 132],
  // How far a fully verified pixel is pulled towards the tint. The satellite's
  // own texture survives underneath, so the model still sees the real coast.
  strength: 0.5,
});

export const WATER_MARK_ENHANCE_DEFAULTS = Object.freeze({
  // Water hue, but the source's own brightness structure is kept and its glints
  // are lifted, so the marked area reads as a reflective surface instead of a
  // flat fill. The tint style pulls every pixel towards one colour, which
  // flattens exactly the smoothness that makes water look like water.
  tint: [44, 132, 142],
  strength: 0.7,
  sheen: 0.55, // how far the naturally brighter pixels are lifted
  glow: 0.08, // broad brightening of the whole water area
  minRel: 0.55,
  maxRel: 1.9,
});

function sampleBilinear(map, grid, fx, fy) {
  const x0 = Math.max(0, Math.min(grid - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(grid - 1, Math.floor(fy)));
  const x1 = Math.min(grid - 1, x0 + 1);
  const y1 = Math.min(grid - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const a = map[y0 * grid + x0], b = map[y0 * grid + x1];
  const c = map[y1 * grid + x0], d = map[y1 * grid + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/**
 * Returns a marked copy of the satellite input. The caller's buffer is never
 * modified: the gates and the measurements keep using the raw satellite.
 */
export async function markVerifiedWater(satBuf, waterMap, opts = {}) {
  const { tint, strength } = { ...WATER_MARK_DEFAULTS, ...opts };
  if (!waterMap || !waterMap.length) return { buf: satBuf, marked: false, coverage: 0 };
  const grid = Math.round(Math.sqrt(waterMap.length));
  if (grid * grid !== waterMap.length) return { buf: satBuf, marked: false, coverage: 0 };

  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const out = Buffer.from(data);
  let markedPx = 0;
  for (let y = 0; y < H; y++) {
    const gy = ((y + 0.5) / H) * grid - 0.5;
    for (let x = 0; x < W; x++) {
      const gx = ((x + 0.5) / W) * grid - 0.5;
      const a = sampleBilinear(waterMap, grid, gx, gy) / 255;
      if (a <= 0.02) continue;
      const k = Math.min(1, a) * strength;
      const i = (y * W + x) * 3;
      out[i] = Math.round(data[i] * (1 - k) + tint[0] * k);
      out[i + 1] = Math.round(data[i + 1] * (1 - k) + tint[1] * k);
      out[i + 2] = Math.round(data[i + 2] * (1 - k) + tint[2] * k);
      markedPx++;
    }
  }
  const buf = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  return { buf, marked: true, coverage: markedPx / (W * H), grid };
}

/**
 * Enhance-style mark: recolour the verified water into a water hue while keeping
 * the source's luminance structure, and lift the pixels that are already
 * brighter than their block so the surface keeps a reflective sheen.
 * Same contract as markVerifiedWater - the caller's buffer is never modified.
 */
export async function markVerifiedWaterEnhance(satBuf, waterMap, opts = {}) {
  const { tint, strength, sheen, glow, minRel, maxRel } = { ...WATER_MARK_ENHANCE_DEFAULTS, ...opts };
  if (!waterMap || !waterMap.length) return { buf: satBuf, marked: false, coverage: 0 };
  const grid = Math.round(Math.sqrt(waterMap.length));
  if (grid * grid !== waterMap.length) return { buf: satBuf, marked: false, coverage: 0 };

  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const out = Buffer.from(data);
  const bw = W / grid, bh = H / grid;

  // pass 1: median luminance of every block, water or not, so the map can be
  // interpolated without a step at the shoreline
  const medians = new Float32Array(grid * grid);
  for (let by = 0; by < grid; by++) {
    for (let bx = 0; bx < grid; bx++) {
      const x0 = Math.round(bx * bw), x1 = Math.round((bx + 1) * bw);
      const y0 = Math.round(by * bh), y1 = Math.round((by + 1) * bh);
      const L = [];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * W + x) * 3;
          L.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        }
      }
      L.sort((a, b) => a - b);
      medians[by * grid + bx] = L.length ? L[Math.floor(L.length / 2)] : 0;
    }
  }

  // pass 2: recolour, keep the structure, lift the glints
  let markedPx = 0;
  for (let y = 0; y < H; y++) {
    const gy = ((y + 0.5) / H) * grid - 0.5;
    for (let x = 0; x < W; x++) {
      const gx = ((x + 0.5) / W) * grid - 0.5;
      const a = sampleBilinear(waterMap, grid, gx, gy) / 255;
      if (a <= 0.02) continue;
      const med = sampleBilinear(medians, grid, gx, gy);
      if (med <= 0) continue;
      const i = (y * W + x) * 3;
      const L = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const rel = Math.max(minRel, Math.min(maxRel, L / med));
      const lift = 1 + glow + sheen * Math.max(0, rel - 1);
      const k = Math.min(1, a) * strength;
      out[i] = Math.round(data[i] * (1 - k) + Math.min(255, tint[0] * rel * lift) * k);
      out[i + 1] = Math.round(data[i + 1] * (1 - k) + Math.min(255, tint[1] * rel * lift) * k);
      out[i + 2] = Math.round(data[i + 2] * (1 - k) + Math.min(255, tint[2] * rel * lift) * k);
      markedPx++;
    }
  }

  const buf = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  return { buf, marked: true, coverage: markedPx / (W * H), grid, style: "enhance" };
}
