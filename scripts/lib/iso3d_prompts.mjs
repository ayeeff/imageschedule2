// scripts/lib/iso3d_prompts.mjs
//
// Stage 1 of the 3D (2.5D axonometric) Klein workflow: class-conditional
// AXONOMETRIC 2.5D top-down prompt builder for the five styles, plus the
// 3D prompt audit. Replaces the flat2d Stage 1 builder: buildings extrude
// into short shaded side facades (AXONOMETRIC_25D_PREFIX), water stays flat,
// forest stays flat round canopies, and no prompt may ask for a flat 2D map.
//
// The class routing is the same measured ladder as preflight (routeIso3dClass):
//   FOREST keeps the forest wording while verified water stays below
//   FOREST_DEMOTE_MIN_WATER; heavy water is WATER_ONLY; any coastal water is
//   WATER_STYLE; dry land is LAND.
//
// Reuses from prompts.mjs: AXONOMETRIC_25D_PREFIX, AXONOMETRIC_25D_SUFFIX,
// UNIFIED_WATER_RULE, GLOBAL_STYLE_TOKENS. Reuses from preflight.mjs:
// FULL_BLEED_CLAUSE, auditPrompt, WATER_WORDS, LAND_OBJECT_WORDS and the
// forest/coastal routing thresholds.

import {
  AXONOMETRIC_25D_PREFIX,
  AXONOMETRIC_25D_SUFFIX,
  UNIFIED_WATER_RULE,
  GLOBAL_STYLE_TOKENS,
} from "./prompts.mjs";
import {
  FULL_BLEED_CLAUSE,
  auditPrompt,
  WATER_WORDS,
  LAND_OBJECT_WORDS,
  COASTAL_PROMPT_MIN_WATER,
  FOREST_MIN_COVER,
  FOREST_MAX_SOURCE_BUILT,
  FOREST_DEMOTE_MIN_WATER,
} from "./preflight.mjs";
import { WATER_FRACTION_HEAVY_WATER } from "./water_policy_gate.mjs";

export const ISO3D_STYLES = Object.freeze([
  "studioghibli",
  "cyberpunk",
  "sinosphere",
  "isometric",
  "rainforest",
]);

export const ISO3D_CLASSES = Object.freeze(["LAND", "FOREST", "WATER_STYLE", "WATER_ONLY"]);

// Building footprint share below which a tile is treated as having no buildings.
export const ISO3D_BUILT_MIN_FRAC = 0.02;

// Built share below which a built tile is "sparse": its prompt carries the
// sparse-ground clause (only ~X% built, no invented city on the open rest).
export const SPARSE_BUILT_MAX_FRAC = 0.3;

// Built share at/above which a built tile is "dense": its prompt carries the
// dense built-fabric clause. The 50-cell both-bench run left the upper-left
// quadrant as a bare street grid on 5655_13120 (source 99% built; render
// structure 0.887 studioghibli, 0.742 isometric), so dense tiles state that
// every block in every quadrant must carry extruded buildings.
export const DENSE_BUILT_MIN_FRAC = 0.75;

export function denseBuiltClause(builtPct) {
  return `DENSE BUILT FABRIC: about ${builtPct}% of input_image_0 is built-up blocks \u2014 extrude 2.5D buildings on every block across the ENTIRE frame including the top-left, top-right, bottom-left and bottom-right corners; every block shown built in input_image_0 must carry its own extruded buildings, with no empty quadrant, no blank grid area, and no bare street left without buildings.`;
}

// Source green cover at/above which a LAND or WATER_STYLE prompt adds the
// park tree clause. Measured forestFrac on the 50-cell runs ranges 0.01-0.43;
// 0.05 keeps small shrubs out while covering park lawns (z15/9630_12287 has
// forestFrac 0.2475 and rendered bare green parkland in every style except
// rainforest, whose style surface alone names a dense canopy).
export const PARK_TREE_MIN_COVER = 0.05;

// Style-neutral park tree clause shared by LAND and WATER_STYLE prompts.
// Kept free of water nouns so dry LAND audits (W5) stay clean, and free of
// the forbidden pine/sakura/cherry triggers.
export const PARK_TREE_CLAUSE =
  "PARK TREES: every green park, lawn, or vegetated parcel visible in input_image_0 must be filled with clusters of flat round top-down circular tree canopies in the style foliage palette; do not leave green parcels as bare flat lawn, empty green fill, or treeless grass; use strictly flat round top-down circular broadleaf canopies with zero side-view tree trunks and zero conifer spires.";

// Sparse-tile botanical tree clause. A sparse built tile keeps the rectilinear
// tree / shrub mask of input_image_0; FLUX.2 [klein] reads hard rectilinear
// edges literally at low denoise and drifts into flat colour fills or synthetic
// blobs at high denoise. This describes irregular botanical silhouettes, canopy
// physics and the ground transition explicitly, with inline avoidance terms
// (the endpoint has no negative-prompt field). Kept free of water words, built
// nouns, pine/sakura/cherry triggers and SPARSE_FORBIDDEN_RE phrases.
export const SPARSE_TREE_CANOPY_CLAUSE =
  "SPARSE TREE CANOPY: render the trees and shrubs visible in input_image_0 as an aerial orthographic view of natural deciduous trees, clusters of irregular shrubs, and wild understory foliage matched to the surrounding lighting: organic, feathery leaf clusters, visible branching gaps, varying canopy heights, and uneven rounded crowns of mixed olive, deep forest green, and muted sage leaves; add soft dappled cast shadows falling onto the ground, scattered leaf litter, small wild grass tufts, and natural soil and moss transition edges fading into the open ground; matte foliage under neutral overcast daylight, no pixel grid, no sharp straight borders, no pixel art, no blocky edges, no square hedges, no flat vector circles, no glossy plastic leaves, no synthetic turf.";

