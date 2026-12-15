#!/usr/bin/env node
// scripts/patch_satellite_lfw.mjs
//
// Two-pass non-destructive raw satellite patcher (zero paid calls):
//   Pass 1: Generic calm water colour filter on verified open sea
//           (satellite water mask ∩ OSM kind=ocean, bridge corridors subtracted).
//   Pass 2: Generic clear forest green filter on verified OSM forest/wood
//           (never applied over verified water).
//   Land / built / bridges / piers / unknown: untouched raw satellite pixels.
//
// Reads raw satellite from RAW_SAT_ROOT (read-only) and writes 1024x1024
// patched inputs to PATCH_SAT_OUT using job.satFile names. Never overwrites
// RAW_SAT_ROOT or SAT_ROOT.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import sharp from "sharp";
import { PMTiles } from "pmtiles";
import { LFW_CLASSES, buildZ14LandForestWaterMasks } from "./lib/land_forest_water_mask.mjs";
import {
  decodeWaterAndBridgesFromMvt,
  readVarint,
  parseLayer,
  parseFeature,
  decodeGeometryPath,
  skipField,
} from "./lib/water_mvt_filter.mjs";
import { loadSatelliteMaskAt, WATER_COMPOSITE_MASK_DELTA } from "./lib/water_composite.mjs";

const GENERIC_WATER_RGB = [22, 74, 122];
const GENERIC_MUDFLAT_RGB = [22, 74, 122];
const GENERIC_FOREST_RGB = [45, 138, 62];
const SEAWALL_RGB = [200, 194, 182]; // #C8C2B6 crisp pale-grey/sand shoreline fence (prevents bay shoreline creep)
const FOREST_CANOPY_PAL = [
  [34, 118, 50],
  [45, 138, 62],
  [58, 152, 70],
  [28, 104, 46],
];
const RIPPLE_WATER_PAL = {
  deep: [20, 68, 114],      // #144472
  mid: [26, 78, 128],       // #1a4e80
  shallow: [38, 92, 142],   // #265c8e
  ripple: [93, 158, 212],   // #5d9ed4
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildForestCanopyTexture(w, h, seed) {
  const tex = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const p = i * 3;
    tex[p] = GENERIC_FOREST_RGB[0];
    tex[p + 1] = GENERIC_FOREST_RGB[1];
    tex[p + 2] = GENERIC_FOREST_RGB[2];
  }
  const rng = mulberry32(seed);
  const scale = w / 512;
  const rMin = Math.max(2, Math.round(3.0 * scale));
  const rMax = Math.max(4, Math.round(6.5 * scale));
  const shOff = Math.max(1, Math.round(2 * scale));
  const SHADOW_RGB = [27, 59, 30]; // #1B3B1E subtle broadleaf rosette shadow
  const clusterCount = Math.round((w * h) / Math.max(45, 130 * scale * scale));
  const stampCircle = (cx, cy, r, col, alpha = 1) => {
    const r2 = r * r;
    const y0 = Math.max(0, cy - r), y1 = Math.min(h - 1, cy + r);
    const x0 = Math.max(0, cx - r), x1 = Math.min(w - 1, cx + r);
    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - cy;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - cx;
        if (dx * dx + dy * dy <= r2) {
          const p = (yy * w + xx) * 3;
          if (alpha >= 0.99) {
            tex[p] = col[0]; tex[p + 1] = col[1]; tex[p + 2] = col[2];
          } else {
            tex[p] = clampByte(tex[p] * (1 - alpha) + col[0] * alpha);
            tex[p + 1] = clampByte(tex[p + 1] * (1 - alpha) + col[1] * alpha);
            tex[p + 2] = clampByte(tex[p + 2] * (1 - alpha) + col[2] * alpha);
          }
        }
      }
    }
  };
  for (let k = 0; k < clusterCount; k++) {
    const bx = Math.floor(rng() * w);
    const by = Math.floor(rng() * h);
    const lobes = 3 + Math.floor(rng() * 3);
    const baseR = rMin + Math.floor(rng() * (rMax - rMin + 1));
    const offsets = [];
    for (let l = 0; l < lobes; l++) {
      const ang = (Math.PI * 2 * l) / lobes + (rng() - 0.5) * 0.7;
      const dist = l === 0 ? 0 : Math.round(baseR * (0.45 + rng() * 0.45));
      const lx = bx + Math.round(Math.cos(ang) * dist);
      const ly = by + Math.round(Math.sin(ang) * dist);
      const lr = Math.max(2, Math.round(baseR * (0.72 + rng() * 0.35)));
      offsets.push([lx, ly, lr]);
    }
    for (const [lx, ly, lr] of offsets) stampCircle(lx + shOff, ly + shOff, lr, SHADOW_RGB, 0.38);
    for (const [lx, ly, lr] of offsets) {
      const shade = FOREST_CANOPY_PAL[Math.floor(rng() * FOREST_CANOPY_PAL.length)];
      stampCircle(lx, ly, lr, shade, 1);
    }
  }
  return tex;
}

