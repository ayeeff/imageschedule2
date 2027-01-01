#!/usr/bin/env node
// scripts/build-3d-landmarks-pmtiles.mjs
// Builds `data/<slug>-2d/<slug>-landmarks.pmtiles` for True 360° 3D WebGL / Three.js rendering:
//   - Reads `data/<slug>-2d/landmarks.json` from R2 `globe` (all non-park hero building landmarks)
//   - Generates bespoke 4-sided seamless architectural facade elevation textures (512x512 WebP)
//     AND bespoke top-down roof textures (512x512 WebP) in all 5 styles:
//       z=0 isometric | z=1 sinosphere | z=2 rainforest | z=3 magical | z=4 cyberpunk
//     stored at tile (z=styleIdx, x=landmarkIdx, y=0 facade / y=1 roof) with full landmark JSON metadata.
//   - Packs 4 landmarks per 1024x1024 2x2 FLUX.2 Klein 4B sheet (strictly separated facade-only and roof-only sheets
//     so perspective never bleeds) with AIMD max-pace auto-concurrency.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { S3Client, GetObjectCommand, HeadObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PmtilesSpoolWriter } from "./lib/pmtiles_v3_spool_writer.mjs";
import { createCfAiConcurrencyController, parseRetryAfterMs } from "./lib/cf_ai_concurrency.mjs";

sharp.concurrency(2);

const BUCKET = process.env.R2_BUCKET || "globe";
const DEFAULT_AI_ACCOUNT = "7890a61c85556347873cab7406eecbf7";
const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const SCHEMA = "3d-landmarks-v2-fullbleed";

const STYLES = [
  { z: 8,  id: "isometric",  facade: "classic architectural isometric illustration, crisp limestone, brick, and steel-glass facade", roof: "classic architectural urban slate/gravel roof with skylights and clean details" },
  { z: 9,  id: "sinosphere", facade: "ornate East Asian Sinosphere architecture, crimson lacquer pillars, warm stone, jade-glass, golden lattice trim", roof: "traditional Chinese dark glazed charcoal-teal ribbed ceramic roof tiles with gold ridge accents" },
  { z: 10, id: "rainforest", facade: "solarpunk eco-architecture in warm sandstone and cedar timber draped in cascading tropical vines and balcony planters", roof: "lush botanical rooftop garden with dense green tropical leaves, moss, and timber planters" },
  { z: 11, id: "magical",    facade: "warm hand-painted Studio Ghibli European storybook architecture, cream stucco, arched windows, mint shutters, flower boxes", roof: "warm hand-painted Studio Ghibli burnt-orange terracotta clay roof tiles" },
  { z: 12, id: "cyberpunk",  facade: "dark futuristic cyberpunk megastructure, brushed dark titanium and tinted glass with glowing cyan, magenta, and amber neon trim at night", roof: "dark futuristic cyberpunk steel roof deck with glowing cyan and magenta neon perimeter conduits at night" },
];

const NATURE_CATS = new Set(["park", "garden", "beach", "lake", "river", "nature", "forest"]);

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
  const a = { slugs: [], maxConcurrency: 12, quality: 82, effort: 2, seed: 4001, model: DEFAULT_MODEL, force: false, saveSampleDir: "" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === "--slug" || k === "--slugs") { a.slugs.push(...String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)); i++; }
    else if (k === "--max-concurrency") { a.maxConcurrency = Math.max(1, Math.min(32, Number(v) || 12)); i++; }
    else if (k === "--save-sample-dir") { a.saveSampleDir = String(v); i++; }
    else if (k === "--force") a.force = true;
  }
  if (!a.slugs.length) throw new Error("Usage: node scripts/build-3d-landmarks-pmtiles.mjs --slugs <c1,c2> [--max-concurrency 12]");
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

async function callFluxText(aiAccount, aiToken, model, prompt, seed, aiCtrl) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${aiAccount}/ai/run/${model}`;
  for (let httpTry = 1; httpTry <= 6; httpTry++) {
    const slot = await aiCtrl.acquire();
    const t0 = Date.now();
    const form = new FormData();
    form.append("prompt", prompt);
    form.append("width", "1024");
    form.append("height", "1024");
    form.append("steps", "4");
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

function buildFacadeSheetPrompt(st, group) {
  const labels = ["Top-left", "Top-right", "Bottom-left", "Bottom-right"];
  const desc = group.map((lm, i) => `${labels[i]} quadrant: close-up full-bleed wall cladding texture inspired by ${lm.name} (${lm.kind || lm.cat || "landmark"})`).join("; ");
  return (
    `2x2 seamless tileable architectural WALL TEXTURE atlas in ${st.facade} style. ` +
    `${desc}. CRITICAL: Every 512x512 quadrant MUST be a 100% FULL-BLEED close-up crop of repeating vertical building wall masonry, windows, arches, and trim filling EVERY PIXEL from top edge to bottom edge and left edge to right edge. ` +
    `DO NOT show any roofline, spires, domes, building silhouette, sky, clouds, white background, or ground anywhere — strictly flat 90-degree head-on wall surface only.`
  );
}

function buildRoofSheetPrompt(st, group) {
  const labels = ["Top-left", "Top-right", "Bottom-left", "Bottom-right"];
  const desc = group.map((lm, i) => `${labels[i]} quadrant: full-bleed flat overhead roof surface material for ${lm.name}`).join("; ");
  return (
    `2x2 seamless tileable architectural ROOF MATERIAL atlas in ${st.roof} style. ` +
    `${desc}. CRITICAL: Every 512x512 quadrant MUST be a 100% FULL-BLEED strictly 90-degree top-down flat surface pattern (tiles, skylights, metal plating, or rooftop foliage) filling EVERY PIXEL from edge to edge. ` +
    `DO NOT show building walls, angled domes, sky, trees around the building, or white corners — strictly flat overhead roof texture only.`
  );
}

async function buildCity3dLandmarks(s3, aiAccount, aiToken, aiCtrl, slug, A) {
  const destKey = `data/${slug}-2d/${slug}-landmarks.pmtiles`;
  const existing = await headOrNull(s3, destKey);
  if (!A.force && existing?.Metadata?.["landmarks-3d-schema"] === SCHEMA && Number(existing?.Metadata?.["landmark-count"] || 0) > 0) {
    console.log(`[3d-lm] ${slug}: skip (already ${SCHEMA}, ${existing.Metadata["landmark-count"]} landmarks)`);
    return { status: "skipped", calls: 0 };
  }

  let feats = [];
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: `data/${slug}-2d/landmarks.json` }));
    const j = JSON.parse(await r.Body.transformToString());
    feats = Array.isArray(j) ? j : (j.features || j.landmarks || []);
  } catch {
    console.log(`[3d-lm] ${slug}: skip (no landmarks.json)`);
    return { status: "no_json", calls: 0 };
  }

  const landmarks = [];
  for (const ft of feats) {
    const coords = ft.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const cat = String(ft.properties?.cat || ft.properties?.kind || "").toLowerCase();
    if (NATURE_CATS.has(cat)) continue;
    landmarks.push({
      idx: landmarks.length,
      name: String(ft.properties?.name || `Landmark ${landmarks.length + 1}`),
      kind: String(ft.properties?.kind || ""),
      cat: String(ft.properties?.cat || ""),
      lon: Number(coords[0]),
      lat: Number(coords[1]),
    });
  }
  if (!landmarks.length) { console.log(`[3d-lm] ${slug}: skip (0 non-park landmarks)`); return { status: "empty", calls: 0 }; }

  // Group landmarks into 2x2 sheets of 4
  const groups = [];
  for (let i = 0; i < landmarks.length; i += 4) groups.push(landmarks.slice(i, i + 4));

  const jobs = [];
  for (const st of STYLES) {
    for (let gi = 0; gi < groups.length; gi++) {
      jobs.push({ st, gi, type: "facade", y: 0, group: groups[gi], buf: null });
      jobs.push({ st, gi, type: "roof",   y: 1, group: groups[gi], buf: null });
    }
  }

  const t0 = Date.now();
  let cursor = 0, calls = 0;
  await Promise.all(Array.from({ length: Math.min(A.maxConcurrency, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const prompt = job.type === "facade" ? buildFacadeSheetPrompt(job.st, job.group) : buildRoofSheetPrompt(job.st, job.group);
      const seed = A.seed + job.st.z * 997 + job.gi * 41 + job.y * 17;
      calls++;
      job.buf = await callFluxText(aiAccount, aiToken, A.model, prompt, seed, aiCtrl);
    }
  }));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `3dlm-${slug}-`));
  const outPath = path.join(tmpDir, `${slug}-landmarks.pmtiles`);
  try {
    const spool = new PmtilesSpoolWriter(path.join(tmpDir, "3dlm.spool"));
    for (const job of jobs) {
      const sheetPng = await sharp(job.buf).resize(1024, 1024, { fit: "fill" }).png().toBuffer();
      if (A.saveSampleDir && job.gi === 0 && job.type === "facade" && job.st.z === 8) {
        fs.mkdirSync(path.resolve(A.saveSampleDir), { recursive: true });
        fs.writeFileSync(path.join(path.resolve(A.saveSampleDir), `${slug}-3dlm-iso-facades.png`), sheetPng);
      }
      for (let q = 0; q < job.group.length; q++) {
        const lm = job.group[q];
        const dx = q % 2, dy = Math.floor(q / 2);
        const webp = await sharp(sheetPng)
          .extract({ left: dx * 512, top: dy * 512, width: 512, height: 512 })
          .webp({ quality: A.quality, effort: A.effort }).toBuffer();
        // Store at (z=styleIdx, x=landmarkIdx, y=0 facade / y=1 roof)
        spool.add(job.st.z, lm.idx, job.y, webp);
      }
    }

    const lons = landmarks.map(l => l.lon), lats = landmarks.map(l => l.lat);
    const bounds = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];

    const res = spool.finalize(outPath, {
      tileType: 4, minZoom: 8, maxZoom: 12, bounds, center, centerZoom: 8,
      metadata: {
        name: `${slug}-landmarks`, format: "webp", type: "3d-textures",
        schema: SCHEMA, styles: STYLES.map(s => s.id),
        tile_layout: "z=8+styleIndex(8..12), x=landmarkIndex, y=0(facade)|1(roof)",
        landmarks,
      },
    });

    if (existing) {
      const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${destKey}`, Key: `backups/pmtiles/${ymd}/${slug}-landmarks.pmtiles` })).catch(() => {});
    }
    for (let upTry = 1; upTry <= 5; upTry++) {
      try {
        const up = new Upload({
          client: s3,
          params: {
            Bucket: BUCKET, Key: destKey, Body: fs.createReadStream(outPath),
            ContentType: "application/vnd.pmtiles", CacheControl: "public, max-age=86400",
            Metadata: { "landmarks-3d-schema": SCHEMA, "landmark-count": String(landmarks.length), "texture-tiles": String(res.numTiles) },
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

    const mb = (fs.statSync(outPath).size / 1e6).toFixed(2);
    console.log(`[3d-lm] DONE ${slug}: ${landmarks.length} hero landmarks (${groups.length} sheets x 2 x 5 styles = ${calls} calls) | ${mb} MB | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { status: "done", calls, landmarks: landmarks.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const A = parseArgs(process.argv.slice(2));
  const aiToken = g("CLOUDFLARE_API_TOKEN", "workers_ai", "CF_AI_TOKEN", "WORKERS_AI_TOKEN");
  const aiAccount = g("CF_AI_ACCOUNT_ID", "WORKERS_AI_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID") || DEFAULT_AI_ACCOUNT;
  if (!aiToken) throw new Error("Missing CLOUDFLARE_API_TOKEN / workers_ai");

  const s3 = makeS3();
  const aiCtrl = createCfAiConcurrencyController({ mode: "auto", initialConcurrency: Math.min(8, A.maxConcurrency), minConcurrency: 2, maxConcurrency: A.maxConcurrency });

  let done = 0, skipped = 0, totalCalls = 0;
  for (const slug of A.slugs) {
    const r = await buildCity3dLandmarks(s3, aiAccount, aiToken, aiCtrl, slug, A);
    if (r.status === "done") { done++; totalCalls += r.calls; }
    else skipped++;
  }
  const st = aiCtrl.stats();
  console.log(`[3d-lm] SUMMARY: done=${done} skipped=${skipped} calls=${totalCalls} est_cost=$${(totalCalls * 0.0014).toFixed(2)} | aimd peak=${st.peakLimit} rateLimits=${st.totalRateLimits}`);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });
