#!/usr/bin/env node
// Smoke tests for post-render verification. No network, no model, no files.
//
// The 5% rule is a *measured* promise (artwork/agents.md section 18 rule 4), so
// this file builds a deliberately mis-matched synthetic mosaic - one water tile
// far too warm, one far too cold, one forest tile far too dark - and proves the
// global field pass brings every tile inside 5% hue and 5% contrast of the
// mosaic target. If this fails, the post-render stage cannot claim the rule.

import {
  FIELD_DEVIATION_MAX,
  TILE_CLASSES,
  applyFieldRgb,
  buildFieldMask,
  circularHueDistance,
  classifyTile,
  compareFieldToNeighbours,
  contrastDeviation,
  evaluatePostRender,
  fieldTarget,
  fullBleedStats,
  hueDeviation,
  isWaterClass,
  labelFor,
  measureFieldPixels,
  perspectiveStats,
  pixelIsForest,
  pixelIsStylizedWater,
  rgbToHue,
} from "./lib/post_render.mjs";

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = "") {
  if (cond) { pass++; return; }
  fail++;
  failures.push(`${name}${detail ? ": " + detail : ""}`);
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// ---------------------------------------------------------------------------
// Synthetic tile painter: a flat-ish field of one colour with deterministic
// texture, so contrast is real and measurement is stable.
// ---------------------------------------------------------------------------
function paint(width, height, base, { spread = 12, seed = 1 } = {}) {
  const data = Buffer.alloc(width * height * 3);
  let s = seed;
  for (let i = 0; i < width * height; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const jitter = ((s % 1000) / 1000 - 0.5) * 2 * spread;
    data[i * 3] = Math.max(0, Math.min(255, Math.round(base[0] + jitter)));
    data[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(base[1] + jitter)));
    data[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(base[2] + jitter)));
  }
  return { data, width, height };
}

// ---------------------------------------------------------------------------
// 1. Class routing
// ---------------------------------------------------------------------------

{
  eq("class: 0.95 verified water is PURE_SEA", classifyTile({ waterFraction: 0.95, waterFractionVerified: true }), TILE_CLASSES.PURE_SEA);
  eq("class: 0.80 is HEAVY_WATER", classifyTile({ waterFraction: 0.8, waterFractionVerified: true }), TILE_CLASSES.HEAVY_WATER);
  eq("class: 0.60 is COASTAL", classifyTile({ waterFraction: 0.6, waterFractionVerified: true }), TILE_CLASSES.COASTAL);
  eq("class: unverified water is never water", classifyTile({ waterFraction: 0.95, waterFractionVerified: false }), TILE_CLASSES.LAND_URBAN);
  eq("class: forest", classifyTile({ satCover: { forestFrac: 0.85, builtFrac: 0.01 } }), TILE_CLASSES.FOREST);
  eq("class: forest needs low built", classifyTile({ satCover: { forestFrac: 0.85, builtFrac: 0.2 } }), TILE_CLASSES.LAND_URBAN);
  ok("class: isWaterClass covers coastal", isWaterClass(TILE_CLASSES.COASTAL));
  ok("class: isWaterClass excludes forest", !isWaterClass(TILE_CLASSES.FOREST));

  eq("label: example row format", labelFor({ tileId: "14/13384/7150", tileClass: "PURE_SEA", waterFraction: 1 }), "14/13384/7150 PURE_SEA wf=1.00");
}

// ---------------------------------------------------------------------------
// 2. Hue / contrast maths
// ---------------------------------------------------------------------------

{
  eq("hue: pure red", rgbToHue(255, 0, 0), 0);
  eq("hue: pure green", rgbToHue(0, 255, 0), 120);
  eq("hue: pure blue", rgbToHue(0, 0, 255), 240);
  eq("hue: distance is circular", circularHueDistance(10, 350), 20);
  ok("hue: 18 degrees is 5% of the circle", Math.abs(hueDeviation(0, 18) - 0.05) < 1e-9);
  ok("contrast: 5% of a 20 spread is 1", Math.abs(contrastDeviation(21, 20) - 0.05) < 1e-9);
  ok("contrast: floor stops tiny spreads exploding", contrastDeviation(4.0, 0) === 1);
}

