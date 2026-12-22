// scripts/lib/iso3d_inked_proxy.mjs
//
// v22 deterministic Stage-2 inked proxy (local, no paid call, MANDATORY for all
// five iso3d styles): renders the resolved source footprint boxes as a small
// inked 2.5D map tile with class-coded silhouettes and a style-aware palette.
// It replaces the plain neutral geometry base as input_image_0 so FLUX gets
// ink-edge grammar and clear large/medium/small classes, while the per-style
// palette swatch card stays input_image_1 (no scene reference is sent).
import sharp from "sharp";
import { ISO3D_STYLES } from "./iso3d_prompts.mjs";
import { iso3dSwatchPaint } from "./iso3d_swatches.mjs";
import { iso3dSemanticPaint } from "./iso3d_semantic_color.mjs";

export const ISO3D_INKED_PROXY_SIZE = 1024;
export const ISO3D_INKED_PROXY_MANDATORY = true;
export const ISO3D_INKED_PROXY_CLASSES = Object.freeze(["vault", "dome", "vermilion", "slate", "tower"]);
export const ISO3D_INKED_PROXY_DEFAULTS = Object.freeze({
  mandatory: true,
  outlinePx: 2.4,
  vaultMinLong: 26,
  vaultMinAspect: 1.4,
  domeMinLong: 24,
  mediumMinLong: 13,
  denseUrban: false,
  towerMinAspect: 1.35,
});

// Every proxy colour comes from the same style swatch palette.
const STYLE_PAINT = Object.freeze(Object.fromEntries(ISO3D_STYLES.map((style) => [style, iso3dSwatchPaint(style)])));

