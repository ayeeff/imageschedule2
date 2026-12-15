#!/usr/bin/env node
// scripts/census_class_mix.mjs
//
// FREE census. No rendering, no paid API, no splice, no upload.
//
// Answers one question: for every rendered cell, which VERIFIED classes are
// actually present in it (water / forest / buildings+land), and does that mix
// explain the gate failures?
//
// The mask source is scripts/lib/land_forest_water_mask.mjs, the same builder
// the house rules use for verified ground truth:
//   water   = verified satellite water mask INTERSECT OSM kind=ocean
//             (verified bridge corridors subtracted)
//   forest  = explicit OSM forest/wood sources, never inferred from colour
//   land    = verified source tile + vector checks + verified-not-water
//   unknown = anything without verified support (fails closed)
//
// The three-way partition this feeds is the proposed render split:
//   WATER   -> water pass
//   FOREST  -> forest pass
//   REST    -> buildings/land pass  (LAND + BUILT + GRASS + SCRUB + SAND)
//   UNKNOWN -> owned by no pass; must stay fail-closed
//
// Inputs (env):
//   RUN_ROOT                 run tree holding preflight.json + the report
//   PREFLIGHT_PATH           preflight artifact
//   REPORT_PATH              final-complete-report.json (perCell failures)
//   VECTOR_PM                OSM vector PMTiles
//   SAT_PM                   satellite PMTiles
//   SATELLITE_WATER_MASK_PM  verified satellite water mask PMTiles
//   SIZE                     mask resolution (default 512, as scan_pairs_lfw)
//   OUT_JSON / OUT_MD        artifact paths
//
// Exit codes: 0 census written, 2 inputs missing.

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { buildZ14LandForestWaterMasks, LFW_CLASSES } from "./lib/land_forest_water_mask.mjs";
import {
  WATER_FRACTION_MODE_WATER,
  WATER_FRACTION_PURE_OPEN_SEA,
  WATER_POLICY_PROVENANCE,
} from "./lib/water_policy_gate.mjs";
import { SAT_MIN_CONFIDENT_FRAC } from "./lib/preflight.mjs";

const RUN_ROOT = process.env.RUN_ROOT || "D:/github/artwork/versions/v6/post/hk-metro-sinosphere-remaining";
const PREFLIGHT_PATH = path.resolve(process.env.PREFLIGHT_PATH || path.join(RUN_ROOT, "preflight.json"));
const REPORT_PATH = path.resolve(process.env.REPORT_PATH || path.join(RUN_ROOT, "final-complete-report.json"));
const VECTOR_PM = process.env.VECTOR_PM || "D:/github/geo/site/scratch/vec/hongkong.pmtiles";
const SAT_PM = process.env.SAT_PM || "D:/github/artwork/satellite/hongkong-satellite.pmtiles";
const MASK_PM = process.env.SATELLITE_WATER_MASK_PM || "D:/github/artwork/scratch/hk-satellite-watermask-z14.pmtiles";
const SIZE = Number(process.env.SIZE || 512);
const OUT_JSON = path.resolve(process.env.OUT_JSON || path.join(RUN_ROOT, "class-mix-census.json"));
const OUT_MD = path.resolve(process.env.OUT_MD || OUT_JSON.replace(/\.json$/i, ".md"));

// Presence thresholds the census reports, so the cost/benefit of the split is
// a visible dial rather than a hidden constant.
const THRESHOLDS = [0.01, 0.02, 0.05, 0.10, 0.20];

function fail(code, message) {
  console.error(`[census] ${message}`);
  process.exit(code);
}

class Fd {
  constructor(fp) { this.fp = fp; this.fd = fs.openSync(fp, "r"); }
  getKey() { return this.fp; }
  async getBytes(offset, length) {
    const b = Buffer.allocUnsafe(length);
    const n = fs.readSync(this.fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) };
  }
}

for (const [label, p] of [["vector", VECTOR_PM], ["satellite", SAT_PM], ["water mask", MASK_PM]]) {
  if (!fs.existsSync(p)) fail(2, `${label} PMTiles not found: ${p}`);
}
if (!fs.existsSync(PREFLIGHT_PATH)) fail(2, `preflight artifact not found: ${PREFLIGHT_PATH}`);
if (!fs.existsSync(REPORT_PATH)) fail(2, `report not found: ${REPORT_PATH}`);

const vectorPm = new PMTiles(new Fd(VECTOR_PM));
await vectorPm.getHeader();
const maskPm = new PMTiles(new Fd(MASK_PM));
await maskPm.getHeader();

