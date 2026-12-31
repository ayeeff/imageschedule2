// scripts/lib/landmark_extract.mjs
// Extracts isolated 3D landmark building sprites (pure #FFFFFF background) from R2 whitebox-topdown.pmtiles
// using Overture 3D extruded silhouettes, detects open-air hollow centers (stadiums, arenas, courtyards),
// and provides flood-fill alpha keying with open-air hole punch-out.
import https from "node:https";
import sharp from "sharp";
import { VectorTile } from "@mapbox/vector-tile";
import * as PbfMod from "pbf";
const Pbf = PbfMod.default ?? PbfMod.Pbf;
import { GetObjectCommand } from "@aws-sdk/client-s3";

export const OVERTURE_BLD_URL = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-12-16.0/buildings.pmtiles";

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
export class HttpsRangeSource {
  constructor(url) { this.url = url; }
  getKey() { return this.url; }
  getBytes(offset, length) {
    return new Promise((resolve, reject) => {
      https.get(this.url, { agent: httpsAgent, headers: { Range: `bytes=${offset}-${offset + length - 1}` } }, (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => { const b = Buffer.concat(chunks); resolve({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }); });
        res.on("error", reject);
      }).on("error", reject);
    });
  }
}

export class R2RangeSource {
  constructor(s3, bucket, key) { this.s3 = s3; this.bucket = bucket; this.key = key; }
  getKey() { return `r2://${this.bucket}/${this.key}`; }
  async getBytes(offset, length) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.key, Range: `bytes=${offset}-${offset + length - 1}` }));
    const arr = await r.Body.transformToByteArray();
    return { data: arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) };
  }
}

export function lonLatToZ15Px(lon, lat) {
  const n = Math.pow(2, 15) * 512;
  const x = ((lon + 180) / 360) * n;
  const latR = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
  return [x, y];
}

const polyD = (pts) => "M" + pts.map(p => (Math.round(p.x * 10) / 10) + "," + (Math.round(p.y * 10) / 10)).join("L") + "Z";

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x, yi = ring[i].y, xj = ring[j].x, yj = ring[j].y;
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi)) inside = !inside;
  }
  return inside;
}

// Detect enclosed interior pure-white holes (e.g. open-air stadiums, courtyards, amphitheatres)
// Returns { hasHole, holePixelCount, holeMask (Uint8Array w*h), holeSeeds (Array<[x,y]>) }
export function detectOpenAirHole(rawRgb, w, h) {
  const isWhite = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (rawRgb[i * 3] > 246 && rawRgb[i * 3 + 1] > 246 && rawRgb[i * 3 + 2] > 246) isWhite[i] = 1;
  }
  // Flood-fill outer background from all 4 edges
  const outer = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let head = 0, tail = 0;
  const push = (idx) => { if (isWhite[idx] && !outer[idx]) { outer[idx] = 1; q[tail++] = idx; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (head < tail) {
    const p = q[head++];
    const x = p % w, y = (p - x) / w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  // Any remaining white pixel is an enclosed interior hole! Find connected components >= 120 px
  const seen = new Uint8Array(w * h);
  const holeMask = new Uint8Array(w * h);
  const holeSeeds = [];
  let holePixelCount = 0;
  for (let i = 0; i < w * h; i++) {
    if (!isWhite[i] || outer[i] || seen[i]) continue;
    let h2 = 0, t2 = 0;
    const comp = [];
    seen[i] = 1; q[t2++] = i;
    while (h2 < t2) {
      const p = q[h2++];
      comp.push(p);
      const x = p % w, y = (p - x) / w;
      const tryN = (np) => { if (isWhite[np] && !outer[np] && !seen[np]) { seen[np] = 1; q[t2++] = np; } };
      if (x > 0) tryN(p - 1);
      if (x < w - 1) tryN(p + 1);
      if (y > 0) tryN(p - w);
      if (y < h - 1) tryN(p + w);
    }
    if (comp.length >= 120) {
      holePixelCount += comp.length;
      for (const p of comp) holeMask[p] = 1;
      // Pick median pixel of the hole as a guaranteed interior seed
      const mid = comp[Math.floor(comp.length / 2)];
      holeSeeds.push([mid % w, Math.floor(mid / w)]);
    }
  }
  return { hasHole: holePixelCount >= 120, holePixelCount, holeMask, holeSeeds };
}

// Flood-fill key out outer pure-white background + any verified open-air stadium/courtyard hole seeds -> transparent RGBA
export async function removeWhiteBgWithHoles(quadBuf, w, h, holeSeeds = []) {
  const { data } = await sharp(quadBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(w * h * 4);
  const visited = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let head = 0, tail = 0;
  const isNearWhite = (i) => {
    const r = data[i * 3], g2 = data[i * 3 + 1], b = data[i * 3 + 2];
    const maxC = Math.max(r, g2, b), minC = Math.min(r, g2, b);
    return minC > 224 && (maxC - minC) < 24;
  };
  const push = (idx) => { if (!visited[idx] && isNearWhite(idx)) { visited[idx] = 1; q[tail++] = idx; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  for (const [sx, sy] of holeSeeds) {
    const cx = Math.max(0, Math.min(w - 1, Math.round(sx)));
    const cy = Math.max(0, Math.min(h - 1, Math.round(sy)));
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const nx = cx + dx, ny = cy + dy;
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) push(ny * w + nx);
    }
  }
  while (head < tail) {
    const p = q[head++];
    const x = p % w, y = (p - x) / w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }
  // Also punch out any large (>=120px) enclosed pure-white interior oval (stadiums/courtyards)
  const isPureW = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!visited[i]) {
      const r = data[i * 3], g2 = data[i * 3 + 1], b = data[i * 3 + 2];
      if (Math.min(r, g2, b) > 235 && (Math.max(r, g2, b) - Math.min(r, g2, b)) < 18) isPureW[i] = 1;
    }
  }
  const seenW = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!isPureW[i] || seenW[i]) continue;
    let h2 = 0, t2 = 0;
    const comp = [];
    seenW[i] = 1; q[t2++] = i;
    while (h2 < t2) {
      const p = q[h2++];
      comp.push(p);
      const x = p % w, y = (p - x) / w;
      const tryN = (np) => { if (isPureW[np] && !seenW[np]) { seenW[np] = 1; q[t2++] = np; } };
      if (x > 0) tryN(p - 1);
      if (x < w - 1) tryN(p + 1);
      if (y > 0) tryN(p - w);
      if (y < h - 1) tryN(p + w);
    }
    if (comp.length >= 120) { for (const p of comp) visited[p] = 1; }
  }
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = data[i * 3];
    rgba[i * 4 + 1] = data[i * 3 + 1];
    rgba[i * 4 + 2] = data[i * 3 + 2];
    rgba[i * 4 + 3] = visited[i] ? 0 : 255;
  }
  return sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

