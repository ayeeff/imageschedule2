#!/usr/bin/env node
// Post-render verification for AI tiles.
//
// For every rendered tile this writes, under POST_ROOT:
//
//   pairs/<style>/<z>-<x>-<y>-pair.jpg     original satellite | patched satellite (style proxy) | AI render, labelled
//   pairs/<style>/<z>-<x>-<y>-field.jpg    render after the global fields
//   sheets/<style>-contact.jpg             every pair stacked, the example format
//   <city>-<style>-post-report.json/.md     per-tile verdicts (one file per run)
//   <city>-<style>-ledger.json              every tile ever verified for the style
//
// and it fails the tile when it does not pass the v1-v5 gates or when the global
// water / forest field is not uniform to within FIELD_DEVIATION_MAX (5% hue and
// 5% contrast against adjacent tiles).
//
// Inputs (env):
//   RENDER_DIR        directory of rendered tiles (searched recursively)
//   CITY, STYLE       used for output paths and satellite lookup
//   SAT_ROOT          dir of <city>-z14-x-y-satellite-ref.jpg (fallback baseline)
//   SAT_PMTILES       optional satellite PMTiles (preferred baseline, z14)
//   PREFLIGHT_PATH    preflight.json (verified water fractions + gates)
//   REF               style reference image for G7 (optional)
//   POST_ROOT         output root (default: post)
//   POST_NO_FIELDS=1  measure only, do not apply the global fields
//   POST_AI_TILES_PATH  optional JSON list of the cells a render run produced;
//                       every other tile is recorded as skipped, never gated
//   POST_SAT_COPY_MAX   pixel correlation with the satellite baseline at or above
//                       which a tile is a satellite copy, not a render (0.95)
//   POST_ALLOW_SAT_COPY=1  gate satellite copies too (default: skip them)
//
// A tile that is the satellite band itself is not a render. The v6 archives
// complete their z14 grid by filling missing cells from the satellite band, so
// gating those cells reports the ground truth as a defective render. They are
// skipped and recorded in the report, never gated, paired or repaired.
//
// Never calls a model.

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { waterScreenRatio } from "./lib/water_policy_gate.mjs";
import {
  COVER_GRID,
  STRUCT_GRID,
  STRUCT_FLOATS,
  classifyRenderCover,
  compareCovers,
  compareStructures,
  coverBlocks,
  decodeBlockMap,
  measureWaterDisplacement,
  structBlocks,
} from "./lib/cover_classify.mjs";
import { GATE_LIMITS, evaluateRenderGates, measureRedGuideResidue } from "./lib/render_gates.mjs";
import {
  FIELD_DEVIATION_MAX,
  TILE_CLASSES,
  applyFieldRgb,
  buildFieldMask,
  classifyTile,
  compareFieldToNeighbours,
  correlation,
  evaluatePostRender,
  fieldTarget,
  fullBleedStats,
  geographyScores,
  greyBuf,
  isWaterClass,
  labelFor,
  measureFieldPixels,
  perspectiveStats,
} from "./lib/post_render.mjs";

const RENDER_DIR = path.resolve(process.env.RENDER_DIR || ".");
const CITY = (process.env.CITY || "hongkong").toLowerCase();
const STYLE = (process.env.STYLE || "isometric").toLowerCase();
const SAT_ROOT = process.env.SAT_ROOT || "";
const PATCHED_SAT_ROOT = process.env.PATCHED_SAT_ROOT || process.env.RENDER_SAT_ROOT || "";
// Default destination is the v6 post-render ledger: every pair sheet, contact
// sheet and report lands in one place that is not the tile tree.
const POST_ROOT = path.resolve(process.env.POST_ROOT || "D:/github/artwork/versions/v6/post");
const APPLY_FIELDS = process.env.POST_NO_FIELDS !== "1";
// One set of thresholds, shared with the renderer and the preflight.
const G1_MIN_URBAN = GATE_LIMITS.g1MinUrban;
const G1_MIN_FOREST = GATE_LIMITS.g1MinForest;
const FOREST_MAX_GEN_BUILT = GATE_LIMITS.forestMaxGenBuilt;
// A satellite copy is not a render. Measured on the Hong Kong v6 isometric set,
// the FLUX renders correlate with their satellite baseline at 0.60-0.90 while
// the satellite-filled cells reach 0.98 and above, so the threshold sits between
// the two populations. POST_ALLOW_SAT_COPY=1 gates them anyway.
const SAT_COPY_MAX = Number(process.env.POST_SAT_COPY_MAX || 0.95);
const ALLOW_SAT_COPY = process.env.POST_ALLOW_SAT_COPY === "1";
const AI_TILES_PATH = process.env.POST_AI_TILES_PATH || "";
const SAT_COPY_SIZE = 64;

