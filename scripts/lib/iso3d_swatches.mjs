// scripts/lib/iso3d_swatches.mjs
//
// Palette / linework SWATCH CARDS for the Stage 1 3D (2.5D axonometric) Klein
// workflow. They replace the class scene references (<style>_ref_<kind>.jpg)
// as input_image_1: a measured 50-call batch showed the model copies the
// composition of a scene ref (its building density and water coverage), so
// e.g. a dense ref_land turned a 12%-built tile into a full city and a
// ref_coast with 46% water painted a bay onto a 7%-water tile. A swatch card
// carries only flat colour chips and short linework samples: palette and ink
// weight reach the model, geometry cannot.
//
// Everything here is deterministic and local (sharp only, no network, no paid
// call). iso3d_batch.mjs renders the card for the routed class on demand;
// scripts/iso3d_gen_swatches.mjs dumps the 20 cards to a directory for review.
import sharp from "sharp";
import { ISO3D_STYLES, ISO3D_WATER_HEX } from "./iso3d_prompts.mjs";

export const ISO3D_SWATCH_KINDS = Object.freeze(["land", "coast", "forest", "water"]);
// "sparse" is a card variant (not a kind): an 8-chip ground/vegetation card
// for sparse built tiles so the palette no longer lists dense-city road greys
// and accents that read as a full settlement.
export const ISO3D_SWATCH_VARIANTS = Object.freeze(["sparse"]);
export const ISO3D_SWATCH_SIZE = 512;

const SWATCH_BG = Object.freeze({
  studioghibli: "#f3eedf",
  cyberpunk: "#cfd5dc",
  sinosphere: "#efe7d2",
  isometric: "#efe6cf",
  rainforest: "#e9e2d2",
});

const SWATCH_INK = Object.freeze({
  studioghibli: "#1e313d",
  cyberpunk: "#1b2430",
  sinosphere: "#2f3a44",
  isometric: "#2b3a3f",
  rainforest: "#1e2a22",
});

// Ripple / highlight stroke colour drawn over the water card.
const SWATCH_RIPPLE = Object.freeze({
  studioghibli: "#e8f6ee",
  cyberpunk: "#66d6d9",
  sinosphere: "#e0f0e6",
  isometric: "#e2f4f3",
  rainforest: "#e6f4ec",
});

const SWATCH_ACCENT = Object.freeze({
  studioghibli: "#cc6b47",
  cyberpunk: "#00e5ff",
  sinosphere: "#c9a227",
  isometric: "#c9d98a",
  rainforest: "#d94f4f",
});

// 12 dry land/fabric colours per style (ground, roads, roofs, vegetation).
const LAND_PALETTE = Object.freeze({
  studioghibli: ["#f5f2e1", "#e8dcc0", "#d6b68b", "#cc6b47", "#b7c98f", "#8fae6b", "#739a94", "#6a7f86", "#405858", "#e9d5b0", "#a3b98a", "#1e313d"],
  cyberpunk: ["#e6e8ea", "#c8ced4", "#8a949e", "#5b6772", "#34424d", "#d49b2a", "#2e6b62", "#3d9652", "#52b366", "#ffaa2b", "#ff3385", "#1b2430"],
  sinosphere: ["#f0e6cf", "#d9c7a3", "#b98d5a", "#43535c", "#54666f", "#7c6a55", "#4a775c", "#c9a227", "#8c99a3", "#3a4650", "#e2d3b4", "#2f3a44"],
  isometric: ["#f2e6c8", "#e0cf9f", "#d6b68b", "#cc8a5a", "#b9c7cf", "#829ba2", "#6f858c", "#7fae63", "#4f7a4a", "#c9b892", "#e8ddc0", "#2b3a3f"],
  rainforest: ["#f0dfc4", "#d9b98a", "#b9784a", "#cc6b47", "#8a6a4a", "#7fae63", "#4f8a55", "#e6d7c0", "#a58a68", "#3f7a4a", "#d94f4f", "#1e2a22"],
});

// 12 canopy / foliage colours per style.
const FOREST_PALETTE = Object.freeze({
  studioghibli: ["#a7c47f", "#8fae6b", "#6f9a58", "#55804a", "#c9d98a", "#3f6b45", "#bfd38f", "#4c7a44", "#e2e9c4", "#cc6b47", "#6b4f3a", "#1e313d"],
  cyberpunk: ["#3d9652", "#52b366", "#6bc97a", "#7ed98a", "#92e69c", "#4ca35e", "#84cf92", "#a3e0a8", "#2d7a42", "#d49b2a", "#5b6772", "#1b2430"],
  sinosphere: ["#4a775c", "#5d8f6a", "#7aad7a", "#3f6a52", "#8fbf8a", "#5a8a6e", "#9cc79a", "#3a5c48", "#b8d6b2", "#c9a227", "#2f3a44", "#26332c"],
  isometric: ["#4f7a4a", "#5f8f4e", "#7fae63", "#a7c47f", "#3d6b45", "#c9d98a", "#456b3f", "#8fbc74", "#2f5238", "#b9d193", "#6b5a3a", "#2b3a3f"],
  rainforest: ["#2f6b45", "#3f8552", "#4f9a5c", "#67a792", "#8fc27a", "#2a5c3c", "#5aa968", "#a5cf8b", "#3d7548", "#d94f4f", "#b84a4a", "#1e2a22"],
});

// 7 extra water tones per style; ISO3D_WATER_HEX[style] is prepended, so the
// water card always shows the exact water colour the prompt names.
const WATER_PALETTE = Object.freeze({
  studioghibli: ["#7fd0bf", "#a8dfd2", "#dff4ee", "#4ba99a", "#c7ebe3", "#5fc4b0", "#93d8c9"],
  cyberpunk: ["#2bb3bd", "#66d6d9", "#1c9aa6", "#3bbfc7", "#45c4cc", "#7fe0e2", "#2a8c99"],
  sinosphere: ["#7eb39c", "#82baa9", "#b6d6c4", "#5d8f84", "#d2e8db", "#4a7f73", "#a4cdb9"],
  isometric: ["#6ba5a5", "#7cb4b5", "#a7d8d5", "#2f7f8a", "#dff3f2", "#4f97a3", "#8fc4c6"],
  rainforest: ["#66b09b", "#89cbc3", "#bfe5d8", "#3f8577", "#e8f5ef", "#4f9a86", "#9dd4c6"],
});

// 8 ground / vegetation / roof chips per style for sparse built tiles: mostly
// open-ground and vegetation tones plus a few roof and trim chips.
const SPARSE_PALETTE = Object.freeze({
  studioghibli: ["#f5f2e1", "#e8dcc0", "#55804a", "#8fae6b", "#d6b68b", "#cc6b47", "#739a94", "#1e313d"],
  cyberpunk: ["#e6e8ea", "#c8ced4", "#3d9652", "#52b366", "#5b6772", "#d49b2a", "#ffaa2b", "#1b2430"],
  sinosphere: ["#f0e6cf", "#d9c7a3", "#b98d5a", "#4a775c", "#5d8f6a", "#7c6a55", "#43535c", "#2f3a44"],
  isometric: ["#f2e6c8", "#e0cf9f", "#d6b68b", "#7fae63", "#4f7a4a", "#829ba2", "#cc8a5a", "#2b3a3f"],
  rainforest: ["#f0dfc4", "#d9b98a", "#b9784a", "#4f8a55", "#7fae63", "#3a6f45", "#d94f4f", "#1e2a22"],
});

// Semantic paint for the deterministic inked proxy. Every hex is taken from
// the same style palette rendered on the swatch cards (land/forest/water plus
// swatch background, ink and accent), so every style has its own exact palette.
const PROXY_PAINT = Object.freeze({
  studioghibli: Object.freeze({
    ground: LAND_PALETTE.studioghibli[0], groundAlt: LAND_PALETTE.studioghibli[1],
    vault: LAND_PALETTE.studioghibli[7], dome: LAND_PALETTE.studioghibli[9],
    vermilion: LAND_PALETTE.studioghibli[3], slate: LAND_PALETTE.studioghibli[8],
    wall: LAND_PALETTE.studioghibli[0], timber: LAND_PALETTE.studioghibli[2],
    green: FOREST_PALETTE.studioghibli[1], glass: WATER_PALETTE.studioghibli[1],
    water: ISO3D_WATER_HEX.studioghibli, ink: SWATCH_INK.studioghibli, accent: SWATCH_ACCENT.studioghibli,
  }),
  cyberpunk: Object.freeze({
    ground: LAND_PALETTE.cyberpunk[0], groundAlt: LAND_PALETTE.cyberpunk[1],
    vault: LAND_PALETTE.cyberpunk[3], dome: LAND_PALETTE.cyberpunk[0],
    vermilion: LAND_PALETTE.cyberpunk[10], slate: LAND_PALETTE.cyberpunk[4],
    wall: LAND_PALETTE.cyberpunk[0], timber: LAND_PALETTE.cyberpunk[1],
    green: FOREST_PALETTE.cyberpunk[1], glass: WATER_PALETTE.cyberpunk[1],
    water: ISO3D_WATER_HEX.cyberpunk, ink: SWATCH_INK.cyberpunk, accent: SWATCH_ACCENT.cyberpunk,
  }),
  sinosphere: Object.freeze({
    ground: LAND_PALETTE.sinosphere[0], groundAlt: LAND_PALETTE.sinosphere[1],
    vault: LAND_PALETTE.sinosphere[8], dome: LAND_PALETTE.sinosphere[10],
    vermilion: SWATCH_ACCENT.sinosphere, slate: LAND_PALETTE.sinosphere[9],
    wall: LAND_PALETTE.sinosphere[0], timber: LAND_PALETTE.sinosphere[2],
    green: FOREST_PALETTE.sinosphere[1], glass: WATER_PALETTE.sinosphere[1],
    water: ISO3D_WATER_HEX.sinosphere, ink: SWATCH_INK.sinosphere, accent: SWATCH_ACCENT.sinosphere,
  }),
  isometric: Object.freeze({
    ground: LAND_PALETTE.isometric[0], groundAlt: LAND_PALETTE.isometric[1],
    vault: LAND_PALETTE.isometric[5], dome: LAND_PALETTE.isometric[10],
    vermilion: LAND_PALETTE.isometric[3], slate: LAND_PALETTE.isometric[6],
    wall: LAND_PALETTE.isometric[0], timber: LAND_PALETTE.isometric[2],
    green: FOREST_PALETTE.isometric[1], glass: WATER_PALETTE.isometric[1],
    water: ISO3D_WATER_HEX.isometric, ink: SWATCH_INK.isometric, accent: SWATCH_ACCENT.isometric,
  }),
  rainforest: Object.freeze({
    ground: LAND_PALETTE.rainforest[0], groundAlt: LAND_PALETTE.rainforest[1],
    vault: LAND_PALETTE.rainforest[8], dome: LAND_PALETTE.rainforest[7],
    vermilion: SWATCH_ACCENT.rainforest, slate: FOREST_PALETTE.rainforest[0],
    wall: LAND_PALETTE.rainforest[0], timber: LAND_PALETTE.rainforest[2],
    green: FOREST_PALETTE.rainforest[1], glass: WATER_PALETTE.rainforest[1],
    water: ISO3D_WATER_HEX.rainforest, ink: SWATCH_INK.rainforest, accent: SWATCH_ACCENT.rainforest,
  }),
});

/** Semantic style paint for the inked proxy (exact swatch palette hexes). */
export function iso3dSwatchPaint(style) {
  if (!ISO3D_STYLES.includes(style)) throw new Error("Unknown iso3d style: " + style);
  return PROXY_PAINT[style];
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

function normalizeVariant(variant) {
  if (variant == null || variant === "") return null;
  if (!ISO3D_SWATCH_VARIANTS.includes(variant)) throw new Error("Unknown iso3d swatch variant: " + variant);
  return variant;
}

/** Flat colour list for a style/kind swatch card (hex strings). */
export function iso3dSwatchPalette(style, kind, variant = null) {
  if (!ISO3D_STYLES.includes(style)) throw new Error("Unknown iso3d style: " + style);
  if (!ISO3D_SWATCH_KINDS.includes(kind)) throw new Error("Unknown iso3d swatch kind: " + kind);
  const v = normalizeVariant(variant);
  if (v === "sparse") {
    const base = SPARSE_PALETTE[style];
    if (kind === "coast") return [...base.slice(0, 7), ISO3D_WATER_HEX[style]];
    return [...base];
  }
  if (kind === "land") return [...LAND_PALETTE[style]];
  if (kind === "forest") return [...FOREST_PALETTE[style]];
  if (kind === "water") return [ISO3D_WATER_HEX[style], ...WATER_PALETTE[style]];
  // coast: dry palette plus the water tones, so the model sees both palettes.
  return [...LAND_PALETTE[style].slice(0, 8), ISO3D_WATER_HEX[style], ...WATER_PALETTE[style].slice(0, 3)];
}

/** Stable file name for a style/kind swatch card. */
export function iso3dSwatchName(style, kind, variant = null) {
  const v = normalizeVariant(variant);
  return `iso3d_swatch_${style}_${kind}${v ? "_" + v : ""}.png`;
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function wavePath(x0, x1, y, amp, period) {
  let d = `M ${x0} ${y}`;
  for (let x = x0; x + period <= x1; x += period) {
    d += ` q ${period / 2} ${-amp} ${period} 0`;
  }
  return d;
}

/** Deterministic SVG source of the palette / linework swatch card. */
export function renderIso3dSwatchSvg(style, kind, variant = null) {
  const v = normalizeVariant(variant);
  const palette = iso3dSwatchPalette(style, kind, v);
  const bg = SWATCH_BG[style];
  const ink = SWATCH_INK[style];
  const ripple = SWATCH_RIPPLE[style];
  const accent = SWATCH_ACCENT[style];
  const S = ISO3D_SWATCH_SIZE;
  const M = 40;
  const GAP = 14;
  const COLS = 4;
  const chip = (S - 2 * M - (COLS - 1) * GAP) / COLS;
  const rows = Math.ceil(palette.length / COLS);
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`);
  parts.push(`<rect x="0" y="0" width="${S}" height="${S}" fill="${bg}"/>`);
  palette.forEach((hex, i) => {
    const c = i % COLS;
    const r = Math.floor(i / COLS);
    const x = M + c * (chip + GAP);
    const y = M + r * (chip + GAP);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${chip.toFixed(1)}" height="${chip.toFixed(1)}" rx="12" fill="${hex}"/>`);
  });
  const gridBottom = M + rows * chip + (rows - 1) * GAP;
  const top = gridBottom + 22;
  const bottom = S - M;
  const h = bottom - top;
  const x0 = M;
  const x1 = S - M;
  const hseed = hashString(style + ":" + kind + (v ? ":" + v : ""));
  if (kind === "water" || kind === "coast") {
    const period = 64;
    const yA = top + h * 0.30;
    const yB = top + h * 0.72;
    parts.push(`<path d="${wavePath(x0, x1, yA, 9, period)}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.88"/>`);
    parts.push(`<path d="${wavePath(x0 + 12, x1 - 12, yB, 9, period)}" fill="none" stroke="${ripple}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>`);
    parts.push(`<path d="${wavePath(x0 + 26, x1 - 40, (yA + yB) / 2, 6, period)}" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>`);
  } else {
    // Dry / canopy linework: gentle stroke, zigzag stroke, dashed stroke.
    const yA = top + h * 0.22;
    const yB = top + h * 0.55;
    const yC = top + h * 0.86;
    let zig = `M ${x0} ${yB}`;
    const step = 32;
    for (let x = x0, k = 0; x + step <= x1; x += step, k++) {
      zig += ` L ${x + step / 2} ${yB + (k % 2 ? 9 : -9)} L ${x + step} ${yB}`;
    }
    parts.push(`<path d="${wavePath(x0, x1, yA, 5, 72)}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.88"/>`);
    parts.push(`<path d="${zig}" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity="0.75"/>`);
    parts.push(`<line x1="${x0}" y1="${yC}" x2="${x1}" y2="${yC}" stroke="${ink}" stroke-width="4" stroke-linecap="round" stroke-dasharray="26 14" opacity="0.7"/>`);
    if (kind === "forest") {
      for (let i = 0; i < 9; i++) {
        const hx = x0 + 16 + (((hseed >> (i * 2)) & 0xff) / 255) * (x1 - x0 - 32);
        const hy = top + 4 + (((hseed >> (i * 2 + 1)) & 0xff) / 255) * (h - 8);
        const rr = 4 + (i % 3);
        parts.push(`<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="${rr}" fill="${accent}" opacity="0.85"/>`);
      }
    }
  }
  parts.push("</svg>");
  return parts.join("");
}

/** Render a swatch card to a PNG buffer (512x512, deterministic). */
export async function renderIso3dSwatch(style, kind, variant = null) {
  const svg = renderIso3dSwatchSvg(style, kind, variant);
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * v20 palette-only Stage-2 selection: pick the flat palette/linework swatch
 * card for a tile without any scene reference. Forest/water classes keep their
 * canopy/water cards; wet land tiles get the coast card; dry land gets land.
 * Sparse land/coast tiles (SPARSE density, COASTAL_SPARSE route or builtFrac
 * below 0.3) use the sparse 8-chip variant.
 */
export function chooseIso3dSwatch({
  style,
  promptClass = "LAND",
  waterTruth = 0,
  waterFrac = 0,
  waterPixels = 0,
  forestFrac = 0,
  densityClass = null,
  route = "STANDARD",
  builtFrac = 0,
} = {}) {
  if (!ISO3D_STYLES.includes(style)) throw new Error("Unknown iso3d style: " + style);
  let kind = "land";
  const parkDominatedLand = promptClass === "LAND" && Number(forestFrac) >= 0.40 && Number(waterFrac) < 0.03 && Number(waterTruth) < 0.03;
  if (promptClass === "FOREST") kind = "forest";
  else if (promptClass === "WATER_ONLY") kind = "water";
  else if (!parkDominatedLand && (promptClass === "WATER_STYLE" || Number(waterTruth) > 0 || Number(waterFrac) > 0 || Number(waterPixels) > 0)) kind = "coast";
  const variant = (kind === "land" || kind === "coast") && (densityClass === "SPARSE" || route === "COASTAL_SPARSE" || Number(builtFrac) < 0.3) ? "sparse" : null;
  return { kind, variant, name: iso3dSwatchName(style, kind, variant) };
}

export { HEX_RE };
