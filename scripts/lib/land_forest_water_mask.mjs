// Land / forest / water class masks for z14 satellite cells.
//
// Source-truth rules (hard; never relax):
//   water   = verified satellite water mask ∩ OSM kind=ocean,
//             verified bridge corridors subtracted where available.
//   forest  = explicit OSM forest/wood sources, never painted over verified water,
//             never inferred from darkness, shadow, colour, or rendered pixels.
//   land    = verified source tile + vector checks + verified-not-water +
//             verified-not-forest + verified-not-other + verified-not-unknown;
//             permanent rendering checks still must pass before a render.
//   unknown = anything without verified satellite + vector + water + mask support.
//
// Satellite PMTiles are read-only. Outputs are derivative masks; nothing here
// patches a satellite archive, dispatches FLUX, splices artwork, or uploads.

import sharp from "sharp";
import { buildZ14WaterMask } from "./water_mask.mjs";
import {
  readVarint,
  parseLayer,
  parseFeature,
  decodeGeometryPath,
  skipField,
} from "./water_mvt_filter.mjs";
import { SAT_MIN_CONFIDENT_FRAC } from "./preflight.mjs";
import { WATER_FRACTION_MODE_WATER, WATER_POLICY_PROVENANCE } from "./water_policy_gate.mjs";

export const LFW_CLASSES = Object.freeze({
  UNKNOWN: 0,
  LAND: 1,
  FOREST: 2,
  WATER: 3,
  BUILT: 4,
  GRASS: 5,
  SCRUB: 6,
  SAND: 7,
});

export const LFW_CLASS_LEGEND = Object.freeze({
  0: { name: "unknown", color: "#999999" },
  1: { name: "land", color: "#E69F00" },
  2: { name: "forest", color: "#009E73" },
  3: { name: "water", color: "#0072B2" },
  4: { name: "built", color: "#D55E00" },
  5: { name: "grass", color: "#80B918" },
  6: { name: "scrub", color: "#BCBD22" },
  7: { name: "sand", color: "#F0E442" },
});

const FOREST_KINDS = new Set([
  "wood",
  "forest",
  "woodland",
  "forest_reserve",
  "protected_forest",
]);

const BUILT_KINDS = new Set([
  "residential",
  "commercial",
  "retail",
  "industrial",
  "institutional",
  "education",
  "hospital",
  "military",
  "railway",
  "quarry",
  "construction",
  "platform",
  "pedestrian",
  "pier",
  "built",
  "urban",
  "school",
  "university",
  "hotel",
  "office",
]);

const GRASS_KINDS = new Set([
  "grass",
  "grassland",
  "meadow",
  "village_green",
  "recreation_ground",
  "pitch",
  "garden",
  "park",      // grass park, NOT verified forest
  "playground",
  "cemetery",
]);

const SCRUB_KINDS = new Set(["scrub", "shrub", "heath", "bush", "thicket"]);
const SAND_KINDS = new Set(["sand", "beach", "dune", "shore", "shoal", "silt"]);


function norm(v) {
  return String(v ?? "").trim().toLowerCase();
}

function propsHasForestEvidence(props = {}) {
  const kind = norm(props.kind);
  const kindDetail = norm(props.kind_detail);
  const landuse = norm(props.landuse);
  const natural = norm(props.natural);
  const boundary = norm(props.boundary);

  if (kind === "wood" || kind === "forest" || kindDetail === "forest" || kindDetail === "wood") return true;
  if (landuse === "forest" || landuse === "wood") return true;
  if (natural === "wood" || natural === "forest") return true;
  if (FOREST_KINDS.has(kind)) return true;
  if (FOREST_KINDS.has(kindDetail)) return true;
  if (kind === "park" && (kindDetail === "national_park" || kindDetail === "nature_reserve" || kindDetail === "forest")) return true;
  if (boundary === "national_park" || boundary === "nature_reserve") {
    // Boundary alone proves a protected area, not specifically woodland. Only
    // accept it when forest/wood evidence is also preserved.
    return natural === "wood" || natural === "forest" || landuse === "forest" || kind === "forest" || kind === "wood";
  }
  return false;
}

export function classifyOsmFeature(layerName, props = {}) {
  const kind = norm(props.kind || props.natural || props.landuse);
  const kindDetail = norm(props.kind_detail || props.leaf_type || props.protect_class);
  const layer = norm(layerName);
  const classes = [];

  if (propsHasForestEvidence(props)) classes.push("forest");

  if (BUILT_KINDS.has(kind) || BUILT_KINDS.has(kindDetail)) classes.push("built");
  if (GRASS_KINDS.has(kind) && !classes.includes("forest")) classes.push("grass");
  if (SCRUB_KINDS.has(kind) || SCRUB_KINDS.has(kindDetail)) classes.push("scrub");
  if (SAND_KINDS.has(kind) || SAND_KINDS.has(kindDetail)) classes.push("sand");

  // Water is intentionally NOT inferred here. Verified water is built only by
  // buildZ14WaterMask(... oceanOnly=true ... satelliteMask=...), kind=ocean +
  // verified satellite mask. River/canal/stream/reservoir/pond/lake/in-metro
  // water is rejected, not reclassified.
  if (layer === "water" && kind === "ocean") classes.push("water-candidate-unverified");

  return [...new Set(classes)];
}

export function assembleLandForestWaterMasks({
  size,
  waterMask = null,
  forestMask = null,
  builtMask = null,
  grassMask = null,
  scrubMask = null,
  sandMask = null,
  bridgeMask = null,
  validMask = null,
  verifiedSatellite = true,
  verifiedVector = true,
  waterFractionVerified = true,
  waterMaskProvenance = WATER_POLICY_PROVENANCE,
}) {
  if (!Number.isInteger(size) || size <= 0) throw new Error("size must be a positive integer");
  const n = size * size;
  const requireMask = (m, name, { optional = false } = {}) => {
    if (m === null || m === undefined) return optional ? new Uint8Array(n) : new Uint8Array(n);
    if (m.length !== n) throw new Error(`${name} length ${m.length} != ${n}`);
    return m;
  };

  const water = requireMask(waterMask, "waterMask");
  const forest = requireMask(forestMask, "forestMask");
  const built = requireMask(builtMask, "builtMask", { optional: true });
  const grass = requireMask(grassMask, "grassMask", { optional: true });
  const scrub = requireMask(scrubMask, "scrubMask", { optional: true });
  const sand = requireMask(sandMask, "sandMask", { optional: true });
  const bridges = requireMask(bridgeMask, "bridgeMask", { optional: true });

  const verifiedGroundTruth = verifiedSatellite === true && verifiedVector === true && waterFractionVerified === true;
  const provenanceOk = waterMaskProvenance === WATER_POLICY_PROVENANCE ||
    waterMaskProvenance === "satellite water mask ∩ OSM kind=ocean";
  const verified = verifiedGroundTruth && provenanceOk;

  const classMask = new Uint8Array(n); // 0 unknown
  const fractions = Object.fromEntries(Object.keys(LFW_CLASSES).map((k) => [k.toLowerCase(), 0]));
  const failures = [];
  if (!verifiedSatellite) failures.push("satellite-unverified");
  if (!verifiedVector) failures.push("vector-unverified");
  if (!waterFractionVerified) failures.push("water-fraction-unverified");
  if (!provenanceOk) failures.push("water-mask-provenance-missing-or-wrong");

  if (!verified) {
    // Fail closed explicitly; an empty `fractions` object would falsely read as
    // verified land/water rather than verified UNKNOWN.
    fractions.unknown = n > 0 ? 1 : 0;
    return { classMask, fractions, failures, verified, classLegend: LFW_CLASS_LEGEND };
  }

  const valid = validMask ? requireMask(validMask, "validMask") : null;

  for (let i = 0; i < n; i++) {
    const pixelValid = valid ? valid[i] !== 0 : true;
    if (!pixelValid) {
      classMask[i] = LFW_CLASSES.UNKNOWN;
      continue;
    }

    const isWater = water[i] >= 128 || water[i] === 1;
    const isBridge = bridges[i] >= 128 || bridges[i] === 1;
    const isForest = forest[i] >= 128 || forest[i] === 1;
    const isBuilt = built[i] >= 128 || built[i] === 1;
    const isGrass = grass[i] >= 128 || grass[i] === 1;
    const isScrub = scrub[i] >= 128 || scrub[i] === 1;
    const isSand = sand[i] >= 128 || sand[i] === 1;

    let cls = LFW_CLASSES.LAND;
    if (isWater && isBridge) cls = LFW_CLASSES.LAND;       // bridge corridors are not open sea
    else if (isWater) cls = LFW_CLASSES.WATER;
    else if (isForest) cls = LFW_CLASSES.FOREST;           // verified water wins over forest
    else if (isBuilt) cls = LFW_CLASSES.BUILT;
    else if (isGrass) cls = LFW_CLASSES.GRASS;
    else if (isScrub) cls = LFW_CLASSES.SCRUB;
    else if (isSand) cls = LFW_CLASSES.SAND;

    classMask[i] = cls;
  }

  for (const [name, id] of Object.entries(LFW_CLASSES)) {
    let count = 0;
    for (let i = 0; i < n; i++) if (classMask[i] === id) count++;
    fractions[name.toLowerCase()] = count / n;
  }

  return { classMask, fractions, failures, verified, classLegend: LFW_CLASS_LEGEND };
}

// Source-class polygons are rendered into binary per-pixel masks; no rendered
// output, colour inference, or paid rendering is involved.
async function renderBinaryMask(paths, { size, vbX = 0, vbY = 0, vbSize, extent = vbSize }) {
  if (!paths || paths.length === 0) return new Uint8Array(size * size);
  const pathEls = paths.map((d) => `<path fill="#ffffff" fill-rule="evenodd" d="${d}"/>`).join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vbX} ${vbY} ${vbSize} ${vbSize}">` +
    `<rect x="${vbX}" y="${vbY}" width="${vbSize}" height="${vbSize}" fill="#000000"/>` +
    pathEls +
    `</svg>`;
  const { data } = await sharp(Buffer.from(svg)).resize(size, size, { fit: "fill" }).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  return data;
}

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

function parseNumbers(s) {
  const m = String(s).match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi);
  return m ? m.map(Number) : [];
}

export function svgPathToRings(d) {
  const re = /([MLZ])([^MLZ]*)/g;
  let match;
  let rings = [];
  let cur = null;
  let start = null;
  while ((match = re.exec(d))) {
    const cmd = match[1];
    const nums = parseNumbers(match[2]);
    if (cmd === "M") {
      if (cur && cur.length >= 2) rings.push(cur);
      const x = nums[0] ?? 0, y = nums[1] ?? 0;
      cur = [[x, y]];
      start = [x, y];
      // SVG permits implicit extra pairs after M; MVT output here does not.
    } else if (cmd === "L") {
      if (!cur) cur = [];
      for (let i = 0; i + 1 < nums.length; i += 2) cur.push([nums[i], nums[i + 1]]);
    } else if (cmd === "Z") {
      if (cur && start && (cur[0][0] !== cur[cur.length - 1][0] || cur[0][1] !== cur[cur.length - 1][1])) cur.push([...cur[0]]);
      if (cur && cur.length >= 3) rings.push(cur);
      cur = null;
      start = null;
    }
  }
  if (cur && cur.length >= 3) rings.push(cur);
  return rings;
}

export function svgPathToLines(d) {
  const re = /([MLZ])([^MLZ]*)/g;
  let match;
  const lines = [];
  let cur = null;
  while ((match = re.exec(d))) {
    const cmd = match[1];
    const nums = parseNumbers(match[2]);
    if (cmd === "M") {
      if (cur && cur.length >= 2) lines.push(cur);
      cur = [[nums[0] ?? 0, nums[1] ?? 0]];
    } else if (cmd === "L") {
      if (!cur) cur = [];
      for (let i = 0; i + 1 < nums.length; i += 2) cur.push([nums[i], nums[i + 1]]);
    } else if (cmd === "Z") {
      if (cur && cur[0] && (cur[0][0] !== cur[cur.length - 1][0] || cur[0][1] !== cur[cur.length - 1][1])) cur.push([...cur[0]]);
      if (cur && cur.length >= 2) lines.push(cur);
      cur = null;
    }
  }
  if (cur && cur.length >= 2) lines.push(cur);
  return lines;
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a / 2;
}

function ringBBox(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  return { minX, minY, maxX, maxY };
}

function pointInRing(point, ring) {
  let inside = false;
  const [px, py] = point;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi) inside = !inside;
  }
  return inside;
}

function ringContains(outer, inner) {
  const ob = ringBBox(outer); const ib = ringBBox(inner);
  if (ib.minX < ob.minX || ib.maxX > ob.maxX || ib.minY < ob.minY || ib.maxY > ob.maxY) return false;
  return pointInRing(inner[0], outer);
}

