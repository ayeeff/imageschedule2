#!/usr/bin/env node
// scripts/run_preflight.mjs
//
// One command for gate stage 1: measure every cell in a jobs file and judge it
// BEFORE any credit is spent. Thin wrapper around scripts/preflight_cells.mjs:
// it validates the inputs, runs the stage with one environment, and prints what
// the artifact says. It never renders and never calls a model.
//
// It also reports the gate set that judged the run, including the
// water-claim agreement gate (S7): the share of the verified water claim that
// the imagery does not support must stay under GATE_LIMITS.maxWaterClaimOffClass.
//
// Inputs (env):
//   JOBS_PATH                  jobs JSON (same file the renderer uses)
//   SAT_ROOT                   directory holding the per-cell satellite reference JPEGs
//   PREFLIGHT_OUT              artifact path (default: <jobs dir>/preflight.json)
//   VECTOR_PM                  OSM vector PMTiles for the city (path or r2:<key>)
//   SATELLITE_WATER_MASK_PM    verified satellite water mask PMTiles (path or r2:<key>)
//   SAT_PMTILES                optional <city>-satellite.pmtiles (path or r2:<key>)
//   PREFLIGHT_DEFECT_QUEUE     optional list of cells already queued as defects
//   PREFLIGHT_ALLOW_UNVERIFIED "1" records unverified cells instead of failing them
//
// Exit codes: 0 artifact written, 1 a cell failed closed, 2 inputs missing.

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { GATE_LIMITS } from "./lib/render_gates.mjs";
import { MIN_PATCHED_WATER_TILES, MIN_PATCHED_FOREST_TILES, verifyPatchedWaterTiles } from "./lib/patched_sat_gate.mjs";
import { verifyStyleRefsSync } from "./lib/style_refs_sync.mjs";

const SCRIPTS_DIR = import.meta.dirname;
const JOBS_PATH = path.resolve(process.env.JOBS_PATH || "fixwater_hk/jobs.json");
const SAT_ROOT = path.resolve(process.env.SAT_ROOT || "fixwater_hk");
const RAW_SAT_ROOT = process.env.RAW_SAT_ROOT ? path.resolve(process.env.RAW_SAT_ROOT) : SAT_ROOT;
const PATCH_SAT_OUT = process.env.PATCH_SAT_OUT ? path.resolve(process.env.PATCH_SAT_OUT) : "";
const PATCHED_SAT_ROOT = process.env.PATCHED_SAT_ROOT ? path.resolve(process.env.PATCHED_SAT_ROOT) : "";
const RENDER_SAT_ROOT = process.env.RENDER_SAT_ROOT ? path.resolve(process.env.RENDER_SAT_ROOT) : "";
const PATCHED_SAT_PMTILES = process.env.PATCHED_SAT_PMTILES || process.env.SAT_PATCHED_PMTILES || "";
const MIN_PATCHED_WATER = Math.max(1, Number(process.env.MIN_PATCHED_WATER_TILES || MIN_PATCHED_WATER_TILES));
const MIN_PATCHED_FOREST = Math.max(0, Number(process.env.MIN_PATCHED_FOREST_TILES ?? MIN_PATCHED_FOREST_TILES));
const ALLOW_UNPATCHED_SATELLITE = process.env.ALLOW_UNPATCHED_SATELLITE === "1";
const PATCH_ON_PARTIAL = process.env.PATCH_ON_PARTIAL === "1";
const PREFLIGHT_OUT = path.resolve(process.env.PREFLIGHT_OUT || path.join(path.dirname(JOBS_PATH), "preflight.json"));
const VECTOR_PM = process.env.VECTOR_PM || process.env.VECTOR_PMTILES || process.env.VECTOR_PM_PATH || "";
const MASK_PM = process.env.SATELLITE_WATER_MASK_PM || process.env.SATELLITE_WATER_MASK_PMTILES || "";

async function enforcePatchedWaterSample({ label, patchedPmtiles = "", patchedSatRoot = "", jobsList = [] }) {
  const res = await verifyPatchedWaterTiles({
    patchedPmtiles,
    patchedSatRoot,
    rawSatRoot: RAW_SAT_ROOT,
    jobs: jobsList,
    minPatched: MIN_PATCHED_WATER,
    minPatchedForest: MIN_PATCHED_FOREST,
  });
  if (!res.ok) {
    fail(
      2,
      `patched-sat-check FAILED (${label}): water=${res.found.length}/${res.minPatched}, forest=${res.foundForest.length}/${res.minPatchedForest} after checking ${res.checked} in ${res.source}` +
        (res.reason ? ` (${res.reason})` : "") +
        ". Refusing to proceed with unpatched satellite imagery."
    );
  }
  const wList = res.found.map((x) => `${x.tileId}(w=${x.waterFrac})`).join(", ");
  const fList = res.foundForest.map((x) => `${x.tileId}(f=${x.forestFrac})`).join(", ");
  console.log(
    `[preflight] patched-sat-check PASS (${label}): water=${res.found.length}/${res.minPatched} [${wList}], forest=${res.foundForest.length}/${res.minPatchedForest} [${fList}] (checked ${res.checked}) in ${res.source}`
  );
}

