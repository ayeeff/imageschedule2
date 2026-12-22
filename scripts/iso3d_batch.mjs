#!/usr/bin/env node
// Stage 1 batch runner for the 3D (2.5D axonometric) Klein workflow.
//
// For every source tile x style:
//   1. measure the source tile's water / forest / structure fractions
//      (lib/iso3d_gate.mjs analyzeIso3dRgb, same block grid the gate uses);
//   2. route the prompt class (lib/iso3d_prompts.mjs routeIso3dClass) and
//      build the audited 2.5D axonometric prompt (buildIso3dPrompt, strict);
//   3. call FLUX.2 Klein 4B once with the source tile + generated palette / linework swatch card;
//   4. gate the styled tile with evaluateIso3dGate against the source tile and
//      its positional water / built block masks (built allows the 2-block
//      side-facade ring, rejects flattened plates via minBuiltRetentionFrac);
//   5. write the styled 2.5D render to <out>/renders/<style>/z<z>/<x>_<y>.png;
//   6. CRITICAL: always write the reference pair (lib/iso3d_pairs.mjs) -
//      <out>/pairs/<style>/z<z>/<x>_<y>.png = ORIGINAL SAT | AI RENDER (labels
//      carry the cell id z<z>/<x>_<y> and the style name) and,
//      with --light-normalize, <out>/pairs-light/... = ORIGINAL SAT | AI RENDER
//      (LIGHT-LEVELED). Every paid render ships with the original input
//      satellite tile beside it for reference; pairPath / lightPairPath are
//      recorded on every ok result.
//
// Report: <out>/report.json (checkpointed after every call).
//
//   node scripts/iso3d_batch.mjs --tiles z14/4824_6157.png,... --out scratch/iso3d-e2e
//     [--styles all|studioghibli,cyberpunk] [--input-size 1024] [--out-size 1024]
//     [--water-composite] [--light-normalize] [--dry-run] [--max-calls 25]
//
// Credentials come from D:/github/imageschedule2/.env (workers_ai) and are
// never printed. Paid calls require explicit approval; --help makes no call.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const sharp = require("sharp");

import { THEMES } from "./lib/themes.mjs";
import {
  ISO3D_STYLES,
  ISO3D_CLASSES,
  routeIso3dClass,
  buildIso3dPrompt,
  buildIso3dFanoutPrompt,
  buildIso3dGeometryPassPrompt,
  auditIso3dFanoutPrompt,
  ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE,
  ISO3D_BUILT_MIN_FRAC,
  SPARSE_BUILT_MAX_FRAC,
  describeSparseBuiltAnchor,
} from "./lib/iso3d_prompts.mjs";
import {
  loadIso3dRgb,
  analyzeIso3dRgb,
  evaluateIso3dGate,
  buildIso3dSourceMasks,
  evaluateIso3dConsistency,
  evaluateIso3dBenchmarkGates,
  ISO3D_CONSISTENCY_LIMITS,
} from "./lib/iso3d_gate.mjs";
import { compositeIso3dWater, compositeIso3dWaterRgb } from "./lib/iso3d_water_composite.mjs";
import { normalizeIso3dLight } from "./lib/iso3d_lightnorm.mjs";
import {
  composeIso3dPairBuf,
  ISO3D_PAIR_RIGHT_LABEL,
  ISO3D_PAIR_LIGHT_RIGHT_LABEL,
} from "./lib/iso3d_pairs.mjs";
import { classRefSuffix } from "./lib/style_class_refs.mjs";
import { decomposeIso3dSourceRgb, classifyIso3dDensityClass, classifyIso3dTileRoute, ISO3D_DECOMPOSE_DEFAULTS, ISO3D_TILE_ROUTE_DEFAULTS } from "./lib/iso3d_decompose.mjs";
import { renderIso3dGeometryBaseRgb, ISO3D_GEOMETRY_BASE_DEFAULTS } from "./lib/iso3d_geometry_base.mjs";
import { renderIso3dSwatch, iso3dSwatchName, chooseIso3dSwatch, ISO3D_SWATCH_KINDS } from "./lib/iso3d_swatches.mjs";
import { renderIso3dInkedProxy, iso3dInkedProxyName, ISO3D_INKED_PROXY_MANDATORY, ISO3D_INKED_PROXY_DEFAULTS, ISO3D_INKED_PROXY_CLASSES } from "./lib/iso3d_inked_proxy.mjs";
import { analyzeIso3dBaseTileRgb, ISO3D_TILE_PROXY_DEFAULTS, detectIso3dCompositeTile, ISO3D_COMPOSITE_TILE_FAILURE_CODE } from "./lib/iso3d_tile_proxy.mjs";
import { routeIso3dProxyMode, buildIso3dCanyonProxyRgb, lockIso3dDenseStructureRgb, ISO3D_DENSE_STREET_LOCK_DEFAULTS } from "./lib/iso3d_canyon_proxy.mjs";
import { classifyIso3dTierFromAnalysis, evaluateIso3dPureTerrainGate, ISO3D_TIER_POST_DEFAULTS, ISO3D_TIER_NAMES, ISO3D_TIER_THRESHOLDS } from "./lib/iso3d_tiers.mjs";
import { buildIso3dSuburbanProxyRgb, buildIso3dMidriseProxyRgb, buildIso3dWaterfrontProxyRgb, buildIso3dPureTerrainRgb, buildIso3dForestProxyRgb, buildIso3dBarrenProxyRgb, buildIso3dLogisticsProxyRgb, buildIso3dCampusProxyRgb, buildIso3dHistoricRowProxyRgb, buildIso3dArchipelagoProxyRgb, ISO3D_TIER_PROXY_DEFAULTS } from "./lib/iso3d_tier_proxy.mjs";
import { compositeIso3dVectorOverlayRgb, composeIso3dContourOverlayRgb, lockIso3dWaterRgb, ISO3D_VECTOR_OVERLAY_DEFAULTS, ISO3D_WATER_LOCK_DEFAULTS, ISO3D_CONTOUR_OVERLAY_DEFAULTS } from "./lib/iso3d_vector_composite.mjs";
import { buildIso3dContourCompositeRgb } from "./lib/iso3d_contour_composite.mjs";
import { buildIso3dSemanticMap } from "./lib/iso3d_semantic_map.mjs";
import { createCfAiConcurrencyController, parseCfAiConcurrencyArgs, parseRetryAfterMs, runWithCfAiConcurrency } from "./lib/cf_ai_concurrency.mjs";
import { evaluateIso3dFanoutQa, evaluateIso3dStyleDivergence, formatIso3dFanoutQaFailures, ISO3D_FANOUT_QA_LIMITS, ISO3D_UNRENDERED_LIMITS, ISO3D_ISOLATION_LIMITS, ISO3D_ALIGNMENT_LIMITS, ISO3D_HALLUCINATION_LIMITS } from "./lib/iso3d_fanout_qa.mjs";
import { evaluateIso3dProxyQa, ISO3D_PROXY_QA_FAILURE_CODES } from "./lib/iso3d_proxy_qa.mjs";
import { applyIso3dMaskIsolationRgb, ISO3D_MASK_ISOLATION_DEFAULTS } from "./lib/iso3d_mask_isolation.mjs";
import { applyIso3dComponentCompositeRgb, ISO3D_COMPONENT_COMPOSITE_DEFAULTS } from "./lib/iso3d_component_composite.mjs";
import { coastalRefName, resolveCoastalRefRect, classifyIso3dBiomeTier, biomeRefName, ISO3D_BIOME_TIERS, ISO3D_BIOME_TIER_DEFAULTS } from "./lib/iso3d_sparse_refs.mjs";
import { applyIso3dPreGrain } from "./lib/iso3d_pregrain.mjs";
import {
  isDeterministicEligible,
  classifySourceBuiltBlocks,
  renderIso3dDeterministicRgb,
  ISO3D_DETERMINISTIC_DEFAULTS,
} from "./lib/iso3d_deterministic.mjs";
import {
  ISO3D_PHOTO_DEFAULTS,
  injectIso3dVegetationHintRgb,
  enhanceIso3dInputSurfaceRgb,
  gradeIso3dPhotoRgb,
  refineIso3dDetailRgb,
} from "./lib/iso3d_photo.mjs";
import {
  ISO3D_PROXY_DEFAULTS,
  detectIso3dFootprints,
  routeIso3dProxy,
  planIso3dProxyPolygons,
  rasterizeIso3dProxyRgb,
  rasterizeIso3dProxyMask,
  verifyIso3dProxyRaster,
  composeIso3dProxyInputRgb,
  computeIso3dEdgeOverlap,
  evaluateIso3dProxyPresence,
  evaluateIso3dRoofDetail,
  routeIso3dProxyDetail,
  applyIso3dProxyFallback,
  detectIso3dHeroStructures,
} from "./lib/iso3d_proxy.mjs";
import {
  stampInfillHouses,
  isInfillEligible,
  infillGroundColor,
  ISO3D_INFILL_DEFAULTS,
  stampInfillTrees,
  isInfillTreeEligible,
  ISO3D_INFILL_TREE_DEFAULTS,
} from "./lib/iso3d_infill.mjs";

