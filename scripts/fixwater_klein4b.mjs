import fs from "fs";
import path from "path";
import sharp from "sharp";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!ACCOUNT_ID || !API_TOKEN) {
  throw new Error("Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN");
}

const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const JOBS_PATH = path.resolve(process.env.JOBS_PATH || "fixwater_hk/jobs.json");
const OUT_ROOT = path.resolve(process.env.OUT_ROOT || "fixwater_hk/out");
const SAT_ROOT = process.env.SAT_ROOT || "fixwater_hk";
const MAX_GATE_ATTEMPTS = Number(process.env.MAX_GATE_ATTEMPTS || 3);
const G1_MIN_URBAN = 0.20;
const G1_MIN_FOREST = 0.12;
const FOREST_MAX_GEN_BUILT = 0.18;
const INLAND_MAX_GEN_WATER = 0.05;

// Water-capable style prompts (used ONLY when job.mode === "water" or job.allowWater === true)
const WATER_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, green parks, and calm uniform teal-blue open water. Strictly 1:1 square full-bleed map tile, no sky, no horizon, no text.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile) into the exact hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style of input_image_1: dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), mossy meadow-green and mint-teal rooftops, occasional terracotta roofs (#cc6b47), calm sandy-beige roads (#d6b68b), and calm uniform mint-teal water (#4db3a2).",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile) into the exact Cyberpunk Night City 3D pixel-art style of input_image_1 under even, glare-free overcast twilight: slate-blue and gunmetal megabuildings (#3b4c5e, #54687a), crisp dark outlines (#18212b), vibrant neon cyan (#00e5ff), hot magenta (#ff3385) and warm amber (#ffaa2b) signs and lit windows, dark asphalt roads (#2f3844), and calm deep steel-teal open water (#2b5769). NO sun glare, NO bloom.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile) into the exact East Asian Sinosphere 3D pixel-art style of input_image_1 in bright warm golden-hour sunlight: sweeping upturned dark-slate tiled eaves, lapis-teal and imperial-gold glazed pagoda roofs, sunlit cedar timber shopfronts, vermilion columns, warm amber and crimson lanterns, coastal pines, pink sakura trees, and clear jade-teal open water (#327e7c).",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile) into the exact overgrown rainforest solarpunk anime 3D pixel-art style of input_image_1: warm cedar and teak timber buildings, terracotta gabled roofs, lush cascading emerald vines, dense tropical canopy with coral-red blossoms, warm stone alleys, and calm uniform turquoise-jade open water.",
};

// Pure open-sea / >=70% water prompts: ZERO urban/building/tower/house/street-grid words so FLUX never invents islands on open harbour.
const WATER_ONLY_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact Isometric / SimCity cel-shaded pixel-art style of input_image_1: crisp dark ink outlines, calm uniform teal-blue open water, and stylized coastal land/shorelines matching ONLY the real land visible in input_image_0.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact hand-drawn Studio Ghibli cel-shaded pixel-art style of input_image_1: dark slate-teal outlines (#1e313d), calm uniform mint-teal water (#4db3a2), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact bright-twilight Cyberpunk cel-shaded style of input_image_1: crisp dark outlines (#18212b), calm deep steel-teal open water (#2b5769), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact golden-hour East Asian Sinosphere cel-shaded style of input_image_1: crisp dark outlines, clear jade-teal open water (#327e7c), and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile of calm open sea and coastline) into the exact tropical anime cel-shaded style of input_image_1: crisp dark outlines, calm uniform turquoise-jade open water, and stylized coastal shorelines matching ONLY the real land visible in input_image_0.",
};

// Pure inland urban/land prompts: ZERO water/ocean/sea/reservoir words so FLUX never paints teal patches onto dark shadows.
const LAND_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile) into the exact Isometric / SimCity 3D pixel-art style of input_image_1: crisp dark ink outlines, sunlit pixel-art building blocks, clean street grids, compact towers and houses matching the satellite layout, calm sandy-beige roads, lush green parks, and dense layered emerald forested hills.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile) into the exact hand-drawn Studio Ghibli pixel-art and cel-shaded architectural style of input_image_1: dark slate-teal outlines (#1e313d), sunlit cream-white stucco walls (#f5f2e1), mossy meadow-green and mint-teal rooftops, terracotta roofs (#cc6b47), calm sandy-beige roads (#d6b68b), and lush green forested hills.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile) into the exact bright-twilight Cyberpunk 3D pixel-art style of input_image_1: slate-blue and gunmetal megabuildings (#3b4c5e, #54687a), crisp dark outlines (#18212b), subtle neon cyan (#00e5ff), magenta (#ff3385) and amber (#ffaa2b) signs and lit windows, dark asphalt roads (#2f3844), and cool slate-teal forested hills (#2a4c54, #34585c).",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile) into the exact East Asian Sinosphere 3D pixel-art style of input_image_1 in even bright daylight: upturned dark-slate tiled eaves, jade-teal and imperial-gold glazed roofs, sunlit cedar timber walls, light stone avenues, sculpted pines, pink sakura trees, and lush jade-green forested slopes.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile) into the exact overgrown rainforest solarpunk anime 3D pixel-art style of input_image_1: warm cedar timber buildings, terracotta gabled roofs, cascading emerald vines, dense tropical canopy with coral-red blossoms, and warm stone alleys.",
};

