#!/usr/bin/env node
// scripts/audit_r2_patched_v6.mjs
//
// Zero-API-cost R2 byte-range audit of every `data/<slug>-2d/<slug>-satellite-patched-v6.pmtiles`
// archive in Cloudflare R2 (`globe`). Verifies presence of:
//   1. Patched water tiles (`#2b7a8c`)
//   2. Patched shallow/mudflat water tiles (`#8a7356`)
//   3. Patched forest tiles (`#2d8a3e`)
//   4. 20m red no-build boundary lines (`#e52521`)
//   5. Paired `<slug>-watermask-v2.pmtiles` and `<slug>-forestmask-v2.pmtiles`
//
// Usage:
//   Shard audit:
//     node scripts/audit_r2_patched_v6.mjs --shard 0 --shards 4 --out work/audit-0.json
//   Targeted test:
//     node scripts/audit_r2_patched_v6.mjs --cities hongkong,tokyo,london --out scratch/test.json
//   Merge shards + enforce exit status:
//     node scripts/audit_r2_patched_v6.mjs --merge work/shards --out-json work/summary.json --out-md work/summary.md

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { S3Client, ListObjectsV2Command, GetObjectCommand } from "@aws-sdk/client-s3";
import { PMTiles, tileIdToZxy } from "pmtiles";

const DEEP_WATER_COLOR = [22, 74, 122]; // #164a7a (unified deep & shallow water patch)
const TEAL_WATER_COLOR = [43, 122, 140]; // #2b7a8c (legacy v6 teal water patch)
const MUD_COLOR = [138, 115, 86];        // #8a7356 (legacy shallow mudflat water patch)
const FOREST_COLOR = [45, 138, 62];      // #2d8a3e (marked green forest canopy patch)

function parseArgs(argv) {
  const out = {
    shard: 0,
    shards: 1,
    cities: "",
    maxSample: 40,
    concurrency: 12,
    strict: false,
    out: "",
    merge: "",
    outJson: "",
    outMd: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--shard") out.shard = Number(argv[++i]);
    else if (a === "--shards") out.shards = Number(argv[++i]);
    else if (a === "--cities") out.cities = argv[++i] || "";
    else if (a === "--max-sample") out.maxSample = Number(argv[++i]) || 40;
    else if (a === "--concurrency") out.concurrency = Number(argv[++i]) || 12;
    else if (a === "--strict") out.strict = true;
    else if (a === "--out") out.out = argv[++i] || "";
    else if (a === "--merge") out.merge = argv[++i] || "";
    else if (a === "--out-json") out.outJson = argv[++i] || "";
    else if (a === "--out-md") out.outMd = argv[++i] || "";
    else throw new Error(`Unknown flag: ${a}`);
  }
  return out;
}

function makeS3() {
  const accountId = (
    process.env.R2_ACCOUNT_ID ||
    process.env.CF_ACCOUNT_ID ||
    process.env.CLOUDFLARE_ACCOUNT_ID ||
    ""
  ).trim();
  const accessKeyId = (process.env.R2_DATALAKE_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_DATALAKE_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || "").trim();
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("Missing R2_ACCOUNT_ID / CF_ACCOUNT_ID / CLOUDFLARE_ACCOUNT_ID or R2 credentials");
  }
  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
}

class R2RangeSource {
  constructor(s3, bucket, key) {
    this.s3 = s3;
    this.bucket = bucket;
    this.key = key;
  }
  getKey() {
    return this.key;
  }
  async getBytes(offset, length) {
    if (length <= 0) return { data: new ArrayBuffer(0) };
    const res = await this.s3.send(new GetObjectCommand({
      Bucket: this.bucket,
      Key: this.key,
      Range: `bytes=${offset}-${offset + length - 1}`,
    }));
    const chunks = [];
    for await (const chunk of res.Body) chunks.push(chunk);
    const buf = Buffer.concat(chunks);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  }
}

function bucketStdDev(count, sumR, sumG, sumB, sumR2, sumG2, sumB2) {
  if (count <= 0) return Infinity;
  const vr = Math.max(0, sumR2 / count - (sumR / count) ** 2);
  const vg = Math.max(0, sumG2 / count - (sumG / count) ** 2);
  const vb = Math.max(0, sumB2 / count - (sumB / count) ** 2);
  return Math.sqrt((vr + vg + vb) / 3);
}

