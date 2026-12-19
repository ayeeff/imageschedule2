# AGENTS.md — `ayeeff/imageschedule2` & `ayeeff/imageschedule`

> **Single-source, LLM-digestible production playbook for the v6 AI map-tile pipeline (Style Proxy v2.3).** All superseded v1–v5 history, post-render water-cutout workflows, and 10–13 Dec debug logs have been pruned so every rule below is active and non-contradictory.

---

## 1. Non-Negotiable Safety & Spend Gates

### Mandatory Pre-Patch Backup Before Any Destructive `-pmtiles` Patch
- Before running ANY `.pmtiles` patch, splice, in-place rewrite, or batch transform that overwrites existing tile data in R2 (`globe/data/<city>-2d/<city>-*.pmtiles`), you MUST create a versioned pre-patch backup FIRST:
  1. Server-side R2 snapshot under `backups/pmtiles/<YYYYMMDD>/<city>-<style>.pmtiles` via `CopyObjectCommand` (enforced automatically by `scripts/splice_v6_renders_r2.mjs` and `osm_*/scripts/build_satellite_patched_v6_r2.mjs`), AND/OR
  2. Immutable dated Google Drive snapshot via `ayeeff/gdrivecopy` (`backup-r2-to-gdrive.yml`).
- Never overwrite the only live copy in R2 or sync an unverified overwrite on top of the only Google Drive mirror.

### Paid API Approval Gate
- Before dispatching any GitHub Actions workflow or batch run that calls a paid API (e.g. Cloudflare Workers AI FLUX.2), STOP and confirm the exact **repo, workflow, ref, city/style, tile count, shard count, and estimated cost** (`~$0.00193/tile` base floor, `~1.2–1.5x` with `max_gate_attempts=3`) with the user and wait for explicit approval.

### CRITICAL — Every Paid Run Output Includes the Original Input Satellite Tile
- **Every paid batch run MUST ship the original input satellite tile (`input_image_0` source) beside each render for reference, and each output cell MUST be self-identifying.** `scripts/iso3d_batch.mjs` always writes `<out>/pairs/<style>/z<z>/<x>_<y>.png` (left panel `ORIGINAL SAT`, right panel `AI RENDER`, 1024x542 PNG = 30px label bar + two 512px panels) for every produced render, and with `--light-normalize` also `<out>/pairs-light/<style>/z<z>/<x>_<y>.png` (left `ORIGINAL SAT`, right `AI RENDER (LIGHT-LEVELED)`). Both label columns carry the cell id with zoom (`z<z>/<x>_<y>`) AND the style name — e.g. `z15/5655_13120 | studioghibli | ORIGINAL SAT` / `z15/5655_13120 | studioghibli | AI RENDER (LIGHT-LEVELED)` — and every `ok` result in `report.json` records `cellId` (`z<z>/<x>_<y>|<style>`), `pairPath` (and `lightPairPath` under `--light-normalize`). Contact sheets MUST label style column headers and cell-id row labels. The pair layout lives in `scripts/lib/iso3d_pairs.mjs` (`composeIso3dPairRgb` pure core, `iso3dPairLabelTexts`, `composeIso3dPairBuf` sharp wrapper).
- **Never review, deliver, or splice a paid batch whose outputs lack these satellite reference pairs**; a missing pair is a run defect that must be fixed before delivery.

### Repository Selection & Mandatory Sync — Always Sync `imageschedule` and `imageschedule2`
- **`ayeeff/imageschedule2` is the default rendering repo.** Pass `--repo ayeeff/imageschedule2` explicitly; never infer it from the working directory.
- **ALWAYS mirror both — `imageschedule` and `imageschedule2` are one codebase in two repos**: Every code, workflow, script, new module, or `AGENTS.md` change made in either repo MUST be applied to both repos in the same session (new files included), so both stay identical in pipeline logic, prompts, presets, and gates. Never land a change in one of the two only.
- **MANDATORY — Style Reference Sync Check (`imageschedule` ↔ `imageschedule2` ↔ `artwork`):** Always verify that `*_ref*.jpg` / `*_ref*.png` in `D:\github\imageschedule`, `D:\github\imageschedule2`, and `D:\github\artwork` root directories (plus `edited_refs_v24/`) have identical SHA-256 hashes before committing or launching a render. `scripts/run_preflight.mjs` enforces this automatically via `scripts/lib/style_refs_sync.mjs` (override only with `ALLOW_STYLE_REF_DRIFT=1`).
- Use `ayeeff/imageschedule` **only after verifying `imageschedule2` is busy** (queue/runner, quota, or infra limits). A missing workflow/script or temporary branch need is not `busy` — mirror/patch `imageschedule2` instead.
- Never render the same paid cells in both repos.

### Timeout-Safe Sharding & Partial Recovery
- Shard large city batches (e.g. `shards=6` for ~500 tiles, `shards=12` for ~1,500+ tiles) so no render shard hits `timeout-minutes`.
- Preserve per-cell `gateOk`, `FAIL`, transport errors, scores, mode, and retry counts in `summary.json`.
- Upload generated outputs even when individual cells fail (retained for diagnosis, never shipped). **Splice ONLY `gateOk` cells; failed cells are never spliced.**

---

## 2. Validated Benchmark Progression (HK + Melbourne, 14–15 Dec 2026)

| Pipeline | City & Style | Stage 2 Pass Rate | Key Breakthrough |
|---|---|---:|---|
| Legacy raw sat + post-water cutout (12 Dec) | HK `sinosphere` (135) | `19.3%` (`26/135`) | Post-render cutouts sliced coastal buildings |
| v2 routing + flatness classifier (13 Dec) | HK `sinosphere` (103) | `31.1%` (`32/103`) | Fixed stale water-fraction routing |
| Style Proxy v1 (seawall + mottled forest + rippled water, zero red lines) | HK `sinosphere` (477) | `72.3%` (`345/477`) | `G17=0`, `G11` dropped to `0.4%` |
| **Style Proxy v2.3** (rosettes + CLAHE/OSM roads + smooth water + speck-fill + forest closing + 96px halo + zero pine/pond prompts) | **HK `isometric` (473)** | **`93.2%` (`441/473`)** | `G1=0, G9=0, G10=0, G13=0, G17=0` |
| **Style Proxy v2.3** | **HK `studioghibli` (473)** | **`96.6%` (`457/473`)** | `G11=0, G1=0, G10=0, G13=0, G17=0` |
| **Style Proxy v2.3 (5% New-City Pilots)** | **Melbourne (all 5 styles × 79)** | **`94.9%–100.0%` (`386/395 = 97.7%`)** | `studioghibli 79/79`, `isometric 78/79`, `sinosphere 77/79`, `rainforest 77/79`, `cyberpunk 75/79` (`0` water/forest/red-line defects) |

---

## 3. End-to-End Pipeline (Zero-Drift Sequence)

```text
1. Build Style Proxy v2.3 PMTiles on GitHub Runners ($0 API cost):
   ayeeff/osm_* -> patch-satellite-v6.yml (-f force=true) -> R2 globe/data/<city>-2d/<city>-satellite-patched-v6.pmtiles
2. Build Job List (intersect viewer manifest.json metroZ14Surrounded with tiles ACTUALLY present in <city>-satellite.pmtiles):
   Prevents missing-fringe preflight failures (e.g. Melbourne 1,756 -> 1,663 valid tiles).
3. Mandatory 5% New-City Pilot Sample -> Verify -> Full Run (requires explicit Paid-API approval):
   ayeeff/imageschedule2 -> gated-v6-render.yml (Stage 1 preflight -> Sharded FLUX.2 Klein 4B -> Stage 2 postflight)
4. Visually Inspect 3-Panel Triptychs (Original Satellite | Patched Sat Style Proxy | AI Render, 1536x542).
5. Server-to-Server R2 Splice ($0 API cost, ask user first, automatic pre-patch backup):
   ayeeff/imageschedule2 -> splice-v6-renders-r2.yml (-f rescore_current_gates=0) -> R2 globe/data/<city>-2d/<city>-<style>.pmtiles
6. Sync Changed R2 Objects to Google Drive:
   ayeeff/gdrivecopy -> backup-r2-to-gdrive.yml
```

