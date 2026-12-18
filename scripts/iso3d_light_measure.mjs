#!/usr/bin/env node
// Measure the Stage 1 iso3d lighting benchmark over an AI render sample.
//
// Measure: per tile, mean OKLab L over every pixel (0..1). Per style and over
// the whole sample: relative range = (max - min) / mean of those tile means.
// Benchmark: every style and the whole sample must stay within 10%
// (ISO3D_LIGHT_MAX_DEVIATION in lib/iso3d_lightnorm.mjs).
//
//   node scripts/iso3d_light_measure.mjs --dir <renders root> [--out file.json]
//        walks <root>/<style>/z<z>/<x>_<y>.png
//   node scripts/iso3d_light_measure.mjs --report <report.json> [--light]
//        measures batch results: rec.outPath, or rec.lightPath with --light
//   node scripts/iso3d_light_measure.mjs --pairs <full-pair-run dir> [--light]
//        measures a collected pair folder through its manifest.json
//   options: [--max-deviation 0.10] [--json]
//
// Exit code 0 when the benchmark passes, 1 when it fails, 2 on bad usage.
import fs from "node:fs";
import path from "node:path";
import { ISO3D_STYLES } from "./lib/iso3d_prompts.mjs";
import {
  ISO3D_LIGHT_MAX_DEVIATION,
  measureIso3dLightBuffer,
  summarizeIso3dLightRange,
} from "./lib/iso3d_lightnorm.mjs";

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const DIR = arg("dir", "");
const REPORT = arg("report", "");
const PAIRS = arg("pairs", "");
const OUT = arg("out", "");
const USE_LIGHT = argv.includes("--light");
const JSON_ONLY = argv.includes("--json");
const MAX_DEV = Number(arg("max-deviation", String(ISO3D_LIGHT_MAX_DEVIATION)));
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_light_measure.mjs --dir <renders root> [--out file.json] [--max-deviation 0.10] [--json]");
  console.log("       node scripts/iso3d_light_measure.mjs --report <report.json> [--light] [--out file.json] [--max-deviation 0.10] [--json]");
  console.log("       node scripts/iso3d_light_measure.mjs --pairs <full-pair-run dir> [--light] [--out file.json] [--max-deviation 0.10] [--json]");
  process.exit(0);
}
if (!Number.isFinite(MAX_DEV) || MAX_DEV <= 0) { console.error("bad --max-deviation: " + arg("max-deviation", "")); process.exit(2); }
if (!DIR && !REPORT && !PAIRS) { console.error("usage: node scripts/iso3d_light_measure.mjs --dir <renders root> | --report <report.json> [--light] | --pairs <dir> [--light]"); process.exit(2); }

const samples = [];
if (DIR) {
  const root = path.resolve(DIR);
  for (const style of ISO3D_STYLES) {
    const styleDir = path.join(root, style);
    if (!fs.existsSync(styleDir)) continue;
    for (const z of fs.readdirSync(styleDir).sort()) {
      const zDir = path.join(styleDir, z);
      if (!fs.statSync(zDir).isDirectory()) continue;
      for (const f of fs.readdirSync(zDir).sort()) {
        if (!/\.(png|jpe?g)$/i.test(f)) continue;
        const p = path.join(zDir, f);
        const m = await measureIso3dLightBuffer(fs.readFileSync(p));
        samples.push({ style, id: z + "/" + f.replace(/\.(png|jpe?g)$/i, ""), path: p, meanL: m.meanL, p05: m.p05, p50: m.p50, p95: m.p95 });
      }
    }
  }
} else if (PAIRS) {
  const root = path.resolve(PAIRS);
  const man = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  for (const c of man.cells || []) {
    const rel = USE_LIGHT ? (c.lightFile || null) : ("renders/" + c.chosenFile);
    if (!rel) continue;
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    const m = await measureIso3dLightBuffer(fs.readFileSync(p));
    samples.push({ style: c.style, id: "set" + c.set + "|" + c.tile, path: p, meanL: m.meanL, p05: m.p05, p50: m.p50, p95: m.p95 });
  }
} else {
  const report = JSON.parse(fs.readFileSync(path.resolve(REPORT), "utf8"));
  for (const rec of report.results || []) {
    const p = USE_LIGHT ? (rec.lightPath || null) : rec.outPath;
    if (!p || !fs.existsSync(p)) continue;
    const m = await measureIso3dLightBuffer(fs.readFileSync(p));
    samples.push({ style: rec.style, id: String(rec.tile || "").replace("z15/", "") + "|" + rec.style, path: p, meanL: m.meanL, p05: m.p05, p50: m.p50, p95: m.p95 });
  }
}
if (!samples.length) { console.error("no renders found for the benchmark"); process.exit(2); }
const summary = summarizeIso3dLightRange(samples, { maxDeviation: MAX_DEV });
const result = { measuredAt: new Date().toISOString(), source: DIR ? { dir: path.resolve(DIR) } : PAIRS ? { pairs: path.resolve(PAIRS), light: USE_LIGHT } : { report: path.resolve(REPORT), light: USE_LIGHT }, ...summary, samples };
if (OUT) fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
if (JSON_ONLY) {
  console.log(JSON.stringify(result, null, 1));
} else {
  console.log("iso3d-light-measure: tiles=" + summary.overall.n + " threshold=" + summary.thresholdPct + "%");
  for (const [style, s] of Object.entries(summary.perStyle)) {
    const mark = s.relRange !== null && s.relRange <= MAX_DEV ? "PASS" : "FAIL";
    console.log("  " + style.padEnd(13) + mark + "  n=" + String(s.n).padEnd(3) + " meanL=" + s.meanL.toFixed(3) + " min=" + s.minL.toFixed(3) + " max=" + s.maxL.toFixed(3) + " relRange=" + (s.relRange * 100).toFixed(1) + "%");
  }
  console.log("  " + "ALL".padEnd(13) + (summary.pass ? "PASS" : "FAIL") + "  n=" + String(summary.overall.n).padEnd(3) + " meanL=" + summary.overall.meanL.toFixed(3) + " min=" + summary.overall.minL.toFixed(3) + " max=" + summary.overall.maxL.toFixed(3) + " relRange=" + (summary.overall.relRange * 100).toFixed(1) + "%");
  if (OUT) console.log("  out=" + path.resolve(OUT));
}
process.exit(summary.pass ? 0 : 1);
