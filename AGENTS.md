# AGENTS.md — `ayeeff/imageschedule`

## CRITICAL — Mandatory Pre-Patch Backup Before Any Destructive `-pmtiles` Patch

Before running ANY `.pmtiles` patch, in-place rewrite, water-mask compositing (`--water-mask-only`), style re-grading, or batch transform that uniformly deletes or destructively overwrites existing tile data in R2 (`globe/data/<slug>-2d/<slug>-*.pmtiles`):

1. **Always create an immutable pre-patch backup first** — snapshot the live R2 object via server-side `CopyObjectCommand` to `backups/pmtiles/<YYYYMMDD>/<slug>-<theme>.pmtiles` (and do NOT overwrite an existing same-day backup so the original pre-patch state is preserved across retries).
2. **Never sync an unverified destructive overwrite on top of the only Google Drive mirror (`gdrive:Backups/r2-globe`).** Visually verify sample tiles first; if archiving before a batch run, snapshot to a dated prefix `gdrive:Backups/r2-globe-snapshots/<YYYYMMDD>/`.
3. **Every new `-pmtiles` patch script in `scripts/` or `freetodo/scripts/` MUST enforce this pre-patch backup automatically before `PutObjectCommand`.**

## Water Mask Invariant

- `scripts/lib/water_mask.mjs` + `scripts/lib/water_mvt_filter.mjs` must ONLY apply synthetic water fill on **pure unimpeded open-water tiles** (`waterFraction >= 0.96 && !hasBridgesOverWater`, i.e. pure sea/ocean/wide-bay/Great-Lake tiles with zero land, zero buildings, and zero bridges).
- **NEVER paste a flat 2D water cutout over existing AI-rendered coastal buildings, piers, bridges, urban rivers, canals, ponds, or pools.** On mixed coastal tiles (`wf < 0.96`), guide FLUX.2 via `WATER_PROMPT_SUFFIX` during generation instead of post-compositing flat water over buildings.
- **The invariant runs in both directions.** It is not enough to forbid painting synthetic water onto land. The mirror failure — an invented pier, island, causeway, marina, sea wall or lawn on a cell whose ground truth is open sea — is the same class of defect and is equally forbidden. A cell is only "done" when its water is water and its land is land, both taken from the OSM/Protobuf ground truth, never from the model.
- **A water cell is never "handled" by routing it to a prompt.** For `waterFraction >= 0.90` do not call FLUX at all: paint the neighbour-sampled open-sea plate (artwork/agents.md §15 rule 11). FLUX has been measured inventing a skyscraper cluster and a stadium on 92.9% open sea (`14/13386/7150`, `gen~sat = -0.080`).

### `fixwater-klein4b` dispatch is not water masking

- Dispatching `fixwater-klein4b.yml`, or receiving renderer `gateOk`, does **not** prove that no
  buildings, piers, islands, causeways, marinas, sea walls, or lawns were invented on water.
- Renderer `noFakeWater` checks **water added to land**. `noFakeCity` checks excess generated
  buildings only for `isForest`, or `isHeavyWater` when `waterPct >= 70`; it is not a universal
  invented-land check on every `mode=water` cell.
- `cSat`, `cRef`, `noFakeWater`, and `noFakeCity` do not independently test every water-policy
  violation. `cSat`/`cRef` are geometry correlations, not water/building classifiers.
- `mode=water` selects a water-capable prompt; it does not mean `waterFraction >= 0.90`.
  `WATER_STYLE_PROMPTS` can contain buildings, roofs, roads, parks, and related urban words;
  `WATER_ONLY_PROMPTS`, with building/tower/house/street-grid words removed, is used only when
  `isHeavyWater`, i.e. `mode=water` + `waterPct >= 70`. `WATER_ONLY_PROMPTS` adds no deterministic
  post-generation guard by itself.
- Do not route every cell containing OSM `kind=ocean`, or set `mode=water`, without measuring actual
  `waterFraction`. `kind=ocean` anywhere in a tile is not proof that the whole cell is open sea.
  `waterPct` must come from satellite water mask ∩ OSM `kind=ocean`, not `~50%`, `~0%`, `~100%`,
  colour thresholds, or brightness heuristics. `allowWater` requires verified **open sea**, not
  in-metro water, canals, rivers, streams, bays that are not open sea, or any `kind=ocean` mention.
- `bridges=yes` preserves only real bridges/piers/causeways explicitly visible; it is not permission
  to invent structures.
- Apply `buildZ14WaterMask` + `applyWaterMaskToTile`, or equivalent **invented-land checks**, only
  under their documented water restrictions. In particular `buildZ14WaterMask` synthetic fill is
  permitted only on pure unimpeded open water with no bridges; it is not permission to overwrite
  coastal or urban features.
- Use `_sp_water_screen.mjs`, edge-density ratio, `genBuilt` checks, and **visual inspection** on
  water cells. `_sp_water_screen` flags suspects; it is necessary but not sufficient.
- `gateOk` outputs still must pass water-policy review; filtering `FAIL` outputs does not remove
  invented land from `PASS` outputs.

## Paid API Approval Gate

- Before dispatching any GitHub Actions workflow or batch run that calls a paid API (e.g., Cloudflare Workers AI FLUX.2), stop and confirm the exact scope (cities, tile count, estimated cost) with the user first.

### Repository selection — mandatory

- **`ayeeff/imageschedule2` is the default rendering repo.** Pass `--repo ayeeff/imageschedule2`
  explicitly; never infer it from the current directory.
- Print `repo`, `workflow`, `ref`, `jobs_path`, `sat_root`, `artifact_name`, `cell count`, `scope`,
  and `estimated cost` before dispatch.
- Check `gh workflow list --repo ayeeff/imageschedule2`, workflow existence on `ref`, active
  `in_progress`/`queued` runs, concurrency, and required secret **names**.
- Use `ayeeff/imageschedule` **only after verifying `imageschedule2` is busy** (queue/runner,
  quota, infrastructure, or access limits; record evidence).
- **A missing workflow/script, need for a temporary patch, `workflow_dispatch` not on `main`, or
  unfamiliar repo is not `busy`.** Check, mirror, patch, or create a temporary **`imageschedule2`**
  branch instead of switching repos. Do not fall back silently.
- Cancel an accidental `imageschedule` run and re-dispatch approved scope to `imageschedule2`
  unless `imageschedule2` is verified busy; never render the same paid cells in both repos.
- Repo selection does not change style, prompts, scope, gates, conditioning, retries, output, or
  authorize paid spend; it does not bypass Paid API Approval.

### Partial recovery and per-cell reporting

- Preserve per-cell `gateOk`, `FAIL`, transport errors, scores, mode, and retry counts in `summary.json`.
- Upload generated outputs even when individual cells fail; individual `FAIL` outputs are retained for diagnosis, not shipped.
- Never convert failed cells into rendered tiles.
- Splice only `gateOk` cells.

### Timeout-safe sharding

- Split known batches that can exceed the workflow's `timeout-minutes` into shards; a cancelled or
  timeout-killed generate step does not upload artifacts.
- Preserve per-cell `gateOk`, `FAIL`, transport errors, scores, mode, retries, and not-attempted
  cells in `summary.json`.
