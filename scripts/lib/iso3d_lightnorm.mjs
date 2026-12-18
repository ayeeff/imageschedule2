// scripts/lib/iso3d_lightnorm.mjs
//
// Deterministic GLOBAL LUMINANCE / LIGHTING normalization + light benchmark
// for Stage 1 iso3d renders, with no network and no model.
//
// WHY: the 3-set paid runs (150 pairs) showed the model picks its own exposure
// and time-of-day per call. Mean OKLab L per tile ranged 0.281-0.747 inside
// cyberpunk (relative range 103%), 0.357-0.807 inside sinosphere, 0.534-0.877
// inside studioghibli, and the SAME tile re-rolled on the next seed moved from
// mean L 0.361 to 0.747 (19246_13522 cyberpunk, seeds 42 -> 44). The prompt
// swatch tokens ask for "balanced twilight / daylight lighting" but the 4B
// model does not hold it across calls.
//
// THE FILTER (normalizeIso3dLightRgb): a single global EXPOSURE operation in
// linear light, not a tone-curve warp. OKLab L scales with the cube root of
// linear luminance, so scaling linear RGB by k scales L by k^(1/3) exactly and
// keeps hue / saturation (a,b scale with L). The linear gain k is chosen so the
// per-tile MEAN OKLab L lands on the style target (ISO3D_LIGHT_TARGETS), with
// up to 8 refinement passes so pixel clipping at the gamut edge is compensated.
// Because the gain is multiplicative it preserves local contrast (CV =
// std/mean luma is scale invariant); a percentile tone-curve prototype moved
// CV and flipped 6 gate verdicts on the offline rescore, this exposure variant
// keeps them (see the header note in iso3d_batch.mjs). In the batch the pass
// runs AFTER the gate verdict, because the gate judges the model output; the
// leveled tile is written under <out>/renders-light/ and never replaces the
// gated render under <out>/renders/.
//
// THE MEASURE (ISO3D_LIGHT_MAX_DEVIATION = 0.10):
//   per tile   m_i = mean OKLab L over all pixels (0..1)
//   per style  relRange_s = (max m_i - min m_i) / mean_s        over tiles of s
//   sample     relRange   = (max m_i - min m_i) / mean          over all tiles
//   benchmark  every style relRange_s <= 0.10 AND sample relRange <= 0.10
// summarizeIso3dLightRange computes exactly that; iso3d_light_measure.mjs is
// the CLI over a renders directory or a batch report.
import sharp from "sharp";

// One shared mean-OKLab-L target for all five styles: the benchmark is about
// lighting, not palette, so every style is pinned to the same level and the
// cross-style and within-style ranges collapse together.
export const ISO3D_LIGHT_TARGET_MEAN_L = 0.72;

export const ISO3D_LIGHT_TARGETS = Object.freeze({
  isometric: Object.freeze({ meanL: ISO3D_LIGHT_TARGET_MEAN_L }),
  studioghibli: Object.freeze({ meanL: ISO3D_LIGHT_TARGET_MEAN_L }),
  sinosphere: Object.freeze({ meanL: ISO3D_LIGHT_TARGET_MEAN_L }),
  rainforest: Object.freeze({ meanL: ISO3D_LIGHT_TARGET_MEAN_L }),
  cyberpunk: Object.freeze({ meanL: ISO3D_LIGHT_TARGET_MEAN_L }),
});

// Benchmark: mean OKLab L may not deviate by more than 10% across the sample.
export const ISO3D_LIGHT_MAX_DEVIATION = 0.10;

// Guard rails for the gain so a near-black or blown-out frame cannot explode.
export const ISO3D_LIGHT_GAIN_L_RANGE = Object.freeze([0.35, 2.5]);

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function encodeChannel(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

/** OKLab L from linear-light RGB (only the L channel is needed for the measure). */
function oklabLFromLinear(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  return 0.2104542553 * Math.cbrt(l) + 0.7936177850 * Math.cbrt(m) - 0.0040720468 * Math.cbrt(s);
}

export function srgbToOklab(r8, g8, b8) {
  const r = LIN[r8], g = LIN[g8], b = LIN[b8];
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

/**
 * Measure one render: mean / percentile OKLab L over every pixel.
 * rgb { data, width, height } RGB bytes.
 */
export function measureIso3dLightRgb(rgb) {
  if (!rgb || !rgb.data) throw new Error("iso3d-lightnorm: missing rgb");
  const { data, width, height } = rgb;
  const n = width * height;
  const Ls = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const L = oklabLFromLinear(LIN[data[i * 3]], LIN[data[i * 3 + 1]], LIN[data[i * 3 + 2]]);
    Ls[i] = L; sum += L;
  }
  const sorted = Float32Array.from(Ls).sort();
  const q = (p) => sorted[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))];
  return {
    meanL: +(sum / n).toFixed(4),
    p05: +q(0.05).toFixed(4), p50: +q(0.5).toFixed(4), p95: +q(0.95).toFixed(4),
  };
}