const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const GRID = 16;

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const val = m[2].replace(/^['"]|['"]$/g, "");
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}
loadEnv("D:/github/imageschedule2/.env");
loadEnv("D:/github/geo/site/.env");

const API_TOKEN = process.env.workers_ai || process.env.CLOUDFLARE_API_TOKEN || "";
const ACCOUNT_ID = process.env.workers_ai
  ? "7890a61c85556347873cab7406eecbf7"
  : (process.env.CLOUDFLARE_ACCOUNT_ID || "");

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const MODEL = arg("model", process.env.ISO3D_MODEL || DEFAULT_MODEL);
if (!MODEL) { console.error("bad --model"); process.exit(2); }
const DRY_RUN = argv.includes("--dry-run");
const RAW_INPUT = argv.includes("--raw-input"); // experiment: Stage-2 input_image_0 = raw satellite tile
const CONTOUR_INPUT = argv.includes("--contour-input"); // experiment: Stage-2 input_image_0 = raw satellite + proxy/geometry contours
const TILES = (arg("tiles", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const OUT = path.resolve(arg("out", "scratch/iso3d-e2e"));
const STYLES_ARG = (arg("styles", "all") || "all").toLowerCase();
const STYLES = STYLES_ARG === "all"
  ? [...ISO3D_STYLES]
  : STYLES_ARG.split(",").map((s) => s.trim()).filter(Boolean);
const INPUT_SIZE = parseInt(arg("input-size", "1024"), 10);
const OUT_SIZE = parseInt(arg("out-size", "1024"), 10);
const MAX_CALLS = parseInt(arg("max-calls", "25"), 10);
let concurrencyCfg;
try {
  concurrencyCfg = parseCfAiConcurrencyArgs(argv);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const cfConcurrency = createCfAiConcurrencyController(concurrencyCfg);
const GUIDANCE = parseFloat(arg("guidance", "1.0"));
if (!Number.isFinite(GUIDANCE)) { console.error("bad --guidance: " + arg("guidance", "")); process.exit(2); }
const WATER_COMPOSITE = argv.includes("--water-composite");
const LIGHT_NORMALIZE = argv.includes("--light-normalize");
const INFILL_HOUSES = argv.includes("--infill-houses");
const INFILL_MAX = parseInt(arg("infill-max", String(ISO3D_INFILL_DEFAULTS.maxHouses)), 10);
if (!Number.isFinite(INFILL_MAX) || INFILL_MAX < 1 || INFILL_MAX > 60) { console.error("bad --infill-max: " + arg("infill-max", "")); process.exit(2); }
const INFILL_TREES = argv.includes("--infill-trees");
const PRE_GRAIN = argv.includes("--pre-grain");
const DETERMINISTIC_SPARSE = argv.includes("--deterministic-sparse");
const DET_MAX_BUILT = parseFloat(arg("deterministic-max-built", String(ISO3D_DETERMINISTIC_DEFAULTS.maxBuilt)));
if (!Number.isFinite(DET_MAX_BUILT) || DET_MAX_BUILT <= 0 || DET_MAX_BUILT > 1) { console.error("bad --deterministic-max-built: " + arg("deterministic-max-built", "")); process.exit(2); }
const GEOMETRY_PROXY = argv.includes("--geometry-proxy");
// Legacy flag: building_mask.png is QA/fallback only now. The style workflow
// always sends proxy_input.png (cue plate) as input_image_0 and the per-style
// swatch as input_image_1, so --proxy-mask-input is accepted but ignored.
const PROXY_MASK_INPUT_LEGACY = argv.includes("--proxy-mask-input");
if (PROXY_MASK_INPUT_LEGACY && !GEOMETRY_PROXY) { console.error("--proxy-mask-input requires --geometry-proxy (legacy flag, ignored for conditioning)"); process.exit(2); }
if (PROXY_MASK_INPUT_LEGACY) console.warn("iso3d-batch: --proxy-mask-input is deprecated and ignored: building_mask.png stays QA/fallback only (style workflow uses proxy_input.png + style swatch)");
const PER_STYLE_DIFFUSION = argv.includes("--per-style-diffusion");
const PROXY_MAX_BUILT = parseFloat(arg("proxy-max-built", String(ISO3D_PROXY_DEFAULTS.maxBuilt)));
if (!Number.isFinite(PROXY_MAX_BUILT) || PROXY_MAX_BUILT <= 0 || PROXY_MAX_BUILT > 1) { console.error("bad --proxy-max-built: " + arg("proxy-max-built", "")); process.exit(2); }
const PROXY_MIN_SIDE = parseInt(arg("proxy-min-side", String(ISO3D_PROXY_DEFAULTS.minSideOut)), 10);
if (!Number.isFinite(PROXY_MIN_SIDE) || PROXY_MIN_SIDE < 4 || PROXY_MIN_SIDE > 256) { console.error("bad --proxy-min-side: " + arg("proxy-min-side", "")); process.exit(2); }
// Photographic surface pipeline (lib/iso3d_photo.mjs), default on:
//   --no-photo-plate      keep the raw flat input plate (no grain/AO/shadow)
//   --no-photo-grade      skip the post-pass split-tone grade + micro-contrast
//   --grade-strength 1    scale the grade (0..1)
//   --detail-refine       optional light final detail/atmosphere pass
const PHOTO_PLATE = !argv.includes("--no-photo-plate");
const PHOTO_GRADE = !argv.includes("--no-photo-grade");
const GRADE_STRENGTH = parseFloat(arg("grade-strength", "1"));
if (!Number.isFinite(GRADE_STRENGTH) || GRADE_STRENGTH < 0 || GRADE_STRENGTH > 1) { console.error("bad --grade-strength: " + arg("grade-strength", "")); process.exit(2); }
const DETAIL_REFINE = argv.includes("--detail-refine");
const DETAIL_REFINE_STRENGTH = parseFloat(arg("detail-refine-strength", String(ISO3D_PHOTO_DEFAULTS.refineStrength)));
if (!Number.isFinite(DETAIL_REFINE_STRENGTH) || DETAIL_REFINE_STRENGTH < 0 || DETAIL_REFINE_STRENGTH > 1) { console.error("bad --detail-refine-strength: " + arg("detail-refine-strength", "")); process.exit(2); }
// Proxy cue plate vegetation hint: subtle muted olive-green ground patches +
// tree dots along footprint and road margins. Default applies it to the two
// styles whose priors leave ground bare (studioghibli, cyberpunk) so they grow
// framing greenery without regressing styles that already carry foliage
// priors; --proxy-vegetation-all applies the same hinted plate to all five
// styles (parity), --proxy-vegetation-styles a,b selects styles explicitly,
// --no-proxy-vegetation disables it.
const PROXY_VEGETATION_ARG = String(arg("proxy-vegetation-styles", "studioghibli,cyberpunk") || "").trim();
const PROXY_VEGETATION_STYLES = argv.includes("--no-proxy-vegetation")
  ? []
  : (argv.includes("--proxy-vegetation-all") || PROXY_VEGETATION_ARG.toLowerCase() === "all")
    ? [...ISO3D_STYLES]
    : (PROXY_VEGETATION_ARG === "" || PROXY_VEGETATION_ARG.toLowerCase() === "none")
      ? []
      : PROXY_VEGETATION_ARG.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
for (const pvs of PROXY_VEGETATION_STYLES) {
  if (!ISO3D_STYLES.includes(pvs)) { console.error("bad --proxy-vegetation-styles entry: " + pvs); process.exit(2); }
}
const PROXY_VEGETATION = PROXY_VEGETATION_STYLES.length > 0;
const INFILL_TREES_MAX = parseInt(arg("infill-trees-max", String(ISO3D_INFILL_TREE_DEFAULTS.maxTrees)), 10);
if (!Number.isFinite(INFILL_TREES_MAX) || INFILL_TREES_MAX < 1 || INFILL_TREES_MAX > 120) { console.error("bad --infill-trees-max: " + arg("infill-trees-max", "")); process.exit(2); }
const SEED = parseInt(arg("seed", "42"), 10);
if (!Number.isFinite(SEED)) { console.error("bad --seed: " + arg("seed", "")); process.exit(2); }
const VECTOR_OVERLAY = !argv.includes("--no-vector-overlay");
const WATER_LOCK = !argv.includes("--no-water-lock");
const MASK_ISOLATION = !argv.includes("--no-mask-isolation");
const COMPONENT_COMPOSITE = !argv.includes("--no-component-composite");
const CONTOUR_OVERLAY_OPACITY = ISO3D_CONTOUR_OVERLAY_DEFAULTS.opacity;
const OVERLAY_OPACITY = parseFloat(arg("overlay-opacity", String(ISO3D_VECTOR_OVERLAY_DEFAULTS.opacity)));
if (!Number.isFinite(OVERLAY_OPACITY) || OVERLAY_OPACITY < 0 || OVERLAY_OPACITY > 1) { console.error("bad --overlay-opacity: " + arg("overlay-opacity", "")); process.exit(2); }
const RETRY_FROM = arg("retry-from", "");
const REUSE_BASE = arg("base-renders", "") ? path.resolve(arg("base-renders", "")) : "";
const TWO_STAGE = argv.includes("--two-stage") || !!REUSE_BASE;
// Deprecated: the 4-stage fan-out pipeline runs every style through its own
// FLUX call; --two-stage / --base-renders are accepted as no-ops.
if (TWO_STAGE) console.warn("iso3d-batch: --two-stage/--base-renders are deprecated; fan-out runs one FLUX call per style (structure_map.png + <style>_ref.jpg)");
// v15 two-stage fan-out (--two-stage-pass): Stage 1 geometry-only FLUX pass on
// structure_map.png with no reference (input_image_1 omitted), then Stage 2
// restyles that geometry-pass render against the style/biome reference.
const TWO_STAGE_PASS = true; // v22: deterministic inked proxy Stage-2 conditioning is mandatory for all 5 iso3d styles; --no-two-stage-pass is ignored
if (argv.includes("--no-two-stage-pass")) console.log("iso3d-batch: --no-two-stage-pass ignored: deterministic inked proxy Stage-2 conditioning is mandatory for all 5 iso3d styles");
console.log("iso3d-batch: v22 deterministic inked proxy + palette-only Stage-2 conditioning is MANDATORY for all 5 iso3d styles: Stage 1 deterministic geometry base (local, no paid call) -> Stage 2 input_image_0 = deterministic inked proxy, input_image_1 = palette swatch card, no scene ref, 1 paid call per cell");
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_batch.mjs --tiles <z<z>/<x>_<y>.png[::CLASS],...> --out <dir> [--styles all|a,b] [--input-size 1024] [--out-size 1024] [--guidance 1.0] [--seed 42] [--water-composite] [--light-normalize] [--overlay-opacity 0.55] [--no-vector-overlay] [--deterministic-sparse [--deterministic-max-built 0.08]] [--dry-run] [--max-calls 25]");
  console.log("       4-stage decoupled fan-out pipeline:");
  console.log("       Stage 1 (lib/iso3d_decompose.mjs): every tile is decomposed into structure_map.png (soft low-contrast flat ground + thin road centerlines + footprint outlines + pale water/boundary, no dark fills), qa_mask.png (R=building fill, G=road centerline, B=water boundary; QA/composite only, never sent to FLUX) and density.json (SPARSE vs DENSE). Written under <out>/decompose/z<z>/<x>_<y>/. A tile router classifies low-built, high-water and sparse open-land tiles as COASTAL_SPARSE and dense urban tiles as STANDARD.");
  console.log("       Stage 2: per-style FLUX fan-out: one FLUX.2 Klein 4B call per style, input_image_0 = deterministic inked proxy (lib/iso3d_inked_proxy.mjs, MANDATORY for all 5 iso3d styles, rendered locally from Stage-1 footprint boxes; --no-two-stage-pass ignored), input_image_1 = deterministic flat palette/linework swatch card (lib/iso3d_swatches.mjs: land/coast/forest/water, sparse variant on sparse land/coast), short style-native fan-out prompt. No full-scene style/biome/coastal reference is sent to FLUX; the style master reference is only used by Stage 4 style QA. Every style logs its own inferenceId.");
  console.log("       Stage 3 (lib/iso3d_vector_composite.mjs): water mask lock (the source water interior is re-applied with clean edge feathering in the style water tone, keeping generated ripple/foam texture; --no-water-lock disables) followed by selective post-diffusion vector overlay of only crisp road centerline and water boundary strokes from qa_mask.png at --overlay-opacity (default 0.55); roofs, facades and foliage are left untouched.");
  console.log("       Stage 4 (lib/iso3d_fanout_qa.mjs): per-cell QA - geometry edge/contour overlap vs qa_mask.png, style LAB histogram/mean distance vs the style *_ref.jpg, seam LAB mean/std of overlay strokes vs surrounding render, FAIL_UNRENDERED when LAND/WATER local contrast or LAB chroma drops below style-specific floors derived from the master style reference, v17 box-scale/border isolation diagnostics, v18 edge/corner IoU per region + zero road/asphalt crossings inside enclosed building polygons - plus pairwise inter-style LAB histogram divergence (too-close columns flag FAIL_STYLE_COLLAPSE even when building IoU is 1.0). A STANDARD tile that fails FAIL_UNRENDERED is re-run once with the COASTAL_SPARSE reference when the call cap allows.");
  console.log("       v19: Stage 1 removes courtyard/lot parcels entirely from structure_map.png and qa_mask R, resolves footprint bbox overlaps, and writes only a diagnostic parcel_mask.png (never sent to FLUX); the structure-first geometry pass is on by default; sparse/coastal/suburban prompts use locked style tokens with no hero-complex layout terms; Stage 3 per-component masked compositing runs before water lock/vector overlay; Stage 4 checks edge/corner IoU, footprint merges, hallucinated roads/water and hero buildings; every render writes <out>/overlays/<style>/z<z>/<x>_<y>.png (source contours at 30% opacity).");
  console.log("       v20: Stage 1 builds a deterministic geometry base (lib/iso3d_geometry_base.mjs: source water fill, road lanes, individual footprint roofs/walls/outlines, aligned to qa_mask.png) with zero paid calls; Stage 2 is palette-only (no scene/biome/coastal refs), so each cell is 1 paid call; Stage 4 style QA still compares against the style master reference.");
  console.log("       Legacy flags --two-stage, --base-renders, --geometry-proxy, --infill-houses, --infill-trees, --pre-grain are accepted as deprecated no-ops; --photo-grade/--detail-refine still post-grade the render, --water-composite and --light-normalize still apply post-passes.");
  console.log("       experiment: --raw-input feeds the raw satellite tile as input_image_0 (no deterministic proxy, no pre-FLUX proxy QA) while keeping Stage 1 masks, Stage 3 post-passes and all QA/gates.");
  console.log("       node scripts/iso3d_batch.mjs --retry-from <report.json> --out <dir> [--seed 43] [--dry-run]");
  console.log("       every produced render also writes a reference pair <out>/pairs/<style>/z<z>/<x>_<y>.png (ORIGINAL SAT | AI RENDER); --light-normalize adds <out>/pairs-light/.");
  process.exit(0);
}

if (!TILES.length && !RETRY_FROM) {
  console.error("usage: node scripts/iso3d_batch.mjs --tiles <z14/x_y.png,...> --out <dir> [--styles all] [--dry-run]");
  console.error("   or: node scripts/iso3d_batch.mjs --retry-from <report.json> --out <dir> [--seed 43] [--dry-run]");
  process.exit(2);
}
for (const s of STYLES) {
  if (!ISO3D_STYLES.includes(s)) { console.error("unknown style: " + s); process.exit(2); }
  if (!THEMES[s]) { console.error("no THEMES entry/styleRef for: " + s); process.exit(2); }
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const styleRefCache = new Map();

// Stage 2 style conditioning: input_image_1 is the style's own master
// reference image (THEMES[style].styleRef, e.g. cyberpunk_ref.jpg) instead of
// the generated swatch card; the building/road/water geometry reaches the
// model only through the Stage 1 structure_map.png (input_image_0).
function styleRefPathFor(style) {
  const theme = THEMES[style];
  if (!theme || !theme.styleRef) throw new Error("no THEMES styleRef for: " + style);
  return path.join(REPO_ROOT, theme.styleRef);
}
async function styleRefBuf(style) {
  if (styleRefCache.has(style)) return styleRefCache.get(style);
  const p = styleRefPathFor(style);
  if (!fs.existsSync(p)) throw new Error("style reference image not found: " + p);
  const buf = fs.readFileSync(p);
  const entry = { buf, name: THEMES[style].styleRef, path: p, kind: "style_ref", source: THEMES[style].styleRef };
  styleRefCache.set(style, entry);
  return entry;
}
// Coastal / sparse-open route: deterministic shoreline/open-land crop of the
// same style master reference (lib/iso3d_sparse_refs.mjs), saved under
// <out>/decompose/refs/<style>_coastal_ref.jpg for audit.
const coastalRefCache = new Map();
const refRgbCache = new Map();
async function coastalRefFor(style) {
  if (coastalRefCache.has(style)) return coastalRefCache.get(style);
  const master = await styleRefBuf(style);
  const md = await sharp(master.buf).metadata();
  const rect = resolveCoastalRefRect(style, md.width, md.height);
  const buf = await sharp(master.buf).extract(rect).jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toBuffer();
  const name = coastalRefName(style);
  const dir = path.join(OUT, "decompose", "refs");
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, buf);
  }
  const entry = { buf, name, path: outPath, kind: "coastal_ref", source: master.name, rect };
  coastalRefCache.set(style, entry);
  return entry;
}
// v14 Style x Biome reference matrix (lib/iso3d_sparse_refs.mjs): SUBURBAN_MIXED
// and EMPTY_PLAINS_COASTAL tiles swap input_image_1 to a paid-generated biome
// reference (<style>_ref_suburban.jpg / <style>_ref_empty.jpg) at repo root and
// are copied to <out>/decompose/refs/ for audit. URBAN_DENSE keeps the master.
const biomeRefCache = new Map();
async function biomeRefFor(style, tier, biome) {
  const key = style + "|" + tier;
  if (biomeRefCache.has(key)) return biomeRefCache.get(key);
  const name = biomeRefName(style, tier);
  const src = path.join(REPO_ROOT, name);
  if (!fs.existsSync(src)) {
    biomeRefCache.set(key, null);
    return null;
  }
  const buf = fs.readFileSync(src);
  const dir = path.join(OUT, "decompose", "refs");
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, buf);
  }
  const entry = { buf, name, path: outPath, kind: "biome_ref", source: name, tier, reason: biome ? biome.reason : null };
  biomeRefCache.set(key, entry);
  return entry;
}
const paletteSwatchCache = new Map();
async function swatchRefFor(style, kind, variant = null) {
  const key = style + "|" + kind + "|" + (variant || "");
  if (paletteSwatchCache.has(key)) return paletteSwatchCache.get(key);
  const buf = await renderIso3dSwatch(style, kind, variant);
  const name = iso3dSwatchName(style, kind, variant);
  const dir = path.join(OUT, "decompose", "refs");
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, buf);
  }
  const entry = { buf, name, path: outPath, kind: "palette_swatch", source: "iso3d_swatches", swatchKind: kind, swatchVariant: variant || null };
  paletteSwatchCache.set(key, entry);
  return entry;
}
async function refRgbForEntry(entry) {
  if (refRgbCache.has(entry.name)) return refRgbCache.get(entry.name);
  const rgb = await decodedRgb3Resized(entry.buf, 256);
  refRgbCache.set(entry.name, rgb);
  return rgb;
}

const inkedProxyCache = new Map();
async function inkedProxyFor(stage1, style, tile) {
  const key = (tile ? tile.srcPath : "") + "|" + style;
  if (inkedProxyCache.has(key)) return inkedProxyCache.get(key);
  // v22: deterministic inked proxy is MANDATORY for every iso3d style.
  // Rendered locally from Stage-1 footprint boxes (no paid call): ink-outlined
  // class-coded silhouettes become Stage-2 input_image_0; the palette swatch
  // card stays input_image_1 and no scene reference is sent to FLUX.
  const width = stage1.width;
  const height = stage1.height;
  const out = await renderIso3dInkedProxy({
    width,
    height,
    style,
    footprintBoxes: stage1.footprintBoxes || [],
    channels: stage1.channels || null,
    waterMask: stage1.masks ? stage1.masks.waterMask : null,
    activeMask: stage1.activeMask || null,
    options: { ...ISO3D_INKED_PROXY_DEFAULTS, mandatory: ISO3D_INKED_PROXY_MANDATORY },
  });
  if (!out || !out.buf || !out.stats || out.stats.mandatory !== true) throw new Error("iso3d inked proxy render failed for " + style);
  const jpegBuf = await sharp(out.buf).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const name = iso3dInkedProxyName(style);
  const dir = path.join(OUT, "decompose", "z" + tile.z, `${tile.x}_${tile.y}`);
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, out.buf);
  }
  const entry = { buf: out.buf, jpegBuf, name, path: outPath, kind: "inked_proxy", source: "iso3d_inked_proxy", stats: out.stats, mandatory: true };
  inkedProxyCache.set(key, entry);
  return entry;
}

// v27 contour-input experiment: raw satellite base + contour-only layer
// (proxy ink strokes + Stage-1 qa_mask geometry) composited with a MULTIPLY
// blend. Only line work is lifted from the proxy: the flat tier plates are
// tone maps whose fills would muddy the palette and break the VEG/WATER hue
// lock. The canvas is the Stage-1 canvas (1024x1024), so the base satellite,
// the proxy ink strokes and the qa_mask geometry all share one mapping.
const contourCompositeCache = new Map();
async function contourCompositeFor(si, stage1, geometryPass, tile) {
  const tileKey = (tile && tile.srcPath) || si.srcPath || "-";
  const key = tileKey + "|" + (geometryPass ? geometryPass.name : "-") + "|" + (geometryPass && geometryPass.stats && geometryPass.stats.style ? geometryPass.stats.style : "-");
  if (contourCompositeCache.has(key)) return contourCompositeCache.get(key);
  const W = stage1.width, H = stage1.height;
  const baseRgb = await decodedRgb3Resized(si.srcBuf, W, H);
  let proxyRgb = null;
  if (geometryPass && geometryPass.buf) {
    const { data, info } = await sharp(geometryPass.buf)
      .removeAlpha()
      .resize(W, H, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    proxyRgb = { data, width: info.width, height: info.height };
  }
  const composite = buildIso3dContourCompositeRgb({
    baseRgb: { data: baseRgb.data, width: baseRgb.width, height: baseRgb.height },
    proxyRgb,
    qaMask: stage1.qaMaskRgb ? { data: stage1.qaMaskRgb.data, width: stage1.qaMaskRgb.width, height: stage1.qaMaskRgb.height } : null,
    vegMask: stage1.masks ? stage1.masks.greenMask : null,
    limits: { builtOpacity: 0, inkOpacity: 0 },
  });
  const jpegBuf = await sharp(composite.data, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const dir = path.join(OUT, "contour-input", "z" + tile.z);
  const pngPath = path.join(dir, `${tile.x}_${tile.y}.png`);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    await sharp(composite.data, { raw: { width: W, height: H, channels: 3 } }).png().toFile(pngPath);
  }
  const entry = { buf: jpegBuf, stats: composite.stats, path: pngPath, width: W, height: H };
  contourCompositeCache.set(key, entry);
  return entry;
}

// v23 dense high-rise route: the sparse inked sticker proxy is replaced by a
// neutral canyon/massing proxy when the base tile is a dense city core, so
// tower heights, street canyons and figure-ground contrast survive Stage 2.
const denseProxyRouteCache = new Map();
async function denseProxyRouteFor(si, tile) {
  if (denseProxyRouteCache.has(tile.srcPath)) return denseProxyRouteCache.get(tile.srcPath);
  // Aspect-preserving analysis canvas (long side = INPUT_SIZE) so dual /
  // non-square source tiles keep their exact aspect and (x, y) origin.
  const meta = await sharp(si.srcBuf).metadata();
  const srcW = meta.width || INPUT_SIZE, srcH = meta.height || INPUT_SIZE;
  const scale = INPUT_SIZE / Math.max(srcW, srcH);
  const AW = Math.max(64, Math.round(srcW * scale));
  const AH = Math.max(64, Math.round(srcH * scale));
  const decoded = await decodedRgb3Sized(si.srcBuf, AW, AH);
  const raw = decoded.data;
  const analysis = analyzeIso3dBaseTileRgb(raw, AW, AH, ISO3D_TILE_PROXY_DEFAULTS);
  const route = routeIso3dProxyMode(analysis);
  const tier = classifyIso3dTierFromAnalysis(analysis);
  const entry = { raw, width: decoded.width, height: decoded.height, sourceWidth: srcW, sourceHeight: srcH, analysis, route, tier };
  denseProxyRouteCache.set(tile.srcPath, entry);
  return entry;
}

const canyonProxyCache = new Map();
async function canyonProxyFor(si, tile, style = null) {
  const key = tile.srcPath + "|" + (style || "neutral");
  if (canyonProxyCache.has(key)) return canyonProxyCache.get(key);
  const routeEntry = await denseProxyRouteFor(si, tile);
  if (!routeEntry || routeEntry.route.proxyMode !== "canyon_massing") return null;
  const W = routeEntry.width, H = routeEntry.height;
  const outputDownscale = Math.max(1, W / Math.max(1, routeEntry.sourceWidth || W));
  const built = buildIso3dCanyonProxyRgb({ raw: routeEntry.raw, width: W, height: H, analysis: routeEntry.analysis, style, options: { outputDownscale } });
  const pngBuf = await sharp(built.data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
  const jpegBuf = await sharp(built.data, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const name = "iso3d_canyon_proxy.png";
  const dir = path.join(OUT, "decompose", "z" + tile.z, `${tile.x}_${tile.y}`);
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, pngBuf);
  }
  const stats = {
    ...built.stats,
    ...routeEntry.route,
    style: style || built.stats.semanticColorStyle || null,
    semanticColorStyle: built.stats.semanticColorStyle || style || null,
    footprintBoxes: routeEntry.analysis.stats.boxes,
    buildingsDrawn: built.stats.buildingsDrawn != null ? built.stats.buildingsDrawn : routeEntry.analysis.stats.boxes,
    classCounts: { vault: 0, dome: 0, vermilion: 0, slate: 0, tower: routeEntry.route.towers },
    outlinePx: built.stats.footprintOutlinePx || 0,
    denseUrban: true,
    towerCount: routeEntry.route.towers,
  };
  const entry = { buf: pngBuf, jpegBuf, name, path: outPath, kind: "canyon_proxy", source: "iso3d_canyon_proxy", stats, mandatory: true, masks: { ...built.masks, width: W, height: H }, route: routeEntry.route };
  canyonProxyCache.set(key, entry);
  return entry;
}

// v24 intermediate tier proxies (suburban low-rise, mid-rise street grid,
// mixed waterfront/canal): neutral deterministic geometry plates reused for
// every style; palettes live on the swatch card input_image_1.
const tierProxyCache = new Map();
const TIER_PROXY_MODES = {
  suburban_lowrise_proxy: { build: buildIso3dSuburbanProxyRgb, kind: "suburban_proxy", file: "iso3d_suburban_proxy.png" },
  midrise_grid_proxy: { build: buildIso3dMidriseProxyRgb, kind: "midrise_proxy", file: "iso3d_midrise_proxy.png" },
  waterfront_canal_proxy: { build: buildIso3dWaterfrontProxyRgb, kind: "waterfront_proxy", file: "iso3d_waterfront_proxy.png" },
  logistics_industrial_proxy: { build: buildIso3dLogisticsProxyRgb, kind: "logistics_proxy", file: "iso3d_logistics_proxy.png" },
  campus_institutional_proxy: { build: buildIso3dCampusProxyRgb, kind: "campus_proxy", file: "iso3d_campus_proxy.png" },
  historic_row_proxy: { build: buildIso3dHistoricRowProxyRgb, kind: "historic_row_proxy", file: "iso3d_historic_row_proxy.png" },
  archipelago_proxy: { build: buildIso3dArchipelagoProxyRgb, kind: "archipelago_proxy", file: "iso3d_archipelago_proxy.png" },
};
async function tierProxyFor(si, tile, style = null) {
  const routeEntry = await denseProxyRouteFor(si, tile);
  const tierInfo = routeEntry && routeEntry.tier ? routeEntry.tier : null;
  if (!tierInfo) return null;
  const mode = tierInfo.proxyMode;
  const def = TIER_PROXY_MODES[mode];
  if (!def) return null;
  const key = tile.srcPath + "|" + mode + "|" + (style || "neutral");
  if (tierProxyCache.has(key)) return tierProxyCache.get(key);
  const W = routeEntry.width, H = routeEntry.height;
  const outputDownscale = Math.max(1, W / Math.max(1, routeEntry.sourceWidth || W));
  const built = def.build({ raw: routeEntry.raw, width: W, height: H, analysis: routeEntry.analysis, style, options: { ...ISO3D_TILE_PROXY_DEFAULTS, outputDownscale } });
  const pngBuf = await sharp(built.data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
  const jpegBuf = await sharp(built.data, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const kind = def.kind;
  const name = def.file;
  const dir = path.join(OUT, "decompose", "z" + tile.z, `${tile.x}_${tile.y}`);
  const outPath = path.join(dir, name);
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outPath, pngBuf);
  }
  const stats = {
    ...built.stats,
    ...tierInfo,
    style: style || built.stats.semanticColorStyle || null,
    semanticColorStyle: built.stats.semanticColorStyle || style || null,
    width: W,
    height: H,
  };
  const entry = { buf: pngBuf, jpegBuf, name, path: outPath, kind, source: "iso3d_tier_proxy", stats, mandatory: true, masks: { ...built.masks, width: W, height: H }, route: tierInfo };
  tierProxyCache.set(key, entry);
  return entry;
}

async function callFlux({ prompt, inputBuf, inputName, refBuf = null, refName = null, guidance = 1.0, seed = 42 }) {
  let lastErr = "";
  for (let attempt = 1; attempt <= 6; attempt++) {
    const slot = await cfConcurrency.acquire();
    const callStart = Date.now();
    try {
      const form = new FormData();
      form.append("prompt", prompt);
      form.append("input_image_0", new Blob([inputBuf], { type: "image/jpeg" }), inputName);
      if (refBuf && refName) {
        const refMime = /\.png$/i.test(refName) ? "image/png" : "image/jpeg";
        form.append("input_image_1", new Blob([refBuf], { type: refMime }), refName);
      }
      form.append("width", String(OUT_SIZE));
      form.append("height", String(OUT_SIZE));
      form.append("guidance", String(guidance));
      form.append("steps", "4");
      form.append("seed", String(seed));
      let res;
      try {
        res = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`,
          { method: "POST", headers: { Authorization: `Bearer ${API_TOKEN}` }, body: form }
        );
      } catch (e) {
        lastErr = "fetch " + e.message;
        cfConcurrency.recordRateLimit({ retryAfterMs: 2500 * attempt });
        await new Promise((r) => setTimeout(r, 2500 * attempt));
        continue;
      }
      const latencyMs = Date.now() - callStart;
      if (res.ok) {
        const ct = res.headers.get("content-type") || "";
        let out;
        if (ct.includes("application/json")) {
          const j = await res.json();
          if (!j?.result?.image) {
            cfConcurrency.recordFailure();
            throw new Error("No image in CF AI JSON");
          }
          const inferenceId = res.headers.get("cf-ray") || j?.result?.id || randomUUID();
          out = { buf: Buffer.from(j.result.image, "base64"), inferenceId, status: res.status };
        } else {
          out = { buf: Buffer.from(await res.arrayBuffer()), inferenceId: res.headers.get("cf-ray") || randomUUID(), status: res.status };
        }
        cfConcurrency.recordSuccess(latencyMs);
        return out;
      }
      const text = await res.text();
      lastErr = `HTTP ${res.status}: ${text.slice(0, 200)}`;
      const retryable = res.status === 429 || res.status === 408 || res.status >= 500 || text.includes("3040") || text.includes("3046");
      if (retryable) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
        cfConcurrency.recordRateLimit({ retryAfterMs: retryAfterMs || 2500 * attempt });
        if (attempt < 6) {
          await new Promise((r) => setTimeout(r, retryAfterMs || 2500 * attempt));
          continue;
        }
      } else {
        cfConcurrency.recordFailure();
      }
      throw new Error(lastErr);
    } finally {
      slot.release();
    }
  }
  throw new Error(lastErr || "exhausted retries");
}

const tasks = [];
if (RETRY_FROM) {
  // Gate-reject retry: re-run ONLY the cells whose gate verdict was FAIL in
  // the previous report, in report order (gate: "Rejection, never repair").
  const rf = path.resolve(RETRY_FROM);
  if (!fs.existsSync(rf)) { console.error("retry report not found: " + rf); process.exit(2); }
  const prev = JSON.parse(fs.readFileSync(rf, "utf8"));
  for (const rec of prev.results || []) {
    if (!rec.ok || (rec.gate && rec.gate.ok)) continue;
    if (!rec.srcPath || !fs.existsSync(rec.srcPath)) continue;
    if (!ISO3D_STYLES.includes(rec.style)) continue;
    const tile = {
      z: rec.z, x: rec.x, y: rec.y, srcPath: path.resolve(rec.srcPath),
      forcedClass: rec.forcedClass || null, label: rec.tile || `z${rec.z}/${rec.x}_${rec.y}`,
    };
    tasks.push({ tile, style: rec.style });
  }
  if (!tasks.length) { console.log("iso3d-batch: retry-from has no failed cells"); process.exit(0); }
} else for (const entry of TILES) {
  // "path/to/z14/x_y.png" or "path/to/z14/x_y.png::LAND" to override the routed
  // class (a production batch feeds verified classes from Stage 0 masks).
  const [tf, forcedRaw] = entry.split("::");
  const forcedClass = forcedRaw ? forcedRaw.trim().toUpperCase() : "";
  if (forcedClass && !ISO3D_CLASSES.includes(forcedClass)) {
    console.error("unknown forced class: " + forcedClass);
    process.exit(2);
  }
  const m = /z(\d+)[/\\](\d+)_(\d+)\.(png|jpe?g|webp)$/i.exec(tf);
  if (!m) { console.error("tile path must end in z<z>/<x>_<y>.png : " + tf); process.exit(2); }
  const srcPath = path.resolve(tf);
  if (!fs.existsSync(srcPath)) { console.error("tile not found: " + srcPath); process.exit(2); }
  const tile = { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]), srcPath, forcedClass: forcedClass || null, label: `z${m[1]}/${m[2]}_${m[3]}` };
  for (const style of STYLES) tasks.push({ tile, style });
}
const paidTaskList = tasks;
const CALLS_PER_TASK = 1;
const sourceCache = new Map(); // v20: deterministic geometry base replaced the paid Stage-1 FLUX call

fs.mkdirSync(OUT, { recursive: true });
const REPORT = path.join(OUT, "report.json");
let report = {
  startedAt: new Date().toISOString(),
  model: MODEL,
  pipeline: "fanout-4stage",
  inputSize: INPUT_SIZE,
  outSize: OUT_SIZE,
  guidance: GUIDANCE,
  seed: SEED,
  deterministic: DETERMINISTIC_SPARSE ? { enabled: true, maxBuilt: DET_MAX_BUILT } : null,
  fanout: {
    enabled: true,
    stage1: { structureMap: true, geometryBase: { deterministic: true, module: "lib/iso3d_geometry_base.mjs", borderClearFrac: 0.035 }, qaMask: true, densityClass: true, densityThreshold: ISO3D_DECOMPOSE_DEFAULTS.sparseMaxBuilt, tileRoute: true, routeThresholds: ISO3D_TILE_ROUTE_DEFAULTS, perimeterGuardPx: { margin: ISO3D_DECOMPOSE_DEFAULTS.borderMarginPx, feather: ISO3D_DECOMPOSE_DEFAULTS.borderFeatherPx, refSize: ISO3D_DECOMPOSE_DEFAULTS.borderMarginRef }, scaleCap: { extrusionK: ISO3D_DECOMPOSE_DEFAULTS.scaleCapExtrusionK, minExtrusionPx: ISO3D_DECOMPOSE_DEFAULTS.scaleCapMinExtrusionPx, maxExtrusionPx: ISO3D_DECOMPOSE_DEFAULTS.scaleCapMaxExtrusionPx }, footprintParcelSplit: { parcelMinSidePx: ISO3D_DECOMPOSE_DEFAULTS.parcelMinSidePx, parcelMaxFill: ISO3D_DECOMPOSE_DEFAULTS.parcelMaxFill, parcelRefSize: ISO3D_DECOMPOSE_DEFAULTS.parcelRefSize, primaryGeometryParcels: 0, overlapResolved: true, overlapMinRetain: ISO3D_DECOMPOSE_DEFAULTS.footprintOverlapMinRetain } },
    stage2: { perStyleFlux: true, input0: "deterministic_inked_proxy.png", input0Dense: "deterministic_canyon_proxy.png", input0Mandatory: true, inkedProxy: { mandatory: true, module: "lib/iso3d_inked_proxy.mjs", classes: ISO3D_INKED_PROXY_CLASSES, defaults: ISO3D_INKED_PROXY_DEFAULTS }, proxyRouter: { module: "lib/iso3d_canyon_proxy.mjs", sparse: "inked_proxy", denseHighRise: "canyon_massing", denseLowRise: "canyon_massing", neutralDensePalette: true, twelveTier: { module: "lib/iso3d_tiers.mjs", tiers: ISO3D_TIER_NAMES, thresholds: ISO3D_TIER_THRESHOLDS } }, input1: "palette_swatch_card", sceneRefsSent: false, styleConditioning: "inked_proxy_plus_palette_swatch_card", paletteSwatches: { source: "iso3d_swatches", kinds: ISO3D_SWATCH_KINDS, sparseVariant: "sparse", sparseRule: "land/coast when densityClass=SPARSE or route=COASTAL_SPARSE or builtFrac<0.3" }, styleQaRefs: Object.fromEntries(STYLES.map((s) => [s, THEMES[s].styleRef])), layoutLock: ISO3D_FANOUT_LAYOUT_LOCK_DIRECTIVE, styleRefLayoutInfluence: "palette_texture_linework_only" },
    stage3: { maskIsolation: MASK_ISOLATION, maskIsolationDefaults: ISO3D_MASK_ISOLATION_DEFAULTS, componentComposite: COMPONENT_COMPOSITE, componentCompositeDefaults: ISO3D_COMPONENT_COMPOSITE_DEFAULTS, contourOverlay: { enabled: true, opacity: CONTOUR_OVERLAY_OPACITY }, vectorOverlay: VECTOR_OVERLAY, opacity: OVERLAY_OPACITY, denseStructureLock: { module: "lib/iso3d_canyon_proxy.mjs", enabled: true, streetOpacity: ISO3D_DENSE_STREET_LOCK_DEFAULTS.streetOpacity, shorelineOpacity: ISO3D_DENSE_STREET_LOCK_DEFAULTS.shorelineOpacity }, waterLock: WATER_LOCK, waterLockOpacity: ISO3D_WATER_LOCK_DEFAULTS.opacity, waterLockFeatherPx: ISO3D_WATER_LOCK_DEFAULTS.featherPx, road: "qa_mask.G", waterBoundary: "qa_mask.B" },
    stage4: { geometry: true, styleRef: true, seam: true, unrendered: true, isolation: true, alignment: true, hallucination: true, unrenderedLimits: ISO3D_UNRENDERED_LIMITS, isolationLimits: ISO3D_ISOLATION_LIMITS, alignmentLimits: ISO3D_ALIGNMENT_LIMITS, hallucinationLimits: ISO3D_HALLUCINATION_LIMITS, styleDivergenceThreshold: ISO3D_FANOUT_QA_LIMITS.minStyleDivergence },
  },
  twoStage: TWO_STAGE ? { deprecated: true, ignored: true } : null,
  twoStagePass: { enabled: true, mandatory: true, default: true, stage1: "deterministic_geometry_base + deterministic_inked_proxy (local, no paid call)", stage2: "palette_swatch_card restyle over deterministic inked proxy", inkedProxy: { mandatory: true, module: "lib/iso3d_inked_proxy.mjs", flagsIgnored: ["--no-two-stage-pass"] }, callsPerCell: 1, paletteOnly: true, sceneRefsSent: false },
  retryFrom: RETRY_FROM ? path.resolve(RETRY_FROM) : null,
  photo: {
    plate: PHOTO_PLATE ? { deprecated: true, ignoredInput: true } : { enabled: false },
    grade: PHOTO_GRADE ? { enabled: true, strength: GRADE_STRENGTH } : { enabled: false },
    detailRefine: DETAIL_REFINE ? { enabled: true, strength: DETAIL_REFINE_STRENGTH } : { enabled: false },
  },
  results: [],
};
if (fs.existsSync(REPORT)) {
  try {
    const prev = JSON.parse(fs.readFileSync(REPORT, "utf8"));
    report = { ...report, ...prev, results: prev.results || [] };
  } catch {}
}
let reportDirty = false;
let reportWriting = false;
const saveReport = () => {
  reportDirty = true;
  if (reportWriting) return;
  reportWriting = true;
  try {
    while (reportDirty) {
      reportDirty = false;
      report.updatedAt = new Date().toISOString();
      fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
    }
  } finally {
    reportWriting = false;
  }
};

// v27 composite-tile pre-flight: a source file that stitches a raw
// satellite panel and a rendered proxy panel into one raster is not a map
// tile. It must never reach analysis, a proxy, or a paid FLUX call.
async function compositeTileCheck(srcBuf) {
  const meta = await sharp(srcBuf).metadata();
  const W = meta.width || 0;
  const H = meta.height || 0;
  if (!W || !H) return null;
  const aspect = W / H;
  if (aspect < 1.5 && aspect > 1 / 1.5) return null;
  const scale = Math.min(1, 1024 / Math.max(W, H));
  const AW = Math.max(64, Math.round(W * scale));
  const AH = Math.max(64, Math.round(H * scale));
  const raw = await sharp(srcBuf)
    .resize(AW, AH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .removeAlpha().toColourspace("srgb").raw().toBuffer();
  return detectIso3dCompositeTile({ data: raw, width: AW, height: AH });
}

// Source measurements are cached per tile, independent of style.
async function sourceInfo(t) {
  if (sourceCache.has(t.srcPath)) return sourceCache.get(t.srcPath);
  const srcBuf = fs.readFileSync(t.srcPath);
  const rgb = await loadIso3dRgb(srcBuf, 256);
  const a = analyzeIso3dRgb(rgb, { grid: GRID });
  const masks = buildIso3dSourceMasks(rgb, GRID);
  const routedClass = routeIso3dClass({ waterFrac: a.waterFrac, forestFrac: a.forestFrac, builtFrac: a.structureFrac });
  const cls = t.forcedClass || routedClass;
  // Water truth for the prompt/gate. A forced dry class (LAND/FOREST) declares
  // zero source water, mirroring a verified mask of 0; otherwise the measured
  // flat-water share stands in for the verified mask.
  const dryClass = cls === "LAND" || cls === "FOREST";
  const waterTruth = dryClass ? 0 : a.waterFrac;
  const waterVerified = !dryClass;
  const waterMask = dryClass ? { grid: GRID, data: new Uint8Array(GRID * GRID) } : masks.waterMask;
  // Candidate-house infill eligibility (--infill-houses). The stamp itself is
  // built per style below so stamped roofs carry the style roof palette.
  const infillEligible = isInfillEligible({ cls, builtFrac: a.structureFrac, forestFrac: a.forestFrac });
  const treeInfillEligible = isInfillTreeEligible({ cls, forestFrac: a.forestFrac, builtFrac: a.structureFrac });
  // Sparse built tile (0 < built < SPARSE_BUILT_MAX_FRAC on LAND / WATER_STYLE):
  // gets the footprint-locked sparse prompt, a sparse swatch card and the
  // per-quadrant built anchor from the same 16x16 mask the gate uses.
  const sparseBuilt = (cls === "LAND" || cls === "WATER_STYLE") && a.structureFrac >= ISO3D_BUILT_MIN_FRAC && a.structureFrac < SPARSE_BUILT_MAX_FRAC;
  const sparseAnchor = sparseBuilt ? describeSparseBuiltAnchor(masks.builtMask) : "";
  const inputJpeg = await sharp(srcBuf)
    .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
    .toBuffer();
  const composite = await compositeTileCheck(srcBuf);
  const info = { srcBuf, rgb, a, masks: { ...masks, waterMask }, cls, routedClass, waterTruth, waterVerified, infillEligible, treeInfillEligible, sparseBuilt, sparseAnchor, inputJpeg, composite };
  sourceCache.set(t.srcPath, info);
  return info;
}

// Deterministic bypass eligibility (--deterministic-sparse): near-empty LAND /
// WATER_STYLE tiles skip FLUX entirely and never count against --max-calls.
function detEligibleFor(si) {
  return DETERMINISTIC_SPARSE && isDeterministicEligible({ cls: si.cls, builtFrac: si.a.structureFrac, maxBuilt: DET_MAX_BUILT });
}
const DETERMINISTIC_TIERS = new Set(["PURE_WATER_OPEN_TERRAIN", "FOREST_CANOPY", "BARREN_OPEN_TERRAIN"]);
function isDeterministicTier(tierName) {
  return !!tierName && DETERMINISTIC_TIERS.has(tierName);
}
function resolveTierName(si, routeEntry) {
  const raw = routeEntry && routeEntry.tier ? routeEntry.tier.tier : null;
  if (!raw) return null;
  const built = routeEntry.analysis && routeEntry.analysis.stats && Number.isFinite(routeEntry.analysis.stats.builtFrac)
    ? routeEntry.analysis.stats.builtFrac
    : (si && si.a ? si.a.structureFrac : 1);
  if (si && si.cls === "FOREST" && built < 0.05) return "FOREST_CANOPY";
  return raw;
}
if (!DRY_RUN && !REUSE_BASE) {
  let paidTasks = 0;
  for (const task of paidTaskList) {
    const si = await sourceInfo(task.tile);
    const detFlag = (RAW_INPUT || CONTOUR_INPUT) ? false : detEligibleFor(si);
    let pureBypass = detFlag;
    if (!detFlag && !RAW_INPUT && !CONTOUR_INPUT) {
      const re = await denseProxyRouteFor(si, task.tile);
      pureBypass = isDeterministicTier(resolveTierName(si, re));
    }
    if (!pureBypass) paidTasks += CALLS_PER_TASK;
  }
  if (paidTasks > MAX_CALLS) {
    console.error(`refusing ${paidTasks} paid calls (cap ${MAX_CALLS}); raise --max-calls to proceed`);
    process.exit(2);
  }
  if (paidTasks > 0 && (!ACCOUNT_ID || !API_TOKEN)) {
    console.error("missing Cloudflare credentials (workers_ai in .env)");
    process.exit(2);
  }
}

// Deterministic candidate-house (--infill-houses) and park-tree (--infill-trees)
// infill, cached per tile x style: stamp same-scale, style-coloured symbols into
// the image sent to FLUX (masked-edit stand-in; the endpoint takes no
// mask/denoise controls). Houses go onto beige interstitial ground of the
// bottom-right quadrant; trees go onto pure green parkland. ORIGINAL srcBuf
// still feeds pairs, water composite and the gate masks.
const infillCache = new Map();
function blankHouseInfill(si, style) {
  return { applied: false, eligible: si.infillEligible, maxHouses: INFILL_HOUSES ? INFILL_MAX : 0, houses: 0, style };
}
function blankTreeInfill(si, style) {
  return { applied: false, eligible: si.treeInfillEligible, maxTrees: INFILL_TREES ? INFILL_TREES_MAX : 0, trees: 0, style };
}
async function infillInput(si, tile, style) {
  const baseHouse = blankHouseInfill(si, style);
  const baseTree = blankTreeInfill(si, style);
  const wantHouses = INFILL_HOUSES && si.infillEligible;
  const wantTrees = INFILL_TREES && si.treeInfillEligible;
  if (!wantHouses && !wantTrees) return { inputJpeg: si.inputJpeg, infill: baseHouse, treeInfill: baseTree };
  const key = tile.srcPath + ":" + style;
  if (infillCache.has(key)) return infillCache.get(key);
  // Stamp at MODEL INPUT RESOLUTION: upscale the source tile to INPUT_SIZE
  // first and scale every stamp dimension by the same factor, so the sharp
  // roof/eave/wall/window-dot and canopy edges reach input_image_0 unblurred
  // (stamping on a 512px tile and upscaling 2x smeared the houses into blobs).
  let baseW = 0;
  try { baseW = (await sharp(si.srcBuf).metadata()).width || 0; } catch {}
  const scale = baseW > 0 ? INPUT_SIZE / baseW : 1;
  const S = (v) => Math.max(1, Math.round(v * scale));
  const upBuf = await sharp(si.srcBuf)
    .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();
  let buf = upBuf;
  let houseStats = { ...baseHouse };
  let treeStats = { ...baseTree };
  if (wantHouses) {
    const D = ISO3D_INFILL_DEFAULTS;
    const inf = await stampInfillHouses({
      srcBuf: buf,
      style,
      maxHouses: INFILL_MAX,
      minGap: S(D.minGap),
      edgeMargin: S(D.edgeMargin),
      searchStep: S(D.searchStep),
      nearBuiltMaxDist: S(D.nearBuiltMaxDist),
      inkBandPx: S(D.inkBandPx),
      shadowPx: S(D.shadowPx),
      facadePx: S(D.facadePx),
      highlightPx: S(D.highlightPx),
      eavePx: S(D.eavePx),
      windowPx: S(D.windowPx),
      roofSizes: D.roofSizes.map(([w, h]) => [S(w), S(h)]),
      groundRgb: infillGroundColor(style),
    });
    buf = inf.buf;
    houseStats = { ...inf.stats, eligible: true, maxHouses: INFILL_MAX, inputSize: INPUT_SIZE, scale: +scale.toFixed(3), inputPath: null };
  }
  if (wantTrees) {
    const T = ISO3D_INFILL_TREE_DEFAULTS;
    const inf = await stampInfillTrees({
      srcBuf: buf,
      style,
      maxTrees: INFILL_TREES_MAX,
      minGap: S(T.minGap),
      edgeMargin: S(T.edgeMargin),
      searchStep: S(T.searchStep),
      maxAddedFrac: T.maxAddedFrac,
      inkBandPx: S(T.inkBandPx),
      shadowPx: S(T.shadowPx),
      highlightPx: S(T.highlightPx),
      waterMarginPx: S(T.waterMarginPx),
      blossomEvery: T.blossomEvery,
      canopySizes: T.canopySizes.map(([w, h]) => [S(w), S(h)]),
    });
    buf = inf.buf;
    treeStats = { ...inf.stats, eligible: true, maxTrees: INFILL_TREES_MAX, inputSize: INPUT_SIZE, scale: +scale.toFixed(3), inputPath: null };
  }
  let inputJpeg = si.inputJpeg;
  if (houseStats.applied || treeStats.applied) {
    const infDir = path.join(OUT, "infilled", "z" + tile.z);
    fs.mkdirSync(infDir, { recursive: true });
    const infilledPath = path.join(infDir, `${tile.x}_${tile.y}-${style}.png`);
    fs.writeFileSync(infilledPath, buf);
    inputJpeg = await sharp(buf)
      .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
      .toBuffer();
    if (houseStats.applied) houseStats.inputPath = infilledPath;
    if (treeStats.applied) treeStats.inputPath = infilledPath;
  }
  const entry = { inputJpeg, infill: houseStats, treeInfill: treeStats };
  infillCache.set(key, entry);
  return entry;
}

// Optional deterministic pre-encode terrain grain (--pre-grain) on sparse
// built tiles: a subtle tileable luminance texture on flat non-water ground
// of input_image_0 so the encoder has ground texture to preserve. Cached per
// tile (seed derives from x/y only; style-independent).
const preGrainCache = new Map();
async function preGrainInput(si, baseInputJpeg, tile) {
  const off = { applied: false, pixels: 0, fracGrained: 0, meanAbsDelta: 0 };
  if (!PRE_GRAIN || !si.sparseBuilt) return { inputJpeg: baseInputJpeg, preGrain: off };
  if (preGrainCache.has(tile.srcPath)) return preGrainCache.get(tile.srcPath);
  const seed = ((Math.imul(tile.x | 0, 73856093) ^ Math.imul(tile.y | 0, 19349663) ^ 0x9e3779b1) >>> 0);
  const grain = await applyIso3dPreGrain({ inputBuf: baseInputJpeg, seed });
  let inputJpeg = baseInputJpeg;
  if (grain.applied) {
    inputJpeg = await sharp(grain.buf)
      .resize(INPUT_SIZE, INPUT_SIZE, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
      .toBuffer();
  }
  const entry = { inputJpeg, preGrain: grain.stats };
  preGrainCache.set(tile.srcPath, entry);
  return entry;
}

// Photographic plate enhancement (--photo, default on) for non-proxy tiles:
// runs on the final composed input_image_0 (source + infill + pre-grain) right
// before the JPEG encode, cached per tile x style. The seed derives from the
// tile x/y so the texture/AO pattern is deterministic and style-independent.
const photoPlateCache = new Map();
function photoSeedForTile(tile) {
  return ((Math.imul(tile.x | 0, 73856093) ^ Math.imul(tile.y | 0, 19349663) ^ 0x9e3779b1) >>> 0);
}
async function photoPlateInput(si, tile, style, baseInputJpeg) {
  const off = { applied: false };
  if (!PHOTO_PLATE) return { inputJpeg: baseInputJpeg, photoPlate: off };
  const key = tile.srcPath + ":" + style;
  if (photoPlateCache.has(key)) return photoPlateCache.get(key);
  const dec = await sharp(baseInputJpeg).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const rgb = { data: dec.data, width: dec.info.width, height: dec.info.height };
  const builtBlock = si.masks && si.masks.builtMask && si.masks.builtMask.data ? si.masks.builtMask.data : null;
  const enh = enhanceIso3dInputSurfaceRgb({ rgb, builtBlockMask: builtBlock, grid: GRID, seed: photoSeedForTile(tile) });
  const inputJpeg = await sharp(enh.data, { raw: { width: enh.width, height: enh.height, channels: 3 } })
    .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
    .toBuffer();
  const entry = { inputJpeg, photoPlate: enh.stats };
  photoPlateCache.set(key, entry);
  return entry;
}

// Canonical base renders for the two-stage pipeline (--two-stage /
// --base-renders). The base style runs once per tile (or is read back from a
// saved run directory); every other style is derived by geometry-locked style
// transfer (lib/iso3d_style_transfer.mjs) with zero additional paid calls.
const baseRenderCache = new Map();
async function decodedRgb3(buf) {
  const { data, info } = await sharp(buf)
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
function resolveReuseBasePath(dir, style, tile) {
  const rel = path.join("z" + tile.z, `${tile.x}_${tile.y}.png`);
  const candidates = [
    path.join(dir, "renders", style, rel),
    path.join(dir, style, rel),
    path.join(dir, rel),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return "";
}
async function baseRgbEntry(tile) {
  const key = tile.srcPath;
  if (baseRenderCache.has(key)) return baseRenderCache.get(key);
  if (!REUSE_BASE) throw new Error("two-stage base render missing for tile " + tile.label + " (base style " + BASE_STYLE + " must finish before derived styles)");
  const basePath = resolveReuseBasePath(REUSE_BASE, BASE_STYLE, tile);
  if (!basePath) throw new Error("base render not found under " + REUSE_BASE + " for " + tile.label + " (" + BASE_STYLE + ")");
  const rawBuf = fs.readFileSync(basePath);
  const entry = { rawBuf, rgb: await decodedRgb3(rawBuf), path: basePath };
  baseRenderCache.set(key, entry);
  return entry;
}

async function decodedRgb3Resized(buf, size) {
  const { data, info } = await sharp(buf)
    .resize(size, size, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
// Aspect-preserving decode for proxy canvases: exact source aspect ratio,
// long side = size, no letterbox or crop.
async function decodedRgb3Sized(buf, width, height) {
  const { data, info } = await sharp(buf)
    .resize(width, height, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
// Stage 1 (4-stage fan-out): per-tile decomposition cache. Produces the
// structure_map.png sent to FLUX (input_image_0), the qa_mask.png reserved for
// Stage 3 overlay / Stage 4 QA, and the SPARSE/DENSE density class.
const stage1Cache = new Map();
async function fanoutStage1(si, tile) {
  if (stage1Cache.has(tile.srcPath)) return stage1Cache.get(tile.srcPath);
  const srcAtOut = await decodedRgb3Resized(si.srcBuf, INPUT_SIZE);
  const dec = decomposeIso3dSourceRgb({
    sourceRgb: srcAtOut,
    builtMask: si.masks.builtMask,
    waterMask: si.masks.waterMask,
    grid: GRID,
    cls: si.cls,
    builtFrac: si.a.structureFrac,
    options: { densityClass: undefined },
  });
  const routeInfo = classifyIso3dTileRoute({
    cls: si.cls,
    builtFrac: si.a.structureFrac,
    forestFrac: si.a.forestFrac,
    waterFrac: Math.max(si.waterTruth || 0, si.a.waterFrac || 0),
    waterPixels: dec.stats.waterPixels,
    totalPixels: dec.width * dec.height,
    densityClass: dec.density.densityClass,
  });
  const rawAt = { raw: { width: dec.width, height: dec.height, channels: 3 } };
  const structurePngBuf = await sharp(dec.structureRgb.data, rawAt).png().toBuffer();
  const structureJpegBuf = await sharp(dec.structureRgb.data, rawAt).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const qaMaskPngBuf = await sharp(dec.qaMaskRgb.data, rawAt).png().toBuffer();
  const geometryBase = renderIso3dGeometryBaseRgb({
    width: dec.width,
    height: dec.height,
    qaMaskRgb: dec.qaMaskRgb,
    channels: dec.channels,
    waterMask: dec.channels.water,
    footprintBoxes: dec.footprintBoxes,
    activeMask: dec.activeMask,
    scaleCap: dec.stats.scaleCap,
    options: { ...ISO3D_GEOMETRY_BASE_DEFAULTS, borderClearPx: Math.ceil(Math.min(dec.width, dec.height) * 0.035) },
  });
  const semanticMap = buildIso3dSemanticMap({
    width: dec.width,
    height: dec.height,
    qaMaskRgb: dec.qaMaskRgb,
    waterMask: dec.channels.water,
    greenMask: dec.channels.green,
    roadMask: dec.channels.roadStroke,
    maskWidth: dec.width,
    maskHeight: dec.height,
  });
  const geometryBasePngBuf = await sharp(geometryBase.data, rawAt).png().toBuffer();
  const geometryBaseJpegBuf = await sharp(geometryBase.data, rawAt).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const parcelBytes = new Uint8Array(dec.width * dec.height);
  for (let p = 0; p < parcelBytes.length; p++) parcelBytes[p] = dec.channels.parcel[p] ? 255 : 0;
  const parcelMaskPngBuf = await sharp(parcelBytes, { raw: { width: dec.width, height: dec.height, channels: 1 } }).png().toBuffer();
  const dir = path.join(OUT, "decompose", "z" + tile.z, `${tile.x}_${tile.y}`);
  const structureMapPath = path.join(dir, "structure_map.png");
  const qaMaskPath = path.join(dir, "qa_mask.png");
  const parcelMaskPath = path.join(dir, "parcel_mask.png");
  const geometryBasePath = path.join(dir, "geometry_base.png");
  const densityPath = path.join(dir, "density.json");
  if (!DRY_RUN) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(structureMapPath, structurePngBuf);
    fs.writeFileSync(geometryBasePath, geometryBasePngBuf);
    fs.writeFileSync(qaMaskPath, qaMaskPngBuf);
    fs.writeFileSync(parcelMaskPath, parcelMaskPngBuf);
    fs.writeFileSync(densityPath, JSON.stringify({ tile: tile.label, sourceClass: si.cls, ...dec.density, route: routeInfo, stats: dec.stats }, null, 1));
  }
  const entry = {
    ...dec,
    semanticMap,
    routeInfo,
    structurePngBuf,
    structureJpegBuf,
    qaMaskPngBuf,
    geometryBasePngBuf,
    geometryBaseJpegBuf,
    geometryBaseStats: geometryBase.stats,
    parcelMaskPngBuf,
    artifacts: {
      structureMap: structureMapPath,
      geometryBase: geometryBasePath,
      qaMask: qaMaskPath,
      parcelMask: parcelMaskPath,
      density: densityPath,
      densityClass: dec.densityClass,
      footprintLayers: dec.stats.footprintLayers,
      geometryBaseStats: geometryBase.stats,
      saved: !DRY_RUN,
    },
  };
  stage1Cache.set(tile.srcPath, entry);
  return entry;
}

// Geometry-proxy pre-pass (--geometry-proxy, deprecated no-op in the fan-out pipeline): detect footprints, route sparse
// tiles, plan gap-limited polygons and rasterize proxy_rgb / building_mask /
// the clean conditioning plate. Cached per tile; zero paid calls.
const proxyCache = new Map();
async function proxyInfo(si, tile) {
  if (!GEOMETRY_PROXY) return { active: false, route: { sparse: false, reason: "disabled" } };
  if (proxyCache.has(tile.srcPath)) return proxyCache.get(tile.srcPath);
  const detBuf = await sharp(si.srcBuf).resize(512, 512, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const detRgb = { data: detBuf.data, width: detBuf.info.width, height: detBuf.info.height };
  const detection = detectIso3dFootprints({ rgb: detRgb, builtMask: si.masks.builtMask, grid: GRID });
  const route = routeIso3dProxy({
    cls: si.cls,
    builtFrac: si.a.structureFrac,
    footprintStats: detection.stats,
    options: { maxBuilt: PROXY_MAX_BUILT, minSideOut: PROXY_MIN_SIDE },
  });
  if (!route.sparse) {
    const off = { active: false, route, detection: detection.stats, proxySize: INPUT_SIZE };
    proxyCache.set(tile.srcPath, off);
    return off;
  }
  const plan = planIso3dProxyPolygons({
    footprints: detection.footprints,
    sourceWidth: detRgb.width,
    sourceHeight: detRgb.height,
    size: INPUT_SIZE,
    options: { minSideOut: PROXY_MIN_SIDE },
  });
  const proxyRgb = rasterizeIso3dProxyRgb({ polygons: plan.polygons, width: INPUT_SIZE, height: INPUT_SIZE });
  const mask = rasterizeIso3dProxyMask({ polygons: plan.polygons, width: INPUT_SIZE, height: INPUT_SIZE });
  const verify = verifyIso3dProxyRaster({ proxyRgb, polygons: plan.polygons, width: INPUT_SIZE, height: INPUT_SIZE });
  const srcAtProxy = await decodedRgb3Resized(si.srcBuf, INPUT_SIZE);
  const plate = composeIso3dProxyInputRgb({
    sourceRgb: srcAtProxy,
    footprints: detection.footprints,
    proxyRgb,
    polygons: plan.polygons,
    proxyWidth: INPUT_SIZE,
    proxyHeight: INPUT_SIZE,
    sourceWidth: detRgb.width,
    sourceHeight: detRgb.height,
    groundLuma: detection.groundLuma,
    options: { darkLuma: detection.threshold },
  });
  // Photo surface signal on the cue plate: micro-texture on flat ground, AO
  // and a directional shadow around the masked footprints and road curbs, and
  // softened dark outlines, so Klein reads elevation instead of flat stickers.
  let plateData = plate.data;
  let photoPlate = { applied: false };
  let plateDataVeg = plate.data;
  let photoPlateVeg = { applied: false };
  if (PHOTO_PLATE) {
    const enh = enhanceIso3dInputSurfaceRgb({
      rgb: { data: plate.data, width: INPUT_SIZE, height: INPUT_SIZE },
      featureMask: mask.data,
      seed: photoSeedForTile(tile),
    });
    plateData = enh.data;
    photoPlate = enh.stats;
    plateDataVeg = plateData;
    photoPlateVeg = photoPlate;
    if (PROXY_VEGETATION) {
      const enhVeg = enhanceIso3dInputSurfaceRgb({
        rgb: { data: plate.data, width: INPUT_SIZE, height: INPUT_SIZE },
        featureMask: mask.data,
        seed: photoSeedForTile(tile),
        options: { vegetationHint: true },
      });
      plateDataVeg = enhVeg.data;
      photoPlateVeg = enhVeg.stats;
    }
  } else if (PROXY_VEGETATION) {
    const vh = injectIso3dVegetationHintRgb({
      rgb: { data: plate.data, width: INPUT_SIZE, height: INPUT_SIZE },
      featureMask: mask.data,
      seed: (photoSeedForTile(tile) ^ 0x51ed270b) >>> 0,
    });
    if (vh.stats.applied) plateDataVeg = vh.data;
    photoPlateVeg = { applied: false, vegetationHint: vh.stats };
  }
  const rawAt = { raw: { width: INPUT_SIZE, height: INPUT_SIZE, channels: 3 } };
  const proxyInputJpeg = await sharp(plateData, rawAt).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  const proxyInputJpegVeg = PROXY_VEGETATION ? await sharp(plateDataVeg, rawAt).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer() : proxyInputJpeg;
  const maskPngBuf = await sharp(mask.data, { raw: { width: INPUT_SIZE, height: INPUT_SIZE, channels: 1 } }).png().toBuffer();
  const proxyPngBuf = await sharp(proxyRgb.data, rawAt).png().toBuffer();
  const cuePlatePngBuf = await sharp(plate.data, rawAt).png().toBuffer();
  const platePngBuf = plateData === plate.data ? cuePlatePngBuf : await sharp(plateData, rawAt).png().toBuffer();
  const platePngBufVeg = PROXY_VEGETATION ? (plateDataVeg === plateData ? platePngBuf : await sharp(plateDataVeg, rawAt).png().toBuffer()) : platePngBuf;
  const info = {
    active: true,
    route,
    detection: detection.stats,
    plan: plan.stats,
    verify,
    polygons: plan.polygons,
    roadBlockMask: detection.roadBlockMask,
    proxySize: INPUT_SIZE,
    maskData: mask.data,
    maskPngBuf,
    proxyPngBuf,
    platePngBuf,
    platePngBufVeg,
    cuePlatePngBuf,
    proxyInputJpeg,
    proxyInputJpegVeg,
    plateStats: plate.stats,
    photoPlate,
    photoPlateVeg,
    artifacts: null,
  };
  proxyCache.set(tile.srcPath, info);
  return info;
}
function saveProxyArtifacts(px, tile) {
  if (!px || !px.active) return null;
  if (px.artifacts) return px.artifacts;
  const dir = path.join(OUT, "proxy", "z" + tile.z, `${tile.x}_${tile.y}`);
  fs.mkdirSync(dir, { recursive: true });
  const proxyRgbPath = path.join(dir, "proxy_rgb.png");
  const buildingMaskPath = path.join(dir, "building_mask.png");
  const proxyInputPath = path.join(dir, "proxy_input.png");
  fs.writeFileSync(proxyRgbPath, px.proxyPngBuf);
  fs.writeFileSync(buildingMaskPath, px.maskPngBuf);
  fs.writeFileSync(proxyInputPath, px.platePngBuf);
  let proxyInputVegPath = null;
  if (px.platePngBufVeg && px.platePngBufVeg !== px.platePngBuf) {
    proxyInputVegPath = path.join(dir, "proxy_input_vegetation.png");
    fs.writeFileSync(proxyInputVegPath, px.platePngBufVeg);
  }
  let cuePlatePath = null;
  if (px.cuePlatePngBuf) {
    cuePlatePath = path.join(dir, "cue_plate.png");
    fs.writeFileSync(cuePlatePath, px.cuePlatePngBuf);
  }
  px.artifacts = { proxyRgb: proxyRgbPath, buildingMask: buildingMaskPath, proxyInput: proxyInputPath, ...(proxyInputVegPath ? { proxyInputVegetation: proxyInputVegPath } : {}), ...(cuePlatePath ? { cuePlate: cuePlatePath } : {}) };
  return px.artifacts;
}

// Proxy post-generation QA: contour/edge overlap, per-box presence, LAB-matched
// fallback for omitted boxes, hero structures, and interior roof-detail check.
// Returns the (possibly fallback-composited) render buffer plus a detail route
// verdict: PASS, REROUTE_STYLE_WORKFLOW, or FAIL_LOW_DETAIL. building_mask.png
// is read here for QA/fallback only and is never sent to the style workflow.
async function proxyQaFor(outBuf, px, style, { attempts = 0 } = {}) {
  const renderRgb = await decodedRgb3(outBuf);
  const proxyW = px.proxySize;
  const edgeOverlap = computeIso3dEdgeOverlap({ renderRgb, mask: px.maskData, maskWidth: proxyW, maskHeight: proxyW });
  const presence = evaluateIso3dProxyPresence({ renderRgb, polygons: px.polygons, proxyWidth: proxyW, proxyHeight: proxyW, style });
  const fb = applyIso3dProxyFallback({
    renderRgb, polygons: px.polygons, proxyWidth: proxyW, proxyHeight: proxyW,
    presence, style, anchorRgb: renderRgb,
  });
  let qaOutBuf = outBuf;
  let afterRgb = renderRgb;
  if (fb.applied) {
    qaOutBuf = await sharp(fb.data, { raw: { width: fb.width, height: fb.height, channels: 3 } }).png().toBuffer();
    afterRgb = { data: fb.data, width: fb.width, height: fb.height };
  }
  const presenceAfter = fb.applied
    ? evaluateIso3dProxyPresence({ renderRgb: afterRgb, polygons: px.polygons, proxyWidth: proxyW, proxyHeight: proxyW, style })
    : presence;
  const edgeOverlapAfter = fb.applied
    ? computeIso3dEdgeOverlap({ renderRgb: afterRgb, mask: px.maskData, maskWidth: proxyW, maskHeight: proxyW })
    : edgeOverlap;
  const hero = detectIso3dHeroStructures({ renderRgb: afterRgb, polygons: px.polygons, proxyWidth: proxyW, proxyHeight: proxyW, style, roadBlockMask: px.roadBlockMask });
  const detail = evaluateIso3dRoofDetail({ renderRgb: afterRgb, polygons: px.polygons, proxyWidth: proxyW, proxyHeight: proxyW, style });
  const route = routeIso3dProxyDetail({ detail, recall: presenceAfter.footprintRecall, attempts });
  const detailStatus = route.status === "REROUTE_STYLE_WORKFLOW"
    ? "LOW_DETAIL_REROUTE"
    : (route.status === "PASS" ? "PASS" : "FAIL_LOW_DETAIL");
  const proxyQa = {
    status: route.status,
    detailStatus,
    routing: route,
    styleWorkflow: "flux",
    inputMode: "proxy_input.png(cue-plate)+swatch",
    maskInput: false,
    maskDetached: true,
    presence: { total: presence.total, present: presence.presentCount, omitted: presence.omittedCount, footprintRecall: presence.footprintRecall },
    edgeOverlap,
    fallback: fb.stats,
    after: { footprintRecall: presenceAfter.footprintRecall, omitted: presenceAfter.omittedCount, edgeOverlap: edgeOverlapAfter },
    hero: { ok: hero.ok, components: hero.heroComponents, blocks: hero.heroBlocks, outsideStructureBlocks: hero.outsideStructureBlocks, ignoredRoadBlocks: hero.ignoredRoadBlocks, boxes: hero.boxes },
    detail: { ok: detail.ok, status: detailStatus, total: detail.total, boxesWithDetail: detail.boxesWithDetail, detailFraction: detail.detailFraction, meanLocalStd: detail.meanLocalStd, meanTexturedFrac: detail.meanTexturedFrac, meanEdgeBins: detail.meanEdgeBins, meanEdgeEntropy: detail.meanEdgeEntropy, badBoxIndices: detail.badBoxIndices.slice(0, 20) },
  };
  return { outBuf: qaOutBuf, proxyQa, route };
}

let calls = 0;
const reservePaidCall = () => {
  if (calls >= MAX_CALLS) return false;
  calls++;
  return true;
};
const inflightTileCache = new Map();
const dedupTile = (key, fn) => {
  if (inflightTileCache.has(key)) return inflightTileCache.get(key);
  const p = Promise.resolve().then(fn).catch((e) => {
    inflightTileCache.delete(key);
    throw e;
  });
  inflightTileCache.set(key, p);
  return p;
};
const baseResultsCount = report.results.length;
const resultsByIdx = new Array(tasks.length);
const pushTaskResult = (taskIndex, rec) => {
  resultsByIdx[taskIndex] = rec;
  report.results.length = baseResultsCount;
  for (let k = 0; k < resultsByIdx.length; k++) {
    if (resultsByIdx[k]) report.results.push(resultsByIdx[k]);
  }
  saveReport();
};

await runWithCfAiConcurrency({
  items: tasks,
  controller: cfConcurrency,
  worker: async (task, taskIndex) => {
  const { tile, style } = task;
  const si = await dedupTile("src:" + tile.srcPath, () => sourceInfo(tile));
  // v27 composite-tile gate: a source file that merges a raw satellite panel
  // and a rendered proxy panel is rejected before any paid call. Analysis of
  // such a file would paint one side from raw satellite pixels.
  if (si.composite) {
    const compMsg = "composite tile rejected: raw satellite and proxy panels are merged in one file (" + si.composite.axis + " seam at " + si.composite.seamFraction + ", score " + si.composite.seamScore + ", cover " + si.composite.seamCover + ")";
    pushTaskResult(taskIndex, { tile: tile.label, z: tile.z, x: tile.x, y: tile.y, srcPath: tile.srcPath, style, ok: false, error: compMsg, failureCodes: [ISO3D_COMPOSITE_TILE_FAILURE_CODE], composite: si.composite, ms: 0 });
    console.log("FAIL " + tile.label + " " + style + ": " + compMsg);
    return;
  }
  const detFlagEligible = (RAW_INPUT || CONTOUR_INPUT) ? false : detEligibleFor(si);
  // v24 six-tier routing from the same source analyzer the R2 proxy updater
  // uses. PURE_WATER_OPEN_TERRAIN bypasses FLUX entirely; FOREST stays on the
  // model path. --raw-input disables deterministic/pure bypass so every cell
  // calls FLUX with the raw satellite tile as input_image_0.
  const routeEntry0 = detFlagEligible ? null : await dedupTile("route:" + tile.srcPath, () => denseProxyRouteFor(si, tile));
  const tierInfo = routeEntry0 && routeEntry0.tier ? routeEntry0.tier : null;
  const rawTierName = (RAW_INPUT || CONTOUR_INPUT) ? (tierInfo ? tierInfo.tier : null) : resolveTierName(si, routeEntry0);
  const pureTier = (RAW_INPUT || CONTOUR_INPUT) ? false : isDeterministicTier(rawTierName);
  const tierName = rawTierName;
  const detEligible = (RAW_INPUT || CONTOUR_INPUT) ? false : (detFlagEligible || pureTier);
  // Stage 1 runs for every non-deterministic tile; near-empty deterministic
  // and pure-terrain tiles keep the zero-call vector plate bypass.
  const stage1 = detEligible ? null : await dedupTile("stage1:" + tile.srcPath, () => fanoutStage1(si, tile));
  const infill = { applied: false, fanout: true };
  const treeInfill = { applied: false, fanout: true };
  const preGrain = { applied: false, pixels: 0, fracGrained: 0, meanAbsDelta: 0, fanout: true };
  const photoPlate = { applied: false, fanout: true };
  const routeInfo = stage1 ? stage1.routeInfo : { route: "STANDARD", reasons: [], densityClass: null, builtFrac: null, forestFrac: null, waterFrac: null };
  const masterRef = await styleRefBuf(style);
  const masterRefRgb = await refRgbForEntry(masterRef);
  const biomeBase = detEligible
    ? { tier: "URBAN_DENSE", reason: "deterministic", builtFrac: null, waterFrac: null, thresholds: ISO3D_BIOME_TIER_DEFAULTS }
    : classifyIso3dBiomeTier({ builtFrac: si.a.structureFrac, waterFrac: si.waterTruth, promptClass: si.cls });
  const denseRouteInfo = detEligible ? null : routeEntry0;
  const canyonTile = tierName === "DENSE_HIGHRISE";
  const tierStandardRoute = !!tierName && tierName !== "PURE_WATER_OPEN_TERRAIN" && tierName !== "SPARSE_COASTAL";
  const effectiveRoute = (canyonTile || tierStandardRoute) ? "STANDARD" : routeInfo.route;
  const effectiveBiome = detEligible
    ? biomeBase
    : tierName === "DENSE_HIGHRISE"
      ? { ...biomeBase, tier: "URBAN_DENSE", reason: "dense-canyon" }
      : (tierName === "URBAN_MIDRISE_GRID" || tierName === "MIXED_WATERFRONT_CANAL" || tierName === "LOGISTICS_INDUSTRIAL_PORT" || tierName === "WATER_DOMINANT_ARCHIPELAGO")
        ? { ...biomeBase, tier: "URBAN_DENSE", reason: "tier-" + tierName }
        : (tierName === "SUBURBAN_LOWRISE" || tierName === "INSTITUTIONAL_CAMPUS" || tierName === "HISTORIC_ROW_LOWRISE")
          ? { ...biomeBase, tier: "SUBURBAN_MIXED", reason: "tier-" + tierName }
          : biomeBase;
  const biome = effectiveBiome;
  const planFor = (route, refEntry) => {
    const fanoutBuilt = detEligible
      ? { style, promptClass: si.cls, densityClass: null, route: "STANDARD", hasBuilt: false, hasWater: false, prompt: "", audit: { ok: true, failures: [] }, ok: true }
      : buildIso3dFanoutPrompt({
          style,
          promptClass: si.cls,
          waterFrac: si.waterTruth,
          builtFrac: si.a.structureFrac,
          forestFrac: si.a.forestFrac,
          densityClass: stage1.density.densityClass,
          route,
          biomeTier: biome.tier,
          tilesetTier: tierName,
          geometrySource: "render",
          strict: true,
        });
    return {
      route: fanoutBuilt.route || route,
      prompt: fanoutBuilt.prompt,
      built: fanoutBuilt,
      refEntry,
      refChoice: {
        refName: refEntry.name,
        refKind: refEntry.kind || "palette_swatch",
        refVariant: refEntry.swatchVariant || null,
        refSwatchKind: refEntry.swatchKind || null,
        refPath: refEntry.path,
        refSource: refEntry.source || "iso3d_swatches",
      },
    };
  };
  const swatchChoice = chooseIso3dSwatch({ style, promptClass: si.cls, waterTruth: si.waterTruth, waterFrac: si.a.waterFrac, waterPixels: stage1 ? stage1.stats.waterPixels : 0, forestFrac: si.a.forestFrac, densityClass: stage1 ? stage1.density.densityClass : null, route: effectiveRoute, builtFrac: si.a.structureFrac });
  const swatchKind = swatchChoice.kind;
  const swatchVariant = swatchChoice.variant;
  const paletteRef = detEligible ? null : await swatchRefFor(style, swatchKind, swatchVariant);
  let planRef = detEligible ? masterRef : paletteRef;
  let plan = planFor(effectiveRoute, planRef);
  const makeBaseRec = () => {
    const built = plan.built;
    const refChoice = plan.refChoice;
    return {
      tile: tile.label, z: tile.z, x: tile.x, y: tile.y, srcPath: tile.srcPath, style, guidance: GUIDANCE, seed: SEED,
      promptClass: si.cls, routedClass: si.routedClass, forcedClass: tile.forcedClass,
      refName: refChoice.refName, refKind: refChoice.refKind, refVariant: refChoice.refVariant, refSwatchKind: refChoice.refSwatchKind || null, refPath: refChoice.refPath, refSource: refChoice.refSource,
      hasBuilt: built.hasBuilt, hasWater: built.hasWater, waterTruth: +si.waterTruth.toFixed(4),
      sparseBuilt: si.sparseBuilt, sparseAnchor: si.sparseAnchor || null, retryLock: !!RETRY_FROM,
      source: {
        waterFrac: +si.a.waterFrac.toFixed(4),
        forestFrac: +si.a.forestFrac.toFixed(4),
        structureFrac: +si.a.structureFrac.toFixed(4),
        blockGrid: GRID,
      },
      infill,
      treeInfill,
      preGrain,
      photoPlate,
      deterministicEligible: DETERMINISTIC_SPARSE ? detEligible : null,
      pipeline: CONTOUR_INPUT ? "fanout-4stage-contour-input" : (RAW_INPUT ? "fanout-4stage-raw-input" : "fanout-4stage"),
      rawInput: RAW_INPUT,
      contourInput: CONTOUR_INPUT,
      styleDispatch: detEligible ? "deterministic" : "flux-fanout",
      tilesetTier: tierName,
      sixTier: tierInfo ? { tier: tierInfo.tier, builtFrac: tierInfo.builtFrac, waterFrac: tierInfo.waterFrac, structureCount: tierInfo.structureCount, reasons: tierInfo.reasons, proxyMode: tierInfo.proxyMode, styleNeutral: tierInfo.styleNeutral, fluxBypass: tierInfo.fluxBypass, postComposite: tierInfo.postComposite, thresholds: tierInfo.thresholds } : null,
      pureTerrainBypass: pureTier || null,
      tileRoute: { ...routeInfo, selected: plan.route, proxyRoute: denseRouteInfo ? denseRouteInfo.route : null, tierRoute: tierInfo },
      twoStagePass: RAW_INPUT ? { rawInput: true, input0: "raw_satellite_tile", input1: "palette_swatch_card", callsPerCell: 1, sceneRefsSent: false } : { mandatory: true, stage1: "deterministic_geometry_base", inkedProxy: "deterministic_inked_proxy", stage2: "palette_swatch_restyle_over_inked_proxy", callsPerCell: 1, sceneRefsSent: false },
      inkedProxy: { mandatory: !RAW_INPUT, deterministic: true, module: "lib/iso3d_inked_proxy.mjs", style, classes: ISO3D_INKED_PROXY_CLASSES, input0: !RAW_INPUT, proxyRoute: denseRouteInfo ? denseRouteInfo.route : null, tierRoute: tierInfo, proxyMode: tierInfo ? tierInfo.proxyMode : null, tier: tierName, proxyModule: canyonTile ? "lib/iso3d_canyon_proxy.mjs" : (tierInfo && tierInfo.proxyMode !== "inked_proxy" && tierInfo.proxyMode !== "deterministic_pure" ? "lib/iso3d_tier_proxy.mjs" : "lib/iso3d_inked_proxy.mjs") },
      biomeTier: { tier: biome.tier, reason: biome.reason, builtFrac: biome.builtFrac, waterFrac: biome.waterFrac, thresholds: biome.thresholds },
      densityClass: stage1 ? stage1.density.densityClass : null,
      decomposition: stage1 ? stage1.artifacts : null,
      prompt: plan.prompt,
    };
  };
  if (DRY_RUN) {
    const rc = plan.refChoice;
    console.log(`[dry] ${tile.label} ${style} class=${si.cls}${tile.forcedClass ? "(forced)" : ""} route=${plan.route} tier=${tierName || "-"} biome=${biome.tier} ref=${rc.refName} refKind=${rc.refKind}${rc.refSwatchKind ? ":" + rc.refSwatchKind : ""} passes=${CALLS_PER_TASK} density=${stage1 ? stage1.density.densityClass : "-"} footprints=${stage1 ? stage1.stats.footprintCount : 0} individual=${stage1 ? stage1.stats.individualFootprintCount : 0} parcels=${stage1 ? stage1.stats.parcelCount : 0} roadCenter=${stage1 ? stage1.stats.roadCenterlinePixels : 0} waterBoundary=${stage1 ? stage1.stats.waterBoundaryPixels : 0} guard=${stage1 ? stage1.stats.perimeterGuard.marginPx + "+" + stage1.stats.perimeterGuard.featherPx : "-"} extrusionCap=${stage1 ? stage1.stats.scaleCap.maxExtrusionPx : "-"} scaleLock=${plan.built && plan.built.scaleLock ? 1 : 0} layoutLock=${stage1 ? 1 : 0} componentComposite=${COMPONENT_COMPOSITE ? 1 : 0} promptLen=${plan.prompt.length} det=${detEligible ? 1 : 0} inkedProxy=mandatory`);
    resultsByIdx[taskIndex] = { ...makeBaseRec(), dryRun: true };
    report.results.length = baseResultsCount;
    for (let k = 0; k < resultsByIdx.length; k++) if (resultsByIdx[k]) report.results.push(resultsByIdx[k]);
    return;
  }
  const t0 = Date.now();
  try {
    // One Stage 2 + post-pass + Stage 3 attempt for a route plan.
    // Two-stage pass (--two-stage-pass) caches the geometry-only render per
    // cell so a FAIL_UNRENDERED retry only pays for the style pass again.
    let geometryPassCache = null;
    const runAttempt = async (attemptPlan) => {
      const a = {
        route: attemptPlan.route,
        outBuf: null,
        finalBuf: null,
        deterministic: null,
        fluxMeta: null,
        photoGrade: { applied: false },
        detailRefine: { applied: false },
        vectorOverlay: null,
        denseStructureLock: null,
        waterfrontLock: null,
        maskIsolation: null,
        componentComposite: null,
        waterLock: null,
        waterComposite: null,
        preOverlayBuf: null,
        gateBuiltMask: si.masks.builtMask,
        gateSourceBuiltFrac: si.a.structureFrac,
      };
      if (detEligible) {
        // Near-empty tile: bypass diffusion and render the deterministic 2.5D plate.
        if (pureTier) {
          // PURE_WATER_OPEN_TERRAIN / FOREST_CANOPY / BARREN_OPEN_TERRAIN:
          // zero-structure deterministic palette plate with a border-zeroing
          // collar; FLUX is never called.
          const pure = tierName === "FOREST_CANOPY"
            ? buildIso3dForestProxyRgb({ raw: routeEntry0.raw, width: routeEntry0.width, height: routeEntry0.height, analysis: routeEntry0.analysis, style })
            : tierName === "BARREN_OPEN_TERRAIN"
              ? buildIso3dBarrenProxyRgb({ raw: routeEntry0.raw, width: routeEntry0.width, height: routeEntry0.height, analysis: routeEntry0.analysis, style })
              : buildIso3dPureTerrainRgb({ raw: routeEntry0.raw, width: routeEntry0.width, height: routeEntry0.height, analysis: routeEntry0.analysis, style });
          const pureQa = await evaluateIso3dProxyQa({
            proxies: { [style]: { data: pure.data, width: pure.width, height: pure.height, stats: pure.stats || null, masks: pure.masks ? { ...pure.masks, width: pure.width, height: pure.height } : null } },
            analysis: routeEntry0 ? routeEntry0.analysis : null,
            route: tierInfo,
            styles: [style],
          });
          console.log("proxy-qa: " + tile.label + " style=" + style + " ok=" + (pureQa.ok ? 1 : 0) + " failures=" + (pureQa.failures.length ? pureQa.failures.join(",") : "none") + " sourceBuildings=" + pureQa.sourceBuildingCount + " pure=1");
          if (!pureQa.ok) {
            const qaErr = new Error("proxy QA failed " + (pureQa.failures.join(",") || ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes) + " for " + tile.label + " style=" + style);
            qaErr.proxyQa = pureQa;
            qaErr.failureCodes = pureQa.failures;
            throw qaErr;
          }
          a.proxyQa = pureQa;
          a.gateBuiltMask = { grid: GRID, data: new Uint8Array(GRID * GRID) };
          a.gateSourceBuiltFrac = 0;
          a.outBuf = await sharp(pure.data, { raw: { width: pure.width, height: pure.height, channels: 3 } }).png().toBuffer();
          a.deterministic = pure.stats;
          a.finalBuf = a.outBuf;
          return a;
        }
        const split = classifySourceBuiltBlocks({ rgb: si.rgb, builtMask: si.masks.builtMask, grid: GRID });
        a.gateBuiltMask = split.builtMask;
        a.gateSourceBuiltFrac = split.builtBlocks / (GRID * GRID);
        const det = renderIso3dDeterministicRgb({
          rgb: si.rgb,
          style,
          builtMask: split.builtMask,
          treeMask: split.treeMask,
          waterMask: si.masks.waterMask,
          grid: GRID,
          size: OUT_SIZE,
        });
        a.outBuf = await sharp(det.data, { raw: { width: det.width, height: det.height, channels: 3 } }).png().toBuffer();
        a.deterministic = det.stats;
        a.finalBuf = a.outBuf;
        return a;
      }
      // Stage 2: per-style FLUX fan-out. input_image_0 = deterministic inked proxy (mandatory),
      // input_image_1 = the per-style palette swatch card (no scene reference).
      // Stage 1 is the local deterministic footprint geometry base + proxy
      // rendered locally (no paid call); --no-two-stage-pass is ignored.
      // v23 routing: sparse/low-rise tiles use the style-tinted inked proxy,
      // dense high-rise tiles use the neutral canyon/massing proxy.
      let styleInputBuf = RAW_INPUT ? si.inputJpeg : stage1.structureJpegBuf;
      let styleInputName = tile.label.replace(/\//g, "-") + (RAW_INPUT ? "-raw-sat.jpg" : "-structure.jpg");
      let geometryPass = null;
      if (!RAW_INPUT && !geometryPassCache) {
        const proxy = tierName === "DENSE_HIGHRISE"
          ? await canyonProxyFor(si, tile, style)
          : (tierName === "URBAN_MIDRISE_GRID" || tierName === "MIXED_WATERFRONT_CANAL" || tierName === "SUBURBAN_LOWRISE" || tierName === "LOGISTICS_INDUSTRIAL_PORT" || tierName === "INSTITUTIONAL_CAMPUS" || tierName === "HISTORIC_ROW_LOWRISE" || tierName === "WATER_DOMINANT_ARCHIPELAGO")
            ? await tierProxyFor(si, tile, style)
            : await inkedProxyFor(stage1, style, tile);
        // v25 pre-FLUX proxy QA gate: FAIL_SEMANTIC_COLOR_DRIFT /
        // FAIL_MISSING_BOXES block any paid call before it is made.
        const proxyQa = await evaluateIso3dProxyQa({
          proxies: { [style]: { buf: proxy.buf || proxy.jpegBuf, stats: proxy.stats || null, masks: proxy.masks || null } },
          analysis: routeEntry0 ? routeEntry0.analysis : null,
          route: proxy.route || tierInfo || (routeEntry0 ? routeEntry0.route : null),
          styles: [style],
        });
        console.log("proxy-qa: " + tile.label + " style=" + style + " ok=" + (proxyQa.ok ? 1 : 0) + " failures=" + (proxyQa.failures.length ? proxyQa.failures.join(",") : "none") + " sourceBuildings=" + proxyQa.sourceBuildingCount);
        if (!proxyQa.ok) {
          const qaErr = new Error("proxy QA failed " + (proxyQa.failures.join(",") || ISO3D_PROXY_QA_FAILURE_CODES.missingBoxes) + " for " + tile.label + " style=" + style);
          qaErr.proxyQa = proxyQa;
          qaErr.failureCodes = proxyQa.failures;
          throw qaErr;
        }
        geometryPassCache = { buf: proxy.jpegBuf, inferenceId: null, deterministic: true, prompt: null, audit: { ok: true, failures: [] }, path: proxy.path, stats: proxy.stats, name: proxy.name, kind: proxy.kind, mandatory: true, masks: proxy.masks || null, route: proxy.route || (routeEntry0 ? routeEntry0.route : null), tier: tierInfo, proxyQa };
        console.log((proxy.kind === "canyon_proxy" ? "canyon-proxy: " : proxy.kind === "inked_proxy" ? "inked-proxy: " : "tier-proxy: ") + tile.label + " style=" + style + " input=deterministic_" + proxy.kind + " buildings=" + proxy.stats.buildingsDrawn + "/" + proxy.stats.footprintBoxes + " mandatory=" + (proxy.stats.mandatory ? 1 : 0) + " tier=" + (tierName || "-") + " proxyMode=" + (geometryPassCache.route ? geometryPassCache.route.proxyMode : proxy.kind) + " path=" + proxy.path);
      }
      geometryPass = geometryPassCache;
      if (!RAW_INPUT) {
        if (geometryPass.proxyQa) a.proxyQa = geometryPass.proxyQa;
        const allowedProxyKinds = ["inked_proxy", "canyon_proxy", "suburban_proxy", "midrise_proxy", "waterfront_proxy", "logistics_proxy", "campus_proxy", "historic_row_proxy", "archipelago_proxy"];
        if (!geometryPass || !allowedProxyKinds.includes(geometryPass.kind) || !geometryPass.mandatory) throw new Error("Stage-2 deterministic proxy is mandatory for " + tile.label + " style=" + style);
        if (CONTOUR_INPUT) {
          const cc = await dedupTile("cc:" + tile.srcPath + ":" + (geometryPass ? geometryPass.name : "-"), () => contourCompositeFor(si, stage1, geometryPass, tile));
          styleInputBuf = cc.buf;
          styleInputName = tile.label.replace(/\//g, "-") + "-raw-sat-contours.jpg";
          a.contourComposite = { applied: cc.stats.applied, path: cc.path, ...cc.stats };
          console.log("contour-composite: " + tile.label + " style=" + style + " contourFrac=" + cc.stats.contourFrac.toFixed(4) + " ink=" + cc.stats.inkPixels + " built=" + cc.stats.builtPixels + " road=" + cc.stats.roadPixels + " water=" + cc.stats.waterPixels + " path=" + cc.path);
        } else {
          styleInputBuf = geometryPass.buf;
          styleInputName = tile.label.replace(/\//g, "-") + (geometryPass.kind === "canyon_proxy" ? "-canyon-proxy.jpg" : geometryPass.kind === "inked_proxy" ? "-inked-proxy.jpg" : "-" + geometryPass.kind.replace("_proxy", "") + "-proxy.jpg");
        }
      }
      const canyonPass = !RAW_INPUT && geometryPass.kind === "canyon_proxy";
      const neutralPass = !RAW_INPUT && geometryPass.kind !== "inked_proxy";
      const ref = attemptPlan.refEntry;
      console.log(`style-fanout: ${tile.label} style=${style} route=${attemptPlan.route} input=${RAW_INPUT ? "raw-satellite" : (canyonPass ? "canyon-proxy" : "inked-proxy")} ref=${ref.name} refKind=${ref.kind} promptLen=${attemptPlan.prompt.length}`);
      if (!reservePaidCall()) throw new Error("paid call cap reached (" + MAX_CALLS + ")");
      const callRes = await callFlux({
        prompt: attemptPlan.prompt,
        inputBuf: styleInputBuf,
        inputName: styleInputName,
        refBuf: ref.buf,
        refName: ref.name,
        guidance: GUIDANCE,
        seed: SEED,
      });
      a.outBuf = callRes.buf;
      const proxyInputName = RAW_INPUT ? "raw_satellite_tile.jpg" : (CONTOUR_INPUT ? "raw_satellite_plus_contours.jpg" : (geometryPass.kind === "canyon_proxy" ? "deterministic_canyon_proxy.png" : geometryPass.kind === "inked_proxy" ? "deterministic_inked_proxy.png" : "deterministic_" + geometryPass.kind.replace("_proxy", "") + "_proxy.png"));
      const proxyModeName = RAW_INPUT ? "raw_satellite" : (geometryPass.stats && geometryPass.stats.proxyMode ? geometryPass.stats.proxyMode : (canyonPass ? "canyon_massing" : "inked_proxy"));
      const styleCondName = RAW_INPUT ? "raw_satellite_plus_palette_swatch_card" : (CONTOUR_INPUT ? "contour_composite_plus_palette_swatch_card" : (geometryPass.kind === "canyon_proxy" ? "canyon_proxy_plus_palette_swatch_card" : geometryPass.kind === "inked_proxy" ? "inked_proxy_plus_palette_swatch_card" : (proxyModeName + "_plus_palette_swatch_card")));
      a.fluxMeta = { inferenceId: callRes.inferenceId, model: MODEL, input: proxyInputName, ref: ref.name, refKind: ref.kind, refSource: ref.source || null, route: attemptPlan.route, input1: "palette_swatch_card", styleConditioning: styleCondName, sceneRefsSent: false, tier: tierName, ...(RAW_INPUT ? { rawInput: { module: "source_satellite", input0: "raw_satellite_tile", path: tile.srcPath } } : { inkedProxy: { mandatory: true, name: geometryPass ? geometryPass.name : null, path: geometryPass ? geometryPass.path : null, kind: geometryPass ? geometryPass.kind : "inked_proxy", proxyMode: proxyModeName, styleNeutral: neutralPass, stats: geometryPass ? geometryPass.stats : null }, ...(geometryPass ? { stage1: { inferenceId: geometryPass.inferenceId, deterministic: true, prompt: geometryPass.prompt, audit: geometryPass.audit, path: geometryPass.path, stats: geometryPass.stats, inkedProxy: !neutralPass, proxyKind: geometryPass.kind, tier: tierName } } : {}) }) };
      console.log(`style-fanout: ${tile.label} style=${style} inferenceId=${callRes.inferenceId} ref=${ref.name}`);
      let outBuf = a.outBuf;
      if (PHOTO_GRADE) {
        const rawRgb = await decodedRgb3(outBuf);
        const gr = gradeIso3dPhotoRgb({ rgb: rawRgb, style, strength: GRADE_STRENGTH });
        if (gr.applied) {
          outBuf = await sharp(gr.data, { raw: { width: gr.width, height: gr.height, channels: 3 } }).png().toBuffer();
        }
        a.photoGrade = gr.stats;
      }
      if (DETAIL_REFINE) {
        const preRefine = await decodedRgb3(outBuf);
        const rf = refineIso3dDetailRgb({ rgb: preRefine, style, strength: DETAIL_REFINE_STRENGTH });
        if (rf.applied) {
          outBuf = await sharp(rf.data, { raw: { width: rf.width, height: rf.height, channels: 3 } }).png().toBuffer();
        }
        a.detailRefine = rf.stats;
      }
      let finalBuf = outBuf;
      if (WATER_COMPOSITE) {
        const comp = await compositeIso3dWater({ renderBuf: outBuf, sourceBuf: si.srcBuf, style, grid: GRID, thinWater: si.waterVerified });
        if (comp.applied) finalBuf = comp.buf;
        a.waterComposite = { applied: comp.applied, ...comp.stats };
      }
      // Stage 3 v17: mask isolation (border guard + open-ground/water variance lock).
      if (MASK_ISOLATION) {
        const isoIn = await decodedRgb3(finalBuf);
        const iso = applyIso3dMaskIsolationRgb({
          renderRgb: isoIn,
          qaMaskRgb: stage1.qaMaskRgb,
          waterMask: stage1.masks.waterMask,
          greenMask: stage1.masks.greenMask,
          maskWidth: stage1.width,
          maskHeight: stage1.height,
          style,
        });
        if (iso.applied) finalBuf = await sharp(iso.data, { raw: { width: iso.width, height: iso.height, channels: 3 } }).png().toBuffer();
        a.maskIsolation = iso.stats;
      } else {
        a.maskIsolation = { applied: false, reason: "disabled" };
      }
      // Stage 3 v18: per-component masked compositing (edge-lock each
      // individual footprint box + clamp exterior roof spill), applied before
      // water lock and vector overlay so roads/water are composited last.
      if (COMPONENT_COMPOSITE) {
        const ccIn = await decodedRgb3(finalBuf);
        const cc = applyIso3dComponentCompositeRgb({
          renderRgb: ccIn,
          qaMaskRgb: stage1.qaMaskRgb,
          style,
        });
        if (cc.applied) finalBuf = await sharp(cc.data, { raw: { width: cc.width, height: cc.height, channels: 3 } }).png().toBuffer();
        a.componentComposite = cc.stats;
      } else {
        a.componentComposite = { applied: false, reason: "disabled" };
      }
      // Stage 3a: water mask lock with clean edge feathering (keeps the
      // generated ripple/foam texture inside the source water boundary).
      if (WATER_LOCK) {
        if (stage1.stats.waterPixels > 0) {
          const wlIn = await decodedRgb3(finalBuf);
          const waterfrontTier = tierName === "MIXED_WATERFRONT_CANAL" || tierName === "WATER_DOMINANT_ARCHIPELAGO";
          const wl = lockIso3dWaterRgb({ renderRgb: wlIn, waterMask: stage1.masks.waterMask, maskWidth: stage1.width, maskHeight: stage1.height, style, opacity: waterfrontTier ? ISO3D_TIER_POST_DEFAULTS.waterfrontWaterLockOpacity : ISO3D_WATER_LOCK_DEFAULTS.opacity, featherPx: waterfrontTier ? ISO3D_TIER_POST_DEFAULTS.waterfrontWaterLockFeatherPx : ISO3D_WATER_LOCK_DEFAULTS.featherPx });
          if (wl.applied) finalBuf = await sharp(wl.data, { raw: { width: wl.width, height: wl.height, channels: 3 } }).png().toBuffer();
          a.waterLock = { applied: wl.applied, ...wl.stats };
        } else {
          a.waterLock = { applied: false, reason: "no-water-pixels", waterPixels: 0 };
        }
      } else {
        a.waterLock = { applied: false, reason: "disabled" };
      }
      // Stage 3b: selective vector re-compositing (road centerlines + water
      // boundary strokes only; roofs, facades and foliage stay untouched).
      if (VECTOR_OVERLAY) {
        a.preOverlayBuf = finalBuf;
        const beforeRgb = await decodedRgb3(finalBuf);
        const tierOverlay = tierName === "SUBURBAN_LOWRISE"
          ? { roadOnly: true, opacity: ISO3D_TIER_POST_DEFAULTS.suburbanRoadOpacity }
          : tierName === "URBAN_MIDRISE_GRID"
            ? { roadOnly: true, opacity: ISO3D_TIER_POST_DEFAULTS.midriseRoadOpacity, intersectionOpacity: ISO3D_TIER_POST_DEFAULTS.midriseIntersectionOpacity }
            : tierName === "MIXED_WATERFRONT_CANAL"
              ? { roadOnly: true, opacity: OVERLAY_OPACITY }
              : tierName === "LOGISTICS_INDUSTRIAL_PORT"
                ? { roadOnly: true, opacity: ISO3D_TIER_POST_DEFAULTS.logisticsRoadOpacity }
                : tierName === "INSTITUTIONAL_CAMPUS"
                  ? { roadOnly: true, opacity: ISO3D_TIER_POST_DEFAULTS.campusRoadOpacity }
                  : tierName === "HISTORIC_ROW_LOWRISE"
                    ? { roadOnly: true, opacity: ISO3D_TIER_POST_DEFAULTS.historicRoadOpacity, intersectionOpacity: ISO3D_TIER_POST_DEFAULTS.historicIntersectionOpacity }
                    : tierName === "WATER_DOMINANT_ARCHIPELAGO"
                      ? { roadOnly: true, opacity: 0.10 }
                      : { opacity: OVERLAY_OPACITY };
        const ov = compositeIso3dVectorOverlayRgb({
          renderRgb: beforeRgb,
          qaMask: stage1.qaMaskRgb,
          ...tierOverlay,
        });
        if (ov.applied) {
          finalBuf = await sharp(ov.data, { raw: { width: ov.width, height: ov.height, channels: 3 } }).png().toBuffer();
        }
        a.vectorOverlay = { applied: ov.applied, ...ov.stats };
      } else {
        a.vectorOverlay = { applied: false, reason: "disabled", opacity: OVERLAY_OPACITY };
      }
      // Stage 3c (v23): dense canyon tiles re-composite the dark street-trough
      // and crisp shoreline masks at low opacity so the grid/waterfront survive
      // without re-introducing per-building ink outlines.
      if (!RAW_INPUT && geometryPass.kind === "canyon_proxy" && geometryPass.masks) {
        const dsIn = await decodedRgb3(finalBuf);
        const ds = lockIso3dDenseStructureRgb({ renderRgb: dsIn, width: dsIn.width, height: dsIn.height, masks: geometryPass.masks });
        if (ds.applied) finalBuf = await sharp(ds.data, { raw: { width: ds.width, height: ds.height, channels: 3 } }).png().toBuffer();
        a.denseStructureLock = { applied: ds.applied, ...ds.stats };
      } else {
        a.denseStructureLock = { applied: false, reason: RAW_INPUT ? "raw-satellite-input" : (geometryPass.kind === "canyon_proxy" ? "no-masks" : "not-dense-canyon") };
      }
      // Stage 3d (v24): MIXED_WATERFRONT_CANAL feather-locked water_mask contour
      // post-pass after the road overlay to remove cyan line leaks and sand
      // overwrites along the hard shoreline.
      const waterLockTier = tierName === "MIXED_WATERFRONT_CANAL" || tierName === "WATER_DOMINANT_ARCHIPELAGO";
      if (waterLockTier && stage1 && stage1.stats.waterPixels > 0) {
        const wfIn = await decodedRgb3(finalBuf);
        const wfOpacity = tierName === "WATER_DOMINANT_ARCHIPELAGO" ? ISO3D_TIER_POST_DEFAULTS.archipelagoWaterLockOpacity : ISO3D_TIER_POST_DEFAULTS.waterfrontWaterLockOpacity;
        const wfFeather = tierName === "WATER_DOMINANT_ARCHIPELAGO" ? ISO3D_TIER_POST_DEFAULTS.archipelagoWaterLockFeatherPx : ISO3D_TIER_POST_DEFAULTS.waterfrontWaterLockFeatherPx;
        const wf = lockIso3dWaterRgb({ renderRgb: wfIn, waterMask: stage1.masks.waterMask, maskWidth: stage1.width, maskHeight: stage1.height, style, opacity: wfOpacity, featherPx: wfFeather });
        if (wf.applied) finalBuf = await sharp(wf.data, { raw: { width: wf.width, height: wf.height, channels: 3 } }).png().toBuffer();
        a.waterfrontLock = { applied: wf.applied, ...wf.stats };
      } else {
        a.waterfrontLock = { applied: false, reason: waterLockTier ? "no-water-pixels" : "not-waterfront-tier" };
      }
      a.finalBuf = finalBuf;
      return a;
    };
    const evaluateAttempt = async (attempt, attemptPlan) => {
      const renderRgb = await loadIso3dRgb(attempt.finalBuf, 256);
      const gate = evaluateIso3dGate({
        renderRgb,
        sourceRgb: si.rgb,
        sourceWaterFrac: si.waterTruth,
        sourceWaterVerified: si.waterVerified,
        sourceBuiltFrac: attempt.gateSourceBuiltFrac,
        waterMask: si.masks.waterMask,
        builtMask: attempt.gateBuiltMask,
        forestFrac: si.a.forestFrac,
        waterComposite: attempt.waterComposite,
        qaMaskRgb: stage1 ? stage1.qaMaskRgb : null,
        style,
        grid: GRID,
      });
      // Stage 4: per-style QA (geometry vs qa_mask.png, style vs the reference
      // used, seam, FAIL_UNRENDERED on LAND/WATER zones).
      let pureQa = null;
      if (pureTier) {
        const pureWaterData = si.masks && si.masks.waterMask && si.masks.waterMask.data ? si.masks.waterMask.data : (si.masks ? si.masks.waterMask : null);
        pureQa = evaluateIso3dPureTerrainGate({
          renderRgb, floorRefRgb: masterRefRgb,
          waterMask: pureWaterData, maskWidth: GRID, maskHeight: GRID,
          style,
          terrainKind: tierName === "BARREN_OPEN_TERRAIN" ? "barren" : tierName === "FOREST_CANOPY" ? "forest" : null,
        });
      }
      let fanoutQa = null;
      if (!detEligible) {
        const pre256 = attempt.preOverlayBuf ? await loadIso3dRgb(attempt.preOverlayBuf, 256) : null;
        const ref256 = masterRefRgb; // v20: style QA compares against the style master reference, not the palette-only swatch card
        fanoutQa = evaluateIso3dFanoutQa({
          renderRgb,
          preOverlayRgb: pre256,
          qaMask: stage1.qaMaskRgb,
          refRgb: ref256,
          floorRefRgb: masterRefRgb,
          waterMask: stage1.masks.waterMask,
          maskWidth: stage1.width,
          maskHeight: stage1.height,
          style,
          limits: ISO3D_FANOUT_QA_LIMITS,
          unrenderedLimits: ISO3D_UNRENDERED_LIMITS,
          isolationLimits: ISO3D_ISOLATION_LIMITS,
          alignmentLimits: ISO3D_ALIGNMENT_LIMITS,
          hallucinationLimits: ISO3D_HALLUCINATION_LIMITS,
          overlayApplied: !!(attempt.vectorOverlay && attempt.vectorOverlay.applied),
        });
        fanoutQa.styleRef = masterRef.name;
        fanoutQa.styleRefSource = masterRef.source;
        fanoutQa.refKind = masterRef.kind;
        fanoutQa.styleInputRef = attemptPlan.refChoice.refName;
        fanoutQa.styleInputRefKind = attemptPlan.refChoice.refKind;
        fanoutQa.styleInputSwatchKind = attemptPlan.refChoice.refSwatchKind || null;
        fanoutQa.styleConditioning = RAW_INPUT ? "raw_satellite_plus_palette_swatch_card" : (CONTOUR_INPUT ? "contour_composite_plus_palette_swatch_card" : "inked_proxy_plus_palette_swatch_card");
        fanoutQa.input0 = RAW_INPUT ? "raw_satellite_tile.jpg" : (CONTOUR_INPUT ? "raw_satellite_plus_contours.jpg" : "deterministic_inked_proxy.png");
        fanoutQa.inkedProxyMandatory = !RAW_INPUT;
        fanoutQa.rawInput = RAW_INPUT;
        fanoutQa.contourInput = CONTOUR_INPUT;
        fanoutQa.sceneRefsSent = false;
        fanoutQa.qaMask = stage1.artifacts.qaMask;
      }
      return { renderRgb, gate, fanoutQa, pureQa };
    };
    let attempt = await runAttempt(plan);
    let evalRes = await evaluateAttempt(attempt, plan);
    let fanoutRetry = null;
    // A tile that collapsed to an unrendered plate on the STANDARD reference
    // is re-run once with the COASTAL_SPARSE reference when the call cap allows.
    if (!detEligible && !canyonTile && (!tierName || tierName === "SPARSE_COASTAL") && evalRes.fanoutQa && (evalRes.fanoutQa.failures || []).includes("FAIL_UNRENDERED") && plan.route !== "COASTAL_SPARSE" && calls < MAX_CALLS) {
      const retryRef = await swatchRefFor(style, swatchKind, swatchVariant);
      const retryPlan = planFor("COASTAL_SPARSE", retryRef);
      console.log(`style-fanout: ${tile.label} style=${style} FAIL_UNRENDERED -> retry route=COASTAL_SPARSE ref=${retryRef.name}`);
      const retryAttempt = await runAttempt(retryPlan);
      const retryEval = await evaluateAttempt(retryAttempt, retryPlan);
      fanoutRetry = {
        reason: "FAIL_UNRENDERED",
        fromRef: plan.refChoice.refName,
        toRef: retryPlan.refChoice.refName,
        fromInferenceId: attempt.fluxMeta ? attempt.fluxMeta.inferenceId : null,
        inferenceId: retryAttempt.fluxMeta ? retryAttempt.fluxMeta.inferenceId : null,
        before: { ok: false, failures: evalRes.fanoutQa.failures || [] },
        after: { ok: retryEval.fanoutQa ? retryEval.fanoutQa.ok : false, failures: retryEval.fanoutQa ? (retryEval.fanoutQa.failures || []) : [] },
      };
      plan = retryPlan;
      attempt = retryAttempt;
      evalRes = retryEval;
    } else if (!detEligible && evalRes.fanoutQa && (evalRes.fanoutQa.failures || []).includes("FAIL_UNRENDERED")) {
      console.log(`style-fanout: ${tile.label} style=${style} FAIL_UNRENDERED not retried (route=${plan.route} calls=${calls}/${MAX_CALLS})`);
    }
    const finalBuf = attempt.finalBuf;
    const gate = evalRes.gate;
    const fanoutQa = evalRes.fanoutQa;
    if (fanoutQa && attempt.waterLock) fanoutQa.waterLock = attempt.waterLock;
    const meta = await sharp(finalBuf).metadata();
    const outDir = path.join(OUT, "renders", style, "z" + tile.z);
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, `${tile.x}_${tile.y}.png`);
    await sharp(finalBuf).png().toFile(outPath);
    const pairDir = path.join(OUT, "pairs", style, "z" + tile.z);
    fs.mkdirSync(pairDir, { recursive: true });
    const pairPath = path.join(pairDir, `${tile.x}_${tile.y}.png`);
    const pair = await composeIso3dPairBuf({
      satBuf: si.srcBuf, renderBuf: finalBuf, tileLabel: tile.label, style, rightLabel: ISO3D_PAIR_RIGHT_LABEL,
    });
    fs.writeFileSync(pairPath, pair.buf);
    let lightNormalize = null;
    let lightPath = null;
    let lightPairPath = null;
    if (LIGHT_NORMALIZE) {
      const ln = await normalizeIso3dLight({ renderBuf: finalBuf, style });
      let lightBuf = ln.buf;
      if (WATER_COMPOSITE) {
        const compLight = await compositeIso3dWater({ renderBuf: ln.buf, sourceBuf: si.srcBuf, style, grid: GRID, thinWater: si.waterVerified });
        if (compLight.applied) lightBuf = compLight.buf;
      }
      if (!detEligible && COMPONENT_COMPOSITE) {
        const lightRgbCC = await decodedRgb3(lightBuf);
        const ccLight = applyIso3dComponentCompositeRgb({ renderRgb: lightRgbCC, qaMaskRgb: stage1.qaMaskRgb, style });
        if (ccLight.applied) lightBuf = await sharp(ccLight.data, { raw: { width: ccLight.width, height: ccLight.height, channels: 3 } }).png().toBuffer();
      }
      if (!detEligible && WATER_LOCK && stage1.stats.waterPixels > 0) {
        const lightRgbW = await decodedRgb3(lightBuf);
        const wlLight = lockIso3dWaterRgb({ renderRgb: lightRgbW, waterMask: stage1.masks.waterMask, maskWidth: stage1.width, maskHeight: stage1.height, style });
        if (wlLight.applied) lightBuf = await sharp(wlLight.data, { raw: { width: wlLight.width, height: wlLight.height, channels: 3 } }).png().toBuffer();
      }
      if (!detEligible && VECTOR_OVERLAY) {
        const lightRgb = await decodedRgb3(lightBuf);
        const ovLight = compositeIso3dVectorOverlayRgb({ renderRgb: lightRgb, qaMask: stage1.qaMaskRgb, opacity: OVERLAY_OPACITY });
        if (ovLight.applied) lightBuf = await sharp(ovLight.data, { raw: { width: ovLight.width, height: ovLight.height, channels: 3 } }).png().toBuffer();
      }
      const lightDir = path.join(OUT, "renders-light", style, "z" + tile.z);
      fs.mkdirSync(lightDir, { recursive: true });
      lightPath = path.join(lightDir, `${tile.x}_${tile.y}.png`);
      await sharp(lightBuf).png().toFile(lightPath);
      const lightPairDir = path.join(OUT, "pairs-light", style, "z" + tile.z);
      fs.mkdirSync(lightPairDir, { recursive: true });
      lightPairPath = path.join(lightPairDir, `${tile.x}_${tile.y}.png`);
      const lightPair = await composeIso3dPairBuf({
        satBuf: si.srcBuf, renderBuf: lightBuf, tileLabel: tile.label, style, rightLabel: ISO3D_PAIR_LIGHT_RIGHT_LABEL,
      });
      fs.writeFileSync(lightPairPath, lightPair.buf);
      lightNormalize = ln.stats;
    }
    let contourOverlay = null;
    let contourOverlayPath = null;
    if (stage1) {
      const ovDir = path.join(OUT, "overlays", style, "z" + tile.z);
      fs.mkdirSync(ovDir, { recursive: true });
      contourOverlayPath = path.join(ovDir, `${tile.x}_${tile.y}.png`);
      const overlayRgb = await decodedRgb3(finalBuf);
      const co = composeIso3dContourOverlayRgb({ renderRgb: overlayRgb, qaMask: stage1.qaMaskRgb, opacity: CONTOUR_OVERLAY_OPACITY });
      await sharp(co.data, { raw: { width: co.width, height: co.height, channels: 3 } }).png().toFile(contourOverlayPath);
      contourOverlay = { ...co.stats, path: contourOverlayPath };
    }
    const rec = {
      ...makeBaseRec(),
      ok: true,
      renderMode: attempt.deterministic ? "deterministic" : "flux",
      ...(attempt.deterministic ? { deterministic: attempt.deterministic } : {}),
      ...(attempt.fluxMeta ? { flux: attempt.fluxMeta } : {}),
      ...(attempt.vectorOverlay ? { vectorOverlay: attempt.vectorOverlay } : {}),
      ...(attempt.denseStructureLock ? { denseStructureLock: attempt.denseStructureLock } : {}),
      ...(attempt.waterfrontLock ? { waterfrontLock: attempt.waterfrontLock } : {}),
      ...(attempt.proxyQa ? { proxyQa: attempt.proxyQa } : {}),
      ...(attempt.contourComposite ? { contourComposite: attempt.contourComposite } : {}),
      ...(evalRes.pureQa ? { pureQa: evalRes.pureQa } : {}),
      ...(attempt.maskIsolation ? { maskIsolation: attempt.maskIsolation } : {}),
      ...(attempt.componentComposite ? { componentComposite: attempt.componentComposite } : {}),
      ...(attempt.waterLock ? { waterLock: attempt.waterLock } : {}),
      ...(contourOverlay ? { contourOverlay, contourOverlayPath } : {}),
      ...(fanoutQa ? { fanoutQa } : {}),
      ...(fanoutRetry ? { fanoutRetry } : {}),
      outPath,
      outDims: `${meta.width}x${meta.height}`,
      cellId: tile.label + "|" + style,
      pairPath,
      waterComposite: attempt.waterComposite,
      photoGrade: attempt.photoGrade,
      ...(DETAIL_REFINE ? { detailRefine: attempt.detailRefine } : {}),
      gate,
      ...(LIGHT_NORMALIZE ? { lightNormalize, lightPath, lightPairPath } : {}),
      ms: Date.now() - t0,
    };
    pushTaskResult(taskIndex, rec);
    const fanoutFailStr = fanoutQa && !fanoutQa.ok ? formatIso3dFanoutQaFailures(fanoutQa) : "";
    const qaTag = fanoutQa ? ` fanout=${fanoutQa.ok ? "PASS" : "FAIL"}${fanoutFailStr ? " fails=" + fanoutFailStr : ""} geo=${fanoutQa.geometry.recall ?? "n/a"} style=${fanoutQa.styleMatch.histDistance ?? "n/a"} unrendered=${fanoutQa.unrendered ? (fanoutQa.unrendered.ok ? "PASS" : "FAIL") : "n/a"} box=${fanoutQa.isolation && fanoutQa.isolation.max_box_area_ratio != null ? fanoutQa.isolation.max_box_area_ratio : "n/a"} border=${fanoutQa.isolation && fanoutQa.isolation.border_edge_energy != null ? fanoutQa.isolation.border_edge_energy : "n/a"} edgeIou=${fanoutQa.alignment && fanoutQa.alignment.edge_iou_min != null ? fanoutQa.alignment.edge_iou_min : "n/a"} cornerIou=${fanoutQa.alignment && fanoutQa.alignment.corner_iou_min != null ? fanoutQa.alignment.corner_iou_min : "n/a"} roadCross=${fanoutQa.alignment && fanoutQa.alignment.road_crossings != null ? fanoutQa.alignment.road_crossings : "n/a"} merge=${fanoutQa.hallucination && fanoutQa.hallucination.merged_components != null ? fanoutQa.hallucination.merged_components : "n/a"} roadHalluc=${fanoutQa.hallucination && fanoutQa.hallucination.hallucinated_road_frac != null ? fanoutQa.hallucination.hallucinated_road_frac : "n/a"} waterHalluc=${fanoutQa.hallucination && fanoutQa.hallucination.hallucinated_water_frac != null ? fanoutQa.hallucination.hallucinated_water_frac : "n/a"} hero=${fanoutQa.hallucination && fanoutQa.hallucination.hero_buildings != null ? fanoutQa.hallucination.hero_buildings : "n/a"}` : "";
    console.log(
      `[${report.results.filter((r) => r.ok).length}] ${tile.label} ${style} class=${si.cls} tier=${tierName || "-"} route=${plan.route} gate=${gate.ok ? "PASS" : "FAIL"}${evalRes.pureQa ? " pure=" + (evalRes.pureQa.ok ? "PASS" : "FAIL(" + evalRes.pureQa.failures.join(",") + ")") : ""}${qaTag} ${gate.failures.join(";")}`
    );
  } catch (e) {
    pushTaskResult(taskIndex, { ...makeBaseRec(), ok: false, error: String(e.message).slice(0, 300), ...(e && e.failureCodes ? { failureCodes: e.failureCodes } : {}), ...(e && e.proxyQa ? { proxyQa: e.proxyQa } : {}), ms: Date.now() - t0 });
    console.log(`FAIL ${tile.label} ${style}: ${String(e.message).slice(0, 160)}`);
  }
}});
// Stage 4 aggregation: per-cell fan-out QA summary + inter-style divergence
// gate (FAIL_STYLE_COLLAPSE when two style columns are too close in LAB).
if (!DRY_RUN && report.results.some((r) => r.ok && r.fanoutQa)) {
  try {
    const groups = new Map();
    for (const rec of report.results) {
      if (!rec || rec.dryRun || !rec.ok || !rec.outPath || !rec.style || !fs.existsSync(rec.outPath)) continue;
      const key = rec.tile || `z${rec.z}/${rec.x}_${rec.y}`;
      let g = groups.get(key);
      if (!g) { g = { tile: key, renders: new Map() }; groups.set(key, g); }
      g.renders.set(rec.style, rec);
    }
    const divergenceTiles = [];
    for (const g of groups.values()) {
      const renders = [];
      for (const rec of g.renders.values()) {
        const rgb = await loadIso3dRgb(fs.readFileSync(rec.outPath), 256);
        renders.push({ style: rec.style, renderRgb: rgb });
      }
      const dv = evaluateIso3dStyleDivergence({ renders, threshold: ISO3D_FANOUT_QA_LIMITS.minStyleDivergence });
      divergenceTiles.push({ tile: g.tile, ...dv });
      if (!dv.ok) {
        for (const rec of g.renders.values()) {
          if (!rec.fanoutQa) rec.fanoutQa = { ok: false, failures: [] };
          rec.fanoutQa.styleCollapse = true;
          rec.fanoutQa.failures = [...new Set([...(rec.fanoutQa.failures || []), "FAIL_STYLE_COLLAPSE"])];
          rec.fanoutQa.styleDivergence = { minDistance: dv.minDistance, minPair: dv.minPair, threshold: dv.threshold };
          rec.fanoutQa.ok = false;
        }
      }
    }
    const qaCells = report.results.filter((r) => r.ok && r.fanoutQa);
    const geometryOk = qaCells.filter((r) => r.fanoutQa.geometry && r.fanoutQa.geometry.ok).length;
    const styleOk = qaCells.filter((r) => r.fanoutQa.styleMatch && r.fanoutQa.styleMatch.ok).length;
    const seamOk = qaCells.filter((r) => r.fanoutQa.seam && r.fanoutQa.seam.ok).length;
    const unrenderedOk = qaCells.filter((r) => r.fanoutQa.unrendered && r.fanoutQa.unrendered.ok).length;
    const isolationOk = qaCells.filter((r) => r.fanoutQa.isolation && r.fanoutQa.isolation.ok).length;
    const alignmentOk = qaCells.filter((r) => r.fanoutQa.alignment && r.fanoutQa.alignment.ok).length;
    const hallucinationOk = qaCells.filter((r) => r.fanoutQa.hallucination && r.fanoutQa.hallucination.ok).length;
    const cellOk = qaCells.filter((r) => r.fanoutQa.ok).length;
    const collapseTiles = divergenceTiles.filter((t) => !t.ok);
    const minDistance = divergenceTiles.length ? Math.min(...divergenceTiles.map((t) => (t.minDistance == null ? 1 : t.minDistance))) : null;
    const geomMin = qaCells.length ? Math.min(...qaCells.map((r) => (r.fanoutQa.geometry && typeof r.fanoutQa.geometry.recall === "number" ? r.fanoutQa.geometry.recall : 1))) : null;
    const histMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.styleMatch && typeof r.fanoutQa.styleMatch.histDistance === "number" ? r.fanoutQa.styleMatch.histDistance : 0))) : null;
    const boxRatioMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.isolation && typeof r.fanoutQa.isolation.max_box_area_ratio === "number" ? r.fanoutQa.isolation.max_box_area_ratio : 0))) : null;
    const borderEnergyMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.isolation && typeof r.fanoutQa.isolation.border_edge_energy === "number" ? r.fanoutQa.isolation.border_edge_energy : 0))) : null;
    const edgeIouVals = qaCells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.edge_iou_min === "number" ? r.fanoutQa.alignment.edge_iou_min : null)).filter((v) => v != null);
    const cornerIouVals = qaCells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.corner_iou_min === "number" ? r.fanoutQa.alignment.corner_iou_min : null)).filter((v) => v != null);
    const roadCrossMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.road_crossings === "number" ? r.fanoutQa.alignment.road_crossings : 0))) : null;
    const mergedMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.merged_components === "number" ? r.fanoutQa.hallucination.merged_components : 0))) : null;
    const hallucRoadVals = qaCells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hallucinated_road_frac === "number" ? r.fanoutQa.hallucination.hallucinated_road_frac : null)).filter((v) => v != null);
    const hallucWaterVals = qaCells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hallucinated_water_frac === "number" ? r.fanoutQa.hallucination.hallucinated_water_frac : null)).filter((v) => v != null);
    const hallucRoadMax = hallucRoadVals.length ? Math.max(...hallucRoadVals) : null;
    const hallucWaterMax = hallucWaterVals.length ? Math.max(...hallucWaterVals) : null;
    const heroMax = qaCells.length ? Math.max(...qaCells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hero_buildings === "number" ? r.fanoutQa.hallucination.hero_buildings : 0))) : null;
    const heroRatioVals = qaCells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hero_max_area_ratio === "number" ? r.fanoutQa.hallucination.hero_max_area_ratio : null)).filter((v) => v != null);
    const heroRatioMax = heroRatioVals.length ? Math.max(...heroRatioVals) : null;
    const edgeIouMin = edgeIouVals.length ? Math.min(...edgeIouVals) : null;
    const cornerIouMin = cornerIouVals.length ? Math.min(...cornerIouVals) : null;
    const styleColumns = {};
    for (const st of STYLES) {
      const cells = qaCells.filter((r) => r.style === st);
      if (!cells.length) continue;
      const boxVals = cells.map((r) => (r.fanoutQa.isolation && typeof r.fanoutQa.isolation.max_box_area_ratio === "number" ? r.fanoutQa.isolation.max_box_area_ratio : null)).filter((v) => v != null);
      const borderVals = cells.map((r) => (r.fanoutQa.isolation && typeof r.fanoutQa.isolation.border_edge_energy === "number" ? r.fanoutQa.isolation.border_edge_energy : null)).filter((v) => v != null);
      const edgeVals = cells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.edge_iou_min === "number" ? r.fanoutQa.alignment.edge_iou_min : null)).filter((v) => v != null);
      const cornerVals = cells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.corner_iou_min === "number" ? r.fanoutQa.alignment.corner_iou_min : null)).filter((v) => v != null);
      const roadVals = cells.map((r) => (r.fanoutQa.alignment && typeof r.fanoutQa.alignment.road_crossings === "number" ? r.fanoutQa.alignment.road_crossings : null)).filter((v) => v != null);
      const mergeVals = cells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.merged_components === "number" ? r.fanoutQa.hallucination.merged_components : null)).filter((v) => v != null);
      const hRoadVals = cells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hallucinated_road_frac === "number" ? r.fanoutQa.hallucination.hallucinated_road_frac : null)).filter((v) => v != null);
      const hWaterVals = cells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hallucinated_water_frac === "number" ? r.fanoutQa.hallucination.hallucinated_water_frac : null)).filter((v) => v != null);
      const heroVals = cells.map((r) => (r.fanoutQa.hallucination && typeof r.fanoutQa.hallucination.hero_buildings === "number" ? r.fanoutQa.hallucination.hero_buildings : null)).filter((v) => v != null);
      styleColumns[st] = {
        cells: cells.length,
        isolationOk: cells.filter((r) => r.fanoutQa.isolation && r.fanoutQa.isolation.ok).length,
        alignmentOk: cells.filter((r) => r.fanoutQa.alignment && r.fanoutQa.alignment.ok).length,
        hallucinationOk: cells.filter((r) => r.fanoutQa.hallucination && r.fanoutQa.hallucination.ok).length,
        max_box_area_ratio: boxVals.length ? Math.max(...boxVals) : null,
        border_edge_energy: borderVals.length ? Math.max(...borderVals) : null,
        edge_iou_min: edgeVals.length ? Math.min(...edgeVals) : null,
        corner_iou_min: cornerVals.length ? Math.min(...cornerVals) : null,
        road_crossings_max: roadVals.length ? Math.max(...roadVals) : null,
        merged_components_max: mergeVals.length ? Math.max(...mergeVals) : null,
        hallucinated_road_frac_max: hRoadVals.length ? Math.max(...hRoadVals) : null,
        hallucinated_water_frac_max: hWaterVals.length ? Math.max(...hWaterVals) : null,
        hero_buildings_max: heroVals.length ? Math.max(...heroVals) : null,
      };
    }
    report.fanout = report.fanout || {};
    report.fanout.qa = {
      checkedAt: new Date().toISOString(),
      limits: ISO3D_FANOUT_QA_LIMITS,
      unrenderedLimits: ISO3D_UNRENDERED_LIMITS,
      isolationLimits: ISO3D_ISOLATION_LIMITS,
      alignmentLimits: ISO3D_ALIGNMENT_LIMITS,
      hallucinationLimits: ISO3D_HALLUCINATION_LIMITS,
      cells: qaCells.length,
      geometryOk,
      styleOk,
      seamOk,
      unrenderedOk,
      isolationOk,
      alignmentOk,
      hallucinationOk,
      cellOk,
      geometryMinRecall: geomMin,
      styleHistMax: histMax,
      max_box_area_ratio_max: boxRatioMax,
      border_edge_energy_max: borderEnergyMax,
      edge_iou_min: edgeIouMin,
      corner_iou_min: cornerIouMin,
      road_crossings_max: roadCrossMax,
      merged_components_max: mergedMax,
      hallucinated_road_frac_max: hallucRoadMax,
      hallucinated_water_frac_max: hallucWaterMax,
      hero_buildings_max: heroMax,
      hero_max_area_ratio_max: heroRatioMax,
      styleColumns,
      styleDivergence: {
        threshold: ISO3D_FANOUT_QA_LIMITS.minStyleDivergence,
        ok: collapseTiles.length === 0,
        minDistance,
        tiles: divergenceTiles,
        failures: collapseTiles.map((t) => `${t.tile}:FAIL_STYLE_COLLAPSE`),
      },
      styleCollapse: collapseTiles.length > 0,
      ok: qaCells.length > 0 && geometryOk === qaCells.length && styleOk === qaCells.length && seamOk === qaCells.length && unrenderedOk === qaCells.length && isolationOk === qaCells.length && alignmentOk === qaCells.length && hallucinationOk === qaCells.length && cellOk === qaCells.length && collapseTiles.length === 0,
    };
    saveReport();
    console.log(`iso3d-fanout: cells=${qaCells.length} geometryOk=${geometryOk} styleOk=${styleOk} seamOk=${seamOk} unrenderedOk=${unrenderedOk} isolationOk=${isolationOk} alignmentOk=${alignmentOk} hallucinationOk=${hallucinationOk} cellOk=${cellOk} styleCollapseTiles=${collapseTiles.length} minDivergence=${minDistance} maxBoxRatio=${boxRatioMax} maxBorderEnergy=${borderEnergyMax} minEdgeIou=${edgeIouMin} minCornerIou=${cornerIouMin} maxRoadCrossings=${roadCrossMax} mergeMax=${mergedMax} roadHallucMax=${hallucRoadMax} waterHallucMax=${hallucWaterMax} heroMax=${heroMax} heroRatioMax=${heroRatioMax}`);
    for (const r of qaCells) if (!r.fanoutQa.ok) console.log(`  fanout QA FAIL ${r.cellId}: ${(r.fanoutQa.failures || []).join(";")}`);
  } catch (e) {
    console.log("iso3d-fanout: error " + String(e.message).slice(0, 160));
  }
}
saveReport();
// Cross-style consistency gate: group the finished renders per tile and check
// that the five styles agree on built structure, canopy and (on water tiles)
// water geometry. Stored separately from each per-cell gate verdict.
if (!DRY_RUN && report.results.some((r) => r.ok && r.outPath)) {
  try {
    const groups = new Map();
    for (const rec of report.results) {
      if (!rec || rec.dryRun || !rec.ok || !rec.outPath || !rec.style || !fs.existsSync(rec.outPath)) continue;
      const key = rec.tile || `z${rec.z}/${rec.x}_${rec.y}`;
      let g = groups.get(key);
      if (!g) { g = { tile: key, hasWater: false, renders: new Map() }; groups.set(key, g); }
      if (rec.promptClass === "WATER_STYLE" || rec.promptClass === "WATER_ONLY") g.hasWater = true;
      g.renders.set(rec.style, rec);
    }
    const consistencyTiles = [];
    for (const g of groups.values()) {
      const renders = [];
      for (const rec of g.renders.values()) {
        const renderRgb = await loadIso3dRgb(fs.readFileSync(rec.outPath), 256);
        renders.push({ style: rec.style, seed: rec.seed, renderRgb });
      }
      // A retry batch only re-runs the failed styles of a tile, so it checks
      // the styles it rendered; a normal run expects the whole --styles set.
      const expectedStyles = RETRY_FROM ? [...g.renders.keys()] : STYLES;
      consistencyTiles.push(evaluateIso3dConsistency({
        tile: g.tile,
        renders,
        styles: expectedStyles,
        hasWater: g.hasWater,
      }));
    }
    const passed = consistencyTiles.filter((t) => t.ok).length;
    report.consistency = {
      checkedAt: new Date().toISOString(),
      limits: ISO3D_CONSISTENCY_LIMITS,
      ok: consistencyTiles.every((t) => t.ok),
      summary: { tiles: consistencyTiles.length, passed, failed: consistencyTiles.length - passed, expectedStyles: RETRY_FROM ? null : [...STYLES] },
      tiles: consistencyTiles,
    };
    saveReport();
    console.log(`iso3d-consistency: tiles=${consistencyTiles.length} passed=${passed} failed=${consistencyTiles.length - passed}`);
    for (const t of consistencyTiles) {
      if (!t.ok) console.log(`  consistency FAIL ${t.tile}: ${t.failures.join(";")}`);
    }
  } catch (e) {
    console.log("iso3d-consistency: error " + String(e.message).slice(0, 160));
  }
}
// Benchmark gates (all three previous overture20 gates): per-cell gate PASS,
// OKLab light-normalize tolerance and cross-style consistency each >= 90%.
if (!DRY_RUN && report.results.some((r) => r.ok && r.gate)) {
  const benchmarkGates = evaluateIso3dBenchmarkGates({
    results: report.results,
    consistency: report.consistency || null,
  });
  report.benchmarkGates = benchmarkGates;
  saveReport();
  const pctText = (v) => (v === null || v === undefined ? "n/a" : (v * 100).toFixed(1) + "%");
  const g = benchmarkGates;
  console.log(
    "iso3d-gates: perCell=" + g.perCellGate.passed + "/" + g.perCellGate.total + " (" + pctText(g.perCellGate.rate) + ")" +
    " light=" + (g.lightNormalize.applicable ? g.lightNormalize.passed + "/" + g.lightNormalize.total + " (" + pctText(g.lightNormalize.rate) + ")" : "n/a") +
    " consistency=" + (g.consistency.applicable ? g.consistency.passed + "/" + g.consistency.tiles + " (" + pctText(g.consistency.rate) + ")" : "n/a") +
    " overall=" + (g.ok ? "PASS" : "FAIL")
  );
}
report.calls = calls;
report.concurrency = cfConcurrency.stats();
saveReport();
const ccStats = report.concurrency;
console.log(`cf-ai-concurrency: mode=${ccStats.mode} finalLimit=${ccStats.currentLimit} peakLimit=${ccStats.peakLimit} minLimit=${ccStats.minObservedLimit} scaleUps=${ccStats.scaleUps} scaleDowns=${ccStats.scaleDowns} rateLimits=${ccStats.totalRateLimits} avgLatencyMs=${ccStats.ewmaLatencyMs ?? "n/a"}`);
console.log(`iso3d-batch: tasks=${tasks.length} calls=${calls} dryRun=${DRY_RUN} report=${REPORT}`);
