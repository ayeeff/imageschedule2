// Builds a z15 PMTiles layer for New York from FLUX.2-klein-inpaint tiles.
//
// Tiles are 512x512 webp named <x>_<y>.webp (z15 tile coordinates), produced by
//   scratch/isometric_recipe/workflow/modal_klein_batch.py --mode windows --ref-mode seed_only
// on Modal L40S: per 2x2 window one FLUX.2-klein-base-4B theme seed (raw whitebox-topdown
// window + isometric_ref.jpg, 20 steps, g 4.0, seed 42) followed by four quadrant inpaints
// (Flux2KleinInpaintPipeline, omni prompt, s=1.0, d=16, 20 steps, g 4.0, seed 42).
//
// Usage:
//   node scripts/build_nyc_klein_pmtiles.mjs --tiles <dir> --out <file.pmtiles>
//        [--name newyork-isometric-klein] [--source newyork-whitebox-topdown]
//
// Output is written to a .tmp file, read back with verifyPmtilesV3, then renamed.
import fs from "node:fs";
import path from "node:path";
import { writePmtilesV3, verifyPmtilesV3 } from "./lib/pmtiles_v3_writer.mjs";

const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; };
const TILES_DIR = arg("--tiles", "scratch/isometric_recipe/workflow/_prod/tiles_nyc_klein");
const OUT = arg("--out", "scratch/isometric_recipe/workflow/_prod/newyork-isometric-klein.pmtiles");
const NAME = arg("--name", "newyork-isometric-klein");
const SOURCE = arg("--source", "data/newyork-2d/newyork-whitebox-topdown.pmtiles");
const Z = 15;
const TILE_TYPE_WEBP = 4;

const tile2lon = (x, z) => (x / 2 ** z) * 360 - 180;
const tile2lat = (y, z) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

const files = fs.readdirSync(TILES_DIR).filter((f) => /^\d+_\d+\.webp$/.test(f));
if (files.length === 0) throw new Error(`no <x>_<y>.webp tiles in ${TILES_DIR}`);
const records = files.map((f) => {
  const m = f.match(/^(\d+)_(\d+)\.webp$/);
  const x = Number(m[1]), y = Number(m[2]);
  const data = fs.readFileSync(path.join(TILES_DIR, f));
  if (data.length < 50 || data.subarray(8, 12).toString("ascii") !== "WEBP") throw new Error(`not a webp: ${f}`);
  return { z: Z, x, y, data };
});
records.sort((a, b) => (a.y - b.y) || (a.x - b.x));
const xs = records.map((r) => r.x), ys = records.map((r) => r.y);
const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
const bounds = [tile2lon(minX, Z), tile2lat(maxY + 1, Z), tile2lon(maxX + 1, Z), tile2lat(minY, Z)];
const metadata = {
  name: NAME,
  format: "webp",
  type: "baselayer",
  minzoom: String(Z),
  maxzoom: String(Z),
  version: "isometric-klein-v1",
  source: SOURCE,
  generator: "FLUX.2-klein-base-4B literal latent inpaint s=1.0 d=16 (Modal L40S)",
  attribution: "Isometric Pixel Art \u00a9 Geo",
  tileCount: records.length,
};

for (const [z, x, y] of [[Z, minX, minY]]) {
  const tmp = OUT + ".tmp";
  writePmtilesV3(tmp, records, {
    metadata,
    tileType: TILE_TYPE_WEBP,
    minZoom: Z,
    maxZoom: Z,
    bounds,
    centerZoom: Z,
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
  });
  const v = await verifyPmtilesV3(tmp, { z, x, y });
  fs.renameSync(tmp, OUT);
  console.log(JSON.stringify({
    out: OUT, tiles: records.length, grid: { x: [minX, maxX], y: [minY, maxY] }, bounds,
    fileMB: Number((fs.statSync(OUT).size / 1048576).toFixed(2)), verify: v,
  }, null, 1));
}