function meanOklabL(data, n) {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += oklabLFromLinear(LIN[data[i * 3]], LIN[data[i * 3 + 1]], LIN[data[i * 3 + 2]]);
  return sum / n;
}

/**
 * Pure core of the global exposure-based light normalization.
 * rgb       { data, width, height } RGB (Buffer / Uint8Array, 3 channels)
 * style     iso3d style key (selects ISO3D_LIGHT_TARGETS[style].meanL)
 * target    optional explicit { meanL } OKLab L target override
 * strength  0..1 blend of the exposure gain (default 1 = full leveling)
 * maxIter   refinement passes on the mean L after gamut clipping (default 8)
 * Returns { rgb, applied, stats }.
 */
export function normalizeIso3dLightRgb({ rgb, style, target = null, strength = 1, maxIter = 8, tol = 0.002 } = {}) {
  if (!rgb || !rgb.data) throw new Error("iso3d-lightnorm: missing rgb");
  const t = target || (style && ISO3D_LIGHT_TARGETS[style]);
  if (!t || !Number.isFinite(Number(t.meanL))) throw new Error("iso3d-lightnorm: unknown style: " + style);
  const s = Math.max(0, Math.min(1, Number.isFinite(Number(strength)) ? Number(strength) : 1));
  const { data, width, height } = rgb;
  const n = width * height;
  const Ls = new Float32Array(n);
  let sum0 = 0;
  for (let i = 0; i < n; i++) {
    const L = oklabLFromLinear(LIN[data[i * 3]], LIN[data[i * 3 + 1]], LIN[data[i * 3 + 2]]);
    Ls[i] = L; sum0 += L;
  }
  const sorted = Float32Array.from(Ls).sort();
  const q = (p) => sorted[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))];
  const mean0 = sum0 / n;
  const tMean = Math.max(0.05, Math.min(0.95, Number(t.meanL)));
  const rawRatio = mean0 > 1e-4 ? tMean / mean0 : 1;
  const capped = rawRatio < ISO3D_LIGHT_GAIN_L_RANGE[0] || rawRatio > ISO3D_LIGHT_GAIN_L_RANGE[1];
  const minG = Math.pow(ISO3D_LIGHT_GAIN_L_RANGE[0], s);
  const maxG = Math.pow(ISO3D_LIGHT_GAIN_L_RANGE[1], s);
  let gainL = Math.pow(Math.max(ISO3D_LIGHT_GAIN_L_RANGE[0], Math.min(ISO3D_LIGHT_GAIN_L_RANGE[1], rawRatio)), s);
  const initialGainL = gainL;
  let out = new Uint8Array(n * 3);
  let clipped = 0;
  let meanOut = mean0;
  let iters = 0;
  let prev = null;
  for (let it = 0; it < Math.max(1, maxIter); it++) {
    iters = it + 1;
    const k = gainL * gainL * gainL;
    clipped = 0;
    for (let i = 0; i < n; i++) {
      const r = LIN[data[i * 3]] * k, g = LIN[data[i * 3 + 1]] * k, b = LIN[data[i * 3 + 2]] * k;
      if (r > 1 || g > 1 || b > 1) clipped++;
      out[i * 3] = encodeChannel(r); out[i * 3 + 1] = encodeChannel(g); out[i * 3 + 2] = encodeChannel(b);
    }
    meanOut = meanOklabL(out, n);
    if (s <= 0 || Math.abs(meanOut - tMean) <= tol) break;
    // Secant step on mean(gain), clamped to the gain range and a sane step,
    // with a multiplicative fallback while only one point is known.
    let next;
    if (prev && Math.abs(gainL - prev.g) > 1e-4 && Math.abs(meanOut - prev.m) > 1e-6) {
      next = gainL + (tMean - meanOut) * (gainL - prev.g) / (meanOut - prev.m);
    } else {
      next = gainL * (tMean / meanOut);
    }
    if (!Number.isFinite(next) || next <= 0) next = gainL * (tMean / meanOut);
    next = Math.max(gainL * 0.25, Math.min(gainL * 4, next));
    next = Math.max(minG, Math.min(maxG, next));
    prev = { g: gainL, m: meanOut };
    gainL = next;
  }
  return {
    rgb: { data: Buffer.from(out), width, height },
    applied: Math.abs(gainL - 1) > 2e-3,
    stats: {
      style: style || null,
      strength: s,
      identity: +mean0.toFixed(4),
      targetMeanL: tMean,
      resultMeanL: +meanOut.toFixed(4),
      source: { p05: +q(0.05).toFixed(4), p50: +q(0.5).toFixed(4), p95: +q(0.95).toFixed(4) },
      gainL: +gainL.toFixed(4),
      gainLinear: +(gainL * gainL * gainL).toFixed(4),
      gainCapped: capped,
      initialGainL: +initialGainL.toFixed(4),
      iterations: iters,
      clippedFrac: +(clipped / n).toFixed(4),
      withinTolerance: Math.abs(meanOut - tMean) <= Math.max(tol, 0.004),
    },
  };
}
/**
 * Benchmark aggregate over per-tile samples [{ style, id?, meanL }].
 * Per style and over the whole sample: relative range = (max - min) / mean of
 * the tile mean OKLab L values. Pass when every style and the whole sample
 * stay within maxDeviation (default 0.10 = 10%).
 */