- Merge shard artifacts and summaries; splice only `gateOk`.
- Distinguish per-shard call/retry caps from the total paid-call and dollar ceiling for the whole
  batch; sharding must not silently multiply authorized spend.
- Account for paid calls in cancelled runs when calculating remaining approved budget; do not
  represent cancelled outputs as recoverable.

## Ungated Carried / Filled Tiles — Measured on Hong Kong v6, 10 Dec 2026

### What the archive actually is

`D:/github/artwork/versions/v6/isometric/isometric-small.pmtiles` (and its parent
`.../v6/isometric/hongkong-isometric.pmtiles`, 499.3 MB, z0–16, 43,281 tiles, 2,025 z14 cells) is not a render set. It is three passes stacked:

1. `scripts/build_hk_v6_pmtiles.mjs` — emits the 471 cells in `hk_v6/jobs.json` from FLUX.2 Klein 4B renders, and **carries every other z14 cell of the v5 base through byte-for-byte** (`carried`, lines 197–204).
2. `scripts/fill_hk_v6_from_satellite.mjs` — fills the z14 cells **absent** from the archive with the **raw satellite band** transcoded to WebP q82. No model, no gate.
3. `scripts/optimize_v6_deep_band.mjs --drop-deep` — writes `isometric-small.pmtiles` (2,781 tiles, z0–14), byte-identical to the parent at z14.

Result: of 2,025 z14 cells about 524 are art (471 renders + v5 carry) and **1,501 are raw satellite pixels**. A spot check of that archive is therefore mostly a spot check of the satellite band, not of the artwork.

### Why cells 14/13383/7149, 14/13384/7150 and 14/13385/7150 show piers and islands on open sea

Measured against `versions/v5/isometric/hongkong-isometric.pmtiles`: those tiles are **byte-identical** (same byte length, same sha256) to the v5 archive. v5 drew them; v6 never touched them. In that same block `14/13385/7149` and `14/13386/7149` are the only two cells whose bytes changed, and they are exactly the two that appear in `hk_v6/jobs.json`.

Ground truth from `buildZ14WaterMask` at 256 px against `globe:data/hongkong-2d/hongkong.pmtiles`, with edge energy measured as the 128×128 mean gradient ratio render/satellite:

| tile | waterFraction | what the v6 archive shows | render/satellite edge ratio |
|---|---:|---|---:|
| `14/13383/7149` | **1.000** | viaduct and a grass-covered island in open sea | **3.56** |
| `14/13383/7150` | **1.000** | causeway, marina and grass patches | **6.31** |
| `14/13384/7150` | **1.000** | islands, piers and a container-port perimeter road | **6.37** |
| `14/13385/7150` | **1.000** | island, cross-shaped pier, trees | **3.77** |
| control `14/13383/7151` | open sea | empty water | 1.03 |
| control `14/13384/7151` | open sea | empty water | 0.95 |

So the ground-truth mask said "nothing but sea" for all four, and the art drew structures on top of it.

### The five reasons the ocean filter never looked at them

1. **They were never queued.** `hk_v6/jobs.json` holds 471 isometric cells. `13383/7149`, `13384/7149`, `13383/7150`, `13384/7150` and `13385/7150` are not among them, and `hk_v6/sat/` has no satellite input for them either. No job means no render, no gate and no mask.
2. **The water mask is not in the v6 path at all.** `scripts/lib/water_mask.mjs` is imported by `run_all_r2.mjs` and `restore_studioghibli_from_exports.mjs` only. `scripts/run_hk_styles.mjs` does not import it, so `buildZ14WaterMask` / `applyWaterMaskToTile` never execute for an `hk_v6` city render.
3. **The one water guard there is directional.** In `run_hk_styles.mjs` the only coverage test is `noFakeWater = allowWater || genCover.waterFrac <= INLAND_MAX_GEN_WATER` (line 239), and it is bypassed whenever `allowWater` is true. It catches **water added to land** and can never catch **land added to water**.
4. **"Present" was treated as "correct".** `fill_hk_v6_from_satellite.mjs` computes its holes as satellite cells *absent* from the archive (lines 144–147). A carried v5 cell is present, so it is never revisited, never re-rendered and never replaced, whatever it contains. Both builders use presence as the completion test.
5. **The gate that did run is advisory.** `run_hk_styles.mjs` line 247 writes `best.outBuf` whether or not `gateOk` is true. `hk_v6/out/summary.json` records `passed 261 / 471` (`passRate 0.554`), so **210 cells entered the archive having never passed G1 / G7 / noFakeCity**. `build_hk_v6_pmtiles.mjs` then correlates only a stride sample of `sourceRenders` (lines 290–301, 15 cells; the sibling styles logged `"sampled": 1`), and carried cells are checked only for presence (lines 312–321).

### Rules

1. **A carried cell is an unverified cell.** Any build that completes its z14 grid by carrying tiles from an older archive must gate the carried tiles too, or its gate covers only the renders. Report `rendered`, `carried` and `gated` as three separate numbers — never as one pass rate.
2. **Never accept presence as evidence of correctness.** The test is what a cell contains, not whether a tile exists at that key.
3. **A render whose gate failed must not be written.** If `gateOk === false` after `MAX_GATE_ATTEMPTS`, drop the cell from the job set and record it as open. Writing it "to have something" is how 210 ungated cells shipped.
4. **The water mask must run in the same pass as the render, on every water cell.** `waterFraction >= 0.96` is the pure-open-water threshold; artwork/agents.md §15 rule 11 additionally forbids calling FLUX at or above 0.90 open sea.
5. **On a cell with no satellite edge structure, correlate edges — not geography.** G1 correlation is undefined on open sea, so it cannot police these cells. Use the edge-energy ratio `meanGrad(render, 128×128) / meanGrad(satellite, 128×128)`: measured offenders 3.56 / 6.31 / 6.37 / 3.77 against clean open-sea controls at 0.95 / 1.03 / 1.04 / 1.05. Gate at `<= 2.0`.

### Scope warning

These are four example cells, not four defects. The mechanism above applies to all 1,501 satellite-filled cells and all carried v5 cells in every v6 city, so a full audit has to screen the whole archive, not the reported block. A real land cell with real piers (`14/13384/7149`, `14/13385/7149`) is not covered by this table — those two carry real container-terminal land at the top of the tile and read as under-detailed rather than hallucinated.

## 19. Script mirroring: `imageschedule` and `imageschedule2`

Written 10 Dec 2026, after auditing both repos and finding `imageschedule2` had drifted into a
stale partial copy.

1. **The two repos are one pipeline with one source of truth.**
   `D:/github/imageschedule/` is authoritative. `D:/github/imageschedule2/` is a mirror that is
   built and dispatched from less often, so it is the one that drifts. Both declare the same
   `package.json` (`name: imageschedule`, `run-r2: node scripts/run_all_r2.mjs`), the same
   `.github/workflows/` style set, and the same `AGENTS.md` rules.

