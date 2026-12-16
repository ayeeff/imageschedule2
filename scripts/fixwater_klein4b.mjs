import fs from "fs";
import path from "path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { buildZ14WaterMask } from "./lib/water_mask.mjs";
import {
  COVER_GRID,
  STRUCT_GRID,
  STRUCT_FLOATS,
  classifyRenderCover,
  compareCovers,
  compareStructures,
  coverBlocks,
  decodeBlockMap,
  measureWaterDisplacement,
  structBlocks,
} from "./lib/cover_classify.mjs";
import { GATE_LIMITS, evaluateRenderGates, measureRedGuideResidue, rendererFixableFailures } from "./lib/render_gates.mjs";
import { markVerifiedWater, markVerifiedWaterEnhance } from "./lib/water_mark_input.mjs";
import { preconditionSatInput } from "./lib/input_precondition.mjs";
import {
  compositeVerifiedOpenSea,
  COMPOSITE_STATUSES,
  WATER_COMPOSITE_MASK_DELTA,
} from "./lib/water_composite.mjs";
import {
  COASTAL_GEN_BUILT_MARGIN,
  PURE_WATER_MAX_GEN_BUILT,
  PURE_WATER_MAX_GEN_FOREST,
  WATER_FRACTION_HEAVY_WATER,
  WATER_FRACTION_MODE_WATER,
  WATER_FRACTION_PURE_OPEN_SEA,
  WATER_FRACTION_SYNTHETIC_OPEN_SEA,
  WATER_POLICY_PROVENANCE,
  WATER_SCREEN_RATIO,
  WATER_SCREEN_RATIO_COASTAL,
  clampWaterFraction,
  evaluateWaterCellPolicy,
  verifiedWaterFraction,
  waterScreenRatio,
} from "./lib/water_policy_gate.mjs";
// Prompt bodies live in ./lib/prompts.mjs so preflight can audit the exact
// string that is paid for (F2 full-bleed, W5 water-free land, W6 building-free
// heavy-water). Importing keeps one source of truth for both stages.
import { buildCellPrompt, retryPrefix } from "./lib/prompts.mjs";
import { PREFLIGHT_VERSION, FOREST_MAX_SOURCE_BUILT, FOREST_MIN_COVER, auditPrompt } from "./lib/preflight.mjs";
import {
  normalizeSatHistogram,
  burnVectorRoadGuides,
  buildSuperTileContext,
  cropSuperTileCenter,
  compositeNeighborBorders,
} from "./lib/seamless_tile.mjs";
import {
  computeCitySatTarget,
  buildFeatheredInpaintMask,
  buildNeighborStripRef,
  maskNonUrbanZonesInCondBuf,
  compositeCleanWaterForestAfterInference,
} from "./lib/macro_inpaint.mjs";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!ACCOUNT_ID || !API_TOKEN) {
  throw new Error("Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN");
}

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const JOBS_PATH = path.resolve(process.env.JOBS_PATH || "fixwater_hk/jobs.json");
const OUT_ROOT = path.resolve(process.env.OUT_ROOT || "fixwater_hk/out");
const SAT_ROOT = process.env.SAT_ROOT || "fixwater_hk";
const RENDER_SAT_ROOT = process.env.RENDER_SAT_ROOT || SAT_ROOT;
const MAX_GATE_ATTEMPTS = Number(process.env.MAX_GATE_ATTEMPTS || 3);
// Mark the verified open water in the conditioning input. Off by default: it
// changes what the model is shown, so it is an explicit opt-in until measured.
const WATER_MARK_INPUT = process.env.WATER_MARK_INPUT === "1";
const PRECONDITION_LFW = process.env.PRECONDITION_LFW === "1";
// Disabled: swapping input_image_1 per class causes per-tile histogram/palette drift.
const CLASS_STYLE_REFS = false;
const GLOBAL_SAT_NORM = process.env.GLOBAL_SAT_NORM !== "0";
const FIXED_SEED = Number(process.env.FIXED_SEED ?? 42);
const FLUX_GUIDANCE = Number(process.env.FLUX_GUIDANCE ?? 1.0);
const FLUX_STEPS = Number(process.env.FLUX_STEPS ?? 4);
const SUPER_TILE_HALO_PX = Number(process.env.SUPER_TILE_HALO_PX ?? 256);
const CHECKERBOARD_PASS = process.env.CHECKERBOARD_PASS !== "0";
const NEIGHBOR_BORDER_PX = Number(process.env.NEIGHBOR_BORDER_PX ?? 112);
const VECTOR_ROAD_GUIDE = process.env.VECTOR_ROAD_GUIDE !== "0";
const INPAINT_PASS2 = process.env.INPAINT_PASS2 !== "0";
const INPAINT_BORDER_PX = Number(process.env.INPAINT_BORDER_PX ?? 128);
const INPAINT_FEATHER_PX = Number(process.env.INPAINT_FEATHER_PX ?? 24);
const MASK_NON_URBAN_INPUT = process.env.MASK_NON_URBAN_INPUT !== "0";
const POST_MASK_FEATHER_PX = Number(process.env.POST_MASK_FEATHER_PX ?? 12);
let citySatTarget = null;
let pass2MaskPng = null;
// Post-render water cutout composite (lib/water_composite.mjs). Opt-in only
// (WATER_COMPOSITE=1) now that 2-pass pre-render satellite patching handles
// water/forest conditioning before FLUX without slicing coastal buildings.
const WATER_COMPOSITE = process.env.WATER_COMPOSITE === "1";
// "tint" pulls the water towards one flat colour; "enhance" keeps the source's
// brightness structure and lifts its glints, so the surface stays reflective.
const WATER_MARK_STYLE = (process.env.WATER_MARK_STYLE || "tint").toLowerCase();
if (MAX_GATE_ATTEMPTS <= 1) {
  console.warn("[WARN] MAX_GATE_ATTEMPTS=1: a cell that fails the gate gets no second sample. A real run should leave the default (3) or set 2 - the Hong Kong test run used 1 to cap cost.");
}
const G1_MIN_URBAN = 0.12;
const G1_MIN_FOREST = 0.12;
// The gate thresholds live in one place, so preflight and the renderer cannot
// drift apart.
const FOREST_MAX_GEN_BUILT = GATE_LIMITS.forestMaxGenBuilt;
const INLAND_MAX_GEN_WATER = GATE_LIMITS.inlandMaxGenWater;


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function edgeVec(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = new Float64Array(126 * 126);
  let idx = 0;
  for (let y = 1; y < 127; y++) {
    for (let x = 1; x < 127; x++) {
      const gx = -data[(y - 1) * 128 + (x - 1)] + data[(y - 1) * 128 + (x + 1)]
        - 2 * data[y * 128 + (x - 1)] + 2 * data[y * 128 + (x + 1)]
        - data[(y + 1) * 128 + (x - 1)] + data[(y + 1) * 128 + (x + 1)];
      const gy = -data[(y - 1) * 128 + (x - 1)] - 2 * data[(y - 1) * 128 + x] - data[(y - 1) * 128 + (x + 1)]
        + data[(y + 1) * 128 + (x - 1)] + 2 * data[(y + 1) * 128 + x] + data[(y + 1) * 128 + (x + 1)];
      out[idx++] = Math.hypot(gx, gy);
    }
  }
  return out;
}

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return (da && db) ? num / Math.sqrt(da * db) : 0;
}

