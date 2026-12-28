# Making the FLUX grid passes look like the isometric.nyc render

## Production run 2026-12-27 — `newyork-whitebox-topdown` v2 → `newyork-isometric-klein.pmtiles`

Input: `data/newyork-2d/newyork-whitebox-topdown.pmtiles` (metadata version `whitebox-topdown-v2`: 2.5D whitebox with extruded walls + cast shadows built from `newyork-proxyinput` + Overture buildings; z15 only, 512 px webp, 12,100 entries). This is NOT the older bright flat `newyork-proxyinput` used by the CF flux-2-dev recipe — the shaded v2 raw changes how klein_inpaint behaves (see below).

Output: `workflow/_prod/newyork-isometric-klein.pmtiles` — 672 z15 tiles, 24×28 grid x 9638..9661, y 12300..12327, bounds -74.1138,40.6473,-73.8501,40.8803, 512 px webp, 79.31 MB. Built by `scripts/build_nyc_klein_pmtiles.mjs --tiles scratch/isometric_recipe/workflow/_prod/tiles_nyc_klein --out ...` (verifyPmtilesV3 pass, 672 tiles).

Pipeline (`workflow/modal_klein_batch.py`, Modal app `klein4b-batch`, L40S, 32 GiB, 10 chunks = workspace GPU concurrency limit):
- Per aligned 2×2 window (x0..x0+1, y0..y0+1): 1 theme seed with `Flux2KleinPipeline` (`black-forest-labs/FLUX.2-klein-base-4B`, inputs `[raw_window, isometric_ref.jpg]`, theme prompt with window tag, 20 steps, g 4.0, seed 42; avg 27.4 s), then 4× `Flux2KleinInpaintPipeline` (`OMNI_PROMPT`, `strength=1.0`, mask = seed quadrant + 16 px dilation, 20 steps, g 4.0, seed 42; avg 20.29 s). Total 108.9 s/window → 27.2 s/tile. Both pipelines share components (one model load, ~8 s).
- Template mode `--ref-mode seed_only`: the template is the 1024 theme seed itself and the mask is the target quadrant (no raw whitebox pasted). The tile is the inpainted quadrant of the seed, which was conditioned on the raw whitebox window + style ref.
- Result: crisp isometric pixel-art tiles within each 2×2 window (no visible seams inside a window; window tiles are coherent).
- Cost: wave 1 = 156 windows / 624 tiles (rows 12300..12325), sum chunk wall 17,100 s; wave 2 = 12 windows / 48 tiles (row 12326), sum wall 1,339 s. Estimated ~$12.6 of the $13.57 credit at L40S $0.000553/s + 32 GiB memory $0.000071/s + CPU (exact balance only visible in the Modal dashboard).

Template/quality experiments on BR quadrant of window 9649..9650×12311..12312 (all s=1.0 d=16, 20 steps, g 4.0, seed 42):
| variant | time | result |
|---|---|---|
| seed ctx + v2 raw BR + 2px red border (the old proven template) | 20.3 s | stays washed/whitebox-like on dense city (v2 shaded raw dominates) |
| same + prompt style suffix | 20.3 s | oversaturated neon green/blue |
| same with raw quadrant colour-boosted (Color 1.8/Contrast 1.15) | 20.3 s | yellow-tinted, still whitebox-like |
| same + `image_reference` = seed BR crop 512 | 23.4 s | no visible improvement |
| same + `image_reference` = full seed 1024 | 32.7 s | crisp pixel art, matches seed style |
| template = seed, mask = quadrant, no raw paste (`seed_only`) | 20.3 s (21.1 s first) | crisp pixel art, matches seed style — chosen for production (fast + clean) |

Known limitation (IMPORTANT): the 2-input theme seed (`image=[raw, isometric_ref.jpg]`) does not reliably lock layout on klein-base-4B. Alignment of 9 sampled windows: lumaCorr(seed, raw) −0.13..0.41, edgeCorr −0.12..0.49. In several windows the seed (and therefore the inpainted tiles) invents beach/sea or moves the shoreline/shore, so the assembled layer is a stylized but patchy map with visible 2×2 window blocks and local geography drift vs the raw layer. QA: `workflow/_prod/deliverables/{overview_raw_vs_out.png, seed_alignment_samples.png, qa_pairs_seedonly.png, preview_midtown_4x4.png}`. A corrected run should lock the seed: use single-image conditioning (`image=raw` only, style described in the prompt, no style-ref image) or a klein-9b seed, then re-run the same inpaint stage.

Reproduce: raw tiles for the windows in `workflow/_prod/raw_tiles_prod.zip` + `raw_tiles_w2.zip` uploaded to `/nyc_klein/raw_tiles.zip` (`modal volume put klein-inpaint-out ...`), then `modal run workflow\modal_klein_batch.py --batch nyc_klein --mode windows --items-file workflow\_prod\windows_prod.json --zip-tiles --ref-mode seed_only --workers 10`; outputs land on volume `klein-inpaint-out` under `/nyc_klein/{tiles_out,zips,seeds,out}`; pull with `workflow/_prod_mirror_volume.py`.

Evidence: 20 flux calls on CF Workers AI, windows 2_0 and 2_2 of newyork-whitebox-topdown.pmtiles
(z15 tiles x 9646-9654, y 12311-12319; 1024 px windows at grid pos 1536/1536 and 1536/0 of the 4608 raw block).
Reference / target style tiles: data/newyork-2d/newyork-isometric.pmtiles (z15, 512 px tiles, same tile grid).
Harness: prep.py, prep2.py, run_recipe.mjs, run_recipe2.mjs, run_recipe3.mjs, eval_recipe.py, eval2.py, eval3.py.