2. **Mirrored trees.** Two directory trees must hold the identical file set with identical
   content:

   | tree | files after the 10 Dec 2026 mirror |
   |---|---:|
   | `D:/github/imageschedule/scripts/` | 15 |
   | `D:/github/imageschedule/freetodo/scripts/` (incl. `satellite-patch/`) | 19 |

   Mirror into the same relative paths under `D:/github/imageschedule2/`. Do not mirror
   `node_modules/`, `.env`, run-output folders (`hk_v6/`, `logs/`, `state/`, `refs/`,
   `edited_refs*/`) or `.git/`.

3. **Mirroring is content-identical, not byte-identical.** `imageschedule` is mostly LF but not
   uniformly (`scripts/run_all_r2.mjs` is CRLF); `imageschedule2` is CRLF throughout. Copy the
   source text and write it with the destination tree's own line-ending convention. Never
   rewrite an already-matching destination file just to normalise its endings: that turns a
   no-op into a whole-file git diff and buries the real change.

4. **Verify the mirror, never assume it.** From PowerShell, with no git and no network:

   ```powershell
   $a='D:/github/imageschedule'; $b='D:/github/imageschedule2'
   foreach ($t in 'scripts','freetodo/scripts') {
     Get-ChildItem "$a/$t" -Recurse -File | ForEach-Object {
       $rel=$_.FullName.Substring((Resolve-Path "$a/$t").Path.Length+1)
       $dst=Join-Path "$b/$t" $rel
       $x=(Get-Content $_.FullName -Raw).Replace("`r`n","`n")
       $y=if(Test-Path $dst){(Get-Content $dst -Raw).Replace("`r`n","`n")}else{$null}
       "{0,-14} {1}/{2}" -f $(if($x -eq $y){"OK"}else{"DRIFT"}), $t, $rel
     }
   }
   ```

   A `DRIFT` line, or a file present in one tree and not the other, is a mirror failure. Fix it
   by copying from `imageschedule` forward — never by editing `imageschedule2` alone, because
   the next mirror would silently revert it.

5. **A script that exists in only one repo is untested.** The 10 Dec 2026 audit found, in
   `imageschedule2`, 6 `scripts/` files and 10 `freetodo/scripts/` files simply absent — including
   every script of the hk_v6 chain (`build_hk_v6_pmtiles.mjs`, `fill_hk_v6_from_satellite.mjs`,
   `optimize_v6_deep_band.mjs`, `run_hk_styles.mjs`) and the whole `satellite-patch/` tree.
   Nothing failed, because nothing there referenced them; that is exactly how a mirror rots.

6. **The drift was line endings only, and that is still drift.** All 9 `scripts/` and 7
   `freetodo/scripts/` files present in both repos were content-identical modulo CRLF, so no
   behaviour had diverged. Report a mirror check as two separate results — *file set* and
   *content* — because "same content" on a smaller file set is not a mirror.

7. **State what is not mirrored, rather than implying it is.** These remain deliberately local
   and are not part of the mirror contract:
   - `D:/github/imageschedule/.github/workflows/patch-satellite-pmtiles.yml` exists only in
     `imageschedule` and is untracked in git; it drives
     `freetodo/scripts/satellite-patch/patch-satellite-r2.mjs`. Where a workflow is dispatched
     from decides which repo needs it, so this is a decision to make, not a file to copy blind.
   - `.env` (R2 credentials) is per-machine and must never be mirrored.
   - `node_modules/` is absent from `imageschedule2`; run `npm install` there before executing
     any mirrored script locally.

8. **Commit both repos in the same change window.** An uncommitted mirror is not a mirror. At the
   time of writing, the six hk_v6 `scripts/` files are untracked in `imageschedule` as well —
   the scripts that produced the v6 defect documented in `D:/github/imageschedule/AGENTS.md`
   ("Ungated Carried / Filled Tiles") are the scripts that were never in version control.
   Mirroring them copies the files; it does not commit them.

   ```
   git -C D:/github/imageschedule  add scripts freetodo/scripts
   git -C D:/github/imageschedule2 add scripts freetodo/scripts
   ```

## 20. Post-render verification run - every AI tile paired with its satellite baseline

Written 11 Dec 2026. Same episode as `D:/github/artwork/AGENTS.md` section 20 and as the
`imageschedule` run sheet, with this repository's paths. It runs **after** generation and **before**
any splice.

Every AI-rendered tile is written as a pair - the original satellite baseline on the left, the render
on the right - under **`D:/github/artwork/versions/v6/post`**, and every pair is gated against the
v1-v5 defect classes and against the 5% field rule. The destination is shared by both generation
repositories on purpose: one post-render ledger, not one per repo.

### Run

```powershell
cd D:/github/imageschedule2
$env:RENDER_DIR     = "D:/github/imageschedule2/fixwater_hk/out"
$env:CITY           = "hongkong"
$env:STYLE          = "isometric"
$env:SAT_ROOT       = "D:/github/imageschedule2/fixwater_hk"
$env:PREFLIGHT_PATH = "D:/github/imageschedule2/fixwater_hk/preflight.json"
$env:REF            = "D:/github/imageschedule2/isometric_ref_16x9.jpg"
# POST_ROOT defaults to D:/github/artwork/versions/v6/post
node scripts/post_render_verify.mjs
node scripts/post_render_smoke.mjs      # must print: 50 passed, 0 failed
```

`node_modules` is absent here by default: run `npm install` in this repository before executing a
mirrored script. `PREFLIGHT_PATH` is not optional in practice - without the preflight file every tile
has an unverified water fraction, so nothing is water class and the water field never runs.

### Output

| path | content |
|---|---|
| `D:/github/artwork/versions/v6/post/pairs/<style>/<z>-<x>-<y>-pair.jpg` | satellite left, render right, labelled |
| `D:/github/artwork/versions/v6/post/pairs/<style>/<z>-<x>-<y>-field.jpg` | the same render after the global fields |
| `D:/github/artwork/versions/v6/post/sheets/<city>-<style>-contact.jpg` | every pair stacked - the reviewer sheet |
| `D:/github/artwork/versions/v6/post/<city>-<style>-post-report.json` / `.md` | per-tile verdicts and field deviations, this run |
| `D:/github/artwork/versions/v6/post/<city>-<style>-ledger.json` | accumulated per-tile verdicts for the city+style across runs |

The label strip on every row is `<z>/<x>/<y> <CLASS> wf=<fraction>`, for example
`14/13384/7150 PURE_SEA wf=1.00`. Classes: `PURE_SEA` (wf >= 0.90), `HEAVY_WATER` (>= 0.70),
`COASTAL` (>= 0.50), `FOREST`, `LAND_URBAN`.

### Gates replayed on the render

G1 geography agreement (>= 0.20 urban, >= 0.12 forest), G7 no reference copy (`gen~sat > gen~ref`),
`_sp_water_screen` (<= 1.5 pure sea, <= 2.0 otherwise), forest invented-building guard
(`genBuilt <= 0.18`), water policy verdict on water classes. G2 and G3 stay report-only warnings, as
section 5 of the artwork ledger states.

### The two global filters

1. **Global forest filter, first.** Target is the mosaic mean foliage colour of the forest tiles
   (Hong Kong reference `RGB (95, 134, 103)`, `lum` 88). Luminance-preserving, so ridges, valleys and
   ink survive; only the tile-level mean and spread move.
2. **Global water filter, last.** Target is the mosaic mean of the water tiles. Running water after
   forest is what stops a foliage gain re-tinting harbour water.

### The 5% rule

After both passes:

- every **water** tile must differ from adjacent water tiles and from the water target by **<= 5% in
  hue and <= 5% in contrast**;
- every **forest** tile must differ from adjacent forest tiles and from the forest target by **<= 5%
  in hue and <= 5% in contrast**.

Formulas: `hueDeviation = circularDistance/360` (0.05 = 18 degrees),
`contrastDeviation = |a-b| / max(|b|, 4.0)`. A breach is a hard failure. Comparing against the mosaic
target as well as against neighbours is what stops a lone water tile passing by having no neighbours.

`POST_NO_FIELDS=1` measures without re-grading.

### Rules

1. **No baseline, no pair.** A tile with no z14 satellite tile and no `-satellite-ref.jpg` is skipped
   and recorded, never paired with a neighbour or a blank.
2. **Gate the render bytes, not the archive.** A detector run after the splice cannot separate a bad
   generation from a bad splice.
3. **Exit 1 means open, never "spliced anyway".** Softening a threshold to clear a cell is the defect
   this section exists to prevent.
4. **Mirror before you run.** `scripts/lib/post_render.mjs`, `scripts/post_render_verify.mjs` and
   `scripts/post_render_smoke.mjs` must be content-identical to `D:/github/imageschedule` per
   section 19. A run from a drifted copy is not evidence about the other repository.
5. **Same destination, different source.** Both repositories write into
   `D:/github/artwork/versions/v6/post`; the sheet and report filenames are `<city>-<style>-...`, so
   two cities do not collide and one city from two repositories does - run one at a time.


### Findings - real-output test, 11 Dec 2026

- **Water test passed on real output.** One paid render, style **sinosphere**, cell
    `14/13381/7148`, verified open sea 75.56%, `mode=water`, `WATER_ONLY`: G1 **0.7064** + G7 +
    `genBuilt` 0.0035 + `waterScreen` **1.23** + `noInventedLand`; only `visual-inspection`
    remains. No invented land on water. Nothing spliced; nothing uploaded.
- **Forest test on two adjacent verified forest cells** (`14/13380/7150` + `14/13380/7151`,
  sinosphere; `FOREST`; verified `waterFraction` < 0.50; verified water < 5%; `satForest > 70%`;
  `satBuilt < 5%`; rendered + OSM checks; `satConfidentFrac` >= 0.20; rendered + verified contrast):
  G1 + G7 pass; cell `14/13380/7150` passes everything except visual inspection; cell
  `14/13380/7151` **FAILS** on invented water (`noFakeWater`; ~41% rendered water on verified
  land); global forest field runs, hue converges, contrast **4.92% / 5.17%** on the pair. Regenerate
  rejected cells; do not patch pixels; do not tune thresholds.

- **Gate holes found and fixed (mirrored; smoke 102 + 50 in both repos):**
  1. `allowWater` was `waterFraction > 0`; now
     `waterFractionVerified && waterFraction >= WATER_FRACTION_MODE_WATER`. `allowWater` requires
     verified OPEN SEA; any verified speck no longer disables invented-water checks. Preflight prints
     the corrected value. Hand-written jobs may not self-certify verified water; rejected with
     `job-self-certified-water-rejected`, `totalCalls: 0`. No city water mask + vector mask fails
     closed city-wide. Preflight cost counts only cells that will actually render.
  2. `non-water-cell-on-open-water` was `fraction > 0 && !inventedLand`; `inventedLand` is false
     for land/forest, so any verified-water cell rendered non-water always failed. Now
     `fraction >= WATER_FRACTION_MODE_WATER`. Invented water on verified land remains checked;
     verified water below the water-routing threshold does not force water routing.
- **Report discipline.** `<city>-<style>-post-report.json/.md` per run; `<city>-<style>-ledger.json`
  accumulates per-tile verdicts for the city+style across runs. Reports are ASCII, no BOM. Contact
  sheet + report + pairs for the test are in `D:/github/artwork/versions/v6/post`.
- **Routing edge, reported not changed.** `mode=forest` is chosen whenever verified
  `waterFraction < 0.50`, including verified partial water (e.g. 0.45); forest prompts forbid
  invented water while Picture 1 shows it. Tightening the forest cutoff needs owner approval.
- Full write-up: `D:/github/artwork/AGENTS.md` section 20, "Findings - real-output test, 11 Dec 2026".

## Gate stages are mandatory for every AI-generated run (added 12 Dec 2026)

Every run that calls a paid image model passes BOTH gate stages. This is enforced
in code by `scripts/lib/gate_enforce.mjs`, which fails closed: a run that cannot
prove a stage refuses to spend or to publish. There is no override flag and no
post-render repair.

**Stage 1 - preflight, before any credit is spent.** `node scripts/preflight_cells.mjs`
writes the `preflight-v2` artifact: per cell the routing mode, the prompt class, the
flatness-first source cover map (32x32), the verified water map (64x64) and the source
gate set S1-S7. A runner refuses to start unless `PREFLIGHT_PATH` points at an artifact
that clears every unit it would pay for.

**Stage 2 - postflight, before anything is promoted.** `node scripts/post_render_verify.mjs`
writes the per-cell report and the ledger, replays the complete render gate set
(G1, G7-G16) against the preflight maps, and pairs every render with its satellite
baseline. Nothing may be promoted to R2, a PMTiles archive or the viewer unless
`POSTFLIGHT_LEDGER` holds a passing verdict for every cell.

**One command per stage.** `node scripts/run_preflight.mjs` runs stage 1: it validates the
inputs, refuses to start without the verified water mask and the vector PMTiles, runs the
stage and prints the artifact summary. `node scripts/run_postflight.mjs` runs stage 2: it
requires the preflight artifact and a satellite baseline, derives CITY/STYLE from the
render file names when they are unset, and prints the verdict with the report and ledger
paths. Neither calls a model and neither repairs a rejected render.

| Runner | Stage 1 | Stage 2 |
|---|---|---|
| `scripts/fixwater_klein4b.mjs` | preflight routing, artifact required | render gate in-process; postflight before any promote |
| `scripts/run_hk_styles.mjs` | `requirePreflight` before the job loop | at promote time |
| `scripts/run_hk_512_ab.mjs` | `requirePreflight` before the job loop | at promote time |
| `scripts/run_all_r2.mjs` | runs `preflight_cells.mjs` itself, after a plan pass | runs `post_render_verify.mjs` on the persisted renders, then `requirePostflightPassed` before the R2 `PutObjectCommand` |

The R2 pipeline now runs both stages itself: it plans the cells, writes the satellite
baselines and a jobs file under `<tmp>/gate/<city>/<style>/`, runs `preflight_cells.mjs`,
renders and persists every AI tile, runs `post_render_verify.mjs` on those files, and only
then packs and uploads. Sources are configurable with `R2_GATE_VECTOR_PM`,
`R2_GATE_WATER_MASK_PM` and `R2_GATE_SAT_PM` (default `r2:data/<slug>-2d/...`);
`R2_PROMPT_MODE=hybrid` (default) sends the preflight class prompt plus a class-safe style
detail taken from the theme prompt, audited as one string before the paid call;
`preflight` sends the preflight prompt alone, also audited; `theme` keeps the legacy theme
prompt, unaudited. Pure-water plates are deterministic composites, not AI renders, so they
are not gated.
| `scripts/generate_ghibli_wave.mjs` | `requirePreflight` before the first quadrant | at promote time |

**Rules**

- Never bypass a stage. A render that fails a gate is withheld, never patched into
  compliance.
- `PREFLIGHT_PATH` and `POSTFLIGHT_LEDGER` must point at the artifacts of the SAME job
  set; a stale artifact from another run is a failure, not a warning.
- Visual inspection of every water cell remains mandatory; the gates decide the
  technical part only.
- `scripts/edit_3refs.mjs` is exempt: it authors style reference images, not map cells,
  so it has no satellite baseline, no verified water mask and no cell to gate.
- The PMTiles builders (`build_hk_v6_pmtiles.mjs`, `patch_hk_pre1207_pmtiles.mjs`) still
  pack without a ledger check - they must not be run on renders that have not passed
  postflight.

**Known gate findings, 12 Dec 2026 Hong Kong sinosphere run** (135 cells, 131 paid calls).
Preflight cleared 135/135 and rejected nothing. Postflight passed 26/135. Visual
inspection of 78 cells - every water cell, every passing cell, every gate-clean cell -
found 23 true rejects, 7 false rejects and 3 false accepts (one reached the shipped
set). G11 built-on-water misfires because its pixel rule counts the render's own pale
water surface as structure (median flagged colour rgb 118,154,121), and G1 correlation
rejects faithful stylised renders. Thresholds are unchanged pending an owner decision;
the per-cell record is `post-gates/visual-inspection-20261212.json` in the run tree.

**Where the code lives.** `scripts/lib/{cover_classify,render_gates,satellite_water,water_claim_agreement,
preflight,prompts,water_policy_gate,gate_enforce}.mjs`, `scripts/preflight_cells.mjs`,
`scripts/post_render_verify.mjs`, `scripts/build_satellite_water_mask.mjs`. The same set
is mirrored in the other rendering repo and copied into `D:/github/artwork/scripts`.

## Gated pipeline runner and the audited hybrid prompt (added 12 Dec 2026)

`scripts/run_gated_pipeline.mjs` chains the stages for every gateable workflow:
`run_preflight.mjs` -> the selected renderer -> `run_postflight.mjs` -> ledger verdict.
`--renderer=cell|styles|ab512|r2`, `--dry-run` prints the plan and spends nothing, and
`--stop-after=preflight|render|postflight` ends the chain early. A stage that exits
non-zero stops the chain; nothing is promoted on an unverified render.
`--renderer=ghibli` is refused: quadrant units have no cell preflight or postflight.

**The prompt that is paid for is the prompt that was audited.** Preflight builds the
class base plus a class-safe detail lifted from the theme prompt
(`scripts/lib/hybrid_prompt.mjs`), audits the FINAL string with `auditPrompt`, and stores
it in the artifact. `fixwater_klein4b.mjs` sends that stored string; `run_hk_styles.mjs`
and `run_hk_512_ab.mjs` no longer carry their own prompt tables and take the prompt from
the preflight cell. `PREFLIGHT_THEME_DETAIL=0` stores the class base alone;
`R2_PROMPT_MODE=hybrid|preflight|theme` selects the prompt source for the R2 pipeline.

**Water mask.** The canonical `D:/github/artwork/scratch/hk-satellite-watermask-z14.pmtiles`
is now the flatness-first build (recall of OSM ocean area 44.2% -> 84.5%); the previous
artifact is kept as `hk-satellite-watermask-z14-pre-flatness-20261212.pmtiles`.

## Gate changes applied 12 Dec 2026 (Hong Kong sinosphere run)

- **Water mask.** The canonical `hk-satellite-watermask-z14.pmtiles` is the flatness-first
  build (recall of OSM ocean area 44.2% -> 84.5%); the previous artifact is kept as
  `hk-satellite-watermask-z14-pre-flatness-20261212.pmtiles`.
- **G11 built-on-water.** Two measures: warm everywhere (limit 0.18, per-block 0.02) plus
  the legacy pale-pixel measure only where verified water < 0.70 (limit 0.25, per-block
  0.08). Measured on 60 labelled cells: 11/11 real defects caught, false flags 3 -> 2.
- **Coastal wording.** `COASTAL_PROMPT_MIN_WATER` 0.20 -> 0.01; the clause now names rivers
  and canals and keeps verified bridges. A LAND prompt carries no water word, and 11 of 14
  such cells lost their water in the run.
- **Water plate.** Only for cells with <= 1% source land (`PLATE_MAX_LAND_FRAC`). The
  renderer follows `pf.skipFlux` instead of re-deriving it, and fails closed only if
  preflight wants to skip the model on a cell that is not pure open sea. Plates are exempt
  from G1/G7 - a flat fill has no texture to correlate - and every other gate still applies.
- **Retries.** `MAX_GATE_ATTEMPTS` defaults to 3. The Hong Kong test run used 1 to cap cost,
  and the renderer now warns when 1 is set: a cell that fails the gate gets no second sample.
- **Re-scored** on the 135 Hong Kong renders against 78 visual verdicts: true rejects 22 -> 23,
  false accepts 3 -> 2, false rejects unchanged at 8.

## Gate changes applied 13 Dec 2026 (false water claim, cap 70, G1 0.12)

**Root cause.** Both owner-reported Hong Kong sinosphere defects - 14/13381/7140 and
14/13381/7141 - had the SAME upstream cause: the verified water claim contradicted the
imagery. 14/13381/7140 claimed 26.0% open water over a tile that is 94% forest, so the
prompt said "26.0% of input_image_0 is verified open water - put NO buildings on it",
the model painted a lake over grassland and built a temple complex on it. 14/13381/7141
claimed 9.7% water over 97% forest, so a clean render was rejected as a defect. The
stored map agreed with the rule 99% of the time, so the RULE was wrong, not the stored
artifact. Nothing is repaired after the fact: the fix is upstream, in the same file fed
into preflight.

- **Water-claim agreement gate (new).** `scripts/lib/water_claim_agreement.mjs`
  measures the share of the verified water claim that lands on blocks the source cover
  classifier does not call water. Limit `GATE_LIMITS.maxWaterClaimOffClass = 0.50`,
  applied as **S7** in preflight (before any credit is spent) and replayed as **G16**
  in postflight and in the renderer gate, so a render built on a stale artifact cannot
  be promoted. Both maps already travel in the artifact, so the gate needs no new data
  and no API call. On the 135-cell set six cells measure 0.691-1.000, all of them false
  claims, and the next cell down is a true harbour cell at 0.333 - the limit sits in
  that gap. Genuine harbour measures 0.006-0.009.
- **Satellite luminance cap 110 -> 70.** `SAT_WATER_L_MAX` in
  `scripts/lib/satellite_water.mjs`. Pale flat farmland sits at luminance 88-108, so at
  110 it passed as water; true harbour reads p50 29-44 / p95 47-56. Over the 135-cell
  set: mean recall of OSM ocean area 0.913 -> 0.871, harbour recall 0.984 -> 0.977, mean
  water fraction of the suspect cells 0.0797 -> 0.0188, and no WATER_ONLY cell changed
  tier. The canonical mask is rebuilt at the new cap.
- **G1 urban 0.20 -> 0.12.** `GATE_LIMITS.g1MinUrban`, `G1_MIN_URBAN` in
  `scripts/lib/preflight.mjs`, and the three renderer scripts. Re-scored against 80
  owner-labelled Hong Kong cells: good cells passing rise 41/54 -> 42/54, bad cells
  passing stay at 3, false accepts stay at 3, false rejects fall 13 -> 12. G1 is not
  the binding gate on the new renders: the 8-cell A/B sample fails G1 at 0/8 for every
  limit from 0.05 to 0.25, so the cells that were failing were failing G11/G12/G14.
- **Effect on the 135-cell set.** Preflight now rejects exactly 6 cells, all of them on
  S7 and on no other gate: 14/13378/7143, 14/13379/7142, 14/13380/7141,
  14/13381/7140, 14/13381/7141, 14/13391/7147. Two cells are re-classed:
  14/13375/7151 becomes FOREST - it is mostly forest, and the old WATER_STYLE wording
  produced buildings on forest - and 14/13379/7141 drops from water mode to coastal
  land (46.6% water), so it keeps the coastal wording and the measured water clause
  instead of a water prompt. No WATER_ONLY cell is affected: 25 before, 25 after.
- **The runners report it.** `scripts/run_preflight.mjs` prints the gate set in force
  and names every cell S7 rejected; `scripts/run_postflight.mjs` prints the same and
  names every cell G16 rejected. Both stage reports carry the measured water-claim
  agreement per cell, and the preflight report gained a "claim agrees" column.

## Stage 1/2 gate repair, S8, and the measured cost of a stale source map (13 Dec 2026)

Written after re-scoring the 11 Dec Hong Kong sinosphere run, re-rendering it, and
re-running stage 2 from `imageschedule` as a mirror-sync test. Every number below was
measured in that session; nothing was spliced, uploaded or promoted.

1. **The v1 source map was blind to dark harbour, and it gated a whole paid run.**
   `preflight-v1` classified the source with the brightness rule
   `b >= r+14 && g >= r+10 && 75 < l < 210`. Hong Kong harbour reads p50 21-44, so the rule
   reported **0.5% mean water where the verified mask reports 29.9%**; 48 of 174 verified-water
   cells were stored as `< 0.05` water (v1 max disagreement 0.960). The prompt then said the cell
   was dry land and the render painted over the harbour. The flatness-first classifier
   (`scripts/lib/cover_classify.mjs`) reads 73-92% on the same cells, so the classifier was
   right and the stored artifact was stale.
2. **Re-scoring cannot rescue a render.** The 143 existing renders score **25 passes against the
   corrected artifact - the same count as before**, with `G12-dropped-water` now the top failure
   at 69 cells. A render prompted as dry land stays wrong; only a re-render fixes it.
3. **Re-rendering with corrected routing works.** 112 cells re-rendered with v2 prompts: on the
   first 73 scored, **0/73 passed before and 24/73 pass now, with zero regressions**.
   `G12` 42 -> 11, `G1` 45 -> 20, `G11-warm` 28 -> 14, `G7` 16 -> 4. The residual moved to
   **LAND_URBAN**, not water: of 59 cells with a real render defect, 26 fail `G1` and 16 of those
   are urban land.
4. **S8 - source/verified water agreement (new, hard gate).** `GATE_LIMITS.maxSourceWaterDisagreement
   = 0.30`, applied in `evaluateSourceGates` only where verified water `>= 0.50`. The two maps
   travel in the same artifact and describe the same cell, so a wide disagreement means the
   routing built on them is unsafe. Measured separation: v1 had 48 cells above 0.30 (max 0.960);
   the current classifier has one (max 0.583, p50 0.032). `run_preflight.mjs` names every S8
   rejection beside the S7 ones.
5. **Stage 2 refuses a stale artifact by name.** `run_postflight.mjs` reads `preflightVersion` and
   exits 2 unless it is `preflight-v2`. On 11 Dec every cell failed with a generic
   `postflight-gate-inputs-missing`, which named nothing and looked like a render problem.
6. **Stage 2 applies the field passes by default.** `POST_NO_FIELDS` defaulted to `1`, so a plain
   stage 2 run measured field drift without grading it and rejected cells on deviations it had
   never corrected. The default is now `0`; `POST_NO_FIELDS=1` is the explicit measure-only mode
   and the runner prints which mode is in force.
7. **Report failures are de-duplicated.** `G1`, `G7` and the water screen were derived twice - by
   `evaluateRenderGates` and again by `evaluatePostRender` - and both lists were written to the
   report. **58 of 143 cells carried duplicate entries and G1 tallied 116 instead of 58.** Fixed
   in `lib/post_render.mjs` and `scripts/post_render_verify.mjs`.
8. **A zero-water cell has no water map, and that is not a missing input.** Preflight writes
   `sourceWater: null` when a cell has no verified open water, so requiring a water map
   unconditionally made such cells permanently un-renderable: **9 of 112 jobs were skipped as
   `preflight-source-cover-missing`** and the same 9 appeared as `postflight-gate-inputs-missing`.
   The map is now required only where the cell has verified water; a cell whose water is
   *unverified* still fails closed.
9. **That skip is correct for three of those nine.** `14/13377/7147`, `14/13379/7147` and
   `14/13381/7155` measure source water **0.524 / 0.925 / 0.619**, yet their verified
   waterFraction is `0.000`, `waterMaskProvenance` is empty and vector contrast is unmeasured.
   Preflight cleared all three anyway. **Open gate hole: preflight must reject a cell whose water
   it cannot verify when the source classifier says the cell is mostly water.** They are left
   closed, not rendered, until that is fixed. The remaining six of the nine are genuinely dry
   (source water 0.000-0.006) and only lack a map to gate.
10. **A local render needs the mask and the vector.** Without `SATELLITE_WATER_MASK_PM` and
   `VECTOR_PM` the renderer cannot reproduce the verified water claim and skips every cell with
   `preflight-water-fraction-unreproducible-locally` at `totalCalls: 0` (observed 112/112). That
   is the fail-closed path working; print both variables in the pre-dispatch block.
11. **Measured cost of the whole episode.** 274 paid calls for 103 cells (2.66 per cell at
   `MAX_GATE_ATTEMPTS=3`), **$0.44**, against a printed base estimate of $0.18 for 112 cells. The
   estimate is a floor, not a forecast, whenever gates retry.
12. **Field convergence on real output is not proven.** After the field passes ran,
   `maxWaterHueDeviation` 0.1131 and `maxWaterContrastDeviation` 2.7071 were recorded, with 12
   cells failing on the field alone. Only 103 of 143 cells were re-rendered, so the neighbour set
   still contains tiles from the 11 Dec run; the breach is at least partly a mixed-set artefact
   and is **not** evidence that the field pass itself fails. Convergence remains proven only by
   `post_render_smoke.mjs` (50/50).
13. **Mirror state, 13 Dec 2026.** `imageschedule2/scripts` 46 files and
   `imageschedule/freetodo/scripts` 19 files; `imageschedule` and `artwork/scripts` are
   content-identical to `imageschedule2` modulo line endings (CRLF-insensitive compare: file set
   and content both zero drift). `fixwater-klein4b.yml` carries the `max_gate_attempts` input in
   all trees. Stage 2 was then run **from `imageschedule`** against a `preflight-v2` artifact and
   reproduced the `imageschedule2` verdict exactly (103 cells, 32 passed, 71 failed), which is the
   test that the mirrored runners and gate modules behave identically.

## Style-Aligned Semantic Proxy v2.3 & Production Playbook (HK + Melbourne Session, 14–15 Dec 2026)

> **Purpose:** Complete, LLM-digestible reference for the validated v6 AI map-tile pipeline, every failure mode solved, exact proxy/prompt rules, and copy-paste operational commands. Follow these invariants unconditionally.

### 1. Validated Benchmark Progression
| Stage / Pipeline | City & Style | Stage 2 Pass Rate | Key Breakthrough |
|---|---|---:|---|
| Legacy raw satellite + post-water cutout (12 Dec) | HK `sinosphere` (135) | `19.3%` (`26/135`) | Post-render water cutouts sliced coastal buildings |
| v2 routing + flatness classifier (13 Dec) | HK `sinosphere` (103) | `31.1%` (`32/103`) | Fixed stale water-fraction routing |
| Style Proxy v1 (concrete seawall + mottled forest + rippled water, zero red lines) | HK `sinosphere` (477) | `72.3%` (`345/477`) | Eliminated red-line residue (`G17=0`), `G11` dropped to `0.4%` |
| **Style Proxy v2.3** (rosettes + CLAHE/OSM roads + smooth water + speck-fill + forest-closing + 96px halo + zero pine/pond prompts) | **HK `isometric` (473)** | **`93.2%` (`441/473`)** | `G1=0, G9=0, G10=0, G13=0, G17=0` |
| **Style Proxy v2.3** | **HK `studioghibli` (473)** | **`96.6%` (`457/473`)** | `G11=0, G1=0, G10=0, G13=0, G17=0` |
| **Style Proxy v2.3 (5% New-City Pilots)** | **Melbourne (all 5 styles × 79)** | **`94.9%–100.0%` (`386/395 = 97.7%`)** | `studioghibli 79/79`, `isometric 78/79`, `sinosphere 77/79`, `rainforest 77/79`, `cyberpunk 75/79` (0 water/forest/red-line defects) |

### 2. End-to-End Workflow (Zero-Drift Sequence)
```text
1. Build Style Proxy v2.3 PMTiles on GitHub Runners ($0 API cost):
   ayeeff/osm_* -> patch-satellite-v6.yml (-f force=true) -> R2 globe/data/<city>-2d/<city>-satellite-patched-v6.pmtiles
