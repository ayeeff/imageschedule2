#!/usr/bin/env node
// Generate the class-specific Stage 1 3D (2.5D axonometric) style reference
// images with paid FLUX.2 Klein 4B edit calls.
//
// Outputs <out>/<style>_ref_<kind>.jpg (1024x1024, JPEG q94) for
//   kind=land   dense dry 2.5D inland fabric with cars + pedestrians, zero water/shoreline/beach
//   kind=coast  one clean shoreline split with cars + pedestrians, no boats / rocks / tree fringe
//   kind=water  pure calm open water with a few small boats, zero land/buildings
//   kind=forest pure canopy only, zero structures/water
//   kind=suburban low-rise residential suburb: detached houses, yards, hedges, wide quiet lanes,
//                sparse street trees, zero towers/domes/skyscrapers, dry ground only (v14 biome tier SUBURBAN_MIXED)
//   kind=empty open plains/coastal shoreline: grass, sand, dirt tracks, calm water with ripples and
//                shoreline foam, zero buildings/towers/domes/timber blocks (v14 biome tier EMPTY_PLAINS_COASTAL)
//
// Each edit passes an existing 2.5D style reference as input_image_0 (the
// content base) and <style>_ref.jpg as input_image_1 (the style/palette anchor).
// Brightness-sensitive refs get a deterministic gamma luma floor (LUMA_TARGET).
// Every call is checkpointed to <out>/manifest.json.
//
//   node scripts/iso3d_gen_refs.mjs --help
//   node scripts/iso3d_gen_refs.mjs --out scratch/iso3d-refs
//     [--styles all|studioghibli,cyberpunk] [--kinds land,coast,water,forest,suburban,empty]
//     [--only cyberpunk:land,cyberpunk:coast,sinosphere:coast]
//     [--max-calls 20] [--dry-run] [--seed 42]
//
// Credentials come from D:/github/imageschedule2/.env (workers_ai) and are
// never printed. --help never calls the API; every paid run requires approval.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sharp = require("sharp");

import {
  ISO3D_STYLES,
  ISO3D_WATER_SURFACES,
  ISO3D_SURFACES,
  refSceneDetailClause,
} from "./lib/iso3d_prompts.mjs";
import { GLOBAL_STYLE_TOKENS } from "./lib/prompts.mjs";
import { pixelIsStyleWater } from "./lib/iso3d_gate.mjs";

const IMG_DIR = "D:/github/imageschedule2";
const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const REF_KINDS = ["land", "coast", "water", "forest", "suburban", "empty"];

// Deterministic post-edit luma floor (mean luma in 0..255) for refs that came
// back darker than their sibling class refs. Applied as a gamma lift that keeps
// 0 and 255 fixed, so hue and highlight rolloff survive.
export const LUMA_TARGET = Object.freeze({
  "cyberpunk:land": 92,
  "cyberpunk:coast": 90,
  "cyberpunk:water": 80,
  "sinosphere:coast": 110,
});

// Style-specific canopy targets for kind=forest (pure canopy, zero structures).
const FOREST_TARGET = Object.freeze({
  sinosphere: "layered lush jade-green and emerald flat round top-down circular broadleaf canopies with zero side-view trunks, shaded green valleys, and winding mountain trails",
  rainforest: "dense layered sunlit emerald-green tropical tree canopies with tiny coral-red blossoms, mossy ridges, lush understory and winding dirt trails",
  studioghibli: "lush sunlit meadow-green and deep-emerald flat round top-down circular leaf canopies with zero side-view tree trunks, grassy clearings, wooded ridges, and winding mountain paths",
  isometric: "dense layered dark-green and emerald tree canopies, contoured ridges, shaded wooded valleys, natural rock outcrops, and thin mountain trails",
  cyberpunk: "layered cool slate-teal and muted emerald-teal flat round top-down circular tree canopies (#2a4c54, #34585c) with zero side-view trunks, contoured ridges, and wooded valleys",
});