async function readVerifiedSatelliteMask(x, y, size) {
  const t = await maskPm.getZxy(14, x, y).catch(() => null);
  if (!t?.data) return null;
  const { data, info } = await sharp(Buffer.from(t.data)).resize(size, size, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels || 1;
  const out = new Uint8Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = data[i * ch];
  return out;
}

// Satellite confidence: the same measure the mask builder uses to fail a
// cell closed when the imagery carries no information.
async function satConfidence(buf) {
  const { data } = await sharp(buf).resize(256, 256, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let confident = 0;
  const n = Math.floor(data.length / 3);
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sum = r + g + b;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (sum <= 45 || (l < 85 && b >= g - 6 && b >= r + 6) || sum >= 165) confident++;
  }
  return confident / n;
}

// Failure reasons are grouped into families so a cross-tab reads as cause,
// not as 20 distinct strings.
function family(reason) {
  const r = String(reason || "");
  if (r.startsWith("G1-")) return "G1-geography-agreement";
  if (r.startsWith("G7-")) return "G7-reference-copy";
  if (r.startsWith("G8-")) return "G8-forest-invented-buildings";
  if (r.startsWith("G10-")) return "G10-invented-sea";
  if (r.startsWith("G11-")) return "G11-built-on-water";
  if (r.startsWith("G12-")) return "G12-dropped-water";
  if (r.startsWith("G18-")) return "G18-deep-dropped-water";
  if (r.startsWith("G16-")) return "G16-water-claim-off-class";
  if (r.startsWith("global-water-field")) return "global-water-field";
  if (r.startsWith("global-forest-field")) return "global-forest-field";
  if (r.startsWith("_sp_water_screen")) return "water-screen";
  if (r.includes("visual-inspection")) return "visual-inspection";
  if (r.includes("noFakeWater")) return "noFakeWater";
  if (r.includes("noFakeCity")) return "noFakeCity";
  if (r.includes("noInventedLand")) return "noInventedLand";
  if (r.includes("cSatMinMet")) return "cSatMinMet";
  if (r.includes("cSatAboveRef")) return "cSatAboveRef";
  if (r.includes("modeSupport")) return "modeSupport";
  if (r.includes("render-gate-not-passed")) return "render-gate-not-passed";
  if (r.includes("rendererGateOk")) return "rendererGateOk";
  return r;
}

function classesPresent(fractions, threshold) {
  const present = [];
  if ((fractions.water || 0) >= threshold) present.push("WATER");
  if ((fractions.forest || 0) >= threshold) present.push("FOREST");
  const rest = (fractions.land || 0) + (fractions.built || 0) + (fractions.grass || 0) +
    (fractions.scrub || 0) + (fractions.sand || 0);
  if (rest >= threshold) present.push("REST");
  return present;
}

const report = JSON.parse(fs.readFileSync(REPORT_PATH, "utf8"));
const preflight = JSON.parse(fs.readFileSync(PREFLIGHT_PATH, "utf8"));
const pfMap = new Map();
for (const c of preflight.cells || []) {
  if (c.tileId) pfMap.set(String(c.tileId).replace(/^z/, ""), c);
}

const cells = report.perCell || [];
console.log(`=== free class-mix census ===`);
console.log(`run      ${RUN_ROOT}`);
console.log(`cells    ${cells.length}`);
console.log(`mask     ${SIZE}x${SIZE} per cell`);
console.log(`vector   ${VECTOR_PM}`);
console.log(`mask pm  ${MASK_PM}`);
console.log(``);

const rows = [];
for (let i = 0; i < cells.length; i++) {
  const pc = cells[i];
  const m = /^z?14\/(\d+)\/(\d+)$/.exec(String(pc.tileId || ""));
  if (!m) continue;
  const x = Number(m[1]), y = Number(m[2]);

  const satPath = pc.satelliteRenderInput || path.join(RUN_ROOT, "satellite-render-input", `hongkong-z14-${x}-${y}-satellite-ref.jpg`);
  if (!fs.existsSync(satPath)) {
    rows.push({ tileId: pc.tileId, x, y, error: "satellite-input-missing" });
    continue;
  }
  const satelliteBuf = fs.readFileSync(satPath);
  const satelliteMask = await readVerifiedSatelliteMask(x, y, SIZE);
  const satConfidentFrac = await satConfidence(satelliteBuf);

  const lfw = await buildZ14LandForestWaterMasks({
    vecPm: vectorPm,
    x14: x,
    y14: y,
    size: SIZE,
    satelliteBuf,
    satelliteMask,
    verifiedSatellite: true,
    satConfidentFrac,
    waterMaskProvenance: WATER_POLICY_PROVENANCE,
    sourceProvenance: { satellite: SAT_PM, osmVector: VECTOR_PM, satelliteWaterMask: MASK_PM },
  });

  const pf = pfMap.get(`14/${x}/${y}`) || pfMap.get(pc.tileId) || {};
  const waterFraction = lfw.waterFraction ?? 0;
  const hasBridges = lfw.hasBridgesOverWater === true;
  const pureSea = waterFraction >= WATER_FRACTION_PURE_OPEN_SEA && !hasBridges;

  const rendererFailures = pc.rendererFailures || [];
  const postFailures = pc.postRenderFailures || [];
  const fam = {};
  for (const r of [...rendererFailures, ...postFailures]) {
    const k = family(r);
    fam[k] = (fam[k] || 0) + 1;
  }

  const row = {
    tileId: pc.tileId,
    x,
    y,
    cellClass: pc.class || "",
    mode: pf.mode || "",
    promptClass: pf.promptClass || "",
    verified: lfw.verified === true,
    lfwFailures: lfw.failures || [],
    waterFraction,
    hasBridges,
    pureSea,
    fractions: lfw.fractions || {},
    unknownFrac: (lfw.fractions && lfw.fractions.unknown) || 0,
    present: {},
    rendererGateOk: pc.rendererGateOk === true,
    postRenderOk: pc.postRenderOk === true,
    failureFamilies: fam,
  };
  for (const t of THRESHOLDS) {
    const p = classesPresent(lfw.fractions || {}, t);
    row.present[String(t)] = p;
    row.present[String(t) + "sig"] = p.length ? p.join("+") : "NONE";
  }
  rows.push(row);

  if ((i + 1) % 25 === 0 || i === cells.length - 1) {
    console.log(`  ${i + 1}/${cells.length} cells measured`);
  }
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------
const measured = rows.filter((r) => !r.error);
const unverified = measured.filter((r) => !r.verified);
const verified = measured.filter((r) => r.verified);

function tally(list, keyFn) {
  const out = new Map();
  for (const r of list) {
    const k = keyFn(r);
    if (!out.has(k)) out.set(k, { count: 0, postPass: 0, rendererPass: 0, cells: [], families: {} });
    const e = out.get(k);
    e.count++;
    if (r.postRenderOk) e.postPass++;
    if (r.rendererGateOk) e.rendererPass++;
    e.cells.push(r.tileId);
    for (const [f, n] of Object.entries(r.failureFamilies || {})) e.families[f] = (e.families[f] || 0) + n;
  }
  return out;
}

const bySignature = tally(verified, (r) => r.present["0.02sig"]);
const byCellClass = tally(verified, (r) => r.cellClass || "(none)");

// Failure family x class signature, to show which cause belongs to which mix.
const familyBySignature = new Map();
for (const r of verified) {
  const sig = r.present["0.02sig"];
  if (!familyBySignature.has(sig)) familyBySignature.set(sig, {});
  for (const [f, n] of Object.entries(r.failureFamilies || {})) {
    familyBySignature.get(sig)[f] = (familyBySignature.get(sig)[f] || 0) + n;
  }
}

// Call projection. Current behaviour is one FLUX call per non-pure-sea cell.
const currentCalls = verified.filter((r) => !r.pureSea).length;
const projections = THRESHOLDS.map((t) => {
  let mixedOnly = 0;
  let always3 = 0;
  for (const r of verified) {
    if (r.pureSea) continue;
    const p = r.present[String(t)] || [];
    mixedOnly += Math.max(1, p.length);
    always3 += 3;
  }
  return {
    threshold: t,
    mixedOnlyCalls: mixedOnly,
    always3Calls: always3,
    mixedOnlyVsCurrent: +(mixedOnly / Math.max(1, currentCalls)).toFixed(3),
    always3VsCurrent: +(always3 / Math.max(1, currentCalls)).toFixed(3),
    cellsWithWaterAndLand: verified.filter((r) => {
      const p = r.present[String(t)] || [];
      return p.includes("WATER") && p.includes("REST");
    }).length,
    cellsWithForestAndLand: verified.filter((r) => {
      const p = r.present[String(t)] || [];
      return p.includes("FOREST") && p.includes("REST");
    }).length,
  };
});

const out = {
  generatedAt: new Date().toISOString(),
  runRoot: RUN_ROOT,
  size: SIZE,
  thresholds: THRESHOLDS,
  totals: {
    cellsInReport: cells.length,
    measured: measured.length,
    verified: verified.length,
    unverified: unverified.length,
    currentFluxCalls: currentCalls,
  },
  projections,
  bySignature: Object.fromEntries([...bySignature.entries()].map(([k, v]) => [k, { ...v, cells: v.cells }])),
  byCellClass: Object.fromEntries([...byCellClass.entries()].map(([k, v]) => [k, { ...v, cells: v.cells }])),
  familyBySignature: Object.fromEntries(familyBySignature.entries()),
  cells: rows,
};

fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2));

