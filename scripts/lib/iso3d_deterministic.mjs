// scripts/lib/iso3d_deterministic.mjs
//
// Deterministic vector/shader renderer for near-empty tiles.
//
// WHY THIS EXISTS
// The Klein 4B endpoint has no mask / denoise / strength control, so a sparse
// tile (z15/7325_14549: 3% dark tree clumps, 6% forest) is restyled by
// diffusion with the same prompt scaffold as a dense one and the model invents
// hero buildings and colour-shifted blocks. Below a small source built-coverage
// threshold diffusion is the wrong tool: the tile has almost no fabric to
// restyle. This module routes those LAND / WATER_STYLE tiles to a deterministic
// 2.5D vector plate instead:
//   - source built blocks that carry real building material -> ink-framed
//     gable roof/wall house clusters with cast shadows and yard trees, kept
//     inside the source footprint;
//   - source built blocks that are dark olive/green clumps (tree cover, not
//     buildings: low mean luma, green not below red, green above blue) ->
//     tree cover: classifySourceBuiltBlocks moves them out of the built truth
//     into treeMask so the gate no longer demands buildings there;
//   - source canopy blocks (pixelIsForest share >= minBlockForestShare) and
//     tree blocks -> scattered round tree crowns (jittered lattice driven by
//     the smoothed canopy density field) with contact shadows, so the cover
//     reads as trees instead of grid squares;
//   - source water pixels inside the water mask -> flat style water tone;
//   - everything else -> a smooth ground ramp from the blurred source-block
//     luma plus soft mottling and deterministic micro-grain.
// Tree crowns cover their tree / canopy blocks densely enough that the block
// reads as green cover (never structure) while a low-alpha fringe breaks the
// block silhouette into neighbouring ground blocks without lifting them over
// the gate's structure cv threshold. Every style palette is chosen OUTSIDE
// that style's ISO3D_WATER_ENVELOPES so no ground / roof / wall / canopy pixel
// (or 4x4 downsample blend) counts as invented water. Same source + style ->
// identical bytes. Zero paid calls.
import { pixelIsIso3dWater } from "./iso3d_gate.mjs";
import { pixelIsForest } from "./post_render.mjs";

export const ISO3D_DETERMINISTIC_DEFAULTS = Object.freeze({
  // Below this source built share (and on LAND / WATER_STYLE only) the tile is
  // rendered deterministically instead of through FLUX.
  maxBuilt: 0.08,
  // A non-water, non-built block with at least this pixelIsForest share is
  // rendered as canopy cover.
  minBlockForestShare: 0.35,
  grid: 16,
  // Ground micro-grain: max +/- RGB shift (same delta on R, G and B).
  groundGrain: 4,
  // Soft ground mottling amplitude (same delta on R, G and B).
  groundMottle: 3,
  // Water ripple: max +/- RGB shift (kept inside the water envelope).
  waterRipple: 2,
  roofShade: 0.80,
  wallShade: 0.86,
  // Tree-crown lattice: cell spacing and radius as fractions of one gate-grid
  // block (size / grid; 64px at 1024/16). A candidate crown is planted when
  // canopyDensity + (hash - 0.5) * densityNoise >= densityThreshold.
  treeCellFrac: 0.15,
  treeRadiusMinFrac: 0.075,
  treeRadiusMaxFrac: 0.125,
  treeDensityThreshold: 0.24,
  treeDensityNoise: 0.18,
  // Density value given to a tree block (dark clump block) in the canopy field.
  treeDensity: 0.72,
  // A source built block with mean luma below this and g >= r - 8, g >= b + 8
  // is tree cover, not buildings.
  treeLumaMax: 128,
  // Max alpha of a tree crown fringe that spills into a non-canopy ground block.
  fringeAlphaMax: 0.28,
  seed: 0x51ed270b,
});

