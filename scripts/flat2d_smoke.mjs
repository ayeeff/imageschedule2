// Self-test for Stage 1 of the 2D-first workflow:
// the class-conditional FLAT 2D prompt builder and the flat 2D gate.
// Pure: synthetic RGB buffers, no sharp pipeline, no PMTiles, no network,
// no paid call.
// Run: node scripts/flat2d_smoke.mjs
import {
  FLAT2D_STYLES,
  FLAT2D_CLASSES,
  FLAT2D_BUILT_MIN_FRAC,
  PRESERVE_ONLY_CLAUSE,
  BUILT_OBJECT_WORDS,
  EXTRUSION_WORDS,
  FLAT2D_SURFACES,
  FLAT2D_WATER_SURFACES,
  routeFlat2dClass,
  auditFlat2dPrompt,
  buildFlat2dPrompt,
  WATER_WORDS,
  LAND_OBJECT_WORDS,
} from "./lib/flat2d_prompts.mjs";
import {
  FLAT2D_GATE_LIMITS,
  FLAT2D_WATER_ENVELOPES,
  pixelIsFlat2dWater,
  pixelIsStyleWater,
  dilateBlockMask,
  analyzeFlat2dRgb,
  evaluateFlat2dGate,
} from "./lib/flat2d_gate.mjs";
import {
  LAND_STYLE_PROMPTS,
  NADIR_PREFIX,
} from "./lib/prompts.mjs";
import { WATER_COMPOSITE_MASK_DELTA } from "./lib/water_composite.mjs";
import {
  FULL_BLEED_CLAUSE,
  COASTAL_PROMPT_MIN_WATER,
  FOREST_DEMOTE_MIN_WATER,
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
check("five flat2d styles", FLAT2D_STYLES.length === 5 && ["studioghibli", "cyberpunk", "sinosphere", "isometric", "rainforest"].every((s) => FLAT2D_STYLES.includes(s)));
check("four flat2d classes", FLAT2D_CLASSES.join(",") === "LAND,FOREST,WATER_STYLE,WATER_ONLY");
check("gate water agreement reuses composite delta", FLAT2D_GATE_LIMITS.waterAgreementDelta === WATER_COMPOSITE_MASK_DELTA);
check("gate empty-land built cap reuses pure-water cap", FLAT2D_GATE_LIMITS.maxBuiltOnEmptyLandFrac === PURE_WATER_MAX_GEN_BUILT);
check("gate forest built cap reuses GATE_LIMITS", FLAT2D_GATE_LIMITS.forestMaxBuiltFrac === GATE_LIMITS.forestMaxGenBuilt);
check("prompt built min frac matches gate empty-source threshold", FLAT2D_BUILT_MIN_FRAC === FLAT2D_GATE_LIMITS.builtEmptyMaxSourceFrac);
check("preserve clause is noun-neutral", !WATER_WORDS.test(PRESERVE_ONLY_CLAUSE) && !BUILT_OBJECT_WORDS.test(PRESERVE_ONLY_CLAUSE) && !LAND_OBJECT_WORDS.test(PRESERVE_ONLY_CLAUSE));
check("per-style surface tables complete", FLAT2D_STYLES.every((s) => FLAT2D_SURFACES[s] && FLAT2D_SURFACES[s].built && FLAT2D_SURFACES[s].empty && FLAT2D_WATER_SURFACES[s]));

// ---------------------------------------------------------------------------
// Routing ladder
// ---------------------------------------------------------------------------
check("route: dry urban is LAND", routeFlat2dClass({ waterFrac: 0, forestFrac: 0.1, builtFrac: 0.3 }) === "LAND");
check("route: below coastal floor is LAND", routeFlat2dClass({ waterFrac: COASTAL_PROMPT_MIN_WATER * 0.5, forestFrac: 0, builtFrac: 0.05 }) === "LAND");
check("route: coastal water is WATER_STYLE", routeFlat2dClass({ waterFrac: 0.05, forestFrac: 0, builtFrac: 0.05 }) === "WATER_STYLE");
check("route: heavy water is WATER_ONLY", routeFlat2dClass({ waterFrac: WATER_FRACTION_HEAVY_WATER, forestFrac: 0, builtFrac: 0.05 }) === "WATER_ONLY");
check("route: pure sea is WATER_ONLY", routeFlat2dClass({ waterFrac: 0.92, forestFrac: 0, builtFrac: 0 }) === "WATER_ONLY");
check("route: forest keeps forest wording under its water cap", routeFlat2dClass({ waterFrac: 0.05, forestFrac: 0.7, builtFrac: 0.05 }) === "FOREST");
check("route: forest demoted at heavy water", routeFlat2dClass({ waterFrac: FOREST_DEMOTE_MIN_WATER, forestFrac: 0.7, builtFrac: 0.05 }) === "WATER_STYLE");
check("route: forest rejected by built cover", routeFlat2dClass({ waterFrac: 0, forestFrac: 0.7, builtFrac: 0.2 }) === "LAND");

// ---------------------------------------------------------------------------
// Prompt builder: every style x every class
// ---------------------------------------------------------------------------
const waterClauseRe = /CRITICAL: .*?on it\./g;
for (const style of FLAT2D_STYLES) {
  // LAND with building footprints
  let res = buildFlat2dPrompt({ style, promptClass: "LAND", builtFrac: 0.2, waterFrac: 0 });
  check(`LAND built ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`LAND built ${style}: hasBuilt`, res.hasBuilt === true);
  check(`LAND built ${style}: no water nouns`, !WATER_WORDS.test(res.prompt));
  check(`LAND built ${style}: built surface used`, res.prompt.includes(FLAT2D_SURFACES[style].built));
  check(`LAND built ${style}: flat wording`, !EXTRUSION_WORDS.test(res.prompt.replace(NADIR_PREFIX, " ")));

  // LAND on sparse tile (no footprint) - open-ground wording, no built nouns
  res = buildFlat2dPrompt({ style, promptClass: "LAND", builtFrac: 0.005, waterFrac: 0 });
  check(`LAND empty ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`LAND empty ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`LAND empty ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt), (res.prompt.match(BUILT_OBJECT_WORDS) || [""])[0]);
  check(`LAND empty ${style}: no water nouns`, !WATER_WORDS.test(res.prompt));
  check(`LAND empty ${style}: empty surface used`, res.prompt.includes(FLAT2D_SURFACES[style].empty));

  // FOREST dry
  res = buildFlat2dPrompt({ style, promptClass: "FOREST", forestFrac: 0.7, waterFrac: 0 });
  check(`FOREST dry ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`FOREST dry ${style}: hasWater false`, res.hasWater === false);
  check(`FOREST dry ${style}: no water nouns`, !WATER_WORDS.test(res.prompt));
  check(`FOREST dry ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt));

  // FOREST with verified water clause
  res = buildFlat2dPrompt({ style, promptClass: "FOREST", forestFrac: 0.7, waterFrac: 0.12, waterPctLabel: "12%" });
  check(`FOREST water ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`FOREST water ${style}: hasWater true`, res.hasWater === true);
  check(`FOREST water ${style}: water clause measured`, res.prompt.includes("CRITICAL: 12% of input_image_0 is verified open water") && res.prompt.includes("with NO structures on it."));
  check(`FOREST water ${style}: water nouns confined to clause`, !WATER_WORDS.test(res.prompt.replace(waterClauseRe, " ")));

  // WATER_STYLE with buildings
  res = buildFlat2dPrompt({ style, promptClass: "WATER_STYLE", builtFrac: 0.2, waterFrac: 0.15 });
  check(`WATER_STYLE built ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_STYLE built ${style}: hasBuilt`, res.hasBuilt === true && res.hasWater === true);
  check(`WATER_STYLE built ${style}: verified-water clause`, res.prompt.includes("verified open water"));
  check(`WATER_STYLE built ${style}: style water surface`, res.prompt.includes(FLAT2D_WATER_SURFACES[style]));
  check(`WATER_STYLE built ${style}: flat wording`, !EXTRUSION_WORDS.test(res.prompt.replace(NADIR_PREFIX, " ")));

  // WATER_STYLE on sparse tile
  res = buildFlat2dPrompt({ style, promptClass: "WATER_STYLE", builtFrac: 0, waterFrac: 0.15 });
  check(`WATER_STYLE empty ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_STYLE empty ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`WATER_STYLE empty ${style}: no built nouns`, !BUILT_OBJECT_WORDS.test(res.prompt), (res.prompt.match(BUILT_OBJECT_WORDS) || [""])[0]);

  // WATER_ONLY
  res = buildFlat2dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8 });
  check(`WATER_ONLY ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_ONLY ${style}: hasBuilt false`, res.hasBuilt === false);
  check(`WATER_ONLY ${style}: no land nouns`, !LAND_OBJECT_WORDS.test(res.prompt), (res.prompt.match(LAND_OBJECT_WORDS) || [""])[0]);
  check(`WATER_ONLY ${style}: style water surface`, res.prompt.includes(FLAT2D_WATER_SURFACES[style]));
  check(`WATER_ONLY ${style}: verified-water clause`, res.prompt.includes("verified open water"));
  check(`WATER_ONLY ${style}: carries full-bleed clause`, res.prompt.includes(FULL_BLEED_CLAUSE));

  // WATER_ONLY with verified bridge clause (only exempted when verified)
  res = buildFlat2dPrompt({ style, promptClass: "WATER_ONLY", waterFrac: 0.8, bridgesLabel: "yes" });
  check(`WATER_ONLY bridges ${style}: audited ok`, res.ok === true, res.audit.failures.join(","));
  check(`WATER_ONLY bridges ${style}: bridge warning recorded`, res.audit.warnings.includes("W6-bridge-clause-permitted-verified"));
  check(`WATER_ONLY bridges ${style}: bridge clause present`, res.prompt.includes("Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."));
}

