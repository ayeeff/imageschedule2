// Flatness-first land/water discrimination.
//
// Hong Kong shaded forest and Hong Kong harbour water are the same hue in the
// dark Sentinel-2 imagery: both sit near 150-160 degrees, both are dark, and
// the raw channel means are within a few units of each other. Measured on the
// ground-truth satellite archive: harbour water rgb(23,57,43), forested slope
// rgb(12,53,33), forest canopy rgb(12,38,9). A hue-only classifier cannot
// separate the first two - it can only separate water from the darkest forest.
//
// What actually separates them is surface texture. Open water is a smooth
// surface; canopy is not. So this module makes local uniformity the PRIMARY
// discriminator and hue the SECONDARY one, and it applies the same measure to
// the source satellite and to the rendered tile. That symmetry is what lets a
// render be compared to its source POSITIONALLY: "there is flat teal here, and
// the source has no flat water here" is an invented-sea claim, while "the
// source has flat water here and the render has none" is a dropped-water
// claim. Both are per-pixel facts that a global fraction can never express.
//
// Measured on the sinosphere post-redo-lfw run (135 cells, 134 paid renders):
// the previous hue-only `measureLandCover` reported 42-52% "water" on forest
// renders whose water was entirely jade-green canopy, which is why 114 of 135
// cells failed `rendererGateOk` on `noFakeWater` alone.

export const BLOCK_PX = 16;
export const GRID = 256;

// A block whose luminance coefficient of variation is at or below this is a
// smooth surface: open water, a road apron, a tiled plaza, a shadow.
export const FLAT_CV = 0.055;
// A block above this is textured: canopy, hillside, rubble, a built district.
export const TEXTURED_CV = 0.11;
// A water region must cover at least this share of the tile to be water.
// A single pagoda roof is flat and teal; it is not a lake.
export const MIN_WATER_REGION_SHARE = 0.035;

const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Per-block statistics over a downsampled RGB buffer.
 * `rgb` is { data, width, height } with `data` as raw RGB, 3 channels.
 */
export function computeBlocks(rgb, { size = GRID, block = BLOCK_PX } = {}) {
  const { data, width, height } = rgb;
  const bw = Math.ceil(width / block);
  const bh = Math.ceil(height / block);
  const n = bw * bh;
  const sum = new Float64Array(n), sum2 = new Float64Array(n), cnt = new Float64Array(n);
  const rs = new Float64Array(n), gs = new Float64Array(n), bs = new Float64Array(n);
  for (let y = 0; y < height; y++) {
    const by = Math.floor(y / block) * bw;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = luma(r, g, b);
      const bi = by + Math.floor(x / block);
      sum[bi] += l; sum2[bi] += l * l; cnt[bi]++;
      rs[bi] += r; gs[bi] += g; bs[bi] += b;
    }
  }
  const blocks = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = cnt[i];
    if (!c) { blocks[i] = null; continue; }
    const m = sum[i] / c;
    const v = Math.max(0, sum2[i] / c - m * m);
    const r = rs[i] / c, g = gs[i] / c, b = bs[i] / c;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    blocks[i] = {
      i, x: i % bw, y: Math.floor(i / bw), n: c,
      l: m, cv: m > 0 ? Math.sqrt(v) / m : 1,
      r, g, b, chroma: mx > 0 ? (mx - mn) / mx : 0,
    };
  }
  return { blocks, bw, bh, blockPx: block, size };
}

/**
 * Source-side water blocks.
 *
 * Dark Sentinel-2 harbour water is NOT blue-dominant - it is green-dominant
 * (rgb 23,57,43) because of silt and vegetation in the shallows. Requiring
 * blue-dominance alone is what let the old mask miss it. The rule here is
 * therefore: the block must be SMOOTH, and it must be dark or cool. Smoothness
 * is what keeps dark forest shadow out: canopy has a high CV.
 */
export function classifySourceBlocks({ blocks, bw, bh }) {
  const mask = new Uint8Array(blocks.length);
  const kinds = new Uint8Array(blocks.length); // 0 other, 1 water, 2 forest, 3 built
  for (const b of blocks) {
    if (!b) continue;
    const cool = b.b >= b.r + 2;
    const blueDominant = b.b >= b.g - 6 && b.b >= b.r + 6;
    const flat = b.cv <= FLAT_CV;
    const textured = b.cv > TEXTURED_CV;
    if (flat && (blueDominant || (b.l < 70 && cool))) { mask[b.i] = 1; kinds[b.i] = 1; }
    else if (textured && b.g >= b.r + 3 && b.g >= b.b + 4) { kinds[b.i] = 2; }
    else if (b.l >= 95 && b.chroma < 0.28) { kinds[b.i] = 3; }
  }
  return { mask, kinds, bw, bh };
}

