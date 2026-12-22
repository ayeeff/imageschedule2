import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { PMTiles, tileIdToZxy } from "pmtiles";

export const MIN_PATCHED_WATER_TILES = 3;
export const MIN_PATCHED_FOREST_TILES = 3;
export const MIN_PATCHED_AIR_TILES = 0;

const DEEP_BLUE_WATER_COLOR = [22, 74, 122]; // #164a7a (unified deep & shallow water patch)
const TEAL_WATER_COLOR = [43, 122, 140];     // #2b7a8c (legacy v6 teal water patch)
const FOREST_COLOR = [45, 138, 62];          // #2d8a3e (marked green forest canopy patch)
const AIR_COLOR = [196, 220, 240];           // #c4dcf0 (uniform clear sky / air-void patch)
const COLOR_TOL = 24;
const MIN_WATER_FRAC = 0.05;
const MIN_FOREST_FRAC = 0.05;
const MIN_AIR_FRAC = 0.05;
const MIN_RAW_DIFF_FRAC = 0.03;
const MAX_PATCH_COLOR_STDDEV = 14;

class DiskSource {
  constructor(file) {
    this.file = file;
  }
  getKey() {
    return this.file;
  }
  async getBytes(offset, length) {
    const fh = await fs.promises.open(this.file, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) };
    } finally {
      await fh.close();
    }
  }
}