// Per-style open-ground description for sparse tiles. The five styles drift
// across sage green, slate blue-grey, warm tan, taupe and saturated green; the
// exact ground surface is stated so the foliage wording never re-tints the
// empty lower ground.
export const SPARSE_GROUND_LOCKS = Object.freeze({
  studioghibli: "dry muted olive-sage pasture grass",
  cyberpunk: "medium cool-gray compacted open ground",
  sinosphere: "pale warm beige-olive open ground",
  isometric: "warm sandy-beige open ground",
  rainforest: "lush medium-green tropical grass",
});

export function sparseGroundLockClause(style) {
  const desc = SPARSE_GROUND_LOCKS[style];
  if (!desc) return "";
  return `GROUND LOCK: keep all open ground exactly as ${desc}, with the same brightness, hue and tonal balance as input_image_0; do not re-tint, brighten, or darken the empty lower ground, and add no objects on it.`;
}

// The former bottom-right inventory-infill clause ("In the bottom-right
// quadrant, populate the empty interstitial ground lots ... with gable-roofed
// houses") was removed: it instructed FLUX to invent a new suburban housing
// cluster in the bottom-right quadrant of mid-density tiles, producing
// unprompted hero structures on sparse rows such as z15/19183_13475. Mid-density
// prompts keep the count lock and extrusion clauses only; candidate-house
// stamping (--infill-houses) remains an input_image_0 preprocessing feature
// with no prompt side.

// Tile life-details clauses: tiny styled life on the rendered tile (cars and
// pedestrians on the roads/walkways, boats on open water), matching the life
// details of the regenerated class references. Class-safe variants: LAND omits
// every water noun (W5), WATER_ONLY keeps only the boats sentence and a
// building-free tail (W6), FOREST stays pure canopy (empty string).
export const TILE_CARS_CLAUSE =
  "Populate the gray roads with small, crisp, sharp-edged cars aligned parallel to the lane markings with subtle contact shadows, styled to match the scene.";
export const TILE_PEDESTRIANS_LAND_CLAUSE =
  "Add tiny, cleanly rendered pedestrians walking along sidewalks, pedestrian walkways, and park paths, dressed in clothing matching the scene's style.";
export const TILE_PEDESTRIANS_WATER_CLAUSE =
  "Add tiny, cleanly rendered pedestrians walking along sidewalks, waterfront walkways, and park paths, dressed in clothing matching the scene's style.";
export const TILE_BOATS_CLAUSE =
  "On any open water bodies present, place a few small, distinct boats and watercraft aligned with the shoreline and channel direction with soft ripples and contact shadows, styled to match the scene and kept well clear of land and bridges.";
export const TILE_SHARP_TAIL_BUILT =
  "Keep all outlines, edges, and textures sharp and consistent in scale with the existing buildings.";
export const TILE_SHARP_TAIL_GROUND =
  "Keep all outlines, edges, and textures sharp and consistent in scale with the existing map features.";

export function tileLifeClause(cls, hasBuilt = true) {
  const tail = hasBuilt ? TILE_SHARP_TAIL_BUILT : TILE_SHARP_TAIL_GROUND;
  if (cls === "LAND") return `${TILE_CARS_CLAUSE} ${TILE_PEDESTRIANS_LAND_CLAUSE} ${tail}`;
  if (cls === "WATER_STYLE") return `${TILE_CARS_CLAUSE} ${TILE_PEDESTRIANS_WATER_CLAUSE} ${TILE_BOATS_CLAUSE} ${tail}`;
  if (cls === "WATER_ONLY") return `${TILE_BOATS_CLAUSE} ${TILE_SHARP_TAIL_GROUND}`;
  return "";
}

// 2.5D prefixes/suffixes without any building noun, used on tiles with no
// building footprint (sparse LAND, FOREST) and on open water. Keeping them
// noun-free is what makes S3-built-noun-without-footprint enforceable.
export const AXONOMETRIC_25D_GROUND_PREFIX =
  "High-angle 65-to-75-degree 2.5D axonometric top-down map illustration preserving exact ground-plan footprint alignment, street grid coordinates, and color regions of input_image_0. Keep all ground surfaces flat at ground level with zero extruded structures.";

export const AXONOMETRIC_25D_GROUND_SUFFIX =
  "Crisp 2.5D axonometric map illustration, high-angle plan-aligned ground surfaces, continuous edge-to-edge street alignment.";

export const AXONOMETRIC_25D_WATER_PREFIX =
  "High-angle 65-to-75-degree 2.5D axonometric top-down map illustration preserving exact ground-plan footprint alignment and color regions of input_image_0. Keep the entire frame at flat water level with zero extruded structures.";

export const AXONOMETRIC_25D_WATER_SUFFIX =
  "Crisp 2.5D axonometric map illustration, high-angle plan-aligned open water surface, continuous edge-to-edge coverage.";

// Sparse built-fabric template (0 < built < SPARSE_BUILT_MAX_FRAC). On a tile
// that is only a few percent built, the dense-city style wording ("clean
// street grids", whole-frame ground overrides, "city illustration") fought the
// sparse guard and each style invented a different settlement (z15/7325_14549
// at 3% built: sinosphere 0.457, cyberpunk 0.207, isometric 0.141, rainforest
// 0.078 structure share vs a 0.131 limit). Sparse prompts therefore lock the
// existing footprints at the start and at the end, state that style affects
// palette / outlines / lighting only, and use style tokens and surfaces with
// the grid and whole-frame terrain claims removed.
export const AXONOMETRIC_25D_SPARSE_PREFIX =
  "High-angle 65-to-75-degree 2.5D axonometric top-down map illustration preserving exact ground-plan footprint alignment and color regions of input_image_0. Most of the frame is open ground; extrude short 2.5D blocks ONLY on the few existing building footprints, scaled proportionally to footprint area, and keep every other parcel open.";

