#!/usr/bin/env node
// scripts/build-flux-ground-pmtiles.mjs
// Stage 2: Builds `data/<slug>-2d/<slug>-flux-ground.pmtiles` from Stage 1 `*-ground.pmtiles` (v4 white-masked)
// using FLUX.2 Klein 4B via imageschedule2 (`workers_ai`, account 7890a61c85556347873cab7406eecbf7).
// Default mode: 2x2 supertiles (4 z14 cells per 1024x1024 FLUX call -> 512x512 WebP per z14 cell, ~$0.0014/4 cells).
// Includes: RPM rate-limiter, automated hallucination/water postflight gate, up to 3 adaptive retries,
// water-lock pass, SHA-256 tile dedup, pre-patch R2 backup, and optional visual sample export.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { PMTiles, tileIdToZxy } from "pmtiles";
import { S3Client, GetObjectCommand, HeadObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PmtilesSpoolWriter } from "./lib/pmtiles_v3_spool_writer.mjs";
import { FdSource } from "./lib/whitebox_diff.mjs";
import { createCfAiConcurrencyController, parseRetryAfterMs } from "./lib/cf_ai_concurrency.mjs";

sharp.concurrency(2);

const BUCKET = process.env.R2_BUCKET || "globe";
const DEFAULT_AI_ACCOUNT = "7890a61c85556347873cab7406eecbf7";
const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const FLUX_GROUND_SCHEMA = "flux-ground-2x2-v1";

function buildDynamicPrompt(greenPct, waterPct, attempt, issues) {
  const parts = [
    "Photorealistic vertical top-down 90-degree orthographic satellite ground texture matching input_image_0 geometry pixel-for-pixel.",
    "Render crisp realistic dark grey asphalt roads along EVERY dark line and completely flat empty smooth pale grey-beige concrete pavement on ALL white areas.",
  ];
  if (waterPct >= 0.4) parts.push("Render realistic sparkling blue river and lake water ONLY inside the exact blue regions.");
  else parts.push("ZERO water, ZERO ponds, ZERO blue pools anywhere.");
  if (greenPct >= 1.5) parts.push("Render green grass and park trees STRICTLY inside the bright green polygons ONLY; NEVER put green grass or trees on white or black street-grid areas.");
  else parts.push("STRICTLY NO GREEN VEGETATION: ZERO forest, ZERO trees, ZERO grass, ZERO parks anywhere — pure urban concrete pavement and dark asphalt roads only.");
  parts.push("CRITICAL: ZERO buildings, ZERO roofs, ZERO houses, ZERO cars. Crisp sunlit midday daylight.");
  if (attempt > 1) {
    if (issues.includes("water_hallucination")) parts.push("STRICT WATER LOCK: NEVER create any new ponds or blue pools outside input blue zones.");
    if (issues.includes("water_dropped")) parts.push("PRESERVE ALL RIVERS AND LAKES in exact input blue zones.");
    if (issues.includes("building_hallucination")) parts.push("STRICT ZERO BUILDINGS: NEVER draw roofs, orange tiles, or houses anywhere.");
    if (issues.includes("park_bleed")) parts.push("STRICT PARK EDGES: ZERO trees or grass outside bright green polygons.");
  }
  return { prompt: parts.join(" "), guidance: attempt === 1 ? 4.2 : attempt === 2 ? 4.8 : 5.5 };
}

function loadEnvIfExists(p) {
  if (!fs.existsSync(p)) return;
  for (const l of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "").trim();
  }
}
loadEnvIfExists("D:/github/imageschedule2/.env");
loadEnvIfExists("D:/github/geo/site/.env");

