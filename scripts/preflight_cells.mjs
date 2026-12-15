#!/usr/bin/env node
// Preflight for the FLUX.2 Klein 4B generation workflow.
//
// Measures every cell that a jobs file asks to render and judges it against the
// v1-v5 defect classes BEFORE any paid call:
//
//   ocean        W1/W2/W3  verified waterFraction only (satellite mask ∩ OSM kind=ocean)
//   water        W4/W5/W6  routing thresholds and class-correct prompt wording
//   defect       G0/G1/C1  ground truth present, informative, and located correctly
//   fog-borders  F1/F2/F3  wide style reference, full-bleed clause, exactly two pictures
//   pasted-block F4/F5/F6  reference is not the cell, not a queued defect, aspect-gated
//
// Output: preflight.json (consumed by scripts/fixwater_klein4b.mjs, which refuses
// to run without it) plus preflight-report.md for a human read.
//
// Exit codes: 0 all cells passed, 1 any cell failed closed, 2 inputs missing.
//
// Inputs (env):
//   JOBS_PATH                    jobs JSON (same file the renderer uses)
//   SAT_ROOT                     directory holding the per-cell satellite reference JPEGs
//   PREFLIGHT_OUT                output JSON path (default: <jobs dir>/preflight.json)
//   VECTOR_PM                    OSM vector PMTiles for <city> (local path or r2:<key>)
//   SATELLITE_WATER_MASK_PM      verified satellite water mask PMTiles (local or r2:<key>)
//   SAT_PMTILES                  optional <city>-satellite.pmtiles (local or r2:<key>)
//   PREFLIGHT_DEFECT_QUEUE       optional JSON list of cells already queued as defects
//   PREFLIGHT_ALLOW_UNVERIFIED   "1" records unverified cells instead of failing them
//
// Never calls a model. Never writes a tile.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { buildZ14WaterMask } from "./lib/water_mask.mjs";
import {
  COVER_GRID,
  STRUCT_GRID,
  STRUCT_FLOATS,
  classifySourceCover,
  coverBlocks,
  downsampleWaterMask,
  encodeBlockMap,
  structBlocks,
} from "./lib/cover_classify.mjs";
import { evaluateSourceGates } from "./lib/render_gates.mjs";
import { WATER_POLICY_PROVENANCE } from "./lib/water_policy_gate.mjs";
import { buildAuditedCellPrompt, themePromptFor } from "./lib/prompts.mjs";
import {
  COASTAL_PROMPT_MIN_WATER,
  PREFLIGHT_VERSION,
  WATER_FRACTION_MODE_WATER,
  SAT_MIN_CONFIDENT_FRAC,
  SAT_CONFIDENT_WATER_SUM,
  SAT_CONFIDENT_LAND_SUM,
  SAT_CONTRAST_MIN,
  classifyAspect,
  cellFromTileId,
  evaluatePreflightCell,
  promptClassFor,
  routeMode,
  summarisePreflight,
  DEFECT_CLASS_RULES,
  ESTIMATED_USD_PER_CELL,
  ESTIMATED_RETRY_OVERHEAD,
} from "./lib/preflight.mjs";

const JOBS_PATH = path.resolve(process.env.JOBS_PATH || "fixwater_hk/jobs.json");
const SAT_ROOT = process.env.SAT_ROOT || "fixwater_hk";
const PREFLIGHT_OUT = path.resolve(
  process.env.PREFLIGHT_OUT || path.join(path.dirname(JOBS_PATH), "preflight.json")
);
const REPORT_OUT = PREFLIGHT_OUT.replace(/\.json$/i, "") + "-report.md";
const ALLOW_UNVERIFIED = process.env.PREFLIGHT_ALLOW_UNVERIFIED === "1";
// Append the class-safe theme detail to the class base. Set to "0" to store the
// class base alone.
const THEME_DETAIL = process.env.PREFLIGHT_THEME_DETAIL !== "0";
const MASK_SIZE = 512;