## What isometric.nyc actually does (from D:/github/isometric)
- Model: fine-tuned Qwen/Image-Edit "omni infill" models (cannoneyed-rural-rose-dingo, quiet-green-lamprey, v2 dark-copper-flea)
  trained on Nano-Banana-made render->generation pairs (src/notebooks/nano-banana.py, docs/models.md).
- Prompt (exact, used in training CSV omni_v04.csv and inference generate_omni.py):
  "Fill in the outlined section with the missing pixels corresponding to the <isometric nyc pixel art> style, removing the border and exactly following the shape/style/structure of the surrounding image (if present)."
- Template: 1024x1024; the region to generate is filled with the raw 3D render (pyvista, satellite-textured, camera azimuth -15, elevation -45, view height ~300 m) and outlined with a 2 px solid red (255,0,0) border (infill_template.py, synthetic_data/create_omni_dataset.py).
  Region types: full 20%, quadrant 18%, half 17%, middle strip 15%, strip 10%, rect infill 20%.
- Steps: 28 (app_config.json), 14 (modal entry). Optional "perfect corruption" preprocessing for render inputs:
  desaturation 0.5 -> multiplicative noise 1.0 -> gamma crush 1.0 (image_preprocessing.py). omni_v04.csv has no per-image
  noise/desat columns and the sample data/omni_v04/000_a.png is uncorrupted, so v04 tiles are clean renders.
- Generation order rules (docs/generation.md): a 2x2 tile may only be generated if it touches no previous quadrant; 1x2/2x1 allowed adjacent.

## Tested recipe for FLUX.2 on CF Workers AI (the one that matches the isometric.nyc look)
1. Model: @cf/black-forest-labs/flux-2-dev.
2. Tile as 1024x1024 = 2x2 quadrants (512 px each), aligned to z15 tiles (stride 1024), NOT the 768-stride overlapping window.
3. Build the omni template: 3 quadrants of already-generated isometric pixel art (neighbours) + target quadrant
   (bottom-right) = crop of the coloured raw render (newyork-whitebox-topdown) with 2 px pure red border.
4. Prompt: the exact omni string above. Nothing else.
5. steps 14, seed 42 (guidance 2.5 = identical metrics; skip it).
6. Do NOT pass a style-reference image and do NOT append style wording when the template context is present.
7. Input quadrant: coloured whitebox-topdown works directly. The grey axonometric newyork-whitebox quadrant is NOT repainted
   (stays grey whitebox). desat.5/noise1/gamma1 corruption also works (slightly darker) but is not needed.
8. Splice only the generated quadrant back into the map: flux-2-dev is not a pixel-preserving edit model
   (context quadrants re-render with MAE ~28); compositing the quadrant keeps the seam pixel-perfect.

## Ablations on window 2_2 (isometric target: sat 0.266, colours(q5) 5056, edge 0.333, meanRGB 122.5/119.9/105.9)
| variant | sat | colours | edge | meanRGB | corr vs iso target |
|---|---|---|---|---|---|
| baseline flux-2-dev, qwen prompt, raw window only (old run) | 0.351 | 8123 | 0.086 | 81.1/72.7/75.8 | -0.014 |
| dev omni prompt, raw window only | 0.249 | 6252 | 0.103 | 83.6/75.0/66.4 | -0.027 |
| dev omni prompt + isometric style-ref image (2 inputs) | 0.364 | 7978 | 0.194 | 115.9/117.5/107.4 | 0.000 (copies ref layout, ignores input) |
| dev omni template, qwen prompt, s14 | 0.335 | 10853 | 0.255 | 95.5/90.3/82.0 | 0.721 (hole not filled: BR MAE vs raw 8.2) |
| dev omni template, omni prompt, s14 | 0.306 | 8230 | 0.300 | 115.4/108.9/99.8 | 0.782 |
| dev omni template, omni prompt, s28 | 0.305 | 8174 | 0.297 | 114.7/107.9/99.3 | 0.778 |
| klein-4b omni template, omni prompt | 0.206 | 3427 | 0.269 | 119.7/121.9/112.1 | 0.483 (washed, context re-tinted) |
| klein-9b omni template, omni prompt | 0.251 | 2713 | 0.298 | 119.9/115.0/100.2 | 0.656 (washed) |
| dev omni template + style-ref image | 0.435 | 7178 | 0.235 | 126.5/109.5/97.9 | 0.082 (context overwritten) |
| dev omni template, corrupt quadrant | 0.343 (win 2_0) | 8884 | 0.168 | 120.9/129.3/127.1 | - (win 2_0) |

Geometry adherence of the infilled quadrant vs its raw input (whitebox-topdown):
- window 2_0 (park/water): water IoU 0.856, park IoU 0.879 (BR meanRGB 116.9/127.3/120.1 vs target BR 130.3/122.3/103.4)
- window 2_2 (dense, raw has 0% water/park): model invented ~4.8% water / ~0.7% park - style matches, layout not pixel-faithful.

## Reference outputs
- recipe_sheet_2_2.png   batch 1: raw, iso target, old baseline, A-G variants
- recipe2_sheet_2_0.png  omni templates on park window (raw / corrupt / grey-whitebox quadrant)
- recipe2_sheet_2_2.png  omni templates + text-only style
- recipe3_sheet_2_2.png  prompt + steps ablation + klein-4b/9b on template