async function analyzeTileBuffer(buf, maskBuf = null) {
  const { data, info } = await sharp(buf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const n = info.width * info.height;
  let maskData = null;
  if (maskBuf) {
    maskData = await sharp(maskBuf)
      .resize(info.width, info.height, { fit: "fill", kernel: "nearest" })
      .extractChannel(0)
      .raw()
      .toBuffer();
  }

  let deepMatch = 0;
  let tealMatch = 0;
  let mudMatch = 0;
  let forestMatch = 0;
  let redPx = 0;
  let shallowMaskPx = 0;
  let shallowPatchedPx = 0;

  let dr = 0, dg = 0, db = 0, dr2 = 0, dg2 = 0, db2 = 0;
  let tr = 0, tg = 0, tb = 0, tr2 = 0, tg2 = 0, tb2 = 0;
  let mr = 0, mg = 0, mb = 0, mr2 = 0, mg2 = 0, mb2 = 0;
  let fr = 0, fg = 0, fb = 0, fr2 = 0, fg2 = 0, fb2 = 0;

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];

    const isDeep =
      Math.abs(r - DEEP_WATER_COLOR[0]) <= 24 &&
      Math.abs(g - DEEP_WATER_COLOR[1]) <= 24 &&
      Math.abs(b - DEEP_WATER_COLOR[2]) <= 24;
    const isTeal =
      Math.abs(r - TEAL_WATER_COLOR[0]) <= 24 &&
      Math.abs(g - TEAL_WATER_COLOR[1]) <= 24 &&
      Math.abs(b - TEAL_WATER_COLOR[2]) <= 24;
    const isMud =
      r > b + 20 &&
      Math.abs(r - MUD_COLOR[0]) <= 18 &&
      Math.abs(g - MUD_COLOR[1]) <= 18 &&
      Math.abs(b - MUD_COLOR[2]) <= 18;
    const isForest =
      g > r + 40 &&
      g > b + 35 &&
      Math.abs(r - FOREST_COLOR[0]) <= 24 &&
      Math.abs(g - FOREST_COLOR[1]) <= 24 &&
      Math.abs(b - FOREST_COLOR[2]) <= 24;

    if (isDeep) {
      deepMatch++;
      dr += r; dg += g; db += b;
      dr2 += r * r; dg2 += g * g; db2 += b * b;
    } else if (isTeal) {
      tealMatch++;
      tr += r; tg += g; tb += b;
      tr2 += r * r; tg2 += g * g; tb2 += b * b;
    } else if (isMud) {
      mudMatch++;
      mr += r; mg += g; mb += b;
      mr2 += r * r; mg2 += g * g; mb2 += b * b;
    } else if (isForest) {
      forestMatch++;
      fr += r; fg += g; fb += b;
      fr2 += r * r; fg2 += g * g; fb2 += b * b;
    }

    if (maskData && maskData[i] >= 128 && maskData[i] < 224) {
      shallowMaskPx++;
      if (isDeep || isTeal || isMud) shallowPatchedPx++;
    }

    if (r >= 170 && g <= 85 && b <= 85 && r - g >= 95 && r - b >= 95) {
      redPx++;
    }
  }

  const deepFrac = deepMatch / n;
  const tealFrac = tealMatch / n;
  const seaFrac = (deepMatch + tealMatch) / n;
  const mudFrac = mudMatch / n;
  const forestFrac = forestMatch / n;

  const deepStdDev = deepMatch > 0 ? bucketStdDev(deepMatch, dr, dg, db, dr2, dg2, db2) : Infinity;
  const tealStdDev = tealMatch > 0 ? bucketStdDev(tealMatch, tr, tg, tb, tr2, tg2, tb2) : Infinity;
  const seaStdDev = deepMatch >= tealMatch ? deepStdDev : tealStdDev;
  const mudStdDev = mudMatch > 0 ? bucketStdDev(mudMatch, mr, mg, mb, mr2, mg2, mb2) : Infinity;
  const forestStdDev = forestMatch > 0 ? bucketStdDev(forestMatch, fr, fg, fb, fr2, fg2, fb2) : Infinity;

  const hasMaskVerifiedShallow = shallowMaskPx >= Math.max(20, n * 0.005) && (shallowPatchedPx / shallowMaskPx) >= 0.40;
  const hasShallowHue = mudFrac >= 0.015 && mudStdDev < 12;

  return {
    hasWater: seaFrac >= 0.03 && seaStdDev < 14,
    hasDeepBlueWater: deepFrac >= 0.03 && deepStdDev < 14,
    hasLegacyTealWater: tealFrac >= 0.03 && tealStdDev < 14,
    hasShallowWater: hasMaskVerifiedShallow || hasShallowHue,
    hasForest: forestFrac >= 0.03 && forestStdDev < 14,
    hasRedBorder: redPx >= 40,
    seaFrac: +seaFrac.toFixed(3),
    mudFrac: +mudFrac.toFixed(3),
    forestFrac: +forestFrac.toFixed(3),
    redPx,
  };
}