function parseTileId(tileId) {
  const m = String(tileId || "").match(/^z?(\d+)\/(\d+)\/(\d+)$/);
  if (!m) return null;
  return { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
}

function bucketStdDev(count, sumR, sumG, sumB, sumR2, sumG2, sumB2) {
  if (count <= 0) return Infinity;
  const vr = Math.max(0, sumR2 / count - (sumR / count) ** 2);
  const vg = Math.max(0, sumG2 / count - (sumG / count) ** 2);
  const vb = Math.max(0, sumB2 / count - (sumB / count) ** 2);
  return Math.sqrt((vr + vg + vb) / 3);
}

async function analyzeTileBuffer(buf, rawBuf = null) {
  const { data, info } = await sharp(buf)
    .resize(128, 128, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const n = info.width * info.height;
  let rawData = null;
  if (rawBuf) {
    rawData = await sharp(rawBuf)
      .resize(128, 128, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer();
  }

  let seaMatch = 0;
  let mudMatch = 0;
  let forestMatch = 0;
  let airMatch = 0;
  let diffPx = 0;
  let sr = 0, sg = 0, sb = 0, sr2 = 0, sg2 = 0, sb2 = 0;
  let mr = 0, mg = 0, mb = 0, mr2 = 0, mg2 = 0, mb2 = 0;
  let fr = 0, fg = 0, fb = 0, fr2 = 0, fg2 = 0, fb2 = 0;
  let ar = 0, ag = 0, ab = 0, ar2 = 0, ag2 = 0, ab2 = 0;

  for (let i = 0; i < n; i++) {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];

    const isDeepBlue =
      b > r + 40 &&
      b > g + 20 &&
      Math.abs(r - DEEP_BLUE_WATER_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - DEEP_BLUE_WATER_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - DEEP_BLUE_WATER_COLOR[2]) <= COLOR_TOL;
    const isTeal =
      b > r + 45 &&
      g > r + 40 &&
      Math.abs(r - TEAL_WATER_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - TEAL_WATER_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - TEAL_WATER_COLOR[2]) <= COLOR_TOL;
    const isSea = isDeepBlue || isTeal;
    const isMud = false;
    const isForest =
      g > r + 40 &&
      g > b + 35 &&
      Math.abs(r - FOREST_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - FOREST_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - FOREST_COLOR[2]) <= COLOR_TOL;
    const isAir =
      b >= r + 10 &&
      Math.abs(r - AIR_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - AIR_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - AIR_COLOR[2]) <= COLOR_TOL;

    if (isSea) {
      seaMatch++;
      sr += r; sg += g; sb += b;
      sr2 += r * r; sg2 += g * g; sb2 += b * b;
    } else if (isMud) {
      mudMatch++;
      mr += r; mg += g; mb += b;
      mr2 += r * r; mg2 += g * g; mb2 += b * b;
    } else if (isForest) {
      forestMatch++;
      fr += r; fg += g; fb += b;
      fr2 += r * r; fg2 += g * g; fb2 += b * b;
    } else if (isAir) {
      airMatch++;
      ar += r; ag += g; ab += b;
      ar2 += r * r; ag2 += g * g; ab2 += b * b;
    }

    if (rawData) {
      const l1 =
        Math.abs(r - rawData[i * 3]) +
        Math.abs(g - rawData[i * 3 + 1]) +
        Math.abs(b - rawData[i * 3 + 2]);
      if (l1 > 30) diffPx++;
    }
  }

  const waterFrac = (seaMatch + mudMatch) / n;
  const forestFrac = forestMatch / n;
  const airFrac = airMatch / n;
  const diffFrac = rawData ? diffPx / n : null;

  let isPatchedWater = false;
  let waterStdDev = null;
  if (waterFrac >= MIN_WATER_FRAC) {
    if (rawData) {
      isPatchedWater = diffFrac >= MIN_RAW_DIFF_FRAC;
    } else {
      waterStdDev = +(
        seaMatch >= mudMatch
          ? bucketStdDev(seaMatch, sr, sg, sb, sr2, sg2, sb2)
          : bucketStdDev(mudMatch, mr, mg, mb, mr2, mg2, mb2)
      ).toFixed(2);
      isPatchedWater = waterStdDev < MAX_PATCH_COLOR_STDDEV;
    }
  }

  let isPatchedForest = false;
  let forestStdDev = null;
  if (forestFrac >= MIN_FOREST_FRAC) {
    if (rawData) {
      isPatchedForest = diffFrac >= MIN_RAW_DIFF_FRAC;
    } else {
      forestStdDev = +bucketStdDev(forestMatch, fr, fg, fb, fr2, fg2, fb2).toFixed(2);
      isPatchedForest = forestStdDev < MAX_PATCH_COLOR_STDDEV;
    }
  }

  let isPatchedAir = false;
  let airStdDev = null;
  if (airFrac >= MIN_AIR_FRAC) {
    if (rawData) {
      isPatchedAir = diffFrac >= MIN_RAW_DIFF_FRAC;
    } else {
      airStdDev = +bucketStdDev(airMatch, ar, ag, ab, ar2, ag2, ab2).toFixed(2);
      isPatchedAir = airStdDev < MAX_PATCH_COLOR_STDDEV;
    }
  }

  return {
    isPatchedWater,
    isPatchedForest,
    isPatchedAir,
    waterFrac,
    seaFrac: seaMatch / n,
    mudFrac: mudMatch / n,
    forestFrac,
    airFrac,
    diffFrac,
    waterStdDev,
    forestStdDev,
    airStdDev,
  };
}

function findRawFileForTile(rawSatRoot, job, z, x, y) {
  if (!rawSatRoot || !fs.existsSync(rawSatRoot)) return null;
  if (job?.satFile) {
    const p = path.join(rawSatRoot, path.basename(job.satFile));
    if (fs.existsSync(p)) return p;
  }
  const city = String(job?.city || "").toLowerCase();
  if (city) {
    const p = path.join(rawSatRoot, `${city}-z${z}-${x}-${y}-satellite-ref.jpg`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Sample satellite imagery from a patched PMTiles archive or directory until at
 * least `minPatched` (default 3) confirmed water-patched tiles AND `minPatchedForest`
 * (default 3) confirmed forest-patched tiles are found.
 * Fails closed (`ok: false`) if fewer than the required counts are found.
 */
export async function verifyPatchedWaterTiles({
  patchedPmtiles = "",
  patchedSatRoot = "",
  rawSatRoot = "",
  jobs = [],
  minPatched = MIN_PATCHED_WATER_TILES,
  minPatchedForest = MIN_PATCHED_FOREST_TILES,
  minPatchedAir = MIN_PATCHED_AIR_TILES,
} = {}) {
  const minReq = Math.max(0, Number(minPatched) ?? MIN_PATCHED_WATER_TILES);
  const minForestReq = Math.max(0, Number(minPatchedForest) ?? MIN_PATCHED_FOREST_TILES);
  const minAirReq = Math.max(0, Number(minPatchedAir) ?? MIN_PATCHED_AIR_TILES);
  const found = [];
  const foundForest = [];
  const foundAir = [];
  let checked = 0;

  const doneSampling = () =>
    found.length >= minReq && foundForest.length >= minForestReq && foundAir.length >= minAirReq;

  if (patchedPmtiles) {
    const pmPath = path.resolve(patchedPmtiles);
    if (!fs.existsSync(pmPath)) {
      return {
        ok: false,
        source: pmPath,
        checked: 0,
        found,
        foundForest,
        foundAir,
        minPatched: minReq,
        minPatchedForest: minForestReq,
        minPatchedAir: minAirReq,
        reason: `patched PMTiles not found: ${pmPath}`,
      };
    }
    const pm = new PMTiles(new DiskSource(pmPath));
    const h = await pm.getHeader();
    const seen = new Set();

    const inspectZxy = async (z, x, y, job = null) => {
      if (doneSampling()) return;
      const key = `${z}/${x}/${y}`;
      if (seen.has(key)) return;
      seen.add(key);
      const t = await pm.getZxy(z, x, y).catch(() => null);
      if (!t?.data) return;
      checked++;
      const rawPath = findRawFileForTile(rawSatRoot, job, z, x, y);
      const rawBuf = rawPath ? await fs.promises.readFile(rawPath) : null;
      const m = await analyzeTileBuffer(Buffer.from(t.data), rawBuf);
      if (m.isPatchedWater && found.length < minReq) {
        found.push({
          tileId: `z${z}/${x}/${y}`,
          waterFrac: +m.waterFrac.toFixed(3),
          seaFrac: +m.seaFrac.toFixed(3),
          mudFrac: +m.mudFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.waterStdDev }),
        });
      }
      if (m.isPatchedForest && foundForest.length < minForestReq) {
        foundForest.push({
          tileId: `z${z}/${x}/${y}`,
          forestFrac: +m.forestFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.forestStdDev }),
        });
      }
      if (m.isPatchedAir && foundAir.length < minAirReq) {
        foundAir.push({
          tileId: `z${z}/${x}/${y}`,
          airFrac: +m.airFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.airStdDev }),
        });
      }
    };

    for (const job of Array.isArray(jobs) ? jobs : []) {
      if (doneSampling()) break;
      const c = parseTileId(job.tileId);
      if (c) await inspectZxy(c.z, c.x, c.y, job);
    }

    if (!doneSampling()) {
      const walk = async (dirOffset, dirLen) => {
        if (doneSampling()) return;
        const entries = await pm.cache.getDirectory(pm.source, dirOffset, dirLen, h);
        for (const e of entries) {
          if (doneSampling()) break;
          if (e.runLength === 0) {
            await walk(h.leafDirectoryOffset + e.offset, e.length);
          } else {
            for (let i = 0; i < e.runLength; i++) {
              if (doneSampling()) break;
              const [z, x, y] = tileIdToZxy(e.tileId + i);
              if (z === 14) await inspectZxy(z, x, y);
            }
          }
        }
      };
      await walk(h.rootDirectoryOffset, h.rootDirectoryLength);
    }

    return {
      ok: found.length >= minReq && foundForest.length >= minForestReq && foundAir.length >= minAirReq,
      source: pmPath,
      checked,
      found,
      foundForest,
      foundAir,
      minPatched: minReq,
      minPatchedForest: minForestReq,
      minPatchedAir: minAirReq,
    };
  }

  if (patchedSatRoot) {
    const dir = path.resolve(patchedSatRoot);
    if (!fs.existsSync(dir)) {
      return {
        ok: false,
        source: dir,
        checked: 0,
        found,
        foundForest,
        foundAir,
        minPatched: minReq,
        minPatchedForest: minForestReq,
        minPatchedAir: minAirReq,
        reason: `patched satellite dir not found: ${dir}`,
      };
    }
    const compareRaw = rawSatRoot && path.resolve(rawSatRoot) !== dir ? path.resolve(rawSatRoot) : "";
    const candidates = [];
    const seenFiles = new Set();
    for (const job of Array.isArray(jobs) ? jobs : []) {
      if (job?.satFile) {
        const name = path.basename(job.satFile);
        if (!seenFiles.has(name) && fs.existsSync(path.join(dir, name))) {
          seenFiles.add(name);
          candidates.push({ name, tileId: job.tileId || name, job });
        }
      }
    }
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.isFile() && /\.(jpe?g|png|webp)$/i.test(ent.name) && !seenFiles.has(ent.name)) {
        seenFiles.add(ent.name);
        candidates.push({ name: ent.name, tileId: ent.name, job: null });
      }
    }

    for (const item of candidates) {
      if (doneSampling()) break;
      const p = path.join(dir, item.name);
      const buf = await fs.promises.readFile(p);
      let rawBuf = null;
      if (compareRaw) {
        const rp = path.join(compareRaw, item.name);
        if (fs.existsSync(rp)) rawBuf = await fs.promises.readFile(rp);
      }
      checked++;
      const m = await analyzeTileBuffer(buf, rawBuf);
      if (m.isPatchedWater && found.length < minReq) {
        found.push({
          tileId: item.tileId,
          file: item.name,
          waterFrac: +m.waterFrac.toFixed(3),
          seaFrac: +m.seaFrac.toFixed(3),
          mudFrac: +m.mudFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.waterStdDev }),
        });
      }
      if (m.isPatchedForest && foundForest.length < minForestReq) {
        foundForest.push({
          tileId: item.tileId,
          file: item.name,
          forestFrac: +m.forestFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.forestStdDev }),
        });
      }
      if (m.isPatchedAir && foundAir.length < minAirReq) {
        foundAir.push({
          tileId: item.tileId,
          file: item.name,
          airFrac: +m.airFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.airStdDev }),
        });
      }
    }

    return {
      ok: found.length >= minReq && foundForest.length >= minForestReq && foundAir.length >= minAirReq,
      source: dir,
      checked,
      found,
      foundForest,
      foundAir,
      minPatched: minReq,
      minPatchedForest: minForestReq,
      minPatchedAir: minAirReq,
    };
  }

  return {
    ok: false,
    source: "(none)",
    checked: 0,
    found,
    foundForest,
    foundAir,
    minPatched: minReq,
    minPatchedForest: minForestReq,
    minPatchedAir: minAirReq,
    reason: "neither PATCHED_SAT_PMTILES nor PATCHED_SAT_ROOT supplied",
  };
}

export const verifyPatchedSatelliteTiles = verifyPatchedWaterTiles;
