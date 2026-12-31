#!/usr/bin/env node
// scripts/build-landmark-pmtiles.mjs
// Builds landmarks-only transparent z15 overlay PMTiles (`data/<slug>-2d/<slug>-<style>-landmark.pmtiles`)
// for all 5 styles (`isometric`, `sinosphere`, `rainforest`, `studioghibli`, `cyberpunk`) using
// 2x2 white-background sprite sheets in FLUX.2 Klein 4B (imageschedule2) with:
//   - Hard Open-Air Hollow-Center Gate (stadiums/arenas/courtyards MUST stay open-air with NO roof over the center)
//   - AIMD max-pace auto-concurrency (cf_ai_concurrency.mjs) + up to 3 adaptive retries
//   - Flood-fill alpha keying + open-air hole punch-out -> exact z15 Web Mercator re-splicing + SHA-256 dedup.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { S3Client, HeadObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PmtilesSpoolWriter } from "./lib/pmtiles_v3_spool_writer.mjs";
import { FdSource } from "./lib/whitebox_diff.mjs";
import { createCfAiConcurrencyController, parseRetryAfterMs } from "./lib/cf_ai_concurrency.mjs";
import { OVERTURE_BLD_URL, HttpsRangeSource, R2RangeSource, extractCityLandmarks, detectOpenAirHole, removeWhiteBgWithHoles } from "./lib/landmark_extract.mjs";

sharp.concurrency(2);

const BUCKET = process.env.R2_BUCKET || "globe";
const DEFAULT_AI_ACCOUNT = "7890a61c85556347873cab7406eecbf7";
const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const LANDMARK_SCHEMA = "landmark-flux-v2-precinct";

const STYLE_DEFS = [
  { id: "isometric", refs: ["isometric_ref_master.jpg", "isometric_ref.jpg"], desc: "detailed classic isometric NYC architectural illustration with crisp brick, limestone, glass facades, roof details, and sharp sunlit shadows" },
  { id: "sinosphere", refs: ["sinosphere_ref_master.jpg", "sinosphere_ref.jpg"], desc: "ornate East Asian Sinosphere architecture with dark glazed charcoal-teal Chinese roof tiles, curved eaves along existing roof edges, crimson lacquer pillars, warm stone walls, and golden ridge trim" },
  { id: "rainforest", refs: ["rainforest_ref_master.jpg", "rainforest_ref.jpg"], desc: "solarpunk eco-architecture in warm sandstone and timber draped in cascading tropical vines, lush rooftop gardens, and botanical terraces" },
  { id: "studioghibli", refs: ["studioghibli_ref_master.jpg", "ghibli_ref.jpg"], desc: "warm hand-painted Studio Ghibli European storybook architecture with terracotta roofs, mint-copper domes, cream plaster walls, and painterly sunlit charm" },
  { id: "cyberpunk", refs: ["cyberpunk_ref_master.jpg", "cyber_ref.jpg"], desc: "sleek futuristic cyberpunk sci-fi megastructure in dark brushed metal and tinted glass with glowing cyan, magenta, and amber neon trim" },
];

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
    slugs: [], styles: STYLE_DEFS.map(s => s.id), maxConcurrency: 10, quality: 82, effort: 2,
    seed: 2027, maxRetries: 3, model: DEFAULT_MODEL, refDir: ".", saveSampleDir: "", force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === "--slug" || k === "--slugs") { a.slugs.push(...String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)); i++; }
    else if (k === "--styles") { a.styles = String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean); i++; }
    else if (k === "--max-concurrency") { a.maxConcurrency = Math.max(1, Math.min(32, Number(v) || 10)); i++; }
    else if (k === "--max-retries") { a.maxRetries = Math.max(1, Math.min(5, Number(v) || 3)); i++; }
    else if (k === "--ref-dir") { a.refDir = String(v); i++; }
    else if (k === "--save-sample-dir") { a.saveSampleDir = String(v); i++; }
    else if (k === "--force") a.force = true;
  }
  if (!a.slugs.length) throw new Error("Usage: node scripts/build-landmark-pmtiles.mjs --slugs <c1,c2> [--styles isometric,...]");
  return a;
}

