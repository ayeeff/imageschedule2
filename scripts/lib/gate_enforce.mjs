// scripts/lib/gate_enforce.mjs
//
// Fail-closed enforcement of the two gate stages for EVERY AI-generated run.
//
//   stage 1  preflight   - before a single credit is spent. The preflight
//                          artifact (scripts/preflight_cells.mjs) must exist
//                          and must have cleared every unit the run will pay for.
//   stage 2  postflight  - before anything is promoted (R2, PMTiles, viewer).
//                          The postflight ledger (scripts/post_render_verify.mjs)
//                          must hold a passing verdict for every unit.
//
// A run that cannot prove either stage refuses to proceed. This module never
// repairs a render and never relaxes a threshold; it only refuses to spend or
// to publish on an unproven cell.
//
// No network, no sharp, no model: pure file checks, so it can be imported by
// any runner, including the ones with no dependencies.

import fs from "node:fs";
import path from "node:path";

export class GateError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = "GateError";
    this.code = "GATE_ENFORCED";
    this.detail = detail;
  }
}

/**
 * Normalise a unit id so the preflight artifact, the postflight ledger and a
 * job list all agree: "z14/13375/7140", "14/13375/7140" and "14-13375-7140"
 * are the same cell. Non-tile units (a quadrant, a city) are returned as-is.
 */
export function normaliseUnit(id) {
  const raw = String(id == null ? "" : id).trim();
  if (!raw) return "";
  const m = raw.match(/^z?(\d+)[\/-](\d+)[\/-](\d+)$/i);
  if (m) return m[1] + "/" + m[2] + "/" + m[3];
  return raw;
}

function readJson(file, what) {
  if (!fs.existsSync(file)) {
    throw new GateError("[gate] " + what + " not found: " + file, { file, what });
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new GateError("[gate] " + what + " is not readable JSON: " + file + " (" + err.message + ")", { file, what });
  }
}

/** The preflight cell record for each tile: prompt, class and bridge fact. */
export function readPreflightCells(preflightPath = process.env.PREFLIGHT_PATH) {
  const map = new Map();
  if (!preflightPath || !fs.existsSync(preflightPath)) return map;
  const doc = JSON.parse(fs.readFileSync(preflightPath, "utf8"));
  for (const c of doc.cells || []) {
    if (!c || !c.tileId) continue;
    map.set(normaliseUnit(c.tileId), {
      prompt: c.prompt || "",
      promptClass: c.promptClass || "LAND",
      hasBridgesOverWater: c.hasBridgesOverWater === true,
      mode: c.mode || "",
      preflightOk: c.preflightOk === true,
    });
  }
  return map;
}

function summarise(list, limit = 6) {
  const head = list.slice(0, limit).join(", ");
  return list.length > limit ? head + " (+" + (list.length - limit) + " more)" : head;
}

/**
 * Stage 1. Refuse to spend unless the preflight artifact clears every unit.
 * Returns a small summary on success; throws GateError otherwise.
 */
export function requirePreflight({
  preflightPath = process.env.PREFLIGHT_PATH,
  units = [],
  label = "run",
} = {}) {
  const wanted = units.map(normaliseUnit).filter(Boolean);
  if (!preflightPath) {
    throw new GateError(
      "[gate] " + label + ": no preflight artifact. Run scripts/preflight_cells.mjs and set PREFLIGHT_PATH " +
        "before spending any credit - an ungated paid run is not allowed.",
      { stage: "preflight", label }
    );
  }
  const file = path.resolve(preflightPath);
  const doc = readJson(file, "preflight artifact");
  if (!Array.isArray(doc.cells)) {
    throw new GateError("[gate] " + label + ": preflight artifact has no cells array: " + file, { file });
  }
  const byId = new Map();
  for (const c of doc.cells) byId.set(normaliseUnit(c && c.tileId), c);
  const missing = [];
  const failed = [];
  for (const id of wanted) {
    const cell = byId.get(id);
    if (!cell) { missing.push(id); continue; }
    const reasons = [];
    if (cell.preflightOk !== true) reasons.push("preflightOk=false");
    for (const f of cell.failures || []) reasons.push(f);
    for (const f of (cell.sourceGates && cell.sourceGates.failures) || []) reasons.push(f);
    if (reasons.length) failed.push(id + " (" + reasons.join("+") + ")");
  }
  if (missing.length || failed.length) {
    throw new GateError(
      "[gate] " + label + ": preflight does not clear " + (missing.length + failed.length) + " of " + wanted.length +
        " unit(s) in " + file +
        (missing.length ? " | not in artifact: " + summarise(missing) : "") +
        (failed.length ? " | failed: " + summarise(failed) : ""),
      { stage: "preflight", label, file, missing, failed }
    );
  }
  return {
    stage: "preflight",
    file,
    preflightVersion: doc.preflightVersion || null,
    units: wanted.length,
    skipFlux: doc.cells.filter((c) => c && c.skipFlux).length,
  };
}

/**
 * Stage 2. Refuse to promote a render unless the postflight ledger holds a
 * passing verdict for every unit. A unit that is absent, not ok, or carrying
 * any gate failure blocks the promotion.
 */
export function requirePostflightPassed({
  ledgerPath = process.env.POSTFLIGHT_LEDGER,
  units = [],
  label = "run",
} = {}) {
  const wanted = units.map(normaliseUnit).filter(Boolean);
  if (!ledgerPath) {
    throw new GateError(
      "[gate] " + label + ": no postflight ledger. Run scripts/post_render_verify.mjs and set POSTFLIGHT_LEDGER " +
        "before promoting any render - an unverified render is never published.",
      { stage: "postflight", label }
    );
  }
  const file = path.resolve(ledgerPath);
  const doc = readJson(file, "postflight ledger");
  const tiles = (doc && doc.tiles) || {};
  const byId = new Map();
  for (const key of Object.keys(tiles)) byId.set(normaliseUnit(key), tiles[key]);
  const missing = [];
  const failed = [];
  for (const id of wanted) {
    const t = byId.get(id);
    if (!t) { missing.push(id); continue; }
    const reasons = [];
    if (t.ok !== true) reasons.push("ok=false");
    for (const f of t.gateFailures || []) reasons.push(f);
    for (const f of t.failures || []) reasons.push(f);
    if (reasons.length) failed.push(id + " (" + reasons.join("+") + ")");
  }
  if (missing.length || failed.length) {
    throw new GateError(
      "[gate] " + label + ": postflight has not passed " + (missing.length + failed.length) + " of " + wanted.length +
        " unit(s) in " + file +
        (missing.length ? " | never verified: " + summarise(missing) : "") +
        (failed.length ? " | failed: " + summarise(failed) : ""),
      { stage: "postflight", label, file, missing, failed }
    );
  }
  return { stage: "postflight", file, units: wanted.length };
}