// ---------------------------------------------------------------------------
// 3. Field masks
// ---------------------------------------------------------------------------

{
  ok("mask: harbour teal is water", pixelIsStylizedWater(96, 150, 156));
  ok("mask: dark forest is not water", !pixelIsStylizedWater(40, 90, 60));
  ok("mask: foliage is forest", pixelIsForest(96, 134, 103));
  ok("mask: sea is not forest", !pixelIsForest(96, 150, 156));
  ok("mask: dark slate is not forest", !pixelIsForest(60, 64, 70));

  const m = measureFieldPixels(paint(64, 64, [96, 150, 156], { spread: 8 }).data, "water");
  ok("measure: water tile reports its own hue", Math.abs(m.hue - rgbToHue(96, 150, 156)) < 3);
  ok("measure: water tile reports pixels", m.pixels > 3000);
  ok("measure: water tile reports contrast", m.contrast > 0);
}

// ---------------------------------------------------------------------------
// 4. The 5% rule: a mismatched mosaic must converge
// ---------------------------------------------------------------------------

{
  // Three water tiles, deliberately far apart in hue and spread.
  const tiles = [
    { tileId: "14/1/1", rgb: paint(96, 96, [88, 142, 150], { spread: 6, seed: 3 }) },   // clean harbour
    { tileId: "14/2/1", rgb: paint(96, 96, [150, 180, 170], { spread: 18, seed: 11 }) }, // too warm, too busy
    { tileId: "14/3/1", rgb: paint(96, 96, [70, 120, 175], { spread: 10, seed: 29 }) },  // too cold, flatter
  ];

  // Production decides the mask once from the render as generated and reuses it,
  // so the fixture must do the same or the comparison is not the one that ships.
  const masks = tiles.map((t) => buildFieldMask(t.rgb.data, "water").mask);
  const before = tiles.map((t, i) => ({ tileId: t.tileId, ...measureFieldPixels(t.rgb.data, "water", masks[i]) }));
  ok("field: every tile has water pixels", before.every((b) => b.pixels > 0));

  const target = fieldTarget(before);
  ok("field: target computed", target !== null && target.tiles === 3);

  // Pre-pass, the deliberate spread must breach the rule (otherwise the fixture
  // is meaningless and the test would pass for the wrong reason).
  const preBreaches = before.map((b) => compareFieldToNeighbours(b, [], { target }));
  ok("field: fixture breaches 5% before the pass", preBreaches.some((r) => !r.ok), JSON.stringify(preBreaches.map((r) => [r.ok, r.maxHueDeviation, r.maxContrastDeviation])));

  // Apply the pass to every tile, then re-measure.
  tiles.forEach((t, i) => applyFieldRgb(t.rgb, "water", target, { mask: masks[i] }));
  const after = tiles.map((t, i) => ({ tileId: t.tileId, ...measureFieldPixels(t.rgb.data, "water", masks[i]) }));

  const postChecks = after.map((a) => compareFieldToNeighbours(a, after.filter((o) => o.tileId !== a.tileId), { target }));
  ok("field: every water tile is within 5% hue and contrast after the pass",
    postChecks.every((r) => r.ok),
    JSON.stringify(postChecks.map((r) => [r.tileId, r.maxHueDeviation, r.maxContrastDeviation, r.ok])));

  const worstHue = Math.max(...postChecks.map((r) => r.maxHueDeviation));
  const worstContrast = Math.max(...postChecks.map((r) => r.maxContrastDeviation));
  ok(`field: worst water hue deviation ${worstHue} <= ${FIELD_DEVIATION_MAX}`, worstHue <= FIELD_DEVIATION_MAX);
  ok(`field: worst water contrast deviation ${worstContrast} <= ${FIELD_DEVIATION_MAX}`, worstContrast <= FIELD_DEVIATION_MAX);

  // The pass must preserve structure: a flat tile must stay flatter than a
  // textured one, so the field is not flattening the artwork.
  const flat = after.find((a) => a.tileId === "14/3/1");
  const busy = after.find((a) => a.tileId === "14/2/1");
  ok("field: contrast is normalised, not erased", Math.abs(flat.contrast - busy.contrast) / Math.max(flat.contrast, busy.contrast) < 0.5);
}

