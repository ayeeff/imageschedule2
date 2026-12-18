// scripts/lib/iso3d_infill.mjs
//
// Deterministic candidate-house infill for mid-density residential source
// tiles (the masked-infill / synthetic-occupancy stand-in for the Cloudflare
// FLUX.2 Klein endpoint, which exposes only prompt + input_image_0 +
// input_image_1 + width/height and no mask, denoise or strength controls).
//
// It finds empty beige interstitial ground in the bottom-right quadrant
// (explicit ground-colour mask: luma 180-225, warm beige r-b 12-35, r-g 3-10,
// g-b 8-25, excluding water pixels, green parkland, cream roofs and dark ink
// outlines/shadows) and stamps SAME-SCALE candidate house symbols:
//   - ink rectangle (roof size + 2*inkBandPx), offset drop shadow;
//   - roof painted in a style roof colour (INFILL_STYLE_ROOFS) with a lighter
//     sunlit top strip (highlightPx) and a darker eave line (eavePx);
//   - wall band (facadePx) painted in a style wall colour (INFILL_STYLE_WALLS),
//     split into a sunlit left wall plane and a shaded right wall plane
//     (wallShadeScale), with small dark recessed window dots (windowPx):
//     coloured roof, gable/eave, sunlit + shaded walls, window dots, ink
//     outline and drop shadow - never flat white boxes or plain colour tiles;
//   - the caller stamps at model input resolution (iso3d_batch.mjs upscales
//     the source to INPUT_SIZE before stamping and passes scale-scaled
//     geometry) so the crisp edges, eave line, wall planes and window dots
//     reach input_image_0 unblurred instead of being smeared by a 2x upscale;
//   - optional groundRgb (INFILL_STYLE_GROUNDS, cyberpunk): the detected beige
//     interstitial ground is repainted to the style ground colour in
//     input_image_0 so the model stops carrying the raw base-map beige into
//     the cyberpunk render's lower quadrants (the gate still reads srcBuf);
//   - every stamp pixel plus an edgeMargin ring must be pure beige ground, so
//     stamps keep narrow setbacks from roads, parks, water and existing houses;
//   - stamps are selected closest-to-existing-houses first, separated by at
//     least minGap pixels, capped at maxHouses and maxAddedFrac of the tile.
//
// The caller keeps the ORIGINAL source buffer for pairs, water composite and
// gate masks; only input_image_0 carries the stamped candidate houses. The
// gate still scores against the original sourceBuiltFrac (growth limit
// builtGrowthLimitFor 0.68 on z15/9630_12287 vs 0.43 source) and the halo
// budget (builtHaloLimitFor 0.322 blocks); stamps sit along the existing
// residential streets inside the quadrant and are logged in the report.

import sharp from "sharp";
import { pixelIsIso3dWater } from "./iso3d_gate.mjs";
import { SPARSE_BUILT_MAX_FRAC, DENSE_BUILT_MIN_FRAC } from "./iso3d_prompts.mjs";
import { FOREST_MIN_COVER, FOREST_MAX_SOURCE_BUILT } from "./preflight.mjs";

// Style roof palettes for stamped infill houses (RGB). Picked from each
// style's rendered roof range so stamped houses already carry the style's
// roof colours; the model keeps them, and the light output no longer shows
// blank white boxes.
export const INFILL_STYLE_ROOFS = Object.freeze({
  studioghibli: Object.freeze([[198, 118, 92], [214, 170, 132], [140, 160, 160], [172, 120, 96]]),
  cyberpunk: Object.freeze([[60, 140, 155], [70, 80, 100], [54, 100, 120], [110, 76, 104]]),
  sinosphere: Object.freeze([[74, 88, 104], [96, 104, 112], [112, 92, 82], [60, 74, 90]]),
  isometric: Object.freeze([[186, 166, 138], [150, 152, 150], [172, 150, 124], [136, 142, 144]]),
  rainforest: Object.freeze([[188, 100, 72], [206, 128, 86], [166, 86, 60], [214, 158, 110]]),
});

