// scripts/lib/iso3d_texture_patch.mjs
//
// Exemplar texture-patch synthesis for Stage-3 terrain/foliage repair.
// Replaces flat/blurry regions (such as off-footprint water washes or clamped
// park zones) by transferring real mid-scale (8x8 / 16x16) detail residuals
// from valid textured pixels in the same render, blended smoothly across tile
// boundaries onto a smooth base field. When no valid textured exemplars exist
// in the render, synthesizes organic multi-scale terrain/foliage clumps.
//
// Pure module: no sharp, no network, no IO.

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function hash2(ix, iy) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, y, step) {
  const fx = x / step, fy = y / step;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const n00 = hash2(x0, y0) - 0.5;
  const n10 = hash2(x0 + 1, y0) - 0.5;
  const n01 = hash2(x0, y0 + 1) - 0.5;
  const n11 = hash2(x0 + 1, y0 + 1) - 0.5;
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

/**
 * Collect valid textured patch origins (size P x P) from `validMask` where
 * >= 85% of pixels are valid and mid-scale 4x4 detail is present.
 */
function collectExemplarPatches(rgbData, W, H, validMask, P = 16) {
  const patches = [];
  const stride = Math.max(8, Math.floor(P / 2));
  const box4 = (x0, y0) => {
    let s = 0;
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
      const i = ((y0 + dy) * W + (x0 + dx)) * 3;
      s += 0.299 * rgbData[i] + 0.587 * rgbData[i + 1] + 0.114 * rgbData[i + 2];
    }
    return s / 16;
  };
  for (let py = 0; py + P <= H; py += stride) {
    for (let px = 0; px + P <= W; px += stride) {
      let validN = 0, sr = 0, sg = 0, sb = 0;
      for (let dy = 0; dy < P; dy++) {
        for (let dx = 0; dx < P; dx++) {
          const p = (py + dy) * W + (px + dx);
          if (!validMask[p]) continue;
          validN++;
          const i = p * 3;
          sr += rgbData[i]; sg += rgbData[i + 1]; sb += rgbData[i + 2];
        }
      }
      if (validN < P * P * 0.85) continue;
      let detail = 0, dn = 0;
      for (let dy = 0; dy + 7 < P; dy += 2) {
        for (let dx = 0; dx + 7 < P; dx += 2) {
          const gx = Math.abs(box4(px + dx, py + dy) - box4(px + dx + 4, py + dy));
          const gy = Math.abs(box4(px + dx, py + dy) - box4(px + dx, py + dy + 4));
          if (Math.max(gx, gy) >= 4.5) detail++;
          dn++;
        }
      }
      if (dn > 0 && detail / dn >= 0.12) {
        patches.push({
          x: px,
          y: py,
          meanR: sr / validN,
          meanG: sg / validN,
          meanB: sb / validN,
          detailScore: detail / dn,
        });
      }
      if (patches.length >= 96) return patches;
    }
  }
  return patches;
}

/**
 * Synthesize textured RGB values into `outData` at pixels where `targetMask[p]`
 * is truthy, using `baseFieldRgb(p)` + real exemplar patch residuals from
 * `validMask` (or multi-scale procedural clumps when no exemplar patches exist).
 * Non-target pixels in `outData` are untouched.
 */
