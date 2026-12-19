// scripts/lib/iso3d_deterministic.mjs
//
// Deterministic vector/shader renderer for near-empty tiles.
//
// WHY THIS EXISTS
// The Klein 4B endpoint has no mask / denoise / strength control, so a sparse
// tile (z15/7325_14549: 3% built, 5.5% forest) is restyled by diffusion with
// the same prompt scaffold as a dense one and the model invents hero buildings
// and colour-shifted blocks (structureFrac 0.078-0.457 vs a 0.131 growth
// limit). Below a small source built-coverage threshold diffusion is the wrong
// tool: the tile has almost no fabric to restyle. This module routes those
// LAND / WATER_STYLE tiles to a deterministic 2.5D vector plate instead:
//   - source built blocks (16x16 gate grid) -> stylised roof/wall/ink blocks
//     that stay exactly inside the source footprint (no growth, no halo, no
//     invented compound);
//   - source canopy blocks (pixelIsForest share >= minBlockForestShare) ->
//     mottled canopy fill of the block so the gate reads it as green cover;
//   - source water pixels inside the water mask -> flat style water tone;
//   - everything else -> a smooth ground ramp sampled from the blurred source
//     luminance with per-pixel deterministic micro-grain.
// Every style palette is chosen OUTSIDE that style's ISO3D_WATER_ENVELOPES so
// no ground / roof / wall / canopy pixel (or 4x4 downsample blend) is counted
// as invented water; built blocks stay above RENDER_FOREST_CV_MIN and non-green
// so they count as structure; ground blocks stay smooth (cv < 0.12) so they do
// not count as structure. Same source + style -> identical bytes. Zero paid
// calls.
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
  // Water ripple: max +/- RGB shift (kept inside the water envelope).
  waterRipple: 2,
  // Canopy speckle cell size in output pixels.
  canopyCell: 4,
  roofShade: 0.80,
  wallShade: 0.86,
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
 * One stylised 2.5D house unit in normalised block coordinates (u, v in 0..1):
 * ink frame, gable roof with lit left slope / shaded right slope and ink ridge,
 * eave ink line, wall facade with shaded right half and window dots.
 */
function housePixel(u, v, pal, roof, wall, opts, inkLight) {
  const m = 0.065;
  if (u < m || u > 1 - m || v < m || v > 1 - m) return pal.ink;
  const div = 0.5, dv = 0.028;
  if (Math.abs(u - div) < dv) return pal.ink;
  const left = u < div;
  const hu0 = left ? m : div + dv;
  const hu1 = left ? div - dv : 1 - m;
  const hu = (u - hu0) / (hu1 - hu0);
  const vv = (v - m) / (1 - 2 * m);
  const eave = 0.60;
  if (Math.abs(vv - eave) < 0.035) return pal.ink;
  if (vv < eave) {
    if (Math.abs(hu - 0.5) < 0.045) return pal.ink;
    // roof vent near the ridge on both slopes
    if (vv > 0.14 && vv < 0.24 && hu > 0.24 && hu < 0.38) return pal.ink;
    return hu < 0.5 ? roof : shade(roof, opts.roofShade);
  }
  const wf = (vv - eave) / (1 - eave);
  const cx = hu * 3, fx = cx - Math.floor(cx);
  const cy = wf * 2, fy = cy - Math.floor(cy);
  if (fx > 0.32 && fx < 0.68 && fy > 0.30 && fy < 0.72) return inkLight;
  return hu < 0.5 ? wall : shade(wall, opts.wallShade);
}

/**
 * Pure RGB core: rgb { data, width, height } (source at any square size, e.g.
 * 256) -> deterministic 2.5D plate { data: Buffer RGB, width: size, height:
 * size, stats }.
 *
 * builtMask / waterMask are byte block maps { grid, data } on the same gate
 * grid the batch and gate use (0 = absent).
 */
