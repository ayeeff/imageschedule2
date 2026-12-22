// scripts/lib/water_mark.mjs
//
// Marks verified open water in the CONDITIONING image - the picture the model is
// shown, never the baseline the gates compare against.
//
// Why: in the Sentinel-2 ground truth, Hong Kong harbour water and forest are
// nearly the same dark green, so the model cannot tell them apart from the image
// alone. No wording tells it WHERE the water is, which is why a cell with a
// verified water clause still gets buildings or forest painted over the harbour.
// The verified water map already travels in the preflight artifact, so the
// placement can be shown instead of described.
//
// The gates keep using the raw satellite: this only changes what the model sees.

import sharp from "sharp";
import { decodeBlockMap } from "./cover_classify.mjs";

export const WATER_MARK_STRENGTH = 0.55;
export const WATER_MARK_RGB = [38, 118, 128];

/**
 * Tint the verified-water area of a conditioning image.
 * `waterMapB64` is the preflight artifact's 64x64 block map (0..255 per block).
 * Returns the original buffer when there is no map.
 */
export async function markVerifiedWater(satBuf, waterMapB64, {
  strength = WATER_MARK_STRENGTH,
  rgb = WATER_MARK_RGB,
} = {}) {
  const blocks = decodeBlockMap(waterMapB64);
  if (!blocks || !blocks.length) return satBuf;
  const grid = Math.round(Math.sqrt(blocks.length));
  if (grid * grid !== blocks.length) return satBuf;

  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const out = Buffer.from(data);
  const sx = grid / W;
  const sy = grid / H;

  for (let y = 0; y < H; y++) {
    const gy = Math.max(0, Math.min(grid - 1, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(grid - 1, y0 + 1);
    const fy = gy - y0;
    for (let x = 0; x < W; x++) {
      const gx = Math.max(0, Math.min(grid - 1, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(grid - 1, x0 + 1);
      const fx = gx - x0;
      const top = blocks[y0 * grid + x0] * (1 - fx) + blocks[y0 * grid + x1] * fx;
      const bottom = blocks[y1 * grid + x0] * (1 - fx) + blocks[y1 * grid + x1] * fx;
      const m = ((top * (1 - fy) + bottom * fy) / 255) * strength;
      if (m <= 0.01) continue;
      const i = (y * W + x) * 3;
      out[i] = Math.round(data[i] * (1 - m) + rgb[0] * m);
      out[i + 1] = Math.round(data[i + 1] * (1 - m) + rgb[1] * m);
      out[i + 2] = Math.round(data[i + 2] * (1 - m) + rgb[2] * m);
    }
  }

  return sharp(out, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}