---

## 4. Style Proxy v2.3 Specification (`osm_*/scripts/build_satellite_patched_v6_r2.mjs` & `scripts/patch_satellite_lfw.mjs`)

Conditioning happens **100% pre-render** on `input_image_0`. Every rule targets a measured FLUX.2 Klein 4B failure mode:

1. **Zero Neon Red Lines:** Never draw `#e52521` outlines (FLUX copies bright red as painted walls/curbs).
   - **Coastal Seawall (`#B8B4AC`):** `2–4px` dilated warm-grey concrete seawall along water-to-land edges, excluding OSM buildings & dilated roads/bridges so bridges span cleanly over water. Suppress dark Sobel edge darkening inside `seawallHalo` so no black outline frames the seawall.
   - **Forest-to-Urban Edge:** Soft `3–5px` feathered transition (no hard line).
2. **Smooth Low-Frequency Water Gradient + Boat-Speck Hole Fill (`fillWaterSpeckHoles`):**
   - Fill enclosed non-water holes (`<= 1.5%` tile area, not touching tile borders or bridges/roads) into `waterBin` before seawall dilation — removes bright boat specks and false grey boat-rings that otherwise cause FLUX to grow trees inside bays (`14/13372/7136`).
   - Overwrite **100% of `waterBin` (`k = wA`, zero raw satellite luminance bleed)** with a smooth low-frequency coastal-to-deep blue gradient (`#265c8e -> #1a4e80 -> #144472` + `±1.6` RGB organic swell). **Never use repeating bright wave stipples** — repeating dots make FLUX treat open sea as a tiled pool and hallucinate concrete border walls along top/bottom tile edges (`14/13366/7135`).
   - Deep and shallow/mudflat bay water share the exact same deep-blue fill so FLUX never builds on shallow water.
3. **Clustered Broadleaf Canopy Rosettes + Morphological Forest Closing:**
   - Stamp **3–5 lobe overlapping cauliflower/broccoli rosettes** (`#227632`, `#2d8a3e`, `#3a9846`, `#1c682e`) with subtle `#1B3B1E` bottom-right drop shadows (`0.38` alpha), blended (`k = 0.72`) with satellite hillside ridge relief. Uniform isolated circles read as cone bases and trigger 45° isometric pines; overlapping rosettes lock flat 90° broadleaf canopies while staying within `patched_sat_gate` (`stdDev <= 14`).
   - Apply **morphological closing** (`rForestClose = 6` at 512px / `3` at 256px, excluding water/roads/buildings) on `forestBin` to close dark enclosed shadow ravines that FLUX otherwise mistakes for blue ponds (`14/13391/7144`, `14/13379/7150`).
4. **Urban & Highway Contrast + Anti-Pond Warm Shadow Lift:**
   - Edge-preserving `median(3)` + local `clahe({ width: 32, height: 32, maxSlope: 3 })` + subtle dark charcoal (`#2A2A2A`) Sobel roof edges (outside `seawallHalo`).
   - Overlay OSM `roadRaw` pixels with crisp `#4A4A4A` asphalt + `#D0D0D0` edge highlights and lift light-grey pixels (`lum > 110`) so highway interchanges & overpasses never blur into dirt (`14/13390/7145`).
   - Shift remaining dark non-road shadow pockets (`max(R,G,B) < 90`) toward warm earthy olive-brown (`#555F41`, `0.42` blend) and apply a subtle warm urban tint (`+8 R, -5 B`) so dark city blocks never read as blue pools.

---

## 5. Prompt Engineering & FLUX Runtime Rules (`scripts/lib/prompts.mjs` & `scripts/fixwater_klein4b.mjs`)

- **Zero Forbidden Triggers:**
  - **NEVER include `pine`, `pines`, `sakura`, or `cherry`** in any prompt — they trigger 45° side-view isometric conifer/cherry-blossom sprites. Always specify **strictly flat, round top-down circular broadleaf canopies with zero side-view tree trunks or pointed conifer spires**.
  - **NEVER use negative water priming** (`"never invent ponds"`, `"seawalls"` on dry tiles) — T5/CLIP attends to `"pond"` and draws ponds in forest clearings. Describe dry gaps positively as **natural brown dirt clearings, rocky mountain ridges, and olive-green grassy/meadow slopes; completely dry inland terrain, solid ground everywhere**.
  - **Zero land/building/pier/seawall nouns in `WATER_ONLY`** (`W6` audit enforced); **zero water/bay nouns in dry `LAND`/`FOREST`** (`W5` audit enforced).
- **Dense Built-Fabric Clause (`DENSE_BUILT_MIN_FRAC = 0.75`, `denseBuiltClause` in `scripts/lib/iso3d_prompts.mjs`):** built LAND/WATER_STYLE prompts at `>= 75%` source built carry an explicit `DENSE BUILT FABRIC` sentence requiring extruded buildings on every block across the ENTIRE frame including top-left/top-right/bottom-left/bottom-right corners, no empty quadrant, no blank grid area, no bare street without buildings. Added after the 50-cell both-bench run left the top-left quadrant bare on 99%-built tile `5655_13120` (isometric structure `0.742 -> 0.961`, studioghibli quadrant filled on re-render).
- **Relative Built-Growth Cap (`builtGrowthLimitFor(srcBuilt, limits)` in `scripts/lib/iso3d_gate.mjs`):** a tile with built fabric may render structure up to `min(srcBuilt + maxBuiltMargin (0.25), max(srcBuilt * maxBuiltGrowthRatio (2.0), srcBuilt + maxBuiltGrowthBase (0.10)))`. Sparse tiles can no longer use the full 0.25 absolute margin: on `z15/29155_12953|rainforest` (source built 0.137) the 0.25 margin passed an invented terracotta compound covering the frame at render structure 0.340; the relative limit is 0.273. Dense tiles (`srcBuilt >= 0.25`) stay on the absolute 0.25 margin. Gate metrics record `builtGrowthLimit`, `hallucinatedBuiltFrac` (three-block dilated ring) and `hallucinatedBuiltFracRaw` (undilated).
- **One-Block Built Halo Rule (`builtHaloLimitFor(srcBuilt, limits)`, `S3-built-halo` in `scripts/lib/iso3d_gate.mjs`):** rendered structure blocks outside the source built mask dilated by `builtHaloTolerance` (1 block: side facade / cast shadow) may not exceed `max(builtHaloBaseFrac (0.03), builtHaloRatio (0.75) * srcBuilt)`. The radius-3 positional ring (`S3-hallucinated-built-pos`) stays for dense-tile facade bleed; the halo check catches invented compounds parked inside that ring on sparse tiles. Added after `z15/7325_14549|studioghibli` (source built 0.031, 8 blocks) passed with a 24-block terracotta compound 1-3 blocks from the village (10 blocks beyond the 1-block ring; `hallucinatedBuiltFracRaw` 17 blocks was diagnostic only). Gate metrics now record `hallucinatedBuiltFracHalo` and `builtHaloLimit`. Offline flips: new-bench-10b 49/50 -> 47/50 (7325 ghibli 0.039 and isometric 0.043 > 0.03), both-bench stays 45/50, 3 sets stay 139/150 (worst passing halo ratio 0.37 of srcBuilt).
- **Park Tree Canopy Clause (`PARK_TREE_MIN_COVER = 0.05`, `PARK_TREE_CLAUSE` in `scripts/lib/iso3d_prompts.mjs`):** every LAND / WATER_STYLE prompt whose source green cover `forestFrac >= 0.05` carries a sentence requiring every green park, lawn or vegetated parcel to be filled with clusters of flat round top-down circular tree canopies in the style palette (no bare flat lawn / empty green fill / treeless grass; zero side-view trunks or conifer spires). WATER_STYLE adds "Keep the canopies on the green land parcels, not as a fringe along the water's edge." Added because on `z15/9630_12287` (WATER_STYLE, water 0.2375, forest 0.2475, built 0.4297) only rainforest painted trees in the green parkland: the explicit tree-canopy sentence existed only in the FOREST class branch (`FOREST_MIN_COVER = 0.55`), and rainforest's style surface alone carried dense-canopy wording. Smoke tests cover all 5 styles x LAND/WATER_STYLE/FOREST.
- **Inventory Infill Clause & Styled Candidate-House Stamping (`infillHousesClause`, `INFILL_HOUSES_REQUIRED` in `scripts/lib/iso3d_prompts.mjs`; `scripts/lib/iso3d_infill.mjs`, `--infill-houses` in `scripts/iso3d_batch.mjs`):** mid-density built LAND/WATER_STYLE prompts (`SPARSE_BUILT_MAX_FRAC 0.3 <= built < DENSE_BUILT_MIN_FRAC 0.75`) carry an explicit "Edit this isometric 3D GIS map render ... In the bottom-right quadrant, populate the empty interstitial ground lots ... with crisp, sharp-edged rectangular gable-roofed houses with straight dark outlines, sharply pitched eaves, distinct sunlit roof planes, sunlit and shaded side wall planes, and small recessed window dots, copying the clean architectural detail, scale, spacing, and extrusion height of the detailed houses at the very top edge of the tile (never simplified cream blobs); align every house parallel to the adjacent gray road, arranged in neat suburban rows with narrow gaps, short driveways, and narrow setbacks ... do not overlap water or green areas." clause (the LAND variant omits water words so the W5 audit stays clean; the clause no longer says "beige ground" / "cream-colored blocks" because that anchored the raw base-map beige). `infillHousesClause(cls, style)` adds a cyberpunk-only ground sentence ("Restyle all open ground in the bottom-right quadrant to the same medium cool slate-gray ground as the restyled upper districts — no beige, tan, cream, or warm yellow ground left"). Because FLUX.2 Klein exposes no mask/denoise/strength/guidance controls, `--infill-houses` stands in for masked inpainting: `stampInfillHousesRgb` finds pure beige ground in the bottom-right quadrant (luma 180-225, warm beige r-b 12-35, r-g 3-10, g-b 8-25; excludes water, green, cream roofs and dark ink), then stamps same-scale candidate house symbols nearest existing houses first, 2px edge margin/gap, `maxHouses 24`, `maxAddedFrac 0.03`, roof sizes 8x7-12x8. Stamps are per-style (`infillRoofPalette`/`INFILL_STYLE_ROOFS` 4 roof colours, `infillWallPalette`/`INFILL_STYLE_WALLS` 4 wall colours; unknown style falls back to sampled source cream roofs): sunlit top roof strip (`highlightPx`, 1.12x + 10), darker eave line (`eavePx`, 0.80x), wall band (`facadePx`) split 55/45 into sunlit and shaded wall planes (`wallShadeScale 0.86`), dark recessed window dots (`windowPx`) and 2px ink band `[48,44,38]` + 3px drop shadow. `INFILL_STYLE_GROUNDS`/`infillGroundColor` (cyberpunk `[154,163,174]`) drives the optional `groundRgb` pass that repaints the detected beige ground pixels in `input_image_0` to the style ground colour before the houses go on top (the gate still reads the original source tile). `iso3d_batch.mjs` upscales the source to `INPUT_SIZE` first and stamps at that resolution with every dimension scaled by `INPUT_SIZE/srcWidth` (e.g. 2x at 1024), so crisp stamp edges/walls/windows reach `input_image_0` unblurred; stamped tile cached per tile+style, saved to `<out>/infilled/z<z>/<x>_<y>-<style>.png` (1024px), stats `houses`/`palette`/`wallPalette`/`ground`/`groundPx`/`detail` in report `infill`. Validated on `z15/9630_12287` seed 42 `--water-composite --light-normalize`: 13 houses per style (addedFrac 0.0117, palette/wallPalette "style", halo 0-0.0195), all 5 styles gate PASS (water 0.230-0.235, struct 0.231-0.477), bottom-right renders as crisp pitched-roof gable houses with eave shading, walls, shadows and style roof colours in every style.
- **Cyberpunk Daylight Material Wording, Light Swatch Card & Ground Albedo (`GLOBAL_STYLE_TOKENS.cyberpunk` in `scripts/lib/prompts.mjs`, `ISO3D_SURFACES`/`ISO3D_WATER_SURFACES` in `scripts/lib/iso3d_prompts.mjs`, `scripts/lib/iso3d_swatches.mjs`, `INFILL_STYLE_GROUNDS` in `scripts/lib/iso3d_infill.mjs`):** the cyberpunk column rendered over-dark and then kept warm beige lower ground. Root causes: the wording asked for "glare-free twilight", "dark outlines", "dark asphalt", "dark slate-blue ground"; the swatch card was near-black (background `#1b2430`, mean RGB ~44,71,83); and the infill clause said "populate the empty beige ground spaces between the existing cream-colored building blocks", anchoring the base-map beige in the edited lower half (raw ground measured UL 143,152,151 / UR 160,164,158 cool gray vs LL 229,213,184 / LR 206,196,172 warm beige; light-normalized blew the beige to ~252,253,230 yellow). Fixes: cyberpunk now says "bright overcast-daylight ... full-visibility overcast daylight with lifted open shadows and zero crushed blacks", separates albedo from accent lighting (desaturated slate-gray roadways `#4f5a68`, muted teal-green parkland, medium cool-gray ground across the whole frame with no beige or tan terrain, medium slate-blue/gunmetal upper surfaces, bright cyan/amber/magenta accents restricted to upper surfaces, rooftops, trim and window strips) and anchors luminance ("preserve the overall brightness and contrast of input_image_0; do not darken the terrain or foliage"); the shared token stays free of building/water nouns so WATER_ONLY/W6 audits stay clean. Swatch card: background `#cfd5dc`, dark ink `#1b2430`, lightened land/forest/water palettes (mean RGB ~160,188,195; accent chips amber `#ffaa2b` + magenta `#ff3385`, no water hex in land palette, `ISO3D_WATER_HEX.cyberpunk` `#1c9aa6` unchanged). Ground albedo: cyberpunk prompts state cool-gray open ground matching the restyled upper districts (built surface + cyberpunk infill clause) and `stampInfillHousesRgb({ groundRgb: infillGroundColor(style) })` repaints the detected beige ground pixels in `input_image_0` to `[154,163,174]` before stamping. Validated on `z15/9630_12287` seed 42: cyberpunk raw ground uniform cool gray in all quadrants (UL 143,156,162 / UR 127,143,146 / LL 142,155,160 / LR 132,145,152), gate PASS (water 0.235, struct 0.477, halo 0.0195), light-normalize gain 1.47 / clip 1.3% (was 13.6 / 32%), light-leveled render no longer yellow/beige.  - `detectSplitWaterPolygons`: 4-connected BFS on `sourceWater` detects causeway/bridge-split bays (`>= 2` polygons) and explicitly anchors **both** quadrants as unobstructed open blue water with zero trees.
- **96px Halo Mirror-Pad & Center-Crop (`HALO_PAD_PX=96` for `wf >= 0.65`):**
  - On `HEAVY_WATER`/`PURE_SEA` tiles (`wf >= 0.65`), `fixwater_klein4b.mjs` mirror-pads `condBuf` by `96px` on all 4 sides before FLUX inference and center-crops back (`862x862 -> 1024x1024`), pushing canvas-boundary framing walls outside the final tile.
- **Cloudflare FLUX.2 Klein 4B API Fact:** `@cf/black-forest-labs/flux-2-klein-4b` is a step-distilled dual-reference rectified-flow endpoint (`prompt`, `input_image_0`, `input_image_1`, `width`, `height`) — it does **not** expose `denoise`/`strength`/`guidance` overrides.
- **Smart Retry Loop:** `rendererFixableFailures()` stops spending paid retries once only human-only `visual-inspection` remains; `retryPrefix()` names the exact failed water/geometry gate (`G18`/`G12`/`G9`/`G11`/`G10`) rather than restating the class.

---

## 6. Hard Gates & Permanent Invariants

- **ZERO Post-Render Water Overlay or Postflight Patching (`WATER_COMPOSITE=0`, `POST_NO_FIELDS=1`):** Water/forest filters apply ONLY pre-render to `*-satellite-patched-v6.pmtiles`. Postflight (`run_postflight.mjs`) scores measure-only against untouched raw satellite (`SAT_ROOT !== PATCHED_SAT_ROOT`).
- **Active Hard Gates (`preflight` + `render` + `postflight`):**
  - `S7` / `S8`: water-claim & source/verified water agreement (`maxSourceWaterDisagreement = 0.30`).
  - `W5` / `W6`: zero water words in dry `LAND`/`FOREST` prompts; zero land/building words in `WATER_ONLY` prompts.
  - `G0`: satellite + vector ground truth present.
  - `G1`: geography agreement (`>= 0.12`).
  - `G7`: reference-copy guard (`cSat > cRef`).
  - `G8`: forest invented buildings (`<= 0.28`).
  - `G9` / `G10` / `G11` / `G12` / `G13`: open-sea invented land, invented sea, built-on-water (cool & warm), dropped water, inland invented water.
  - `G17`: red-guide residue safety backstop (`<= 0.4%`).
  - `G18`: deep-dropped water (`deepDroppedWaterFrac <= 0.10` beyond 4 blocks from rendered water, min claim 64 blocks).
- **Mandatory `>= 3` Patched Water AND `>= 3` Patched Forest Tiles Gate (`scripts/lib/patched_sat_gate.mjs`):** Both `run_preflight.mjs` and `run_postflight.mjs` fail closed (exit `2`) unless `>= 3` confirmed patched water tiles AND `>= 3` confirmed patched forest tiles are found.
- **Mandatory 5% Pilot Sample Gate for New Cities:** Intersect `metroZ14Surrounded` with `<city>-satellite.pmtiles`, sample 5% evenly across the sorted list, run Stage 1 + FLUX + Stage 2, inspect report & triptychs before the full city batch.
- **Mandatory 3-Panel Triptychs (`1536×542`) & OOM-Safe Postflight (`scripts/post_render_verify.mjs`):** Every `*-pair.jpg` shows **(1) Original raw satellite**, **(2) `PATCHED SAT (STYLE PROXY)`**, **(3) `AI RENDER`**. For `> 300` tiles, `sharp.cache(false)` is enabled, buffers are freed after each pair write, and 48-row contact sheets stack saved pair JPEGs (`< 300 MB` RAM on 1,600+ tile runs).

---

## 7. Copy-Paste Operational Commands & Mirroring

- **Rebuild Style Proxy v2.3 PMTiles across `osm_*` (ALWAYS pass `-f force=true`; default `false` skips existing R2 PMTiles in 18s):**
  ```powershell
  gh workflow run patch-satellite-v6.yml --repo ayeeff/osm_<region> --ref master -f force=true
  ```
- **Dispatch Gated FLUX Run (after explicit user approval):**
  ```powershell
  gh workflow run gated-v6-render.yml --repo ayeeff/imageschedule2 --ref fill-hk-surrounded-20261210 -f city=<city> -f style=<style> -f jobs_path=<path> -f shards=12 -f max_gate_attempts=3
  ```
- **Server-to-Server R2 Splice (`$0` API cost, ask user first; falls back to `render-shard-*/summary.json` `gateOk === true` if `post-gates-*` absent):**
  ```powershell
  gh workflow run splice-v6-renders-r2.yml --repo ayeeff/imageschedule2 --ref fill-hk-surrounded-20261210 -f city=<city> -f style=<style> -f run_ids="<id1>" -f rescore_current_gates=0 -f build_z15_z16=1 -f dry_run=0
  ```
- **Mirror & Smoke-Test Invariant:** Any edit to `scripts/lib/prompts.mjs`, `scripts/lib/iso3d_prompts.mjs`, `scripts/lib/iso3d_gate.mjs`, `scripts/iso3d_batch.mjs`, `scripts/iso3d_smoke.mjs`, `scripts/iso3d_gen_refs.mjs`, `scripts/iso3d_light_measure.mjs`, `scripts/lib/iso3d_water_composite.mjs`, `scripts/lib/iso3d_lightnorm.mjs`, `scripts/lib/iso3d_pairs.mjs`, `scripts/lib/iso3d_infill.mjs`, `scripts/lib/iso3d_swatches.mjs`, `scripts/patch_satellite_lfw.mjs`, `scripts/fixwater_klein4b.mjs`, `scripts/post_render_verify.mjs`, `scripts/splice_v6_renders_r2.mjs`, or `AGENTS.md` MUST be mirrored across `imageschedule2`, `imageschedule`, and `artwork/scripts` (and `build_satellite_patched_v6_r2.mjs` across all 7 `osm_*` repos), and pass all 4 smoke suites (`207` tests: `preflight_smoke.mjs`, `render_gate_smoke.mjs`, `water_composite_smoke.mjs`, `post_render_smoke.mjs`) plus `node scripts/iso3d_smoke.mjs` (Stage 1 3D 2.5D axonometric prompts/gate/batch) before pushing. Stage ONLY explicit files (`git add -- <files>`), never `git add -A`.

- **MANDATORY — Class-Specific Style Refs (`CLASS_STYLE_REFS=1` default) & 2.5D Varied-Color Refs:** All 5 styles (`isometric`, `studioghibli`/`ghibli`, `cyberpunk`/`cyber`, `rainforest`, `sinosphere`) MUST carry `*_ref_16x9.jpg` (orthographic 2.5D high-angle top-down relief with varied per-building colors), `*_ref_land.jpg` (dense dry inland fabric, zero water/shoreline/beach for `LAND`, with small crisp cars on the gray roads parallel to lane markings and tiny styled pedestrians on sidewalks/park paths), `*_ref_coast.jpg` (seaside city with clear coastline, sandy beach strip and calm open water for `WATER_STYLE`, matching the look of the ghibli/isometric masters, with cars on the roads and pedestrians along the waterfront walkways, no boats), `*_ref_forest.jpg` (pure canopy, zero buildings/water for `FOREST`), and `*_ref_water.jpg` (pure calm open water, zero land/buildings for `WATER_ONLY`, with a few small styled boats/watercraft with soft ripples kept well clear of land). Regeneration clauses live in `scripts/lib/iso3d_prompts.mjs` (`REF_TRAFFIC_CLAUSE`, `REF_WATER_BOATS_CLAUSE`, `refSceneDetailClause`). `scripts/lib/style_class_refs.mjs` maps `LAND→land`, `WATER_STYLE→coast`, `FOREST→forest`, `WATER_ONLY→water`; `iso3d_batch.mjs`, `preflight_cells.mjs`, and `fixwater_klein4b.mjs` enable `CLASS_STYLE_REFS` by default (`process.env.CLASS_STYLE_REFS !== "0"`), resolve `{style}_ref_{land,coast,forest,water}.jpg` (or `ghibli`/`cyber` alias) automatically, record the chosen ref in their output, and fall back to the default/master ref when a class file is absent. Regenerate refs with `node scripts/iso3d_gen_refs.mjs --out scratch/iso3d-refs` (paid FLUX edits, classes `land,coast,water,forest`; `--help` makes no call).

- **MANDATORY — Regional Architectural Presets & Pre-Tinting (`scripts/lib/regional_presets.mjs`):** All flight runners (`preflight_cells.mjs`, `fixwater_klein4b.mjs`, `prompts.mjs`) automatically select the region-appropriate architectural & vegetation density preset from `regionForCity(job.city)` for non-stylized themes (`isometric`) while skipping regional roof overrides for stylized themes (`sinosphere`, `studioghibli`, `cyberpunk`, `rainforest`), and pre-tint unmasked urban/suburban midtones via `applyRegionalPalette` (`blend=0.45` for `studioghibli`/`isometric`, `0.0` for `sinosphere`/`cyberpunk`/`rainforest`, overridable via `REGIONAL_PALETTE_BLEND`).
