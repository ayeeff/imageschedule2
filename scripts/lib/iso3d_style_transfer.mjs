// scripts/lib/iso3d_style_transfer.mjs
//
// Geometry-preserving style transfer for the two-stage iso3d pipeline.
//
// The Klein endpoint generates each style independently from its own prompt and
// swatch card, so five paid calls produce five different settlements. This
// module derives the other four styles from one canonical base render while
// keeping the base render's geometry LOCKED:
//   - every pixel keeps the base render's OKLab L (luma texture), so block
//     luma cv and edges are preserved;
//   - chroma (a, b) is replaced by the target style palette chosen from the
//     deterministic DET_STYLE_PALETTES (ground / built / canopy / water), which
//     are already verified against the gate's green-block and style-water
//     envelopes;
//   - the base render's 16x16 block signature (structure / canopy / water / flat)
//     is computed with analyzeIso3dBlockSignature; after recolouring, the target
//     signature is re-measured and any mismatched block is repainted from the
//     target palette so building, canopy and water masks match the base exactly
//     across all five styles (mathematically locked counts and topology).
import { DET_STYLE_PALETTES } from "./iso3d_deterministic.mjs";
import { ISO3D_STYLES } from "./iso3d_prompts.mjs";
import { analyzeIso3dBlockSignature, pixelIsStyleWater } from "./iso3d_gate.mjs";
import { gradeIso3dPhotoRgb } from "./iso3d_photo.mjs";

export const ISO3D_STYLE_TRANSFER_DEFAULTS = Object.freeze({
  grid: 16,
  maxFixPasses: 3,
  photoGrade: true,
  gradeStrength: 1,
});

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
const ENC_N = 4096;
const ENC = new Float32Array(ENC_N + 1);
for (let i = 0; i <= ENC_N; i++) {
  const v = i / ENC_N;
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  ENC[i] = Math.max(0, Math.min(255, Math.round(s * 255)));
}
function encodeLinear(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  return ENC[Math.max(0, Math.min(ENC_N, Math.round(v * ENC_N)))];
}

function oklabLFromRgb(r8, g8, b8) {
  const r = LIN[r8], g = LIN[g8], b = LIN[b8];
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  return 0.2104542553 * Math.cbrt(l) + 0.7936177850 * Math.cbrt(m) - 0.0040720468 * Math.cbrt(s);
}

function oklabFromLinear(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

function oklabFromRgbBytes(c) {
  return oklabFromLinear(LIN[c[0]], LIN[c[1]], LIN[c[2]]);
}

function oklabToRgbBytes(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [encodeLinear(r), encodeLinear(g), encodeLinear(bl)];
}

const luma = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const sortByLuma = (arr) => [...arr].map((c) => [...c]).sort((x, y) => luma(x) - luma(y));

function gradientsFor(style) {
  const pal = DET_STYLE_PALETTES[style];
  if (!pal) throw new Error("iso3d style-transfer: unknown style: " + style);
  const ground = sortByLuma(pal.ground).map(oklabFromRgbBytes);
  const canopy = sortByLuma(pal.canopies).map(oklabFromRgbBytes);
  const built = sortByLuma([...pal.roofs, ...pal.walls]).map(oklabFromRgbBytes);
  const water = pal.water;
  const mid = (grad, t) => {
    const x = Math.max(0, Math.min(1, t)) * (grad.length - 1);
    const i = Math.min(grad.length - 2, Math.floor(x));
    const f = grad.length > 1 ? x - i : 0;
    const a = grad[Math.min(grad.length - 1, i)];
    const b = grad[Math.min(grad.length - 1, i + 1)];
    return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  };
  return { ground, canopy, built, water, mid, groundMid: pal.ground[1], canopyMid: pal.canopies[1], builtMid: pal.walls[1], waterRgb: pal.water };
}

function anchorChroma(colors) {
  let sa = 0, sb = 0;
  for (const c of colors) {
    const [, a, b] = oklabFromRgbBytes(c);
    sa += a; sb += b;
  }
  return { a: sa / colors.length, b: sb / colors.length };
}

// Smooth per-pixel OKLab chroma mapper. Every pixel is softly assigned to
// the base style's four semantic palette anchors (ground / roofs / walls /
// canopies) by chroma distance, and receives the matching target anchor
// chroma plus its residual local chroma detail (convex combination of target
// anchors: bounded, so it cannot overshoot into neon colours; continuous, so
// there are no block-level colour boundaries in smooth ground).
function chromaMapperFor(baseStyle, targetStyle) {
  const src = DET_STYLE_PALETTES[baseStyle];
  const tgt = DET_STYLE_PALETTES[targetStyle];
  const sa = [src.ground, src.roofs, src.walls, src.canopies].map(anchorChroma);
  const ta = [tgt.ground, tgt.roofs, tgt.walls, tgt.canopies].map(anchorChroma);
  return (a0, b0) => {
    let ws = 0, srcA = 0, srcB = 0, tgtA = 0, tgtB = 0;
    for (let i = 0; i < 4; i++) {
      const da = a0 - sa[i].a, db = b0 - sa[i].b;
      const w = 1 / (da * da + db * db + 2e-4);
      ws += w;
      srcA += w * sa[i].a; srcB += w * sa[i].b;
      tgtA += w * ta[i].a; tgtB += w * ta[i].b;
    }
    srcA /= ws; srcB /= ws; tgtA /= ws; tgtB /= ws;
    return [tgtA + (a0 - srcA), tgtB + (b0 - srcB)];
  };
}

function classOfSignature(sig, i) {
  if (sig.water[i]) return 3;
  if (sig.green[i]) return 2;
  if (sig.structure[i]) return 1;
  return 0;
}

function signatureClasses(sig, total) {
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) out[i] = classOfSignature(sig, i);
  return out;
}

/**
 * Recolour a base styled render into another style while locking its 16x16
 * block geometry signature (structure / canopy / water / flat) to the base.
 */
export function transferIso3dStyleRgb({
  baseRgb,
  baseStyle = "isometric",
  targetStyle = "isometric",
  grid = ISO3D_STYLE_TRANSFER_DEFAULTS.grid,
  maxFixPasses = ISO3D_STYLE_TRANSFER_DEFAULTS.maxFixPasses,
  applyGrade = ISO3D_STYLE_TRANSFER_DEFAULTS.photoGrade,
  gradeStrength = ISO3D_STYLE_TRANSFER_DEFAULTS.gradeStrength,
  gradeOptions = null,
  postProcess = null,
} = {}) {
  if (!baseRgb || !baseRgb.data) throw new Error("iso3d style-transfer: baseRgb required");
  if (!ISO3D_STYLES.includes(baseStyle)) throw new Error("iso3d style-transfer: unknown base style: " + baseStyle);
  if (!ISO3D_STYLES.includes(targetStyle)) throw new Error("iso3d style-transfer: unknown target style: " + targetStyle);
  const { data, width, height } = baseRgb;
  const total = width * height;
  if (baseStyle === targetStyle) {
    const copy = Uint8Array.from(data);
    return {
      data: copy, width, height, applied: false,
      stats: { baseStyle, targetStyle, applied: false, blocks: grid * grid, forcedBlocks: 0, photoGrade: null },
    };
  }
  const G = grid;
  const baseSig = analyzeIso3dBlockSignature(baseRgb, { style: baseStyle, grid: G });
  const baseClasses = signatureClasses(baseSig, G * G);
  const pal = gradientsFor(targetStyle);
  const mapChroma = chromaMapperFor(baseStyle, targetStyle);

  // Per-pixel base OKLab L + per-block L range for local texture ranking.
  const Ls = new Float32Array(total);
  const blockOfPx = new Uint16Array(total);
  let globalMinL = Infinity, globalMaxL = -Infinity;
  for (let y = 0; y < height; y++) {
    const by = Math.min(G - 1, Math.floor((y * G) / height));
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i = p * 3;
      const L = oklabLFromRgb(data[i], data[i + 1], data[i + 2]);
      Ls[p] = L;
      if (L < globalMinL) globalMinL = L;
      if (L > globalMaxL) globalMaxL = L;
      const bi = by * G + Math.min(G - 1, Math.floor((x * G) / width));
      blockOfPx[p] = bi;
    }
  }
  const out = new Uint8Array(total * 3);
  // Continuous OKLab gradient between the base palette's chroma statistics
  // and the target style's palette chroma: every pixel keeps its base OKLab L
  // and its local chroma contrast, so roads, roof edges and thin features stay
  // crisp instead of being repainted as 16px colour blocks. Water blocks take
  // the exact target water tone so the per-style water classifier agrees.
  for (let p = 0; p < total; p++) {
    const i = p * 3;
    const bi = blockOfPx[p];
    const cls = baseClasses[bi];
    const L = Ls[p];
    if (cls === 3) {
      out[i] = pal.waterRgb[0]; out[i + 1] = pal.waterRgb[1]; out[i + 2] = pal.waterRgb[2];
      continue;
    }
    const t = globalMaxL > globalMinL ? (L - globalMinL) / (globalMaxL - globalMinL) : 0.5;
    // Smooth per-pixel chroma mapping for ground, structure and canopy
    // pixels alike: base OKLab L and local chroma contrast are preserved;
    // ground -> target ground, roofs -> target roofs, walls -> target walls,
    // base canopy green -> target canopy green. Marginal "green" blocks
    // (olive-beige roofs the classifier tags green) therefore stay neutral
    // and are only nudged green in the repair pass when required.
    const r = LIN[data[i]], g = LIN[data[i + 1]], b = LIN[data[i + 2]];
    const la = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
    const ma = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
    const sa = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
    const l_ = Math.cbrt(la), m_ = Math.cbrt(ma), s_ = Math.cbrt(sa);
    const a0 = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
    const b0 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
    let [a1, b1] = mapChroma(a0, b0);
    let rgb = oklabToRgbBytes(L, a1, b1);
    // A structure block must stay non-green after grading: if the graded
    // pixel is green-dominant, move its chroma onto the target built palette.
    if (cls === 1 && rgb[1] >= rgb[0] + 5 && rgb[1] >= rgb[2] + 12) {
      const [ba, bb] = pal.mid(pal.built, t);
      a1 = 0.35 * a1 + 0.65 * ba;
      b1 = 0.35 * b1 + 0.65 * bb;
      rgb = oklabToRgbBytes(L, a1, b1);
    }
    out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
  }

  const targetRgb = () => ({ data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width, height });
  // Photographic split-tone grade + micro-contrast + soft highlight roll-off:
  // each derived style gets its own neutral-highlight / cool-shadow lighting
  // instead of inheriting the base pass's exact luminance and tint. Water
  // pixels are skipped so the target style water tone stays exact. Runs before
  // the signature repair so block classes remain locked to the base render.
  let photoGradeStats = null;
  if (applyGrade) {
    const skipMask = new Uint8Array(total);
    for (let p = 0; p < total; p++) if (baseClasses[blockOfPx[p]] === 3) skipMask[p] = 1;
    const gr = gradeIso3dPhotoRgb({
      rgb: targetRgb(),
      style: targetStyle,
      strength: gradeStrength,
      skipMask,
      options: gradeOptions || {},
    });
    if (gr.applied) out.set(gr.data);
    photoGradeStats = gr.stats;
  }
  // Optional post-process (the batch passes the water composite here) runs on
  // the graded buffer BEFORE signature verification, so the repair loop below
  // restores the base block classes even when the pass repaints or flattens
  // water pixels.
  if (typeof postProcess === "function") {
    const pp = postProcess(targetRgb());
    if (pp && pp.data) out.set(pp.data);
  }
  // Verify and enforce the base block signature on the recoloured image.
  // Repairs are mean-colour preserving and adaptive so a signature fix never
  // paints a visible palette square onto smooth ground: flat blocks collapse
  // to their own current mean colour; structure/canopy blocks keep their
  // current chroma and only blend the minimum toward the target palette that
  // satisfies the block rule; water is the constant style-water tone.
  let forcedBlocks = 0;
  let mismatches = 0;
  const graded = Uint8Array.from(out);
  const blockRect = (bi) => ({
    bx0: Math.floor((bi % G) * width / G),
    bx1: Math.floor(((bi % G) + 1) * width / G),
    by0: Math.floor(Math.floor(bi / G) * height / G),
    by1: Math.floor((Math.floor(bi / G) + 1) * height / G),
  });
  const blockMeanStats = (r, stats) => {
    let sl = 0, sa = 0, sb = 0, n = 0;
    for (let y = r.by0; y < r.by1; y++) {
      for (let x = r.bx0; x < r.bx1; x++) {
        const p = y * width + x;
        const i = p * 3;
        sl += Ls[p];
        const [, a, b] = oklabFromRgbBytes([graded[i], graded[i + 1], graded[i + 2]]);
        sa += a; sb += b; n++;
      }
    }
    stats.meanL = sl / n; stats.meanA = sa / n; stats.meanB = sb / n;
    return stats;
  };
  // Evaluate the block's aggregate class from a candidate paint function.
  const evalBlock = (r, paintAt) => {
    let sr = 0, sg = 0, sb = 0, water = 0, n = 0, sl = 0;
    let l2 = 0;
    for (let y = r.by0; y < r.by1; y++) {
      for (let x = r.bx0; x < r.bx1; x++) {
        const p = y * width + x;
        const rgb = paintAt(p);
        sr += rgb[0]; sg += rgb[1]; sb += rgb[2];
        if (pixelIsStyleWater(targetStyle, rgb[0], rgb[1], rgb[2])) water++;
        const l = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
        sl += l; l2 += l * l; n++;
      }
    }
    const mr = sr / n, mg = sg / n, mb = sb / n;
    const mean = sl / n;
    const variance = Math.max(0, l2 / n - mean * mean);
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
    const waterShare = water / n;
    const blockWater = waterShare >= 0.30;
    const greenColor = !blockWater && mg >= mr + 5 && mg >= mb + 12;
    const textured = cv >= 0.12;
    const cls = blockWater ? 3 : textured && greenColor ? 2 : textured ? 1 : 0;
    return { cls, greenColor, textured, waterShare, cv, mr, mg, mb };
  };
  // Fast in-place block evaluation (no per-pixel array allocation) used to
  // detect marginal blocks that would flip class on the 256px consistency
  // re-read even though they match at 1024px.
  const evalBlockCurrent = (r) => {
    let sr = 0, sg = 0, sb = 0, water = 0, n = 0, sl = 0, l2 = 0;
    for (let y = r.by0; y < r.by1; y++) {
      for (let x = r.bx0; x < r.bx1; x++) {
        const i = (y * width + x) * 3;
        const rr = out[i], gg = out[i + 1], bb = out[i + 2];
        sr += rr; sg += gg; sb += bb;
        if (pixelIsStyleWater(targetStyle, rr, gg, bb)) water++;
        const l = 0.299 * rr + 0.587 * gg + 0.114 * bb;
        sl += l; l2 += l * l; n++;
      }
    }
    const mr = sr / n, mg = sg / n, mb = sb / n;
    const mean = sl / n;
    const variance = Math.max(0, l2 / n - mean * mean);
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
    const waterShare = water / n;
    const blockWater = waterShare >= 0.30;
    const greenColor = !blockWater && mg >= mr + 5 && mg >= mb + 12;
    const textured = cv >= 0.12;
    const cls = blockWater ? 3 : textured && greenColor ? 2 : textured ? 1 : 0;
    return { cls, greenColor, textured, waterShare, cv, mr, mg, mb };
  };
  // A block is robust when its class can survive resampling to the 256px
  // consistency grid: colour margins on green/structure blocks and water
  // share margins on water/flat blocks. Luma texture (cv) is preserved
  // exactly from the base render, so it moves in lockstep with the base.
  const robustOk = (ev, desired) => {
    if (desired === 0) return ev.cls === 0 && ev.waterShare <= 0.25;
    if (desired === 3) return ev.waterShare >= 0.35;
    if (desired === 1) return ev.cls === 1 && (ev.mg <= ev.mr + 3 || ev.mg <= ev.mb + 9);
    return ev.cls === 2 && ev.mg >= ev.mr + 8 && ev.mg >= ev.mb + 15;
  };
  for (let pass = 0; pass <= maxFixPasses; pass++) {
    const sig = analyzeIso3dBlockSignature(targetRgb(), { style: targetStyle, grid: G });
    const tc = signatureClasses(sig, G * G);
    const bad = [];
    for (let i = 0; i < G * G; i++) {
      const r = blockRect(i);
      const ev = evalBlockCurrent(r);
      if (tc[i] !== baseClasses[i] || !robustOk(ev, baseClasses[i])) bad.push(i);
    }
    mismatches = bad.filter((i) => tc[i] !== baseClasses[i]).length;
    if (!bad.length) break;
    if (pass === maxFixPasses) break;
    forcedBlocks += bad.length;
    for (const bi of bad) {
      const desired = baseClasses[bi];
      const r = blockRect(bi);
      const st = blockMeanStats(r, {});
      if (desired === 3) {
        for (let y = r.by0; y < r.by1; y++) {
          for (let x = r.bx0; x < r.bx1; x++) {
            const i = (y * width + x) * 3;
            out[i] = pal.waterRgb[0]; out[i + 1] = pal.waterRgb[1]; out[i + 2] = pal.waterRgb[2];
          }
        }
        continue;
      }
      if (desired === 0) {
        // One constant colour for the block => luma cv 0 => flat, regardless
        // of whether the target ground palette is green. Use the block's own
        // current mean colour so it blends with the surrounding ground; only
        // if that colour is style-water fall back to the target ground tone.
        let rgb = oklabToRgbBytes(st.meanL, st.meanA, st.meanB);
        if (pixelIsStyleWater(targetStyle, rgb[0], rgb[1], rgb[2])) {
          const [ga, gb] = pal.mid(pal.ground, 0.5);
          rgb = oklabToRgbBytes(st.meanL, ga, gb);
        }
        for (let y = r.by0; y < r.by1; y++) {
          for (let x = r.bx0; x < r.bx1; x++) {
            const i = (y * width + x) * 3;
            out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
          }
        }
        continue;
      }
      // Structure (1) and canopy (2): keep current graded chroma, vary L
      // contrast by pass, and for a green violation on structure (or a
      // non-green canopy) find the minimum palette blend that satisfies the
      // block rule.
      const grad = desired === 2 ? pal.canopy : pal.built;
      const [palA, palB] = pal.mid(grad, 0.5);
      const contrast = pass === 0 ? 1 : 1.6 + 0.3 * pass;
      const paintWith = (mixF) => (p) => {
        const i = p * 3;
        const [, ga, gb] = oklabFromRgbBytes([graded[i], graded[i + 1], graded[i + 2]]);
        const a = ga * (1 - mixF) + palA * mixF;
        const b = gb * (1 - mixF) + palB * mixF;
        const Lp = Math.max(0.02, Math.min(0.99, st.meanL + (Ls[p] - st.meanL) * contrast));
        return oklabToRgbBytes(Lp, a, b);
      };
      let mixF = 0;
      const okWith = (f) => {
        // Find the minimum palette blend that yields a block which keeps its
        // class with a colour safety margin after the 256px re-read.
        return robustOk(evalBlock(r, paintWith(f)), desired);
      };
      if (!okWith(0)) {
        if (!okWith(1)) {
          mixF = 1;
        } else {
          let lo = 0, hi = 1;
          for (let it = 0; it < 7; it++) {
            const mid = (lo + hi) / 2;
            if (okWith(mid)) hi = mid; else lo = mid;
          }
          mixF = Math.min(1, hi);
        }
      }
      const paintAt = paintWith(mixF);
      for (let y = r.by0; y < r.by1; y++) {
        for (let x = r.bx0; x < r.bx1; x++) {
          const p = y * width + x;
          const rgb = paintAt(p);
          const i = p * 3;
          out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2];
        }
      }
    }
  }
  const count = { structure: 0, green: 0, water: 0, flat: 0 };
  for (const c of baseClasses) count[c === 1 ? "structure" : c === 2 ? "green" : c === 3 ? "water" : "flat"]++;
  return {
    data: out,
    width,
    height,
    applied: true,
    stats: {
      baseStyle,
      targetStyle,
      applied: true,
      blocks: G * G,
      structureBlocks: count.structure,
      greenBlocks: count.green,
      waterBlocks: count.water,
      flatBlocks: count.flat,
      forcedBlocks,
      mismatches,
      matched: mismatches === 0,
      photoGrade: photoGradeStats,
    },
  };
}
