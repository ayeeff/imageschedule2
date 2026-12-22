// scripts/lib/air_mask.mjs
//
// Detects "air" regions (transparent void, out-of-bounds black/white void, or
// bright/flat sky bands connected to the top/border of 3D/isometric tiles) so
// the satellite patcher can replace them with a clean, uniform sky fill and
// prevent AI FLUX from hallucinating structures or clouds in empty air.

export const GENERIC_AIR_RGB = [196, 220, 240]; // #c4dcf0 uniform clear sky

/**
 * Sample a smooth, structure-free vertical sky gradient centered on GENERIC_AIR_RGB.
 * @param {number} py - Row index [0, size)
 * @param {number} size - Tile height in pixels
 * @returns {[number, number, number]}
 */
export function sampleAirSkyColor(py, size) {
  const t = Math.max(0, Math.min(1, py / Math.max(1, size - 1)));
  const r = Math.round(186 + t * 20); // 186 -> 206
  const g = Math.round(212 + t * 16); // 212 -> 228
  const b = Math.round(236 + t * 8);  // 236 -> 244
  return [r, g, b];
}

/**
 * Build a binary mask (Uint8Array of 0/1, length size*size) of verified air/sky/void
 * pixels. Never marks pixels already claimed by waterBin or forestBin.
 *
 * @param {object} opts
 * @param {Uint8Array|Buffer} opts.rgb - RGB buffer (size * size * 3)
 * @param {Uint8Array|Buffer|null} [opts.alpha] - Optional alpha channel (size * size)
 * @param {number} opts.size - Tile width/height
 * @param {Uint8Array|null} [opts.waterBin] - Verified water mask
 * @param {Uint8Array|null} [opts.forestBin] - Verified forest mask
 * @param {number} [opts.minAirFrac=0.005] - Minimum fraction of tile to treat as air
 * @returns {{ airBin: Uint8Array, airPx: number, airFrac: number }}
 */
export function detectAirVoidMask({
  rgb,
  alpha = null,
  size,
  waterBin = null,
  forestBin = null,
  minAirFrac = 0.005,
}) {
  const n = size * size;
  const airBin = new Uint8Array(n);
  if (!rgb || rgb.length < n * 3) return { airBin, airPx: 0, airFrac: 0 };

  const isVoidCandidate = (i) => {
    if (waterBin?.[i] || forestBin?.[i]) return false;
    if (alpha && alpha[i] < 128) return true;
    const p = i * 3;
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // Out-of-bounds pure black or pure white void
    if (maxC <= 8 || minC >= 246) return true;
    // Bright low-saturation or sky-blue air (requires low local gradient below)
    const isBrightFlat = lum >= 165 && maxC - minC <= 45;
    const isSkyBlue = b >= r + 12 && lum >= 135 && maxC - minC <= 75;
    if (!isBrightFlat && !isSkyBlue) return false;

    const x = i % size, y = (i - x) / size;
    if (x > 0 && x < size - 1 && y > 0 && y < size - 1) {
      const pr = (i - 1) * 3, nx = (i + 1) * 3, up = (i - size) * 3, dn = (i + size) * 3;
      const grad =
        Math.abs(r - rgb[pr]) + Math.abs(r - rgb[nx]) +
        Math.abs(g - rgb[up + 1]) + Math.abs(g - rgb[dn + 1]) +
        Math.abs(b - rgb[pr + 2]) + Math.abs(b - rgb[dn + 2]);
      if (grad > 72) return false;
    }
    return true;
  };

  // Flood-fill from image borders (top row for sky/void; any border for pure black/white/alpha void)
  const visited = new Uint8Array(n);
  const q = new Int32Array(n);
  let head = 0, tail = 0;

  const trySeed = (i, topEdge) => {
    if (visited[i]) return;
    if (alpha && alpha[i] < 128) {
      visited[i] = 1; q[tail++] = i; return;
    }
    const p = i * 3;
    const maxC = Math.max(rgb[p], rgb[p + 1], rgb[p + 2]);
    const minC = Math.min(rgb[p], rgb[p + 1], rgb[p + 2]);
    if (maxC <= 8 || minC >= 246 || (topEdge && isVoidCandidate(i))) {
      if (!waterBin?.[i] && !forestBin?.[i]) {
        visited[i] = 1; q[tail++] = i;
      }
    }
  };

  for (let x = 0; x < size; x++) {
    trySeed(x, true);
    trySeed((size - 1) * size + x, false);
  }
  for (let y = 1; y < size - 1; y++) {
    trySeed(y * size, false);
    trySeed(y * size + (size - 1), false);
  }

  while (head < tail) {
    const cur = q[head++];
    airBin[cur] = 1;
    const x = cur % size, y = (cur - x) / size;
    if (x > 0 && !visited[cur - 1] && isVoidCandidate(cur - 1)) { visited[cur - 1] = 1; q[tail++] = cur - 1; }
    if (x < size - 1 && !visited[cur + 1] && isVoidCandidate(cur + 1)) { visited[cur + 1] = 1; q[tail++] = cur + 1; }
    if (y > 0 && !visited[cur - size] && isVoidCandidate(cur - size)) { visited[cur - size] = 1; q[tail++] = cur - size; }
    if (y < size - 1 && !visited[cur + size] && isVoidCandidate(cur + size)) { visited[cur + size] = 1; q[tail++] = cur + size; }
  }

  // Also include any interior alpha < 128 void pixels
  if (alpha) {
    for (let i = 0; i < n; i++) {
      if (alpha[i] < 128 && !waterBin?.[i] && !forestBin?.[i]) airBin[i] = 1;
    }
  }

  let airPx = 0;
  for (let i = 0; i < n; i++) if (airBin[i]) airPx++;
  const airFrac = airPx / n;
  if (airFrac < minAirFrac) {
    airBin.fill(0);
    return { airBin, airPx: 0, airFrac: 0 };
  }
  return { airBin, airPx, airFrac };
}