export function summarizeIso3dLightRange(samples, { maxDeviation = ISO3D_LIGHT_MAX_DEVIATION } = {}) {
  const list = (samples || []).filter((x) => x && Number.isFinite(Number(x.meanL)));
  if (!list.length) throw new Error("iso3d-lightnorm: no samples");
  const stat = (vals) => {
    const n = vals.length;
    const mean = vals.reduce((a, b) => a + b, 0) / n;
    const min = Math.min(...vals), max = Math.max(...vals);
    return {
      n, meanL: +mean.toFixed(4), minL: +min.toFixed(4), maxL: +max.toFixed(4),
      range: +(max - min).toFixed(4),
      relRange: mean > 0 ? +((max - min) / mean).toFixed(4) : null,
      maxDevFromMean: mean > 0 ? +(Math.max(Math.abs(max - mean), Math.abs(mean - min)) / mean).toFixed(4) : null,
    };
  };
  const styles = [...new Set(list.map((x) => x.style))];
  const perStyle = {};
  for (const st of styles) perStyle[st] = stat(list.filter((x) => x.style === st).map((x) => Number(x.meanL)));
  const overall = stat(list.map((x) => Number(x.meanL)));
  const stylesOk = styles.every((st) => perStyle[st].relRange !== null && perStyle[st].relRange <= maxDeviation);
  const sampleOk = overall.relRange !== null && overall.relRange <= maxDeviation;
  const failingStyles = styles.filter((st) => !(perStyle[st].relRange !== null && perStyle[st].relRange <= maxDeviation));
  return { maxDeviation, thresholdPct: +(maxDeviation * 100).toFixed(1), perStyle, overall, stylesOk, sampleOk, failingStyles, pass: stylesOk && sampleOk };
}

/**
 * Buffer wrapper: decode render PNG/JPEG, apply the global exposure leveling,
 * re-encode PNG. Returns { buf, applied, stats }.
 */
export async function normalizeIso3dLight({ renderBuf, style, target = null, strength = 1 } = {}) {
  const { data, info } = await sharp(renderBuf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-lightnorm: expected 3 channels, got " + info.channels);
  const core = normalizeIso3dLightRgb({ rgb: { data, width: info.width, height: info.height }, style, target, strength });
  if (!core.applied) return { buf: renderBuf, applied: false, stats: core.stats };
  const buf = await sharp(Buffer.from(core.rgb.data), {
    raw: { width: info.width, height: info.height, channels: 3 },
  }).png().toBuffer();
  return { buf, applied: true, stats: core.stats };
}

/** Measure a PNG/JPEG buffer: { meanL, p05, p50, p95 }. */
export async function measureIso3dLightBuffer(buf) {
  const { data, info } = await sharp(buf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error("iso3d-lightnorm: expected 3 channels, got " + info.channels);
  return measureIso3dLightRgb({ data, width: info.width, height: info.height });
}