export const AXONOMETRIC_25D_SPARSE_SUFFIX =
  "Crisp 2.5D axonometric map illustration, high-angle rooftop and short side-facade extrusion confined strictly to the existing footprints, preserving the open ground around them exactly as in input_image_0; keep the style to palette, outlines and lighting only.";

export const SPARSE_STYLE_SCOPE_CLAUSE =
  "STYLE SCOPE: the art style affects palette, ink outlines, and lighting only; it does not change building count, building size, placement, road layout, or the terrain type of open ground.";

// Cross-style COUNT LOCK shared by every style. The five styles are independent
// FLUX generations, so any density / architecture / vegetation-quantity noun in
// a style prompt ("clean street grids", "lush green parks", "dense tropical
// canopy") biased that style's building and tree counts. The count lock is
// style-neutral and class-safe (no water nouns on LAND/FOREST, no land or built
// nouns on WATER_ONLY) and pins counts/size/position to input_image_0.
export const COUNT_LOCK_CLAUSES = Object.freeze({
  LAND:
    "COUNT LOCK: keep the exact number, footprint size and position of every structure, road, parcel, park and vegetation feature visible in input_image_0 unchanged; the art style affects palette, ink outlines and lighting only and must not add, remove, enlarge, shrink or relocate any structure, road, parcel or vegetation.",
  FOREST:
    "COUNT LOCK: keep the exact number, footprint size, position and extent of every canopy cluster, clearing, ridge and ground feature visible in input_image_0 unchanged; the art style affects palette, ink outlines and lighting only and must not add, remove, enlarge, shrink or relocate any foliage or terrain.",
  WATER_STYLE:
    "COUNT LOCK: keep the exact number, footprint size and position of every structure, road, parcel, vegetation feature and shoreline visible in input_image_0 unchanged; the art style affects palette, ink outlines and lighting only and must not add, remove, enlarge, shrink or relocate any structure, vegetation or shoreline.",
  WATER_ONLY:
    "COUNT LOCK: keep the exact number, size, position and extent of every shoreline, channel, open-water area and ripple pattern visible in input_image_0 unchanged; the art style affects palette, ink outlines and lighting only and must not add, remove, enlarge, shrink or relocate any shoreline or open-water feature.",
});

export function countLockClause(cls) {
  return COUNT_LOCK_CLAUSES[cls] || "";
}

export const SPARSE_LOCK_REQUIRED = /FOOTPRINT LOCK:/;
export const SPARSE_SCOPE_REQUIRED =
  /STYLE SCOPE: the art style affects palette, ink outlines,? and lighting only/i;
export const SPARSE_FORBIDDEN_RE =
  /\b(clean street grids?|across the whole frame|warm stone streets?|street alignment|edge-to-edge street alignment)\b/i;

export function sparseFootprintLock(builtFrac, restLabel = "open ground") {
  const frac = Math.max(0, Math.min(1, Number(builtFrac) || 0));
  const pct = Math.round(frac * 100);
  const blocks = Math.max(1, Math.round(frac * 256));
  return `FOOTPRINT LOCK: input_image_0 shows built structures on only about ${blocks} of 256 grid blocks (about ${pct}% of the frame). Render ONLY those existing footprints at the same positions, same sizes and same shapes, and keep every other block as ${restLabel} exactly as input_image_0 shows it.`;
}

export function sparseRetryLockClause(builtFrac) {
  const frac = Math.max(0, Math.min(1, Number(builtFrac) || 0));
  const pct = Math.round(frac * 100);
  const blocks = Math.max(1, Math.round(frac * 256));
  return `STRICT RETRY LOCK: a previous attempt invented buildings on open ground; this attempt must draw ONLY the ${blocks} existing footprint blocks (about ${pct}% of the frame) at their existing size, and leave at least ${100 - pct}% of the frame as open ground, fields and vegetation in their original layout; do NOT add any building, house, tower, block, street or paved lot that is not already visible in input_image_0.`;
}

// Per-quadrant location anchor for sparse built tiles, built from the same
// 16x16 built mask the gate uses. Placed after PRESERVE_ONLY_CLAUSE in the
// prompt so the model gets the footprints' position, not just their share.
export function describeSparseBuiltAnchor(builtMask) {
  if (!builtMask || !builtMask.data) return "";
  const G = builtMask.grid || 16;
  const half = Math.floor(G / 2);
  const quads = [
    ["upper-left", 0, 0],
    ["upper-right", half, 0],
    ["lower-left", 0, half],
    ["lower-right", half, half],
  ];
  const counts = quads.map(([name, x0, y0]) => {
    let c = 0;
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) if (builtMask.data[(y0 + y) * G + (x0 + x)]) c++;
    }
    return { name, c };
  });
  const total = counts.reduce((s, q) => s + q.c, 0);
  if (!total) return "";
  const hit = counts.filter((q) => q.c > 0);
  const empty = counts.filter((q) => q.c === 0).map((q) => q.name);
  const where = hit.map((q) => `${q.name} quadrant (${q.c} block${q.c === 1 ? "" : "s"})`).join(" and ");
  const emptyText = empty.length
    ? empty.length === 1
      ? `; the ${empty[0]} quadrant is entirely open ground`
      : `; the ${empty.slice(0, -1).join(", ")} and ${empty[empty.length - 1]} quadrants are entirely open ground`
    : "";
  return `Built footprints sit only in the ${where}${emptyText} (${total} of ${G * G} grid blocks).`;
}

// Canonical preserve-only sentence. Deliberately noun-neutral: it states the
// constraint without naming any forbidden object, so it survives every class
// noun audit (W5/W6) and is required by auditIso3dPrompt.
export const PRESERVE_ONLY_CLAUSE =
  "Restyle ONLY the features already visible in input_image_0; do not add, invent, enlarge, or relocate any content.";