export function synthesizeIso3dTexturePatches({
  srcData,
  outData,
  width: W,
  height: H,
  targetMask,
  validMask,
  baseRgbAt,
  isUnsafeColor = null,
  patchSize = 16,
  detailGain = 1.0,
  fallbackClumpAmp = 18,
  fallbackMode = "clumps",
} = {}) {
  const P = Math.max(8, Math.round(patchSize));
  const patches = validMask ? collectExemplarPatches(srcData, W, H, validMask, P) : [];
  const half = P >> 1;
  const gxN = Math.ceil(W / half) + 1;
  const gyN = Math.ceil(H / half) + 1;
  const pickPatch = (tx, ty) => {
    if (!patches.length) return null;
    const idx = Math.floor(hash2(tx + 11, ty + 29) * patches.length) % patches.length;
    return patches[idx];
  };
  let synthesized = 0;
  for (let y = 0; y < H; y++) {
    const ty0 = Math.floor(y / half);
    const fy = (y - ty0 * half) / half;
    const wy1 = 0.5 - 0.5 * Math.cos(Math.PI * fy);
    const wy0 = 1 - wy1;
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!targetMask[p]) continue;
      const [br, bg, bb] = baseRgbAt(p, x, y);
      let dr = 0, dg = 0, db = 0;
      if (patches.length > 0) {
        const tx0 = Math.floor(x / half);
        const fx = (x - tx0 * half) / half;
        const wx1 = 0.5 - 0.5 * Math.cos(Math.PI * fx);
        const wx0 = 1 - wx1;
        const corners = [
          [tx0, ty0, wx0 * wy0],
          [Math.min(gxN - 1, tx0 + 1), ty0, wx1 * wy0],
          [tx0, Math.min(gyN - 1, ty0 + 1), wx0 * wy1],
          [Math.min(gxN - 1, tx0 + 1), Math.min(gyN - 1, ty0 + 1), wx1 * wy1],
        ];
        for (const [cx, cy, wt] of corners) {
          const pat = pickPatch(cx, cy);
          const ox = ((x - cx * half) % P + P) % P;
          const oy = ((y - cy * half) % P + P) % P;
          const si = ((pat.y + oy) * W + (pat.x + ox)) * 3;
          dr += (srcData[si] - pat.meanR) * wt * detailGain;
          dg += (srcData[si + 1] - pat.meanG) * wt * detailGain;
          db += (srcData[si + 2] - pat.meanB) * wt * detailGain;
        }
      } else if (fallbackMode === "tree_canopy") {
        // Crisp ink-outlined isometric tree crowns over textured emerald turf
        // when the render had too few real tree exemplars to sample from.
        const scale = Math.max(0.25, Math.min(W, H) / 1024);
        const cell = Math.max(12, Math.round(28 * scale));
        const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
        const turfGrain = smoothNoise(x, y, 3) * 14 + smoothNoise(x + 11, y + 29, 9) * 10;
        let tr = br + turfGrain * 0.65, tg = bg + turfGrain * 1.0, tb = bb + turfGrain * 0.55;
        let treeHit = false, shadowHit = false;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const cxCell = gx + ox, cyCell = gy + oy;
            const hOcc = hash2(cxCell * 13 + 7, cyCell * 29 + 13) + 0.5;
            if (hOcc < 0.30) continue;
            const jx = (hash2(cxCell * 31, cyCell * 17) * 0.55) * cell;
            const jy = (hash2(cxCell * 19, cyCell * 37) * 0.55) * cell;
            const cx = (cxCell + 0.5) * cell + jx;
            const cy = (cyCell + 0.5) * cell + jy;
            const cpx = Math.max(0, Math.min(W - 1, Math.round(cx)));
            const cpy = Math.max(0, Math.min(H - 1, Math.round(cy)));
            if (!targetMask[cpy * W + cpx]) continue;
            const rad = (8.5 + (hash2(cxCell * 43, cyCell * 53) + 0.5) * 6.5) * scale;
            // Cast shadow to bottom-right
            const sdx = x - (cx + 3.5 * scale), sdy = y - (cy + 4.5 * scale);
            if (sdx * sdx + sdy * sdy <= (rad * 0.95) * (rad * 0.95)) shadowHit = true;
            const dx = x - cx, dy = y - cy;
            const d = Math.hypot(dx, dy);
            const theta = Math.atan2(dy, dx);
            const phase = (hash2(cxCell, cyCell) + 0.5) * Math.PI * 2;
            const rMod = rad * (1 + 0.13 * Math.sin(5 * theta + phase) + 0.06 * Math.cos(3 * theta - phase));
            if (d <= rMod) {
              const outlineW = Math.max(1.1, 1.5 * scale);
              if (d >= rMod - outlineW) {
                tr = 14; tg = 30; tb = 24;
              } else {
                const shade = (-dx - dy) / (Math.max(1, rMod) * 1.414);
                const leafTex = smoothNoise(x, y, 2) * 16;
                if (shade > 0.28) {
                  tr = 62 + leafTex * 0.7; tg = 166 + leafTex; tb = 78 + leafTex * 0.6;
                } else if (shade > -0.20) {
                  tr = 38 + leafTex * 0.6; tg = 124 + leafTex; tb = 52 + leafTex * 0.5;
                } else {
                  tr = 22 + leafTex * 0.5; tg = 76 + leafTex * 0.8; tb = 36 + leafTex * 0.4;
                }
              }
              treeHit = true;
              break;
            }
          }
          if (treeHit) break;
        }
        if (!treeHit && shadowHit) {
          tr = tr * 0.52; tg = tg * 0.56; tb = tb * 0.58;
        }
        dr = tr - br; dg = tg - bg; db = tb - bb;
      } else {
        // Multi-scale procedural foliage/earth clumps so fallback regions still
        // pass 4x4 mid-scale detail checks without flat patches.
        const c1 = smoothNoise(x, y, 7) * 0.55 + smoothNoise(x + 19, y + 37, 16) * 0.45;
        const c2 = smoothNoise(x + 5, y + 11, 3) * 0.25;
        const amp = (c1 + c2) * fallbackClumpAmp * 2.2;
        dr = amp * 0.85;
        dg = amp * 1.1;
        db = amp * 0.7;
      }
      let r = clampByte(br + dr);
      let g = clampByte(bg + dg);
      let b = clampByte(bb + db);
      if (isUnsafeColor && isUnsafeColor(r, g, b)) {
        r = clampByte(br);
        g = clampByte(bg);
        b = clampByte(bb);
      }
      const i = p * 3;
      outData[i] = r;
      outData[i + 1] = g;
      outData[i + 2] = b;
      synthesized++;
    }
  }
  return { synthesized, exemplarPatches: patches.length };
}
