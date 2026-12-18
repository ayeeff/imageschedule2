#!/usr/bin/env node
// Re-score saved Stage 1 iso3d batch outputs with the CURRENT 3D (2.5D
// axonometric) gate, offline.
//
// No FLUX call, no network: for every result in a batch report.json the source
// tile is re-measured and its block masks rebuilt exactly as iso3d_batch.mjs
// does (loadIso3dRgb 256 -> analyzeIso3dRgb -> buildIso3dSourceMasks), then
// the saved styled tile is judged again by evaluateIso3dGate. Use it after a
// gate calibration to see which verdicts change before spending on a batch.
//
//   node scripts/iso3d_rescore.mjs --report <out>/report.json [--out <file>] [--water-composite]
//
// Writes <out>/report-rescored.json next to the report: each result keeps the
// previous verdict under gateBefore and gets the new one under gate.
import fs from "node:fs";
import path from "node:path";
import {
  loadIso3dRgb,
  analyzeIso3dRgb,
  evaluateIso3dGate,
  buildIso3dSourceMasks,
} from "./lib/iso3d_gate.mjs";
import { compositeIso3dWater } from "./lib/iso3d_water_composite.mjs";

const GRID = 16;
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const REPORT = arg("report", "") ? path.resolve(arg("report", "")) : "";
const WATER_COMPOSITE = argv.includes("--water-composite");
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_rescore.mjs --report <report.json> [--out <file>] [--water-composite]");
  process.exit(0);
}
if (!REPORT || !fs.existsSync(REPORT)) {
  console.error("usage: node scripts/iso3d_rescore.mjs --report <report.json> [--out <file>] [--water-composite]");
  process.exit(2);
}
const OUT = path.resolve(arg("out", path.join(path.dirname(REPORT), "report-rescored.json")));
const report = JSON.parse(fs.readFileSync(REPORT, "utf8"));
const results = Array.isArray(report.results) ? report.results : [];

const sourceCache = new Map();
async function sourceInfo(rec) {
  if (sourceCache.has(rec.srcPath)) return sourceCache.get(rec.srcPath);
  const rgb = await loadIso3dRgb(fs.readFileSync(rec.srcPath), 256);
  const a = analyzeIso3dRgb(rgb, { grid: GRID });
  const masks = buildIso3dSourceMasks(rgb, GRID);
  const v = { rgb, a, masks };
  sourceCache.set(rec.srcPath, v);
  return v;
}

const out = [];
let beforePass = 0, afterPass = 0, scored = 0;
for (const rec of results) {
  if (rec.dryRun || !rec.ok || !rec.outPath || !fs.existsSync(rec.outPath)) {
    out.push(rec);
    continue;
  }
  const si = await sourceInfo(rec);
  const dry = rec.promptClass === "LAND" || rec.promptClass === "FOREST";
  const waterTruth = dry ? 0 : si.a.waterFrac;
  const waterVerified = !dry;
  const waterMask = dry ? { grid: GRID, data: new Uint8Array(GRID * GRID) } : si.masks.waterMask;
  let renderBuf = fs.readFileSync(rec.outPath);
  let waterComposite = null;
  if (WATER_COMPOSITE) {
    // Same deterministic water pass iso3d_batch --water-composite applies
    // before gating: composite at native size, then gate the downscaled tile.
    const comp = await compositeIso3dWater({
      renderBuf,
      sourceBuf: fs.readFileSync(rec.srcPath),
      style: rec.style,
      grid: GRID,
    });
    if (comp.applied) renderBuf = comp.buf;
    waterComposite = { applied: comp.applied, ...comp.stats };
  }
  const renderRgb = await loadIso3dRgb(renderBuf, 256);
  const gate = evaluateIso3dGate({
    renderRgb,
    sourceRgb: si.rgb,
    sourceWaterFrac: waterTruth,
    sourceWaterVerified: waterVerified,
    sourceBuiltFrac: si.a.structureFrac,
    waterMask,
    builtMask: si.masks.builtMask,
    forestFrac: si.a.forestFrac,
    style: rec.style,
    grid: GRID,
  });
  scored++;
  const was = rec.gate || { ok: false, failures: ["<no-previous-gate>"] };
  if (was.ok) beforePass++;
  if (gate.ok) afterPass++;
  const fmt = (g) => (g.ok ? "PASS" : "FAIL " + (g.failures || []).map((x) => x.split(":")[0]).join(","));
  const warn = gate.warnings && gate.warnings.length ? "  warn=" + gate.warnings.join(",") : "";
  console.log(
    [
      ((rec.tile || "").split("/")[1] || rec.tile || "").padEnd(10),
      String(rec.style).padEnd(12),
      String(rec.promptClass).padEnd(12),
      "before=" + fmt(was).padEnd(28),
      "after=" + fmt(gate).padEnd(28),
      "mA=" + (gate.metrics ? gate.metrics.renderWaterFrac.toFixed(3) : "-") + warn,
    ].join(" | ")
  );
  out.push({ ...rec, gateBefore: { ok: !!was.ok, failures: was.failures || [] }, gate, ...(waterComposite ? { waterComposite } : {}) });
}
const rescored = {
  ...report,
  rescoredAt: new Date().toISOString(),
  gateVersion: "iso3d-v1",
  results: out,
};
fs.writeFileSync(OUT, JSON.stringify(rescored, null, 1));
console.log(`iso3d-rescore: scored=${scored} beforePass=${beforePass} afterPass=${afterPass} out=${OUT}`);
