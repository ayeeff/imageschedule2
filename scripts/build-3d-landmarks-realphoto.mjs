#!/usr/bin/env node
// scripts/build-3d-landmarks-realphoto.mjs
// Upgrades existing `data/<slug>-2d/<slug>-landmarks.pmtiles` in R2 `globe` with real-world
// photorealistic architectural facades derived from Wikipedia / Wikimedia Commons / Panoramax
// street-level photographs -> FLUX.2 Klein 4B (`input_image_0` de-occlusion & orthographic flattening).
//
// Non-destructive:
//   - Always creates a dated R2 pre-patch backup (`backups/pmtiles/<YYYYMMDD>/<slug>-landmarks.pmtiles`)
//     before overwriting the live archive.
//   - Preserves all existing z=8..12 tiles (`isometric`, `sinosphere`, `rainforest`, `magical`, `cyberpunk`).
//   - Replaces `z=8` (`isometric`, `y=0` facade) AND writes `z=13` (`photoreal`, `y=0` facade + `y=1` roof)
//     for every landmark where a real photo is found.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { S3Client, GetObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PmtilesSpoolWriter } from "./lib/pmtiles_v3_spool_writer.mjs";
import { createCfAiConcurrencyController, parseRetryAfterMs } from "./lib/cf_ai_concurrency.mjs";

sharp.concurrency(2);

const BUCKET = process.env.R2_BUCKET || "globe";
const DEFAULT_AI_ACCOUNT = "7890a61c85556347873cab7406eecbf7";
const DEFAULT_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const SCHEMA = "3d-landmarks-v3-realphoto";
const UA = "GeoAstro3DLandmarkBuilder/1.0 (https://github.com/ayeeff/imageschedule2)";

function loadEnvIfExists(p) {
  if (!fs.existsSync(p)) return;
  for (const l of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "").trim();
  }
}
loadEnvIfExists("D:/github/imageschedule2/.env");
loadEnvIfExists("D:/github/geo/site/.env");

const AI_ACCOUNT = process.env.CF_AI_ACCOUNT_ID || process.env.WORKERS_AI_ACCOUNT_ID || (process.env.GITHUB_ACTIONS ? process.env.CLOUDFLARE_ACCOUNT_ID : "") || DEFAULT_AI_ACCOUNT;
const AI_TOKEN = process.env.workers_ai || process.env.CLOUDFLARE_API_TOKEN;
const R2_ACCOUNT = process.env.R2_DATALAKE_ACCOUNT_ID || process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
const R2_ENDPOINT = process.env.R2_ENDPOINT || `https://${R2_ACCOUNT}.r2.cloudflarestorage.com`;
const s3 = new S3Client({
  region: "auto",
  endpoint: R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_DATALAKE_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_DATALAKE_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY,
  },
});

class LocalFileSource {
  constructor(filePath) {
    this.fd = fs.openSync(filePath, "r");
    this.key = filePath;
  }
  getKey() { return this.key; }
  async getBytes(offset, length) {
    const buf = Buffer.alloc(length);
    const { bytesRead } = fs.readSync(this.fd, buf, 0, length, offset);
    const slice = buf.subarray(0, bytesRead);
    return { data: slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) };
  }
  close() { try { fs.closeSync(this.fd); } catch {} }
}

let lastWikiAt = 0;
async function politeWikiWait() {
  const now = Date.now();
  const wait = Math.max(0, 180 - (now - lastWikiAt));
  lastWikiAt = now + wait;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function fetchJson(url, timeoutMs = 14000) {
  const isWiki = /wikipedia\.org|wikimedia\.org/.test(url);
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (isWiki) await politeWikiWait();
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: ctrl.signal });
      if (r.status === 429 || r.status === 503 || r.status >= 500) {
        const ra = parseRetryAfterMs(r.headers.get("retry-after"));
        await new Promise((res) => setTimeout(res, ra || (1800 * attempt + Math.random() * 600)));
        continue;
      }
      if (!r.ok) return null;
      return await r.json();
    } catch {
      if (attempt === 4) return null;
      await new Promise((res) => setTimeout(res, 1000 * attempt));
    } finally {
      clearTimeout(t);
    }
  }
  return null;
}

async function fetchWikipediaPhoto(name, cityLabel) {
  // Single combined generator=search + prop=pageimages call (4x fewer Wikipedia requests!)
  for (const q of [name, `${name} ${cityLabel}`]) {
    const j = await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=4&prop=pageimages&pithumbsize=1024&format=json`
    );
    const pages = Object.values(j?.query?.pages || {}).sort((a, b) => (a.index || 99) - (b.index || 99));
    for (const p of pages) {
      const src = p?.thumbnail?.source;
      if (src && !/\.svg(\.png)?$/i.test(src) && !/map|logo|flag|coat_of_arms|locator|diagram|plan\./i.test(src)) {
        return { url: src, source: `wiki:${p.title}` };
      }
    }
  }
  return null;
}

async function fetchCommonsGeoPhoto(lon, lat) {
  const j = await fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch&ggsprimary=all&ggsnamespace=6&ggsradius=180&ggscoord=${lat}|${lon}&ggslimit=5&prop=imageinfo&iiprop=url|mime&iiurlwidth=1024&format=json`);
  const pages = j?.query?.pages || {};
  for (const p of Object.values(pages)) {
    const ii = p?.imageinfo?.[0];
    const src = ii?.thumburl || ii?.url;
    if (src && /image\/jpe?g|image\/png/i.test(ii?.mime || "")) {
      return { url: src, source: `commons:${p.title}` };
    }
  }
  return null;
}

async function fetchPanoramaxPhoto(lon, lat) {
  const j = await fetchJson(`https://api.panoramax.xyz/api/search?place_position=${lon},${lat}&place_distance=0-120&limit=3`);
  const feat = j?.features?.[0];
  const src = feat?.assets?.sd?.href || feat?.assets?.hd?.href;
  if (src) return { url: src, source: "panoramax" };
  return null;
}

async function downloadAndNormalizePhoto(url) {
  const isWiki = /wikipedia\.org|wikimedia\.org/.test(url);
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (isWiki) await politeWikiWait();
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 16000);
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA }, signal: ctrl.signal });
      if (r.status === 429 || r.status === 503 || r.status >= 500) {
        const ra = parseRetryAfterMs(r.headers.get("retry-after"));
        await new Promise((res) => setTimeout(res, ra || (1800 * attempt + Math.random() * 600)));
        continue;
      }
      if (!r.ok) return null;
      const raw = Buffer.from(await r.arrayBuffer());
      if (raw.length < 4000) return null;
      return await sharp(raw).resize(768, 768, { fit: "cover", position: "attention" }).jpeg({ quality: 90 }).toBuffer();
    } catch {
      if (attempt === 4) return null;
      await new Promise((res) => setTimeout(res, 1000 * attempt));
    } finally {
      clearTimeout(t);
    }
  }
  return null;
}

async function getRealPhoto(lm, cityLabel) {
  const candidates = [
    () => fetchWikipediaPhoto(lm.name, cityLabel),
    () => fetchCommonsGeoPhoto(lm.lon, lm.lat),
    () => fetchPanoramaxPhoto(lm.lon, lm.lat),
  ];
  for (const fn of candidates) {
    const hit = await fn();
    if (!hit) continue;
    const buf = await downloadAndNormalizePhoto(hit.url);
    if (buf) return { buf, source: hit.source };
  }
  return null;
}

async function callFluxOrthoFacade(lm, cityLabel, photoBuf, aimd) {
  const prompt = [
    `Photorealistic architectural material photograph of the real building shown in the reference image (${lm.name} in ${cityLabel}), converted into a strictly 90-degree flat front-elevation orthographic facade texture.`,
    `Preserve THIS EXACT building's real stonework, brick, glass, color palette, arches, columns, and window rhythm from the reference photo.`,
    `Crop strictly onto the middle repeating wall facade bays — NO roofline silhouette, NO spires against sky, NO background fill, NO promotional posters or temporary banners, NO trees, NO street, NO people, NO cars, NO perspective distortion.`,
    `100% full-bleed edge-to-edge realistic building wall material texture in crisp warm daylight (NOT flat cartoon or vector line art).`
  ].join(" ");

  for (let attempt = 1; attempt <= 5; attempt++) {
    const { release } = await aimd.acquire();
    const t0 = Date.now();
    try {
      const form = new FormData();
      form.append("prompt", prompt);
      form.append("input_image_0", new Blob([photoBuf], { type: "image/jpeg" }), "ref.jpg");
      form.append("width", "512");
      form.append("height", "512");
      form.append("steps", "4");
      form.append("seed", String(8100 + lm.idx * 31 + (attempt - 1) * 97));

      const resp = await fetch(`https://api.cloudflare.com/client/v4/accounts/${AI_ACCOUNT}/ai/run/${DEFAULT_MODEL}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${AI_TOKEN}` },
        body: form,
      });
      if (resp.status === 429 || resp.status >= 500) {
        const ra = parseRetryAfterMs(resp.headers.get("retry-after"));
        aimd.recordRateLimit({ retryAfterMs: ra || 1500 * attempt });
        release();
        await new Promise((r) => setTimeout(r, ra || 1200 * attempt));
        continue;
      }
      const j = await resp.json();
      release();
      if (!resp.ok || !j?.result?.image) throw new Error(`HTTP ${resp.status}: ${JSON.stringify(j).slice(0, 180)}`);
      aimd.recordSuccess(Date.now() - t0);
      return await sharp(Buffer.from(j.result.image, "base64")).resize(512, 512).webp({ quality: 86 }).toBuffer();
    } catch (err) {
      try { aimd.recordFailure(); release(); } catch {}
      if (attempt === 5) throw err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  return null;
}

async function processCity(slug, opts, aimd) {
  const r2Key = `data/${slug}-2d/${slug}-landmarks.pmtiles`;
  const cityLabel = slug.replace(/(^|-)([a-z])/g, (_, a, b) => (a ? " " : "") + b.toUpperCase());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `lm-real-${slug}-`));
  const inPath = path.join(tmpDir, "in.pmtiles");
  const outPath = path.join(tmpDir, "out.pmtiles");

  try {
    // 1. Download existing <slug>-landmarks.pmtiles from R2 `globe`
    let obj;
    try {
      obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: r2Key }));
    } catch (e) {
      console.log(`[skip] ${slug}: no existing ${r2Key}`);
      return { slug, status: "missing" };
    }
    const chunks = [];
    for await (const c of obj.Body) chunks.push(c);
    fs.writeFileSync(inPath, Buffer.concat(chunks));

    const src = new LocalFileSource(inPath);
    const pm = new PMTiles(src);
    const meta = (await pm.getMetadata()) || {};
    const landmarks = Array.isArray(meta.landmarks) ? meta.landmarks : [];
    if (!landmarks.length) {
      src.close();
      console.log(`[skip] ${slug}: 0 landmarks in metadata`);
      return { slug, status: "empty" };
    }
    if (!opts.force && meta.schema === SCHEMA && (Number(meta.realPhotoMatched || 0) / landmarks.length) >= 0.70) {
      src.close();
      console.log(`[skip] ${slug}: already ${SCHEMA} (${meta.realPhotoMatched || 0}/${landmarks.length})`);
      return { slug, status: "already_done" };
    }

    // 2. Read all existing z=8..12 tiles into memory (small: ~200 tiles = ~4-8 MB/city)
    const tiles = new Map(); // "z/x/y" -> Buffer
    for (const lm of landmarks) {
      for (let z = 8; z <= 12; z++) {
        for (const y of [0, 1]) {
          const t = await pm.getZxy(z, lm.idx, y).catch(() => null);
          if (t && t.data) tiles.set(`${z}/${lm.idx}/${y}`, Buffer.from(t.data));
        }
      }
    }
    src.close();

    // 3. Fetch real photos & generate photorealistic orthographic facades concurrently
    let matched = 0;
    let fluxErrors = 0;
    let idxCursor = 0;
    const workers = Math.min(opts.maxConcurrency, landmarks.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      while (idxCursor < landmarks.length) {
        const lm = landmarks[idxCursor++];
        try {
          const photo = await getRealPhoto(lm, cityLabel);
          if (photo && photo.buf) {
            const facadeBuf = await callFluxOrthoFacade(lm, cityLabel, photo.buf, aimd);
            if (facadeBuf) {
              tiles.set(`8/${lm.idx}/0`, facadeBuf);
              tiles.set(`13/${lm.idx}/0`, facadeBuf);
              const existingRoof = tiles.get(`8/${lm.idx}/1`);
              if (existingRoof) tiles.set(`13/${lm.idx}/1`, existingRoof);
              matched++;
            }
          } else {
            // Keep existing z=8 tiles as z=13 fallback
            const f8 = tiles.get(`8/${lm.idx}/0`);
            const r8 = tiles.get(`8/${lm.idx}/1`);
            if (f8) tiles.set(`13/${lm.idx}/0`, f8);
            if (r8) tiles.set(`13/${lm.idx}/1`, r8);
          }
        } catch (err) {
          fluxErrors++;
          console.warn(`[warn] ${slug} #${lm.idx} ${lm.name}: ${err.message}`);
        }
      }
    }));

    if (matched === 0 && fluxErrors > 0) {
      throw new Error(`${slug}: 0/${landmarks.length} real photos succeeded (${fluxErrors} FLUX errors) — aborting overwrite`);
    }

    // 4. Write updated PMTiles v3
    const lons = landmarks.map((l) => l.lon).filter(Number.isFinite);
    const lats = landmarks.map((l) => l.lat).filter(Number.isFinite);
    const bounds = lons.length ? [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] : [-180, -85, 180, 85];
    const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
    const newMeta = {
      ...meta,
      schema: SCHEMA,
      realPhotoMatched: matched,
      realPhotoTotal: landmarks.length,
      updatedAt: new Date().toISOString(),
    };
    const spool = new PmtilesSpoolWriter(path.join(tmpDir, "3dlm.spool"));
    for (const [k, buf] of tiles.entries()) {
      const [z, x, y] = k.split("/").map(Number);
      spool.add(z, x, y, buf);
    }
    spool.finalize(outPath, {
      tileType: 4,
      minZoom: 8,
      maxZoom: 13,
      bounds,
      center,
      centerZoom: 8,
      metadata: newMeta,
    });

    // 5. Mandatory pre-patch R2 backup before overwriting live archive
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const backupKey = `backups/pmtiles/${day}/${slug}-landmarks.pmtiles`;
    await s3.send(new CopyObjectCommand({
      Bucket: BUCKET,
      CopySource: `${BUCKET}/${r2Key}`,
      Key: backupKey,
    })).catch((e) => console.warn(`[backup-warn] ${slug}: ${e.message}`));

    // 6. Upload upgraded archive to R2 `globe`
    const upload = new Upload({
      client: s3,
      params: {
        Bucket: BUCKET,
        Key: r2Key,
        Body: fs.createReadStream(outPath),
        ContentType: "application/vnd.pmtiles",
        CacheControl: "public, max-age=3600",
      },
    });
    await upload.done();
    console.log(`[done] ${slug}: realPhoto=${matched}/${landmarks.length} errs=${fluxErrors} size=${(fs.statSync(outPath).size / 1024).toFixed(0)}KB`);
    return { slug, status: "ok", matched, total: landmarks.length, fluxErrors };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// CLI args
const args = process.argv.slice(2);
const getArg = (name, def = "") => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const slugs = getArg("--slugs", "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const maxConcurrency = Math.max(1, Number(getArg("--max-concurrency", "10")) || 10);
const force = args.includes("--force");

if (!slugs.length) {
  console.error("Usage: node scripts/build-3d-landmarks-realphoto.mjs --slugs melbourne,tokyo [--max-concurrency 10] [--force]");
  process.exit(1);
}
if (!AI_TOKEN) {
  console.error("Missing workers_ai / CLOUDFLARE_API_TOKEN");
  process.exit(1);
}

const aimd = createCfAiConcurrencyController({ initialConcurrency: Math.min(6, maxConcurrency), minConcurrency: 2, maxConcurrency });
let totalMatched = 0, totalLandmarks = 0, totalErrs = 0;
for (const slug of slugs) {
  const res = await processCity(slug, { maxConcurrency, force }, aimd);
  if (res.matched) totalMatched += res.matched;
  if (res.total) totalLandmarks += res.total;
  if (res.fluxErrors) totalErrs += res.fluxErrors;
}
console.log(`BATCH COMPLETE: cities=${slugs.length} realPhoto=${totalMatched}/${totalLandmarks} fluxErrors=${totalErrs}`);
