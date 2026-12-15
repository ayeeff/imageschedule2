#!/usr/bin/env node
// Downloads city PMTiles from Cloudflare R2 (`globe`) and extracts 1024x1024
// JPEG tiles for every cell in --jobs into:
//   <workDir>/pmtiles/{city}-satellite.pmtiles
//   <workDir>/pmtiles/{city}-watermask-v2.pmtiles
//   <workDir>/pmtiles/{city}.pmtiles
//   <workDir>/pmtiles/{city}-satellite-patched-v6.pmtiles   (unless --raw-only)
//   <workDir>/satellite-raw/<satFile>
//   <workDir>/satellite-patched-v6/<satFile>               (unless --raw-only)
//
// Usage:
//   node scripts/extract_r2_v6_inputs.mjs --city hongkong --jobs fixwater_hk/jobs-hk-v6-524.json --work-dir work

import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { PMTiles } from "pmtiles";
import sharp from "sharp";

function parseArgs(argv) {
  const out = { city: "hongkong", jobs: "fixwater_hk/jobs-hk-v6-524.json", workDir: "work", rawOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--city") out.city = argv[++i];
    else if (a === "--jobs") out.jobs = argv[++i];
    else if (a === "--work-dir") out.workDir = argv[++i];
    else if (a === "--raw-only") out.rawOnly = true;
    else throw new Error(`Unknown flag: ${a}`);
  }
  out.city = String(out.city || "hongkong").toLowerCase();
  return out;
}

class FileSource {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, "r");
  }
  getKey() {
    return this.filePath;
  }
  async getBytes(offset, length) {
    const buf = Buffer.alloc(length);
    let total = 0;
    while (total < length) {
      const n = fs.readSync(this.fd, buf, total, length - total, offset + total);
      if (n === 0) break;
      total += n;
    }
    const sliced = total === length ? buf : buf.subarray(0, total);
    return { data: sliced.buffer.slice(sliced.byteOffset, sliced.byteOffset + sliced.byteLength) };
  }
  close() {
    try { fs.closeSync(this.fd); } catch {}
  }
}

async function downloadR2File(s3, bucket, key, destPath) {
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  await pipeline(res.Body, fs.createWriteStream(tmpPath));
  await fs.promises.rename(tmpPath, destPath);
  const stat = await fs.promises.stat(destPath);
  console.log(`[r2] downloaded ${key} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
}

function parseTileId(tileId) {
  const m = String(tileId || "").match(/^z?(\d+)\/(\d+)\/(\d+)$/);
  if (!m) throw new Error(`Invalid tileId: ${tileId}`);
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

async function writeJpeg1024(rawBytes, outPath) {
  const buf = Buffer.from(rawBytes);
  const meta = await sharp(buf).metadata();
  if (meta.width === 1024 && meta.height === 1024 && meta.format === "jpeg") {
    await fs.promises.writeFile(outPath, buf);
    return;
  }
  await sharp(buf)
    .resize(1024, 1024, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
    .toFile(outPath);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const accountId = (process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_DATALAKE_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_DATALAKE_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET || "globe").trim();
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("Missing R2_ACCOUNT_ID / CLOUDFLARE_ACCOUNT_ID / R2_DATALAKE_ACCESS_KEY_ID / R2_DATALAKE_SECRET_ACCESS_KEY");
  }

  const workDir = path.resolve(args.workDir);
  const pmDir = path.join(workDir, "pmtiles");
  const rawDir = path.join(workDir, "satellite-raw");
  const v6Dir = path.join(workDir, "satellite-patched-v6");
  await fs.promises.mkdir(pmDir, { recursive: true });
  await fs.promises.mkdir(rawDir, { recursive: true });
  if (!args.rawOnly) await fs.promises.mkdir(v6Dir, { recursive: true });

  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });

  const keys = [
    `${args.city}-satellite.pmtiles`,
    `${args.city}-watermask-v2.pmtiles`,
    `${args.city}.pmtiles`,
  ];
  if (!args.rawOnly) keys.push(`${args.city}-satellite-patched-v6.pmtiles`);

  for (const name of keys) {
    await downloadR2File(s3, bucket, `data/${args.city}-2d/${name}`, path.join(pmDir, name));
  }

  // A jobs file written by an editor or PowerShell may carry a UTF-8 BOM. That
  // is an encoding artifact, not bad data, and it must not cost a dispatch:
  // run 49432392499 died here before preflight because of one.
  const jobsRaw = await fs.promises.readFile(path.resolve(args.jobs), "utf8");
  const jobs = JSON.parse(jobsRaw.replace(/^\uFEFF/, ""));
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error(`Jobs file empty or invalid: ${args.jobs}`);
  }

  const rawSrc = new FileSource(path.join(pmDir, `${args.city}-satellite.pmtiles`));
  const rawPm = new PMTiles(rawSrc);
  let v6Src = null;
  let v6Pm = null;
  if (!args.rawOnly) {
    v6Src = new FileSource(path.join(pmDir, `${args.city}-satellite-patched-v6.pmtiles`));
    v6Pm = new PMTiles(v6Src);
  }

  let rawCount = 0;
  let v6Count = 0;
  const missingRaw = [];
  const missingV6 = [];

  try {
    for (const job of jobs) {
      const { z, x, y } = parseTileId(job.tileId);
      const satFile = job.satFile || `${args.city}-z${z}-${x}-${y}-satellite-ref.jpg`;

      const rawTile = await rawPm.getZxy(z, x, y);
      if (!rawTile?.data) {
        missingRaw.push(job.tileId);
      } else {
        await writeJpeg1024(rawTile.data, path.join(rawDir, satFile));
        rawCount++;
      }

      if (v6Pm) {
        const v6Tile = await v6Pm.getZxy(z, x, y);
        if (!v6Tile?.data) {
          missingV6.push(job.tileId);
        } else {
          await writeJpeg1024(v6Tile.data, path.join(v6Dir, satFile));
          v6Count++;
        }
      }
    }
  } finally {
    rawSrc.close();
    if (v6Src) v6Src.close();
  }

  console.log(`[extract] raw=${rawCount}/${jobs.length} v6=${args.rawOnly ? "skipped" : `${v6Count}/${jobs.length}`}`);
  if (missingRaw.length > 0 || missingV6.length > 0) {
    throw new Error(`Missing tiles: raw=${missingRaw.length} (${missingRaw.slice(0, 5).join(",")}), v6=${missingV6.length} (${missingV6.slice(0, 5).join(",")})`);
  }
}

main().catch((err) => {
  console.error(`[extract] fatal: ${err.stack || err.message}`);
  process.exit(1);
});