async function runSatellitePatchIfConfigured(doc, jobsList) {
  if (!PATCH_SAT_OUT || !doc || !Array.isArray(doc.cells)) return;
  console.log("");
  console.log("=== 2-pass satellite patch (Pass 1: water filter, Pass 2: forest filter) ===");
  const r = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, "patch_satellite_lfw.mjs")], {
    stdio: "inherit",
    env: {
      ...process.env,
      JOBS_PATH,
      SAT_ROOT,
      RAW_SAT_ROOT,
      PATCH_SAT_OUT,
      PREFLIGHT_PATH: PREFLIGHT_OUT,
      VECTOR_PM,
      SATELLITE_WATER_MASK_PM: MASK_PM,
    },
  });
  if (r.status !== 0) {
    console.error(`[preflight] satellite patch exited ${r.status}`);
    process.exit(r.status === null ? 1 : r.status);
  }
  await enforcePatchedWaterSample({ label: "post-patch", patchedSatRoot: PATCH_SAT_OUT, jobsList });
  console.log(`patched   ${PATCH_SAT_OUT}`);
  console.log("Inspect patched satellite tiles in PATCH_SAT_OUT for defects, then pass RENDER_SAT_ROOT=" + PATCH_SAT_OUT + " to the renderer.");
}

function fail(code, message) {
  console.error(`[preflight] ${message}`);
  process.exit(code);
}

function isLocal(spec) { return Boolean(spec) && !spec.startsWith("r2:"); }

if (!fs.existsSync(JOBS_PATH)) fail(2, `jobs file not found: ${JOBS_PATH}`);
let jobs;
try {
  jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));
} catch (err) {
  fail(2, `jobs file is not readable JSON: ${JOBS_PATH} (${err.message})`);
}
if (!Array.isArray(jobs) || jobs.length === 0) fail(2, `jobs file is empty: ${JOBS_PATH}`);
if (!fs.existsSync(SAT_ROOT)) fail(2, `SAT_ROOT not found: ${SAT_ROOT}`);
if (!MASK_PM) {
  fail(2, "no SATELLITE_WATER_MASK_PM. Without the verified mask no cell can be water-verified, so every cell would fail closed. Supply it or do not render this city.");
}
if (isLocal(MASK_PM) && !fs.existsSync(MASK_PM)) fail(2, `satellite water mask not found: ${MASK_PM}`);
if (!VECTOR_PM) {
  fail(2, "no VECTOR_PM. Every cell would fail G0-no-vector-tile. Supply the city vector PMTiles.");
}
if (isLocal(VECTOR_PM) && !fs.existsSync(VECTOR_PM)) fail(2, `vector PMTiles not found: ${VECTOR_PM}`);

const styleSync = verifyStyleRefsSync({ repoRoot: path.resolve(SCRIPTS_DIR, "..") });
if (!styleSync.ok) {
  const details = styleSync.mismatches.map((m) => `  - ${m.file}: ${m.detail}`).join("\n");
  fail(
    2,
    `style-refs-sync FAILED (${styleSync.mismatches.length} mismatch(es) across ${styleSync.activeRoots.join(", ")}):\n${details}\nSync *_ref*.jpg across imageschedule, imageschedule2, and artwork (or set ALLOW_STYLE_REF_DRIFT=1).`
  );
}
console.log(`[preflight] style-refs-sync PASS: ${styleSync.checkedCount} ref(s) verified across ${styleSync.activeRoots.length || 1} root(s)`);

if (PATCHED_SAT_PMTILES || PATCHED_SAT_ROOT || RENDER_SAT_ROOT) {
  await enforcePatchedWaterSample({
    label: "pre-render-input",
    patchedPmtiles: PATCHED_SAT_PMTILES,
    patchedSatRoot: PATCHED_SAT_ROOT || RENDER_SAT_ROOT,
    jobsList: jobs,
  });
} else if (!PATCH_SAT_OUT && !ALLOW_UNPATCHED_SATELLITE) {
  fail(
    2,
    "no PATCHED_SAT_PMTILES, PATCHED_SAT_ROOT, RENDER_SAT_ROOT, or PATCH_SAT_OUT set. Must sample patched PMTiles/dir for >=3 patched water tiles and >=3 patched forest tiles before commencing any paid AI render run (set ALLOW_UNPATCHED_SATELLITE=1 only for non-render tests)."
  );
}

console.log("=== gate stage 1: preflight (no credit is spent) ===");
console.log(`jobs      ${JOBS_PATH} (${jobs.length} cell(s))`);
console.log(`satellite ${SAT_ROOT}`);
console.log(`vector    ${VECTOR_PM}`);
console.log(`mask      ${MASK_PM}`);
console.log(`artifact  ${PREFLIGHT_OUT}`);

const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, "preflight_cells.mjs")], {
  stdio: "inherit",
  env: { ...process.env, JOBS_PATH, SAT_ROOT, PREFLIGHT_OUT, VECTOR_PM, SATELLITE_WATER_MASK_PM: MASK_PM },
});

child.on("exit", async (code) => {
  // The artifact is written before the stage fails closed, so it is read on the
  // failure path too: a cell rejected by the water-claim agreement gate is
  // exactly the cell the owner needs named, and that rejection IS the failure.
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(PREFLIGHT_OUT, "utf8")); } catch { /* reported below */ }
  if (code !== 0) {
    console.error("");
    console.error(`[preflight] stage 1 exited ${code}. Nothing was rendered and nothing was spent.`);
    if (doc && Array.isArray(doc.cells)) {
      console.error(`[preflight] gates     G1 urban ${GATE_LIMITS.g1MinUrban} / forest ${GATE_LIMITS.g1MinForest} | water-claim off-class limit ${GATE_LIMITS.maxWaterClaimOffClass}`);
      const failed = doc.cells.filter((c) => c.preflightOk !== true);
      console.error(`[preflight] failed    ${failed.length} cell(s) failed closed`);
      for (const c of failed) console.error(`[preflight]           ${c.tileId}: ${(c.failures || []).join("; ")}`);
      const mudCount = doc.cells.filter((c) => c.hasMudflatWater === true).length;
      console.log(`[preflight] mudflat   ${mudCount} cell(s) with verified brown-green shallow mudflat water (rendered as brown-green water tiles in FLUX)`);
    }
    console.error(`[preflight] read ${PREFLIGHT_OUT.replace(/\.json$/i, "")}-report.md for the per-cell reasons.`);
    if (PATCH_ON_PARTIAL) await runSatellitePatchIfConfigured(doc, jobs);
    process.exit(code === null ? 1 : code);
  }
  if (!doc || !Array.isArray(doc.cells)) {
    console.error(`[preflight] artifact missing or unreadable after a clean exit: ${PREFLIGHT_OUT}`);
    process.exit(2);
  }
  const modes = {};
  const classes = {};
  let ok = 0;
  let skipFlux = 0;
  for (const c of doc.cells) {
    if (c.preflightOk) ok++;
    if (c.skipFlux) skipFlux++;
    modes[c.mode] = (modes[c.mode] || 0) + 1;
    classes[c.promptClass] = (classes[c.promptClass] || 0) + 1;
  }
  console.log("");
  console.log("=== stage 1 complete ===");
  console.log(`version   ${doc.preflightVersion}`);
  console.log(`cells     ${doc.cells.length} (cleared ${ok}, skip-FLUX ${skipFlux})`);
  console.log(`modes     ${JSON.stringify(modes)}`);
  console.log(`classes   ${JSON.stringify(classes)}`);
  // The gate set that judged this run, printed with the artifact so the two
  // are always read together.
  console.log(`gates     G1 urban ${GATE_LIMITS.g1MinUrban} / forest ${GATE_LIMITS.g1MinForest} | water-claim off-class limit ${GATE_LIMITS.maxWaterClaimOffClass} | source/verified water disagreement limit ${GATE_LIMITS.maxSourceWaterDisagreement}`);
  const claimFails = doc.cells.filter((c) => ((c.sourceGates && c.sourceGates.failures) || []).some((f) => f.startsWith("S7-water-claim-off-class")));
  console.log(`claim     ${claimFails.length} cell(s) rejected by the water-claim agreement gate (S7)`);
  for (const c of claimFails) console.log(`          ${c.tileId}: ${(c.sourceGates.failures || []).join("; ")}`);
  // S8: the source classification contradicted the verified water claim. This is
  // the gate that would have caught the 11 Dec run, whose source map read 0.5%
  // water against a verified 29.9% and routed the whole set as dry land.
  const sourceFails = doc.cells.filter((c) => ((c.sourceGates && c.sourceGates.failures) || []).some((f) => f.startsWith("S8-source-water-disagrees")));
  console.log(`source    ${sourceFails.length} cell(s) rejected by the source/verified water agreement gate (S8)`);
  for (const c of sourceFails) console.log(`          ${c.tileId}: ${(c.sourceGates.failures || []).join("; ")}`);
  const mudCount = doc.cells.filter((c) => c.hasMudflatWater === true).length;
  console.log(`mudflat   ${mudCount} cell(s) with verified brown-green shallow mudflat water (rendered as brown-green water tiles in FLUX)`);
  if (doc.summary && doc.summary.estimatedCostUsd != null) {
    console.log(`estimate  $${doc.summary.estimatedCostUsd} printed estimate for the next stage, not an invoice`);
  }
  console.log(`artifact  ${PREFLIGHT_OUT}`);
  console.log(`report    ${PREFLIGHT_OUT.replace(/\.json$/i, "")}-report.md`);
  console.log("");
  console.log("Next: the renderer needs PREFLIGHT_PATH=" + PREFLIGHT_OUT + " and refuses to spend without it.");
  await runSatellitePatchIfConfigured(doc, jobs);
});