async function discoverCities(s3, bucket, citiesArg) {
  let prefixes = [];
  const requested = citiesArg
    ? [...new Set(citiesArg.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))]
    : [];

  if (requested.length > 0) {
    prefixes = requested.map((slug) => `data/${slug}-2d/`);
  } else {
    let token;
    do {
      const res = await s3.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: "data/",
        Delimiter: "/",
        ContinuationToken: token,
      }));
      for (const cp of res.CommonPrefixes || []) {
        if (cp.Prefix && cp.Prefix.endsWith("-2d/")) prefixes.push(cp.Prefix);
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
  }

  prefixes.sort();
  const entries = new Array(prefixes.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (idx < prefixes.length) {
        const cur = idx++;
        const prefix = prefixes[cur];
        const slug = prefix.slice("data/".length, -"-2d/".length);
        const files = new Map();
        let token;
        do {
          const res = await s3.send(new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: token,
          }));
          for (const obj of res.Contents || []) {
            const name = obj.Key.slice(prefix.length);
            files.set(name, {
              key: obj.Key,
              size: obj.Size || 0,
              etag: obj.ETag || "",
              lastModified: obj.LastModified ? obj.LastModified.toISOString() : null,
            });
          }
          token = res.IsTruncated ? res.NextContinuationToken : undefined;
        } while (token);

        entries[cur] = {
          slug,
          hasSat: files.has(`${slug}-satellite.pmtiles`),
          hasVec: files.has(`${slug}.pmtiles`),
          v6: files.get(`${slug}-satellite-patched-v6.pmtiles`) || null,
          hasWatermaskV2: files.has(`${slug}-watermask-v2.pmtiles`),
          hasForestmaskV2: files.has(`${slug}-forestmask-v2.pmtiles`),
        };
      }
    })
  );

  return entries;
}

async function collectZoomCoords(pm, h, targetZoom) {
  const byZoom = new Map();
  const walk = async (dirOffset, dirLen) => {
    const entries = await pm.cache.getDirectory(pm.source, dirOffset, dirLen, h);
    for (const e of entries) {
      if (e.runLength === 0) {
        await walk(h.leafDirectoryOffset + e.offset, e.length);
      } else {
        for (let i = 0; i < e.runLength; i++) {
          const [z, x, y] = tileIdToZxy(e.tileId + i);
          if (z === targetZoom || z === h.maxZoom) {
            let list = byZoom.get(z);
            if (!list) {
              list = [];
              byZoom.set(z, list);
            }
            list.push([z, x, y]);
          }
        }
      }
    }
  };
  await walk(h.rootDirectoryOffset, h.rootDirectoryLength);
  return byZoom.get(targetZoom) || byZoom.get(h.maxZoom) || [];
}