// Measure forest, built-up, and stylized teal-water fraction on a 128x128 downsample.
async function measureLandCover(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let forest = 0, built = 0, water = 0, n = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    if (b >= r + 14 && g >= r + 10 && l > 75 && l < 210) water++;
    else if (g >= r + 3 && g >= b + 4 && l < 135) forest++;
    else if (l >= 95 && sat < 0.28) built++;
  }
  return { forestFrac: forest / n, builtFrac: built / n, waterFrac: water / n };
}

// Measure the RENDER with the same flatness-first classifier the preflight
// uses on the source, and compare it with the source classification that
// travelled in the preflight artifact.
//
// The hue-only measure above reported 20-63% "water" on healthy forest
// renders, because jade foliage skews teal. That is why 114 of 135 cells failed
// the gate on a tile that contained no invented water at all.
async function measureRender(buf, pf) {
  const { data, info } = await sharp(buf).resize(1024, 1024, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const img = { data, width: info.width, height: info.height };
  const cover = coverBlocks(img, { grid: COVER_GRID });
  const kinds = classifyRenderCover(cover);
  // The verified water map and the built-on-water measure live on the 64-block
  // grid, so the displacement measure is taken there too.
  const kinds64 = classifyRenderCover(coverBlocks(img, { grid: STRUCT_GRID }));
  const structs = structBlocks(img, { grid: STRUCT_GRID });
  const warmStructs = structBlocks(img, { grid: STRUCT_GRID, rule: "warm" });
  let forest = 0, water = 0, built = 0;
  for (const k of kinds) { if (k === 1) water++; else if (k === 2) forest++; }
  for (let i = 0; i < structs.data.length; i += STRUCT_FLOATS) built += structs.data[i];
  const n = COVER_GRID * COVER_GRID;
  const genCover = {
    forestFrac: forest / n,
    builtFrac: built / (STRUCT_GRID * STRUCT_GRID),
    waterFrac: water / n,
  };
  const m = pf.measured || {};
  const srcKinds = decodeBlockMap(m.sourceCover && m.sourceCover.kinds);
  const srcWater = decodeBlockMap(m.sourceWater && m.sourceWater.water);
  let compare = {
    flattenedFrac: 0, inventedSeaFrac: 0, droppedWaterFrac: 0,
    builtOnWaterFrac: 0, sourceWaterFrac: 0, sourceTexturedFrac: 0,
    deepDroppedWaterFrac: 0, maxDistanceBlocks: 0, largestDroppedComponentFrac: 0,
  };
  if (srcKinds && srcWater) {
    const legacyStruct = compareStructures(structs, srcWater, { builtFracMin: GATE_LIMITS.builtFracOnWaterMin });
    const warmStruct = compareStructures(warmStructs, srcWater, { builtFracMin: GATE_LIMITS.builtFracOnWaterWarmMin });
    compare = {
      ...compareCovers(srcKinds, kinds, null, cover),
      builtOnWaterFrac: legacyStruct.builtOnWaterFrac,
      builtOnWaterWarmFrac: warmStruct.builtOnWaterFrac,
      ...measureWaterDisplacement(srcWater, kinds64, {
        grid: STRUCT_GRID,
        distanceBlocks: GATE_LIMITS.deepDroppedWaterDistanceBlocks,
      }),
    };
  }
  const redGuideFrac = measureRedGuideResidue(img);
  return { genCover, compare, redGuideFrac };
}

// Optional verified satellite water mask. Never infer this from rendered output,
// satellite colour, or OSM water kinds other than kind=ocean. The PMTiles source
// must itself carry verified satellite-water provenance; absence fails closed.
class Fd {
  constructor(fp) { this.fp = fp; this.fd = fs.openSync(fp, "r"); }
  getKey() { return this.fp; }
  async getBytes(offset, length) {
    const b = Buffer.allocUnsafe(length);
    const n = fs.readSync(this.fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) };
  }
}

const VECTOR_PM = process.env.VECTOR_PM || process.env.VECTOR_PMTILES || process.env.VECTOR_PM_PATH || "";
const SATELLITE_WATER_MASK_PM = process.env.SATELLITE_WATER_MASK_PM || process.env.SATELLITE_WATER_MASK_PMTILES || "";
let vectorPm = null;
let satelliteWaterMaskPm = null;
if (VECTOR_PM && fs.existsSync(VECTOR_PM)) {
  vectorPm = new PMTiles(new Fd(VECTOR_PM));
  await vectorPm.getHeader();
}
if (SATELLITE_WATER_MASK_PM && fs.existsSync(SATELLITE_WATER_MASK_PM)) {
  satelliteWaterMaskPm = new PMTiles(new Fd(SATELLITE_WATER_MASK_PM));
  await satelliteWaterMaskPm.getHeader();
}

async function loadVerifiedSatelliteWaterMask(x, y) {
  if (!satelliteWaterMaskPm) return null;
  const t = await satelliteWaterMaskPm.getZxy(14, x, y).catch(() => null);
  if (!t?.data) return null;
  const { data, info } = await sharp(Buffer.from(t.data)).resize(512, 512, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  if (info.width * info.height !== data.length / (info.channels || 1)) return null;
  if ((info.channels || 1) === 1) return data;
  const out = new Uint8Array(info.width * info.height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels];
  return out;
}

function cellCoords(job) {
  const m = /^z14\/(\d+)\/(\d+)$/.exec(job.tileId || "");
  if (m) return { x: Number(m[1]), y: Number(m[2]) };
  const m14 = /^14\/(\d+)\/(\d+)$/.exec(job.tileId || "");
  if (m14) return { x: Number(m14[1]), y: Number(m14[2]) };
  return null;
}

// Mild gamma lift (0.75) on dark satellite tiles (< 80 mean lum) so dark forested
// mountain ridges, valleys, and trails stay visible and anchor input_image_0.
async function prepDarkSat(satBuf) {
  const s = await sharp(satBuf).stats();
  const lum = 0.299 * s.channels[0].mean + 0.587 * s.channels[1].mean + 0.114 * s.channels[2].mean;
  if (lum >= 80) return { buf: satBuf, lifted: false, lum };
  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, 0.75));
  for (let i = 0; i < data.length; i++) data[i] = lut[data[i]];
  const lifted = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { buf: lifted, lifted: true, lum };
}