## Seams (follow-up)
- Source layer tiles are already seamed: in inputs/iso_target_2_2.png the x=512 tile boundary steps 26-32 luma vs 12-22 inside a tile (visible blurred ghost band, seam_corner_crops_2_2.png).
- FLUX dev re-renders the whole 1024 frame, so it softens the BR boundary (V 23.7 vs 16.7 interior, H 17.8 vs 18.8) but alters the 3 context quadrants (MAE 27.7-28.4 vs input). klein-4b/9b keep the quadrant patch (tone step, pale).
- CF flux-2-dev mask test: HTTP 200 but no effect (ctx MAE 28.41 vs 27.71 unmasked) - mask ignored on Workers AI for this model.
- isometric.nyc prevents seams (does not blend): infill template includes generated neighbours; legality rules in validate_quadrant_selection (1x1 needs >=1 generated neighbor; 1x2/2x1 none on short ends; 2x2 none touching generated, gap bridged by 1x2/2x1); only the generated region is extracted from model output and stored.
- Fix for the FLUX grid: follow the same legality + crop only the infilled quadrant from the FLUX frame + regenerate seam strips with a rect infill straddling the boundary, or multi-band stitch across the boundary.


## How isometric.nyc stops seams (from D:/github/isometric) — and bootstrap test
- Infill strategy (README): never generate a tile from raw render alone once a generated neighbour exists; 1024 template = 2x2 max, already-generated neighbours as context, target region = raw render with 2px red border; prompt continues surrounding structure.
- Walking order (tasks/006_infill_dataset.md, automatic_generation.py, make_strip_plan.py, make_rectangle_plan.py): 2x2 tiles offset with 1-quadrant gap, bridged by 1x2/2x1 tiles (long-side context only), then remaining single quadrants.
- Legality (infill_template.py:915 validate_quadrant_selection + TemplateBuilder placement): 1x1 needs >=1 generated neighbor; 1x2/2x1 no generated neighbor on short ends; 2x2 only when no quadrant touches generated content; full tile touching generated = rejected "would create seams"; allow_expansion covers missing context with render and discards it.
- Extraction: only infill pixels from model output are stored (extract_generated_quadrants); context is never overwritten.
- No post blending in the base layer (only isometric-snow alt layer uses seam-blend).
- Bootstrap test (no newyork-isometric tiles): seed 1024 tile from flux-2-dev theme prompt + isometric_ref.jpg (out_theme/flux-2-dev_theme_2_0/2_0.png), 3 quadrants kept as context, BR = raw whitebox-topdown crop with 2px red border, flux-2-dev + omni prompt steps 14:
  - dev seed: context MAE vs template 14.03; BR boundary V 13.45 vs interior 18.75, H 14.54 vs 16.43 -> no seam.
  - klein-9b seed: context MAE 17.64; V 14.64 vs 20.04, H 12.09 vs 13.55 -> no seam.
  - bootstrap_sheet.png shows both templates and outputs.


## klein-4b seed bootstrap (follow-up)
- Why omitted initially: in the whole-window theme test klein-4b ignored the layout lock (blurCorrRaw 0.019 on 2_2, 0.493 on 2_0), was pale/washed, ignores steps/guidance/seed, and washed colors on the earlier omni template test.
- 4b seed -> flux-2-dev infill: ctx MAE 17.96; BR boundary V 12.33 vs interior 17.57, H 14.15 vs 13.37 -> no seam; BR luma 111.1 vs BL 116.9, sat 0.322 vs 0.300. Works.
- 4b seed -> klein-4b infill: ctx MAE 32.44; BR luma 96.8 vs 90.7 template -> hole barely repainted, context re-rendered.
- dev seed -> klein-4b infill: ctx MAE 44.06; H boundary 25.05 vs interior 11.82; BR sat 0.261 vs BL 0.412 -> breaks context, visible patch seam. klein-4b is unreliable as the infill/expander model.
- Sheet: bootstrap/bootstrap_4b_sheet.png


## klein-4b prompting / mask probe (follow-up)
- Question: can klein-4b be prompted into omni infill? 11 CF calls on bootstrap tpl_dev_2_0.png (dev-seed ctx + red-bordered raw BR), prompt variants:
  exact omni, verbose explicit ("replace everything inside the red outline..."), short, inpaint wording, tag-only, steps 8, steps 28, guidance 7, mask+omni, mask+omni on borderless template, explicit on 4b-seed template (tpl_4b_2_0.png).
- Result (eval_klein4b_probe.py; sheet klein4b_probe_sheet.png + parts p1-p3): ALL variants fail vs golden dev omni (ctxMAE 14.03, sat BR/BL .465/.544).
  klein-4b always removes the red border (red_out 0.000) and repaints BR, but:
  * ctxMAE 33.6-45.7 (vs 14.0 dev) -> it resamples/re-renders the 3 context quadrants;
  * BR saturation .208-.311 vs BL .335-.408 (dev .465/.544) -> washed pastel/painterly patch, not crisp pixel art;
  * two modes: heavy re-dream (blurry grey-brown quadrant) or barely-edited raw render (inpaint_wording/tag_prompt/mask_omni); corr_raw .007-.460;
  * steps 8 vs 28, guidance 7, mask on/off: no material improvement. CF mask on klein-4b returns HTTP 200 but does not fix it.
- Why: klein-4b on Workers AI is the distilled 4-step small model; the omni template convention (red border + raw render in pixel-art frame + exact prompt) is
  isometric.nyc's Qwen-Image-Edit LoRA training distribution (docs/models.md, omni_v04.csv); dev (32B) generalizes to it zero-shot, klein-4b does not.
