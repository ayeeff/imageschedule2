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
const require = createRequire(import.meta.url);
const sharp = require("sharp");

import { THEMES } from "./lib/themes.mjs";
import {
  ISO3D_STYLES,
  ISO3D_CLASSES,
  routeIso3dClass,
  buildIso3dPrompt,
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
import { iso3dSwatchName, renderIso3dSwatch } from "./lib/iso3d_swatches.mjs";
import { applyIso3dPreGrain } from "./lib/iso3d_pregrain.mjs";
import {
  isDeterministicEligible,
  classifySourceBuiltBlocks,
  renderIso3dDeterministicRgb,
  ISO3D_DETERMINISTIC_DEFAULTS,
} from "./lib/iso3d_deterministic.mjs";
import { transferIso3dStyleRgb } from "./lib/iso3d_style_transfer.mjs";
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
const TILES = (arg("tiles", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const OUT = path.resolve(arg("out", "scratch/iso3d-e2e"));
const STYLES_ARG = (arg("styles", "all") || "all").toLowerCase();
const STYLES = STYLES_ARG === "all"
  ? [...ISO3D_STYLES]
  : STYLES_ARG.split(",").map((s) => s.trim()).filter(Boolean);
const INPUT_SIZE = parseInt(arg("input-size", "1024"), 10);
const OUT_SIZE = parseInt(arg("out-size", "1024"), 10);
const MAX_CALLS = parseInt(arg("max-calls", "25"), 10);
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
const RETRY_FROM = arg("retry-from", "");
const REUSE_BASE = arg("base-renders", "") ? path.resolve(arg("base-renders", "")) : "";
const TWO_STAGE = argv.includes("--two-stage") || !!REUSE_BASE;
const BASE_STYLE = (arg("base-style", "") || (STYLES.includes("isometric") ? "isometric" : STYLES[0])).toLowerCase();
if (TWO_STAGE) {
  if (RETRY_FROM) { console.error("--retry-from cannot be combined with --two-stage/--base-renders"); process.exit(2); }
  if (!ISO3D_STYLES.includes(BASE_STYLE)) { console.error("unknown base style: " + BASE_STYLE); process.exit(2); }
  if (!STYLES.includes(BASE_STYLE)) { console.error("base style must be included in --styles: " + BASE_STYLE); process.exit(2); }
  if (REUSE_BASE && !fs.existsSync(REUSE_BASE)) { console.error("base-renders directory not found: " + REUSE_BASE); process.exit(2); }
}
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_batch.mjs --tiles <z<z>/<x>_<y>.png[::CLASS],...> --out <dir> [--styles all|a,b] [--input-size 1024] [--out-size 1024] [--guidance 1.0] [--seed 42] [--water-composite] [--light-normalize] [--infill-houses [--infill-max 24]] [--infill-trees [--infill-trees-max 48]] [--pre-grain] [--deterministic-sparse [--deterministic-max-built 0.08]] [--dry-run] [--max-calls 25]");
  console.log("       --deterministic-sparse routes LAND/WATER_STYLE tiles with source built < --deterministic-max-built straight to the deterministic 2.5D vector plate (lib/iso3d_deterministic.mjs) with zero FLUX calls; dense, FOREST and WATER_ONLY tiles stay on the model path.");
  console.log("       node scripts/iso3d_batch.mjs --retry-from <report.json> --out <dir> [--seed 43] [--water-composite] [--light-normalize] [--dry-run]");
  console.log("       node scripts/iso3d_batch.mjs --tiles ... --out <dir> --two-stage [--base-style isometric] [--deterministic-sparse --deterministic-max-built 0.30] [--model <cf-model-id>]");
  console.log("       --two-stage: one canonical FLUX call per tile (base style) and the other styles are derived by geometry-locked style transfer (lib/iso3d_style_transfer.mjs); --per-style-diffusion replaces the 0-call derived path with an explicit FLUX call per style; low-coverage tiles bypass FLUX via --deterministic-sparse. --base-renders <dir> reuses saved base renders (0 paid calls) for the style stage.");
  console.log("       --geometry-proxy [--proxy-max-built 0.45] [--proxy-min-side 30]: sparse LAND/WATER_STYLE tiles route through a deterministic geometry-proxy pre-pass (lib/iso3d_proxy.mjs). Source footprints are dilated to --proxy-min-side and rasterized into proxy_rgb.png + aligned building_mask.png (QA/fallback layers only, never sent to FLUX); input_image_0 becomes the cue-mode conditioning plate proxy_input.png (flat low-contrast roof tint + thin ridge/eave lines inside the footprint mask, no pre-baked shaded walls), input_image_1 is the per-style palette/swatch card, and every style runs its own FLUX style-workflow call with roof-plane synthesis wording (pitched gable/hip roofs, ridge, eaves, overhangs, material variation). After diffusion, contour/edge overlap, per-box presence and interior roof-detail QA (local variance + edge-orientation diversity) are measured; flat proxy copies with high silhouette recall are re-routed once through the style workflow with building_mask detached and otherwise flagged FAIL_LOW_DETAIL. Omitted footprint boxes are composited from the style proxy patch with LAB mean/std matching, and unprompted hero structures outside the footprint mask are reported. --proxy-mask-input is accepted as a deprecated no-op.");
  console.log("       --photo pipeline (default on, lib/iso3d_photo.mjs): input_image_0 is enhanced before encoding with material-aware micro-texture, softened dark vector outlines, contact ambient occlusion, a short directional cast shadow, hillshade and road-curb AO; the canonical base render and every derived style get a tone-dependent split-tone grade (cool blue-grey shadows, slightly warm highlights, neutral mid-tones, micro-contrast, soft highlight roll-off, water skipped). --no-photo-plate / --no-photo-grade disable the two stages; --grade-strength 0..1 scales the grade; --detail-refine [--detail-refine-strength 0.5] adds a light final clarity/roll-off pass. On geometry-proxy cue plates the plate enhancement also injects a subtle vegetation hint (muted olive-green ground patches and tree dots along footprint and road margins) for the styles whose priors leave ground bare (default studioghibli,cyberpunk); --proxy-vegetation-all applies the hinted plate to all five styles, --proxy-vegetation-styles a,b selects styles, --no-proxy-vegetation disables it.");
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

const swatchCache = new Map();
// input_image_1 is a generated palette / linework SWATCH CARD, not a scene
// reference: the 50-call iso3d batch showed the model copies a scene ref's
// building density and water coverage (a dense ref_land rebuilt a 12%-built
// tile as a full city; a ref_coast with 46% water painted a bay onto a
// 7%-water tile). The swatch carries palette and ink weight only
// (lib/iso3d_swatches.mjs); its kind comes from the routed prompt class and is
// recorded in every report entry (refName / refKind / refPath).
async function swatchBuf(style, kind, variant = null) {
  const key = style + ":" + kind + ":" + (variant || "");
  if (swatchCache.has(key)) return swatchCache.get(key);
  const name = iso3dSwatchName(style, kind, variant);
  const buf = await renderIso3dSwatch(style, kind, variant);
  const entry = { buf, name, path: "swatch://" + style + "/" + kind + (variant ? "_" + variant : "") };
  swatchCache.set(key, entry);
  return entry;
}

async function callFlux({ prompt, inputBuf, inputName, refBuf, refName, guidance = 1.0, seed = 42 }) {
  let lastErr = "";
  for (let attempt = 1; attempt <= 6; attempt++) {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([inputBuf], { type: "image/jpeg" }), inputName);
    const refMime = /\.png$/i.test(refName) ? "image/png" : "image/jpeg";
    form.append("input_image_1", new Blob([refBuf], { type: refMime }), refName);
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
      await new Promise((r) => setTimeout(r, 2500 * attempt));
      continue;
    }
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const j = await res.json();
        if (!j?.result?.image) throw new Error("No image in CF AI JSON");
        return Buffer.from(j.result.image, "base64");
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    lastErr = `HTTP ${res.status}: ${text.slice(0, 200)}`;
    const retryable = res.status === 429 || res.status === 408 || res.status >= 500 || text.includes("3040") || text.includes("3046");
    if (retryable && attempt < 6) {
      await new Promise((r) => setTimeout(r, 2500 * attempt));
      continue;
    }
    throw new Error(lastErr);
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
  const styleOrder = TWO_STAGE ? [BASE_STYLE, ...STYLES.filter((s) => s !== BASE_STYLE)] : STYLES;
  for (const style of styleOrder) tasks.push({ tile, style });
}
const perStylePaid = PER_STYLE_DIFFUSION || (GEOMETRY_PROXY && !TWO_STAGE);
const paidTaskList = TWO_STAGE && !perStylePaid ? tasks.filter((t) => t.style === BASE_STYLE) : tasks;
if (!DRY_RUN && !REUSE_BASE && !DETERMINISTIC_SPARSE && paidTaskList.length > MAX_CALLS) {
  console.error(`refusing ${paidTaskList.length} paid calls (cap ${MAX_CALLS}); raise --max-calls to proceed`);
  process.exit(2);
}
if (!DRY_RUN && !REUSE_BASE && !DETERMINISTIC_SPARSE && (!ACCOUNT_ID || !API_TOKEN)) {
  console.error("missing Cloudflare credentials (workers_ai in .env)");
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });
const REPORT = path.join(OUT, "report.json");
let report = { startedAt: new Date().toISOString(), model: MODEL, inputSize: INPUT_SIZE, outSize: OUT_SIZE, guidance: GUIDANCE, seed: SEED, deterministic: DETERMINISTIC_SPARSE ? { enabled: true, maxBuilt: DET_MAX_BUILT } : null, twoStage: TWO_STAGE ? { enabled: true, baseStyle: BASE_STYLE, reuseBaseDir: REUSE_BASE || null, perStyleDiffusion: PER_STYLE_DIFFUSION } : null, proxy: GEOMETRY_PROXY ? { enabled: true, maxBuilt: PROXY_MAX_BUILT, minSideOut: PROXY_MIN_SIDE, maskInput: false, maskDetached: true, styleWorkflow: (TWO_STAGE && !PER_STYLE_DIFFUSION) ? "base-flux+derived-style-transfer" : "per-style-flux", fallback: true, plateMode: "cue", detail: { minBoxShare: ISO3D_PROXY_DEFAULTS.detailMinBoxShare, orientMinBins: ISO3D_PROXY_DEFAULTS.detailOrientMinBins, texMinFrac: ISO3D_PROXY_DEFAULTS.detailTexMinFrac, rerouteRecallMin: ISO3D_PROXY_DEFAULTS.detailRerouteRecallMin, maxReroutes: ISO3D_PROXY_DEFAULTS.detailMaxReroutes } } : null, infill: INFILL_HOUSES || INFILL_TREES ? { maxHouses: INFILL_HOUSES ? INFILL_MAX : 0, maxTrees: INFILL_TREES ? INFILL_TREES_MAX : 0 } : null, retryFrom: RETRY_FROM ? path.resolve(RETRY_FROM) : null, photo: { plate: PHOTO_PLATE ? { enabled: true, grain: true, outlineSoften: true, ao: true, shadow: true, hillshade: true, curbAO: true } : { enabled: false }, proxyVegetation: { enabled: PROXY_VEGETATION, styles: PROXY_VEGETATION_STYLES }, grade: PHOTO_GRADE ? { enabled: true, strength: GRADE_STRENGTH } : { enabled: false }, detailRefine: DETAIL_REFINE ? { enabled: true, strength: DETAIL_REFINE_STRENGTH } : { enabled: false } }, results: [] };
if (fs.existsSync(REPORT)) {
  try {
    const prev = JSON.parse(fs.readFileSync(REPORT, "utf8"));
    report = { ...report, ...prev, results: prev.results || [] };
  } catch {}
}
const saveReport = () => {
  report.updatedAt = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
};

// Source measurements are cached per tile, independent of style.
const sourceCache = new Map();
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
  const info = { srcBuf, rgb, a, masks: { ...masks, waterMask }, cls, routedClass, waterTruth, waterVerified, infillEligible, treeInfillEligible, sparseBuilt, sparseAnchor, inputJpeg };
  sourceCache.set(t.srcPath, info);
  return info;
}