// Neighbour-sampled water plate for verified pure open sea. No FLUX call.
export async function renderNeighbourSampledWaterPlate(styleBuf, outSize = 512) {
  const { data, info } = await sharp(styleBuf).resize(256, 256, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let rSum = 0, gSum = 0, bSum = 0, count = 0;
  let fallbackR = 0, fallbackG = 0, fallbackB = 0;
  const nAll = Math.floor(data.length / 3);
  for (let i = 0; i + 2 < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    fallbackR += r; fallbackG += g; fallbackB += b;
    const isStylizedWater = b >= r + 14 && g >= r + 10 && l > 75 && l < 210;
    if (isStylizedWater) { rSum += r; gSum += g; bSum += b; count++; }
  }
  const denom = count || Math.max(1, nAll);
  const sourceR = count ? rSum : fallbackR;
  const sourceG = count ? gSum : fallbackG;
  const sourceB = count ? bSum : fallbackB;
  const colour = {
    r: Math.round(sourceR / denom),
    g: Math.round(sourceG / denom),
    b: Math.round(sourceB / denom),
  };
  return sharp({ create: { width: outSize, height: outSize, channels: 3, background: colour } }).jpeg({ quality: 92 }).toBuffer();
}

async function callFlux4b(prompt, satBuf, satName, styleBuf, styleName, { maskBuf = null, neighborRefBuf = null } = {}) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([satBuf], { type: "image/jpeg" }), satName);
  form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), styleName);
  if (neighborRefBuf) {
    form.append("input_image_2", new Blob([neighborRefBuf], { type: "image/jpeg" }), "neighbor-strip.jpg");
  }
  if (maskBuf) {
    form.append("mask", new Blob([maskBuf], { type: "image/png" }), "inpaint-mask.png");
  }
  form.append("width", "1024");
  form.append("height", "1024");
  form.append("guidance", String(FLUX_GUIDANCE));
  form.append("steps", String(FLUX_STEPS));
  form.append("seed", String(FIXED_SEED));

  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
        body: form,
      }
    );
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
    const isTransient = res.status === 429 || res.status === 408 || text.includes("3040") || text.includes("3046");
    if (isTransient && attempt < 6) {
      await sleep(2500 * attempt);
      continue;
    }
    throw new Error(`CF AI HTTP ${res.status}: ${text.slice(0, 250)}`);
  }
}

const jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));

// ---------------------------------------------------------------------------
// Preflight is mandatory. No preflight.json means no paid call at all.
// scripts/preflight_cells.mjs writes it; every cell that failed a gate in that
// file is skipped here rather than rendered "to have something".
// ---------------------------------------------------------------------------
const PREFLIGHT_PATH = path.resolve(
  process.env.PREFLIGHT_PATH || path.join(path.dirname(JOBS_PATH), "preflight.json")
);
if (!fs.existsSync(PREFLIGHT_PATH)) {
  throw new Error(
    `PreflightRequired: ${PREFLIGHT_PATH} not found. Run "node scripts/preflight_cells.mjs" for this ` +
    `jobs file first, or dispatch the preflight workflow. Refusing to spend credits on unverified cells.`
  );
}
const preflight = JSON.parse(fs.readFileSync(PREFLIGHT_PATH, "utf8"));
if (preflight.preflightVersion !== PREFLIGHT_VERSION) {
  throw new Error(
    `PreflightVersionMismatch: ${PREFLIGHT_PATH} is ${preflight.preflightVersion || "unversioned"}, ` +
    `renderer requires ${PREFLIGHT_VERSION}. Regenerate the preflight.`
  );
}
const preflightMap = new Map();
for (const c of preflight.cells || []) {
  if (c.tileId) preflightMap.set(c.tileId, c);
  if (c.saveAs) preflightMap.set(c.saveAs, c);
}
// Only for a documented exception. Leaves groundTruthVerified=false downstream.
const ALLOW_UNVERIFIED = process.env.PREFLIGHT_ALLOW_UNVERIFIED === "1";
const WATER_FRACTION_MISMATCH_TOLERANCE = 0.02;

const refCache = new Map();
const refEdgeCache = new Map();
if (path.resolve(RENDER_SAT_ROOT) !== path.resolve(SAT_ROOT)) {
  console.log(`[sat-patch] using RENDER_SAT_ROOT=${path.resolve(RENDER_SAT_ROOT)} for input_image_0 (gates use raw SAT_ROOT)`);
}
for (const ref of new Set(jobs.map((j) => j.ref))) {
  const rb = fs.readFileSync(path.resolve(ref));
  refCache.set(ref, rb);
  refEdgeCache.set(ref, await edgeVec(rb));
}

// Route all cells (LAND, FOREST, WATER_STYLE, WATER_ONLY) through one composite
// high-angle (65-75 deg) 2.5D master reference (<alias>_ref_65_75.jpg or <style>_ref_master.jpg)
// so every tile shares a single harmonized palette and extrusion scale.
function resolveStyleRef(job) {
  if (!job.style) return job.ref;
  const alias = job.style === "studioghibli" ? "ghibli" : job.style === "cyberpunk" ? "cyber" : job.style;
  const refDir = path.dirname(path.resolve(job.ref));
  for (const name of [`${alias}_ref_65_75.jpg`, `${job.style}_ref_65_75.jpg`, `${job.style}_ref_master.jpg`]) {
    const resolved = path.resolve(refDir, name);
    if (fs.existsSync(resolved)) return resolved;
    if (fs.existsSync(path.resolve(name))) return path.resolve(name);
  }
  return job.ref;
}

async function getRefAssets(refPath) {
  if (!refCache.has(refPath)) {
    const rb = fs.readFileSync(path.resolve(refPath));
    refCache.set(refPath, rb);
    refEdgeCache.set(refPath, await edgeVec(rb));
  }
  return { buf: refCache.get(refPath), edge: refEdgeCache.get(refPath) };
}

let done = 0;
let passed = 0;
let failed = 0;
let preflightSkipped = 0;
let totalCalls = 0;
let idx = 0;
const results = [];
const skippedCells = [];
const renderedTileMap = new Map();
const CONCURRENCY = 4;

function parseJobCoords(job) {
  const m = String(job.tileId || job.saveAs || "").match(/(?:^z|z)(\d+)[/-](\d+)[/-](\d+)/i);
  return m ? { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) } : null;
}

async function runQueue(queue) {
  let qIdx = 0;
  async function qWorker() {
    while (qIdx < queue.length) {
      await processJob(queue[qIdx++]);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => qWorker()));
}

