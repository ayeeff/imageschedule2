// scripts/lib/iso3d_component_composite.mjs
//
// Stage 3 v18 per-component masked compositing. Every connected component of
// the individual-building mask (parcels are already excluded by Stage 1) is
// treated as its own bounded synthesis window:
//   - interior component pixels keep the generated roof/facade texture;
//   - a small inward feather ring is edge-locked toward a crisp neutral eave
//     line so roofs stay flush with the footprint box edges;
//   - a small exterior feather ring clamps roof/wall spill toward the blurred
//     local ground base, so a generated compound cannot bleed past its box.
// Road/water vector strokes are composited AFTER this pass, so linework never
// runs inside an enclosed building polygon.
export const ISO3D_COMPONENT_COMPOSITE_DEFAULTS = Object.freeze({
  featherPx: 2,
  featherRef: 1024,
  edgeRgb: Object.freeze([58, 62, 68]),
  edgeOpacity: 0.35,
  spillRadiusPx: 4,
  spillRadiusRef: 1024,
  spillBlurPx: 3,
  spillBlurRef: 256,
  spillMix: 0.35,
  spillMaxDelta: 70,
  channelThreshold: 128,
  minComponentPixels: 1,
});

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function maskChannels(qaMask) {
  if (!qaMask) return null;
  if (qaMask.channels && qaMask.channels.building) {
    return { building: qaMask.channels.building, width: qaMask.width, height: qaMask.height };
  }
  if (!qaMask.data) return null;
  const mw = qaMask.width, mh = qaMask.height;
  const building = new Uint8Array(mw * mh);
  const channels = qaMask.channelsCount || 3;
  for (let p = 0; p < mw * mh; p++) building[p] = qaMask.data[p * channels] || 0;
  return { building, width: mw, height: mh };
}

function separableBlurRgb(src, W, H, radius) {
  const r = Math.max(0, Math.floor(radius));
  const n = W * H;
  const tmp = new Float32Array(n * 3);
  const out = new Float32Array(n * 3);
  const win = 2 * r + 1;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < H; y++) {
      let sum = 0;
      for (let x = -r; x <= r; x++) if (x >= 0 && x < W) sum += src[(y * W + x) * 3 + c];
      for (let x = 0; x < W; x++) {
        tmp[(y * W + x) * 3 + c] = sum / win;
        const add = x + r + 1, sub = x - r;
        if (add < W) sum += src[(y * W + add) * 3 + c];
        if (sub >= 0) sum -= src[(y * W + sub) * 3 + c];
      }
    }
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) if (y >= 0 && y < H) sum += tmp[(y * W + x) * 3 + c];
      for (let y = 0; y < H; y++) {
        out[(y * W + x) * 3 + c] = sum / win;
        const add = y + r + 1, sub = y - r;
        if (add < H) sum += tmp[(add * W + x) * 3 + c];
        if (sub >= 0) sum -= tmp[(sub * W + x) * 3 + c];
      }
    }
  }
  return out;
}

function dilate4(mask, W, H) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (mask[p]) { out[p] = 1; continue; }
      if (x > 0 && mask[p - 1]) out[p] = 1;
      else if (x < W - 1 && mask[p + 1]) out[p] = 1;
      else if (y > 0 && mask[p - W]) out[p] = 1;
      else if (y < H - 1 && mask[p + W]) out[p] = 1;
    }
  }
  return out;
}

function connectedComponents(mask, W, H, minPixels) {
  const seen = new Uint8Array(W * H);
  const comps = [];
  const stack = [];
  const nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let p0 = 0; p0 < W * H; p0++) {
    if (!mask[p0] || seen[p0]) continue;
    stack.length = 0;
    stack.push(p0);
    seen[p0] = 1;
    const pixels = [];
    while (stack.length) {
      const p = stack.pop();
      pixels.push(p);
      const x = p % W, y = (p - x) / W;
      for (const [dx, dy] of nb) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const q = ny * W + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (pixels.length >= minPixels) comps.push({ pixels, size: pixels.length });
  }
  return comps;
}

export function applyIso3dComponentCompositeRgb({
  renderRgb,
  qaMaskRgb = null,
  style = null,
  options = {},
} = {}) {
  if (!renderRgb || !renderRgb.data) throw new Error("iso3d-component-composite: renderRgb required");
  const O = { ...ISO3D_COMPONENT_COMPOSITE_DEFAULTS, ...options };
  const { width: W, height: H } = renderRgb;
  const src = renderRgb.data;
  const total = W * H;
  const refSize = Math.min(W, H);
  const featherPx = Math.max(1, Math.round((O.featherPx || 0) * refSize / Math.max(1, O.featherRef || 1024)));
  const spillRadiusPx = Math.max(1, Math.round((O.spillRadiusPx || 0) * refSize / Math.max(1, O.spillRadiusRef || 1024)));
  const blurRadius = Math.max(1, Math.round((O.spillBlurPx || 0) * refSize / Math.max(1, O.spillBlurRef || 256)));

  const ch = maskChannels(qaMaskRgb);
  const building = new Uint8Array(total);
  let buildingPixels = 0;
  if (ch) {
    const mw = ch.width || W, mh = ch.height || H;
    for (let y = 0; y < H; y++) {
      const my = mh === H ? y : Math.min(mh - 1, Math.floor((y * mh) / H));
      for (let x = 0; x < W; x++) {
        const mx = mw === W ? x : Math.min(mw - 1, Math.floor((x * mw) / W));
        if (ch.building[my * mw + mx] >= O.channelThreshold) { building[y * W + x] = 1; buildingPixels++; }
      }
    }
  }
  const out = Uint8Array.from(src);
  if (!buildingPixels) {
    return {
      data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width: W, height: H, applied: false,
      stats: {
        applied: false, style: style || null, components: 0, buildingPixels: 0, interiorPixels: 0, edgePixels: 0,
        spillPixels: 0, spillClampedPixels: 0, edgeChangedPixels: 0, spillChangedPixels: 0, changedPixels: 0,
        meanAbsDelta: 0, featherPx, spillRadiusPx, spillBlurPx: blurRadius,
      },
    };
  }

  const comps = connectedComponents(building, W, H, Math.max(1, O.minComponentPixels));
  // Boundary pixels of the building mask, then grow the ring inward by
  // featherPx - 1 steps while staying inside the building mask.
  let ring = new Uint8Array(total);
  let edgePixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      if (!building[p]) continue;
      const boundary = x === 0 || y === 0 || x === W - 1 || y === H - 1
        || !building[p - 1] || !building[p + 1] || !building[p - W] || !building[p + W];
      if (boundary) { ring[p] = 1; edgePixels++; }
    }
  }
  for (let step = 1; step < featherPx; step++) {
    const next = new Uint8Array(total);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!building[p] || ring[p]) continue;
        if ((x > 0 && ring[p - 1]) || (x < W - 1 && ring[p + 1]) || (y > 0 && ring[p - W]) || (y < H - 1 && ring[p + W])) {
          next[p] = 1; edgePixels++;
        }
      }
    }
    for (let p = 0; p < total; p++) if (next[p]) ring[p] = 1;
  }

  // Exterior spill ring: BFS-style multi-radius dilation outside the building
  // mask, storing the distance (1..spillRadiusPx) for feathered spill clamping.
  const spillDist = new Uint8Array(total);
  let frontier = building;
  let spillPixels = 0;
  for (let r = 1; r <= spillRadiusPx; r++) {
    const grown = dilate4(frontier, W, H);
    const next = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
      if (grown[p] && !building[p] && !spillDist[p]) { next[p] = 1; spillDist[p] = r; spillPixels++; }
    }
    frontier = next;
  }
  const blurred = spillPixels > 0 ? separableBlurRgb(src, W, H, blurRadius) : null;

  let interiorPixels = 0, edgeChangedPixels = 0, spillChangedPixels = 0, spillClampedPixels = 0;
  let changedPixels = 0, sumAbs = 0;
  const edgeMix = Math.max(0, Math.min(1, O.edgeOpacity));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const i = p * 3;
      const r0 = src[i], g0 = src[i + 1], b0 = src[i + 2];
      let nr = r0, ng = g0, nb = b0;
      if (building[p]) {
        if (ring[p]) {
          // Edge lock: pull the feathered boundary ring toward a crisp neutral
          // eave line so each roof stays flush with its footprint box edge.
          nr = r0 + (O.edgeRgb[0] - r0) * edgeMix;
          ng = g0 + (O.edgeRgb[1] - g0) * edgeMix;
          nb = b0 + (O.edgeRgb[2] - b0) * edgeMix;
        } else {
          interiorPixels++;
        }
      } else if (spillDist[p]) {
        const d = spillDist[p];
        const radial = 1 - (d - 1) / (spillRadiusPx + 1);
        const br = blurred[i], bg = blurred[i + 1], bb = blurred[i + 2];
        const mix = Math.max(0, Math.min(1, O.spillMix)) * radial;
        const clampCh = (v, b) => {
          let o = v + (b - v) * mix;
          const delta = o - b;
          const maxD = O.spillMaxDelta * radial;
          if (Math.abs(delta) > maxD) {
            o = b + Math.sign(delta) * maxD;
            spillClampedPixels++;
          }
          return o;
        };
        nr = clampCh(r0, br);
        ng = clampCh(g0, bg);
        nb = clampCh(b0, bb);
      }
      const rr = clampByte(nr), gg = clampByte(ng), bb = clampByte(nb);
      if (rr !== r0 || gg !== g0 || bb !== b0) {
        changedPixels++;
        sumAbs += Math.abs(rr - r0) + Math.abs(gg - g0) + Math.abs(bb - b0);
        if (building[p]) edgeChangedPixels++; else spillChangedPixels++;
        out[i] = rr; out[i + 1] = gg; out[i + 2] = bb;
      }
    }
  }
  const stats = {
    applied: changedPixels > 0,
    style: style || null,
    components: comps.length,
    buildingPixels,
    interiorPixels,
    edgePixels,
    spillPixels,
    spillClampedPixels,
    edgeChangedPixels,
    spillChangedPixels,
    changedPixels,
    meanAbsDelta: changedPixels ? +(sumAbs / (changedPixels * 3)).toFixed(3) : 0,
    featherPx,
    spillRadiusPx,
    spillBlurPx: blurRadius,
    edgeOpacity: edgeMix,
    edgeRgb: [...O.edgeRgb],
    spillMix: O.spillMix,
    spillMaxDelta: O.spillMaxDelta,
  };
  return {
    data: Buffer.from(out.buffer, out.byteOffset, out.byteLength),
    width: W,
    height: H,
    applied: stats.applied,
    stats,
  };
}