// Style palettes for the deterministic plate (RGB bytes). Colours are picked
// from the same style families as the swatches / infill palettes but verified
// against ISO3D_WATER_ENVELOPES: no roof, wall, ink, canopy or ground colour is
// classified as style water, and every canopy colour keeps g >= r + 5 and
// g >= b + 12 so its block reads as green cover, not structure.
export const DET_STYLE_PALETTES = Object.freeze({
  studioghibli: Object.freeze({
    water: Object.freeze([95, 196, 176]),
    ink: Object.freeze([30, 49, 61]),
    roofs: Object.freeze([[198, 118, 92], [214, 170, 132], [140, 160, 160], [172, 120, 96]].map((c) => Object.freeze(c))),
    walls: Object.freeze([[233, 217, 176], [226, 210, 190], [220, 214, 196], [236, 222, 190]].map((c) => Object.freeze(c))),
    canopies: Object.freeze([[86, 140, 78], [70, 124, 70], [104, 150, 88], [58, 108, 66]].map((c) => Object.freeze(c))),
    ground: Object.freeze([[118, 136, 96], [132, 148, 106], [146, 158, 118], [158, 168, 126]].map((c) => Object.freeze(c))),
  }),
  cyberpunk: Object.freeze({
    water: Object.freeze([96, 160, 160]),
    ink: Object.freeze([24, 33, 43]),
    roofs: Object.freeze([[70, 84, 104], [58, 70, 96], [110, 76, 104], [96, 104, 120]].map((c) => Object.freeze(c))),
    walls: Object.freeze([[168, 180, 194], [148, 162, 178], [186, 194, 204], [136, 152, 170]].map((c) => Object.freeze(c))),
    canopies: Object.freeze([[78, 134, 98], [66, 122, 86], [88, 140, 104], [72, 128, 92]].map((c) => Object.freeze(c))),
    ground: Object.freeze([[148, 157, 168], [158, 166, 176], [168, 175, 184], [178, 184, 192]].map((c) => Object.freeze(c))),
  }),
  sinosphere: Object.freeze({
    water: Object.freeze([128, 160, 176]),
    ink: Object.freeze([47, 58, 68]),
    roofs: Object.freeze([[74, 88, 104], [96, 104, 112], [112, 92, 82], [60, 74, 90]].map((c) => Object.freeze(c))),
    walls: Object.freeze([[232, 220, 196], [214, 200, 172], [224, 214, 198], [206, 194, 172]].map((c) => Object.freeze(c))),
    canopies: Object.freeze([[72, 116, 80], [58, 100, 70], [88, 126, 86], [50, 90, 64]].map((c) => Object.freeze(c))),
    ground: Object.freeze([[126, 134, 114], [142, 146, 124], [160, 158, 132], [176, 166, 140]].map((c) => Object.freeze(c))),
  }),
  isometric: Object.freeze({
    water: Object.freeze([107, 165, 165]),
    ink: Object.freeze([43, 58, 63]),
    roofs: Object.freeze([[186, 166, 138], [150, 152, 150], [172, 150, 124], [136, 142, 144]].map((c) => Object.freeze(c))),
    walls: Object.freeze([[238, 228, 204], [226, 214, 188], [232, 220, 196], [216, 204, 180]].map((c) => Object.freeze(c))),
    canopies: Object.freeze([[84, 136, 86], [66, 118, 76], [102, 148, 92], [58, 108, 72]].map((c) => Object.freeze(c))),
    ground: Object.freeze([[142, 136, 118], [158, 150, 128], [174, 164, 138], [190, 178, 150]].map((c) => Object.freeze(c))),
  }),
  rainforest: Object.freeze({
    water: Object.freeze([102, 176, 155]),
    ink: Object.freeze([30, 42, 34]),
    roofs: Object.freeze([[188, 100, 72], [206, 128, 86], [166, 86, 60], [214, 158, 110]].map((c) => Object.freeze(c))),
    walls: Object.freeze([[236, 220, 190], [224, 202, 168], [238, 226, 200], [220, 198, 166]].map((c) => Object.freeze(c))),
    canopies: Object.freeze([[72, 146, 80], [44, 112, 64], [88, 150, 84], [54, 130, 72]].map((c) => Object.freeze(c))),
    ground: Object.freeze([[72, 114, 70], [86, 128, 78], [100, 140, 86], [116, 152, 96]].map((c) => Object.freeze(c))),
  }),
});

/**
 * True when a tile should bypass diffusion and use the deterministic plate:
 * LAND or WATER_STYLE with source built share strictly below maxBuilt (default
 * 0.08). FOREST and WATER_ONLY stay on the model path (they have no sparse
 * built fabric to protect), and dense tiles stay on the model path.
 */