// ---------------------------------------------------------------------------
// File sources: local path, or r2:<key> downloaded with the same R2 creds the
// renderer's sibling scripts use. No silent fallback: absence fails closed.
// ---------------------------------------------------------------------------

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-"));

async function resolveSource(spec, label) {
  const s = String(spec || "").trim();
  if (!s) return null;
  if (!s.startsWith("r2:")) return fs.existsSync(s) ? s : null;

  const key = s.slice(3);
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const accessKeyId = process.env.R2_DATALAKE_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_DATALAKE_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) {
    console.error(`[preflight] ${label}: r2: source requested but R2 credentials are absent`);
    return null;
  }
  const { S3Client, GetObjectCommand } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  const out = path.join(tmpDir, key.replace(/[\\/]/g, "_"));
  const res = await s3.send(new GetObjectCommand({ Bucket: "globe", Key: key }));
  const body = Buffer.from(await res.Body.transformToByteArray());
  fs.writeFileSync(out, body);
  console.log(`[preflight] ${label}: r2:${key} -> ${out} (${body.length} B)`);
  return out;
}

class Fd {
  constructor(fp) {
    this.fp = fp;
    this.fd = fs.openSync(fp, "r");
  }
  getKey() {
    return this.fp;
  }
  async getBytes(offset, length) {
    const b = Buffer.allocUnsafe(length);
    const n = fs.readSync(this.fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) };
  }
}

// ---------------------------------------------------------------------------
// Satellite measurement
// ---------------------------------------------------------------------------

// Confident pixels only. A tile whose pixels all sit in the ambiguous middle is
// a placeholder, not ground truth (Qingdao z14/13672/6431 measured this way).
async function measureSatellite(buf) {
  const { data } = await sharp(buf).resize(256, 256, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = Math.floor(data.length / 3);
  let confident = 0;
  let sumLum = 0;
  let sumLum2 = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sum = r + g + b;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    sumLum += l;
    sumLum2 += l * l;
    const confidentWater = sum <= SAT_CONFIDENT_WATER_SUM || (l < 85 && b >= g - 6 && b >= r + 6);
    const confidentLand = sum >= SAT_CONFIDENT_LAND_SUM;
    if (confidentWater || confidentLand) confident++;
  }
  const mean = sumLum / n;
  const variance = Math.max(0, sumLum2 / n - mean * mean);
  return {
    present: true,
    confidentFrac: confident / n,
    contrast: Math.sqrt(variance),
    meanLum: mean,
  };
}

// Optional vector raster (vecgrey) for the "both contrasts < 6" featureless test.
async function measureVectorContrast(satFile) {
  const base = path.basename(satFile).replace(/-satellite-ref\..*$/i, "");
  for (const suffix of ["-vecgrey.jpg", "-vecgrey.png", "-vec.jpg", "-vec.png"]) {
    const p = path.join(SAT_ROOT, base + suffix);
    if (!fs.existsSync(p)) continue;
    const { data } = await sharp(p).resize(256, 256, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    let sum = 0, sum2 = 0;
    for (let i = 0; i < data.length; i++) {
      sum += data[i];
      sum2 += data[i] * data[i];
    }
    const mean = sum / data.length;
    return { contrast: Math.sqrt(Math.max(0, sum2 / data.length - mean * mean)), source: p, measured: true };
  }
  return { contrast: 0, source: null, measured: false };
}

async function loadVerifiedSatelliteMask(pm, x, y) {
  if (!pm) return null;
  const t = await pm.getZxy(14, x, y).catch(() => null);
  if (!t?.data) return null;
  const { data, info } = await sharp(Buffer.from(t.data)).resize(MASK_SIZE, MASK_SIZE, { fit: "fill", kernel: "nearest" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const channels = info.channels || 1;
  if (channels === 1) return data;
  const out = new Uint8Array(info.width * info.height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * channels];
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

if (!fs.existsSync(JOBS_PATH)) {
  console.error(`[preflight] jobs file not found: ${JOBS_PATH}`);
  process.exit(2);
}
const jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));
if (!Array.isArray(jobs) || jobs.length === 0) {
  console.error(`[preflight] jobs file is empty: ${JOBS_PATH}`);
  process.exit(2);
}

const vectorPath = await resolveSource(process.env.VECTOR_PM || process.env.VECTOR_PMTILES || process.env.VECTOR_PM_PATH, "vector");
const maskPath = await resolveSource(process.env.SATELLITE_WATER_MASK_PM || process.env.SATELLITE_WATER_MASK_PMTILES, "satellite-water-mask");
const satPmPath = await resolveSource(process.env.SAT_PMTILES || process.env.SATELLITE_PMTILES, "satellite-pmtiles");

if (!vectorPath) console.error("[preflight] WARNING: no VECTOR_PM. Every cell will fail G0-no-vector-tile (fail closed).");
// Absence of the city-wide satellite water mask is not a warning. Without it no
// cell can be water-verified, so every route is a guess: a 75.6% open-sea cell
// was rendered as forest on 11 Dec 2026 exactly this way. Fail closed city-wide.
const MASK_ABSENT = !maskPath;
if (MASK_ABSENT) {
  console.error(
    "[preflight] no SATELLITE_WATER_MASK_PM: every cell fails closed (W1-water-mask-absent-city-wide). " +
    "Supply the verified satellite water mask or do not render this city."
  );
}

const vectorPm = vectorPath ? new PMTiles(new Fd(vectorPath)) : null;
const maskPm = maskPath ? new PMTiles(new Fd(maskPath)) : null;
const satPm = satPmPath ? new PMTiles(new Fd(satPmPath)) : null;
if (vectorPm) await vectorPm.getHeader();
if (maskPm) await maskPm.getHeader();
if (satPm) await satPm.getHeader();

let defectQueue = [];
if (process.env.PREFLIGHT_DEFECT_QUEUE && fs.existsSync(process.env.PREFLIGHT_DEFECT_QUEUE)) {
  const raw = JSON.parse(fs.readFileSync(process.env.PREFLIGHT_DEFECT_QUEUE, "utf8"));
  defectQueue = Array.isArray(raw) ? raw : raw.cells || raw.queue || [];
}

const cells = [];
for (const job of jobs) {
  const coords = cellFromTileId(job.tileId);
  const satPath = path.join(SAT_ROOT, job.satFile);

  let satMeasure = { present: false, confidentFrac: 0, contrast: 0, meanLum: 0 };
  let satBuf = null;
  if (fs.existsSync(satPath)) {
    satBuf = fs.readFileSync(satPath);
    satMeasure = await measureSatellite(satBuf);
  }
  // Prefer the real satellite PMTiles tile when available; it is the ground truth
  // the water mask is derived from, not a derived reference JPEG.
  if (satPm && coords) {
    const t = await satPm.getZxy(14, coords.x, coords.y).catch(() => null);
    if (t?.data) satMeasure = await measureSatellite(Buffer.from(t.data));
  }

  const vecMeasure = await measureVectorContrast(job.satFile);

  let vectorPresent = false;
  if (vectorPm && coords) {
    const vt = await vectorPm.getZxy(14, coords.x, coords.y).catch(() => null);
    vectorPresent = Boolean(vt?.data);
  }

  let waterFraction = 0;
  let mudflatFraction = 0;
  let waterFractionVerified = false;
  let waterMaskProvenance = "";
  let hasBridgesOverWater = false;
  let verifiedWaterMask = null;
  if (vectorPm && maskPm && coords) {
    const satelliteMask = await loadVerifiedSatelliteMask(maskPm, coords.x, coords.y);
    if (satelliteMask) {
      const merged = await buildZ14WaterMask(vectorPm, coords.x, coords.y, MASK_SIZE, true, satelliteMask);
      if (merged) {
        waterFraction = merged.waterFraction;
        waterFractionVerified = true;
        waterMaskProvenance = WATER_POLICY_PROVENANCE;
        hasBridgesOverWater = merged.hasBridgesOverWater === true;
        verifiedWaterMask = merged.mask;
        vectorPresent = true;
        if (merged.mask) {
          let mudPx = 0;
          for (let i = 0; i < merged.mask.length; i++) {
            if (merged.mask[i] >= 128 && satelliteMask[i] >= 128 && satelliteMask[i] < 224) mudPx++;
          }
          mudflatFraction = mudPx / merged.mask.length;
        }
      }
    }
  }

  // Satellite land cover: FLATNESS-FIRST, never hue-only.
  // The hue-only rule counted harbour water as forest, because Hong Kong
  // harbour and Hong Kong canopy are the same green in Sentinel-2 imagery. That
  // sent 22 harbour cells down a forest prompt, and the model painted the
  // harbour over. The same classifier runs on the render in the renderer gate,
  // so preflight and the renderer cannot disagree about what a cell contains.
  let satCover = {};
  let sourceCover = null;
  if (satBuf) {
    const rgb = await sharp(satBuf).resize(256, 256, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const src = { data: rgb.data, width: rgb.info.width, height: rgb.info.height };
    const blocks = coverBlocks(src, { grid: COVER_GRID });
    const kinds = classifySourceCover(blocks);
    const structs = structBlocks(src, { grid: STRUCT_GRID });
    let forest = 0, water = 0, terrain = 0, built = 0;
    for (const k of kinds) {
      if (k === 2) forest++;
      else if (k === 1) water++;
      else if (k === 3) terrain++;
    }
    for (let i = 0; i < structs.data.length; i += STRUCT_FLOATS) built += structs.data[i];
    const coverN = COVER_GRID * COVER_GRID;
    satCover = {
      forestFrac: forest / coverN,
      builtFrac: built / (STRUCT_GRID * STRUCT_GRID),
      waterFrac: water / coverN,
      terrainFrac: terrain / coverN,
    };
    // The classification travels to the renderer inside this artifact, so the
    // render can be compared with its source POSITIONALLY.
    sourceCover = {
      grid: COVER_GRID,
      kinds: encodeBlockMap(kinds),
      forestFrac: satCover.forestFrac,
      waterFrac: satCover.waterFrac,
      terrainFrac: satCover.terrainFrac,
    };
  }

  // Verified open water, per block. Only verified water may carry structures
  // or be painted over: a building on the airport apron is not a violation.
  const sourceWater = verifiedWaterMask
    ? { grid: STRUCT_GRID, water: encodeBlockMap(downsampleWaterMask(verifiedWaterMask, MASK_SIZE, STRUCT_GRID)) }
    : null;

  const route = routeMode({
    requestedMode: job.mode || "water",
    waterFraction,
    waterFractionVerified,
    vectorPresent,
    satCover,
    hasBridgesOverWater,
  });
  const promptClass = promptClassFor({ ...route, waterFractionVerified });
  // Coastal: verified open water is visible in the cell, but the cell is not a
  // water cell. These cells still need coastal wording, or the model paints the
  // harbour over with land or trees.
  // A forest cell with a little verified water is not "coastal": its prompt
  // keeps the forest wording and carries the measured water clause by
  // construction, so S4 has nothing to require of it.
  const coastal = waterFractionVerified
    && waterFraction >= COASTAL_PROMPT_MIN_WATER
    && waterFraction < WATER_FRACTION_MODE_WATER
    && promptClass !== "FOREST";
  const waterPctLabel = `${(waterFraction * 100).toFixed(1)}%`;
  const hasMudflatWater = waterFractionVerified && mudflatFraction >= 0.02;
  const mudflatPctLabel = `${(mudflatFraction * 100).toFixed(1)}%`;
  // The prompt stored in the artifact is the string every renderer sends: the
  // class base plus the class-safe theme detail, audited as one string.
  const themePrompt = THEME_DETAIL
    ? themePromptFor({ style: job.style, city: job.city, tileId: job.tileId })
    : "";
  const builtPrompt = buildAuditedCellPrompt({
    city: job.city || "",
    style: job.style,
    promptClass,
    mode: route.mode,
    waterPctLabel,
    bridgesLabel: hasBridgesOverWater ? "yes" : "no",
    themePrompt,
    bridgesOverWaterVerified: hasBridgesOverWater === true,
    hasVerifiedWater: waterFractionVerified === true && waterFraction > 0,
    hasMudflatWater,
    mudflatPctLabel,
    sourceCover,
    sourceWater,
  });
  const prompt = builtPrompt.prompt;

  const picture2 = job.picture2 || job.nbr || job.ref;
  let picture2Width = 0;
  let picture2Height = 0;
  if (picture2 && fs.existsSync(path.resolve(picture2))) {
    const md = await sharp(path.resolve(picture2)).metadata();
    picture2Width = md.width || 0;
    picture2Height = md.height || 0;
  }

  const verdict = evaluatePreflightCell({
    tileId: job.tileId,
    saveAs: job.saveAs,
    style: job.style,
    city: job.city,
    cellPath: job.saveAs,
    satFile: job.satFile,
    picture1: job.satFile,
    picture2,
    picture2TileId: job.picture2TileId || job.nbrTileId || "",
    cellTileId: job.tileId,
    pictures: 2,
    picture2Width,
    picture2Height,
    defectQueue,
    satPresent: satMeasure.present,
    satConfidentFrac: satMeasure.confidentFrac,
    satContrast: satMeasure.contrast,
    vectorContrast: vecMeasure.contrast,
    vectorPresent,
    waterFraction,
    waterFractionVerified,
    waterMaskProvenance,
    hasBridgesOverWater,
    satCover,
    requestedMode: job.mode || "water",
    promptClass,
    prompt,
  });

  if (!vecMeasure.measured) verdict.warnings.push("G0-vector-contrast-unmeasured");
  verdict.measured = {
    satMeanLum: +satMeasure.meanLum.toFixed(1),
    satCover: {
      forestFrac: +(satCover.forestFrac || 0).toFixed(3),
      builtFrac: +(satCover.builtFrac || 0).toFixed(3),
      waterFrac: +(satCover.waterFrac || 0).toFixed(3),
      terrainFrac: +(satCover.terrainFrac || 0).toFixed(3),
    },
    sourceCover,
    sourceWater,
    coastal,
    waterPctLabel,
    mudflatFraction: +mudflatFraction.toFixed(4),
    hasMudflatWater,
    vectorContrastSource: vecMeasure.source,
  };
  verdict.mudflatFraction = +mudflatFraction.toFixed(4);
  verdict.hasMudflatWater = hasMudflatWater;
  verdict.prompt = prompt;

  // The source-side gate set. Everything that can be decided from the source
  // is decided here, before any credit is spent.
  const sourceGates = evaluateSourceGates({
    tileId: job.tileId,
    mode: route.mode,
    promptClass,
    waterFraction,
    waterFractionVerified,
    waterMaskProvenance,
    hasBridgesOverWater,
    satCover,
    sourceCover,
    sourceWater,
    coastal,
  });
  verdict.sourceGates = sourceGates;
  if (!sourceGates.ok) {
    verdict.failures.push(...sourceGates.failures);
    verdict.preflightOk = false;
  }

  if (MASK_ABSENT) {
    verdict.failures.push("W1-water-mask-absent-city-wide");
    verdict.preflightOk = false;
  }
  cells.push(verdict);
}

const summary = summarisePreflight(cells);
const failed = cells.filter((c) => !c.preflightOk);

const out = {
  preflightVersion: PREFLIGHT_VERSION,
  generatedAt: new Date().toISOString(),
  model: "@cf/black-forest-labs/flux-2-klein-4b",
  jobsPath: JOBS_PATH,
  inputs: {
    satRoot: SAT_ROOT,
    vectorPm: vectorPath,
    satelliteWaterMaskPm: maskPath,
    satellitePmtiles: satPmPath,
    defectQueue: process.env.PREFLIGHT_DEFECT_QUEUE || null,
    allowUnverified: ALLOW_UNVERIFIED,
  },
  limits: {
    satMinConfidentFrac: SAT_MIN_CONFIDENT_FRAC,
    satConfidentWaterSum: SAT_CONFIDENT_WATER_SUM,
    satConfidentLandSum: SAT_CONFIDENT_LAND_SUM,
    satContrastMin: SAT_CONTRAST_MIN,
    estimatedUsdPerCell: ESTIMATED_USD_PER_CELL,
    estimatedRetryOverhead: ESTIMATED_RETRY_OVERHEAD,
  },
  defectClassRules: DEFECT_CLASS_RULES,
  summary,
  cells,
};
fs.mkdirSync(path.dirname(PREFLIGHT_OUT), { recursive: true });
fs.writeFileSync(PREFLIGHT_OUT, JSON.stringify(out, null, 2));

// Human report
const lines = [];
lines.push(`# Preflight — ${path.basename(JOBS_PATH)}`);
lines.push("");
lines.push(`Generated ${out.generatedAt} · ${PREFLIGHT_VERSION} · model ${out.model}`);
lines.push("");
lines.push(`| cells | passed | failed closed | skip FLUX | FLUX calls | est. cost |`);
lines.push(`|---:|---:|---:|---:|---:|---:|`);
lines.push(`| ${summary.total} | ${summary.preflightOk} | ${summary.failedClosed} | ${summary.skipFlux} | ${summary.estimatedFluxCalls} | $${summary.estimatedCostUsd} |`);
lines.push("");
lines.push(`Modes: ${Object.entries(summary.byMode).map(([k, v]) => `${k}=${v}`).join(" ") || "none"}`);
lines.push(`Prompt classes: ${Object.entries(summary.byPromptClass).map(([k, v]) => `${k}=${v}`).join(" ") || "none"}`);
lines.push("");
if (failed.length) {
  lines.push(`## Failed closed (${failed.length}) — not paid for`);
  lines.push("");
  lines.push("| cell | failures |");
  lines.push("|---|---|");
  for (const c of failed) lines.push(`| ${c.tileId || c.saveAs} | ${c.failures.join("; ")} |`);
  lines.push("");
}
lines.push(`## Cells`);
lines.push("");
lines.push("| cell | mode | prompt | water | claim agrees | verified | skipFLUX | ok | warnings |");
lines.push("|---|---|---|---:|---:|---|---|---|---|");
for (const c of cells) {
  const off = c.sourceGates && c.sourceGates.checks ? c.sourceGates.checks.waterClaimOffClass : null;
  const agrees = off === null || off === undefined ? "-" : `${(off * 100).toFixed(1)}% off-class`;
  lines.push(`| ${c.tileId} | ${c.mode} | ${c.promptClass} | ${(c.waterFraction * 100).toFixed(1)}% | ${agrees} | ${c.waterFractionVerified ? "yes" : "no"} | ${c.skipFlux ? "yes" : "no"} | ${c.preflightOk ? "PASS" : "FAIL"} | ${(c.warnings || []).join("; ") || ""} |`);
}
fs.writeFileSync(REPORT_OUT, lines.join("\n") + "\n");

console.log(JSON.stringify({
  preflightVersion: PREFLIGHT_VERSION,
  jobsPath: JOBS_PATH,
  out: PREFLIGHT_OUT,
  report: REPORT_OUT,
  ...summary,
  failedCells: undefined,
}, null, 2));

if (summary.failedClosed > 0 && !ALLOW_UNVERIFIED) {
  console.error(`[preflight] ${summary.failedClosed}/${summary.total} cells failed closed. Fix the ground truth or the conditioning, never the gate.`);
  process.exit(1);
}
console.log(`[preflight] ${summary.preflightOk}/${summary.total} cells cleared; ${summary.skipFlux} skip FLUX; estimated cost $${summary.estimatedCostUsd}.`);
