#!/usr/bin/env node
// Match a style ref's hue and contrast to a target reference image using
// Reinhard colour transfer in CIE Lab (mean + standard deviation per L/a/b).
//
//   node scripts/iso3d_ref_grade.mjs --in <img> --match <img> --out <img>
//     [--strength 1]
//
// Preserves content/layout; only the colour distribution is moved onto the
// match image's statistics.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sharp = require("sharp");

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const IN = arg("in", "");
const MATCH = arg("match", "");
const OUT = arg("out", "");
const STRENGTH = Number(arg("strength", "1"));
if (!IN || !MATCH || !OUT) {
  console.error("usage: node scripts/iso3d_ref_grade.mjs --in <img> --match <img> --out <img> [--strength 1]");
  process.exit(2);
}

const D65 = { x: 0.95047, y: 1.0, z: 1.08883 };
function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function linearToSrgb(v) {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}
function rgbToLab(r, g, b) {
  const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / D65.x;
  const Y = (0.2126729 * R + 0.7151522 * G + 0.0721750 * B) / D65.y;
  const Z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / D65.z;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X), fy = f(Y), fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const X = inv(fx) * D65.x, Y = inv(fy) * D65.y, Z = inv(fz) * D65.z;
  const R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const G = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  const B = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return [linearToSrgb(R), linearToSrgb(G), linearToSrgb(B)];
}

async function loadRgb(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
function labStats({ data }) {
  const n = data.length / 3;
  const sum = [0, 0, 0], sq = [0, 0, 0];
  for (let i = 0; i < data.length; i += 3) {
    const lab = rgbToLab(data[i], data[i + 1], data[i + 2]);
    for (let c = 0; c < 3; c++) { sum[c] += lab[c]; sq[c] += lab[c] * lab[c]; }
  }
  return {
    mean: sum.map((s) => s / n),
    std: sq.map((s, c) => Math.sqrt(Math.max(0, s / n - (sum[c] / n) ** 2))),
  };
}
const fmt = (s) => `L ${s.mean[0].toFixed(1)}±${s.std[0].toFixed(1)}  a ${s.mean[1].toFixed(1)}±${s.std[1].toFixed(1)}  b ${s.mean[2].toFixed(1)}±${s.std[2].toFixed(1)}`;

const src = await loadRgb(IN);
const ref = await loadRgb(MATCH);
const srcStats = labStats(src);
const refStats = labStats(ref);
const ratio = [0, 1, 2].map((c) => (srcStats.std[c] > 1e-3 ? refStats.std[c] / srcStats.std[c] : 1));
const out = Buffer.alloc(src.data.length);
for (let i = 0; i < src.data.length; i += 3) {
  const lab = rgbToLab(src.data[i], src.data[i + 1], src.data[i + 2]);
  const mapped = [0, 1, 2].map((c) => {
    const target = (lab[c] - srcStats.mean[c]) * ratio[c] + refStats.mean[c];
    return lab[c] + STRENGTH * (target - lab[c]);
  });
  const rgb = labToRgb(mapped[0], mapped[1], mapped[2]);
  out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
}
fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
await sharp(out, { raw: { width: src.width, height: src.height, channels: 3 } })
  .jpeg({ quality: 94, mozjpeg: true })
  .toFile(OUT);
const afterStats = labStats(await loadRgb(OUT));
console.log("in   ", fmt(srcStats));
console.log("match", fmt(refStats));
console.log("out  ", fmt(afterStats));
console.log("wrote", OUT);
