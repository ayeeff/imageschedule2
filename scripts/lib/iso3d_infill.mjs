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
//   - roof top painted in a style roof colour (INFILL_STYLE_ROOFS) with a
//     darker shaded side-facade band along the bottom edge, so the added
//     houses read as styled 2.5D houses (coloured roof + side facade + ink
//     outline + drop shadow), never flat white boxes (first trial stamped
//     plain white boxes and the model rendered them as blank empty boxes);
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

export function infillRoofPalette(style) {
  return style && INFILL_STYLE_ROOFS[style] ? INFILL_STYLE_ROOFS[style] : null;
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
  facadeScale: 0.62,
  roofRgb: Object.freeze([246, 235, 216]),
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
  maxHouses = ISO3D_INFILL_DEFAULTS.maxHouses,
  minGap = ISO3D_INFILL_DEFAULTS.minGap,
  edgeMargin = ISO3D_INFILL_DEFAULTS.edgeMargin,
  searchStep = ISO3D_INFILL_DEFAULTS.searchStep,
  nearBuiltMaxDist = ISO3D_INFILL_DEFAULTS.nearBuiltMaxDist,
  maxAddedFrac = ISO3D_INFILL_DEFAULTS.maxAddedFrac,
  inkBandPx = ISO3D_INFILL_DEFAULTS.inkBandPx,
  shadowPx = ISO3D_INFILL_DEFAULTS.shadowPx,
  facadePx = ISO3D_INFILL_DEFAULTS.facadePx,
  facadeScale = ISO3D_INFILL_DEFAULTS.facadeScale,
  roofRgb = ISO3D_INFILL_DEFAULTS.roofRgb,
  inkRgb = ISO3D_INFILL_DEFAULTS.inkRgb,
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
  const out = Buffer.from(data);
  const paint = (x0, y0, w, h, rgb) => {
    for (let yy = y0; yy < y0 + h; yy++) {
      for (let xx = x0; xx < x0 + w; xx++) {
        const i = (yy * W + xx) * C;
        out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
      }
    }
  };
  const facTarget = Math.max(0, Math.round(facadePx) || 0);
  for (const h of houses) {
    const wI = h.rw + 2 * b, hI = h.rh + 2 * b;
    const pick = Math.abs(h.x * 31 + h.y * 17);
    let roofCol;
    if (palette) roofCol = palette[pick % palette.length];
    else if (sourceRoofs.length) roofCol = sourceRoofs[pick % sourceRoofs.length];
    else roofCol = roofRgb;
    const facH = Math.max(0, Math.min(h.rh - 2, facTarget));
    const facCol = [
      Math.round(roofCol[0] * facadeScale),
      Math.round(roofCol[1] * facadeScale),
      Math.round(roofCol[2] * facadeScale),
    ];
    if (sh > 0) paint(h.x + sh, h.y + sh, wI, hI, inkRgb);
    paint(h.x, h.y, wI, hI, inkRgb);
    paint(h.x + b, h.y + b, h.rw, h.rh, roofCol);
    if (facH > 0) paint(h.x + b, h.y + b + h.rh - facH, h.rw, facH, facCol);
  }
  return {
    data: out,
    stats: {
      applied: houses.length > 0,
      width: W,
      height: H,
      style: style || null,
      palette: palette ? "style" : (sourceRoofs.length ? "source" : "default"),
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