// The 3D extrusion clause required for every built 2.5D prompt.
export const EXTRUSION_CLAUSE =
  "Extrude ONLY the building footprints already visible in input_image_0 into 2.5D blocks with crisp rooftops and short shaded side facades, scaled proportionally to footprint area and block density; leave every parcel without a building as plain open ground.";

// Audit anchor for EXTRUSION_CLAUSE (S3-missing-3d-extrusion).
export const EXTRUSION_REQUIRED =
  /Extrude ONLY the building footprints already visible in input_image_0 into 2\.5D blocks/i;

// LAND dry-negation clause paired with <style>_ref_land.jpg. It names the
// forbidden water objects in negation, so auditIso3dPrompt strips this exact
// sentence before the W5 noun scan. Any water noun outside it still fails W5.
export const DRY_LAND_CLAUSE =
  "Use input_image_1 (palette and linework swatch card) ONLY for art style, dry palette, shading and linework; it is a colour and ink swatch with no scene, so NEVER copy or invent layout or geometry from it. Do not paint any water, sea, bay, harbour, river, lake, pond, shoreline, beach, or blue-teal wet patch anywhere on the tile.";

// Proxy-mask variant of DRY_LAND_CLAUSE used when input_image_1 is the aligned
// building footprint mask instead of the palette swatch (--proxy-mask-input):
// same water negation (stripped by auditIso3dPrompt before the W5 scan) and no
// swatch-card claim that would contradict the mask channel.
export const DRY_LAND_MASK_CLAUSE =
  "Use input_image_1 ONLY as the aligned building footprint mask for footprint positions and roof count; it carries no colour or style. Do not paint any water, sea, bay, harbour, river, lake, pond, shoreline, beach, or blue-teal wet patch anywhere on the tile.";

// Per-style roof material hints for the proxy roof-plane synthesis clause.
export const PROXY_ROOF_HINTS = Object.freeze({
  isometric: "warm terracotta clay and sandy-beige tile",
  studioghibli: "weathered terracotta and muted clay tile",
  cyberpunk: "slate-gray metal and composite panel",
  sinosphere: "dark slate and glazed charcoal-gray tile",
  rainforest: "warm terracotta and timber shingle",
});

// Proxy conditioning prompts keep the layout lock concise and shift the focus
// from copying the input plate to synthesizing roof planes: every marked
// footprint becomes a pitched gable or hip roof with a ridge line, sloped
// planes, eave overhangs with short cast shadows and varied roof materials,
// while the no-extra-building constraint stays explicit so sparse rows never
// re-trigger the invented-subdivision hallucination.
export function proxyRoofClause(style, { maskInput = false } = {}) {
  const hint = PROXY_ROOF_HINTS[style] || "varied roof materials and tones";
  const where = maskInput ? "shown in input_image_1" : "marked on the input plate";
  return `ROOF SYNTHESIS: render every footprint ${where} as a building with a pitched gable or hip roof — a clear ridge line, two or more visible sloped roof planes meeting at the ridge, crisp eave overhangs with short cast shadows, and varied ${hint} roof materials and tones across neighbouring roofs — with short shaded side walls beneath each roof. Even the smallest footprint must read as a pitched gable roof with a visible central ridge and two sloped roof planes, never a plain flat-topped cube. Keep every footprint at its exact position, size and count, keep the open ground plain between them, and do not add, invent, merge or relocate any extra building.`;
}

// Building / tower nouns that may not appear when the tile has no building
// footprint (S3-built-noun-without-footprint). Narrower than LAND_OBJECT_WORDS:
// roads and parks are legitimate on an empty parcel, buildings are not.
export const BUILT_OBJECT_WORDS =
  /\b(building|buildings|tower|towers|skyscraper|skyscrapers|megabuilding|megabuildings|megablock|megablocks|high-rise|high-rises|highrise|highrises|house|houses|rooftop|rooftops|roof|roofs|facade|facades|crane|cranes|city block|city blocks)\b/i;

// 3D extrusion wording that a built 2.5D prompt must carry.
export const EXTRUSION_WORDS =
  /\b(2\.5D|3D|isometric|extrud\w*|axonometric|side facade|side facades)\b/i;

// Flat 2D wording that must not leak into a 3D prompt (S3-flat-2d-wording).
// "top-down" alone is allowed because 2.5D axonometric prompts stay top-down
// in plan; only explicit flat/nadir/2D phrasing is rejected.
export const FLAT2D_WORDS =
  /\b(flat 2D|2D map|flat map|flat top-down|flat nadir|strictly nadir|strict 90-degree|2D surface styling|zero 3D tilt|zero isometric projection)\b/i;

// 2.5D surfaces per style. `built` is used only when the tile has building
// footprints; `empty` never names a building, tower, roof, or facade.
export const ISO3D_SURFACES = Object.freeze({
  isometric: {
    built: "sunlit 2.5D rooftops with short shaded side facades, sandy-beige road surfaces, muted green park surfaces, and flat treetop canopies in the isometric palette",
    empty: "sandy-beige open ground, pale road surfaces, muted green park surfaces, and flat treetop canopies in the isometric palette",
  },
  studioghibli: {
    built: "crisp sunlit 2.5D rooftops with short shaded side facades, calm sandy-beige road surfaces, soft green park surfaces, and hand-painted flat treetops in the studio ghibli palette",
    empty: "sandy-beige open ground, calm sandy-beige road surfaces, soft green park surfaces, and hand-painted flat treetops in the studio ghibli palette",
  },
  cyberpunk: {
    built: "sunlit 2.5D rooftops with short sunlit and shaded side facades over medium cool-gray open ground matching the restyled upper districts (no beige or tan terrain), desaturated slate-gray roadways (#4f5a68) matching input_image_0, muted teal-green parks, flat treetop clusters, and bright cyan, amber and magenta accents restricted to rooftops, trim and window strips",
    empty: "medium cool-gray open ground, desaturated slate-gray roadways (#4f5a68) matching input_image_0, muted teal-green parks, and flat treetop clusters",
  },
  sinosphere: {
    built: "dark-slate and glazed 2.5D rooftops with short shaded side facades, warm stone paving, grey paved roads matching input_image_0, and green tree canopies in the sinosphere palette",
    empty: "warm stone open ground, warm stone paving, grey paved roads matching input_image_0, and green tree canopies in the sinosphere palette",
  },
  rainforest: {
    built: "warm timber and terracotta 2.5D rooftops with short shaded side facades, emerald foliage accents, coral-red blossom accents, and warm stone paths matching input_image_0",
    empty: "warm stone paths and open ground matching input_image_0, with emerald tropical foliage accents and coral-red blossom accents",
  },
});

// Sparse-tile surfaces: same palette families as ISO3D_SURFACES.built, but
// without "clean street grids", "warm stone streets" or whole-frame terrain
// claims that contradict a sparse source tile.
export const ISO3D_SPARSE_SURFACES = Object.freeze({
  isometric:
    "sunlit 2.5D rooftops with short shaded side facades, sandy-beige roads, muted green vegetation, and flat treetop canopies in the isometric palette",
  studioghibli:
    "crisp sunlit 2.5D rooftops with short shaded side facades, calm sandy-beige roads, soft green vegetation, and hand-painted flat treetops in the studio ghibli palette",
  cyberpunk:
    "sunlit 2.5D rooftops with short sunlit and shaded side facades, desaturated slate-gray roadways (#4f5a68) on the existing roads, muted teal-green vegetation, flat treetop clusters, and bright cyan, amber and magenta accents restricted to rooftops, trim and window strips; medium cool-gray ground only on existing built surfaces, keeping open ground in input_image_0's natural colors",
  sinosphere:
    "dark-slate and glazed 2.5D rooftops with short shaded side facades, grey paved roads, and green tree canopies in the sinosphere palette",
  rainforest:
    "warm timber and terracotta 2.5D rooftops with short shaded side facades, emerald tropical foliage accents with coral-red blossom accents, and warm stone paths in the rainforest palette",
});

// Sparse-tile style tokens: GLOBAL_STYLE_TOKENS with the cyberpunk whole-frame
// ground override scoped to existing built surfaces. Other styles keep their
// token verbatim (the sparse surface removes the remaining grid / street
// claims).
export const ISO3D_SPARSE_STYLE_TOKENS = Object.freeze(
  Object.fromEntries(
    ISO3D_STYLES.map((style) => [
      style,
      style === "cyberpunk"
        ? GLOBAL_STYLE_TOKENS.cyberpunk.replace(
            "medium cool-gray ground across the whole frame with no beige or tan terrain",
            "medium cool-gray ground limited to the existing built surfaces (no beige or tan on built blocks; keep fields, scrub and vegetation in input_image_0's natural tones)"
          )
        : GLOBAL_STYLE_TOKENS[style],
    ])
  )
);

// Target open-water colour per style. Aligned with the palette swatch cards
// (lib/iso3d_swatches.mjs) and the gate's per-style water envelopes. Cyberpunk
// uses a brighter cyan-teal (#1c9aa6, hue ~185) so the water tone separates
// from the navy-blue roofs (#154158 / #29526f, hue ~200-205) in the envelope.
// Studioghibli uses a saturated aqua-teal (#5fc4b0, hue ~168 s0.52) instead of
// pale mint, which the model also used for dry open fields on coastal tiles.
export const ISO3D_WATER_HEX = Object.freeze({
  isometric: "#60b3c3",
  studioghibli: "#5fc4b0",
  cyberpunk: "#1c9aa6",
  sinosphere: "#7faa92",
  rainforest: "#67a792",
});

export const ISO3D_WATER_SURFACES = Object.freeze({
  isometric: `calm uniform teal-blue open water (${ISO3D_WATER_HEX.isometric})`,
  studioghibli: `calm uniform aqua-teal open water (${ISO3D_WATER_HEX.studioghibli})`,
  cyberpunk: `calm steel-teal open water (${ISO3D_WATER_HEX.cyberpunk})`,
  sinosphere: `clear jade-teal open water (${ISO3D_WATER_HEX.sinosphere})`,
  rainforest: `calm uniform turquoise-jade open water (${ISO3D_WATER_HEX.rainforest})`,
});

/**
 * Route a 3D (2.5D axonometric) cell to its prompt class from measured class
 * fractions. Mirrors the preflight ordering: forest keeps the forest wording
 * while its verified water stays below FOREST_DEMOTE_MIN_WATER; heavy water
 * is WATER_ONLY; any coastal water is WATER_STYLE; dry land is LAND.
 */
export function routeIso3dClass({ waterFrac = 0, forestFrac = 0, builtFrac = 0 } = {}) {
  const water = Math.max(0, Number(waterFrac) || 0);
  const forest = Math.max(0, Number(forestFrac) || 0);
  const built = Math.max(0, Number(builtFrac) || 0);
  if (
    forest >= FOREST_MIN_COVER &&
    built <= FOREST_MAX_SOURCE_BUILT &&
    water < FOREST_DEMOTE_MIN_WATER
  ) {
    return "FOREST";
  }
  if (water >= WATER_FRACTION_HEAVY_WATER) return "WATER_ONLY";
  if (water >= COASTAL_PROMPT_MIN_WATER) return "WATER_STYLE";
  return "LAND";
}

function pctLabel(waterFrac, waterPctLabel) {
  if (waterPctLabel) return String(waterPctLabel);
  const pct = Math.round(Math.max(0, Number(waterFrac) || 0) * 100);
  return pct + "%";
}

