// scripts/lib/flat2d_prompts.mjs
//
// Stage 1 of the 2D-first workflow: class-conditional FLAT top-down prompt
// builder for the five styles, plus the flat-2D audit.
//
// The 3D tiles are projections of the flat 2D tile, so styling happens on the
// flat tile first and the 3D render becomes a deterministic step afterwards.
// This builder therefore differs from buildCellPrompt (lib/prompts.mjs) in two
// ways:
//   1. every class is strictly nadir / flat top-down - no 2.5D extrusion wording
//      (extrusion belongs to the Stage 2 renderer, not to the model);
//   2. the noun set follows the measured classes in both directions -
//      LAND/FOREST never mention water, WATER_ONLY never mentions land objects,
//      and any class on a tile with no building footprint never mentions a
//      building, tower, roof, facade, or crane. A sparse tile gets an
//      open-ground prompt instead of "fill the urban footprint with houses".
//
// Reuses from prompts.mjs: NADIR_PREFIX, NADIR_SUFFIX, UNIFIED_WATER_RULE,
// GLOBAL_STYLE_TOKENS. Reuses from preflight.mjs: FULL_BLEED_CLAUSE, auditPrompt,
// WATER_WORDS, LAND_OBJECT_WORDS and the forest/coastal routing thresholds.

import {
  NADIR_PREFIX,
  NADIR_SUFFIX,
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
import {
  WATER_FRACTION_HEAVY_WATER,
  WATER_FRACTION_PURE_OPEN_SEA,
} from "./water_policy_gate.mjs";

export const FLAT2D_STYLES = Object.freeze([
  "studioghibli",
  "cyberpunk",
  "sinosphere",
  "isometric",
  "rainforest",
]);

export const FLAT2D_CLASSES = Object.freeze(["LAND", "FOREST", "WATER_STYLE", "WATER_ONLY"]);

// Building footprint share below which a tile is treated as having no buildings.
// Matches the verified-water "speck" idea: below ~2% of the tile there is no
// footprint the model could be asked to restyle.
export const FLAT2D_BUILT_MIN_FRAC = 0.02;

// Canonical preserve-only sentence. Deliberately noun-neutral: it states the
// constraint without naming any forbidden object, so it survives every class
// noun audit (W5/W6) and is required by auditFlat2dPrompt (S1).
export const PRESERVE_ONLY_CLAUSE =
  "Restyle ONLY the features already visible in input_image_0; do not add, invent, enlarge, or relocate any content.";

// Building / tower nouns that may not appear when the tile has no building
// footprint (S1-built-noun-without-footprint). Narrower than LAND_OBJECT_WORDS:
// roads and parks are legitimate on an empty parcel, buildings are not.
export const BUILT_OBJECT_WORDS =
  /\b(building|buildings|tower|towers|skyscraper|skyscrapers|megabuilding|megabuildings|megablock|megablocks|high-rise|high-rises|highrise|highrises|house|houses|rooftop|rooftops|roof|roofs|facade|facades|crane|cranes|city block|city blocks)\b/i;

// Wording that belongs to the Stage 2 renderer (2.5D extrusion / oblique) and
// must not leak into a Stage 1 flat prompt (S1-not-flat). NADIR_PREFIX itself
// carries the negation "zero 3D tilt, zero isometric projection", so it is
// stripped before scanning.
export const EXTRUSION_WORDS =
  /\b(2\.5D|3D|isometric|extrud\w*|axonometric|side facade|side facades|vanishing point|vertical gradient)\b/i;

// Flat top-down surfaces per style. `built` is used only when the tile has
// building footprints; `empty` never names a building, tower, roof, or facade.
export const FLAT2D_SURFACES = Object.freeze({
  isometric: {
    built: "sunlit flat top-down rooftops, clean street grids matching input_image_0, sandy-beige roads, green parks, and flat treetop canopies",
    empty: "sandy-beige open ground, clean street grids matching input_image_0, gray roads, green parks, and flat treetop canopies",
  },
  studioghibli: {
    built: "crisp sunlit flat top-down rooftops, clean street grids matching input_image_0, sandy-beige roads, lush green parks, and hand-painted flat treetops",
    empty: "sandy-beige open ground, calm sandy-beige roads, lush green parks, and hand-painted flat treetops",
  },
  cyberpunk: {
    built: "flat top-down rooftops, dark asphalt roads (#2f3844) matching input_image_0, cool slate-teal parks, and flat treetop clusters",
    empty: "dark slate-blue open ground, dark asphalt roads (#2f3844) matching input_image_0, cool slate-teal parks, and flat treetop clusters",
  },
  sinosphere: {
    built: "dark-slate and glazed flat top-down rooftops, warm stone streets, grey asphalt highways matching input_image_0, and flat round top-down circular green tree canopies",
    empty: "warm stone open ground, warm stone streets, grey asphalt highways matching input_image_0, and flat round top-down circular green tree canopies",
  },
  rainforest: {
    built: "warm timber and terracotta flat top-down rooftops, lush emerald vines, dense tropical canopy with coral-red blossoms, and warm stone paths matching input_image_0",
    empty: "warm stone paths and open ground matching input_image_0, and lush emerald tropical canopy with coral-red blossoms",
  },
});

export const FLAT2D_WATER_SURFACES = Object.freeze({
  isometric: "calm uniform teal-blue open water",
  studioghibli: "calm uniform mint-teal open water (#4db3a2)",
  cyberpunk: "calm deep steel-teal open water (#2b5769)",
  sinosphere: "clear jade-teal open water (#327e7c)",
  rainforest: "calm uniform turquoise-jade open water",
});

/**
 * Route a flat 2D cell to its prompt class from measured class fractions.
 * Mirrors the preflight ordering: forest keeps the forest wording while its
 * verified water stays below FOREST_DEMOTE_MIN_WATER; heavy water is
 * WATER_ONLY; any coastal water is WATER_STYLE; dry land is LAND.
 */
export function routeFlat2dClass({ waterFrac = 0, forestFrac = 0, builtFrac = 0 } = {}) {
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
 * Audit a Stage 1 flat prompt.
 *  - runs the shared preflight audit (F2 full-bleed, W5 water nouns on
 *    LAND/FOREST, W6 land nouns on WATER_ONLY, W7 verified-water clause);
 *  - S1-not-flat: no 2.5D/3D/extrusion wording outside NADIR_PREFIX;
 *  - S1-built-noun-without-footprint: no built noun when hasBuilt is false;
 *  - S1-missing-preserve-clause: the canonical preserve-only sentence is present;
 *  - S1-water-class-without-water: a water class always has water.
 */
export function auditFlat2dPrompt({
  prompt,
  promptClass,
  hasBuilt = false,
  hasWater = true,
  bridgesOverWaterVerified = false,
} = {}) {
  const raw = String(prompt || "");
  const base = auditPrompt({ promptClass, prompt, bridgesOverWaterVerified });
  const failures = [...base.failures];
  const warnings = [...base.warnings];

  if (!FLAT2D_CLASSES.includes(promptClass)) failures.push("S1-unknown-class");

  const flatScan = raw.replace(NADIR_PREFIX, " ");
  const extr = flatScan.match(EXTRUSION_WORDS);
  if (extr) failures.push(`S1-not-flat:${extr[1]}`);

  if (!hasBuilt) {
    const m = raw.match(BUILT_OBJECT_WORDS);
    if (m) failures.push(`S1-built-noun-without-footprint:${m[1]}`);
  }
  if (!raw.includes(PRESERVE_ONLY_CLAUSE)) failures.push("S1-missing-preserve-clause");
  if ((promptClass === "WATER_STYLE" || promptClass === "WATER_ONLY") && !hasWater) {
    failures.push("S1-water-class-without-water");
  }
  return { ok: failures.length === 0, failures: [...new Set(failures)], warnings };
}

/**
 * Build the flat 2D Stage 1 prompt for one tile.
 * Returns { style, promptClass, hasBuilt, hasWater, prompt, audit, ok }.
 * With strict=false the caller receives a failing audit instead of a throw;
 * strict (default) throws before any paid call can use an unaudited prompt.
 */
export function buildFlat2dPrompt({
  style,
  promptClass = null,
  waterFrac = 0,
  forestFrac = 0,
  builtFrac = 0,
  waterPctLabel = "",
  bridgesLabel = "no",
  hasVerifiedWater = null,
  spatialAnchor = "",
  strict = true,
} = {}) {
  if (!FLAT2D_STYLES.includes(style)) throw new Error(`Unknown flat2d style: ${style}`);
  const cls = promptClass || routeFlat2dClass({ waterFrac, forestFrac, builtFrac });
  if (!FLAT2D_CLASSES.includes(cls)) throw new Error(`Unknown prompt class: ${cls}`);

  const water = Math.max(0, Number(waterFrac) || 0);
  const built = Math.max(0, Number(builtFrac) || 0);
  const hasWater = hasVerifiedWater !== null ? !!hasVerifiedWater : water >= COASTAL_PROMPT_MIN_WATER;
  const hasBuilt = built >= FLAT2D_BUILT_MIN_FRAC && (cls === "LAND" || cls === "WATER_STYLE");
  const tokens = `Match input_image_1 (${GLOBAL_STYLE_TOKENS[style]}).`;
  const anchor = spatialAnchor ? ` ${String(spatialAnchor).trim()}` : "";
  const pct = pctLabel(water, waterPctLabel);
  const bridgesOverWaterVerified = bridgesLabel === "yes";
  const bridgeRule = bridgesOverWaterVerified
    ? " Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
    : "";

  const surface = hasBuilt ? FLAT2D_SURFACES[style].built : FLAT2D_SURFACES[style].empty;
  const waterSurface = FLAT2D_WATER_SURFACES[style];
  const builtClause = hasBuilt
    ? " Render ONLY the building footprints already visible in input_image_0 as flat top-down rooftops; leave every parcel without a building as plain open ground."
    : " Leave every parcel without existing structures as plain open ground.";
  const useRefOnly =
    "Use input_image_1 ONLY for art style and palette; NEVER copy its layout or geometry.";

  let prompt;
  if (cls === "LAND") {
    prompt = [
      NADIR_PREFIX,
      tokens,
      `Flat top-down 2D surface styling: ${surface}.`,
      builtClause.trim(),
      "The entire tile is dry solid ground.",
      PRESERVE_ONLY_CLAUSE,
      anchor.trim(),
      useRefOnly,
      NADIR_SUFFIX,
      FULL_BLEED_CLAUSE,
    ]
      .filter(Boolean)
      .join(" ");
  } else if (cls === "FOREST") {
    const waterClause = hasWater
      ? ` CRITICAL: ${pct} of input_image_0 is verified open water — keep it ONLY calm, empty, flat stylized water with NO structures on it.`
      : "";
    prompt = [
      NADIR_PREFIX,
      tokens,
      `Flat top-down 2D surface styling: ${surface}.`,
      "Render all green regions strictly as dense, unbroken, flat round top-down circular tree canopies with natural dirt clearings and rocky ridges; zero structures, zero side-view trunks, zero conifer spires.",
      waterClause.trim(),
      "Solid dry ground everywhere outside any marked blue area.",
      PRESERVE_ONLY_CLAUSE,
      anchor.trim(),
      "Use input_image_1 ONLY for tree linework and foliage palette; NEVER copy its layout or geometry.",
      NADIR_SUFFIX,
      FULL_BLEED_CLAUSE,
    ]
      .filter(Boolean)
      .join(" ");
  } else if (cls === "WATER_ONLY") {
    const waterClause = hasWater
      ? ` CRITICAL: ${pct} of input_image_0 is verified open water — keep all blue water areas 100% calm, empty, flat stylized water with ZERO structures inside.`
      : "";
    prompt = [
      NADIR_PREFIX,
      tokens,
      `Flat top-down 2D surface styling: ${waterSurface} filling the regions marked as water in input_image_0, with natural stylized shoreline edges.`,
      waterClause.trim(),
      "Keep all open water completely empty and calm.",
      bridgeRule.trim(),
      PRESERVE_ONLY_CLAUSE,
      anchor.trim(),
      "Use input_image_1 ONLY for palette and ink style; NEVER copy its layout or geometry.",
      NADIR_SUFFIX,
      FULL_BLEED_CLAUSE,
    ]
      .filter(Boolean)
      .join(" ");
  } else {
    // WATER_STYLE - coastal / mixed, water present, land and water both styled.
    prompt = [
      NADIR_PREFIX,
      tokens,
      `Flat top-down 2D surface styling: ${surface}, and ${waterSurface} where input_image_0 shows water.`,
      builtClause.trim(),
      `CRITICAL: ${pct} of input_image_0 is verified open water marked as blue rippled water — keep all blue water areas 100% calm, empty, flat stylized water with ZERO structures inside.`,
      bridgeRule.trim(),
      UNIFIED_WATER_RULE,
      "Keep all remaining land dry solid ground.",
      PRESERVE_ONLY_CLAUSE,
      anchor.trim(),
      "Use input_image_1 ONLY for style and palette; NEVER copy its layout or geometry.",
      NADIR_SUFFIX,
      FULL_BLEED_CLAUSE,
    ]
      .filter(Boolean)
      .join(" ");
  }

  const audit = auditFlat2dPrompt({
    prompt,
    promptClass: cls,
    hasBuilt,
    hasWater,
    bridgesOverWaterVerified,
  });
  if (strict && !audit.ok) {
    throw new Error(`flat2d prompt audit failed for ${style}/${cls}: ${audit.failures.join(", ")}`);
  }
  return { style, promptClass: cls, hasBuilt, hasWater, prompt, audit, ok: audit.ok };
}

export { WATER_WORDS, LAND_OBJECT_WORDS };