// Routing through the builder (no explicit promptClass)
check("builder routes dry forest cell to FOREST", buildFlat2dPrompt({ style: "sinosphere", waterFrac: 0, forestFrac: 0.7, builtFrac: 0.02 }).promptClass === "FOREST");
check("builder routes heavy water cell to WATER_ONLY", buildFlat2dPrompt({ style: "isometric", waterFrac: 0.75, forestFrac: 0, builtFrac: 0.05 }).promptClass === "WATER_ONLY");
check("builder routes coastal cell to WATER_STYLE", buildFlat2dPrompt({ style: "cyberpunk", waterFrac: 0.05, forestFrac: 0.1, builtFrac: 0.05 }).promptClass === "WATER_STYLE");
let routed = buildFlat2dPrompt({ style: "rainforest", waterFrac: 0, forestFrac: 0.1, builtFrac: 0.3 });
check("builder routes urban dry cell to LAND with built wording", routed.promptClass === "LAND" && routed.hasBuilt === true);

// Sparse urban tile no longer gets the "fill the footprint with houses" wording
const sparseLand = buildFlat2dPrompt({ style: "cyberpunk", promptClass: "LAND", builtFrac: 0.01, waterFrac: 0 });
check("sparse tile avoids dense-houses directive", !/houses|buildings|towers/i.test(sparseLand.prompt));

// ---------------------------------------------------------------------------
// Flat audit unit rules (S1)
// ---------------------------------------------------------------------------
const minimal = `${PRESERVE_ONLY_CLAUSE} ${FULL_BLEED_CLAUSE}`;
let a = auditFlat2dPrompt({ prompt: "flat map", promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit flags missing full-bleed clause", a.failures.includes("F2-missing-full-bleed-clause"));
check("audit flags missing preserve clause", a.failures.includes("S1-missing-preserve-clause"));

a = auditFlat2dPrompt({ prompt: minimal, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit accepts minimal flat land prompt", a.ok === true, a.failures.join(","));

a = auditFlat2dPrompt({ prompt: `${minimal} Add an isometric tower view.`, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("audit flags extrusion wording", a.failures.some((f) => f.startsWith("S1-not-flat")), a.failures.join(","));
check("audit flags built noun without footprint", a.failures.some((f) => f.startsWith("S1-built-noun-without-footprint")));

a = auditFlat2dPrompt({ prompt: `${minimal} Draw a tower.`, promptClass: "LAND", hasBuilt: true, hasWater: false });
check("audit allows built noun when footprint exists", a.ok === true, a.failures.join(","));

a = auditFlat2dPrompt({ prompt: minimal, promptClass: "WATER_ONLY", hasBuilt: false, hasWater: false });
check("audit flags water class without water", a.failures.includes("S1-water-class-without-water"));

a = auditFlat2dPrompt({ prompt: minimal, promptClass: "DESERT", hasBuilt: false, hasWater: false });
check("audit flags unknown class", a.failures.includes("S1-unknown-class"));

// Legacy 2.5D land prompt must be rejected by the flat audit
a = auditFlat2dPrompt({ prompt: LAND_STYLE_PROMPTS.isometric, promptClass: "LAND", hasBuilt: false, hasWater: false });
check("legacy 2.5D land prompt rejected as not-flat", a.ok === false && a.failures.some((f) => f.startsWith("S1-not-flat")), a.failures.join(","));
check("legacy land prompt rejected for built nouns / preserve clause", a.failures.some((f) => f.startsWith("S1-built-noun-without-footprint")) && a.failures.includes("S1-missing-preserve-clause"));

// Strict mode: throws before a paid call can use an unaudited prompt
let threw = false;
try {
  buildFlat2dPrompt({ style: "isometric", promptClass: "WATER_STYLE", waterFrac: 0.02, hasVerifiedWater: false });
} catch (err) {
  threw = /S1-water-class-without-water/.test(String(err && err.message));
}
check("strict throws on failing audit", threw);
const soft = buildFlat2dPrompt({ style: "isometric", promptClass: "WATER_STYLE", waterFrac: 0.02, hasVerifiedWater: false, strict: false });
check("strict=false returns failing audit", soft.ok === false && soft.audit.failures.includes("S1-water-class-without-water"));

threw = false;
try { buildFlat2dPrompt({ style: "vaporwave", promptClass: "LAND", builtFrac: 0, waterFrac: 0 }); } catch { threw = true; }
check("unknown style throws", threw);
threw = false;
try { buildFlat2dPrompt({ style: "isometric", promptClass: "DESERT" }); } catch { threw = true; }
check("unknown class throws", threw);

// ---------------------------------------------------------------------------
// Flat 2D gate: pixel palette
// ---------------------------------------------------------------------------
const SIZE = 256;
const G = 16; // 16 px blocks
const BEIGE = [201, 194, 178];
const MINT = [169, 242, 199];        // studioghibli water #4db3a2
const TURQ = [169, 225, 212];        // rainforest water
const CYAN = [15, 211, 231];         // isometric water
const STEEL = [43, 87, 105];         // cyberpunk water #2b5769
const DARK = [60, 60, 60];
const LIGHT = [190, 190, 190];

check("water pixel: ghibli mint", pixelIsFlat2dWater(...MINT) === true);
check("water pixel: rainforest turquoise", pixelIsFlat2dWater(...TURQ) === true);
check("water pixel: isometric cyan", pixelIsFlat2dWater(...CYAN) === true);
check("water pixel: cyberpunk steel-teal", pixelIsFlat2dWater(...STEEL) === true);
check("non-water pixel: cyberpunk navy ground", pixelIsFlat2dWater(17, 36, 59) === false);
check("non-water pixel: dry beige ground", pixelIsFlat2dWater(...BEIGE) === false);
check("non-water pixel: green canopy", pixelIsFlat2dWater(40, 120, 50) === false);
check("non-water pixel: olive grass", pixelIsFlat2dWater(110, 140, 70) === false);
check("non-water pixel: bright gray roof", pixelIsFlat2dWater(...LIGHT) === false);
check("non-water pixel: white", pixelIsFlat2dWater(250, 250, 250) === false);
check("non-water pixel: ghibli outline #1e313d", pixelIsFlat2dWater(30, 49, 61) === false);
check("non-water pixel: cyberpunk outline #18212b", pixelIsFlat2dWater(24, 33, 43) === false);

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
let g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: clean dry flat tile passes", g.ok === true && g.failures.length === 0, g.failures.join(","));
check("gate: clean dry measures zero water", g.metrics.renderWaterFrac === 0 && g.metrics.renderStructureFrac === 0);

// b) hallucinated water on a dry source
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, CYAN);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "isometric", grid: G });
check("gate: teal lake on dry source fails hallucinated-water", g.ok === false && g.failures.some((f) => f.startsWith("S1-hallucinated-water")), g.failures.join(","));

// c) roof blocks on empty land
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 4, 4);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "sinosphere", grid: G });
check("gate: structure blocks on empty land fail hallucinated-built", g.ok === false && g.failures.some((f) => f.startsWith("S1-hallucinated-built:")), g.failures.join(","));
check("gate: structure fraction is block-exact", Math.abs(g.metrics.renderStructureFrac - 0.0625) < 1e-9, `frac=${g.metrics.renderStructureFrac}`);

// d) verified water that matches the render passes and uses the composite guard
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, MINT);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: matching verified ghibli water passes", g.ok === true, g.failures.join(","));
check("gate: verified water runs composite guard", g.guard && g.guard.apply === true && g.guard.status === "composited", JSON.stringify(g.guard));

// e) verified water claim over-painted by ~15%
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 154, 256, 256, MINT);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: over-claimed verified water fails", g.ok === false);
check("gate: over-water flagged hallucinated", g.failures.some((f) => f.startsWith("S1-hallucinated-water")));
check("gate: over-water flagged mask mismatch", g.failures.some((f) => f.startsWith("S1-water-mask-mismatch")), g.failures.join(","));

// f) verified water dropped from the render
rgb = makeRgb(BEIGE);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: true, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: dry render of verified-water cell fails dropped-water", g.ok === false && g.failures.some((f) => f.startsWith("S1-dropped-water")) && g.failures.some((f) => f.startsWith("S1-water-mask-mismatch")), g.failures.join(","));

// g) right total water but in the wrong place (positional water mask)
const bottomWaterMask = blockMask((bx, by) => by >= 12);
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 0, 256, 64, CYAN);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: relocated water fails water-outside-mask", g.ok === false && g.failures.some((f) => f.startsWith("S1-water-outside-mask")), g.failures.join(","));
check("gate: positional water metric is 0.25", Math.abs(g.metrics.hallucinatedWaterFrac - 0.25) < 1e-9, `hwf=${g.metrics.hallucinatedWaterFrac}`);
check("gate: same-total relocated water not flagged hallucinated", !g.failures.some((f) => f.startsWith("S1-hallucinated-water")));

