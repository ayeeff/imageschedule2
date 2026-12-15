#!/usr/bin/env node
// Smoke tests for the render gates that decide whether a finished render is
// promoted. No network, no sharp, no model.
//
// G18 exists because G12 could not tell a smoothed shoreline from a landmass
// painted over open water: the Hong Kong sinosphere cell 14/13370/7133 scored
// droppedWaterFrac 0.406 (inside the 0.45 limit) while a verified-water
// quadrant was rendered as forest and temples. Measured on that set, the good
// cells score 0.000-0.014 deep-dropped and the two defects score 0.134 and
// 0.204. If this file fails, a render with cratered open water can pass again.

import {
  KIND_FOREST,
  KIND_TERRAIN,
  KIND_WATER,
  measureWaterDisplacement,
} from "./lib/cover_classify.mjs";
import { GATE_LIMITS, evaluateRenderGates, rendererFixableFailures } from "./lib/render_gates.mjs";
import { retryPrefix } from "./lib/prompts.mjs";

const GRID = 64;
const N = GRID * GRID;

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = "") {
  if (cond) { pass++; return; }
  fail++;
  failures.push(`${name}${detail ? " - " + detail : ""}`);
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function hasGate(name, list, prefix) {
  ok(name, (list || []).some((f) => String(f).startsWith(prefix)), `want ${prefix}*; got ${JSON.stringify(list)}`);
}
function lacksGate(name, list, prefix) {
  ok(name, !(list || []).some((f) => String(f).startsWith(prefix)), `reject ${prefix}*; got ${JSON.stringify(list)}`);
}

// A source mask: everything left of `edge` is verified open water.
function sourceWater(edge) {
  const m = new Uint8Array(N);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) m[y * GRID + x] = x < edge ? 255 : 0;
  return m;
}
// A render classification: water only where inWater(x, y).
function renderKinds(inWater) {
  const k = new Uint8Array(N);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      k[y * GRID + x] = inWater(x, y) ? KIND_WATER : (y < 32 ? KIND_FOREST : KIND_TERRAIN);
    }
  }
  return k;
}

// ---------------------------------------------------------------------------
// 1. measureWaterDisplacement
// ---------------------------------------------------------------------------

{
  const src = sourceWater(32);

  // Shoreline smoothing: the render trims one block off the water edge. It may
  // not be called invented land.
  const trimmed = measureWaterDisplacement(src, renderKinds((x) => x < 31));
  ok("trim: measurement exists", trimmed !== null);
  ok("trim: some water is dropped", trimmed.droppedWaterFrac > 0, JSON.stringify(trimmed));
  eq("trim: nothing is deep-dropped", trimmed.deepDroppedWaterFrac, 0);
  ok("trim: max distance stays at the shoreline", trimmed.maxDistanceBlocks <= 1, `max=${trimmed.maxDistanceBlocks}`);

  // The defect: the top-left water quadrant is painted as forest, while the
  // render keeps water only in the bottom-left corner.
  const cratered = measureWaterDisplacement(src, renderKinds((x, y) => x < 10 && y >= 32));
  ok("crater: deep-dropped share of the claim is large", cratered.deepDroppedWaterFrac > 0.10, `${cratered.deepDroppedWaterFrac}`);
  ok("crater: the loss is far from the render water", cratered.maxDistanceBlocks > 4, `max=${cratered.maxDistanceBlocks}`);
  ok("crater: one contiguous region is named", cratered.largestDroppedComponentFrac > 0.1, `${cratered.largestDroppedComponentFrac}`);
  ok("crater: share of the claim, not of the tile", Math.abs(cratered.deepDroppedWaterFrac - cratered.deepDroppedWaterBlocks / cratered.sourceWaterBlocks) < 1e-12);

  // No water at all in the render: the whole claim is gone.
  const dry = measureWaterDisplacement(src, renderKinds(() => false));
  ok("dry: whole claim is deep-dropped", dry.deepDroppedWaterFrac > 0.99, `${dry.deepDroppedWaterFrac}`);
  eq("dry: dropped share is 1", dry.droppedWaterFrac, 1);

  // A tiny speck measures 1.0 by construction, which is why the gate carries a
  // minimum claim size. The measure reports it; the gate must not act on it.
  const speck = new Uint8Array(N);
  speck[0] = 4;
  const speckResult = measureWaterDisplacement(speck, renderKinds(() => false));
  eq("speck: one block is the whole claim", speckResult.sourceWaterBlocks, 1);

  // Missing maps are reported, not guessed.
  eq("missing map: null", measureWaterDisplacement(null, renderKinds(() => true)), null);
}