export function isDeterministicEligible({
  cls,
  builtFrac = 0,
  maxBuilt = ISO3D_DETERMINISTIC_DEFAULTS.maxBuilt,
} = {}) {
  if (cls !== "LAND" && cls !== "WATER_STYLE") return false;
  const b = Number(builtFrac);
  const m = Number(maxBuilt);
  if (!Number.isFinite(b) || b < 0 || !Number.isFinite(m) || m <= 0) return false;
  return b < m;
}

// Deterministic 0..1 hash for a pixel / cell coordinate.
export function detHash2(x, y, seed) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// Smooth value noise in 0..1: lattice hashes interpolated with a smoothstep.
function smoothNoise2(x, y, period, seed) {
  const gx = Math.floor(x / period), gy = Math.floor(y / period);
  const fx = x / period - gx, fy = y / period - gy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = detHash2(gx, gy, seed), b = detHash2(gx + 1, gy, seed);
  const c = detHash2(gx, gy + 1, seed), d = detHash2(gx + 1, gy + 1, seed);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v;
}

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function shade(rgb, k) {
  return [clampByte(rgb[0] * k), clampByte(rgb[1] * k), clampByte(rgb[2] * k)];
}

function rampColor(ramp, t) {
  const u = (t <= 0 ? 0 : t >= 1 ? 1 : t) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(u));
  const f = u - i;
  const a = ramp[i], b = ramp[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[i];
}

/**
 * Separate source built-mask blocks into real building footprint blocks and
 * tree-cover blocks. Sparse tiles often carry dark olive/green clumps (trees
 * or woodland) that the flat cover classifier flags as structure because they
 * are not bright-green forest pixels; they are not buildings. A block is
 * tree cover when its mean colour is dark (luma < treeLumaMax) and green is
 * not below red and clearly above blue.
 *
 * Returns kept builtMask (houses), treeMask (tree clumps) and block counts.
 */
export function classifySourceBuiltBlocks({
  rgb,
  builtMask = null,
  grid = ISO3D_DETERMINISTIC_DEFAULTS.grid,
  options = {},
} = {}) {
  const O = { ...ISO3D_DETERMINISTIC_DEFAULTS, ...options };
  const G = grid;
  if (builtMask && builtMask.grid !== G) throw new Error("iso3d-deterministic: builtMask grid mismatch");
  const keptData = new Uint8Array(G * G);
  const treeData = new Uint8Array(G * G);
  if (!builtMask || !builtMask.data) {
    return { builtMask: { grid: G, data: keptData }, treeMask: { grid: G, data: treeData }, builtBlocks: 0, treeBlocks: 0 };
  }
  if (!rgb || !rgb.data || !rgb.width || !rgb.height) throw new Error("iso3d-deterministic: missing source rgb");
  const { data, width, height } = rgb;
  const sr = new Float64Array(G * G), sg = new Float64Array(G * G), sb = new Float64Array(G * G);
  const cnt = new Uint32Array(G * G);
  for (let y = 0; y < height; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / height));
    for (let x = 0; x < width; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / width));
      const i = by * G + bx;
      const p = (y * width + x) * 3;
      sr[i] += data[p]; sg[i] += data[p + 1]; sb[i] += data[p + 2]; cnt[i]++;
    }
  }
  let builtBlocks = 0, treeBlocks = 0;
  for (let i = 0; i < G * G; i++) {
    if (!builtMask.data[i]) continue;
    const n = cnt[i] || 1;
    const mr = sr[i] / n, mg = sg[i] / n, mb = sb[i] / n;
    const l = 0.299 * mr + 0.587 * mg + 0.114 * mb;
    const treeLike = l < O.treeLumaMax && mg >= mr - 8 && mg >= mb + 8;
    if (treeLike) { treeData[i] = 255; treeBlocks++; }
    else { keptData[i] = 255; builtBlocks++; }
  }
  return { builtMask: { grid: G, data: keptData }, treeMask: { grid: G, data: treeData }, builtBlocks, treeBlocks };
}