// h) structures outside the built mask (positional built mask)
const bottomBuiltMask = blockMask((bx, by) => by >= 8);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 4, 4);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.125, builtMask: bottomBuiltMask, style: "cyberpunk" });
check("gate: structures outside built mask fail hallucinated-built-pos", g.ok === false && g.failures.some((f) => f.startsWith("S1-hallucinated-built-pos")), g.failures.join(","));
check("gate: positional built metric is 0.0625", Math.abs(g.metrics.hallucinatedBuiltFrac - 0.0625) < 1e-9, `hbf=${g.metrics.hallucinatedBuiltFrac}`);

// i) forest built cap
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 5, 16); // 80/256 blocks = 0.3125 > 0.28
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, forestFrac: 0.6, style: "rainforest", grid: G });
check("gate: dense structures in forest fail forest-built", g.ok === false && g.failures.some((f) => f.startsWith("S1-forest-built")), g.failures.join(","));
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 8, 1); // 8/256 = 0.03125 <= 0.28
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, forestFrac: 0.6, style: "rainforest", grid: G });
check("gate: sparse structures within forest cap pass", g.ok === true, g.failures.join(","));

// j) built growth beyond the source + margin
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 0, 16, 8); // 128/256 = 0.5 > 0.30 + 0.15
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.30, style: "sinosphere", grid: G });
check("gate: built growth beyond margin fails", g.ok === false && g.failures.some((f) => f.startsWith("S1-built-growth")), g.failures.join(","));

// k) missing built truth fails closed on non-forest land
rgb = makeRgb(BEIGE);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, style: "isometric", grid: G });
check("gate: missing built truth fails closed", g.ok === false && g.failures.includes("S1-built-truth-missing"), g.failures.join(","));

// l) missing render rgb
g = evaluateFlat2dGate({});
check("gate: missing render rgb fails", g.ok === false && g.failures.includes("S1-missing-render-rgb"));

// m) missing source water warns and assumes dry
rgb = makeRgb(BEIGE);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceBuiltFrac: 0, style: "isometric", grid: G });
check("gate: missing source water warns assumed dry", g.ok === true && g.warnings.includes("S1-source-water-missing-assumed-dry"), `${g.failures.join(",")}|${g.warnings.join(",")}`);

// n) analyzeFlat2dRgb directly on the synthetic lake tile
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 192, 256, 256, STEEL);
const ana = analyzeFlat2dRgb(rgb, { grid: G });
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
const anaTex = analyzeFlat2dRgb(rgb, { grid: G });
check("analyze: textured water is not structure", anaTex.waterFrac > 0.9 && anaTex.structureFrac === 0, `wf=${anaTex.waterFrac} sf=${anaTex.structureFrac}`);

// ---------------------------------------------------------------------------
// Palette-aware water envelopes (colors measured on the 15-tile FLAT2D batch)
// ---------------------------------------------------------------------------
check("palette: every flat2d style has an envelope entry", FLAT2D_STYLES.every((s) => s in FLAT2D_WATER_ENVELOPES));
check("palette: cyberpunk is declared ambiguous (null envelope)", FLAT2D_WATER_ENVELOPES.cyberpunk === null);
check("palette water: ghibli pale mint #a8d5c4", pixelIsStyleWater("studioghibli", 168, 213, 196) === true);
check("palette water: ghibli park mint #c3e9d1", pixelIsStyleWater("studioghibli", 195, 233, 209) === true);
check("palette non-water: ghibli slate roof #739a94", pixelIsStyleWater("studioghibli", 115, 154, 148) === false);
check("palette non-water: ghibli dark slate roof #405858", pixelIsStyleWater("studioghibli", 64, 88, 88) === false);
check("palette water: sinosphere jade #7eb39c", pixelIsStyleWater("sinosphere", 126, 179, 156) === true);
check("palette water: sinosphere park jade #82baa9", pixelIsStyleWater("sinosphere", 130, 186, 169) === true);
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
check("palette: cyberpunk falls back to shared classifier", pixelIsStyleWater("cyberpunk", 43, 87, 105) === pixelIsFlat2dWater(43, 87, 105) && pixelIsStyleWater("cyberpunk", 24, 33, 43) === false);
check("palette: unknown style falls back to shared classifier", pixelIsStyleWater("vaporwave", 43, 87, 105) === pixelIsFlat2dWater(43, 87, 105));

// analyzeFlat2dRgb on a cool palette tone the shared classifier calls water
rgb = makeRgb([67, 83, 92]); // sinosphere blue-grey roof tone
check("analyze: sinosphere envelope rejects blue-grey roof tone", analyzeFlat2dRgb(rgb, { grid: G, style: "sinosphere" }).waterFrac === 0);
check("analyze: shared classifier counts the same tone as water", analyzeFlat2dRgb(rgb, { grid: G }).waterFrac > 0.9);
rgb = makeRgb([124, 180, 181]); // isometric pond cyan
check("analyze: isometric envelope keeps pond cyan", analyzeFlat2dRgb(rgb, { grid: G, style: "isometric" }).waterFrac > 0.9);

// ---------------------------------------------------------------------------
// Positional tolerance (one-block mask dilation, clear-block water check)
// ---------------------------------------------------------------------------
const single = dilateBlockMask(blockMask((bx, by) => bx === 5 && by === 5), G, 1);
check("dilateBlockMask: 3x3 ring around a single block", single.data[4 * G + 4] === 255 && single.data[5 * G + 5] === 255 && single.data[6 * G + 6] === 255 && single.data[3 * G + 5] === 0 && single.data[7 * G + 5] === 0);
check("dilateBlockMask: empty mask stays empty", dilateBlockMask(blockMask(() => false), G, 1).data.every((v) => v === 0));

// p) water shifted by one block into the ring is tolerated
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 11 * 16, 256, 15 * 16, CYAN); // rows 11..14 = 0.25, against mask rows 12..15
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.25, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: water one block outside the footprint is tolerated", g.ok === true, g.failures.join(","));
check("gate: tolerated water reports zero clear blocks outside", g.metrics.hallucinatedWaterBlocksFrac === 0, `hwb=${g.metrics.hallucinatedWaterBlocksFrac}`);

// q) a clear water block two blocks away is not tolerated (rows 0..1 = 2 rows x 16 = 32 blocks? no: rows 0..3)
rgb = makeRgb(BEIGE); paintRect(rgb, 0, 0, 256, 3 * 16, CYAN); // rows 0..2 = 0.1875 water, far from mask rows 12..15
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0.20, sourceWaterVerified: false, sourceBuiltFrac: 0, waterMask: bottomWaterMask, style: "isometric" });
check("gate: clear water blocks far from the footprint fail water-outside-mask", g.ok === false && g.failures.some((f) => f.startsWith("S1-water-outside-mask")), g.failures.join(","));
check("gate: block metric counts the 3 far rows", Math.abs(g.metrics.hallucinatedWaterBlocksFrac - 48 / 256) < 1e-9, `hwb=${g.metrics.hallucinatedWaterBlocksFrac}`);

// r) structures one block outside the built mask are tolerated, two blocks are not
const builtMaskRows8 = blockMask((bx, by) => by >= 8);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 7, 4, 8); // row 7, inside the 1-block ring of mask rows 8..15
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.125, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures one block outside the built mask are tolerated", g.ok === true && g.metrics.hallucinatedBuiltFrac === 0, `${g.failures.join(",")} hbf=${g.metrics.hallucinatedBuiltFrac}`);
rgb = makeRgb(BEIGE); paintChecker(rgb, 0, 5, 4, 7); // rows 5..6, two rows beyond the ring
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0.125, builtMask: builtMaskRows8, style: "studioghibli", grid: G });
check("gate: structures two blocks outside the built mask still fail", g.ok === false && g.failures.some((f) => f.startsWith("S1-hallucinated-built-pos")), g.failures.join(","));

// s) cyberpunk carries the palette-ambiguity warning, calibrated styles do not
rgb = makeRgb(BEIGE);
g = evaluateFlat2dGate({ renderRgb: rgb, sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "cyberpunk", grid: G });
check("gate: cyberpunk warns palette-ambiguous", g.ok === true && g.warnings.includes("S1-water-palette-ambiguous:cyberpunk"), g.warnings.join(","));
g = evaluateFlat2dGate({ renderRgb: makeRgb(BEIGE), sourceWaterFrac: 0, sourceWaterVerified: false, sourceBuiltFrac: 0, style: "studioghibli", grid: G });
check("gate: calibrated style carries no palette warning", !g.warnings.some((w) => w.startsWith("S1-water-palette-ambiguous")), g.warnings.join(","));

console.log(fails.length
  ? `flat2d-smoke: ${pass} passed, ${fails.length} failed\n  ${fails.join("\n  ")}`
  : `flat2d-smoke: ${pass} passed, 0 failed`);
process.exit(fails.length ? 1 : 0);