/**
 * Audit a Stage 1 3D (2.5D axonometric) prompt.
 *  - runs the shared preflight audit (F2 full-bleed, W5 water nouns on
 *    LAND/FOREST, W6 land nouns on WATER_ONLY, W7 verified-water clause);
 *  - S3-flat-2d-wording: no flat 2D / nadir wording may appear;
 *  - S3-missing-3d-extrusion: a built LAND/WATER_STYLE prompt carries EXTRUSION_CLAUSE;
 *  - S3-built-noun-without-footprint: no built noun when hasBuilt is false;
 *  - S3-missing-preserve-clause: the canonical preserve-only sentence is present;
 *  - S3-water-class-without-water: a water class always has water.
 */
export function auditIso3dPrompt({
  prompt,
  promptClass,
  hasBuilt = false,
  builtFrac = 0,
  hasWater = true,
  bridgesOverWaterVerified = false,
} = {}) {
  const raw = String(prompt || "");
  // The LAND dry-negation clause names water only to forbid it; strip the exact
  // clause before the shared W5 noun scan.
  const baseScan = promptClass === "LAND" ? raw.replace(DRY_LAND_CLAUSE, " ").replace(DRY_LAND_MASK_CLAUSE, " ") : raw;
  const base = auditPrompt({ promptClass, prompt: baseScan, bridgesOverWaterVerified });
  const failures = [...base.failures];
  const warnings = [...base.warnings];

  if (!ISO3D_CLASSES.includes(promptClass)) failures.push("S3-unknown-class");

  const flat = raw.match(FLAT2D_WORDS);
  if (flat) failures.push(`S3-flat-2d-wording:${flat[1]}`);

  if ((promptClass === "LAND" || promptClass === "WATER_STYLE") && hasBuilt) {
    if (!EXTRUSION_REQUIRED.test(raw)) failures.push("S3-missing-3d-extrusion");
  }
  if (!hasBuilt) {
    const m = raw.match(BUILT_OBJECT_WORDS);
    if (m) failures.push(`S3-built-noun-without-footprint:${m[1]}`);
  }
  if (!raw.includes(PRESERVE_ONLY_CLAUSE)) failures.push("S3-missing-preserve-clause");
  const sparseBuilt = hasBuilt && (promptClass === "LAND" || promptClass === "WATER_STYLE") && builtFrac >= ISO3D_BUILT_MIN_FRAC && builtFrac < SPARSE_BUILT_MAX_FRAC;
  if (sparseBuilt) {
    if (!SPARSE_LOCK_REQUIRED.test(raw)) failures.push("S3-sparse-missing-footprint-lock");
    if (!SPARSE_SCOPE_REQUIRED.test(raw)) failures.push("S3-sparse-missing-style-scope");
    const conflict = raw.match(SPARSE_FORBIDDEN_RE);
    if (conflict) failures.push(`S3-sparse-style-conflict:${conflict[1]}`);
  }
  if ((promptClass === "WATER_STYLE" || promptClass === "WATER_ONLY") && !hasWater) {
    failures.push("S3-water-class-without-water");
  }
  return { ok: failures.length === 0, failures: [...new Set(failures)], warnings };
}

/**
 * Build the 3D (2.5D axonometric) Stage 1 prompt for one tile.
 * Returns { style, promptClass, hasBuilt, hasWater, prompt, audit, ok }.
 * With strict=false the caller receives a failing audit instead of a throw;
 * strict (default) throws before any paid call can use an unaudited prompt.
 */