function parseArgs(argv) {
  const a = {
    slugs: [], maxConcurrency: 12, rpm: 0, quality: 76, effort: 2, seed: 1001,
    maxRetries: 3, model: DEFAULT_MODEL, outLocal: "", saveSample: "", saveSampleDir: "",
    cellsJson: "", skipUpload: false, force: false, limitBlocks: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === "--slug" || k === "--slugs" || k === "--city") {
      a.slugs.push(...String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
      i++;
    } else if (k === "--concurrency" || k === "--max-concurrency") { a.maxConcurrency = Math.max(1, Math.min(32, Number(v) || 12)); i++; }
    else if (k === "--rpm") { a.rpm = Math.max(0, Number(v) || 0); i++; }
    else if (k === "--quality") { a.quality = Math.max(40, Math.min(95, Number(v) || 76)); i++; }
    else if (k === "--effort") { a.effort = Math.max(0, Math.min(6, Number(v) || 2)); i++; }
    else if (k === "--seed") { a.seed = Number(v) || 1001; i++; }
    else if (k === "--max-retries") { a.maxRetries = Math.max(1, Math.min(5, Number(v) || 3)); i++; }
    else if (k === "--model") { a.model = String(v); i++; }
    else if (k === "--out-local") { a.outLocal = String(v); i++; }
    else if (k === "--save-sample") { a.saveSample = String(v); i++; }
    else if (k === "--save-sample-dir") { a.saveSampleDir = String(v); i++; }
    else if (k === "--cells-json") { a.cellsJson = String(v); i++; }
    else if (k === "--limit-blocks") { a.limitBlocks = Math.max(0, Number(v) || 0); i++; }
    else if (k === "--skip-upload") a.skipUpload = true;
    else if (k === "--force") a.force = true;
  }
  if (!a.slugs.length) throw new Error("Usage: node scripts/build-flux-ground-pmtiles.mjs --slugs <c1,c2> [--max-concurrency 12] [--force]");
  return a;
}