function computeSobelEdges(rgb, w, h) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 3;
    lum[i] = 0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2];
  }
  const edge = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx = -lum[(y - 1) * w + (x - 1)] + lum[(y - 1) * w + (x + 1)]
        - 2 * lum[y * w + (x - 1)] + 2 * lum[y * w + (x + 1)]
        - lum[(y + 1) * w + (x - 1)] + lum[(y + 1) * w + (x + 1)];
      const gy = -lum[(y - 1) * w + (x - 1)] - 2 * lum[(y - 1) * w + x] - lum[(y - 1) * w + (x + 1)]
        + lum[(y + 1) * w + (x - 1)] + 2 * lum[(y + 1) * w + x] + lum[(y + 1) * w + (x + 1)];
      edge[y * w + x] = Math.hypot(gx, gy);
    }
  }
  return edge;
}

function fillWaterSpeckHoles(waterBin, size, maxHoleFrac = 0.015) {
  const n = size * size;
  const maxHolePx = Math.max(16, Math.round(n * maxHoleFrac));
  const visited = new Uint8Array(n);
  const q = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (waterBin[i] || visited[i]) continue;
    let head = 0, tail = 0;
    q[tail++] = i;
    visited[i] = 1;
    let touchesBorder = false;
    while (head < tail) {
      const cur = q[head++];
      const x = cur % size, y = (cur - x) / size;
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) touchesBorder = true;
      if (x > 0 && !waterBin[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; q[tail++] = cur - 1; }
      if (x < size - 1 && !waterBin[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; q[tail++] = cur + 1; }
      if (y > 0 && !waterBin[cur - size] && !visited[cur - size]) { visited[cur - size] = 1; q[tail++] = cur - size; }
      if (y < size - 1 && !waterBin[cur + size] && !visited[cur + size]) { visited[cur + size] = 1; q[tail++] = cur + size; }
    }
    if (!touchesBorder && tail <= maxHolePx) {
      for (let k = 0; k < tail; k++) waterBin[q[k]] = 1;
    }
  }
}

function sampleBlueRippledWater(gx, gy, shoreAlpha) {
  // Smooth low-frequency depth gradient (no repeating dotted stipples that trigger pool/dock framing)
  const depth = Math.min(1, Math.max(0, (shoreAlpha - 0.45) / 0.55));
  let r, g, b;
  if (depth < 0.5) {
    const t = depth * 2;
    r = RIPPLE_WATER_PAL.shallow[0] * (1 - t) + RIPPLE_WATER_PAL.mid[0] * t;
    g = RIPPLE_WATER_PAL.shallow[1] * (1 - t) + RIPPLE_WATER_PAL.mid[1] * t;
    b = RIPPLE_WATER_PAL.shallow[2] * (1 - t) + RIPPLE_WATER_PAL.mid[2] * t;
  } else {
    const t = (depth - 0.5) * 2;
    r = RIPPLE_WATER_PAL.mid[0] * (1 - t) + RIPPLE_WATER_PAL.deep[0] * t;
    g = RIPPLE_WATER_PAL.mid[1] * (1 - t) + RIPPLE_WATER_PAL.deep[1] * t;
    b = RIPPLE_WATER_PAL.mid[2] * (1 - t) + RIPPLE_WATER_PAL.deep[2] * t;
  }
  const swell = (Math.sin(gx * 0.008 + gy * 0.014) + Math.cos(gx * 0.005 - gy * 0.011)) * 1.6;
  return [r + swell, g + swell, b + swell];
}