async function auditOneCity(s3, bucket, item, maxSample) {
  const slug = item.slug;
  if (!item.v6) {
    if (item.hasSat && item.hasVec) {
      return {
        slug,
        status: "FAIL",
        reasons: ["missing-satellite-patched-v6"],
        hasSat: true,
        hasVec: true,
        hasWatermaskV2: item.hasWatermaskV2,
        hasForestmaskV2: item.hasForestmaskV2,
        sampled: 0,
        waterTiles: 0,
        shallowWaterTiles: 0,
        forestTiles: 0,
        redBorderTiles: 0,
      };
    }
    return null;
  }

  let sampled = 0;
  let totalTargetTiles = 0;
  let waterTiles = 0;
  let deepBlueWaterTiles = 0;
  let legacyTealWaterTiles = 0;
  let shallowWaterTiles = 0;
  let forestTiles = 0;
  let redBorderTiles = 0;
  const samples = { water: [], shallow: [], forest: [], red: [] };
  const reasons = [];

  if (!item.hasWatermaskV2) reasons.push("missing-watermask-v2");
  if (!item.hasForestmaskV2) reasons.push("missing-forestmask-v2");

  try {
    const pm = new PMTiles(new R2RangeSource(s3, bucket, item.v6.key));
    const maskPm = item.hasWatermaskV2
      ? new PMTiles(new R2RangeSource(s3, bucket, `data/${slug}-2d/${slug}-watermask-v2.pmtiles`))
      : null;
    const h = await pm.getHeader();
    const targetZoom = h.maxZoom >= 14 ? 14 : h.maxZoom;
    const coords = await collectZoomCoords(pm, h, targetZoom);
    totalTargetTiles = coords.length;

    if (coords.length === 0) {
      reasons.push("no-z14-or-maxzoom-tiles");
    } else {
      const stride = Math.max(1, Math.floor(coords.length / maxSample));
      const picked = [];
      for (let i = 0; i < coords.length && picked.length < maxSample; i += stride) {
        picked.push(coords[i]);
      }

      for (const [z, x, y] of picked) {
        if (waterTiles >= 3 && shallowWaterTiles >= 1 && forestTiles >= 3 && redBorderTiles >= 3) break;
        const [tile, maskTile] = await Promise.all([
          pm.getZxy(z, x, y),
          maskPm && shallowWaterTiles < 2 ? maskPm.getZxy(z, x, y).catch(() => null) : Promise.resolve(null),
        ]);
        if (!tile?.data) continue;
        sampled++;
        const m = await analyzeTileBuffer(Buffer.from(tile.data), maskTile?.data ? Buffer.from(maskTile.data) : null);
        const tid = `z${z}/${x}/${y}`;
        if (m.hasWater) {
          waterTiles++;
          if (m.hasDeepBlueWater) deepBlueWaterTiles++;
          if (m.hasLegacyTealWater) legacyTealWaterTiles++;
          if (samples.water.length < 3) samples.water.push(tid);
        }
        if (m.hasShallowWater) {
          shallowWaterTiles++;
          if (samples.shallow.length < 3) samples.shallow.push(tid);
        }
        if (m.hasForest) {
          forestTiles++;
          if (samples.forest.length < 3) samples.forest.push(tid);
        }
        if (m.hasRedBorder) {
          redBorderTiles++;
          if (samples.red.length < 3) samples.red.push(tid);
        }
      }
    }
  } catch (err) {
    reasons.push(`corrupt-or-unreadable:${err.message}`);
  }

  let status = "PASS";
  if (redBorderTiles < 1) reasons.push("no-red-border-tiles");
  if (waterTiles === 0 && shallowWaterTiles === 0 && forestTiles === 0) {
    reasons.push("no-patched-water-or-forest-tiles");
  }

  const hasHardFail = reasons.some((r) =>
    r.startsWith("corrupt-or-unreadable") ||
    r === "missing-watermask-v2" ||
    r === "missing-forestmask-v2" ||
    r === "no-z14-or-maxzoom-tiles" ||
    r === "no-red-border-tiles" ||
    r === "no-patched-water-or-forest-tiles"
  );

  if (hasHardFail) {
    status = "FAIL";
  } else {
    if (waterTiles < 3) reasons.push(`water-tiles:${waterTiles}<3`);
    if (shallowWaterTiles < 1) reasons.push(`shallow-water-tiles:${shallowWaterTiles}<1`);
    if (forestTiles < 3) reasons.push(`forest-tiles:${forestTiles}<3`);
    if (redBorderTiles < 3) reasons.push(`red-border-tiles:${redBorderTiles}<3`);
    if (reasons.length > 0) status = "WARN";
  }

  return {
    slug,
    status,
    reasons,
    waterPalette: deepBlueWaterTiles > 0 ? (legacyTealWaterTiles > 0 ? "mixed" : "deep-blue-164a7a") : (legacyTealWaterTiles > 0 ? "legacy-teal-2b7a8c" : "none"),
    sizeBytes: item.v6.size,
    etag: item.v6.etag,
    lastModified: item.v6.lastModified,
    hasSat: item.hasSat,
    hasVec: item.hasVec,
    hasWatermaskV2: item.hasWatermaskV2,
    hasForestmaskV2: item.hasForestmaskV2,
    totalTargetTiles,
    sampled,
    waterTiles,
    shallowWaterTiles,
    forestTiles,
    redBorderTiles,
    samples,
  };
}