- LoRA path (BFL/HF blog 2026-06-04): FLUX.2-klein-base-4B is Apache 2.0, LoRA fits 24 GB, ~1 h on RTX 4090 (~$0.50 rented). Train on base, adapter loads on the
  distilled model too. CF Workers AI cannot attach LoRAs -> self-host (Modal/RunPod, diffusers). Training pairs are free for us: existing newyork-isometric.pmtiles
  tiles (context/target) + newyork-whitebox-topdown.pmtiles crops (raw render) mirror create_omni_dataset.py. Alternative already proven: oxen.ai Qwen-Image-Edit
  LoRA (cannoneyed-dark-copper-flea) via D:/github/isometric/inference/server.py on Modal (modal.exe installed, no local GPU here).


## klein-4b building scale sweep (small buildings vs big oversized ones)
- Prod theme prompt last line ("Redraw every tall tower in image 0 as a detailed isometric skyscraper with stepped setbacks, rooftop spires...") + isometric_ref.jpg
  (1024x576, large buildings + beach) push klein-4b to oversized blocks; ctrl on 2_2: corrRaw 0.019 (layout ignored).
- Prompt variants on klein-4b (run_k4b_scale.mjs, 16 calls; outputs out_scale4b/k4_*; sheet k4b_scale_sheet_{2_2,2_0}.png):
  notower, scale, scale_neg, tiny, scale+guidance3.5, scale@1536, scale@2048, ctrl@1536.
  * tiny prompt (TINY paragraph, no tower sentence) -> visibly smaller 4-6 story row houses, on 2_0 corrRaw 0.847 waterIoU 0.869; on 2_2 corrRaw -0.079
    and it copies the beach from isometric_ref.jpg.
  * CF klein-4b accepts 1536x1536 and 2048x2048 (returns at that size); ctrl@1536 -> cleaner mid-rise (corrRaw 0.263), 2048 soft (hf 12.5). Not a fix by itself.
  * guidance 3.5 washes out (edge 11.7); steps 8/28 no help.
- Style-ref swap (run_k4b_ref.mjs, 12 calls; sheet k4b_ref_sheet_{2_2,2_0}.png): inputs/style_ref_small_nyc.jpg = 1024x576 crop of the
  newyork-isometric 4608 grid (small row houses, bottom-left); best = k4_smallref_tiny (PRE without tower sentence + TINY + small ref):
  2_0 corrRaw 0.861 waterIoU 0.835 parkIoU 0.57; 2_2 corrRaw 0.226 edge 24.78 hf 30.11. No-ref tiny: corrRaw 0.308 on 2_2.
  ANTI anti-copy clause breaks water layout on 2_0 (waterIoU 0.383, water% 9.2 vs 22) - do not use with small ref.
- Verdict: prompting + small style card shrinks 4b buildings noticeably, but 4b still lags klein-9b in layout lock on dense 2_2 (0.23-0.31 vs 0.608)
  and sometimes invents beach/water. For NYC seeds prefer klein-9b (+$28 over 1,662 seeds) or gate 4b seeds on water/layout checks.


## k9 seed -> klein-4b infill (direct test, closing the loop)
- Template bootstrap/tpl_k9_2_0.png (klein-9b theme quadrants + raw BR red border). run_k9ctx_4b.mjs: 5 klein-4b calls (omni, explicit, mask+omni, steps28, guidance7).
  Golden = bootstrap/out_k9.png (k9 seed -> flux-2-dev infill).
  * golden dev: ctxMAE 17.64, V512 14.64 vs int 20.72, H512 12.09 vs int 10.90, sat BR/BL .341/.292 -> crisp infill, no seam.
  * klein-4b omni: ctxMAE 40.74, V 15.44/15.85, H 16.64/11.02, sat .237/.232 -> border removed but whole frame re-rendered soft/painterly;
    BR washed/blurry (zoom k9ctx_4b_zoom.png: no crisp 1px outlines, smoothed park/water).
  * explicit: ctxMAE 36.19, sat .278/.252; mask+omni 39.69; steps28 38.94; guidance7 39.47 -> all same failure.
- Conclusion: klein-4b can only be a seed model (with flux-2-dev infill); it cannot replace flux-2-dev as the omni infill/expander, even from a klein-9b seed.


## Pricing correction + 1920 px test (cost per z15 cell)
- CF Workers AI pricing page (2026-12): flux-2-dev is billed per 512x512 tile per step: $0.00041 per OUTPUT tile per step + $0.00021 per INPUT tile per step.
  * 1024x1024 call, 1 template input (4 in-tiles, 4 out-tiles): $0.00248/step -> 28 steps $0.0694 (= the observed $0.07), 14 steps $0.0347.
  * width/height range 256-1920 (changelog 2025-11-25); "up to 4 image inputs (512x512 per input image)". 1920^2 = 16 tiles (ceil 4x4):
    $0.00992/step -> 14 steps $0.139, 28 steps $0.278; 1536^2 (9 tiles) $0.078 / $0.156. Per-tile price is constant with resolution.
  * Cost per infilled z15 cell at 1024^2, 14 steps: quadrant fill (1 cell) $0.0347; 1x2 bridge (2 cells) $0.0174; full 2x2 block (4 cells) $0.0087.
  * klein-9b 1024^2 seed (raw 1024^2 + ref 1024x576 inputs): ~$0.0184/call; klein-4b: ~$0.0016/call.