async function loadRawMaskTile(maskPm, x, y, size) {
  const tile = await maskPm.getZxy(14, x, y).catch(() => null);
  if (!tile || !tile.data) return null;
  const { data } = await sharp(Buffer.from(tile.data))
    .resize(size, size, { fit: "fill", kernel: "nearest" })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data;
}

async function rasterizeSvgMask(elements, vbX, vbY, vbSize, size) {
  if (!elements || elements.length === 0) return null;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vbX} ${vbY} ${vbSize} ${vbSize}">` +
    `<rect x="${vbX}" y="${vbY}" width="${vbSize}" height="${vbSize}" fill="#000000"/>${elements.join("")}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).resize(size, size, { fit: "fill" }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return data;
}

/**
 * Rasterize verified inland lakes/reservoirs (OSM largeWaterPaths ∩ satMask)
 * and verified polygon rivers (OSM water kind=river minus bridges, when >= 1.5%
 * of tile and >= 15% confirmed by satMask).
 */
async function buildVerifiedInlandWaterMask(vecPm, x14, y14, size, satMask) {
  let mvtBuf = null, crop = null;
  const r14 = await vecPm.getZxy(14, x14, y14).catch(() => null);
  if (r14?.data) mvtBuf = Buffer.from(r14.data);
  else {
    const r13 = await vecPm.getZxy(13, Math.floor(x14 / 2), Math.floor(y14 / 2)).catch(() => null);
    if (r13?.data) { mvtBuf = Buffer.from(r13.data); crop = { qx: x14 % 2, qy: y14 % 2, div: 2 }; }
    else {
      const r12 = await vecPm.getZxy(12, Math.floor(x14 / 4), Math.floor(y14 / 4)).catch(() => null);
      if (r12?.data) { mvtBuf = Buffer.from(r12.data); crop = { qx: x14 % 4, qy: y14 % 4, div: 4 }; }
    }
  }
  if (!mvtBuf) return null;
  if (mvtBuf[0] === 0x1f && mvtBuf[1] === 0x8b) mvtBuf = zlib.gunzipSync(mvtBuf);

  const { extent, largeWaterPaths, bridges } = decodeWaterAndBridgesFromMvt(mvtBuf);
  const riverPaths = [];
  let pos = 0;
  while (pos < mvtBuf.length) {
    const tag = readVarint(mvtBuf, pos); pos = tag.pos;
    const fn = tag.val >>> 3, wt = tag.val & 7;
    if (fn === 3 && wt === 2) {
      const len = readVarint(mvtBuf, pos);
      const end = len.pos + len.val;
      const layer = parseLayer(mvtBuf, len.pos, end);
      if (layer.name === "water") {
        for (const [s, e] of layer.featureSlices) {
          let f; try { f = parseFeature(mvtBuf, s, e, layer.keys, layer.values); } catch { continue; }
          if (f.geomType === 3 && f.geomStart >= 0 && (f.props.kind === "river" || f.props.kind_detail === "river")) {
            riverPaths.push(decodeGeometryPath(mvtBuf, f.geomStart, f.geomEnd, true));
          }
        }
      }
      pos = end;
    } else pos = skipField(mvtBuf, pos, wt);
  }
  if ((!largeWaterPaths || largeWaterPaths.length === 0) && riverPaths.length === 0) return null;

  const vbSize = crop ? extent / crop.div : extent;
  const vbX = crop ? crop.qx * vbSize : 0;
  const vbY = crop ? crop.qy * vbSize : 0;
  const pxToMvt = vbSize / size;

  const [lakeRaw, riverRaw, bridgeRaw] = await Promise.all([
    rasterizeSvgMask((largeWaterPaths || []).map((d) => `<path fill="#ffffff" fill-rule="evenodd" d="${d}"/>`), vbX, vbY, vbSize, size),
    rasterizeSvgMask(riverPaths.map((d) => `<path fill="#ffffff" fill-rule="evenodd" d="${d}"/>`), vbX, vbY, vbSize, size),
    rasterizeSvgMask((bridges || []).map((b) => `<path fill="none" stroke="#ffffff" stroke-width="${(b.width * pxToMvt).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" d="${b.d}"/>`), vbX, vbY, vbSize, size),
  ]);

  const out = new Uint8Array(size * size);
  let lakeCount = 0;
  if (lakeRaw) {
    for (let i = 0; i < out.length; i++) {
      if (lakeRaw[i] >= 128 && satMask[i] === 1 && (!bridgeRaw || bridgeRaw[i] < 128)) {
        out[i] = 1;
        lakeCount++;
      }
    }
    if (lakeCount / out.length < 0.015) {
      out.fill(0);
      lakeCount = 0;
    }
  }

  let riverCount = 0;
  if (riverRaw) {
    let totalRiver = 0, satConfirmed = 0;
    for (let i = 0; i < out.length; i++) {
      if (riverRaw[i] >= 128 && (!bridgeRaw || bridgeRaw[i] < 128)) {
        totalRiver++;
        if (satMask[i] === 1) satConfirmed++;
      }
    }
    if (totalRiver / out.length >= 0.015 && satConfirmed / Math.max(1, totalRiver) >= 0.15) {
      for (let i = 0; i < out.length; i++) {
        if (riverRaw[i] >= 128 && (!bridgeRaw || bridgeRaw[i] < 128) && !out[i]) {
          out[i] = 1;
          riverCount++;
        }
      }
    }
  }

  if (lakeCount === 0 && riverCount === 0) return null;
  return { mask: out, lakeFrac: lakeCount / out.length, riverFrac: riverCount / out.length };
}

function fail(msg) {
  console.error(`[patch-sat] ${msg}`);
  process.exit(2);
}

class Fd {
  constructor(fp) { this.fp = fp; this.fd = fs.openSync(fp, "r"); }
  getKey() { return this.fp; }
  async getBytes(offset, length) {
    const b = Buffer.allocUnsafe(length);
    const n = fs.readSync(this.fd, b, 0, length, offset);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) };
  }
}

function morph1D(mask, size, radius, isDilate) {
  if (radius <= 0) return mask;
  const tmp = new Uint8Array(size * size);
  const out = new Uint8Array(size * size);
  const target = isDilate ? 1 : 0;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      let hit = 0;
      const x0 = Math.max(0, x - radius), x1 = Math.min(size - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) { if (mask[row + kx] === target) { hit = 1; break; } }
      tmp[row + x] = isDilate ? hit : (hit ? 0 : 1);
    }
  }
  for (let y = 0; y < size; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(size - 1, y + radius);
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let ky = y0; ky <= y1; ky++) { if (tmp[ky * size + x] === target) { hit = 1; break; } }
      out[y * size + x] = isDilate ? hit : (hit ? 0 : 1);
    }
  }
  return out;
}

function boxBlurAlpha(mask, size, radius) {
  if (radius <= 0) {
    const out = new Float32Array(size * size);
    for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 1 : 0;
    return out;
  }
  const tmp = new Float32Array(size * size);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    let sum = 0, count = 0;
    for (let kx = 0; kx <= Math.min(size - 1, radius); kx++) { sum += mask[row + kx] ? 1 : 0; count++; }
    for (let x = 0; x < size; x++) {
      tmp[row + x] = sum / count;
      const addX = x + radius + 1, subX = x - radius;
      if (addX < size) { sum += mask[row + addX] ? 1 : 0; count++; }
      if (subX >= 0) { sum -= mask[row + subX] ? 1 : 0; count--; }
    }
  }
  for (let x = 0; x < size; x++) {
    let sum = 0, count = 0;
    for (let ky = 0; ky <= Math.min(size - 1, radius); ky++) { sum += tmp[ky * size + x]; count++; }
    for (let y = 0; y < size; y++) {
      out[y * size + x] = sum / count;
      const addY = y + radius + 1, subY = y - radius;
      if (addY < size) { sum += tmp[addY * size + x]; count++; }
      if (subY >= 0) { sum -= tmp[subY * size + x]; count--; }
    }
  }
  return out;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function parseCoords(job) {
  const m = /(?:z)?14\/(\d+)\/(\d+)/.exec(job.tileId || "");
  if (m) return { x: Number(m[1]), y: Number(m[2]) };
  const f = /z14-(\d+)-(\d+)-/.exec(job.saveAs || job.satFile || "");
  return f ? { x: Number(f[1]), y: Number(f[2]) } : null;
}

function resolveRawSatPath(rawRoot, job, coords) {
  const city = (job.city || "hongkong").toLowerCase();
  const candidates = [
    job.satFile ? path.join(rawRoot, job.satFile) : null,
    coords ? path.join(rawRoot, `${city}-z14-${coords.x}-${coords.y}-original-satellite.jpg`) : null,
    coords ? path.join(rawRoot, `${city}-z14-${coords.x}-${coords.y}-satellite-ref.jpg`) : null,
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const JOBS_PATH = process.env.JOBS_PATH ? path.resolve(process.env.JOBS_PATH) : "";
const RAW_SAT_ROOT = process.env.RAW_SAT_ROOT ? path.resolve(process.env.RAW_SAT_ROOT) : (process.env.SAT_ROOT ? path.resolve(process.env.SAT_ROOT) : "");
const SAT_ROOT = process.env.SAT_ROOT ? path.resolve(process.env.SAT_ROOT) : RAW_SAT_ROOT;
const PATCH_SAT_OUT = process.env.PATCH_SAT_OUT ? path.resolve(process.env.PATCH_SAT_OUT) : "";
const PREFLIGHT_PATH = process.env.PREFLIGHT_PATH ? path.resolve(process.env.PREFLIGHT_PATH) : "";
const VECTOR_PM = process.env.VECTOR_PM || process.env.VECTOR_PMTILES || process.env.VECTOR_PM_PATH || "";
const MASK_PM = process.env.SATELLITE_WATER_MASK_PM || process.env.SATELLITE_WATER_MASK_PMTILES || "";
const SIZE = Number(process.env.SIZE || 1024);

if (!JOBS_PATH || !fs.existsSync(JOBS_PATH)) fail(`JOBS_PATH not found: ${JOBS_PATH || "(unset)"}`);
if (!RAW_SAT_ROOT || !fs.existsSync(RAW_SAT_ROOT)) fail(`RAW_SAT_ROOT not found: ${RAW_SAT_ROOT || "(unset)"}`);
if (!PATCH_SAT_OUT) fail("PATCH_SAT_OUT is required");
if (PATCH_SAT_OUT === RAW_SAT_ROOT || PATCH_SAT_OUT === SAT_ROOT) {
  fail("PATCH_SAT_OUT must differ from RAW_SAT_ROOT and SAT_ROOT (raw satellite is read-only)");
}
if (!VECTOR_PM || !fs.existsSync(VECTOR_PM)) fail(`VECTOR_PM missing: ${VECTOR_PM || "(unset)"}`);
if (!MASK_PM || !fs.existsSync(MASK_PM)) fail(`SATELLITE_WATER_MASK_PM missing: ${MASK_PM || "(unset)"}`);

const jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));
if (!Array.isArray(jobs) || !jobs.length) fail(`empty jobs file: ${JOBS_PATH}`);

const pfMap = new Map();
if (PREFLIGHT_PATH && fs.existsSync(PREFLIGHT_PATH)) {
  const pf = JSON.parse(fs.readFileSync(PREFLIGHT_PATH, "utf8"));
  for (const c of pf.cells || []) {
    if (c.tileId) pfMap.set(String(c.tileId).replace(/^z/, ""), c);
    if (c.saveAs) pfMap.set(c.saveAs, c);
  }
}

const vecPm = new PMTiles(new Fd(VECTOR_PM));
const maskPm = new PMTiles(new Fd(MASK_PM));
await vecPm.getHeader();
await maskPm.getHeader();

fs.mkdirSync(PATCH_SAT_OUT, { recursive: true });
const gammaLut = new Uint8Array(256);
for (let v = 0; v < 256; v++) gammaLut[v] = Math.round(255 * Math.pow(v / 255, 0.78));

let patched = 0, copied = 0, maskMismatch = 0;
const reportTiles = [];

for (const job of jobs) {
  const coords = parseCoords(job);
  if (!coords) fail(`cannot parse coords for ${job.tileId || job.saveAs}`);
  const rawPath = resolveRawSatPath(RAW_SAT_ROOT, job, coords);
  if (!rawPath) fail(`raw satellite tile not found in ${RAW_SAT_ROOT} for ${job.tileId}`);
  const outName = job.satFile || `${(job.city || "hongkong").toLowerCase()}-z14-${coords.x}-${coords.y}-satellite-ref.jpg`;
  const outPath = path.join(PATCH_SAT_OUT, outName);

  const rawBuf = fs.readFileSync(rawPath);
  const rawMaskVals = await loadRawMaskTile(maskPm, coords.x, coords.y, SIZE);
  const satMask = rawMaskVals ? (() => {
    const m = new Uint8Array(SIZE * SIZE);
    for (let i = 0; i < m.length; i++) m[i] = rawMaskVals[i] >= 128 ? 1 : 0;
    return m;
  })() : await loadSatelliteMaskAt(maskPm, coords.x, coords.y, SIZE);
  if (!satMask) {
    await sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).jpeg({ quality: 92 }).toFile(outPath);
    copied++;
    reportTiles.push({ tileId: job.tileId, outName, status: "no-satellite-mask-tile", waterFrac: 0, mudflatFrac: 0, forestFrac: 0 });
    continue;
  }

  const lfw = await buildZ14LandForestWaterMasks({
    vecPm, x14: coords.x, y14: coords.y, size: SIZE,
    satelliteMask: satMask, verifiedSatellite: true,
    includeBuilt: false, includeGrassScrubSand: false,
  });
  const classMask = lfw && lfw.classMask;
  if (!classMask || classMask.length !== SIZE * SIZE) {
    await sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).jpeg({ quality: 92 }).toFile(outPath);
    copied++;
    reportTiles.push({ tileId: job.tileId, outName, status: "mask-build-failed", waterFrac: 0, mudflatFrac: 0, forestFrac: 0 });
    continue;
  }

  const waterBin = new Uint8Array(SIZE * SIZE);
  const mudflatBin = new Uint8Array(SIZE * SIZE);
  const forestBin = new Uint8Array(SIZE * SIZE);
  let waterPx = 0, mudflatPx = 0, forestPx = 0;
  for (let i = 0; i < classMask.length; i++) {
    if (classMask[i] === LFW_CLASSES.WATER) {
      waterBin[i] = 1;
      waterPx++;
      if (rawMaskVals && rawMaskVals[i] < 224) {
        mudflatBin[i] = 1;
        mudflatPx++;
      }
    } else if (classMask[i] === LFW_CLASSES.FOREST) {
      forestBin[i] = 1;
      forestPx++;
    }
  }
  const waterFrac = waterPx / classMask.length;
  const mudflatFrac = mudflatPx / classMask.length;
  const forestFrac = forestPx / classMask.length;

  const pfCell = pfMap.get(`14/${coords.x}/${coords.y}`) || pfMap.get(job.saveAs);
  let delta = 0;
  if (pfCell && pfCell.waterFractionVerified === true) {
    delta = Math.abs(waterFrac - (Number(pfCell.waterFraction) || 0));
    if (delta > WATER_COMPOSITE_MASK_DELTA) {
      maskMismatch++;
      await sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).jpeg({ quality: 92 }).toFile(outPath);
      copied++;
      reportTiles.push({ tileId: job.tileId, outName, status: "mask-mismatch", delta: +delta.toFixed(4), waterFrac: +waterFrac.toFixed(4), lakeFrac: 0, riverFrac: 0, forestFrac: +forestFrac.toFixed(4) });
      continue;
    }
  }

  // Pass 1c: verified inland lakes/reservoirs + polygon rivers (minus bridges)
  const inland = await buildVerifiedInlandWaterMask(vecPm, coords.x, coords.y, SIZE, satMask);
  let lakeFrac = 0, riverFrac = 0;
  if (inland) {
    lakeFrac = inland.lakeFrac;
    riverFrac = inland.riverFrac;
    for (let i = 0; i < inland.mask.length; i++) {
      if (inland.mask[i] && !waterBin[i]) {
        waterBin[i] = 1;
        waterPx++;
        if (forestBin[i]) { forestBin[i] = 0; forestPx--; }
      }
    }
  }

  if (waterPx === 0 && forestPx === 0) {
    await sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).jpeg({ quality: 92 }).toFile(outPath);
    copied++;
    reportTiles.push({ tileId: job.tileId, outName, status: "unchanged-dry-urban", delta: +delta.toFixed(4), waterFrac: 0, lakeFrac: 0, riverFrac: 0, forestFrac: 0 });
    continue;
  }

  const [{ data: rgb }, { data: smoothRgb }, { data: cleanUrbanRgb }] = await Promise.all([
    sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).blur(8).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(rawBuf).resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" }).median(3).clahe({ width: 16, height: 16, maxSlope: 3 }).sharpen({ sigma: 1.0, m1: 1.2, m2: 2.0 }).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const urbanEdges = computeSobelEdges(cleanUrbanRgb, SIZE, SIZE);

  if (waterPx > 0) fillWaterSpeckHoles(waterBin, SIZE);

  // Pass 1: Style-Aligned smooth blue water + natural concrete seawall strip
  const wAlpha = waterPx > 0
    ? boxBlurAlpha(morph1D(morph1D(morph1D(waterBin, SIZE, 2, true), SIZE, 2, false), SIZE, 2, false), SIZE, 3)
    : null;
  const shoreAlpha = waterPx > 0 ? boxBlurAlpha(waterBin, SIZE, Math.max(3, Math.round(SIZE / 42))) : null;
  // Pass 2: Morphologically close dark forest holes + mottled broadleaf canopy with soft feathered border
  if (forestPx > 0) {
    const fClosed = morph1D(morph1D(forestBin, SIZE, 6, true), SIZE, 6, false);
    for (let i = 0; i < classMask.length; i++) {
      if (fClosed[i] && !waterBin[i]) forestBin[i] = 1;
    }
  }
  const fAlpha = forestPx > 0 ? boxBlurAlpha(forestBin, SIZE, 5) : null;
  const forestTex = forestPx > 0 ? buildForestCanopyTexture(SIZE, SIZE, (coords.x * 73856093) ^ (coords.y * 19349663) ^ 42) : null;
  const rSeawall = Math.max(2, Math.round((SIZE * 3) / 512));
  const seawallBin = new Uint8Array(classMask.length);
  const seawallHalo = new Uint8Array(classMask.length);
  if (waterPx > 0) {
    const wDilated = morph1D(waterBin, SIZE, rSeawall, true);
    const wHalo = morph1D(waterBin, SIZE, rSeawall + 2, true);
    for (let i = 0; i < classMask.length; i++) {
      if (wDilated[i] && !waterBin[i]) seawallBin[i] = 1;
      if (wHalo[i] && !waterBin[i]) seawallHalo[i] = 1;
    }
  }

  const out = Buffer.from(cleanUrbanRgb);
  for (let i = 0; i < classMask.length; i++) {
    const p = i * 3;
    const wA = wAlpha ? wAlpha[i] : 0;
    const fA = fAlpha ? fAlpha[i] : 0;
    if (wA > 0.005) {
      // Overwrite 100% of water mask with smooth procedural water (zero raw boat/debris speck bleed-through)
      const k = wA;
      const px = i % SIZE, py = (i - px) / SIZE;
      const gx = (coords.x * SIZE + px) * (1024 / SIZE);
      const gy = (coords.y * SIZE + py) * (1024 / SIZE);
      const [tR, tG, tB] = sampleBlueRippledWater(gx, gy, shoreAlpha ? shoreAlpha[i] : 1);
      out[p] = clampByte(cleanUrbanRgb[p] * (1 - k) + tR * k);
      out[p + 1] = clampByte(cleanUrbanRgb[p + 1] * (1 - k) + tG * k);
      out[p + 2] = clampByte(cleanUrbanRgb[p + 2] * (1 - k) + tB * k);
    } else if (fA > 0.005) {
      const k = 0.72 * fA;
      const smL = (0.299 * smoothRgb[p] + 0.587 * smoothRgb[p + 1] + 0.114 * smoothRgb[p + 2]) / 255;
      const pxL = (0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2]) / 255;
      const detail = (pxL - smL) * 1.05;
      const fScale = Math.max(0.78, Math.min(1.22, 0.96 + 0.14 * smL + detail));
      out[p] = clampByte(cleanUrbanRgb[p] * (1 - k) + forestTex[p] * fScale * k);
      out[p + 1] = clampByte(cleanUrbanRgb[p + 1] * (1 - k) + forestTex[p + 1] * fScale * k);
      out[p + 2] = clampByte(cleanUrbanRgb[p + 2] * (1 - k) + forestTex[p + 2] * fScale * k);
    } else {
      const maxC = Math.max(out[p], out[p + 1], out[p + 2]);
      const lum = 0.299 * out[p] + 0.587 * out[p + 1] + 0.114 * out[p + 2];
      if (maxC < 90) {
        const dk = 0.42;
        out[p] = clampByte(out[p] * (1 - dk) + 85 * dk);
        out[p + 1] = clampByte(out[p + 1] * (1 - dk) + 95 * dk);
        out[p + 2] = clampByte(out[p + 2] * (1 - dk) + 65 * dk);
      } else if (lum > 110) {
        out[p] = clampByte(out[p] * 1.08);
        out[p + 1] = clampByte(out[p + 1] * 1.08);
        out[p + 2] = clampByte(out[p + 2] * 1.08);
      }
      if (!seawallHalo[i]) {
        out[p] = clampByte(out[p] + 8);
        out[p + 2] = clampByte(out[p + 2] - 5);
      }
      if (!seawallHalo[i] && urbanEdges[i] > 55) {
        const ek = Math.min(0.28, ((urbanEdges[i] - 55) / 180) * 0.28);
        out[p] = clampByte(out[p] * (1 - ek) + 42 * ek);
        out[p + 1] = clampByte(out[p + 1] * (1 - ek) + 42 * ek);
        out[p + 2] = clampByte(out[p + 2] * (1 - ek) + 42 * ek);
      }
    }
    if (seawallBin[i]) {
      const sk = 0.88;
      out[p] = clampByte(cleanUrbanRgb[p] * (1 - sk) + SEAWALL_RGB[0] * sk);
      out[p + 1] = clampByte(cleanUrbanRgb[p + 1] * (1 - sk) + SEAWALL_RGB[1] * sk);
      out[p + 2] = clampByte(cleanUrbanRgb[p + 2] * (1 - sk) + SEAWALL_RGB[2] * sk);
    }
  }

  await sharp(out, { raw: { width: SIZE, height: SIZE, channels: 3 } }).jpeg({ quality: 92 }).toFile(outPath);
  patched++;
  reportTiles.push({ tileId: job.tileId, outName, status: "patched", delta: +delta.toFixed(4), waterFrac: +waterFrac.toFixed(4), mudflatFrac: +mudflatFrac.toFixed(4), lakeFrac: +lakeFrac.toFixed(4), riverFrac: +riverFrac.toFixed(4), forestFrac: +forestFrac.toFixed(4) });
}

const report = {
  generatedAt: new Date().toISOString(),
  rawSatRoot: RAW_SAT_ROOT,
  patchSatOut: PATCH_SAT_OUT,
  size: SIZE,
  summary: { total: jobs.length, patched, copied, maskMismatch },
  tiles: reportTiles,
};
fs.writeFileSync(path.join(PATCH_SAT_OUT, "patch-satellite-report.json"), JSON.stringify(report, null, 2));
console.log(`[patch-sat] total=${jobs.length} patched=${patched} copied=${copied} maskMismatch=${maskMismatch} out=${PATCH_SAT_OUT}`);
if (maskMismatch > 0) process.exit(1);