// Pixel correlation against the satellite baseline, on a 64x64 RGB reduction.
// A perfectly flat plate has no variance, so the correlation is undefined there;
// fall back to the mean colour distance, which still separates a satellite-filled
// sea cell from a stylised water plate.
async function satelliteCopyScore(renderBuf, satelliteBuf) {
  const vec = async (buf) => sharp(buf).resize(SAT_COPY_SIZE, SAT_COPY_SIZE, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const a = await vec(renderBuf);
  const b = await vec(satelliteBuf);
  const ncc = correlation(a, b);
  if (ncc !== 0) return { score: ncc, metric: "pixel-correlation" };
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  const meanDiff = diff / a.length;
  return { score: meanDiff <= 4 ? 1 : 0, metric: "mean-colour-distance", meanDiff: +meanDiff.toFixed(2) };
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

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jpe?g|png|webp)$/i.test(e.name)) out.push(p);
  }
  return out;
}

function parseTile(file) {
  const base = path.basename(file);
  const m = /-z(\d+)-(\d+)-(\d+)-/.exec(base) || /-(\d+)-(\d+)-(\d+)-/.exec(base);
  if (!m) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]), tileId: `${Number(m[1])}/${Number(m[2])}/${Number(m[3])}` };
}

const preflight = (() => {
  const p = process.env.PREFLIGHT_PATH;
  if (!p || !fs.existsSync(p)) return { byTile: new Map(), summary: null };
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  const byTile = new Map();
  for (const c of j.cells || []) if (c.tileId) byTile.set(String(c.tileId).replace(/^z/, ""), c);
  return { byTile, summary: j.summary || null };
})();

const satPmPath = process.env.SAT_PMTILES || "";
const satPm = satPmPath && fs.existsSync(satPmPath) ? new PMTiles(new Fd(satPmPath)) : null;
if (satPm) await satPm.getHeader();

const patchedSatPmPath = process.env.PATCHED_SAT_PMTILES || process.env.SAT_PATCHED_PMTILES || "";
const patchedSatPm = patchedSatPmPath && fs.existsSync(patchedSatPmPath) ? new PMTiles(new Fd(patchedSatPmPath)) : null;
if (patchedSatPm) await patchedSatPm.getHeader();

const refPath = process.env.REF && fs.existsSync(process.env.REF) ? process.env.REF : null;
const refBuf = refPath ? fs.readFileSync(refPath) : null;

// ---------------------------------------------------------------------------
// Field measurement and the global field passes
// ---------------------------------------------------------------------------

async function rawRgb(buf) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 3 };
}

