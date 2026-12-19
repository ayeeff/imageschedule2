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