2. Build Job List (intersect viewer metroZ14Surrounded with tiles ACTUALLY present in <city>-satellite.pmtiles):
   Avoids missing-fringe preflight failures (e.g. Melbourne 1,756 -> 1,663 valid tiles).
3. Mandatory 5% New-City Pilot Sample -> Verify -> Full Run (requires explicit user approval + cost estimate):
   ayeeff/imageschedule2 -> gated-v6-render.yml (Stage 1 preflight -> Sharded FLUX.2 Klein 4B -> Stage 2 postflight)
4. Visual Inspection of 3-Panel Triptychs (Original Satellite | Patched Sat Style Proxy | AI Render, 1536x542).
5. Server-to-Server R2 Splice ($0 API cost, asks user first, pre-patch backup mandatory):
   ayeeff/imageschedule2 -> splice-v6-renders-r2.yml (-f rescore_current_gates=0) -> R2 globe/data/<city>-2d/<city>-<style>.pmtiles
6. Backup changed R2 objects to Google Drive:
   ayeeff/gdrivecopy -> backup-r2-to-gdrive.yml
```

### 3. Style Proxy v2.3 Specification (`osm_*/scripts/build_satellite_patched_v6_r2.mjs` & `scripts/patch_satellite_lfw.mjs`)
Conditioning happens **100% pre-render** on `input_image_0`. Every rule targets a measured FLUX.2 Klein 4B failure mode:
1. **Zero Neon Red Lines:** Never draw `#e52521` outlines (FLUX copies bright red as painted walls/curbs). Use natural structural edges instead:
   - **Coastal Seawall (`#B8B4AC`):** `2–4px` dilated warm-grey concrete seawall along water-to-land edges, excluding OSM buildings & dilated roads/bridges so bridges span cleanly over water. Suppress dark Sobel edge darkening inside `seawallHalo` so no harsh black outline frames the seawall.
   - **Forest-to-Urban Edge:** Soft `3–5px` feathered transition (no hard line).
2. **Smooth Low-Frequency Water Gradient + Boat-Speck Hole Fill (`fillWaterSpeckHoles`):**
   - Fill enclosed non-water holes (`<= 1.5%` tile area, not touching tile borders or bridges/roads) into `waterBin` before seawall dilation — removes bright white/yellow boat specks and false grey boat-rings that otherwise cause FLUX to grow trees inside bays (`14/13372/7136`).
   - Overwrite **100% of `waterBin` (`k = wA`, zero raw satellite luminance bleed)** with a smooth low-frequency coastal-to-deep blue gradient (`#265c8e -> #1a4e80 -> #144472` + `±1.6` RGB organic swell). **Never use repeating bright wave stipples** — repeating dots make FLUX treat open sea as a tiled pool and hallucinate concrete border walls along top/bottom tile edges (`14/13366/7135`).
   - Deep and shallow/mudflat bay water share the exact same deep-blue fill so FLUX never builds on shallow water.
3. **Clustered Broadleaf Canopy Rosettes + Forest Closing:**
   - Stamp **3–5 lobe overlapping cauliflower/broccoli rosettes** (`#227632`, `#2d8a3e`, `#3a9846`, `#1c682e`) with subtle `#1B3B1E` bottom-right drop shadows (`0.38` alpha), blended (`k = 0.72`) with satellite hillside ridge relief. Uniform isolated circles read as cone bases and trigger 45° isometric pines; overlapping rosettes lock flat 90° broadleaf canopies while staying within `patched_sat_gate` (`stdDev <= 14`).
   - Apply **morphological closing** (`rForestClose = 6` at 512px / `3` at 256px, excluding water/roads/buildings) on `forestBin` to close dark enclosed shadow ravines that FLUX otherwise mistakes for blue ponds (`14/13391/7144`, `14/13379/7150`).
4. **Urban & Highway Contrast + Anti-Pond Warm Shadow Lift:**
   - Apply edge-preserving `median(3)` + local `clahe({ width: 32, height: 32, maxSlope: 3 })` + subtle dark charcoal (`#2A2A2A`) Sobel roof edges (outside `seawallHalo`).
   - Overlay OSM `roadRaw` pixels with crisp `#4A4A4A` asphalt + `#D0D0D0` edge highlights and lift light-grey pixels (`lum > 110`) so highway interchanges & overpasses never blur into dirt (`14/13390/7145`).
   - Shift remaining dark non-road shadow pockets (`max(R,G,B) < 90`) toward warm earthy olive-brown (`#555F41`, `0.42` blend) and apply a subtle warm urban tint (`+8 R, -5 B`) so dark city blocks never read as blue pools.

### 4. Prompt Engineering & Renderer Runtime Rules (`scripts/lib/prompts.mjs` & `scripts/fixwater_klein4b.mjs`)
- **Zero Forbidden Triggers:**
  - **NEVER include `pine`, `pines`, `sakura`, or `cherry`** in any prompt — they trigger 45° side-view isometric conifer/cherry-blossom sprites. Always specify **strictly flat, round top-down circular broadleaf canopies with zero side-view tree trunks or pointed conifer spires**.
  - **NEVER use negative water priming** (`"never invent ponds"`, `"seawalls"` on dry tiles) — T5/CLIP attends to `"pond"` and draws ponds in forest clearings. Describe dry gaps positively as **natural brown dirt clearings, rocky mountain ridges, and olive-green grassy/meadow slopes; completely dry inland terrain, solid ground everywhere**.
  - **Zero land/building/pier/seawall nouns in `WATER_ONLY`** (`W6` audit enforced); **zero water/bay nouns in dry `LAND`/`FOREST`** (`W5` audit enforced).
- **Dynamic Spatial Anchors (`describeSpatialAnchors`):**
  - `detectWaterEdges`: any outer frame edge (`top`, `right`, `bottom`, `left`) with `>= 55%` verified water injects an explicit open-water edge-continuity anchor so FLUX extends sea off the frame with no framing piers/walls.
  - `detectSplitWaterPolygons`: 4-connected BFS on `sourceWater` detects causeway/bridge-split bays (`>= 2` polygons) and explicitly anchors **both** quadrants as unobstructed open blue water with zero trees.
- **96px Halo Mirror-Pad & Center-Crop (`HALO_PAD_PX=96` for `wf >= 0.65`):**
  - On `HEAVY_WATER`/`PURE_SEA` tiles (`wf >= 0.65`), `fixwater_klein4b.mjs` mirror-pads `condBuf` by `96px` on all 4 sides before FLUX inference and center-crops back (`862x862 -> 1024x1024`), pushing canvas-boundary framing walls completely outside the final tile.
- **Cloudflare FLUX.2 Klein 4B API Fact:** `@cf/black-forest-labs/flux-2-klein-4b` is a step-distilled dual-reference rectified-flow endpoint (`prompt`, `input_image_0`, `input_image_1`, `width`, `height`) — it does **not** expose `denoise`/`strength`/`guidance` overrides.
- **Smart Retry Loop:** `rendererFixableFailures()` stops spending paid retries once only human-only `visual-inspection` remains; `retryPrefix()` names the exact failed water/geometry gate rather than restating the class.

### 5. Permanent Hard Invariants & Operational Guardrails
- **ZERO Post-Render Water Overlay or Postflight Patching (`WATER_COMPOSITE=0`, `POST_NO_FIELDS=1`):** Never composite water over AI renders post-render (it unnaturally crops coastal buildings). Postflight runs measure-only against raw satellite ground truth (`SAT_ROOT !== PATCHED_SAT_ROOT`).
- **OOM-Safe Postflight (`scripts/post_render_verify.mjs`):** For runs `> 300` tiles, `sharp.cache(false)` is enabled, per-tile raw/JPEG buffers are freed immediately after writing each `*-pair.jpg`, and 48-row contact sheets stack the saved pair JPEGs directly (keeps RAM `< 300 MB` on 1,600+ tile cities).
- **MANDATORY — 3-Panel Visual Inspection Pairs (`1536×542`):** Every `*-pair.jpg` and contact sheet shows **(1) Original raw satellite**, **(2) `PATCHED SAT (STYLE PROXY)`**, and **(3) `AI RENDER`**.
- **CRITICAL — Mandatory `>= 3` Patched Water AND `>= 3` Patched Forest Tiles Gate (`scripts/lib/patched_sat_gate.mjs`):** Both `run_preflight.mjs` and `run_postflight.mjs` fail closed (exit `2`) unless at least 3 confirmed patched water tiles AND 3 confirmed patched forest tiles are found in `PATCHED_SAT_PMTILES` / `PATCHED_SAT_ROOT`.
- **CRITICAL — Mandatory 5% Pilot Sample Gate for New Cities:** Before launching a full paid FLUX batch on any new city, ALWAYS intersect `metroZ14Surrounded` with `<city>-satellite.pmtiles`, sample **5%** evenly across the sorted tile list, run Stage 1 + FLUX + Stage 2, and visually inspect the report & triptychs before the full run.
- **CRITICAL — Paid-API Approval Gate:** Never dispatch `gated-v6-render.yml` without notifying the user of the exact workflow, city/style, tile count, and estimated cost (`~$0.00193/tile` base floor, `~1.2–1.5x` with retries) and receiving explicit approval.
- **MANDATORY — Server-to-Server R2 Splice & Pre-Patch Backup (`splice-v6-renders-r2.yml`):**
  - After postflight completes with `passed > 0`, ask the user whether to splice into R2 `data/<city>-2d/<city>-<style>.pmtiles`.
  - Run server-to-server (`$0` API cost, never splice failed tiles, use `-f rescore_current_gates=0` for strict `ok: true` only; automatically falls back to `render-shard-*/summary.json` `gateOk === true` if postflight artifacts are absent):
    ```powershell
    gh workflow run splice-v6-renders-r2.yml --repo ayeeff/imageschedule2 --ref fill-hk-surrounded-20261210 -f city=<city> -f style=<style> -f run_ids="<id1>" -f rescore_current_gates=0 -f build_z15_z16=1 -f dry_run=0
    ```
  - Automatically saves pre-patch snapshot `backups/pmtiles/<YYYYMMDD>/<city>-<style>.pmtiles`, rebuilds `z15`/`z16` crops + `z13..minZoom` ancestors, and syncs to Google Drive via `ayeeff/gdrivecopy` (`backup-r2-to-gdrive.yml`).
- **CRITICAL — Rebuilding `osm_*` Proxy PMTiles Requires `-f force=true`:** `patch-satellite-v6.yml` defaults to `force=false` (which skips existing R2 PMTiles in 18s). Always pass `-f force=true` when rolling out a new proxy version across all 7 repos (`osm_eastasia`, `osm_eu`, `osm_mena`, `osm_others`, `osm_theamericas`, `osm_useast`, `osm_uswest`):
  ```powershell
  gh workflow run patch-satellite-v6.yml --repo ayeeff/osm_<region> --ref master -f force=true
  ```
- **Mirror & Smoke-Test Invariant:** Any change to `scripts/lib/prompts.mjs`, `scripts/patch_satellite_lfw.mjs`, `scripts/fixwater_klein4b.mjs`, `scripts/post_render_verify.mjs`, or `AGENTS.md` MUST be mirrored across `imageschedule2`, `imageschedule`, and `artwork/scripts` (and `build_satellite_patched_v6_r2.mjs` across all 7 `osm_*` repos), and pass all 4 smoke suites (`207` tests: `preflight_smoke.mjs`, `render_gate_smoke.mjs`, `water_composite_smoke.mjs`, `post_render_smoke.mjs`) before pushing. Stage ONLY explicit files (`git add -- <files>`), never `git add -A`.
