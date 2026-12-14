// Prompt bodies for the Klein 4B render, moved out of fixwater_klein4b.mjs so
// preflight can audit the exact string that will be paid for.
//
// The four classes are deliberately disjoint noun sets (artwork/agents.md
// section 15 rules 4-6):
//   LAND       - urban, water-free (dark forest shadows read as fake ocean)
//   FOREST     - foliage only, no urban nouns, no water nouns
//   WATER_STYLE- coastal, mixed, water is allowed
//   WATER_ONLY - >= 70% verified water, zero building/tower/house/street words
//
// Every prompt ends with FULL_BLEED_CLAUSE. That clause is the F2 gate: a prompt
// without it is where the framed-picture and fog-border class shipped.

import { FULL_BLEED_CLAUSE, auditPrompt } from "./preflight.mjs";
import { THEMES } from "./themes.mjs";
import { classSafeThemeDetail } from "./hybrid_prompt.mjs";

export { FULL_BLEED_CLAUSE };

const NO_RED_LINE_CLAUSE =
  "CRITICAL: The bright red outline in input_image_0 is ONLY an invisible editing mask guide — NEVER include, draw, or leave ANY red line, red outline, red border, red curb, or red stroke in the final output image; completely erase all red pixels into seamless natural ground or foliage.";

export const WATER_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, green parks, and calm uniform teal-blue open water.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile) into the exact hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style of input_image_1: dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), mossy meadow-green and mint-teal rooftops, occasional terracotta roofs (#cc6b47), calm sandy-beige roads (#d6b68b), and calm uniform mint-teal water (#4db3a2).",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile) into the exact Cyberpunk Night City 3D pixel-art style of input_image_1 under even, glare-free overcast twilight: slate-blue and gunmetal megabuildings (#3b4c5e, #54687a), crisp dark outlines (#18212b), vibrant neon cyan (#00e5ff), hot magenta (#ff3385) and warm amber (#ffaa2b) signs and lit windows, dark asphalt roads (#2f3844), and calm deep steel-teal open water (#2b5769). NO sun glare, NO bloom.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile) into the exact East Asian Sinosphere 3D pixel-art style of input_image_1 in bright warm golden-hour sunlight: sweeping upturned dark-slate tiled eaves, lapis-teal and imperial-gold glazed pagoda roofs, sunlit cedar timber shopfronts, vermilion columns, warm amber and crimson lanterns, coastal pines, pink sakura trees, and clear jade-teal open water (#327e7c).",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile) into the exact overgrown rainforest solarpunk anime 3D pixel-art style of input_image_1: warm cedar and teak timber buildings, terracotta gabled roofs, lush cascading emerald vines, dense tropical canopy with coral-red blossoms, warm stone alleys, and calm uniform turquoise-jade open water.",
};

// Pure open-sea / >=70% water prompts: ZERO urban/building/tower/house/street-grid
// words so FLUX never invents an island on open harbour (section 15 rule 13).
export const WATER_ONLY_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact Isometric / SimCity cel-shaded pixel-art style of input_image_1: crisp dark ink outlines, calm uniform teal-blue open water, and stylized coastal land/shorelines matching ONLY the real land visible in input_image_0.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact hand-drawn Studio Ghibli cel-shaded pixel-art style of input_image_1: dark slate-teal outlines (#1e313d), calm uniform mint-teal water (#4db3a2), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact bright-twilight Cyberpunk cel-shaded style of input_image_1: crisp dark outlines (#18212b), calm deep steel-teal open water (#2b5769), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact golden-hour East Asian Sinosphere cel-shaded style of input_image_1: crisp dark outlines, clear jade-teal open water (#327e7c), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact tropical anime cel-shaded style of input_image_1: crisp dark outlines, calm uniform turquoise-jade open water, and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
};

// Pure inland urban/land prompts: ZERO water/ocean/sea/reservoir words so FLUX
// never paints teal patches onto dark mountain shadows (section 15 rule 6).
export const LAND_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark ink outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, lush green parks, and dense layered emerald forested hills.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile) into the exact hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style of input_image_1: dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), mossy meadow-green and mint-teal rooftops, terracotta roofs (#cc6b47), calm sandy-beige roads (#d6b68b), and lush green forested hills.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile) into the exact bright-twilight Cyberpunk 3D pixel-art style of input_image_1: slate-blue and gunmetal megabuildings (#3b4c5e, #54687a), crisp dark outlines (#18212b), subtle neon cyan (#00e5ff), magenta (#ff3385) and amber (#ffaa2b) signs and lit windows, dark asphalt roads (#2f3844), and cool slate-teal forested hills (#2a4c54, #34585c).",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile) into the exact East Asian Sinosphere 3D pixel-art style of input_image_1 in even bright daylight: upturned dark-slate tiled eaves, jade-teal and imperial-gold glazed roofs, sunlit cedar timber walls, light stone avenues, sculpted pines, pink sakura trees, and lush jade-green forested slopes.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile) into the exact overgrown rainforest solarpunk anime 3D pixel-art style of input_image_1: warm cedar timber buildings, terracotta gabled roofs, cascading emerald vines, dense tropical canopy with coral-red blossoms, and warm stone alleys.",
};

// Pure forest/mountain prompts: ZERO building words AND ZERO water words.
export const FOREST_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact cel-shaded isometric pixel-art foliage style of input_image_1: crisp dark ink outlines, dense layered dark-green and emerald tree canopies, contoured ridges, shaded wooded valleys, natural rock outcrops, and thin mountain trails.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact hand-drawn Studio Ghibli foliage style of input_image_1: crisp slate-teal outlines, lush sunlit meadow-green and deep-pine tree canopies, grassy clearings, wooded ridges, and winding mountain paths.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact bright-twilight cel-shaded foliage style of input_image_1: crisp dark outlines (#18212b), layered cool slate-teal and muted pine-teal tree canopies (#2a4c54, #34585c), contoured ridges, and wooded valleys.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact even-daylight East Asian cel-shaded foliage style of input_image_1: crisp dark outlines, layered lush jade-green and pine tree canopies, shaded green valleys, and occasional pink sakura trees.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact even-daylight tropical anime cel-shaded jungle canopy style of input_image_1: crisp dark outlines, dense layered sunlit emerald-green tree canopies with tiny coral-red blossoms, mossy ridges, and wooded valleys.",
};

export const PROMPTS_BY_CLASS = {
  LAND: LAND_STYLE_PROMPTS,
  FOREST: FOREST_STYLE_PROMPTS,
  WATER_STYLE: WATER_STYLE_PROMPTS,
  WATER_ONLY: WATER_ONLY_PROMPTS,
};

/**
 * Build the exact prompt that will be sent for this cell.
 * promptClass comes from preflight (lib/preflight.mjs promptClassFor), never
 * from the job file, so the routing and the wording cannot disagree.
 */
export function buildCellPrompt({ style, promptClass, mode, waterPctLabel, bridgesLabel = "no", hasVerifiedWater = false, hasMudflatWater = false, mudflatPctLabel = "" }) {
  const table = PROMPTS_BY_CLASS[promptClass];
  if (!table) throw new Error(`Unknown prompt class: ${promptClass}`);
  const styleBase = table[style];
  if (!styleBase) throw new Error(`No prompt for style=${style} class=${promptClass}`);
  const bridgeKeep = bridgesLabel === "yes"
    ? " Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
    : "";
  const mudflatNote = hasMudflatWater
    ? `, and render shallow brown-green mudflat bay areas (${mudflatPctLabel || "present"}) as calm flat stylized shallow water with a natural brown-green hue`
    : "";

  if (promptClass === "FOREST") {
    // A forest cell with verified water keeps the forest wording - it is what
    // keeps buildings off the tile - and gains the measured water clause, the
    // only water wording W5 allows in a FOREST prompt.
    const waterClause = hasVerifiedWater
      ? ` CRITICAL: ${waterPctLabel} of input_image_0 is verified open water, clearly marked as smooth blue-teal water inside the red outline in input_image_0 — replace everything inside the water red outline with ONLY calm, empty, flat stylized water${mudflatNote}, completely remove the red line, and put NO buildings, roads, piers or structures on it.${bridgeKeep}`
      : "";
    return `${styleBase} Follow input_image_0 strictly: every dark-green shadowed hillside and smooth bright-green area inside the red outline in input_image_0 is dense forested mountain terrain — fill everything inside the forest red outline with ONLY dense green trees and foliage, completely remove the red line cleanly into natural greenery, and NEVER draw buildings, courtyards, or roads inside the forest red outline or within 20m of it. Use input_image_1 ONLY for tree linework and green foliage palette.${waterClause} ${NO_RED_LINE_CLAUSE} ${FULL_BLEED_CLAUSE}`;
  }
  if (promptClass === "LAND") {
    return `${styleBase} Follow input_image_0 strictly for geography: keep every road, intersection, park, dense green forested mountain slope, and city block in the exact same position and orientation. Every dark-green shadowed hillside and smooth bright-green area inside the red outline in input_image_0 is dense forested woodland terrain — fill everything inside the forest red outline with ONLY dense green trees and foliage, completely remove the red line cleanly into natural trees or ground, and NEVER draw buildings, courtyards, or roads inside the forest red outline or within 20m of it. Use input_image_1 ONLY for art style, linework, and palette; NEVER copy its layout or landmarks. ${NO_RED_LINE_CLAUSE} ${FULL_BLEED_CLAUSE}`;
  }
  if (promptClass === "WATER_ONLY") {
    const bridgeRule =
      bridgesLabel === "yes"
        ? "Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
        : "Keep all open water completely empty and calm.";
    const mudflatSentence = hasMudflatWater
      ? ` Shallow brown-green mudflat and silt-laden bay areas (${mudflatPctLabel || "present"}) are calm shallow water tiles — render them as calm, flat, empty stylized shallow water with a natural brown-green hue, not dry land.`
      : "";
    return `${styleBase} CRITICAL: ${waterPctLabel} of input_image_0 is verified open water — all water areas are clearly marked as smooth blue-teal water inside the red outline in input_image_0; replace everything inside the red outline with ONLY calm, empty, flat stylized water, keep the area inside the red outline and 20m next to it completely clear of structures, and completely remove the red line cleanly into natural shoreline.${mudflatSentence} ${bridgeRule} Use input_image_1 ONLY for colour palette and ink style; NEVER copy its layout, its shapes or its geometry. ${NO_RED_LINE_CLAUSE} ${FULL_BLEED_CLAUSE}`;
  }
  // WATER_STYLE - coastal / mixed, water present but land dominates.
  // The verified-water clause is what stops the model from building a city on
  // the harbour: without it the wording invites structures over open water.
  // Rivers and canals are named too, and a verified bridge is the one structure
  // that may stay on the water - without that clause the bridges go too.
  const bridgeRule = bridgesLabel === "yes"
    ? " Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
    : "";
  const waterClause = ` CRITICAL: ${waterPctLabel} of input_image_0 is verified open water, clearly marked as smooth blue-teal water inside the red outline in input_image_0 — replace everything inside the water red outline with ONLY calm, empty, flat stylized water${mudflatNote}, and put ZERO buildings, courtyards, invented islands, roads, piers or structures anywhere inside the blue-teal water region or within 20m of its red outline.${bridgeRule}`;
  return `${styleBase}${waterClause} Follow input_image_0 strictly for geography: keep every coastline, road, intersection, park, and city block in the exact same position and orientation. Fill every smooth bright-green forest area inside its red outline with ONLY dense green trees and foliage, NEVER draw buildings inside any water or forest red outline or within 20m next to them, and completely remove the red line cleanly into natural shoreline, ground, or trees. Use input_image_1 ONLY for art style, linework, and palette; NEVER copy its layout or landmarks. ${NO_RED_LINE_CLAUSE} ${FULL_BLEED_CLAUSE}`;
}

// Retry prefixes. Only the failing constraint is restated, never softened
// (artwork/agents.md section 3, stage 3).
export function retryPrefix({ promptClass }) {
  if (promptClass === "FOREST") return "PURE FORESTED HILLS ONLY: Keep the entire frame lush green forested mountain slopes matching input_image_0.";
  if (promptClass === "WATER_ONLY") return "EMPTY OPEN HARBOUR WATER ONLY: Keep all dark sea areas 100% flat empty teal water matching input_image_0; draw land ONLY where input_image_0 shows real land.";
  if (promptClass === "WATER_STYLE") return "COASTLINE LOCK: Keep every shoreline exactly where input_image_0 shows it, with no invented land offshore.";
  return "STRICT GEOGRAPHY LOCK: Follow input_image_0 ONLY for all roads, city blocks, and green forested hills.";
}

/** The theme prompt for a cell, in the shape the hybrid builder expects. */
export function themePromptFor({ style, city, tileId }) {
  const theme = THEMES[style];
  if (!theme || typeof theme.prompt !== "function") return "";
  const tag = String(tileId || "").replace(/^z/, "").replace(/\//g, "-");
  return theme.prompt(String(city || "the city"), tag);
}

/**
 * The audited prompt for a cell: the class base plus the class-safe theme
 * detail. The audit runs on the FINAL string, so the wording that is paid for
 * is the wording that was judged. Every workflow builds its prompt here.
 */
export function buildAuditedCellPrompt({
  style,
  promptClass,
  mode,
  waterPctLabel,
  bridgesLabel = "no",
  themePrompt = "",
  bridgesOverWaterVerified = false,
  hasVerifiedWater = false,
  hasMudflatWater = false,
  mudflatPctLabel = "",
}) {
  const base = buildCellPrompt({ style, promptClass, mode, waterPctLabel, bridgesLabel, hasVerifiedWater, hasMudflatWater, mudflatPctLabel });
  const detail = themePrompt ? classSafeThemeDetail({ themePrompt, promptClass }) : "";
  const prompt = detail ? base + " Style detail: " + detail : base;
  const audit = auditPrompt({ promptClass, prompt, bridgesOverWaterVerified });
  return { prompt, base, detail, audit, ok: audit.ok === true };
}