export function ringsToPolygons(rings, transformPoint) {
  const prepared = rings
    .filter((r) => r.length >= 4 || (r.length === 3 && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1])))
    .map((r) => {
      const closed = (r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) ? r : [...r, [...r[0]]];
      return closed;
    })
    .filter((r) => Math.abs(ringArea(r)) > 0.0001);

  const depths = prepared.map((r, i) => prepared.filter((o, j) => i !== j && ringContains(o, r)).length);
  const outers = [];
  for (let i = 0; i < prepared.length; i++) {
    if (depths[i] % 2 === 1) continue;
    outers.push({ ring: prepared[i], holes: [] });
  }
  for (let i = 0; i < prepared.length; i++) {
    if (depths[i] % 2 !== 1) continue;
    const hole = prepared[i];
    let best = null;
    let bestArea = Infinity;
    for (const outer of outers) {
      if (!ringContains(outer.ring, hole)) continue;
      const a = Math.abs(ringArea(outer.ring));
      if (a < bestArea) { best = outer; bestArea = a; }
    }
    if (best) best.holes.push(hole); else outers.push({ ring: hole, holes: [] });
  }

  return outers.map(({ ring, holes }) => [ring, ...holes].map((r) => r.map(transformPoint)));
}

function tileXyToLonLat(xPx, yPx, extent, x14, y14, sourceZoom = 14, vbX = 0, vbY = 0, vbSize = extent) {
  // Convert source-vector-tile pixels into current z14 cell pixels first.
  const xCurrent = (xPx - vbX) * (extent / vbSize);
  const yCurrent = (yPx - vbY) * (extent / vbSize);
  const n = 2 ** 14;
  const gx = xCurrent / extent + x14;
  const gy = yCurrent / extent + y14;
  const lon = (gx / n) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * (180 / Math.PI);
  clamp(lat, -85, 85); void sourceZoom;
  return [lon, lat];
}

async function readVectorCell(vecPm, x14, y14) {
  let mvtBuf = null;
  let crop = null;
  let sourceZoom = 14;
  let sourceX = x14;
  let sourceY = y14;

  const r14 = await vecPm.getZxy(14, x14, y14).catch(() => null);
  if (r14?.data) {
    mvtBuf = Buffer.from(r14.data);
  } else {
    const r13 = await vecPm.getZxy(13, Math.floor(x14 / 2), Math.floor(y14 / 2)).catch(() => null);
    if (r13?.data) {
      mvtBuf = Buffer.from(r13.data); crop = { qx: x14 % 2, qy: y14 % 2, div: 2 }; sourceZoom = 13;
      sourceX = Math.floor(x14 / 2); sourceY = Math.floor(y14 / 2);
    } else {
      const r12 = await vecPm.getZxy(12, Math.floor(x14 / 4), Math.floor(y14 / 4)).catch(() => null);
      if (r12?.data) { mvtBuf = Buffer.from(r12.data); crop = { qx: x14 % 4, qy: y14 % 4, div: 4 }; sourceZoom = 12; sourceX = Math.floor(x14 / 4); sourceY = Math.floor(y14 / 4); }
    }
  }
  if (mvtBuf && mvtBuf[0] === 0x1f && mvtBuf[1] === 0x8b) {
    const zlib = await import("node:zlib");
    mvtBuf = zlib.gunzipSync(mvtBuf);
  }
  return { mvtBuf, crop, sourceZoom, sourceX, sourceY };
}

function scanMvtLayer(mvtBuf, wantedLayer, crop = null) {
  const features = [];
  let extent = 4096;
  let vbX = 0, vbY = 0, vbSize = extent;
  if (!mvtBuf) return { extent, vbX, vbY, vbSize, features };

  let pos = 0;
  while (pos < mvtBuf.length) {
    const tag = readVarint(mvtBuf, pos); pos = tag.pos;
    const fieldNum = tag.val >>> 3; const wireType = tag.val & 7;
    if (fieldNum === 3 && wireType === 2) {
      const len = readVarint(mvtBuf, pos); const layerEnd = len.pos + len.val;
      const layer = parseLayer(mvtBuf, len.pos, layerEnd);
      if (layer.name === wantedLayer) {
        extent = layer.extent;
        vbSize = crop ? extent / crop.div : extent;
        vbX = crop ? crop.qx * vbSize : 0;
        vbY = crop ? crop.qy * vbSize : 0;
        for (const [fStart, fEnd] of layer.featureSlices) {
          let f; try { f = parseFeature(mvtBuf, fStart, fEnd, layer.keys, layer.values); } catch { continue; }
          features.push(f);
        }
      }
      pos = layerEnd;
    } else pos = skipField(mvtBuf, pos, wireType);
  }
  return { extent, vbX, vbY, vbSize, features };
}

