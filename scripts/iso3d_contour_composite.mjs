// scripts/iso3d_contour_composite.mjs
//
// Offline preview builder for the LAYERED input experiment: raw satellite
// base + contour-only layer (proxy ink strokes + Stage-1 qa_mask geometry),
// composited with a MULTIPLY blend so the photographic base keeps its
// exposure and the VEG/WATER hue lock.
//
// Inputs per tile:
//   base     : raw satellite PNG (the staged input tile)
//   proxy    : the deterministic proxy PNG actually used as input_image_0
//   qa_mask  : Stage-1 qa_mask PNG (R = building fill, G = road centerline,
//              B = water boundary), pixel-aligned to the source
//
// The proxy canvas is aspect preserving (1024x1024 square tiles, 1024x512 dual
// tiles) while qa_mask is always 1024x1024 (fit-fill), so the mask is
// resampled onto the proxy canvas: on dual tiles that squeezes the fill
// stretched mask back onto the source aspect, which is what keeps the
// contours registered with the satellite pixels.
//
// Usage:
//   node scripts/iso3d_contour_composite.mjs --source-dir <dir> --decompose-dir <dir> --out <dir>
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { buildIso3dContourCompositeRgb, extractIso3dQaMaskContours, dilateIso3dMask } from "./lib/iso3d_contour_composite.mjs";

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const SOURCE_DIR = arg("source-dir", "");
const DECOMPOSE_DIR = arg("decompose-dir", "");
const OUT = arg("out", "");
if (!SOURCE_DIR || !DECOMPOSE_DIR || !OUT) {
  console.error("usage: node scripts/iso3d_contour_composite.mjs --source-dir <dir> --decompose-dir <dir> --out <dir>");
  process.exit(2);
}

async function rawRgb(file) {
  const { data, info } = await sharp(file).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
async function rawRgbResized(file, w, h) {
  const { data, info } = await sharp(file).removeAlpha().resize(w, h, { fit: "fill", kernel: sharp.kernel.lanczos3 }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
function hueOf(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return -1;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
function meanHue(rgb, maskFn) {
  let sum = 0, n = 0, satSum = 0;
  for (let p = 0; p < rgb.width * rgb.height; p++) {
    const i = p * 3;
    const r = rgb.data[i], g = rgb.data[i + 1], b = rgb.data[i + 2];
    if (!maskFn(r, g, b)) continue;
    const h = hueOf(r, g, b);
    if (h < 0) continue;
    sum += h; n++;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    satSum += max ? (max - min) / max : 0;
  }
  return n ? { hue: +(sum / n).toFixed(2), sat: +(satSum / n).toFixed(3), pixels: n } : null;
}

const tiles = fs.readdirSync(SOURCE_DIR).filter(f => /\.(png|jpe?g)$/i.test(f)).sort();
const report = { generatedAt: new Date().toISOString(), sourceDir: SOURCE_DIR, decomposeDir: DECOMPOSE_DIR, tiles: [] };
fs.mkdirSync(OUT, { recursive: true });

for (const file of tiles) {
  const stem = file.replace(/\.(png|jpe?g)$/i, "");
  const zDir = path.join(DECOMPOSE_DIR, "z15", stem);
  if (!fs.existsSync(zDir)) { console.log("skip (no decompose): " + stem); continue; }
  const proxyFile = fs.readdirSync(zDir).filter(f => /^iso3d_.*_proxy\.png$/i.test(f)).sort()[0];
  const qaMaskFile = fs.existsSync(path.join(zDir, "qa_mask.png")) ? "qa_mask.png" : null;
  if (!proxyFile || !qaMaskFile) { console.log("skip (no proxy/qa_mask): " + stem); continue; }
  const srcPath = path.join(SOURCE_DIR, file);
  const proxyPath = path.join(zDir, proxyFile);
  const qaPath = path.join(zDir, qaMaskFile);

  const proxyRaw = await rawRgb(proxyPath);
  const W = proxyRaw.width, H = proxyRaw.height;
  const baseRaw = await rawRgbResized(srcPath, W, H);
  const qaRaw = await rawRgbResized(qaPath, W, H);

  const composite = buildIso3dContourCompositeRgb({ baseRgb: baseRaw, proxyRgb: proxyRaw, qaMask: qaRaw });
  const outPng = path.join(OUT, stem + ".png");
  await sharp(composite.data, { raw: { width: W, height: H, channels: 3 } }).png().toFile(outPng);
  await sharp(baseRaw.data, { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(OUT, stem + "-base.png"));
  await sharp(proxyPath).png().toFile(path.join(OUT, stem + "-proxy.png"));

  // alignment: do the qa_mask building outlines land on dark satellite pixels?
  const geo = extractIso3dQaMaskContours({ qaMask: qaRaw });
  const outline = dilateIso3dMask(geo.building, W, H, 1);
  let onDark = 0, outlinePixels = 0;
  for (let p = 0; p < W * H; p++) {
    if (!outline[p]) continue;
    outlinePixels++;
    const i = p * 3;
    const l = 0.299 * baseRaw.data[i] + 0.587 * baseRaw.data[i + 1] + 0.114 * baseRaw.data[i + 2];
    if (l < 120) onDark++;
  }
  // hue retention on veg / water pixels
  const vegFn = (r, g, b) => g > r * 1.04 && g > b * 1.04 && g > 55;
  const waterFn = (r, g, b) => b > r * 1.12 && b > g * 1.04 && b > 65;
  const baseVeg = meanHue(baseRaw, vegFn), compVeg = meanHue(composite, vegFn);
  const baseWater = meanHue(baseRaw, waterFn), compWater = meanHue(composite, waterFn);

  const rec = {
    tile: "z15/" + stem,
    proxy: proxyFile,
    canvas: W + "x" + H,
    out: outPng,
    stats: composite.stats,
    alignment: {
      outlinePixels,
      onDarkFrac: outlinePixels ? +(onDark / outlinePixels).toFixed(4) : 0,
    },
    hueRetention: {
      vegBase: baseVeg, vegComposite: compVeg,
      vegHueDelta: baseVeg && compVeg ? +(compVeg.hue - baseVeg.hue).toFixed(2) : null,
      waterBase: baseWater, waterComposite: compWater,
      waterHueDelta: baseWater && compWater ? +(compWater.hue - baseWater.hue).toFixed(2) : null,
    },
  };
  report.tiles.push(rec);
  console.log(stem + " " + W + "x" + H + " contourFrac=" + composite.stats.contourFrac.toFixed(4) +
    " outlineOnDark=" + rec.alignment.onDarkFrac + " vegHueD=" + rec.hueRetention.vegHueDelta +
    " waterHueD=" + rec.hueRetention.waterHueDelta);
}

fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
console.log("wrote " + report.tiles.length + " composites to " + OUT);