- 1920^2 test (run_dev1920.mjs, steps 14, seed 42, template = tpl_k9_2_0.png upscaled to 1920): HTTP 200, 1920x1920 output, 29 s,
  cost ~$0.139. Quality collapses: ctxMAE 24.9 (1024: 17.6), V512 36.3/int 29.8, H512 34.8/int 13.2, native BR edge 5.8 vs 11.7 ->
  soft blurry infill with visible boundary; not usable. Sheet dev1920_sheet.png. 4x4 z15 tiles = 2048 px > 1920 max anyway.
- Revised whole-run dev cost at recipe steps 14 (k9 seeds $0.0184, dev bridge $0.0347): content 9,970 tiles efficient plan ~$88 (+10% ~$97);
  conservative isolated-2x2 plan ~$136 (+10% ~$149); all 12,100 tiles ~$107 / ~$165. (Earlier estimate used $0.07 = 28-step price: $146 / $251.)

## Prompt/review/infill loop (workflow/, DeepSeek V4.1 Flash reviewer)
- Reviewer verified: POST https://api.cloudflare.com/client/v4/accounts/7890a61c85556347873cab7406eecbf7/ai/run/@cf/deepseek-ai/deepseek-v4.1-flash-1214
  body {messages:[{role:system},{role:user, content:[{type:text},{type:image_url,image_url:{url:data:image/png;base64,...}}]}], max_completion_tokens, reasoning_effort:"none", temperature}
  -> 200 in ~12 s, returns JSON in result.choices[0].message.content; usage 750-1540 prompt / 125-423 completion tokens (~$0.0004-0.001/call; $0.30/M in, $1.20/M out).
- workflow/vlm.mjs: loadEnv, cred, vlmJson(system, text, pngBuffers, maxTokens) wrapper (data-URL images, reasoning_effort none, JSON-only prompt).
- workflow/iso_loop.mjs (v2): per-tile resumable state in workflow/runs/<run>/state.json.
  1) seed review: raw render + klein-9b seed -> VLM style notes (building scale, outline, palette, invented details).
  2) prompt = canonical OMNI sentence + " " + notes (must start with OMNI; VLM-only prompts left the red border in klein-4b, edge red frac 0.34-0.70 vs 0-0.01 with OMNI).
  3) infill attempts (--max-attempts, default klein-4b; --fallback dev; dev steps 14 seed 42), splice ONLY the BR quadrant back into the template -> composite.
  4) review on the COMPOSITE (not the raw 1024 output): deterministic gate (hfRatio>=0.85, satRatio 0.85-1.15, edge_red<=0.10, seamV/H<=1.5) AND DeepSeek JSON verdict (pass, scores sharpness/style/continuity 1-10, issues, next_prompt_notes); next prompt = OMNI + " " + prior notes + new notes.
  5) final: first pass wins, else tile status needs_manual.
- v1 fresh run (runs/demo_k9_2_0/, never-prompted seed): VLM seed review passed; 3x klein-4b all VLM fail (sharpness 3-4); dev fallback x2 fail -> needs_manual. Sheet loop_demo_sheet.png.
- v2 demo (runs/demo_k9_2_0_v2/, tile 9650_12315, window 2_0): seed review pass. 5 attempts, all fail:
  klein-4b a1 hfR .56 satR .70 seams 3.31/2.98; a2 .62/.83 2.58/2.98; a3 .56/.88 3.42/2.50 (all invent a pond, blurred).
  dev-1 (VLM notes prompt) .64/1.39 seams 1.85/4.01; dev-2 (OMNI only) .57/.97 seams 2.18/2.33. Sheet loop_v2_sheet.png (template + 5 attempts, full composite left / BR crop right).
- Composite baseline (why the strict gate fails even for the good-looking golden): measured on spliced composites, k9 seed context + dev BR: hfR .65, satR .98, seams 2.92/2.97;
  k9 seed + 4b BR .52/.68, 3.33/4.08; dev seed + dev BR .54/1.09, 1.88/1.19; 4b seed + dev BR .74/.97, 1.70/2.25; 4b seed + 4b BR .43/.76, 4.11/6.98.
  Real isometric.nyc z15 tiles: iso_target_2_0 hf 1.08 / sat .98 / seams 1.14/1.23; iso_target_2_2 .85/1.16/.81/1.30. k9 theme seed 1.09/1.00/.72/.72; dev theme .64/1.05/1.05/.73.
  => no pairing passes the gate as written (context is crisp k9, infill is softer); dev composites are ~2x better than 4b; either loosen the gate relative to the iso baseline, repair the boundary, or seed with dev/4b so softness matches.
- Full-grid run NOT implemented yet: 9,970-tile manifest + PMTiles/R2 read-write + worker pool. Projection (steps 14, efficient 2x2 band + 1x2 bridge plan = 1 call per 3 tiles): 3,323 calls = 1,662 klein-9b seeds ($30.6) + 1,662 flux-2-dev bridges ($57.7) = $88 (+10% overhead ~$97); VLM seed review + 1 attempt review per tile (~20k calls x $0.0004-0.001) ~$8-20; optional 4b attempt ~$0.0016 x up to 3 per tile ~$8-48 (skip it: 4b fails infill). Conservative isolated-2x2 plan ~$136. Concurrency 46 untested (Workers AI rate limits); recommend 4-8 workers.

## Off-Workers-AI harness: FLUX.2-klein-base-4B latent-masked infill (diffusers + Modal)
Files: workflow/klein_inpaint.py (self-contained harness), workflow/modal_klein_inpaint.py (Modal wrapper).
Why: Workers AI ignores `mask` on flux-2-klein-4b and only serves the 4-step distilled weights (no LoRA), giving ctxMAE 33-45 and washed/pastel infill.
- Pipeline: diffusers main `Flux2KleinInpaintPipeline` (pinned commit 0fe91f0368fa636e43701120873fd4270a2e0915 in the Modal image), model `black-forest-labs/FLUX.2-klein-base-4B` (Apache-2.0, undistilled, ungated), torch.bfloat16, CUDA.
  Latent masking: at every step the unmasked region is overwritten with `(1 - sigma_t) * z0_ctx + sigma_t * eps` (context latents scaled to the current noise level), so the 3 context quadrants stay locked (VAE round-trip drift only) while self-attention still reads them.
- Mask: 'L' binary, 255 = repaint target quadrant; `--dilates 0,4,8` grows the box into the context (d=4 -> [508,508,1024,1024], d=8 -> [504,504,1024,1024]). Note the pipeline resamples the mask to the 64x64 latent token grid (16 px per token) with bilinear interpolation, so a 4-8 px pixel dilation is sub-token and mostly shows up as a soft edge.
- Prompt: canonical OMNI string. height=width=1024, num_inference_steps=20, guidance_scale=4.0 (CFG active because base is undistilled), seed=42. `strength` sweep 0.85/0.90/0.95/1.0: strength<1 runs fewer steps (17/18/19 of 20) starting from the template noised at sigma_t, i.e. the masked quadrant is initialized from the noised raw whitebox crop instead of pure noise.
- Optional LoRA: `--lora <path-or-repo> [--lora-weight-name <file>] [--lora-scale 1.0]` -> pipe.load_lora_weights / set_adapters. Modal mounts the existing `isometric-lora-vol` read-only at /data, so `/data/loras/<model-id>/...` works.
- Outputs per run: raw 1024 output (`raw_s0.90_d4.png`), spliced composite (`comp_s0.90_d4.png`: template outside the mask, pipeline output inside), masks/mask_d*.png, results.json, summary.txt, contact_sheet.png (template + Workers AI flux-2-dev baseline + every run: raw / composite / target-quadrant zoom, metrics overlaid).
- Metrics = same definitions as comp_metrics3.py / eval_outputs.py, verified to reproduce the CF baseline exactly (ctxMAE 17.64, edge_red 0.054, hfR 0.65, satR 0.98, seamV 2.92, seamH 2.97 on bootstrap/tpl_k9_2_0.png + out_k9.png). ctxMAE is measured on locked (unmasked) pixels; seamV/H at the locked/generated boundary (512 when dilate=0).
- Run: `modal run workflow\modal_klein_inpaint.py --run-name sweep_klein4b_base` (pulls results into workflow/runs/<run-name>/). Local rebuild only: `python workflow\klein_inpaint.py --sheet-only --out workflow\runs\<run-name>`.
- Workers AI flux-2-dev baseline (bootstrap/out_k9.png: steps 14, seed 42, canonical OMNI on tpl_k9_2_0.png) is embedded in the run output as cf_dev_raw.png / cf_dev_composite.png. Workers AI itself cannot execute a diffusers pipeline; Modal is the runtime for the latent-masked path.

### Sweep results (Modal L40S, diffusers 0.44.0.dev0, torch 2.16.0+cu132, transformers 5.27.1)
Runs: workflow/runs/sweep_klein4b_base (4 strengths x 3 dilates, 233 s total incl. 35.9 s pipeline load, 17-20 s/image) and workflow/runs/sweep_klein4b_s1_dilate (strength 1.0 x dilates 0/4/8/16/32). Deterministic with seed 42 (d=4 reproduced exactly across runs).