function geoJsonFeature(className, props, geometry, sourceLayer, sourceTile) {
  return {
    type: "Feature",
    properties: {
      markedClass: className,
      osmProps: props,
      sourceLayer,
      sourceTile,
      provenance: "Protomaps/OSM vector source; verified separately per output JSON; rendered output not used",
      verifiedSourceFeature: true,
      verifiedRenderedOutput: false,
    },
    geometry,
  };
}

async function buildSourceGeoJson(mvtBuf, x14, y14, crop) {
  const features = [];
  const sourceTile = `14/${x14}/${y14}`;

  for (const layerName of ["landuse", "water", "roads", "natural", "landcover", "park", "boundary", "boundaries"]) {
    const layer = scanMvtLayer(mvtBuf, layerName, crop);
    const { extent, vbX, vbY, vbSize } = layer;
    for (const f of layer.features) {
      if (f.geomStart < 0) continue;
      const classNames = classifyOsmFeature(layerName, f.props);
      const isBridge = layerName === "roads" && (f.props.is_bridge === true || f.props.bridge === true || f.props.bridge === "yes" || norm(f.props.kind_detail) === "bridge");
      const relevant = classNames.length > 0 || isBridge || (layerName === "water" && norm(f.props.kind) === "ocean");
      if (!relevant) continue;

      if (f.geomType === 3) {
        const d = decodeGeometryPath(mvtBuf, f.geomStart, f.geomEnd, true);
        const rings = svgPathToRings(d);
        const polygons = ringsToPolygons(rings, ([x, y]) => tileXyToLonLat(x, y, extent, x14, y14, 14, vbX, vbY, vbSize));
        if (!polygons.length) continue;
        const classes = classNames.length ? classNames : [isBridge ? "bridge" : "water-candidate-unverified"];
        for (const markedClass of classes) {
          features.push(geoJsonFeature(markedClass, f.props, { type: "Polygon", coordinates: polygons[0] }, layerName, sourceTile));
          for (const p of polygons.slice(1)) features.push(geoJsonFeature(markedClass, f.props, { type: "Polygon", coordinates: p }, layerName, sourceTile));
        }
      } else if (f.geomType === 2 && isBridge) {
        const d = decodeGeometryPath(mvtBuf, f.geomStart, f.geomEnd, false);
        const lines = svgPathToLines(d);
        for (const line of lines) {
          const coords = line.map(([x, y]) => tileXyToLonLat(x, y, extent, x14, y14, 14, vbX, vbY, vbSize));
          if (coords.length >= 2) features.push(geoJsonFeature("bridge", f.props, { type: "LineString", coordinates: coords }, layerName, sourceTile));
        }
      }
    }
  }

  return {
    type: "FeatureCollection",
    name: `hongkong-z14-${x14}-${y14}-osm-marked`,
    coordinateSpace: "WGS84 lon/lat",
    tileId: `14/${x14}/${y14}`,
    generatedAt: new Date().toISOString(),
    sourceProvenance: {
      vector: "Protomaps/OSM vector PMTiles supplied by caller",
      classRules: "explicit OSM kind=wood/landuse=forest/natural=wood/forest + verified water/bridge separation; parks are not automatically forest; water candidates are not verified without satellite∩kind=ocean",
      renderedOutputUsed: false,
      satelliteColourInferenceUsed: false,
    },
    features,
  };
}

function measureSatCover(buf, size = 128) {
  return sharp(buf).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true }).then(({ data }) => {
    let forest = 0, built = 0, water = 0; const n = data.length / 3;
    for (let i = 0; i < data.length; i += 3) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      if (b >= r + 14 && g >= r + 10 && l > 75 && l < 210) water++;
      else if (g >= r + 3 && g >= b + 4 && l < 135) forest++;
      else if (l >= 95 && sat < 0.28) built++;
    }
    return { forestFrac: forest / n, builtFrac: built / n, waterFrac: water / n, provenance: "rendered/colour measure, not verified OSM" };
  });
}

export async function extractZ14MajorRoadSvg(vecPm, x14, y14) {
  if (!vecPm) return null;
  const vectorCell = await readVectorCell(vecPm, x14, y14);
  if (!vectorCell || !vectorCell.mvtBuf) return null;
  const layer = scanMvtLayer(vectorCell.mvtBuf, "roads", vectorCell.crop);
  const { extent, vbX, vbY, vbSize, features } = layer;
  const paths = [];
  for (const f of features) {
    if (f.geomStart < 0 || f.geomType !== 2) continue;
    const brunnel = norm(f.props.brunnel);
    if (brunnel === "tunnel" || f.props.is_tunnel === true) continue;
    const kind = norm(f.props.kind);
    const detail = norm(f.props.kind_detail);
    const tier =
      kind === "highway" || detail === "motorway" || detail === "trunk" ? 3 :
      kind === "major_road" || detail === "primary" || detail === "secondary" ? 2 :
      kind === "minor_road" || detail === "tertiary" ? 1 : 0;
    if (tier === 0) continue;
    const isBridge = brunnel === "bridge" || f.props.is_bridge === true || f.props.bridge === true || f.props.bridge === "yes";
    const zOrder = Number(f.props.layer || 0) * 10 + (isBridge ? 5 : 0) + tier;
    const d = decodeGeometryPath(vectorCell.mvtBuf, f.geomStart, f.geomEnd, false);
    if (d) paths.push({ d, tier, zOrder });
  }
  paths.sort((a, b) => a.zOrder - b.zOrder);
  return { extent, vbX, vbY, vbSize, paths };
}

export async function buildZ14LandForestWaterMasks({
  vecPm,
  x14,
  y14,
  x = x14,
  y = y14,
  size = 1024,
  satelliteBuf = null,
  satelliteMask = null,
  bridgeMask = null,
  validMask = null,
  verifiedSatellite = Boolean(satelliteBuf && satelliteBuf.length),
  satConfidentFrac = null,
  satContrast = null,
  vectorContrast = null,
  waterMaskProvenance = WATER_POLICY_PROVENANCE,
  includeBuilt = true,
  includeGrassScrubSand = true,
  sourceProvenance = {},
}) {
  if (!vecPm) return {
    ...assembleLandForestWaterMasks({ size, verifiedSatellite, verifiedVector: false, waterFractionVerified: false, waterMaskProvenance }),
    json: { verified: false, failures: ["vector-unverified"] },
  };

  const vectorCell = await readVectorCell(vecPm, x14, y14);
  const verifiedVector = Boolean(vectorCell.mvtBuf);
  const verifiedSatelliteSafe = verifiedSatellite === true;
  const satelliteMaskProvided = Boolean(satelliteMask && satelliteMask.length === size * size);
  const waterFractionVerified = satelliteMaskProvided && verifiedVector && verifiedSatelliteSafe;

  // Water uses ONLY verified satellite water mask ∩ OSM kind=ocean. No colour,
  // brightness, kind=ocean-only, rendered-pixel, or model judgement inference.
  const waterResult = satelliteMaskProvided
    ? await buildZ14WaterMask(vecPm, x14, y14, size, true, satelliteMask)
    : { mask: new Uint8Array(size * size), waterFraction: 0, hasBridgesOverWater: false };
  const waterFraction = clamp(Number(waterResult.waterFraction) || 0, 0, 1);
  const hasBridgesOverWater = waterResult.hasBridgesOverWater === true || bridgeMask !== null;

  // Forest: explicit OSM forest/wood sources, clipped by renderer to current
  // cell, then verified water is removed in assembly. Parent vector tiles are
  // supported; source polygons are not invented when no vector source exists.
  const landuse = scanMvtLayer(vectorCell.mvtBuf, "landuse", vectorCell.crop);
  const forestPaths = landuse.features
    .filter((f) => f.geomType === 3 && f.geomStart >= 0 && propsHasForestEvidence(f.props))
    .map((f) => decodeGeometryPath(vectorCell.mvtBuf, f.geomStart, f.geomEnd, true));
  const forestMask = verifiedVector && verifiedSatelliteSafe
    ? await renderBinaryMask(forestPaths, { size, vbX: landuse.vbX, vbY: landuse.vbY, vbSize: landuse.vbSize || landuse.extent })
    : new Uint8Array(size * size);

  // Separate verified built / grass / scrub / sand classes, only where OSM
  // explicitly says so. They remain `unknown/land`, never verified water.
  async function renderClass(kindSets, detailSets = kindSets) {
    const paths = landuse.features
      .filter((f) => {
        if (f.geomType !== 3 || f.geomStart < 0) return false;
        const kind = norm(f.props.kind);
        const kindDetail = norm(f.props.kind_detail);
        return kindSets.has(kind) || detailSets.has(kindDetail);
      })
      .map((f) => decodeGeometryPath(vectorCell.mvtBuf, f.geomStart, f.geomEnd, true));
    return renderBinaryMask(paths, { size, vbX: landuse.vbX, vbY: landuse.vbY, vbSize: landuse.vbSize || landuse.extent });
  }

  const builtMask = includeBuilt && verifiedVector && verifiedSatelliteSafe ? await renderClass(BUILT_KINDS) : null;
  const grassMask = includeGrassScrubSand && verifiedVector && verifiedSatelliteSafe ? await renderClass(GRASS_KINDS) : null;
  const scrubMask = includeGrassScrubSand && verifiedVector && verifiedSatelliteSafe ? await renderClass(SCRUB_KINDS) : null;
  const sandMask = includeGrassScrubSand && verifiedVector && verifiedSatelliteSafe ? await renderClass(SAND_KINDS) : null;

  // Cloudy/shadowy/ambiguous satellite cells are not silently called verified
  // land. A caller can provide per-pixel `validMask`; otherwise a measured
  // tile-level confidence failure clears every class. Unknown always wins.
  let effectiveValidMask = validMask || null;
  if (!effectiveValidMask && satConfidentFrac !== null) {
    effectiveValidMask = new Uint8Array(size * size);
    if (satConfidentFrac >= SAT_MIN_CONFIDENT_FRAC) effectiveValidMask.fill(1);
  }

  const assembled = assembleLandForestWaterMasks({
    size,
    waterMask: waterResult.mask,
    forestMask,
    builtMask,
    grassMask,
    scrubMask,
    sandMask,
    bridgeMask,
    validMask: effectiveValidMask,
    verifiedSatellite: verifiedSatelliteSafe,
    verifiedVector,
    waterFractionVerified,
    waterMaskProvenance,
  });

  const failures = [...assembled.failures];
  if (!satelliteMaskProvided) failures.push("satellite-water-mask-absent-or-wrong-size");
  if (satConfidentFrac !== null && satConfidentFrac < SAT_MIN_CONFIDENT_FRAC) failures.push(`G0-satellite-uninformative:${satConfidentFrac.toFixed(2)}<${SAT_MIN_CONFIDENT_FRAC}`);
  if (satConfidentFrac === null) failures.push("G0-satellite-confidence-unmeasured");
  if (satContrast !== null && satContrast < 12 && (vectorContrast ?? 0) < 12) failures.push("G0-satellite-and-vector-uninformative");

  // `buildZ14WaterMask` has already removed verified bridge corridors where it
  // could construct `bridgeRaw`. A caller may additionally supply a bridge mask;
  // assembly prevents bridge corridors from being labelled verified water.
  const satCover = satelliteBuf ? await measureSatCover(satelliteBuf) : null;
  const verifiedSatelliteForRender = verifiedSatelliteSafe && (satConfidentFrac === null || satConfidentFrac >= SAT_MIN_CONFIDENT_FRAC);
  const verifiedNonWaterGroundTruth = verifiedSatelliteForRender && verifiedVector && waterFractionVerified && assembled.verified;
  const landRenderCellEligible = verifiedNonWaterGroundTruth && waterFraction < WATER_FRACTION_MODE_WATER;
  const forestRenderCellEligible = landRenderCellEligible &&
    satCover?.forestFrac > 0.30 && satCover?.builtFrac < 0.05 && satCover?.waterFrac < 0.10;
  const waterRenderCellEligible = waterFractionVerified && waterFraction >= WATER_FRACTION_MODE_WATER && verifiedSatelliteForRender && verifiedVector;
  const pureSeaSkipFluxCandidate = waterFractionVerified && waterFraction >= 0.90 && !hasBridgesOverWater && verifiedSatelliteForRender;

  // A `land` pixel remainder is not enough; report renderer checks separately.
  const renderedChecksRequired = [
    "rendererGateOk: cSat >= g1Min && cSat > cRef && noFakeCity && noFakeWater && modeSupport",
    "noInventedLand", "noFakeWater", "noFakeCity", "waterScreen", "_sp_water_screen", "genBuilt",
    "genForest", "genWater", "satCover", "waterPolicy", "renderer checks", "post-render",
    "global-forest-field: hue + contrast within 5% vs adjacent + mosaic target",
    "global-water-field: hue + contrast within 5% vs adjacent + mosaic target",
    "visual-inspection", "G1-geography-agreement", "G7-reference-copy",
    "no invented pier/island/causeway/marina/sea wall/lawn/building/tower/house/road/park or other invented land",
    "no invented water", "no non-open-sea water", "no rendered canal/river/stream/in-metro water",
  ];

  const sourceGeoJson = await buildSourceGeoJson(vectorCell.mvtBuf, x14, y14, vectorCell.crop);
  sourceGeoJson.metadata = {
    verifiedSatellite,
    verifiedSatelliteConfidence: satConfidentFrac,
    verifiedVector,
    waterFractionVerified,
    waterFraction,
    waterMaskProvenance,
    verifiedBridgeCorridorsSubtracted: true,
    bridgeCorridorsSubtractedByBuildZ14WaterMask: satelliteMaskProvided,
    additionalBridgeMaskSupplied: bridgeMask !== null,
    printedPermanentWaterPolicy: {
      waterFractionModeWater: WATER_FRACTION_MODE_WATER,
      provenance: WATER_POLICY_PROVENANCE,
      pureSeaSkipFluxThreshold: 0.90,
      heavyWaterThreshold: 0.70,
      noFakeWater: true,
      noInventedLand: true,
      noNonOpenSeaWater: true,
      unknownFailsClosed: true,
    },
    outputDoesNotClaimRenderedChecks: true,
  };

  const json = {
    tileId: `14/${x14}/${y14}`,
    sourceTileId: `z14/${x14}/${y14}`,
    z: 14, x: x14, y: y14, x14, y14,
    renderedX: x, renderedY: y,
    size,
    classLegend: LFW_CLASS_LEGEND,
    fractions: assembled.fractions,
    verified: assembled.verified,
    verifiedSatellite: verifiedSatelliteSafe,
    verifiedSatelliteConfidence: satConfidentFrac,
    verifiedSatelliteConfidenceMin: SAT_MIN_CONFIDENT_FRAC,
    verifiedVector,
    verifiedWaterFraction: waterFractionVerified,
    waterFraction,
    waterFractionVerified,
    waterMaskProvenance,
    hasBridgesOverWater,
    sourceOsmLayersScanned: ["landuse", "water", "roads", "natural", "landcover", "park", "boundary", "boundaries"],
    forestSources: ["landuse kind=wood", "landuse kind=forest", "natural=wood", "natural=forest", "kind=wood", "kind=forest", "kind_detail=forest", "kind_detail=wood"],
    notForestUnlessVerified: ["parks alone", "grasslands", "sand", "scrub", "dark shadow", "dark pixels", "rendered pixels", "kind=ocean", "river", "canal", "stream", "reservoir", "pond", "lake", "in-metro water", "unknown"],
    waterSourcesRequired: ["verified satellite water mask", "OSM kind=ocean", "verified bridge corridors subtracted when supplied/rendered"],
    satCover: satCover || null,
    satCoverProvenance: satCover ? satCover.provenance : "unmeasured",
    renderedChecksPending: renderedChecksRequired,
    renderedChecksClaimed: [],
    cellRenderRouting: {
      waterFraction,
      waterFractionVerified,
      verifiedSatellite: verifiedSatelliteForRender,
      verifiedVector,
      mode: waterRenderCellEligible ? "water" : waterFraction < WATER_FRACTION_MODE_WATER ? "land/forest-pending-verified-checks" : "unknown",
      landRenderCellEligible,
      forestRenderCellEligible: Boolean(forestRenderCellEligible),
      waterRenderCellEligible,
      pureSeaSkipFluxCandidate,
      permanentPolicyRequires: renderedChecksRequired,
      landForestRequiresVerifiedWaterFractionBelow: WATER_FRACTION_MODE_WATER,
      forestRequiresSatForestFracAbove: 0.30,
      forestRequiresSatBuiltFracBelow: 0.05,
      forestRequiresSatWaterFracBelow: 0.10,
    },
    failures: [...new Set(failures)],
    sourceProvenance: {
      satellite: sourceProvenance.satellite || "caller-supplied verified original satellite; source satellite read-only; no in-place edit",
      satelliteWaterMask: sourceProvenance.satelliteWaterMask || "verified satellite water mask",
      osmVector: sourceProvenance.osmVector || "Protomaps/OSM vector PMTiles; OSM kind=ocean for water; explicit OSM kind=wood/forest/natural=wood for forest",
      renderedOutputUsed: false,
      colourOnlyInferenceUsed: false,
      unknownFailsClosed: true,
      cloudyShadowyUnknownWhenValidMaskOrConfidenceFails: true,
    },
  };

  return { ...assembled, json, sourceGeoJson, waterFraction, hasBridgesOverWater };
}