export function buildIso3dPrompt({
  style,
  promptClass = null,
  waterFrac = 0,
  forestFrac = 0,
  builtFrac = 0,
  waterPctLabel = "",
  bridgesLabel = "no",
  hasVerifiedWater = null,
  spatialAnchor = "",
  retryLock = false,
  proxyGeometry = false,
  proxyMaskInput = false,
  strict = true,
} = {}) {
  if (!ISO3D_STYLES.includes(style)) throw new Error(`Unknown iso3d style: ${style}`);
  const cls = promptClass || routeIso3dClass({ waterFrac, forestFrac, builtFrac });
  if (!ISO3D_CLASSES.includes(cls)) throw new Error(`Unknown prompt class: ${cls}`);

  const water = Math.max(0, Number(waterFrac) || 0);
  const built = Math.max(0, Number(builtFrac) || 0);
  const hasWater = hasVerifiedWater !== null ? !!hasVerifiedWater : water >= COASTAL_PROMPT_MIN_WATER;
  const hasBuilt = built >= ISO3D_BUILT_MIN_FRAC && (cls === "LAND" || cls === "WATER_STYLE");
  const sparseBuilt = hasBuilt && built < SPARSE_BUILT_MAX_FRAC;
  const tokens = proxyGeometry && proxyMaskInput
    ? `input_image_1 is the aligned building footprint mask (white polygons = building footprints, black = open ground): use it only to lock footprint positions and roof count, and take the palette and linework style from this prompt (${(sparseBuilt ? ISO3D_SPARSE_STYLE_TOKENS : GLOBAL_STYLE_TOKENS)[style]}).`
    : `Match the palette and linework swatch card in input_image_1 (${(sparseBuilt ? ISO3D_SPARSE_STYLE_TOKENS : GLOBAL_STYLE_TOKENS)[style]}).`;
  const proxyClause = proxyGeometry ? proxyRoofClause(style, { maskInput: proxyMaskInput }) : "";
  const dryLandClause = proxyGeometry && proxyMaskInput ? DRY_LAND_MASK_CLAUSE : DRY_LAND_CLAUSE;
  const anchor = spatialAnchor ? ` ${String(spatialAnchor).trim()}` : "";
  const pct = pctLabel(water, waterPctLabel);
  const bridgesOverWaterVerified = bridgesLabel === "yes";
  const bridgeRule = bridgesOverWaterVerified
    ? " Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
    : "";

  const prefix = hasBuilt ? (sparseBuilt ? AXONOMETRIC_25D_SPARSE_PREFIX : AXONOMETRIC_25D_PREFIX) : AXONOMETRIC_25D_GROUND_PREFIX;
  const suffix = hasBuilt ? (sparseBuilt ? AXONOMETRIC_25D_SPARSE_SUFFIX : AXONOMETRIC_25D_SUFFIX) : AXONOMETRIC_25D_GROUND_SUFFIX;
  const surface = hasBuilt ? (sparseBuilt ? ISO3D_SPARSE_SURFACES[style] : ISO3D_SURFACES[style].built) : ISO3D_SURFACES[style].empty;
  const footprintLock = sparseBuilt ? sparseFootprintLock(built, cls === "WATER_STYLE" ? "open ground, fields, vegetation and water" : "open ground, fields and vegetation") : "";
  const styleScope = sparseBuilt ? SPARSE_STYLE_SCOPE_CLAUSE : "";
  const retryClause = sparseBuilt && retryLock ? sparseRetryLockClause(built) : "";
  const waterSurface = ISO3D_WATER_SURFACES[style];
  const builtPct = Math.max(0, Math.min(100, Math.round(built * 100)));
  // Coastal prompts keep an explicit share for water in both coverage sentences
  // so "the rest" never tells the model to turn a small bay into dry land.
  const restLand = cls === "WATER_STYLE"
    ? "open ground, water, roads, parks and vegetation"
    : "open ground, roads, parks and vegetation";
  const builtClause = hasBuilt
    ? ` ${EXTRUSION_CLAUSE} Built structures cover about ${builtPct}% of input_image_0; leave the remaining ${100 - builtPct}% as ${restLand} with no added structures.`
    : " Leave every parcel without existing structures as plain open ground.";
  // Sparse built tile: the model still filled open ground with new city blocks
  // on the 50-call v2 batch (19234_13526 desert, 7353_14597 scrub, 9657_12334
  // field) in the more illustrative styles, so the share is stated again.
  const sparseClause = hasBuilt && built < SPARSE_BUILT_MAX_FRAC
    ? ` IMPORTANT: built structures occupy only about ${builtPct}% of input_image_0 and the rest is ${cls === "WATER_STYLE" ? "open ground or water" : "open ground"}. Do NOT add or invent buildings, blocks, houses, towers or streets outside those existing footprints; keep at least ${100 - builtPct}% of the frame as ${cls === "WATER_STYLE" ? "open ground, fields, desert, scrub, vegetation or water" : "open ground, fields, desert, scrub and vegetation"} exactly where input_image_0 shows them.`
    : "";

  const denseClause = hasBuilt && built >= DENSE_BUILT_MIN_FRAC
    ? " " + denseBuiltClause(builtPct)
    : "";
  // Life details only where an existing urban fabric can host them: on sparse
  // built tiles (built < SPARSE_BUILT_MAX_FRAC) the cars/pedestrians wording
  // made FLUX invent a whole street grid and town on empty ground (z15/19187_13540
  // and z15/7325_14549 failed built-growth/halo on every seed, while the same
  // tiles passed without the clause). WATER_ONLY keeps its boats sentence.
  const lifeAllowed = !proxyGeometry && (cls === "WATER_ONLY" || (cls !== "FOREST" && hasBuilt && built >= SPARSE_BUILT_MAX_FRAC));
  const lifeClause = lifeAllowed ? tileLifeClause(cls, hasBuilt) : "";
  const greenCover = Math.max(0, Number(forestFrac) || 0);
  const parkTrees = greenCover >= PARK_TREE_MIN_COVER
    ? " " + (sparseBuilt ? SPARSE_TREE_CANOPY_CLAUSE : PARK_TREE_CLAUSE) + (cls === "WATER_STYLE"
        ? (sparseBuilt
          ? " Keep the foliage on the land parcels shown in input_image_0, not as a fringe along the water's edge."
          : " Keep the canopies on the green land parcels, not as a fringe along the water's edge.")
        : "")
    : "";
  // Sparse tiles lock the open-ground surface per style so the foliage wording
  // never re-tints the empty lower ground.
  const groundLock = sparseBuilt ? " " + sparseGroundLockClause(style) : "";
  // Style-neutral count lock carried by every class and every style: pins the
  // number, footprint size and position of scene features to input_image_0 so
  // palette/linework styles cannot change the built / canopy massing.
  const countLock = countLockClause(cls);
  let prompt;
  if (cls === "LAND") {
    prompt = [
      prefix,
      footprintLock.trim(),
      tokens,
      `2.5D axonometric surface styling: ${surface}.`,
      styleScope.trim(),
      builtClause.trim(),
      sparseClause.trim(),
      retryClause.trim(),
      denseClause.trim(),
      parkTrees.trim(),
      groundLock.trim(),
      "The entire tile is dry solid ground.",
      PRESERVE_ONLY_CLAUSE,
      countLock,
      proxyClause.trim(),
      anchor.trim(),
      dryLandClause,
      suffix,
      FULL_BLEED_CLAUSE,
      lifeClause.trim(),
    ]
      .filter(Boolean)
      .join(" ");
  } else if (cls === "FOREST") {
    const waterClause = hasWater
      ? ` CRITICAL: ${pct} of input_image_0 is verified open water — keep it ONLY calm, empty, flat stylized water with NO structures on it.`
      : "";
    prompt = [
      AXONOMETRIC_25D_GROUND_PREFIX,
      tokens,
      `2.5D axonometric surface styling: ${surface}.`,
      "Render all green regions strictly as dense, unbroken, flat round top-down circular tree canopies with natural dirt clearings and rocky ridges; zero structures, zero side-view trunks, zero conifer spires.",
      waterClause.trim(),
      "Solid dry ground everywhere outside any marked blue area.",
      PRESERVE_ONLY_CLAUSE,
      countLock,
      anchor.trim(),
      "Use input_image_1 (palette and linework swatch card) ONLY for tree linework, foliage palette and canopy tones; it is a colour and ink swatch with no scene, so NEVER copy or invent layout or geometry from it.",
      AXONOMETRIC_25D_GROUND_SUFFIX,
      FULL_BLEED_CLAUSE,
    ]
      .filter(Boolean)
      .join(" ");
  } else if (cls === "WATER_ONLY") {
    const waterClause = hasWater
      ? ` CRITICAL: ${pct} of input_image_0 is verified open water — keep all blue water areas 100% calm, open, flat stylized water with ZERO structures inside. Keep water covering that same ${pct} share in the same location: never shrink, widen, or add water.`
      : "";
    prompt = [
      AXONOMETRIC_25D_WATER_PREFIX,
      tokens,
      `2.5D axonometric surface styling: ${waterSurface} filling the regions marked as water in input_image_0, with clean natural stylized shoreline edges matching input_image_0.`,
      waterClause.trim(),
      "Keep all open water calm and open, with no structures on it.",
      bridgeRule.trim(),
      PRESERVE_ONLY_CLAUSE,
      countLock,
      anchor.trim(),
      "Use input_image_1 (palette and linework swatch card) ONLY for water colour, ripple linework, and ink style; it is a colour and ink swatch with no scene, so NEVER copy or invent layout or geometry from it. Do not widen or decorate the shoreline: no beach, no sand, no rocks, no trees, no land strip along the water's edge.",
      AXONOMETRIC_25D_WATER_SUFFIX,
      FULL_BLEED_CLAUSE,
      lifeClause.trim(),
    ]
      .filter(Boolean)
      .join(" ");
  } else {
    // WATER_STYLE - coastal / mixed, water present, land and water both styled.
    prompt = [
      prefix,
      footprintLock.trim(),
      tokens,
      `2.5D axonometric surface styling: ${surface}, and ${waterSurface} where input_image_0 shows water.`,
      styleScope.trim(),
      builtClause.trim(),
      sparseClause.trim(),
      retryClause.trim(),
      denseClause.trim(),
      parkTrees.trim(),
      groundLock.trim(),
      `CRITICAL: ${pct} of input_image_0 is verified open water marked as blue rippled water — keep all blue water areas 100% calm, open, flat stylized water with ZERO structures inside. Keep water covering that same ${pct} share in the same location: never shrink, widen, or add water.`,
      bridgeRule.trim(),
      UNIFIED_WATER_RULE,
      "Keep all remaining land dry solid ground.",
      PRESERVE_ONLY_CLAUSE,
      countLock,
      proxyClause.trim(),
      anchor.trim(),
      proxyGeometry && proxyMaskInput
        ? "Use input_image_1 ONLY as the aligned building footprint mask for footprint positions and roof count; it carries no colour or style and must not be used as a palette, linework or scene source. Keep the water boundary exactly where input_image_0 shows it: do not widen, shrink, or reshape the water; no rocks or tree fringe along the water's edge."
        : "Use input_image_1 (palette and linework swatch card) ONLY for style, sand palette, linework and water palette; it is a colour and ink swatch with no scene, so NEVER copy or invent layout or geometry from it. Keep the water boundary exactly where input_image_0 shows it: do not widen, shrink, or reshape the water; no rocks or tree fringe along the water's edge.",
      suffix,
      FULL_BLEED_CLAUSE,
      lifeClause.trim(),
    ]
      .filter(Boolean)
      .join(" ");
  }

  const audit = auditIso3dPrompt({
    prompt,
    promptClass: cls,
    hasBuilt,
    builtFrac: built,
    hasWater,
    bridgesOverWaterVerified,
  });
  if (strict && !audit.ok) {
    throw new Error(`iso3d prompt audit failed for ${style}/${cls}: ${audit.failures.join(", ")}`);
  }
  return { style, promptClass: cls, hasBuilt, hasWater, prompt, audit, ok: audit.ok };
}

