# NYC isometric-klein — production summary (2026-12-27/28)

## Deliverables
- R2 layer: `s3://globe/data/newyork-2d/newyork-isometric-klein.pmtiles` (new key; existing layers untouched), 672 z15 tiles, 83,161,561 bytes (79.31 MB), verified via PMTiles reader on R2 (entries 672, zoom 15–15, bounds -74.1138,40.6473,-73.8501,40.8803).
- Local layer: `workflow/_prod/newyork-isometric-klein.pmtiles` (identical bytes to R2 upload).
- Local tiles: `workflow/_prod/tiles_nyc_klein/<x>_<y>.webp` (672 files, 512×512 webp, avg ~120 KB, 79.3 MB).
- Raw inputs: `workflow/_prod/raw_tiles/` (1,056 whitebox-topdown z15 tiles fetched from R2) + `raw_tiles_prod.zip`, `raw_tiles_w2.zip`.
- Modal mirror on local disk: `workflow/runs/nyc_klein/{seeds,out,zips,tiles_out}` and `workflow/runs/nyc_klein_w2/{seeds,out,zips,tiles_out}`.
- Builder: `scripts/build_nyc_klein_pmtiles.mjs` (imageschedule2).
- QA images: `qa_pairs_seedonly.png`, `preview_midtown_4x4.png`, `compare_raw_vs_out_4x4.png`, `overview_raw_vs_out.png`, `seed_alignment_samples.png`.

## Grid
- z15 tiles x 9638..9661 (24 cols) × y 12300..12327 (28 rows) = 672 tiles, no gaps.
- Built from 168 aligned 2×2 windows: wave 1 = 156 windows (rows 12300..12324), wave 2 = 12 windows (row 12326).

## Pipeline and cost
- Model: `black-forest-labs/FLUX.2-klein-base-4B` (cached in Modal volume `hf-hub-cache`), GPU L40S, 32 GiB, Modal app `klein4b-batch`.
- Per window: theme seed 27.4 s avg (26.9–28.2) + 4 quadrant inpaints 20.29 s avg (19.6–20.4) = 108.9 s → 27.2 s/tile; ~8 s model load per container.
- Wave 1: 10 chunks (workspace GPU concurrency limit 10), sum wall 17,100 s. Wave 2: 3 chunks, sum wall 1,339 s.
- Estimated total Modal spend ~$12.6 of $13.57 (wave 1 ~$10.85 incl. 32 GiB memory + CPU, wave 2 ~$0.88, pre-production tests ~$0.84). Exact credit balance not available via CLI; check Modal dashboard.
- Pre-production test runs: chain_test 1 window, reftest 5 variants, reftest2 2 variants, seedonly_test 1 window.

## Config
- Inpaint: omni prompt "Fill in the outlined section with the missing pixels corresponding to the <isometric nyc pixel art> style, removing the border and exactly following the shape/style/structure of the surrounding image (if present).", `strength=1.0`, `dilate=16`, steps 20, guidance 4.0, seed 42, 1024×1024.
- Template mode `seed_only`: template = theme seed; mask = target quadrant (+16 px dilation inside the 1024 frame, clamped at edges). No raw paste.
- Seed prompt: THEME_PROMPT with tag `z15-<x>-<y>`, inputs `[raw 1024 window, isometric_ref.jpg]`, steps 20, guidance 4.0, seed 42.

## QA findings
- Within each 2×2 window, tiles are crisp isometric pixel art and seamless (see `preview_midtown_4x4.png`, `qa_pairs_seedonly.png`).
- Template test on raw whitebox-topdown v2: old proven template (v2 raw pasted + red border, omni prompt) stayed washed/whitebox-like; style-suffix prompt and colour boost oversaturated; `image_reference` = 512 crop no effect; `image_reference` = full seed 1024 crisp but 32.7 s; `seed_only` crisp at 20.3 s (chosen).
- Layout lock limitation: 2-input theme seed on klein-base-4B often ignores raw geography (9-window sample: lumaCorr(seed,raw) -0.13..0.41, edgeCorr -0.12..0.49). Several windows hallucinate beach/sea or shift shorelines; assembled layer shows 2×2 window palette/style blocks (see `overview_raw_vs_out.png`, `seed_alignment_samples.png`). Fix path: single-image seed conditioning (raw only, style via prompt) or klein-9b seed, then re-run the inpaint stage.
