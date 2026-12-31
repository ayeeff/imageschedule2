#!/usr/bin/env node
// scripts/splice-landmarks-pmtiles.mjs
// Splices transparent AI-rendered landmark overlays (`data/<slug>-2d/<slug>-<overlay>-landmark.pmtiles`)
// into the matching style PMTiles (`data/<slug>-2d/<slug>-<target>.pmtiles`) in R2 `globe`:
//   (pass `--target-suffix -flux` to splice the FLUX-hybrid `<slug>-<style>-flux.pmtiles` archives instead)
//   isometric -> isometric | sinosphere -> sinosphere | rainforest -> rainforest
//   studioghibli -> magical | cyberpunk -> cyberpunk
// - Only z15 tiles present in the overlay are re-encoded; all other tiles copy through byte-for-byte.
// - Knocks out each landmark's old 3D silhouette using `*-flux-ground.pmtiles` so open-air stadiums stay
//   open-air and zero ghost remnants of the old building remain, then composites transparent RGBA over.
// - Enforces pre-patch R2 backup, idempotent ETag/schema skip, tile-size auto-detection, and self-verify.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { S3Client, GetObjectCommand, HeadObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { PmtilesSpoolWriter } from "./lib/pmtiles_v3_spool_writer.mjs";
import { FdSource, indexPmtiles } from "./lib/whitebox_diff.mjs";
import { OVERTURE_BLD_URL, HttpsRangeSource, R2RangeSource, extractCityLandmarks } from "./lib/landmark_extract.mjs";

sharp.concurrency(2);

const BUCKET = process.env.R2_BUCKET || "globe";
const SPLICE_SCHEMA = "landmark-splice-v1";

// Overlay style -> target style PMTiles mapping (Studio Ghibli -> magical)
const STYLE_MAP = {
  isometric: "isometric",
  sinosphere: "sinosphere",
  rainforest: "rainforest",
  studioghibli: "magical",
  cyberpunk: "cyberpunk",
};

function loadEnvIfExists(p) {
  if (!fs.existsSync(p)) return;
  for (const l of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, "").trim();
  }
}
loadEnvIfExists("D:/github/geo/site/.env");

function parseArgs(argv) {
  const a = {
    slugs: [], styles: Object.keys(STYLE_MAP), quality: 74, effort: 2,
    knockout: true, force: false, dryRun: false, saveSampleDir: "", targetSuffix: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === "--slug" || k === "--slugs") { a.slugs.push(...String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)); i++; }
    else if (k === "--styles") {
      a.styles = String(v).split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
        .map(s => (s === "magical" ? "studioghibli" : s));
      i++;
    }
    else if (k === "--quality") { a.quality = Math.max(40, Math.min(95, Number(v) || 74)); i++; }
    else if (k === "--effort") { a.effort = Math.max(0, Math.min(6, Number(v) || 2)); i++; }
    else if (k === "--save-sample-dir") { a.saveSampleDir = String(v); i++; }
    else if (k === "--target-suffix") {
      const s = String(v || "").trim().toLowerCase();
      if (s && !/^-[a-z0-9-]+$/.test(s)) throw new Error(`Invalid --target-suffix: ${v}`);
      a.targetSuffix = s; i++;
    }
    else if (k === "--no-knockout") a.knockout = false;
    else if (k === "--force") a.force = true;
    else if (k === "--dry-run") a.dryRun = true;
  }
  if (!a.slugs.length) throw new Error("Usage: node scripts/splice-landmarks-pmtiles.mjs --slugs <c1,c2> [--styles isometric,...] [--force]");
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

async function downloadWithRetry(s3, key, destPath) {
  for (let att = 1; att <= 5; att++) {
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      await pipeline(r.Body, fs.createWriteStream(destPath));
      return;
    } catch (e) {
      if (att === 5) throw e;
      await new Promise(res => setTimeout(res, 3500 * att));
    }
  }
}

function readRawTile(fd, rec) {
  const buf = Buffer.allocUnsafe(rec.length);
  const n = fs.readSync(fd, buf, 0, rec.length, rec.offset);
  return n === rec.length ? buf : buf.subarray(0, n);
}

// Build a 512x512 knockout mask (Uint8Array, 1=old building silhouette dilated 2px) per affected z15 tile
function buildTileKnockoutMasks(landmarks) {
  const byTile = new Map();
  for (const lm of landmarks) {
    if (!lm.maskRaw) continue;
    const tx0 = Math.floor(lm.cropX / 512), tx1 = Math.floor((lm.cropX + lm.cropW - 1) / 512);
    const ty0 = Math.floor(lm.cropY / 512), ty1 = Math.floor((lm.cropY + lm.cropH - 1) / 512);
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const k = `${tx}/${ty}`;
      let mask = byTile.get(k);
      if (!mask) { mask = new Uint8Array(512 * 512); byTile.set(k, mask); }
      const tileLeft = tx * 512, tileTop = ty * 512;
      const ix0 = Math.max(lm.cropX, tileLeft), iy0 = Math.max(lm.cropY, tileTop);
      const ix1 = Math.min(lm.cropX + lm.cropW, tileLeft + 512), iy1 = Math.min(lm.cropY + lm.cropH, tileTop + 512);
      for (let gy = iy0; gy < iy1; gy++) {
        const ly = gy - lm.cropY, tyPx = gy - tileTop;
        for (let gx = ix0; gx < ix1; gx++) {
          if (lm.maskRaw[ly * lm.cropW + (gx - lm.cropX)] >= 128) {
            // 2px dilation around silhouette
            const cx = gx - tileLeft;
            for (let dy = -2; dy <= 2; dy++) {
              const ny = tyPx + dy;
              if (ny < 0 || ny >= 512) continue;
              for (let dx = -2; dx <= 2; dx++) {
                const nx = cx + dx;
                if (nx >= 0 && nx < 512) mask[ny * 512 + nx] = 1;
              }
            }
          }
        }
      }
    }
  }
  return byTile;
}

async function spliceCityStyle(s3, slug, overlayStyle, targetStyle, knockoutByTile, pmFluxGround, A) {
  const overlayKey = `data/${slug}-2d/${slug}-${overlayStyle}-landmark.pmtiles`;
  const targetKey = `data/${slug}-2d/${slug}-${targetStyle}${A.targetSuffix}.pmtiles`;

  const [ovHead, tgtHead] = await Promise.all([headOrNull(s3, overlayKey), headOrNull(s3, targetKey)]);
  if (!ovHead) { console.log(`[splice] ${slug}/${targetStyle}: skip (no ${overlayKey})`); return { status: "no_overlay" }; }
  if (!tgtHead) { console.log(`[splice] ${slug}/${targetStyle}: skip (no ${targetKey})`); return { status: "no_target" }; }

  const ovEtag = String(ovHead.ETag || "").replace(/"/g, "");
  const tgtMeta = tgtHead.Metadata || {};
  if (!A.force && tgtMeta["landmark-splice-schema"] === SPLICE_SCHEMA && tgtMeta["landmark-overlay-etag"] === ovEtag) {
    console.log(`[splice] ${slug}/${targetStyle}${A.targetSuffix}: skip (already ${SPLICE_SCHEMA} etag=${ovEtag.slice(0, 10)})`);
    return { status: "skipped" };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `splice-${slug}-${targetStyle}-`));
  const ovPath = path.join(tmpDir, "overlay.pmtiles");
  const tgtPath = path.join(tmpDir, "target.pmtiles");
  const outPath = path.join(tmpDir, `${slug}-${targetStyle}${A.targetSuffix}.pmtiles`);
  const t0 = Date.now();
  try {
    await Promise.all([downloadWithRetry(s3, overlayKey, ovPath), downloadWithRetry(s3, targetKey, tgtPath)]);
    const [ovIdx, tgtIdx] = await Promise.all([indexPmtiles(ovPath), indexPmtiles(tgtPath)]);
    if (!ovIdx.z15Map.size) { console.log(`[splice] ${slug}/${targetStyle}: skip (0 overlay tiles)`); return { status: "empty_overlay" }; }

    const tgtSrc = new FdSource(tgtPath);
    const pmTgt = new PMTiles(tgtSrc);
    const origHeaderMeta = (await pmTgt.getMetadata().catch(() => ({}))) || {};
    const ovFd = fs.openSync(ovPath, "r");

    // Detect real target tile size (384 or 512) from first z15 tile
    const firstTgtRec = tgtIdx.z15Map.values().next().value;
    const firstMeta = await sharp(readRawTile(tgtSrc.fd, firstTgtRec)).metadata();
    const tileSize = firstMeta.width || 384;

    const spool = new PmtilesSpoolWriter(path.join(tmpDir, "spliced.spool"));
    const fgCache = new Map();
    const getFluxGroundQuad = async (tx, ty) => {
      if (!pmFluxGround) return null;
      const x14 = tx >> 1, y14 = ty >> 1, fk = `${x14}/${y14}`;
      let fgBuf = fgCache.get(fk);
      if (fgBuf === undefined) {
        const res = await pmFluxGround.getZxy(14, x14, y14).catch(() => null);
        fgBuf = res?.data ? await sharp(Buffer.from(res.data)).resize(512, 512, { fit: "fill" }).png().toBuffer() : null;
        fgCache.set(fk, fgBuf);
      }
      if (!fgBuf) return null;
      return sharp(fgBuf).extract({ left: (tx & 1) * 256, top: (ty & 1) * 256, width: 256, height: 256 }).resize(tileSize, tileSize, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer();
    };

    let splicedCount = 0, copiedCount = 0;
    const modifiedIds = [];
    const untouchedSamples = [];
    let sampleBefore = null, sampleAfter = null;

    // Preserve any non-z15 tiles byte-for-byte
    for (const rec of tgtIdx.otherTiles) {
      spool.add(rec.z, rec.x, rec.y, readRawTile(tgtSrc.fd, rec));
      copiedCount++;
    }

    // Walk all z15 target tiles
    for (const [tileId, tgtRec] of tgtIdx.z15Map) {
      const ovRec = ovIdx.z15Map.get(tileId);
      const tgtRawBytes = readRawTile(tgtSrc.fd, tgtRec);
      if (!ovRec) {
        spool.add(15, tgtRec.x, tgtRec.y, tgtRawBytes);
        copiedCount++;
        if (untouchedSamples.length < 8) untouchedSamples.push({ x: tgtRec.x, y: tgtRec.y, bytes: tgtRawBytes });
        continue;
      }

      // Decode target tile at its real tileSize
      const tgtRgb = await sharp(tgtRawBytes).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer();
      const baseRgb = Buffer.from(tgtRgb);

      // Knockout old building silhouette with matching flux-ground quadrant so open-air stadiums & edges are clean
      const kMask512 = knockoutByTile.get(`${tgtRec.x}/${tgtRec.y}`);
      if (kMask512) {
        const fgRaw = await getFluxGroundQuad(tgtRec.x, tgtRec.y);
        if (fgRaw) {
          for (let py = 0; py < tileSize; py++) {
            const sy = Math.min(511, Math.floor((py * 512) / tileSize));
            for (let px = 0; px < tileSize; px++) {
              const sx = Math.min(511, Math.floor((px * 512) / tileSize));
              if (kMask512[sy * 512 + sx]) {
                const o = (py * tileSize + px) * 3;
                baseRgb[o] = fgRaw[o]; baseRgb[o + 1] = fgRaw[o + 1]; baseRgb[o + 2] = fgRaw[o + 2];
              }
            }
          }
        }
      }

      // Resize RGBA landmark overlay to match target tileSize, punch out any large pure-white open-air stadium
      // interior holes (e.g. MCG oval in isometric/magical) so the real green turf shows through, then composite "over"
      const ovRawObj = await sharp(readRawTile(ovFd, ovRec)).ensureAlpha().resize(tileSize, tileSize, { kernel: "lanczos3", fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
      const ovData = ovRawObj.data;
      const totPx = tileSize * tileSize;
      const isPureW = new Uint8Array(totPx);
      for (let i = 0; i < totPx; i++) {
        const o = i * 4;
        if (ovData[o + 3] > 180) {
          const r = ovData[o], g2 = ovData[o + 1], b = ovData[o + 2];
          if (Math.min(r, g2, b) > 235 && (Math.max(r, g2, b) - Math.min(r, g2, b)) < 18) isPureW[i] = 1;
        }
      }
      const seenW = new Uint8Array(totPx);
      const qW = new Int32Array(totPx);
      for (let i = 0; i < totPx; i++) {
        if (!isPureW[i] || seenW[i]) continue;
        let h2 = 0, t2 = 0;
        const comp = [];
        seenW[i] = 1; qW[t2++] = i;
        while (h2 < t2) {
          const p = qW[h2++];
          comp.push(p);
          const x = p % tileSize, y = (p - x) / tileSize;
          const tryN = (np) => { if (isPureW[np] && !seenW[np]) { seenW[np] = 1; qW[t2++] = np; } };
          if (x > 0) tryN(p - 1);
          if (x < tileSize - 1) tryN(p + 1);
          if (y > 0) tryN(p - tileSize);
          if (y < tileSize - 1) tryN(p + tileSize);
        }
        if (comp.length >= 120) { for (const p of comp) ovData[p * 4 + 3] = 0; }
      }
      const ovPng = await sharp(ovData, { raw: { width: tileSize, height: tileSize, channels: 4 } }).png().toBuffer();
      const basePng = await sharp(baseRgb, { raw: { width: tileSize, height: tileSize, channels: 3 } }).png().toBuffer();
      const compWebp = await sharp(basePng)
        .composite([{ input: ovPng, blend: "over" }])
        .webp({ quality: A.quality, effort: A.effort })
        .toBuffer();

      spool.add(15, tgtRec.x, tgtRec.y, compWebp);
      splicedCount++;
      modifiedIds.push([tgtRec.x, tgtRec.y]);

      // Capture visual sample (prefer MCG 29580/20107 for Melbourne, else first spliced tile)
      const isMcg = slug === "melbourne" && tgtRec.x === 29580 && tgtRec.y === 20107;
      if (A.saveSampleDir && (isMcg || !sampleBefore)) {
        sampleBefore = await sharp(tgtRawBytes).resize(512, 512, { kernel: "lanczos3" }).png().toBuffer();
        sampleAfter = await sharp(compWebp).resize(512, 512, { kernel: "lanczos3" }).png().toBuffer();
      }
    }

    fs.closeSync(ovFd);
    tgtSrc.close();

    const srcH = tgtIdx.header;
    const mergedMeta = {
      ...origHeaderMeta,
      landmark_splice_schema: SPLICE_SCHEMA,
      landmark_overlay_etag: ovEtag,
      landmark_spliced_tiles: String(splicedCount),
    };
    const res = spool.finalize(outPath, {
      tileType: srcH.tileType ?? 4,
      minZoom: srcH.minZoom, maxZoom: srcH.maxZoom,
      bounds: [srcH.minLon, srcH.minLat, srcH.maxLon, srcH.maxLat],
      center: [srcH.centerLon, srcH.centerLat], centerZoom: srcH.centerZoom,
      metadata: mergedMeta,
    });

    // Self-verify before upload: tile count, sample modified tiles, and byte-identical untouched tiles
    const vSrc = new FdSource(outPath);
    const vPm = new PMTiles(vSrc);
    const vh = await vPm.getHeader();
    const expectedTotal = tgtIdx.z15Map.size + tgtIdx.otherTiles.length;
    if (vh.numAddressedTiles !== expectedTotal) { vSrc.close(); throw new Error(`tile count mismatch: got ${vh.numAddressedTiles} vs ${expectedTotal}`); }
    for (const [mx, my] of modifiedIds.slice(0, 8)) {
      const got = await vPm.getZxy(15, mx, my);
      if (!got?.data || got.data.byteLength < 32) { vSrc.close(); throw new Error(`modified tile verify failed 15/${mx}/${my}`); }
    }
    for (const u of untouchedSamples) {
      const got = await vPm.getZxy(15, u.x, u.y);
      if (!got?.data || !Buffer.from(got.data).equals(u.bytes)) { vSrc.close(); throw new Error(`untouched tile drifted 15/${u.x}/${u.y}`); }
    }
    vSrc.close();

    if (A.saveSampleDir && sampleBefore && sampleAfter) {
      fs.mkdirSync(path.resolve(A.saveSampleDir), { recursive: true });
      await sharp({ create: { width: 1032, height: 512, channels: 3, background: { r: 22, g: 22, b: 26 } } })
        .composite([{ input: sampleBefore, left: 0, top: 0 }, { input: sampleAfter, left: 520, top: 0 }])
        .png().toFile(path.join(path.resolve(A.saveSampleDir), `${slug}-${targetStyle}${A.targetSuffix}-splice.png`));
    }

    if (!A.dryRun) {
      // Mandatory pre-patch server-side R2 backup before overwriting target
      const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${targetKey}`, Key: `backups/pmtiles/${ymd}/${slug}-${targetStyle}${A.targetSuffix}.pmtiles` }));

      const mergedObjMeta = { ...tgtMeta, "landmark-splice-schema": SPLICE_SCHEMA, "landmark-overlay-etag": ovEtag, "landmark-spliced-tiles": String(splicedCount) };
      for (let upTry = 1; upTry <= 5; upTry++) {
        try {
          const up = new Upload({
            client: s3,
            params: {
              Bucket: BUCKET, Key: targetKey, Body: fs.createReadStream(outPath),
              ContentType: "application/vnd.pmtiles", CacheControl: "public, max-age=86400",
              Metadata: mergedObjMeta,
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

    const mb = (fs.statSync(outPath).size / 1e6).toFixed(1);
    console.log(`[splice] DONE ${slug}/${targetStyle}${A.targetSuffix} (<- ${overlayStyle}): ${mb} MB | tileSize=${tileSize} | spliced=${splicedCount} copied=${copiedCount} (${res.uniqueTiles} unique) | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { status: "done", spliced: splicedCount, copied: copiedCount };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const A = parseArgs(process.argv.slice(2));
  const s3 = makeS3();
  const pmBld = new PMTiles(new HttpsRangeSource(OVERTURE_BLD_URL));

  let done = 0, skipped = 0, totalSpliced = 0;
  for (const slug of A.slugs) {
    // Extract landmark silhouettes once per city (shared across all 5 styles) for clean knockout
    let knockoutByTile = new Map();
    let pmFluxGround = null;
    if (A.knockout) {
      const wbKey = `data/${slug}-2d/${slug}-whitebox-topdown.pmtiles`;
      const fgKey = `data/${slug}-2d/${slug}-flux-ground.pmtiles`;
      const [wbHead, fgHead] = await Promise.all([headOrNull(s3, wbKey), headOrNull(s3, fgKey)]);
      if (wbHead && fgHead) {
        const pmWb = new PMTiles(new R2RangeSource(s3, BUCKET, wbKey));
        const lms = await extractCityLandmarks(s3, BUCKET, pmWb, pmBld, slug);
        knockoutByTile = buildTileKnockoutMasks(lms);
        pmFluxGround = new PMTiles(new R2RangeSource(s3, BUCKET, fgKey));
      }
    }
    for (const ovStyle of A.styles) {
      const targetStyle = STYLE_MAP[ovStyle];
      if (!targetStyle) throw new Error(`Unknown style: ${ovStyle}`);
      const r = await spliceCityStyle(s3, slug, ovStyle, targetStyle, knockoutByTile, pmFluxGround, A);
      if (r.status === "done") { done++; totalSpliced += r.spliced; }
      else skipped++;
    }
  }
  console.log(`[splice] SUMMARY: done=${done} skipped=${skipped} totalSplicedTiles=${totalSpliced}`);
}

main().catch((e) => { console.error("FATAL", e); process.exit(1); });
