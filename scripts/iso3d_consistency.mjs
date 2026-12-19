#!/usr/bin/env node
// Offline cross-style consistency check for saved Stage 1 iso3d batch outputs.
//
// No FLUX call, no network: for every tile in a batch report.json the styled
// renders of the five styles are re-measured (loadIso3dRgb 256 ->
// analyzeIso3dBlockSignature) and judged by evaluateIso3dConsistency, so a
// report can be re-audited after changing limits or without re-running paid
// calls.
//
//   node scripts/iso3d_consistency.mjs --report <out>/report.json
//     [--out <file>] [--styles all|a,b] [--strict]
//
// Writes <out>/report-consistency.json next to the report (or --out).
// --strict exits 1 when any tile fails consistency.
import fs from "node:fs";
import path from "node:path";
import {
  loadIso3dRgb,
  evaluateIso3dConsistency,
  ISO3D_CONSISTENCY_LIMITS,
} from "./lib/iso3d_gate.mjs";
import { ISO3D_STYLES } from "./lib/iso3d_prompts.mjs";

const USAGE = "usage: node scripts/iso3d_consistency.mjs --report <report.json> [--out <file>] [--styles all|a,b] [--strict]";
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const REPORT = arg("report", "") ? path.resolve(arg("report", "")) : "";
if (!REPORT || !fs.existsSync(REPORT)) {
  console.error(USAGE);
  process.exit(2);
}
const STYLES_ARG = (arg("styles", "all") || "all").toLowerCase();
const STYLES = STYLES_ARG === "all"
  ? [...ISO3D_STYLES]
  : STYLES_ARG.split(",").map((s) => s.trim()).filter(Boolean);
for (const s of STYLES) {
  if (!ISO3D_STYLES.includes(s)) { console.error("unknown style: " + s); process.exit(2); }
}
const STRICT = argv.includes("--strict");
const OUT = path.resolve(arg("out", path.join(path.dirname(REPORT), "report-consistency.json")));
const report = JSON.parse(fs.readFileSync(REPORT, "utf8"));
const results = Array.isArray(report.results) ? report.results : [];

// Group finished renders per tile; last record per style wins (retry reruns
// replace earlier attempts), unfinished/dry-run records are ignored.
const groups = new Map();
for (const rec of results) {
  if (!rec || rec.dryRun || !rec.ok || !rec.outPath || !rec.style) continue;
  if (!fs.existsSync(rec.outPath)) continue;
  const tile = rec.tile || `z${rec.z}/${rec.x}_${rec.y}`;
  let g = groups.get(tile);
  if (!g) { g = { tile, hasWater: false, renders: new Map() }; groups.set(tile, g); }
  if (rec.promptClass === "WATER_STYLE" || rec.promptClass === "WATER_ONLY") g.hasWater = true;
  g.renders.set(rec.style, rec);
}

const tiles = [];
let passed = 0, failed = 0;
for (const g of groups.values()) {
  const renders = [];
  for (const rec of g.renders.values()) {
    const rgb = await loadIso3dRgb(fs.readFileSync(rec.outPath), 256);
    renders.push({ style: rec.style, seed: rec.seed, renderRgb: rgb });
  }
  const res = evaluateIso3dConsistency({
    tile: g.tile,
    renders,
    styles: STYLES,
    hasWater: g.hasWater,
  });
  tiles.push(res);
  if (res.ok) passed++; else failed++;
  const m = res.metrics || {};
  const fmt = (v, d = 3) => (v === null || v === undefined ? "-" : Number(v).toFixed(d));
  console.log(
    [
      String(g.tile).padEnd(18),
      "styles=" + (m.styles ? m.styles.length : 0),
      res.ok ? "PASS" : "FAIL",
      "sSpread=" + fmt(m.structureSpread),
      "gSpread=" + fmt(m.greenSpread),
      "sIoU=" + fmt(m.structureIoU),
      "gIoU=" + fmt(m.greenIoU),
      "sCent=" + fmt(m.structureCentroidShift, 1),
      "gCent=" + fmt(m.greenCentroidShift, 1),
      res.ok ? "" : res.failures.join(";"),
    ].filter(Boolean).join(" | ")
  );
}

const out = {
  generatedAt: new Date().toISOString(),
  report: REPORT,
  gateVersion: "iso3d-consistency-v1",
  limits: ISO3D_CONSISTENCY_LIMITS,
  ok: failed === 0,
  summary: { tiles: tiles.length, passed, failed, styles: STYLES },
  tiles,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(`iso3d-consistency: tiles=${tiles.length} passed=${passed} failed=${failed} out=${OUT}`);
if (STRICT && failed > 0) process.exitCode = 1;