// Raw RGB is not an image file. Anything handed to sharp as `input` must be
// encoded first, or sharp rejects it as an unsupported format.
async function encodeRgb(rgb) {
  return sharp(Buffer.from(rgb.data), { raw: { width: rgb.width, height: rgb.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

function labelSvg(label, width = 1024, height = 30, threePanel = false) {
  const safe = String(label).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const cols = threePanel
    ? `<text x="522" y="21" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="15" fill="#9fd3ff">PATCHED SAT (STYLE PROXY)</text>` +
      `<text x="1034" y="21" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="15" fill="#b8f5c8">AI RENDER</text>`
    : "";
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="#000"/>` +
    `<text x="10" y="21" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="17" fill="#ffffff">${safe}</text>` +
    cols +
    `</svg>`
  );
}

async function buildPairSheet(entries) {
  const rowH = 512;
  const labelH = 30;
  const hasPatched = entries.some((e) => Boolean(e.patchedSatellite));
  const width = hasPatched ? 1536 : 1024;
  const height = Math.max(1, entries.length * (labelH + rowH));
  const composites = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const top = i * (labelH + rowH);
    composites.push({ input: labelSvg(e.label, width, labelH, hasPatched), top, left: 0 });
    composites.push({ input: await sharp(e.satellite).resize(512, 512, { fit: "fill" }).jpeg({ quality: 90 }).toBuffer(), top: top + labelH, left: 0 });
    if (hasPatched) {
      const midSrc = e.patchedSatellite || e.satellite;
      composites.push({ input: await sharp(midSrc).resize(512, 512, { fit: "fill" }).jpeg({ quality: 90 }).toBuffer(), top: top + labelH, left: 512 });
      composites.push({ input: await sharp(e.render).resize(512, 512, { fit: "fill" }).jpeg({ quality: 90 }).toBuffer(), top: top + labelH, left: 1024 });
    } else {
      composites.push({ input: await sharp(e.render).resize(512, 512, { fit: "fill" }).jpeg({ quality: 90 }).toBuffer(), top: top + labelH, left: 512 });
    }
  }
  return sharp({ create: { width, height, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite(composites)
    .jpeg({ quality: 90 })
    .toBuffer();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

if (!fs.existsSync(RENDER_DIR)) {
  console.error(`[post] render dir not found: ${RENDER_DIR}`);
  process.exit(2);
}
const files = walk(RENDER_DIR).filter((f) => !/-pair\.(jpe?g|png)$/i.test(f) && !/-field\.(jpe?g|png)$/i.test(f));
if (!files.length) {
  console.error(`[post] no rendered tiles in ${RENDER_DIR}`);
  process.exit(2);
}

const pairsDir = path.join(POST_ROOT, "pairs", STYLE);
const sheetsDir = path.join(POST_ROOT, "sheets");
fs.mkdirSync(pairsDir, { recursive: true });
fs.mkdirSync(sheetsDir, { recursive: true });

// Optional authoritative manifest: the cells a render run actually produced.
// A missing file fails closed; an unset variable means no manifest.
const aiTiles = (() => {
  if (!AI_TILES_PATH) return null;
  if (!fs.existsSync(AI_TILES_PATH)) {
    console.error(`[post] POST_AI_TILES_PATH not found: ${AI_TILES_PATH}`);
    process.exit(2);
  }
  const manifest = JSON.parse(fs.readFileSync(AI_TILES_PATH, "utf8"));
  const list = Array.isArray(manifest) ? manifest : manifest.cells || manifest.jobs || manifest.tiles || [];
  const set = new Set();
  for (const j of list) {
    const id = typeof j === "string" ? j : (j && (j.tileId || j.tile)) || "";
    const m = /z?(\d+)\/(\d+)\/(\d+)/.exec(String(id));
    if (m) set.add(Number(m[1]) + "/" + Number(m[2]) + "/" + Number(m[3]));
  }
  return set;
})();

const entries = [];
const skipped = [];
for (const file of files) {
  const t = parseTile(file);
  if (!t) continue;
  const renderBuf = fs.readFileSync(file);
  let satelliteBuf = null;
  if (satPm) {
    const tile = await satPm.getZxy(14, t.x, t.y).catch(() => null);
    if (tile?.data) satelliteBuf = Buffer.from(tile.data);
  }
  if (!satelliteBuf && SAT_ROOT) {
    const cand = path.join(SAT_ROOT, `${CITY}-z14-${t.x}-${t.y}-satellite-ref.jpg`);
    if (fs.existsSync(cand)) satelliteBuf = fs.readFileSync(cand);
  }
  if (!satelliteBuf) {
    console.error(`[post] ${t.tileId}: no satellite baseline, skipped (a pair without a baseline is not a pair)`);
    continue;
  }

  let patchedSatelliteBuf = null;
  if (PATCHED_SAT_ROOT) {
    for (const name of [
      `${CITY}-z${t.z}-${t.x}-${t.y}-satellite-ref.jpg`,
      `${CITY}-z${t.z}-${t.x}-${t.y}-patched-satellite.jpg`,
      `z${t.z}-${t.x}-${t.y}.jpg`,
    ]) {
      const pCand = path.join(PATCHED_SAT_ROOT, name);
      if (fs.existsSync(pCand)) { patchedSatelliteBuf = fs.readFileSync(pCand); break; }
    }
  }
  if (!patchedSatelliteBuf && patchedSatPm) {
    const pt = await patchedSatPm.getZxy(t.z, t.x, t.y).catch(() => null);
    if (pt && pt.data) patchedSatelliteBuf = Buffer.from(pt.data);
  }

  // Not a render: skip and record. A satellite copy is never gated, never
  // paired and never re-graded - the gates exist to judge generated art.
  if (aiTiles && !aiTiles.has(t.tileId)) {
    skipped.push({ tileId: t.tileId, file, reason: "not-in-ai-manifest" });
    console.error(`[post] ${t.tileId}: not in the AI manifest, skipped`);
    continue;
  }
  if (!ALLOW_SAT_COPY) {
    const copy = await satelliteCopyScore(renderBuf, satelliteBuf);
    if (copy.score >= SAT_COPY_MAX) {
      skipped.push({ tileId: t.tileId, file, reason: "satellite-copy", metric: copy.metric, score: +copy.score.toFixed(4) });
      console.error(`[post] ${t.tileId}: satellite copy (${copy.metric} ${copy.score.toFixed(3)}), skipped - not an AI render`);
      continue;
    }
  }

  const pf = preflight.byTile.get(t.tileId);
  const waterFraction = pf ? Number(pf.waterFraction) || 0 : 0;
  const waterFractionVerified = pf ? pf.waterFractionVerified === true : false;
  const satCover = pf && pf.measured ? pf.measured.satCover : {};

  const tileClass = classifyTile({ waterFraction, waterFractionVerified, satCover });
  const label = labelFor({ tileId: t.tileId, tileClass, waterFraction });
  const isForest = tileClass === TILE_CLASSES.FOREST;

  const { cSat, cRef } = await geographyScores(renderBuf, satelliteBuf, refBuf);

  // The complete gate set, applied to the render exactly as the renderer
  // applied it. The source classification and the verified water map travel in
  // the preflight artifact, so the comparison is POSITIONAL and identical in
  // both stages. A render that does not comply is rejected, never patched.
  const srcKinds = decodeBlockMap(pf && pf.measured && pf.measured.sourceCover && pf.measured.sourceCover.kinds);
  const srcWater = decodeBlockMap(pf && pf.measured && pf.measured.sourceWater && pf.measured.sourceWater.water);
  const renderRgb = await rawRgb(renderBuf);
  const renderCover = coverBlocks(renderRgb, { grid: COVER_GRID });
  const renderKinds = classifyRenderCover(renderCover);
  // The verified water map and the built-on-water measure live on the 64-block
  // grid, so the displacement measure is taken there too.
  const renderKinds64 = classifyRenderCover(coverBlocks(renderRgb, { grid: STRUCT_GRID }));
  const renderStructs = structBlocks(renderRgb, { grid: STRUCT_GRID });
  const renderWarmStructs = structBlocks(renderRgb, { grid: STRUCT_GRID, rule: "warm" });
  let forestPx = 0, waterPx = 0, builtPx = 0;
  for (const k of renderKinds) { if (k === 1) waterPx++; else if (k === 2) forestPx++; }
  for (let i = 0; i < renderStructs.data.length; i += STRUCT_FLOATS) builtPx += renderStructs.data[i];
  const coverN = COVER_GRID * COVER_GRID;
  const cover = {
    forestFrac: forestPx / coverN,
    builtFrac: builtPx / (STRUCT_GRID * STRUCT_GRID),
    waterFrac: waterPx / coverN,
  };
  // A verified 0% water cell has no open water to gate, and preflight emits
  // `sourceWater: null` for it, so requiring a water map made such a cell
  // ungatable forever (`postflight-gate-inputs-missing`). The classification is
  // still mandatory, and a cell with verified water - or with water it cannot
  // verify - still fails closed without its map.
  const needsWaterMap = !(waterFractionVerified && waterFraction === 0);
  const gateInputsPresent = Boolean(srcKinds && (!needsWaterMap || srcWater));
  const compare = gateInputsPresent
    ? {
        ...compareCovers(srcKinds, renderKinds, null, renderCover),
        ...compareStructures(renderStructs, srcWater, { builtFracMin: GATE_LIMITS.builtFracOnWaterMin }),
        builtOnWaterWarmFrac: compareStructures(renderWarmStructs, srcWater, { builtFracMin: GATE_LIMITS.builtFracOnWaterWarmMin }).builtOnWaterFrac,
        ...(srcWater
          ? measureWaterDisplacement(srcWater, renderKinds64, {
              grid: STRUCT_GRID,
              distanceBlocks: GATE_LIMITS.deepDroppedWaterDistanceBlocks,
            })
          : {}),
      }
    : { flattenedFrac: 0, inventedSeaFrac: 0, droppedWaterFrac: 0, builtOnWaterFrac: 0, builtOnWaterWarmFrac: 0, deepDroppedWaterFrac: 0 };
  const rgb = await rawRgb(renderBuf);
  const redGuideFrac = measureRedGuideResidue(rgb);
  const g1Min = isForest ? G1_MIN_FOREST : G1_MIN_URBAN;
  const screen = isWaterClass(tileClass) ? await waterScreenRatio(renderBuf, satelliteBuf) : null;
  const gates = gateInputsPresent
    ? evaluateRenderGates({
        tileId: t.tileId,
        mode: (pf && pf.mode) || (isWaterClass(tileClass) ? "water" : isForest ? "forest" : "land"),
        promptClass: (pf && pf.promptClass) || "",
        waterFraction,
        waterFractionVerified,
        waterMaskProvenance: (pf && pf.waterMaskProvenance) || "",
        hasBridgesOverWater: Boolean(pf && pf.hasBridgesOverWater),
        pureOpenSea: tileClass === TILE_CLASSES.PURE_SEA,
        deterministicPlate: Boolean(pf && pf.skipFlux),
        satCover,
        genCover: cover,
        waterScreen: screen,
        // The verified water claim and the source classification, replayed
        // here so a render built on a stale artifact cannot be promoted.
        sourceCover: (pf && pf.measured && pf.measured.sourceCover) || null,
        sourceWater: (pf && pf.measured && pf.measured.sourceWater) || null,
        redGuideFrac,
        // The human sign-off on a water cell is a separate step: this stage
        // produces the pairs for review and names the cells that still need
        // eyes, so the technical gates decide the technical part.
        visualInspectionApproved: true,
        cSat,
        cRef,
        g1Min,
        compare,
        waterPolicy: null,
        modeSupport: true,
      })
    : { ok: false, failures: ["postflight-gate-inputs-missing"], checks: {} };
  const { data: grey, width: gw, height: gh } = await greyBuf(renderBuf);
  const fb = fullBleedStats(grey, gw, gh);
  const ps = perspectiveStats(grey, gw, gh);

  // Masks are decided once, from the render as generated, and reused for every
  // later measurement of this tile. Re-detecting after a grade would change the
  // pixel set and break the 5% comparison for reasons unrelated to the artwork.
  const masks = {
    water: buildFieldMask(rgb.data, "water").mask,
    forest: buildFieldMask(rgb.data, "forest").mask,
  };
  const waterMeasure = measureFieldPixels(rgb.data, "water", masks.water);
  const forestMeasure = measureFieldPixels(rgb.data, "forest", masks.forest);

  entries.push({
    file,
    tileId: t.tileId,
    x: t.x,
    y: t.y,
    label,
    tileClass,
    waterFraction,
    waterFractionVerified,
    satelliteBuf,
    patchedSatelliteBuf,
    renderBuf: rgb,
    masks,
    measure: { water: waterMeasure, forest: forestMeasure, cover, cSat, cRef, screen, brown: null },
    fullBleed: fb,
    perspective: ps,
    gates,
    gateOk: gates.ok,
    compare,
  });
  console.log(`[post] ${t.tileId} ${tileClass} wf=${waterFraction.toFixed(2)} sat=${cSat.toFixed(3)} ref=${cRef.toFixed(3)}${screen !== null ? ` screen=${screen.toFixed(2)}` : ""}`);
}

if (!entries.length) {
  console.error(`[post] nothing verified: no AI render remained (${skipped.length} skipped as non-renders, the rest had no satellite baseline)`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// Global fields: pane 1 measures, pane 2 re-grades, pane 3 re-measures
// ---------------------------------------------------------------------------

const fieldReport = { applied: APPLY_FIELDS, tolerance: FIELD_DEVIATION_MAX, waterTarget: null, forestTarget: null };
// Kept at module scope so adjudication can measure every tile against the same
// mosaic target the field pass pulled toward.
let waterTarget = null;
let forestTarget = null;
if (APPLY_FIELDS) {
  const waterStats = entries.filter((e) => isWaterClass(e.tileClass)).map((e) => e.measure.water);
  const forestStats = entries.filter((e) => e.tileClass === TILE_CLASSES.FOREST).map((e) => e.measure.forest);
  waterTarget = fieldTarget(waterStats);
  forestTarget = fieldTarget(forestStats);
  fieldReport.waterTarget = waterTarget;
  fieldReport.forestTarget = forestTarget;

  const passes = [];
  if (forestTarget) passes.push({ kind: "forest", target: forestTarget });   // forest first
  if (waterTarget) passes.push({ kind: "water", target: waterTarget });      // water LAST

  for (const e of entries) {
    // A render that failed the gate set is NEVER re-graded into compliance.
    // It is withheld and reported; patching it would hide the defect.
    if (!e.gateOk) continue;
    let rgb = e.renderBuf;
    const applied = [];
    for (const p of passes) {
      if (p.kind === "water" && !isWaterClass(e.tileClass)) continue;
      if (p.kind === "forest" && e.tileClass !== TILE_CLASSES.FOREST) continue;
      const r = applyFieldRgb(rgb, p.kind, p.target, { mask: e.masks[p.kind] });
      if (r.touched) applied.push({ kind: p.kind, ...r });
    }
    if (!applied.length) continue;
    const out = await sharp(Buffer.from(rgb.data), { raw: { width: rgb.width, height: rgb.height, channels: 3 } })
      .jpeg({ quality: 92 })
      .toBuffer();
    e.fieldBuf = out;
    e.fieldApplied = applied;
    const frgb = await rawRgb(out);
    e.fieldMeasure = {
      water: measureFieldPixels(frgb.data, "water", e.masks.water),
      forest: measureFieldPixels(frgb.data, "forest", e.masks.forest),
    };
  }
  // A tile whose only field is "water" still gets the water field; a forest tile
  // gets the forest field. Re-measure both fields for every tile so the
  // comparison is like-for-like.
  for (const e of entries) {
    if (e.fieldMeasure) continue;
    e.fieldMeasure = {
      water: measureFieldPixels(e.renderBuf.data, "water", e.masks.water),
      forest: measureFieldPixels(e.renderBuf.data, "forest", e.masks.forest),
    };
  }
}

// ---------------------------------------------------------------------------
// Adjudicate: gates + field uniformity against adjacent tiles
// ---------------------------------------------------------------------------

for (const e of entries) {
  const src = e.fieldMeasure || e.measure;
  const neighbours = entries.filter((o) => o !== e && Math.abs(o.x - e.x) <= 2 && Math.abs(o.y - e.y) <= 2);
  const waterNbrs = neighbours.filter((o) => isWaterClass(o.tileClass)).map((o) => ({ tileId: o.tileId, ...((o.fieldMeasure || o.measure).water) }));
  const forestNbrs = neighbours.filter((o) => o.tileClass === TILE_CLASSES.FOREST).map((o) => ({ tileId: o.tileId, ...((o.fieldMeasure || o.measure).forest) }));

  const field = {
    water: isWaterClass(e.tileClass)
      ? compareFieldToNeighbours({ tileId: e.tileId, ...src.water }, waterNbrs, { target: waterTarget })
      : undefined,
    forest: e.tileClass === TILE_CLASSES.FOREST
      ? compareFieldToNeighbours({ tileId: e.tileId, ...src.forest }, forestNbrs, { target: forestTarget })
      : undefined,
  };

  const isForest = e.tileClass === TILE_CLASSES.FOREST;
  const g1Min = isForest ? G1_MIN_FOREST : G1_MIN_URBAN;
  e.verdict = evaluatePostRender({
    tileId: e.tileId,
    tileClass: e.tileClass,
    waterFraction: e.waterFraction,
    gates: {
      gateOk: e.gateOk,
      cSat: e.measure.cSat,
      cRef: e.measure.cRef,
      g1Min,
      genBuilt: e.measure.cover.builtFrac,
      forestMaxGenBuilt: FOREST_MAX_GEN_BUILT,
      waterScreen: e.measure.screen,
      waterScreenLimit: e.tileClass === TILE_CLASSES.PURE_SEA ? 1.5 : 2.0,
    },
    field,
    fullBleed: e.fullBleed,
    perspective: e.perspective,
    fieldsApplied: APPLY_FIELDS,
  });
  // The complete gate set owns the verdict. Its specific failures are named,
  // not just counted, and each defect is named once: the verdict already
  // derives G1/G7/water-screen itself, so a blind push would report them twice.
  if (!e.gateOk) {
    for (const f of e.gates.failures || []) {
      if (!e.verdict.failures.includes(f)) e.verdict.failures.push(f);
    }
    e.verdict.ok = e.verdict.failures.length === 0;
  }
  if (isWaterClass(e.tileClass)) e.verdict.warnings.push("visual-inspection-required");

  // G3/G2 stay PROPOSED; a sky band is still a defect worth naming loudly.
  if (e.perspective.skyLike) e.verdict.warnings.push("G2-sky-band-measured");
}

// ---------------------------------------------------------------------------
// Write pairs, sheets, report
// ---------------------------------------------------------------------------

// Disable libvips operation cache on large runs (>300 tiles) to prevent 7GB runner OOM
if (entries.length > 300) sharp.cache(false);

const pairPaths = [];
for (const e of entries) {
  const stem = `${e.tileId.replace(/\//g, "-")}`;
  // Canonical per-cell artifact: ORIGINAL satellite | PATCHED satellite (style proxy) | ORIGINAL AI render.
  // `-field.jpg`, when the global field pass ran, holds satellite | field output.
  const pair = await buildPairSheet([{
    label: e.label,
    satellite: e.satelliteBuf,
    patchedSatellite: e.patchedSatelliteBuf,
    render: await encodeRgb(e.renderBuf),
  }]);
  const pairPath = path.join(pairsDir, `${stem}-pair.jpg`);
  fs.writeFileSync(pairPath, pair);
  pairPaths.push(pairPath);
  if (e.fieldBuf) fs.writeFileSync(path.join(pairsDir, `${stem}-field.jpg`), e.fieldBuf);
  // Release multi-MB raw/JPEG buffers immediately so 1,500+ tile runs never OOM
  e.satelliteBuf = null;
  e.patchedSatelliteBuf = null;
  e.renderBuf = null;
  e.fieldBuf = null;
}

async function stackPairImages(paths) {
  if (!paths.length) return buildPairSheet([]);
  const firstMeta = await sharp(paths[0]).metadata();
  const w = firstMeta.width || 1536;
  const h = firstMeta.height || 542;
  const composites = paths.map((p, idx) => ({ input: p, left: 0, top: idx * h }));
  return sharp({ create: { width: w, height: h * paths.length, channels: 3, background: { r: 0, g: 0, b: 0 } } })
    .composite(composites)
    .jpeg({ quality: 88 })
    .toBuffer();
}

// A full-size contact sheet would exceed JPEG's 65,535 px dimension ceiling on
// large verified runs. Shard instead of dropping cells; per-cell pairs remain the
// canonical side-by-side artifacts. Nothing is omitted.
const CONTACT_SHARD_SIZE = Number(process.env.CONTACT_SHARD_SIZE || 48);
const contactSheets = [];
if (pairPaths.length === 0) {
  const sheet = await buildPairSheet([]);
  const sheetPath = path.join(sheetsDir, `${CITY}-${STYLE}-contact.jpg`);
  fs.writeFileSync(sheetPath, sheet);
  contactSheets.push(sheetPath);
} else if (pairPaths.length <= CONTACT_SHARD_SIZE) {
  const sheet = await stackPairImages(pairPaths);
  const sheetPath = path.join(sheetsDir, `${CITY}-${STYLE}-contact.jpg`);
  fs.writeFileSync(sheetPath, sheet);
  contactSheets.push(sheetPath);
} else {
  for (let i = 0, n = 1; i < pairPaths.length; i += CONTACT_SHARD_SIZE, n++) {
    const part = pairPaths.slice(i, i + CONTACT_SHARD_SIZE);
    const sheet = await stackPairImages(part);
    const sheetPath = path.join(sheetsDir, `${CITY}-${STYLE}-contact-${String(n).padStart(3, "0")}.jpg`);
    fs.writeFileSync(sheetPath, sheet);
    contactSheets.push(sheetPath);
  }
}

const failed = entries.filter((e) => !e.verdict.ok);
const report = {
  generatedAt: new Date().toISOString(),
  city: CITY,
  style: STYLE,
  renderDir: RENDER_DIR,
  postRoot: POST_ROOT,
  fieldTolerance: FIELD_DEVIATION_MAX,
  contactSheets,
  contactShardSize: CONTACT_SHARD_SIZE,
  fields: fieldReport,
  skipped,
  skippedByReason: skipped.reduce((a, s) => ((a[s.reason] = (a[s.reason] || 0) + 1), a), {}),
  summary: {
    tiles: entries.length,
    passed: entries.length - failed.length,
    failed: failed.length,
    skipped: skipped.length,
    byClass: entries.reduce((a, e) => ((a[e.tileClass] = (a[e.tileClass] || 0) + 1), a), {}),
    waterTiles: entries.filter((e) => isWaterClass(e.tileClass)).length,
    forestTiles: entries.filter((e) => e.tileClass === TILE_CLASSES.FOREST).length,
    maxWaterHueDeviation: Math.max(0, ...entries.filter((e) => e.verdict.field.water).map((e) => e.verdict.field.water.maxHueDeviation || 0)),
    maxWaterContrastDeviation: Math.max(0, ...entries.filter((e) => e.verdict.field.water).map((e) => e.verdict.field.water.maxContrastDeviation || 0)),
    maxForestHueDeviation: Math.max(0, ...entries.filter((e) => e.verdict.field.forest).map((e) => e.verdict.field.forest.maxHueDeviation || 0)),
    maxForestContrastDeviation: Math.max(0, ...entries.filter((e) => e.verdict.field.forest).map((e) => e.verdict.field.forest.maxContrastDeviation || 0)),
  },
  tiles: entries.map((e) => ({
    tileId: e.tileId,
    tileClass: e.tileClass,
    label: e.label,
    waterFraction: e.waterFraction,
    ok: e.verdict.ok,
    failures: e.verdict.failures,
    warnings: e.verdict.warnings,
    gateFailures: e.gates.failures || [],
    flattenedFrac: e.compare ? +e.compare.flattenedFrac.toFixed(4) : null,
    inventedSeaFrac: e.compare ? +e.compare.inventedSeaFrac.toFixed(4) : null,
    droppedWaterFrac: e.compare ? +e.compare.droppedWaterFrac.toFixed(4) : null,
    deepDroppedWaterFrac: e.compare ? +(e.compare.deepDroppedWaterFrac || 0).toFixed(4) : null,
    maxDroppedWaterDistance: e.compare ? e.compare.maxDistanceBlocks ?? null : null,
    largestDroppedWaterComponent: e.compare ? +(e.compare.largestDroppedComponentFrac || 0).toFixed(4) : null,
    builtOnWaterFrac: e.compare ? +e.compare.builtOnWaterFrac.toFixed(4) : null,
    waterClaimOffClass: e.gates.checks && e.gates.checks.waterClaimOffClass !== undefined && e.gates.checks.waterClaimOffClass !== null
      ? +e.gates.checks.waterClaimOffClass.toFixed(4)
      : null,
    cSat: +e.measure.cSat.toFixed(4),
    cRef: +e.measure.cRef.toFixed(4),
    waterScreen: e.measure.screen === null ? null : +e.measure.screen.toFixed(2),
    genBuilt: +e.measure.cover.builtFrac.toFixed(3),
    fullBleedRatio: Number.isFinite(e.fullBleed.ratio) ? +e.fullBleed.ratio.toFixed(2) : null,
    water: e.verdict.field.water
      ? { hue: e.verdict.field.water.maxHueDeviation, contrast: e.verdict.field.water.maxContrastDeviation, ok: e.verdict.field.water.ok }
      : null,
    forest: e.verdict.field.forest
      ? { hue: e.verdict.field.forest.maxHueDeviation, contrast: e.verdict.field.forest.maxContrastDeviation, ok: e.verdict.field.forest.ok }
      : null,
    fieldApplied: e.fieldApplied || [],
    pair: path.join("pairs", STYLE, `${e.tileId.replace(/\//g, "-")}-pair.jpg`),
  })),
};
// One report per city+style, so a second style does not overwrite the first.
const REPORT_BASE = path.join(POST_ROOT, `${CITY}-${STYLE}-post-report`);
fs.writeFileSync(`${REPORT_BASE}.json`, JSON.stringify(report, null, 2));

// The report describes this run and only this run - its field deviations were
// measured against the tiles that were in this pass. The ledger accumulates
// every tile this city+style has ever post-verified, so a later run over
// different cells cannot silently drop the earlier verdicts from the record.
const LEDGER_PATH = path.join(POST_ROOT, `${CITY}-${STYLE}-ledger.json`);
let ledger = { city: CITY, style: STYLE, tiles: {} };
if (fs.existsSync(LEDGER_PATH)) {
  try {
    ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
  } catch {
    console.error(`[post] unreadable ledger ${LEDGER_PATH}; rewriting it`);
  }
}
ledger.city = CITY;
ledger.style = STYLE;
ledger.tiles = ledger.tiles && typeof ledger.tiles === "object" ? ledger.tiles : {};
for (const t of report.tiles) {
  const prev = ledger.tiles[t.tileId];
  ledger.tiles[t.tileId] = { ...t, runs: (prev?.runs || 0) + 1, lastRunAt: report.generatedAt };
}
ledger.updatedAt = report.generatedAt;
fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2));

const md = [];
md.push(`# Post-render verification - ${CITY} ${STYLE}`);
md.push("");
md.push(`Generated ${report.generatedAt}. Field tolerance ${(FIELD_DEVIATION_MAX * 100).toFixed(0)}% hue and contrast vs adjacent tiles.`);
md.push("");
md.push(`| tiles | passed | failed | water | forest | max water hue | max water contrast | max forest hue | max forest contrast |`);
md.push(`|---:|---:|---:|---:|---:|---:|---:|---:|---:|`);
md.push(`| ${report.summary.tiles} | ${report.summary.passed} | ${report.summary.failed} | ${report.summary.waterTiles} | ${report.summary.forestTiles} | ${report.summary.maxWaterHueDeviation} | ${report.summary.maxWaterContrastDeviation} | ${report.summary.maxForestHueDeviation} | ${report.summary.maxForestContrastDeviation} |`);
md.push("");
if (skipped.length) {
  md.push(`## Skipped - not AI renders (${skipped.length})`);
  md.push("");
  md.push("| cell | reason | score |");
  md.push("|---|---|---:|");
  for (const s of skipped) md.push(`| ${s.tileId} | ${s.reason} | ${s.score === undefined ? "-" : s.score} |`);
  md.push("");
}
if (failed.length) {
  md.push(`## Failed (${failed.length})`);
  md.push("");
  md.push("| cell | class | failures |");
  md.push("|---|---|---|");
  for (const e of failed) md.push(`| ${e.tileId} | ${e.tileClass} | ${e.verdict.failures.join("; ")} |`);
  md.push("");
}
md.push("## Tiles");
md.push("");
md.push("| cell | class | wf | claim off-class | sat | ref | screen | built | deep drop | ring | water hue/contrast | forest hue/contrast | ok |");
md.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|");
for (const e of entries) {
  const w = e.verdict.field.water;
  const f = e.verdict.field.forest;
  const off = e.gates.checks && e.gates.checks.waterClaimOffClass !== undefined && e.gates.checks.waterClaimOffClass !== null
    ? e.gates.checks.waterClaimOffClass.toFixed(3)
    : "-";
  const deep = e.compare ? (e.compare.deepDroppedWaterFrac || 0).toFixed(3) : "-";
  md.push(`| ${e.tileId} | ${e.tileClass} | ${e.waterFraction.toFixed(2)} | ${off} | ${e.measure.cSat.toFixed(3)} | ${e.measure.cRef.toFixed(3)} | ${e.measure.screen === null ? "-" : e.measure.screen.toFixed(2)} | ${(e.measure.cover.builtFrac * 100).toFixed(0)}% | ${deep} | ${Number.isFinite(e.fullBleed.ratio) ? e.fullBleed.ratio.toFixed(2) : "-"} | ${w ? `${w.maxHueDeviation}/${w.maxContrastDeviation}` : "-"} | ${f ? `${f.maxHueDeviation}/${f.maxContrastDeviation}` : "-"} | ${e.verdict.ok ? "PASS" : "FAIL"} |`);
}

const ledgerRows = Object.values(ledger.tiles).sort((a, b) => a.tileId.localeCompare(b.tileId));
md.push("");
md.push(`## Ledger - every tile post-verified for ${CITY} ${STYLE} (${ledgerRows.length})`);
md.push("");
md.push("| cell | class | wf | ok | runs | last run |");
md.push("|---|---|---:|---|---:|---|");
for (const t of ledgerRows) {
  md.push(`| ${t.tileId} | ${t.tileClass} | ${t.waterFraction.toFixed(2)} | ${t.ok ? "PASS" : "FAIL"} | ${t.runs} | ${t.lastRunAt} |`);
}
fs.writeFileSync(`${REPORT_BASE}.md`, md.join("\n") + "\n");

console.log(JSON.stringify({ postRoot: POST_ROOT, report: `${REPORT_BASE}.json`, ledger: LEDGER_PATH, sheets: contactSheets, sheet: contactSheets[0] || null, summary: report.summary, failed: failed.map((f) => ({ tileId: f.tileId, failures: f.verdict.failures })).slice(0, 200) }, null, 2));
if (failed.length) process.exit(1);