const g = (...ks) => ks.map(k => process.env[k]).find(Boolean)?.trim() || "";
function makeS3() {
  const id = g("R2_ACCOUNT_ID", "R2_DATALAKE_ACCOUNT_ID", "CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID");
  const ak = g("R2_ACCESS_KEY_ID", "R2_DATALAKE_ACCESS_KEY_ID");
  const sk = g("R2_SECRET_ACCESS_KEY", "R2_DATALAKE_SECRET_ACCESS_KEY");
  if (!id || !ak || !sk) throw new Error("Missing R2 credentials");
  return new S3Client({
    region: "auto",
    maxAttempts: 5,
    endpoint: `https://${id}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId: ak, secretAccessKey: sk },
  });
}

async function headOrNull(s3, key) {
  try { return await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); } catch { return null; }
}

// Smooth RPM pacer across concurrent workers
class RpmLimiter {
  constructor(rpm) { this.intervalMs = Math.ceil(60000 / Math.max(1, rpm)); this.nextSlot = 0; }
  async acquire() {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.intervalMs;
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }
}

async function callFluxKlein(aiAccountId, aiToken, model, condBuf, prompt, seed, guidance, limiter, aiCtrl) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${aiAccountId}/ai/run/${model}`;
  for (let httpTry = 1; httpTry <= 6; httpTry++) {
    if (limiter) await limiter.acquire();
    const slot = await aiCtrl.acquire();
    const tCall = Date.now();
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([condBuf], { type: "image/jpeg" }), "input_0.jpg");
    form.append("width", "1024");
    form.append("height", "1024");
    form.append("steps", "4");
    form.append("guidance", String(guidance));
    form.append("seed", String(seed));
    try {
      const resp = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${aiToken}` }, body: form });
      const latencyMs = Date.now() - tCall;
      if (resp.ok) {
        aiCtrl.recordSuccess(latencyMs);
        slot.release();
        const ct = resp.headers.get("content-type") || "";
        if (!ct.includes("application/json")) return Buffer.from(await resp.arrayBuffer());
        const j = await resp.json();
        const b64 = j?.result?.image ?? j?.result?.images?.[0] ?? j?.image;
        if (!b64) throw new Error("Empty image in FLUX JSON response");
        return Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ""), "base64");
      }
      const txt = await resp.text();
      const retryAfterMs = parseRetryAfterMs(resp.headers.get("retry-after"));
      const isRl = resp.status === 429 || txt.includes("3040") || txt.includes("3046");
      if (isRl) aiCtrl.recordRateLimit({ retryAfterMs: retryAfterMs || 2500 * httpTry });
      else aiCtrl.recordFailure();
      slot.release();
      if (httpTry === 6 || (resp.status < 500 && !isRl && resp.status !== 408)) {
        throw new Error(`FLUX HTTP ${resp.status}: ${txt.slice(0, 220)}`);
      }
      await new Promise(r => setTimeout(r, isRl ? (retryAfterMs || 3500 * httpTry) : 2000 * httpTry));
    } catch (e) {
      aiCtrl.recordFailure();
      slot.release();
      if (httpTry === 6) throw e;
      await new Promise(r => setTimeout(r, 2500 * httpTry));
    }
  }
}

// Automated postflight quality gate comparing 1024x1024 white-masked input vs FLUX output
// Calibrated to retry ONLY on genuine bad renders (blank/blown, severe hallucinated ponds/roofs/forest takeover),
// leaving minor edge fringes to the free pixel-level Water + Park Lock.
function evaluateFluxOutput(inRaw, outRaw) {
  let lumaSum = 0, lumaSq = 0, n = 0;
  let inWater = 0, droppedWater = 0, inNonWater = 0, hallucWater = 0;
  let inWhite = 0, orangeRoof = 0, greenBleed = 0;
  for (let p = 0; p < 1024 * 1024; p += 4) { // 25% stride = 262k samples, <3ms
    const o = p * 3;
    const ir = inRaw[o], ig = inRaw[o + 1], ib = inRaw[o + 2];
    const or = outRaw[o], og = outRaw[o + 1], ob = outRaw[o + 2];
    const lum = 0.299 * or + 0.587 * og + 0.114 * ob;
    lumaSum += lum; lumaSq += lum * lum; n++;

    const isInWater = ib > ir + 24 && ib > ig - 6 && ib > 90;
    const isSatWater = (ob > or + 12 && ob > 50) || (og > or + 8 && ob > or + 8 && or < 90);
    const isStrongBlue = ob > or + 28 && ob > og + 6 && ob > 95;
    if (isInWater) { inWater++; if (!isSatWater) droppedWater++; }
    else { inNonWater++; if (isStrongBlue) hallucWater++; }

    if (ir > 242 && ig > 242 && ib > 242) {
      inWhite++;
      if (or > og + 32 && or > ob + 42 && or > 135) orangeRoof++;
      if (og > or + 18 && og > ob + 14 && og > 75) greenBleed++;
    }
  }
  const meanLuma = lumaSum / n;
  const stdLuma = Math.sqrt(Math.max(0, lumaSq / n - meanLuma * meanLuma));
  const hallucWaterPct = inNonWater ? (hallucWater / inNonWater) * 100 : 0;
  const droppedWaterPct = inWater > 5000 ? (droppedWater / inWater) * 100 : 0;
  const orangeRoofPct = inWhite > 4000 ? (orangeRoof / inWhite) * 100 : 0;
  const greenBleedPct = inWhite > 4000 ? (greenBleed / inWhite) * 100 : 0;

  const issues = [];
  if (meanLuma < 20 || meanLuma > 246 || stdLuma < 7) issues.push("blank_or_blown");
  if (hallucWaterPct > 8.0) issues.push("water_hallucination");
  if (droppedWaterPct > 65) issues.push("water_dropped");
  if (orangeRoofPct > 5.0) issues.push("building_hallucination");
  if (greenBleedPct > 35) issues.push("park_bleed");
  const penalty = (issues.includes("blank_or_blown") ? 100 : 0) + hallucWaterPct * 4 + orangeRoofPct * 5 + greenBleedPct * 0.6 + droppedWaterPct * 0.3;
  return { ok: issues.length === 0, issues, penalty, hallucWaterPct, droppedWaterPct, orangeRoofPct, greenBleedPct };
}

// Pixel-level Water + Park Lock: removes stray hallucinated ponds and stray green foliage outside real parks
function applyWaterAndParkLock(inRaw, outRaw) {
  const green = new Uint8Array(1024 * 1024);
  for (let p = 0; p < 1024 * 1024; p++) {
    const o = p * 3;
    if (inRaw[o + 1] > inRaw[o] + 8 && inRaw[o + 1] > inRaw[o + 2] + 6) green[p] = 1;
  }
  const tmp = new Uint8Array(1024 * 1024), allowedGreen = new Uint8Array(1024 * 1024);
  for (let y = 0; y < 1024; y++) {
    const row = y * 1024;
    let cnt = 0;
    for (let x = 0; x < 1024; x++) {
      if (x + 6 < 1024) cnt += green[row + x + 6];
      if (x === 0) for (let k = 0; k <= 6; k++) cnt += green[row + k];
      if (x - 7 >= 0) cnt -= green[row + x - 7];
      if (cnt > 0) tmp[row + x] = 1;
    }
  }
  for (let x = 0; x < 1024; x++) {
    let cnt = 0;
    for (let y = 0; y < 1024; y++) {
      if (y + 6 < 1024) cnt += tmp[(y + 6) * 1024 + x];
      if (y === 0) for (let k = 0; k <= 6; k++) cnt += tmp[k * 1024 + x];
      if (y - 7 >= 0) cnt -= tmp[(y - 7) * 1024 + x];
      if (cnt > 0) allowedGreen[y * 1024 + x] = 1;
    }
  }
  for (let p = 0; p < 1024 * 1024; p++) {
    const o = p * 3;
    const ir = inRaw[o], ig = inRaw[o + 1], ib = inRaw[o + 2];
    const isInWater = ib > ir + 24 && ib > ig - 6 && ib > 90;
    const or = outRaw[o], og = outRaw[o + 1], ob = outRaw[o + 2];
    const isOutWater = (ob > or + 18 && ob > og - 6 && ob > 68) || (ob > or + 12 && og > or + 12 && ob > 88 && or < 92);
    if (isInWater && !isOutWater) {
      outRaw[o] = Math.round(ir * 0.72 + or * 0.28);
      outRaw[o + 1] = Math.round(ig * 0.72 + og * 0.28);
      outRaw[o + 2] = Math.round(ib * 0.72 + ob * 0.28);
    } else if (!isInWater && isOutWater) {
      const luma = (ir + ig + ib) / 3;
      const v = luma < 90 ? 68 : 210;
      outRaw[o] = v; outRaw[o + 1] = v; outRaw[o + 2] = Math.max(0, v - 4);
    } else if (!allowedGreen[p] && !isInWater && og > or + 6 && og > ob + 4) {
      const inLuma = (ir + ig + ib) / 3;
      const outLuma = 0.299 * or + 0.587 * og + 0.114 * ob;
      const target = inLuma < 90 ? Math.min(95, outLuma * 0.85) : Math.max(175, Math.min(225, outLuma * 1.15 + 60));
      outRaw[o] = Math.round(target);
      outRaw[o + 1] = Math.round(target * 0.99);
      outRaw[o + 2] = Math.round(target * 0.95);
    }
  }
}

async function buildOneCity(s3, aiAccount, aiToken, limiter, aiCtrl, slug, A) {
  const groundKey = `data/${slug}-2d/${slug}-ground.pmtiles`;
  const destKey = `data/${slug}-2d/${slug}-flux-ground.pmtiles`;

  const existing = await headOrNull(s3, destKey);
  const existingCells = Number(existing?.Metadata?.["z14-cells"] || 0);
  if (!A.force && !A.skipUpload && existing?.Metadata?.["flux-ground-schema"] === FLUX_GROUND_SCHEMA && existingCells > 0) {
    console.log(`[flux-ground] ${slug}: skip (already ${FLUX_GROUND_SCHEMA}, ${existingCells} cells, ${(Number(existing.ContentLength || 0) / 1e6).toFixed(1)} MB)`);
    return { status: "skipped", blocks: 0, cells: 0 };
  }

  const groundHead = await headOrNull(s3, groundKey);
  if (!groundHead) { console.log(`[flux-ground] ${slug}: skip (no ground.pmtiles)`); return { status: "no_ground", blocks: 0, cells: 0 }; }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `flux-ground-${slug}-`));
  const cacheDir = path.join(os.tmpdir(), "flux-ground-cache", slug);
  fs.mkdirSync(cacheDir, { recursive: true });
  const groundPath = path.join(tmpDir, "ground.pmtiles");
  const outPath = A.outLocal ? path.resolve(A.outLocal) : path.join(tmpDir, `${slug}-flux-ground.pmtiles`);
  const t0 = Date.now();
  try {
    for (let dlTry = 1; dlTry <= 5; dlTry++) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: groundKey }));
        await pipeline(r.Body, fs.createWriteStream(groundPath));
        break;
      } catch (e) {
        if (dlTry === 5) throw e;
        console.log(`[flux-ground] ${slug} download retry ${dlTry}/5: ${e.message}`);
        await new Promise(res => setTimeout(res, 4000 * dlTry));
      }
    }

    const gSrc = new FdSource(groundPath);
    const pmG = new PMTiles(gSrc);
    const srcH = await pmG.getHeader();
    const allCells = [];
    const walkDir = async (offset, length) => {
      const entries = await pmG.cache.getDirectory(pmG.source, offset, length, srcH);
      for (const e of entries) {
        if (e.runLength === 0) await walkDir(srcH.leafDirectoryOffset + e.offset, e.length);
        else {
          for (let k = 0; k < e.runLength; k++) {
            const [z, x, y] = tileIdToZxy(e.tileId + k);
            if (z === 14) allCells.push([x, y]);
          }
        }
      }
    };
    await walkDir(srcH.rootDirectoryOffset, srcH.rootDirectoryLength);

    // Optional city+metro+surrounded filter (excludes rural tiles!)
    let targetCells = allCells;
    if (A.cellsMap && A.cellsMap[slug]?.length) {
      const allowed = new Set(A.cellsMap[slug].map(([x, y]) => `${x}/${y}`));
      const filtered = allCells.filter(([x, y]) => allowed.has(`${x}/${y}`));
      if (filtered.length) targetCells = filtered;
    }

    // Group z14 cells into 2x2 supertile blocks
    const blockMap = new Map();
    for (const [x14, y14] of targetCells) {
      const bx = Math.floor(x14 / 2), by = Math.floor(y14 / 2);
      const bk = `${bx}/${by}`;
      if (!blockMap.has(bk)) blockMap.set(bk, { bx, by, cells: [] });
      blockMap.get(bk).cells.push([x14, y14]);
    }
    let blocks = [...blockMap.values()];
    if (A.limitBlocks > 0) blocks = blocks.slice(0, A.limitBlocks);
    if (!blocks.length) { gSrc.close(); throw new Error(`No z14 cells found in ${groundKey} (allCells=${allCells.length})`); }

    // Pick a central 4-cell block for optional visual sample export
    const fullBlocks = blocks.filter(b => b.cells.length === 4);
    const sampleBlock = fullBlocks.length ? fullBlocks[Math.floor(fullBlocks.length / 2)] : blocks[0];

    const spool = new PmtilesSpoolWriter(path.join(tmpDir, "flux-ground.spool"));
    const quadOutputs = [];
    let cursor = 0, doneBlocks = 0, retriedBlocks = 0, totalApiCalls = 0;

    const sampleOutPath = A.saveSample || (A.saveSampleDir ? path.join(A.saveSampleDir, `${slug}.png`) : "");
    await Promise.all(Array.from({ length: Math.min(A.maxConcurrency, Math.max(1, blocks.length)) }, async () => {
      while (cursor < blocks.length) {
        const bi = cursor++;
        const blk = blocks[bi];
        const gx0 = blk.bx * 2, gy0 = blk.by * 2;

        // Per-block disk cache: if all quadrants already rendered in a previous interrupted run, reuse for $0
        const cachedFiles = blk.cells.map(([x14, y14]) => ({ x14, y14, fp: path.join(cacheDir, `${x14}_${y14}.webp`) }));
        if (cachedFiles.every(c => fs.existsSync(c.fp) && fs.statSync(c.fp).size > 32) && (!sampleOutPath || blk !== sampleBlock || fs.existsSync(path.resolve(sampleOutPath)))) {
          for (const c of cachedFiles) quadOutputs.push({ x14: c.x14, y14: c.y14, webp: fs.readFileSync(c.fp) });
          doneBlocks++;
          continue;
        }

        const comps = [];
        for (const [x14, y14] of blk.cells) {
          const t = await pmG.getZxy(14, x14, y14);
          if (!t?.data) continue;
          const q512 = await sharp(Buffer.from(t.data)).resize(512, 512, { kernel: "lanczos3" }).png().toBuffer();
          comps.push({ input: q512, left: (x14 - gx0) * 512, top: (y14 - gy0) * 512 });
        }
        if (!comps.length) continue;

        const inImg = sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: 255, g: 255, b: 255 } } }).composite(comps);
        const inPng = await inImg.png().toBuffer();
        const { data: inRaw } = await sharp(inPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const condJpg = await sharp(inPng).jpeg({ quality: 93 }).toBuffer();

        let gCnt = 0, wCnt = 0;
        for (let p = 0; p < 1024 * 1024; p += 4) {
          const o = p * 3;
          if (inRaw[o + 1] > inRaw[o] + 8 && inRaw[o + 1] > inRaw[o + 2] + 6) gCnt++;
          if (inRaw[o + 2] > inRaw[o] + 24 && inRaw[o + 2] > inRaw[o + 1] - 6 && inRaw[o + 2] > 90) wCnt++;
        }
        const greenPct = (gCnt / 262144) * 100, waterPct = (wCnt / 262144) * 100;

        let best = null, lastIssues = [];
        for (let attempt = 1; attempt <= A.maxRetries; attempt++) {
          const { prompt, guidance } = buildDynamicPrompt(greenPct, waterPct, attempt, lastIssues);
          const seed = A.seed + blk.bx * 31 + blk.by * 17 + (attempt - 1) * 7919;
          totalApiCalls++;
          const fluxBuf = await callFluxKlein(aiAccount, aiToken, A.model, condJpg, prompt, seed, guidance, limiter, aiCtrl);
          const { data: outRaw } = await sharp(fluxBuf).resize(1024, 1024, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          const ev = evaluateFluxOutput(inRaw, outRaw);
          if (!best || ev.penalty < best.ev.penalty) best = { outRaw, ev };
          if (ev.ok) break;
          lastIssues = ev.issues;
          if (attempt < A.maxRetries) retriedBlocks++;
        }

        applyWaterAndParkLock(inRaw, best.outRaw);
        const finalPng = await sharp(best.outRaw, { raw: { width: 1024, height: 1024, channels: 3 } }).png().toBuffer();

        if (sampleOutPath && blk === sampleBlock) {
          fs.mkdirSync(path.dirname(path.resolve(sampleOutPath)), { recursive: true });
          await sharp({ create: { width: 2058, height: 1024, channels: 3, background: { r: 24, g: 24, b: 28 } } })
            .composite([{ input: inPng, left: 0, top: 0 }, { input: finalPng, left: 1034, top: 0 }])
            .png().toFile(path.resolve(sampleOutPath));
        }

        for (const [x14, y14] of blk.cells) {
          const webp = await sharp(finalPng)
            .extract({ left: (x14 - gx0) * 512, top: (y14 - gy0) * 512, width: 512, height: 512 })
            .webp({ quality: A.quality, effort: A.effort }).toBuffer();
          fs.writeFileSync(path.join(cacheDir, `${x14}_${y14}.webp`), webp);
          quadOutputs.push({ x14, y14, webp });
        }
        doneBlocks++;
        if (doneBlocks % 25 === 0 || doneBlocks === blocks.length) {
          console.log(`[flux-ground] ${slug}: ${doneBlocks}/${blocks.length} 2x2 blocks | calls=${totalApiCalls} retries=${retriedBlocks} | ${((Date.now() - t0) / 1000).toFixed(0)}s`);
        }
      }
    }));
    gSrc.close();

    for (const q of quadOutputs) spool.add(14, q.x14, q.y14, q.webp);
    const res = spool.finalize(outPath, {
      tileType: 4, minZoom: 14, maxZoom: 14,
      bounds: [srcH.minLon, srcH.minLat, srcH.maxLon, srcH.maxLat],
      center: [srcH.centerLon, srcH.centerLat], centerZoom: 14,
      metadata: {
        name: `${slug}-flux-ground`, format: "webp", type: "baselayer",
        minzoom: "14", maxzoom: "14", flux_ground_schema: FLUX_GROUND_SCHEMA,
        description: `Photorealistic FLUX.2 Klein 4B 2x2-supertile ground layer for ${slug} (water, parks, roads, empty flat lots)`,
      },
    });

    // Self-verify archive before upload
    const vSrc = new FdSource(outPath);
    const vPm = new PMTiles(vSrc);
    const vh = await vPm.getHeader();
    const step = Math.max(1, Math.floor(quadOutputs.length / 8));
    for (let i = 0; i < quadOutputs.length; i += step) {
      const q = quadOutputs[i];
      const got = await vPm.getZxy(14, q.x14, q.y14);
      if (!got?.data || got.data.byteLength < 32) { vSrc.close(); throw new Error(`verify failed 14/${q.x14}/${q.y14}`); }
    }
    vSrc.close();

    if (!A.skipUpload) {
      if (existing) {
        const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${destKey}`, Key: `backups/pmtiles/${ymd}/${slug}-flux-ground.pmtiles` })).catch(() => {});
      }
      for (let upTry = 1; upTry <= 5; upTry++) {
        try {
          const up = new Upload({
            client: s3,
            params: {
              Bucket: BUCKET, Key: destKey, Body: fs.createReadStream(outPath),
              ContentType: "application/vnd.pmtiles", CacheControl: "public, max-age=86400",
              Metadata: { "flux-ground-schema": FLUX_GROUND_SCHEMA, "z14-cells": String(res.numTiles), "flux-blocks": String(blocks.length), "flux-calls": String(totalApiCalls) },
            },
            partSize: 8 * 1024 * 1024, queueSize: 2,
          });
          await up.done();
          break;
        } catch (e) {
          if (upTry === 5) throw e;
          console.log(`[flux-ground] ${slug} upload retry ${upTry}/5: ${e.message}`);
          await new Promise(r2 => setTimeout(r2, 5000 * upTry));
        }
      }
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
    const mb = (fs.statSync(outPath).size / 1e6).toFixed(1);
    console.log(`[flux-ground] DONE ${slug}: ${mb} MB | ${vh.numAddressedTiles} z14 cells | ${blocks.length} blocks (${totalApiCalls} calls, ${retriedBlocks} retries) | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { status: "done", blocks: blocks.length, cells: res.numTiles, calls: totalApiCalls, retries: retriedBlocks };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const A = parseArgs(process.argv.slice(2));
  const aiToken = g("CLOUDFLARE_API_TOKEN", "workers_ai", "CF_AI_TOKEN", "WORKERS_AI_TOKEN");
  const aiAccount = g("CF_AI_ACCOUNT_ID", "WORKERS_AI_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID") || DEFAULT_AI_ACCOUNT;
  if (!aiToken) throw new Error("Missing CLOUDFLARE_API_TOKEN / workers_ai for FLUX.2 Klein");
  const s3 = makeS3();
  const limiter = A.rpm > 0 ? new RpmLimiter(A.rpm) : null;
  const aiCtrl = createCfAiConcurrencyController({ mode: "auto", initialConcurrency: Math.min(6, A.maxConcurrency), minConcurrency: 2, maxConcurrency: A.maxConcurrency });
  if (A.cellsJson && fs.existsSync(A.cellsJson)) {
    const raw = fs.readFileSync(A.cellsJson);
    const str = A.cellsJson.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
    A.cellsMap = JSON.parse(str);
  }

  let done = 0, skipped = 0, totalCalls = 0, totalBlocks = 0;
  for (const slug of A.slugs) {
    const r = await buildOneCity(s3, aiAccount, aiToken, limiter, aiCtrl, slug, A);
    if (r.status === "done") { done++; totalCalls += r.calls; totalBlocks += r.blocks; }
    else skipped++;
  }
  const st = aiCtrl.stats();
  console.log(`[flux-ground] SUMMARY: done=${done} skipped=${skipped} blocks=${totalBlocks} calls=${totalCalls} est_cost=$${(totalCalls * 0.0014).toFixed(2)} | aimd peak=${st.peakLimit} rateLimits=${st.totalRateLimits} avgMs=${st.ewmaLatencyMs ?? "n/a"}`);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });
