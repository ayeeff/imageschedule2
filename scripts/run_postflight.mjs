#!/usr/bin/env node
// scripts/run_postflight.mjs
//
// One command for gate stage 2: pair every render with its satellite baseline,
// replay the complete render gate set against the preflight maps, and write the
// report and the ledger. Thin wrapper around scripts/post_render_verify.mjs: it
// validates the inputs, derives CITY/STYLE from the render file names when they
// are not set, runs the stage, and prints the verdict. It never renders, never
// calls a model, and never repairs a rejected render.
//
// It also reports the gate set that judged the run, including the
// water-claim agreement gate (G16): a render is never accepted for a cell
// whose verified water claim the imagery does not support.
//
// Inputs (env):
//   RENDER_DIR        directory holding the rendered tiles (required)
//   PREFLIGHT_PATH    preflight artifact the gates compare against (required)
//   SAT_ROOT          per-cell satellite reference JPEGs (or SAT_PMTILES)
//   POST_ROOT         where pairs, sheets, report and ledger land
//                    (default: <parent of RENDER_DIR>/post-gates)
//   CITY, STYLE       default: derived from the render file names
//   REF               style reference image used by the G7 comparison
//   SAT_PMTILES       optional local <city>-satellite.pmtiles
//   POST_NO_FIELDS    "1" skips the global field passes (default "1")
//   POST_AI_TILES_PATH optional manifest of the cells a run actually generated
//
// Exit codes: 0 every cell passed, 1 at least one cell was rejected, 2 inputs missing.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { GATE_LIMITS } from "./lib/render_gates.mjs";
import { PREFLIGHT_VERSION } from "./lib/preflight.mjs";
import { MIN_PATCHED_WATER_TILES, MIN_PATCHED_FOREST_TILES, verifyPatchedWaterTiles } from "./lib/patched_sat_gate.mjs";

const SCRIPTS_DIR = import.meta.dirname;
const RENDER_DIR = process.env.RENDER_DIR ? path.resolve(process.env.RENDER_DIR) : "";
const PREFLIGHT_PATH = process.env.PREFLIGHT_PATH ? path.resolve(process.env.PREFLIGHT_PATH) : "";
const SAT_ROOT = process.env.SAT_ROOT ? path.resolve(process.env.SAT_ROOT) : "";
const PATCHED_SAT_ROOT = process.env.PATCHED_SAT_ROOT ? path.resolve(process.env.PATCHED_SAT_ROOT) : "";
const PATCHED_SAT_PMTILES = process.env.PATCHED_SAT_PMTILES || process.env.SAT_PATCHED_PMTILES || "";
const MIN_PATCHED_WATER = Math.max(1, Number(process.env.MIN_PATCHED_WATER_TILES || MIN_PATCHED_WATER_TILES));
const MIN_PATCHED_FOREST = Math.max(0, Number(process.env.MIN_PATCHED_FOREST_TILES ?? MIN_PATCHED_FOREST_TILES));
const SAT_PMTILES = process.env.SAT_PMTILES || "";

function fail(code, message) {
  console.error(`[postflight] ${message}`);
  process.exit(code);
}

if (!RENDER_DIR) fail(2, "RENDER_DIR is required (the directory holding the rendered tiles).");
if (!fs.existsSync(RENDER_DIR)) fail(2, `render dir not found: ${RENDER_DIR}`);
if (!PREFLIGHT_PATH) {
  fail(2, "PREFLIGHT_PATH is required. Without the preflight artifact the positional gates have no source maps to compare against, so the stage cannot judge anything.");
}
if (!fs.existsSync(PREFLIGHT_PATH)) fail(2, `preflight artifact not found: ${PREFLIGHT_PATH}`);
if (!SAT_ROOT && !SAT_PMTILES) {
  fail(2, "no satellite baseline: set SAT_ROOT (per-cell satellite-reference JPEGs) or SAT_PMTILES. A pair without a baseline is not a pair.");
}
if (PATCHED_SAT_ROOT && SAT_ROOT && PATCHED_SAT_ROOT === SAT_ROOT) {
  fail(2, "SAT_ROOT must point to the untouched raw satellite baseline, never to PATCHED_SAT_ROOT.");
}

if (PATCHED_SAT_PMTILES || PATCHED_SAT_ROOT) {
  const res = await verifyPatchedWaterTiles({
    patchedPmtiles: PATCHED_SAT_PMTILES,
    patchedSatRoot: PATCHED_SAT_ROOT,
    rawSatRoot: SAT_ROOT,
    minPatched: MIN_PATCHED_WATER,
    minPatchedForest: MIN_PATCHED_FOREST,
  });
  if (!res.ok) {
    fail(
      2,
      `patched-sat-check FAILED: water=${res.found.length}/${res.minPatched}, forest=${res.foundForest.length}/${res.minPatchedForest} after checking ${res.checked} in ${res.source}` +
        (res.reason ? ` (${res.reason})` : "")
    );
  }
  const wList = res.found.map((x) => `${x.tileId}(w=${x.waterFrac})`).join(", ");
  const fList = res.foundForest.map((x) => `${x.tileId}(f=${x.forestFrac})`).join(", ");
  console.log(
    `[postflight] patched-sat-check PASS: water=${res.found.length}/${res.minPatched} [${wList}], forest=${res.foundForest.length}/${res.minPatchedForest} [${fList}] (checked ${res.checked}) in ${res.source}`
  );
}

// A stale artifact is not a warning. Stage 2 compares the render against the
// source maps that travel IN the artifact; an artifact from an older gate set
// carries maps those gates were never calibrated on. Measured 13 Dec 2026: a
// preflight-v1 artifact classified Hong Kong harbour as forest (0.5% water
// against a verified 29.9%), stage 2 ran anyway, and every cell failed with a
// generic "gate inputs missing" - a whole run reported against the wrong
// ground truth. Naming the mismatch is the difference between a diagnosis and
// a dead end.
let preflightDoc = null;
try { preflightDoc = JSON.parse(fs.readFileSync(PREFLIGHT_PATH, "utf8")); } catch { /* reported below */ }
if (!preflightDoc || !Array.isArray(preflightDoc.cells)) {
  fail(2, `preflight artifact is not readable JSON with a cells array: ${PREFLIGHT_PATH}`);
}
const pfVersion = preflightDoc.preflightVersion || "unversioned";
if (pfVersion !== PREFLIGHT_VERSION) {
  fail(2, `preflight artifact is ${pfVersion} but this stage requires ${PREFLIGHT_VERSION}. ` +
    "It predates the current gate set, so the source maps these gates compare against are not in it. " +
    "Re-run stage 1 (node scripts/run_preflight.mjs) for the same jobs file; never gate a render on a stale artifact.");
}

const renders = fs.readdirSync(RENDER_DIR, { withFileTypes: true })
  .filter((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name) && !/-pair\./i.test(e.name) && !/-field\./i.test(e.name))
  .map((e) => e.name);
if (!renders.length) fail(2, `no rendered tiles in ${RENDER_DIR}`);

// <city>-z14-<x>-<y>-<style>.jpg
function derive(name) {
  const m = /^(.*?)-z(\d+)-(\d+)-(\d+)-(.*)\.(jpe?g|png|webp)$/i.exec(name);
  return m ? { city: m[1].toLowerCase(), style: m[5].toLowerCase() } : null;
}
const first = derive(renders[0]);
const CITY = (process.env.CITY || (first && first.city) || "").toLowerCase();
const STYLE = (process.env.STYLE || (first && first.style) || "").toLowerCase();
if (!CITY || !STYLE) {
  fail(2, `cannot derive CITY/STYLE from ${renders[0]}; set CITY and STYLE explicitly.`);
}
const POST_ROOT = path.resolve(process.env.POST_ROOT || path.join(path.dirname(RENDER_DIR), "post-gates"));
const REPORT = path.join(POST_ROOT, `${CITY}-${STYLE}-post-report.json`);
const LEDGER = path.join(POST_ROOT, `${CITY}-${STYLE}-ledger.json`);

console.log("=== gate stage 2: postflight (no credit is spent, nothing is repaired) ===");
console.log(`renders   ${RENDER_DIR} (${renders.length} file(s))`);
console.log(`preflight ${PREFLIGHT_PATH} (${pfVersion})`);
console.log(`baseline  ${SAT_ROOT || SAT_PMTILES}`);
if (PATCHED_SAT_ROOT) console.log(`patched   ${PATCHED_SAT_ROOT} (input_image_0 only; gates scored against raw baseline)`);
console.log(`city/style ${CITY} / ${STYLE}`);
const APPLY_FIELDS = (process.env.POST_NO_FIELDS || "1") !== "1";
console.log(`fields    ${APPLY_FIELDS ? "apply and measure" : "measure only (POST_NO_FIELDS=1)"}`);
console.log(`artifacts ${POST_ROOT}`);

const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, "post_render_verify.mjs")], {
  stdio: "inherit",
  env: {
    ...process.env,
    RENDER_DIR,
    CITY,
    STYLE,
    SAT_ROOT,
    PREFLIGHT_PATH,
    POST_ROOT,
    POST_NO_FIELDS: APPLY_FIELDS ? "0" : "1",
  },
});

child.on("exit", (code) => {
  let report = null;
  try { report = JSON.parse(fs.readFileSync(REPORT, "utf8")); } catch { /* reported below */ }
  const summary = report && report.summary ? report.summary : null;
  console.log("");
  if (code === 0) {
    console.log("=== stage 2 complete: every verified cell passed ===");
  } else {
    console.error(`=== stage 2 rejected this run (exit ${code}) - the renders are withheld, never patched ===`);
  }
  if (summary) {
    console.log(`cells     ${summary.tiles} (passed ${summary.passed}, failed ${summary.failed})`);
    console.log(`classes   ${JSON.stringify(summary.byClass)}`);
    console.log(`water cells needing eyes ${summary.waterTiles}`);
    console.log(`gates     G1 urban ${GATE_LIMITS.g1MinUrban} / forest ${GATE_LIMITS.g1MinForest} | water-claim off-class limit ${GATE_LIMITS.maxWaterClaimOffClass}`);
    const claimFails = (report && Array.isArray(report.tiles) ? report.tiles : []).filter((t) => (t.gateFailures || []).some((f) => f.startsWith("G16-water-claim-off-class")));
    console.log(`claim     ${claimFails.length} cell(s) rejected by the water-claim agreement gate (G16)`);
    for (const t of claimFails) console.log(`          ${t.tileId}: ${(t.gateFailures || []).join("; ")}`);
  }
  console.log(`report    ${REPORT}`);
  console.log(`ledger    ${LEDGER}`);
  if (fs.existsSync(REPORT.replace(/\.json$/i, ".md"))) {
    console.log(`readable  ${REPORT.replace(/\.json$/i, ".md")}`);
  }
  if (summary && summary.passed > 0) {
    const repo = process.env.GITHUB_REPOSITORY || "ayeeff/imageschedule2";
    const ref = process.env.GITHUB_REF_NAME || "main";
    const runId = process.env.GITHUB_RUN_ID || "<run_id>";
    console.log("");
    console.log(`[postflight] SPLICE REQUIRED? ${summary.passed}/${summary.tiles} tile(s) passed Stage 2 for ${CITY}/${STYLE}.`);
    console.log(`[postflight] Ask the user whether to splice the gate-passed renders into R2 data/${CITY}-2d/${CITY}-${STYLE}.pmtiles (failed tiles are never spliced).`);
    console.log(`[postflight] Server-to-server GitHub runner splice ($0 API cost, automatic pre-patch R2 snapshot):`);
    console.log(`             gh workflow run splice-v6-renders-r2.yml --repo ${repo} --ref ${ref} -f city=${CITY} -f style=${STYLE} -f run_ids="${runId}" -f rescore_current_gates=1 -f build_z15_z16=1 -f dry_run=0`);
  }
  if (code !== 0) {
    console.error("");
    console.error("Failed cells are withheld and never spliced. Only gate-passed cells may be promoted via splice-v6-renders-r2.yml after user confirmation.");
    process.exit(code === null ? 1 : code);
  }
});