// Class-specific style-ref life clauses consumed by scripts/iso3d_gen_refs.mjs:
// land/coast refs get crisp cars on the gray roads plus tiny styled pedestrians,
// water refs get a few small boats, forest refs stay pure canopy (empty string).
export const REF_TRAFFIC_CLAUSE =
  "Populate the gray roads with small, crisp, sharp-edged cars aligned parallel to the lane markings with subtle contact shadows, styled to match the scene. Add tiny, cleanly rendered pedestrians walking along sidewalks, waterfront walkways, and park paths, dressed in clothing matching the scene's style. Keep all outlines, edges, and textures sharp and consistent in scale with the existing buildings.";

export const REF_WATER_BOATS_CLAUSE =
  "Place a few small, distinct boats and watercraft in the open water, spaced apart and aligned with the gentle channel direction and ripple lines, with soft ripples and contact shadows, styled to match the scene and kept well clear of land and bridges. Keep all outlines, edges, and textures sharp and consistent in scale with the existing buildings. Do not add any shoreline, land, pier, dock, beach, bridge, island, or horizon - keep every boat fully inside the open water away from the frame edges.";

export function refSceneDetailClause(kind) {
  if (kind === "land" || kind === "coast") return REF_TRAFFIC_CLAUSE;
  if (kind === "water") return REF_WATER_BOATS_CLAUSE;
  return "";
}

export {
  WATER_WORDS,
  LAND_OBJECT_WORDS,
  AXONOMETRIC_25D_PREFIX,
  AXONOMETRIC_25D_SUFFIX,
};