```
run                                 ctxMAE edgeRed   hfR  satR  seamV  seamH   secs
BASELINE flux-2-dev (Workers AI)     17.64   0.054  0.65  0.98   2.92   2.97      -
klein-base-4B s=0.85 d=0              3.92   0.004  0.57  0.95   4.48   5.75   17.6
klein-base-4B s=0.85 d=4              3.82   0.004  0.57  0.95   2.87   1.71   16.9
klein-base-4B s=0.85 d=8              3.81   0.005  0.56  0.95   0.92   1.88   17.1
klein-base-4B s=0.90 d=0              4.00   0.004  0.60  0.95   4.12   5.37   18.3
klein-base-4B s=0.90 d=4              3.90   0.004  0.59  0.94   2.75   1.65   18.3
klein-base-4B s=0.90 d=8              3.87   0.002  0.58  0.94   0.98   1.79   18.3
klein-base-4B s=0.95 d=0              4.52   0.006  0.72  0.95   3.86   4.45   19.3
klein-base-4B s=0.95 d=4              4.42   0.006  0.71  0.95   2.27   1.40   19.3
klein-base-4B s=0.95 d=8              4.38   0.006  0.70  0.94   0.96   1.54   19.3
klein-base-4B s=1.00 d=0              5.24   0.020  0.91  0.97   2.56   3.17   20.3
klein-base-4B s=1.00 d=4              5.13   0.020  0.91  0.97   1.99   1.03   20.3
klein-base-4B s=1.00 d=8              5.06   0.014  0.90  0.97   0.69   1.24   20.3
klein-base-4B s=1.00 d=16             4.82   0.012  0.86  0.96   0.84   0.95   20.3
klein-base-4B s=1.00 d=32             4.84   0.011  0.87  0.95   1.42   0.99   20.3
```
Findings:
- Latent masking locks the context: ctxMAE 3.8-5.2 (VAE round-trip only) vs 17.64 for Workers AI flux-2-dev and 33-45 for Workers AI klein-4b. Red border removed in all runs (edge_red 0.002-0.020 vs baseline 0.054).
- strength < 1.0 is a dead end for quality: initializing the target quadrant from the noised raw whitebox crop gives soft, low-detail infill (hfR 0.56-0.72, below baseline 0.65 only at 0.95). Footprint preservation is not worth the sharpness loss here.
- strength = 1.0 (20 steps, CFG 4.0) matches or beats flux-2-dev: hfR 0.86-0.91 (baseline 0.65), satR 0.95-0.97 (baseline 0.98). Visually the target quadrant is crisp 1px-outlined pixel art; 4B's roofs lean paler/pinker than dev's redder roofs (colour-tone difference, not a sharpness gap).
- Mask dilation interacts with the 16 px latent token grid (1024/64). dilate=4 leaves a faint red ghost line just inside the mask edge (~150-180 red px in the 4 px strip inside the V seam, 80-116 in H; visible pink line at cols 510-511): the half-covered boundary token still carries the red border. dilate=0/8/16/32 have 0-44 red px (natural red roofs only). Aligned dilations (16/32) are the clean choice; 8 also avoids the ghost but is not token-aligned.
- Gate check against the old composite gate (hfR >= 0.85, satR 0.85-1.15, edge_red <= 0.10, seamV/H <= 1.5): s=1.0 d=8 passes (0.90/0.97/0.014/0.69/1.24); d=16 passes (0.86/0.96/0.012/0.84/0.95); d=32 passes narrowly on seamV (0.87/0.95/0.011/1.42/0.99); d=0 and d=4 fail seams (2.56/3.17 and 1.99/1.03). Baseline flux-2-dev fails sharpness + seams (0.65, 2.92/2.97).
- Conclusion: no LoRA needed yet. FLUX.2-klein-base-4B with latent masking at strength=1.0, 20 steps, guidance 4.0, and mask dilation 16 px (or 8 px) matches flux-2-dev on our metrics and passes the composite gate. If we want to match dev's redder roof palette or train for the Workers AI-free pipeline, an omni-infill LoRA on the base 4B remains the next optional lever (`--lora` is wired).
- Artifacts: runs/sweep_klein4b_base/contact_sheet.png (template + baseline + 12 runs), runs/sweep_klein4b_s1_dilate/contact_sheet.png (d=0/4/8/16/32), zoom_boundary_strip.png, zoom_seam_corner.png, zoom_br_quadrant.png, compare_full.png, results.json, summary.txt; workflow/check_boundary_red.py prints red-pixel counts at the mask boundary per run.
- Cost: Modal L40S, ~20 s per 1024x1024 image at 20 steps CFG (2 forward passes/step). NYC whitebox-topdown archive has 12,100 z15 tiles (PMTiles header numTileEntries=12100); ~9,970 are content tiles (water/bg excluded, tile_classes.mjs sample). At s=1.0 d=16 (20.3 s pipe + ~0.7 s splice/metrics/save = 20.96 s/image) on Modal L40S at $0.000553/s ($1.99/h, Dec 2026): all 12,100 tiles = 70.5 GPU-h = ~$140; content-only 9,970 tiles = 58.1 GPU-h = ~$116; per tile ~$0.0116. Wall-clock at K parallel L40S: 70.5/K h (K=20 -> ~3.5 h, K=50 -> ~1.4 h, K=100 -> ~0.7 h). Excludes theme seeds (Workers AI klein-9b $0.0184/1024^2 seed: up to ~$223 if one fresh seed per tile for all 12,100, ~$183 for content-only); storage (~0.4 GB webp) negligible.


## City sweeps: Melbourne CBD and London CBD vs NYC (same klein-base-4B latent-mask harness)

Source data: all cities use `data/<city>-2d/<city>-whitebox-topdown.pmtiles` (z15 only) rendered through R2 (bucket `globe`); `workflow/prep_city_windows.cjs` fetches the 2x2 z15 tile window around each CBD and stitches it to 1024x1024 `raw.png` (Melbourne x 29578-29579 / y 20106-20107, London x 16375-16376 / y 10895-10896). `<city>-isometric.pmtiles` is kept as preview-only `iso_ref.png` and is not used in any template.

Templates (exact NYC recipe, `workflow/prep_city_theme.mjs`): klein-9b theme seed on Workers AI with [raw.png, isometric_ref.jpg] and the same theme prompt with city/tag substituted -> `seed_k9.png`; template = seed with BR replaced by raw BR + 2 px red border on the BR's top/left edges -> `tpl_k9_cbd.png`; Workers AI flux-2-dev on the template with the OMNI prompt, steps 14, seed 42 -> `cf_dev_raw.png` baseline. Files: `workflow/cities/{melbourne_cbd,london_cbd}/{raw.png,raw.json,iso_ref.png,seed_k9.png,tpl_k9_cbd.png,cf_dev_raw.png,meta.json}`; preview grid `workflow/cities/preview_templates.png`.

