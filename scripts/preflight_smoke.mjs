#!/usr/bin/env node
// Smoke tests for the preflight policy. No network, no sharp, no model.
//
// Each of the five defect classes found in artwork v1-v5 gets at least one
// fixture that must be rejected and one that must be accepted. If this file
// fails, the generation workflow is unsafe: do not dispatch a paid run.

import {
  PREFLIGHT_VERSION,
  SAT_MIN_CONFIDENT_FRAC,
  FULL_BLEED_CLAUSE,
  DEFECT_CLASS_RULES,
  auditPrompt,
  classesCoveredByFailures,
  classifyAspect,
  estimateCostUsd,
  evaluateConditioning,
  evaluatePreflightCell,
  promptClassFor,
  routeMode,
  ruleIdsForFailures,
} from "./lib/preflight.mjs";
import { PROMPTS_BY_CLASS, buildCellPrompt, retryPrefix } from "./lib/prompts.mjs";

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = "") {
  if (cond) { pass++; return; }
  fail++;
  failures.push(`${name}${detail ? " — " + detail : ""}`);
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function hasFailure(name, list, prefix) {
  ok(name, (list || []).some((f) => String(f).startsWith(prefix)), `want ${prefix}*; got ${JSON.stringify(list)}`);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STYLES = ["isometric", "studioghibli", "cyberpunk", "sinosphere", "rainforest"];

const landCell = (over = {}) => ({
  tileId: "z14/13381/7148",
  saveAs: "hongkong-z14-13381-7148-isometric.jpg",
  style: "isometric",
  cellPath: "hongkong-z14-13381-7148-isometric.jpg",
  picture1: "hongkong-z14-13381-7148-satellite-ref.jpg",
  picture2: "isometric_ref_16x9.jpg",
  picture2TileId: "",
  cellTileId: "z14/13381/7148",
  pictures: 2,
  picture2Width: 1024,
  picture2Height: 576,
  satPresent: true,
  satConfidentFrac: 0.55,
  satContrast: 21,
  vectorContrast: 14,
  vectorPresent: true,
  waterFraction: 0,
  waterFractionVerified: true,
  waterMaskProvenance: "satellite water mask intersected with OSM kind=ocean",
  hasBridgesOverWater: false,
  satCover: { forestFrac: 0.1, builtFrac: 0.5, waterFrac: 0 },
  requestedMode: "land",
  ...over,
});

const waterCell = (fraction, over = {}) => landCell({
  tileId: "z14/13386/7150",
  saveAs: "hongkong-z14-13386-7150-isometric.jpg",
  cellPath: "hongkong-z14-13386-7150-isometric.jpg",
  cellTileId: "z14/13386/7150",
  picture1: "hongkong-z14-13386-7150-satellite-ref.jpg",
  waterFraction: fraction,
  requestedMode: "water",
  satConfidentFrac: 0.8,
  satCover: { forestFrac: 0, builtFrac: 0.02, waterFrac: 0.95 },
  ...over,
});

// ---------------------------------------------------------------------------
// 1. ocean — W1/W2/W3
// ---------------------------------------------------------------------------

{
  const v = evaluatePreflightCell(landCell());
  eq("clean land cell passes", v.preflightOk, true);
  eq("clean land cell mode", v.mode, "land");
  eq("clean land cell prompt class", v.promptClass, "LAND");

  const unverifiedWater = evaluatePreflightCell(landCell({ requestedMode: "water", waterFraction: 0.8, waterFractionVerified: false, waterMaskProvenance: "" }));
  eq("ocean: unverified water request falls back to land", unverifiedWater.mode, "land");
  eq("ocean: unverified water cannot allow water", unverifiedWater.allowWater, false);
  ok("ocean: unverified water is recorded as a warning", unverifiedWater.warnings.some((w) => w.startsWith("W1")));

  const canalMask = evaluatePreflightCell(waterCell(0.7, { nonOceanWaterContribution: true }));
  hasFailure("ocean: canal/river contribution rejected", canalMask.failures, "W2-non-open-sea");
  eq("ocean: canal cell fails closed", canalMask.preflightOk, false);

  const kinds = evaluatePreflightCell(waterCell(0.7, { waterMaskKinds: ["ocean", "canal"] }));
  hasFailure("ocean: non-ocean kind in mask rejected", kinds.failures, "W2-non-ocean-kinds");

  const colourInference = evaluatePreflightCell(waterCell(0.7, { waterFractionSource: "brightness-threshold" }));
  hasFailure("ocean: colour-threshold fraction rejected", colourInference.failures, "W2-water-fraction-source");

  // verified open sea is legal and routes to water
  const sea = evaluatePreflightCell(waterCell(0.55));
  eq("ocean: verified 55% routes to water", sea.mode, "water");
  eq("ocean: verified 55% prompt class", sea.promptClass, "WATER_STYLE");
  eq("ocean: verified 55% does not skip FLUX", sea.skipFlux, false);

  const heavy = evaluatePreflightCell(waterCell(0.75));
  eq("ocean: 75% uses building-free prompt", heavy.promptClass, "WATER_ONLY");

  const pure = evaluatePreflightCell(waterCell(0.95));
  eq("ocean: 95% skips FLUX", pure.skipFlux, true);
  eq("ocean: 95% render path", pure.renderPath, "neighbour-sampled-water-plate");
  eq("ocean: 95% costs nothing", pure.estimatedCalls, 0);

  const bridged = evaluatePreflightCell(waterCell(0.95, { hasBridgesOverWater: true }));
  eq("ocean: pure sea with a real bridge does not skip FLUX", bridged.skipFlux, false);
}

// ---------------------------------------------------------------------------
// 2. water — W4/W5/W6
// ---------------------------------------------------------------------------

{
  // W5: water words in an inland prompt are the measured fake-teal-patch cause
  const dirtyLand = auditPrompt({ promptClass: "LAND", prompt: `Draw the city and the ocean. ${FULL_BLEED_CLAUSE}` });
  ok("water: LAND prompt with a water word rejected", !dirtyLand.ok);
  hasFailure("water: W5 rule id", dirtyLand.failures, "W5-water-word");

  // W6: building words in a >=70% water prompt invented an island in Kowloon Bay
  const dirtyWater = auditPrompt({ promptClass: "WATER_ONLY", prompt: `Draw calm open sea plus towers and houses. ${FULL_BLEED_CLAUSE}` });
  hasFailure("water: WATER_ONLY prompt with buildings rejected", dirtyWater.failures, "W6-land-object");

  // The bridge sentence may only be exempted when the bridge is verified.
  const bridgePrompt = buildCellPrompt({ style: "isometric", promptClass: "WATER_ONLY", mode: "water", waterPctLabel: "75.0%", bridgesLabel: "yes" });
  hasFailure("water: unverified bridge clause still rejected", auditPrompt({ promptClass: "WATER_ONLY", prompt: bridgePrompt }).failures, "W6-land-object");
  const verifiedBridge = auditPrompt({ promptClass: "WATER_ONLY", prompt: bridgePrompt, bridgesOverWaterVerified: true });
  ok("water: verified bridge clause permitted", verifiedBridge.ok, verifiedBridge.failures.join(","));
  ok("water: verified bridge exemption is recorded", verifiedBridge.warnings.includes("W6-bridge-clause-permitted-verified"));

  // every real prompt for every style and class must be clean
  for (const style of STYLES) {
    for (const cls of Object.keys(PROMPTS_BY_CLASS)) {
      const prompt = buildCellPrompt({ style, promptClass: cls, mode: cls === "LAND" ? "land" : "water", waterPctLabel: "72.0%", bridgesLabel: "no" });
      const a = auditPrompt({ promptClass: cls, prompt });
      ok(`water: ${style}/${cls} prompt passes audit`, a.ok, a.failures.join(","));
      ok(`water: ${style}/${cls} prompt carries full-bleed`, prompt.includes(FULL_BLEED_CLAUSE));
    }
  }

  // routing table
  eq("water: 0.49 is land", routeMode({ requestedMode: "water", waterFraction: 0.49, waterFractionVerified: true, vectorPresent: true, satCover: {} }).mode, "land");
  eq("water: 0.50 is water", routeMode({ requestedMode: "land", waterFraction: 0.5, waterFractionVerified: true, vectorPresent: true, satCover: {} }).mode, "water");
  eq("water: 0.70 prompt class", promptClassFor({ mode: "water", waterFraction: 0.7 }), "WATER_ONLY");
  eq("water: 0.69 prompt class", promptClassFor({ mode: "water", waterFraction: 0.69 }), "WATER_STYLE");
  eq("water: forest has no water allowance", routeMode({ requestedMode: "land", waterFraction: 0, waterFractionVerified: true, vectorPresent: true, satCover: { forestFrac: 0.9, builtFrac: 0.01 } }).allowWater, false);

  // retry prefixes never introduce the opposite noun set
  for (const cls of Object.keys(PROMPTS_BY_CLASS)) {
    const p = `${retryPrefix({ promptClass: cls })} ${buildCellPrompt({ style: "isometric", promptClass: cls, mode: "land", waterPctLabel: "0.0%", bridgesLabel: "no" })}`;
    ok(`water: ${cls} retry keeps the audit clean`, auditPrompt({ promptClass: cls, prompt: p }).ok, auditPrompt({ promptClass: cls, prompt: p }).failures.join(","));
  }
}

// ---------------------------------------------------------------------------
// 3. defect — G0/G1/C1
// ---------------------------------------------------------------------------

{
  const noSat = evaluatePreflightCell(landCell({ satPresent: false }));
  hasFailure("defect: no satellite tile rejected", noSat.failures, "G0-no-satellite");

  const noVec = evaluatePreflightCell(landCell({ vectorPresent: false }));
  hasFailure("defect: no vector tile rejected", noVec.failures, "G0-no-vector");

  const placeholder = evaluatePreflightCell(landCell({ satConfidentFrac: 0.05 }));
  hasFailure("defect: uninformative satellite rejected", placeholder.failures, "G0-satellite-uninformative");
  ok(`defect: confident threshold is ${SAT_MIN_CONFIDENT_FRAC}`, SAT_MIN_CONFIDENT_FRAC === 0.2);

  const noPicture1 = evaluatePreflightCell(landCell({ picture1: null, satFile: null }));
  hasFailure("defect: missing ground-truth picture rejected", noPicture1.failures, "C1-no-ground-truth");

  const wrongOrder = evaluatePreflightCell(landCell({ picture1IsGroundTruth: false }));
  hasFailure("defect: picture1 must be ground truth", wrongOrder.failures, "C1-picture1-is-not-ground-truth");
}

// ---------------------------------------------------------------------------
// 4. fog-borders — F1/F2/F3
// ---------------------------------------------------------------------------

{
  eq("fog: aspect of 1024x1024", classifyAspect(1024, 1024), "1:1");
  eq("fog: aspect of 1024x576", classifyAspect(1024, 576), "16:9");

  const square = evaluatePreflightCell(landCell({ picture2Width: 1024, picture2Height: 1024 }));
  hasFailure("fog: 1:1 style reference rejected", square.failures, "F1-style-ref-aspect-1:1");

  const wide = evaluatePreflightCell(landCell({ picture2Width: 1024, picture2Height: 576 }));
  ok("fog: 16:9 style reference accepted", wide.preflightOk, wide.failures.join(","));

  const noClause = auditPrompt({ promptClass: "LAND", prompt: "Draw the city." });
  hasFailure("fog: missing full-bleed clause rejected", noClause.failures, "F2-missing-full-bleed");

  const thirdPicture = evaluatePreflightCell(landCell({ pictures: 3 }));
  hasFailure("fog: third picture rejected", thirdPicture.failures, "F3-picture-count");
}

// ---------------------------------------------------------------------------
// 5. pasted-block — F4/F5/F6
// ---------------------------------------------------------------------------

{
  const selfRef = evaluatePreflightCell(landCell({ picture2: "hongkong-z14-13381-7148-isometric.jpg" }));
  hasFailure("pasted: style reference is the cell rejected", selfRef.failures, "F4-style-ref-is-the-cell");

  const queued = evaluatePreflightCell(landCell({
    cellTileId: "z14/13381/7148",
    picture2TileId: "z14/13381/7148",
    defectQueue: ["z14/13381/7148"],
  }));
  hasFailure("pasted: queued-defect reference rejected", queued.failures, "F5-style-ref-is-a-queued-defect");

  const sheet = evaluateConditioning({ picture1: "a.jpg", picture2: "cyber_ref.jpg", picture2Width: 1024, picture2Height: 576, pictures: 2 });
  ok("pasted: global style sheet is recorded as a warning", sheet.warnings.some((w) => w.startsWith("F6-global-style-sheet")));
  ok("pasted: global style sheet at a wide aspect is not silently accepted without a note", sheet.warnings.length > 0);

  const squareSheet = evaluateConditioning({ picture1: "a.jpg", picture2: "cyber_ref_1x1.jpg", picture2Width: 1024, picture2Height: 1024, pictures: 2 });
  hasFailure("pasted: 1x1 global sheet rejected", squareSheet.failures, "F1-style-ref-aspect");
}

// ---------------------------------------------------------------------------
// 6. class coverage, versioning, cost
// ---------------------------------------------------------------------------

{
  for (const cls of ["ocean", "water", "defect", "fog-borders", "pasted-block"]) {
    ok(`coverage: ${cls} has rules`, Array.isArray(DEFECT_CLASS_RULES[cls]) && DEFECT_CLASS_RULES[cls].length > 0);
  }
  ok("coverage: rules map back to classes", classesCoveredByFailures(["W1-provenance-missing-or-wrong"]).includes("ocean"));
  ok("coverage: F1 maps to fog-borders", classesCoveredByFailures(["F1-style-ref-aspect-1:1-clones-layout"]).includes("fog-borders"));
  ok("coverage: F4 maps to pasted-block", classesCoveredByFailures(["F4-style-ref-is-the-cell"]).includes("pasted-block"));
  eq("coverage: rule id extraction", JSON.stringify(ruleIdsForFailures(["W2-x", "G0-y"])), JSON.stringify(["G0", "W2"]));
  ok("version: preflight version is set", typeof PREFLIGHT_VERSION === "string" && PREFLIGHT_VERSION.startsWith("preflight-"));
  eq("cost: 10 cells with 19% retry overhead", estimateCostUsd(10), +(10 * 0.00162 * 1.19).toFixed(4));
  eq("cost: zero cells is free", estimateCostUsd(0), 0);
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

console.log(`preflight-smoke: ${pass} passed, ${fail} failed`);
if (fail) {
  for (const f of failures) console.error("  FAIL " + f);
  process.exit(1);
}
