import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { PMTiles, tileIdToZxy } from "pmtiles";

export const MIN_PATCHED_WATER_TILES = 3;

const SEA_COLOR = [43, 122, 140];   // #2b7a8c (open sea / lake / river water patch)
const MUD_COLOR = [138, 115, 86];   // #8a7356 (shallow brown-green mudflat water patch)
const COLOR_TOL = 18;
const MIN_WATER_FRAC = 0.05;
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
  let diffPx = 0;
  let sr = 0, sg = 0, sb = 0, sr2 = 0, sg2 = 0, sb2 = 0;
  let mr = 0, mg = 0, mb = 0, mr2 = 0, mg2 = 0, mb2 = 0;

  for (let i = 0; i < n; i++) {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];

    const isSea =
      Math.abs(r - SEA_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - SEA_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - SEA_COLOR[2]) <= COLOR_TOL;
    const isMud =
      Math.abs(r - MUD_COLOR[0]) <= COLOR_TOL &&
      Math.abs(g - MUD_COLOR[1]) <= COLOR_TOL &&
      Math.abs(b - MUD_COLOR[2]) <= COLOR_TOL;

    if (isSea) {
      seaMatch++;
      sr += r; sg += g; sb += b;
      sr2 += r * r; sg2 += g * g; sb2 += b * b;
    } else if (isMud) {
      mudMatch++;
      mr += r; mg += g; mb += b;
      mr2 += r * r; mg2 += g * g; mb2 += b * b;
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
  if (waterFrac < MIN_WATER_FRAC) {
    return { isPatchedWater: false, waterFrac, seaFrac: seaMatch / n, mudFrac: mudMatch / n, diffFrac: rawData ? diffPx / n : null };
  }

  if (rawData) {
    const diffFrac = diffPx / n;
    return {
      isPatchedWater: diffFrac >= MIN_RAW_DIFF_FRAC,
      waterFrac,
      seaFrac: seaMatch / n,
      mudFrac: mudMatch / n,
      diffFrac,
    };
  }

  const domStdDev = seaMatch >= mudMatch
    ? bucketStdDev(seaMatch, sr, sg, sb, sr2, sg2, sb2)
    : bucketStdDev(mudMatch, mr, mg, mb, mr2, mg2, mb2);
  return {
    isPatchedWater: domStdDev < MAX_PATCH_COLOR_STDDEV,
    waterFrac,
    seaFrac: seaMatch / n,
    mudFrac: mudMatch / n,
    diffFrac: null,
    stdDev: +domStdDev.toFixed(2),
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
 * least `minPatched` (default 3) confirmed water-patched tiles are found.
 * Fails closed (`ok: false`) if fewer than `minPatched` are found.
 */
export async function verifyPatchedWaterTiles({
  patchedPmtiles = "",
  patchedSatRoot = "",
  rawSatRoot = "",
  jobs = [],
  minPatched = MIN_PATCHED_WATER_TILES,
} = {}) {
  const minReq = Math.max(1, Number(minPatched) || MIN_PATCHED_WATER_TILES);
  const found = [];
  let checked = 0;

  if (patchedPmtiles) {
    const pmPath = path.resolve(patchedPmtiles);
    if (!fs.existsSync(pmPath)) {
      return { ok: false, source: pmPath, checked: 0, found, minPatched: minReq, reason: `patched PMTiles not found: ${pmPath}` };
    }
    const pm = new PMTiles(new DiskSource(pmPath));
    const h = await pm.getHeader();
    const seen = new Set();

    const inspectZxy = async (z, x, y, job = null) => {
      if (found.length >= minReq) return;
      const key = `${z}/${x}/${y}`;
      if (seen.has(key)) return;
      seen.add(key);
      const t = await pm.getZxy(z, x, y).catch(() => null);
      if (!t?.data) return;
      checked++;
      const rawPath = findRawFileForTile(rawSatRoot, job, z, x, y);
      const rawBuf = rawPath ? await fs.promises.readFile(rawPath) : null;
      const m = await analyzeTileBuffer(Buffer.from(t.data), rawBuf);
      if (m.isPatchedWater) {
        found.push({
          tileId: `z${z}/${x}/${y}`,
          waterFrac: +m.waterFrac.toFixed(3),
          seaFrac: +m.seaFrac.toFixed(3),
          mudFrac: +m.mudFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.stdDev }),
        });
      }
    };

    for (const job of Array.isArray(jobs) ? jobs : []) {
      if (found.length >= minReq) break;
      const c = parseTileId(job.tileId);
      if (c) await inspectZxy(c.z, c.x, c.y, job);
    }

    if (found.length < minReq) {
      const walk = async (dirOffset, dirLen) => {
        if (found.length >= minReq) return;
        const entries = await pm.cache.getDirectory(pm.source, dirOffset, dirLen, h);
        for (const e of entries) {
          if (found.length >= minReq) break;
          if (e.runLength === 0) {
            await walk(h.leafDirectoryOffset + e.offset, e.length);
          } else {
            for (let i = 0; i < e.runLength; i++) {
              if (found.length >= minReq) break;
              const [z, x, y] = tileIdToZxy(e.tileId + i);
              if (z === 14) await inspectZxy(z, x, y);
            }
          }
        }
      };
      await walk(h.rootDirectoryOffset, h.rootDirectoryLength);
    }

    return {
      ok: found.length >= minReq,
      source: pmPath,
      checked,
      found,
      minPatched: minReq,
    };
  }

  if (patchedSatRoot) {
    const dir = path.resolve(patchedSatRoot);
    if (!fs.existsSync(dir)) {
      return { ok: false, source: dir, checked: 0, found, minPatched: minReq, reason: `patched satellite dir not found: ${dir}` };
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
      if (found.length >= minReq) break;
      const p = path.join(dir, item.name);
      const buf = await fs.promises.readFile(p);
      let rawBuf = null;
      if (compareRaw) {
        const rp = path.join(compareRaw, item.name);
        if (fs.existsSync(rp)) rawBuf = await fs.promises.readFile(rp);
      }
      checked++;
      const m = await analyzeTileBuffer(buf, rawBuf);
      if (m.isPatchedWater) {
        found.push({
          tileId: item.tileId,
          file: item.name,
          waterFrac: +m.waterFrac.toFixed(3),
          seaFrac: +m.seaFrac.toFixed(3),
          mudFrac: +m.mudFrac.toFixed(3),
          ...(m.diffFrac !== null ? { diffFrac: +m.diffFrac.toFixed(3) } : { stdDev: m.stdDev }),
        });
      }
    }

    return {
      ok: found.length >= minReq,
      source: dir,
      checked,
      found,
      minPatched: minReq,
    };
  }

  return {
    ok: false,
    source: "(none)",
    checked: 0,
    found,
    minPatched: minReq,
    reason: "neither PATCHED_SAT_PMTILES nor PATCHED_SAT_ROOT supplied",
  };
}