// ---------------------------------------------------------------------------
// 5. The same rule for the forest field
// ---------------------------------------------------------------------------

{
  const tiles = [
    { tileId: "14/9/1", rgb: paint(96, 96, [96, 134, 103], { spread: 12, seed: 5 }) },   // sunlit target
    { tileId: "14/9/2", rgb: paint(96, 96, [45, 90, 62], { spread: 8, seed: 17 }) },     // dark shadow
    { tileId: "14/9/3", rgb: paint(96, 96, [120, 170, 90], { spread: 16, seed: 23 }) },  // over-bright
  ];
  const masks = tiles.map((t) => buildFieldMask(t.rgb.data, "forest").mask);
  const before = tiles.map((t, i) => ({ tileId: t.tileId, ...measureFieldPixels(t.rgb.data, "forest", masks[i]) }));
  const target = fieldTarget(before);
  const pre = before.map((b) => compareFieldToNeighbours(b, [], { target }));
  ok("forest: fixture breaches 5% before the pass", pre.some((r) => !r.ok));

  tiles.forEach((t, i) => applyFieldRgb(t.rgb, "forest", target, { mask: masks[i] }));
  const after = tiles.map((t, i) => ({ tileId: t.tileId, ...measureFieldPixels(t.rgb.data, "forest", masks[i]) }));
  const post = after.map((a) => compareFieldToNeighbours(a, after.filter((o) => o.tileId !== a.tileId), { target }));
  ok("forest: every tile is within 5% after the pass", post.every((r) => r.ok),
    JSON.stringify(post.map((r) => [r.tileId, r.maxHueDeviation, r.maxContrastDeviation])));

  // Luminance-preserving: the dark tile must stay darker than the bright tile.
  const dark = after.find((a) => a.tileId === "14/9/2");
  const bright = after.find((a) => a.tileId === "14/9/3");
  ok("forest: local shading survives the pass", dark.luminance < bright.luminance + 1);
}

// ---------------------------------------------------------------------------
// 6. A lone tile cannot pass by having no neighbours
// ---------------------------------------------------------------------------

{
  const target = { meanRgb: [96, 150, 156], hue: rgbToHue(96, 150, 156), luminance: 140, contrast: 12, tiles: 4 };
  const odd = measureFieldPixels(paint(64, 64, [150, 180, 170], { spread: 10 }).data, "water");
  const r = compareFieldToNeighbours({ tileId: "lone", ...odd }, [], { target });
  ok("field: no-neighbour tile is still measured against the target", !r.ok, JSON.stringify(r.maxHueDeviation));

  const noTarget = compareFieldToNeighbours({ tileId: "lone", ...odd }, []);
  ok("field: without a target and without neighbours it reports its gap", noTarget.ok === true && noTarget.reason === "no-neighbour-baseline");
}

// ---------------------------------------------------------------------------
// 7. Verdicts: every defect class attributed to the right rule
// ---------------------------------------------------------------------------

{
  const base = {
    tileId: "14/1/1",
    tileClass: TILE_CLASSES.LAND_URBAN,
    waterFraction: 0,
    gates: { gateOk: true, cSat: 0.4, cRef: 0.05, g1Min: 0.2 },
  };
  ok("verdict: clean urban tile passes", evaluatePostRender(base).ok, JSON.stringify(evaluatePostRender(base).failures));

  const copied = evaluatePostRender({ ...base, gates: { ...base.gates, cRef: 0.5 } });
  ok("verdict: reference copy fails G7", copied.failures.some((f) => f.startsWith("G7-reference-copy")));

  const lost = evaluatePostRender({ ...base, gates: { ...base.gates, cSat: 0.1 } });
  ok("verdict: low agreement warns G1 (downgraded)", lost.warnings.some((w) => w.startsWith("G1-geography-agreement")) && !lost.failures.some((f) => f.startsWith("G1-geography-agreement")));

  const water = evaluatePostRender({
    tileId: "14/2/1", tileClass: TILE_CLASSES.HEAVY_WATER, waterFraction: 0.75,
    gates: { gateOk: true, cSat: 0.3, cRef: 0.05, g1Min: 0.2, waterScreen: 2.4, waterScreenLimit: 2.0 },
  });
  ok("verdict: over-structured water fails the water screen", water.failures.some((f) => f.startsWith("_sp_water_screen")));

  const noFraction = evaluatePostRender({
    tileId: "14/2/2", tileClass: TILE_CLASSES.COASTAL, waterFraction: 0.2,
    gates: { gateOk: true, cSat: 0.3, cRef: 0.05, g1Min: 0.2 },
  });
  ok("verdict: water class without verified fraction fails", noFraction.failures.includes("water-class-without-verified-fraction"));

  const built = evaluatePostRender({
    tileId: "14/3/2", tileClass: TILE_CLASSES.FOREST, waterFraction: 0,
    gates: { gateOk: true, cSat: 0.2, cRef: 0.05, g1Min: 0.12, genBuilt: 0.4, forestMaxGenBuilt: 0.18 },
  });
  ok("verdict: invented buildings on forest fail", built.failures.some((f) => f.startsWith("forest-invented-buildings")));

  const drift = evaluatePostRender({
    ...base,
    tileClass: TILE_CLASSES.PURE_SEA,
    waterFraction: 0.95,
    field: { water: { ok: false, breaches: [{ metric: "hue", deviation: 0.12 }] } },
  });
  ok("verdict: field drift fails", drift.failures.some((f) => f.startsWith("global-water-field")));

  const forestDrift = evaluatePostRender({
    ...base,
    tileClass: TILE_CLASSES.FOREST,
    gates: { gateOk: true, cSat: 0.3, cRef: 0.05, g1Min: 0.12 },
    field: { forest: { ok: false, breaches: [{ metric: "contrast", deviation: 0.2 }] } },
  });
  ok("verdict: forest field drift fails", forestDrift.failures.some((f) => f.startsWith("global-forest-field")));

  // PROPOSED gates stay warnings, never hard failures (agents.md section 5).
  const fog = evaluatePostRender({
    ...base,
    fullBleed: { ratio: 5 },
    perspective: { skyLike: true },
  });
  ok("verdict: fog is still report-only", fog.ok && fog.warnings.length >= 2, JSON.stringify(fog.warnings));
}

// ---------------------------------------------------------------------------
// 8. G3 / G2 measurement shapes
// ---------------------------------------------------------------------------

{
  const flat = new Uint8Array(128 * 128).fill(128);
  const fb = fullBleedStats(flat, 128, 128);
  ok("G3: a flat tile has no ring excess", fb.ratio === 0 || fb.ratio < 2, String(fb.ratio));

  const framed = new Uint8Array(128 * 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const edge = x < 3 || y < 3 || x >= 125 || y >= 125;
      framed[y * 128 + x] = edge ? ((x + y) % 2 ? 255 : 0) : 128;
    }
  }
  const fb2 = fullBleedStats(framed, 128, 128);
  ok("G3: a noisy frame raises the ring ratio", fb2.ratio > 10, String(fb2.ratio));

  const sky = new Uint8Array(128 * 128).fill(80);
  for (let y = 0; y < 20; y++) for (let x = 0; x < 128; x++) sky[y * 128 + x] = 240;
  ok("G2: a bright flat sky band is detected", perspectiveStats(sky, 128, 128).skyLike);

  const ortho = new Uint8Array(128 * 128);
  for (let i = 0; i < ortho.length; i++) ortho[i] = 60 + (i % 97);
  ok("G2: ordinary orthographic texture is not a sky", !perspectiveStats(ortho, 128, 128).skyLike);
}

// ---------------------------------------------------------------------------
// 9. Tolerance is the number the brief states
// ---------------------------------------------------------------------------

{
  eq("tolerance: exactly 5%", FIELD_DEVIATION_MAX, 0.05);
}

console.log(`post-render-smoke: ${pass} passed, ${fail} failed`);
if (fail) {
  for (const f of failures) console.error("  FAIL " + f);
  process.exit(1);
}
