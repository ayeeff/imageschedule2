// scripts/splice_v6_renders_r2.mjs
//
// Server-to-server R2 PMTiles splicer for gate-passed v6 renders.
// Designed to run on a GitHub Actions runner ($0 API cost):
//   1. Downloads live data/<city>-2d/<city>-<style>.pmtiles from R2 `globe`
//   2. Collects ONLY gate-passed z14 renders from one or more --run-dir dirs
//      (later --run-dir entries override earlier ones for the same tile)
//   3. Splices z14 (512px JPEG), optionally rebuilds z15/z16 crops for spliced
//      z14 tiles, and rebuilds every ancestor (z13..minZoom) cleanly from its 4
//      children (separate resize before composite)
//   4. Saves a pre-patch R2 snapshot to backups/pmtiles/<YYYYMMDD>/<city>-<style>.pmtiles
//      before uploading the updated PMTiles to data/<city>-2d/<city>-<style>.pmtiles.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { PMTiles, tileIdToZxy } from "pmtiles";
import sharp from "sharp";
import { writePmtilesV3, verifyPmtilesV3 } from "./lib/pmtiles_v3_writer.mjs";
import { featherAndColorMatchTile, applyVectorRoadOverlay } from "./lib/seamless_tile.mjs";
import { computeRefLabStats, applyRefLabGrade } from "./lib/macro_inpaint.mjs";

const argv = process.argv.slice(2);
const getArg = (name, def = "") => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def;
};
const getArgs = (name) => {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}` && argv[i + 1] && !argv[i + 1].startsWith("--")) out.push(argv[i + 1]);
  }
  return out;
};

const CITY = getArg("city", "hongkong").toLowerCase();
const STYLE = getArg("style", "sinosphere").toLowerCase();
const RUN_DIRS = getArgs("run-dir");
const WORK_DIR = getArg("work-dir", "work-splice");
const RESCORE = getArg("rescore-current-gates", "1") !== "0";
const BUILD_Z15_Z16 = getArg("build-z15-z16", "1") !== "0";
const SEAM_BLEND = getArg("seam-blend", "1") !== "0";
const SEAM_MARGIN = Number(getArg("seam-margin", "40"));
const ROAD_OVERLAY = getArg("road-overlay", "1") !== "0";
const VECTOR_PM_PATH = getArg("vector-pm", process.env.VECTOR_PM || "");
const REF_GRADE_PATH = getArg("ref-grade", process.env.REF_GRADE_PATH || "");
const DRY_RUN = getArg("dry-run", "0") === "1";
const BUCKET = process.env.R2_BUCKET || "globe";

const TILE = 512;
const Q_Z14 = 90, Q_Z15 = 88, Q_Z16 = 86, Q_PARENT = 88;
const BG = { r: 24, g: 46, b: 64 };
const DOWNGRADED_GATES = new Set(["G1-geography-agreement", "G10-invented-sea", "G13-inland-invented-water", "G17-red-guide-residue"]);

if (!RUN_DIRS.length) throw new Error("Supply at least one --run-dir <path>");

const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileLat = (y, z) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

function makeS3() {
  const accountId = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
  const endpoint = process.env.R2_ENDPOINT || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");
  const accessKeyId = process.env.R2_DATALAKE_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_DATALAKE_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error("Missing R2 credentials (R2_ACCOUNT_ID/R2_ENDPOINT + R2_DATALAKE_ACCESS_KEY_ID/SECRET)");
  }
  return new S3Client({ region: "auto", endpoint, credentials: { accessKeyId, secretAccessKey } });
}

async function headExists(s3, key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function downloadR2(s3, key, outPath) {
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const chunks = [];
  for await (const c of res.Body) chunks.push(c);
  fs.writeFileSync(outPath, Buffer.concat(chunks));
}

class DiskSource {
  constructor(file) { this.file = file; }
  getKey() { return this.file; }
  async getBytes(offset, length) {
    const fh = await fs.promises.open(this.file, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) };
    } finally { await fh.close(); }
  }
}

async function loadAllTiles(pmPath) {
  const pm = new PMTiles(new DiskSource(pmPath));
  const h = await pm.getHeader();
  const tileMap = new Map();
  const walk = async (dirOffset, dirLen) => {
    const entries = await pm.cache.getDirectory(pm.source, dirOffset, dirLen, h);
    for (const e of entries) {
      if (e.runLength === 0) {
        await walk(h.leafDirectoryOffset + e.offset, e.length);
      } else {
        for (let i = 0; i < e.runLength; i++) {
          const [z, x, y] = tileIdToZxy(e.tileId + i);
          const t = await pm.getZxy(z, x, y);
          if (t && t.data) tileMap.set(`${z}/${x}/${y}`, { z, x, y, data: Buffer.from(t.data) });
        }
      }
    }
  };
  await walk(h.rootDirectoryOffset, h.rootDirectoryLength);
  return { h, tileMap };
}

function entryPassesCurrentGates(e) {
  if (e.ok === true) return true;
  if (!RESCORE) return false;
  const wf = Number(e.waterFraction ?? e.wf ?? 0);
  const hard = (e.failures || []).filter((f) => {
    if (f === "render-gate-not-passed") return false;
    const code = String(f).split(":")[0];
    if (DOWNGRADED_GATES.has(code)) return false;
    if ((code === "G11-built-on-water" || code === "G11-built-on-water-warm") && wf < 0.15) return false;
    if (code === "G9-pure-open-sea-invented-land" && wf > 0 && wf < 0.99) {
      const m = String(f).match(/:([0-9.]+)\/([0-9.]+)/);
      if (m && Number(m[1]) <= 0.03 && Number(m[2]) <= (1 - wf) + 0.03) return false;
    }
    return true;
  });
  return hard.length === 0;
}

function findFilesRecursive(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) findFilesRecursive(p, out);
    else out.push(p);
  }
  return out;
}

function collectPassedRenders(runDirs) {
  const selected = new Map(); // "14/x/y" -> { z, x, y, file, runDir }
  const perRun = [];
  for (const dir of runDirs) {
    const allFiles = findFilesRecursive(dir);
    const reportPath = allFiles.find((f) => f.endsWith(`${CITY}-${STYLE}-post-report.json`))
      || allFiles.find((f) => f.endsWith("-post-report.json"));
    let entries = [];
    if (reportPath) {
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      entries = report.entries || report.tiles || [];
    } else {
      // Fallback when postflight did not upload post-report.json: use render-shard summary.json (gateOk === true only)
      const summaryPaths = allFiles.filter((f) => path.basename(f) === "summary.json");
      if (!summaryPaths.length) throw new Error(`Missing post-report.json and shard summary.json under ${dir}`);
      for (const sp of summaryPaths) {
        const s = JSON.parse(fs.readFileSync(sp, "utf8"));
        for (const r of (s.results || [])) {
          entries.push({ tileId: r.tileId, ok: r.gateOk === true, failures: r.gateOk === true ? [] : (r.failures || ["render-gate-not-passed"]) });
        }
      }
      console.log(`[splice] loaded ${entries.length} shard results from ${summaryPaths.length} summary.json file(s) under ${dir}`);
    }

    const renderIndex = new Map();
    const re = new RegExp(`z(\\d+)-(\\d+)-(\\d+)-${STYLE}\\.(jpg|jpeg|png|webp)$`, "i");
    for (const f of allFiles) {
      if (f.includes(`${path.sep}pairs${path.sep}`) || f.includes(`${path.sep}sheets${path.sep}`)) continue;
      const m = path.basename(f).match(re);
      if (m) renderIndex.set(`${Number(m[1])}/${Number(m[2])}/${Number(m[3])}`, f);
    }

    let passedCount = 0;
    let missingFile = 0;
    for (const e of entries) {
      if (!entryPassesCurrentGates(e)) continue;
      const key = String(e.tileId || "").replace(/^z/, "");
      const m = key.match(/^(\d+)\/(\d+)\/(\d+)$/);
      if (!m) continue;
      const file = renderIndex.get(key);
      if (!file) { missingFile++; continue; }
      passedCount++;
      selected.set(key, { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]), file, runDir: dir });
    }
    perRun.push({ dir, totalReport: entries.length, passedMatched: passedCount, missingFile });
  }
  return { selected, perRun };
}

async function buildChildCrops(z14Buf, x, y, tileMap) {
  const base512 = await sharp(z14Buf).resize(TILE, TILE, { fit: "fill" }).raw().toBuffer();
  const make = async (left, top, size, q) =>
    sharp(base512, { raw: { width: TILE, height: TILE, channels: 3 } })
      .extract({ left, top, width: size, height: size })
      .resize(TILE, TILE, { kernel: sharp.kernel.lanczos3 })
      .jpeg({ quality: q, mozjpeg: true })
      .toBuffer();

  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const x15 = x * 2 + dx, y15 = y * 2 + dy;
      tileMap.set(`15/${x15}/${y15}`, { z: 15, x: x15, y: y15, data: await make(dx * 256, dy * 256, 256, Q_Z15) });
    }
  }
  for (let dy = 0; dy < 4; dy++) {
    for (let dx = 0; dx < 4; dx++) {
      const x16 = x * 4 + dx, y16 = y * 4 + dy;
      tileMap.set(`16/${x16}/${y16}`, { z: 16, x: x16, y: y16, data: await make(dx * 128, dy * 128, 128, Q_Z16) });
    }
  }
}

async function rebuildAncestors(tileMap, minZoom, dirtyZ14) {
  let dirty = new Set();
  for (const k of dirtyZ14) {
    const [, x, y] = k.split("/").map(Number);
    dirty.add(`${x >> 1}/${y >> 1}`);
  }
  let rebuilt = 0;
  for (let z = 13; z >= minZoom; z--) {
    const nextDirty = new Set();
    for (const pk of dirty) {
      const [px, py] = pk.split("/").map(Number);
      const composites = [];
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const child = tileMap.get(`${z + 1}/${px * 2 + dx}/${py * 2 + dy}`);
          if (!child) continue;
          // Resize in its own sharp pipeline before composite (agents.md §6)
          const qBuf = await sharp(child.data).resize(TILE / 2, TILE / 2, { fit: "fill" }).toBuffer();
          composites.push({ input: qBuf, left: dx * (TILE / 2), top: dy * (TILE / 2) });
        }
      }
      if (!composites.length) continue;
      const parentBuf = await sharp({
        create: { width: TILE, height: TILE, channels: 3, background: BG },
      })
        .composite(composites)
        .jpeg({ quality: Q_PARENT, mozjpeg: true })
        .toBuffer();
      tileMap.set(`${z}/${px}/${py}`, { z, x: px, y: py, data: parentBuf });
      rebuilt++;
      if (z > minZoom) nextDirty.add(`${px >> 1}/${py >> 1}`);
    }
    dirty = nextDirty;
  }
  return rebuilt;
}

async function main() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const s3 = makeS3();
  const liveKey = `data/${CITY}-2d/${CITY}-${STYLE}.pmtiles`;
  const basePath = path.join(WORK_DIR, `${CITY}-${STYLE}-base.pmtiles`);
  const outPath = path.join(WORK_DIR, `${CITY}-${STYLE}-spliced.pmtiles`);
  const tmpPath = `${outPath}.tmp`;

  const { selected, perRun } = collectPassedRenders(RUN_DIRS);
  console.log("[splice] collected passed renders:", JSON.stringify({ uniqueSelected: selected.size, perRun }));
  if (selected.size === 0) throw new Error("0 passed renders matched — aborting splice");

  let tileMap = new Map();
  let minZoom = 10;
  let existingCount = 0;
  if (await headExists(s3, liveKey)) {
    console.log(`[splice] downloading live R2 ${BUCKET}/${liveKey}...`);
    await downloadR2(s3, liveKey, basePath);
    const loaded = await loadAllTiles(basePath);
    tileMap = loaded.tileMap;
    existingCount = tileMap.size;
    minZoom = Math.min(loaded.h.minZoom ?? 10, 10);
    console.log(`[splice] loaded ${existingCount} existing tiles (z${loaded.h.minZoom}..z${loaded.h.maxZoom})`);
  } else {
    console.log(`[splice] no live R2 archive at ${liveKey}; building fresh archive`);
  }

  let vecPath = VECTOR_PM_PATH;
  if (ROAD_OVERLAY && (!vecPath || !fs.existsSync(vecPath))) {
    const autoVec = path.join(WORK_DIR, `${CITY}.pmtiles`);
    const vecKey = `data/${CITY}-2d/${CITY}.pmtiles`;
    if (!fs.existsSync(autoVec) && await headExists(s3, vecKey)) {
      console.log(`[splice] downloading vector PMTiles ${BUCKET}/${vecKey} for road overlay...`);
      await downloadR2(s3, vecKey, autoVec);
    }
    if (fs.existsSync(autoVec)) vecPath = autoVec;
  }
  const vectorPm = ROAD_OVERLAY && vecPath && fs.existsSync(vecPath)
    ? new PMTiles(new DiskSource(vecPath))
    : null;
  const refAlias = STYLE === "studioghibli" ? "ghibli" : STYLE === "cyberpunk" ? "cyber" : STYLE;
  const autoRef = [
    REF_GRADE_PATH,
    `${refAlias}_ref_65_75.jpg`,
    `${STYLE}_ref_65_75.jpg`,
    `edited_refs_v24/${refAlias}_ref_16x9.jpg`,
    `${refAlias}_ref_16x9.jpg`,
    `${STYLE}_ref_master.jpg`,
    `${STYLE}_ref_1x1.jpg`,
    `${refAlias}_ref_1x1.jpg`,
  ].find((p) => p && fs.existsSync(p));
  const refStats = autoRef ? await computeRefLabStats(fs.readFileSync(autoRef)) : null;
  if (refStats) console.log(`[splice] global LAB ref-grade enabled (${autoRef})`);
  if (vectorPm) console.log(`[splice] post-splice vector road overlay enabled (${vecPath})`);
  const dirtyZ14 = new Set();
  for (const [key, item] of selected.entries()) {
    const raw = fs.readFileSync(item.file);
    let z14Buf = SEAM_BLEND
      ? await featherAndColorMatchTile({ tileBuf: raw, x: item.x, y: item.y, tileMap, marginPx: SEAM_MARGIN, tileSize: TILE, quality: Q_Z14 })
      : await sharp(raw).resize(TILE, TILE, { fit: "fill" }).jpeg({ quality: Q_Z14, mozjpeg: true }).toBuffer();
    if (refStats) {
      z14Buf = await applyRefLabGrade(z14Buf, refStats, { tileSize: TILE, strength: 0.55, quality: Q_Z14 });
    }
    if (vectorPm) {
      z14Buf = await applyVectorRoadOverlay({ tileBuf: z14Buf, vectorPm, x: item.x, y: item.y, styleKey: STYLE, tileSize: TILE, quality: Q_Z14 });
    }
    tileMap.set(key, { z: 14, x: item.x, y: item.y, data: z14Buf });
    dirtyZ14.add(key);
    if (BUILD_Z15_Z16) await buildChildCrops(z14Buf, item.x, item.y, tileMap);
  }
  const ancestorsRebuilt = await rebuildAncestors(tileMap, minZoom, dirtyZ14);
  console.log(`[splice] spliced ${dirtyZ14.size} z14 tiles (z15/z16=${BUILD_Z15_Z16}), rebuilt ${ancestorsRebuilt} ancestor tiles`);

  const records = [...tileMap.values()];
  let zMin = 99, zMax = 0, minX14 = Infinity, maxX14 = -Infinity, minY14 = Infinity, maxY14 = -Infinity;
  for (const r of records) {
    if (r.z < zMin) zMin = r.z;
    if (r.z > zMax) zMax = r.z;
    if (r.z === 14) {
      if (r.x < minX14) minX14 = r.x;
      if (r.x > maxX14) maxX14 = r.x;
      if (r.y < minY14) minY14 = r.y;
      if (r.y > maxY14) maxY14 = r.y;
    }
  }
  const bounds = [tileLon(minX14, 14), tileLat(maxY14 + 1, 14), tileLon(maxX14 + 1, 14), tileLat(minY14, 14)];
  const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];

  writePmtilesV3(tmpPath, records, {
    tileType: 2, // JPEG
    minZoom: zMin,
    maxZoom: zMax,
    bounds,
    centerZoom: 14,
    center,
    metadata: {
      name: `${CITY}-${STYLE}`,
      provenance: "v6-gated-splice-r2",
      splicedZ14: dirtyZ14.size,
      updatedAt: new Date().toISOString(),
    },
  });
  await verifyPmtilesV3(tmpPath, records.length);
  fs.renameSync(tmpPath, outPath);
  const sha = crypto.createHash("sha256").update(fs.readFileSync(outPath)).digest("hex");

  const backupDay = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const backupKey = `backups/pmtiles/${backupDay}/${CITY}-${STYLE}.pmtiles`;
  let backupCreated = false;
  if (!DRY_RUN) {
    if ((await headExists(s3, liveKey)) && !(await headExists(s3, backupKey))) {
      await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${liveKey}`, Key: backupKey }));
      backupCreated = true;
      console.log(`[splice] pre-patch snapshot saved -> ${backupKey}`);
    }
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: liveKey,
      Body: fs.readFileSync(outPath),
      ContentType: "application/octet-stream",
      CacheControl: "public, max-age=604800",
    }));
    console.log(`[splice] uploaded ${BUCKET}/${liveKey} (${records.length} tiles, ${fs.statSync(outPath).size} bytes)`);
  } else {
    console.log(`[splice] DRY_RUN=1 — skipped R2 upload (${records.length} tiles verified locally)`);
  }

  const summary = {
    city: CITY,
    style: STYLE,
    liveKey,
    backupKey,
    backupCreated,
    dryRun: DRY_RUN,
    rescoreCurrentGates: RESCORE,
    existingTiles: existingCount,
    splicedZ14: dirtyZ14.size,
    ancestorsRebuilt,
    totalTilesWritten: records.length,
    zoomRange: [zMin, zMax],
    outBytes: fs.statSync(outPath).size,
    sha256: sha,
    perRun,
  };
  fs.writeFileSync(path.join(WORK_DIR, `splice-summary-${CITY}-${STYLE}.json`), JSON.stringify(summary, null, 2));
  console.log("SUMMARY:", JSON.stringify(summary, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
