// scripts/lib/iso3d_sparse_refs.mjs
//
// Coastal / sparse-open reference patches for the COASTAL_SPARSE route.
// Every patch is a deterministic crop of the style's own master *_ref.jpg
// chosen on shoreline water, open land and low vegetation so empty coastal
// tiles are conditioned on open surfaces instead of dense skyscraper blocks.
export const ISO3D_COASTAL_REF_CROPS = Object.freeze({
  isometric: Object.freeze({ left: 704, top: 272, width: 320, height: 304 }),
  studioghibli: Object.freeze({ left: 704, top: 272, width: 320, height: 304 }),
  cyberpunk: Object.freeze({ left: 704, top: 272, width: 320, height: 304 }),
  sinosphere: Object.freeze({ left: 576, top: 256, width: 384, height: 320 }),
  rainforest: Object.freeze({ left: 576, top: 256, width: 384, height: 320 }),
});

export const ISO3D_COASTAL_REF_SUFFIX = "_coastal_ref.jpg";
export const ISO3D_COASTAL_REF_MASTER_SIZE = Object.freeze({ width: 1024, height: 576 });

export function coastalRefName(style) {
  if (!ISO3D_COASTAL_REF_CROPS[style]) throw new Error("iso3d-sparse-refs: unknown style " + style);
  return style + ISO3D_COASTAL_REF_SUFFIX;
}

/** Crop rectangle of the master reference, scaled/clamped to its real size. */
export function resolveCoastalRefRect(style, width = null, height = null) {
  const base = ISO3D_COASTAL_REF_CROPS[style];
  if (!base) throw new Error("iso3d-sparse-refs: unknown style " + style);
  const W = Math.max(1, Math.floor(Number(width) || ISO3D_COASTAL_REF_MASTER_SIZE.width));
  const H = Math.max(1, Math.floor(Number(height) || ISO3D_COASTAL_REF_MASTER_SIZE.height));
  const sx = W / ISO3D_COASTAL_REF_MASTER_SIZE.width;
  const sy = H / ISO3D_COASTAL_REF_MASTER_SIZE.height;
  let w = Math.max(1, Math.min(W, Math.round(base.width * sx)));
  let h = Math.max(1, Math.min(H, Math.round(base.height * sy)));
  const left = Math.max(0, Math.min(W - w, Math.round(base.left * sx)));
  const top = Math.max(0, Math.min(H - h, Math.round(base.top * sy)));
  return { left, top, width: w, height: h };
}

/** Pure RGB crop used by the smoke suite and as a fallback without sharp. */
export function cropRgbRect(rgb, rect) {
  if (!rgb || !rgb.data) throw new Error("iso3d-sparse-refs: rgb required");
  const { data, width: W, height: H } = rgb;
  const left = Math.max(0, Math.min(W - 1, Math.floor(rect.left || 0)));
  const top = Math.max(0, Math.min(H - 1, Math.floor(rect.top || 0)));
  const width = Math.max(1, Math.min(W - left, Math.floor(rect.width || W)));
  const height = Math.max(1, Math.min(H - top, Math.floor(rect.height || H)));
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const src = ((top + y) * W + left) * 3;
    const dst = y * width * 3;
    if (typeof data.copy === "function") data.copy(out, dst, src, src + width * 3);
    else out.set(data.subarray(src, src + width * 3), dst);
  }
  return { data: out, width, height };
}

// ---------------------------------------------------------------------------
// v14 Style x Biome reference matrix. Every tile routes to one of three
// biome tiers from the measured building coverage of its Stage 1 mask:
//   URBAN_DENSE          built >= 0.25  -> the existing style master *_ref.jpg
//   SUBURBAN_MIXED       0.05 <= built < 0.25 -> <style>_ref_suburban.jpg
//   EMPTY_PLAINS_COASTAL built < 0.05 (or WATER_ONLY) -> <style>_ref_empty.jpg
// The suburban/empty refs are paid FLUX.2 Klein 4B generations
// (scripts/iso3d_gen_refs.mjs --kinds suburban,empty) showing low-rise fabric
// and open grass/sand/water with zero buildings, so sparse tiles are no longer
// conditioned on downtown towers, domes or timber blocks.
// ---------------------------------------------------------------------------
export const ISO3D_BIOME_TIERS = Object.freeze([
  "URBAN_DENSE",
  "SUBURBAN_MIXED",
  "EMPTY_PLAINS_COASTAL",
]);

export const ISO3D_BIOME_TIER_DEFAULTS = Object.freeze({
  emptyMaxBuilt: 0.05,
  suburbanMaxBuilt: 0.25,
});

export function classifyIso3dBiomeTier({
  builtFrac = 0,
  waterFrac = 0,
  promptClass = null,
  options = {},
} = {}) {
  const O = { ...ISO3D_BIOME_TIER_DEFAULTS, ...options };
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const built = clamp01(builtFrac);
  const water = clamp01(waterFrac);
  const cls = promptClass ? String(promptClass).toUpperCase() : "";
  let tier = "URBAN_DENSE";
  let reason = "urban-built";
  if (built < O.emptyMaxBuilt) {
    tier = "EMPTY_PLAINS_COASTAL";
    reason = "empty-built";
  } else if (cls === "WATER_ONLY") {
    tier = "EMPTY_PLAINS_COASTAL";
    reason = "water-only-class";
  } else if (built < O.suburbanMaxBuilt) {
    tier = "SUBURBAN_MIXED";
    reason = "suburban-built";
  }
  return {
    tier,
    reason,
    builtFrac: +built.toFixed(4),
    waterFrac: +water.toFixed(4),
    thresholds: {
      emptyMaxBuilt: O.emptyMaxBuilt,
      suburbanMaxBuilt: O.suburbanMaxBuilt,
    },
  };
}

export const ISO3D_BIOME_REF_SUFFIX = Object.freeze({
  URBAN_DENSE: null,
  SUBURBAN_MIXED: "_ref_suburban_patch.jpg",
  EMPTY_PLAINS_COASTAL: "_ref_empty_patch.jpg",
});

// v16 texture-patch refs: the v14 full-tile suburban/empty refs (paid runs)
// are cropped to a 320-384 px local material cluster (roofs/yards or grass/sand/
// water) and upscaled to 1024x1024, so input_image_1 carries palette, linework
// and surface materials without a full street/neighbourhood layout that FLUX
// copies onto open tiles. Rects are on the 1024x1024 <style>_ref_<kind>.jpg.
export const ISO3D_BIOME_PATCH_CROPS = Object.freeze({
  isometric: Object.freeze({ suburban: Object.freeze({ left: 520, top: 540, width: 384, height: 384 }), empty: Object.freeze({ left: 540, top: 580, width: 384, height: 384 }) }),
  studioghibli: Object.freeze({ suburban: Object.freeze({ left: 540, top: 580, width: 384, height: 384 }), empty: Object.freeze({ left: 560, top: 540, width: 384, height: 384 }) }),
  cyberpunk: Object.freeze({ suburban: Object.freeze({ left: 560, top: 120, width: 384, height: 384 }), empty: Object.freeze({ left: 620, top: 20, width: 320, height: 320 }) }),
  sinosphere: Object.freeze({ suburban: Object.freeze({ left: 40, top: 40, width: 384, height: 384 }), empty: Object.freeze({ left: 30, top: 40, width: 384, height: 384 }) }),
  rainforest: Object.freeze({ suburban: Object.freeze({ left: 40, top: 540, width: 384, height: 384 }), empty: Object.freeze({ left: 50, top: 60, width: 384, height: 384 }) }),
});

export function biomePatchRect(style, tier) {
  const row = ISO3D_BIOME_PATCH_CROPS[style];
  const kind = tier === "SUBURBAN_MIXED" ? "suburban" : tier === "EMPTY_PLAINS_COASTAL" ? "empty" : null;
  if (!row || !kind) return null;
  return { ...row[kind] };
}

/** File name of the biome reference image for a style/tier pair. */
export function biomeRefName(style, tier) {
  if (!stateHasTier(tier)) throw new Error("iso3d-sparse-refs: unknown biome tier " + tier);
  const suffix = ISO3D_BIOME_REF_SUFFIX[tier];
  return suffix ? String(style) + suffix : String(style) + "_ref.jpg";
}

function stateHasTier(tier) {
  return Object.prototype.hasOwnProperty.call(ISO3D_BIOME_REF_SUFFIX, String(tier));
}