/**
 * Render-side water blocks.
 *
 * Stylised water is a smooth cyan/teal plate: high blue, blue close to green,
 * and low texture. Stylised foliage is green-dominant and textured. A pagoda
 * roof is also teal and also flat, which is why a water region must be a
 * connected region of meaningful area, not just any flat teal block.
 */
export function classifyRenderBlocks({ blocks, bw, bh }) {
  const kinds = new Uint8Array(blocks.length); // 0 other, 1 water, 2 forest, 3 built
  for (const b of blocks) {
    if (!b) continue;
    const cyan = b.b >= b.r + 12 && b.b >= b.g - 18;
    const green = b.g >= b.r + 5 && b.g >= b.b + 5;
    const flat = b.cv <= FLAT_CV;
    const textured = b.cv > TEXTURED_CV;
    if (cyan && flat && b.l >= 40 && b.l <= 215) kinds[b.i] = 1;
    else if (green && textured) kinds[b.i] = 2;
    else if (b.l >= 95 && b.chroma < 0.28) kinds[b.i] = 3;
  }
  return { kinds, bw, bh };
}

/**
 * Keep only the largest connected water region, and only if it is a real
 * region rather than a roof-sized patch. Returns a 0/1 mask.
 */
export function largestWaterRegion(kinds, bw, bh, { minShare = MIN_WATER_REGION_SHARE } = {}) {
  const seen = new Uint8Array(kinds.length);
  const stack = [];
  let best = null;
  for (let s = 0; s < kinds.length; s++) {
    if (kinds[s] !== 1 || seen[s]) continue;
    stack.length = 0; stack.push(s); seen[s] = 1;
    const region = [];
    while (stack.length) {
      const i = stack.pop();
      region.push(i);
      const x = i % bw, y = Math.floor(i / bw);
      const nb = [[x+1,y],[x-1,y],[x,y+1],[x,y-1]];
      for (const [nx, ny] of nb) {
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const j = ny * bw + nx;
        if (seen[j] || kinds[j] !== 1) continue;
        seen[j] = 1; stack.push(j);
      }
    }
    if (!best || region.length > best.length) best = region;
  }
  const mask = new Uint8Array(kinds.length);
  if (!best) return { mask, share: 0, blocks: 0 };
  const total = bw * bh;
  const share = best.length / total;
  if (share < minShare) return { mask, share, blocks: best.length };
  for (const i of best) mask[i] = 1;
  return { mask, share, blocks: best.length };
}

/**
 * Positional comparison of a render against its source, block by block.
 *
 * - inventedSea : render paints flat water where the source has none.
 * - droppedWater: source has flat water where the render paints none.
 * - builtOnWater: render paints structure on source water.
 * - forestOnWater: render paints texture on source water.
 * All four are shares of the relevant region, so they are directly comparable
 * to the existing fractional gates.
 */
export function compareRenderToSource(renderKinds, sourceKinds, bw, bh) {
  let srcWater = 0, invSea = 0, drop = 0, builtOnWater = 0, forestOnWater = 0;
  let srcLand = 0, waterOnLand = 0;
  for (let i = 0; i < renderKinds.length; i++) {
    const s = sourceKinds[i];
    const r = renderKinds[i];
    if (s === 1) {
      srcWater++;
      if (r === 1) { /* kept */ }
      else if (r === 3) builtOnWater++;
      else if (r === 2) forestOnWater++;
      else drop++;
    } else {
      srcLand++;
      if (r === 1) waterOnLand++;
    }
  }
  return {
    srcWaterShare: srcWater / (bw * bh),
    inventedSea: srcLand ? waterOnLand / srcLand : 0,
    droppedWater: srcWater ? drop / srcWater : 0,
    builtOnWater: srcWater ? builtOnWater / srcWater : 0,
    forestOnWater: srcWater ? forestOnWater / srcWater : 0,
  };
}