// Pure forest/mountain prompts: ZERO building words AND ZERO water/ocean/reservoir words.
const FOREST_STYLE_PROMPTS = {
  isometric:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact cel-shaded isometric pixel-art foliage style of input_image_1: crisp dark ink outlines, dense layered dark-green and emerald tree canopies, contoured ridges, shaded wooded valleys, natural rock outcrops, and thin mountain trails.",
  studioghibli:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact hand-drawn Studio Ghibli foliage style of input_image_1: crisp slate-teal outlines, lush sunlit meadow-green and deep-pine tree canopies, grassy clearings, wooded ridges, and winding mountain paths.",
  cyberpunk:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact bright-twilight cel-shaded foliage style of input_image_1: crisp dark outlines (#18212b), layered cool slate-teal and muted pine-teal tree canopies (#2a4c54, #34585c), contoured ridges, and wooded valleys.",
  sinosphere:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact even-daylight East Asian cel-shaded foliage style of input_image_1: crisp dark outlines, layered lush jade-green and pine tree canopies, shaded green valleys, and occasional pink sakura trees.",
  rainforest:
    "Transform input_image_0 (aerial satellite map tile of natural forested hills and mountains) into the exact even-daylight tropical anime cel-shaded jungle canopy style of input_image_1: crisp dark outlines, dense layered sunlit emerald-green tree canopies with tiny coral-red blossoms, mossy ridges, and wooded valleys.",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function edgeVec(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = new Float64Array(126 * 126);
  let idx = 0;
  for (let y = 1; y < 127; y++) {
    for (let x = 1; x < 127; x++) {
      const gx = -data[(y - 1) * 128 + (x - 1)] + data[(y - 1) * 128 + (x + 1)]
        - 2 * data[y * 128 + (x - 1)] + 2 * data[y * 128 + (x + 1)]
        - data[(y + 1) * 128 + (x - 1)] + data[(y + 1) * 128 + (x + 1)];
      const gy = -data[(y - 1) * 128 + (x - 1)] - 2 * data[(y - 1) * 128 + x] - data[(y - 1) * 128 + (x + 1)]
        + data[(y + 1) * 128 + (x - 1)] + 2 * data[(y + 1) * 128 + x] + data[(y + 1) * 128 + (x + 1)];
      out[idx++] = Math.hypot(gx, gy);
    }
  }
  return out;
}

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return (da && db) ? num / Math.sqrt(da * db) : 0;
}

// Measure forest, built-up, and stylized teal-water fraction on a 128x128 downsample.
async function measureLandCover(buf) {
  const { data } = await sharp(buf).resize(128, 128, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let forest = 0, built = 0, water = 0, n = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
    if (b >= r + 14 && g >= r + 10 && l > 75 && l < 210) water++;
    else if (g >= r + 3 && g >= b + 4 && l < 135) forest++;
    else if (l >= 95 && sat < 0.28) built++;
  }
  return { forestFrac: forest / n, builtFrac: built / n, waterFrac: water / n };
}

// Mild gamma lift (0.75) on dark satellite tiles (< 80 mean lum) so dark forested
// mountain ridges, valleys, and trails stay visible and anchor input_image_0.
async function prepDarkSat(satBuf) {
  const s = await sharp(satBuf).stats();
  const lum = 0.299 * s.channels[0].mean + 0.587 * s.channels[1].mean + 0.114 * s.channels[2].mean;
  if (lum >= 80) return { buf: satBuf, lifted: false, lum };
  const { data, info } = await sharp(satBuf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, 0.75));
  for (let i = 0; i < data.length; i++) data[i] = lut[data[i]];
  const lifted = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { buf: lifted, lifted: true, lum };
}

async function callFlux4b(prompt, satBuf, satName, styleBuf, styleName) {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("input_image_0", new Blob([satBuf], { type: "image/jpeg" }), satName);
  form.append("input_image_1", new Blob([styleBuf], { type: "image/jpeg" }), styleName);
  form.append("width", "1024");
  form.append("height", "1024");

  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
        body: form,
      }
    );
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const j = await res.json();
        if (!j?.result?.image) throw new Error("No image in CF AI JSON");
        return Buffer.from(j.result.image, "base64");
      }
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    const isTransient = res.status === 429 || res.status === 408 || text.includes("3040") || text.includes("3046");
    if (isTransient && attempt < 6) {
      await sleep(2500 * attempt);
      continue;
    }
    throw new Error(`CF AI HTTP ${res.status}: ${text.slice(0, 250)}`);
  }
}

const jobs = JSON.parse(fs.readFileSync(JOBS_PATH, "utf8"));
const refCache = new Map();
const refEdgeCache = new Map();
for (const ref of new Set(jobs.map((j) => j.ref))) {
  const rb = fs.readFileSync(path.resolve(ref));
  refCache.set(ref, rb);
  refEdgeCache.set(ref, await edgeVec(rb));
}

let done = 0;
let passed = 0;
let failed = 0;
let totalCalls = 0;
let idx = 0;
const results = [];
const CONCURRENCY = 4;
const MAX_TOTAL_CALLS = jobs.length * MAX_GATE_ATTEMPTS;   // hard call ceiling; filter gateOk outputs afterwards

async function worker() {
  while (idx < jobs.length) {
    const job = jobs[idx++];
    const outDir = path.join(OUT_ROOT, `${job.city || "hongkong"}-${job.style}`);
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, job.saveAs);

    const styleBuf = refCache.get(job.ref);
    const refE = refEdgeCache.get(job.ref);
    const rawSatBuf = fs.readFileSync(path.resolve(SAT_ROOT, job.satFile));
    const { buf: satBuf, lifted } = await prepDarkSat(rawSatBuf);
    const satE = await edgeVec(rawSatBuf);
    const satCover = await measureLandCover(rawSatBuf);

    const isForest = job.mode === "forest" || (job.mode === "land" && satCover.forestFrac > 0.70 && satCover.builtFrac < 0.05);
    const effectiveMode = isForest ? "forest" : (job.mode || "water");
    const allowWater = effectiveMode === "water" || job.allowWater === true;
    const waterPctNum = parseFloat(String(job.waterPct || "0").replace(/[^0-9.]/g, "")) || 0;
    const isHeavyWater = effectiveMode === "water" && waterPctNum >= 70;
    const g1Min = isForest ? G1_MIN_FOREST : G1_MIN_URBAN;

    let basePrompt;
    if (effectiveMode === "forest") {
      basePrompt = `${FOREST_STYLE_PROMPTS[job.style]} Follow input_image_0 strictly: every dark-green shadowed hillside is dense green forested mountain terrain. Use input_image_1 ONLY for tree linework and green foliage palette. Output one top-down orthographic 1024x1024 full-bleed map tile edge to edge, with no borders, no frames, no text, no sky, and no horizon.`;
    } else if (effectiveMode === "land") {
      const styleBase = allowWater ? WATER_STYLE_PROMPTS[job.style] : LAND_STYLE_PROMPTS[job.style];
      basePrompt = `${styleBase} Follow input_image_0 strictly for geography: keep every road, intersection, park, dense green forested mountain slope, and city block in the exact same position and orientation. Every dark-green shadowed hillside in input_image_0 is dense forested terrain. Use input_image_1 ONLY for art style, linework, and palette; NEVER copy its layout or landmarks. Output one top-down orthographic 1024x1024 full-bleed map tile edge to edge, with no borders, no frames, no text, no sky, and no horizon.`;
    } else {
      const styleBase = isHeavyWater ? WATER_ONLY_PROMPTS[job.style] : WATER_STYLE_PROMPTS[job.style];
      const bridgeRule =
        job.bridges === "yes"
          ? "Preserve ONLY the real bridges, piers, or causeways explicitly visible in input_image_0."
          : "Keep all open water completely empty and calm.";
      basePrompt = `${styleBase} CRITICAL: ${job.waterPct} of input_image_0 is open water — render EVERY dark sea, bay, and harbor area as calm, empty, flat stylized open water. ${bridgeRule} Use input_image_1 ONLY for colour palette and ink style; NEVER copy its layout or buildings. Strictly 1:1 square 1024x1024 full-bleed map tile, no sky, no horizon, no text.`;
    }

    try {
      let best = null;
      let gateOk = false;
      for (let gTry = 1; gTry <= MAX_GATE_ATTEMPTS; gTry++) {
        if (totalCalls >= MAX_TOTAL_CALLS) break;       // hard paid-call ceiling
        const prompt = gTry === 1
          ? basePrompt
          : isForest
            ? `PURE FORESTED HILLS ONLY: Keep the entire frame lush green forested mountain slopes matching input_image_0. ${basePrompt}`
            : isHeavyWater
              ? `EMPTY OPEN HARBOUR WATER ONLY: Keep all dark sea areas 100% flat empty teal water matching input_image_0; draw land ONLY where input_image_0 shows real land. ${basePrompt}`
              : `STRICT GEOGRAPHY LOCK: Follow input_image_0 ONLY for all roads, city blocks, and green forested hills. ${basePrompt}`;
        totalCalls++;
        const outBuf = await callFlux4b(prompt, satBuf, job.satFile, styleBuf, job.ref);
        const genE = await edgeVec(outBuf);
        const cSat = corr(genE, satE);
        const cRef = corr(genE, refE);
        const genCover = await measureLandCover(outBuf);
        const noFakeCity = isForest
          ? genCover.builtFrac <= FOREST_MAX_GEN_BUILT
          : isHeavyWater
            ? genCover.builtFrac <= satCover.builtFrac + 0.14
            : true;
        const noFakeWater = allowWater || genCover.waterFrac <= INLAND_MAX_GEN_WATER;
        const ok = cSat >= g1Min && cSat > cRef && noFakeCity && noFakeWater;
        const score = cSat - Math.max(0, cRef)
          - ((isForest || isHeavyWater) ? Math.max(0, genCover.builtFrac - satCover.builtFrac) * 2 : 0)
          - (!allowWater ? genCover.waterFrac * 3 : 0);
        if (!best || score > best.score) {
          best = { outBuf, cSat, cRef, ok, attempt: gTry, score, genBuilt: genCover.builtFrac, genWater: genCover.waterFrac };
        }
        if (ok) { gateOk = true; break; }
      }
      if (!best) {
        results.push({ tileId: job.tileId, gateOk: false, transportError: "not attempted: total call cap reached" });
        failed++;
        console.error(`[FAIL] ${job.saveAs}: not attempted: total call cap reached`);
      } else {
        fs.writeFileSync(outPath, best.outBuf);
        done++;
        if (gateOk) passed++;
        const noFakeCity = isForest
          ? best.genBuilt <= FOREST_MAX_GEN_BUILT
          : isHeavyWater
            ? best.genBuilt <= satCover.builtFrac + 0.14
            : true;
        const noFakeWater = allowWater || best.genWater <= INLAND_MAX_GEN_WATER;
        results.push({
          tileId: job.tileId,
          gateOk,
          attempt: best.attempt,
          mode: effectiveMode,
          cSat: +best.cSat.toFixed(4),
          cRef: +best.cRef.toFixed(4),
          genBuilt: +best.genBuilt.toFixed(4),
          genWater: +best.genWater.toFixed(4),
          satBuilt: +satCover.builtFrac.toFixed(4),
          satWater: +satCover.waterFrac.toFixed(4),
          allowWater,
          noFakeCity,
          noFakeWater,
          cSatMinMet: best.cSat >= (isForest ? G1_MIN_FOREST : G1_MIN_URBAN),
          cSatAboveRef: best.cSat > best.cRef,
        });
        console.log(
          `[${done}/${jobs.length}] ${job.saveAs} mode=${effectiveMode} try=${best.attempt} sat=${best.cSat.toFixed(3)} ref=${best.cRef.toFixed(3)}` +
          ((isForest || isHeavyWater) ? ` built=${(best.genBuilt * 100).toFixed(0)}%` : "") +
          (!allowWater ? ` water=${(best.genWater * 100).toFixed(0)}%` : "") +
          ` ${gateOk ? "PASS" : "FAIL"}${lifted ? " (lifted)" : ""}`
        );
      }
    } catch (err) {
      failed++;
      results.push({ tileId: job.tileId, gateOk: false, transportError: err.message });
      console.error(`[FAIL] ${job.saveAs}: ${err.message}`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
const printedEstimateUsd = +(totalCalls * (2 * 0.000059 + 0.000287)).toFixed(4);   // repository viewer printed estimate, not invoiced cost
const summary = { model: MODEL, total: jobs.length, done, passed, failed, totalCalls, printedEstimateUsd, maxTotalCalls: MAX_TOTAL_CALLS, results };
fs.mkdirSync(OUT_ROOT, { recursive: true });
fs.writeFileSync(path.join(OUT_ROOT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ model: MODEL, total: jobs.length, done, passed, failed, totalCalls, printedEstimateUsd, maxTotalCalls: MAX_TOTAL_CALLS, results: undefined }, null, 2));
if (failed > 0) console.error(`Transport/attempt failures: ${failed}; artifact retained; per-cell results filtered by gateOk.`);