export function renderIso3dDeterministicRgb({
  rgb,
  style,
  builtMask = null,
  waterMask = null,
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
  if (!Number.isFinite(size) || size < G * 2) throw new Error("iso3d-deterministic: bad size: " + size);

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
  let builtBlocks = 0, canopyBlocks = 0, waterBlocks = 0, groundBlocks = 0;
  for (let i = 0; i < G * G; i++) {
    const water = !!(waterMask && waterMask.data && waterMask.data[i] !== 0);
    const built = !!(builtMask && builtMask.data && builtMask.data[i] !== 0);
    const forestShare = bTot[i] ? bForest[i] / bTot[i] : 0;
    if (water) { kinds[i] = "water"; waterBlocks++; }
    else if (built) { kinds[i] = "built"; builtBlocks++; }
    else if (forestShare >= O.minBlockForestShare) { kinds[i] = "canopy"; canopyBlocks++; }
    else { kinds[i] = "ground"; groundBlocks++; }
  }

  // Ground luminance field: block mean luma of non-water pixels for ground and
  // water blocks; built / canopy blocks take the ground median so bright roofs
  // do not bleed a light patch into the surrounding fields.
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
  const seed = O.seed | 0;
  const inkLight = shade(pal.ink, 1.15);
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) {
      const bi = by * G + bx;
      const kind = kinds[bi];
      const x0 = Math.round((bx * size) / G), x1 = Math.round(((bx + 1) * size) / G);
      const y0 = Math.round((by * size) / G), y1 = Math.round(((by + 1) * size) / G);
      const bw = x1 - x0, bh = y1 - y0;
      const roofBase = Math.floor(detHash2(bx, by, seed) * 4) % 4;
      const wallBase = Math.floor(detHash2(bx, by, seed ^ 0x2f6e) * 4) % 4;
      const roofL = pal.roofs[roofBase], roofR = pal.roofs[(roofBase + 1) % 4];
      const wallL = pal.walls[wallBase], wallR = pal.walls[(wallBase + 1) % 4];
      for (let y = y0; y < y1; y++) {
        const sy = Math.min(sh - 1, Math.floor((y * sh) / size));
        for (let x = x0; x < x1; x++) {
          const sx = Math.min(sw - 1, Math.floor((x * sw) / size));
          const srcPixel = sy * sw + sx;
          let r, g, b;
          if (kind === "water" && srcWater[srcPixel]) {
            const d = Math.round((detHash2(x, y, seed ^ 0x5aa5) * 2 - 1) * O.waterRipple);
            r = clampByte(pal.water[0] + d);
            g = clampByte(pal.water[1] + d);
            b = clampByte(pal.water[2] + d);
          } else if (kind === "built") {
            const u = (x - x0 + 0.5) / bw, v = (y - y0 + 0.5) / bh;
            const left = u < 0.5;
            const c = housePixel(u, v, pal, left ? roofL : roofR, left ? wallL : wallR, O, inkLight);
            r = c[0]; g = c[1]; b = c[2];
          } else if (kind === "canopy") {
            const cx = Math.floor(x / O.canopyCell), cy = Math.floor(y / O.canopyCell);
            const h = detHash2(cx, cy, seed ^ 0x6b2f);
            const c = pal.canopies[Math.floor(h * 4) % 4];
            const dark = detHash2(cx, cy, seed ^ 0x1c4d) < 0.18;
            if (dark) {
              const s = shade(c, 0.86);
              r = s[0]; g = s[1]; b = s[2];
            } else {
              r = c[0]; g = c[1]; b = c[2];
            }
          } else {
            // ground (also non-water pixels inside a water block)
            const gx = Math.min(G - 1, Math.max(0, ((x + 0.5) / size) * G - 0.5));
            const gy = Math.min(G - 1, Math.max(0, ((y + 0.5) / size) * G - 0.5));
            const ix0 = Math.floor(gx), iy0 = Math.floor(gy);
            const ix1 = Math.min(G - 1, ix0 + 1), iy1 = Math.min(G - 1, iy0 + 1);
            const tx = gx - ix0, ty = gy - iy0;
            const o00 = (iy0 * G + ix0) * 3, o10 = (iy0 * G + ix1) * 3;
            const o01 = (iy1 * G + ix0) * 3, o11 = (iy1 * G + ix1) * 3;
            const topR = field[o00] + (field[o10] - field[o00]) * tx;
            const topG = field[o00 + 1] + (field[o10 + 1] - field[o00 + 1]) * tx;
            const topB = field[o00 + 2] + (field[o10 + 2] - field[o00 + 2]) * tx;
            const botR = field[o01] + (field[o11] - field[o01]) * tx;
            const botG = field[o01 + 1] + (field[o11 + 1] - field[o01 + 1]) * tx;
            const botB = field[o01 + 2] + (field[o11 + 2] - field[o01 + 2]) * tx;
            const d = Math.round((detHash2(x, y, seed ^ 0x3c6e) * 2 - 1) * O.groundGrain);
            r = clampByte(topR + (botR - topR) * ty + d);
            g = clampByte(topG + (botG - topG) * ty + d);
            b = clampByte(topB + (botB - topB) * ty + d);
          }
          const o = (y * size + x) * 3;
          out[o] = r; out[o + 1] = g; out[o + 2] = b;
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
      canopyBlocks,
      waterBlocks,
      groundBlocks,
      builtBlockFrac: +(builtBlocks / (G * G)).toFixed(4),
      canopyBlockFrac: +(canopyBlocks / (G * G)).toFixed(4),
    },
  };
}