// Per-block house + yard tree primitives for a real building footprint block.
function makeBuiltPrims(bx, by, pal, seed) {
  const h = detHash2(bx, by, seed ^ 0x51a7);
  const variant = Math.floor(h * 3) % 3;
  const r0 = pal.roofs[Math.floor(detHash2(bx, by, seed ^ 0x1193) * 4) % 4];
  const r1 = pal.roofs[Math.floor(detHash2(bx + 3, by + 5, seed ^ 0x1193) * 4) % 4];
  const w0 = pal.walls[Math.floor(detHash2(bx, by, seed ^ 0x2c71) * 4) % 4];
  const w1 = pal.walls[Math.floor(detHash2(bx + 7, by + 2, seed ^ 0x2c71) * 4) % 4];
  const houses = [], trees = [];
  if (variant === 0) {
    houses.push({ x0: 0.12, y0: 0.14, x1: 0.60, y1: 0.56, roof: r0, wall: w0, ridge: "h" });
    houses.push({ x0: 0.66, y0: 0.34, x1: 0.90, y1: 0.64, roof: r1, wall: w1, ridge: "v" });
    trees.push({ cx: 0.80, cy: 0.16, r: 0.10, ci: 0 });
    trees.push({ cx: 0.20, cy: 0.78, r: 0.12, ci: 2 });
  } else if (variant === 1) {
    houses.push({ x0: 0.08, y0: 0.12, x1: 0.44, y1: 0.50, roof: r0, wall: w0, ridge: "v" });
    houses.push({ x0: 0.52, y0: 0.22, x1: 0.92, y1: 0.58, roof: r1, wall: w1, ridge: "h" });
    trees.push({ cx: 0.26, cy: 0.76, r: 0.11, ci: 1 });
    trees.push({ cx: 0.74, cy: 0.82, r: 0.13, ci: 3 });
  } else {
    houses.push({ x0: 0.12, y0: 0.14, x1: 0.74, y1: 0.38, roof: r0, wall: w0, ridge: "h" });
    houses.push({ x0: 0.12, y0: 0.42, x1: 0.42, y1: 0.72, roof: r0, wall: w0, ridge: "v" });
    houses.push({ x0: 0.58, y0: 0.48, x1: 0.88, y1: 0.74, roof: r1, wall: w1, ridge: "h" });
    trees.push({ cx: 0.84, cy: 0.22, r: 0.10, ci: 2 });
  }
  return { houses, trees };
}

function houseColor(u, v, h, pal, inkLight) {
  if (u < h.x0 || u > h.x1 || v < h.y0 || v > h.y1) return null;
  const bw = 0.024;
  if (u < h.x0 + bw || u > h.x1 - bw || v < h.y0 + bw || v > h.y1 - bw) return pal.ink;
  const w0 = h.x1 - h.x0, h0 = h.y1 - h.y0;
  const wallH = Math.max(0.09 * h0, 0.025);
  const wallTop = h.y1 - wallH;
  if (v < wallTop) {
    if (h.ridge === "h") {
      const mid = (h.y0 + wallTop) / 2;
      if (Math.abs(v - mid) < 0.018) return pal.ink;
      return v < mid ? h.roof : shade(h.roof, 0.80);
    }
    const mid = (h.x0 + h.x1) / 2;
    if (Math.abs(u - mid) < 0.018) return pal.ink;
    return u < mid ? h.roof : shade(h.roof, 0.80);
  }
  if (Math.abs(v - wallTop) < 0.016) return pal.ink;
  const c = u < (h.x0 + h.x1) / 2 ? h.wall : shade(h.wall, 0.86);
  const wf = (u - h.x0) / w0;
  const vf = (v - wallTop) / wallH;
  const cols = Math.max(2, Math.round(w0 / 0.09));
  const cx = wf * cols;
  const fx = cx - Math.floor(cx);
  if (vf > 0.28 && vf < 0.74 && fx > 0.34 && fx < 0.66) return inkLight;
  return c;
}

function treeColor(u, v, t, pal) {
  const dx = u - t.cx, dy = v - t.cy;
  const rr = t.r;
  if (dx * dx + dy * dy > rr * rr) return null;
  const dist = Math.sqrt(dx * dx + dy * dy) / rr;
  const base = pal.canopies[t.ci % 4];
  if (dist > 0.82) return shade(base, 0.72);
  const light = (-dx - dy) / (rr * 1.2);
  const k = Math.max(0.78, Math.min(1.10, 0.94 + 0.16 * light));
  return shade(base, k);
}

