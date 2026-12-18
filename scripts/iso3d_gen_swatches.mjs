#!/usr/bin/env node
// Dump the Stage 1 3D palette / linework swatch cards (input_image_1 for
// iso3d_batch.mjs) to a directory for review.
//
// Local only: sharp renders deterministic SVG -> PNG, no network, no paid call.
//
//   node scripts/iso3d_gen_swatches.mjs --help
//   node scripts/iso3d_gen_swatches.mjs --out scratch/iso3d-swatches
//     [--styles all|studioghibli,cyberpunk] [--kinds all|land,coast,forest,water]
import fs from "node:fs";
import path from "node:path";
import { ISO3D_STYLES } from "./lib/iso3d_prompts.mjs";
import {
  ISO3D_SWATCH_KINDS,
  iso3dSwatchName,
  renderIso3dSwatch,
} from "./lib/iso3d_swatches.mjs";

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/iso3d_gen_swatches.mjs --out <dir> [--styles all|a,b] [--kinds all|land,coast,forest,water]");
  process.exit(0);
}
const OUT = path.resolve(arg("out", "scratch/iso3d-swatches"));
const stylesArg = (arg("styles", "all") || "all").toLowerCase();
const kindsArg = (arg("kinds", "all") || "all").toLowerCase();
const styles = stylesArg === "all" ? [...ISO3D_STYLES] : stylesArg.split(",").map((s) => s.trim()).filter(Boolean);
const kinds = kindsArg === "all" ? [...ISO3D_SWATCH_KINDS] : kindsArg.split(",").map((s) => s.trim()).filter(Boolean);
for (const s of styles) if (!ISO3D_STYLES.includes(s)) { console.error("unknown style: " + s); process.exit(2); }
for (const k of kinds) if (!ISO3D_SWATCH_KINDS.includes(k)) { console.error("unknown kind: " + k); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
let n = 0;
for (const style of styles) {
  for (const kind of kinds) {
    const buf = await renderIso3dSwatch(style, kind);
    const file = path.join(OUT, iso3dSwatchName(style, kind));
    fs.writeFileSync(file, buf);
    n++;
    console.log("wrote " + file + " (" + buf.length + " bytes)");
  }
}
console.log("iso3d-swatches: wrote=" + n + " out=" + OUT);