// Style wall palettes for stamped infill houses (RGB): light warm/cool wall
// planes under the style roof so each stamped house reads as a roofed 2.5D
// volume (coloured roof over a sunlit/shaded wall band with window dots).
export const INFILL_STYLE_WALLS = Object.freeze({
  studioghibli: Object.freeze([[233, 217, 176], [226, 210, 190], [220, 214, 196], [236, 222, 190]]),
  cyberpunk: Object.freeze([[168, 180, 194], [148, 162, 178], [186, 194, 204], [136, 152, 170]]),
  sinosphere: Object.freeze([[232, 220, 196], [214, 200, 172], [224, 214, 198], [206, 194, 172]]),
  isometric: Object.freeze([[238, 228, 204], [226, 214, 188], [232, 220, 196], [216, 204, 180]]),
  rainforest: Object.freeze([[236, 220, 190], [224, 202, 168], [238, 226, 200], [220, 198, 166]]),
});

export function infillRoofPalette(style) {
  return style && INFILL_STYLE_ROOFS[style] ? INFILL_STYLE_ROOFS[style] : null;
}

export function infillWallPalette(style) {
  return style && INFILL_STYLE_WALLS[style] ? INFILL_STYLE_WALLS[style] : null;
}

// Style ground albedo override for the stamped input (RGB). Cyberpunk is the
// only style whose rendered ground is cool gray (#9aa3ae): the model restyled
// the upper districts but kept the base-map beige in the lower half/bottom-right
// quadrant, so the beige ground pixels in input_image_0 are repainted to the
// style ground colour before stamping (the gate still reads the original
// source tile). Other styles have warm/cream ground matching the base map.
export const INFILL_STYLE_GROUNDS = Object.freeze({
  cyberpunk: Object.freeze([154, 163, 174]),
});

export function infillGroundColor(style) {
  return style && INFILL_STYLE_GROUNDS[style] ? INFILL_STYLE_GROUNDS[style] : null;
}

export const ISO3D_INFILL_DEFAULTS = Object.freeze({
  maxHouses: 24,
  minGap: 2,
  edgeMargin: 2,
  searchStep: 4,
  nearBuiltMaxDist: 160,
  maxAddedFrac: 0.03,
  inkBandPx: 2,
  shadowPx: 3,
  facadePx: 2,
  highlightPx: 1,
  eavePx: 1,
  windowPx: 1,
  roofHighlightScale: 1.12,
  roofHighlightAdd: 10,
  eaveScale: 0.8,
  wallShadeScale: 0.86,
  roofRgb: Object.freeze([246, 235, 216]),
  wallRgb: Object.freeze([232, 222, 202]),
  inkRgb: Object.freeze([48, 44, 38]),
  roofSizes: Object.freeze([[9, 6], [10, 7], [11, 6], [8, 7], [12, 7], [9, 8], [10, 8]]),
});

/**
 * True when a tile is a mid-density built LAND / WATER_STYLE tile eligible
 * for deterministic candidate-house infill (0.3 <= built < 0.75, not a
 * FOREST-eligible tile).
 */
export function isInfillEligible({ cls, builtFrac = 0, forestFrac = 0 } = {}) {
  if (cls !== "LAND" && cls !== "WATER_STYLE") return false;
  const b = Math.max(0, Number(builtFrac) || 0);
  if (!(b >= SPARSE_BUILT_MAX_FRAC && b < DENSE_BUILT_MIN_FRAC)) return false;
  const f = Math.max(0, Number(forestFrac) || 0);
  if (f >= FOREST_MIN_COVER && b <= FOREST_MAX_SOURCE_BUILT) return false;
  return true;
}

const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const clamp8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
const shadeRgb = (c, scale, add = 0) => [clamp8(c[0] * scale + add), clamp8(c[1] * scale + add), clamp8(c[2] * scale + add)];

/**
 * Pure pixel pass: stamp candidate house symbols into beige interstitial
 * ground of the bottom-right quadrant.
 * @returns {{data: Buffer, stats: object}}
 */
export function stampInfillHousesRgb({
  data,
  width: W,
  height: H,
  channels: C = 3,
  style = null,
  roofColors = null,
  wallColors = null,
  maxHouses = ISO3D_INFILL_DEFAULTS.maxHouses,
  minGap = ISO3D_INFILL_DEFAULTS.minGap,
  edgeMargin = ISO3D_INFILL_DEFAULTS.edgeMargin,
  searchStep = ISO3D_INFILL_DEFAULTS.searchStep,
  nearBuiltMaxDist = ISO3D_INFILL_DEFAULTS.nearBuiltMaxDist,
  maxAddedFrac = ISO3D_INFILL_DEFAULTS.maxAddedFrac,
  inkBandPx = ISO3D_INFILL_DEFAULTS.inkBandPx,
  shadowPx = ISO3D_INFILL_DEFAULTS.shadowPx,
  facadePx = ISO3D_INFILL_DEFAULTS.facadePx,
  highlightPx = ISO3D_INFILL_DEFAULTS.highlightPx,
  eavePx = ISO3D_INFILL_DEFAULTS.eavePx,
  windowPx = ISO3D_INFILL_DEFAULTS.windowPx,
  roofHighlightScale = ISO3D_INFILL_DEFAULTS.roofHighlightScale,
  roofHighlightAdd = ISO3D_INFILL_DEFAULTS.roofHighlightAdd,
  eaveScale = ISO3D_INFILL_DEFAULTS.eaveScale,
  wallShadeScale = ISO3D_INFILL_DEFAULTS.wallShadeScale,
  roofRgb = ISO3D_INFILL_DEFAULTS.roofRgb,
  wallRgb = ISO3D_INFILL_DEFAULTS.wallRgb,
  inkRgb = ISO3D_INFILL_DEFAULTS.inkRgb,
  windowRgb = null,
  groundRgb = null,
  roofSizes = ISO3D_INFILL_DEFAULTS.roofSizes,
} = {}) {
  if (!data || !W || !H) throw new Error("stampInfillHousesRgb: data/width/height required");
  const N = W * H;
  const buildable = new Uint8Array(N);
  const existing = new Uint8Array(N);
  const sourceRoofs = [];
  for (let p = 0, i = 0; p < N; p++, i += C) {
    const r = data[i], g = data[i + 1], b = data[i + 2], L = luma(r, g, b);
    if (pixelIsIso3dWater(r, g, b)) continue;
    if (g >= r + 6 && g >= b + 12) continue; // green parkland
    const cream = r >= g + 8 && g >= b + 6 && L >= 150;
    const dark = L <= 100;
    if (cream) {
      if (r >= g + 12 && g >= b + 10) sourceRoofs.push([r, g, b]);
      existing[p] = 1;
      continue;
    }
    if (dark) { existing[p] = 1; continue; }
    const beige = L >= 180 && L <= 225 && (r - b) >= 12 && (r - b) <= 35
      && (r - g) >= 3 && (r - g) <= 10 && (g - b) >= 8 && (g - b) <= 25;
    if (beige) buildable[p] = 1;
  }

  // BFS distance (4-neighbour) from existing buildings (cream roofs + ink) so
  // stamps prefer the interstitial gaps along existing residential streets.
  const dist = new Int16Array(N).fill(32000);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  for (let p = 0; p < N; p++) if (existing[p]) { dist[p] = 0; queue[tail++] = p; }
  const cap = Math.max(0, Math.round(nearBuiltMaxDist));
  while (head < tail) {
    const q = queue[head++];
    const d = dist[q] + 1;
    if (d > cap) continue;
    const x = q % W, y = (q - x) / W;
    for (let k = 0; k < 4; k++) {
      const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
      const yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
      const j = yy * W + xx;
      if (dist[j] > d) { dist[j] = d; queue[tail++] = j; }
    }
  }

  const b = Math.max(0, Math.round(inkBandPx) || 0);
  const sh = Math.max(0, Math.round(shadowPx) || 0);
  const margin = Math.max(0, Math.round(edgeMargin) || 0);
  const step = Math.max(1, Math.round(searchStep) || 6);
  const qx0 = Math.floor(W / 2), qy0 = Math.floor(H / 2);
  const maxAdded = Math.max(0, Math.min(1, maxAddedFrac)) * N;
  const houses = [];
  const candidates = [];
  for (let y = qy0 + margin; y < H - margin - 2; y += step) {
    for (let x = qx0 + margin; x < W - margin - 2; x += step) {
      const variant = roofSizes[Math.abs((x * 7 + y * 13) % roofSizes.length)];
      const rw = variant[0], rh = variant[1];
      const wI = rw + 2 * b, hI = rh + 2 * b;
      const bw = wI + sh, bh = hI + sh; // union bbox of ink rect + shadow
      const x1 = x + bw - 1, y1 = y + bh - 1;
      if (x1 + margin >= W || y1 + margin >= H) continue;
      let ok = true;
      for (let yy = y - margin; yy <= y1 + margin && ok; yy++) {
        for (let xx = x - margin; xx <= x1 + margin; xx++) {
          if (!buildable[yy * W + xx]) { ok = false; break; }
        }
      }
      if (!ok) continue;
      const cx = x + (bw - 1) / 2, cy = y + (bh - 1) / 2;
      const d = dist[Math.round(cy) * W + Math.round(cx)];
      if (d > cap) continue;
      candidates.push({ x, y, rw, rh, bw, bh, d });
    }
  }
  candidates.sort((a, c) => a.d - c.d || a.y - c.y || a.x - c.x);
  let addedPx = 0;
  for (const c of candidates) {
    if (houses.length >= maxHouses) break;
    if (addedPx + c.bw * c.bh > maxAdded) continue;
    let clash = false;
    for (const h of houses) {
      if (c.x < h.x + h.bw + minGap && c.x + c.bw + minGap > h.x
        && c.y < h.y + h.bh + minGap && c.y + c.bh + minGap > h.y) { clash = true; break; }
    }
    if (clash) continue;
    houses.push(c);
    addedPx += c.bw * c.bh;
  }

  const palette = roofColors && roofColors.length ? roofColors : infillRoofPalette(style);
  const wallPalette = wallColors && wallColors.length ? wallColors : infillWallPalette(style);
  const out = Buffer.from(data);
  const paint = (x0, y0, w, h, rgb) => {
    for (let yy = y0; yy < y0 + h; yy++) {
      for (let xx = x0; xx < x0 + w; xx++) {
        const i = (yy * W + xx) * C;
        out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
      }
    }
  };
  // Optional ground albedo override: repaint the detected beige interstitial
  // ground (buildable mask: excludes water, green, cream roofs and dark ink)
  // to the style ground colour before the houses go on top.
  let groundPx = 0;
  if (groundRgb) {
    for (let p = 0, i = 0; p < N; p++, i += C) {
      if (!buildable[p]) continue;
      out[i] = groundRgb[0]; out[i + 1] = groundRgb[1]; out[i + 2] = groundRgb[2];
      groundPx++;
    }
  }
  const facTarget = Math.max(0, Math.round(facadePx) || 0);
  const hiTarget = Math.max(0, Math.round(highlightPx) || 0);
  const eaveTarget = Math.max(0, Math.round(eavePx) || 0);
  const winTarget = Math.max(0, Math.round(windowPx) || 0);
  for (const h of houses) {
    const wI = h.rw + 2 * b, hI = h.rh + 2 * b;
    const pick = Math.abs(h.x * 31 + h.y * 17);
    let roofCol;
    if (palette) roofCol = palette[pick % palette.length];
    else if (sourceRoofs.length) roofCol = sourceRoofs[pick % sourceRoofs.length];
    else roofCol = roofRgb;
    const wallCol = wallPalette ? wallPalette[pick % wallPalette.length] : wallRgb;
    const facH = Math.max(0, Math.min(h.rh - 2, facTarget));
    const roofH = h.rh - facH;
    if (sh > 0) paint(h.x + sh, h.y + sh, wI, hI, inkRgb);
    paint(h.x, h.y, wI, hI, inkRgb);
    paint(h.x + b, h.y + b, h.rw, roofH, roofCol);
    // Sunlit gable plane along the top of the roof.
    const hiH = Math.max(0, Math.min(roofH - 1, hiTarget));
    if (hiH > 0) paint(h.x + b, h.y + b, h.rw, hiH, shadeRgb(roofCol, roofHighlightScale, roofHighlightAdd));
    // Pitched eave shadow line along the bottom edge of the roof.
    const eaveH = Math.max(0, Math.min(1, eaveTarget));
    if (eaveH > 0 && roofH - hiH >= 2) paint(h.x + b, h.y + b + roofH - eaveH, h.rw, eaveH, shadeRgb(roofCol, eaveScale));
    if (facH > 0) {
      const wallY = h.y + b + roofH;
      const sunW = Math.max(1, Math.min(h.rw - 1, Math.round(h.rw * 0.55)));
      paint(h.x + b, wallY, sunW, facH, wallCol);
      if (h.rw - sunW > 0) paint(h.x + b + sunW, wallY, h.rw - sunW, facH, shadeRgb(wallCol, wallShadeScale));
      // Small dark recessed window dots on the wall band.
      const winW = winTarget;
      const winH = Math.min(winW, facH - 2);
      if (winW > 0 && winH >= 1 && h.rw >= 8) {
        const wy = wallY + 1 + Math.floor((facH - 2 - winH) / 2);
        const wx1 = h.x + b + Math.max(1, Math.round(h.rw * 0.22));
        const wx2 = h.x + b + Math.max(1, Math.round(h.rw * 0.66));
        const winCol = windowRgb || inkRgb;
        paint(wx1, wy, winW, winH, winCol);
        if (wx2 + winW <= h.x + b + h.rw - 1) paint(wx2, wy, winW, winH, winCol);
      }
    }
  }
  return {
    data: out,
    stats: {
      applied: houses.length > 0,
      width: W,
      height: H,
      style: style || null,
      palette: palette ? "style" : (sourceRoofs.length ? "source" : "default"),
      wallPalette: wallPalette ? "style" : "default",
      ground: groundRgb ? "style" : "off",
      groundPx,
      detail: { highlightPx: hiTarget, eavePx: Math.min(1, eaveTarget), windowPx: winTarget },
      houses: houses.length,
      candidates: candidates.length,
      maxHouses,
      minGap,
      edgeMargin,
      addedFrac: +(addedPx / N).toFixed(4),
      maxAddedFrac: +maxAddedFrac.toFixed(4),
      positions: houses.map((h) => [h.x, h.y, h.rw, h.rh]),
    },
  };
}

/**
 * Buffer wrapper: decode an encoded source image, run stampInfillHousesRgb,
 * and return a PNG buffer of the stamped tile.
 * @returns {Promise<{buf: Buffer, stats: object}>}
 */
export async function stampInfillHouses({ srcBuf, ...opts } = {}) {
  if (!srcBuf) throw new Error("stampInfillHouses: srcBuf required");
  const { data, info } = await sharp(srcBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 && info.channels !== 4) {
    throw new Error("stampInfillHouses: expected RGB source, got " + info.channels + " channels");
  }
  const res = stampInfillHousesRgb({ data, width: info.width, height: info.height, channels: info.channels, ...opts });
  const buf = await sharp(res.data, { raw: { width: info.width, height: info.height, channels: info.channels } }).png().toBuffer();
  return { buf, stats: res.stats };
}