/**
 * Pure RGB core: rgb { data, width, height } (source at any square size, e.g.
 * 256) -> deterministic 2.5D plate { data: Buffer RGB, width: size, height:
 * size, stats }.
 *
 * builtMask / waterMask / treeMask are byte block maps { grid, data } on the
 * same gate grid the batch and gate use (0 = absent). When treeMask is null
 * and builtMask is supplied, tree-like built blocks are detected with
 * classifySourceBuiltBlocks automatically.
 */
export function renderIso3dDeterministicRgb({
  rgb,
  style,
  builtMask = null,
  waterMask = null,
  treeMask = null,
  grid = ISO3D_DETERMINISTIC_DEFAULTS.grid,
  size = 1024,
  options = {},
} = {}) {
  const pal = style && DET_STYLE_PALETTES[style];
  if (!pal) throw new Error("iso3d-deterministic: unknown style: " + style);
  if (!rgb || !rgb.data || !rgb.width || !rgb.height) throw new Error("iso3d-deterministic: missing source rgb");
  const O = { ...ISO3D_DETERMINISTIC_DEFAULTS, ...options };
  const G = grid;
  if (builtMask && builtMask.grid !== G) throw new Error("iso3d-deterministic: builtMask grid mismatch");
  if (waterMask && waterMask.grid !== G) throw new Error("iso3d-deterministic: waterMask grid mismatch");
  if (treeMask && treeMask.grid !== G) throw new Error("iso3d-deterministic: treeMask grid mismatch");
  if (!Number.isFinite(size) || size < G * 2) throw new Error("iso3d-deterministic: bad size: " + size);

  if (treeMask === null) {
    const split = classifySourceBuiltBlocks({ rgb, builtMask, grid: G, options: O });
    builtMask = split.builtMask;
    treeMask = split.treeMask;
  }

  const { data: src, width: sw, height: sh } = rgb;
  const nSrc = sw * sh;
  const srcWater = new Uint8Array(nSrc);
  const srcForest = new Uint8Array(nSrc);
  for (let p = 0; p < nSrc; p++) {
    const r = src[p * 3], g = src[p * 3 + 1], b = src[p * 3 + 2];
    if (pixelIsIso3dWater(r, g, b)) srcWater[p] = 1;
    else if (pixelIsForest(r, g, b)) srcForest[p] = 1;
  }

  // Per-block source statistics on the G x G gate grid.
  const bTot = new Uint32Array(G * G);
  const bWater = new Uint32Array(G * G);
  const bForest = new Uint32Array(G * G);
  const bLumaSum = new Float64Array(G * G);
  for (let y = 0; y < sh; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / sh));
    for (let x = 0; x < sw; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / sw));
      const p = y * sw + x;
      const i = by * G + bx;
      bTot[i]++;
      if (srcWater[p]) bWater[i]++;
      if (srcForest[p]) bForest[i]++;
      bLumaSum[i] += 0.299 * src[p * 3] + 0.587 * src[p * 3 + 1] + 0.114 * src[p * 3 + 2];
    }
  }

  const kinds = new Array(G * G);
  let builtBlocks = 0, canopyBlocks = 0, treeBlocks = 0, waterBlocks = 0, groundBlocks = 0;
  const canopyDensity = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) {
    const water = !!(waterMask && waterMask.data && waterMask.data[i] !== 0);
    const built = !!(builtMask && builtMask.data && builtMask.data[i] !== 0);
    const tree = !!(treeMask && treeMask.data && treeMask.data[i] !== 0);
    const forestShare = bTot[i] ? bForest[i] / bTot[i] : 0;
    if (water) { kinds[i] = "water"; waterBlocks++; }
    else if (built) { kinds[i] = "built"; builtBlocks++; }
    else if (tree) { kinds[i] = "tree"; treeBlocks++; canopyDensity[i] = Math.max(forestShare, O.treeDensity); }
    else if (forestShare >= O.minBlockForestShare) { kinds[i] = "canopy"; canopyBlocks++; canopyDensity[i] = forestShare; }
    else { kinds[i] = "ground"; groundBlocks++; }
  }

  // Ground luminance field: block mean luma of non-water pixels for ground and
  // water blocks; built / canopy / tree blocks take the ground median so bright
  // roofs do not bleed a light patch into the surrounding fields.
  const groundLumas = [];
  for (let i = 0; i < G * G; i++) {
    const k = kinds[i];
    if (k !== "ground" && k !== "water") continue;
    const nonWater = bTot[i] - bWater[i];
    const l = nonWater > 0 ? bLumaSum[i] / bTot[i] : 0;
    groundLumas.push(l);
  }
  groundLumas.sort((a, b) => a - b);
  const p5 = percentile(groundLumas, 0.05);
  const p95 = percentile(groundLumas, 0.95);
  const lumaSpan = p95 - p5;
  const medianLuma = percentile(groundLumas, 0.5);
  const field = new Float32Array(G * G * 3);
  for (let i = 0; i < G * G; i++) {
    const k = kinds[i];
    let l;
    if (k === "ground" || k === "water") {
      const nonWater = bTot[i] - bWater[i];
      l = nonWater > 0 ? bLumaSum[i] / bTot[i] : medianLuma;
    } else {
      l = medianLuma;
    }
    const t = lumaSpan > 1e-6 ? (l - p5) / lumaSpan : 0.5;
    const c = rampColor(pal.ground, t);
    field[i * 3] = c[0]; field[i * 3 + 1] = c[1]; field[i * 3 + 2] = c[2];
  }
  // Two 3x3 box passes smooth the field so ground stays below the structure
  // cv threshold even across neighbouring field tones.
  for (let pass = 0; pass < 2; pass++) {
    const prev = Float32Array.from(field);
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < G; x++) {
        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(G - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(G - 1, Math.max(0, x + dx));
            const o = (yy * G + xx) * 3;
            sr += prev[o]; sg += prev[o + 1]; sb += prev[o + 2]; n++;
          }
        }
        const o = (y * G + x) * 3;
        field[o] = sr / n; field[o + 1] = sg / n; field[o + 2] = sb / n;
      }
    }
  }

  const out = Buffer.alloc(size * size * 3);
  const waterOut = new Uint8Array(size * size);
  const seed = O.seed | 0;
  const inkLight = shade(pal.ink, 1.15);
  const bs = size / G;
  // Built blocks sit on a wall-toned courtyard / hardstanding instead of green
  // ground so the block stays non-green (structure) for every style.
  const courtyardBase = shade(pal.walls[0], 0.82);
  const isTreeKind = new Uint8Array(G * G);
  for (let i = 0; i < G * G; i++) isTreeKind[i] = kinds[i] === "tree" || kinds[i] === "canopy" ? 1 : 0;

  const sampleField = (x, y, out3) => {
    const gx = Math.min(G - 1, Math.max(0, ((x + 0.5) / size) * G - 0.5));
    const gy = Math.min(G - 1, Math.max(0, ((y + 0.5) / size) * G - 0.5));
    const ix0 = Math.floor(gx), iy0 = Math.floor(gy);
    const ix1 = Math.min(G - 1, ix0 + 1), iy1 = Math.min(G - 1, iy0 + 1);
    const tx = gx - ix0, ty = gy - iy0;
    const o00 = (iy0 * G + ix0) * 3, o10 = (iy0 * G + ix1) * 3;
    const o01 = (iy1 * G + ix0) * 3, o11 = (iy1 * G + ix1) * 3;
    for (let c = 0; c < 3; c++) {
      const top = field[o00 + c] + (field[o10 + c] - field[o00 + c]) * tx;
      const bot = field[o01 + c] + (field[o11 + c] - field[o01 + c]) * tx;
      out3[c] = top + (bot - top) * ty;
    }
  };
  const sampleDensity = (x, y) => {
    const gx = Math.min(G - 1, Math.max(0, ((x + 0.5) / size) * G - 0.5));
    const gy = Math.min(G - 1, Math.max(0, ((y + 0.5) / size) * G - 0.5));
    const ix0 = Math.floor(gx), iy0 = Math.floor(gy);
    const ix1 = Math.min(G - 1, ix0 + 1), iy1 = Math.min(G - 1, iy0 + 1);
    const tx = gx - ix0, ty = gy - iy0;
    const v00 = canopyDensity[iy0 * G + ix0], v10 = canopyDensity[iy0 * G + ix1];
    const v01 = canopyDensity[iy1 * G + ix0], v11 = canopyDensity[iy1 * G + ix1];
    const top = v00 + (v10 - v00) * tx;
    const bot = v01 + (v11 - v01) * tx;
    return top + (bot - top) * ty;
  };

  // Pass 1: ground base + water pixels.
  for (let y = 0; y < size; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / size));
    const sy = Math.min(sh - 1, Math.floor((y * sh) / size));
    for (let x = 0; x < size; x++) {
      const bx = Math.min(G - 1, Math.floor((x * G) / size));
      const sx = Math.min(sw - 1, Math.floor((x * sw) / size));
      const o = (y * size + x) * 3;
      const kind = kinds[by * G + bx];
      if (kind === "water" && srcWater[sy * sw + sx]) {
        waterOut[y * size + x] = 1;
        const d = Math.round((detHash2(x, y, seed ^ 0x5aa5) * 2 - 1) * O.waterRipple);
        out[o] = clampByte(pal.water[0] + d);
        out[o + 1] = clampByte(pal.water[1] + d);
        out[o + 2] = clampByte(pal.water[2] + d);
        continue;
      }
      const base = [0, 0, 0];
      if (kind === "built") { base[0] = courtyardBase[0]; base[1] = courtyardBase[1]; base[2] = courtyardBase[2]; }
      else sampleField(x, y, base);
      const m1 = smoothNoise2(x, y, 56, seed ^ 0x71a3);
      const m2 = smoothNoise2(x + 9, y + 4, 22, seed ^ 0x3d27);
      const mottle = ((m1 - 0.5) * 1.4 + (m2 - 0.5) * 0.8) * 2 * O.groundMottle;
      const d = Math.round((detHash2(x, y, seed ^ 0x3c6e) * 2 - 1) * O.groundGrain + mottle);
      out[o] = clampByte(base[0] + d);
      out[o + 1] = clampByte(base[1] + d);
      out[o + 2] = clampByte(base[2] + d);
    }
  }

  // Pass 2: tree crowns on a jittered lattice driven by the canopy density.
  const crowns = [];
  const cell = Math.max(4, bs * O.treeCellFrac);
  const cols = Math.ceil(size / cell) + 1, rows = Math.ceil(size / cell) + 1;
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const h = detHash2(gx, gy, seed ^ 0x1f2e);
      const px = gx * cell + (detHash2(gx, gy, seed ^ 0x2a4b) - 0.5) * cell * 0.9;
      const py = gy * cell + (detHash2(gx, gy, seed ^ 0x3b5c) - 0.5) * cell * 0.9;
      if (px < 0 || py < 0 || px >= size || py >= size) continue;
      const dv = sampleDensity(px, py);
      if (dv <= 0.005) continue;
      if (dv + (h - 0.5) * O.treeDensityNoise < O.treeDensityThreshold) continue;
      const rad = bs * (O.treeRadiusMinFrac + detHash2(gx + 5, gy + 9, seed ^ 0x4c6d) * (O.treeRadiusMaxFrac - O.treeRadiusMinFrac));
      // The whole crown must fit inside the tree / canopy block union so no
      // crown is sliced straight along a block boundary; the forest edge is
      // then the round silhouette of the outermost crowns.
      let fits = true;
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const qx = Math.min(size - 1, Math.max(0, px + Math.cos(ang) * rad * 1.02));
        const qy = Math.min(size - 1, Math.max(0, py + Math.sin(ang) * rad * 1.02));
        const qbi = Math.min(G - 1, Math.floor((qy * G) / size)) * G + Math.min(G - 1, Math.floor((qx * G) / size));
        if (!isTreeKind[qbi]) { fits = false; break; }
      }
      if (!fits) continue;
      crowns.push({ x: px, y: py, r: rad, ci: Math.floor(h * 4) % 4, ph: detHash2(gx + 2, gy + 7, seed ^ 0x5d7e) });
    }
  }
  const shDx = Math.round(bs * 0.045), shDy = Math.round(bs * 0.055);
  // Contact shadows first (only inside tree / canopy blocks and on land).
  for (const c of crowns) {
    const sx0 = c.x + shDx, sy0 = c.y + shDy;
    const x0 = Math.max(0, Math.floor(sx0 - c.r)), x1 = Math.min(size - 1, Math.ceil(sx0 + c.r));
    const y0 = Math.max(0, Math.floor(sy0 - c.r)), y1 = Math.min(size - 1, Math.ceil(sy0 + c.r));
    for (let py = y0; py <= y1; py++) {
      const dx = py + 0.5 - sy0;
      for (let px = x0; px <= x1; px++) {
        const dy = px + 0.5 - sx0;
        if (dx * dx + dy * dy > c.r * c.r) continue;
        const pi = py * size + px;
        if (waterOut[pi]) continue;
        const bi = Math.min(G - 1, Math.floor((py * G) / size)) * G + Math.min(G - 1, Math.floor((px * G) / size));
        if (!isTreeKind[bi]) continue;
        const o = pi * 3;
        out[o] = clampByte(out[o] * 0.82);
        out[o + 1] = clampByte(out[o + 1] * 0.82);
        out[o + 2] = clampByte(out[o + 2] * 0.82);
      }
    }
  }
  // Crowns (full inside tree / canopy blocks, soft fringe into other ground).
  for (const c of crowns) {
    const baseC = pal.canopies[c.ci];
    const x0 = Math.max(0, Math.floor(c.x - c.r)), x1 = Math.min(size - 1, Math.ceil(c.x + c.r));
    const y0 = Math.max(0, Math.floor(c.y - c.r)), y1 = Math.min(size - 1, Math.ceil(c.y + c.r));
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - c.y;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - c.x;
        const d2 = dx * dx + dy * dy;
        if (d2 > c.r * c.r) continue;
        const pi = py * size + px;
        if (waterOut[pi]) continue;
        const bi = Math.min(G - 1, Math.floor((py * G) / size)) * G + Math.min(G - 1, Math.floor((px * G) / size));
        if (!isTreeKind[bi]) continue;
        const dist = Math.sqrt(d2) / c.r;
        const light = (-dx - dy) / (c.r * 1.4142);
        let k = 0.95 + 0.14 * light;
        if (dist > 0.80) k *= 0.84;
        else if (light > 0.35 && dist < 0.5) k *= 1.06;
        k = Math.max(0.72, Math.min(1.12, k));
        const cr = clampByte(baseC[0] * k), cg = clampByte(baseC[1] * k), cb = clampByte(baseC[2] * k);
        const o = pi * 3;
        out[o] = cr; out[o + 1] = cg; out[o + 2] = cb;
      }
    }
  }

  // Pass 3: real building footprint blocks (house clusters + yard trees).
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      if (kinds[by * G + bx] !== "built") continue;
      const x0 = Math.round((bx * size) / G), x1 = Math.round(((bx + 1) * size) / G);
      const y0 = Math.round((by * size) / G), y1 = Math.round(((by + 1) * size) / G);
      const bw = x1 - x0, bh = y1 - y0;
      const prims = makeBuiltPrims(bx, by, pal, seed);
      const shadowX = 0.055, shadowY = 0.065;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const pi = y * size + x;
          if (waterOut[pi]) continue;
          const u = (x - x0 + 0.5) / bw, v = (y - y0 + 0.5) / bh;
          let hc = null;
          for (const h of prims.houses) {
            hc = houseColor(u, v, h, pal, inkLight);
            if (hc) break;
          }
          if (!hc) {
            let shadowed = false;
            for (const h of prims.houses) {
              if (u >= h.x0 + shadowX && u <= h.x1 + shadowX && v >= h.y0 + shadowY && v <= h.y1 + shadowY) { shadowed = true; break; }
            }
            if (shadowed) {
              const o = pi * 3;
              out[o] = clampByte(out[o] * 0.80);
              out[o + 1] = clampByte(out[o + 1] * 0.80);
              out[o + 2] = clampByte(out[o + 2] * 0.80);
            }
            for (const t of prims.trees) {
              const tc = treeColor(u, v, t, pal);
              if (tc) { hc = tc; break; }
            }
          }
          if (hc) {
            const o = pi * 3;
            out[o] = hc[0]; out[o + 1] = hc[1]; out[o + 2] = hc[2];
          }
        }
      }
    }
  }

  return {
    data: out,
    width: size,
    height: size,
    stats: {
      renderer: "deterministic",
      style,
      size,
      grid: G,
      builtBlocks,
      treeBlocks,
      canopyBlocks,
      waterBlocks,
      groundBlocks,
      builtBlockFrac: +(builtBlocks / (G * G)).toFixed(4),
      treeBlockFrac: +(treeBlocks / (G * G)).toFixed(4),
      canopyBlockFrac: +(canopyBlocks / (G * G)).toFixed(4),
    },
  };
}
