// scripts/lib/r2_gate_stages.mjs
//
// The two gate stages for the direct-to-R2 city pipeline (scripts/run_all_r2.mjs).
//
// run_all_r2 renders in memory and used to pack and upload in the same process,
// which made a postflight gate impossible: nothing was ever on disk to verify.
// This module gives the pipeline the file layout both stage scripts expect and
// runs them as child processes, so a run becomes:
//
//   plan -> satellite refs on disk -> preflight (no credit spent yet)
//        -> paid render, every tile persisted
//        -> postflight on the persisted renders
//        -> pack and upload, only if postflight passed
//
// Both stages fail closed. A cell preflight does not clear is never paid for; a
// render postflight rejects is never packed or uploaded.

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = path.resolve(import.meta.dirname, "..");

/** Per-city, per-style working layout for both stages. */
export function gateLayout({ city, style, workRoot }) {
  const base = path.join(workRoot, "gate", city, style);
  const postRoot = path.join(base, "post");
  return {
    base,
    satRoot: path.join(base, "satellite"),
    renderDir: path.join(base, "renders"),
    postRoot,
    jobsPath: path.join(base, "jobs.json"),
    aiManifestPath: path.join(base, "ai-tiles.json"),
    preflightPath: path.join(base, "preflight.json"),
    ledgerPath: path.join(postRoot, city + "-" + style + "-ledger.json"),
  };
}

/** The satellite baseline both stages pair against. */
export function writeSatelliteRef(layout, { city, x, y, buf }) {
  fs.mkdirSync(layout.satRoot, { recursive: true });
  const file = path.join(layout.satRoot, city + "-z14-" + x + "-" + y + "-satellite-ref.jpg");
  fs.writeFileSync(file, buf);
  return file;
}

/** Persist one AI render so postflight can judge it. */
export function writeRender(layout, { city, style, x, y, buf }) {
  fs.mkdirSync(layout.renderDir, { recursive: true });
  const file = path.join(layout.renderDir, city + "-z14-" + x + "-" + y + "-" + style + ".jpg");
  fs.writeFileSync(file, buf);
  return file;
}

/** The jobs file preflight consumes: same schema the cell renderer uses. */
export function writeJobs(layout, { city, style, refPath, tiles }) {
  const jobs = tiles.map((t) => ({
    city,
    style,
    ref: refPath,
    satFile: city + "-z14-" + t.x + "-" + t.y + "-satellite-ref.jpg",
    tileId: "z" + t.z + "/" + t.x + "/" + t.y,
    saveAs: city + "-z14-" + t.x + "-" + t.y + "-" + style + ".jpg",
  }));
  fs.mkdirSync(path.dirname(layout.jobsPath), { recursive: true });
  fs.writeFileSync(layout.jobsPath, JSON.stringify(jobs, null, 2));
  return layout.jobsPath;
}

/** Authoritative manifest of the cells this run actually generated with AI. */
export function writeAiManifest(layout, tileIds) {
  fs.mkdirSync(path.dirname(layout.aiManifestPath), { recursive: true });
  fs.writeFileSync(layout.aiManifestPath, JSON.stringify({ cells: tileIds }, null, 2));
  return layout.aiManifestPath;
}

// The preflight cell reader lives in gate_enforce.mjs; re-exported here so the
// R2 pipeline keeps one import surface.
export { readPreflightCells } from "./gate_enforce.mjs";

async function runStage({ script, env, label }) {
  const file = path.join(SCRIPTS_DIR, script);
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [file], {
      env: { ...process.env, ...env },
      maxBuffer: 64 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr, label };
  } catch (err) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout || "",
      stderr: err.stderr || String(err.message || err),
      label,
    };
  }
}

/** Stage 1. Exits non-zero when any cell fails closed; nothing is spent. */
export async function runPreflightStage({ layout, vectorPm, waterMaskPm, satPmtiles, label = "run" }) {
  return runStage({
    script: "preflight_cells.mjs",
    label,
    env: {
      JOBS_PATH: layout.jobsPath,
      SAT_ROOT: layout.satRoot,
      PREFLIGHT_OUT: layout.preflightPath,
      VECTOR_PM: vectorPm || "",
      SATELLITE_WATER_MASK_PM: waterMaskPm || "",
      SAT_PMTILES: satPmtiles || "",
    },
  });
}

/** Stage 2. Exits non-zero when any render is rejected; nothing is published. */
export async function runPostflightStage({ layout, city, style, refPath, label = "run" }) {
  return runStage({
    script: "post_render_verify.mjs",
    label,
    env: {
      RENDER_DIR: layout.renderDir,
      CITY: city,
      STYLE: style,
      SAT_ROOT: layout.satRoot,
      PREFLIGHT_PATH: layout.preflightPath,
      POST_ROOT: layout.postRoot,
      POST_NO_FIELDS: "1",
      POST_AI_TILES_PATH: layout.aiManifestPath,
      REF: refPath || "",
    },
  });
}

/** Bounded-concurrency map, so the plan pass does not serialise a whole city. */
export async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  const width = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: width }, () => worker()));
  return out;
}