export async function extractCityLandmarks(s3, bucket, pmWb, pmBld, slug) {
  let feats = [];
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `data/${slug}-2d/landmarks.json` }));
    const j = JSON.parse(await r.Body.transformToString());
    feats = Array.isArray(j) ? j : (j.features || j.landmarks || []);
  } catch {
    return [];
  }

  const bldCache = new Map();
  const getBldTile = async (tx, ty) => {
    const k = `${tx}/${ty}`;
    if (bldCache.has(k)) return bldCache.get(k);
    let parsed = [];
    for (let att = 1; att <= 3; att++) {
      try {
        const res = await pmBld.getZxy(14, tx, ty);
        if (res?.data) {
          const vt = new VectorTile(new Pbf(Buffer.from(res.data)));
          for (const lname of ["building", "building_part"]) {
            const layer = vt.layers[lname];
            if (!layer) continue;
            const sc = 1024 / layer.extent;
            for (let i = 0; i < layer.length; i++) {
              const ft = layer.feature(i);
              if (ft.type !== 3) continue;
              const p = ft.properties || {};
              if (p.is_underground === true || p.is_underground === "true") continue;
              const geom = ft.loadGeometry();
              if (!geom.length || geom[0].length < 3) continue;
              const rings = geom.map(r => r.map(pt => ({ x: tx * 1024 + pt.x * sc, y: ty * 1024 + pt.y * sc })));
              let bx0 = 1e12, bx1 = -1e12, by0 = 1e12, by1 = -1e12;
              for (const r of rings) for (const pt of r) { if (pt.x < bx0) bx0 = pt.x; if (pt.x > bx1) bx1 = pt.x; if (pt.y < by0) by0 = pt.y; if (pt.y > by1) by1 = pt.y; }
              const hgt = Number(p.height) || (Number(p.num_floors) ? Number(p.num_floors) * 3.2 : 16);
              const hpx = Math.max(6, Math.min(64, Math.max(3, Math.min(450, hgt)) * 0.35));
              const bClass = String(p.class || p.subtype || "").toLowerCase();
              parsed.push({ id: p.id || "", parentId: p.building_id || "", bClass, hgt, rings, bx0, bx1, by0, by1, hpx, rdx: -0.16 * hpx, rdy: -hpx, area: (bx1 - bx0) * (by1 - by0) });
            }
          }
        }
        break;
      } catch (err) {
        if (att === 3) console.log(`[landmark_extract] getBldTile(${tx},${ty}) err: ${err?.message || err}`);
        else await new Promise(r => setTimeout(r, 400 * att));
      }
    }
    bldCache.set(k, parsed);
    return parsed;
  };

  const extracted = [];
  const seenClusterKeys = new Set();
  const usedBldIds = new Set();
  const anchorPts = [];

  const PRECINCT_CLASSES = new Set([
    "stadium", "arena", "sports_centre", "grandstand", "museum", "theatre", "cinema",
    "cathedral", "church", "mosque", "temple", "palace", "civic", "public", "government",
    "train_station", "transportation", "university", "college", "hospital", "exhibition_hall",
    "convention_center", "landmark", "cultural", "religious", "entertainment",
  ]);

  async function extractClusterSprite(name, seed, pool) {
    const cluster = [seed];
    const used = new Set([seed]);
    let changed = true;
    while (changed && cluster.length < 90) {
      changed = false;
      for (const f of pool) {
        if (used.has(f)) continue;
        const touches = cluster.some(c =>
          (f.parentId && (f.parentId === c.id || f.parentId === c.parentId)) ||
          (c.parentId && c.parentId === f.id) ||
          (f.bx0 <= c.bx1 + 5 && f.bx1 >= c.bx0 - 5 && f.by0 <= c.by1 + 5 && f.by1 >= c.by0 - 5)
        );
        if (touches) { cluster.push(f); used.add(f); changed = true; }
      }
    }
    let minX = 1e12, minY = 1e12, maxX = -1e12, maxY = -1e12;
    for (const f of cluster) {
      minX = Math.min(minX, f.bx0, f.bx0 + f.rdx);
      maxX = Math.max(maxX, f.bx1, f.bx1 + f.rdx);
      minY = Math.min(minY, f.by0 + f.rdy - 10);
      maxY = Math.max(maxY, f.by1 + 5);
    }
    const pad = 10;
    const cropX = Math.floor(minX - pad), cropY = Math.floor(minY - pad);
    const cropW = Math.ceil(maxX - minX + pad * 2), cropH = Math.ceil(maxY - minY + pad * 2);
    if (cropW < 18 || cropH < 18 || cropW > 950 || cropH > 950) return null;

    const cKey = `${Math.round(cropX / 16)}_${Math.round(cropY / 16)}_${Math.round(cropW / 16)}`;
    if (seenClusterKeys.has(cKey)) return null;
    if (cluster.some(f => f.id && usedBldIds.has(f.id))) return null;
    seenClusterKeys.add(cKey);
    for (const f of cluster) { if (f.id) usedBldIds.add(f.id); }

    const tx0 = Math.floor(cropX / 512), tx1 = Math.floor((cropX + cropW - 1) / 512);
    const ty0 = Math.floor(cropY / 512), ty1 = Math.floor((cropY + cropH - 1) / 512);
    const fullW = (tx1 - tx0 + 1) * 512, fullH = (ty1 - ty0 + 1) * 512;
    const comps = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const t = await pmWb.getZxy(15, tx, ty).catch(() => null);
      if (!t?.data) continue;
      comps.push({ input: await sharp(Buffer.from(t.data)).resize(512, 512).png().toBuffer(), left: (tx - tx0) * 512, top: (ty - ty0) * 512 });
    }
    if (!comps.length) return null;

    const stitched = await sharp({ create: { width: fullW, height: fullH, channels: 3, background: { r: 255, g: 255, b: 255 } } }).composite(comps).png().toBuffer();
    const wbCrop = await sharp(stitched).extract({ left: cropX - tx0 * 512, top: cropY - ty0 * 512, width: cropW, height: cropH }).removeAlpha().raw().toBuffer();

    const silPaths = [];
    for (const f of cluster) {
      for (const ring of f.rings) {
        const basePts = ring.map(p => ({ x: p.x - cropX, y: p.y - cropY }));
        const roofPts = ring.map(p => ({ x: p.x + f.rdx - cropX, y: p.y + f.rdy - cropY }));
        silPaths.push(polyD(basePts), polyD(roofPts));
        for (let k = 0; k < basePts.length; k++) {
          const k2 = (k + 1) % basePts.length;
          silPaths.push(polyD([basePts[k], basePts[k2], roofPts[k2], roofPts[k]]));
        }
      }
    }
    const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cropW}" height="${cropH}" shape-rendering="crispEdges"><rect width="${cropW}" height="${cropH}" fill="#000"/><path d="${silPaths.join("")}" fill="#fff" stroke="#fff" stroke-width="4" stroke-linejoin="round"/></svg>`;
    const maskRaw = await sharp(Buffer.from(maskSvg)).greyscale().raw().toBuffer();

    const isoRaw = Buffer.from(wbCrop);
    for (let i = 0; i < cropW * cropH; i++) {
      if (maskRaw[i] < 128) { isoRaw[i * 3] = 255; isoRaw[i * 3 + 1] = 255; isoRaw[i * 3 + 2] = 255; }
    }
    const holeInfo = detectOpenAirHole(isoRaw, cropW, cropH);
    const spritePng = await sharp(isoRaw, { raw: { width: cropW, height: cropH, channels: 3 } }).png().toBuffer();
    return { name, cropX, cropY, cropW, cropH, spritePng, maskRaw, hasHole: holeInfo.hasHole, holeSeeds: holeInfo.holeSeeds };
  }

  // Pass 1: Curated landmarks from landmarks.json
  for (const ft of feats) {
    const coords = ft.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const [lon, lat] = coords.map(Number);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const name = String(ft.properties?.name || "Landmark");
    const cat = String(ft.properties?.cat || ft.properties?.kind || "").toLowerCase();
    const isNature = ["park", "garden", "beach", "lake", "river", "nature", "forest"].includes(cat);

    const [gx, gy] = lonLatToZ15Px(lon, lat);
    const x14 = Math.floor(gx / 1024), y14 = Math.floor(gy / 1024);
    const near = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const list = await getBldTile(x14 + dx, y14 + dy);
      for (const f of list) {
        if (gx < f.bx0 - 110 || gx > f.bx1 + 110 || gy < f.by0 - 110 || gy > f.by1 + 110) continue;
        const hit = pointInRing(gx, gy, f.rings[0]);
        const dist = hit ? 0 : Math.hypot(Math.max(f.bx0 - gx, 0, gx - f.bx1), Math.max(f.by0 - gy, 0, gy - f.by1));
        if (dist <= (isNature ? 8 : 75)) near.push({ ...f, dist });
      }
    }
    if (!near.length) continue;
    near.sort((a, b) => (a.dist - b.dist) || (b.area - a.area));
    const rec = await extractClusterSprite(name, near[0], near);
    if (rec) {
      extracted.push(rec);
      anchorPts.push([gx, gy, x14, y14, name]);
    }
  }

  // Pass 2: Auto-discover adjacent precinct buildings (e.g. arenas, stadiums, civic halls, iconic towers
  // within ~480m / 220px of any curated landmark — like Melbourne Park tennis arenas next to the MCG!)
  const candidates = [];
  const seenCand = new Set();
  for (const [ax, ay, x14, y14, anchorName] of anchorPts) {
    const pool = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const list = await getBldTile(x14 + dx, y14 + dy);
      for (const f of list) {
        const cx = (f.bx0 + f.bx1) / 2, cy = (f.by0 + f.by1) / 2;
        const dist = Math.hypot(cx - ax, cy - ay);
        if (dist <= 240) pool.push({ ...f, dist });
      }
    }
    for (const f of pool) {
      if (f.id && usedBldIds.has(f.id)) continue;
      if (f.dist < 16 || f.dist > 220) continue;
      const isCivic = PRECINCT_CLASSES.has(f.bClass) && f.area >= 450;
      const isMajor = f.area >= 1200 || f.hgt >= 60;
      if (!isCivic && !isMajor) continue;
      const ck = `${Math.round(f.bx0 / 24)}_${Math.round(f.by0 / 24)}`;
      if (seenCand.has(ck)) continue;
      seenCand.add(ck);
      const score = (f.area * (1 + f.hgt / 30) * (isCivic ? 2.2 : 1.0)) / (1 + f.dist / 80);
      candidates.push({ f, pool, score, label: `Precinct near ${anchorName}` });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  let precinctAdded = 0;
  for (const c of candidates) {
    if (precinctAdded >= 20) break;
    const rec = await extractClusterSprite(c.label, c.f, c.pool);
    if (rec) { extracted.push(rec); precinctAdded++; }
  }
  return extracted;
}