function buildMarkdownReport(summary) {
  const lines = [];
  lines.push("# R2 `satellite-patched-v6.pmtiles` 30-Min Audit Report");
  lines.push("");
  lines.push(`Generated: ${summary.generatedAt} | Sample limit/city: ${summary.maxSample} z14 tiles`);
  lines.push("");
  lines.push("| Metric | Count |");
  lines.push("|---|---:|");
  lines.push(`| Audited cities (\`v6\` or \`sat+vec\`) | ${summary.totals.audited} |`);
  lines.push(`| PASS (\`water>=3, shallow>=1, forest>=3, red>=3, masks\`) | ${summary.totals.pass} |`);
  lines.push(`| WARN (partial signal in sample) | ${summary.totals.warn} |`);
  lines.push(`| FAIL (corrupt / missing masks / no red border / unpatched) | ${summary.totals.fail} |`);
  lines.push(`| Missing \`v6\` with \`sat+vec\` (counted in FAIL) | ${summary.totals.missingV6WithVec} |`);
  lines.push(`| Missing \`v6\` without vector archive (info) | ${summary.totals.missingV6NoVec} |`);
  lines.push("");

  const failed = summary.cities.filter((c) => c.status === "FAIL");
  if (failed.length > 0) {
    lines.push(`## FAIL (${failed.length})`);
    lines.push("");
    lines.push("| City | Sampled | Water | Shallow | Forest | Red Border | Reasons |");
    lines.push("|---|---:|---:|---:|---:|---:|---|");
    for (const c of failed.slice(0, 200)) {
      lines.push(`| ${c.slug} | ${c.sampled} | ${c.waterTiles} | ${c.shallowWaterTiles} | ${c.forestTiles} | ${c.redBorderTiles} | ${(c.reasons || []).join("; ")} |`);
    }
    if (failed.length > 200) lines.push(`| ... (${failed.length - 200} more) | | | | | | |`);
    lines.push("");
  }

  const warned = summary.cities.filter((c) => c.status === "WARN");
  if (warned.length > 0) {
    lines.push(`## WARN (${warned.length})`);
    lines.push("");
    lines.push("| City | Sampled | Water | Shallow | Forest | Red Border | Notes |");
    lines.push("|---|---:|---:|---:|---:|---:|---|");
    for (const c of warned.slice(0, 200)) {
      lines.push(`| ${c.slug} | ${c.sampled} | ${c.waterTiles} | ${c.shallowWaterTiles} | ${c.forestTiles} | ${c.redBorderTiles} | ${(c.reasons || []).join("; ")} |`);
    }
    if (warned.length > 200) lines.push(`| ... (${warned.length - 200} more) | | | | | | |`);
    lines.push("");
  }

  const passed = summary.cities.filter((c) => c.status === "PASS");
  if (passed.length > 0) {
    lines.push(`## Sample PASS Cities (${passed.length} total)`);
    lines.push("");
    lines.push("| City | Sampled | Water | Shallow | Forest | Red Border |");
    lines.push("|---|---:|---:|---:|---:|---:|");
    for (const c of passed.slice(0, 20)) {
      lines.push(`| ${c.slug} | ${c.sampled} | ${c.waterTiles} | ${c.shallowWaterTiles} | ${c.forestTiles} | ${c.redBorderTiles} |`);
    }
    lines.push("");
  }

  return lines.join("\n") + "\n";
}