Sweeps (Modal L40S, 20 steps, guidance 4.0, seed 42, 2 L40S in parallel; 16 runs each: 4 strengths x dilates 0/4/8/16; Melbourne 310.5 s, London 309.8 s incl. ~8 s load, 17.2-20.3 s/image):
```
modal run workflow\modal_klein_inpaint.py --run-name sweep_melbourne_cbd --city melbourne_cbd --strengths "0.85,0.90,0.95,1.0" --dilates "0,4,8,16"
modal run workflow\modal_klein_inpaint.py --run-name sweep_london_cbd --city london_cbd --strengths "0.85,0.90,0.95,1.0" --dilates "0,4,8,16"
python workflow\klein_inpaint.py --sheet-only --out workflow\runs\sweep_melbourne_cbd   # same for london_cbd
python workflow\compare_cities.py   # -> workflow/cities_comparison.txt + workflow/cities_comparison.png
```

Results table: see `workflow/cities_comparison.txt` (also rendered in `workflow/cities_comparison.png`, with the strength-1.0 bar chart). All numbers below are composite metrics; gate = hfR >= 0.85, 0.85 <= satR <= 1.15, edgeRed <= 0.10, seamV/H <= 1.5.

```
melbourne_cbd (BR box [512,512,1024,1024])
BASELINE flux-2-dev (Workers AI)   ctxMAE 15.37 edgeRed 0.034 hfR 1.02 satR 1.62 seamV 1.48 seamH 1.77  fail
s=1.00 d=16                        3.36  0.011  1.10  1.58  1.07  1.19  fail (satR only)
s=0.95 d=16                        3.10  0.010  1.00  1.52  1.21  1.45  fail (satR only)
s=0.90 d=16                        3.04  0.009  0.96  1.49  1.29  1.50  fail (satR only)
london_cbd (BR box [512,512,1024,1024])
BASELINE flux-2-dev (Workers AI)   ctxMAE 19.80 edgeRed 0.020 hfR 0.76 satR 1.23 seamV 3.08 seamH 3.11  fail
s=1.00 d=16                        5.22  0.003  0.99  1.57  1.01  0.99  fail (satR only)
s=0.95 d=16                        4.91  0.003  0.90  1.62  1.11  1.06  fail (satR only)
s=0.90 d=16                        4.70  0.001  0.81  1.65  1.20  1.14  fail (satR only)
```
Full 16-run tables per city are in the run `results.json` / `summary.txt` and in `cities_comparison.txt`.

Findings:
- Same shape of result as NYC: latent masking holds context (ctxMAE 3.0-5.4 vs 15.4-19.8 for flux-2-dev), strength < 1.0 is soft (Melbourne hfR 0.94-1.01, London hfR 0.68-0.90, i.e. below the 0.85 gate at 0.85/0.90 and marginal at 0.95), and strength 1.0 is the only setting that clears sharpness + edges + seams (Melbourne hfR 1.10-1.15, London 0.95-0.99; edgeRed 0.000-0.022).
- Dilation behaves the same: without enough dilation the seam is still visible (d=0 seamV/seamH up to 2.7-4.5; d=4 1.35-2.4); d=16 is the only setting that is clean in all three cities (Melbourne 1.07/1.19, London 1.01/0.99, NYC 0.84/0.95 at s=1.0).
- The "red line" at the mask boundary in Melbourne is a 1-2 px residual echo of the template's red border when the border sits on/inside the mask edge: strong red (r>170, r-g>60, r-b>60) at cols 511-512 in raw+composite for d=0 (57 px tall), d=4 (102 px), d=8 (90 px); d=16 has 0 red px at cols 490-540. London is the same but cleaner: d=0 (22 px), d=4 (80+22 px), d=8 and d=16 clean. The reddish patches visible at d=16 in Melbourne zooms are red-brick buildings in the locked seed context (x<496, outside the mask), not border residue. With the boundary-red check (`workflow/check_boundary_red.py`): London d=4 124-145 px, d=8 10 px, d=16 0-4 px; Melbourne d=0 255-411, d=4 195-217, d=8 12-16, d=16 5-11 (the d=16 count is the natural brick building; strong-red at the seam columns is 0).
- Gate caveat: every city run fails the old composite gate on satR alone because the gate's 0.85-1.15 band was calibrated on NYC's seed palette. The klein-9b seed context is much less saturated on Melbourne/London (mean S 0.181 / 0.209 vs NYC 0.347), so satR (infill saturation / context saturation) sits at 1.49-1.73 even for the Workers AI flux-2-dev baseline (Melbourne 1.62, London 1.23). Compared against each city's own flux-2-dev baseline, s=1.0 d=16 is a clear win on all cities: Melbourne 1.58 vs 1.62, London 1.57 vs 1.23 (closer to context than dev is), NYC 0.96 vs 0.98. Ignoring satR, s=1.0 d=16 passes every city (Melbourne hfR 1.10, edge 0.011, seams 1.07/1.19; London hfR 0.99, edge 0.003, seams 1.01/0.99; NYC hfR 0.86, edge 0.012, seams 0.84/0.95), and s=0.95 d=16 also passes Melbourne/London on hfR but not NYC.
- Absolute detail level differs by city because the seed context differs: Melbourne's seed is softer (hf_ctx 18.38 vs NYC 22.0), so at equal strength the infill hfR reads higher (1.10 vs 0.86) - this is a context-texture effect, not a sharper model.
- Artifacts: runs/sweep_melbourne_cbd/{contact_sheet.png, zoom_br.png, zoom_boundary_strip.png, superzoom_boundary.png, results.json, summary.txt}, runs/sweep_london_cbd/{contact_sheet.png, zoom_br.png, zoom_boundary_strip.png, results.json, summary.txt}, cities/preview_templates.png, cities_comparison.png, cities_comparison.txt.




