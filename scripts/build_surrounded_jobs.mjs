// Build one FLUX.2 Klein 4B isometric job for every z14 cell inside an enclosed
// empty component in Hong Kong City+metro. Uses the viewer's City+metro mask,
// shared enclosed-component scanner, and satellite PMTiles ground truth.
//
// Outputs (inside D:\github\imageschedule2):
//   fixwater_surrounded/jobs.json
//   fixwater_surrounded/sat_refs/*.jpg
//   fixwater_surrounded/surrounded-cells.json
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const req = createRequire("D:/github/imageschedule/package.json");
const sharp = req("sharp");
const { PMTiles } = req("pmtiles");
const { findEnclosedComponents } = await import("file:///D:/github/artwork-viewer/metro-holes.mjs");

const REPO = "D:/github/imageschedule2";
const OUT_ROOT = path.join(REPO, "fixwater_surrounded");
const SAT_ROOT = path.join(OUT_ROOT, "sat_refs");
const VIEWER = "D:/github/artwork-viewer/index.html";
const SAT = "D:/github/artwork/satellite/hongkong-satellite.pmtiles";
const STYLE = "isometric";
const REF = "isometric_ref_16x9.jpg";
const CITY = "hongkong";

fs.mkdirSync(SAT_ROOT, { recursive: true });

class Fd {
  constructor(fp) { this.fp = fp; this.fd = fs.openSync(fp, "r"); }
  getKey() { return this.fp; }
  async getBytes(o, l) { const b = Buffer.allocUnsafe(l); const n = fs.readSync(this.fd, b, 0, l, o); return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) }; }
}

function readPacked(metroZ14) {
  if (!metroZ14 || !metroZ14.pts) return [];
  const out = [];
  const { x0, y0, pts } = metroZ14;
  for (let i = 0; i < pts.length; i += 2) out.push([x0 + pts[i], y0 + pts[i + 1]]);
  return out;
}

async function fetchSatellite1024(pm, x, y, outPath) {
  const subCoords = [
    { dx: 0, dy: 0, zx: x * 2, zy: y * 2 },
    { dx: 1, dy: 0, zx: x * 2 + 1, zy: y * 2 },
    { dx: 0, dy: 1, zx: x * 2, zy: y * 2 + 1 },
    { dx: 1, dy: 1, zx: x * 2 + 1, zy: y * 2 + 1 },
  ];
  const subs = await Promise.all(subCoords.map((c) => pm.getZxy(15, c.zx, c.zy).catch(() => null)));
  if (subs.every((s) => s?.data)) {
    const composites = await Promise.all(subs.map(async (s, i) => ({
      input: await sharp(Buffer.from(s.data)).resize(512, 512, { fit: "fill" }).png().toBuffer(),
      left: subCoords[i].dx * 512,
      top: subCoords[i].dy * 512,
    })));
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: { r: 10, g: 20, b: 30 } } })
      .composite(composites)
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
      .toFile(outPath);
    return "z15-2x2";
  }
  const z14 = await pm.getZxy(14, x, y).catch(() => null);
  if (z14?.data) {
    await sharp(Buffer.from(z14.data))
      .resize(1024, 1024, { fit: "fill" })
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
      .toFile(outPath);
    return "z14-upscale";
  }
  throw new Error(`missing satellite for z14/${x}/${y}`);
}

const html = fs.readFileSync(VIEWER, "utf8");
const m = html.match(/<script id="manifest" type="application\/json">([\s\S]*?)<\/script>/);
if (!m) throw new Error(`no manifest in ${VIEWER}; run node build-manifest.mjs first`);
const MAN = JSON.parse(m[1]);
const satRow = MAN.rows.find((r) => r.kind === "satellite" && r.city === CITY);
if (!satRow?.metroZ14) throw new Error(`no metroZ14 for ${CITY}`);

const metroList = readPacked(satRow.metroZ14);
const metroSet = new Set(metroList.map(([x, y]) => `${x},${y}`));
const components = findEnclosedComponents(metroSet);
const componentsFlat = components.flat();
const componentsSet = new Set(componentsFlat.map(([x, y]) => `${x},${y}`));

// Sanity: viewer metroZ14Surrounded == metro + findEnclosedComponents.
const surroundedList = readPacked(satRow.metroZ14Surrounded);
const surroundedSet = new Set(surroundedList.map(([x, y]) => `${x},${y}`));
const expectedSurrounded = new Set([...metroSet, ...componentsSet]);
for (const k of metroSet) if (!surroundedSet.has(k)) throw new Error(`metro cell lost from surrounded set: ${k}`);
if (surroundedSet.size !== expectedSurrounded.size || [...expectedSurrounded].some((k) => !surroundedSet.has(k))) {
  throw new Error(`viewer metroZ14Surrounded mismatch: viewer ${surroundedSet.size}, recomputed ${expectedSurrounded.size}`);
}

const sat = new PMTiles(new Fd(SAT));
await sat.getHeader();

const jobs = [];
const cellsOut = [];
let satZ15 = 0, satZ14 = 0;
const CONCURRENCY = 8;
let idx = 0;
const cells = componentsFlat.sort((a, b) => a[1] - b[1] || a[0] - b[0]);

async function worker() {
  while (idx < cells.length) {
    const [x, y] = cells[idx++];
    const satFile = `${CITY}-z14-${x}-${y}-sat.jpg`;
    const mode = await fetchSatellite1024(sat, x, y, path.join(SAT_ROOT, satFile));
    if (mode === "z15-2x2") satZ15++; else satZ14++;
    jobs.push({
      city: CITY,
      style: STYLE,
      ref: REF,
      satFile,
      tileId: `z14/${x}/${y}`,
      waterPct: "~0%",
      bridges: "yes",
      mode: "land",
      allowWater: false,
      saveAs: `${CITY}-z14-${x}-${y}-${STYLE}.jpg`,
    });
    cellsOut.push({ z: 14, x, y, satFile, satMode: mode });
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

jobs.sort((a, b) => a.saveAs.localeCompare(b.saveAs));
cellsOut.sort((a, b) => a.y - b.y || a.x - b.x);
fs.writeFileSync(path.join(OUT_ROOT, "jobs.json"), JSON.stringify(jobs, null, 2));
fs.writeFileSync(path.join(OUT_ROOT, "surrounded-cells.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  city: CITY,
  style: STYLE,
  enclosedComponentCount: components.length,
  enclosedCellCount: cells.length,
  componentShapes: components.map((c) => ({ size: c.length, cells: c.map(([x, y]) => `14/${x}/${y}`) })),
  satMode: { z15: satZ15, z14: satZ14 },
  cells: cellsOut,
}, null, 2));
console.log(JSON.stringify({ jobs: jobs.length, enclosedComponentCount: components.length, cells: cells.length, satZ15, satZ14, out: OUT_ROOT }, null, 2));