// Content overrides for class refs that came back with a flat empty/water-like
// expanse instead of dry city fabric.
const PROMPT_OVERRIDE = Object.freeze({
  "sinosphere:forest": "Pure dense broadleaf forest canopy: overlapping flat top-down round circular tree crowns in layered jade-green and emerald, with zero conifer or pine spires and zero side-view trunks. Keep every clearing, valley and trail dry green grass or soil - there must be NO rivers, NO streams, NO ponds, NO lakes, NO teal or blue water anywhere in the frame.",
  "rainforest:forest": "Pure dense tropical forest canopy: overlapping flat top-down round circular tree crowns in layered emerald-green with tiny coral-red blossoms, lush understory and winding dirt trails - zero buildings, zero towers, zero roads, zero roofs, zero water.",

  "studioghibli:land": "Fill the ENTIRE frame edge to edge with dense dry city fabric: tightly packed houses, streets, rooftops, courtyards, walls and small green parks. Replace every water, beach or flat empty area in input_image_0 with continuous city blocks, streets, rooftops and park trees so no flat expanse remains. There must be no empty parcels, no flat pale beige or sand-coloured ground, no beach, no sand, no shoreline, no water anywhere.",
  "studioghibli:coast": "Add clearly visible traffic and people to the streets and waterfront: place several small red, blue and cream cars on the gray streets, each with a crisp dark outline, aligned parallel to the lane markings and with a soft contact shadow, and scatter small groups of clean tiny pedestrians with distinct heads and legs walking along the seaside promenade, sidewalks and park paths in muted pastel clothing. Keep the existing town layout, pale sand beach and calm teal water unchanged, with no boats.",
  "isometric:land": "Fill the ENTIRE frame edge to edge with dense dry city fabric: tightly packed blocks, buildings, streets, rooftops, sidewalks and small green parks. Replace every water, beach or flat empty area in input_image_0 with continuous city blocks, streets, rooftops and park trees so no flat expanse remains. There must be no empty parcels, no flat sandy-beige ground, no green-gradient strip, no beach, no sand, no shoreline, no water anywhere.",
});