async function processJob(jobArg) {
  for (const job of [jobArg]) {
    const pf = preflightMap.get(job.tileId) || preflightMap.get(job.saveAs);
    if (!pf) {
      preflightSkipped++;
      skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: "preflight-missing-cell" });
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: "preflight-missing-cell", preflightOk: false });
      console.error(`[SKIP] ${job.saveAs} has no preflight verdict`);
      continue;
    }
    if (!pf.preflightOk && !ALLOW_UNVERIFIED) {
      preflightSkipped++;
      skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: "preflight-failed-closed", failures: pf.failures });
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: "preflight-failed-closed", preflightOk: false, preflightFailures: pf.failures });
      console.error(`[SKIP] ${job.saveAs} failed preflight: ${(pf.failures || []).join(",")}`);
      continue;
    }
    const outDir = path.join(OUT_ROOT, `${job.city || "hongkong"}-${job.style}`);
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, job.saveAs);

    const styleBuf = refCache.get(job.ref);
    const refE = refEdgeCache.get(job.ref);
    const rawSatBuf = fs.readFileSync(path.resolve(SAT_ROOT, job.satFile));
    const renderSatPath = path.resolve(RENDER_SAT_ROOT, job.satFile);
    const renderInputSatBuf = fs.existsSync(renderSatPath) ? fs.readFileSync(renderSatPath) : rawSatBuf;
    const { buf: satBuf, lifted } = await prepDarkSat(renderInputSatBuf);
    const satE = await edgeVec(rawSatBuf);
    // The source classification comes from the preflight artifact, so preflight
    // and the renderer cannot disagree about what the cell contains.
    const pfSatCover = (pf.measured && pf.measured.satCover) || {};
    const satCover = {
      forestFrac: Number(pfSatCover.forestFrac) || 0,
      builtFrac: Number(pfSatCover.builtFrac) || 0,
      waterFrac: Number(pfSatCover.waterFrac) || 0,
    };
    // The positional gates need the source classification, and they need the
    // verified water map only where the cell actually has verified water.
    // Preflight writes `sourceWater: null` for a cell whose verified water
    // fraction is 0, so demanding a water map unconditionally made every dry
    // cell permanently un-renderable. Measured 13 Dec 2026 on the Hong Kong
    // sinosphere set: 9 of 112 jobs were skipped as
    // `preflight-source-cover-missing` on cells whose verified waterFraction is
    // 0.000 and whose sourceCover.kinds is present in the artifact.
    const pfWaterKnown = pf.waterFractionVerified === true;
    const pfWaterFrac = Number(pf.waterFraction) || 0;
    const needsWaterMap = !(pfWaterKnown && pfWaterFrac === 0);
    const hasCoverMaps = Boolean(
      pf.measured && pf.measured.sourceCover && pf.measured.sourceCover.kinds
      && (!needsWaterMap || (pf.measured.sourceWater && pf.measured.sourceWater.water))
    );
    if (!hasCoverMaps) {
      preflightSkipped++;
      const reason = "preflight-source-cover-missing";
      skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: reason });
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
      console.error(`[SKIP] ${job.saveAs} ${reason}`);
      continue;
    }

    const coords = cellCoords(job);
    let waterFraction = 0;
    let waterFractionVerified = false;
    let waterMaskProvenance = job.waterMaskProvenance || "";
    let hasBridgesOverWater = job.hasBridgesOverWater === true;
    let vectorPresent = false;

    // Compute actual cell waterFraction = verified satellite water mask ∩ OSM kind=ocean.
    if (vectorPm && satelliteWaterMaskPm && coords) {
      const satelliteMask = await loadVerifiedSatelliteWaterMask(coords.x, coords.y);
      if (satelliteMask) {
        const verifiedMask = await buildZ14WaterMask(vectorPm, coords.x, coords.y, 512, true, satelliteMask);
        if (verifiedMask) {
          waterFraction = clampWaterFraction(verifiedMask.waterFraction);
          waterFractionVerified = true;
          waterMaskProvenance = WATER_POLICY_PROVENANCE;
          hasBridgesOverWater = verifiedMask.hasBridgesOverWater === true;
          vectorPresent = true;
        }
      }
    }
    if (vectorPm && coords && !vectorPresent) {
      const vectorTile = await vectorPm.getZxy(14, coords.x, coords.y).catch(() => null);
      vectorPresent = Boolean(vectorTile?.data);
    }
    // A job file may never certify its own water. Measured 11 Dec 2026: a
    // hand-written job asserted waterFraction 0 with waterFractionVerified true
    // and a provenance string, on a cell whose verified open sea is 75.56%. The
    // renderer believed it, routed mode=forest, and spent a paid call on a
    // near-zero-correlation render. Verification comes from the measured mask, or
    // from preflight, never from the thing being verified.
    if (!waterFractionVerified) {
      const jobClaimsVerification =
        job.waterFractionVerified === true || verifiedWaterFraction(job) !== null;
      if (jobClaimsVerification) {
        preflightSkipped++;
        const reason = "job-self-certified-water-rejected";
        skippedCells.push({
          tileId: job.tileId,
          saveAs: job.saveAs,
          skipReason: reason,
          jobClaimed: {
            waterFraction: verifiedWaterFraction(job),
            waterMaskProvenance: job.waterMaskProvenance || null,
          },
        });
        results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
        console.error(`[SKIP] ${job.saveAs} ${reason}: the job asserts verified water but no measured mask confirms it`);
        continue;
      }
    }

    // The preflight verdict and this render must agree on the ground truth. A
    // disagreement means the preflight is stale or the conditioning inputs
    // changed underneath it; either way the cell is not paid for.
    const mismatch = (label, a, b) => Math.abs(Number(a) - Number(b)) > WATER_FRACTION_MISMATCH_TOLERANCE
      ? `${label}:preflight=${a},render=${b}` : null;
    if (pf.waterFractionVerified === true) {
      if (!waterFractionVerified) {
        preflightSkipped++;
        const reason = "preflight-water-fraction-unreproducible-locally";
        skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: reason });
        results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
        console.error(`[SKIP] ${job.saveAs} ${reason} (preflight waterFraction=${pf.waterFraction})`);
        continue;
      }
      const m = mismatch("waterFraction", pf.waterFraction, waterFraction);
      if (m) {
        preflightSkipped++;
        const reason = `preflight-mismatch-${m}`;
        skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: reason });
        results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
        console.error(`[SKIP] ${job.saveAs} ${reason}`);
        continue;
      }
    }
    // The preflight routing is authoritative for mode and allowed-water.
    if (pf.mode === "water" && !(waterFractionVerified && waterFraction >= WATER_FRACTION_MODE_WATER)) {
      preflightSkipped++;
      const reason = "preflight-water-mode-not-supported-by-local-mask";
      skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: reason });
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
      console.error(`[SKIP] ${job.saveAs} ${reason}`);
      continue;
    }

    // The plate decision is preflight's: it measured the source and decided the
    // cell has no land to lose. The renderer never re-derives it, and fails closed
    // only if preflight wants to skip the model on a cell that is not pure open
    // sea here.
    const localPureOpenSea = waterFractionVerified && waterFraction >= WATER_FRACTION_PURE_OPEN_SEA && !hasBridgesOverWater;
    if (pf.skipFlux === true && !localPureOpenSea) {
      preflightSkipped++;
      const reason = `preflight-skipflux-on-non-pure-sea:local=${localPureOpenSea}`;
      skippedCells.push({ tileId: job.tileId, saveAs: job.saveAs, skipReason: reason });
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: reason, preflightOk: pf.preflightOk });
      console.error(`[SKIP] ${job.saveAs} ${reason}`);
      continue;
    }

    // The preflight routing is AUTHORITATIVE. Preflight and the renderer must
    // not disagree about what a cell is: a forest cell that preflight routed
    // to forest must not be re-derived as land here, because the prompt class
    // (and therefore the wording that was paid for) comes from the preflight.
    // The local mask may only PROMOTE a cell to water, never demote one.
    const requestedMode = pf.requestedMode || job.mode || "water";
    let effectiveMode = pf.mode || requestedMode;
    // Fail closed: unverified water cannot select a water-capable render.
    if (effectiveMode === "water" && !waterFractionVerified) effectiveMode = "land";
    // Permanent land/forest guard: verified open water always wins.
    if (waterFractionVerified && waterFraction >= WATER_FRACTION_MODE_WATER) effectiveMode = "water";
    const isForest = effectiveMode === "forest";

    // `allowWater` requires verified OPEN SEA. A single verified water pixel does
// not permit water rendering; `mode=water` needs wf >= WATER_FRACTION_MODE_WATER.
const allowWater = waterFractionVerified ? waterFraction >= WATER_FRACTION_MODE_WATER : false;   // job.allowWater cannot override verified water policy
    const waterPctNum = waterFractionVerified ? waterFraction * 100 : 0;
    const waterPctLabel = `${waterPctNum.toFixed(1)}%`;
    const isHeavyWater = effectiveMode === "water" && waterPctNum >= WATER_FRACTION_HEAVY_WATER * 100;
    const pureOpenSea = effectiveMode === "water" && waterFractionVerified &&
      waterFraction >= WATER_FRACTION_PURE_OPEN_SEA && !hasBridgesOverWater;
    const syntheticOpenSeaPermitted = pureOpenSea && waterFraction >= WATER_FRACTION_SYNTHETIC_OPEN_SEA;
    const bridgesLabel = hasBridgesOverWater ? "yes" : "no";
    const g1Min = Number(pf.gates && pf.gates.g1Min) || (isForest ? G1_MIN_FOREST : G1_MIN_URBAN);

    let basePrompt;
    // The prompt class comes from the preflight verdict, so the routing and the
    // wording cannot disagree. No preflight, no prompt, no paid call.
    const promptClass = pf.promptClass;
    // The string preflight audited is the string that is paid for. Rebuilding it
    // here could drift from the audited artifact, so the stored prompt wins.
    const storedPrompt = typeof pf.prompt === "string" && pf.prompt.trim() ? pf.prompt : "";
    if (!storedPrompt) {
      console.warn(`[WARN] ${job.saveAs}: preflight artifact carries no prompt; rebuilding it`);
    }
    basePrompt = storedPrompt || buildCellPrompt({
      city: job.city || "",
      style: job.style,
      promptClass,
      mode: effectiveMode,
      waterPctLabel,
      bridgesLabel,
      hasVerifiedWater: waterFractionVerified === true && waterFraction > 0,
    });
    const promptAudit = auditPrompt({ promptClass, prompt: basePrompt, bridgesOverWaterVerified: hasBridgesOverWater });
    if (!promptAudit.ok) {
      preflightSkipped++;
      results.push({ tileId: job.tileId, gateOk: false, skipped: true, skipReason: `preflight-prompt-audit:${promptAudit.failures.join(",")}`, preflightOk: false });
      console.error(`[SKIP] ${job.saveAs} prompt audit failed: ${promptAudit.failures.join(",")}`);
      continue;
    }


    const visualInspectionApproved = job.visualWaterApproved === true || job.visualInspectionApproved === true;

    // waterFraction >= .90 + verified pure open sea + no bridges: deterministic
    // neighbour-sampled water plate; no FLUX, no invented land, no retries.
    if (pf.skipFlux === true) {
      try {
        const outBuf = await renderNeighbourSampledWaterPlate(styleBuf, 512);
        const { genCover, compare, redGuideFrac } = await measureRender(outBuf, pf);
        const screenRatio = await waterScreenRatio(outBuf, rawSatBuf);
        // The complete gate set, applied to the plate exactly as to a render.
        const gates = evaluateRenderGates({
          tileId: job.tileId,
          mode: "water",
          promptClass,
          waterFraction,
          waterFractionVerified,
          waterMaskProvenance,
          hasBridgesOverWater,
          pureOpenSea: true,
          deterministicPlate: true,
          satCover,
          genCover,
          waterScreen: screenRatio,
          visualInspectionApproved,
          compare,
          sourceCover: pf.measured && pf.measured.sourceCover,
          sourceWater: pf.measured && pf.measured.sourceWater,
          redGuideFrac,
          waterPolicy: null,
        });
        const waterPolicy = evaluateWaterCellPolicy({
          mode: effectiveMode,
          waterFraction,
          waterMaskProvenance,
          waterFractionVerified,
          pureOpenSea,
          hasBridgesOverWater,
          genCover,
          satCover,
          waterScreen: screenRatio,
          visualInspectionApproved,
          rendererGateOk: gates.ok,
        });
        const gateOk = gates.ok && waterPolicy.ok;
        fs.writeFileSync(outPath, outBuf);
        done++;
        if (gateOk) passed++;
        results.push({ tileId: job.tileId, gateOk, attempt: 0, mode: "water", renderPath: "neighbour-sampled-water-plate", waterFraction, pureOpenSea, hasBridgesOverWater, waterMaskProvenance, genBuilt: genCover.builtFrac, genForest: genCover.forestFrac, genWater: genCover.waterFrac, satBuilt: satCover.builtFrac, satWater: satCover.waterFrac, allowWater, noFakeCity: gates.ok, noFakeWater: true, cSatMinMet: null, cSatAboveRef: null, cSat: null, cRef: null, waterScreen: screenRatio, gateFailures: gates.failures, flattenedFrac: compare.flattenedFrac, inventedSeaFrac: compare.inventedSeaFrac, droppedWaterFrac: compare.droppedWaterFrac, builtOnWaterFrac: compare.builtOnWaterFrac, waterPolicy, visualInspectionApproved });
        console.log(`[${done}/${jobs.length}] ${job.saveAs} mode=water pure-open-sea water-plate try=0 built=${(genCover.builtFrac * 100).toFixed(0)}% screen=${screenRatio.toFixed(2)} ${gateOk ? "PASS" : "FAIL"}${gates.failures.length ? ` reasons=${gates.failures.join(",")}` : ""}${waterPolicy.failures.length ? ` policy=${waterPolicy.failures.join(",")}` : ""}`);
      } catch (err) {
        failed++;
        results.push({ tileId: job.tileId, gateOk: false, transportError: err.message, mode: "water", pureOpenSea, waterFraction, waterMaskProvenance, waterFractionVerified });
        console.error(`[FAIL] ${job.saveAs}: ${err.message}`);
      }
      continue;
    }

    try {
      const effectiveRef = resolveStyleRef(job);
      const { buf: effectiveStyleBuf, edge: effectiveRefE } = await getRefAssets(effectiveRef);
      let precondBuf = null;
      if (PRECONDITION_LFW && coords && vectorPm && satelliteWaterMaskPm) {
        const precond = await preconditionSatInput({
          satBuf,
          x: coords.x,
          y: coords.y,
          styleKey: job.style,
          vectorPm,
          satelliteWaterMaskPm,
          size: 1024,
        });
        if (precond.applied) {
          precondBuf = precond.buf;
          console.log(`  [precond] ${job.saveAs} water=${(precond.waterFrac * 100).toFixed(1)}% forest=${(precond.forestFrac * 100).toFixed(1)}% ref=${path.basename(effectiveRef)}`);
        }
      }
      let best = null;
      let gateOk = false;
      let lastFailures = [];
      for (let gTry = 1; gTry <= MAX_GATE_ATTEMPTS; gTry++) {
        const prompt = gTry === 1 ? basePrompt : `${retryPrefix({ promptClass, failures: lastFailures })} ${basePrompt}`;
        totalCalls++;
        // Only the conditioning input is marked; every measurement and gate below
        // keeps using the raw satellite.
        let condBuf = precondBuf || satBuf;
        if (GLOBAL_SAT_NORM && !precondBuf) {
          condBuf = await normalizeSatHistogram(condBuf, citySatTarget || undefined);
        }
        const srcWaterArr = decodeBlockMap(pf.measured && pf.measured.sourceWater && pf.measured.sourceWater.water);
        const srcCoverArr = decodeBlockMap(pf.measured && pf.measured.sourceCover && pf.measured.sourceCover.kinds);
        if (MASK_NON_URBAN_INPUT && !precondBuf && (srcWaterArr || srcCoverArr)) {
          condBuf = await maskNonUrbanZonesInCondBuf({
            condBuf,
            waterBlocks: srcWaterArr,
            waterGrid: Number((pf.measured && pf.measured.sourceWater && pf.measured.sourceWater.grid) || 32),
            coverBlocks: srcCoverArr,
            coverGrid: Number((pf.measured && pf.measured.sourceCover && pf.measured.sourceCover.grid) || 32),
            styleKey: job.style,
            size: 1024,
          });
        }
        if (VECTOR_ROAD_GUIDE && vectorPm && coords) {
          condBuf = await burnVectorRoadGuides({
            condBuf,
            vectorPm,
            x: coords.x,
            y: coords.y,
            styleKey: job.style,
            size: 1024,
            opacity: 0.85,
          });
        }
        if (WATER_MARK_INPUT) {
          const srcWater = decodeBlockMap(pf.measured && pf.measured.sourceWater && pf.measured.sourceWater.water);
          if (srcWater && srcWater.length) {
            const marked = WATER_MARK_STYLE === "enhance"
              ? await markVerifiedWaterEnhance(condBuf, srcWater)
              : await markVerifiedWater(condBuf, srcWater);
            condBuf = marked.buf;
            if (gTry === 1) console.log(`  [water-mark] ${job.saveAs} verified water marked on ${(marked.coverage * 100).toFixed(1)}% of the input`);
          } else {
            console.warn(`  [water-mark] ${job.saveAs}: no verified water map in the artifact, sending the raw satellite`);
          }
        }
        let maskBuf = null;
        let neighborRefBuf = null;
        if (CHECKERBOARD_PASS && coords && ((coords.x + coords.y) & 1) === 1 && NEIGHBOR_BORDER_PX > 0) {
          const borderW = INPAINT_PASS2 ? INPAINT_BORDER_PX : NEIGHBOR_BORDER_PX;
          const prevCond = condBuf;
          condBuf = await compositeNeighborBorders({
            x: coords.x,
            y: coords.y,
            condBuf,
            renderedMap: renderedTileMap,
            borderPx: borderW,
            size: 1024,
          });
          if (INPAINT_PASS2 && condBuf !== prevCond) {
            if (!pass2MaskPng) {
              pass2MaskPng = await buildFeatheredInpaintMask({ size: 1024, borderPx: INPAINT_BORDER_PX, featherPx: INPAINT_FEATHER_PX });
            }
            maskBuf = pass2MaskPng;
            neighborRefBuf = await buildNeighborStripRef({ x: coords.x, y: coords.y, renderedMap: renderedTileMap, size: 1024, stripPx: INPAINT_BORDER_PX });
          }
        }
        let usedSuperTile = false;
        let fluxInputBuf = condBuf;
        if (SUPER_TILE_HALO_PX > 0 && coords) {
          const satDir = path.dirname(path.resolve(RENDER_SAT_ROOT, job.satFile));
          const satTemplate = path.basename(job.satFile);
          const loadSatNeighbor = async (nx, ny) => {
            if (nx === coords.x && ny === coords.y) return condBuf;
            const nbName = satTemplate.replace(/z\d+[-_]\d+[-_]\d+/i, `z${coords.z}-${nx}-${ny}`);
            const nbPath = path.join(satDir, nbName);
            if (!fs.existsSync(nbPath)) return null;
            const nbRaw = fs.readFileSync(nbPath);
            return GLOBAL_SAT_NORM ? normalizeSatHistogram(nbRaw) : nbRaw;
          };
          const superCtx = await buildSuperTileContext({
            x: coords.x,
            y: coords.y,
            loadSatTile: loadSatNeighbor,
            coreSize: 512,
            haloPx: SUPER_TILE_HALO_PX,
            outSize: 1024,
          });
          if (superCtx) {
            fluxInputBuf = superCtx;
            usedSuperTile = true;
          }
        }
        const haloPad = Number(process.env.HALO_PAD_PX ?? 96);
        const useHalo = !usedSuperTile && haloPad > 0 && waterFraction >= 0.65;
        if (useHalo) {
          fluxInputBuf = await sharp(condBuf)
            .resize(1024, 1024, { fit: "fill" })
            .extend({ top: haloPad, bottom: haloPad, left: haloPad, right: haloPad, extendWith: "mirror" })
            .resize(1024, 1024, { fit: "fill", kernel: "lanczos3" })
            .jpeg({ quality: 92 })
            .toBuffer();
        }
        let outBufRaw = await callFlux4b(prompt, fluxInputBuf, job.satFile, effectiveStyleBuf, path.basename(effectiveRef), { maskBuf, neighborRefBuf });
        if (usedSuperTile) {
          outBufRaw = await cropSuperTileCenter(outBufRaw, {
            coreSize: 512,
            haloPx: SUPER_TILE_HALO_PX,
            outSize: 1024,
            finalSize: 1024,
          });
        } else if (useHalo) {
          const cropSize = Math.round((1024 * 1024) / (1024 + 2 * haloPad));
          const cropOff = Math.floor((1024 - cropSize) / 2);
          outBufRaw = await sharp(outBufRaw)
            .resize(1024, 1024, { fit: "fill" })
            .extract({ left: cropOff, top: cropOff, width: cropSize, height: cropSize })
            .resize(1024, 1024, { fit: "fill", kernel: "lanczos3" })
            .jpeg({ quality: 92 })
            .toBuffer();
        }
        // Post-step, before any measurement: paint verified open sea
        // deterministically. The composite must run here and not after the gates,
        // because a tile repaired after scoring has never actually been scored
        // (section 5 G1: the v5 batch spliced outputs the gate never saw).
        let outBuf = outBufRaw;
        if (POST_MASK_FEATHER_PX > 0 && (srcWaterArr || srcCoverArr)) {
          outBuf = await compositeCleanWaterForestAfterInference({
            renderBuf: outBuf,
            waterBlocks: srcWaterArr,
            waterGrid: Number((pf.measured && pf.measured.sourceWater && pf.measured.sourceWater.grid) || 32),
            coverBlocks: srcCoverArr,
            coverGrid: Number((pf.measured && pf.measured.sourceCover && pf.measured.sourceCover.grid) || 32),
            styleKey: job.style,
            size: 1024,
            featherPx: POST_MASK_FEATHER_PX,
          });
        }
        let composite = null;
        if (WATER_COMPOSITE && waterFractionVerified && waterFraction > 0 && coords) {
          try {
            composite = await compositeVerifiedOpenSea({
              renderBuf: outBufRaw,
              x: coords.x,
              y: coords.y,
              styleKey: job.style,
              size: 1024,
              vectorPm,
              satelliteWaterMaskPm,
              verifiedWaterFraction: waterFraction,
              verified: waterFractionVerified,
            });
            if (composite.apply) outBuf = composite.buf;
          } catch (compErr) {
            composite = {
              apply: false,
              status: "composite-error",
              delta: 0,
              maskWaterFraction: 0,
              error: compErr.message,
            };
          }
        }
        // A mask that contradicts the verified claim is a hard failure, not a skip:
        // one of the two is wrong and the tile must not ship on it.
        const compositeFailure = composite && composite.status === COMPOSITE_STATUSES.MASK_MISMATCH
          ? `water-composite-mask-mismatch:${composite.delta.toFixed(4)}>${WATER_COMPOSITE_MASK_DELTA}`
          : null;
        const genE = await edgeVec(outBuf);
        const cSat = corr(genE, satE);
        const cRef = corr(genE, effectiveRefE);
        const { genCover, compare, redGuideFrac } = await measureRender(outBuf, pf);
        const waterScreen = effectiveMode === "water" ? await waterScreenRatio(outBuf, rawSatBuf) : 0;
        const satelliteAndVectorSupport = Boolean(rawSatBuf && rawSatBuf.length && vectorPresent);
        const landSupport = satelliteAndVectorSupport && (!waterFractionVerified || waterFraction < WATER_FRACTION_MODE_WATER);
        // Mirrors the preflight routing exactly, so the renderer can never
        // reject a cell the preflight approved.
        const forestSupport = landSupport && satCover.forestFrac > FOREST_MIN_COVER && satCover.builtFrac < FOREST_MAX_SOURCE_BUILT;
        const modeSupport = effectiveMode === "land"
          ? landSupport
          : effectiveMode === "forest"
            ? forestSupport
            : effectiveMode === "water"
              ? waterFractionVerified && waterFraction >= WATER_FRACTION_MODE_WATER
              : true;
        // The complete gate set. Identical thresholds to the preflight stage,
        // so a cell can never be paid for on a promise the render cannot keep.
        const gates = evaluateRenderGates({
          tileId: job.tileId,
          mode: effectiveMode,
          promptClass,
          waterFraction,
          waterFractionVerified,
          waterMaskProvenance,
          hasBridgesOverWater,
          pureOpenSea: false,
          satCover,
          genCover,
          waterScreen,
          visualInspectionApproved,
          cSat,
          cRef,
          g1Min,
          compare,
          sourceCover: pf.measured && pf.measured.sourceCover,
          sourceWater: pf.measured && pf.measured.sourceWater,
          redGuideFrac,
          waterPolicy: null,
          modeSupport,
        });
        if (compositeFailure) gates.failures.push(compositeFailure);
        const rendererGateOk = gates.ok && !compositeFailure;
        const waterPolicy = evaluateWaterCellPolicy({
          mode: effectiveMode,
          waterFraction,
          waterMaskProvenance,
          waterFractionVerified,
          pureOpenSea,
          hasBridgesOverWater,
          genCover,
          satCover,
          waterScreen,
          visualInspectionApproved,
          rendererGateOk,
        });
        const ok = rendererGateOk && waterPolicy.ok;
        // Carried into the next attempt's prefix so the retry restates the
        // failure it is being paid to fix.
        lastFailures = [...gates.failures, ...(waterPolicy.failures || [])];
        // A water cell cannot be gate-clean in-process: visual inspection is a
        // human sign-off, and it also holds rendererGateOk false. Stop sampling
        // as soon as nothing else is outstanding; gateOk stays false, so the
        // tile is not promoted until a person has looked at it.
        const outstanding = rendererFixableFailures(lastFailures);
        const score = cSat - Math.max(0, cRef)
          - ((isForest || isHeavyWater) ? Math.max(0, genCover.builtFrac - satCover.builtFrac) * 2 : 0)
          - (!allowWater ? genCover.waterFrac * 3 : 0)
          - gates.failures.length * 0.5;
        if (outstanding.length === 0 || !best || score > best.score) {
          best = {
            outBuf, cSat, cRef, ok, attempt: gTry, score, composite,
            genBuilt: genCover.builtFrac, genForest: genCover.forestFrac, genWater: genCover.waterFrac,
            waterScreen, gateFailures: gates.failures, compare, waterPolicy,
          };
        }
        if (outstanding.length === 0) {
          gateOk = ok;
          break;
        }
        if (!ok && gTry < MAX_GATE_ATTEMPTS) {
          console.log(`  [retry] ${job.saveAs} attempt ${gTry} failed (${outstanding.join(",")}) - the next attempt restates that constraint`);
        }
        if (ok) { gateOk = true; break; }
      }
      fs.writeFileSync(outPath, best.outBuf);
      done++;
      if (gateOk) passed++;
      results.push({
        tileId: job.tileId,
        gateOk,
        attempt: best.attempt,
        mode: effectiveMode,
        cSat: +best.cSat.toFixed(4),
        cRef: +best.cRef.toFixed(4),
        genBuilt: +best.genBuilt.toFixed(4),
        genForest: +(best.genForest || 0).toFixed(4),
        genWater: +best.genWater.toFixed(4),
        satBuilt: +satCover.builtFrac.toFixed(4),
        satForest: +satCover.forestFrac.toFixed(4),
        satWater: +satCover.waterFrac.toFixed(4),
        allowWater,
        noFakeCity: effectiveMode === "water" ? best.genBuilt <= satCover.builtFrac + COASTAL_GEN_BUILT_MARGIN : true,
        noFakeWater: allowWater || best.genWater <= INLAND_MAX_GEN_WATER || (waterFractionVerified && waterFraction > 0),
        cSatMinMet: best.cSat >= g1Min,
        cSatAboveRef: best.cSat > best.cRef,
        waterFraction,
        waterFractionVerified,
        waterMaskProvenance,
        hasBridgesOverWater,
        waterScreen: effectiveMode === "water" ? best.waterScreen : null,
        // Positional gate measurements, straight from the source comparison.
        flattenedFrac: best.compare ? +best.compare.flattenedFrac.toFixed(4) : null,
        inventedSeaFrac: best.compare ? +best.compare.inventedSeaFrac.toFixed(4) : null,
        droppedWaterFrac: best.compare ? +best.compare.droppedWaterFrac.toFixed(4) : null,
        deepDroppedWaterFrac: best.compare ? +(best.compare.deepDroppedWaterFrac || 0).toFixed(4) : null,
        maxDroppedWaterDistance: best.compare ? best.compare.maxDistanceBlocks ?? null : null,
        largestDroppedWaterComponent: best.compare ? +(best.compare.largestDroppedComponentFrac || 0).toFixed(4) : null,
        builtOnWaterFrac: best.compare ? +best.compare.builtOnWaterFrac.toFixed(4) : null,
        gateFailures: best.gateFailures || [],
        waterPolicy: best.waterPolicy,
        // Deterministic verified-open-sea composite applied before gating.
        waterComposite: best.composite
          ? {
              status: best.composite.status,
              applied: best.composite.apply === true,
              maskWaterFraction: +(best.composite.maskWaterFraction || 0).toFixed(4),
              delta: +(best.composite.delta || 0).toFixed(4),
              hasBridgesOverWater: best.composite.hasBridgesOverWater === true,
            }
          : null,
        visualInspectionApproved,
      });
      console.log(
        `[${done}/${jobs.length}] ${job.saveAs} mode=${effectiveMode} try=${best.attempt} sat=${best.cSat.toFixed(3)} ref=${best.cRef.toFixed(3)}` +
        ((isForest || isHeavyWater || effectiveMode === "water") ? ` built=${(best.genBuilt * 100).toFixed(0)}%` : "") +
        (!allowWater ? ` water=${(best.genWater * 100).toFixed(0)}%` : "") +
        (effectiveMode === "water" ? ` screen=${Number(best.waterScreen || 0).toFixed(2)}` : "") +
        (best.composite && best.composite.apply ? ` water-composite=${(best.composite.maskWaterFraction * 100).toFixed(0)}%` : "") +
        ` ${gateOk ? "PASS" : "FAIL"}${lifted ? " (lifted)" : ""}` +
        (!gateOk && best.gateFailures?.length ? ` reasons=${best.gateFailures.join(",")}` : "")
      );
      if (gateOk && coords && fs.existsSync(outPath)) {
        renderedTileMap.set(`14/${coords.x}/${coords.y}`, fs.readFileSync(outPath));
      }
    } catch (err) {
      failed++;
      results.push({ tileId: job.tileId, gateOk: false, transportError: err.message });
      console.error(`[FAIL] ${job.saveAs}: ${err.message}`);
    }
  }
}

if (GLOBAL_SAT_NORM && !citySatTarget) {
  const sampleBufs = [];
  const step = Math.max(1, Math.floor(jobs.length / 32));
  for (let i = 0; i < jobs.length && sampleBufs.length < 32; i += step) {
    const sp = path.resolve(RENDER_SAT_ROOT, jobs[i].satFile);
    if (fs.existsSync(sp)) sampleBufs.push(fs.readFileSync(sp));
  }
  citySatTarget = await computeCitySatTarget(sampleBufs);
  console.log(`[sat-norm] city-wide target mean=${citySatTarget.mean.map((v) => v.toFixed(1)).join(",")} std=${citySatTarget.std.map((v) => v.toFixed(1)).join(",")}`);
}

if (CHECKERBOARD_PASS) {
  const evenJobs = [];
  const oddJobs = [];
  for (const j of jobs) {
    const c = parseJobCoords(j);
    if (c && ((c.x + c.y) & 1) === 1) oddJobs.push(j);
    else evenJobs.push(j);
  }
  console.log(`[checkerboard] pass 1 (even): ${evenJobs.length} tiles, pass 2 (odd): ${oddJobs.length} tiles`);
  await runQueue(evenJobs);
  await runQueue(oddJobs);
} else {
  await runQueue(jobs);
}
const printedEstimateUsd = +(totalCalls * (2 * 0.000059 + 0.000287)).toFixed(4);   // repository viewer printed estimate, not invoiced cost
// Deterministic composite accounting, so a run states how many tiles had verified
// open sea painted in-process, and how many were withheld on a mask contradiction.
const compositeApplied = results.filter((r) => r.waterComposite && r.waterComposite.applied).length;
const compositeRefused = results.filter((r) => r.waterComposite && r.waterComposite.status === COMPOSITE_STATUSES.MASK_MISMATCH).length;
const summary = {
  model: MODEL,
  total: jobs.length,
  done,
  passed,
  failed,
  preflightSkipped,
  written: done - passed,
  totalCalls,
  printedEstimateUsd,
  waterComposite: { enabled: WATER_COMPOSITE, applied: compositeApplied, refusedMaskMismatch: compositeRefused },
  preflight: {
    version: preflight.preflightVersion,
    path: PREFLIGHT_PATH,
    generatedAt: preflight.generatedAt || null,
    summary: preflight.summary || null,
  },
  skippedCells,
  results,
};
fs.mkdirSync(OUT_ROOT, { recursive: true });
fs.writeFileSync(path.join(OUT_ROOT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  model: MODEL,
  total: jobs.length,
  done,
  passed,
  failed,
  preflightSkipped,
  totalCalls,
  printedEstimateUsd,
  preflight: summary.preflight,
  results: undefined,
}, null, 2));
if (failed > 0) console.error(`Transport failures: ${failed}; artifact retained; per-cell results filtered by gateOk.`);
if (preflightSkipped > 0) console.error(`Skipped before any paid call by preflight: ${preflightSkipped}. See skippedCells in summary.json.`);