// Deterministic bypass eligibility (--deterministic-sparse): near-empty LAND /
// WATER_STYLE tiles skip FLUX entirely and never count against --max-calls.
function detEligibleFor(si) {
  return DETERMINISTIC_SPARSE && isDeterministicEligible({ cls: si.cls, builtFrac: si.a.structureFrac, maxBuilt: DET_MAX_BUILT });
}
if (!DRY_RUN && !REUSE_BASE && DETERMINISTIC_SPARSE) {
  let paidTasks = 0;
  for (const task of paidTaskList) {
    const si = await sourceInfo(task.tile);
    if (!detEligibleFor(si)) paidTasks++;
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
// Geometry-proxy pre-pass (--geometry-proxy): detect footprints, route sparse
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
for (const task of tasks) {
  const { tile, style } = task;
  const si = await sourceInfo(tile);
  const detEligible = detEligibleFor(si);
  const px = GEOMETRY_PROXY && !detEligible
    ? await proxyInfo(si, tile)
    : { active: false, route: { sparse: false, reason: "disabled-or-deterministic" } };
  // Under --two-stage, proxy rows follow the same geometry-locked pipeline as
  // every other row: only the base style runs FLUX (through the proxy cue
  // plate + proxy QA/reroute) and the other four styles are derived from that
  // base render with transferIso3dStyleRgb, so all five styles share one block
  // signature (C1). Without --two-stage (or with --per-style-diffusion) every
  // style still runs its own FLUX style-workflow call.
  const proxyStyleDispatch = px.active ? (!TWO_STAGE || PER_STYLE_DIFFUSION) : (TWO_STAGE && PER_STYLE_DIFFUSION);
  const isDerived = TWO_STAGE && style !== BASE_STYLE && !detEligible && !proxyStyleDispatch;
  let infill, treeInfill, preGrain, photoPlate, finalInputJpeg;
  if (isDerived) {
    // Derived styles inherit the canonical base geometry: no model call, no
    // infill/pre-grain preprocessing (those only shape the canonical prompt).
    infill = { ...blankHouseInfill(si, style), derived: true, inheritedFrom: BASE_STYLE };
    treeInfill = { ...blankTreeInfill(si, style), derived: true, inheritedFrom: BASE_STYLE };
    preGrain = { applied: false, pixels: 0, fracGrained: 0, meanAbsDelta: 0 };
    photoPlate = { applied: false, derived: true };
    finalInputJpeg = si.inputJpeg;
  } else if (px.active) {
    // Geometry-proxy rows condition on the proxy plate, so the heuristic
    // infill stamps / pre-grain texture are skipped; the proxy roofs carry the
    // geometry anchor instead.
    infill = { ...blankHouseInfill(si, style), proxy: true };
    treeInfill = { ...blankTreeInfill(si, style), proxy: true };
    preGrain = { applied: false, pixels: 0, fracGrained: 0, meanAbsDelta: 0, proxy: true };
    const proxyVegOn = PROXY_VEGETATION && PROXY_VEGETATION_STYLES.includes(style);
    photoPlate = (proxyVegOn ? (px.photoPlateVeg || px.photoPlate) : px.photoPlate) || { applied: false };
    finalInputJpeg = proxyVegOn ? (px.proxyInputJpegVeg || px.proxyInputJpeg) : px.proxyInputJpeg;
  } else {
    const inf = await infillInput(si, tile, style);
    infill = inf.infill;
    treeInfill = inf.treeInfill;
    const pg = await preGrainInput(si, inf.inputJpeg, tile);
    preGrain = pg.preGrain;
    if (detEligible) {
      photoPlate = { applied: false, deterministic: true };
      finalInputJpeg = pg.inputJpeg;
    } else {
      const ph = await photoPlateInput(si, tile, style, pg.inputJpeg);
      photoPlate = ph.photoPlate;
      finalInputJpeg = ph.inputJpeg;
    }
  }
  const pct = Math.round(si.waterTruth * 100);
  const promptArgs = {
    style,
    promptClass: si.cls,
    waterFrac: si.waterTruth,
    forestFrac: si.a.forestFrac,
    builtFrac: si.a.structureFrac,
    waterPctLabel: pct > 0 ? pct + "%" : "",
    bridgesLabel: "no",
    spatialAnchor: si.sparseAnchor,
    retryLock: !!RETRY_FROM,
    proxyGeometry: px.active,
    proxyFootprintCount: px.active ? px.polygons.length : 0,
    strict: true,
  };
  const built = buildIso3dPrompt(promptArgs);
  const promptText = built.prompt;
  const refKind = classRefSuffix(si.cls);
  const swatchVariant = si.sparseBuilt ? "sparse" : null;
  // The style pass always conditions input_image_1 on the per-style swatch
  // card (or class style reference); building_mask.png is QA/fallback only.
  const refChoice = {
    refName: iso3dSwatchName(style, refKind, swatchVariant),
    refKind,
    refVariant: swatchVariant,
    refPath: "swatch://" + style + "/" + refKind + (swatchVariant ? "_" + swatchVariant : ""),
  };
  const baseRec = {
    tile: tile.label, z: tile.z, x: tile.x, y: tile.y, srcPath: tile.srcPath, style, guidance: GUIDANCE, seed: SEED,
    promptClass: si.cls, routedClass: si.routedClass, forcedClass: tile.forcedClass,
    refName: refChoice.refName, refKind: refChoice.refKind, refVariant: refChoice.refVariant, refPath: refChoice.refPath,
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
    styleDispatch: proxyStyleDispatch ? "per-style-flux" : (isDerived ? "style-transfer" : "flux"),
    ...(GEOMETRY_PROXY ? {
      proxy: {
        active: px.active,
        route: px.route,
        ...(px.active ? {
          detection: px.detection,
          plan: px.plan,
          verify: px.verify,
          plate: px.plateStats,
          photoPlate: px.photoPlate,
          inputMode: "proxy_input.png(cue-plate)+swatch",
          maskInput: false,
          maskDetached: true,
          styleWorkflow: isDerived ? "style-transfer-from-base" : ((TWO_STAGE && !PER_STYLE_DIFFUSION) ? "base-flux" : "per-style-flux"),
        } : {}),
      },
    } : {}),
    prompt: promptText,
  };
  if (DRY_RUN) {
    console.log(`[dry] ${tile.label} ${style} class=${si.cls}${tile.forcedClass ? '(forced)' : ''} ref=${refChoice.refName} built=${built.hasBuilt} waterTruth=${si.waterTruth.toFixed(3)} forest=${si.a.forestFrac.toFixed(3)} struct=${si.a.structureFrac.toFixed(3)} infill=${infill.applied ? infill.houses + "houses" : "off"} trees=${treeInfill.applied ? treeInfill.trees + "trees" : "off"} sparse=${si.sparseBuilt ? 1 : 0} grain=${preGrain.applied ? preGrain.pixels : 0} photo=${photoPlate && photoPlate.applied ? 1 : 0} det=${detEligible ? 1 : 0} retryLock=${RETRY_FROM ? 1 : 0} derived=${isDerived ? 1 : 0} proxy=${px.active ? 1 : 0} styleDispatch=${baseRec.styleDispatch}${px.active ? " mask=detached" : ""}`);
    report.results.push({ ...baseRec, dryRun: true, ...(isDerived ? { derivedFrom: BASE_STYLE } : {}) });
    continue;
  }
  const t0 = Date.now();
  try {
    let outBuf = null;
    let deterministic = null;
    let styleTransfer = null;
    let derivedFrom = null;
    let baseReused = false;
    let gateBuiltMask = si.masks.builtMask;
    let gateSourceBuiltFrac = si.a.structureFrac;
    let photoGrade = { applied: false };
    let detailRefine = { applied: false };
    let transferWaterComposite = null;
    if (detEligible) {
      // Near-empty tile: bypass diffusion and render the deterministic 2.5D plate.
      // Dark olive/green clumps that the flat cover mask calls structure are
      // tree cover, not buildings: move them out of the gate's built truth.
      const split = classifySourceBuiltBlocks({ rgb: si.rgb, builtMask: si.masks.builtMask, grid: GRID });
      gateBuiltMask = split.builtMask;
      gateSourceBuiltFrac = split.builtBlocks / (GRID * GRID);
      const det = renderIso3dDeterministicRgb({
        rgb: si.rgb,
        style,
        builtMask: split.builtMask,
        treeMask: split.treeMask,
        waterMask: si.masks.waterMask,
        grid: GRID,
        size: OUT_SIZE,
      });
      outBuf = await sharp(det.data, { raw: { width: det.width, height: det.height, channels: 3 } }).png().toBuffer();
      deterministic = det.stats;
    } else if (isDerived) {
      // Two-stage style run: recolour the canonical base render into this
      // style with its block geometry signature locked (0 paid calls).
      const entry = await baseRgbEntry(tile);
      const trOpts = {
        baseRgb: entry.rgb,
        baseStyle: BASE_STYLE,
        targetStyle: style,
        grid: GRID,
        applyGrade: PHOTO_GRADE,
        gradeStrength: GRADE_STRENGTH,
      };
      if (WATER_COMPOSITE) {
        // Composite water BEFORE the transfer signature repair so the finished
        // derived render keeps the base's exact block signature (C1) even when
        // the water pass repaints thin ponds or flattens invented water.
        trOpts.postProcess = (rgb) => {
          const comp = compositeIso3dWaterRgb({
            renderRgb: rgb,
            sourceRgb: si.rgb,
            style,
            grid: GRID,
            thinWater: si.waterVerified,
          });
          transferWaterComposite = { applied: comp.applied, ...comp.stats };
          return comp.rgb;
        };
      }
      const tr = transferIso3dStyleRgb(trOpts);
      photoGrade = tr.stats.photoGrade || { applied: false };
      outBuf = await sharp(
        Buffer.from(tr.data.buffer, tr.data.byteOffset, tr.data.byteLength),
        { raw: { width: tr.width, height: tr.height, channels: 3 } }
      ).png().toBuffer();
      styleTransfer = tr.stats;
      derivedFrom = BASE_STYLE;
    } else if (TWO_STAGE && style === BASE_STYLE && REUSE_BASE) {
      // Style-stage replay: reuse a saved canonical base render (0 paid calls).
      const entry = await baseRgbEntry(tile);
      outBuf = entry.rawBuf;
      baseReused = true;
    } else {
      const ref = await swatchBuf(style, refKind, swatchVariant);
      if (px.active) saveProxyArtifacts(px, tile);
      console.log(
        `style-workflow: ${tile.label} style=${style} input=${px.active ? "proxy_input.png" : "source"} ref=${ref.name} mode=flux${px.active ? " mask=detached" : ""}`
      );
      outBuf = await callFlux({
        prompt: promptText,
        inputBuf: finalInputJpeg,
        inputName: tile.label.replace(/\//g, "-") + (px.active ? "-proxy.jpg" : "-iso3d.jpg"),
        refBuf: ref.buf,
        refName: ref.name,
        guidance: GUIDANCE,
        seed: SEED,
      });
      calls++;
    }
    // Geometry-proxy QA + low-detail routing: building_mask.png is read only
    // here (QA/fallback). A high-recall flat proxy copy is re-routed once
    // through the style workflow with the mask detached; if it still lacks
    // interior detail it is reported as FAIL_LOW_DETAIL instead of PASS.
    let proxyQa = null;
    if (px.active && !isDerived) {
      saveProxyArtifacts(px, tile);
      let qa = await proxyQaFor(outBuf, px, style, { attempts: 0 });
      outBuf = qa.outBuf;
      const initialStatus = qa.proxyQa.status;
      let rerouted = false;
      let rerouteAttempts = 0;
      let rerouteError = null;
      if (qa.route.status === "REROUTE_STYLE_WORKFLOW") {
        if (calls < MAX_CALLS) {
          rerouted = true;
          rerouteAttempts = 1;
          const retryBuilt = buildIso3dPrompt({ ...promptArgs, proxyGeometry: true, proxyDetailRetry: true });
          const retryRef = await swatchBuf(style, refKind, swatchVariant);
          console.log(
            `style-workflow: ${tile.label} style=${style} input=proxy_input.png ref=${retryRef.name} mode=flux retry=low-detail mask=detached`
          );
          try {
            const retryBuf = await callFlux({
              prompt: retryBuilt.prompt,
              inputBuf: finalInputJpeg,
              inputName: tile.label.replace(/\//g, "-") + "-proxy-retry.jpg",
              refBuf: retryRef.buf,
              refName: retryRef.name,
              guidance: GUIDANCE,
              seed: SEED,
            });
            calls++;
            qa = await proxyQaFor(retryBuf, px, style, { attempts: 1 });
            outBuf = qa.outBuf;
          } catch (e) {
            rerouteError = String(e.message).slice(0, 200);
            qa.proxyQa.status = "FAIL_LOW_DETAIL";
            qa.proxyQa.detailStatus = "FAIL_LOW_DETAIL";
            qa.proxyQa.detail.status = "FAIL_LOW_DETAIL";
            qa.proxyQa.routing = { ...qa.proxyQa.routing, status: "FAIL_LOW_DETAIL", reroute: false, reason: "reroute-error:" + rerouteError };
          }
        } else {
          qa.proxyQa.status = "FAIL_LOW_DETAIL";
          qa.proxyQa.detailStatus = "FAIL_LOW_DETAIL";
          qa.proxyQa.detail.status = "FAIL_LOW_DETAIL";
          qa.proxyQa.routing = { ...qa.proxyQa.routing, status: "FAIL_LOW_DETAIL", reroute: false, reason: "max-calls" };
        }
      }
      proxyQa = qa.proxyQa;
      proxyQa.initialStatus = initialStatus;
      proxyQa.rerouted = rerouted;
      proxyQa.rerouteAttempts = rerouteAttempts;
      if (rerouteError) proxyQa.rerouteError = rerouteError;
      proxyQa.status = qa.proxyQa.status === "PASS" ? "PASS" : "FAIL_LOW_DETAIL";
      proxyQa.detailStatus = proxyQa.status;
      proxyQa.detail.status = proxyQa.status;
    }
    // Post-pass photo grade on the canonical base render (derived styles are
    // graded inside transferIso3dStyleRgb above; the cached base stays raw so
    // derived styles are graded once in their own style). Tone-dependent
    // split-tone + micro-contrast + soft highlight roll-off; water skipped.
    if (PHOTO_GRADE && !detEligible && !baseReused && !isDerived) {
      const rawRgb = await decodedRgb3(outBuf);
      const gr = gradeIso3dPhotoRgb({ rgb: rawRgb, style, strength: GRADE_STRENGTH });
      if (gr.applied) {
        outBuf = await sharp(gr.data, { raw: { width: gr.width, height: gr.height, channels: 3 } }).png().toBuffer();
      }
      photoGrade = gr.stats;
    }
    // Optional light final detail refinement (--detail-refine): coarse local
    // clarity + soft roll-off on the graded render, water skipped.
    if (DETAIL_REFINE && !detEligible && !baseReused) {
      const preRefine = await decodedRgb3(outBuf);
      const rf = refineIso3dDetailRgb({ rgb: preRefine, style, strength: DETAIL_REFINE_STRENGTH });
      if (rf.applied) {
        outBuf = await sharp(rf.data, { raw: { width: rf.width, height: rf.height, channels: 3 } }).png().toBuffer();
      }
      detailRefine = rf.stats;
    }
    let finalBuf = outBuf;
    let waterComposite = null;
    if (WATER_COMPOSITE && !isDerived) {
      // Deterministic water pass: paint the verified source water footprint in
      // the style tone and flatten invented off-footprint water to local ground
      // (lib/iso3d_water_composite.mjs). Buildings are untouched.
      const comp = await compositeIso3dWater({ renderBuf: outBuf, sourceBuf: si.srcBuf, style, grid: GRID, thinWater: si.waterVerified });
      if (comp.applied) finalBuf = comp.buf;
      waterComposite = { applied: comp.applied, ...comp.stats };
    } else if (WATER_COMPOSITE && isDerived) {
      // Derived rows were water-composited inside transferIso3dStyleRgb before
      // the signature repair loop; do not composite them a second time.
      waterComposite = transferWaterComposite || { applied: false };
    }
    if (TWO_STAGE && style === BASE_STYLE && !detEligible && !baseReused && !baseRenderCache.has(tile.srcPath)) {
      // Cache the canonical base render AFTER the photo grade (and proxy
      // fallback) AND its water composite, so every derived style inherits the
      // exact block signature the saved base render carries (C1).
      baseRenderCache.set(tile.srcPath, { rawBuf: finalBuf, rgb: await decodedRgb3(finalBuf) });
    }
    const meta = await sharp(finalBuf).metadata();
    const outDir = path.join(OUT, "renders", style, "z" + tile.z);
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, `${tile.x}_${tile.y}.png`);
    await sharp(finalBuf).png().toFile(outPath);
    // CRITICAL: every paid render ships with the ORIGINAL input satellite
    // tile beside it (lib/iso3d_pairs.mjs) so the delivered output can always
    // be reviewed against the ground truth it was conditioned on.
    const pairDir = path.join(OUT, "pairs", style, "z" + tile.z);
    fs.mkdirSync(pairDir, { recursive: true });
    const pairPath = path.join(pairDir, `${tile.x}_${tile.y}.png`);
    const pair = await composeIso3dPairBuf({
      satBuf: si.srcBuf, renderBuf: finalBuf, tileLabel: tile.label, style, rightLabel: ISO3D_PAIR_RIGHT_LABEL,
    });
    fs.writeFileSync(pairPath, pair.buf);

    const renderRgb = await loadIso3dRgb(finalBuf, 256);
    const gate = evaluateIso3dGate({
      renderRgb,
      sourceRgb: si.rgb,
      sourceWaterFrac: si.waterTruth,
      sourceWaterVerified: si.waterVerified,
      sourceBuiltFrac: gateSourceBuiltFrac,
      waterMask: si.masks.waterMask,
      builtMask: gateBuiltMask,
      forestFrac: si.a.forestFrac,
      style,
      grid: GRID,
    });
    // Optional global luminance leveling (lib/iso3d_lightnorm.mjs): a
    // deterministic exposure pass applied AFTER the gate verdict, so the gate
    // keeps judging the model output exactly as before while the delivered tile
    // is pinned to the style median OKLab L. Normalize the RAW model render
    // first, then re-apply the water composite, so water keeps its canonical
    // style tone regardless of the exposure gain. The leveled tile is written
    // as a sibling under <out>/renders-light/ and never replaces the gated
    // render under <out>/renders/.
    let lightNormalize = null;
    let lightPath = null;
    let lightPairPath = null;
    if (LIGHT_NORMALIZE) {
      const ln = await normalizeIso3dLight({ renderBuf: outBuf, style });
      let lightBuf = ln.buf;
      if (WATER_COMPOSITE) {
        const compLight = await compositeIso3dWater({ renderBuf: ln.buf, sourceBuf: si.srcBuf, style, grid: GRID, thinWater: si.waterVerified });
        if (compLight.applied) lightBuf = compLight.buf;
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
    let proxyQaForRec = proxyQa;
    if (px.active && isDerived) {
      // Derived proxy styles inherit the base render's proxy QA verdict.
      const baseProxyRec = report.results.find((r) => r.tile === tile.label && r.style === BASE_STYLE && r.ok && r.proxyQa);
      proxyQaForRec = { ...(baseProxyRec ? baseProxyRec.proxyQa : {}), inheritedFrom: BASE_STYLE };
    }
    const rec = {
      ...baseRec,
      ok: true,
      renderMode: deterministic ? "deterministic" : styleTransfer ? "style-transfer" : baseReused ? "base-reuse" : "flux",
      ...(deterministic ? { deterministic } : {}),
      ...(styleTransfer ? { derivedFrom, styleTransfer } : {}),
      outPath,
      outDims: `${meta.width}x${meta.height}`,
      cellId: tile.label + "|" + style,
      pairPath,
      waterComposite,
      photoGrade,
      ...(DETAIL_REFINE ? { detailRefine } : {}),
      ...(px.active ? { proxyQa: proxyQaForRec, ...(px.artifacts ? { proxyArtifacts: px.artifacts } : {}) } : {}),
      gate,
      ...(LIGHT_NORMALIZE ? { lightNormalize, lightPath, lightPairPath } : {}),
      ms: Date.now() - t0,
    };
    report.results.push(rec);
    saveReport();
    const proxyTag = proxyQa ? ` proxy=${proxyQa.status}${proxyQa.rerouted ? "+rerouted" : ""}` : "";
    console.log(
      `[${report.results.filter((r) => r.ok).length}] ${tile.label} ${style} class=${si.cls} gate=${gate.ok ? "PASS" : "FAIL"}${proxyTag} ${gate.failures.join(";")}`
    );
  } catch (e) {
    report.results.push({ ...baseRec, ok: false, error: String(e.message).slice(0, 300), ms: Date.now() - t0 });
    saveReport();
    console.log(`FAIL ${tile.label} ${style}: ${String(e.message).slice(0, 160)}`);
  }
}
if (!DRY_RUN && GEOMETRY_PROXY && report.proxy) {
  const qaCells = report.results.filter((r) => r.ok && r.proxyQa);
  const detailOk = qaCells.filter((r) => r.proxyQa.detail && r.proxyQa.detail.ok).length;
  const passCount = qaCells.filter((r) => r.proxyQa.status === "PASS").length;
  const failLowDetail = qaCells.filter((r) => r.proxyQa.status === "FAIL_LOW_DETAIL").length;
  const rerouted = qaCells.filter((r) => r.proxyQa.rerouted).length;
  const recallMin = qaCells.length ? Math.min(...qaCells.map((r) => (r.proxyQa.after ? r.proxyQa.after.footprintRecall : r.proxyQa.presence.footprintRecall))) : null;
  const edgeMin = qaCells.length ? Math.min(...qaCells.map((r) => {
    const e = r.proxyQa.after && r.proxyQa.after.edgeOverlap ? r.proxyQa.after.edgeOverlap : r.proxyQa.edgeOverlap;
    return e && typeof e.recall === "number" ? e.recall : null;
  }).filter((v) => v !== null)) : null;
  report.proxy.qa = {
    checkedAt: new Date().toISOString(),
    cells: qaCells.length,
    recallMin,
    edgeMin,
    detailOk,
    pass: passCount,
    failLowDetail,
    rerouted,
    statuses: qaCells.map((r) => ({ cellId: r.cellId, style: r.style, status: r.proxyQa.status, initialStatus: r.proxyQa.initialStatus || null, rerouted: !!r.proxyQa.rerouted, detailFraction: r.proxyQa.detail ? r.proxyQa.detail.detailFraction : null })),
    detailAllOk: qaCells.length > 0 && passCount === qaCells.length && failLowDetail === 0,
    ok: qaCells.length > 0 && passCount === qaCells.length && failLowDetail === 0,
  };
  saveReport();
  console.log(`iso3d-proxy: cells=${qaCells.length} recallMin=${recallMin} edgeMin=${edgeMin} detailOk=${detailOk}/${qaCells.length} pass=${passCount} FAIL_LOW_DETAIL=${failLowDetail} rerouted=${rerouted}`);
  for (const r of qaCells) if (r.proxyQa.status !== "PASS") console.log(`  proxy detail FAIL_LOW_DETAIL ${r.cellId}: frac=${r.proxyQa.detail ? r.proxyQa.detail.detailFraction : "n/a"} bins=${r.proxyQa.detail ? r.proxyQa.detail.meanEdgeBins : "n/a"} initial=${r.proxyQa.initialStatus || "n/a"} rerouted=${r.proxyQa.rerouted ? 1 : 0}`);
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
saveReport();
console.log(`iso3d-batch: tasks=${tasks.length} calls=${calls} dryRun=${DRY_RUN} report=${REPORT}`);