const g = (...ks) => ks.map(k => process.env[k]).find(Boolean)?.trim() || "";
function makeS3() {
  const id = g("R2_ACCOUNT_ID", "R2_DATALAKE_ACCOUNT_ID", "CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID");
  const ak = g("R2_ACCESS_KEY_ID", "R2_DATALAKE_ACCESS_KEY_ID");
  const sk = g("R2_SECRET_ACCESS_KEY", "R2_DATALAKE_SECRET_ACCESS_KEY");
  if (!id || !ak || !sk) throw new Error("Missing R2 credentials");
  return new S3Client({ region: "auto", maxAttempts: 5, endpoint: `https://${id}.r2.cloudflarestorage.com`, forcePathStyle: true, credentials: { accessKeyId: ak, secretAccessKey: sk } });
}
async function headOrNull(s3, key) { try { return await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); } catch { return null; } }

function resolveRefBuf(refDir, candidates) {
  for (const name of candidates) {
    for (const base of [refDir, "D:/github/imageschedule2", "."]) {
      const fp = path.join(base, name);
      if (fs.existsSync(fp)) return fs.readFileSync(fp);
    }
  }
  throw new Error(`Missing style ref image: ${candidates.join(" / ")}`);
}

async function callFluxKlein(aiAccount, aiToken, model, sheetJpg, refBuf, prompt, seed, guidance, aiCtrl) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${aiAccount}/ai/run/${model}`;
  for (let httpTry = 1; httpTry <= 6; httpTry++) {
    const slot = await aiCtrl.acquire();
    const t0 = Date.now();
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([sheetJpg], { type: "image/jpeg" }), "sheet.jpg");
    form.append("input_image_1", new Blob([refBuf], { type: "image/jpeg" }), "ref.jpg");
    form.append("width", "1024");
    form.append("height", "1024");
    form.append("steps", "4");
    form.append("guidance", String(guidance));
    form.append("seed", String(seed));
    try {
      const resp = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${aiToken}` }, body: form });
      const latency = Date.now() - t0;
      if (resp.ok) {
        aiCtrl.recordSuccess(latency);
        slot.release();
        const j = await resp.json();
        const b64 = j?.result?.image ?? j?.result?.images?.[0] ?? j?.image;
        if (!b64) throw new Error("Empty image in FLUX JSON");
        return Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ""), "base64");
      }
      const txt = await resp.text();
      const retryAfterMs = parseRetryAfterMs(resp.headers.get("retry-after"));
      const isRl = resp.status === 429 || txt.includes("3040") || txt.includes("3046");
      if (isRl) aiCtrl.recordRateLimit({ retryAfterMs: retryAfterMs || 2500 * httpTry });
      else aiCtrl.recordFailure();
      slot.release();
      if (httpTry === 6 || (resp.status < 500 && !isRl && resp.status !== 408)) throw new Error(`FLUX HTTP ${resp.status}: ${txt.slice(0, 200)}`);
      await new Promise(r => setTimeout(r, isRl ? (retryAfterMs || 3500 * httpTry) : 2000 * httpTry));
    } catch (e) {
      aiCtrl.recordFailure();
      slot.release();
      if (httpTry === 6) throw e;
      await new Promise(r => setTimeout(r, 2500 * httpTry));
    }
  }
}