// ---------------------------------------------------------------------------
// 2. G18 through evaluateRenderGates
// ---------------------------------------------------------------------------

function gateCase(compare, over = {}) {
  return evaluateRenderGates({
    tileId: "z14/13370/7133",
    mode: "land",
    promptClass: "WATER_STYLE",
    waterFraction: 0.20649337768554688,
    waterFractionVerified: true,
    waterMaskProvenance: "satellite water mask intersected with OSM kind=ocean",
    satCover: { builtFrac: 0.116, forestFrac: 0.148, waterFrac: 0.26 },
    genCover: { builtFrac: 0.085, forestFrac: 0.72, waterFrac: 0.217 },
    cSat: 0.5,
    cRef: 0.1,
    g1Min: 0.12,
    compare: {
      flattenedFrac: 0.09,
      inventedSeaFrac: 0.07,
      droppedWaterFrac: 0.31,
      builtOnWaterFrac: 0.08,
      builtOnWaterWarmFrac: 0.08,
      ...compare,
    },
    ...over,
  });
}

{
  // The real good cells: this must pass.
  const good = gateCase({ deepDroppedWaterFrac: 0.026, sourceWaterBlocks: 2196, maxDistanceBlocks: 6, largestDroppedComponentFrac: 0.06 });
  eq("gate: faithful coastal render passes", good.ok, true);
  lacksGate("gate: good render has no G18", good.failures, "G18");

  // The real 14/13370/7133 measurement.
  const bad = gateCase({ deepDroppedWaterFrac: 0.204, sourceWaterBlocks: 889, maxDistanceBlocks: 34, largestDroppedComponentFrac: 0.056 });
  eq("gate: cratered open water fails", bad.ok, false);
  hasGate("gate: defect names G18", bad.failures, "G18-deep-dropped-water:0.204");

  // The other real defect (14/13372/7136) that squeaked under G12.
  const other = gateCase({ deepDroppedWaterFrac: 0.217, sourceWaterBlocks: 2531, maxDistanceBlocks: 20, largestDroppedComponentFrac: 0.121 });
  eq("gate: second cratered tile fails", other.ok, false);
  hasGate("gate: second defect names G18", other.failures, "G18-deep-dropped-water:0.217");

  // A speck of verified water cannot fail a cell on its own.
  const speckCell = gateCase({ deepDroppedWaterFrac: 1, sourceWaterBlocks: 1 }, { waterFraction: 0.001 });
  eq("gate: one-block claim is not gated", speckCell.ok, true);
  lacksGate("gate: speck has no G18", speckCell.failures, "G18");

  // G12 still catches gross loss, G18 catches the displaced part.
  const dropped = gateCase({ droppedWaterFrac: 0.5, deepDroppedWaterFrac: 0.01, sourceWaterBlocks: 889 });
  hasGate("gate: G12 still applies", dropped.failures, "G12-dropped-water");

  // A dry cell has no verified water, so neither water gate applies.
  const dry = gateCase({ deepDroppedWaterFrac: 0.9, droppedWaterFrac: 0.9 }, { waterFraction: 0, genCover: { builtFrac: 0.085, forestFrac: 0.72, waterFrac: 0 } });
  eq("gate: dry cell ignores G18", dry.ok, true);

  // Pure open sea is covered by G9 and the plate; the positional gates stay off.
  const plate = evaluateRenderGates({
    tileId: "z14/13366/7135",
    mode: "water",
    waterFraction: 0.95,
    waterFractionVerified: true,
    pureOpenSea: true,
    deterministicPlate: true,
    visualInspectionApproved: true,
    satCover: { builtFrac: 0.02 },
    genCover: { builtFrac: 0, forestFrac: 0, waterFrac: 1 },
    cSat: 0.5,
    cRef: 0.1,
    compare: { deepDroppedWaterFrac: 0.9, droppedWaterFrac: 0.9, builtOnWaterFrac: 0.9 },
  });
  eq("gate: deterministic plate is not positionally gated", plate.ok, true);

  eq("limit: calibrated at 10% of the claim", GATE_LIMITS.maxDeepDroppedWaterFrac, 0.10);
  eq("limit: distance is 4 blocks", GATE_LIMITS.deepDroppedWaterDistanceBlocks, 4);
  eq("limit: claim floor is 64 blocks", GATE_LIMITS.deepDroppedWaterMinClaimBlocks, 64);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 3. The retry prefix names the failure that is being re-rendered
// ---------------------------------------------------------------------------

{
  const generic = retryPrefix({ promptClass: "WATER_STYLE" });
  ok("retry: a clean first attempt keeps the class prefix", generic.startsWith("COASTLINE LOCK"), generic);

  const g18 = retryPrefix({ promptClass: "WATER_STYLE", failures: ["G18-deep-dropped-water:0.204>0.1"] });
  ok("retry: G18 restates the water that was replaced", /open water/i.test(g18) && /forest/i.test(g18), g18);
  eq("retry: G18 is not the class prefix", g18 !== generic, true);

  const g12 = retryPrefix({ promptClass: "WATER_STYLE", failures: ["G12-dropped-water:0.672>0.45"] });
  ok("retry: G12 restates dropped water", /dropped/i.test(g12), g12);

  const g11 = retryPrefix({ promptClass: "WATER_ONLY", failures: ["G11-built-on-water-warm:0.224>0.18"] });
  ok("retry: G11 forbids structure on water", /NO STRUCTURES ON WATER/.test(g11), g11);

  // G18 outranks the others when both fire, so the water loss is named.
  const both = retryPrefix({ promptClass: "COASTAL", failures: ["G11-built-on-water:0.3>0.25", "G18-deep-dropped-water:0.2>0.1"] });
  ok("retry: G18 outranks G11 when both fire", both === g18, both);
}

// ---------------------------------------------------------------------------
// 4. Human-only failures do not consume paid retries
// ---------------------------------------------------------------------------

{
  eq("retry-budget: a clean cell has nothing left", rendererFixableFailures([]).length, 0);
  eq("retry-budget: visual-inspection alone is human-only", rendererFixableFailures(["visual-inspection"]).length, 0);
  eq(
    "retry-budget: rendererGateOk caused by it is human-only too",
    rendererFixableFailures(["visual-inspection", "rendererGateOk"]).length,
    0,
  );
  const real = rendererFixableFailures(["visual-inspection", "G18-deep-dropped-water:0.204>0.1"]);
  eq("retry-budget: a real failure still buys a retry", real.length, 1);
  ok("retry-budget: the real failure is named", real[0].startsWith("G18"), JSON.stringify(real));
  // The water policy reports rendererGateOk because of the human flag; that must
  // not read as a render defect either.
  eq(
    "retry-budget: water-policy aggregate is human-only",
    rendererFixableFailures(["rendererGateOk", "visual-inspection"]).length,
    0,
  );
}

console.log(`render-gate-smoke: ${pass} passed, ${fail} failed`);
if (fail) {
  for (const f of failures) console.error("  FAIL " + f);
  process.exit(1);
}