const BRIGHTNESS_CLAUSE = Object.freeze({
  "cyberpunk:land": "Use a brighter early-dusk exposure with lifted shadows and mid-bright slate-blue, gunmetal and neon-lit rooftops so the whole frame reads clearly.",
  "cyberpunk:coast": "Use a brighter early-dusk exposure with lifted shadows, mid-bright slate-blue and gunmetal rooftops, and a clearly visible brighter steel-teal water surface.",
  "cyberpunk:water": "Use a brighter, clearly readable steel-teal open-water tone with lifted dark shadows and visible wave linework.",
  "sinosphere:coast": "Use a bright high-key daylight exposure with lifted shadows, light warm-stone streets and a bright jade-teal water surface.",
});

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const val = m[2].replace(/^['"]|['"]$/g, "");
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}
loadEnv("D:/github/imageschedule2/.env");
loadEnv("D:/github/geo/site/.env");
const API_TOKEN = process.env.workers_ai || process.env.CLOUDFLARE_API_TOKEN || "";
const ACCOUNT_ID = process.env.workers_ai
  ? "7890a61c85556347873cab7406eecbf7"
  : (process.env.CLOUDFLARE_ACCOUNT_ID || "");

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const DRY_RUN = argv.includes("--dry-run");
const OUT = path.resolve(arg("out", "scratch/iso3d-refs"));
const STYLES_ARG = (arg("styles", "all") || "all").toLowerCase();
const STYLES = STYLES_ARG === "all"
  ? [...ISO3D_STYLES]
  : STYLES_ARG.split(",").map((s) => s.trim()).filter(Boolean);
const KINDS = (arg("kinds", "land,coast,water") || "land,coast,water")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const ONLY = (arg("only", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const MAX_CALLS = parseInt(arg("max-calls", "20"), 10);
const SEED = parseInt(arg("seed", "42"), 10);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_gen_refs.mjs --out <dir> [--styles all|a,b] [--kinds land,coast,water,forest,suburban,empty] [--only style:kind,...] [--max-calls 20] [--dry-run] [--seed 42]");
  process.exit(0);
}

for (const s of STYLES) if (!ISO3D_STYLES.includes(s)) { console.error("unknown style: " + s); process.exit(2); }
for (const k of KINDS) if (!REF_KINDS.includes(k)) { console.error("unknown kind: " + k); process.exit(2); }

function styleTokens(style) {
  return GLOBAL_STYLE_TOKENS[style];
}

function buildRefPrompt(style, kind) {
  const tokens = styleTokens(style);
  const surfaces = ISO3D_SURFACES[style].built;
  const water = ISO3D_WATER_SURFACES[style];
  const bright = BRIGHTNESS_CLAUSE[`${style}:${kind}`] || "";
  const override = PROMPT_OVERRIDE[`${style}:${kind}`] || "";
  const sceneDetail = refSceneDetailClause(kind);
  const iso3dTail = "High-angle 65-to-75-degree 2.5D axonometric map view, edge-to-edge full bleed, no borders, no frame, no text, no labels, no watermark.";
  if (kind === "land") {
    return [
      `Edit input_image_0 into a map that matches the art style and palette of input_image_1 (${tokens}).`,
      `2.5D axonometric surface styling: ${surfaces}.`,
      "Every part of the tile is completely dry solid ground: dense dry inland city fabric with no open water anywhere.",
      "Completely remove every body of water visible in input_image_0 - no sea, no bay, no harbour, no river, no canal, no lake, no pond, no beach, no shoreline, no docks, no boats - and continue the dry streets, rooftops and ground across those areas.",
      "Zero blue or teal colour on the ground.",
      override,
      sceneDetail,
      bright,
      iso3dTail,
    ].filter(Boolean).join(" ");
  }
  if (kind === "forest") {
    const canopy = FOREST_TARGET[style] || "dense layered flat round top-down tree canopies with natural clearings and winding trails";
    return [
      `Edit input_image_0 into a pure forest map that matches the art style and palette of input_image_1 (${tokens}).`,
      `Fill the entire frame edge to edge with dense, unbroken, flat top-down forest only: ${canopy}.`,
      "Completely remove every building, tower, roof, wall, road, street, sidewalk, boat, dock and body of water from input_image_0 and continue continuous tree canopy across those areas.",
      "Zero structures, zero buildings, zero roads, zero water, no sky, no horizon.",
      override,
      iso3dTail,
    ].filter(Boolean).join(" ");
  }
  if (kind === "coast") {
    return [
      `Edit input_image_0 into a coastal city map that matches the art style and palette of input_image_1 (${tokens}).`,
      `2.5D axonometric surface styling: ${surfaces}, and ${water}.`,
      "Show a clear coastline running diagonally across the tile, like a seaside city master map: dense city blocks cover the land side up to a crisp shoreline road or promenade, then a clean continuous sandy beach strip runs along the water's edge, and calm open water fills roughly one third of the frame beyond the sand.",
      "The sandy beach must be clearly visible as a smooth pale sand band between the buildings and the water, with a thin gentle surf line at the shoreline.",
      "No boats, no piers, no docks, no breakwater, no buildings on the sand or in the water, no rocks.",
      sceneDetail,
      bright,
      iso3dTail,
    ].filter(Boolean).join(" ");
  }
  if (kind === "suburban") {
    return [
      `Edit input_image_0 into a low-rise suburban residential map that matches the art style and palette of input_image_1 (${tokens}).`,
      `2.5D axonometric surface styling: ${surfaces}, plus calm residential lanes, driveways, fenced yards, hedges and low garden trees.`,
      "Show quiet low-rise suburban fabric: detached one- and two-storey houses with pitched roofs, small yards and gardens, fences and hedges, wide calm residential streets with a few tiny parked cars, street trees and lawns.",
      "Completely remove every dense downtown block, skyscraper, tower, dome, high-rise and civic landmark visible in input_image_0 and replace them with detached houses, yards and tree-lined streets.",
      "Completely remove every body of water visible in input_image_0 - no sea, no bay, no harbour, no river, no canal, no lake, no pond, no beach, no shoreline, no docks, no boats - and continue the dry suburban ground across those areas.",
      "Zero blue or teal colour on the ground.",
      override,
      bright,
      iso3dTail,
    ].filter(Boolean).join(" ");
  }
  if (kind === "empty") {
    const emptySurfaces = ISO3D_SURFACES[style].empty || surfaces;
    return [
      `Edit input_image_0 into an empty open plains and coastal shoreline map that matches the art style and palette of input_image_1 (${tokens}).`,
      `2.5D axonometric surface styling: ${emptySurfaces} and ${water}.`,
      "Completely remove every building, house, tower, skyscraper, dome, timber frame, roof, wall, road, street, sidewalk, pier and dock from input_image_0.",
      "Fill the frame with open natural terrain only: open grassy plains, sandy ground, bare soil and dirt tracks, scattered low shrubs, and a calm shoreline with a thin foam line and gentle wave ripples on open water.",
      "Zero buildings, zero rooftops, zero towers, zero domes, zero timber blocks, zero urban blocks anywhere in the frame.",
      iso3dTail,
    ].filter(Boolean).join(" ");
  }
  return [
    `Edit input_image_0 into a map that matches the art style, water colour and linework of input_image_1 (${tokens}).`,
    `Replace everything in input_image_0 with one pure calm open-water surface filling the whole frame: ${water}, even tone, gentle subtle stylized ripple linework.`,
    "Completely remove every building, tower, road, tree, dock, beach, rock, island and shoreline from input_image_0.",
    "No land anywhere, no horizon, no sky.",
    sceneDetail,
    bright,
    iso3dTail,
  ].filter(Boolean).join(" ");
}

function refPaths(style, kind) {
  const baseCandidates = kind === "water"
    ? [`${style}_ref_water.jpg`, `${style}_ref_master.jpg`, `${style}_ref.jpg`]
    : kind === "forest"
      ? [`${style}_ref_forest.jpg`, `${style}_ref_master.jpg`, `${style}_ref.jpg`]
      : [`${style}_ref_master.jpg`, `${style}_ref.jpg`];
  const base = baseCandidates.map((n) => path.join(IMG_DIR, n)).find((p) => fs.existsSync(p));
  const styleRef = path.join(IMG_DIR, `${style}_ref.jpg`);
  return { base, styleRef };
}

async function callFlux({ prompt, baseBuf, baseName, styleBuf, styleName, seed }) {
  let lastErr = "";
  for (let attempt = 1; attempt <= 6; attempt++) {
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([baseBuf], { type: "image/jpeg" }), baseName);
    form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), styleName);
    form.append("width", "1024");
    form.append("height", "1024");
    form.append("guidance", "1.0");
    form.append("steps", "4");
    form.append("seed", String(seed));
    let res;
    try {
      res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`,
        { method: "POST", headers: { Authorization: `Bearer ${API_TOKEN}` }, body: form }
      );
    } catch (e) {
      lastErr = "fetch " + e.message;
      await new Promise((r) => setTimeout(r, 2500 * attempt));
      continue;
    }
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const j = await res.json();
        if (!j?.result?.image) throw new Error("No image in CF AI JSON");
        return Buffer.from(j.result.image, "base64");
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    lastErr = `HTTP ${res.status}: ${text.slice(0, 200)}`;
    const retryable = res.status === 429 || res.status === 408 || res.status >= 500 || text.includes("3040") || text.includes("3046");
    if (retryable && attempt < 6) {
      await new Promise((r) => setTimeout(r, 2500 * attempt));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr || "exhausted retries");
}

async function meanLuma(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let s = 0;
  const n = data.length / 3;
  for (let i = 0; i < data.length; i += 3) s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return s / n;
}

// Gamma-lift the image in place until mean luma reaches target (0 and 255 stay
// fixed, so hue and highlight rolloff are preserved).
async function applyLumaFloor(file, target) {
  const before = await meanLuma(fs.readFileSync(file));
  if (before >= target - 0.5) return { before: +before.toFixed(1), after: +before.toFixed(1), gamma: 1 };
  const buf = fs.readFileSync(file);
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = data.length / 3;
  const hists = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < data.length; i += 3) {
    hists[0][data[i]]++;
    hists[1][data[i + 1]]++;
    hists[2][data[i + 2]]++;
  }
  const makeLut = (g) => {
    const lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) lut[i] = Math.max(0, Math.min(255, Math.round(255 * Math.pow(i / 255, 1 / g))));
    return lut;
  };
  const lumaForGamma = (g) => {
    const lut = makeLut(g);
    const mean = (h) => {
      let s = 0;
      for (let v = 0; v < 256; v++) if (h[v]) s += h[v] * lut[v];
      return s / n;
    };
    return 0.299 * mean(hists[0]) + 0.587 * mean(hists[1]) + 0.114 * mean(hists[2]);
  };
  let lo = 1, hi = 6;
  for (let it = 0; it < 30; it++) {
    const mid = (lo + hi) / 2;
    if (lumaForGamma(mid) < target) lo = mid; else hi = mid;
  }
  const g = (lo + hi) / 2;
  const lut = makeLut(g);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = lut[data[i]];
  await sharp(out, { raw: { width: info.width, height: info.height, channels: info.channels } })
    .jpeg({ quality: 94, mozjpeg: true })
    .toFile(file);
  const after = await meanLuma(fs.readFileSync(file));
  return { before: +before.toFixed(1), after: +after.toFixed(1), gamma: +g.toFixed(3) };
}

async function waterShare(buf, style) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  const total = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    if (pixelIsStyleWater(style, data[i], data[i + 1], data[i + 2])) n++;
  }
  return n / total;
}

let tasks = [];
if (ONLY.length) {
  for (const spec of ONLY) {
    const [style, kind] = spec.split(":").map((s) => s.trim().toLowerCase());
    if (!ISO3D_STYLES.includes(style) || !REF_KINDS.includes(kind)) {
      console.error("bad --only target: " + spec);
      process.exit(2);
    }
    tasks.push({ style, kind });
  }
} else {
  for (const style of STYLES) for (const kind of KINDS) tasks.push({ style, kind });
}
if (!DRY_RUN && tasks.length > MAX_CALLS) {
  console.error(`refusing ${tasks.length} paid calls (cap ${MAX_CALLS}); raise --max-calls to proceed`);
  process.exit(2);
}
if (!DRY_RUN && (!ACCOUNT_ID || !API_TOKEN)) {
  console.error("missing Cloudflare credentials (workers_ai in .env)");
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });
const MANIFEST = path.join(OUT, "manifest.json");
let manifest = { startedAt: new Date().toISOString(), model: MODEL, results: [] };
if (fs.existsSync(MANIFEST)) {
  try {
    const prev = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    manifest = { ...manifest, ...prev, results: prev.results || [] };
  } catch {}
}
const saveManifest = () => {
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));
};

let calls = 0;
for (const { style, kind } of tasks) {
  const { base, styleRef } = refPaths(style, kind);
  if (!base || !fs.existsSync(styleRef)) {
    console.error(`missing base/style ref for ${style}/${kind}: base=${base} styleRef=${fs.existsSync(styleRef)}`);
    process.exit(2);
  }
  const prompt = buildRefPrompt(style, kind);
  const fileName = `${style}_ref_${kind}.jpg`;
  const outPath = path.join(OUT, fileName);
  const target = LUMA_TARGET[`${style}:${kind}`] ?? null;
  const rec = {
    style, kind, fileName, prompt,
    base: path.basename(base),
    styleRef: path.basename(styleRef),
    targetLuma: target,
  };
  if (DRY_RUN) {
    console.log(`[dry] ${fileName} base=${rec.base} styleRef=${rec.styleRef} targetLuma=${target} promptChars=${prompt.length}`);
    manifest.results.push({ ...rec, dryRun: true });
    continue;
  }
  const t0 = Date.now();
  try {
    const baseBuf = fs.readFileSync(base);
    const styleBuf = fs.readFileSync(styleRef);
    const outBuf = await callFlux({
      prompt, baseBuf, baseName: path.basename(base), styleBuf, styleName: path.basename(styleRef), seed: SEED,
    });
    calls++;
    await sharp(outBuf).resize(1024, 1024, { fit: "fill" }).jpeg({ quality: 94, mozjpeg: true }).toFile(outPath);
    const lift = target ? await applyLumaFloor(outPath, target) : null;
    const ws = await waterShare(outPath, style);
    manifest.results.push({ ...rec, ok: true, outPath, waterShare: +ws.toFixed(4), lift, ms: Date.now() - t0 });
    saveManifest();
    console.log(`[call ${calls}] ${fileName} ok luma=${lift ? lift.before + "->" + lift.after + " (g=" + lift.gamma + ")" : "n/a"} waterShare=${ws.toFixed(3)} -> ${outPath}`);
  } catch (e) {
    manifest.results.push({ ...rec, ok: false, error: String(e.message).slice(0, 300), ms: Date.now() - t0 });
    saveManifest();
    console.log(`FAIL ${fileName}: ${String(e.message).slice(0, 160)}`);
  }
}
saveManifest();
console.log(`iso3d-gen-refs: tasks=${tasks.length} calls=${calls} dryRun=${DRY_RUN} out=${OUT}`);