// ---------------------------------------------------------------------------
// Readable report
// ---------------------------------------------------------------------------
const md = [];
md.push(`# Class-mix census - ${path.basename(RUN_ROOT)}`);
md.push("");
md.push(`Free measurement. No rendering, no paid API, no splice, no upload.`);
md.push("");
md.push(`Generated ${out.generatedAt}. Mask resolution ${SIZE}x${SIZE} per cell.`);
md.push("");
md.push(`## Totals`);
md.push("");
md.push(`| metric | value |`);
md.push(`|---|---:|`);
md.push(`| cells in report | ${cells.length} |`);
md.push(`| cells measured | ${measured.length} |`);
md.push(`| verified mask | ${verified.length} |`);
md.push(`| unverified (fails closed) | ${unverified.length} |`);
md.push(`| FLUX calls today (1 per non-pure-sea cell) | ${currentCalls} |`);
md.push("");
md.push(`## Class mix vs outcome (threshold ${THRESHOLDS[1]} of cell area)`);
md.push("");
md.push(`| signature | cells | postRender pass | renderer pass | top failure families |`);
md.push(`|---|---:|---:|---:|---|`);
for (const [sig, v] of [...bySignature.entries()].sort((a, b) => b[1].count - a[1].count)) {
  const fams = Object.entries(v.families).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f, n]) => `${f} ${n}`).join(", ");
  md.push(`| ${sig} | ${v.count} | ${v.postPass}/${v.count} | ${v.rendererPass}/${v.count} | ${fams} |`);
}
md.push("");
md.push(`## By pipeline cell class`);
md.push("");
md.push(`| class | cells | postRender pass | renderer pass |`);
md.push(`|---|---:|---:|---:|`);
for (const [cls, v] of [...byCellClass.entries()].sort((a, b) => b[1].count - a[1].count)) {
  md.push(`| ${cls} | ${v.count} | ${v.postPass}/${v.count} | ${v.rendererPass}/${v.count} |`);
}
md.push("");
md.push(`## Call-count projection`);
md.push("");
md.push(`Current: ${currentCalls} FLUX calls (one per non-pure-sea cell).`);
md.push("");
md.push(`| presence threshold | mixed-only calls | vs today | always-3 calls | vs today | cells water+land | cells forest+land |`);
md.push(`|---:|---:|---:|---:|---:|---:|---:|`);
for (const p of projections) {
  md.push(`| ${(p.threshold * 100).toFixed(0)}% | ${p.mixedOnlyCalls} | x${p.mixedOnlyVsCurrent} | ${p.always3Calls} | x${p.always3VsCurrent} | ${p.cellsWithWaterAndLand} | ${p.cellsWithForestAndLand} |`);
}
md.push("");
md.push(`## Failure families per signature`);
md.push("");
for (const [sig, fams] of Object.entries(familyBySignature)) {
  md.push(`**${sig}** - ${Object.entries(fams).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} (${n})`).join(", ")}`);
  md.push("");
}
fs.writeFileSync(OUT_MD, md.join("\n"));

console.log("");
console.log(`=== census complete ===`);
console.log(`measured ${measured.length} (verified ${verified.length}, unverified ${unverified.length})`);
console.log(`current FLUX calls ${currentCalls}`);
console.log("");
console.log("signature            cells  postPass  top families");
for (const [sig, v] of [...bySignature.entries()].sort((a, b) => b[1].count - a[1].count)) {
  const fams = Object.entries(v.families).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f, n]) => `${f}:${n}`).join(" ");
  console.log(`  ${sig.padEnd(20)} ${String(v.count).padStart(4)}  ${String(v.postPass + "/" + v.count).padStart(8)}  ${fams}`);
}
console.log("");
for (const p of projections) {
  console.log(`  threshold ${(p.threshold * 100).toFixed(0).padStart(3)}%  mixed-only ${String(p.mixedOnlyCalls).padStart(4)} (x${p.mixedOnlyVsCurrent})   always-3 ${String(p.always3Calls).padStart(4)} (x${p.always3VsCurrent})   water+land ${p.cellsWithWaterAndLand}  forest+land ${p.cellsWithForestAndLand}`);
}
console.log("");
console.log(`json ${OUT_JSON}`);
console.log(`md   ${OUT_MD}`);
