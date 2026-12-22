// Self-test for Stage 1 of the 3D (2.5D axonometric) Klein workflow:
// the class-conditional 2.5D prompt builder and the 3D gate.
// Pure: synthetic RGB buffers, no sharp pipeline, no PMTiles, no network,
// no paid call.
// Run: node scripts/iso3d_smoke.mjs
import {
  CF_AI_CONCURRENCY_DEFAULTS,
  parseRetryAfterMs,
  parseCfAiConcurrencyArgs,
  createCfAiConcurrencyController,
  runWithCfAiConcurrency,
} from "./lib/cf_ai_concurrency.mjs";
import {
  ISO3D_STYLES,
  ISO3D_CLASSES,
  ISO3D_BUILT_MIN_FRAC,
  SPARSE_BUILT_MAX_FRAC,
  DENSE_BUILT_MIN_FRAC,
  denseBuiltClause,
  PARK_TREE_MIN_COVER,
  PARK_TREE_CLAUSE,
  SPARSE_TREE_CANOPY_CLAUSE,
  STYLE_FRINGE_VEGETATION,
  styleFringeVegetationClause,
  SPARSE_GROUND_LOCKS,
  sparseGroundLockClause,
  PRESERVE_ONLY_CLAUSE,
  DRY_LAND_CLAUSE,
  proxyRoofClause,
  proxyDetailRetryClause,
  BUILT_OBJECT_WORDS,
  EXTRUSION_WORDS,
  FLAT2D_WORDS,
  EXTRUSION_CLAUSE,
  EXTRUSION_REQUIRED,
  ISO3D_PHOTO_BUILT_PREFIX,
  ISO3D_PHOTO_BUILT_SUFFIX,
  AXONOMETRIC_25D_GROUND_PREFIX,
  AXONOMETRIC_25D_WATER_PREFIX,
  ISO3D_SURFACES,
  ISO3D_WATER_SURFACES,
  ISO3D_WATER_HEX,
  routeIso3dClass,
  auditIso3dPrompt,
  buildIso3dPrompt,
  WATER_WORDS,
  LAND_OBJECT_WORDS,
  REF_TRAFFIC_CLAUSE,
  REF_WATER_BOATS_CLAUSE,
  refSceneDetailClause,
  tileLifeClause,
  TILE_CARS_CLAUSE,
  TILE_PEDESTRIANS_LAND_CLAUSE,
  TILE_PEDESTRIANS_WATER_CLAUSE,
  TILE_BOATS_CLAUSE,
  TILE_SHARP_TAIL_BUILT,
  TILE_SHARP_TAIL_GROUND,
  AXONOMETRIC_25D_SPARSE_PREFIX,
  AXONOMETRIC_25D_SPARSE_SUFFIX,
  SPARSE_STYLE_SCOPE_CLAUSE,
  SPARSE_LOCK_REQUIRED,
  SPARSE_SCOPE_REQUIRED,
  SPARSE_FORBIDDEN_RE,
  sparseFootprintLock,
  sparseRetryLockClause,
  describeSparseBuiltAnchor,
  ISO3D_SPARSE_SURFACES,
  ISO3D_SPARSE_STYLE_TOKENS,
  COUNT_LOCK_CLAUSES,
  countLockClause,
  ISO3D_PHOTO_STYLE_TOKENS,
  ISO3D_PROXY_STYLE_TOKENS,
  ISO3D_PROXY_SPARSE_STYLE_TOKENS,
  PHOTOREAL_AERIAL_CLAUSE,
  PHOTOREAL_LAND_MATERIAL_CLAUSE,
  PHOTOREAL_EMPTY_LAND_MATERIAL_CLAUSE,
  PHOTOREAL_FOREST_MATERIAL_CLAUSE,
  PHOTOREAL_WATER_MATERIAL_CLAUSE,
  photorealClause,
} from "./lib/iso3d_prompts.mjs";
import {
  CLASS_REF_SUFFIX,
  classRefSuffix,
  classRefCandidates,
  resolveClassRef,
} from "./lib/style_class_refs.mjs";
import {
  ISO3D_SWATCH_KINDS,
  ISO3D_SWATCH_VARIANTS,
  iso3dSwatchPalette,
  iso3dSwatchPaint,
  iso3dSwatchName,
  renderIso3dSwatchSvg,
  renderIso3dSwatch,
  chooseIso3dSwatch,
} from "./lib/iso3d_swatches.mjs";
import {
  ISO3D_PRE_GRAIN_DEFAULTS,
  preGrainHash2,
  applyIso3dPreGrainRgb,
} from "./lib/iso3d_pregrain.mjs";
import {
  ISO3D_DETERMINISTIC_DEFAULTS,
  DET_STYLE_PALETTES,
  isDeterministicEligible,
  classifySourceBuiltBlocks,
  detHash2,
  renderIso3dDeterministicRgb,
} from "./lib/iso3d_deterministic.mjs";
import {
  ISO3D_STYLE_TRANSFER_DEFAULTS,
  transferIso3dStyleRgb,
} from "./lib/iso3d_style_transfer.mjs";
import {
  ISO3D_PHOTO_DEFAULTS,
  ISO3D_PHOTO_GRADES,
  deriveIso3dPhotoFeatureMask,
  injectIso3dVegetationHintRgb,
  enhanceIso3dInputSurfaceRgb,
  gradeIso3dPhotoRgb,
  refineIso3dDetailRgb,
} from "./lib/iso3d_photo.mjs";
import {
  ISO3D_PROXY_DEFAULTS,
  PROXY_NEUTRAL_PALETTE,
  proxyPaletteForStyle,
  detectIso3dFootprints,
  routeIso3dProxy,
  planIso3dProxyPolygons,
  rasterizeIso3dProxyRgb,
  rasterizeIso3dProxyMask,
  verifyIso3dProxyRaster,
  composeIso3dProxyInputRgb,
  rgbToLab,
  labToRgb,
  computeIso3dEdgeOverlap,
  evaluateIso3dProxyPresence,
  evaluateIso3dRoofDetail,
  routeIso3dProxyDetail,
  applyIso3dProxyFallback,
  detectIso3dHeroStructures,
} from "./lib/iso3d_proxy.mjs";
import { pixelIsForest } from "./lib/post_render.mjs";
import {
  ISO3D_DECOMPOSE_DEFAULTS,
  ISO3D_TILE_ROUTE_DEFAULTS,
  ISO3D_TILE_ROUTES,
  classifyIso3dDensityClass,
  classifyIso3dTileRoute,
  thickenMask,
  thinMask,
  decomposeIso3dSourceRgb,
  resolveNonOverlappingFootprints,
} from "./lib/iso3d_decompose.mjs";
import {
  ISO3D_GEOMETRY_BASE_DEFAULTS,
  renderIso3dGeometryBaseRgb,
} from "./lib/iso3d_geometry_base.mjs";
import {
  ISO3D_INKED_PROXY_DEFAULTS,
  ISO3D_INKED_PROXY_MANDATORY,
  ISO3D_INKED_PROXY_CLASSES,
  classifyIso3dInkedBox,
  renderIso3dInkedProxySvg,
  iso3dInkedProxyName,
} from "./lib/iso3d_inked_proxy.mjs";
import {
  ISO3D_TILE_PROXY_DEFAULTS,
  analyzeIso3dBaseTileRgb,
  detectIso3dCompositeTile,
  assertIso3dSinglePanelTile,
  ISO3D_COMPOSITE_TILE_DEFAULTS,
  ISO3D_COMPOSITE_TILE_FAILURE_CODE,
} from "./lib/iso3d_tile_proxy.mjs";
import {
  ISO3D_SEMANTIC_DEFAULT_RGB,
  ISO3D_SEMANTIC_HUE_BANDS,
  ISO3D_SEMANTIC_QA_BANDS,
  ISO3D_SEMANTIC_STYLE_TINTS,
  iso3dSemanticPaint,
  iso3dSemanticRgb,
  assertIso3dProxyShapes,
  rgbToHsv,
} from "./lib/iso3d_semantic_color.mjs";
import { buildIso3dSemanticMap, ISO3D_SEMANTIC_CLASSES } from "./lib/iso3d_semantic_map.mjs";
import { synthesizeIso3dTexturePatches } from "./lib/iso3d_texture_patch.mjs";
import {
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS,
  buildIso3dContourCompositeRgb,
  extractIso3dProxyContourMask,
  extractIso3dQaMaskContours,
  dilateIso3dMask,
} from "./lib/iso3d_contour_composite.mjs";
import {
  ISO3D_PROXY_QA_FAILURE_CODES,
  ISO3D_PROXY_QA_LIMITS,
  evaluateSemanticMaskColor,
  evaluateBuiltBoxQa,
  evaluateBorderSeamQa,
  evaluateStyleProxyQa,
} from "./lib/iso3d_proxy_qa.mjs";
import {
  ISO3D_FANOUT_DENSE_HIGHRISE_CLAUSES,
  ISO3D_FANOUT_TIER_CLAUSES,
  ISO3D_FANOUT_TIER_LOCKS,
} from "./lib/iso3d_prompts.mjs";
import {
  ISO3D_TIER_NAMES,
  ISO3D_TIER_THRESHOLDS,
  ISO3D_TIER_POST_DEFAULTS,
  classifyIso3dTier,
  classifyIso3dTierFromAnalysis,
  detectIso3dConnectedStructures,
  evaluateIso3dPureTerrainGate,
} from "./lib/iso3d_tiers.mjs";
import {
  ISO3D_TIER_PROXY_DEFAULTS,
  buildIso3dSuburbanProxyRgb,
  buildIso3dMidriseProxyRgb,
  buildIso3dWaterfrontProxyRgb,
  buildIso3dPureTerrainRgb,
  buildIso3dForestProxyRgb,
  buildIso3dBarrenProxyRgb,
  buildIso3dLogisticsProxyRgb,
  buildIso3dCampusProxyRgb,
  buildIso3dHistoricRowProxyRgb,
  buildIso3dArchipelagoProxyRgb,
} from "./lib/iso3d_tier_proxy.mjs";
import {
  ISO3D_CANYON_PROXY_DEFAULTS,
  ISO3D_DENSE_STREET_LOCK_DEFAULTS,
  routeIso3dProxyMode,
  buildIso3dCanyonProxyRgb,
  lockIso3dDenseStructureRgb,
} from "./lib/iso3d_canyon_proxy.mjs";
import {
  ISO3D_COASTAL_REF_CROPS,
  coastalRefName,
  resolveCoastalRefRect,
  cropRgbRect,
  classifyIso3dBiomeTier,
  biomeRefName,
  ISO3D_BIOME_TIERS,
  ISO3D_BIOME_TIER_DEFAULTS,
  ISO3D_BIOME_REF_SUFFIX,
  ISO3D_BIOME_PATCH_CROPS,
  biomePatchRect,
} from "./lib/iso3d_sparse_refs.mjs";
import {
  ISO3D_VECTOR_OVERLAY_DEFAULTS,
  ISO3D_WATER_LOCK_RGB,
  ISO3D_WATER_LOCK_DEFAULTS,
  compositeIso3dVectorOverlayRgb,
  composeIso3dContourOverlayRgb,
  ISO3D_CONTOUR_OVERLAY_DEFAULTS,
  lockIso3dWaterRgb,
} from "./lib/iso3d_vector_composite.mjs";
import {
  ISO3D_FANOUT_QA_LIMITS,
  ISO3D_UNRENDERED_LIMITS,
  ISO3D_ISOLATION_LIMITS,
  ISO3D_ALIGNMENT_LIMITS,
  ISO3D_HALLUCINATION_LIMITS,
  evaluateIso3dStructureHallucinationQa,
  formatIso3dFanoutQaFailures,
  labHistogramFromRgb,
  labHistogramDistance,
  labStatsFromRgb,
  evaluateIso3dFanoutQa,
  evaluateIso3dIsolationQa,
  evaluateIso3dFootprintAlignmentQa,
  evaluateIso3dStyleDivergence,
  evaluateIso3dUnrenderedGate,
} from "./lib/iso3d_fanout_qa.mjs";
import {
  ISO3D_MASK_ISOLATION_DEFAULTS,
  applyIso3dMaskIsolationRgb,
} from "./lib/iso3d_mask_isolation.mjs";
import {
  ISO3D_COMPONENT_COMPOSITE_DEFAULTS,
  applyIso3dComponentCompositeRgb,
} from "./lib/iso3d_component_composite.mjs";
import {
  ISO3D_FANOUT_STYLE_TOKENS,
  ISO3D_FANOUT_SURFACE_DIRECTIVES,
  ISO3D_FANOUT_BIOME_DIRECTIVES,
  ISO3D_FANOUT_SCALE_LOCK_DIRECTIVE,
  ISO3D_FANOUT_EMPTY_SCALE_LOCK_DIRECTIVE,
  ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE,
  ISO3D_FANOUT_STYLE_TOKENS_LOCKED,
  ISO3D_FANOUT_NO_HALLUCINATION_DIRECTIVE,
  ISO3D_FANOUT_PROMPT_MAX_CHARS,
  ISO3D_GEOMETRY_PASS_PROMPT,
  ISO3D_GEOMETRY_PASS_PROMPT_MAX_CHARS,
  auditIso3dGeometryPassPrompt,
  buildIso3dGeometryPassPrompt,
  auditIso3dFanoutPrompt,
  buildIso3dFanoutPrompt,
} from "./lib/iso3d_prompts.mjs";
import {
  ISO3D_GATE_LIMITS,
  ISO3D_WATER_ENVELOPES,
  pixelIsIso3dWater,
  pixelIsStyleWater,
  dilateBlockMask,
  analyzeIso3dRgb,
  builtGrowthLimitFor,
  builtHaloLimitFor,
  evaluateIso3dGate,
  buildIso3dSourceMasks,
  ISO3D_CONSISTENCY_LIMITS,
  analyzeIso3dBlockSignature,
  evaluateIso3dConsistency,
  ISO3D_BENCHMARK_GATE_TARGETS,
  evaluateIso3dBenchmarkGates,
} from "./lib/iso3d_gate.mjs";
import { compositeIso3dWaterRgb } from "./lib/iso3d_water_composite.mjs";
import {
  ISO3D_INFILL_DEFAULTS,
  isInfillEligible,
  infillRoofPalette,
  infillWallPalette,
  infillGroundColor,
  stampInfillHousesRgb,
  stampInfillTreesRgb,
  isInfillTreeEligible,
  infillCanopyPalette,
  infillBlossomPalette,
} from "./lib/iso3d_infill.mjs";
import {
  ISO3D_LIGHT_TARGET_MEAN_L,
  ISO3D_LIGHT_TARGETS,
  ISO3D_LIGHT_MAX_DEVIATION,
  measureIso3dLightRgb,
  normalizeIso3dLightRgb,
  summarizeIso3dLightRange,
  srgbToOklab,
} from "./lib/iso3d_lightnorm.mjs";
import {
  ISO3D_PAIR_PANEL_SIZE,
  ISO3D_PAIR_LABEL_HEIGHT,
  ISO3D_PAIR_LEFT_LABEL,
  ISO3D_PAIR_RIGHT_LABEL,
  ISO3D_PAIR_LIGHT_RIGHT_LABEL,
  composeIso3dPairRgb,
  iso3dPairLabelTexts,
  pairLabelSvgString,
} from "./lib/iso3d_pairs.mjs";
import {
  LAND_STYLE_PROMPTS,
  WATER_STYLE_PROMPTS,
  NADIR_PREFIX,
} from "./lib/prompts.mjs";
import { WATER_COMPOSITE_MASK_DELTA } from "./lib/water_composite.mjs";
import {
  FULL_BLEED_CLAUSE,
  COASTAL_PROMPT_MIN_WATER,
  FOREST_MAX_SOURCE_BUILT,
  FOREST_DEMOTE_MIN_WATER,
  INLAND_MAX_GEN_WATER,
} from "./lib/preflight.mjs";
import { GATE_LIMITS } from "./lib/render_gates.mjs";
import {
  PURE_WATER_MAX_GEN_BUILT,
  WATER_FRACTION_HEAVY_WATER,
} from "./lib/water_policy_gate.mjs";

let pass = 0;
const fails = [];
function check(name, cond, detail = "") {
  if (cond) pass++;
  else fails.push(`${name}${detail ? ` (${detail})` : ""}`);
}

// ---------------------------------------------------------------------------
// Constants and contracts
// ---------------------------------------------------------------------------
check("five iso3d styles", ISO3D_STYLES.length === 5 && ["studioghibli", "cyberpunk", "sinosphere", "isometric", "rainforest"].every((s) => ISO3D_STYLES.includes(s)));
check("four iso3d classes", ISO3D_CLASSES.join(",") === "LAND,FOREST,WATER_STYLE,WATER_ONLY");
check("gate water agreement reuses composite delta", ISO3D_GATE_LIMITS.waterAgreementDelta === WATER_COMPOSITE_MASK_DELTA);
check("gate empty-land built cap reuses pure-water cap", ISO3D_GATE_LIMITS.maxBuiltOnEmptyLandFrac === PURE_WATER_MAX_GEN_BUILT);
check("gate forest built cap reuses GATE_LIMITS", ISO3D_GATE_LIMITS.forestMaxBuiltFrac === GATE_LIMITS.forestMaxGenBuilt);
check("prompt built min frac matches gate empty-source threshold", ISO3D_BUILT_MIN_FRAC === ISO3D_GATE_LIMITS.builtEmptyMaxSourceFrac);
check("gate inland water cap reuses 3D INLAND_MAX_GEN_WATER", ISO3D_GATE_LIMITS.maxHallucinatedWaterFrac === INLAND_MAX_GEN_WATER);
check("gate built mask tolerance covers the side-facade ring", ISO3D_GATE_LIMITS.builtMaskTolerance === 3);
check("gate built retention floor set", ISO3D_GATE_LIMITS.minBuiltRetentionFrac === 0.5);
check("preserve clause is noun-neutral", !WATER_WORDS.test(PRESERVE_ONLY_CLAUSE) && !BUILT_OBJECT_WORDS.test(PRESERVE_ONLY_CLAUSE) && !LAND_OBJECT_WORDS.test(PRESERVE_ONLY_CLAUSE));
check("per-style surface tables complete", ISO3D_STYLES.every((s) => ISO3D_SURFACES[s] && ISO3D_SURFACES[s].built && ISO3D_SURFACES[s].empty && ISO3D_WATER_SURFACES[s]));
check("per-style water hex present and embedded in surface", ISO3D_STYLES.every((s) => /^#[0-9a-f]{6}$/i.test(ISO3D_WATER_HEX[s]) && ISO3D_WATER_SURFACES[s].includes(ISO3D_WATER_HEX[s])));
check("dry land clause names water only in negation", WATER_WORDS.test(DRY_LAND_CLAUSE) && !BUILT_OBJECT_WORDS.test(DRY_LAND_CLAUSE) && !LAND_OBJECT_WORDS.test(DRY_LAND_CLAUSE));
check("class ref suffix map covers all four classes", CLASS_REF_SUFFIX.LAND === "land" && CLASS_REF_SUFFIX.WATER_STYLE === "coast" && CLASS_REF_SUFFIX.FOREST === "forest" && CLASS_REF_SUFFIX.WATER_ONLY === "water");
// Cyberpunk daylight material wording: bright readable albedo, accents only on roofs/trim/windows
const DARK_MODE_TRIGGERS = /\b(night|midnight|noir|moody|twilight|deep shadows|dark asphalt|dark slate|dark outlines)\b/i;
const cybLand = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.8, waterFrac: 0 });
check("cyberpunk daylight: bright overcast-daylight token, no dark-mode triggers", cybLand.ok === true && /bright overcast-daylight Cyberpunk aerial photograph/i.test(cybLand.prompt) && !DARK_MODE_TRIGGERS.test(cybLand.prompt), cybLand.audit.failures.join(","));
check("cyberpunk daylight: surface albedo separated from accent lighting", cybLand.prompt.includes("desaturated slate-gray roadways") && cybLand.prompt.includes("muted teal-green parkland") && cybLand.prompt.includes("medium cool-gray ground") && cybLand.prompt.includes("accents restricted to upper surfaces, trim and window strips") && cybLand.prompt.includes("accents restricted to rooftops, trim and window strips"), cybLand.prompt.slice(0, 200));
check("cyberpunk daylight: anchors luminance to input_image_0 and forbids darkening terrain/foliage", cybLand.prompt.includes("preserve the overall brightness and contrast of input_image_0") && cybLand.prompt.includes("do not darken the terrain or foliage") && cybLand.prompt.includes("zero crushed blacks"));
const cybCoast = buildIso3dPrompt({ style: "cyberpunk", promptClass: "WATER_STYLE", waterFrac: 0.2375, forestFrac: 0.2475, builtFrac: 0.4297 });
check("cyberpunk daylight: coastal infill prompt audits ok with bright wording", cybCoast.ok === true && cybCoast.prompt.includes("bright overcast-daylight Cyberpunk") && cybCoast.prompt.includes("calm steel-teal open water (#1c9aa6)"), cybCoast.audit.failures.join(","));
const cybWater = buildIso3dPrompt({ style: "cyberpunk", promptClass: "WATER_ONLY", waterFrac: 0.8 });
check("cyberpunk daylight: heavy-water prompt keeps bright token and audits ok", cybWater.ok === true && cybWater.prompt.includes("bright overcast-daylight Cyberpunk"), cybWater.audit.failures.join(","));
check("cyberpunk daylight: prompts demand cool-gray ground across the frame with no beige/tan terrain and no bottom-right infill override", cybLand.prompt.includes("medium cool-gray ground across the whole frame with no beige or tan terrain") && cybLand.prompt.includes("over medium cool-gray open ground matching the restyled upper districts (no beige or tan terrain)") && !cybCoast.prompt.includes("bottom-right quadrant"), cybCoast.audit.failures.join(","));

// ---------------------------------------------------------------------------
// Routing ladder
// ---------------------------------------------------------------------------
check("route: dry urban is LAND", routeIso3dClass({ waterFrac: 0, forestFrac: 0.1, builtFrac: 0.3 }) === "LAND");
check("route: below coastal floor is LAND", routeIso3dClass({ waterFrac: COASTAL_PROMPT_MIN_WATER * 0.5, forestFrac: 0, builtFrac: 0.05 }) === "LAND");
check("route: coastal water is WATER_STYLE", routeIso3dClass({ waterFrac: 0.05, forestFrac: 0, builtFrac: 0.05 }) === "WATER_STYLE");
check("route: heavy water is WATER_ONLY", routeIso3dClass({ waterFrac: WATER_FRACTION_HEAVY_WATER, forestFrac: 0, builtFrac: 0.05 }) === "WATER_ONLY");
check("route: pure sea is WATER_ONLY", routeIso3dClass({ waterFrac: 0.92, forestFrac: 0, builtFrac: 0 }) === "WATER_ONLY");
check("route: forest keeps forest wording under its water cap", routeIso3dClass({ waterFrac: 0.05, forestFrac: 0.7, builtFrac: 0.05 }) === "FOREST");
check("route: forest demoted at heavy water", routeIso3dClass({ waterFrac: FOREST_DEMOTE_MIN_WATER, forestFrac: 0.7, builtFrac: 0.05 }) === "WATER_STYLE");
check("route: forest rejected by built cover", routeIso3dClass({ waterFrac: 0, forestFrac: 0.7, builtFrac: 0.2 }) === "LAND");

// ---------------------------------------------------------------------------
// Prompt builder: every style x every class
// ---------------------------------------------------------------------------
const waterClauseRe = /CRITICAL: .*?on it\./g;
for (const style of ISO3D_STYLES) {
  // LAND with building footprints
  let res = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.5, waterFrac: 0 });
  check(`LAND built ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`LAND built ${style}: hasBuilt`, res.hasBuilt === true);
  check(`LAND built ${style}: no water nouns`, !WATER_WORDS.test(res.prompt.replace(DRY_LAND_CLAUSE, " ")));
  check(`LAND built ${style}: carries dry negation clause`, res.prompt.includes(DRY_LAND_CLAUSE));
  check(`LAND built ${style}: built surface used`, res.prompt.includes(ISO3D_SURFACES[style].built));
  check(`LAND built ${style}: 3D extrusion wording, no flat 2D wording`, EXTRUSION_WORDS.test(res.prompt) && EXTRUSION_REQUIRED.test(res.prompt) && res.prompt.includes(ISO3D_PHOTO_BUILT_PREFIX) && res.prompt.includes(ISO3D_PHOTO_BUILT_SUFFIX) && !/2\.5D axonometric city illustration/i.test(res.prompt) && !FLAT2D_WORDS.test(res.prompt));
  check(`LAND built ${style}: density anchor and swatch wording`, res.prompt.includes("Built structures cover about 50% of input_image_0") && res.prompt.includes("leave the remaining 50% as open ground") && res.prompt.includes("palette and surface swatch card"));

  // LAND on sparse tile (no footprint) - open-ground wording, no built nouns
  res = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.005, waterFrac: 0 });
  check(`LAND empty ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`LAND empty ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`LAND empty ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt), (res.prompt.match(BUILT_OBJECT_WORDS) || [""])[0]);
  check(`LAND empty ${style}: no water nouns`, !WATER_WORDS.test(res.prompt.replace(DRY_LAND_CLAUSE, " ")));
  check(`LAND empty ${style}: empty surface used`, res.prompt.includes(ISO3D_SURFACES[style].empty));
  check(`LAND empty ${style}: ground prefix, no extrusion clause`, res.prompt.includes(AXONOMETRIC_25D_GROUND_PREFIX) && !EXTRUSION_REQUIRED.test(res.prompt) && !FLAT2D_WORDS.test(res.prompt));

  // FOREST dry
  res = buildIso3dPrompt({ style, promptClass: "FOREST", forestFrac: 0.7, waterFrac: 0 });
  check(`FOREST dry ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`FOREST dry ${style}: hasWater false`, res.hasWater === false);
  check(`FOREST dry ${style}: no water nouns`, !WATER_WORDS.test(res.prompt));
  check(`FOREST dry ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt));

  // FOREST with verified water clause
  res = buildIso3dPrompt({ style, promptClass: "FOREST", forestFrac: 0.7, waterFrac: 0.12, waterPctLabel: "12%" });
  check(`FOREST water ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`FOREST water ${style}: hasWater true`, res.hasWater === true);
  check(`FOREST water ${style}: water clause measured`, res.prompt.includes("CRITICAL: 12% of input_image_0 is verified open water") && res.prompt.includes("with NO structures on it."));
  check(`FOREST water ${style}: water nouns confined to clause`, !WATER_WORDS.test(res.prompt.replace(waterClauseRe, " ")));

  // WATER_STYLE with buildings
  res = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", builtFrac: 0.5, waterFrac: 0.15 });
  check(`WATER_STYLE built ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_STYLE built ${style}: hasBuilt`, res.hasBuilt === true && res.hasWater === true);
  check(`WATER_STYLE built ${style}: verified-water clause`, res.prompt.includes("verified open water"));
  check(`WATER_STYLE built ${style}: style water surface`, res.prompt.includes(ISO3D_WATER_SURFACES[style]));
  check(`WATER_STYLE built ${style}: water share hold clause and swatch wording`, res.prompt.includes("Keep water covering that same 15% share in the same location") && res.prompt.includes("Built structures cover about 50% of input_image_0") && res.prompt.includes("palette and surface swatch card"));
  check(`WATER_STYLE built ${style}: 3D extrusion wording, no flat 2D wording`, EXTRUSION_WORDS.test(res.prompt) && EXTRUSION_REQUIRED.test(res.prompt) && !FLAT2D_WORDS.test(res.prompt));

  // WATER_STYLE on sparse tile
  res = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", builtFrac: 0, waterFrac: 0.15 });
  check(`WATER_STYLE empty ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_STYLE empty ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`WATER_STYLE empty ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt), (res.prompt.match(BUILT_OBJECT_WORDS) || [""])[0]);
  check(`WATER_STYLE empty ${style}: ground prefix, no extrusion clause`, res.prompt.includes(AXONOMETRIC_25D_GROUND_PREFIX) && !EXTRUSION_REQUIRED.test(res.prompt) && !FLAT2D_WORDS.test(res.prompt));

  // WATER_ONLY
  res = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8 });
  check(`WATER_ONLY ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_ONLY ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`WATER_ONLY ${style}: no land nouns`, !LAND_OBJECT_WORDS.test(res.prompt), (res.prompt.match(LAND_OBJECT_WORDS) || [""])[0]);
  check(`WATER_ONLY ${style}: style water surface`, res.prompt.includes(ISO3D_WATER_SURFACES[style]));
  check(`WATER_ONLY ${style}: verified-water clause`, res.prompt.includes("verified open water"));
  check(`WATER_ONLY ${style}: water share hold clause and swatch wording`, res.prompt.includes("Keep water covering that same 80% share in the same location") && res.prompt.includes("palette and surface swatch card"));
  check(`WATER_ONLY ${style}: carries full-bleed clause`, res.prompt.includes(FULL_BLEED_CLAUSE));

  // WATER_ONLY with verified bridge clause (only exempted when verified)
  res = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, bridgesLabel: "yes" });
  check(`WATER_ONLY bridges ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_ONLY bridges ${style}: bridge warning recorded`, res.audit.warnings.includes("W6-bridge-clause-permitted-verified"));
  check(`WATER_ONLY bridges ${style}: bridge clause present`, res.prompt.includes("Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."));
}

// Routing through the builder (no explicit promptClass)
// input_image_1 is always described as a palette/linework swatch card, never a scene reference
for (const style of ISO3D_STYLES) {
  for (const cls of ISO3D_CLASSES) {
    const b = buildIso3dPrompt({
      style,
      promptClass: cls,
      builtFrac: cls === "LAND" || cls === "WATER_STYLE" ? 0.2 : 0,
      waterFrac: cls === "WATER_ONLY" ? 0.8 : cls === "FOREST" ? 0 : 0.15,
      forestFrac: 0.7,
      strict: false,
    });
    const sceneRef = /coastal beach-and-water reference|pure forest-canopy reference|pure calm open-water reference/.test(b.prompt);
    check(`swatch wording ${style}/${cls}`, b.ok === true && b.prompt.includes("palette and surface swatch card") && !sceneRef, b.audit.failures.join(","));
  }
}
// sparse built tiles restate the footprint limit; dense tiles keep the compact prompt
check("sparse built threshold is 0.30", SPARSE_BUILT_MAX_FRAC === 0.3);
{
  const sp = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.125, waterFrac: 0 });
  check("sparse LAND tile carries sparse-ground clause", sp.ok === true && sp.prompt.includes("built structures occupy only about 13% of input_image_0") && sp.prompt.includes("Do NOT add or invent buildings"), sp.audit.failures.join(","));
  const dn = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.7, waterFrac: 0 });
  check("dense LAND tile carries no sparse-ground clause", dn.ok === true && !dn.prompt.includes("Do NOT add or invent buildings"));
  const spw = buildIso3dPrompt({ style: "studioghibli", promptClass: "WATER_STYLE", builtFrac: 0.18, waterFrac: 0.55 });
  check("sparse WATER_STYLE tile carries sparse-ground clause and aqua water", spw.ok === true && spw.prompt.includes("built structures occupy only about 18% of input_image_0") && spw.prompt.includes("aqua-teal open water (#5fc4b0)"), spw.audit.failures.join(","));
}
check("builder routes dry forest cell to FOREST", buildIso3dPrompt({ style: "sinosphere", waterFrac: 0, forestFrac: 0.7, builtFrac: 0.02 }).promptClass === "FOREST");
check("builder routes heavy water cell to WATER_ONLY", buildIso3dPrompt({ style: "isometric", waterFrac: 0.75, forestFrac: 0, builtFrac: 0.05 }).promptClass === "WATER_ONLY");
check("builder routes coastal cell to WATER_STYLE", buildIso3dPrompt({ style: "cyberpunk", waterFrac: 0.05, forestFrac: 0.1, builtFrac: 0.05 }).promptClass === "WATER_STYLE");
let routed = buildIso3dPrompt({ style: "rainforest", waterFrac: 0, forestFrac: 0.1, builtFrac: 0.3 });
check("builder routes urban dry cell to LAND with built wording", routed.promptClass === "LAND" && routed.hasBuilt === true);

// Park tree canopy clause: every style draws trees on green parkland (LAND + WATER_STYLE)
for (const style of ISO3D_STYLES) {
  const landGreen = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.25, builtFrac: 0.43 });
  check(`park trees LAND ${style}: audited ok`, landGreen.ok === true, landGreen.audit.failures.join(","));
  check(`park trees LAND ${style}: carries the canopy clause`, landGreen.prompt.includes(PARK_TREE_CLAUSE), "missing PARK_TREE_CLAUSE");
  const coastGreen = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2375, forestFrac: 0.2475, builtFrac: 0.4297 });
  check(`park trees WATER_STYLE ${style}: audited ok`, coastGreen.ok === true, coastGreen.audit.failures.join(","));
  check(`park trees WATER_STYLE ${style}: carries the canopy clause`, coastGreen.prompt.includes(PARK_TREE_CLAUSE) && coastGreen.prompt.includes("green land parcels"), "missing canopy clause");
  const bare = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.43 });
  check(`park trees LAND ${style}: omitted without green cover`, !bare.prompt.includes(PARK_TREE_CLAUSE));
  const forestPrompt = buildIso3dPrompt({ style, promptClass: "FOREST", waterFrac: 0, forestFrac: 0.7, builtFrac: 0 });
  check(`park trees FOREST ${style}: keeps forest canopy wording`, forestPrompt.ok === true && forestPrompt.prompt.includes("dense, unbroken top-down aerial broadleaf tree canopies"));
}
check("park trees: min cover threshold is 0.05", PARK_TREE_MIN_COVER === 0.05);
check("park trees: clause avoids forbidden pine/sakura/cherry triggers", !/\b(pine|pines|sakura|cherry)\b/i.test(PARK_TREE_CLAUSE));
check("park trees: clause requires organic top-down aerial broadleaf canopies", /organic clusters of top-down aerial broadleaf tree canopies/i.test(PARK_TREE_CLAUSE) && /visible branching gaps/i.test(PARK_TREE_CLAUSE) && /varied canopy heights/i.test(PARK_TREE_CLAUSE) && /zero side-view tree trunks/i.test(PARK_TREE_CLAUSE));

// Sparse botanical tree canopy + per-style ground lock
for (const style of ISO3D_STYLES) {
  const sp = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.064, builtFrac: 0.031 });
  check(`sparse trees LAND ${style}: audited ok with botanical canopy clause`, sp.ok === true && sp.prompt.includes(SPARSE_TREE_CANOPY_CLAUSE) && !sp.prompt.includes(PARK_TREE_CLAUSE), sp.audit.failures.join(","));
  check(`sparse trees LAND ${style}: ground lock carries the style ground description`, sp.prompt.includes(sparseGroundLockClause(style)) && sp.prompt.includes(`exactly as ${SPARSE_GROUND_LOCKS[style]}`), sp.prompt.slice(0, 200));
  const spw = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2, forestFrac: 0.1, builtFrac: 0.05 });
  check(`sparse trees WATER_STYLE ${style}: audited ok with botanical clause, ground lock and green-parcel guard`, spw.ok === true && spw.prompt.includes(SPARSE_TREE_CANOPY_CLAUSE) && spw.prompt.includes(sparseGroundLockClause(style)) && spw.prompt.includes("Keep the foliage on the land parcels"), spw.audit.failures.join(","));
  const mid = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.064, builtFrac: 0.6 });
  check(`sparse trees ${style}: non-sparse prompt keeps park clause and no ground lock`, mid.ok === true && mid.prompt.includes(PARK_TREE_CLAUSE) && !mid.prompt.includes("GROUND LOCK:") && !mid.prompt.includes(SPARSE_TREE_CANOPY_CLAUSE), mid.audit.failures.join(","));
  const bareSparse = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.031 });
  check(`sparse trees ${style}: canopy clause omitted without green cover, ground lock stays`, bareSparse.ok === true && !bareSparse.prompt.includes(SPARSE_TREE_CANOPY_CLAUSE) && bareSparse.prompt.includes(sparseGroundLockClause(style)), bareSparse.audit.failures.join(","));
}
check("sparse trees: clause names feathery leaf clusters, branching gaps, dappled shadows and soil/moss transitions", /organic, feathery leaf clusters/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /visible branching gaps/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /varying canopy heights/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /uneven rounded crowns/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /soft dappled cast shadows/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /leaf litter/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /wild grass tufts/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /natural soil and moss transition edges/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /matte foliage/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /neutral overcast daylight/i.test(SPARSE_TREE_CANOPY_CLAUSE));
check("sparse trees: clause carries inline avoidance terms", /no pixel grid/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no sharp straight borders/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no pixel art/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no blocky edges/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no square hedges/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no flat vector circles/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no glossy plastic leaves/i.test(SPARSE_TREE_CANOPY_CLAUSE) && /no synthetic turf/i.test(SPARSE_TREE_CANOPY_CLAUSE));
check("sparse trees: clause avoids forbidden pine/sakura/cherry triggers and sparse-conflict phrases", !/\b(pine|pines|sakura|cherry)\b/i.test(SPARSE_TREE_CANOPY_CLAUSE) && !SPARSE_FORBIDDEN_RE.test(SPARSE_TREE_CANOPY_CLAUSE) && !WATER_WORDS.test(SPARSE_TREE_CANOPY_CLAUSE));
check("sparse ground lock: five styles carry distinct ground descriptions", ISO3D_STYLES.every((s) => typeof SPARSE_GROUND_LOCKS[s] === "string" && SPARSE_GROUND_LOCKS[s].length > 10) && new Set(ISO3D_STYLES.map((s) => SPARSE_GROUND_LOCKS[s])).size === 5);
check("sparse ground lock: clause locks ground colour and forbids re-tinting", /GROUND LOCK: keep all open ground exactly as/i.test(sparseGroundLockClause("studioghibli")) && /do not re-tint, brighten, or darken the empty lower ground/i.test(sparseGroundLockClause("studioghibli")) && /add no objects on it/i.test(sparseGroundLockClause("studioghibli")));
check("sparse ground lock: unknown style gives empty clause", sparseGroundLockClause("nope") === "");

// Proxy + sparse built rows: layout-neutral proxies with sparse-safe tokens
check("proxy sparse tokens: cyberpunk ground override scoped to built surfaces, other styles keep proxy palette tokens", !ISO3D_PROXY_SPARSE_STYLE_TOKENS.cyberpunk.includes("across the whole frame") && ISO3D_PROXY_SPARSE_STYLE_TOKENS.cyberpunk.includes("limited to the existing built surfaces") && ISO3D_PROXY_SPARSE_STYLE_TOKENS.sinosphere.includes("East Asian palette") && ISO3D_PROXY_SPARSE_STYLE_TOKENS.rainforest.includes("tropical palette") && ISO3D_PROXY_SPARSE_STYLE_TOKENS.isometric === ISO3D_PROXY_STYLE_TOKENS.isometric && ISO3D_PROXY_SPARSE_STYLE_TOKENS.studioghibli === ISO3D_PROXY_STYLE_TOKENS.studioghibli);
for (const style of ISO3D_STYLES) {
  const spProxy = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.2, builtFrac: 0.293, proxyGeometry: true, proxyFootprintCount: 40 });
  check(`proxy sparse LAND ${style}: audited ok with sparse token, footprint lock and roof synthesis`, spProxy.ok === true && spProxy.prompt.includes(ISO3D_PROXY_SPARSE_STYLE_TOKENS[style]) && spProxy.prompt.includes("FOOTPRINT LOCK:") && spProxy.prompt.includes(proxyRoofClause(style, { footprintCount: 40 })) && !SPARSE_FORBIDDEN_RE.test(spProxy.prompt), spProxy.audit.failures.join(","));
  const spProxyW = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2, forestFrac: 0.1, builtFrac: 0.1, proxyGeometry: true, proxyFootprintCount: 20 });
  check(`proxy sparse WATER_STYLE ${style}: audited ok with sparse token`, spProxyW.ok === true && spProxyW.prompt.includes(ISO3D_PROXY_SPARSE_STYLE_TOKENS[style]) && !SPARSE_FORBIDDEN_RE.test(spProxyW.prompt), spProxyW.audit.failures.join(","));
}

// Framing vegetation directives for studioghibli and cyberpunk built rows
check("fringe vegetation: directives cover only studioghibli and cyberpunk", Object.keys(STYLE_FRINGE_VEGETATION).sort().join(",") === "cyberpunk,studioghibli" && styleFringeVegetationClause("isometric") === "" && styleFringeVegetationClause("nope") === "");
check("fringe vegetation: ghibli clause carries the plantings, placement anchors and occlusion guard", /scattered deciduous trees, rounded green shrubs, and wild grass clusters along roadsides and around building yards, soft dappled cast shadows/i.test(STYLE_FRINGE_VEGETATION.studioghibli) && /open ground stays mostly clear/i.test(STYLE_FRINGE_VEGETATION.studioghibli) && /no canopy hides any building footprint/i.test(STYLE_FRINGE_VEGETATION.studioghibli));
check("fringe vegetation: cyberpunk clause carries the plantings, placement anchors and occlusion guard", /sparse urban street trees, concrete planter beds with muted dark-green foliage, and moss\/weeds along road edges and lot perimeters/i.test(STYLE_FRINGE_VEGETATION.cyberpunk) && /open ground stays mostly clear/i.test(STYLE_FRINGE_VEGETATION.cyberpunk) && /no canopy hides any building footprint/i.test(STYLE_FRINGE_VEGETATION.cyberpunk));
check("fringe vegetation: clauses stay free of water nouns, forbidden pine/sakura triggers and sparse-conflict phrases", Object.values(STYLE_FRINGE_VEGETATION).every((c) => !WATER_WORDS.test(c) && !/\b(pine|pines|sakura|cherry)\b/i.test(c) && !SPARSE_FORBIDDEN_RE.test(c)));
for (const style of ISO3D_STYLES) {
  const expect = style === "studioghibli" || style === "cyberpunk";
  const landBuilt = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.35 });
  check(`fringe vegetation LAND ${style}: audited ok and ${expect ? "carries" : "omits"} the directive`, landBuilt.ok === true && (expect ? landBuilt.prompt.includes(STYLE_FRINGE_VEGETATION[style]) : !landBuilt.prompt.includes("FRAMING VEGETATION:")), landBuilt.audit.failures.join(","));
  const coastBuilt = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2, forestFrac: 0.01, builtFrac: 0.35 });
  check(`fringe vegetation WATER_STYLE ${style}: audited ok and ${expect ? "carries" : "omits"} the directive`, coastBuilt.ok === true && (expect ? coastBuilt.prompt.includes(STYLE_FRINGE_VEGETATION[style]) : !coastBuilt.prompt.includes("FRAMING VEGETATION:")), coastBuilt.audit.failures.join(","));
  const sparseBuiltVeg = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.1 });
  check(`fringe vegetation sparse LAND ${style}: audited ok and ${expect ? "carries" : "omits"} the directive`, sparseBuiltVeg.ok === true && (expect ? sparseBuiltVeg.prompt.includes(STYLE_FRINGE_VEGETATION[style]) : !sparseBuiltVeg.prompt.includes("FRAMING VEGETATION:")), sparseBuiltVeg.audit.failures.join(","));
  const proxyBuiltVeg = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.35, proxyGeometry: true, proxyFootprintCount: 83 });
  check(`fringe vegetation proxy LAND ${style}: audited ok and ${expect ? "carries" : "omits"} the directive`, proxyBuiltVeg.ok === true && (expect ? proxyBuiltVeg.prompt.includes(STYLE_FRINGE_VEGETATION[style]) : !proxyBuiltVeg.prompt.includes("FRAMING VEGETATION:")), proxyBuiltVeg.audit.failures.join(","));
  const noBuiltVeg = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.01 });
  check(`fringe vegetation ${style}: omitted without building footprints`, noBuiltVeg.ok === true && !noBuiltVeg.prompt.includes("FRAMING VEGETATION:"), noBuiltVeg.audit.failures.join(","));
  const forestVeg = buildIso3dPrompt({ style, promptClass: "FOREST", waterFrac: 0, forestFrac: 0.7, builtFrac: 0 });
  check(`fringe vegetation FOREST ${style}: omitted`, forestVeg.ok === true && !forestVeg.prompt.includes("FRAMING VEGETATION:"), forestVeg.audit.failures.join(","));
  const waterVeg = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0 });
  check(`fringe vegetation WATER_ONLY ${style}: omitted`, waterVeg.ok === true && !waterVeg.prompt.includes("FRAMING VEGETATION:"), waterVeg.audit.failures.join(","));
}

// Sparse urban tile no longer gets the "fill the footprint with houses" wording
const sparseLand = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.01, waterFrac: 0 });
check("sparse tile avoids dense-houses directive", !/houses|buildings|towers/i.test(sparseLand.prompt));

// ---------------------------------------------------------------------------
// Sparse built-fabric template (0 < built < SPARSE_BUILT_MAX_FRAC)
// ---------------------------------------------------------------------------
for (const style of ISO3D_STYLES) {
  const sp = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.1, forestFrac: 0, waterFrac: 0 });
  check(`sparse template LAND ${style}: audited ok`, sp.ok === true, sp.audit.failures.join(","));
  check(`sparse template LAND ${style}: sparse prefix, footprint lock and sparse suffix`, sp.prompt.startsWith(AXONOMETRIC_25D_SPARSE_PREFIX) && sp.prompt.includes(sparseFootprintLock(0.1, "open ground, fields and vegetation")) && sp.prompt.includes(AXONOMETRIC_25D_SPARSE_SUFFIX) && !sp.prompt.includes(ISO3D_PHOTO_BUILT_PREFIX), sp.prompt.slice(0, 200));
  check(`sparse template LAND ${style}: style scope, sparse token and sparse surface`, sp.prompt.includes(SPARSE_STYLE_SCOPE_CLAUSE) && sp.prompt.includes(ISO3D_SPARSE_STYLE_TOKENS[style]) && sp.prompt.includes(ISO3D_SPARSE_SURFACES[style]), sp.prompt.slice(0, 300));
  check(`sparse template LAND ${style}: no grid or whole-frame terrain claims`, !SPARSE_FORBIDDEN_RE.test(sp.prompt), (sp.prompt.match(SPARSE_FORBIDDEN_RE) || [""])[0]);
  const spw = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", builtFrac: 0.1, forestFrac: 0, waterFrac: 0.2 });
  check(`sparse template WATER_STYLE ${style}: audited ok and locked`, spw.ok === true && spw.prompt.includes("FOOTPRINT LOCK:") && spw.prompt.includes("open ground, fields, vegetation and water") && spw.prompt.includes(SPARSE_STYLE_SCOPE_CLAUSE) && spw.prompt.includes(ISO3D_SPARSE_SURFACES[style]) && spw.prompt.includes(ISO3D_WATER_SURFACES[style]) && !SPARSE_FORBIDDEN_RE.test(spw.prompt), spw.audit.failures.join(","));
  const mid = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.5, forestFrac: 0, waterFrac: 0 });
  check(`sparse template ${style}: non-sparse built prompt has no footprint lock/scope`, mid.ok === true && !mid.prompt.includes("FOOTPRINT LOCK:") && !mid.prompt.includes(SPARSE_STYLE_SCOPE_CLAUSE) && mid.prompt.includes(ISO3D_PHOTO_BUILT_PREFIX) && mid.prompt.includes(ISO3D_PHOTO_BUILT_SUFFIX) && mid.prompt.includes(ISO3D_SURFACES[style].built), mid.audit.failures.join(","));
}
check("sparse template: lock states 8 of 256 blocks at 3% built", sparseFootprintLock(0.031).includes("8 of 256 grid blocks") && sparseFootprintLock(0.031).includes("about 3% of the frame") && SPARSE_LOCK_REQUIRED.test(sparseFootprintLock(0.031)));
check("sparse template: style scope regex matches the clause", SPARSE_SCOPE_REQUIRED.test(SPARSE_STYLE_SCOPE_CLAUSE));
check("sparse token cyberpunk: whole-frame ground override scoped to built surfaces", !ISO3D_SPARSE_STYLE_TOKENS.cyberpunk.includes("across the whole frame") && ISO3D_SPARSE_STYLE_TOKENS.cyberpunk.includes("medium cool-gray ground limited to the existing built surfaces") && ISO3D_SPARSE_STYLE_TOKENS.isometric.startsWith("natural late-afternoon aerial drone photograph"));
check("sparse retry lock: clause names footprint blocks and open share", sparseRetryLockClause(0.031).includes("STRICT RETRY LOCK") && sparseRetryLockClause(0.031).includes("8 existing footprint blocks") && sparseRetryLockClause(0.031).includes("leave at least 97% of the frame"));
{
  const sp = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.1, waterFrac: 0, strict: false });
  const noScope = auditIso3dPrompt({ prompt: sp.prompt.replace(SPARSE_STYLE_SCOPE_CLAUSE, ""), promptClass: "LAND", hasBuilt: true, builtFrac: 0.1, hasWater: false });
  check("audit sparse: flags missing style scope", noScope.failures.includes("S3-sparse-missing-style-scope"), noScope.failures.join(","));
  const noLock = auditIso3dPrompt({ prompt: sp.prompt.replace(sparseFootprintLock(0.1, "open ground, fields and vegetation"), ""), promptClass: "LAND", hasBuilt: true, builtFrac: 0.1, hasWater: false });
  check("audit sparse: flags missing footprint lock", noLock.failures.includes("S3-sparse-missing-footprint-lock"), noLock.failures.join(","));
  const conflict = auditIso3dPrompt({ prompt: sp.prompt + " clean street grids", promptClass: "LAND", hasBuilt: true, builtFrac: 0.1, hasWater: false });
  check("audit sparse: flags conflicting grid/whole-frame wording", conflict.failures.some((f) => f.startsWith("S3-sparse-style-conflict:")), conflict.failures.join(","));
  const midAudit = auditIso3dPrompt({ prompt: sp.prompt, promptClass: "LAND", hasBuilt: true, builtFrac: 0.5, hasWater: false });
  check("audit sparse: non-sparse builtFrac skips sparse rules", !midAudit.failures.some((f) => f.startsWith("S3-sparse-")), midAudit.failures.join(","));
}
{
  const r = buildIso3dPrompt({ style: "studioghibli", promptClass: "LAND", builtFrac: 0.031, waterFrac: 0, retryLock: true });
  check("sparse retry lock: added on retry and audits ok", r.ok === true && r.prompt.includes(sparseRetryLockClause(0.031)) && r.prompt.includes("STRICT RETRY LOCK"), r.audit.failures.join(","));
  const nr = buildIso3dPrompt({ style: "studioghibli", promptClass: "LAND", builtFrac: 0.031, waterFrac: 0 });
  check("sparse retry lock: absent without the flag", nr.ok === true && !nr.prompt.includes("STRICT RETRY LOCK"));
  const mid = buildIso3dPrompt({ style: "studioghibli", promptClass: "LAND", builtFrac: 0.5, waterFrac: 0, retryLock: true });
  check("sparse retry lock: only sparse built tiles", mid.ok === true && !mid.prompt.includes("STRICT RETRY LOCK"));
}
{
  const G = 16;
  const bm = { grid: G, data: new Uint8Array(G * G) };
  for (let i = 0; i < 6; i++) bm.data[i] = 255;
  bm.data[15 * 16 + 15] = 255; bm.data[14 * 16 + 15] = 255;
  const anchor = describeSparseBuiltAnchor(bm);
  check("sparse anchor: names occupied and empty quadrants with block counts", anchor.includes("upper-left quadrant (6 blocks)") && anchor.includes("lower-right quadrant (2 blocks)") && anchor.includes("upper-right and lower-left quadrants are entirely open ground") && anchor.includes("8 of 256 grid blocks"), anchor);
  check("sparse anchor: empty mask gives empty string", describeSparseBuiltAnchor({ grid: G, data: new Uint8Array(G * G) }) === "" && describeSparseBuiltAnchor(null) === "");
  const sp = buildIso3dPrompt({ style: "isometric", promptClass: "LAND", builtFrac: 0.031, waterFrac: 0, spatialAnchor: anchor });
  check("sparse anchor: carried into the audited prompt", sp.ok === true && sp.prompt.includes(anchor), sp.audit.failures.join(","));
}
// Sparse swatch-card variant
check("swatch sparse: variant exported and land palette is 8 ground/roof chips without the water hex", ISO3D_SWATCH_VARIANTS.includes("sparse") && ISO3D_STYLES.every((s) => iso3dSwatchPalette(s, "land", "sparse").length === 8 && !iso3dSwatchPalette(s, "land", "sparse").includes(ISO3D_WATER_HEX[s])));
check("swatch sparse: coast variant keeps the style water hex", ISO3D_STYLES.every((s) => iso3dSwatchPalette(s, "coast", "sparse").length === 8 && iso3dSwatchPalette(s, "coast", "sparse").includes(ISO3D_WATER_HEX[s])));
check("swatch sparse: stable file name and different card", iso3dSwatchName("isometric", "land", "sparse") === "iso3d_swatch_isometric_land_sparse.png" && iso3dSwatchName("isometric", "land") === "iso3d_swatch_isometric_land.png" && renderIso3dSwatchSvg("isometric", "land", "sparse") !== renderIso3dSwatchSvg("isometric", "land"));
check("swatch sparse: svg has 1 + 8 rects and stays deterministic", (() => { const svg = renderIso3dSwatchSvg("cyberpunk", "land", "sparse"); return svg.startsWith("<svg") && (svg.match(/<rect /g) || []).length === 1 + 8 && svg === renderIso3dSwatchSvg("cyberpunk", "land", "sparse"); })());
let badVariant = false; try { iso3dSwatchName("isometric", "land", "dense"); } catch { badVariant = true; }
check("swatch sparse: unknown variant throws", badVariant);
// Deterministic pre-encode terrain grain
{
  const W = 24, H = 24;
  const grainBuf = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    let r = 201, g = 194, b = 178;
    if (x >= 12 && y >= 12) { const t = ((x + y) % 2) ? 240 : 120; r = t; g = t; b = t; }
    if (x < 6 && y < 6) { r = 15; g = 211; b = 231; }
    grainBuf[i] = r; grainBuf[i + 1] = g; grainBuf[i + 2] = b;
  }
  const gr = applyIso3dPreGrainRgb({ rgb: { data: grainBuf, width: W, height: H }, seed: 12345 });
  const gAt = (x, y) => [gr.rgb.data[(y * W + x) * 3], gr.rgb.data[(y * W + x) * 3 + 1], gr.rgb.data[(y * W + x) * 3 + 2]];
  const gEq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  let flatChanged = 0, flatMaxDelta = 0;
  for (let y = 8; y < 20; y++) for (let x = 8; x < 12; x++) {
    const c = gAt(x, y);
    if (!gEq(c, [201, 194, 178])) flatChanged++;
    flatMaxDelta = Math.max(flatMaxDelta, Math.abs(c[0] - 201), Math.abs(c[1] - 194), Math.abs(c[2] - 178));
  }
  let waterSame = true;
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (!gEq(gAt(x, y), [15, 211, 231])) waterSame = false;
  let texturedSame = true;
  for (let y = 12; y < 24; y++) for (let x = 12; x < 24; x++) { const i = (y * W + x) * 3; if (!gEq(gAt(x, y), [grainBuf[i], grainBuf[i + 1], grainBuf[i + 2]])) texturedSame = false; }
  check("pregrain: flat ground gets subtle grain, water and textured pixels untouched", gr.applied === true && flatChanged > 10 && flatMaxDelta <= ISO3D_PRE_GRAIN_DEFAULTS.amplitude + ISO3D_PRE_GRAIN_DEFAULTS.fineAmplitude + 1 && waterSame && texturedSame && gr.stats.meanAbsDelta <= ISO3D_PRE_GRAIN_DEFAULTS.amplitude, JSON.stringify({ flatChanged, flatMaxDelta, waterSame, texturedSame, stats: gr.stats }));
  const gr2 = applyIso3dPreGrainRgb({ rgb: { data: grainBuf, width: W, height: H }, seed: 12345 });
  check("pregrain: deterministic for the same seed", Buffer.compare(Buffer.from(gr.rgb.data), Buffer.from(gr2.rgb.data)) === 0);
  const gr3 = applyIso3dPreGrainRgb({ rgb: { data: grainBuf, width: W, height: H }, seed: 999 });
  check("pregrain: different seed gives a different grain", Buffer.compare(Buffer.from(gr.rgb.data), Buffer.from(gr3.rgb.data)) !== 0);
  check("pregrain: hash stays in 0..1 and deterministic", (() => { const h1 = preGrainHash2(3, 5, 7); return h1 >= 0 && h1 <= 1 && h1 === preGrainHash2(3, 5, 7) && h1 !== preGrainHash2(5, 3, 7); })());
  // Deterministic bypass for near-empty tiles
  check("det: defaults expose maxBuilt 0.08 and grid 16", ISO3D_DETERMINISTIC_DEFAULTS.maxBuilt === 0.08 && ISO3D_DETERMINISTIC_DEFAULTS.grid === 16);
  check("det: defaults carry forest-edge feather and irregular crown parameters", ISO3D_DETERMINISTIC_DEFAULTS.fringeMinPx === 4 && ISO3D_DETERMINISTIC_DEFAULTS.fringeMaxPx === 12 && ISO3D_DETERMINISTIC_DEFAULTS.fringeAlphaMax === 0.28 && ISO3D_DETERMINISTIC_DEFAULTS.crownLobeAmp > 0 && ISO3D_DETERMINISTIC_DEFAULTS.crownEdgeJitter > 0 && ISO3D_DETERMINISTIC_DEFAULTS.understoryShade > 0 && ISO3D_DETERMINISTIC_DEFAULTS.understoryShade < 0.7);
  check("det: eligibility only below maxBuilt on LAND/WATER_STYLE",
    isDeterministicEligible({ cls: "LAND", builtFrac: 0.031 }) === true
    && isDeterministicEligible({ cls: "LAND", builtFrac: 0 }) === true
    && isDeterministicEligible({ cls: "WATER_STYLE", builtFrac: 0.05 }) === true
    && isDeterministicEligible({ cls: "LAND", builtFrac: 0.079 }) === true
    && isDeterministicEligible({ cls: "LAND", builtFrac: 0.08 }) === false
    && isDeterministicEligible({ cls: "LAND", builtFrac: 0.081 }) === false
    && isDeterministicEligible({ cls: "LAND", builtFrac: 0.06, maxBuilt: 0.05 }) === false
    && isDeterministicEligible({ cls: "FOREST", builtFrac: 0.02 }) === false
    && isDeterministicEligible({ cls: "WATER_ONLY", builtFrac: 0.02 }) === false);
  check("det: palettes cover every style; water reads as style water, other colours and blends do not",
    ISO3D_STYLES.every((s) => {
      const pal = DET_STYLE_PALETTES[s];
      if (!pal) return false;
      const nonWater = [pal.ink, ...pal.roofs, ...pal.walls, ...pal.canopies, ...pal.ground];
      const clean = nonWater.every((c) => !pixelIsStyleWater(s, c[0], c[1], c[2]))
        && nonWater.every((c, i) => nonWater.slice(i + 1).every((d) => !pixelIsStyleWater(s, (c[0] + d[0]) / 2, (c[1] + d[1]) / 2, (c[2] + d[2]) / 2)));
      const waterOk = pixelIsStyleWater(s, pal.water[0], pal.water[1], pal.water[2]);
      const canopyOk = pal.canopies.every((c) => c[1] >= c[0] + 5 && c[1] >= c[2] + 12 && pixelIsForest(c[0], c[1], c[2]) && !pixelIsStyleWater(s, c[0], c[1], c[2]));
      return nonWater.length === 17 && clean && waterOk && canopyOk;
    }));
  check("det: hash stays in 0..1 and deterministic", (() => { const h1 = detHash2(3, 5, 7); return h1 >= 0 && h1 <= 1 && h1 === detHash2(3, 5, 7) && h1 !== detHash2(5, 3, 7); })());
  // synthetic 4x4 block source (64px): (0,0) built, (1,0) canopy, (2,2),(3,2),(2,3),(3,3) water, rest ground
  const grid = 4, sw = 64, size = 256;
  const srcBuf = Buffer.alloc(sw * sw * 3);
  for (let y = 0; y < sw; y++) for (let x = 0; x < sw; x++) {
    const bx = Math.floor(x / 16), by = Math.floor(y / 16);
    const o = (y * sw + x) * 3;
    let r = 200, g = 194, b = 178;
    if (by === 0 && bx === 1) { r = 86; g = 140; b = 78; }
    if (by >= 2 && bx >= 2) { r = 15; g = 211; b = 231; }
    if (by === 0 && bx === 0) { r = 205; g = 196; b = 180; }
    srcBuf[o] = r; srcBuf[o + 1] = g; srcBuf[o + 2] = b;
  }
  const srcRgb = { data: srcBuf, width: sw, height: sw };
  const builtData = new Uint8Array(grid * grid); builtData[0] = 255;
  const waterData = new Uint8Array(grid * grid);
  for (const i of [2 + 2 * grid, 3 + 2 * grid, 2 + 3 * grid, 3 + 3 * grid]) waterData[i] = 255;
  const builtMask = { grid, data: builtData };
  const waterMask = { grid, data: waterData };
  let allGateOk = true, allStatsOk = true, allRepeat = true;
  const details = [];
  for (const style of ISO3D_STYLES) {
    const det = renderIso3dDeterministicRgb({ rgb: srcRgb, style, builtMask, waterMask, grid, size });
    const det2 = renderIso3dDeterministicRgb({ rgb: srcRgb, style, builtMask, waterMask, grid, size });
    if (Buffer.compare(det.data, det2.data) !== 0) allRepeat = false;
    if (det.stats.builtBlocks !== 1 || det.stats.canopyBlocks !== 1 || det.stats.waterBlocks !== 4 || det.stats.groundBlocks !== 10) allStatsOk = false;
    const gate = evaluateIso3dGate({ renderRgb: { data: det.data, width: size, height: size }, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0.0625, waterMask, builtMask, forestFrac: 0.0625, style, grid });
    const m = gate.metrics || {};
    const ok = gate.ok === true && m.renderStructureFrac === 0.0625 && Math.abs(m.renderWaterFrac - 0.25) < 1e-6 && m.hallucinatedBuiltFrac === 0 && m.hallucinatedBuiltFracHalo === 0 && m.hallucinatedWaterFrac === 0;
    if (!ok) { allGateOk = false; details.push(style + ":" + gate.failures.join(",") + ":" + JSON.stringify(m)); }
  }
  check("det: renders 1 built, 1 canopy, 4 water and 10 ground blocks deterministically", allRepeat && allStatsOk);
  check("det: synthetic plate passes the gate with source-exact structure/water and zero hallucination", allGateOk, details.join(" | "));
  let detThrows = false;
  try { renderIso3dDeterministicRgb({ rgb: srcRgb, style: "nope", builtMask, waterMask, grid, size }); } catch { detThrows = true; }
  let gridThrows = false;
  try { renderIso3dDeterministicRgb({ rgb: srcRgb, style: "isometric", builtMask: { grid: 8, data: new Uint8Array(64) }, grid, size }); } catch { gridThrows = true; }
  let sizeThrows = false;
  try { renderIso3dDeterministicRgb({ rgb: srcRgb, style: "isometric", builtMask, grid, size: 4 }); } catch { sizeThrows = true; }
  check("det: unknown style, mask grid mismatch and too-small size throw", detThrows && gridThrows && sizeThrows);
  const iso = renderIso3dDeterministicRgb({ rgb: srcRgb, style: "isometric", builtMask, waterMask, grid, size });
  const px = (x, y) => [iso.data[(y * size + x) * 3], iso.data[(y * size + x) * 3 + 1], iso.data[(y * size + x) * 3 + 2]];
  const wpx = px(150, 150), gpx = px(20, 150);
  check("det: water block wears the style water tone and ground is not water", pixelIsStyleWater("isometric", wpx[0], wpx[1], wpx[2]) === true && pixelIsStyleWater("isometric", gpx[0], gpx[1], gpx[2]) === false && wpx[2] > wpx[0] + 40 && gpx[0] > gpx[2], JSON.stringify({ wpx, gpx }));
  // tree-like source built blocks: dark olive clumps are tree cover, not houses
  const darkBuf = Buffer.alloc(sw * sw * 3);
  for (let y = 0; y < sw; y++) for (let x = 0; x < sw; x++) {
    const bx = Math.floor(x / 16), by = Math.floor(y / 16);
    const o = (y * sw + x) * 3;
    const R = by === 0 && bx === 0 ? 80 : by === 0 && bx === 1 ? 205 : 200;
    const G = by === 0 && bx === 0 ? 86 : by === 0 && bx === 1 ? 196 : 194;
    const B = by === 0 && bx === 0 ? 64 : by === 0 && bx === 1 ? 180 : 178;
    darkBuf[o] = R; darkBuf[o + 1] = G; darkBuf[o + 2] = B;
  }
  const darkRgb = { data: darkBuf, width: sw, height: sw };
  const darkBuilt = new Uint8Array(grid * grid); darkBuilt[0] = 255; darkBuilt[1] = 255;
  const split = classifySourceBuiltBlocks({ rgb: darkRgb, builtMask: { grid, data: darkBuilt }, grid });
  check("det: dark olive built blocks move to treeMask, bright blocks stay built", split.treeBlocks === 1 && split.builtBlocks === 1 && split.treeMask.data[0] === 255 && split.builtMask.data[0] === 0 && split.builtMask.data[1] === 255 && split.treeMask.data[1] === 0);
  let treeGateOk = true, treeStatsOk = true;
  const treeDetail = [];
  for (const style of ISO3D_STYLES) {
    const det = renderIso3dDeterministicRgb({ rgb: darkRgb, style, builtMask: split.builtMask, treeMask: split.treeMask, grid, size });
    if (det.stats.builtBlocks !== 1 || det.stats.treeBlocks !== 1 || det.stats.canopyBlocks !== 0) treeStatsOk = false;
    const gate = evaluateIso3dGate({ renderRgb: { data: det.data, width: size, height: size }, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: split.builtBlocks / (grid * grid), waterMask: { grid, data: new Uint8Array(grid * grid) }, builtMask: split.builtMask, forestFrac: 0, style, grid });
    const m = gate.metrics || {};
    if (!(gate.ok === true && m.renderStructureFrac === 0.0625 && m.hallucinatedBuiltFracRaw === 0 && m.renderWaterFrac === 0)) { treeGateOk = false; treeDetail.push(style + ":" + gate.failures.join(",") + ":" + JSON.stringify(m)); }
    if (style === "studioghibli") {
      const cols = new Set();
      for (let y = 4; y < 60; y++) for (let x = 4; x < 60; x++) { const o = (y * size + x) * 3; cols.add(det.data[o] + "," + det.data[o + 1] + "," + det.data[o + 2]); }
      check("det: tree block renders varied round crowns", cols.size > 8, String(cols.size));
    }
  }
  check("det: tree blocks count as treeBlocks and real block as built", treeStatsOk);
  check("det: tree-block plate passes the gate with no hallucinated structure", treeGateOk, treeDetail.join(" | "));
  // Forest-edge feather: a fractal-noise lobe breaks the tree block boundary
  // into the ground block below, while ground far from the forest stays
  // byte-identical to the unfeathered plate (ground lock).
  const edgeOff = { fringeAlphaMax: 0, fringeShadow: 0, understoryShade: 0 };
  const plainIso = renderIso3dDeterministicRgb({ rgb: darkRgb, style: "isometric", builtMask: split.builtMask, treeMask: split.treeMask, grid, size, options: edgeOff });
  const feathIso = renderIso3dDeterministicRgb({ rgb: darkRgb, style: "isometric", builtMask: split.builtMask, treeMask: split.treeMask, grid, size });
  const pAt = (buf, x, y) => buf[(y * size + x) * 3] + "," + buf[(y * size + x) * 3 + 1] + "," + buf[(y * size + x) * 3 + 2];
  let farSame = true;
  for (let y = 190; y < 250; y++) for (let x = 4; x < 60; x++) if (pAt(plainIso.data, x, y) !== pAt(feathIso.data, x, y)) farSame = false;
  let nearChanged = 0;
  const reachByCol = [];
  for (let x = 4; x < 60; x++) {
    let depth = 0;
    for (let y = 64; y < 110; y++) if (pAt(plainIso.data, x, y) !== pAt(feathIso.data, x, y)) { depth = Math.max(depth, y - 63); nearChanged++; }
    reachByCol.push(depth);
  }
  const reachMin = Math.min(...reachByCol), reachMax = Math.max(...reachByCol);
  check("det: forest edge feathers into neighbouring ground with a jittered reach and locks far ground", farSame && nearChanged > 30 && reachMax >= 2 && reachMax - reachMin >= 1, JSON.stringify({ farSame, nearChanged, reachMin, reachMax }));
  const plainGhibli = renderIso3dDeterministicRgb({ rgb: darkRgb, style: "studioghibli", builtMask: split.builtMask, treeMask: split.treeMask, grid, size, options: edgeOff });
  const feathGhibli = renderIso3dDeterministicRgb({ rgb: darkRgb, style: "studioghibli", builtMask: split.builtMask, treeMask: split.treeMask, grid, size });
  let underChanged = 0;
  for (let y = 4; y < 60; y++) for (let x = 4; x < 60; x++) if (pAt(plainGhibli.data, x, y) !== pAt(feathGhibli.data, x, y)) underChanged++;
  check("det: understory base and feathered edge change the tree block interior", underChanged > 500, String(underChanged));
}

// ---------------------------------------------------------------------------
// Flat audit unit rules (S1)
// ---------------------------------------------------------------------------
const minimal = `${PRESERVE_ONLY_CLAUSE} ${FULL_BLEED_CLAUSE}`;
let a = auditIso3dPrompt({ prompt: "flat map", promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit flags missing full-bleed clause", a.failures.includes("F2-missing-full-bleed-clause"));
check("audit flags missing preserve clause", a.failures.includes("S3-missing-preserve-clause"));

a = auditIso3dPrompt({ prompt: minimal, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit accepts minimal flat land prompt", a.ok === true, a.failures.join(","));

a = auditIso3dPrompt({ prompt: `${minimal} ${DRY_LAND_CLAUSE}`, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit exempts the exact dry negation clause", a.ok === true, a.failures.join(","));

a = auditIso3dPrompt({ prompt: `${minimal} Draw a river.`, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit still flags water nouns outside the dry clause", a.failures.some((f) => f.startsWith("W5-water-word-in-inland-prompt")), a.failures.join(","));

a = auditIso3dPrompt({ prompt: `${minimal} Add a flat 2D top-down map view.`, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit flags flat 2D wording", a.failures.some((f) => f.startsWith("S3-flat-2d-wording")), a.failures.join(","));

a = auditIso3dPrompt({ prompt: `${minimal} Draw a tower.`, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit flags built noun without footprint", a.failures.some((f) => f.startsWith("S3-built-noun-without-footprint")));

a = auditIso3dPrompt({ prompt: `${minimal} Draw a tower.`, promptClass: "LAND", hasBuilt: true, hasWater: false });
check("audit requires 3D extrusion on built prompt", a.failures.includes("S3-missing-3d-extrusion") && !a.failures.some((f) => f.startsWith("S3-built-noun-without-footprint")), a.failures.join(","));

a = auditIso3dPrompt({ prompt: `${minimal} ${EXTRUSION_CLAUSE}`, promptClass: "LAND", hasBuilt: true, hasWater: false });
check("audit accepts built noun with extrusion clause", a.ok === true, a.failures.join(","));

a = auditIso3dPrompt({ prompt: minimal, promptClass: "WATER_ONLY", hasBuilt: false, hasWater: false });
check("audit flags water class without water", a.failures.includes("S3-water-class-without-water"));

a = auditIso3dPrompt({ prompt: minimal, promptClass: "DESERT", hasBuilt: false, hasWater: false });
check("audit flags unknown class", a.failures.includes("S3-unknown-class"));

// Legacy 2.5D land prompt still fails the class audit (no preserve clause, built nouns without footprint)
a = auditIso3dPrompt({ prompt: LAND_STYLE_PROMPTS.isometric, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("legacy 2.5D land prompt fails built-noun / preserve audit", a.ok === false && a.failures.some((f) => f.startsWith("S3-built-noun-without-footprint")) && a.failures.includes("S3-missing-preserve-clause"), a.failures.join(","));

// Legacy flat 2D water prompt must be rejected as flat 2D wording
a = auditIso3dPrompt({ prompt: WATER_STYLE_PROMPTS.isometric, promptClass: "WATER_STYLE", hasBuilt: false, hasWater: true });
check("legacy flat 2D water prompt rejected as flat 2D wording", a.ok === false && a.failures.some((f) => f.startsWith("S3-flat-2d-wording")), a.failures.join(","));

// Strict mode: throws before a paid call can use an unaudited prompt
let threw = false;
try {
  buildIso3dPrompt({ style: "isometric", promptClass: "WATER_STYLE", waterFrac: 0.02, hasVerifiedWater: false });
} catch (err) {
  threw = /S3-water-class-without-water/.test(String(err && err.message));
}
check("strict throws on failing audit", threw);
const soft = buildIso3dPrompt({ style: "isometric", promptClass: "WATER_STYLE", waterFrac: 0.02, hasVerifiedWater: false, strict: false });
check("strict=false returns failing audit", soft.ok === false && soft.audit.failures.includes("S3-water-class-without-water"));

threw = false;
try { buildIso3dPrompt({ style: "vaporwave", promptClass: "LAND", builtFrac: 0, waterFrac: 0 }); } catch { threw = true; }
check("unknown style throws", threw);
threw = false;
try { buildIso3dPrompt({ style: "isometric", promptClass: "DESERT" }); } catch { threw = true; }
check("unknown class throws", threw);

// ---------------------------------------------------------------------------
// 3D gate: pixel palette
// ---------------------------------------------------------------------------
const SIZE = 256;
const G = 16; // 16 px blocks
const BEIGE = [201, 194, 178];
const MINT = [95, 196, 176];         // studioghibli water #5fc4b0
const TURQ = [169, 225, 212];        // rainforest water
const CYAN = [15, 211, 231];         // isometric water
const STEEL = [43, 87, 105];         // cyberpunk water #2b5769
const DARK = [60, 60, 60];
const LIGHT = [190, 190, 190];

check("water pixel: ghibli mint", pixelIsIso3dWater(...MINT) === true);
check("water pixel: rainforest turquoise", pixelIsIso3dWater(...TURQ) === true);
check("water pixel: isometric cyan", pixelIsIso3dWater(...CYAN) === true);
check("water pixel: cyberpunk steel-teal", pixelIsIso3dWater(...STEEL) === true);
check("non-water pixel: cyberpunk navy ground", pixelIsIso3dWater(17, 36, 59) === false);
check("non-water pixel: dry beige ground", pixelIsIso3dWater(...BEIGE) === false);
check("non-water pixel: green canopy", pixelIsIso3dWater(40, 120, 50) === false);
check("non-water pixel: olive grass", pixelIsIso3dWater(110, 140, 70) === false);
check("non-water pixel: bright gray roof", pixelIsIso3dWater(...LIGHT) === false);
check("non-water pixel: white", pixelIsIso3dWater(250, 250, 250) === false);
check("non-water pixel: ghibli outline #1e313d", pixelIsIso3dWater(30, 49, 61) === false);
check("non-water pixel: cyberpunk outline #18212b", pixelIsIso3dWater(24, 33, 43) === false);

// ---------------------------------------------------------------------------
// Flat 2D gate: synthetic tiles
// ---------------------------------------------------------------------------
function makeRgb(fill) {
  const data = Buffer.alloc(SIZE * SIZE * 3);
  for (let i = 0; i < SIZE * SIZE; i++) {
    data[i * 3] = fill[0]; data[i * 3 + 1] = fill[1]; data[i * 3 + 2] = fill[2];
  }
  return { data, width: SIZE, height: SIZE };
}
function paintRect(rgb, x0, y0, x1, y1, c) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * rgb.width + x) * 3;
      rgb.data[i] = c[0]; rgb.data[i + 1] = c[1]; rgb.data[i + 2] = c[2];
    }
  }
}
// Paints block-grid rectangle [bx0,bx1) x [by0,by1) as a 1px checker so every
// block is high-variance, desaturated, non-water: a synthetic "roof" block.
function paintChecker(rgb, bx0, by0, bx1, by1) {
  const B = SIZE / G;
  for (let by = by0; by < by1; by++) {
    for (let bx = bx0; bx < bx1; bx++) {
      for (let y = by * B; y < (by + 1) * B; y++) {
        for (let x = bx * B; x < (bx + 1) * B; x++) {
          const c = ((x + y) % 2) ? LIGHT : DARK;
          const i = (y * rgb.width + x) * 3;
          rgb.data[i] = c[0]; rgb.data[i + 1] = c[1]; rgb.data[i + 2] = c[2];
        }
      }
    }
  }
}
function blockMask(fn) {
  const data = new Uint8Array(G * G);
  for (let by = 0; by < G; by++) {
    for (let bx = 0; bx < G; bx++) data[by * G + bx] = fn(bx, by) ? 255 : 0;
  }
  return { grid: G, data };
}

// a) clean dry flat tile passes
let rgb = makeRgb(BEIGE);
let g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: clean dry flat tile passes", g.ok === true && g.failures.length === 0, g.failures.join(","));
check("gate: clean dry measures zero water", g.metrics.renderWaterFrac === 0 && g.metrics.renderStructureFrac === 0);

// b) hallucinated water on a dry source
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, CYAN);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "isometric", grid: G });
check("gate: teal lake on dry source fails hallucinated-water", g.ok === false && g.failures.some((f) => f.startsWith("S3-hallucinated-water")), g.failures.join(","));

// c) roof blocks on empty land
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 4, 4);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "sinosphere", grid: G });
check("gate: structure blocks on empty land fail hallucinated-built", g.ok === false && g.failures.some((f) => f.startsWith("S3-hallucinated-built:")), g.failures.join(","));
check("gate: structure fraction is block-exact", Math.abs(g.metrics.renderStructureFrac - 0.0625) < 1e-9, `frac=${g.metrics.renderStructureFrac}`);

// d) verified water that matches the render passes and uses the composite guard
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, MINT);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: matching verified ghibli water passes", g.ok === true, g.failures.join(","));
check("gate: verified water runs composite guard", g.guard && g.guard.apply === true && g.guard.status === "composited", JSON.stringify(g.guard));

// e) verified water claim over-painted by ~15%
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 154, 256, 256, MINT);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: over-claimed verified water fails", g.ok === false);
check("gate: over-water flagged hallucinated", g.failures.some((f) => f.startsWith("S3-hallucinated-water")));
check("gate: over-water flagged mask mismatch", g.failures.some((f) => f.startsWith("S3-water-mask-mismatch")), g.failures.join(","));

// f) verified water dropped from the render
rgb = makeRgb(BEIGE);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: dry render of verified-water cell fails dropped-water", g.ok === false && g.failures.some((f) => f.startsWith("S3-dropped-water")) && g.failures.some((f) => f.startsWith("S3-water-mask-mismatch")), g.failures.join(","));

// g) right total water but in the wrong place (positional water mask)
const bottomWaterMask = blockMask((bx, by) => by >= 12);
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 0, 256, 64, CYAN);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: relocated water fails water-outside-mask", g.ok === false && g.failures.some((f) => f.startsWith("S3-water-outside-mask")), g.failures.join(","));
check("gate: positional water metric is 0.25", Math.abs(g.metrics.hallucinatedWaterFrac - 0.25) < 1e-9, `hwf=${g.metrics.hallucinatedWaterFrac}`);
check("gate: same-total relocated water not flagged hallucinated", !g.failures.some((f) => f.startsWith("S3-hallucinated-water")));

// h) structures outside the built mask (positional built mask)
const bottomBuiltMask = blockMask((bx, by) => by >= 8);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 4, 4);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.125, builtMask: bottomBuiltMask, style: "cyberpunk" });
check("gate: structures outside built mask fail hallucinated-built-pos", g.ok === false && g.failures.some((f) => f.startsWith("S3-hallucinated-built-pos")), g.failures.join(","));
check("gate: positional built metric is 0.0625", Math.abs(g.metrics.hallucinatedBuiltFrac - 0.0625) < 1e-9, `hbf=${g.metrics.hallucinatedBuiltFrac}`);

// i) forest built cap
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 5, 16); // 80/256 blocks = 0.3125 > 0.28
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, forestFrac: 0.6, style: "rainforest", grid: G });
check("gate: dense structures in forest fail forest-built", g.ok === false && g.failures.some((f) => f.startsWith("S3-forest-built")), g.failures.join(","));
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 8, 1); // 8/256 = 0.03125 <= 0.28
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, forestFrac: 0.6, style: "rainforest", grid: G });
check("gate: sparse structures within forest cap pass", g.ok === true, g.failures.join(","));
// i2) forest cover with too much source built is urban, not FOREST: the forest cap must not apply
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 10); // 160/256 = 0.625 > 0.316 + 0.25
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.3164, forestFrac: 0.6122, style: "studioghibli", grid: G });
check("gate: forest cover over built cap is judged as urban, not forest-built", g.ok === false && g.failures.some((f) => f.startsWith("S3-built-growth")) && !g.failures.some((f) => f.startsWith("S3-forest-built")), g.failures.join(","));
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 8); // 128/256 = 0.5 <= 0.3164 + 0.25
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.3164, forestFrac: 0.6122, style: "studioghibli", grid: G });
check("gate: mixed forest/urban tile within built margin passes", g.ok === true, g.failures.join(","));
check("gate: FOREST_MAX_SOURCE_BUILT is the routing threshold", FOREST_MAX_SOURCE_BUILT === 0.12);

// j) built growth beyond the source + margin
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 10); // 160/256 = 0.625 > 0.30 + 0.25
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.30, style: "sinosphere", grid: G });
check("gate: built growth beyond margin fails", g.ok === false && g.failures.some((f) => f.startsWith("S3-built-growth")), g.failures.join(","));

// j1) relative built-growth cap: a sparse tile may not grow rendered structure past 2x source or source + 0.10
check("gate: builtGrowthLimitFor sparse tile 0.1367 is 0.2734", Math.abs(builtGrowthLimitFor(0.1367) - 0.2734) < 1e-9, `lim=${builtGrowthLimitFor(0.1367)}`);
check("gate: builtGrowthLimitFor sparse tile 0.14 is 0.28", Math.abs(builtGrowthLimitFor(0.14) - 0.28) < 1e-9, `lim=${builtGrowthLimitFor(0.14)}`);
check("gate: builtGrowthLimitFor dense tile 0.5 is 0.75", Math.abs(builtGrowthLimitFor(0.5) - 0.75) < 1e-9, `lim=${builtGrowthLimitFor(0.5)}`);
check("gate: builtGrowthLimitFor near-full tile stays on the absolute margin", Math.abs(builtGrowthLimitFor(0.99) - 1.24) < 1e-9, `lim=${builtGrowthLimitFor(0.99)}`);
// rainforest z15/29155_12953: source built 0.1367 -> limit 0.2734, invented compound rendered 0.3398
check("gate: rainforest compound growth exceeds the relative limit", 0.3398 > builtGrowthLimitFor(0.1367), `lim=${builtGrowthLimitFor(0.1367)}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 5); // 80/256 = 0.3125: under the old 0.39 margin, over the relative 0.28
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.14, style: "rainforest", grid: G });
check("gate: sparse-tile compound far over source ratio fails built-growth", g.ok === false && g.failures.some((f) => f.startsWith("S3-built-growth:0.313>0.280")), `${g.failures.join(",")} lim=${g.metrics.builtGrowthLimit}`);
check("gate: gate reports the relative built growth limit", Math.abs(g.metrics.builtGrowthLimit - 0.28) < 1e-9, `lim=${g.metrics.builtGrowthLimit}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 10); // 160/256 = 0.625 <= 0.75
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.5, style: "cyberpunk", grid: G });
check("gate: dense tile within the relative cap passes", g.ok === true, `${g.failures.join(",")} lim=${g.metrics.builtGrowthLimit}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 15); // 240/256 = 0.9375 <= 1.24
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.99, style: "cyberpunk", grid: G });
check("gate: near-full tile passes at the absolute margin", g.ok === true, `${g.failures.join(",")} lim=${g.metrics.builtGrowthLimit}`);

// j1b) one-block halo cap: max(0.03, 0.75 * srcBuilt)
check("gate: builtHaloLimitFor zero-built tile is 0.03", Math.abs(builtHaloLimitFor(0) - 0.03) < 1e-9, `lim=${builtHaloLimitFor(0)}`);
check("gate: builtHaloLimitFor sparse 0.0313 tile stays at 0.03", Math.abs(builtHaloLimitFor(0.0313) - 0.03) < 1e-9, `lim=${builtHaloLimitFor(0.0313)}`);
check("gate: builtHaloLimitFor dense 0.2617 tile is 0.1963", Math.abs(builtHaloLimitFor(0.2617) - 0.196275) < 1e-9, `lim=${builtHaloLimitFor(0.2617)}`);
check("gate: builtHaloLimitFor 0.5 tile is 0.375", Math.abs(builtHaloLimitFor(0.5) - 0.375) < 1e-9, `lim=${builtHaloLimitFor(0.5)}`);

// j2) flattened render of a built source fails built-dropped
rgb = makeRgb(BEIGE);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.20, style: "sinosphere", grid: G });
check("gate: flattened built tile fails built-dropped", g.ok === false && g.failures.some((f) => f.startsWith("S3-built-dropped")), g.failures.join(","));

// j3) built tile retaining at least half its structure passes
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 2); // 32/256 = 0.125, retention 0.625 of source 0.20
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.20, style: "sinosphere", grid: G });
check("gate: built tile retaining extrusion passes", g.ok === true, g.failures.join(","));

// k) missing built truth fails closed on non-forest land
rgb = makeRgb(BEIGE);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, style: "isometric", grid: G });
check("gate: missing built truth fails closed", g.ok === false && g.failures.includes("S3-built-truth-missing"), g.failures.join(","));

// l) missing render rgb
g = evaluateIso3dGate({});
check("gate: missing render rgb fails", g.ok === false && g.failures.includes("S3-missing-render-rgb"));

// m) missing source water warns and assumes dry
rgb = makeRgb(BEIGE);
g = evaluateIso3dGate({ renderRgb: rgb, sourceBuiltFrac: 0, style: "isometric", grid: G });
check("gate: missing source water warns assumed dry", g.ok === true && g.warnings.includes("S3-source-water-missing-assumed-dry"), `${g.failures.join(",")}|${g.warnings.join(",")}`);

// n) analyzeIso3dRgb directly on the synthetic lake tile
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, STEEL);
const ana = analyzeIso3dRgb(rgb, { grid: G });
check("analyze: cyberpunk steel water measured at 0.25", Math.abs(ana.waterFrac - 0.25) < 1e-9, `wf=${ana.waterFrac}`);
check("analyze: cyberpunk steel water blocks are not structures", ana.structureFrac === 0, `sf=${ana.structureFrac}`);

// o) textured water pattern (noisy teal) is water, not structure
rgb = makeRgb([40, 110, 124]);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const d = ((x * 37 + y * 17) % 13 - 6) * 4;
    const i = (y * SIZE + x) * 3;
    rgb.data[i] = Math.max(0, Math.min(255, 40 + d));
    rgb.data[i + 1] = Math.max(0, Math.min(255, 110 + d));
    rgb.data[i + 2] = Math.max(0, Math.min(255, 124 + d));
  }
}
const anaTex = analyzeIso3dRgb(rgb, { grid: G });
check("analyze: textured water is not structure", anaTex.waterFrac > 0.9 && anaTex.structureFrac === 0, `wf=${anaTex.waterFrac} sf=${anaTex.structureFrac}`);

// ---------------------------------------------------------------------------
// Palette-aware water envelopes (colors measured on the 15-tile ISO3D batch)
// ---------------------------------------------------------------------------
check("palette: every iso3d style has an envelope entry", ISO3D_STYLES.every((s) => s in ISO3D_WATER_ENVELOPES));
check("palette: every style has a calibrated (non-null) envelope", ISO3D_STYLES.every((s) => ISO3D_WATER_ENVELOPES[s] && Array.isArray(ISO3D_WATER_ENVELOPES[s].hue)));
check("palette water: ghibli aqua #5fc4b0", pixelIsStyleWater("studioghibli", 95, 196, 176) === true);
check("palette water: ghibli light aqua #7fd0bf", pixelIsStyleWater("studioghibli", 127, 208, 191) === true);
check("palette non-water: ghibli pale mint #a8d5c4", pixelIsStyleWater("studioghibli", 168, 213, 196) === false);
check("palette non-water: ghibli pale green field 192,224,192", pixelIsStyleWater("studioghibli", 192, 224, 192) === false);
check("palette non-water: ghibli olive grass 160,176,128", pixelIsStyleWater("studioghibli", 160, 176, 128) === false);
check("palette non-water: ghibli slate roof #739a94", pixelIsStyleWater("studioghibli", 115, 154, 148) === false);
check("palette non-water: ghibli dark slate roof #405858", pixelIsStyleWater("studioghibli", 64, 88, 88) === false);
check("palette water: sinosphere jade #7eb39c", pixelIsStyleWater("sinosphere", 126, 179, 156) === true);
check("palette water: sinosphere park jade #82baa9", pixelIsStyleWater("sinosphere", 130, 186, 169) === true);
check("palette water: sinosphere steel-blue bay 128,160,176", pixelIsStyleWater("sinosphere", 128, 160, 176) === true);
check("palette non-water: sinosphere dark slate 80,80,96", pixelIsStyleWater("sinosphere", 80, 80, 96) === false);
check("palette non-water: sinosphere blue-grey roof #43535c", pixelIsStyleWater("sinosphere", 67, 83, 92) === false);
check("palette non-water: sinosphere blue-grey roof #54666f", pixelIsStyleWater("sinosphere", 84, 102, 111) === false);
check("palette non-water: sinosphere green roof #4a775c", pixelIsStyleWater("sinosphere", 74, 119, 92) === false);
check("palette water: isometric cyan #6ba5a5", pixelIsStyleWater("isometric", 107, 165, 165) === true);
check("palette water: isometric pond #7cb4b5", pixelIsStyleWater("isometric", 124, 180, 181) === true);
check("palette non-water: isometric blue-grey roof #829ba2", pixelIsStyleWater("isometric", 130, 155, 162) === false);
check("palette non-water: isometric slate roof #6f858c", pixelIsStyleWater("isometric", 111, 133, 140) === false);
check("palette water: rainforest turquoise #66b09b", pixelIsStyleWater("rainforest", 102, 176, 155) === true);
check("palette water: rainforest park teal #89cbc3", pixelIsStyleWater("rainforest", 137, 203, 195) === true);
check("palette non-water: rainforest foliage #608d71", pixelIsStyleWater("rainforest", 96, 141, 113) === false);
check("palette water: cyberpunk cyan-teal #1c9aa6", pixelIsStyleWater("cyberpunk", 28, 154, 166) === true);
check("palette water: cyberpunk rendered teal 96,160,160", pixelIsStyleWater("cyberpunk", 96, 160, 160) === true);
check("palette non-water: cyberpunk dark teal shadow 48,64,64", pixelIsStyleWater("cyberpunk", 48, 64, 64) === false);
check("palette non-water: cyberpunk navy roof #154158", pixelIsStyleWater("cyberpunk", 21, 65, 88) === false);
check("palette non-water: cyberpunk blue-grey roof #29526f", pixelIsStyleWater("cyberpunk", 41, 82, 111) === false);
check("palette non-water: cyberpunk old steel tone #2b5769", pixelIsStyleWater("cyberpunk", 43, 87, 105) === false);
check("palette: unknown style falls back to shared classifier", pixelIsStyleWater("vaporwave", 43, 87, 105) === pixelIsIso3dWater(43, 87, 105));

// analyzeIso3dRgb on a cool palette tone the shared classifier calls water
rgb = makeRgb([67, 83, 92]); // sinosphere blue-grey roof tone
check("analyze: sinosphere envelope rejects blue-grey roof tone", analyzeIso3dRgb(rgb, { grid: G, style: "sinosphere" }).waterFrac === 0);
check("analyze: shared classifier counts the same tone as water", analyzeIso3dRgb(rgb, { grid: G }).waterFrac > 0.9);
rgb = makeRgb([124, 180, 181]); // isometric pond cyan
check("analyze: isometric envelope keeps pond cyan", analyzeIso3dRgb(rgb, { grid: G, style: "isometric" }).waterFrac > 0.9);

// ---------------------------------------------------------------------------
// Positional tolerance (one-block mask dilation, clear-block water check)
// ---------------------------------------------------------------------------
const single = dilateBlockMask(blockMask((bx, by) => bx === 5 && by === 5), G, 1);
check("dilateBlockMask: 3x3 ring around a single block", single.data[4 * G + 4] === 255 && single.data[5 * G + 5] === 255 && single.data[6 * G + 6] === 255 && single.data[3 * G + 5] === 0 && single.data[7 * G + 5] === 0);
check("dilateBlockMask: empty mask stays empty", dilateBlockMask(blockMask(() => false), G, 1).data.every((v) => v === 0));

// p) water shifted by one block into the ring is tolerated
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 11 * 16, 256, 15 * 16, CYAN); // rows 11..14 = 0.25, against mask rows 12..15
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: water one block outside the footprint is tolerated", g.ok === true, g.failures.join(","));
check("gate: tolerated water reports zero clear blocks outside", g.metrics.hallucinatedWaterBlocksFrac === 0, `hwb=${g.metrics.hallucinatedWaterBlocksFrac}`);

// q) a clear water block two blocks away is not tolerated (rows 0..1 = 2 rows x 16 = 32 blocks? no: rows 0..3)
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 0, 256, 3 * 16, CYAN); // rows 0..2 = 0.1875 water, far from mask rows 12..15
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0.20, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: clear water blocks far from the footprint fail water-outside-mask", g.ok === false && g.failures.some((f) => f.startsWith("S3-water-outside-mask")), g.failures.join(","));
check("gate: block metric counts the 3 far rows", Math.abs(g.metrics.hallucinatedWaterBlocksFrac - 48 / 256) < 1e-9, `hwb=${g.metrics.hallucinatedWaterBlocksFrac}`);

// r) structures inside the two-block side-facade ring are tolerated, beyond it they fail
const builtMaskRows8 = blockMask((bx, by) => by >= 8);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 7, 4, 8); // row 7, one block outside mask rows 8..15
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.02, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures one block outside the built mask are tolerated", g.ok === true && g.metrics.hallucinatedBuiltFrac === 0, `${g.failures.join(",")} hbf=${g.metrics.hallucinatedBuiltFrac}`);
check("gate: dilated ring hides row 7 from the raw mask metric (0.0156)", Math.abs(g.metrics.hallucinatedBuiltFracRaw - 0.0156) < 1e-9, `raw=${g.metrics.hallucinatedBuiltFracRaw}`);
check("gate: halo does not count the 1-block facade ring", g.metrics.hallucinatedBuiltFracHalo === 0, `halo=${g.metrics.hallucinatedBuiltFracHalo}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 6, 4, 8); // rows 6..7: row 7 is the 1-block facade ring, row 6 is outside it (4 blocks = 0.0156)
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.02, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures within the halo allowance are tolerated", g.ok === true && g.metrics.hallucinatedBuiltFrac === 0, `${g.failures.join(",")} hbf=${g.metrics.hallucinatedBuiltFrac}`);
check("gate: halo counts only row 6 outside the 1-block ring (0.0156)", Math.abs(g.metrics.hallucinatedBuiltFracHalo - 0.0156) < 1e-9, `halo=${g.metrics.hallucinatedBuiltFracHalo}`);
// rows 5..6 stay inside the 3-block positional ring (pos = 0) but leave 8 blocks (0.0313) outside the 1-block halo > 0.03
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 5, 4, 7);
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.0313, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures beyond the 1-block halo fail built-halo", g.ok === false && g.failures.some((f) => f.startsWith("S3-built-halo:0.031>0.030")) && g.metrics.hallucinatedBuiltFrac === 0, `${g.failures.join(",")} hbf=${g.metrics.hallucinatedBuiltFrac}`);
check("gate: halo failure also reports the raw outside count (0.0313)", Math.abs(g.metrics.hallucinatedBuiltFracRaw - 0.0313) < 1e-9, `raw=${g.metrics.hallucinatedBuiltFracRaw}`);
check("gate: gate reports the halo limit", Math.abs(g.metrics.builtHaloLimit - 0.03) < 1e-9, `lim=${g.metrics.builtHaloLimit}`);
// tile z15/7325_14549 retry-s44: compound 10 blocks (ghibli 0.0391) / 11 blocks (isometric 0.0430) outside the 1-block halo
check("gate: 7325 tile ghibli halo 0.0391 exceeds the sparse floor 0.03", 10 / 256 > builtHaloLimitFor(0.0313), `lim=${builtHaloLimitFor(0.0313)}`);
check("gate: 7325 tile isometric halo 0.0430 exceeds the sparse floor 0.03", 11 / 256 > builtHaloLimitFor(0.0313), `lim=${builtHaloLimitFor(0.0313)}`);
// dense tile keeps headroom: srcBuilt 0.2617 -> halo limit 0.1963, 32 outside blocks (0.125) passes
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 5, 16, 8); // rows 5..7 = 48 blocks total, 32 outside the 1-block ring
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.2617, builtMask: builtMaskRows8, style: "cyberpunk", grid: G });
check("gate: dense tile halo within the relative allowance passes", g.ok === true, `${g.failures.join(",")} halo=${g.metrics.hallucinatedBuiltFracHalo}`);
check("gate: dense halo metric is 0.125 with limit 0.1963", Math.abs(g.metrics.hallucinatedBuiltFracHalo - 0.125) < 1e-9 && Math.abs(g.metrics.builtHaloLimit - 0.1963) < 1e-4, `halo=${g.metrics.hallucinatedBuiltFracHalo} lim=${g.metrics.builtHaloLimit}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 3, 4, 5); // rows 3..4, beyond the 3-block ring (row 4 = 16/256 = 0.0625)
g = evaluateIso3dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.03125, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures beyond the three-block ring fail", g.ok === false && g.failures.some((f) => f.startsWith("S3-hallucinated-built-pos")), g.failures.join(","));
check("gate: three-block ring leaves only rows 3-4 counted (0.0313)", Math.abs(g.metrics.hallucinatedBuiltFrac - 0.0313) < 1e-9, `hbf=${g.metrics.hallucinatedBuiltFrac}`);

// s) all five styles are calibrated: no palette-ambiguity warning
for (const style of ISO3D_STYLES) {
  g = evaluateIso3dGate({ renderRgb: makeRgb(BEIGE), sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style, grid: G });
  check(`gate: ${style} carries no palette warning`, g.ok === true && !g.warnings.some((w) => w.startsWith("S3-water-palette-ambiguous")), g.warnings.join(","));
}

// ---------------------------------------------------------------------------
// Style-class ref routing (iso3d_batch / preflight_cells / fixwater)
// ---------------------------------------------------------------------------
check("ref routing: LAND maps to land ref", JSON.stringify(classRefCandidates({ style: "isometric", promptClass: "LAND" })) === JSON.stringify(["isometric_ref_land.jpg"]));
check("ref routing: WATER_STYLE maps to coast ref", classRefCandidates({ style: "sinosphere", promptClass: "WATER_STYLE" })[0] === "sinosphere_ref_coast.jpg");
check("ref routing: FOREST maps to forest ref", classRefCandidates({ style: "rainforest", promptClass: "FOREST" })[0] === "rainforest_ref_forest.jpg");
check("ref routing: WATER_ONLY maps to water ref plus alias", classRefCandidates({ style: "cyberpunk", promptClass: "WATER_ONLY" }).join(",") === "cyberpunk_ref_water.jpg,cyber_ref_water.jpg");
check("ref routing: studioghibli alias ghibli", classRefCandidates({ style: "studioghibli", promptClass: "LAND" }).join(",") === "studioghibli_ref_land.jpg,ghibli_ref_land.jpg");
check("ref routing: unknown class has no class ref", classRefCandidates({ style: "isometric", promptClass: "DESERT" }).length === 0 && classRefSuffix("DESERT") === "");
const resolvedRef = resolveClassRef({
  style: "isometric",
  promptClass: "WATER_STYLE",
  dirs: ["D:/refs"],
  existsSync: (p) => String(p).endsWith("isometric_ref_coast.jpg"),
});
check("ref routing: resolves existing class ref with kind", resolvedRef && resolvedRef.refName === "isometric_ref_coast.jpg" && resolvedRef.refKind === "coast");
const aliasRef = resolveClassRef({
  style: "studioghibli",
  promptClass: "LAND",
  dirs: ["D:/refs"],
  existsSync: (p) => !String(p).includes("studioghibli") && String(p).includes("ghibli_ref_land.jpg"),
});
check("ref routing: resolves alias class ref when canonical is absent", aliasRef && aliasRef.refName === "ghibli_ref_land.jpg" && aliasRef.refKind === "land");
check("ref routing: returns null when class ref absent (caller falls back)", resolveClassRef({ style: "isometric", promptClass: "LAND", dirs: ["D:/refs"], existsSync: () => false }) === null);

// ---------------------------------------------------------------------------
// Palette / linework swatch cards (input_image_1)
// ---------------------------------------------------------------------------
check("swatch: four kinds", ISO3D_SWATCH_KINDS.join(",") === "land,coast,forest,water");
check("swatch: palette covers every style x kind with valid hex", ISO3D_STYLES.every((s) => ISO3D_SWATCH_KINDS.every((k) => {
  const p = iso3dSwatchPalette(s, k);
  return p.length >= 8 && p.every((h) => /^#[0-9a-f]{6}$/i.test(h));
})));
check("swatch: water palette leads with the prompt water hex", ISO3D_STYLES.every((s) => iso3dSwatchPalette(s, "water")[0] === ISO3D_WATER_HEX[s] && iso3dSwatchPalette(s, "coast").includes(ISO3D_WATER_HEX[s])));
check("swatch: land palette carries no water hex", ISO3D_STYLES.every((s) => !iso3dSwatchPalette(s, "land").includes(ISO3D_WATER_HEX[s])));
check("swatch: stable file name", iso3dSwatchName("isometric", "land") === "iso3d_swatch_isometric_land.png");
for (const style of ISO3D_STYLES) {
  for (const kind of ISO3D_SWATCH_KINDS) {
    const svg = renderIso3dSwatchSvg(style, kind);
    const rects = (svg.match(/<rect /g) || []).length;
    check(`swatch svg ${style}/${kind}`, svg.startsWith("<svg") && svg.includes('width="512"') && svg.includes("</svg>") && !/<text/i.test(svg) && rects === 1 + iso3dSwatchPalette(style, kind).length, `rects=${rects}`);
  }
}
check("swatch svg: deterministic", renderIso3dSwatchSvg("cyberpunk", "coast") === renderIso3dSwatchSvg("cyberpunk", "coast"));
const hexLuma = (h) => { const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16); return 0.299 * r + 0.587 * g + 0.114 * b; };
const palLuma = (p) => p.reduce((s, h) => s + hexLuma(h), 0) / p.length;
check("swatch cyberpunk: light card background and dark ink", renderIso3dSwatchSvg("cyberpunk", "land").includes('fill="#cfd5dc"') && renderIso3dSwatchSvg("cyberpunk", "land").includes('stroke="#1b2430"'));
check("swatch cyberpunk: lightened land/forest/coast palettes stay readable", palLuma(iso3dSwatchPalette("cyberpunk", "land")) >= 115 && palLuma(iso3dSwatchPalette("cyberpunk", "forest")) >= 110 && palLuma(iso3dSwatchPalette("cyberpunk", "coast")) >= 105, String(palLuma(iso3dSwatchPalette("cyberpunk", "land")).toFixed(1)));
check("swatch cyberpunk: land palette carries accent chips but not the water hex", iso3dSwatchPalette("cyberpunk", "land").includes("#ffaa2b") && iso3dSwatchPalette("cyberpunk", "land").includes("#ff3385") && !iso3dSwatchPalette("cyberpunk", "land").includes(ISO3D_WATER_HEX.cyberpunk));

// ---------------------------------------------------------------------------
// Deterministic water composite (lib/iso3d_water_composite.mjs)
// ---------------------------------------------------------------------------
const baySrc = makeRgb(BEIGE);
paintRect(baySrc, 0, 192, 256, 256, CYAN); // bottom 4 block rows = 25% source water
const bayMasks = buildIso3dSourceMasks(baySrc, G);
check("water composite: source bay mask covers bottom rows", bayMasks.waterMask.data[(15) * G + 8] === 255 && bayMasks.waterMask.data[8] === 0);
const beigeRender = makeRgb(BEIGE);
for (const style of ISO3D_STYLES) {
  const comp = compositeIso3dWaterRgb({ renderRgb: beigeRender, sourceRgb: baySrc, style, grid: G });
  const after = analyzeIso3dRgb(comp.rgb, { grid: G, style });
  check(`water composite: ${style} paints a dropped bay`, comp.applied === true && comp.stats.targetSource === "style-hex" && comp.stats.paintedFrac > 0.2 && comp.stats.filledPixels === 0, `painted=${comp.stats.paintedFrac} src=${comp.stats.targetSource}`);
  check(`water composite: ${style} painted water reads as style water`, after.waterFrac > 0.2 && Math.abs(after.waterFrac - 0.25) < 0.02, `wf=${after.waterFrac.toFixed(3)}`);
  check(`water composite: ${style} target colour sits in the style envelope`, pixelIsStyleWater(style, ...comp.stats.targetRgb) === true, comp.stats.targetRgb.join(","));
  const g = evaluateIso3dGate({
    renderRgb: comp.rgb,
    sourceWaterFrac: 0.25,
    sourceWaterVerified: true,
    sourceBuiltFrac: 0,
    waterMask: bayMasks.waterMask,
    builtMask: bayMasks.builtMask,
    forestFrac: 0,
    style,
    grid: G,
  });
  check(`water composite: ${style} gate passes the composited bay`, g.ok === true, g.failures.join(","));
}
const dryMasks = buildIso3dSourceMasks(makeRgb(BEIGE), G);
for (const style of ISO3D_STYLES) {
  const hex = ISO3D_WATER_HEX[style].replace(/^#/, "");
  const tone = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  const lakeRender = makeRgb(BEIGE);
  paintRect(lakeRender, 0, 0, 256, 64, tone); // invented lake in the style's own water tone on a dry tile
  const comp = compositeIso3dWaterRgb({ renderRgb: lakeRender, sourceRgb: makeRgb(BEIGE), style, grid: G });
  const after = analyzeIso3dRgb(comp.rgb, { grid: G, style });
  check(`water composite: ${style} flattens invented off-footprint water`, comp.applied === true && comp.stats.filledPixels > 0 && comp.stats.paintedPixels === 0 && after.waterFrac === 0, `filled=${comp.stats.filledPixels} wf=${after.waterFrac}`);
  const g = evaluateIso3dGate({
    renderRgb: comp.rgb,
    sourceWaterFrac: 0,
    sourceWaterVerified: false,
    sourceBuiltFrac: 0,
    waterMask: { grid: G, data: new Uint8Array(G * G) },
    builtMask: dryMasks.builtMask,
    forestFrac: 0,
    style,
    grid: G,
  });
  check(`water composite: ${style} gate passes the cleared dry tile`, g.ok === true, g.failures.join(","));
}
const noop = compositeIso3dWaterRgb({ renderRgb: makeRgb(BEIGE), sourceRgb: makeRgb(BEIGE), style: "isometric", grid: G });
check("water composite: no water source and no render water is a no-op", noop.applied === false && noop.stats.paintedPixels === 0 && noop.stats.filledPixels === 0);
const again = compositeIso3dWaterRgb({ renderRgb: beigeRender, sourceRgb: baySrc, style: "cyberpunk", grid: G });
const twice = compositeIso3dWaterRgb({ renderRgb: again.rgb, sourceRgb: baySrc, style: "cyberpunk", grid: G });
check("water composite: second pass repaints nothing new", twice.stats.filledPixels === 0 && twice.stats.paintedFrac === again.stats.paintedFrac);
// Thin source water: no block reaches the 30% water-mask floor, so the block
// mask is empty; the compositor must not erase styled pond pixels sitting on
// real source-water pixels (z15/29147_12886 dropped its 1.9% pond to 0).
const thinSrc = makeRgb(BEIGE);
for (let b = 0; b < 11; b++) paintRect(thinSrc, b * 16, 0, b * 16 + 8, 8, CYAN); // 11 blocks x 25% water
const thinMasks = buildIso3dSourceMasks(thinSrc, G);
const thinStyle = "cyberpunk";
const thinHex = ISO3D_WATER_HEX[thinStyle].replace(/^#/, "");
const thinTone = [parseInt(thinHex.slice(0, 2), 16), parseInt(thinHex.slice(2, 4), 16), parseInt(thinHex.slice(4, 6), 16)];
const thinRender = makeRgb(BEIGE);
paintRect(thinRender, 0, 0, 176, 16, thinTone); // 11 full styled blocks over the thin pond
const thinDefault = compositeIso3dWaterRgb({ renderRgb: thinRender, sourceRgb: thinSrc, style: thinStyle, grid: G });
const thinDefaultAfter = analyzeIso3dRgb(thinDefault.rgb, { grid: G, style: thinStyle });
check("water composite: thin-water fallback is off by default so dry LAND tiles are untouched", thinDefault.stats.paintedPixels === 0 && thinDefault.stats.filledPixels > 0 && thinDefaultAfter.waterFrac === 0, "painted=" + thinDefault.stats.paintedPixels + " wf=" + thinDefaultAfter.waterFrac);
const thinComp = compositeIso3dWaterRgb({ renderRgb: thinRender, sourceRgb: thinSrc, style: thinStyle, grid: G, thinWater: true });
const thinAfter = analyzeIso3dRgb(thinComp.rgb, { grid: G, style: thinStyle });
const thinSig = analyzeIso3dBlockSignature(thinComp.rgb, { style: thinStyle, grid: G });
const thinWaterFrac = 11 * 64 / 65536;
check("water composite: thin source water (empty block mask) keeps source-water pixels and flattens the rest", [...thinMasks.waterMask.data].every((v) => v === 0) && thinComp.stats.paintedPixels === 704 && thinComp.stats.filledPixels > 0 && thinAfter.waterFrac > 0 && Math.abs(thinAfter.waterFrac - thinWaterFrac) < 0.0005 && thinSig.waterBlocks === 0, `wf=${thinAfter.waterFrac} filled=${thinComp.stats.filledPixels} blocks=${thinSig.waterBlocks}`);
const thinGate = evaluateIso3dGate({
  renderRgb: thinComp.rgb,
  sourceWaterFrac: thinWaterFrac,
  sourceWaterVerified: true,
  waterMask: thinMasks.waterMask,
  builtMask: thinMasks.builtMask,
  sourceBuiltFrac: 0,
  forestFrac: 0,
  style: thinStyle,
  grid: G,
});
check("water composite: thin source water keeps a non-zero render water fraction so the water guard applies", thinGate.guard && thinGate.guard.apply === true && !thinGate.failures.some((f) => f.includes("water")), thinGate.failures.join(","));

// ---------------------------------------------------------------------------
// Global light normalization + light benchmark (lib/iso3d_lightnorm.mjs)
// ---------------------------------------------------------------------------
check("lightnorm: every style shares one mean-OKLab-L target", ISO3D_STYLES.every((s) => ISO3D_LIGHT_TARGETS[s] && ISO3D_LIGHT_TARGETS[s].meanL === ISO3D_LIGHT_TARGET_MEAN_L));
check("lightnorm: benchmark threshold is 10%", ISO3D_LIGHT_MAX_DEVIATION === 0.1);
{
  // grey ramp 20..235 across x: a synthetic tile with a real lightness spread
  const ramp = { data: Buffer.alloc(SIZE * SIZE * 3), width: SIZE, height: SIZE };
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const v = 20 + Math.round((215 * x) / (SIZE - 1));
    const i = (y * SIZE + x) * 3;
    ramp.data[i] = v; ramp.data[i + 1] = v; ramp.data[i + 2] = v;
  }
  const m0 = measureIso3dLightRgb(ramp);
  check("lightnorm: measure returns mean OKLab L in 0..1 with ordered percentiles", m0.meanL > 0.3 && m0.meanL < 0.95 && m0.p05 <= m0.p50 && m0.p50 <= m0.p95, JSON.stringify(m0));
  const nrm = normalizeIso3dLightRgb({ rgb: ramp, style: "isometric" });
  const m1 = measureIso3dLightRgb(nrm.rgb);
  check("lightnorm: normalized gradient mean L lands on the shared target", Math.abs(m1.meanL - ISO3D_LIGHT_TARGET_MEAN_L) <= 0.005, m1.meanL);
  check("lightnorm: applied true, stats agree with the measured result", nrm.applied === true && Math.abs(nrm.stats.resultMeanL - m1.meanL) <= 0.001 && nrm.stats.gainL > 1 && nrm.stats.withinTolerance === true);
  const nrm2 = normalizeIso3dLightRgb({ rgb: nrm.rgb, style: "isometric" });
  check("lightnorm: second pass is a near no-op", Math.abs(nrm2.stats.gainL - 1) <= 0.02 || nrm2.applied === false, nrm2.stats.gainL);
  // dark + bright uniform frames hit the target for every style
  const darkTile = makeRgb([60, 62, 70]);
  const brightTile = makeRgb([225, 220, 210]);
  for (const style of ISO3D_STYLES) {
    const d = normalizeIso3dLightRgb({ rgb: darkTile, style });
    const b = normalizeIso3dLightRgb({ rgb: brightTile, style });
    const dm = measureIso3dLightRgb(d.rgb).meanL, bm = measureIso3dLightRgb(b.rgb).meanL;
    check("lightnorm: " + style + " dark frame brightened to target", Math.abs(dm - ISO3D_LIGHT_TARGET_MEAN_L) <= 0.005 && d.stats.gainL > 1, dm);
    check("lightnorm: " + style + " bright frame dimmed to target", Math.abs(bm - ISO3D_LIGHT_TARGET_MEAN_L) <= 0.005 && b.stats.gainL < 1, bm);
  }
  // exposure gain keeps OKLab hue (a,b scale with L, so a/L and b/L are preserved)
  const col = makeRgb([90, 140, 200]);
  const colLab = srgbToOklab(90, 140, 200);
  const colN = normalizeIso3dLightRgb({ rgb: col, style: "rainforest" });
  const colNLab = srgbToOklab(colN.rgb.data[0], colN.rgb.data[1], colN.rgb.data[2]);
  check("lightnorm: hue ratios a/L and b/L are preserved", Math.abs(colNLab[1] / colNLab[0] - colLab[1] / colLab[0]) <= 0.01 && Math.abs(colNLab[2] / colNLab[0] - colLab[2] / colLab[0]) <= 0.01, (colNLab[1] / colNLab[0]).toFixed(3) + "/" + (colLab[1] / colLab[0]).toFixed(3));
  // strength 0 is identity
  const idr = normalizeIso3dLightRgb({ rgb: ramp, style: "isometric", strength: 0 });
  check("lightnorm: strength 0 is identity", idr.applied === false && idr.stats.gainL === 1 && Buffer.compare(Buffer.from(idr.rgb.data), Buffer.from(ramp.data)) === 0);
  // gain cap on a near-black frame
  const black = makeRgb([6, 6, 6]);
  const blk = normalizeIso3dLightRgb({ rgb: black, style: "cyberpunk" });
  check("lightnorm: near-black frame gain is capped", blk.stats.gainCapped === true && blk.stats.gainL <= 2.5, JSON.stringify({ g: blk.stats.gainL, capped: blk.stats.gainCapped }));
  // highlight clipping is counted and compensated by the refinement pass
  // dark tile with a 30% pure-white patch: white clips, the rest can still
  // reach the target inside the 2.5x L gain cap
  const half = makeRgb([60, 60, 60]);
  paintRect(half, 0, 0, SIZE, Math.round(SIZE * 0.3), [255, 255, 255]);
  const hlf = normalizeIso3dLightRgb({ rgb: half, style: "cyberpunk" });
  const hlfM = measureIso3dLightRgb(hlf.rgb).meanL;
  check("lightnorm: clipped highlights are counted and mean still reaches target", hlf.stats.clippedFrac > 0.2 && Math.abs(hlfM - ISO3D_LIGHT_TARGET_MEAN_L) <= 0.006, JSON.stringify({ clipped: hlf.stats.clippedFrac, mean: hlfM, iters: hlf.stats.iterations }));
  // unknown style is rejected
  let threw = false;
  try { normalizeIso3dLightRgb({ rgb: ramp, style: "no-such-style" }); } catch { threw = true; }
  check("lightnorm: unknown style throws", threw === true);
  // benchmark aggregation
  const good = ["studioghibli", "cyberpunk", "sinosphere", "isometric", "rainforest"].flatMap((st) => [0.718, 0.720, 0.721].map((v, k) => ({ style: st, id: st + k, meanL: v })));
  const gSum = summarizeIso3dLightRange(good);
  check("lightnorm: benchmark passes when every style stays within 10%", gSum.pass === true && gSum.stylesOk === true && gSum.sampleOk === true && gSum.failingStyles.length === 0, JSON.stringify(gSum.overall));
  check("lightnorm: relRange is (max - min) / mean", Math.abs(gSum.overall.relRange - ((0.721 - 0.718) / (good.reduce((a, s) => a + s.meanL, 0) / good.length))) < 0.001, gSum.overall.relRange);
  const bad = good.map((s) => (s.style === "cyberpunk" && s.id === "cyberpunk0" ? { ...s, meanL: 0.6 } : s));
  const bSum = summarizeIso3dLightRange(bad);
  check("lightnorm: benchmark fails the style whose range exceeds 10%", bSum.pass === false && bSum.failingStyles.length >= 1 && bSum.failingStyles.includes("cyberpunk"), JSON.stringify(bSum.failingStyles));
  check("lightnorm: a cross-style gap also fails the sample benchmark", summarizeIso3dLightRange(["studioghibli", "cyberpunk", "sinosphere", "isometric", "rainforest"].map((st) => ({ style: st, meanL: st === "cyberpunk" ? 0.5 : 0.72 }))).pass === false);
}

// ---------------------------------------------------------------------------
// CRITICAL reference pairs: original sat tile | render (lib/iso3d_pairs.mjs)
// ---------------------------------------------------------------------------
{
  const sw = 4, sh = 3;
  const mkPanel = (base) => {
    const data = Buffer.alloc(sw * sh * 3);
    for (let i = 0; i < sw * sh; i++) { data[i * 3] = base; data[i * 3 + 1] = base + 1; data[i * 3 + 2] = base + 2; }
    return { data, width: sw, height: sh };
  };
  const satP = mkPanel(10), renP = mkPanel(200);
  const pair = composeIso3dPairRgb({ satRgb: satP, renderRgb: renP });
  check("pairs: side-by-side doubles width and keeps height", pair.width === sw * 2 && pair.height === sh && pair.panelSize === sw, pair.width + "x" + pair.height);
  let leftOk = true, rightOk = true;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = (y * pair.width + x) * 3;
    const j = (y * pair.width + sw + x) * 3;
    if (pair.data[i] !== 10 || pair.data[i + 1] !== 11 || pair.data[i + 2] !== 12) leftOk = false;
    if (pair.data[j] !== 200 || pair.data[j + 1] !== 201 || pair.data[j + 2] !== 202) rightOk = false;
  }
  check("pairs: left half is the original sat tile", leftOk === true);
  check("pairs: right half is the render", rightOk === true);
  const pair2 = composeIso3dPairRgb({ satRgb: satP, renderRgb: renP });
  check("pairs: composition is deterministic", Buffer.compare(Buffer.from(pair.data), Buffer.from(pair2.data)) === 0);
  let mism = false;
  try { composeIso3dPairRgb({ satRgb: satP, renderRgb: { ...renP, width: 5 } }); } catch { mism = true; }
  check("pairs: panel size mismatch throws", mism === true);
  let miss = false;
  try { composeIso3dPairRgb({ satRgb: satP }); } catch { miss = true; }
  check("pairs: missing render throws", miss === true);
  check("pairs: default layout is two 512px panels + 30px label bar = 1024x542", ISO3D_PAIR_PANEL_SIZE === 512 && ISO3D_PAIR_LABEL_HEIGHT === 30 && ISO3D_PAIR_PANEL_SIZE * 2 === 1024 && ISO3D_PAIR_PANEL_SIZE + ISO3D_PAIR_LABEL_HEIGHT === 542);
  check("pairs: labels name the sat tile and the render", ISO3D_PAIR_LEFT_LABEL === "ORIGINAL SAT" && ISO3D_PAIR_RIGHT_LABEL === "AI RENDER" && ISO3D_PAIR_LIGHT_RIGHT_LABEL.includes("LIGHT-LEVELED"));
  const svg = pairLabelSvgString({ leftText: "z15/1_2 | ORIGINAL SAT", rightText: "AI RENDER" });
  check("pairs: label svg carries both column labels", svg.includes("z15/1_2 | ORIGINAL SAT") && svg.includes(">AI RENDER</text>") && svg.includes('width="1024"') && svg.includes('x="522"'), svg.slice(0, 120));
  const esc = pairLabelSvgString({ leftText: "<a&b>", rightText: "x" });
  check("pairs: label svg escapes xml", esc.includes("&lt;a&amp;b&gt;") && !esc.includes("<a&b>"));
  const tx = iso3dPairLabelTexts({ tileLabel: "z15/5655_13120", style: "studioghibli", rightLabel: ISO3D_PAIR_LIGHT_RIGHT_LABEL });
  check("pairs: labels carry cell id (z/x_y) and style name on both panels", tx.leftText === "z15/5655_13120 | studioghibli | ORIGINAL SAT" && tx.rightText === "z15/5655_13120 | studioghibli | AI RENDER (LIGHT-LEVELED)" && tx.id === "z15/5655_13120 | studioghibli", JSON.stringify(tx));
  const txNoStyle = iso3dPairLabelTexts({ tileLabel: "z15/1_2" });
  check("pairs: labels fall back to tile id when style is absent", txNoStyle.leftText === "z15/1_2 | ORIGINAL SAT" && txNoStyle.rightText === "z15/1_2 | AI RENDER");
  const txNone = iso3dPairLabelTexts({});
  check("pairs: labels default to panel names without id", txNone.leftText === "ORIGINAL SAT" && txNone.rightText === "AI RENDER");
}

// ---------------------------------------------------------------------------
// Dense built-fabric clause for near-saturated built tiles
// ---------------------------------------------------------------------------
check("dense clause: threshold is 0.75", DENSE_BUILT_MIN_FRAC === 0.75);
check("dense clause: text names all four corners", denseBuiltClause(99).includes("top-left, top-right, bottom-left and bottom-right corners") && denseBuiltClause(99).includes("DENSE BUILT FABRIC"));
for (const style of ISO3D_STYLES) {
  const dense = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.016, builtFrac: 0.992, strict: true });
  check("dense clause: " + style + " 99% built LAND prompt carries DENSE BUILT FABRIC", dense.ok === true && dense.prompt.includes("DENSE BUILT FABRIC") && dense.prompt.includes("top-left") && dense.prompt.includes("bottom-right corners"), dense.audit && dense.audit.failures.join(","));
  const mid = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.3, builtFrac: 0.5, strict: true });
  check("dense clause: " + style + " 50% built LAND prompt has no dense clause", mid.ok === true && !mid.prompt.includes("DENSE BUILT FABRIC"), mid.audit && mid.audit.failures.join(","));
  const coastal = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.1, forestFrac: 0.1, builtFrac: 0.85, strict: true });
  check("dense clause: " + style + " dense WATER_STYLE prompt carries it and audits ok", coastal.ok === true && coastal.prompt.includes("DENSE BUILT FABRIC"), coastal.audit && coastal.audit.failures.join(","));
}

// ---------------------------------------------------------------------------
// Bottom-right inventory-infill clause removed (hero-structure prompt bias)
// ---------------------------------------------------------------------------
for (const style of ISO3D_STYLES) {
  const midW = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2375, forestFrac: 0.2475, builtFrac: 0.4297 });
  check(`mid-density WATER_STYLE ${style}: audited ok without bottom-right infill clause`, midW.ok === true && !midW.prompt.includes("bottom-right quadrant") && !midW.prompt.includes("populate the empty interstitial ground lots") && !midW.prompt.includes("gable-roofed houses"), midW.audit.failures.join(","));
  const midL = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.43 });
  check(`mid-density LAND ${style}: dry wording avoids water words, no bottom-right infill clause, audits ok`, midL.ok === true && !midL.prompt.includes("bottom-right quadrant") && !midL.prompt.includes("gable-roofed houses") && !midL.prompt.includes("Keep the water") && !WATER_WORDS.test(midL.prompt.replace(DRY_LAND_CLAUSE, " ")), midL.audit.failures.join(","));
  const sparse = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.1 });
  check(`sparse ${style}: prompt has no bottom-right infill clause`, sparse.ok === true && !sparse.prompt.includes("bottom-right quadrant"), sparse.audit.failures.join(","));
  const dense = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.8 });
  check(`dense ${style}: prompt has no bottom-right infill clause`, dense.ok === true && !dense.prompt.includes("bottom-right quadrant"), dense.audit.failures.join(","));
}
check("inventory infill clause removed from all five styles (no bottom-right house population prompt)", ISO3D_STYLES.every((style) => {
  const p = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.5 });
  return p.ok === true && !/populate the empty interstitial ground lots/i.test(p.prompt) && !/gable-roofed houses/i.test(p.prompt);
}));
check("infill houses: style ground override only for cyberpunk", infillGroundColor("cyberpunk") && infillGroundColor("cyberpunk").join(",") === "154,163,174" && infillGroundColor("studioghibli") === null && infillGroundColor("unknown") === null);
check("infill houses: style roof palettes cover all 5 styles", ISO3D_STYLES.every((s) => Array.isArray(infillRoofPalette(s)) && infillRoofPalette(s).length >= 4) && infillRoofPalette("unknown") === null);
check("infill houses: style wall palettes cover all 5 styles", ISO3D_STYLES.every((s) => Array.isArray(infillWallPalette(s)) && infillWallPalette(s).length >= 4 && infillWallPalette(s).every((c) => c.length === 3 && c.every((v) => v >= 0 && v <= 255))) && infillWallPalette("unknown") === null);
// ---------------------------------------------------------------------------
// Deterministic candidate-house infill (bottom-right beige interstitial stamps)
// ---------------------------------------------------------------------------
check("infill houses: mid-density LAND/WATER_STYLE eligible", isInfillEligible({ cls: "WATER_STYLE", builtFrac: 0.4297, forestFrac: 0.2475 }) === true && isInfillEligible({ cls: "LAND", builtFrac: 0.3 }) === true && isInfillEligible({ cls: "LAND", builtFrac: 0.74 }) === true && isInfillEligible({ cls: "LAND", builtFrac: 0.43, forestFrac: 0.6 }) === true);
check("infill houses: sparse, dense, FOREST and WATER_ONLY not eligible", isInfillEligible({ cls: "LAND", builtFrac: 0.1 }) === false && isInfillEligible({ cls: "LAND", builtFrac: 0.8 }) === false && isInfillEligible({ cls: "FOREST", builtFrac: 0.4 }) === false && isInfillEligible({ cls: "WATER_ONLY", builtFrac: 0.4 }) === false && isInfillEligible({ cls: "LAND", builtFrac: 0.1, forestFrac: 0.6 }) === false);
const infW = 80, infH = 64;
const infBuf = Buffer.alloc(infW * infH * 3);
const infPx = (x, y, r, g, b) => { const i = (y * infW + x) * 3; infBuf[i] = r; infBuf[i + 1] = g; infBuf[i + 2] = b; };
for (let y = 0; y < infH; y++) for (let x = 0; x < infW; x++) infPx(x, y, 201, 194, 178);
for (let y = 0; y < infH; y++) for (let x = 0; x < 30; x++) infPx(x, y, 136, 168, 184);
for (let y = 0; y < infH; y++) for (let x = 60; x < infW; x++) infPx(x, y, 168, 184, 120);
for (let y = 32; y < 42; y++) for (let x = 40; x < 44; x++) infPx(x, y, 136, 152, 152);
for (let y = 40; y < 46; y++) for (let x = 44; x < 52; x++) infPx(x, y, 48, 44, 38);
for (let y = 42; y < 44; y++) for (let x = 46; x < 50; x++) infPx(x, y, 248, 232, 216);
const infRes = stampInfillHousesRgb({ data: infBuf, width: infW, height: infH, maxHouses: 3, edgeMargin: 1, searchStep: 2, nearBuiltMaxDist: 200, maxAddedFrac: 0.5 });
check("infill houses: stamps candidate houses in the bottom-right quadrant", infRes.stats.applied === true && infRes.stats.houses >= 1 && infRes.stats.houses <= 3 && infRes.stats.addedFrac > 0, JSON.stringify(infRes.stats));
check("infill houses: every stamp sits inside the bottom-right quadrant", infRes.stats.positions.every((p) => p[0] >= infW / 2 && p[1] >= infH / 2));
const infAt = (x, y) => [infRes.data[(y * infW + x) * 3], infRes.data[(y * infW + x) * 3 + 1], infRes.data[(y * infW + x) * 3 + 2]];
const infEq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
check("infill houses: water, green and road pixels untouched", infEq(infAt(10, 10), [136, 168, 184]) && infEq(infAt(70, 10), [168, 184, 120]) && infEq(infAt(41, 34), [136, 152, 152]), JSON.stringify([infAt(10, 10), infAt(70, 10), infAt(41, 34)]));
let infRoof = 0; for (let i = 0; i < infRes.data.length; i += 3) if (infRes.data[i] === 248 && infRes.data[i + 1] === 232 && infRes.data[i + 2] === 216) infRoof++;
check("infill houses: stamped roofs reuse the tile's existing roof colour", infRoof >= 8 + infRes.stats.houses * 12, String(infRoof));
const infStyle = stampInfillHousesRgb({ data: infBuf, width: infW, height: infH, style: "rainforest", maxHouses: 2, edgeMargin: 1, searchStep: 2, nearBuiltMaxDist: 200, maxAddedFrac: 0.5 });
const infPal = infillRoofPalette("rainforest");
let infStylePx = 0; for (let i = 0; i < infStyle.data.length; i += 3) { for (const c of infPal) if (infStyle.data[i] === c[0] && infStyle.data[i + 1] === c[1] && infStyle.data[i + 2] === c[2]) { infStylePx++; break; } }
check("infill houses: style stamp draws style roof palette with shaded facade", infStyle.stats.palette === "style" && infStyle.stats.style === "rainforest" && infStyle.stats.applied === true && infStylePx >= infStyle.stats.houses * 12, JSON.stringify({ houses: infStyle.stats.houses, infStylePx }));
const infWallPal = infillWallPalette("rainforest");
let infWallPx = 0; for (let i = 0; i < infStyle.data.length; i += 3) { for (const c of infWallPal) if (infStyle.data[i] === c[0] && infStyle.data[i + 1] === c[1] && infStyle.data[i + 2] === c[2]) { infWallPx++; break; } }
check("infill houses: style stamp draws style wall palette", infStyle.stats.wallPalette === "style" && infWallPx >= infStyle.stats.houses * 4, JSON.stringify({ houses: infStyle.stats.houses, infWallPx }));
const infGround = infillGroundColor("cyberpunk");
const infGRes = stampInfillHousesRgb({ data: infBuf, width: infW, height: infH, style: "cyberpunk", maxHouses: 2, edgeMargin: 1, searchStep: 2, nearBuiltMaxDist: 200, maxAddedFrac: 0.5, groundRgb: infGround });
let infGroundPx = 0; for (let i = 0; i < infGRes.data.length; i += 3) if (infGRes.data[i] === infGround[0] && infGRes.data[i + 1] === infGround[1] && infGRes.data[i + 2] === infGround[2]) infGroundPx++;
const infGAt = (x, y) => [infGRes.data[(y * infW + x) * 3], infGRes.data[(y * infW + x) * 3 + 1], infGRes.data[(y * infW + x) * 3 + 2]];
check("infill houses: ground override repaints beige ground to style grey but leaves water/green/road intact", infGRes.stats.ground === "style" && infGRes.stats.applied === true && infGRes.stats.groundPx >= infGroundPx && infGroundPx >= 100 && infEq(infGAt(10, 10), [136, 168, 184]) && infEq(infGAt(70, 10), [168, 184, 120]) && infEq(infGAt(41, 34), [136, 152, 152]) && infEq(infGAt(35, 55), infGround), JSON.stringify({ groundPx: infGroundPx, stats: infGRes.stats.groundPx, at35: infGAt(35, 55) }));
const infDetail = stampInfillHousesRgb({ data: infBuf, width: infW, height: infH, maxHouses: 2, edgeMargin: 1, searchStep: 2, nearBuiltMaxDist: 200, maxAddedFrac: 0.5, roofSizes: [[9, 7], [8, 7]], inkBandPx: 2, shadowPx: 3, facadePx: 3, highlightPx: 2, eavePx: 1, windowPx: 2, roofColors: [[100, 100, 100]], wallColors: [[200, 200, 200]], inkRgb: [48, 44, 38], windowRgb: [130, 20, 20] });
const cntRgb = (buf, c) => { let n = 0; for (let i = 0; i < buf.length; i += 3) if (buf[i] === c[0] && buf[i + 1] === c[1] && buf[i + 2] === c[2]) n++; return n; };
check("infill houses: stamp paints roof highlight, eave line, sunlit + shaded wall planes and window dots", infDetail.stats.applied === true && infDetail.stats.detail && infDetail.stats.detail.highlightPx === 2 && infDetail.stats.detail.windowPx === 2 && cntRgb(infDetail.data, [122, 122, 122]) > 0 && cntRgb(infDetail.data, [80, 80, 80]) > 0 && cntRgb(infDetail.data, [200, 200, 200]) > 0 && cntRgb(infDetail.data, [172, 172, 172]) > 0 && cntRgb(infDetail.data, [130, 20, 20]) > 0, JSON.stringify({ hi: cntRgb(infDetail.data, [122, 122, 122]), eave: cntRgb(infDetail.data, [80, 80, 80]), wall: cntRgb(infDetail.data, [200, 200, 200]), wallShade: cntRgb(infDetail.data, [172, 172, 172]), win: cntRgb(infDetail.data, [130, 20, 20]) }));
const infCap = stampInfillHousesRgb({ data: infBuf, width: infW, height: infH, maxHouses: 5, edgeMargin: 1, searchStep: 2, nearBuiltMaxDist: 200, maxAddedFrac: 0.0001 });
check("infill houses: maxAddedFrac cap skips stamps", infCap.stats.applied === false && infCap.stats.houses === 0, JSON.stringify(infCap.stats));
const infEmpty = Buffer.alloc(infW * infH * 3);
for (let i = 0; i < infEmpty.length; i += 3) { infEmpty[i] = 136; infEmpty[i + 1] = 168; infEmpty[i + 2] = 184; }
const infEmptyRes = stampInfillHousesRgb({ data: infEmpty, width: infW, height: infH, maxHouses: 3, searchStep: 2 });
check("infill houses: no beige ground -> no-op", infEmptyRes.stats.applied === false && infEmptyRes.stats.houses === 0 && infEmptyRes.stats.candidates === 0, JSON.stringify(infEmptyRes.stats));

check("ref scene detail: land and coast carry the cars + pedestrians clause, forest none, water boats",
  refSceneDetailClause("land") === REF_TRAFFIC_CLAUSE && refSceneDetailClause("coast") === REF_TRAFFIC_CLAUSE && refSceneDetailClause("water") === REF_WATER_BOATS_CLAUSE && refSceneDetailClause("forest") === "",
  JSON.stringify({ land: refSceneDetailClause("land").length, coast: refSceneDetailClause("coast").length, water: refSceneDetailClause("water").length, forest: refSceneDetailClause("forest").length }));
check("ref traffic clause: cars parallel to lane markings, contact shadows, pedestrians, sharp edges",
  /gray roads/i.test(REF_TRAFFIC_CLAUSE) && /parallel to the lane markings/i.test(REF_TRAFFIC_CLAUSE) && /cars/i.test(REF_TRAFFIC_CLAUSE) && /contact shadows/i.test(REF_TRAFFIC_CLAUSE) && /pedestrians/i.test(REF_TRAFFIC_CLAUSE) && /waterfront walkways/i.test(REF_TRAFFIC_CLAUSE) && /park paths/i.test(REF_TRAFFIC_CLAUSE) && /sharp/i.test(REF_TRAFFIC_CLAUSE) && /consistent in scale with the existing buildings/i.test(REF_TRAFFIC_CLAUSE),
  REF_TRAFFIC_CLAUSE.slice(0, 80));
check("ref water boats clause: few distinct boats, ripples, contact shadows, clear of land/bridges, no shoreline added",
  /few small, distinct boats and watercraft/i.test(REF_WATER_BOATS_CLAUSE) && /channel direction/i.test(REF_WATER_BOATS_CLAUSE) && /soft ripples/i.test(REF_WATER_BOATS_CLAUSE) && /contact shadows/i.test(REF_WATER_BOATS_CLAUSE) && /well clear of land and bridges/i.test(REF_WATER_BOATS_CLAUSE) && /Do not add any shoreline, land, pier, dock, beach, bridge, island, or horizon/i.test(REF_WATER_BOATS_CLAUSE) && /consistent in scale with the existing buildings/i.test(REF_WATER_BOATS_CLAUSE),
  REF_WATER_BOATS_CLAUSE.slice(0, 80));
// ---------------------------------------------------------------------------
// Tile life-details wording (cars/pedestrians on land, boats on water)
// ---------------------------------------------------------------------------
check("tile life: LAND clause has cars + pedestrians, no water words, built tail",
  tileLifeClause("LAND", true).includes(TILE_CARS_CLAUSE) && tileLifeClause("LAND", true).includes(TILE_PEDESTRIANS_LAND_CLAUSE) && tileLifeClause("LAND", true).includes(TILE_SHARP_TAIL_BUILT) && !WATER_WORDS.test(tileLifeClause("LAND", true)) && !/boats|watercraft/i.test(tileLifeClause("LAND", true)) && !/waterfront/i.test(tileLifeClause("LAND", true)));
check("tile life: LAND clause without buildings uses the ground tail and no built noun",
  tileLifeClause("LAND", false).includes(TILE_SHARP_TAIL_GROUND) && !BUILT_OBJECT_WORDS.test(tileLifeClause("LAND", false)) && tileLifeClause("LAND", false).includes(TILE_CARS_CLAUSE));
check("tile life: WATER_STYLE carries cars + waterfront pedestrians + boats + built tail",
  tileLifeClause("WATER_STYLE", true).includes(TILE_CARS_CLAUSE) && tileLifeClause("WATER_STYLE", true).includes(TILE_PEDESTRIANS_WATER_CLAUSE) && tileLifeClause("WATER_STYLE", true).includes(TILE_BOATS_CLAUSE) && tileLifeClause("WATER_STYLE", true).includes(TILE_SHARP_TAIL_BUILT) && /waterfront walkways/.test(tileLifeClause("WATER_STYLE", true)) && /parallel to the lane markings/.test(tileLifeClause("WATER_STYLE", true)) && /shoreline and channel direction/.test(tileLifeClause("WATER_STYLE", true)) && /soft ripples and contact shadows/.test(tileLifeClause("WATER_STYLE", true)) && /kept well clear of land and bridges/.test(tileLifeClause("WATER_STYLE", true)));
check("tile life: WATER_ONLY boats only, no land object noun, ground tail",
  tileLifeClause("WATER_ONLY", false).includes(TILE_BOATS_CLAUSE) && tileLifeClause("WATER_ONLY", false).includes(TILE_SHARP_TAIL_GROUND) && !LAND_OBJECT_WORDS.test(tileLifeClause("WATER_ONLY", false)) && !/cars|pedestrians/i.test(tileLifeClause("WATER_ONLY", false)));
check("tile life: FOREST empty", tileLifeClause("FOREST", false) === "");
{
  const sparseLand = buildIso3dPrompt({ style: "studioghibli", promptClass: "LAND", waterFrac: 0, forestFrac: 0.06, builtFrac: 0.1 });
  const midLand = buildIso3dPrompt({ style: "studioghibli", promptClass: "LAND", waterFrac: 0, forestFrac: 0.1, builtFrac: 0.3 });
  const sparseCoast = buildIso3dPrompt({ style: "cyberpunk", promptClass: "WATER_STYLE", waterFrac: 0.2, forestFrac: 0.1, builtFrac: 0.1 });
  const waterOnly = buildIso3dPrompt({ style: "cyberpunk", promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0 });
  check("tile life: sparse built LAND/WATER_STYLE prompts omit the life clause, mid built keeps it, WATER_ONLY keeps boats",
    sparseLand.ok && !sparseLand.prompt.includes(TILE_CARS_CLAUSE) && !sparseLand.prompt.includes(TILE_PEDESTRIANS_LAND_CLAUSE)
    && sparseCoast.ok && !sparseCoast.prompt.includes(TILE_CARS_CLAUSE) && !sparseCoast.prompt.includes(TILE_BOATS_CLAUSE)
    && midLand.ok && midLand.prompt.includes(TILE_CARS_CLAUSE) && midLand.prompt.includes(TILE_PEDESTRIANS_LAND_CLAUSE)
    && waterOnly.ok && waterOnly.prompt.includes(TILE_BOATS_CLAUSE),
    [sparseLand.audit.failures.join(","), sparseCoast.audit.failures.join(","), midLand.audit.failures.join(",")].join("|"));
}
for (const style of ISO3D_STYLES) {
  const tLand = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.1, builtFrac: 0.5 });
  const tCoast = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2, forestFrac: 0.1, builtFrac: 0.5 });
  const tWater = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0 });
  const tForest = buildIso3dPrompt({ style, promptClass: "FOREST", waterFrac: 0, forestFrac: 0.7, builtFrac: 0.05 });
  check("tile life " + style + ": class prompts carry the class-safe life clause",
    tLand.ok && tLand.prompt.includes(TILE_CARS_CLAUSE) && !tLand.prompt.includes(TILE_BOATS_CLAUSE)
    && tCoast.ok && tCoast.prompt.includes(TILE_CARS_CLAUSE) && tCoast.prompt.includes(TILE_BOATS_CLAUSE)
    && tWater.ok && tWater.prompt.includes(TILE_BOATS_CLAUSE) && !tWater.prompt.includes(TILE_CARS_CLAUSE)
    && tForest.ok && !tForest.prompt.includes(TILE_CARS_CLAUSE) && !tForest.prompt.includes(TILE_BOATS_CLAUSE),
    [...tLand.audit.failures, ...tCoast.audit.failures, ...tWater.audit.failures, ...tForest.audit.failures].join(","));
}
// Boat preservation inside the source water footprint (compositeIso3dWaterRgb)
const boatStyle = "cyberpunk";
const boatHex = ISO3D_WATER_HEX[boatStyle].replace(/^#/, "");
const boatTone = [parseInt(boatHex.slice(0, 2), 16), parseInt(boatHex.slice(2, 4), 16), parseInt(boatHex.slice(4, 6), 16)];
check("water composite: style hex reads as style water", pixelIsStyleWater(boatStyle, boatTone[0], boatTone[1], boatTone[2]) === true, boatTone.join(","));
const boatSrc = makeRgb(BEIGE);
paintRect(boatSrc, 0, 192, 256, 256, CYAN);
const bayWaterRender = makeRgb(BEIGE);
paintRect(bayWaterRender, 0, 192, 256, 256, boatTone);
paintRect(bayWaterRender, 120, 220, 132, 225, [40, 40, 50]);
const boatComp = compositeIso3dWaterRgb({ renderRgb: bayWaterRender, sourceRgb: boatSrc, style: boatStyle, grid: G });
const boatAt = (rgb, x, y) => { const i = (y * 256 + x) * 3; return [rgb.data[i], rgb.data[i + 1], rgb.data[i + 2]]; };
const boatEq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
check("water composite: small interior boat blob inside the source footprint is preserved",
  boatComp.stats.boatsPreserved >= 1 && boatComp.stats.boatPixels >= 60 && boatEq(boatAt(boatComp.rgb, 125, 222), [40, 40, 50]) && boatEq(boatAt(boatComp.rgb, 60, 240), boatTone), JSON.stringify(boatComp.stats));
const boatOff = compositeIso3dWaterRgb({ renderRgb: bayWaterRender, sourceRgb: boatSrc, style: boatStyle, grid: G, preserveBoats: false });
check("water composite: preserveBoats false repaints the boat", boatOff.stats.boatsPreserved === 0 && !boatEq(boatAt(boatOff.rgb, 125, 222), [40, 40, 50]) && pixelIsStyleWater(boatStyle, ...boatAt(boatOff.rgb, 125, 222)), JSON.stringify(boatOff.stats));
const shoreRender = makeRgb(BEIGE);
paintRect(shoreRender, 0, 192, 256, 256, boatTone);
paintRect(shoreRender, 120, 193, 132, 197, [40, 40, 50]);
const shoreComp = compositeIso3dWaterRgb({ renderRgb: shoreRender, sourceRgb: boatSrc, style: boatStyle, grid: G });
check("water composite: shore-touching blob is repainted, not preserved", shoreComp.stats.boatsPreserved === 0 && !boatEq(boatAt(shoreComp.rgb, 125, 195), [40, 40, 50]) && pixelIsStyleWater(boatStyle, ...boatAt(shoreComp.rgb, 125, 195)), JSON.stringify(shoreComp.stats));
const greenBlobRender = makeRgb(BEIGE);
paintRect(greenBlobRender, 0, 192, 256, 256, boatTone);
paintRect(greenBlobRender, 120, 220, 132, 225, [70, 150, 70]);
const greenBlobComp = compositeIso3dWaterRgb({ renderRgb: greenBlobRender, sourceRgb: boatSrc, style: boatStyle, grid: G });
check("water composite: green interior blob is not preserved as a boat", greenBlobComp.stats.boatsPreserved === 0, JSON.stringify(greenBlobComp.stats));
// ---------------------------------------------------------------------------
// Deterministic park-tree infill (--infill-trees)
// ---------------------------------------------------------------------------
check("infill trees: built LAND/WATER_STYLE with parkland green eligible; sparse rural, FOREST, WATER_ONLY, low green not",
  isInfillTreeEligible({ cls: "LAND", forestFrac: PARK_TREE_MIN_COVER, builtFrac: 0.3 }) === true && isInfillTreeEligible({ cls: "WATER_STYLE", forestFrac: 0.2475, builtFrac: 0.4297 }) === true && isInfillTreeEligible({ cls: "LAND", forestFrac: 0.134, builtFrac: 0.762 }) === true && isInfillTreeEligible({ cls: "LAND", forestFrac: 0.064, builtFrac: 0.031 }) === false && isInfillTreeEligible({ cls: "LAND", forestFrac: 0.049, builtFrac: 0.5 }) === false && isInfillTreeEligible({ cls: "FOREST", forestFrac: 0.7, builtFrac: 0.5 }) === false && isInfillTreeEligible({ cls: "WATER_ONLY", forestFrac: 0.2, builtFrac: 0.5 }) === false && isInfillTreeEligible({ cls: "LAND", forestFrac: 0, builtFrac: 0.5 }) === false && isInfillTreeEligible({ cls: "LAND", forestFrac: 0.2 }) === false);
check("infill trees: canopy + blossom palettes cover the styles as designed", ISO3D_STYLES.every((s) => Array.isArray(infillCanopyPalette(s)) && infillCanopyPalette(s).length >= 4) && infillBlossomPalette("rainforest").length >= 2 && infillBlossomPalette("cyberpunk") === null && infillCanopyPalette("unknown") === null);
const trW = 96, trH = 80;
const trBuf = Buffer.alloc(trW * trH * 3);
const trPx = (buf, x, y, r, g, b) => { const i = (y * trW + x) * 3; buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; };
for (let y = 0; y < trH; y++) for (let x = 0; x < trW; x++) trPx(trBuf, x, y, 201, 194, 178);
for (let y = 0; y < trH; y++) for (let x = 0; x < 12; x++) trPx(trBuf, x, y, 136, 168, 184);
for (let y = 8; y < 72; y++) for (let x = 24; x < 88; x++) trPx(trBuf, x, y, 168, 184, 120);
const trRes = stampInfillTreesRgb({ data: trBuf, width: trW, height: trH, style: "rainforest", maxTrees: 6, edgeMargin: 1, searchStep: 2, waterMarginPx: 4, maxAddedFrac: 0.6, canopySizes: [[8, 8], [10, 10]], blossomEvery: 2 });
check("infill trees: stamps candidate canopies inside the green park", trRes.stats.applied === true && trRes.stats.trees >= 1 && trRes.stats.trees <= 6 && trRes.stats.palette === "style" && trRes.stats.positions.every((p) => p[0] >= 24 && p[0] + p[2] <= 88 && p[1] >= 8 && p[1] + p[3] <= 72), JSON.stringify({ trees: trRes.stats.trees, positions: trRes.stats.positions }));
const trAt = (buf, x, y) => [buf[(y * trW + x) * 3], buf[(y * trW + x) * 3 + 1], buf[(y * trW + x) * 3 + 2]];
const trEq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
check("infill trees: water and beige ground untouched", trEq(trAt(trRes.data, 5, 40), [136, 168, 184]) && trEq(trAt(trRes.data, 18, 40), [201, 194, 178]));
const trCan = infillCanopyPalette("rainforest"), trBlo = infillBlossomPalette("rainforest");
let trCanPx = 0, trBloPx = 0, trInkPx = 0;
for (let i = 0; i < trRes.data.length; i += 3) {
  const c = [trRes.data[i], trRes.data[i + 1], trRes.data[i + 2]];
  if (trCan.some((p) => trEq(c, p))) trCanPx++;
  if (trBlo.some((p) => trEq(c, p))) trBloPx++;
  if (trEq(c, [48, 44, 38])) trInkPx++;
}
check("infill trees: style canopy palette, ink ring, shadow and rainforest blossom dots drawn", trRes.stats.blossoms === "style" && trCanPx >= 80 && trBloPx >= 2 && trInkPx >= 20, JSON.stringify({ trCanPx, trBloPx, trInkPx }));
const trBuf2 = Buffer.from(trBuf);
for (let y = 0; y < trH; y++) for (let x = 12; x < 24; x++) trPx(trBuf2, x, y, 168, 184, 120);
const trRes2 = stampInfillTreesRgb({ data: trBuf2, width: trW, height: trH, style: "isometric", maxTrees: 4, edgeMargin: 1, searchStep: 2, waterMarginPx: 4, maxAddedFrac: 0.6, canopySizes: [[8, 8]] });
check("infill trees: no canopy planted within waterMarginPx of water", trRes2.stats.applied === true && trRes2.stats.positions.every((p) => p[0] - 1 >= 16), JSON.stringify(trRes2.stats.positions));
const trCap = stampInfillTreesRgb({ data: trBuf, width: trW, height: trH, maxTrees: 5, edgeMargin: 1, searchStep: 2, maxAddedFrac: 0.0001 });
check("infill trees: maxAddedFrac cap skips stamps", trCap.stats.applied === false && trCap.stats.trees === 0);
const trEmpty = Buffer.alloc(trW * trH * 3);
for (let i = 0; i < trEmpty.length; i += 3) { trEmpty[i] = 136; trEmpty[i + 1] = 168; trEmpty[i + 2] = 184; }
const trEmptyRes = stampInfillTreesRgb({ data: trEmpty, width: trW, height: trH, maxTrees: 3, searchStep: 2 });
check("infill trees: no green parkland -> no-op", trEmptyRes.stats.applied === false && trEmptyRes.stats.trees === 0 && trEmptyRes.stats.candidates === 0);
// ---------------------------------------------------------------------------
// Cross-style consistency gate (C1) + style-neutral count lock
// ---------------------------------------------------------------------------
check("consistency limits: tight defaults exported", ISO3D_CONSISTENCY_LIMITS.maxStructureSpread === 0.08 && ISO3D_CONSISTENCY_LIMITS.maxGreenSpread === 0.12 && ISO3D_CONSISTENCY_LIMITS.maxWaterSpread === 0.10 && ISO3D_CONSISTENCY_LIMITS.minStructureIoU === 0.5 && ISO3D_CONSISTENCY_LIMITS.minGreenIoU === 0.5 && ISO3D_CONSISTENCY_LIMITS.minWaterIoU === 0.5 && ISO3D_CONSISTENCY_LIMITS.maxCentroidShiftBlocks === 3);
check("count lock: four class clauses exported and style-neutral", ISO3D_CLASSES.every((c) => typeof COUNT_LOCK_CLAUSES[c] === "string" && COUNT_LOCK_CLAUSES[c].startsWith("COUNT LOCK:")) && /COUNT LOCK: keep the exact number/i.test(countLockClause("LAND")));
check("count lock: LAND/FOREST clauses avoid water words and built nouns", !WATER_WORDS.test(countLockClause("LAND")) && !BUILT_OBJECT_WORDS.test(countLockClause("LAND")) && !WATER_WORDS.test(countLockClause("FOREST")) && !BUILT_OBJECT_WORDS.test(countLockClause("FOREST")));
check("count lock: WATER_ONLY clause avoids land objects and built nouns", !LAND_OBJECT_WORDS.test(countLockClause("WATER_ONLY")) && !BUILT_OBJECT_WORDS.test(countLockClause("WATER_ONLY")));
check("count lock: WATER_STYLE clause avoids built nouns", !BUILT_OBJECT_WORDS.test(countLockClause("WATER_STYLE")));
for (const style of ISO3D_STYLES) {
  const land = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.1, builtFrac: 0.5 });
  const emptyLand = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.01, builtFrac: 0.005 });
  const forest = buildIso3dPrompt({ style, promptClass: "FOREST", waterFrac: 0, forestFrac: 0.7, builtFrac: 0 });
  const coast = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.15, forestFrac: 0.1, builtFrac: 0.5 });
  const water = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0 });
  check(`count lock ${style}: every class prompt audits ok and carries its class lock`,
    land.ok && land.prompt.includes(COUNT_LOCK_CLAUSES.LAND)
    && emptyLand.ok && emptyLand.prompt.includes(COUNT_LOCK_CLAUSES.LAND)
    && forest.ok && forest.prompt.includes(COUNT_LOCK_CLAUSES.FOREST)
    && coast.ok && coast.prompt.includes(COUNT_LOCK_CLAUSES.WATER_STYLE)
    && water.ok && water.prompt.includes(COUNT_LOCK_CLAUSES.WATER_ONLY),
    [...land.audit.failures, ...emptyLand.audit.failures, ...forest.audit.failures, ...coast.audit.failures, ...water.audit.failures].join(","));
}
const STYLE_DENSITY_WORDS = /\b(clean street grids?|lush green|lush emerald|lush parks?|dense tropical|vines|asphalt|highways?|round top-down circular)\b/i;
check("style surfaces: density / architecture nouns removed from built, empty and sparse tables", ISO3D_STYLES.every((style) =>
  !STYLE_DENSITY_WORDS.test(ISO3D_SURFACES[style].built) && !STYLE_DENSITY_WORDS.test(ISO3D_SURFACES[style].empty) && !STYLE_DENSITY_WORDS.test(ISO3D_SPARSE_SURFACES[style])));
function paintGreenChecker(rgb, bx0, by0, bx1, by1) {
  const B = SIZE / G;
  for (let by = by0; by < by1; by++) {
    for (let bx = bx0; bx < bx1; bx++) {
      for (let y = by * B; y < (by + 1) * B; y++) {
        for (let x = bx * B; x < (bx + 1) * B; x++) {
          const c = ((x + y) % 2) ? [70, 132, 72] : [110, 162, 84];
          const i = (y * rgb.width + x) * 3;
          rgb.data[i] = c[0]; rgb.data[i + 1] = c[1]; rgb.data[i + 2] = c[2];
        }
      }
    }
  }
}
function geometryRgb(withExtraStructure = false, withExtraGreen = false) {
  const rgb = makeRgb(BEIGE);
  paintChecker(rgb, 1, 1, 4, 4);
  paintGreenChecker(rgb, 10, 10, 13, 13);
  if (withExtraStructure) paintChecker(rgb, 6, 1, 14, 4);
  if (withExtraGreen) paintGreenChecker(rgb, 1, 9, 9, 13);
  return rgb;
}
const baseGeometry = geometryRgb();
check("consistency: block signature uses the 16x16 grid used by the batch gate", analyzeIso3dBlockSignature(baseGeometry, { style: "isometric" }).grid === 16 && analyzeIso3dBlockSignature(baseGeometry, { style: "isometric" }).structureBlocks === 9 && analyzeIso3dBlockSignature(baseGeometry, { style: "isometric" }).greenBlocks === 9);
const identicalRenders = ISO3D_STYLES.map((style) => ({ style, seed: 42, renderRgb: geometryRgb() }));
const cPass = evaluateIso3dConsistency({ tile: "t-identical", renders: identicalRenders });
check("consistency: identical geometry across five styles passes with zero spread and IoU 1", cPass.ok === true && cPass.metrics.structureSpread === 0 && cPass.metrics.greenSpread === 0 && cPass.metrics.structureIoU === 1 && cPass.metrics.greenIoU === 1 && cPass.metrics.structureCentroidShift === 0 && cPass.metrics.greenCentroidShift === 0, cPass.failures.join(","));
const structureDiverged = ISO3D_STYLES.map((style) => ({ style, seed: 42, renderRgb: style === "cyberpunk" ? geometryRgb(true, false) : geometryRgb() }));
const cStruct = evaluateIso3dConsistency({ tile: "t-structure", renders: structureDiverged });
check("consistency: one style adding structure blocks fails spread + IoU + centroid", cStruct.ok === false && cStruct.failures.some((f) => f.startsWith("C1-structure-spread:")) && cStruct.failures.some((f) => f.startsWith("C1-structure-iou:")) && cStruct.failures.some((f) => f.startsWith("C1-structure-centroid:")), cStruct.failures.join(","));
const greenDiverged = ISO3D_STYLES.map((style) => ({ style, seed: 42, renderRgb: style === "rainforest" ? geometryRgb(false, true) : geometryRgb() }));
const cGreen = evaluateIso3dConsistency({ tile: "t-green", renders: greenDiverged });
check("consistency: one style adding canopy blocks fails green spread + IoU + centroid", cGreen.ok === false && cGreen.failures.some((f) => f.startsWith("C1-green-spread:")) && cGreen.failures.some((f) => f.startsWith("C1-green-iou:")) && cGreen.failures.some((f) => f.startsWith("C1-green-centroid:")), cGreen.failures.join(","));
const missingRenders = ISO3D_STYLES.filter((s) => s !== "isometric").map((style) => ({ style, seed: 42, renderRgb: geometryRgb() }));
const cMissing = evaluateIso3dConsistency({ tile: "t-missing", renders: missingRenders });
check("consistency: missing style fails", cMissing.ok === false && cMissing.failures.includes("C1-missing-style:isometric"), cMissing.failures.join(","));
const seedRenders = ISO3D_STYLES.map((style, i) => ({ style, seed: i === 0 ? 42 : 43, renderRgb: geometryRgb() }));
const cSeed = evaluateIso3dConsistency({ tile: "t-seed", renders: seedRenders });
check("consistency: differing seeds fail", cSeed.ok === false && cSeed.failures.some((f) => f.startsWith("C1-seed-mismatch:")), cSeed.failures.join(","));
// Benchmark gates: all previous overture20 gates aggregated against >=90% targets
check("benchmark gates: three prior gate targets are 90% each", ISO3D_BENCHMARK_GATE_TARGETS.perCellGatePassRate === 0.9 && ISO3D_BENCHMARK_GATE_TARGETS.lightNormalizeRate === 0.9 && ISO3D_BENCHMARK_GATE_TARGETS.consistencyTileRate === 0.9);
const bgResults = (gatePass, lightPass, total) => Array.from({ length: total }, (_, i) => ({
  tile: "t" + i, style: ISO3D_STYLES[i % 5], ok: true,
  gate: { ok: i < gatePass, failures: i < gatePass ? [] : ["S3-built-growth:0.700>0.582"] },
  lightNormalize: i < lightPass ? { withinTolerance: true } : { withinTolerance: false },
}));
const bgPass = evaluateIso3dBenchmarkGates({ results: bgResults(19, 20, 20), consistency: { summary: { tiles: 20, passed: 19 }, tiles: [{ tile: "t3", ok: false, failures: ["C1-structure-spread:0.200>0.08"] }] } });
check("benchmark gates: 19/20 gate, 20/20 light and 19/20 consistency pass all three >= 90% targets", bgPass.ok === true && bgPass.perCellGate.ok === true && bgPass.perCellGate.rate === 0.95 && bgPass.lightNormalize.ok === true && bgPass.lightNormalize.rate === 1 && bgPass.consistency.ok === true && bgPass.consistency.rate === 0.95 && bgPass.perCellGate.failures.length === 1 && bgPass.consistency.failures.length === 1, JSON.stringify(bgPass).slice(0, 300));
const bgGateFail = evaluateIso3dBenchmarkGates({ results: bgResults(17, 20, 20), consistency: { summary: { tiles: 20, passed: 20 }, tiles: [] } });
check("benchmark gates: gate PASS below 90% fails the overall gate", bgGateFail.ok === false && bgGateFail.perCellGate.ok === false && bgGateFail.perCellGate.rate === 0.85 && bgGateFail.lightNormalize.ok === true && bgGateFail.consistency.ok === true && bgGateFail.perCellGate.failures.length === 3, JSON.stringify(bgGateFail.perCellGate).slice(0, 200));
const bgConsFail = evaluateIso3dBenchmarkGates({ results: bgResults(20, 20, 20), consistency: { summary: { tiles: 20, passed: 17 }, tiles: [] } });
check("benchmark gates: consistency below 90% fails the overall gate", bgConsFail.ok === false && bgConsFail.perCellGate.ok === true && bgConsFail.consistency.ok === false && bgConsFail.consistency.rate === 0.85);
const bgLightFail = evaluateIso3dBenchmarkGates({ results: bgResults(20, 17, 20), consistency: { summary: { tiles: 20, passed: 20 }, tiles: [] } });
check("benchmark gates: light-normalize tolerance below 90% fails the overall gate", bgLightFail.ok === false && bgLightFail.lightNormalize.applicable === true && bgLightFail.lightNormalize.ok === false && bgLightFail.lightNormalize.rate === 0.85 && bgLightFail.lightNormalize.failures.length === 3);
const bgNoLight = evaluateIso3dBenchmarkGates({ results: bgResults(20, 0, 20).map((r) => ({ ...r, lightNormalize: undefined })), consistency: { summary: { tiles: 20, passed: 20 } } });
check("benchmark gates: light gate is not applicable when light-normalize was not run", bgNoLight.ok === true && bgNoLight.lightNormalize.applicable === false && bgNoLight.lightNormalize.ok === true && bgNoLight.lightNormalize.rate === null);
const bgNoCons = evaluateIso3dBenchmarkGates({ results: bgResults(20, 20, 20), consistency: null });
check("benchmark gates: consistency gate is not applicable without a consistency block", bgNoCons.ok === true && bgNoCons.consistency.applicable === false && bgNoCons.consistency.ok === true);
const bgEmpty = evaluateIso3dBenchmarkGates({ results: [], consistency: null });
check("benchmark gates: empty results fail closed", bgEmpty.ok === false && bgEmpty.cells === 0 && bgEmpty.perCellGate.ok === false);

const waterRenders = (extraStyle = null) => ISO3D_STYLES.map((style) => {
  const rgb = makeRgb(BEIGE);
  const hex = ISO3D_WATER_HEX[style].replace(/^#/, "");
  const c = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  paintRect(rgb, 0, 192, 256, 256, c);
  if (style === extraStyle) paintRect(rgb, 0, 0, 192, 128, c);
  return { style, seed: 42, renderRgb: rgb };
});
const cWater = evaluateIso3dConsistency({ tile: "t-water", renders: waterRenders(), hasWater: true });
check("consistency: identical water footprints pass water spread/IoU", cWater.ok === true && cWater.metrics.waterSpread === 0 && cWater.metrics.waterIoU === 1, cWater.failures.join(","));
const cWaterBad = evaluateIso3dConsistency({ tile: "t-water-bad", renders: waterRenders("cyberpunk"), hasWater: true });
check("consistency: extra water footprint fails water spread/IoU", cWaterBad.ok === false && cWaterBad.failures.some((f) => f.startsWith("C1-water-spread:")) && cWaterBad.failures.some((f) => f.startsWith("C1-water-iou:")), cWaterBad.failures.join(","));
check("consistency: water geometry ignored on dry tiles", evaluateIso3dConsistency({ tile: "t-dry", renders: waterRenders("cyberpunk"), hasWater: false }).ok === true);
const detSource = makeRgb(BEIGE);
paintChecker(detSource, 5, 5, 7, 7);
paintChecker(detSource, 10, 10, 12, 12);
const detMasks = buildIso3dSourceMasks(detSource, G);
const detSplit = classifySourceBuiltBlocks({ rgb: detSource, builtMask: detMasks.builtMask, grid: G });
const detRenders = ISO3D_STYLES.map((style) => {
  const det = renderIso3dDeterministicRgb({ rgb: detSource, style, builtMask: detSplit.builtMask, treeMask: detSplit.treeMask, waterMask: detMasks.waterMask, grid: G, size: 256 });
  return { style, seed: 42, renderRgb: { data: Buffer.from(det.data), width: det.width, height: det.height } };
});
const cDet = evaluateIso3dConsistency({ tile: "t-det", renders: detRenders });
check("consistency: deterministic renderer five styles agree on geometry", cDet.ok === true && cDet.metrics.structureIoU === 1, cDet.failures.join(",") + " " + JSON.stringify(cDet.metrics.perStyle));
check("style transfer: defaults exported", ISO3D_STYLE_TRANSFER_DEFAULTS.grid === 16 && ISO3D_STYLE_TRANSFER_DEFAULTS.maxFixPasses >= 1);
const stIdentityBase = geometryRgb();
const stIdentity = transferIso3dStyleRgb({ baseRgb: stIdentityBase, baseStyle: "isometric", targetStyle: "isometric" });
check("style transfer: same base and target style is an identity no-op", stIdentity.applied === false && stIdentity.stats.applied === false && stIdentity.width === stIdentityBase.width && stIdentity.data.length === stIdentityBase.data.length && stIdentity.data.every((v, i) => v === stIdentityBase.data[i]));
let stMissingThrew = false;
try { transferIso3dStyleRgb({ baseRgb: null, baseStyle: "isometric", targetStyle: "cyberpunk" }); } catch { stMissingThrew = true; }
check("style transfer: missing baseRgb throws", stMissingThrew);
let stUnknownThrew = false;
try { transferIso3dStyleRgb({ baseRgb: stIdentityBase, baseStyle: "isometric", targetStyle: "not-a-style" }); } catch { stUnknownThrew = true; }
check("style transfer: unknown target style throws", stUnknownThrew);
const stBase = detRenders.find((s) => s.style === "isometric").renderRgb;
const stBaseSig = analyzeIso3dBlockSignature(stBase, { style: "isometric", grid: G });
const stRenders = [{ style: "isometric", seed: 42, renderRgb: stBase }];
let stAllMatched = true;
let stMasksLocked = true;
for (const style of ISO3D_STYLES.filter((s) => s !== "isometric")) {
  const tr = transferIso3dStyleRgb({ baseRgb: stBase, baseStyle: "isometric", targetStyle: style, grid: G });
  if (!tr.applied || !tr.stats.matched || tr.stats.mismatches !== 0 || tr.width !== stBase.width || tr.height !== stBase.height) stAllMatched = false;
  const trRgb = { data: Buffer.from(tr.data), width: tr.width, height: tr.height };
  const sig = analyzeIso3dBlockSignature(trRgb, { style, grid: G });
  for (let i = 0; i < G * G; i++) {
    if (!!sig.structure[i] !== !!stBaseSig.structure[i] || !!sig.green[i] !== !!stBaseSig.green[i] || !!sig.water[i] !== !!stBaseSig.water[i]) stMasksLocked = false;
  }
  stRenders.push({ style, seed: 42, renderRgb: trRgb });
}
check("style transfer: all four target styles match base signature", stAllMatched);
check("style transfer: structure/green/water block masks locked across styles", stMasksLocked);
const stConsistency = evaluateIso3dConsistency({ tile: "t-style-transfer", renders: stRenders });
check("style transfer: five styles pass consistency gate with IoU 1", stConsistency.ok === true && stConsistency.metrics.structureIoU === 1 && stConsistency.metrics.greenIoU === 1, stConsistency.failures.join(","));
check("style transfer: zero structure spread across derived styles", stConsistency.metrics.structureSpread === 0 && stConsistency.metrics.greenSpread === 0, JSON.stringify(stConsistency.metrics));
let stPostCalls = 0;
const stPost = transferIso3dStyleRgb({
  baseRgb: stBase, baseStyle: "isometric", targetStyle: "cyberpunk", grid: G,
  postProcess: (rgb) => {
    stPostCalls++;
    const d = Buffer.alloc(rgb.data.length);
    for (let i = 0; i < d.length; i += 3) { d[i] = 200; d[i + 1] = 195; d[i + 2] = 180; }
    return { data: d, width: rgb.width, height: rgb.height };
  },
});
const stPostSig = analyzeIso3dBlockSignature({ data: Buffer.from(stPost.data), width: stPost.width, height: stPost.height }, { style: "cyberpunk", grid: G });
let stPostLocked = true;
for (let i = 0; i < G * G; i++) {
  if (!!stPostSig.structure[i] !== !!stBaseSig.structure[i] || !!stPostSig.green[i] !== !!stBaseSig.green[i] || !!stPostSig.water[i] !== !!stBaseSig.water[i]) stPostLocked = false;
}
check("style transfer: postProcess runs before signature repair and the result is re-locked to the base classes", stPostCalls === 1 && stPost.stats.matched === true && stPost.stats.mismatches === 0 && stPostLocked, "calls=" + stPostCalls + " mismatches=" + stPost.stats.mismatches + " locked=" + stPostLocked);
// ---------------------------------------------------------------------------
// Photographic surface pipeline (lib/iso3d_photo.mjs + photoreal prompt vocabulary)
// ---------------------------------------------------------------------------
check("photo: defaults and five per-style split-tone grades exported", ISO3D_PHOTO_DEFAULTS.grainAmplitude > 0 && ISO3D_PHOTO_DEFAULTS.grainFine > 0 && ISO3D_PHOTO_DEFAULTS.aoStrength > 0 && ISO3D_PHOTO_DEFAULTS.shadowStrength > 0 && ISO3D_PHOTO_DEFAULTS.hillshadeStrength > 0 && ISO3D_PHOTO_DEFAULTS.curbStrength > 0 && ISO3D_PHOTO_DEFAULTS.outlineBlurAlpha > 0 && ISO3D_PHOTO_DEFAULTS.sunAzimuthDeg === 315 && ISO3D_STYLES.every((s) => { const gr = ISO3D_PHOTO_GRADES[s]; return gr && gr.shadowCoolB < 0 && gr.shadowCoolA <= 0 && gr.highlightWarmB > 0 && gr.highlightWarmA >= 0 && gr.microContrast > 0 && gr.rolloff > 0; }));

const phPlate = makeRgb(BEIGE);
paintRect(phPlate, 0, 220, 256, 256, CYAN);
paintRect(phPlate, 96, 96, 160, 160, [70, 66, 60]);
const phMask = new Uint8Array(SIZE * SIZE);
for (let y = 96; y < 160; y++) for (let x = 96; x < 160; x++) phMask[y * SIZE + x] = 255;
const phEnh = enhanceIso3dInputSurfaceRgb({ rgb: phPlate, featureMask: phMask, seed: 1234 });
const phEnh2 = enhanceIso3dInputSurfaceRgb({ rgb: phPlate, featureMask: phMask, seed: 1234 });
const phEnh3 = enhanceIso3dInputSurfaceRgb({ rgb: phPlate, featureMask: phMask, seed: 9999 });
let phMean0 = 0, phMean1 = 0;
for (let i = 0; i < SIZE * SIZE; i++) {
  phMean0 += 0.299 * phPlate.data[i * 3] + 0.587 * phPlate.data[i * 3 + 1] + 0.114 * phPlate.data[i * 3 + 2];
  phMean1 += 0.299 * phEnh.data[i * 3] + 0.587 * phEnh.data[i * 3 + 1] + 0.114 * phEnh.data[i * 3 + 2];
}
check("photo: plate enhancement adds zero-mean micro-texture, AO, shadow and hillshade bands", phEnh.stats.applied === true && phEnh.stats.grainFrac > 0.5 && phEnh.stats.meanAbsGrainDelta > 0.5 && phEnh.stats.meanAbsGrainDelta < 10 && phEnh.stats.featurePixels === 4096 && phEnh.stats.aoPixels > 0 && phEnh.stats.shadowPixels > 0 && phEnh.stats.hillPixels > 0 && Math.abs(phMean1 - phMean0) / (SIZE * SIZE) < 2, JSON.stringify(phEnh.stats));
check("photo: plate enhancement is deterministic per seed and seed-sensitive", phEnh2.data.equals(phEnh.data) && !phEnh3.data.equals(phEnh.data));
check("photo: water pixels are protected from texture and shading", phPlate.data[((240 * SIZE) + 10) * 3] === CYAN[0] && phEnh.data[((240 * SIZE) + 10) * 3] === CYAN[0] && phEnh.data[((240 * SIZE) + 10) * 3 + 1] === CYAN[1] && phEnh.data[((240 * SIZE) + 10) * 3 + 2] === CYAN[2] && phEnh.stats.waterPixels === 9216);

// Shared vegetation hint (proxy cue plate): opt-in muted olive patches/dots on non-building margins
check("photo: vegetation hint defaults are off, subtle and olive-toned", ISO3D_PHOTO_DEFAULTS.vegetationHint === false && ISO3D_PHOTO_DEFAULTS.vegetationHintStrength > 0 && ISO3D_PHOTO_DEFAULTS.vegetationHintStrength <= 0.5 && ISO3D_PHOTO_DEFAULTS.vegetationHintColor[1] > ISO3D_PHOTO_DEFAULTS.vegetationHintColor[0] && ISO3D_PHOTO_DEFAULTS.vegetationHintColor[1] > ISO3D_PHOTO_DEFAULTS.vegetationHintColor[2]);
const vhIn = makeRgb(BEIGE);
paintRect(vhIn, 60, 60, 180, 180, [58, 54, 48]);
paintRect(vhIn, 0, 238, 256, 244, [120, 118, 114]);
paintRect(vhIn, 200, 0, 256, 40, CYAN);
const vhInMask = new Uint8Array(SIZE * SIZE);
for (let y = 60; y < 180; y++) for (let x = 60; x < 180; x++) vhInMask[y * SIZE + x] = 255;
const vhNoMask = injectIso3dVegetationHintRgb({ rgb: vhIn, featureMask: null, seed: 77 });
check("photo: vegetation hint is a data-unchanged no-op without a feature mask", vhNoMask.stats.applied === false && vhNoMask.stats.reason === "no-feature-mask" && vhNoMask.data.equals(vhIn.data));
const vhDirect = injectIso3dVegetationHintRgb({ rgb: vhIn, featureMask: vhInMask, seed: 77 });
const vhDirect2 = injectIso3dVegetationHintRgb({ rgb: vhIn, featureMask: vhInMask, seed: 77 });
const vhDirectOther = injectIso3dVegetationHintRgb({ rgb: vhIn, featureMask: vhInMask, seed: 78 });
check("photo: vegetation hint scatters subtle patches and dots near footprints/roads", vhDirect.stats.applied === true && vhDirect.stats.patches > 0 && vhDirect.stats.dots > 0 && vhDirect.stats.hintPixels > 0 && vhDirect.stats.maxMix <= ISO3D_PHOTO_DEFAULTS.vegetationHintStrength + 0.001 && vhDirect.stats.meanMix < ISO3D_PHOTO_DEFAULTS.vegetationHintStrength && vhDirect.stats.hintFrac > 0 && vhDirect.stats.hintFrac < 0.8 && vhDirect.stats.bandPx >= 3 && vhDirect.stats.cell >= 6, JSON.stringify(vhDirect.stats));
check("photo: vegetation hint is deterministic per seed and seed-sensitive", vhDirect2.data.equals(vhDirect.data) && vhDirect2.stats.seed === vhDirect.stats.seed && vhDirectOther.stats.seed !== vhDirect.stats.seed && !vhDirectOther.data.equals(vhDirect.data));
let vhFeatureChanged = 0, vhWaterChanged = 0, vhFarChanged = 0, vhTintPixels = 0, vhGreenShift = 0;
for (let p = 0; p < SIZE * SIZE; p++) {
  const x = p % SIZE, y = (p / SIZE) | 0, i = p * 3;
  const changed = vhDirect.data[i] !== vhIn.data[i] || vhDirect.data[i + 1] !== vhIn.data[i + 1] || vhDirect.data[i + 2] !== vhIn.data[i + 2];
  if (vhInMask[p] && changed) vhFeatureChanged++;
  if (x >= 200 && y < 40 && changed) vhWaterChanged++;
  if (x < 25 && y < 25 && changed) vhFarChanged++;
  if (!vhInMask[p] && changed) { vhTintPixels++; vhGreenShift += (vhDirect.data[i + 1] - vhDirect.data[i]) - (vhIn.data[i + 1] - vhIn.data[i]); }
}
check("photo: vegetation hint leaves building footprints, water and far open ground untouched", vhFeatureChanged === 0 && vhWaterChanged === 0 && vhFarChanged === 0 && vhTintPixels > 0, JSON.stringify({ vhFeatureChanged, vhWaterChanged, vhFarChanged, vhTintPixels }));
check("photo: vegetation hint tints margins olive-green (green-red balance shifts toward foliage)", vhTintPixels > 0 && vhGreenShift / vhTintPixels > 3, (vhGreenShift / Math.max(1, vhTintPixels)).toFixed(2));
const vhOff = enhanceIso3dInputSurfaceRgb({ rgb: vhIn, featureMask: vhInMask, seed: 1234 });
const vhOn = enhanceIso3dInputSurfaceRgb({ rgb: vhIn, featureMask: vhInMask, seed: 1234, options: { vegetationHint: true } });
const vhOn2 = enhanceIso3dInputSurfaceRgb({ rgb: vhIn, featureMask: vhInMask, seed: 1234, options: { vegetationHint: true } });
check("photo: enhanced plate runs the vegetation hint only when opted in", vhOff.stats.vegetationHint.applied === false && vhOn.stats.vegetationHint.applied === true && vhOn.stats.vegetationHint.hintPixels > 0 && vhOn2.data.equals(vhOn.data), JSON.stringify(vhOn.stats.vegetationHint));
let vhEnhFeatureChanged = 0;
for (let y = 60; y < 180; y++) for (let x = 60; x < 180; x++) { const i = (y * SIZE + x) * 3; if (vhOn.data[i] !== vhOff.data[i] || vhOn.data[i + 1] !== vhOff.data[i + 1] || vhOn.data[i + 2] !== vhOff.data[i + 2]) vhEnhFeatureChanged++; }
check("photo: enhanced plate vegetation hint never alters footprint pixels", vhEnhFeatureChanged === 0, "changed=" + vhEnhFeatureChanged);

const phAvgL = (rgb, x0, y0, x1, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * rgb.width + x) * 3; s += 0.299 * rgb.data[i] + 0.587 * rgb.data[i + 1] + 0.114 * rgb.data[i + 2]; n++; } return s / n; };
const phRight = phAvgL(phEnh, 161, 110, 165, 150);
const phLeft = phAvgL(phEnh, 91, 110, 95, 150);
const phBottom = phAvgL(phEnh, 110, 161, 150, 165);
const phTop = phAvgL(phEnh, 110, 91, 150, 95);
const phFar = phAvgL(phEnh, 200, 20, 240, 60);
const phFar0 = phAvgL(phPlate, 200, 20, 240, 60);
check("photo: AO, cast shadow and hillshade darken ground on the lower-right side of footprints", phRight < phLeft - 4 && phBottom < phTop - 4 && Math.abs(phFar - phFar0) < 6, JSON.stringify({ right: +phRight.toFixed(1), left: +phLeft.toFixed(1), bottom: +phBottom.toFixed(1), top: +phTop.toFixed(1), far: +phFar.toFixed(1), far0: +phFar0.toFixed(1) }));

const phOutline = makeRgb(BEIGE);
paintRect(phOutline, 40, 100, 200, 103, [20, 20, 20]);
const phOutlineEnh = enhanceIso3dInputSurfaceRgb({ rgb: phOutline, featureMask: null, seed: 1234 });
check("photo: hard dark outline edges are softened toward local blur while the core stays dark", phOutlineEnh.stats.softenedPixels > 0 && phOutlineEnh.stats.featurePixels > 0 && phAvgL(phOutlineEnh, 98, 100, 102, 101) > phAvgL(phOutline, 98, 100, 102, 101) + 8 && phAvgL(phOutlineEnh, 98, 101, 102, 102) < 40, JSON.stringify({ soft: phOutlineEnh.stats.softenedPixels, topBefore: +phAvgL(phOutline, 98, 100, 102, 101).toFixed(1), topAfter: +phAvgL(phOutlineEnh, 98, 100, 102, 101).toFixed(1) }));
const phDerived = deriveIso3dPhotoFeatureMask({ rgb: phOutline, builtBlockMask: null, grid: G });
check("photo: derived feature mask finds dark building cores from the input plate", phDerived.pixels === 480 && phDerived.threshold === 64 && phDerived.mask[101 * SIZE + 100] === 1 && phDerived.mask[5 * SIZE + 5] === 0, JSON.stringify({ pixels: phDerived.pixels, threshold: phDerived.threshold }));

const phRoad = makeRgb(BEIGE);
paintRect(phRoad, 30, 120, 226, 150, [120, 120, 120]);
const phRoadEnh = enhanceIso3dInputSurfaceRgb({ rgb: phRoad, featureMask: null, seed: 1234 });
check("photo: road curb AO gently darkens ground beside neutral grey roads and leaves the road interior flat", phRoadEnh.stats.curbPixels > 0 && phAvgL(phRoadEnh, 126, 152, 130, 154) < phAvgL(phRoad, 126, 152, 130, 154) - 0.5 && Math.abs(phAvgL(phRoadEnh, 100, 134, 160, 136) - phAvgL(phRoad, 100, 134, 160, 136)) < 8, JSON.stringify({ curb: phRoadEnh.stats.curbPixels, edge0: +phAvgL(phRoad, 126, 152, 130, 154).toFixed(2), edge1: +phAvgL(phRoadEnh, 126, 152, 130, 154).toFixed(2) }));

const phBands = makeRgb([128, 128, 128]);
paintRect(phBands, 0, 0, 86, 256, [70, 70, 70]);
paintRect(phBands, 170, 0, 256, 256, [230, 230, 230]);
const phGrade = gradeIso3dPhotoRgb({ rgb: phBands, style: "isometric", strength: 1 });
const phGrade2 = gradeIso3dPhotoRgb({ rgb: phBands, style: "isometric", strength: 1 });
const phPx = (data, x, y) => { const i = (y * SIZE + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
const phS0 = phPx(phBands.data, 10, 128), phS1 = phPx(phGrade.data, 10, 128);
const phM0 = phPx(phBands.data, 128, 128), phM1 = phPx(phGrade.data, 128, 128);
const phH0 = phPx(phBands.data, 240, 128), phH1 = phPx(phGrade.data, 240, 128);
const phCoolDelta = (phS1[2] - phS1[0]) - (phS0[2] - phS0[0]);
const phWarmDelta = (phH1[0] - phH1[2]) - (phH0[0] - phH0[2]);
const phMidDelta = Math.abs(phM1[2] - phM0[2]) + Math.abs(phM1[0] - phM0[0]);
check("photo: grade cools shadows, warms highlights and leaves mid-tones near neutral", phGrade.applied === true && phCoolDelta > 3 && phWarmDelta > 3 && phMidDelta <= 4 && phMidDelta < phCoolDelta && phMidDelta < phWarmDelta && Math.abs(phGrade.stats.meanLAfter - phGrade.stats.meanLBefore) < 0.01, JSON.stringify({ phS1, phM1, phH1, cool: phCoolDelta, warm: phWarmDelta, mid: phMidDelta }));
const phConst = gradeIso3dPhotoRgb({ rgb: makeRgb([128, 128, 128]), style: "isometric" });
check("photo: grade is deterministic and a constant image is an unchanged identity", phGrade2.data.equals(phGrade.data) && phConst.stats.changedPixels === 0 && phConst.stats.microContrastPixels === 0 && phConst.stats.meanLBefore === phConst.stats.meanLAfter);
const phWaterGrade = (() => { const w = makeRgb(BEIGE); paintRect(w, 180, 180, 256, 256, CYAN); return gradeIso3dPhotoRgb({ rgb: w, style: "isometric" }); })();
check("photo: grade skips style-water pixels", phWaterGrade.stats.waterSkipped > 0 && phWaterGrade.stats.changedPixels < SIZE * SIZE && Math.abs(phWaterGrade.stats.meanLAfter - phWaterGrade.stats.meanLBefore) < 0.01);
const phRef = refineIso3dDetailRgb({ rgb: phBands, style: "isometric", strength: 0.5 });
const phRef0 = refineIso3dDetailRgb({ rgb: phBands, style: "isometric", strength: 0 });
check("photo: detail refinement changes local clarity while preserving mean luminance", phRef.applied === true && phRef.stats.changedPixels > 0 && Math.abs(phRef.stats.meanLAfter - phRef.stats.meanLBefore) < 0.005 && phRef0.applied === false);
const stGraded = transferIso3dStyleRgb({ baseRgb: stBase, baseStyle: "isometric", targetStyle: "studioghibli", grid: G });
const stUngraded = transferIso3dStyleRgb({ baseRgb: stBase, baseStyle: "isometric", targetStyle: "studioghibli", grid: G, applyGrade: false });
check("style transfer: grades each derived style once before signature repair and can be disabled", stGraded.stats.photoGrade && stGraded.stats.photoGrade.applied === true && stUngraded.stats.photoGrade === null && stGraded.stats.matched === true && stUngraded.stats.matched === true && Array.from(stGraded.data).some((v, i) => v !== stUngraded.data[i]));

check("photoreal: aerial clause carries physical material and lighting cues, forbids vector/ink/plastic tells and avoids buzzwords", /aerial drone orthophoto/i.test(PHOTOREAL_AERIAL_CLAUSE) && /late-afternoon sunlight/i.test(PHOTOREAL_AERIAL_CLAUSE) && /physically based matte materials/i.test(PHOTOREAL_AERIAL_CLAUSE) && /ambient occlusion/i.test(PHOTOREAL_AERIAL_CLAUSE) && /blue-grey sky fill/i.test(PHOTOREAL_AERIAL_CLAUSE) && /warmer sunlit planes/i.test(PHOTOREAL_AERIAL_CLAUSE) && /lens roll-off/i.test(PHOTOREAL_AERIAL_CLAUSE) && /no flat vector fills/i.test(PHOTOREAL_AERIAL_CLAUSE) && /no black outlines/i.test(PHOTOREAL_AERIAL_CLAUSE) && /no plastic sheen/i.test(PHOTOREAL_AERIAL_CLAUSE) && !/lifelike|realistic|detailed|hyper-sharp|\b8k\b/i.test(PHOTOREAL_AERIAL_CLAUSE));
check("photoreal: style tokens are photographic and keep each style palette identity", ISO3D_STYLES.every((s) => /photograph/i.test(ISO3D_PHOTO_STYLE_TOKENS[s]) && !/illustration|pixel-art|pixel art/i.test(ISO3D_PHOTO_STYLE_TOKENS[s])) && /bright overcast-daylight Cyberpunk aerial photograph/i.test(ISO3D_PHOTO_STYLE_TOKENS.cyberpunk) && ISO3D_PHOTO_STYLE_TOKENS.isometric.includes("terracotta") && ISO3D_PHOTO_STYLE_TOKENS.studioghibli.includes("plaster") && ISO3D_PHOTO_STYLE_TOKENS.sinosphere.includes("imperial-gold") && ISO3D_PHOTO_STYLE_TOKENS.rainforest.includes("emerald foliage"));
check("photoreal: material clauses cover built land, empty land, forest and water", /terracotta tile/i.test(PHOTOREAL_LAND_MATERIAL_CLAUSE) && /standing-seam metal/i.test(PHOTOREAL_LAND_MATERIAL_CLAUSE) && /HVAC/i.test(PHOTOREAL_LAND_MATERIAL_CLAUSE) && /weathered asphalt/i.test(PHOTOREAL_LAND_MATERIAL_CLAUSE) && /hedgerows/i.test(PHOTOREAL_LAND_MATERIAL_CLAUSE) && PHOTOREAL_EMPTY_LAND_MATERIAL_CLAUSE.length > 40 && PHOTOREAL_FOREST_MATERIAL_CLAUSE.length > 40 && PHOTOREAL_WATER_MATERIAL_CLAUSE.length > 40 && photorealClause({ cls: "LAND", hasBuilt: true }) === PHOTOREAL_AERIAL_CLAUSE + " " + PHOTOREAL_LAND_MATERIAL_CLAUSE && photorealClause({ cls: "LAND", hasBuilt: false }) === PHOTOREAL_AERIAL_CLAUSE + " " + PHOTOREAL_EMPTY_LAND_MATERIAL_CLAUSE && photorealClause({ cls: "FOREST", hasBuilt: false }) === PHOTOREAL_AERIAL_CLAUSE + " " + PHOTOREAL_FOREST_MATERIAL_CLAUSE && photorealClause({ cls: "WATER_ONLY", hasBuilt: false }) === PHOTOREAL_AERIAL_CLAUSE + " " + PHOTOREAL_WATER_MATERIAL_CLAUSE);
check("photoreal: builder embeds the aerial + matching material clause on every class and avoids abstract buzzwords", ISO3D_STYLES.every((style) => {
  const landB = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0.25, builtFrac: 0.43 });
  const landE = buildIso3dPrompt({ style, promptClass: "LAND", waterFrac: 0, forestFrac: 0, builtFrac: 0.01 });
  const forest = buildIso3dPrompt({ style, promptClass: "FOREST", waterFrac: 0, forestFrac: 0.7, builtFrac: 0 });
  const coast = buildIso3dPrompt({ style, promptClass: "WATER_STYLE", waterFrac: 0.2375, forestFrac: 0.2475, builtFrac: 0.4297 });
  const water = buildIso3dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0 });
  const all = [landB, landE, forest, coast, water];
  const bad = all.some((b) => !b.ok || !b.prompt.includes(PHOTOREAL_AERIAL_CLAUSE) || /lifelike|realistic|detailed|hyper-sharp|\b8k\b/i.test(b.prompt));
  return !bad && landB.prompt.includes(PHOTOREAL_LAND_MATERIAL_CLAUSE) && landE.prompt.includes(PHOTOREAL_EMPTY_LAND_MATERIAL_CLAUSE) && forest.prompt.includes(PHOTOREAL_FOREST_MATERIAL_CLAUSE) && coast.prompt.includes(PHOTOREAL_WATER_MATERIAL_CLAUSE) && water.prompt.includes(PHOTOREAL_WATER_MATERIAL_CLAUSE) && landB.prompt.includes(ISO3D_PHOTO_STYLE_TOKENS[style]);
}), "photoreal clause missing from a class prompt");

// ---------------------------------------------------------------------------
// Geometry-proxy pre-pass (footprint router, proxy raster, QA fallback)
// ---------------------------------------------------------------------------
check("proxy: defaults exported with sparse router and min pixel floor", ISO3D_PROXY_DEFAULTS.maxBuilt > 0.08 && ISO3D_PROXY_DEFAULTS.maxBuilt <= 0.5 && ISO3D_PROXY_DEFAULTS.minSideOut >= 16 && ISO3D_PROXY_DEFAULTS.boxGap >= 1 && PROXY_NEUTRAL_PALETTE.ink.every((v) => v > 8));
const prSource = makeRgb(BEIGE);
const prFoot = [[20, 20, 4, 4], [60, 30, 4, 4], [100, 50, 3, 3], [150, 70, 5, 4], [40, 120, 4, 4], [90, 150, 3, 3]];
for (const [fx, fy, fw, fh] of prFoot) paintRect(prSource, fx, fy, fx + fw, fy + fh, [25, 25, 25]);
// gray road line: luma ~92 > building threshold 64, so it is not a footprint
paintRect(prSource, 0, 200, 256, 204, [95, 92, 86]);
const prDet = detectIso3dFootprints({ rgb: prSource, builtMask: null, grid: G });
check("proxy: detector finds only dark building cores, not gray roads", prDet.footprints.length === prFoot.length && prDet.stats.groundLuma === 194 && prDet.threshold === 64 && prDet.darkMask[(201 * 256) + 10] === 0, JSON.stringify(prDet.stats));
check("proxy: router routes sparse sub-threshold LAND and rejects dense/FOREST", routeIso3dProxy({ cls: "LAND", builtFrac: 0.2, footprintStats: prDet.stats }).sparse === true && routeIso3dProxy({ cls: "LAND", builtFrac: 0.8, footprintStats: prDet.stats }).reason === "dense-built" && routeIso3dProxy({ cls: "FOREST", builtFrac: 0.2, footprintStats: prDet.stats }).sparse === false && routeIso3dProxy({ cls: "LAND", builtFrac: 0.2, footprintStats: { footprints: 2, smallShare: 1 } }).reason === "few-footprints");
const prPlan = planIso3dProxyPolygons({ footprints: prDet.footprints, sourceWidth: 256, sourceHeight: 256, size: 256, options: { minSideOut: 16 } });
check("proxy: plan makes one integer polygon per footprint with min pixel floor", prPlan.polygons.length === prFoot.length && prPlan.stats.remainingOverlaps === 0 && prPlan.polygons.every((p) => Number.isInteger(p.x0) && Number.isInteger(p.y0) && Number.isInteger(p.bodyW) && Number.isInteger(p.bodyH) && p.bodyW >= 16 && p.bodyH >= 16 && p.sh >= 1 && p.sh < Math.min(p.bodyW, p.bodyH)), JSON.stringify(prPlan.stats));
const prProxy = rasterizeIso3dProxyRgb({ polygons: prPlan.polygons, width: 256, height: 256 });
const prMask = rasterizeIso3dProxyMask({ polygons: prPlan.polygons, width: 256, height: 256 });
const prVerify = verifyIso3dProxyRaster({ proxyRgb: prProxy, polygons: prPlan.polygons, width: 256, height: 256 });
check("proxy: every source footprint maps to a distinct non-black polygon with zero merged neighbours", prVerify.ok === true && prVerify.componentCount === prFoot.length && prVerify.distinctComponents === prFoot.length && prVerify.mergedNeighbors === 0 && prVerify.extraComponents === 0 && prVerify.unmappedFootprints === 0, JSON.stringify(prVerify));
check("proxy: background is pure black and polygons are non-black", prProxy.data[(250 * 256 + 250) * 3] === 0 && prProxy.data[(250 * 256 + 250) * 3 + 1] === 0 && prProxy.data[(250 * 256 + 250) * 3 + 2] === 0 && prProxy.stats.nonBlackPx > 0);
let prMaskCount = 0;
for (let i = 0; i < prMask.data.length; i++) if (prMask.data[i] === 255) prMaskCount++;
const prBodyArea = prPlan.polygons.reduce((s, p) => s + p.bodyW * p.bodyH, 0);
check("proxy: building_mask channel covers exactly the polygon bodies", prMaskCount === prBodyArea && prMask.width === 256 && prMask.height === 256, prMaskCount + " vs " + prBodyArea);
const prPlate = composeIso3dProxyInputRgb({ sourceRgb: prSource, footprints: prDet.footprints, proxyRgb: prProxy, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, sourceWidth: 256, sourceHeight: 256, groundLuma: prDet.groundLuma, options: { darkLuma: prDet.threshold } });
const prPlateShaded = composeIso3dProxyInputRgb({ sourceRgb: prSource, footprints: prDet.footprints, proxyRgb: prProxy, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, sourceWidth: 256, sourceHeight: 256, groundLuma: prDet.groundLuma, options: { darkLuma: prDet.threshold, mode: "shaded" } });
const prLuma = (rgb, x, y) => { const i = (y * 256 + x) * 3; return 0.299 * rgb.data[i] + 0.587 * rgb.data[i + 1] + 0.114 * rgb.data[i + 2]; };
// cue plate: flat low-contrast roof tint + thin ridge/eave lines inside each footprint, no shaded walls/ink slabs
let prBodyMin = 255, prBodyMax = 0, prRidgeCount = 0;
const prDeltas = [];
for (const p of prPlan.polygons) {
  for (let y = p.y0; y < p.y0 + p.bodyH; y++) for (let x = p.x0; x < p.x0 + p.bodyW; x++) {
    const l = prLuma(prPlate, x, y);
    if (l < prBodyMin) prBodyMin = l;
    if (l > prBodyMax) prBodyMax = l;
    const d = Math.abs(l - prLuma(prSource, x, y));
    prDeltas.push(d);
    if (l < prLuma(prSource, x, y) - 25) prRidgeCount++;
  }
}
prDeltas.sort((a, b) => a - b);
const prMedianDelta = prDeltas[Math.floor(prDeltas.length / 2)];
const prMeanDelta = prDeltas.reduce((a, b) => a + b, 0) / prDeltas.length;
const prPoly0 = prPlan.polygons[0];
const prPlatePx = ((prPoly0.y0 + 6) * 256 + (prPoly0.x0 + 6)) * 3;
check("proxy: cue plate keeps footprints low-contrast inside the mask and leaves far ground unchanged", prPlate.stats.mode === "cue" && prPlate.stats.stampedPx > 0 && prPlate.stats.ridgePx > 0 && prPlate.stats.linePx > 0 && prBodyMin > 95 && prBodyMax <= 255 && prMedianDelta >= 2 && prMedianDelta <= 12 && prMeanDelta <= 40 && prRidgeCount > 0 && prPlate.data[(240 * 256 + 240) * 3] === BEIGE[0], JSON.stringify({ ...prPlate.stats, min: prBodyMin, max: prBodyMax, medianDelta: +prMedianDelta.toFixed(2), meanDelta: +prMeanDelta.toFixed(2), ridgePx: prRidgeCount }));
check("proxy: cue plate does not copy pre-shaded proxy slab pixels (shaded mode kept for fallback/compat)", prPlate.stats.mode === "cue" && prPlate.data[prPlatePx] !== prProxy.data[prPlatePx] && prPlateShaded.stats.mode === "shaded" && prPlateShaded.stats.stampedPx === prProxy.stats.nonBlackPx, JSON.stringify({ cue: prPlate.data[prPlatePx], proxy: prProxy.data[prPlatePx] }));
// interior roof-detail QA: flat ground and literal proxy slab copies fail; articulated roofs pass
const prDetailFlat = evaluateIso3dRoofDetail({ renderRgb: makeRgb(BEIGE), polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
const prDetailCopy = evaluateIso3dRoofDetail({ renderRgb: prProxy, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
check("proxy QA: flat render fails the interior roof-detail check", prDetailFlat.ok === false && prDetailFlat.boxesWithDetail === 0 && prDetailFlat.detailFraction === 0, JSON.stringify({ ok: prDetailFlat.ok, frac: prDetailFlat.detailFraction }));
check("proxy QA: literal proxy slab copy fails the interior roof-detail check despite recall 1.0", prDetailCopy.ok === false && prDetailCopy.boxesWithDetail === 0 && prDetailCopy.meanEdgeBins < 3, JSON.stringify({ ok: prDetailCopy.ok, frac: prDetailCopy.detailFraction, bins: prDetailCopy.meanEdgeBins, ent: prDetailCopy.meanEdgeEntropy }));
const prArt = makeRgb(BEIGE);
for (const p of prPlan.polygons) {
  const inset = Math.max(3, Math.min(6, Math.round(Math.min(p.bodyW, p.bodyH) * 0.15)));
  for (let y = p.y0 + inset; y < p.y0 + p.bodyH - inset; y++) {
    for (let x = p.x0 + inset; x < p.x0 + p.bodyW - inset; x++) {
      const i = (y * 256 + x) * 3;
      const cx = p.x0 + p.bodyW / 2, cy = p.y0 + p.bodyH / 2;
      const d1 = (x - cx) + (y - cy), d2 = (x - cx) - (y - cy);
      let c = d1 > 0 ? [196, 168, 136] : [168, 140, 112];
      if (Math.abs(d1) < 1.2) c = [64, 52, 46];
      else if (Math.abs(d2) < 1.2) c = [96, 82, 70];
      const n = ((x * 7 + y * 13 + p.index * 29) % 17) - 8;
      prArt.data[i] = Math.max(0, Math.min(255, c[0] + n));
      prArt.data[i + 1] = Math.max(0, Math.min(255, c[1] + n));
      prArt.data[i + 2] = Math.max(0, Math.min(255, c[2] + n));
    }
  }
}
const prDetailArt = evaluateIso3dRoofDetail({ renderRgb: prArt, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
check("proxy QA: articulated pitched roofs pass the interior roof-detail check", prDetailArt.ok === true && prDetailArt.boxesWithDetail === prPlan.polygons.length && prDetailArt.meanEdgeBins >= 3 && prDetailArt.meanEdgeEntropy >= 1.2, JSON.stringify({ ok: prDetailArt.ok, frac: prDetailArt.detailFraction, bins: prDetailArt.meanEdgeBins, ent: prDetailArt.meanEdgeEntropy }));
// close-neighbour footprints stay distinct (gap-limited floor)
const prClose = makeRgb(BEIGE);
paintRect(prClose, 100, 100, 104, 104, [25, 25, 25]);
paintRect(prClose, 116, 100, 120, 104, [25, 25, 25]);
const prCloseDet = detectIso3dFootprints({ rgb: prClose, builtMask: null, grid: G });
const prClosePlan = planIso3dProxyPolygons({ footprints: prCloseDet.footprints, sourceWidth: 256, sourceHeight: 256, size: 256, options: { minSideOut: 20 } });
const prCloseProxy = rasterizeIso3dProxyRgb({ polygons: prClosePlan.polygons, width: 256, height: 256 });
const prCloseVerify = verifyIso3dProxyRaster({ proxyRgb: prCloseProxy, polygons: prClosePlan.polygons, width: 256, height: 256 });
check("proxy: gap-limited floor keeps close neighbours as distinct polygons", prCloseDet.footprints.length === 2 && prCloseVerify.ok === true && prCloseVerify.mergedNeighbors === 0 && prCloseVerify.componentCount === 2, JSON.stringify({ plan: prClosePlan.stats, verify: prCloseVerify }));
// QA presence + fallback on a flat render
const prFlat = makeRgb(BEIGE);
const prPresence0 = evaluateIso3dProxyPresence({ renderRgb: prFlat, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
check("proxy: flat render reports all footprint boxes omitted", prPresence0.total === prFoot.length && prPresence0.presentCount === 0 && prPresence0.omittedCount === prFoot.length && prPresence0.footprintRecall === 0, JSON.stringify(prPresence0));
const prEdge0 = computeIso3dEdgeOverlap({ renderRgb: prFlat, mask: prMask.data, maskWidth: 256, maskHeight: 256 });
check("proxy: flat render has zero contour/edge overlap", prEdge0.recall === 0 && prEdge0.contourPixels > 0);
const prFb = applyIso3dProxyFallback({ renderRgb: prFlat, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, presence: prPresence0, style: "isometric", anchorRgb: prFlat });
const prFbRgb = { data: Buffer.from(prFb.data), width: 256, height: 256 };
const prPresence1 = evaluateIso3dProxyPresence({ renderRgb: prFbRgb, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
const prEdge1 = computeIso3dEdgeOverlap({ renderRgb: prFbRgb, mask: prMask.data, maskWidth: 256, maskHeight: 256 });
check("proxy: fallback composites every omitted box with LAB mean/std matching", prFb.applied === true && prFb.stats.boxesFixed === prFoot.length && prFb.stats.labMatchedPixels > 0 && prFb.stats.labAnchorPixels > 0 && Array.isArray(prFb.stats.labAnchorMean), JSON.stringify(prFb.stats));
check("proxy: fallback restores footprint recall and edge overlap", prPresence1.footprintRecall === 1 && prPresence1.omittedCount === 0 && prEdge1.recall > 0.5, JSON.stringify({ recall: prPresence1.footprintRecall, edge: prEdge1.recall }));
const prPresenceOk = evaluateIso3dProxyPresence({ renderRgb: prFbRgb, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
const prFb2 = applyIso3dProxyFallback({ renderRgb: prFbRgb, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 266, presence: prPresenceOk, style: "isometric" });
check("proxy: fallback is a no-op once every box is present", prPresenceOk.footprintRecall === 1 && prFb2.applied === false && prFb2.stats.boxesFixed === 0);
check("proxy: LAB conversion round-trips within 2 units", [rgbToLab(201, 194, 178), rgbToLab(70, 84, 104), rgbToLab(36, 44, 48)].every((lab) => { const rgb = labToRgb(lab[0], lab[1], lab[2]); const back = rgbToLab(rgb[0], rgb[1], rgb[2]); return Math.abs(back[0] - lab[0]) <= 2 && Math.abs(back[1] - lab[1]) <= 3 && Math.abs(back[2] - lab[2]) <= 3; }));
check("proxy: per-style palette exists for all five styles", ISO3D_STYLES.every((style) => { const pal = proxyPaletteForStyle(style); return pal && pal.ink && pal.ink.every((v) => v > 8) && pal.shadow && pal.roof && pal.roofLight && pal.roofDark; }));
// hero structures: off-mask checker blocks detected unless marked as source road blocks
const prHeroRender = makeRgb(BEIGE);
paintChecker(prHeroRender, 12, 12, 14, 14);
const prHero = detectIso3dHeroStructures({ renderRgb: prHeroRender, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric" });
const prRoadMask = { grid: G, data: new Uint8Array(G * G) };
for (let by = 12; by < 15; by++) for (let bx = 12; bx < 15; bx++) prRoadMask.data[by * G + bx] = 255;
const prHeroRoad = detectIso3dHeroStructures({ renderRgb: prHeroRender, polygons: prPlan.polygons, proxyWidth: 256, proxyHeight: 256, style: "isometric", roadBlockMask: prRoadMask });
check("proxy: hero detector flags off-mask structure clusters", prHero.ok === false && prHero.heroComponents >= 1 && prHero.heroBlocks >= ISO3D_PROXY_DEFAULTS.heroMinBlocks, JSON.stringify(prHero));
check("proxy: source road blocks are ignored by the hero detector", prHeroRoad.ok === true && prHeroRoad.ignoredRoadBlocks >= 1, JSON.stringify(prHeroRoad));
// proxy prompt: cue plate (input_image_0) + style swatch (input_image_1), no
// building-mask wording, no bottom-right infill / life clauses
const prPromptProxy = buildIso3dPrompt({ style: "isometric", promptClass: "LAND", builtFrac: 0.332, waterFrac: 0, proxyGeometry: true, proxyFootprintCount: 83, strict: true });
const prPromptRetry = buildIso3dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.332, waterFrac: 0, proxyGeometry: true, proxyDetailRetry: true, strict: true });
check("proxy prompt: style pass keeps the swatch card wording and never describes a footprint mask", prPromptProxy.ok === true && prPromptProxy.prompt.includes("palette and surface swatch card in input_image_1") && !prPromptProxy.prompt.includes("aligned building footprint mask") && !prPromptProxy.prompt.includes("building footprint mask") && prPromptProxy.prompt.includes(DRY_LAND_CLAUSE) && !prPromptProxy.prompt.includes("Use input_image_1 ONLY as"), prPromptProxy.audit.failures.join(","));
check("proxy prompt: pins the marked footprint count and bans added towns/clusters", prPromptProxy.prompt.includes("(exactly 83 marked footprints)") && prPromptProxy.prompt.includes("do not add, invent, merge or relocate any extra building, town, village or building cluster") && proxyRoofClause("isometric", { footprintCount: 83 }).includes("(exactly 83 marked footprints)"));
check("proxy style tokens: layout-neutral while preserving each style palette", ISO3D_STYLES.every((style) => !/\bcity\b|\btown\b/i.test(ISO3D_PROXY_STYLE_TOKENS[style]) && ISO3D_PROXY_STYLE_TOKENS[style].length > 40) && ISO3D_PROXY_STYLE_TOKENS.sinosphere.includes("East Asian palette") && ISO3D_PROXY_STYLE_TOKENS.rainforest.includes("tropical palette") && /\bcity\b/i.test(ISO3D_PHOTO_STYLE_TOKENS.sinosphere) && /\btown\b/i.test(ISO3D_PHOTO_STYLE_TOKENS.rainforest));
check("proxy prompt: detail retry adds the low-detail re-synthesis clause for every style", ISO3D_STYLES.every((style) => {
  const r = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.332, waterFrac: 0, proxyGeometry: true, proxyDetailRetry: true, strict: true });
  return r.ok && r.prompt.includes(proxyDetailRetryClause(style)) && r.prompt.includes("Replace every flat slab with an articulated pitched gable or hip roof") && r.prompt.includes(proxyRoofClause(style)) && !r.prompt.includes("aligned building footprint mask");
}), "detail retry clause missing");
check("proxy prompt: carries roof-plane synthesis wording for every style", ISO3D_STYLES.every((style) => {
  const r = buildIso3dPrompt({ style, promptClass: "LAND", builtFrac: 0.332, waterFrac: 0, proxyGeometry: true, strict: true });
  const c = proxyRoofClause(style);
  return r.ok && r.prompt.includes(c) && r.prompt.includes("pitched gable or hip roof") && r.prompt.includes("clear ridge line") && r.prompt.includes("sloped roof planes") && r.prompt.includes("eave overhangs") && r.prompt.includes("roof materials") && r.prompt.includes("do not add, invent, merge or relocate any extra building") && !r.prompt.includes("beveled roof quad") && !r.prompt.includes("flat geometry proxy plate") && !r.prompt.includes("bottom-right quadrant");
}), "roof synthesis clause missing");
const prPromptW = buildIso3dPrompt({ style: "cyberpunk", promptClass: "WATER_STYLE", builtFrac: 0.332, waterFrac: 0.35, forestFrac: 0, proxyGeometry: true, strict: true });
check("proxy prompt: WATER_STYLE keeps the swatch sentence and roof synthesis without mask wording", prPromptW.ok === true && prPromptW.prompt.includes("palette and surface swatch card in input_image_1") && prPromptW.prompt.includes("(palette and surface swatch card) ONLY for style, surface palette, lighting and water palette") && prPromptW.prompt.includes(proxyRoofClause("cyberpunk")) && !prPromptW.prompt.includes("aligned building footprint mask") && prPromptW.prompt.includes("do not widen, shrink, or reshape the water"), prPromptW.audit.failures.join(","));
check("proxy prompt: suppresses bottom-right infill and life-detail clauses", !prPromptProxy.prompt.includes("bottom-right quadrant") && !prPromptProxy.prompt.includes("Populate the gray roads with") && !prPromptRetry.prompt.includes("bottom-right quadrant") && !prPromptRetry.prompt.includes("Populate the gray roads with"));
// low-detail routing: high recall + flat interior re-routes once; still flat -> FAIL_LOW_DETAIL
const prRoutePass = routeIso3dProxyDetail({ detail: prDetailArt, recall: 1, attempts: 0 });
const prRouteReroute = routeIso3dProxyDetail({ detail: prDetailCopy, recall: 1, attempts: 0 });
const prRouteExhausted = routeIso3dProxyDetail({ detail: prDetailCopy, recall: 1, attempts: 1 });
const prRouteLowRecall = routeIso3dProxyDetail({ detail: prDetailFlat, recall: 0, attempts: 0 });
check("proxy QA routing: articulated roofs PASS", prRoutePass.status === "PASS" && prRoutePass.reroute === false && prRoutePass.detailOk === true, JSON.stringify(prRoutePass));
check("proxy QA routing: flat proxy copy with recall 1.0 re-routes to style workflow", prRouteReroute.status === "REROUTE_STYLE_WORKFLOW" && prRouteReroute.reroute === true && prRouteReroute.detailOk === false && prRouteReroute.detailFraction === 0, JSON.stringify(prRouteReroute));
check("proxy QA routing: flat copy is flagged FAIL_LOW_DETAIL after reroute or with low recall", prRouteExhausted.status === "FAIL_LOW_DETAIL" && prRouteExhausted.reroute === false && prRouteLowRecall.status === "FAIL_LOW_DETAIL" && prRouteLowRecall.reroute === false, JSON.stringify({ exhausted: prRouteExhausted, lowRecall: prRouteLowRecall }));
check("proxy QA routing: reroute threshold and max reroutes exported", ISO3D_PROXY_DEFAULTS.detailRerouteRecallMin === 0.9 && ISO3D_PROXY_DEFAULTS.detailMaxReroutes === 1);
// ---------------------------------------------------------------------------
// 4-stage decoupled fan-out pipeline: Stage 1 decomposition, Stage 2 fan-out
// prompt, Stage 3 vector overlay, Stage 4 QA + style divergence
// ---------------------------------------------------------------------------
check("decompose density: DENSE at >= threshold, SPARSE below or non-built classes", (() => {
  const d = classifyIso3dDensityClass({ cls: "LAND", builtFrac: 0.332 });
  const s = classifyIso3dDensityClass({ cls: "WATER_STYLE", builtFrac: 0.215 });
  const f = classifyIso3dDensityClass({ cls: "FOREST", builtFrac: 0.9 });
  return d.densityClass === "DENSE" && d.reason === "dense-built" && s.densityClass === "SPARSE" && s.reason === "sparse-built" && f.densityClass === "SPARSE" && f.reason === "class";
})(), "density class mismatch");
const fanoutPrompts = Object.fromEntries(ISO3D_STYLES.map((style) => [style, buildIso3dFanoutPrompt({
  style,
  promptClass: style === "cyberpunk" ? "WATER_STYLE" : "LAND",
  waterFrac: style === "cyberpunk" ? 0.2 : 0,
  builtFrac: 0.35,
  densityClass: "DENSE",
  strict: true,
})]));
check("fanout prompt: every style builds a short audited prompt naming both input images", ISO3D_STYLES.every((style) => {
  const r = fanoutPrompts[style];
  return r.ok === true && r.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && r.prompt.includes("input_image_0") && r.prompt.includes("input_image_1") && r.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS[style]) && r.audit.ok === true;
}), "fanout prompt missing input/style tokens");
check("fanout prompt: describes input_image_1 as palette/linework swatch and is stripped of GIS/hex/photo wording", ISO3D_STYLES.every((style) => {
  const p = fanoutPrompts[style].prompt;
  return p.includes("palette and linework swatch") && !/style reference image|shoreline, water and vegetation study/i.test(p) && !/#[0-9a-f]{6}/i.test(p) && !/\bGIS\b/i.test(p) && !/photo(graph)?|aerial drone/i.test(p);
}), "legacy wording leaked into fanout prompt");
check("fanout prompt: style tokens and prompts are distinct across the five styles", ISO3D_STYLES.every((a, i) => ISO3D_STYLES.slice(i + 1).every((b) => ISO3D_FANOUT_STYLE_TOKENS[a] !== ISO3D_FANOUT_STYLE_TOKENS[b] && fanoutPrompts[a].prompt !== fanoutPrompts[b].prompt)));
check("fanout prompt: dense vs sparse and water clauses activate per tile", (() => {
  const dense = buildIso3dFanoutPrompt({ style: "isometric", promptClass: "LAND", builtFrac: 0.5, densityClass: "DENSE", strict: true }).prompt;
  const sparse = buildIso3dFanoutPrompt({ style: "isometric", promptClass: "LAND", builtFrac: 0.15, densityClass: "SPARSE", strict: true }).prompt;
  const water = fanoutPrompts.cyberpunk.prompt;
  return dense.includes("dense built tile") && sparse.includes("sparse tile") && sparse.includes("do not add new building clusters") && water.includes("marked water areas open, calm and free of buildings");
})(), "density/water clause missing");
check("fanout prompt audit: rejects hex/too-long prompts but allows palette swatch wording", (() => {
  const bad1 = auditIso3dFanoutPrompt({ prompt: "palette swatch card #aabbcc input_image_0 input_image_1", style: "isometric" });
  const bad2 = auditIso3dFanoutPrompt({ prompt: "x".repeat(ISO3D_FANOUT_PROMPT_MAX_CHARS + 5) + " input_image_0 input_image_1", style: "isometric" });
  return bad1.ok === false && bad1.failures.includes("hex-palette-wording") && !bad1.failures.includes("swatch-wording") && bad2.ok === false && bad2.failures.includes("too-long");
})(), "fanout prompt audit did not reject bad prompts");
const fanSrc = makeRgb([201, 194, 178]);
paintRect(fanSrc, 40, 40, 72, 64, [30, 28, 26]);
paintRect(fanSrc, 8, 148, 248, 155, [117, 117, 115]);
paintRect(fanSrc, 170, 180, 230, 220, [178, 205, 220]);
const fanWm = { grid: G, data: new Uint8Array(G * G) };
for (let by = 0; by < G; by++) for (let bx = 0; bx < G; bx++) {
  const px = Math.floor((bx + 0.5) * SIZE / G), py = Math.floor((by + 0.5) * SIZE / G);
  if (px >= 170 && px <= 230 && py >= 180 && py <= 220) fanWm.data[by * G + bx] = 255;
}
const fanDec = decomposeIso3dSourceRgb({ sourceRgb: fanSrc, builtMask: null, waterMask: fanWm, grid: G, cls: "LAND", builtFrac: 0.21 });
check("decompose: finds building footprint, thin road centerline and water boundary", fanDec.stats.footprintCount >= 1 && fanDec.stats.buildingPixels > 0 && fanDec.stats.roadPixels > 0 && fanDec.stats.roadCenterlinePixels > 0 && fanDec.stats.roadCenterlinePixels < fanDec.stats.roadPixels && fanDec.stats.waterPixels > 0 && fanDec.stats.waterBoundaryPixels > 0, JSON.stringify(fanDec.stats));
check("decompose: structure map has flat light ground and no dark flat fills", (() => {
  const d = fanDec.structureRgb.data, total = SIZE * SIZE;
  const corner = [d[0], d[1], d[2]];
  let dark = 0, sumL = 0;
  for (let p = 0; p < total; p++) {
    const r = d[p * 3], g = d[p * 3 + 1], b = d[p * 3 + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    sumL += l;
    if (l < 120) dark++;
  }
  const bi = (52 * SIZE + 56) * 3;
  const interior = [d[bi], d[bi + 1], d[bi + 2]];
  return corner.join(",") === "238,236,230" && interior.join(",") === "226,223,216" && dark / total < 0.08 && sumL / total > 190;
})(), "structure map background/fill wrong");
check("decompose: qa_mask carries R=building, G=road centerline, B=water boundary", (() => {
  const q = fanDec.qaMaskRgb.data;
  let r = 0, g = 0, b = 0;
  for (let p = 0; p < SIZE * SIZE; p++) { if (q[p * 3] >= 128) r++; if (q[p * 3 + 1] >= 128) g++; if (q[p * 3 + 2] >= 128) b++; }
  const bi = (52 * SIZE + 56) * 3;
  let roadHit = false;
  for (let y = 147; y <= 156; y++) if (q[(y * SIZE + 100) * 3 + 1] >= 128) roadHit = true;
  return q[bi] >= 128 && q[bi + 1] === 0 && roadHit && r === fanDec.stats.buildingPixels && g > 0 && b > 0;
})(), "qa_mask channels wrong");
check("decompose: density class travels with the decomposition result", fanDec.densityClass === "SPARSE" && fanDec.density.densityClass === "SPARSE" && classifyIso3dDensityClass({ cls: "LAND", builtFrac: 0.5 }).densityClass === "DENSE");
check("decompose: thinMask reduces a road band to a thinner skeleton and thickenMask restores stroke width", (() => {
  const m = new Uint8Array(64 * 64);
  for (let y = 28; y < 36; y++) for (let x = 4; x < 60; x++) m[y * 64 + x] = 1;
  let before = 0; for (let p = 0; p < m.length; p++) if (m[p]) before++;
  const sk = thinMask(m, 64, 64, 16);
  let after = 0; for (let p = 0; p < sk.length; p++) if (sk[p]) after++;
  const th = thickenMask(sk, 64, 64, 1);
  let wide = 0; for (let p = 0; p < th.length; p++) if (th[p]) wide++;
  return after > 0 && after < before / 2 && wide > after;
})(), "thinning/thickening failed");
const ovRender = { data: Buffer.alloc(64 * 64 * 3), width: 64, height: 64 };
for (let p = 0; p < 64 * 64; p++) { ovRender.data[p * 3] = 150; ovRender.data[p * 3 + 1] = 120; ovRender.data[p * 3 + 2] = 90; }
const ovBuilding = new Uint8Array(64 * 64), ovRoad = new Uint8Array(64 * 64), ovWater = new Uint8Array(64 * 64);
for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) ovBuilding[y * 64 + x] = 255;
for (let x = 4; x < 60; x++) { ovRoad[30 * 64 + x] = 255; ovRoad[12 * 64 + x] = 255; }
for (let y = 4; y < 60; y++) ovWater[y * 64 + 40] = 255;
const ov1 = compositeIso3dVectorOverlayRgb({ renderRgb: ovRender, qaMask: { width: 64, height: 64, channels: { building: ovBuilding, roadStroke: ovRoad, waterBoundary: ovWater, roadCenterline: ovRoad } }, opacity: 0.5 });
check("vector overlay: blends only road/water strokes and leaves buildings untouched", (() => {
  const d = ov1.data;
  const roadPx = (30 * 64 + 20) * 3;
  const waterPx = (20 * 64 + 40) * 3;
  const bldgPx = (15 * 64 + 15) * 3;
  const plainPx = (50 * 64 + 10) * 3;
  return ov1.applied === true && ov1.stats.roadPixels > 0 && ov1.stats.waterPixels > 0 && ov1.stats.skippedBuilding > 0
    && d[roadPx] === Math.round(150 * 0.5 + 62 * 0.5) && d[waterPx + 2] === Math.round(90 * 0.5 + 142 * 0.5)
    && d[bldgPx] === 150 && d[bldgPx + 1] === 120 && d[plainPx] === 150 && d[plainPx + 2] === 90;
})(), JSON.stringify(ov1.stats));
const ov0 = compositeIso3dVectorOverlayRgb({ renderRgb: ovRender, qaMask: { width: 64, height: 64, channels: { building: ovBuilding, roadStroke: ovRoad, waterBoundary: ovWater } }, opacity: 0 });
check("vector overlay: opacity 0 is a no-op", ov0.applied === false && ov0.stats.changedPixels === 0 && Buffer.compare(Buffer.from(ov0.data), ovRender.data) === 0);
const fanRed = makeRgb([220, 60, 50]);
const fanBlue = makeRgb([30, 50, 90]);
check("fanout QA: LAB histogram distance is 0 for identical tiles and large for distinct palettes", (() => {
  const h1 = labHistogramFromRgb(fanRed), h2 = labHistogramFromRgb(fanBlue);
  return labHistogramDistance(h1, h1) === 0 && labHistogramDistance(h1, h2) > 0.2;
})());
check("fanout QA: style divergence flags FAIL_STYLE_COLLAPSE when two columns have the same palette", (() => {
  const same = evaluateIso3dStyleDivergence({ renders: [{ style: "isometric", renderRgb: fanRed }, { style: "studioghibli", renderRgb: makeRgb([220, 60, 50]) }] });
  const diff = evaluateIso3dStyleDivergence({ renders: [{ style: "isometric", renderRgb: fanRed }, { style: "studioghibli", renderRgb: fanBlue }] });
  return same.ok === false && same.failures.includes("FAIL_STYLE_COLLAPSE") && same.minDistance === 0 && diff.ok === true && diff.failures.length === 0 && diff.minDistance > 0.2;
})());
const fanQaRender = makeRgb([226, 223, 216]);
paintRect(fanQaRender, 40, 40, 72, 64, [74, 78, 86]);
paintRect(fanQaRender, 8, 148, 248, 152, [96, 100, 106]);
const fanQaMask = { width: SIZE, height: SIZE, channels: { building: new Uint8Array(SIZE * SIZE), roadStroke: new Uint8Array(SIZE * SIZE), waterBoundary: new Uint8Array(SIZE * SIZE) } };
for (let y = 40; y < 64; y++) for (let x = 40; x < 72; x++) fanQaMask.channels.building[y * SIZE + x] = 255;
for (let x = 8; x < 248; x++) fanQaMask.channels.roadStroke[150 * SIZE + x] = 255;
const fanRefSame = makeRgb([226, 223, 216]);
paintRect(fanRefSame, 40, 40, 72, 64, [74, 78, 86]);
paintRect(fanRefSame, 8, 148, 248, 152, [96, 100, 106]);
const fanQaOk = evaluateIso3dFanoutQa({ renderRgb: fanQaRender, preOverlayRgb: fanQaRender, qaMask: fanQaMask, refRgb: fanRefSame, style: "isometric" });
check("fanout QA: geometry/style/seam pass and report their metrics on a matching tile", fanQaOk.ok === true && fanQaOk.geometry.ok === true && fanQaOk.geometry.maskKind === "building" && fanQaOk.geometry.recall >= 0.35 && fanQaOk.styleMatch.ok === true && fanQaOk.styleMatch.histDistance === 0 && fanQaOk.seam.ok === true && typeof fanQaOk.seam.meanDelta === "number", JSON.stringify(fanQaOk));
const fanQaBadStyle = evaluateIso3dFanoutQa({ renderRgb: fanQaRender, preOverlayRgb: fanQaRender, qaMask: fanQaMask, refRgb: fanBlue, style: "isometric" });
check("fanout QA: a palette far from the style reference fails the style check", fanQaBadStyle.ok === false && fanQaBadStyle.styleMatch.ok === false && fanQaBadStyle.failures.includes("FANOUT_STYLE"));
check("fanout QA: limits exported and style-collapse threshold positive", ISO3D_FANOUT_QA_LIMITS.minStyleDivergence > 0 && ISO3D_FANOUT_QA_LIMITS.minGeometryRecall > 0 && ISO3D_FANOUT_QA_LIMITS.maxStyleHistDistance > 0);
// ---------------------------------------------------------------------------
// v13.1 coastal/sparse fixes: tile router, coastal reference crops, surface
// directives, water mask lock, FAIL_UNRENDERED gate
// ---------------------------------------------------------------------------
check("tile router: dense urban -> STANDARD, sparse open/coastal -> COASTAL_SPARSE", (() => {
  const dense = classifyIso3dTileRoute({ cls: "LAND", builtFrac: 0.332, forestFrac: 0, waterFrac: 0, densityClass: "DENSE" });
  const sparse = classifyIso3dTileRoute({ cls: "LAND", builtFrac: 0.2148, forestFrac: 0.3148, waterFrac: 0.0033, densityClass: "SPARSE" });
  const low = classifyIso3dTileRoute({ cls: "LAND", builtFrac: 0.06, forestFrac: 0, waterFrac: 0, densityClass: "SPARSE" });
  const water = classifyIso3dTileRoute({ cls: "WATER_STYLE", builtFrac: 0.4, forestFrac: 0, waterFrac: 0.1, densityClass: "DENSE" });
  const forest = classifyIso3dTileRoute({ cls: "FOREST", builtFrac: 0.02, forestFrac: 0.9, waterFrac: 0, densityClass: "SPARSE" });
  return dense.route === "STANDARD" && dense.reasons.length === 0
    && sparse.route === "COASTAL_SPARSE" && sparse.reasons.includes("sparse-natural-open") && sparse.reasons.includes("sparse-open-land")
    && low.route === "COASTAL_SPARSE" && low.reasons.includes("low-built")
    && water.route === "COASTAL_SPARSE" && water.reasons.includes("water-class") && water.reasons.includes("high-water")
    && forest.route === "STANDARD"
    && ISO3D_TILE_ROUTE_DEFAULTS.highWaterFrac > 0 && ISO3D_TILE_ROUTES.includes("COASTAL_SPARSE");
})(), "tile route classification wrong");
check("coastal refs: every style has a unique in-bounds crop and a coastal ref name", (() => {
  const rects = ISO3D_STYLES.map((s) => resolveCoastalRefRect(s, 1024, 576));
  const valid = rects.every((r) => r.left >= 0 && r.top >= 0 && r.left + r.width <= 1024 && r.top + r.height <= 576 && r.width > 0 && r.height > 0);
  const names = ISO3D_STYLES.map((s) => coastalRefName(s));
  const uniqueNames = new Set(names).size === ISO3D_STYLES.length;
  return valid && uniqueNames && names.every((n, i) => n === ISO3D_STYLES[i] + "_coastal_ref.jpg") && ISO3D_STYLES.every((s) => ISO3D_COASTAL_REF_CROPS[s]);
})(), "coastal ref crop invalid");
const cropSrcRgb = { width: 4, height: 4, data: Buffer.alloc(4 * 4 * 3) };
for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const i = (y * 4 + x) * 3; cropSrcRgb.data[i] = x * 10; cropSrcRgb.data[i + 1] = y * 10; cropSrcRgb.data[i + 2] = 7; }
const cropOut = cropRgbRect(cropSrcRgb, { left: 1, top: 2, width: 2, height: 2 });
check("coastal refs: cropRgbRect extracts the exact requested rectangle", cropOut.width === 2 && cropOut.height === 2 && cropOut.data[0] === 10 && cropOut.data[1] === 20 && cropOut.data[2] === 7 && cropOut.data[9] === 20 && cropOut.data[10] === 30, "crop mismatch");
check("fanout prompt: COASTAL_SPARSE route adds surface directives and dry-land guard", (() => {
  const dry = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", waterFrac: 0.0033, builtFrac: 0.215, forestFrac: 0.315, densityClass: "SPARSE", route: "COASTAL_SPARSE", strict: true });
  const wet = buildIso3dFanoutPrompt({ style: "studioghibli", promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.15, densityClass: "SPARSE", route: "COASTAL_SPARSE", strict: true });
  const std = buildIso3dFanoutPrompt({ style: "isometric", promptClass: "LAND", waterFrac: 0, builtFrac: 0.35, densityClass: "DENSE", route: "STANDARD", strict: true });
  const allCoastal = ISO3D_STYLES.every((s) => { const r = buildIso3dFanoutPrompt({ style: s, promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", strict: true }); return r.ok === true && r.route === "COASTAL_SPARSE" && r.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS; });
  return dry.ok === true && dry.route === "COASTAL_SPARSE" && dry.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.openLand) && dry.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.dry) && dry.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.texture) && dry.prompt.includes("palette and linework swatch") && !dry.prompt.includes("shoreline, water and vegetation study") && !dry.prompt.includes("style reference image") && !dry.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.water)
    && wet.ok === true && wet.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.water) && wet.prompt.includes(ISO3D_FANOUT_SURFACE_DIRECTIVES.openLand) && wet.prompt.includes("palette and linework swatch")
    && std.ok === true && std.route === "STANDARD" && std.prompt.includes("palette and linework swatch") && !std.prompt.includes("shoreline, water and vegetation study") && !std.prompt.includes("style reference image") && allCoastal;
})(), "coastal surface directives missing");
const wlRender = { width: 32, height: 32, data: Buffer.alloc(32 * 32 * 3) };
for (let p = 0; p < 32 * 32; p++) { wlRender.data[p * 3] = 210; wlRender.data[p * 3 + 1] = 180; wlRender.data[p * 3 + 2] = 140; }
const wlMask = new Uint8Array(32 * 32);
for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) wlMask[y * 32 + x] = 255;
const wl1 = lockIso3dWaterRgb({ renderRgb: wlRender, waterMask: wlMask, maskWidth: 32, maskHeight: 32, style: "sinosphere", opacity: 0.6, featherPx: 2 });
check("water lock: tints water interior toward the style water tone and leaves dry land untouched", (() => {
  const inside = (16 * 32 + 16) * 3, edge = (8 * 32 + 16) * 3, outside = (2 * 32 + 16) * 3, near = (5 * 32 + 16) * 3, feather = (6 * 32 + 16) * 3;
  return wl1.applied === true && wl1.stats.waterPixels === 256 && wl1.stats.changedPixels > 0
    && wl1.data[inside] < 210 && wl1.data[inside + 2] > 140
    && wl1.data[outside] === 210 && wl1.data[outside + 1] === 180 && wl1.data[outside + 2] === 140 && wl1.data[near] === 210
    && wl1.data[feather] < 210 && wl1.data[feather] > wl1.data[edge] && wl1.data[edge] > wl1.data[inside];
})(), JSON.stringify(wl1.stats));
const wl0 = lockIso3dWaterRgb({ renderRgb: wlRender, waterMask: wlMask, maskWidth: 32, maskHeight: 32, style: "sinosphere", opacity: 0 });
check("water lock: opacity 0 is a no-op and every style has a water tone", wl0.applied === false && wl0.stats.changedPixels === 0 && Buffer.compare(Buffer.from(wl0.data), wlRender.data) === 0 && ISO3D_STYLES.every((s) => ISO3D_WATER_LOCK_RGB[s] && ISO3D_WATER_LOCK_RGB[s].length === 3) && ISO3D_WATER_LOCK_DEFAULTS.featherPx > 0);
const wlBinaryMask = new Uint8Array(32 * 32);
for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) wlBinaryMask[y * 32 + x] = 1;
const wlBinary = lockIso3dWaterRgb({ renderRgb: wlRender, waterMask: wlBinaryMask, maskWidth: 32, maskHeight: 32, style: "isometric", opacity: 0.6, featherPx: 2 });
check("water lock: accepts binary 0/1 masks from Stage 1 decomposition", wlBinary.applied === true && wlBinary.stats.waterPixels === 256 && wlBinary.stats.changedPixels > 0 && wlBinary.data[(16 * 32 + 16) * 3] < 210, JSON.stringify(wlBinary.stats));
const unRefTex = makeRgb([226, 223, 216]);
const unTexRender = makeRgb([226, 223, 216]);
for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
  const dark = (((x >> 2) + (y >> 2)) & 1) === 0;
  paintRect(unRefTex, x, y, x + 1, y + 1, dark ? [70, 60, 50] : [236, 214, 150]);
  paintRect(unTexRender, x, y, x + 1, y + 1, dark ? [110, 100, 90] : [230, 216, 170]);
}
const unFlatRender = makeRgb([226, 223, 216]);
const unWaterMask = new Uint8Array(SIZE * SIZE);
check("unrendered gate: flat plate fails FAIL_UNRENDERED against a textured style reference", (() => {
  const flat = evaluateIso3dUnrenderedGate({ renderRgb: unFlatRender, floorRefRgb: unRefTex, waterMask: unWaterMask, maskWidth: SIZE, maskHeight: SIZE, style: "sinosphere" });
  const tex = evaluateIso3dUnrenderedGate({ renderRgb: unTexRender, floorRefRgb: unRefTex, waterMask: unWaterMask, maskWidth: SIZE, maskHeight: SIZE, style: "sinosphere" });
  return flat.ok === false && flat.failures.includes("FAIL_UNRENDERED") && flat.land.checked === true && flat.land.ok === false
    && tex.ok === true && tex.land.ok === true && ISO3D_UNRENDERED_LIMITS.minLandContrastRatio > 0 && ISO3D_UNRENDERED_LIMITS.minLandSaturationRatio > 0;
})(), "unrendered gate mismatch");
const fanQaUnrendered = evaluateIso3dFanoutQa({ renderRgb: fanQaRender, preOverlayRgb: fanQaRender, qaMask: fanQaMask, refRgb: fanRefSame, floorRefRgb: unRefTex, waterMask: unWaterMask, maskWidth: SIZE, maskHeight: SIZE, style: "isometric" });
check("fanout QA: FAIL_UNRENDERED joins the QA failures without breaking geometry/style/seam", fanQaUnrendered.geometry.ok === true && fanQaUnrendered.styleMatch.ok === true && fanQaUnrendered.unrendered.ok === false && fanQaUnrendered.failures.includes("FAIL_UNRENDERED") && fanQaUnrendered.ok === false, JSON.stringify(fanQaUnrendered.unrendered));
const unWaterBinary = new Uint8Array(SIZE * SIZE);
const unWetMixRender = makeRgb([226, 223, 216]);
for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
  const dark = (((x >> 2) + (y >> 2)) & 1) === 0;
  if (y < 64) { unWaterBinary[y * SIZE + x] = 1; continue; }
  paintRect(unWetMixRender, x, y, x + 1, y + 1, dark ? [110, 100, 90] : [230, 216, 170]);
}
const unWetBinary = evaluateIso3dUnrenderedGate({ renderRgb: unWetMixRender, floorRefRgb: unRefTex, waterMask: unWaterBinary, maskWidth: SIZE, maskHeight: SIZE, style: "studioghibli" });
check("unrendered gate: binary water mask enables the WATER zone check and flags flat water", unWetBinary.water.checked === true && unWetBinary.water.ok === false && unWetBinary.land.ok === true && unWetBinary.ok === false && unWetBinary.failures.includes("FAIL_UNRENDERED"), JSON.stringify(unWetBinary.water));
const unDryFlat = evaluateIso3dUnrenderedGate({ renderRgb: unFlatRender, floorRefRgb: unRefTex, waterMask: unWaterBinary, maskWidth: SIZE, maskHeight: SIZE, style: "studioghibli" });
check("unrendered gate: detects flat LAND and flat WATER zones together", unDryFlat.land.checked === true && unDryFlat.land.ok === false && unDryFlat.water.checked === true && unDryFlat.water.ok === false, JSON.stringify({ land: unDryFlat.land.ok, water: unDryFlat.water.ok }));
check("unrendered gate: skipped when no floor reference is supplied", (() => {
  const skipped = evaluateIso3dUnrenderedGate({ renderRgb: unFlatRender, style: "isometric" });
  return skipped.ok === true && skipped.skipped === true;
})());
// v14 Style x Biome tiered reference matrix
const bio = (b, extra = {}) => classifyIso3dBiomeTier({ builtFrac: b, ...extra });
check("biome tier: built < 0.05 routes EMPTY_PLAINS_COASTAL", bio(0.04).tier === "EMPTY_PLAINS_COASTAL" && bio(0.04).reason === "empty-built", JSON.stringify(bio(0.04)));
check("biome tier: 0.05 <= built < 0.25 routes SUBURBAN_MIXED", bio(0.05).tier === "SUBURBAN_MIXED" && bio(0.1953).tier === "SUBURBAN_MIXED" && bio(0.2499).tier === "SUBURBAN_MIXED", JSON.stringify([bio(0.05), bio(0.2499)]));
check("biome tier: built >= 0.25 routes URBAN_DENSE", bio(0.25).tier === "URBAN_DENSE" && bio(0.9).tier === "URBAN_DENSE", JSON.stringify(bio(0.25)));
check("biome tier: WATER_ONLY class routes EMPTY_PLAINS_COASTAL", bio(0.4, { promptClass: "WATER_ONLY" }).tier === "EMPTY_PLAINS_COASTAL" && bio(0.4, { promptClass: "WATER_ONLY" }).reason === "water-only-class");
check("biome tier: thresholds default to 0.05 / 0.25", ISO3D_BIOME_TIER_DEFAULTS.emptyMaxBuilt === 0.05 && ISO3D_BIOME_TIER_DEFAULTS.suburbanMaxBuilt === 0.25 && ISO3D_BIOME_TIERS.length === 3);
check("biome ref: names map tiers to style ref files", biomeRefName("sinosphere", "SUBURBAN_MIXED") === "sinosphere_ref_suburban_patch.jpg" && biomeRefName("rainforest", "EMPTY_PLAINS_COASTAL") === "rainforest_ref_empty_patch.jpg" && biomeRefName("isometric", "URBAN_DENSE") === "isometric_ref.jpg");
check("biome ref: unknown tier throws", (() => { try { biomeRefName("isometric", "DESERT"); return false; } catch (e) { return /unknown biome tier/.test(e.message); } })());
const bioSub = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", builtFrac: 0.195, forestFrac: 0.3, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", strict: true });
const bioEmpty = buildIso3dFanoutPrompt({ style: "rainforest", promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.02, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "EMPTY_PLAINS_COASTAL", strict: true });
check("biome prompt: SUBURBAN_MIXED appends the low-rise suburb directive", bioSub.ok === true && bioSub.biomeTier === "SUBURBAN_MIXED" && bioSub.prompt.includes(ISO3D_FANOUT_BIOME_DIRECTIVES.SUBURBAN_MIXED) && !bioSub.prompt.includes(ISO3D_FANOUT_BIOME_DIRECTIVES.EMPTY_PLAINS_COASTAL));
check("biome prompt: EMPTY_PLAINS_COASTAL appends the zero-building directive", bioEmpty.ok === true && bioEmpty.biomeTier === "EMPTY_PLAINS_COASTAL" && bioEmpty.prompt.includes(ISO3D_FANOUT_BIOME_DIRECTIVES.EMPTY_PLAINS_COASTAL) && bioEmpty.prompt.includes("zero buildings"));
check("biome prompt: all styles stay under the 1400-char cap with a biome directive", ISO3D_STYLES.every((s) => {
  const a = buildIso3dFanoutPrompt({ style: s, promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.04, forestFrac: 0.1, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "EMPTY_PLAINS_COASTAL", strict: true });
  const b = buildIso3dFanoutPrompt({ style: s, promptClass: "LAND", builtFrac: 0.2, forestFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", strict: true });
  return a.ok && b.ok && a.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && b.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS;
}));
check("biome prompt: URBAN_DENSE adds no biome directive", buildIso3dFanoutPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.6, densityClass: "DENSE", route: "STANDARD", biomeTier: "URBAN_DENSE", strict: true }).prompt === buildIso3dFanoutPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.6, densityClass: "DENSE", route: "STANDARD", strict: true }).prompt);
const biomeRefsPresent = ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"].every((s) => ["URBAN_DENSE", "SUBURBAN_MIXED", "EMPTY_PLAINS_COASTAL"].every((t) => /_ref(_(suburban|empty)_patch)?\.jpg$/.test(biomeRefName(s, t))));
check("biome ref: 5 styles x 3 tiers all resolve to distinct ref names", biomeRefsPresent && new Set(ISO3D_STYLES.flatMap((s) => ISO3D_BIOME_TIERS.map((t) => biomeRefName(s, t)))).size === 15);
check("biome patch: patch rects exist for both patch tiers on all styles", ISO3D_STYLES.every((s) => { const a = biomePatchRect(s, "SUBURBAN_MIXED"); const b = biomePatchRect(s, "EMPTY_PLAINS_COASTAL"); return a && b && a.width >= 320 && b.width >= 320 && a.left + a.width <= 1024 && b.top + b.height <= 1024; }) && biomePatchRect("isometric", "URBAN_DENSE") === null);
check("biome patch: ref suffix points at _patch files", ISO3D_BIOME_REF_SUFFIX.SUBURBAN_MIXED === "_ref_suburban_patch.jpg" && ISO3D_BIOME_REF_SUFFIX.EMPTY_PLAINS_COASTAL === "_ref_empty_patch.jpg" && ISO3D_BIOME_REF_SUFFIX.URBAN_DENSE === null);
// v15 two-stage geometry pass
const geoPass = buildIso3dGeometryPassPrompt({ strict: true });
check("geometry pass: prompt mentions only input_image_0 and passes audit", geoPass.ok === true && geoPass.prompt.includes("input_image_0") && !geoPass.prompt.includes("input_image_1") && geoPass.prompt.length <= ISO3D_GEOMETRY_PASS_PROMPT_MAX_CHARS, geoPass.audit.failures.join(","));
check("geometry pass: audit rejects input_image_1 references", auditIso3dGeometryPassPrompt({ prompt: ISO3D_GEOMETRY_PASS_PROMPT + " match input_image_1." }).failures.includes("unexpected-input1"));
check("geometry pass: audit flags hex palette wording", auditIso3dGeometryPassPrompt({ prompt: ISO3D_GEOMETRY_PASS_PROMPT + " use #ff00aa." }).failures.includes("hex-palette-wording"));
const renderPrompt = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", builtFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "render", strict: true });
check("two-stage prompt: render source switches input wording and keeps biome directive", renderPrompt.ok === true && renderPrompt.geometrySource === "render" && renderPrompt.prompt.includes("Restyle the rendered 2.5D map in input_image_0") && !renderPrompt.prompt.includes("axonometric map structure plate") && renderPrompt.prompt.includes(ISO3D_FANOUT_BIOME_DIRECTIVES.SUBURBAN_MIXED));
check("two-stage prompt: structure source stays the default wording", buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", builtFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", strict: true }).geometrySource === "structure");
check("two-stage prompt: all styles stay under the 1400-char cap with render source", ISO3D_STYLES.every((s) => {
  const a = buildIso3dFanoutPrompt({ style: s, promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.04, forestFrac: 0.1, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "EMPTY_PLAINS_COASTAL", geometrySource: "render", strict: true });
  const b = buildIso3dFanoutPrompt({ style: s, promptClass: "LAND", builtFrac: 0.2, forestFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "render", strict: true });
  return a.ok && b.ok && a.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && b.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS;
}));
// v17 scale cap + perimeter guard + mask isolation + isolation QA
const v17Src = makeRgb([205, 198, 182]);
paintRect(v17Src, 0, 0, 64, 48, [34, 32, 30]);
paintRect(v17Src, 120, 120, 128, 128, [34, 32, 30]);
paintRect(v17Src, 150, 90, 230, 170, [34, 32, 30]);
const v17Dec = decomposeIso3dSourceRgb({ sourceRgb: v17Src, builtMask: null, waterMask: null, grid: G, cls: "LAND", builtFrac: 0.1 });
check("v17 decompose: perimeter guard scales 16+16 px to 4+4 at 256 and erases border footprint pixels", v17Dec.stats.perimeterGuard.marginPx === 4 && v17Dec.stats.perimeterGuard.featherPx === 4 && v17Dec.stats.perimeterGuard.erasedBuildingPixels > 0 && v17Dec.activeMask[0] === 0 && v17Dec.perimeterWeight[0] === 0 && v17Dec.stats.maskIsolation.borderClipped === true && v17Dec.stats.maskIsolation.structureBaseVariance === 0, JSON.stringify(v17Dec.stats.perimeterGuard));
check("v17 decompose: structure map border is flat ground and interior keeps the footprint fill", (() => { const d = v17Dec.structureRgb.data; const bx = (32 * SIZE + 0) * 3; const ix = (130 * SIZE + 160) * 3; return d[bx] === 238 && d[bx + 1] === 236 && d[bx + 2] === 230 && d[ix] === 226 && d[ix + 1] === 223 && d[ix + 2] === 216; })(), "border guard did not zero the structure edge");
check("v17 decompose: sqrt(area) scale cap keeps sub-20px dots at <=1px extrusion and caps big blocks", (() => { const sc = v17Dec.stats.scaleCap; const small = v17Dec.footprintScale.filter((f) => f.side <= 10); const cappedOk = v17Dec.footprintScale.every((f) => f.maxExtrusionPx >= 1 && f.maxExtrusionPx <= sc.maxExtrusionPx); return sc.sub20Footprints > 0 && sc.sub20MaxExtrusionPx <= 1 && small.length > 0 && small.every((f) => f.maxExtrusionPx <= 1) && cappedOk && sc.maxAssignedExtrusionPx >= 2 && sc.maxAssignedExtrusionPx <= sc.maxExtrusionPx; })(), JSON.stringify(v17Dec.stats.scaleCap));
check("v17 decompose: qa_mask building count still equals stats after perimeter clipping", (() => { const q = v17Dec.qaMaskRgb.data; let r = 0; for (let p = 0; p < SIZE * SIZE; p++) if (q[p * 3] >= 128) r++; return r === v17Dec.stats.buildingPixels && v17Dec.stats.buildingPixels > 0; })());
const v17LockPrompt = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", waterFrac: 0.05, builtFrac: 0.168, forestFrac: 0.296, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "structure", strict: true });
check("v17 scale lock: sparse coastal prompt carries the exact micro-scale rule and palette-only reference", v17LockPrompt.ok === true && v17LockPrompt.scaleLock === ISO3D_FANOUT_SCALE_LOCK_DIRECTIVE && v17LockPrompt.prompt.includes("micro-scale 1-story footprints matching dot area, no multi-story villas, no towers, contained strictly inside tile edges") && v17LockPrompt.prompt.includes("input_image_1 palette/texture only") && v17LockPrompt.prompt.includes("palette, texture, linework only") && !v17LockPrompt.prompt.includes("matching the art style, colors"), v17LockPrompt.audit.failures.join(","));
check("v17 scale lock: dense urban prompts keep multi-story wording out of the micro-scale directive", (() => { const dense = buildIso3dFanoutPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.6, densityClass: "DENSE", route: "STANDARD", biomeTier: "URBAN_DENSE", strict: true }); return dense.ok === true && dense.scaleLock === null && !dense.prompt.includes("micro-scale 1-story footprints"); })());
check("v17 scale lock: empty plains prompt uses the zero-building scale directive", (() => { const empty = buildIso3dFanoutPrompt({ style: "isometric", promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.02, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "EMPTY_PLAINS_COASTAL", geometrySource: "render", strict: true }); return empty.ok === true && empty.scaleLock === ISO3D_FANOUT_EMPTY_SCALE_LOCK_DIRECTIVE && empty.prompt.includes("no buildings, no multi-story villas, no towers") && !empty.prompt.includes("micro-scale 1-story footprints"); })());
check("v17 scale lock: all five styles carry the micro-scale directive on a sparse coastal row", ISO3D_STYLES.every((style) => { const r = buildIso3dFanoutPrompt({ style, promptClass: "LAND", waterFrac: 0.05, builtFrac: 0.168, forestFrac: 0.296, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "render", strict: true }); return r.ok === true && r.prompt.includes(ISO3D_FANOUT_SCALE_LOCK_DIRECTIVE) && r.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS; }));
check("v17 geometry pass: prompt demands micro-scale low 1-story blocks inside tile edges and still audits", (() => { const g = buildIso3dGeometryPassPrompt({ strict: true }); return g.ok === true && g.prompt.includes("micro-scale low 1-story blocks") && g.prompt.includes("no multi-story villas or towers") && g.prompt.includes("contained strictly inside tile edges") && g.prompt.length <= ISO3D_GEOMETRY_PASS_PROMPT_MAX_CHARS; })(), JSON.stringify(buildIso3dGeometryPassPrompt({ strict: false }).audit));
check("v17 mask isolation: border guard fills the outer band with the low-variance zone base and feathers inward", (() => {
  const W = 64, H = 64;
  const data = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3; const bright = y >= 28 && y < 36 && x < 16; data[i] = bright ? 240 : 120; data[i + 1] = bright ? 240 : 110; data[i + 2] = bright ? 240 : 90; }
  const render = { data, width: W, height: H };
  const out = applyIso3dMaskIsolationRgb({ renderRgb: render, qaMaskRgb: { width: W, height: H, channels: { building: new Uint8Array(W * H) } }, style: "isometric", options: { borderRefSize: 64, borderMarginPx: 8, borderFeatherPx: 8 } });
  const base = out.stats.groundBase;
  const iHard = (32 * W + 0) * 3, iFeather = (32 * W + 13) * 3;
  return out.applied === true && out.stats.borderHardPixels > 0 && out.stats.borderFeatherPixels > 0 && Math.abs(out.data[iHard] - base[0]) <= 1 && Math.abs(out.data[iHard + 1] - base[1]) <= 1 && Math.abs(out.data[iHard + 2] - base[2]) <= 1 && out.data[iFeather] > out.data[iHard] + 20;
})(), "mask isolation border guard failed");
check("v17 mask isolation: open-ground variance clamp bounds a strong outlier and leaves building pixels untouched", (() => {
  const W = 64, H = 64;
  const data = Buffer.alloc(W * H * 3);
  for (let p = 0; p < W * H; p++) { data[p * 3] = 120; data[p * 3 + 1] = 110; data[p * 3 + 2] = 90; }
  const outPx = (32 * W + 32) * 3, bldPx = (40 * W + 40) * 3;
  data[outPx] = 250; data[outPx + 1] = 250; data[outPx + 2] = 250;
  data[bldPx] = 200; data[bldPx + 1] = 50; data[bldPx + 2] = 50;
  const building = new Uint8Array(W * H); building[40 * W + 40] = 255;
  const out = applyIso3dMaskIsolationRgb({ renderRgb: { data, width: W, height: H }, qaMaskRgb: { width: W, height: H, channels: { building } }, style: "isometric", options: { borderRefSize: 64, borderMarginPx: 8, borderFeatherPx: 8, openGroundMaxDelta: 60 } });
  return out.stats.openGroundLockedPixels > 0 && out.stats.buildingPixels === 1 && out.data[outPx] < 250 && out.data[outPx] >= 185 && out.data[outPx] <= 196 && out.data[bldPx] === 200 && out.data[bldPx + 1] === 50 && out.data[bldPx + 2] === 50 && ISO3D_MASK_ISOLATION_DEFAULTS.borderMarginPx === 16 && ISO3D_MASK_ISOLATION_DEFAULTS.borderFeatherPx === 16;
})(), "mask isolation variance clamp failed");
check("v17 isolation QA: existing matching QA fixture reports finite box ratio and border energy and passes", typeof fanQaOk.isolation.max_box_area_ratio === "number" && typeof fanQaOk.isolation.border_edge_energy === "number" && fanQaOk.isolation.ok === true && fanQaOk.isolation.max_box_area_ratio <= ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio && fanQaOk.isolation.border_edge_energy <= ISO3D_ISOLATION_LIMITS.maxBorderEdgeEnergy, JSON.stringify(fanQaOk.isolation));
check("v17 isolation QA: flags a small source box inflated into a large textured render box", (() => {
  const render = makeRgb([210, 206, 196]);
  for (let y = 32; y < 160; y++) for (let x = 32; x < 160; x++) { const dark = ((x >> 3) + (y >> 3)) & 1; paintRect(render, x, y, x + 1, y + 1, dark ? [90, 90, 90] : [230, 230, 230]); }
  const qm = { width: SIZE, height: SIZE, channels: { building: new Uint8Array(SIZE * SIZE), roadStroke: new Uint8Array(SIZE * SIZE), waterBoundary: new Uint8Array(SIZE * SIZE) } };
  for (let y = 48; y < 64; y++) for (let x = 48; x < 64; x++) qm.channels.building[y * SIZE + x] = 255;
  const diag = evaluateIso3dIsolationQa({ renderRgb: render, qaMask: qm, style: "isometric" });
  return diag.ok === false && diag.failures.includes("FAIL_SCALE_CAP") && diag.max_box_area_ratio > ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio && diag.source_max_box_blocks >= 1;
})(), "isolation QA did not flag box inflation");
check("v17 isolation QA: flags high border edge energy on a striped tile", (() => {
  const W = SIZE, H = SIZE;
  const data = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = (x % 4) < 2 ? 30 : 230; const i = (y * W + x) * 3; data[i] = v; data[i + 1] = v; data[i + 2] = v; }
  const qm = { width: W, height: H, channels: { building: new Uint8Array(W * H).fill(255), roadStroke: new Uint8Array(W * H), waterBoundary: new Uint8Array(W * H) } };
  const diag = evaluateIso3dIsolationQa({ renderRgb: { data, width: W, height: H }, qaMask: qm, style: "isometric" });
  return diag.ok === false && diag.failures.includes("FAIL_BORDER_BLEED") && diag.border_edge_energy > ISO3D_ISOLATION_LIMITS.maxBorderEdgeEnergy && diag.max_box_area_ratio <= ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio;
})(), "isolation QA did not flag border bleed");
check("v17 isolation QA: new limits exist without changing existing QA/unrendered limits", ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio > 0 && ISO3D_ISOLATION_LIMITS.maxBorderEdgeEnergy > 0 && ISO3D_FANOUT_QA_LIMITS.minGeometryRecall === 0.35 && ISO3D_FANOUT_QA_LIMITS.minStyleDivergence === 0.08 && ISO3D_UNRENDERED_LIMITS.minLandContrastRatio === 0.45);
// v18 footprint/parcel split + layout lock + component composite + alignment QA
const v18Src = makeRgb([205, 198, 182]);
// Hollow 100x50 outline = one low-fill parcel hull (fill ~0.06).
paintRect(v18Src, 20, 150, 120, 152, [34, 32, 30]);
paintRect(v18Src, 20, 198, 120, 200, [34, 32, 30]);
paintRect(v18Src, 20, 150, 22, 200, [34, 32, 30]);
paintRect(v18Src, 118, 150, 120, 200, [34, 32, 30]);
// Compact 60x60 building = high fill, stays an individual footprint.
paintRect(v18Src, 150, 120, 210, 180, [34, 32, 30]);
// Small 6x6 dot = individual footprint.
paintRect(v18Src, 130, 126, 136, 132, [34, 32, 30]);
const v18Dec = decomposeIso3dSourceRgb({ sourceRgb: v18Src, builtMask: null, waterMask: null, grid: G, cls: "LAND", builtFrac: 0.1 });
check("v18 decompose: large low-fill parcel hull is split out of the individual footprint layer", (() => {
  const fl = v18Dec.stats.footprintLayers;
  const parcel = v18Dec.parcelBoxes.find((b) => b.w >= 80 && b.h >= 40);
  return fl.rule.parcelMinSideAtTile === 16 && fl.parcelCount === 1 && fl.individualCount >= 2 && fl.maxParcelFill <= 0.6 && !!parcel && parcel.fillRatio < 0.2 && v18Dec.stats.parcelPixels > 0 && v18Dec.stats.individualFootprintCount === fl.individualCount;
})(), JSON.stringify(v18Dec.stats.footprintLayers));
check("v19 decompose: parcels are absent from qa_mask and structure_map; only individual footprints are drawn", (() => {
  const q = v18Dec.qaMaskRgb.data, sd = v18Dec.structureRgb.data;
  const pi = (175 * SIZE + 70) * 3;
  const sMid = (150 * SIZE + 180) * 3;
  const sEdge = (150 * SIZE + 20) * 3;
  const parcelCh = v18Dec.channels.parcel;
  let parcelPx = 0; for (let p = 0; p < SIZE * SIZE; p++) if (parcelCh[p]) parcelPx++;
  return q[pi] === 0 && sd[pi] === 238 && sd[pi + 1] === 236 && sd[pi + 2] === 230
    && sd[sEdge] === 238 && sd[sEdge + 1] === 236 && sd[sEdge + 2] === 230
    && sd[sMid] === 226 && sd[sMid + 1] === 223 && sd[sMid + 2] === 216
    && parcelPx > 0 && v18Dec.stats.footprintLayers.primaryGeometryParcels === 0
    && v18Dec.stats.footprintLayers.parcelCount === 1
    && v18Dec.stats.buildingPixels === (() => { let n = 0; for (let p = 0; p < SIZE * SIZE; p++) if (q[p * 3] >= 128) n++; return n; })();
})());
const v18Layout = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.15, forestFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "structure", strict: true });
check("v18 layout lock: sparse prompt carries the exact 1:1 box-to-roof directive and never-layout reference cue", v18Layout.ok === true && v18Layout.layoutLock === ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE && v18Layout.prompt.includes("strict 1-to-1 footprint alignment, roofs flush with box edges, separate structures per box, no merging boxes into one compound, do not turn boxes into roads") && v18Layout.prompt.includes("Layout lock:") && v18Layout.prompt.includes("palette, texture, linework only, never layout"), v18Layout.audit.failures.join(","));
check("v18 layout lock: geometry pass carries the exact 1:1 directive", buildIso3dGeometryPassPrompt({ strict: true }).prompt.includes(ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE) && ISO3D_GEOMETRY_PASS_PROMPT.includes("roofs flush with box edges"));
check("v18 layout lock: all style/route/tier/render combinations stay under 1400 chars with the directive", (() => {
  return ISO3D_STYLES.every((style) => ["STANDARD", "COASTAL_SPARSE"].every((route) => ["URBAN_DENSE", "SUBURBAN_MIXED", "EMPTY_PLAINS_COASTAL"].every((biomeTier) => ["structure", "render"].every((geometrySource) => {
    const p = buildIso3dFanoutPrompt({ style, promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.04, forestFrac: 0.1, densityClass: "SPARSE", route, biomeTier, geometrySource, strict: true });
    return p.ok && p.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && p.prompt.includes(ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE);
  }))));
})());
check("v18 component composite: edge-locks the feathered boundary, preserves the interior, and clamps exterior roof spill", (() => {
  const W = 64, H = 64;
  const data = Buffer.alloc(W * H * 3);
  for (let p = 0; p < W * H; p++) { data[p * 3] = 120; data[p * 3 + 1] = 110; data[p * 3 + 2] = 90; }
  for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) { const i = (y * W + x) * 3; data[i] = 200; data[i + 1] = 50; data[i + 2] = 50; }
  const spillI = (32 * W + 19) * 3; data[spillI] = 250; data[spillI + 1] = 250; data[spillI + 2] = 250;
  const building = new Uint8Array(W * H);
  for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) building[y * W + x] = 255;
  const out = applyIso3dComponentCompositeRgb({ renderRgb: { data, width: W, height: H }, qaMaskRgb: { width: W, height: H, channels: { building } }, style: "isometric", options: { edgeOpacity: 0.35 } });
  const outNoBox = applyIso3dComponentCompositeRgb({ renderRgb: { data, width: W, height: H }, qaMaskRgb: { width: W, height: H, channels: { building } }, style: "isometric" });
  const insideI = (32 * W + 32) * 3, edgeI = (32 * W + 20) * 3;
  return out.applied === true && out.stats.components === 1 && out.stats.buildingPixels === 576 && out.stats.interiorPixels > 0 && out.stats.edgePixels > 0 && out.stats.spillPixels > 0 && out.stats.spillClampedPixels > 0
    && out.data[insideI] === 200 && out.data[insideI + 1] === 50 && out.data[insideI + 2] === 50
    && out.data[edgeI] < 180 && out.data[edgeI + 1] > 50
    && outNoBox.data[edgeI] === 200 && outNoBox.data[edgeI + 1] === 50 && outNoBox.data[edgeI + 2] === 50
    && out.data[spillI] < 250 && out.data[spillI] >= 120;
})(), "component composite failed");
check("v18 component composite: limits default to 2px feather and an empty mask is a no-op", ISO3D_COMPONENT_COMPOSITE_DEFAULTS.featherPx === 2 && ISO3D_COMPONENT_COMPOSITE_DEFAULTS.spillRadiusPx > 0 && (() => {
  const W = 16, H = 16;
  const render = { data: Buffer.alloc(W * H * 3, 120), width: W, height: H };
  const out = applyIso3dComponentCompositeRgb({ renderRgb: render, qaMaskRgb: { width: W, height: H, channels: { building: new Uint8Array(W * H) } }, style: "isometric" });
  return out.applied === false && out.stats.components === 0 && Buffer.compare(Buffer.from(out.data), render.data) === 0;
})());
check("v18 contour overlay: source building/road/water contours blend at 30% opacity and untouched pixels stay", (() => {
  const W = 64, H = 64;
  const rdata = Buffer.alloc(W * H * 3);
  for (let p = 0; p < W * H; p++) { rdata[p * 3] = 150; rdata[p * 3 + 1] = 120; rdata[p * 3 + 2] = 90; }
  const building = new Uint8Array(W * H), road = new Uint8Array(W * H), water = new Uint8Array(W * H);
  for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) building[y * W + x] = 255;
  for (let x = 4; x < 60; x++) road[30 * W + x] = 255;
  for (let y = 4; y < 60; y++) water[y * W + 40] = 255;
  const ov = composeIso3dContourOverlayRgb({ renderRgb: { data: rdata, width: W, height: H }, qaMask: { width: W, height: H, channels: { building, roadStroke: road, waterBoundary: water } }, opacity: ISO3D_CONTOUR_OVERLAY_DEFAULTS.opacity });
  const bi = (15 * W + 10) * 3, ri = (30 * W + 30) * 3, wi = (30 * W + 40) * 3, plain = (50 * W + 50) * 3;
  return ISO3D_CONTOUR_OVERLAY_DEFAULTS.opacity === 0.3 && ov.applied === true && ov.stats.opacity === 0.3 && ov.stats.buildingContourPixels > 0 && ov.stats.roadPixels > 0 && ov.stats.waterPixels > 0
    && ov.data[bi] === Math.round(150 * 0.7 + 235 * 0.3) && ov.data[bi + 1] === Math.round(120 * 0.7 + 64 * 0.3)
    && ov.data[plain] === 150 && ov.data[plain + 1] === 120 && ov.data[plain + 2] === 90;
})(), "contour overlay failed");
check("v18 alignment QA: upper cluster and isolated lower boxes report edge/corner IoU and zero road crossings", (() => {
  const W = SIZE, H = SIZE;
  const render = makeRgb([226, 223, 216]);
  const bm = new Uint8Array(W * H);
  for (const [x0, y0, x1, y1] of [[40, 40, 90, 80], [110, 40, 160, 80], [180, 200, 220, 240]]) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) bm[y * W + x] = 255;
    paintRect(render, x0, y0, x1, y1, [96, 84, 72]);
  }
  const qm = { width: W, height: H, channels: { building: bm, roadStroke: new Uint8Array(W * H), waterBoundary: new Uint8Array(W * H) } };
  const diag = evaluateIso3dFootprintAlignmentQa({ renderRgb: render, qaMask: qm, style: "isometric" });
  return diag.ok === true && diag.upper_cluster.checked === true && diag.isolated_lower.checked === true && diag.upper_cluster.components === 2 && diag.isolated_lower.components === 1
    && diag.edge_iou_min >= ISO3D_ALIGNMENT_LIMITS.minEdgeIou && diag.corner_iou_min >= ISO3D_ALIGNMENT_LIMITS.minCornerIou && diag.road_crossings === 0 && diag.failures.length === 0;
})(), "alignment QA fixture failed");
check("v18 alignment QA: a neutral asphalt band crossing an enclosed building polygon fails FAIL_ROAD_CROSSING", (() => {
  const W = SIZE, H = SIZE;
  const render = makeRgb([226, 223, 216]);
  const bm = new Uint8Array(W * H);
  for (let y = 200; y < 240; y++) for (let x = 180; x < 220; x++) bm[y * W + x] = 255;
  paintRect(render, 180, 200, 220, 240, [96, 84, 72]);
  paintRect(render, 180, 215, 220, 225, [122, 122, 122]);
  const qm = { width: W, height: H, channels: { building: bm, roadStroke: new Uint8Array(W * H), waterBoundary: new Uint8Array(W * H) } };
  const diag = evaluateIso3dFootprintAlignmentQa({ renderRgb: render, qaMask: qm, style: "isometric" });
  return diag.ok === false && diag.failures.includes("FAIL_ROAD_CROSSING") && diag.road_crossings > 0 && diag.render_road_crossings >= 1;
})(), "road crossing not detected");
check("v18 alignment QA: a shifted render fails edge/corner IoU and limits leave existing gates unchanged", (() => {
  const W = SIZE, H = SIZE;
  const render = makeRgb([226, 223, 216]);
  const bm = new Uint8Array(W * H);
  for (let y = 40; y < 80; y++) for (let x = 40; x < 90; x++) bm[y * W + x] = 255;
  paintRect(render, 130, 150, 180, 190, [96, 84, 72]);
  const qm = { width: W, height: H, channels: { building: bm, roadStroke: new Uint8Array(W * H), waterBoundary: new Uint8Array(W * H) } };
  const diag = evaluateIso3dFootprintAlignmentQa({ renderRgb: render, qaMask: qm, style: "isometric" });
  return diag.ok === false && diag.failures.includes("FAIL_EDGE_IOU") && ISO3D_ALIGNMENT_LIMITS.minEdgeIou > 0 && ISO3D_ALIGNMENT_LIMITS.maxRoadCrossings === 0
    && ISO3D_FANOUT_QA_LIMITS.minGeometryRecall === 0.35 && ISO3D_FANOUT_QA_LIMITS.minStyleDivergence === 0.08 && ISO3D_UNRENDERED_LIMITS.minLandContrastRatio === 0.45 && ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio === 4;
})(), "shifted render did not fail edge IoU");
// v19 middle-image footprints + locked style tokens + hallucination QA
const v19OverlapInput = [
  { x: 10, y: 10, w: 40, h: 20, area: 800, side: 40, cx: 29.5, cy: 19.5 },
  { x: 30, y: 10, w: 40, h: 20, area: 800, side: 40, cx: 49.5, cy: 19.5 },
  { x: 20, y: 12, w: 10, h: 10, area: 100, side: 10, cx: 24.5, cy: 16.5 },
];
const v19Overlap = resolveNonOverlappingFootprints(v19OverlapInput, SIZE, SIZE);
check("v19 non-overlap: overlapping footprints are trimmed or dropped into disjoint boxes", (() => {
  const boxes = v19Overlap.footprints;
  let disjoint = true;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > 0 && oy > 0) disjoint = false;
  }
  return disjoint && v19Overlap.stats.inputCount === 3 && v19Overlap.stats.outputCount === 2
    && v19Overlap.stats.trimmedCount === 1 && v19Overlap.stats.droppedCount === 1
    && boxes.some((b) => b.trimmed === true) && ISO3D_DECOMPOSE_DEFAULTS.footprintOverlapMinRetain === 0.34;
})(), JSON.stringify(v19Overlap.stats));
check("v19 non-overlap: the v18 fixture footprints are already disjoint", (() => {
  const or = v18Dec.stats.footprintLayers.overlapResolution;
  return or && or.inputCount === 2 && or.outputCount === 2 && or.trimmedCount === 0 && or.droppedCount === 0;
})(), JSON.stringify(v18Dec.stats.footprintLayers.overlapResolution));
const v19Locked = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", waterFrac: 0.2, builtFrac: 0.15, forestFrac: 0.2, densityClass: "SPARSE", route: "COASTAL_SPARSE", biomeTier: "SUBURBAN_MIXED", geometrySource: "structure", strict: true });
const v19DenseFull = buildIso3dFanoutPrompt({ style: "sinosphere", promptClass: "LAND", waterFrac: 0, builtFrac: 0.6, densityClass: "DENSE", route: "STANDARD", biomeTier: "URBAN_DENSE", strict: true });
const v19HeroTerms = /civic halls|megastructures|skybridges|asphalt avenues|courtyard gardens|waterways|scallop-shell/i;
check("v19 locked style tokens: sparse/coastal prompt uses palette-only token and has no hero-complex terms", v19Locked.ok === true && v19Locked.lockedStyle === true
  && v19Locked.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS_LOCKED.sinosphere)
  && !v19Locked.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS.sinosphere)
  && !v19HeroTerms.test(v19Locked.prompt) && v19Locked.prompt.includes(ISO3D_FANOUT_NO_HALLUCINATION_DIRECTIVE), v19Locked.audit.failures.join(","));
check("v19 locked style tokens: all five locked tokens are distinct and avoid hero-complex terms", ISO3D_STYLES.every((style) => ISO3D_FANOUT_STYLE_TOKENS_LOCKED[style] && !v19HeroTerms.test(ISO3D_FANOUT_STYLE_TOKENS_LOCKED[style])) && new Set(ISO3D_STYLES.map((style) => ISO3D_FANOUT_STYLE_TOKENS_LOCKED[style])).size === ISO3D_STYLES.length);
check("v19 locked style tokens: dense urban STANDARD route keeps the full style token", v19DenseFull.ok === true && v19DenseFull.lockedStyle === false && v19DenseFull.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS.sinosphere) && !v19DenseFull.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS_LOCKED.sinosphere), v19DenseFull.audit.failures.join(","));
check("v19 geometry pass: negative layout terms are present and audit rejects their removal", geoPass.prompt.includes("no pavilions, courtyards, ponds, plazas or diagonal roads") && geoPass.ok === true && geoPass.prompt.length <= ISO3D_GEOMETRY_PASS_PROMPT_MAX_CHARS && auditIso3dGeometryPassPrompt({ prompt: ISO3D_GEOMETRY_PASS_PROMPT.replace("no pavilions, courtyards, ponds, plazas or diagonal roads; ", "") }).failures.includes("missing-negative-layout"), JSON.stringify(geoPass.audit));
const v19PaintTexture = (rgb, x0, y0, x1, y1, c1, c2) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    paintRect(rgb, x, y, x + 1, y + 1, (((x >> 1) + (y >> 1)) & 1) === 0 ? c1 : c2);
  }
};
const v19MakeMask = (rects) => {
  const bm = new Uint8Array(SIZE * SIZE);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) bm[y * SIZE + x] = 255;
  return { width: SIZE, height: SIZE, channels: { building: bm, roadStroke: new Uint8Array(SIZE * SIZE), waterBoundary: new Uint8Array(SIZE * SIZE) } };
};
const V19_WARM1 = [190, 80, 60], V19_WARM2 = [235, 150, 120];
const v19Separate = makeRgb([226, 223, 216]);
v19PaintTexture(v19Separate, 32, 32, 72, 72, V19_WARM1, V19_WARM2);
v19PaintTexture(v19Separate, 96, 32, 136, 72, V19_WARM1, V19_WARM2);
const v19SepDiag = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Separate, qaMask: v19MakeMask([[32, 32, 72, 72], [96, 32, 136, 72]]), style: "isometric" });
check("v19 hallucination QA: separate rendered structures over two source footprints pass merge/hero checks", v19SepDiag.ok === true && v19SepDiag.merged_components === 0 && v19SepDiag.hero_buildings === 0 && v19SepDiag.failures.length === 0, JSON.stringify(v19SepDiag));
const v19Merged = makeRgb([226, 223, 216]);
v19PaintTexture(v19Merged, 32, 32, 136, 72, V19_WARM1, V19_WARM2);
const v19MergeDiag = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Merged, qaMask: v19MakeMask([[32, 32, 72, 72], [96, 32, 136, 72]]), style: "isometric" });
check("v19 hallucination QA: two individual footprints merged into one structure fail FAIL_FOOTPRINT_MERGE", v19MergeDiag.ok === false && v19MergeDiag.merged_components >= 1 && v19MergeDiag.failures.includes("FAIL_FOOTPRINT_MERGE"), JSON.stringify(v19MergeDiag));
const v19Road = makeRgb([226, 223, 216]);
v19PaintTexture(v19Road, 32, 32, 72, 72, V19_WARM1, V19_WARM2);
paintRect(v19Road, 0, 150, SIZE, 210, [122, 122, 122]);
const v19RoadDiag = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Road, qaMask: v19MakeMask([[32, 32, 72, 72]]), style: "isometric" });
check("v19 hallucination QA: neutral asphalt on open ground fails FAIL_HALLUCINATED_ROAD", v19RoadDiag.ok === false && v19RoadDiag.failures.includes("FAIL_HALLUCINATED_ROAD") && v19RoadDiag.hallucinated_road_frac > ISO3D_HALLUCINATION_LIMITS.maxHallucinatedRoadFrac, JSON.stringify(v19RoadDiag));
const v19Water = makeRgb([226, 223, 216]);
v19PaintTexture(v19Water, 32, 32, 72, 72, V19_WARM1, V19_WARM2);
paintRect(v19Water, 150, 120, 220, 200, [111, 165, 165]);
const v19WaterDiag = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Water, qaMask: v19MakeMask([[32, 32, 72, 72]]), style: "isometric" });
const v19WaterMask = new Uint8Array(SIZE * SIZE);
for (let y = 120; y < 200; y++) for (let x = 150; x < 220; x++) v19WaterMask[y * SIZE + x] = 255;
const v19WaterCovered = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Water, qaMask: v19MakeMask([[32, 32, 72, 72]]), waterMask: v19WaterMask, maskWidth: SIZE, maskHeight: SIZE, style: "isometric" });
check("v19 hallucination QA: invented water outside the source mask fails FAIL_HALLUCINATED_WATER; source water passes", v19WaterDiag.ok === false && v19WaterDiag.failures.includes("FAIL_HALLUCINATED_WATER") && v19WaterDiag.hallucinated_water_frac > ISO3D_HALLUCINATION_LIMITS.maxHallucinatedWaterFrac && !v19WaterCovered.failures.includes("FAIL_HALLUCINATED_WATER"), JSON.stringify({ open: v19WaterDiag, covered: v19WaterCovered.failures }));
const v19Hero = makeRgb([226, 223, 216]);
v19PaintTexture(v19Hero, 40, 40, 160, 160, V19_WARM1, V19_WARM2);
const v19HeroDiag = evaluateIso3dStructureHallucinationQa({ renderRgb: v19Hero, qaMask: v19MakeMask([[40, 40, 60, 60]]), style: "isometric" });
check("v19 hallucination QA: a structure larger than its source footprint fails FAIL_HERO_BUILDING", v19HeroDiag.ok === false && v19HeroDiag.failures.includes("FAIL_HERO_BUILDING") && v19HeroDiag.hero_buildings >= 1 && v19HeroDiag.hero_max_area_ratio > ISO3D_HALLUCINATION_LIMITS.maxHeroAreaRatio, JSON.stringify(v19HeroDiag));
const v19IntegRender = makeRgb([226, 223, 216]);
v19PaintTexture(v19IntegRender, 40, 40, 72, 64, V19_WARM1, V19_WARM2);
paintRect(v19IntegRender, 150, 150, 220, 220, [111, 165, 165]);
const v19IntegQa = evaluateIso3dFanoutQa({ renderRgb: v19IntegRender, preOverlayRgb: v19IntegRender, qaMask: v19MakeMask([[40, 40, 72, 64]]), refRgb: makeRgb([226, 223, 216]), style: "isometric" });
check("v19 hallucination QA: integrate into fanout QA and propagate FAIL_HALLUCINATED_WATER", v19IntegQa.hallucination && v19IntegQa.hallucination.ok === false && v19IntegQa.failures.includes("FAIL_HALLUCINATED_WATER") && v19IntegQa.ok === false && fanQaOk.hallucination && fanQaOk.hallucination.ok === true);
check("v19 hallucination limits: new limits are positive and existing gate/QA/unrendered/isolation limits stay unchanged", ISO3D_HALLUCINATION_LIMITS.maxHallucinatedRoadFrac > 0 && ISO3D_HALLUCINATION_LIMITS.maxHallucinatedWaterFrac > 0 && ISO3D_HALLUCINATION_LIMITS.maxHeroAreaRatio > 0 && ISO3D_FANOUT_QA_LIMITS.minGeometryRecall === 0.35 && ISO3D_UNRENDERED_LIMITS.minLandContrastRatio === 0.45 && ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio === 4 && ISO3D_ALIGNMENT_LIMITS.maxRoadCrossings === 0);
// v20 palette-only Stage-2 swatch selection + deterministic geometry base + QA attribution/erosion fixes
const v20Sw = {
  forest: chooseIso3dSwatch({ style: "sinosphere", promptClass: "FOREST", builtFrac: 0.4, densityClass: "DENSE", route: "STANDARD" }),
  water: chooseIso3dSwatch({ style: "studioghibli", promptClass: "WATER_ONLY", waterFrac: 0.8, builtFrac: 0.1, densityClass: "SPARSE", route: "COASTAL_SPARSE" }),
  coastSparse: chooseIso3dSwatch({ style: "cyberpunk", promptClass: "LAND", waterTruth: 0.01, builtFrac: 0.4, densityClass: "SPARSE", route: "STANDARD" }),
  coastDense: chooseIso3dSwatch({ style: "cyberpunk", promptClass: "LAND", waterTruth: 0.01, builtFrac: 0.4, densityClass: "DENSE", route: "STANDARD" }),
  landDense: chooseIso3dSwatch({ style: "isometric", promptClass: "LAND", builtFrac: 0.6, densityClass: "DENSE", route: "STANDARD" }),
  landSparse: chooseIso3dSwatch({ style: "rainforest", promptClass: "LAND", builtFrac: 0.1, densityClass: "DENSE", route: "STANDARD" }),
};
check("v20 swatch selection: palette-only kind/variant rules pick flat swatch cards", v20Sw.forest.kind === "forest" && v20Sw.forest.variant === null && v20Sw.forest.name === "iso3d_swatch_sinosphere_forest.png"
  && v20Sw.water.kind === "water" && v20Sw.water.variant === null && v20Sw.water.name === "iso3d_swatch_studioghibli_water.png"
  && v20Sw.coastSparse.kind === "coast" && v20Sw.coastSparse.variant === "sparse" && v20Sw.coastSparse.name === "iso3d_swatch_cyberpunk_coast_sparse.png"
  && v20Sw.coastDense.kind === "coast" && v20Sw.coastDense.variant === null && v20Sw.coastDense.name === "iso3d_swatch_cyberpunk_coast.png"
  && v20Sw.landDense.kind === "land" && v20Sw.landDense.variant === null && v20Sw.landDense.name === "iso3d_swatch_isometric_land.png"
  && v20Sw.landSparse.kind === "land" && v20Sw.landSparse.variant === "sparse" && v20Sw.landSparse.name === "iso3d_swatch_rainforest_land_sparse.png", JSON.stringify(v20Sw));
check("v20 swatch selection: unknown style throws", (() => { try { chooseIso3dSwatch({ style: "watercolor", promptClass: "LAND" }); return false; } catch (e) { return /Unknown iso3d style/.test(e.message); } })());
const v20BaseArgs = {
  width: v18Dec.width, height: v18Dec.height, qaMaskRgb: v18Dec.qaMaskRgb, channels: v18Dec.channels,
  waterMask: v18Dec.channels.water, footprintBoxes: v18Dec.footprintBoxes, activeMask: v18Dec.activeMask,
  scaleCap: v18Dec.stats.scaleCap,
  options: { ...ISO3D_GEOMETRY_BASE_DEFAULTS, borderClearPx: Math.ceil(Math.min(v18Dec.width, v18Dec.height) * 0.035) },
};
const v20Base = renderIso3dGeometryBaseRgb(v20BaseArgs);
const v20Base2 = renderIso3dGeometryBaseRgb(v20BaseArgs);
check("v20 geometry base: local deterministic render with border clear, roof/wall/outline pixels and stable rerender", v20Base.stats.deterministic === true
  && v20Base.width === 256 && v20Base.height === 256 && v20Base.stats.borderClearPx === 9
  && v20Base.stats.footprintBoxes === v18Dec.footprintBoxes.length && v20Base.stats.activeBoxes >= 1
  && v20Base.stats.roofPixels > 0 && v20Base.stats.wallPixels > 0 && v20Base.stats.outlinePixels > 0 && v20Base.stats.groundPixels > 0
  && Math.abs(v20Base.data[0] - 238) <= 7 && Math.abs(v20Base.data[1] - 236) <= 7 && Math.abs(v20Base.data[2] - 230) <= 7
  && Buffer.compare(Buffer.from(v20Base.data), Buffer.from(v20Base2.data)) === 0
  && ISO3D_GEOMETRY_BASE_DEFAULTS.borderClearPx === 0 && ISO3D_GEOMETRY_BASE_DEFAULTS.grainAmp > 0, JSON.stringify(v20Base.stats));
const v20BaseRgb = { width: v20Base.width, height: v20Base.height, data: v20Base.data };
const v20BaseQa = ISO3D_STYLES.map((style) => ({
  style,
  alignment: evaluateIso3dFootprintAlignmentQa({ renderRgb: v20BaseRgb, qaMask: v18Dec.qaMaskRgb, style }),
  isolation: evaluateIso3dIsolationQa({ renderRgb: v20BaseRgb, qaMask: v18Dec.qaMaskRgb, style }),
  hallucination: evaluateIso3dStructureHallucinationQa({ renderRgb: v20BaseRgb, qaMask: v18Dec.qaMaskRgb, waterMask: null, maskWidth: v18Dec.width, maskHeight: v18Dec.height, style }),
}));
check("v20 geometry base: passes alignment, isolation and hallucination QA for all five styles with zero paid geometry calls", v20BaseQa.every((r) => r.alignment.ok === true && r.isolation.ok === true && r.hallucination.ok === true
  && r.alignment.road_crossings === 0 && r.alignment.edge_iou_min >= ISO3D_ALIGNMENT_LIMITS.minEdgeIou && r.alignment.corner_iou_min >= ISO3D_ALIGNMENT_LIMITS.minCornerIou
  && r.isolation.max_box_area_ratio <= ISO3D_ISOLATION_LIMITS.maxBoxAreaRatio && r.hallucination.merged_components === 0 && r.hallucination.hero_buildings === 0), JSON.stringify(v20BaseQa.map((r) => ({ style: r.style, align: r.alignment.ok, edge: r.alignment.edge_iou_min, iso: r.isolation.ok, box: r.isolation.max_box_area_ratio, hal: r.hallucination.ok, fails: [...r.alignment.failures, ...r.isolation.failures, ...r.hallucination.failures] }))));
// v20 isolation attribution: a tiny source box next to a larger box (1-block gap) must not absorb its neighbour rendered blocks
const v20IsoMask = { width: SIZE, height: SIZE, channels: { building: new Uint8Array(SIZE * SIZE), roadStroke: new Uint8Array(SIZE * SIZE), waterBoundary: new Uint8Array(SIZE * SIZE) } };
for (let y = 80; y < 96; y++) for (let x = 80; x < 96; x++) v20IsoMask.channels.building[y * SIZE + x] = 255;
for (let y = 80; y < 112; y++) for (let x = 112; x < 144; x++) v20IsoMask.channels.building[y * SIZE + x] = 255;
const v20IsoRender = makeRgb([226, 223, 216]);
for (const [x0, y0, x1, y1] of [[80, 80, 96, 96], [112, 80, 144, 112]]) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) paintRect(v20IsoRender, x, y, x + 1, y + 1, (((x >> 1) + (y >> 1)) & 1) ? [170, 130, 90] : [210, 170, 120]);
}
const v20Iso = evaluateIso3dIsolationQa({ renderRgb: v20IsoRender, qaMask: v20IsoMask, style: "isometric" });
check("v20 isolation QA attribution: rendered blocks are assigned to the nearest source box within the pad window", v20Iso.ok === true && v20Iso.failures.length === 0 && v20Iso.max_box_area_ratio === 1 && v20Iso.max_box_at && v20Iso.max_box_at.render_blocks === 4 && v20Iso.max_box_at.source_blocks === 4, JSON.stringify(v20Iso));
// v20 alignment erosion: a 2px neutral dark ink band on a building border is not a road crossing
const v20EdgeMask = { width: SIZE, height: SIZE, channels: { building: new Uint8Array(SIZE * SIZE), roadStroke: new Uint8Array(SIZE * SIZE), waterBoundary: new Uint8Array(SIZE * SIZE) } };
for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) v20EdgeMask.channels.building[y * SIZE + x] = 255;
const v20EdgeRender = makeRgb([226, 223, 216]);
for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) paintRect(v20EdgeRender, x, y, x + 1, y + 1, (((x >> 1) + (y >> 1)) & 1) ? [235, 229, 214] : [214, 202, 184]);
paintRect(v20EdgeRender, 100, 100, 140, 102, [90, 90, 90]);
const v20Edge = evaluateIso3dFootprintAlignmentQa({ renderRgb: v20EdgeRender, qaMask: v20EdgeMask, style: "isometric" });
check("v20 alignment QA erosion: a 2px neutral dark outline band inside a building is ignored by the road-crossing detector", v20Edge.ok === true && v20Edge.road_crossings === 0 && v20Edge.render_road_crossings === 0 && !v20Edge.failures.includes("FAIL_ROAD_CROSSING") && v20Edge.edge_iou_min >= ISO3D_ALIGNMENT_LIMITS.minEdgeIou, JSON.stringify({ road: v20Edge.road_crossings, edge: v20Edge.edge_iou_min, failures: v20Edge.failures }));
// v22 deterministic inked proxy (mandatory Stage-2 input_image_0 for all 5 iso3d styles)
const v22Boxes = [...v18Dec.footprintBoxes, { x: 40, y: 40, w: 48, h: 20 }, { x: 100, y: 40, w: 16, h: 16 }];
const v22Args = (style) => ({
  width: v18Dec.width, height: v18Dec.height, style,
  footprintBoxes: v22Boxes, channels: v18Dec.channels,
  waterMask: v18Dec.channels.water, activeMask: v18Dec.activeMask,
  options: { ...ISO3D_INKED_PROXY_DEFAULTS },
});
const v22Renders = ISO3D_STYLES.map((style) => renderIso3dInkedProxySvg(v22Args(style)));
check("v22 inked proxy: mandatory constants/defaults and five-class box classifier", ISO3D_INKED_PROXY_MANDATORY === true && ISO3D_INKED_PROXY_DEFAULTS.mandatory === true
  && ISO3D_INKED_PROXY_DEFAULTS.denseUrban === false
  && ISO3D_INKED_PROXY_CLASSES.join(",") === "vault,dome,vermilion,slate,tower"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 48, h: 20 }) === "vault"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 30, h: 30 }) === "dome"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 16, h: 16 }) === "vermilion"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 8, h: 8 }) === "slate"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 8, h: 60 }) === "vault"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 8, h: 60 }, { denseUrban: true }) === "tower"
  && classifyIso3dInkedBox({ x: 0, y: 0, w: 10, h: 10, tower: true }, { denseUrban: true }) === "tower");
check("v22 inked proxy: deterministic SVG render marks mandatory, draws every footprint box and all 4 base classes in all 5 styles", v22Renders.every((r, i) => {
  const st = r.stats;
  return st.deterministic === true && st.mandatory === true && st.style === ISO3D_STYLES[i]
    && st.width === v18Dec.width && st.height === v18Dec.height
    && st.footprintBoxes === v22Boxes.length && st.buildingsDrawn === v22Boxes.length
    && ["vault", "dome", "vermilion", "slate"].every((c) => st.classCounts[c] >= 1)
    && st.classCounts.tower === 0 && st.towerCount === 0 && st.denseUrban === false
    && Object.values(st.classCounts).reduce((a, b) => a + b, 0) === st.buildingsDrawn
    && r.svg.startsWith("<svg ") && r.svg.includes('stroke="') && r.svg.endsWith("</svg>");
}) && renderIso3dInkedProxySvg(v22Args("sinosphere")).svg === v22Renders[ISO3D_STYLES.indexOf("sinosphere")].svg, JSON.stringify(v22Renders.map((r) => ({ style: r.stats.style, n: r.stats.buildingsDrawn, c: r.stats.classCounts }))));
check("v22 inked proxy: style-aware palette yields five distinct renders with per-style file names", new Set(v22Renders.map((r) => r.svg)).size === 5
  && ISO3D_STYLES.every((s) => iso3dInkedProxyName(s) === "iso3d_inked_proxy_" + s + ".png")
  && (() => { try { iso3dInkedProxyName("watercolor"); return false; } catch (e) { return /Unknown iso3d style/.test(e.message); } })(), "inked proxy renders/styles not distinct");
const v22DenseRenders = ISO3D_STYLES.map((style) => renderIso3dInkedProxySvg({
  ...v22Args(style),
  footprintBoxes: [...v22Boxes, { x: 160, y: 90, w: 8, h: 30, tower: true }, { x: 200, y: 100, w: 10, h: 26 }],
  options: { ...ISO3D_INKED_PROXY_DEFAULTS, denseUrban: true },
}));
check("v22 inked proxy: dense urban skyline mode renders skyscraper towers for all 5 styles", v22DenseRenders.every((r) => {
  const st = r.stats;
  return st.denseUrban === true && st.classCounts.tower >= 2 && st.towerCount === st.classCounts.tower
    && st.buildingsDrawn === v22Boxes.length + 2 && r.svg.includes('stroke="') && r.svg.endsWith("</svg>");
}), JSON.stringify(v22DenseRenders.map((r) => ({ style: r.stats.style, c: r.stats.classCounts }))));
check("v22 inked proxy: swatch-derived paint uses exact palette hexes for all 5 styles", ISO3D_STYLES.every((style) => {
  const paint = iso3dSwatchPaint(style);
  const allowed = new Set([...iso3dSwatchPalette(style, "land"), ...iso3dSwatchPalette(style, "forest"), ...iso3dSwatchPalette(style, "water"), ...iso3dSwatchPalette(style, "coast"), ...iso3dSwatchPalette(style, "land", "sparse")]);
  const keys = ["ground", "groundAlt", "vault", "dome", "vermilion", "slate", "wall", "timber", "green", "glass", "water"];
  return Object.keys(paint).length === 13 && /^#[0-9a-f]{6}$/i.test(paint.ink) && /^#[0-9a-f]{6}$/i.test(paint.accent)
    && keys.every((k) => /^#[0-9a-f]{6}$/i.test(paint[k]) && allowed.has(paint[k]));
}), "swatch paint not palette-aligned");
// v22 R2 base-tile -> inked proxy analyzer (lib/iso3d_tile_proxy.mjs)
function v22TileRgb(w, h, paint) {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 3; const c = paint(x, y);
    raw[p] = c[0]; raw[p + 1] = c[1]; raw[p + 2] = c[2];
  }
  return raw;
}
const v22SparseRaw = v22TileRgb(64, 64, (x, y) => {
  if (x >= 48 && y < 16) return [120, 170, 210];
  if (x >= 6 && x < 18 && y >= 8 && y < 22) return [45, 45, 45];
  if (x >= 24 && x < 36 && y >= 30 && y < 38) return [45, 45, 45];
  if (x >= 40 && x < 45 && y >= 40 && y < 47) return [45, 45, 45];
  return [235, 228, 210];
});
const v22DenseRaw = v22TileRgb(64, 64, (x, y) => {
  if (x >= 6 && x < 12 && y >= 4 && y < 31) return [232, 220, 198];
  if (x >= 20 && x < 36 && y >= 10 && y < 23) return [232, 220, 198];
  if (x >= 40 && x < 47 && y >= 34 && y < 40) return [232, 220, 198];
  return [48, 58, 70];
});
const v22TileOpts = { denseMinArea: 20, towerMinHeight: 18, towerMinAspect: 1.25, towerMinArea: 500 };
const v22SparseAnalysis = analyzeIso3dBaseTileRgb(v22SparseRaw, 64, 64);
const v22DenseAnalysis = analyzeIso3dBaseTileRgb(v22DenseRaw, 64, 64, v22TileOpts);
const v22DenseAnalysis2 = analyzeIso3dBaseTileRgb(v22DenseRaw, 64, 64, v22TileOpts);
check("v22 tile proxy: sparse tile (dark buildings on light ground) selects sparse mode with 3 boxes, no towers and water mask", v22SparseAnalysis.stats.mode === "sparse" && v22SparseAnalysis.stats.denseUrban === false && v22SparseAnalysis.boxes.length === 3 && v22SparseAnalysis.stats.towerFlags === 0 && Math.abs(v22SparseAnalysis.stats.waterFrac - 0.0625) < 0.001 && v22SparseAnalysis.water[0] === 0 && v22SparseAnalysis.water[63] === 1, JSON.stringify(v22SparseAnalysis.stats));
check("v22 tile proxy: dense tile (cream buildings on dark ground) selects dense mode, flags towers and is deterministic", v22DenseAnalysis.stats.mode === "dense" && v22DenseAnalysis.stats.denseUrban === true && v22DenseAnalysis.boxes.length === 3 && v22DenseAnalysis.stats.towerFlags === 1 && v22DenseAnalysis.stats.waterFrac === 0 && v22DenseAnalysis.stats.darkLandShare > 0.85 && v22DenseAnalysis.stats.boxes === v22DenseAnalysis.boxes.length && JSON.stringify(v22DenseAnalysis.boxes) === JSON.stringify(v22DenseAnalysis2.boxes) && JSON.stringify(v22DenseAnalysis.stats) === JSON.stringify(v22DenseAnalysis2.stats) && ISO3D_TILE_PROXY_DEFAULTS.denseDarkLandMin === 0.45, JSON.stringify(v22DenseAnalysis.stats));
const v22TileDenseRenders = ISO3D_STYLES.map((style) => renderIso3dInkedProxySvg({
  width: 64, height: 64, style,
  footprintBoxes: v22DenseAnalysis.boxes,
  channels: { water: v22DenseAnalysis.water },
  activeMask: null,
  options: { ...ISO3D_INKED_PROXY_DEFAULTS, denseUrban: true },
}));
check("v22 tile proxy: dense tile boxes render tower class in 5 distinct swatch-style proxies", v22TileDenseRenders.every((r) => {
  const st = r.stats;
  return st.denseUrban === true && st.classCounts.tower === 1 && st.towerCount === 1 && st.buildingsDrawn === 3 && st.paletteSource === "iso3d_swatches" && r.svg.endsWith("</svg>");
}) && new Set(v22TileDenseRenders.map((r) => r.svg)).size === 5, JSON.stringify(v22TileDenseRenders.map((r) => ({ style: r.stats.style, c: r.stats.classCounts }))));
// v23 dense high-rise canyon proxy routing, neutral massing, post-pass and prompts
const v23SparseRoute = routeIso3dProxyMode(v22SparseAnalysis);
const v23DenseRoute = routeIso3dProxyMode(v22DenseAnalysis);
check("v23 canyon routing: sparse -> inked_proxy lowrise; dense -> canyon_massing highrise style-neutral", v23SparseRoute.densityClass === "sparse" && v23SparseRoute.heightClass === "lowrise" && v23SparseRoute.proxyMode === "inked_proxy" && v23SparseRoute.styleNeutral === false && v23DenseRoute.densityClass === "dense" && v23DenseRoute.heightClass === "highrise" && v23DenseRoute.proxyMode === "canyon_massing" && v23DenseRoute.styleNeutral === true && v23DenseRoute.towers === 1 && v23DenseRoute.boxes === 3, JSON.stringify({ s: v23SparseRoute, d: v23DenseRoute }));
const v23CanyonA = buildIso3dCanyonProxyRgb({ raw: v22DenseRaw, width: 64, height: 64, analysis: v22DenseAnalysis });
const v23CanyonB = buildIso3dCanyonProxyRgb({ raw: v22DenseRaw, width: 64, height: 64, analysis: v22DenseAnalysis });
let v23NeutralGround = true, v23BoxInk = 0;
for (let p = 0; p < 64 * 64; p++) {
  const i = p * 3;
  if (v23CanyonA.masks.building[p]) {
    if (v23CanyonA.data[i] === 28 && v23CanyonA.data[i + 1] === 32 && v23CanyonA.data[i + 2] === 36) v23BoxInk++;
    continue;
  }
  if (v23CanyonA.data[i] !== v23CanyonA.data[i + 1] || v23CanyonA.data[i] !== v23CanyonA.data[i + 2]) { v23NeutralGround = false; break; }
}
check("v23 canyon proxy: neutral greyscale ground massing, semantic lock, footprint ink boxes drawn last, deterministic", v23NeutralGround && v23BoxInk > 0 && v23CanyonA.data.length === 64 * 64 * 3 && v23CanyonA.data.equals(v23CanyonB.data) && v23CanyonA.stats.proxyMode === "canyon_massing" && v23CanyonA.stats.styleNeutral === true && v23CanyonA.stats.geometryStyleNeutral === true && v23CanyonA.stats.paletteSource === "neutral" && v23CanyonA.stats.width === 64 && v23CanyonA.stats.height === 64 && v23CanyonA.stats.toneLow === ISO3D_CANYON_PROXY_DEFAULTS.toneLow && v23CanyonA.stats.inkPixels > 0 && v23CanyonA.stats.streetPixels > 0 && v23CanyonA.stats.levels === ISO3D_CANYON_PROXY_DEFAULTS.levels && v23CanyonA.stats.semanticColorLocked === true && v23CanyonA.stats.buildingsDrawn === 3 && v23CanyonA.stats.footprintOutlinePx >= 2 && v23CanyonA.stats.footprintBoxInkPixels === v23BoxInk, JSON.stringify(v23CanyonA.stats));
const v23RenderBuf = Buffer.alloc(64 * 64 * 3, 128);
const v23ShoreMask = new Uint8Array(64 * 64);
v23ShoreMask[10] = 1;
const v23Lock = lockIso3dDenseStructureRgb({ renderRgb: { data: v23RenderBuf, width: 64, height: 64 }, width: 64, height: 64, masks: { width: 64, height: 64, street: v23CanyonA.masks.street, shoreline: v23ShoreMask } });
const v23RoofIdx = 10 * 64 + 8;
check("v23 dense street/shoreline lock: re-composites trough + shoreline masks at low opacity and leaves roofs untouched", v23Lock.applied === true && v23Lock.stats.proxyMode === "dense_structure_lock" && v23Lock.stats.streetPixels === v23CanyonA.stats.streetPixels && v23Lock.stats.shorelinePixels === 1 && v23Lock.stats.changedPixels > 0 && v23CanyonA.masks.street[v23RoofIdx] === 0 && v23Lock.data[v23RoofIdx * 3] === 128 && v23Lock.data[10 * 3] !== 128 && v23Lock.stats.streetOpacity === ISO3D_DENSE_STREET_LOCK_DEFAULTS.streetOpacity && v23Lock.stats.shorelineOpacity === ISO3D_DENSE_STREET_LOCK_DEFAULTS.shorelineOpacity, JSON.stringify(v23Lock.stats));
const v23DensePrompts = ISO3D_STYLES.map((style) => buildIso3dFanoutPrompt({ style, promptClass: "LAND", waterFrac: 0.1372, builtFrac: 0.7513, forestFrac: 0.0064, densityClass: "DENSE", route: "STANDARD", biomeTier: "URBAN_DENSE", geometrySource: "render", strict: true }));
const v23SparsePrompts = ISO3D_STYLES.map((style) => buildIso3dFanoutPrompt({ style, promptClass: "LAND", waterFrac: 0.01, builtFrac: 0.1, densityClass: "SPARSE", route: "COASTAL_SPARSE", strict: true }));
check("v23 dense high-rise prompts: two-tier clauses per style, sparse keeps locked tokens", ISO3D_STYLES.every((style, i) => { const d = v23DensePrompts[i], s = v23SparsePrompts[i]; const clause = ISO3D_FANOUT_DENSE_HIGHRISE_CLAUSES[style]; return d.ok === true && d.denseHighRise === true && d.denseClause === clause && d.prompt.includes("Dense high-rise district") && d.prompt.includes("dense built tile") && d.prompt.length <= 1400 && s.ok === true && s.denseHighRise === false && s.denseClause === null && !s.prompt.includes("Dense high-rise district"); }) && v23DensePrompts[ISO3D_STYLES.indexOf("studioghibli")].prompt.includes("no low cottages or village clusters") && v23DensePrompts[ISO3D_STYLES.indexOf("rainforest")].prompt.includes("no low huts or forest-floor villages") && v23DensePrompts[ISO3D_STYLES.indexOf("isometric")].prompt.includes("street grid") && v23DensePrompts[ISO3D_STYLES.indexOf("cyberpunk")].prompt.includes("mega-block") && v23DensePrompts[ISO3D_STYLES.indexOf("sinosphere")].prompt.includes("do not dissolve blocks into open plazas"), JSON.stringify(v23DensePrompts.map((p) => ({ s: p.style, len: p.prompt.length, hi: p.denseHighRise }))));

// v24 six-tier tileset architecture: tier routing, intermediate proxies,
// pure-terrain bypass gate, prompt clauses and post-composite overlay options.
const v24TierBoundaries = [
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.1, structureCount: 0 }), "PURE_WATER_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.1, structureCount: 4 }), "SPARSE_COASTAL"],
  [classifyIso3dTier({ builtFrac: 0.05, waterFrac: 0, structureCount: 2 }), "SUBURBAN_LOWRISE"],
  [classifyIso3dTier({ builtFrac: 0.249, waterFrac: 0, structureCount: 2 }), "SUBURBAN_LOWRISE"],
  [classifyIso3dTier({ builtFrac: 0.25, waterFrac: 0, structureCount: 2 }), "URBAN_MIDRISE_GRID"],
  [classifyIso3dTier({ builtFrac: 0.549, waterFrac: 0, structureCount: 2 }), "URBAN_MIDRISE_GRID"],
  [classifyIso3dTier({ builtFrac: 0.55, waterFrac: 0, structureCount: 2 }), "DENSE_HIGHRISE"],
  [classifyIso3dTier({ builtFrac: 0.40, waterFrac: 0.15, structureCount: 2 }), "MIXED_WATERFRONT_CANAL"],
  [classifyIso3dTier({ builtFrac: 0.40, waterFrac: 0.74, structureCount: 2 }), "MIXED_WATERFRONT_CANAL"],
  [classifyIso3dTier({ builtFrac: 0.60, waterFrac: 0.60, structureCount: 2 }), "MIXED_WATERFRONT_CANAL"],
  [classifyIso3dTier({ builtFrac: 0.40, waterFrac: 0.75, structureCount: 2 }), "WATER_DOMINANT_ARCHIPELAGO"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.40, structureCount: 0 }), "PURE_WATER_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.40, structureCount: 2 }), "SPARSE_COASTAL"],
];
check("v24/v25 tier router: twelve tiers, exact threshold boundaries and waterfront precedence", ISO3D_TIER_NAMES.length === 12 && ISO3D_TIER_NAMES.join(",") === "SPARSE_COASTAL,SUBURBAN_LOWRISE,URBAN_MIDRISE_GRID,MIXED_WATERFRONT_CANAL,DENSE_HIGHRISE,PURE_WATER_OPEN_TERRAIN,FOREST_CANOPY,LOGISTICS_INDUSTRIAL_PORT,BARREN_OPEN_TERRAIN,INSTITUTIONAL_CAMPUS,HISTORIC_ROW_LOWRISE,WATER_DOMINANT_ARCHIPELAGO" && v24TierBoundaries.every(([r, tier]) => r.tier === tier) && ISO3D_TIER_THRESHOLDS.pureBuiltMax === 0.05 && ISO3D_TIER_THRESHOLDS.suburbanBuiltMax === 0.25 && ISO3D_TIER_THRESHOLDS.midriseBuiltMax === 0.55 && ISO3D_TIER_THRESHOLDS.denseBuiltMin === 0.55 && ISO3D_TIER_THRESHOLDS.waterfrontWaterMin === 0.15 && ISO3D_TIER_THRESHOLDS.waterfrontWaterMax === 0.75 && classifyIso3dTier({ builtFrac: 0.01, waterFrac: 0, structureCount: 0 }).fluxBypass === true && classifyIso3dTier({ builtFrac: 0.01, waterFrac: 0, structureCount: 1 }).proxyMode === "inked_proxy" && classifyIso3dTier({ builtFrac: 0.12, waterFrac: 0, structureCount: 1 }).proxyMode === "suburban_lowrise_proxy" && classifyIso3dTier({ builtFrac: 0.4, waterFrac: 0, structureCount: 1 }).proxyMode === "midrise_grid_proxy" && classifyIso3dTier({ builtFrac: 0.4, waterFrac: 0.3, structureCount: 1 }).proxyMode === "waterfront_canal_proxy" && classifyIso3dTier({ builtFrac: 0.6, waterFrac: 0.1, structureCount: 1 }).proxyMode === "canyon_massing", JSON.stringify(v24TierBoundaries.map(([r]) => r.tier)));

// Source analyzer built share drives the same tier decisions as the R2 proxy updater.
const v24PureRaw = v22TileRgb(64, 64, (x, y) => (x >= 48 && y < 16 ? [120, 170, 210] : [235, 228, 210]));
const v24SparseRaw = v22TileRgb(64, 64, (x, y) => {
  const inBox = (x0, y0) => x >= x0 && x < x0 + 5 && y >= y0 && y < y0 + 6;
  if (inBox(6, 8) || inBox(30, 30) || inBox(50, 48)) return [45, 45, 45];
  return [235, 228, 210];
});
const v24SubRaw = v22TileRgb(64, 64, (x, y) => {
  const gx = Math.floor(x / 8), gy = Math.floor(y / 8);
  const lx = x % 8, ly = y % 8;
  if (gx % 2 === 0 && gy % 2 === 0 && lx >= 1 && lx < 7 && ly >= 1 && ly < 7) return [45, 45, 45];
  return [235, 228, 210];
});
const v24WaterRaw = v22TileRgb(64, 64, (x, y) => {
  if (x >= 40 && !(x >= 34 && x < 42 && y >= 10 && y < 20)) return [120, 170, 210];
  if (x >= 6 && x < 18 && y >= 6 && y < 18) return [45, 45, 45];
  if (x >= 34 && x < 42 && y >= 10 && y < 20) return [45, 45, 45];
  return [235, 228, 210];
});
const v24PureAn = analyzeIso3dBaseTileRgb(v24PureRaw, 64, 64);
const v24SparseAn = analyzeIso3dBaseTileRgb(v24SparseRaw, 64, 64);
const v24SubAn = analyzeIso3dBaseTileRgb(v24SubRaw, 64, 64);
const v24WaterAn = analyzeIso3dBaseTileRgb(v24WaterRaw, 64, 64);
const v24PureRoute = classifyIso3dTierFromAnalysis(v24PureAn);
const v24SparseRoute = classifyIso3dTierFromAnalysis(v24SparseAn);
const v24SubRoute = classifyIso3dTierFromAnalysis(v24SubAn);
const v24WaterRoute = classifyIso3dTierFromAnalysis(v24WaterAn);
const v24DenseRoute2 = classifyIso3dTierFromAnalysis(v22DenseAnalysis);
check("v24 analyzer built share: pure water/plain -> PURE, scattered dots -> SPARSE, 0.14 dots -> SUBURBAN, waterfront -> WATERFRONT, dense -> DENSE", v24PureAn.stats.builtFrac < 0.05 && v24PureAn.stats.structureCount === 0 && v24PureRoute.tier === "PURE_WATER_OPEN_TERRAIN" && v24SparseAn.stats.builtFrac < 0.05 && v24SparseAn.stats.structureCount === 3 && v24SparseRoute.tier === "SPARSE_COASTAL" && v24SubAn.stats.builtFrac >= 0.05 && v24SubAn.stats.builtFrac < 0.25 && v24SubRoute.tier === "SUBURBAN_LOWRISE" && v24WaterAn.stats.waterFrac >= 0.15 && v24WaterAn.stats.waterFrac < 0.75 && v24WaterAn.stats.builtFrac >= 0.05 && v24WaterRoute.tier === "MIXED_WATERFRONT_CANAL" && v22DenseAnalysis.stats.builtFrac >= 0.55 && v24DenseRoute2.tier === "DENSE_HIGHRISE" && v24DenseRoute2.heightClass === "highrise" && v24SubAn.stats.builtMetric === "dark-roof-coverage" && v22DenseAnalysis.stats.builtMetric === "urban-fabric-land-share", JSON.stringify({ pure: v24PureAn.stats.builtFrac, sparse: v24SparseAn.stats.builtFrac, sub: v24SubAn.stats.builtFrac, water: [v24WaterAn.stats.builtFrac, v24WaterAn.stats.waterFrac], dense: v22DenseAnalysis.stats.builtFrac }));

// SUBURBAN_LOWRISE proxy: unmerged footprint polygons, thin ink outlines,
// 1-2 story sqrt(area) extrusion, neutral ground with anchored olive cues.
const v24SubW = 128;
const v24SubRaw2 = v22TileRgb(v24SubW, v24SubW, (x, y) => [235, 228, 210]);
const v24SubBaseAn = analyzeIso3dBaseTileRgb(v24SubRaw2, v24SubW, v24SubW);
const v24SubAn2 = {
  ...v24SubBaseAn,
  boxes: [
    { x: 12, y: 12, w: 6, h: 6, area: 36 },
    { x: 40, y: 20, w: 24, h: 24, area: 576 },
    { x: 92, y: 74, w: 16, h: 12, area: 192 },
  ],
};
const v24SubProxyA = buildIso3dSuburbanProxyRgb({ raw: v24SubRaw2, width: v24SubW, height: v24SubW, analysis: v24SubAn2 });
const v24SubProxyB = buildIso3dSuburbanProxyRgb({ raw: v24SubRaw2, width: v24SubW, height: v24SubW, analysis: v24SubAn2 });
const v24SubPx = (px, py) => { const i = (py * v24SubW + px) * 3; return [v24SubProxyA.data[i], v24SubProxyA.data[i + 1], v24SubProxyA.data[i + 2]]; };
const v24SubFar = v24SubPx(2, 2);
const v24SubNearBox = [];
for (let y = 0; y < v24SubW; y++) for (let x = 0; x < v24SubW; x++) { if (v24SubProxyA.masks.grassCue[y * v24SubW + x]) v24SubNearBox.push([x, y]); }
const v24SubAnchored = v24SubNearBox.every(([x, y]) => v24SubAn2.boxes.some((b) => x >= b.x - 8 && x < b.x + b.w + 8 && y >= b.y - 8 && y < b.y + b.h + 8));
const v24SubOlive = v24SubNearBox.length ? v24SubNearBox.map(([x, y]) => v24SubPx(x, y)).find((c) => c[1] > c[0] && c[0] > c[2]) : null;
const v24SubInk = (() => { let n = 0; for (let i = 0; i < v24SubProxyA.data.length; i += 3) if (v24SubProxyA.data[i] === 38 && v24SubProxyA.data[i + 1] === 42 && v24SubProxyA.data[i + 2] === 46) n++; return n; })();
check("v24 suburban proxy: unmerged boxes, thin ink outlines, 1-2 story sqrt(area) clamp, neutral ground + anchored olive cues", v24SubProxyA.data.equals(v24SubProxyB.data) && v24SubProxyA.stats.proxyMode === "suburban_lowrise_proxy" && v24SubProxyA.stats.tier === "SUBURBAN_LOWRISE" && v24SubProxyA.stats.styleNeutral === true && v24SubProxyA.stats.buildingsDrawn === 3 && v24SubProxyA.stats.mergedCompounds === 0 && v24SubProxyA.stats.footprintBoxes === 3 && v24SubProxyA.stats.storiesMin === 1 && v24SubProxyA.stats.storiesMax === 2 && v24SubProxyA.stats.storyMaxClamp === 2 && v24SubInk > 20 && v24SubFar[0] === v24SubFar[1] && v24SubFar[1] === v24SubFar[2] && Math.abs(v24SubFar[0] - ISO3D_TIER_PROXY_DEFAULTS.suburbanGroundTone) <= 10 && v24SubProxyA.stats.grassCuePixels > 50 && v24SubProxyA.stats.grassCueAnchored === true && v24SubAnchored && !!v24SubOlive && v24SubProxyA.stats.classCounts.slate === 3 && v24SubProxyA.stats.towerCount === 0, JSON.stringify(v24SubProxyA.stats));

// URBAN_MIDRISE_GRID proxy: neutral greyscale/AO block perimeter massing with
// 2-6 story stepped luminance bands, flat suppressed courtyards and clean troughs.
const v24MidW = 256;
const v24MidRaw = v22TileRgb(v24MidW, v24MidW, (x, y) => {
  const lx = x % 32, ly = y % 32;
  if (lx >= 4 && lx < 20 && ly >= 4 && ly < 20) return [232, 220, 198];
  return [48, 58, 70];
});
const v24MidAn = analyzeIso3dBaseTileRgb(v24MidRaw, v24MidW, v24MidW);
const v24MidProxyA = buildIso3dMidriseProxyRgb({ raw: v24MidRaw, width: v24MidW, height: v24MidW, analysis: v24MidAn });
const v24MidProxyB = buildIso3dMidriseProxyRgb({ raw: v24MidRaw, width: v24MidW, height: v24MidW, analysis: v24MidAn });
let v24MidNeutral = true;
const v24MidTones = new Set();
let v24MidCourtUniq = new Set();
for (let p = 0; p < v24MidW * v24MidW; p++) {
  const i = p * 3;
  if (v24MidProxyA.data[i] !== v24MidProxyA.data[i + 1] || v24MidProxyA.data[i] !== v24MidProxyA.data[i + 2]) { v24MidNeutral = false; break; }
  if (v24MidProxyA.masks.building[p]) v24MidTones.add(v24MidProxyA.data[i]);
  if (v24MidProxyA.masks.courtyard[p]) v24MidCourtUniq.add(v24MidProxyA.data[i]);
}
const v24MidSt = v24MidProxyA.stats;
check("v24 midrise proxy: neutral greyscale/AO, 2-6 story stepped bands, flat courtyards, clean continuous street troughs + intersections", v24MidNeutral && v24MidProxyA.data.equals(v24MidProxyB.data) && v24MidSt.proxyMode === "midrise_grid_proxy" && v24MidSt.tier === "URBAN_MIDRISE_GRID" && v24MidSt.styleNeutral === true && v24MidSt.builtBlocks >= 20 && v24MidSt.storiesMin >= 2 && v24MidSt.storiesMax <= 6 && v24MidSt.courtyardSuppressedBlocks === v24MidSt.builtBlocks && v24MidTones.size >= 3 && v24MidCourtUniq.size === 1 && v24MidSt.streetPixels > 0 && v24MidSt.intersectionPixels > 0 && v24MidSt.buildingPixels > 0 && v24MidSt.bandPixels > 0 && v24MidSt.footprintBoxes > 0, JSON.stringify({ blocks: v24MidSt.builtBlocks, smin: v24MidSt.storiesMin, smax: v24MidSt.storiesMax, tones: v24MidTones.size, street: v24MidSt.streetPixels, inter: v24MidSt.intersectionPixels, court: v24MidSt.courtyardPixels }));

// MIXED_WATERFRONT_CANAL proxy: hard-clipped flat neutral water plane, erased
// footprints touching water, 2-4 px seawall ink contour, land-only boxes.
const v24WfProxyA = buildIso3dWaterfrontProxyRgb({ raw: v24WaterRaw, width: 64, height: 64, analysis: v24WaterAn });
const v24WfProxyB = buildIso3dWaterfrontProxyRgb({ raw: v24WaterRaw, width: 64, height: 64, analysis: v24WaterAn });
const v24WfWaterRgb = ISO3D_SEMANTIC_DEFAULT_RGB.water;
let v24WfFlat = true, v24WfWaterOverlap = 0;
for (let p = 0; p < 64 * 64; p++) {
  const i = p * 3;
  if (v24WaterAn.water[p]) {
    if (v24WfProxyA.data[i] !== v24WfWaterRgb[0] || v24WfProxyA.data[i + 1] !== v24WfWaterRgb[1] || v24WfProxyA.data[i + 2] !== v24WfWaterRgb[2]) v24WfFlat = false;
    if (v24WfProxyA.masks.building[p]) v24WfWaterOverlap++;
  }
}
const v24WfSt = v24WfProxyA.stats;
check("v24 waterfront proxy: hard water clip, locked blue flat water plane, coastal footprints kept, 2-4 px seawall contour", v24WfProxyA.data.equals(v24WfProxyB.data) && v24WfSt.proxyMode === "waterfront_canal_proxy" && v24WfSt.tier === "MIXED_WATERFRONT_CANAL" && v24WfSt.styleNeutral === true && v24WfSt.geometryStyleNeutral === true && v24WfFlat && v24WfWaterOverlap === 0 && v24WfSt.waterFlat === true && v24WfSt.semanticColorLocked === true && v24WfSt.waterRgb.join(",") === v24WfWaterRgb.join(",") && v24WfSt.buildingsDrawn === 2 && v24WfSt.erasedTouchingWater === 0 && v24WfSt.erasedFootprints === 0 && v24WfSt.coastalClippedBoxes === 0 && v24WfSt.footprintBoxes === 2 && v24WfSt.seawallPx >= 2 && v24WfSt.seawallPx <= 4 && v24WfSt.seawallPixels > 0 && v24WfSt.waterPixels > 0 && v24WfSt.landPixels > 0 && v24WfSt.towerCount === 0, JSON.stringify(v24WfSt));

// PURE_WATER_OPEN_TERRAIN: deterministic zero-structure plate with border collar;
// QA gate fails on any connected structure region or low style contrast.
const v24PureW = 128;
const v24PureRaw2 = v22TileRgb(v24PureW, v24PureW, (x, y) => {
  const n = 0.5 + 0.5 * Math.sin(x / 11) * Math.cos(y / 13);
  if (x >= 96 && y < 32) return [70 + Math.round(n * 8), 132 + Math.round(n * 8), 176 + Math.round(n * 8)];
  return [196 + Math.round(n * 6), 188 + Math.round(n * 6), 150 + Math.round(n * 5)];
});
const v24PureAn2 = analyzeIso3dBaseTileRgb(v24PureRaw2, v24PureW, v24PureW);
const v24PureA = buildIso3dPureTerrainRgb({ raw: v24PureRaw2, width: v24PureW, height: v24PureW, analysis: v24PureAn2, style: "isometric" });
const v24PureB = buildIso3dPureTerrainRgb({ raw: v24PureRaw2, width: v24PureW, height: v24PureW, analysis: v24PureAn2, style: "isometric" });
const v24PureRgb = { data: v24PureA.data, width: v24PureW, height: v24PureW };
const v24PureStruct = detectIso3dConnectedStructures(v24PureRgb, { waterMask: v24PureAn2.water, maskWidth: v24PureW, maskHeight: v24PureW });
const v24PureGateClean = evaluateIso3dPureTerrainGate({ renderRgb: v24PureRgb, style: "isometric" });
const v24FakeStructData = Buffer.from(v24PureA.data);
for (let y = 40; y < 72; y++) for (let x = 40; x < 72; x++) {
  const i = (y * v24PureW + x) * 3;
  const tone = (x + y) % 2 ? 228 : 118;
  v24FakeStructData[i] = tone; v24FakeStructData[i + 1] = tone; v24FakeStructData[i + 2] = tone;
}
const v24FakeGate = evaluateIso3dPureTerrainGate({ renderRgb: { data: v24FakeStructData, width: v24PureW, height: v24PureW }, style: "isometric" });
check("v24 pure terrain: deterministic zero-structure plate, border collar, clean QA pass and structure-region FAIL_UNRENDERED", v24PureA.data.equals(v24PureB.data) && v24PureA.stats.proxyMode === "deterministic_pure" && v24PureA.stats.tier === "PURE_WATER_OPEN_TERRAIN" && v24PureA.stats.zeroStructures === true && v24PureA.stats.structures === 0 && v24PureA.stats.buildingsDrawn === 0 && v24PureA.stats.builtBlocks === 0 && v24PureA.stats.borderCollarRefPx === 24 && ISO3D_TIER_PROXY_DEFAULTS.pureBorderCollarPx >= 16 && ISO3D_TIER_PROXY_DEFAULTS.pureBorderCollarPx <= 32 && v24PureA.stats.borderCollarPx === Math.max(2, Math.round(24 * v24PureW / 1024)) && v24PureStruct.regions === 0 && v24PureStruct.structureBlocks === 0 && v24PureGateClean.ok === true && v24PureGateClean.structureClean === true && v24PureGateClean.failures.length === 0 && v24FakeGate.ok === false && v24FakeGate.structureClean === false && v24FakeGate.structures.regions > 0 && v24FakeGate.failures.includes("FAIL_UNRENDERED") && v24FakeGate.reasons.includes("structure-region-detected"), JSON.stringify({ clean: v24PureStruct, fake: v24FakeGate.structures, col: v24PureA.stats.borderCollarPx }));

// v24 prompt tier clauses for every style.
const v24PromptArgs = (tier, style) => ({
  style,
  promptClass: tier === "MIXED_WATERFRONT_CANAL" ? "WATER_STYLE" : "LAND",
  waterFrac: tier === "MIXED_WATERFRONT_CANAL" ? 0.3 : 0,
  builtFrac: tier === "SUBURBAN_LOWRISE" ? 0.12 : tier === "URBAN_MIDRISE_GRID" ? 0.4 : tier === "MIXED_WATERFRONT_CANAL" ? 0.3 : tier === "DENSE_HIGHRISE" ? 0.7 : 0.02,
  forestFrac: 0.05,
  densityClass: tier === "SUBURBAN_LOWRISE" || tier === "SPARSE_COASTAL" ? "SPARSE" : "DENSE",
  route: "STANDARD",
  biomeTier: tier === "SUBURBAN_LOWRISE" ? "SUBURBAN_MIXED" : "URBAN_DENSE",
  tilesetTier: tier,
  geometrySource: "render",
  strict: true,
});
const v24SubPrompts = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("SUBURBAN_LOWRISE", s)));
const v24MidPrompts = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("URBAN_MIDRISE_GRID", s)));
const v24WfPrompts = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("MIXED_WATERFRONT_CANAL", s)));
const v24DensePrompts2 = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("DENSE_HIGHRISE", s)));
const v24SparsePrompts2 = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("SPARSE_COASTAL", s)));
const v24PurePrompts = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt(v24PromptArgs("PURE_WATER_OPEN_TERRAIN", s)));
const v24PromptOk = (arr, tier) => arr.every((p, i) => {
  const style = ISO3D_STYLES[i];
  const clause = ISO3D_FANOUT_TIER_CLAUSES[tier][style];
  return p.ok === true && p.tilesetTier === tier && (p.tierClause || "") === clause && p.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && p.prompt.includes(clause) && p.prompt.includes("input_image_0") && p.prompt.includes("input_image_1");
});
check("v24 prompts: suburban/midrise/waterfront/dense/sparse/pure tier clauses for all 5 styles within 1400 chars", v24PromptOk(v24SubPrompts, "SUBURBAN_LOWRISE") && v24PromptOk(v24MidPrompts, "URBAN_MIDRISE_GRID") && v24PromptOk(v24WfPrompts, "MIXED_WATERFRONT_CANAL") && v24PromptOk(v24DensePrompts2, "DENSE_HIGHRISE") && v24PromptOk(v24SparsePrompts2, "SPARSE_COASTAL") && v24PromptOk(v24PurePrompts, "PURE_WATER_OPEN_TERRAIN"), JSON.stringify({ sub: v24SubPrompts.map((p) => p.prompt.length), mid: v24MidPrompts.map((p) => p.prompt.length), wf: v24WfPrompts.map((p) => p.prompt.length) }));
check("v24 prompts: tier constraints — suburban detached 1-2 story no towers/compounds, midrise 2-6 story blocks/cornices/frontage/no park-village, waterfront seawall+preserve water, pure zero buildings", v24SubPrompts.every((p) => p.prompt.includes("detached low-rise houses") && p.prompt.includes("1-2 story") && p.prompt.includes("no multi-story towers and no merged compounds") && p.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS_LOCKED[p.style]) && p.scaleLock === ISO3D_FANOUT_TIER_LOCKS.SUBURBAN_LOWRISE && !p.prompt.includes("micro-scale 1-story footprints"))
  && v24MidPrompts.every((p) => p.prompt.includes("continuous 2-6 story street blocks") && p.prompt.includes("consistent cornice lines") && p.prompt.includes("ground-floor retail") && p.denseHighRise === false && p.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS[p.style]) && p.scaleLock === ISO3D_FANOUT_TIER_LOCKS.URBAN_MIDRISE_GRID && !p.prompt.includes("micro-scale 1-story footprints"))
  && v24MidPrompts[ISO3D_STYLES.indexOf("studioghibli")].prompt.includes("no floating cottages or park-village priors") && v24MidPrompts[ISO3D_STYLES.indexOf("rainforest")].prompt.includes("no floating cottages or park-village priors")
  && v24WfPrompts.every((p) => p.prompt.includes("seawall and promenade boundary") && p.prompt.includes("low-to-mid-rise") && p.prompt.includes("preserve water surface, do not convert water into sand or plazas") && p.hasWater === true && p.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS[p.style]) && p.scaleLock === ISO3D_FANOUT_TIER_LOCKS.MIXED_WATERFRONT_CANAL)
  && v24DensePrompts2.every((p) => p.denseHighRise === true && p.prompt.includes("Dense high-rise district") && p.scaleLock === null)
  && v24SparsePrompts2.every((p) => p.lockedStyle === true && p.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS_LOCKED[p.style]) && p.scaleLock === ISO3D_FANOUT_TIER_LOCKS.SPARSE_COASTAL)
  && v24PurePrompts.every((p) => p.prompt.includes("zero buildings, towers, domes or timber structures") && p.scaleLock === ISO3D_FANOUT_TIER_LOCKS.PURE_WATER_OPEN_TERRAIN), JSON.stringify({ sub: v24SubPrompts[0].prompt.slice(0, 200), mid: v24MidPrompts[0].prompt.slice(0, 200) }));

// Post-composite overlay options: road-only (suburban/midrise/waterfront) and
// low-opacity avenue + intersection lock.
const v24OvW = 16;
const v24OvBase = Buffer.alloc(v24OvW * v24OvW * 3, 128);
const v24OvRoad = new Uint8Array(v24OvW * v24OvW);
const v24OvWater = new Uint8Array(v24OvW * v24OvW);
const v24OvBuilding = new Uint8Array(v24OvW * v24OvW);
for (let i = 0; i < v24OvW; i++) { v24OvRoad[8 * v24OvW + i] = 255; v24OvRoad[i * v24OvW + 8] = 255; }
v24OvWater[2 * v24OvW + 2] = 255;
v24OvBuilding[8 * v24OvW + 0] = 255;
const v24OvMask = { channels: { building: v24OvBuilding, road: v24OvRoad, waterBoundary: v24OvWater } };
const v24Ov = compositeIso3dVectorOverlayRgb({
  renderRgb: { data: v24OvBase, width: v24OvW, height: v24OvW },
  qaMask: v24OvMask,
  opacity: ISO3D_TIER_POST_DEFAULTS.midriseRoadOpacity,
  roadOnly: true,
  intersectionOpacity: ISO3D_TIER_POST_DEFAULTS.midriseIntersectionOpacity,
  intersectionRadius: 3,
});
const v24OvPx = (x, y) => v24Ov.data[(y * v24OvW + x) * 3];
const v24OvInterDelta = Math.abs(v24OvPx(8, 8) - 128);
const v24OvRoadDelta = Math.abs(v24OvPx(4, 8) - 128);
check("v24 post-composite overlay: roadOnly skips water boundary and building pixels; low-opacity avenue + intersection lock stronger at crossings", v24Ov.applied === true && v24Ov.stats.roadOnly === true && v24Ov.stats.waterPixels === 0 && v24OvPx(2, 2) === 128 && v24OvPx(0, 8) === 128 && v24Ov.stats.roadPixels > 0 && v24Ov.stats.intersectionPixels > 0 && v24Ov.stats.intersectionOpacity === ISO3D_TIER_POST_DEFAULTS.midriseIntersectionOpacity && v24OvRoadDelta > 0 && v24OvInterDelta > v24OvRoadDelta && ISO3D_TIER_POST_DEFAULTS.suburbanRoadOpacity > ISO3D_TIER_POST_DEFAULTS.midriseRoadOpacity && ISO3D_TIER_POST_DEFAULTS.waterfrontWaterLockFeatherPx === 3 && ISO3D_TIER_POST_DEFAULTS.midriseRoadOpacity <= 0.25, JSON.stringify(v24Ov.stats));

// v25 additional six tiers: forest canopy, logistics/industrial port, barren
// open terrain, institutional campus, historic row lowrise and water-dominant
// archipelago. Analyzer metrics, exact routing boundaries, deterministic
// forest/barren plates, neutral proxies, prompts and post defaults.
const v25ForestRaw = v22TileRgb(128, 128, (x, y) => { const n = (x * 7 + y * 13) % 17; return [58 + n, 118 + n, 62 + (n >> 1)]; });
const v25BarrenRaw = v22TileRgb(128, 128, (x, y) => { const n = (x * 5 + y * 11) % 13; return [196 + n, 168 + n, 128 + n]; });
const v25ForestAn = analyzeIso3dBaseTileRgb(v25ForestRaw, 128, 128);
const v25BarrenAn = analyzeIso3dBaseTileRgb(v25BarrenRaw, 128, 128);
const v25ForestRoute = classifyIso3dTierFromAnalysis(v25ForestAn);
const v25BarrenRoute = classifyIso3dTierFromAnalysis(v25BarrenAn);
const v25TierBoundaries = [
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0, structureCount: 0, forestFrac: 0.50 }), "FOREST_CANOPY"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0, structureCount: 0, forestFrac: 0.49 }), "PURE_WATER_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0, structureCount: 1, forestFrac: 0.90 }), "SPARSE_COASTAL"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.05, structureCount: 0, greenFrac: 0.25 }), "BARREN_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0.06, structureCount: 0, greenFrac: 0.10 }), "PURE_WATER_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.03, waterFrac: 0, structureCount: 0, greenFrac: 0.26 }), "PURE_WATER_OPEN_TERRAIN"],
  [classifyIso3dTier({ builtFrac: 0.05, waterFrac: 0.75, structureCount: 2 }), "WATER_DOMINANT_ARCHIPELAGO"],
  [classifyIso3dTier({ builtFrac: 0.049, waterFrac: 0.75, structureCount: 2 }), "SPARSE_COASTAL"],
  [classifyIso3dTier({ builtFrac: 0.30, waterFrac: 0.749, structureCount: 2 }), "MIXED_WATERFRONT_CANAL"],
  [classifyIso3dTier({ builtFrac: 0.15, waterFrac: 0, structureCount: 2, greenFrac: null, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "LOGISTICS_INDUSTRIAL_PORT"],
  [classifyIso3dTier({ builtFrac: 0.15, waterFrac: 0, structureCount: 2, greenFrac: 0.15, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "INSTITUTIONAL_CAMPUS"],
  [classifyIso3dTier({ builtFrac: 0.149, waterFrac: 0, structureCount: 2, greenFrac: 0.05, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "SUBURBAN_LOWRISE"],
  [classifyIso3dTier({ builtFrac: 0.20, waterFrac: 0.15, structureCount: 2, greenFrac: 0.20, largeRoofShare: 0.70, medianRoofAreaFrac: 0.01, towerRatio: 0, boxCount: 3 }), "LOGISTICS_INDUSTRIAL_PORT"],
  [classifyIso3dTier({ builtFrac: 0.10, waterFrac: 0, structureCount: 2, greenFrac: 0.15, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "INSTITUTIONAL_CAMPUS"],
  [classifyIso3dTier({ builtFrac: 0.399, waterFrac: 0, structureCount: 2, greenFrac: 0.20, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "INSTITUTIONAL_CAMPUS"],
  [classifyIso3dTier({ builtFrac: 0.40, waterFrac: 0, structureCount: 2, greenFrac: 0.20, largeRoofShare: 0.55, medianRoofAreaFrac: 0.001, towerRatio: 0.04, boxCount: 3 }), "URBAN_MIDRISE_GRID"],
  [classifyIso3dTier({ builtFrac: 0.10, waterFrac: 0, structureCount: 2, greenFrac: 0.05, largeRoofShare: 0.35, medianRoofAreaFrac: 0.0006, towerRatio: 0.05, boxCount: 40 }), "HISTORIC_ROW_LOWRISE"],
  [classifyIso3dTier({ builtFrac: 0.10, waterFrac: 0, structureCount: 2, greenFrac: 0.05, largeRoofShare: 0.35, medianRoofAreaFrac: 0.0006, towerRatio: 0.05, boxCount: 39 }), "SUBURBAN_LOWRISE"],
  [classifyIso3dTier({ builtFrac: 0.30, waterFrac: 0, structureCount: 2, greenFrac: 0.05, largeRoofShare: 0.35, medianRoofAreaFrac: 0.00061, towerRatio: 0, boxCount: 60 }), "URBAN_MIDRISE_GRID"],
  [classifyIso3dTier({ builtFrac: 0.30, waterFrac: 0, structureCount: 2, greenFrac: 0.05, largeRoofShare: 0.36, medianRoofAreaFrac: 0.0005, towerRatio: 0, boxCount: 60 }), "URBAN_MIDRISE_GRID"],
];
const v25PortRoute = classifyIso3dTier({ builtFrac: 0.20, waterFrac: 0.15, structureCount: 2, greenFrac: 0.20, largeRoofShare: 0.70, medianRoofAreaFrac: 0.01, towerRatio: 0, boxCount: 3 });
check("v25 tier router: six new tiers with exact threshold boundaries, precedence and deterministic/neutral modes",
  v25TierBoundaries.every(([r, tier]) => r.tier === tier) &&
  v25ForestRoute.tier === "FOREST_CANOPY" && v25ForestRoute.fluxBypass === true && v25ForestRoute.styleNeutral === false && v25ForestRoute.proxyMode === "deterministic_forest" &&
  v25BarrenRoute.tier === "BARREN_OPEN_TERRAIN" && v25BarrenRoute.fluxBypass === true && v25BarrenRoute.styleNeutral === false && v25BarrenRoute.proxyMode === "deterministic_barren" &&
  classifyIso3dTier({ builtFrac: 0.2, waterFrac: 0, structureCount: 2, largeRoofShare: 0.7, medianRoofAreaFrac: 0.01, towerRatio: 0, greenFrac: 0.05, boxCount: 3 }).proxyMode === "logistics_industrial_proxy" &&
  classifyIso3dTier({ builtFrac: 0.2, waterFrac: 0, structureCount: 2, largeRoofShare: 0.7, medianRoofAreaFrac: 0.01, towerRatio: 0, greenFrac: 0.2, boxCount: 3 }).proxyMode === "campus_institutional_proxy" &&
  classifyIso3dTier({ builtFrac: 0.3, waterFrac: 0, structureCount: 50, largeRoofShare: 0.1, medianRoofAreaFrac: 0.0003, towerRatio: 0, boxCount: 80 }).proxyMode === "historic_row_proxy" &&
  classifyIso3dTier({ builtFrac: 0.08, waterFrac: 0.8, structureCount: 3 }).proxyMode === "archipelago_proxy" &&
  classifyIso3dTier({ builtFrac: 0.2, waterFrac: 0.15, structureCount: 2, greenFrac: 0.2, largeRoofShare: 0.7, medianRoofAreaFrac: 0.01, towerRatio: 0, boxCount: 3 }).styleNeutral === true &&
  v25PortRoute.reasons.includes("port-water") &&
  ISO3D_TIER_THRESHOLDS.forestCanopyForestMin === 0.50 && ISO3D_TIER_THRESHOLDS.barrenGreenMax === 0.25 && ISO3D_TIER_THRESHOLDS.archipelagoWaterMin === 0.75 &&
  ISO3D_TIER_THRESHOLDS.logisticsBuiltMin === 0.15 && ISO3D_TIER_THRESHOLDS.campusGreenMin === 0.15 && ISO3D_TIER_THRESHOLDS.historicMinBoxCount === 40,
  JSON.stringify(v25TierBoundaries.map(([r]) => r.tier)));
check("v25 analyzer metrics: towerRatio, largeRoofShare, medianRoofAreaFrac and roofBoxes populated for sparse and dense analyses",
  Number.isFinite(v25ForestAn.stats.towerRatio) && Number.isFinite(v25BarrenAn.stats.largeRoofShare) && Number.isFinite(v25ForestAn.stats.medianRoofAreaFrac) &&
  typeof v25ForestAn.stats.roofBoxes === "number" && Array.isArray(v25ForestAn.roofBoxes) && Array.isArray(v22DenseAnalysis.roofBoxes) &&
  v22DenseAnalysis.stats.towerRatio > 0 && v22DenseAnalysis.stats.largeRoofShare > 0 && v22DenseAnalysis.stats.medianRoofAreaFrac > 0 &&
  v22DenseAnalysis.stats.roofBoxes === v22DenseAnalysis.roofBoxes.length && Number.isFinite(v25ForestAn.stats.roadFrac) && Number.isFinite(v22DenseAnalysis.stats.roadFrac),
  JSON.stringify({ tower: v22DenseAnalysis.stats.towerRatio, share: v22DenseAnalysis.stats.largeRoofShare, med: v22DenseAnalysis.stats.medianRoofAreaFrac, roofBoxes: v22DenseAnalysis.stats.roofBoxes }));

// FOREST_CANOPY: deterministic per-style canopy plate, zero built, mirror
// collar, clean QA green-exempt pass for all styles; neutral structure fails.
const v25ForestP = buildIso3dForestProxyRgb({ raw: v25ForestRaw, width: 128, height: 128, analysis: v25ForestAn, style: "isometric" });
const v25ForestP2 = buildIso3dForestProxyRgb({ raw: v25ForestRaw, width: 128, height: 128, analysis: v25ForestAn, style: "isometric" });
const v25ForestRows = ISO3D_STYLES.map((style) => {
  const p = buildIso3dForestProxyRgb({ raw: v25ForestRaw, width: 128, height: 128, analysis: v25ForestAn, style });
  const g = evaluateIso3dPureTerrainGate({ renderRgb: { data: p.data, width: 128, height: 128 }, style, terrainKind: "forest" });
  return { style, p, g };
});
const v25ForestFakeData = Buffer.from(v25ForestP.data);
for (let y = 48; y < 80; y++) for (let x = 48; x < 80; x++) {
  const i = (y * 128 + x) * 3;
  const tone = (x + y) % 2 ? 228 : 118;
  v25ForestFakeData[i] = tone; v25ForestFakeData[i + 1] = tone; v25ForestFakeData[i + 2] = tone;
}
const v25ForestFakeGate = evaluateIso3dPureTerrainGate({ renderRgb: { data: v25ForestFakeData, width: 128, height: 128 }, style: "isometric", terrainKind: "forest" });
check("v25 forest canopy: deterministic per-style zero-built canopy plate, mirror collar, pure QA green-exempt for all 5 styles, fake structure fails",
  v25ForestP.data.equals(v25ForestP2.data) && v25ForestP.stats.proxyMode === "deterministic_forest" && v25ForestP.stats.tier === "FOREST_CANOPY" &&
  v25ForestP.stats.zeroBuilt === true && v25ForestP.stats.zeroStructures === true && v25ForestP.stats.buildingsDrawn === 0 && v25ForestP.stats.structures === 0 &&
  v25ForestP.stats.forestBlocks > 0 && v25ForestP.stats.treeBlocks + v25ForestP.stats.canopyBlocks === v25ForestP.stats.forestBlocks &&
  v25ForestP.stats.styleNeutral === false && v25ForestP.stats.fluxBypass === true && v25ForestP.stats.borderCollarRefPx === 24 &&
  v25ForestP.stats.borderCollarPx === Math.max(2, Math.round(24 * 128 / 1024)) &&
  new Set(v25ForestRows.map((r) => r.p.data.toString("base64"))).size === 5 &&
  v25ForestRows.every((r) => r.p.stats.style === r.style && r.g.ok === true && r.g.structureClean === true && r.g.terrainKind === "forest" && r.g.structures.regions === 0 && r.g.structures.structureBlocks === 0) &&
  v25ForestFakeGate.ok === false && v25ForestFakeGate.reasons.includes("structure-region-detected"),
  JSON.stringify({ s: v25ForestP.stats, gates: v25ForestRows.map((r) => [r.style, r.g.ok, r.g.structures.structureBlocks]) }));

// BARREN_OPEN_TERRAIN: deterministic per-style barren terrain plate, zero
// structures, collar, natural-terrain QA exemption; neutral structure fails.
const v25BarrenRows = ISO3D_STYLES.map((style) => {
  const p = buildIso3dBarrenProxyRgb({ raw: v25BarrenRaw, width: 128, height: 128, analysis: v25BarrenAn, style });
  const g = evaluateIso3dPureTerrainGate({ renderRgb: { data: p.data, width: 128, height: 128 }, style, terrainKind: "barren" });
  return { style, p, g };
});
const v25BarrenP = v25BarrenRows[ISO3D_STYLES.indexOf("isometric")].p;
const v25BarrenP2 = buildIso3dBarrenProxyRgb({ raw: v25BarrenRaw, width: 128, height: 128, analysis: v25BarrenAn, style: "isometric" });
const v25BarrenFakeData = Buffer.from(v25BarrenP.data);
for (let y = 40; y < 72; y++) for (let x = 40; x < 72; x++) {
  const i = (y * 128 + x) * 3;
  const tone = (x + y) % 2 ? 228 : 118;
  v25BarrenFakeData[i] = tone; v25BarrenFakeData[i + 1] = tone; v25BarrenFakeData[i + 2] = tone;
}
const v25BarrenFakeGate = evaluateIso3dPureTerrainGate({ renderRgb: { data: v25BarrenFakeData, width: 128, height: 128 }, style: "isometric", terrainKind: "barren" });
check("v25 barren terrain: deterministic per-style barren plate, zero structures, collar, natural-terrain QA pass for all 5 styles, fake structure fails",
  v25BarrenP.data.equals(v25BarrenP2.data) && v25BarrenP.stats.proxyMode === "deterministic_barren" && v25BarrenP.stats.tier === "BARREN_OPEN_TERRAIN" &&
  v25BarrenP.stats.zeroStructures === true && v25BarrenP.stats.barrenMode === true && v25BarrenP.stats.terrainKind === "barren" &&
  v25BarrenP.stats.buildingsDrawn === 0 && v25BarrenP.stats.structures === 0 && v25BarrenP.stats.builtBlocks === 0 &&
  v25BarrenP.stats.styleNeutral === false && v25BarrenP.stats.fluxBypass === true && v25BarrenP.stats.borderCollarPx === 3 &&
  new Set(v25BarrenRows.map((r) => r.p.data.toString("base64"))).size === 5 &&
  v25BarrenRows.every((r) => r.p.stats.style === r.style && r.g.ok === true && r.g.structureClean === true && r.g.terrainKind === "barren" && r.g.structures.regions === 0 && r.g.structures.structureBlocks === 0) &&
  v25BarrenFakeGate.ok === false && v25BarrenFakeGate.reasons.includes("structure-region-detected"),
  JSON.stringify({ st: v25BarrenP.stats, gates: v25BarrenRows.map((r) => [r.style, r.g.ok, r.g.structures.structureBlocks]) }));

// LOGISTICS_INDUSTRIAL_PORT proxy: low 1-2 story flat sheds, paved aprons,
// container rows, land-side seawall for ports, no towers/courtyards/grid.
const v25LogRaw = v22TileRgb(128, 128, (x, y) => {
  if (x >= 100) return [120, 170, 210];
  const b1 = x >= 12 && x < 42 && y >= 20 && y < 40;
  const b2 = x >= 56 && x < 86 && y >= 70 && y < 90;
  if (b1 || b2) return [230, 218, 194];
  if (x >= 46 && x < 54 && y >= 20 && y < 60) return [72, 132, 72];
  if (y >= 104 && y < 112 && x < 100) return [140, 140, 140];
  return [44, 52, 62];
});
const v25LogAn = analyzeIso3dBaseTileRgb(v25LogRaw, 128, 128);
const v25LogRoute = classifyIso3dTierFromAnalysis(v25LogAn);
const v25LogA = buildIso3dLogisticsProxyRgb({ raw: v25LogRaw, width: 128, height: 128, analysis: v25LogAn });
const v25LogB = buildIso3dLogisticsProxyRgb({ raw: v25LogRaw, width: 128, height: 128, analysis: v25LogAn });
check("v25 logistics industrial port proxy: low flat-shed massing, aprons/containers, port sea wall, no towers or grid",
  v25LogRoute.tier === "LOGISTICS_INDUSTRIAL_PORT" && v25LogA.data.equals(v25LogB.data) &&
  v25LogA.stats.proxyMode === "logistics_industrial_proxy" && v25LogA.stats.tier === "LOGISTICS_INDUSTRIAL_PORT" && v25LogA.stats.styleNeutral === true &&
  v25LogA.stats.buildingsDrawn === 2 && v25LogA.stats.largeRoofBoxes === 2 && v25LogA.stats.storiesMin >= 1 && v25LogA.stats.storiesMax <= 2 &&
  v25LogA.stats.storyMaxClamp === ISO3D_TIER_PROXY_DEFAULTS.logisticsMaxStories &&
  v25LogA.stats.containerDashes > 0 && v25LogA.stats.apronPixels > 0 && v25LogA.stats.port === true &&
  v25LogA.stats.waterFlat === true && v25LogA.stats.waterRgb.join(",") === ISO3D_TIER_PROXY_DEFAULTS.logisticsWaterRgb.join(",") && v25LogA.stats.greenPixels > 0 && v25LogA.stats.roadPixels > 0 && v25LogA.stats.seawallPixels > 0 &&
  v25LogA.stats.towerCount === 0 && v25LogA.stats.denseUrban === false,
  JSON.stringify(v25LogA.stats));

// v25 semantic color lock + pre-FLUX proxy QA: VEG_MASK stays in 80..150 and
// WATER_MASK in 185..235 across all five styles (value/sat only); each style
// produces a distinct plate; QA fails on hue drift or missing ink boxes.
const v25SemRows = ISO3D_STYLES.map((style) => {
  const p = buildIso3dLogisticsProxyRgb({ raw: v25LogRaw, width: 128, height: 128, analysis: v25LogAn, style });
  const qa = evaluateStyleProxyQa({
    data: p.data, width: p.width, height: p.height, masks: p.masks, style,
    sourceBuildingCount: v25LogAn.stats.buildingCount, stats: p.stats,
  });
  return { style, p, qa };
});
check("v25 semantic lock: VEG/WATER hues stay in lock bands for all 5 styles with distinct tones and pass proxy QA",
  new Set(v25SemRows.map((r) => r.p.data.toString("base64"))).size === 5 &&
  v25SemRows.every((r) => {
    const sem = r.qa.semanticColor;
    return r.qa.ok === true && r.p.stats.semanticColorLocked === true && r.p.stats.semanticColorStyle === r.style &&
      sem.green.evaluated === true && sem.green.meanHue >= ISO3D_SEMANTIC_HUE_BANDS.green[0] && sem.green.meanHue <= ISO3D_SEMANTIC_HUE_BANDS.green[1] &&
      sem.water.evaluated === true && sem.water.meanHue >= ISO3D_SEMANTIC_HUE_BANDS.water[0] && sem.water.meanHue <= ISO3D_SEMANTIC_HUE_BANDS.water[1] &&
      sem.green.meanSat >= ISO3D_PROXY_QA_LIMITS.minSaturation && sem.water.meanSat >= ISO3D_PROXY_QA_LIMITS.minSaturation &&
      sem.green.meanHue >= ISO3D_SEMANTIC_QA_BANDS.green[0] && sem.green.meanHue <= ISO3D_SEMANTIC_QA_BANDS.green[1] &&
      sem.water.meanHue >= ISO3D_SEMANTIC_QA_BANDS.water[0] && sem.water.meanHue <= ISO3D_SEMANTIC_QA_BANDS.water[1];
  }),
  JSON.stringify(v25SemRows.map((r) => ({ s: r.style, ok: r.qa.ok, g: r.qa.semanticColor.green.meanHue, w: r.qa.semanticColor.water.meanHue, gs: r.qa.semanticColor.green.meanSat, ws: r.qa.semanticColor.water.meanSat, f: r.qa.failures }))));
check("v25 semantic palettes: all 5 style tints are unique, inside lock bands, QA bands exact 75..155 / 180..240",
  new Set(ISO3D_STYLES.map((s) => iso3dSemanticPaint(s).green.hex + ":" + iso3dSemanticPaint(s).water.hex)).size === 5 &&
  ISO3D_STYLES.every((s) => {
    const g = rgbToHsv(...iso3dSemanticRgb(s, "green"));
    const w = rgbToHsv(...iso3dSemanticRgb(s, "water"));
    return g.hue >= ISO3D_SEMANTIC_HUE_BANDS.green[0] && g.hue <= ISO3D_SEMANTIC_HUE_BANDS.green[1] &&
      w.hue >= ISO3D_SEMANTIC_HUE_BANDS.water[0] && w.hue <= ISO3D_SEMANTIC_HUE_BANDS.water[1] &&
      g.sat >= ISO3D_PROXY_QA_LIMITS.minSaturation && w.sat >= ISO3D_PROXY_QA_LIMITS.minSaturation &&
      g.hue >= 75 && g.hue <= 155 && w.hue >= 180 && w.hue <= 240;
  }) &&
  ISO3D_SEMANTIC_QA_BANDS.green[0] === 75 && ISO3D_SEMANTIC_QA_BANDS.green[1] === 155 &&
  ISO3D_SEMANTIC_QA_BANDS.water[0] === 180 && ISO3D_SEMANTIC_QA_BANDS.water[1] === 240 &&
  ISO3D_PROXY_QA_LIMITS.greenHueMin === 75 && ISO3D_PROXY_QA_LIMITS.greenHueMax === 155 &&
  ISO3D_PROXY_QA_LIMITS.waterHueMin === 180 && ISO3D_PROXY_QA_LIMITS.waterHueMax === 240 &&
  ISO3D_PROXY_QA_LIMITS.minSaturation === 0.08 &&
  ISO3D_PROXY_QA_FAILURE_CODES.semanticColorDrift === "FAIL_SEMANTIC_COLOR_DRIFT" &&
  ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes === "FAIL_MISSING_BOXES" &&
  ISO3D_PROXY_QA_FAILURE_CODES.borderSeam === "FAIL_BORDER_SEAM",
  JSON.stringify({ bands: { g: ISO3D_SEMANTIC_HUE_BANDS.green, w: ISO3D_SEMANTIC_HUE_BANDS.water }, qa: { g: ISO3D_SEMANTIC_QA_BANDS.green, w: ISO3D_SEMANTIC_QA_BANDS.water } }));
function v25QaFixture({ drift = false, noInk = false, lb = 0 } = {}) {
  const W = 48, H = 48 + lb * 2, N = W * H;
  const data = Buffer.alloc(N * 3);
  const green = new Uint8Array(N), water = new Uint8Array(N), building = new Uint8Array(N);
  const put = (x, y, c) => { const i = (y * W + x) * 3; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, [150, 150, 150]);
  if (lb > 0) for (let y = 0; y < lb; y++) for (let x = 0; x < W; x++) { put(x, y, [20, 20, 20]); put(x, H - 1 - y, [20, 20, 20]); }
  const oy = lb;
  for (let y = 4; y < 20; y++) for (let x = 4; x < 20; x++) { const p = (y + oy) * W + x; green[p] = 1; put(x, y + oy, drift ? [150, 150, 150] : [95, 168, 81]); }
  for (let y = 4; y < 24; y++) for (let x = 24; x < 44; x++) { const p = (y + oy) * W + x; water[p] = 1; put(x, y + oy, drift ? [150, 150, 150] : [89, 138, 179]); }
  for (let y = 26; y < 42; y++) for (let x = 4; x < 20; x++) {
    const p = (y + oy) * W + x; building[p] = 1;
    const edge = !noInk && (x < 6 || x >= 18 || y < 28 || y >= 40);
    put(x, y + oy, noInk ? [150, 150, 150] : (edge ? [28, 32, 36] : [190, 190, 190]));
  }
  return { data, width: W, height: H, masks: { green, water, building, width: W, height: H }, stats: { buildingsDrawn: noInk ? 0 : 1 } };
}
const v25QaFixtureOk = v25QaFixture();
const v25QaResOk = evaluateStyleProxyQa({ data: v25QaFixtureOk.data, width: v25QaFixtureOk.width, height: v25QaFixtureOk.height, masks: v25QaFixtureOk.masks, style: "isometric", sourceBuildingCount: 3, stats: v25QaFixtureOk.stats });
check("v25 proxy QA: locked green/water + inked BUILT_MASK boxes pass with zero letterbox rows",
  v25QaResOk.ok === true && v25QaResOk.failures.length === 0 && v25QaResOk.boxes.edgeInkDensity >= ISO3D_PROXY_QA_LIMITS.minEdgeInkDensity && v25QaResOk.boxes.letterbox.count === 0 && v25QaResOk.boxes.letterboxOk === true,
  JSON.stringify({ ok: v25QaResOk.ok, boxes: v25QaResOk.boxes, sem: { g: v25QaResOk.semanticColor.green.meanHue, w: v25QaResOk.semanticColor.water.meanHue } }));
const v25QaFixtureDrift = v25QaFixture({ drift: true });
const v25QaResDrift = evaluateStyleProxyQa({ data: v25QaFixtureDrift.data, width: v25QaFixtureDrift.width, height: v25QaFixtureDrift.height, masks: v25QaFixtureDrift.masks, style: "isometric", sourceBuildingCount: 3, stats: v25QaFixtureDrift.stats });
check("v25 proxy QA: grey overwrite inside VEG_MASK/WATER_MASK fails FAIL_SEMANTIC_COLOR_DRIFT",
  v25QaResDrift.ok === false && v25QaResDrift.failures.includes("FAIL_SEMANTIC_COLOR_DRIFT") && v25QaResDrift.semanticColor.green.meanSat < ISO3D_PROXY_QA_LIMITS.minSaturation && v25QaResDrift.semanticColor.water.meanSat < ISO3D_PROXY_QA_LIMITS.minSaturation,
  JSON.stringify({ failures: v25QaResDrift.failures, g: v25QaResDrift.semanticColor.green, w: v25QaResDrift.semanticColor.water }));
const v25QaFixtureNoInk = v25QaFixture({ noInk: true });
const v25QaResNoInk = evaluateStyleProxyQa({ data: v25QaFixtureNoInk.data, width: v25QaFixtureNoInk.width, height: v25QaFixtureNoInk.height, masks: v25QaFixtureNoInk.masks, style: "isometric", sourceBuildingCount: 3, stats: v25QaFixtureNoInk.stats });
check("v25 proxy QA: source_building_count > 0 with blank BUILT_MASK fails FAIL_MISSING_BOXES",
  v25QaResNoInk.ok === false && v25QaResNoInk.failures.includes("FAIL_MISSING_BOXES") && v25QaResNoInk.boxes.edgeInkDensity === 0 && v25QaResNoInk.boxes.drawnOk === false,
  JSON.stringify({ failures: v25QaResNoInk.failures, boxes: v25QaResNoInk.boxes }));
const v25QaFixtureLb = v25QaFixture({ lb: 4 });
const v25QaResLb = evaluateStyleProxyQa({ data: v25QaFixtureLb.data, width: v25QaFixtureLb.width, height: v25QaFixtureLb.height, masks: v25QaFixtureLb.masks, style: "isometric", sourceBuildingCount: 3, stats: v25QaFixtureLb.stats });
check("v25 proxy QA: solid letterbox padding rows fail FAIL_MISSING_BOXES",
  v25QaResLb.ok === false && v25QaResLb.failures.includes("FAIL_MISSING_BOXES") && v25QaResLb.boxes.letterbox.count === 8 && v25QaResLb.boxes.letterboxOk === false,
  JSON.stringify({ failures: v25QaResLb.failures, lb: v25QaResLb.boxes.letterbox }));
const v25QaTinyMask = new Uint8Array(48 * 48); v25QaTinyMask.fill(1, 0, 8);
const v25QaTinyRes = evaluateSemanticMaskColor({ data: v25QaFixtureOk.data, width: 48, height: 48, mask: v25QaTinyMask, kind: "green" });
check("v25 proxy QA: sub-threshold dust masks are reported but skipped (no false drift)", v25QaTinyRes.ok === true && v25QaTinyRes.skippedTinyMask === true && v25QaTinyRes.evaluated === false && v25QaTinyRes.pixels === 8);
const v25CoastRaw = v22TileRgb(64, 64, (x, y) => {
  if (x >= 48) return [120, 170, 210];
  const inBox = (x0, y0) => x >= x0 && x < x0 + 6 && y >= y0 && y < y0 + 6;
  if (inBox(6, 8) || inBox(24, 30) || inBox(10, 44)) return [45, 45, 45];
  return [235, 228, 210];
});
const v25CoastAn = analyzeIso3dBaseTileRgb(v25CoastRaw, 64, 64);
const v25CoastRoute = classifyIso3dTierFromAnalysis(v25CoastAn);
check("v25 building_count guard: source with buildings stays SPARSE (never PURE/FOREST/BARREN) and keeps buildingBoxes",
  v25CoastAn.stats.buildingCount >= 3 && v25CoastAn.stats.buildingBoxes >= 3 && v25CoastAn.buildingBoxes.length >= 3 && v25CoastRoute.tier === "SPARSE_COASTAL" &&
  !["PURE_WATER_OPEN_TERRAIN", "FOREST_CANOPY", "BARREN_OPEN_TERRAIN"].includes(v25CoastRoute.tier),
  JSON.stringify({ bc: v25CoastAn.stats.buildingCount, bb: v25CoastAn.stats.buildingBoxes, tier: v25CoastRoute.tier, reasons: v25CoastRoute.reasons }));

// v26 proxy-compositing fixes: midrise grid/massing strictly gated by
// BUILT_MASK (no checkerboard over parks/streets), dark satellite/nodata
// canopy quadrants flagged and painted as semantic green instead of charcoal,
// strict shape assertions, and border-seam QA.
const v26MidW = 128;
const v26MidRaw = v22TileRgb(v26MidW, v26MidW, (x, y) => {
  if (x >= 96) return [120, 170, 210];
  if (y >= 96) return [72, 140, 72];
  const gx = x % 24, gy = y % 24;
  if (x < 64 && gx >= 6 && gx < 18 && gy >= 6 && gy < 18) return [46, 46, 46];
  return [235, 228, 210];
});
const v26MidAn = analyzeIso3dBaseTileRgb(v26MidRaw, v26MidW, v26MidW);
const v26MidP = buildIso3dMidriseProxyRgb({ raw: v26MidRaw, width: v26MidW, height: v26MidW, analysis: v26MidAn, style: "isometric" });
let v26MidBuiltOutside = 0, v26MidVegOverwritten = 0, v26MidGreenHueOk = true, v26MidRightEmpty = true;
for (let p = 0; p < v26MidW * v26MidW; p++) {
  if (v26MidP.masks.building[p] && !v26MidAn.building[p]) v26MidBuiltOutside++;
  const i = p * 3;
  if (v26MidAn.green[p] || v26MidAn.water[p]) {
    if (v26MidP.masks.building[p] || v26MidP.masks.street[p]) v26MidVegOverwritten++;
    const hsv = rgbToHsv(v26MidP.data[i], v26MidP.data[i + 1], v26MidP.data[i + 2]);
    if (v26MidAn.green[p] && !(hsv.hue >= 75 && hsv.hue <= 155 && hsv.sat >= 0.08)) v26MidGreenHueOk = false;
  }
}
for (let y = 0; y < 96; y++) for (let x = 64; x < 96; x++) {
  const p = y * v26MidW + x;
  if (v26MidP.masks.building[p] || v26MidP.masks.street[p]) v26MidRightEmpty = false;
}
check("v26 midrise grid: massing strictly inside BUILT_MASK, non-built blocks stay ground, VEG/WATER contiguous and hue-locked",
  v26MidP.stats.massingGatedByBuiltMask === true && v26MidP.stats.builtBlocks > 0 &&
  v26MidBuiltOutside === 0 && v26MidVegOverwritten === 0 && v26MidGreenHueOk === true &&
  v26MidGreenHueOk && v26MidRightEmpty === true && v26MidAn.green.some((v) => v) && v26MidAn.water.some((v) => v),
  JSON.stringify({ builtBlocks: v26MidP.stats.builtBlocks, builtOutside: v26MidBuiltOutside, vegOverwritten: v26MidVegOverwritten, rightEmpty: v26MidRightEmpty, streetSource: v26MidP.stats.streetSource }));

const v26NodataW = 128, v26NodataH = 64;
const v26NodataRaw = v22TileRgb(v26NodataW, v26NodataH, (x, y) => {
  if (x < 64) return [18, 38, 21];
  if (x >= 108) return [120, 170, 210];
  if (y < 12) return [72, 140, 72];
  const gx = x % 16, gy = y % 16;
  if (gx >= 5 && gx < 11 && gy >= 5 && gy < 11) return [45, 45, 45];
  return [232, 220, 198];
});
const v26NodataAn = analyzeIso3dBaseTileRgb(v26NodataRaw, v26NodataW, v26NodataH);
const v26NodataAt = (x, y) => y * v26NodataW + x;
const v26NodataFlagged = v26NodataAn.nodata[v26NodataAt(10, 10)] === 1 && v26NodataAn.stats.nodataPixels > 3000 && v26NodataAn.stats.greenFrac < 0.25;
const v26NodataMerged = v26NodataAn.green[v26NodataAt(10, 10)] === 1;
const v26NodataP = buildIso3dCanyonProxyRgb({ raw: v26NodataRaw, width: v26NodataW, height: v26NodataH, analysis: v26NodataAn, style: "isometric" });
let v26NodataGreenOk = true;
for (let y = 0; y < v26NodataH; y++) for (let x = 0; x < 64; x++) {
  const i = (y * v26NodataW + x) * 3;
  const hsv = rgbToHsv(v26NodataP.data[i], v26NodataP.data[i + 1], v26NodataP.data[i + 2]);
  if (!(hsv.hue >= 75 && hsv.hue <= 155 && hsv.sat >= 0.08)) v26NodataGreenOk = false;
}
const v26NodataSeam = evaluateBorderSeamQa({ data: v26NodataP.data, width: v26NodataW, height: v26NodataH, masks: v26NodataP.masks });
check("v26 dark satellite/nodata canopy: flagged, merged into VEG_MASK for painting/QA, painted semantic green (no charcoal) and passes border-seam QA",
  v26NodataFlagged && v26NodataMerged && v26NodataGreenOk && v26NodataSeam.ok === true && v26NodataP.stats.nodataPixels > 3000,
  JSON.stringify({ nodata: v26NodataAn.stats.nodataPixels, gf: v26NodataAn.stats.greenFrac, greenOk: v26NodataGreenOk, seam: v26NodataSeam }));

const v26SeamW = 48, v26SeamH = 48;
const v26SeamDark = Buffer.alloc(v26SeamW * v26SeamH * 3);
const v26SeamClean = Buffer.alloc(v26SeamW * v26SeamH * 3);
for (let y = 0; y < v26SeamH; y++) for (let x = 0; x < v26SeamW; x++) {
  const i = (y * v26SeamW + x) * 3;
  const band = x < 10;
  v26SeamDark[i] = band ? 58 : 150; v26SeamDark[i + 1] = band ? 58 : 150; v26SeamDark[i + 2] = band ? 58 : 150;
  v26SeamClean[i] = band ? 112 : 150; v26SeamClean[i + 1] = band ? 152 : 150; v26SeamClean[i + 2] = band ? 98 : 150;
}
const v26SeamFail = evaluateStyleProxyQa({ data: v26SeamDark, width: v26SeamW, height: v26SeamH, masks: {}, style: "isometric", sourceBuildingCount: 0, stats: null });
const v26SeamPass = evaluateStyleProxyQa({ data: v26SeamClean, width: v26SeamW, height: v26SeamH, masks: {}, style: "isometric", sourceBuildingCount: 0, stats: null });
check("v26 proxy QA: flat charcoal border quadrant fails FAIL_BORDER_SEAM; semantic green band passes",
  v26SeamFail.ok === false && v26SeamFail.failures.includes("FAIL_BORDER_SEAM") && v26SeamFail.seam.ok === false && v26SeamFail.seam.darkBorderBands.some((b) => b.side === "left" && b.width >= 10) &&
  v26SeamPass.ok === true && v26SeamPass.seam.ok === true && v26SeamPass.failures.length === 0,
  JSON.stringify({ failSeam: v26SeamFail.seam, failCodes: v26SeamFail.failures, passSeam: v26SeamPass.seam }));

let v26ShapeLenThrew = false, v26ShapeAspectThrew = false;
try { assertIso3dProxyShapes({ rawLength: 16 * 16 * 3, width: 16, height: 16, masks: { green: new Uint8Array(10) }, label: "test" }); } catch { v26ShapeLenThrew = true; }
try { assertIso3dProxyShapes({ width: 16, height: 16, sourceWidth: 64, sourceHeight: 32, label: "test" }); } catch { v26ShapeAspectThrew = true; }
const v26ShapeOk = assertIso3dProxyShapes({ width: 16, height: 8, sourceWidth: 64, sourceHeight: 32, masks: { green: new Uint8Array(128), water: new Uint8Array(128), building: new Uint8Array(128), nodata: new Uint8Array(128) }, label: "test" });
check("v26 proxy shape invariant: mask length mismatch and canvas/source aspect mismatch throw before compositing",
  v26ShapeLenThrew === true && v26ShapeAspectThrew === true && v26ShapeOk.width === 16 && v26ShapeOk.height === 8 && v26ShapeOk.pixels === 128,
  JSON.stringify({ len: v26ShapeLenThrew, aspect: v26ShapeAspectThrew, ok: v26ShapeOk }));

// INSTITUTIONAL_CAMPUS proxy: unmerged large pavilions, internal courtyards,
// anchored lawn cues, neutral ground, no towers.
const v25CampusRaw = v22TileRgb(128, 128, (x, y) => {
  const boxes = [[10, 12, 30, 20], [70, 16, 30, 20], [20, 78, 30, 20], [88, 78, 30, 20]];
  for (const b of boxes) if (x >= b[0] && x < b[0] + b[2] && y >= b[1] && y < b[1] + b[3]) return [46, 46, 46];
  const lawns = [[46, 14, 22, 34], [10, 50, 50, 22], [72, 42, 30, 26]];
  for (const l of lawns) if (x >= l[0] && x < l[0] + l[2] && y >= l[1] && y < l[1] + l[3]) return [72, 132, 72];
  if (x >= 64 && x < 68 && y >= 50 && y < 77) return [128, 128, 128];
  if (x >= 102 && x < 110 && y >= 50 && y < 62) return [120, 170, 210];
  return [230, 224, 196];
});
const v25CampusAn = analyzeIso3dBaseTileRgb(v25CampusRaw, 128, 128);
const v25CampusRoute = classifyIso3dTierFromAnalysis(v25CampusAn);
const v25CampusA = buildIso3dCampusProxyRgb({ raw: v25CampusRaw, width: 128, height: 128, analysis: v25CampusAn });
const v25CampusB = buildIso3dCampusProxyRgb({ raw: v25CampusRaw, width: 128, height: 128, analysis: v25CampusAn });
check("v25 institutional campus proxy: unmerged large pavilions, internal courtyards, anchored lawn cues, no towers",
  v25CampusRoute.tier === "INSTITUTIONAL_CAMPUS" && v25CampusA.data.equals(v25CampusB.data) &&
  v25CampusA.stats.proxyMode === "campus_institutional_proxy" && v25CampusA.stats.tier === "INSTITUTIONAL_CAMPUS" && v25CampusA.stats.styleNeutral === true &&
  v25CampusA.stats.pavilionBoxes === 4 && v25CampusA.stats.buildingsDrawn === 4 && v25CampusA.stats.courtyardPavilions > 0 &&
  v25CampusA.stats.storiesMax <= 4 && v25CampusA.stats.storyMaxClamp === ISO3D_TIER_PROXY_DEFAULTS.campusMaxStories &&
  v25CampusA.stats.lawnCuePixels > 0 && v25CampusA.stats.lawnCueAnchored === true && v25CampusA.stats.greenPixels > 0 && v25CampusA.stats.roadPixels > 0 && v25CampusA.stats.waterPixels > 0 && v25CampusA.stats.waterRgb.join(",") === ISO3D_TIER_PROXY_DEFAULTS.campusWaterRgb.join(",") && v25CampusA.stats.towerCount === 0,
  JSON.stringify({ route: v25CampusRoute.tier, st: v25CampusA.stats }));

// HISTORIC_ROW_LOWRISE proxy: attached 1-3 story rows, party-wall pairs, fine
// grain, no towers. Raw grid analysis routes the tier; explicit adjacent boxes
// exercise party walls.
const v25HistRaw = v22TileRgb(256, 256, (x, y) => {
  const gx = x % 16, gy = y % 16;
  if (gx >= 4 && gx < 10 && gy >= 4 && gy < 10) return [44, 44, 44];
  if (y >= 220 && y < 228) return [140, 140, 140];
  if (x >= 220 && x < 240 && y >= 180 && y < 200) return [72, 132, 72];
  if (x >= 200 && x < 208 && y >= 180 && y < 192) return [120, 170, 210];
  return [232, 226, 200];
});
const v25HistAn = analyzeIso3dBaseTileRgb(v25HistRaw, 256, 256);
const v25HistRoute = classifyIso3dTierFromAnalysis(v25HistAn);
const v25HistBoxes = [];
for (let i = 0; i < 6; i++) v25HistBoxes.push({ x: 12 + i * 8, y: 20, w: 8, h: 10, area: 80 });
for (let i = 0; i < 4; i++) v25HistBoxes.push({ x: 120, y: 30 + i * 9, w: 10, h: 8, area: 80 });
v25HistBoxes.push({ x: 60, y: 100, w: 18, h: 14, area: 252 });
const v25HistA = buildIso3dHistoricRowProxyRgb({ raw: v25HistRaw, width: 256, height: 256, analysis: { ...v25HistAn, boxes: v25HistBoxes } });
const v25HistB = buildIso3dHistoricRowProxyRgb({ raw: v25HistRaw, width: 256, height: 256, analysis: { ...v25HistAn, boxes: v25HistBoxes } });
check("v25 historic row lowrise proxy: attached 1-3 story rows, party-wall pairs, fine grain, no towers",
  v25HistRoute.tier === "HISTORIC_ROW_LOWRISE" && v25HistA.data.equals(v25HistB.data) &&
  v25HistA.stats.proxyMode === "historic_row_proxy" && v25HistA.stats.tier === "HISTORIC_ROW_LOWRISE" && v25HistA.stats.styleNeutral === true &&
  v25HistA.stats.buildingsDrawn === v25HistBoxes.length && v25HistA.stats.partyWallPairs > 0 &&
  v25HistA.stats.storiesMin >= 1 && v25HistA.stats.storiesMax <= 3 && v25HistA.stats.storyMaxClamp === ISO3D_TIER_PROXY_DEFAULTS.historicMaxStories &&
  v25HistA.stats.greenPixels > 0 && v25HistA.stats.roadPixels > 0 && v25HistA.stats.waterPixels > 0 && v25HistA.stats.waterRgb.join(",") === ISO3D_TIER_PROXY_DEFAULTS.historicWaterRgb.join(",") &&
  v25HistA.stats.towerCount === 0,
  JSON.stringify({ route: v25HistRoute.tier, st: v25HistA.stats }));

// WATER_DOMINANT_ARCHIPELAGO proxy: hard-clipped flat water, island/pier
// footprints clipped to land (never erased), 3 px land-side seawall, no road grid.
const v25ArchRaw = v22TileRgb(128, 128, (x, y) => {
  const landA = x >= 0 && x < 18 && y >= 8 && y < 56;
  const landB = x >= 24 && x < 44 && y >= 76 && y < 120;
  const landC = x >= 74 && x < 94 && y >= 20 && y < 60;
  if (!(landA || landB || landC)) return [120, 170, 210];
  if ((x >= 3 && x < 15 && y >= 14 && y < 48) || (x >= 28 && x < 44 && y >= 82 && y < 112) || (x >= 78 && x < 90 && y >= 26 && y < 52)) return [44, 52, 62];
  if (x >= 24 && x < 28) return [140, 140, 140];
  if (x >= 90 && x < 94) return [72, 132, 72];
  return [230, 224, 196];
});
const v25ArchAn = analyzeIso3dBaseTileRgb(v25ArchRaw, 128, 128);
const v25ArchRoute = classifyIso3dTierFromAnalysis(v25ArchAn);
const v25ArchBoxes = v25ArchAn.boxes.concat([{ x: 12, y: 44, w: 12, h: 16, area: 192 }]);
const v25ArchA = buildIso3dArchipelagoProxyRgb({ raw: v25ArchRaw, width: 128, height: 128, analysis: { ...v25ArchAn, boxes: v25ArchBoxes } });
const v25ArchB = buildIso3dArchipelagoProxyRgb({ raw: v25ArchRaw, width: 128, height: 128, analysis: { ...v25ArchAn, boxes: v25ArchBoxes } });
const v25ArchWaterRgb = ISO3D_TIER_PROXY_DEFAULTS.archipelagoWaterRgb;
let v25ArchFlat = true, v25ArchOverlap = 0;
for (let p = 0; p < 128 * 128; p++) {
  if (!v25ArchAn.water[p]) continue;
  const i = p * 3;
  if (v25ArchA.data[i] !== v25ArchWaterRgb[0] || v25ArchA.data[i + 1] !== v25ArchWaterRgb[1] || v25ArchA.data[i + 2] !== v25ArchWaterRgb[2]) v25ArchFlat = false;
  if (v25ArchA.masks.building[p]) v25ArchOverlap++;
}
check("v25 archipelago proxy: hard-clipped flat water, footprints clipped to land not erased, 3 px land-side seawall, no road grid overlay",
  v25ArchRoute.tier === "WATER_DOMINANT_ARCHIPELAGO" && v25ArchA.data.equals(v25ArchB.data) &&
  v25ArchA.stats.proxyMode === "archipelago_proxy" && v25ArchA.stats.tier === "WATER_DOMINANT_ARCHIPELAGO" && v25ArchA.stats.styleNeutral === true &&
  v25ArchFlat && v25ArchOverlap === 0 && v25ArchA.stats.waterFlat === true && v25ArchA.stats.roadOverlay === false && v25ArchA.stats.sourceRoads === true &&
  v25ArchA.stats.waterRgb.join(",") === ISO3D_TIER_PROXY_DEFAULTS.archipelagoWaterRgb.join(",") && v25ArchA.stats.greenPixels > 0 && v25ArchA.stats.roadPixels > 0 && v25ArchA.stats.waterPixels > 12000 && v25ArchA.stats.landPixels > 0 &&
  v25ArchA.stats.seawallPx === 3 && v25ArchA.stats.seawallPixels > 0 && v25ArchA.stats.islands >= 3 &&
  v25ArchA.stats.buildingsDrawn >= 4 && v25ArchA.stats.clippedFootprintPixels > 0 && v25ArchA.stats.towerCount === 0,
  JSON.stringify({ route: v25ArchRoute.tier, st: v25ArchA.stats }));

// v25 prompt tier clauses for all five styles, within the 1400 char budget.
const v25PromptTiers = ["FOREST_CANOPY", "LOGISTICS_INDUSTRIAL_PORT", "BARREN_OPEN_TERRAIN", "INSTITUTIONAL_CAMPUS", "HISTORIC_ROW_LOWRISE", "WATER_DOMINANT_ARCHIPELAGO"];
const v25PromptArgs = (tier, style) => ({
  style,
  promptClass: tier === "WATER_DOMINANT_ARCHIPELAGO" ? "WATER_STYLE" : "LAND",
  waterFrac: tier === "WATER_DOMINANT_ARCHIPELAGO" ? 0.85 : 0,
  builtFrac: tier === "FOREST_CANOPY" || tier === "BARREN_OPEN_TERRAIN" ? 0.02 : tier === "HISTORIC_ROW_LOWRISE" ? 0.3 : 0.2,
  forestFrac: tier === "FOREST_CANOPY" ? 0.8 : 0.05,
  densityClass: "DENSE",
  route: "STANDARD",
  biomeTier: tier === "INSTITUTIONAL_CAMPUS" || tier === "HISTORIC_ROW_LOWRISE" ? "SUBURBAN_MIXED" : "URBAN_DENSE",
  tilesetTier: tier,
  geometrySource: "render",
  strict: true,
});
const v25PromptRows = [];
for (const tier of v25PromptTiers) for (const style of ISO3D_STYLES) v25PromptRows.push({ tier, style, p: buildIso3dFanoutPrompt(v25PromptArgs(tier, style)) });
const v25PromptOkAll = v25PromptRows.every(({ tier, style, p }) => {
  const clause = ISO3D_FANOUT_TIER_CLAUSES[tier][style];
  return p.ok === true && p.tilesetTier === tier && p.tierClause === clause && p.prompt.includes(clause) &&
    p.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS && p.prompt.includes("input_image_0") && p.prompt.includes("input_image_1") &&
    p.scaleLock === ISO3D_FANOUT_TIER_LOCKS[tier] && p.denseHighRise === false &&
    (tier !== "FOREST_CANOPY" && tier !== "BARREN_OPEN_TERRAIN" ? true : p.lockedStyle === true);
});
check("v25 prompts: six new tier clauses and locks for all 5 styles within 1400 chars; deterministic forest/barren locked style",
  v25PromptOkAll && ISO3D_STYLES.length === 5 && v25PromptRows.length === 30 &&
  v25PromptRows.filter((r) => r.tier === "FOREST_CANOPY").every((r) => r.p.prompt.includes("zero buildings, zero roads") && r.p.prompt.includes(ISO3D_FANOUT_STYLE_TOKENS_LOCKED[r.style])) &&
  v25PromptRows.filter((r) => r.tier === "LOGISTICS_INDUSTRIAL_PORT").every((r) => r.p.prompt.includes("low 1-2 story flat-roofed") && r.p.prompt.includes("no towers, no residential roofs")) &&
  v25PromptRows.filter((r) => r.tier === "BARREN_OPEN_TERRAIN").every((r) => r.p.prompt.includes("zero buildings, towers, domes or structures")) &&
  v25PromptRows.filter((r) => r.tier === "INSTITUTIONAL_CAMPUS").every((r) => r.p.prompt.includes("internal court") && r.p.prompt.includes("no row houses")) &&
  v25PromptRows.filter((r) => r.tier === "HISTORIC_ROW_LOWRISE").every((r) => r.p.prompt.includes("attached 1-3 story") && r.p.prompt.includes("party walls")) &&
  v25PromptRows.filter((r) => r.tier === "WATER_DOMINANT_ARCHIPELAGO").every((r) => r.p.prompt.includes("preserve open water everywhere") && r.p.prompt.includes("no mainland street grid")),
  JSON.stringify(v25PromptRows.filter((r) => !r.p.ok || r.p.prompt.length > ISO3D_FANOUT_PROMPT_MAX_CHARS).map((r) => [r.tier, r.style, r.p.ok, r.p.prompt.length])));
check("v25 post defaults: low-opacity industrial/campus/historic road overlay and archipelago water lock/feather",
  ISO3D_TIER_POST_DEFAULTS.logisticsRoadOpacity <= 0.20 && ISO3D_TIER_POST_DEFAULTS.campusRoadOpacity <= 0.15 &&
  ISO3D_TIER_POST_DEFAULTS.campusRoadOpacity <= ISO3D_TIER_POST_DEFAULTS.logisticsRoadOpacity &&
  ISO3D_TIER_POST_DEFAULTS.historicRoadOpacity > 0.4 && ISO3D_TIER_POST_DEFAULTS.historicRoadOpacity <= ISO3D_TIER_POST_DEFAULTS.suburbanRoadOpacity &&
  ISO3D_TIER_POST_DEFAULTS.historicIntersectionOpacity > 0 && ISO3D_TIER_POST_DEFAULTS.archipelagoWaterLockOpacity > 0.6 &&
  ISO3D_TIER_POST_DEFAULTS.archipelagoWaterLockFeatherPx === 3 && ISO3D_TIER_POST_DEFAULTS.archipelagoPostFeatherPx === 2,
  JSON.stringify({ log: ISO3D_TIER_POST_DEFAULTS.logisticsRoadOpacity, camp: ISO3D_TIER_POST_DEFAULTS.campusRoadOpacity, hist: ISO3D_TIER_POST_DEFAULTS.historicRoadOpacity, arch: ISO3D_TIER_POST_DEFAULTS.archipelagoWaterLockOpacity }));

// v27 composite-tile guard: a source file that stitches a raw satellite panel
// and a rendered proxy panel into one raster must be rejected before any
// analysis, proxy, paid FLUX call or R2 write.
const v27W = 128, v27H = 64;
const v27CompositeRaw = Buffer.alloc(v27W * v27H * 3);
for (let y = 0; y < v27H; y++) {
  for (let x = 0; x < v27W; x++) {
    const i = (y * v27W + x) * 3;
    // Left panel: dark, textured "raw satellite". Right panel: flat proxy paint.
    const left = x < v27W / 2;
    let r = left ? 24 : 150, g = left ? 52 : 200, b = left ? 30 : 120;
    if (left && ((x * 7 + y * 13) % 11) < 3) { r += 22; g += 18; b += 10; }
    v27CompositeRaw[i] = r; v27CompositeRaw[i + 1] = g; v27CompositeRaw[i + 2] = b;
  }
}
const v27Detected = detectIso3dCompositeTile({ data: v27CompositeRaw, width: v27W, height: v27H });
let v27Threw = false, v27Err = null;
try { assertIso3dSinglePanelTile({ data: v27CompositeRaw, width: v27W, height: v27H }); } catch (e) { v27Threw = true; v27Err = e; }
check("v27 composite tile guard: stitched raw-satellite + proxy panel is detected and rejected",
  v27Detected !== null && v27Detected.composite === true && v27Detected.axis === "vertical" &&
  Math.abs(v27Detected.seamFraction - 0.5) <= 0.12 && v27Detected.seamScore >= ISO3D_COMPOSITE_TILE_DEFAULTS.minSeamScore &&
  v27Detected.seamCover >= ISO3D_COMPOSITE_TILE_DEFAULTS.minSeamCover && v27Detected.seamRatio >= ISO3D_COMPOSITE_TILE_DEFAULTS.minSeamRatio &&
  v27Threw === true && v27Err && v27Err.code === "ISO3D_COMPOSITE_TILE" &&
  Array.isArray(v27Err.failureCodes) && v27Err.failureCodes.includes(ISO3D_COMPOSITE_TILE_FAILURE_CODE),
  JSON.stringify({ det: v27Detected, err: v27Err ? v27Err.message : null }));
// A square tile with a dark band is NOT a composite: no wide aspect, no seam.
const v27SquareRaw = Buffer.alloc(64 * 64 * 3);
for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
  const i = (y * 64 + x) * 3;
  const dark = x < 8;
  v27SquareRaw[i] = dark ? 58 : 150; v27SquareRaw[i + 1] = dark ? 58 : 150; v27SquareRaw[i + 2] = dark ? 58 : 150;
}
const v27SquareDet = detectIso3dCompositeTile({ data: v27SquareRaw, width: 64, height: 64 });
check("v27 composite tile guard: square tiles and ordinary wide tiles are not flagged",
  v27SquareDet === null,
  JSON.stringify({ square: v27SquareDet }));
// A wide tile WITHOUT a hard mid seam (one continuous scene) must stay valid.
const v27WideOkRaw = Buffer.alloc(v27W * v27H * 3);
for (let y = 0; y < v27H; y++) for (let x = 0; x < v27W; x++) {
  const i = (y * v27W + x) * 3;
  v27WideOkRaw[i] = 150 + Math.round(40 * Math.sin(x / 20));
  v27WideOkRaw[i + 1] = 170 + Math.round(30 * Math.cos(y / 15));
  v27WideOkRaw[i + 2] = 120;
}
const v27WideDet = detectIso3dCompositeTile({ data: v27WideOkRaw, width: v27W, height: v27H });
check("v27 composite tile guard: a continuous wide tile is accepted (aspect alone is not enough)",
  v27WideDet === null,
  JSON.stringify({ wide: v27WideDet }));

// ---------------------------------------------------------------------------
// v28 contour-only layered input (raw satellite + proxy ink + qa_mask geometry)
// ---------------------------------------------------------------------------
const v28W = 64, v28H = 48;
const v28Base = new Uint8Array(v28W * v28H * 3);
for (let p = 0; p < v28W * v28H; p++) { v28Base[p * 3] = 120; v28Base[p * 3 + 1] = 130; v28Base[p * 3 + 2] = 110; }
// proxy plate: bright ground with one dark 2px ink line at x = 20 and one flat
// dark fill block (must NOT be lifted as contour line work).
const v28Proxy = new Uint8Array(v28W * v28H * 3);
for (let p = 0; p < v28W * v28H; p++) { v28Proxy[p * 3] = 235; v28Proxy[p * 3 + 1] = 235; v28Proxy[p * 3 + 2] = 235; }
for (let y = 0; y < v28H; y++) { for (const x of [20, 21]) { const i = (y * v28W + x) * 3; v28Proxy[i] = 30; v28Proxy[i + 1] = 30; v28Proxy[i + 2] = 34; } }
for (let y = 30; y < 44; y++) { for (let x = 40; x < 60; x++) { const i = (y * v28W + x) * 3; v28Proxy[i] = 20; v28Proxy[i + 1] = 20; v28Proxy[i + 2] = 24; } }
const v28Ink = extractIso3dProxyContourMask({ proxyRgb: { data: v28Proxy, width: v28W, height: v28H } });
const v28InkOnLine = v28Ink.mask[10 * v28W + 20] === 1 && v28Ink.mask[10 * v28W + 21] === 1;
const v28InkNoFill = v28Ink.mask[35 * v28W + 50] === 0;
const v28InkNotGround = v28Ink.mask[5 * v28W + 5] === 0;
check("v28 contour: proxy ink extraction keeps dark line work, drops flat fills and bright ground",
  v28InkOnLine && v28InkNoFill && v28InkNotGround && v28Ink.stats.strokePixels > 0 &&
  v28Ink.stats.strokeFrac < 0.2,
  JSON.stringify({ strokePixels: v28Ink.stats.strokePixels, frac: +v28Ink.stats.strokeFrac.toFixed(4) }));
// qa_mask: R = building fill (block 10..30 x 5..25), G = road centerline (y = 40), B = water boundary (x = 50)
const v28Qa = new Uint8Array(v28W * v28H * 3);
for (let y = 5; y < 25; y++) { for (let x = 10; x < 30; x++) { const i = (y * v28W + x) * 3; v28Qa[i] = 255; } }
for (let x = 0; x < v28W; x++) { const i = (40 * v28W + x) * 3; v28Qa[i + 1] = 255; }
for (let y = 0; y < v28H; y++) { const i = (y * v28W + 50) * 3; v28Qa[i + 2] = 255; }
const v28Geo = extractIso3dQaMaskContours({ qaMask: { data: v28Qa, width: v28W, height: v28H } });
const v28OutlineAtEdge = v28Geo.building[5 * v28W + 10] === 1 && v28Geo.building[15 * v28W + 20] === 0;
check("v28 contour: qa_mask building outline is the fill boundary, road/water strokes extracted",
  v28OutlineAtEdge && v28Geo.stats.outlinePixels > 0 && v28Geo.stats.roadPixels === v28W && v28Geo.stats.waterPixels === v28H,
  JSON.stringify(v28Geo.stats));
const v28Comp = buildIso3dContourCompositeRgb({
  baseRgb: { data: v28Base, width: v28W, height: v28H },
  proxyRgb: { data: v28Proxy, width: v28W, height: v28H },
  qaMask: { data: v28Qa, width: v28W, height: v28H },
  limits: { yardLawnOpacity: 0, yardTreeOpacity: 0 },
});
const v28LineIdx = (10 * v28W + 20) * 3;
const v28GroundIdx = (2 * v28W + 2) * 3;
const v28Darkened = v28Comp.data[v28LineIdx] < v28Base[v28LineIdx];
const v28Unchanged = v28Comp.data[v28GroundIdx] === v28Base[v28GroundIdx];
check("v28 contour: multiply composite darkens contour pixels only and leaves the satellite base untouched elsewhere",
  v28Darkened && v28Unchanged && v28Comp.stats.applied === true && v28Comp.stats.contourPixels > 0 &&
  v28Comp.width === v28W && v28Comp.height === v28H,
  JSON.stringify(v28Comp.stats));
let v28Misaligned = false;
try { buildIso3dContourCompositeRgb({ baseRgb: { data: v28Base, width: v28W, height: v28H }, proxyRgb: { data: v28Proxy, width: v28W, height: v28H + 1 } }); } catch { v28Misaligned = true; }
check("v28 contour: mismatched proxy/base dimensions are rejected", v28Misaligned);
check("v28 contour: blend opacities stay in the 0.35-0.65 band and the blend is multiply",
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS.inkOpacity >= 0.35 && ISO3D_CONTOUR_COMPOSITE_DEFAULTS.inkOpacity <= 0.65 &&
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS.builtOpacity >= 0.35 && ISO3D_CONTOUR_COMPOSITE_DEFAULTS.builtOpacity <= 0.65 &&
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS.roadOpacity >= 0.35 && ISO3D_CONTOUR_COMPOSITE_DEFAULTS.roadOpacity <= 0.65 &&
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS.waterOpacity >= 0.35 && ISO3D_CONTOUR_COMPOSITE_DEFAULTS.waterOpacity <= 0.65 &&
  ISO3D_CONTOUR_COMPOSITE_DEFAULTS.blend === "multiply",
  JSON.stringify(ISO3D_CONTOUR_COMPOSITE_DEFAULTS));
const v28Dil = dilateIso3dMask(v28Geo.building, v28W, v28H, 1);
check("v28 contour: building outline dilates to a stroke of the requested width",
  v28Dil[5 * v28W + 9] === 1 && v28Dil[4 * v28W + 15] === 1 && v28Dil[15 * v28W + 20] === 0);
(() => {
  const W = 16, H = 16;
  const base = new Uint8Array(W * H * 3);
  const qa = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    base[p * 3] = 201; base[p * 3 + 1] = 194; base[p * 3 + 2] = 178; // tan ground (luma ~194)
  }
  for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) qa[(y * W + x) * 3] = 255;
  for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) {
    const i = (y * W + x) * 3;
    base[i] = 242; base[i + 1] = 236; base[i + 2] = 218; // bright cream roof (luma ~236)
  }
  const res = buildIso3dContourCompositeRgb({
    baseRgb: { data: base, width: W, height: H },
    qaMask: { data: qa, width: W, height: H },
    limits: { builtOpacity: 0, inkOpacity: 0, smallHouse3dOpacity: 0 },
  });
  const roofI = (7 * W + 7) * 3;
  const groundInsideBoxI = (5 * W + 5) * 3;
  check("v34 contour: bright cream roofs inside qa_mask.R get warm under-tint while tan ground stays untouched",
    res.stats.roofTintPixels === 16 && res.data[roofI] > res.data[roofI + 2] + 25 &&
    res.data[groundInsideBoxI] === 201 && res.data[groundInsideBoxI + 1] === 194 && res.data[groundInsideBoxI + 2] === 178,
    JSON.stringify(res.stats));
})();
(() => {
  const W = 32, H = 32;
  const base = new Uint8Array(W * H * 3);
  const qa = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p++) { base[p * 3] = 201; base[p * 3 + 1] = 194; base[p * 3 + 2] = 178; }
  for (let y = 4; y < 28; y++) for (let x = 4; x < 28; x++) qa[(y * W + x) * 3] = 255;
  for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) {
    const i = (y * W + x) * 3;
    base[i] = 240; base[i + 1] = 232; base[i + 2] = 212;
  }
  const res = buildIso3dContourCompositeRgb({
    baseRgb: { data: base, width: W, height: H },
    qaMask: { data: qa, width: W, height: H },
    limits: { builtOpacity: 0, inkOpacity: 0, yardTreeOpacity: 0 },
  });
  const leftSlopeI = (11 * W + 11) * 3;
  const rightSlopeI = (11 * W + 20) * 3;
  const groundInsideBoxI = (5 * W + 5) * 3;
  check("v34 contour: smallHouse3d paints 2-slope pitched roof on small houses while preserving tan ground",
    res.data[leftSlopeI] > res.data[rightSlopeI] &&
    res.data[groundInsideBoxI] === 201 && res.data[groundInsideBoxI + 1] === 194 && res.data[groundInsideBoxI + 2] === 178);
})();

// ---------------------------------------------------------------------------
// v29 targeted fixes: smooth harmonic off-footprint water fill (no 64px mosaic
// blocks), dense-fabric parcel guard in decompose, and per-cell QA failure tags
// ---------------------------------------------------------------------------
{
  // 1. Water composite smooth ground field over a gradient + large invented lake
  const W29 = 256, H29 = 256;
  const src29 = { data: Buffer.alloc(W29 * H29 * 3), width: W29, height: H29 };
  const ren29 = { data: Buffer.alloc(W29 * H29 * 3), width: W29, height: H29 };
  for (let y = 0; y < H29; y++) {
    for (let x = 0; x < W29; x++) {
      const i = (y * W29 + x) * 3;
      src29.data[i] = 205; src29.data[i + 1] = 198; src29.data[i + 2] = 182;
      // Smooth warm-to-olive ground gradient across the render
      const gr = Math.round(170 + (x / W29) * 40);
      const gg = Math.round(165 + (y / H29) * 35);
      const gb = Math.round(125 + (x / W29) * 20);
      ren29.data[i] = gr; ren29.data[i + 1] = gg; ren29.data[i + 2] = gb;
      // Paint a large 96x96 off-footprint invented water lake spanning multiple 16px blocks
      if (x >= 80 && x < 176 && y >= 80 && y < 176) {
        ren29.data[i] = 40; ren29.data[i + 1] = 150; ren29.data[i + 2] = 195;
      }
    }
  }
  const comp29 = compositeIso3dWaterRgb({ renderRgb: ren29, sourceRgb: src29, style: "isometric", grid: 16 });
  // Measure max jump across internal 16px block boundaries inside the filled lake
  let maxBlockJump = 0, untouchedOk = true;
  for (let y = 84; y < 172; y++) {
    for (const bx of [96, 112, 128, 144, 160]) {
      const ia = (y * W29 + (bx - 1)) * 3;
      const ib = (y * W29 + bx) * 3;
      const d = Math.abs(comp29.rgb.data[ia] - comp29.rgb.data[ib])
        + Math.abs(comp29.rgb.data[ia + 1] - comp29.rgb.data[ib + 1])
        + Math.abs(comp29.rgb.data[ia + 2] - comp29.rgb.data[ib + 2]);
      if (d > maxBlockJump) maxBlockJump = d;
    }
  }
  const refIdx = (10 * W29 + 10) * 3;
  if (comp29.rgb.data[refIdx] !== ren29.data[refIdx] || comp29.rgb.data[refIdx + 1] !== ren29.data[refIdx + 1] || comp29.rgb.data[refIdx + 2] !== ren29.data[refIdx + 2]) untouchedOk = false;
  const after29 = analyzeIso3dRgb(comp29.rgb, { grid: 16, style: "isometric" });
  check("v29 water composite: off-footprint invented lake fills smoothly without block mosaic seams",
    comp29.applied === true && comp29.stats.filledPixels === 96 * 96 && after29.waterFrac === 0 &&
    maxBlockJump <= 8 && untouchedOk,
    JSON.stringify({ filled: comp29.stats.filledPixels, wf: after29.waterFrac, maxBlockJump, untouchedOk }));

  // 2. Stage-1 decompose dense-fabric guard: connected tile-spanning dark cluster
  //    stays in building / qa_mask.R (actual dark pixels, not full bbox) and out of parcels.
  const fabSrc = makeRgb([205, 198, 182]);
  // 180x80 bbox (area 14400 / 65536 = 0.22 >= 0.10) with 3px dark grid every 12px (fill ~0.44 <= 0.60, interiorDark ~0.44 >= 0.12)
  for (let y = 20; y < 100; y++) {
    for (let x = 20; x < 200; x++) {
      if (((x - 20) % 12) < 3 || ((y - 20) % 12) < 3) {
        const i = (y * SIZE + x) * 3;
        fabSrc.data[i] = 34; fabSrc.data[i + 1] = 32; fabSrc.data[i + 2] = 30;
      }
    }
  }
  const fabDec = decomposeIso3dSourceRgb({ sourceRgb: fabSrc, builtMask: null, waterMask: null, grid: G, cls: "LAND", builtFrac: 0.45 });
  const fabFl = fabDec.stats.footprintLayers;
  let fabQaR = 0;
  for (let p = 0; p < SIZE * SIZE; p++) if (fabDec.qaMaskRgb.data[p * 3] >= 128) fabQaR++;
  const onDarkLine = fabDec.qaMaskRgb.data[(21 * SIZE + 21) * 3] >= 128;
  const inGridGap = fabDec.qaMaskRgb.data[(27 * SIZE + 27) * 3] === 0;
  check("v29 decompose: dense dark cluster is rejected from parcels and rasterizes actual dark pixels into qa_mask.R",
    fabFl.parcelCount === 0 && fabFl.denseFabricCount === 1 && fabFl.primaryGeometryParcels === 0 &&
    fabDec.stats.parcelPixels === 0 && fabDec.stats.buildingPixels > 3000 && fabDec.stats.buildingPixels < 14400 &&
    fabQaR === fabDec.stats.buildingPixels && onDarkLine && inGridGap,
    JSON.stringify({ fl: fabFl, bPx: fabDec.stats.buildingPixels, fabQaR, onDarkLine, inGridGap }));

  // 3. Giant hollow parcel (>10% tile area, 0% interior dark) still stays a parcel.
  const holSrc = makeRgb([205, 198, 182]);
  for (let y = 20; y < 140; y++) {
    for (let x = 20; x < 180; x++) {
      if (x < 22 || x >= 178 || y < 22 || y >= 138) {
        const i = (y * SIZE + x) * 3;
        holSrc.data[i] = 34; holSrc.data[i + 1] = 32; holSrc.data[i + 2] = 30;
      }
    }
  }
  const holDec = decomposeIso3dSourceRgb({ sourceRgb: holSrc, builtMask: null, waterMask: null, grid: G, cls: "LAND", builtFrac: 0.1 });
  check("v29 decompose: giant hollow parcel with empty interior still classifies as parcel",
    holDec.stats.footprintLayers.parcelCount === 1 && holDec.stats.footprintLayers.denseFabricCount === 0 &&
    holDec.stats.buildingPixels === 0 && holDec.stats.parcelPixels > 0,
    JSON.stringify({ fl: holDec.stats.footprintLayers, bPx: holDec.stats.buildingPixels }));

  // 4. Per-cell fanout QA failure formatter
  check("v29 fanout QA formatter: empty on pass, deduplicated codes on fail",
    formatIso3dFanoutQaFailures({ ok: true, failures: [] }) === "" &&
    formatIso3dFanoutQaFailures({ ok: false, failures: ["FAIL_EDGE_IOU", "FAIL_HERO_BUILDING", "FAIL_EDGE_IOU"] }) === "FAIL_EDGE_IOU,FAIL_HERO_BUILDING" &&
    formatIso3dFanoutQaFailures({ ok: false, failures: [] }) === "FAIL");

  // ---------------------------------------------------------------------------
  // v30: water-fill texture synthesis, park swatch/prompt lock, veg stipple & clamp
  // ---------------------------------------------------------------------------
  // 1. Water composite texture synthesis over textured ground + invented lake
  const texRen = { data: Buffer.from(ren29.data), width: W29, height: H29 };
  for (let y = 0; y < H29; y++) {
    for (let x = 0; x < W29; x++) {
      if (x >= 80 && x < 176 && y >= 80 && y < 176) continue;
      const i = (y * W29 + x) * 3;
      const jitter = ((x + y) & 1) ? 8 : -8;
      texRen.data[i] = Math.max(0, Math.min(255, texRen.data[i] + jitter));
      texRen.data[i + 1] = Math.max(0, Math.min(255, texRen.data[i + 1] + jitter));
      texRen.data[i + 2] = Math.max(0, Math.min(255, texRen.data[i + 2] + jitter));
    }
  }
  const texComp = compositeIso3dWaterRgb({ renderRgb: texRen, sourceRgb: src29, style: "isometric", grid: 16 });
  let texVarSum = 0, texVarN = 0;
  for (let y = 96; y < 160; y++) {
    for (let x = 96; x < 160; x++) {
      const ia = (y * W29 + x) * 3, ib = (y * W29 + x + 1) * 3;
      texVarSum += Math.abs(texComp.rgb.data[ia] - texComp.rgb.data[ib]);
      texVarN++;
    }
  }
  check("v30 water composite: textured ground transfers micro-grain into large off-footprint fills",
    texComp.applied === true && texVarN > 0 && (texVarSum / texVarN) > 0.1,
    JSON.stringify({ meanDiff: +(texVarSum / Math.max(1, texVarN)).toFixed(3) }));

  // 2. Park-dominated land swatch routing + spatial prompt lock
  const parkSw = chooseIso3dSwatch({ style: "cyberpunk", promptClass: "LAND", waterTruth: 0.008, waterFrac: 0.008, forestFrac: 0.73, densityClass: "SPARSE", route: "STANDARD", builtFrac: 0.26 });
  const parkPrompts = ISO3D_STYLES.map((s) => buildIso3dFanoutPrompt({
    style: s, promptClass: "LAND", waterFrac: 0.008, builtFrac: 0.26, forestFrac: 0.73,
    densityClass: "DENSE", route: "STANDARD", tilesetTier: "DENSE_HIGHRISE", strict: true,
  }));
  check("v30 park+dense routing: uses land_sparse swatch and injects park spatial lock within 1400 chars",
    parkSw.kind === "land" && parkSw.variant === "sparse" &&
    parkPrompts.every((p) => p.ok && p.prompt.length <= ISO3D_FANOUT_PROMPT_MAX_CHARS) &&
    parkPrompts.filter((p) => p.style === "cyberpunk" || p.style === "isometric").every((p) => p.prompt.includes("open green park free of buildings or roads")) &&
    parkPrompts.filter((p) => p.style === "sinosphere").every((p) => p.prompt.includes("keep lower park open")),
    JSON.stringify({ sw: parkSw, lens: parkPrompts.map((p) => p.prompt.length) }));

  // 3. Stage-2 vegMask stipple + Stage-3 greenMask anti-hallucination clamp
  const v30VegMask = new Uint8Array(v28W * v28H).fill(1);
  const v30Stipple = buildIso3dContourCompositeRgb({
    baseRgb: { data: v28Base, width: v28W, height: v28H },
    vegMask: v30VegMask,
  });
  const v30W = 64, v30H = 64;
  const v30Ren = Buffer.alloc(v30W * v30H * 3);
  const v30Gm = new Uint8Array(v30W * v30H).fill(1);
  for (let p = 0; p < v30W * v30H; p++) {
    v30Ren[p * 3] = 52; v30Ren[p * 3 + 1] = 110; v30Ren[p * 3 + 2] = 54;
  }
  // Paint a hallucinated bright magenta/white cyberpunk tower block inside greenMask
  for (let y = 24; y < 40; y++) for (let x = 24; x < 40; x++) {
    const i = (y * v30W + x) * 3;
    v30Ren[i] = 220; v30Ren[i + 1] = 70; v30Ren[i + 2] = 210;
  }
  const v30Iso = applyIso3dMaskIsolationRgb({
    renderRgb: { data: v30Ren, width: v30W, height: v30H },
    greenMask: v30Gm,
    maskWidth: v30W,
    maskHeight: v30H,
    style: "cyberpunk",
  });
  const towerPx = (32 * v30W + 32) * 3;
  check("v30 veg protection: contour stipple cues foliage and mask isolation clamps hallucinated towers in greenMask",
    v30Stipple.stats.vegStipplePixels > 0 && v30Iso.stats.vegHallucClampedPixels >= 200 &&
    v30Iso.data[towerPx] < 140 && v30Iso.data[towerPx + 1] > 80,
    JSON.stringify({ stipple: v30Stipple.stats.vegStipplePixels, clamped: v30Iso.stats.vegHallucClampedPixels }));

  // ---------------------------------------------------------------------------
  // v32 gate retuning: forest-tile built retention floor + square cyan lake
  // ---------------------------------------------------------------------------
  const g32 = 16, s32 = 256;
  const bm32 = { grid: g32, data: new Uint8Array(g32 * g32) };
  for (let by = 0; by < 4; by++) for (let bx = 0; bx < 16; bx++) bm32.data[by * g32 + bx] = 255; // 64/256 = 0.25
  const wm32 = { grid: g32, data: new Uint8Array(g32 * g32) };
  const lakeRen = Buffer.alloc(s32 * s32 * 3);
  for (let y = 0; y < s32; y++) for (let x = 0; x < s32; x++) {
    const i = (y * s32 + x) * 3;
    if (y < 64) {
      const dark = ((x + y) % 4) < 2;
      lakeRen[i] = dark ? 40 : 190; lakeRen[i + 1] = dark ? 40 : 170; lakeRen[i + 2] = dark ? 40 : 140;
    } else {
      // Bright square cyan lake in lower open park
      lakeRen[i] = 95; lakeRen[i + 1] = 175; lakeRen[i + 2] = 190;
    }
  }
  const lakeGate = evaluateIso3dGate({
    renderRgb: { data: lakeRen, width: s32, height: s32 },
    sourceWaterFrac: 0.005,
    sourceBuiltFrac: 0.25,
    forestFrac: 0.70,
    builtMask: bm32,
    waterMask: wm32,
    style: "isometric",
    grid: g32,
  });
  check("v32 gate: catches bright off-footprint cyan lakes on dry/park tiles",
    lakeGate.ok === false && lakeGate.failures.some((f) => f.startsWith("S3-hallucinated-cyan-lake:")),
    JSON.stringify(lakeGate.failures));

  // Blurry / safeGround-replaced >= 10% check
  const blurryRen = Buffer.alloc(s32 * s32 * 3);
  for (let y = 0; y < s32; y++) for (let x = 0; x < s32; x++) {
    const i = (y * s32 + x) * 3;
    if (y < 64) {
      const dark = ((x + y) % 4) < 2;
      blurryRen[i] = dark ? 40 : 190; blurryRen[i + 1] = dark ? 40 : 170; blurryRen[i + 2] = dark ? 40 : 140;
    } else {
      // Smooth featureless tan blur across lower 75%
      blurryRen[i] = 175 + Math.round((x / s32) * 10);
      blurryRen[i + 1] = 165 + Math.round((y / s32) * 10);
      blurryRen[i + 2] = 145;
    }
  }
  const blurrySrc = Buffer.from(blurryRen);
  for (let y = 64; y < s32; y++) for (let x = 0; x < s32; x++) {
    const i = (y * s32 + x) * 3;
    const v = ((x >> 2) + (y >> 2)) & 1 ? 24 : -24;
    blurrySrc[i] = 175 + v; blurrySrc[i + 1] = 165 + v; blurrySrc[i + 2] = 145 + v;
  }
  const blurryGate = evaluateIso3dGate({
    renderRgb: { data: blurryRen, width: s32, height: s32 },
    sourceRgb: { data: blurrySrc, width: s32, height: s32 },
    sourceWaterFrac: 0.005,
    sourceBuiltFrac: 0.25,
    forestFrac: 0.10,
    builtMask: bm32,
    waterMask: wm32,
    waterComposite: { applied: true, width: 1024, height: 1024, filledPixels: 350000, hueShiftedPixels: 0 },
    style: "sinosphere",
    grid: g32,
  });
  check("v32 gate: fails renders with >=10% blurry region or safeGround water-fill",
    blurryGate.ok === false &&
    blurryGate.failures.some((f) => f.startsWith("S3-blurry-water-fill:")) &&
    blurryGate.failures.some((f) => f.startsWith("S3-blurry-region:")),
    JSON.stringify(blurryGate.failures));

  // ---------------------------------------------------------------------------
  // v33: unified semantic map + exemplar texture-patch synthesis
  // ---------------------------------------------------------------------------
  const sm33 = buildIso3dSemanticMap({
    width: 64,
    height: 64,
    qaMaskRgb: { data: v28Qa, width: v28W, height: v28H },
    waterMask: new Uint8Array(64 * 64).map((_, idx) => (idx < 64 * 8 ? 1 : 0)),
    greenMask: new Uint8Array(64 * 64).map((_, idx) => (idx >= 64 * 32 ? 1 : 0)),
    maskWidth: 64,
    maskHeight: 64,
  });
  check("v33 semantic map: assigns BUILT_ROOF, WATER, ROAD, VEG_PARK, DRY_EARTH consistently",
    sm33.counts.builtRoof > 0 && sm33.counts.water > 0 && sm33.counts.road > 0 && sm33.counts.vegPark > 0 &&
    sm33.labels[0] === ISO3D_SEMANTIC_CLASSES.WATER && sm33.labels[63 * 64 + 63] === ISO3D_SEMANTIC_CLASSES.VEG_PARK,
    JSON.stringify(sm33.counts));

  // Exemplar texture-patch synthesis transfers real textured patches from validMask into targetMask
  const tpW = 64, tpH = 64;
  const tpSrc = Buffer.alloc(tpW * tpH * 3);
  const tpOut = Buffer.alloc(tpW * tpH * 3);
  const tpValid = new Uint8Array(tpW * tpH);
  const tpTarget = new Uint8Array(tpW * tpH);
  for (let y = 0; y < tpH; y++) for (let x = 0; x < tpW; x++) {
    const p = y * tpW + x, i = p * 3;
    if (y < 32) {
      tpValid[p] = 1;
      const v = 130 + (((x >> 2) + (y >> 2)) & 1 ? 18 : -18);
      tpSrc[i] = v; tpSrc[i + 1] = v + 10; tpSrc[i + 2] = v - 10;
    } else {
      tpTarget[p] = 1;
      tpSrc[i] = 130; tpSrc[i + 1] = 140; tpSrc[i + 2] = 120;
    }
    tpOut[i] = tpSrc[i]; tpOut[i + 1] = tpSrc[i + 1]; tpOut[i + 2] = tpSrc[i + 2];
  }
  const tpRes = synthesizeIso3dTexturePatches({
    srcData: tpSrc, outData: tpOut, width: tpW, height: tpH,
    targetMask: tpTarget, validMask: tpValid,
    baseRgbAt: () => [130, 140, 120], patchSize: 16,
  });
  let tpVar = 0;
  for (let y = 34; y < 60; y++) for (let x = 4; x < 60; x++) {
    const i = (y * tpW + x) * 3;
    tpVar += Math.abs(tpOut[i] - 130);
  }
  check("v33 texture patch: transfers real exemplar patch detail into flat targetMask",
    tpRes.exemplarPatches > 0 && tpRes.synthesized === 32 * 64 && tpVar > 1000,
    JSON.stringify({ tpRes, tpVar }));
}
// --- CF Workers AI auto-scaling concurrency tests ---
{
  const autoCfg = parseCfAiConcurrencyArgs(["--concurrency", "auto", "--min-concurrency", "3", "--max-concurrency", "40"]);
  const fixedCfg = parseCfAiConcurrencyArgs(["--concurrency", "12"]);
  check("cf-ai-concurrency: parses auto and fixed CLI flags",
    autoCfg.mode === "auto" && autoCfg.minConcurrency === 3 && autoCfg.maxConcurrency === 40 &&
    fixedCfg.mode === "fixed" && fixedCfg.fixedConcurrency === 12 && fixedCfg.maxConcurrency === 12,
    JSON.stringify({ autoCfg, fixedCfg }));

  check("cf-ai-concurrency: parses numeric and invalid Retry-After headers",
    parseRetryAfterMs("3.5") === 3500 && parseRetryAfterMs("120") === CF_AI_CONCURRENCY_DEFAULTS.maxCooldownMs && parseRetryAfterMs("") === 0,
    JSON.stringify({ a: parseRetryAfterMs("3.5"), b: parseRetryAfterMs("120") }));

  let fakeNow = 1000;
  const ctrl = createCfAiConcurrencyController({
    mode: "auto",
    initialConcurrency: 4,
    minConcurrency: 2,
    maxConcurrency: 10,
    rampSuccesses: 3,
    backoffFactor: 0.5,
    cooldownMs: 200,
    latencySpikeRatio: 2.0,
    now: () => fakeNow,
  });
  // 3 healthy 100ms successes ramp 4 -> 5
  ctrl.recordSuccess(100);
  ctrl.recordSuccess(100);
  ctrl.recordSuccess(100);
  const afterRamp = ctrl.limit;
  // Latency spike (500ms > 2.0 * ~100ms) pauses ramp-up
  for (let k = 0; k < 4; k++) ctrl.recordSuccess(500);
  const duringSpike = ctrl.limit;
  // 429 multiplicative decrease 5 -> 2
  ctrl.recordRateLimit({ retryAfterMs: 300 });
  const after429 = ctrl.limit;
  fakeNow += 400; // advance past cooldown
  const st = ctrl.stats();
  check("cf-ai-concurrency: AIMD ramps on healthy 200s, pauses on latency spike, backs off on 429",
    afterRamp === 5 && duringSpike === 5 && after429 === 2 && st.scaleUps === 1 && st.scaleDowns === 1 && st.totalRateLimits === 1,
    JSON.stringify({ afterRamp, duringSpike, after429, st }));

  const poolCtrl = createCfAiConcurrencyController({
    mode: "auto",
    initialConcurrency: 3,
    minConcurrency: 2,
    maxConcurrency: 8,
    rampSuccesses: 2,
    cooldownMs: 10,
  });
  let maxSeenInFlight = 0;
  const items = Array.from({ length: 16 }, (_, idx) => idx);
  const out = await runWithCfAiConcurrency({
    items,
    controller: poolCtrl,
    worker: async (item) => {
      const slot = await poolCtrl.acquire();
      try {
        if (poolCtrl.inFlight > maxSeenInFlight) maxSeenInFlight = poolCtrl.inFlight;
        await new Promise((r) => setTimeout(r, 8));
        poolCtrl.recordSuccess(8);
        return item * 2;
      } finally {
        slot.release();
      }
    },
  });
  const poolStats = poolCtrl.stats();
  check("cf-ai-concurrency: worker pool preserves order, bounds inFlight <= limit, and scales up",
    out.length === 16 && out.every((v, i) => v === i * 2) &&
    maxSeenInFlight >= 3 && maxSeenInFlight <= poolStats.peakLimit &&
    poolStats.peakLimit > 3 && poolStats.inFlight === 0 && poolStats.totalSuccesses === 16,
    JSON.stringify({ maxSeenInFlight, poolStats, outHead: out.slice(0, 4) }));
}

console.log(fails.length
  ? `iso3d-smoke: ${pass} passed, ${fails.length} failed\n  ${fails.join("\n  ")}`
  : `iso3d-smoke: ${pass} passed, 0 failed`);
process.exit(fails.length ? 1 : 0);