async function runMerge(args) {
  const dir = path.resolve(args.merge);
  const files = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const fp = path.join(d, ent.name);
      if (ent.isDirectory()) walk(fp);
      else if (ent.isFile() && ent.name.endsWith(".json")) files.push(fp);
    }
  };
  walk(dir);
  files.sort();
  if (files.length === 0) throw new Error(`No shard JSON files found under ${dir}`);

  const allCities = [];
  const missingV6NoVec = [];
  let maxSample = 40;
  for (const fp of files) {
    const doc = JSON.parse(fs.readFileSync(fp, "utf8"));
    if (doc.maxSample) maxSample = doc.maxSample;
    for (const c of doc.cities || []) allCities.push(c);
    for (const s of doc.missingV6NoVec || []) missingV6NoVec.push(s);
  }
  allCities.sort((a, b) => a.slug.localeCompare(b.slug));
  missingV6NoVec.sort();

  const pass = allCities.filter((c) => c.status === "PASS").length;
  const warn = allCities.filter((c) => c.status === "WARN").length;
  const fail = allCities.filter((c) => c.status === "FAIL").length;
  const missingV6WithVec = allCities.filter((c) => (c.reasons || []).includes("missing-satellite-patched-v6")).length;

  const summary = {
    generatedAt: new Date().toISOString(),
    maxSample,
    shardsMerged: files.length,
    totals: {
      audited: allCities.length,
      pass,
      warn,
      fail,
      missingV6WithVec,
      missingV6NoVec: missingV6NoVec.length,
    },
    missingV6NoVec,
    cities: allCities,
  };

  if (args.outJson) {
    const p = path.resolve(args.outJson);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(summary, null, 2) + "\n");
  }
  if (args.outMd) {
    const p = path.resolve(args.outMd);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buildMarkdownReport(summary));
  }

  console.log(JSON.stringify(summary.totals, null, 2));
  if (fail > 0 || (args.strict && warn > 0)) process.exit(1);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.merge) {
    await runMerge(args);
    return;
  }

  const bucket = (process.env.R2_BUCKET || "globe").trim();
  const s3 = makeS3();
  const t0 = Date.now();
  const discovered = await discoverCities(s3, bucket, args.cities);

  const missingV6NoVec = discovered
    .filter((d) => !d.v6 && d.hasSat && !d.hasVec)
    .map((d) => d.slug);

  const targets = discovered.filter((d) => Boolean(d.v6) || (d.hasSat && d.hasVec));
  const shardTargets = targets.filter((_, idx) => idx % Math.max(1, args.shards) === args.shard);

  const results = new Array(shardTargets.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, args.concurrency), Math.max(1, shardTargets.length)) }, async () => {
      while (cursor < shardTargets.length) {
        const cur = cursor++;
        results[cur] = await auditOneCity(s3, bucket, shardTargets[cur], args.maxSample);
      }
    })
  );

  const cities = results.filter(Boolean);
  const shardMissingNoVec = missingV6NoVec.filter((_, idx) => idx % Math.max(1, args.shards) === args.shard);
  const report = {
    generatedAt: new Date().toISOString(),
    shard: args.shard,
    shards: args.shards,
    maxSample: args.maxSample,
    durationSec: +((Date.now() - t0) / 1000).toFixed(1),
    totals: {
      audited: cities.length,
      pass: cities.filter((c) => c.status === "PASS").length,
      warn: cities.filter((c) => c.status === "WARN").length,
      fail: cities.filter((c) => c.status === "FAIL").length,
      missingV6NoVec: shardMissingNoVec.length,
    },
    missingV6NoVec: shardMissingNoVec,
    cities,
  };

  if (args.out) {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
  }

  console.log(JSON.stringify({ shard: args.shard, durationSec: report.durationSec, totals: report.totals }, null, 2));
  if (!args.out && (report.totals.fail > 0 || (args.strict && report.totals.warn > 0))) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[audit-r2-v6] fatal: ${err.stack || err.message}`);
  process.exit(2);
});