function hash2(x, y, seed) {
  let h = Math.imul((x + 374761393) | 0, 668265263) ^ Math.imul((y + 1274126177) | 0, 2246822519) ^ Math.imul(seed | 0, 2654435761);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
const F = (v) => (Math.round(v * 10) / 10).toString();
const R = (x, y, w, h, r, fill, extra) => '<rect x="' + F(x) + '" y="' + F(y) + '" width="' + F(w) + '" height="' + F(h) + '" rx="' + F(r) + '" fill="' + fill + '"' + (extra ? " " + extra : "") + "/>";
const P = (d, fill, stroke, sw, extra) => '<path d="' + d + '" fill="' + (fill || "none") + '"' + (stroke ? ' stroke="' + stroke + '"' : "") + (sw ? ' stroke-width="' + sw + '"' : "") + (extra ? " " + extra : "") + "/>";
const E = (cx, cy, rx, ry, fill, extra) => '<ellipse cx="' + F(cx) + '" cy="' + F(cy) + '" rx="' + F(rx) + '" ry="' + F(ry) + '" fill="' + fill + '"' + (extra ? " " + extra : "") + "/>";
const L = (x1, y1, x2, y2, stroke, sw, extra) => '<line x1="' + F(x1) + '" y1="' + F(y1) + '" x2="' + F(x2) + '" y2="' + F(y2) + '" stroke="' + stroke + '" stroke-width="' + F(sw) + '"' + (extra ? " " + extra : "") + "/>";

function maskRuns(mask, W, H, fill, opacity) {
  if (!mask || mask.length !== W * H) return "";
  let s = "";
  for (let y = 0; y < H; y++) {
    let x = 0; const row = y * W;
    while (x < W) {
      if (!mask[row + x]) { x++; continue; }
      let x2 = x + 1;
      while (x2 < W && mask[row + x2]) x2++;
      s += R(x, y, x2 - x, 1, 0, fill, opacity != null ? 'opacity="' + opacity + '"' : "");
      x = x2;
    }
  }
  return s;
}

export function classifyIso3dInkedBox(f, options = {}) {
  const O = { ...ISO3D_INKED_PROXY_DEFAULTS, ...options };
  const w = Math.max(1, Number(f && f.w) || 1);
  const h = Math.max(1, Number(f && f.h) || 1);
  const long = Math.max(w, h), short = Math.min(w, h), aspect = long / short;
  if (O.denseUrban && ((f && f.tower === true) || (h >= w * O.towerMinAspect && long >= O.domeMinLong))) return "tower";
  if (long >= O.vaultMinLong && aspect >= O.vaultMinAspect) return "vault";
  if (long >= O.domeMinLong) return "dome";
  if (long >= O.mediumMinLong) return "vermilion";
  return "slate";
}

function buildBoxSvg(f, cls, colors, ink, o) {
  const x = Math.max(0, Number(f.x) || 0), y = Math.max(0, Number(f.y) || 0);
  const w = Math.max(2, Number(f.w) || 2), h = Math.max(2, Number(f.h) || 2);
  const sw = o.outlinePx;
  const seed = Math.floor(hash2(Math.round(x), Math.round(y), 41) * 1e6);
  let s = "";
  if (cls === "vault") {
    const horiz = w >= h;
    const bw = w, bh = h;
    s += E(x + bw * 0.54, y + bh * 0.58, bw * 0.52, bh * 0.42, ink, 'opacity="0.22"');
    s += R(x - 1, y - 1, bw + 2, bh + 2, Math.min(bw, bh) * 0.2, colors.vault, 'stroke="' + ink + '" stroke-width="' + sw + '"');
    s += R(x + bw * 0.08, y + bh * 0.62, bw * 0.84, bh * 0.28, bh * 0.08, colors.glass, 'stroke="' + ink + '" stroke-width="' + (sw * 0.7) + '"');
    if (horiz) {
      for (let k = 1; k < 4; k++) s += L(x + bw * 0.12 + bw * 0.76 * k / 4, y + bh * 0.08, x + bw * 0.12 + bw * 0.76 * k / 4, y + bh * 0.6, ink, sw * 0.55, 'opacity="0.65"');
    } else {
      for (let k = 1; k < 4; k++) s += L(x + bw * 0.08, y + bh * 0.12 + bh * 0.76 * k / 4, x + bw * 0.92, y + bh * 0.12 + bh * 0.76 * k / 4, ink, sw * 0.55, 'opacity="0.65"');
    }
    s += E(x + bw * 0.5, y + bh * 0.34, bw * 0.1, bh * 0.08, "#d2a349", 'stroke="' + ink + '" stroke-width="' + (sw * 0.5) + '"');
  } else if (cls === "dome") {
    s += E(x + w * 0.54, y + h * 0.6, w * 0.5, h * 0.4, ink, 'opacity="0.22"');
    s += R(x, y + h * 0.58, w, h * 0.4, 2, colors.glass, 'stroke="' + ink + '" stroke-width="' + sw + '"');
    s += P("M " + F(x - w * 0.03) + " " + F(y + h * 0.62) + " Q " + F(x + w * 0.5) + " " + F(y - h * 0.22) + " " + F(x + w * 1.03) + " " + F(y + h * 0.62) + " Z", colors.dome, ink, sw);
    for (let k = 1; k < 4; k++) s += P("M " + F(x + w * k / 4) + " " + F(y + h * 0.62) + " Q " + F(x + w * (0.3 + k * 0.1)) + " " + F(y + h * 0.05) + " " + F(x + w * 0.5) + " " + F(y + h * 0.08), "none", ink, sw * 0.45, 'opacity="0.55"');
    s += E(x + w * 0.5, y + h * 0.06, w * 0.07, h * 0.05, "#d2a349", 'stroke="' + ink + '" stroke-width="' + (sw * 0.45) + '"');
  } else if (cls === "vermilion") {
    s += E(x + w * 0.54, y + h * 0.62, w * 0.5, h * 0.38, ink, 'opacity="0.2"');
    s += R(x + w * 0.08, y + h * 0.42, w * 0.84, h * 0.5, 1.5, colors.wall, 'stroke="' + ink + '" stroke-width="' + (sw * 0.8) + '"');
    s += R(x + w * 0.2, y + h * 0.58, w * 0.6, h * 0.22, 1, colors.glass, 'stroke="' + ink + '" stroke-width="' + (sw * 0.55) + '"');
    s += P("M " + F(x - w * 0.06) + " " + F(y + h * 0.48) + " Q " + F(x + w * 0.5) + " " + F(y - h * 0.14) + " " + F(x + w * 1.06) + " " + F(y + h * 0.48) + " Q " + F(x + w * 0.5) + " " + F(y + h * 0.62) + " " + F(x - w * 0.06) + " " + F(y + h * 0.48) + " Z", colors.vermilion, ink, sw);
    s += P("M " + F(x + w * 0.12) + " " + F(y + h * 0.4) + " Q " + F(x + w * 0.5) + " " + F(y + h * 0.02) + " " + F(x + w * 0.88) + " " + F(y + h * 0.4), "none", colors.timber, sw * 0.5, 'opacity="0.75"');
  } else if (cls === "tower") {
    // Dense-urban skyscraper: tall ink-outlined shaft, glazed side face, roof
    // cap, window mullions and an antenna on the tallest towers.
    const bw = Math.max(2.6, w * 0.72);
    const bx = x + (w - bw) / 2;
    const by = y + h * 0.06;
    const bh = h * 0.86;
    s += E(x + w * 0.55, y + h * 0.94, w * 0.52, Math.max(1.2, h * 0.055), ink, 'opacity="0.25"');
    s += R(bx + bw * 0.66, by + bh * 0.08, bw * 0.34, bh * 0.92, 0.8, colors.glass, 'stroke="' + ink + '" stroke-width="' + (sw * 0.7) + '"');
    s += R(bx, by, bw * 0.72, bh, 0.8, colors.wall, 'stroke="' + ink + '" stroke-width="' + sw + '"');
    s += R(bx - bw * 0.08, by - h * 0.045, bw * 0.9, Math.max(1.6, h * 0.075), 0.6, colors.vault, 'stroke="' + ink + '" stroke-width="' + (sw * 0.8) + '"');
    for (let k = 1; k <= 3; k++) s += L(bx + bw * 0.06, by + bh * k / 4, bx + bw * 0.66, by + bh * k / 4, ink, sw * 0.45, 'opacity="0.5"');
    s += L(bx + bw * 0.36, by + h * 0.02, bx + bw * 0.36, by + bh, ink, sw * 0.4, 'opacity="0.4"');
    if (h >= w * 1.8) s += L(bx + bw * 0.36, by - h * 0.04, bx + bw * 0.36, by - h * 0.16, ink, sw * 0.75);
  } else {
    s += E(x + w * 0.54, y + h * 0.64, w * 0.48, h * 0.34, ink, 'opacity="0.18"');
    s += R(x, y + h * 0.34, w, h * 0.62, 1.5, colors.slate, 'stroke="' + ink + '" stroke-width="' + sw + '"');
    s += R(x + w * 0.14, y + h * 0.72, w * 0.72, h * 0.16, 0.8, colors.wall, 'stroke="' + ink + '" stroke-width="' + (sw * 0.5) + '"');
    s += L(x + w * 0.1, y + h * 0.34, x + w * 0.9, y + h * 0.34, ink, sw * 0.7);
    if (seed % 3 === 0) s += L(x + w * 0.2, y + h * 0.48, x + w * 0.8, y + h * 0.48, "#8c9a9d", sw * 0.45, 'opacity="0.5"');
  }
  return s;
}

export function renderIso3dInkedProxySvg({
  width = ISO3D_INKED_PROXY_SIZE,
  height = ISO3D_INKED_PROXY_SIZE,
  style = "sinosphere",
  footprintBoxes = [],
  channels = null,
  waterMask = null,
  activeMask = null,
  options = {},
} = {}) {
  if (!ISO3D_STYLES.includes(style)) throw new Error("Unknown iso3d style: " + style);
  const O = { ...ISO3D_INKED_PROXY_DEFAULTS, ...options };
  const W = Math.max(1, Math.round(Number(width) || 0));
  const H = Math.max(1, Math.round(Number(height) || 0));
  if (!W || !H) throw new Error("iso3d-inked-proxy: width/height required");
  const paint = STYLE_PAINT[style];
  const sem = iso3dSemanticPaint(style);
  const ink = paint.ink;
  const cc = paint;
  const ground = paint.ground;
  // VEG_MASK / WATER_MASK use the locked semantic style palette (hue inside
  // the lock bands); the rest of the box art keeps the swatch palette.
  const green = sem.green.hex;
  const water = sem.water.hex;
  const ch = channels || {};
  const parts = [];
  const countMask = (mask) => {
    if (!mask || mask.length !== W * H) return 0;
    let n = 0;
    for (let p = 0; p < W * H; p++) if (mask[p]) n++;
    return n;
  };
  const greenPixels = countMask(ch.green);
  const waterPixels = countMask(ch.water);
  const roadPixels = countMask(ch.roadStroke || ch.road);
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">');
  parts.push(R(0, 0, W, H, 0, ground));
  if (activeMask && activeMask.length === W * H) {
    const inv = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) inv[p] = activeMask[p] ? 0 : 1;
    parts.push(maskRuns(inv, W, H, ground));
  }
  // VEG_MASK first, then WATER_MASK, then roads, then boxes last.
  if (ch.green && ch.green.length === W * H) parts.push(maskRuns(ch.green, W, H, green));
  if (ch.water && ch.water.length === W * H) parts.push(maskRuns(ch.water, W, H, water));
  else if (waterMask && waterMask.grid && waterMask.data) {
    const g = waterMask.grid, bw = W / g, bh = H / g;
    for (let gy = 0; gy < g; gy++) for (let gx = 0; gx < g; gx++) if (waterMask.data[gy * g + gx]) parts.push(R(gx * bw, gy * bh, bw, bh, 0, water));
  }
  const roadStroke = ch.roadStroke || ch.road || null;
  if (roadStroke && roadStroke.length === W * H) parts.push(maskRuns(roadStroke, W, H, ink, "0.55"));
  if (ch.waterBoundary && ch.waterBoundary.length === W * H) parts.push(maskRuns(ch.waterBoundary, W, H, ink, "0.35"));
  const classCounts = { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: 0 };
  let drawn = 0;
  const boxes = Array.isArray(footprintBoxes) ? footprintBoxes : [];
  for (let i = 0; i < boxes.length; i++) {
    const f = boxes[i];
    if (!f) continue;
    const cx = Math.max(0, Math.min(W - 1, Math.round((Number(f.x) || 0) + (Number(f.w) || 0) / 2)));
    const cy = Math.max(0, Math.min(H - 1, Math.round((Number(f.y) || 0) + (Number(f.h) || 0) / 2)));
    if (activeMask && activeMask.length === W * H && !activeMask[cy * W + cx]) continue;
    const cls = classifyIso3dInkedBox(f, O);
    classCounts[cls]++;
    drawn++;
    // small ink-stroked shrub clusters hugging the building edge
    if (cls !== "slate" && cls !== "tower" && hash2(i, drawn, 57) < 0.55) {
      const r = Math.max(2.4, Math.min(6, Math.min(Number(f.w) || 4, Number(f.h) || 4) * 0.22));
      const sx = (Number(f.x) || 0) + (Number(f.w) || 0) + r * 0.6, sy = (Number(f.y) || 0) + (Number(f.h) || 0) * 0.62;
      if (sx < W - r && sy < H - r) {
        parts.push(E(sx + r * 0.3, sy + r * 0.35, r * 1.05, r * 0.65, ink, 'opacity="0.2"'));
        parts.push('<circle cx="' + F(sx) + '" cy="' + F(sy) + '" r="' + F(r) + '" fill="' + green + '" stroke="' + ink + '" stroke-width="' + F(O.outlinePx * 0.45) + '"/>');
        parts.push('<circle cx="' + F(sx - r * 0.3) + '" cy="' + F(sy - r * 0.28) + '" r="' + F(r * 0.38) + '" fill="#ffffff" opacity="0.22"/>');
      }
    }
    parts.push(buildBoxSvg(f, cls, cc, ink, O));
  }
  parts.push('</svg>');
  return {
    svg: parts.join(""),
    stats: {
      deterministic: true,
      mandatory: true,
      style,
      width: W,
      height: H,
      footprintBoxes: boxes.length,
      buildingsDrawn: drawn,
      classCounts,
      outlinePx: O.outlinePx,
      denseUrban: O.denseUrban === true,
      towerCount: classCounts.tower,
      paletteSource: "iso3d_swatches",
      semanticColorLocked: true,
      semanticColorStyle: sem.style,
      semanticStyleModulated: sem.neutral !== true,
      greenPixels,
      waterPixels,
      roadPixels,
      greenRgb: [...sem.green.rgb],
      waterRgb: [...sem.water.rgb],
      greenHue: Math.round(sem.green.hue * 100) / 100,
      waterHue: Math.round(sem.water.hue * 100) / 100,
      greenSat: Math.round(sem.green.sat * 1000) / 1000,
      waterSat: Math.round(sem.water.sat * 1000) / 1000,
    },
  };
}

export function iso3dInkedProxyName(style) {
  if (!ISO3D_STYLES.includes(style)) throw new Error("Unknown iso3d style: " + style);
  return "iso3d_inked_proxy_" + style + ".png";
}

export async function renderIso3dInkedProxy(args = {}) {
  const { svg, stats } = renderIso3dInkedProxySvg(args);
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return { buf, stats };
}