// Quality gate: enforces (1) Open-Air Hollow-Center Gate (stadiums/courtyards MUST NOT get roofed),
// (2) clean pure-white background outside buildings, (3) non-blank output.
function evaluateLandmarkSheet(inRaw, outRaw, sheetHoleMask, sheetHoleCount) {
  let outBorderNonWhite = 0, outBorderTot = 0, lumaSum = 0, lumaSq = 0, n = 0;
  let holeCovered = 0;
  for (let p = 0; p < 1024 * 1024; p++) {
    const o = p * 3;
    const or = outRaw[o], og = outRaw[o + 1], ob = outRaw[o + 2];
    const isOutWhite = Math.min(or, og, ob) > 220 && (Math.max(or, og, ob) - Math.min(or, og, ob)) < 26;
    if (sheetHoleMask[p]) {
      if (!isOutWhite) holeCovered++;
    }
    if (p % 4 === 0) {
      const lum = 0.299 * or + 0.587 * og + 0.114 * ob;
      lumaSum += lum; lumaSq += lum * lum; n++;
      const x = p % 1024, y = (p - x) / 1024;
      const qx = x % 512, qy = y % 512;
      if (qx < 28 || qx > 484 || qy < 28 || qy > 484) {
        outBorderTot++;
        if (!isOutWhite) outBorderNonWhite++;
      }
    }
  }
  const meanLuma = lumaSum / n;
  const stdLuma = Math.sqrt(Math.max(0, lumaSq / n - meanLuma * meanLuma));
  const holeCoveredPct = sheetHoleCount >= 120 ? (holeCovered / sheetHoleCount) * 100 : 0;
  const bgContamPct = outBorderTot ? (outBorderNonWhite / outBorderTot) * 100 : 0;

  const issues = [];
  if (meanLuma < 25 || stdLuma < 6) issues.push("blank_or_blown");
  if (holeCoveredPct > 20) issues.push("open_air_roofed");
  if (bgContamPct > 18) issues.push("bg_contaminated");
  const penalty = (issues.includes("blank_or_blown") ? 100 : 0) + holeCoveredPct * 3 + bgContamPct * 1.5;
  return { ok: issues.length === 0, issues, penalty, holeCoveredPct, bgContamPct };
}

function buildLandmarkPrompt(st, hasAnyOpenAir, attempt, issues) {
  const parts = [
    "Isometric 3D architectural building sprites isolated on a PURE SOLID FLAT WHITE (#FFFFFF) background.",
    `Re-skin ONLY the existing building surfaces of the isolated 3D landmarks in the quadrants of input_image_0 into ${st.desc}, matching the color palette and art style of input_image_1.`,
    "CRITICAL GEOMETRY LOCK: Strictly preserve EVERY building's EXACT outline, footprint, height, and HOLLOW OPEN CENTER from input_image_0.",
  ];
  if (hasAnyOpenAir || issues.includes("open_air_roofed")) {
    parts.push("OPEN-AIR STADIUM/ARENA RULE: Do NOT replace any circular or open-air ring stadium/courtyard with a solid roof or square temple — keep the center completely OPEN-AIR showing pure white #FFFFFF inside the hole, styling ONLY the outer grandstand ring walls and eaves.");
  }
  parts.push("Keep ALL surrounding empty space 100% pure solid flat white #FFFFFF with ZERO roads, ZERO grass, ZERO ground, ZERO borders, and ZERO grid lines.");
  if (attempt > 1 && issues.includes("bg_contaminated")) {
    parts.push("STRICT PURE WHITE BACKGROUND: leave all outer quadrant margins 100% pure flat #FFFFFF white.");
  }
  return { prompt: parts.join(" "), guidance: attempt === 1 ? 4.3 : attempt === 2 ? 4.9 : 5.5 };
}

async function buildCityLandmarks(s3, pmBld, aiAccount, aiToken, aiCtrl, slug, A, styleMap) {
  // Check which styles still need building
  const needed = [];
  for (const stId of A.styles) {
    const destKey = `data/${slug}-2d/${slug}-${stId}-landmark.pmtiles`;
    const ex = await headOrNull(s3, destKey);
    const cnt = Number(ex?.Metadata?.["landmark-count"] || 0);
    if (!A.force && ex?.Metadata?.["landmark-schema"] === LANDMARK_SCHEMA && cnt > 0) continue;
    needed.push({ st: styleMap.get(stId), destKey, existing: ex });
  }
  if (!needed.length) { console.log(`[landmark] ${slug}: skip (all ${A.styles.length} styles already built)`); return { status: "skipped", calls: 0 }; }

  const wbKey = `data/${slug}-2d/${slug}-whitebox-topdown.pmtiles`;
  if (!(await headOrNull(s3, wbKey))) { console.log(`[landmark] ${slug}: skip (no whitebox-topdown.pmtiles)`); return { status: "no_wb", calls: 0 }; }

  const t0 = Date.now();
  const pmWb = new PMTiles(new R2RangeSource(s3, BUCKET, wbKey));
  const landmarks = await extractCityLandmarks(s3, BUCKET, pmWb, pmBld, slug);
  if (!landmarks.length) { console.log(`[landmark] ${slug}: skip (0 extractable building landmarks)`); return { status: "no_landmarks", calls: 0 }; }

  // Pack landmarks into 2x2 1024x1024 sprite sheets (4 per sheet = 512x512 quadrant, 420x420 inner box + 46px white margin)
  const sheets = [];
  for (let i = 0; i < landmarks.length; i += 4) {
    const group = landmarks.slice(i, i + 4);
    const comps = [];
    const placements = [];
    for (let q = 0; q < group.length; q++) {
      const dx = q % 2, dy = Math.floor(q / 2);
      const lm = group[q];
      const scale = Math.min(420 / lm.cropW, 420 / lm.cropH);
      const rw = Math.max(1, Math.round(lm.cropW * scale)), rh = Math.max(1, Math.round(lm.cropH * scale));
      const offX = dx * 512 + Math.floor((512 - rw) / 2);
      const offY = dy * 512 + Math.floor((512 - rh) / 2);
      const resized = await sharp(lm.spritePng).resize(rw, rh, { kernel: "lanczos3" }).png().toBuffer();
      comps.push({ input: resized, left: offX, top: offY });
      const scaledSeeds = lm.holeSeeds.map(([sx, sy]) => [sx * scale, sy * scale]);
      placements.push({ lm, dx, dy, offX, offY, rw, rh, scaledSeeds });
    }
    const inPng = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: 255, g: 255, b: 255 } } }).composite(comps).png().toBuffer();
    const { data: inRaw } = await sharp(inPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const inJpg = await sharp(inPng).jpeg({ quality: 94 }).toBuffer();
    const holeInfo = detectOpenAirHole(inRaw, 1024, 1024);
    sheets.push({ idx: sheets.length, inPng, inRaw, inJpg, placements, holeMask: holeInfo.holeMask, holeCount: holeInfo.holePixelCount, hasOpenAir: holeInfo.hasHole || group.some(g2 => g2.hasHole) });
  }

  let totalCalls = 0, totalRetries = 0;
  const sampleStyleSheets = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `landmark-${slug}-`));

  try {
    // Render all (style, sheet) jobs concurrently under AIMD controller
    const jobs = [];
    for (const item of needed) for (const sh of sheets) jobs.push({ item, sh, outPng: null });

    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(A.maxConcurrency, jobs.length) }, async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        const { item, sh } = job;
        let best = null, lastIssues = [];
        for (let attempt = 1; attempt <= A.maxRetries; attempt++) {
          const { prompt, guidance } = buildLandmarkPrompt(item.st, sh.hasOpenAir, attempt, lastIssues);
          const seed = A.seed + sh.idx * 37 + (attempt - 1) * 7919;
          totalCalls++;
          const fluxBuf = await callFluxKlein(aiAccount, aiToken, A.model, sh.inJpg, item.st.refBuf, prompt, seed, guidance, aiCtrl);
          const outPng = await sharp(fluxBuf).resize(1024, 1024, { fit: "fill" }).png().toBuffer();
          const { data: outRaw } = await sharp(outPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          const ev = evaluateLandmarkSheet(sh.inRaw, outRaw, sh.holeMask, sh.holeCount);
          if (!best || ev.penalty < best.ev.penalty) best = { outPng, ev };
          if (ev.ok) break;
          lastIssues = ev.issues;
          if (attempt < A.maxRetries) totalRetries++;
        }
        job.outPng = best.outPng;
      }
    }));

    // For each style, alpha-key every landmark, splice into transparent 512x512 z15 tiles, pack PMTiles & upload!
    for (const item of needed) {
      const styleJobs = jobs.filter(j => j.item === item);
      if (styleJobs[0]?.outPng) sampleStyleSheets.push({ id: item.st.id, png: styleJobs[0].outPng });

      // Group landmark composites by target z15 (tx, ty) tile
      const tileOps = new Map();
      for (const job of styleJobs) {
        for (const pl of job.sh.placements) {
          const quadBuf = await sharp(job.outPng).extract({ left: pl.offX, top: pl.offY, width: pl.rw, height: pl.rh }).png().toBuffer();
          const alphaBuf = await removeWhiteBgWithHoles(quadBuf, pl.rw, pl.rh, pl.scaledSeeds);
          const exactPng = await sharp(alphaBuf).resize(pl.lm.cropW, pl.lm.cropH, { kernel: "lanczos3" }).png().toBuffer();

          const tx0 = Math.floor(pl.lm.cropX / 512), tx1 = Math.floor((pl.lm.cropX + pl.lm.cropW - 1) / 512);
          const ty0 = Math.floor(pl.lm.cropY / 512), ty1 = Math.floor((pl.lm.cropY + pl.lm.cropH - 1) / 512);
          for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
            const tileLeft = tx * 512, tileTop = ty * 512;
            const ix0 = Math.max(pl.lm.cropX, tileLeft), iy0 = Math.max(pl.lm.cropY, tileTop);
            const ix1 = Math.min(pl.lm.cropX + pl.lm.cropW, tileLeft + 512), iy1 = Math.min(pl.lm.cropY + pl.lm.cropH, tileTop + 512);
            if (ix1 <= ix0 || iy1 <= iy0) continue;
            const slice = await sharp(exactPng).extract({ left: ix0 - pl.lm.cropX, top: iy0 - pl.lm.cropY, width: ix1 - ix0, height: iy1 - iy0 }).png().toBuffer();
            const k = `${tx}/${ty}`;
            if (!tileOps.has(k)) tileOps.set(k, { tx, ty, ops: [] });
            tileOps.get(k).ops.push({ input: slice, left: ix0 - tileLeft, top: iy0 - tileTop });
          }
        }
      }

      const spool = new PmtilesSpoolWriter(path.join(tmpDir, `${item.st.id}.spool`));
      const outPath = path.join(tmpDir, `${slug}-${item.st.id}-landmark.pmtiles`);
      let minTx = 1e9, maxTx = -1e9, minTy = 1e9, maxTy = -1e9;
      for (const { tx, ty, ops } of tileOps.values()) {
        if (tx < minTx) minTx = tx; if (tx > maxTx) maxTx = tx;
        if (ty < minTy) minTy = ty; if (ty > maxTy) maxTy = ty;
        const webp = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite(ops)
          .webp({ quality: A.quality, alphaQuality: 95, effort: A.effort })
          .toBuffer();
        spool.add(15, tx, ty, webp);
      }
      const n15 = Math.pow(2, 15);
      const t2lon = (x) => (x / n15) * 360 - 180;
      const t2lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n15))) * 180) / Math.PI;
      const bounds = [t2lon(minTx), t2lat(maxTy + 1), t2lon(maxTx + 1), t2lat(minTy)];
      const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];

      const res = spool.finalize(outPath, {
        tileType: 4, minZoom: 15, maxZoom: 15, bounds, center, centerZoom: 15,
        metadata: {
          name: `${slug}-${item.st.id}-landmark`, format: "webp", type: "overlay",
          minzoom: "15", maxzoom: "15", landmark_schema: LANDMARK_SCHEMA,
          landmark_count: String(landmarks.length),
          description: `AI-rendered transparent ${item.st.id} landmark-only overlay tiles for ${slug} (${landmarks.length} landmarks, open-air gate enforced)`,
        },
      });

      // Self-verify archive
      const vSrc = new FdSource(outPath);
      const vPm = new PMTiles(vSrc);
      const firstTile = [...tileOps.values()][0];
      const got = await vPm.getZxy(15, firstTile.tx, firstTile.ty);
      vSrc.close();
      if (!got?.data || got.data.byteLength < 24) throw new Error(`verify failed for ${slug}-${item.st.id}`);

      if (item.existing) {
        const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
        await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${item.destKey}`, Key: `backups/pmtiles/${ymd}/${slug}-${item.st.id}-landmark.pmtiles` })).catch(() => {});
      }
      for (let upTry = 1; upTry <= 5; upTry++) {
        try {
          const up = new Upload({
            client: s3,
            params: {
              Bucket: BUCKET, Key: item.destKey, Body: fs.createReadStream(outPath),
              ContentType: "application/vnd.pmtiles", CacheControl: "public, max-age=86400",
              Metadata: { "landmark-schema": LANDMARK_SCHEMA, "landmark-count": String(landmarks.length), "z15-tiles": String(res.numTiles) },
            },
            partSize: 8 * 1024 * 1024, queueSize: 2,
          });
          await up.done();
          break;
        } catch (e) {
          if (upTry === 5) throw e;
          await new Promise(r => setTimeout(r, 4000 * upTry));
        }
      }
    }

    // Optional visual sample montage (Sheet 0: Input + all rendered styles)
    if (A.saveSampleDir && sheets[0] && sampleStyleSheets.length) {
      fs.mkdirSync(path.resolve(A.saveSampleDir), { recursive: true });
      const imgs = [sheets[0].inPng, ...sampleStyleSheets.map(s => s.png)];
      const panels = await Promise.all(imgs.map(b => sharp(b).resize(512, 512).png().toBuffer()));
      const cols = Math.min(3, panels.length), rows = Math.ceil(panels.length / cols);
      await sharp({ create: { width: cols * 520 - 8, height: rows * 520 - 8, channels: 3, background: { r: 22, g: 22, b: 26 } } })
        .composite(panels.map((input, idx) => ({ input, left: (idx % cols) * 520, top: Math.floor(idx / cols) * 520 })))
        .png().toFile(path.join(path.resolve(A.saveSampleDir), `${slug}-landmarks.png`));
    }

    console.log(`[landmark] DONE ${slug}: ${landmarks.length} landmarks (${sheets.length} sheets) x ${needed.length} styles | calls=${totalCalls} retries=${totalRetries} | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { status: "done", calls: totalCalls, landmarks: landmarks.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const A = parseArgs(process.argv.slice(2));
  const aiToken = g("CLOUDFLARE_API_TOKEN", "workers_ai", "CF_AI_TOKEN", "WORKERS_AI_TOKEN");
  const aiAccount = g("CF_AI_ACCOUNT_ID", "WORKERS_AI_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID") || DEFAULT_AI_ACCOUNT;
  if (!aiToken) throw new Error("Missing CLOUDFLARE_API_TOKEN / workers_ai");

  const styleMap = new Map();
  for (const s of STYLE_DEFS) styleMap.set(s.id, { ...s, refBuf: resolveRefBuf(A.refDir, s.refs) });

  const s3 = makeS3();
  const pmBld = new PMTiles(new HttpsRangeSource(OVERTURE_BLD_URL));
  const aiCtrl = createCfAiConcurrencyController({ mode: "auto", initialConcurrency: Math.min(6, A.maxConcurrency), minConcurrency: 2, maxConcurrency: A.maxConcurrency });

  let done = 0, skipped = 0, totalCalls = 0;
  for (const slug of A.slugs) {
    const r = await buildCityLandmarks(s3, pmBld, aiAccount, aiToken, aiCtrl, slug, A, styleMap);
    if (r.status === "done") { done++; totalCalls += r.calls; }
    else skipped++;
  }
  const st = aiCtrl.stats();
  console.log(`[landmark] SUMMARY: done=${done} skipped=${skipped} calls=${totalCalls} est_cost=$${(totalCalls * 0.0014).toFixed(2)} | aimd peak=${st.peakLimit} rateLimits=${st.totalRateLimits}`);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });
