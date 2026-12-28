#!/usr/bin/env python3
"""
Modal batch runner for production FLUX.2-klein-base-4B latent-mask tile infill (s=1.0 d=16).

Inputs live on the Modal volume klein-inpaint-out under <batch>/:
  templates/<id>.png         1024x1024 omni templates (pilot / arbitrary)
  tiles/z15/<x>_<y>.webp     raw 512px whitebox tiles; per-item windows assembled on the GPU box
Outputs under <batch>/out/: <id>.png (512x512 generated tile), comp_<id>.jpg / raw_<id>.jpg (QA),
results_<chunk>.json, plus <batch>/chunk_<k>.json summaries.

Pilot:
  modal volume put klein-inpaint-out workflow/_pilot/tpl_raw_2_0.png /pilot/templates/raw_2_0.png
  modal run workflow/modal_klein_batch.py --batch pilot --mode templates --dilate 16
"""
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
RECIPE = HERE.parent
REMOTE_WORK = "/work"
DIFFUSERS_COMMIT = "0fe91f0368fa636e43701120873fd4270a2e0915"
DEFAULT_MODEL = "black-forest-labs/FLUX.2-klein-base-4B"
DEFAULT_GPU = os.environ.get("KLEIN_GPU", "L40S")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch", "transformers", "accelerate", "safetensors", "peft",
        "pillow", "numpy", "hf_transfer", "sentencepiece", "protobuf",
    )
    .pip_install(f"git+https://github.com/huggingface/diffusers.git@{DIFFUSERS_COMMIT}")
    .env({
        "HF_HOME": "/cache/huggingface",
        "HF_HUB_ENABLE_HF_TRANSFER": "1",
        "TOKENIZERS_PARALLELISM": "false",
    })
    .add_local_dir(
        str(HERE), f"{REMOTE_WORK}/workflow", copy=True,
        ignore=["runs", "runs/**", "**/*.png", "**/*.jpg", "**/*.webp", "__pycache__", "**/*.pyc", "_pilot", "_batch"],
    )
    .add_local_file(str(HERE.parents[2] / "isometric_ref.jpg" if len(HERE.parents) > 2 else HERE / "isometric_ref.jpg"), f"{REMOTE_WORK}/isometric_ref.jpg", copy=True)
    .add_local_file(str(HERE / "_prod" / "proxy_9650_12312.webp"), f"{REMOTE_WORK}/workflow/_prod/proxy_9650_12312.webp", copy=True)
)

app = modal.App("klein4b-batch")
hf_cache = modal.Volume.from_name("hf-hub-cache", create_if_missing=True)
out_vol = modal.Volume.from_name("klein-inpaint-out", create_if_missing=True)
lora_vol = modal.Volume.from_name("isometric-lora-vol", create_if_missing=True)


def _assemble_template(tile_dir, x, y, red_border_w=2):
    """Build the 1024x1024 omni template for target tile (x,y) from raw 512px tiles: 2x2 window
    (x-1,y-1)..(x,y) with target at BR; BR quadrant outlined with a 2px pure red border."""
    from PIL import Image, ImageDraw
    win = Image.new("RGB", (1024, 1024), (0, 0, 0))
    for dy in (0, 1):
        for dx in (0, 1):
            p = tile_dir / f"{x - 1 + dx}_{y - 1 + dy}.webp"
            t = Image.open(p).convert("RGB")
            if t.size != (512, 512):
                t = t.resize((512, 512), Image.LANCZOS)
            win.paste(t, (dx * 512, dy * 512))
    d = ImageDraw.Draw(win)
    w = red_border_w
    # outline of the BR quadrant [512,512,1024,1024]: top, left, right, bottom edges all inside the image
    for i in range(w):
        d.rectangle([512 + i, 512 + i, 1023 - i, 1023 - i], outline=(255, 0, 0))
    return win


@app.function(
    image=image,
    gpu=DEFAULT_GPU,
    volumes={"/cache": hf_cache, "/out": out_vol, "/data": lora_vol.with_mount_options(read_only=True)},
    timeout=3600,
    scaledown_window=30,
    memory=32768,
)
def run_items(batch: str, items: list, chunk: str = "0", dilate: int = 16, strength: float = 1.0,
              steps: int = 20, guidance: float = 4.0, seed: int = 42, model: str = DEFAULT_MODEL,
              source: str = "templates", tile_dir: str = "", qa_ids: list = []):
    import numpy as np
    import torch
    import diffusers
    import transformers
    from PIL import Image
    from diffusers import Flux2KleinInpaintPipeline

    sys.path.insert(0, f"{REMOTE_WORK}/workflow")
    from klein_inpaint import OMNI_PROMPT, DEFAULT_BOX, build_mask, splice_composite, compute_metrics

    device = "cuda"
    out_dir = Path("/out") / batch / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    box = DEFAULT_BOX
    mask = build_mask((1024, 1024), box, dilate)
    tdir = Path(tile_dir) if tile_dir else (Path("/out") / batch / "tiles" / "z15")

    t_load = time.time()
    try:
        pipe = Flux2KleinInpaintPipeline.from_pretrained(model, dtype=torch.bfloat16)
    except TypeError:
        pipe = Flux2KleinInpaintPipeline.from_pretrained(model, torch_dtype=torch.bfloat16)
    pipe.to(device)
    pipe.set_progress_bar_config(disable=True)
    load_s = time.time() - t_load

    results = []
    for it in items:
        tid = it["id"]
        if source == "tiles":
            tpl = _assemble_template(tdir, int(it["x"]), int(it["y"]))
        else:
            tpl = Image.open(it["tpl"]).convert("RGB")
        if it.get("tpl_out"):
            tpl.save(out_dir / f"tpl_{tid}.jpg", quality=90)
        gen = torch.Generator(device=device).manual_seed(int(seed))
        t0 = time.time()
        with torch.inference_mode():
            out = pipe(
                prompt=OMNI_PROMPT, image=tpl, mask_image=mask, height=1024, width=1024,
                num_inference_steps=int(steps), guidance_scale=float(guidance),
                strength=float(strength), generator=gen,
            ).images[0]
        secs = time.time() - t0
        raw = out.convert("RGB")
        comp = splice_composite(raw, tpl, mask)
        tile = raw.crop(box)
        tile.save(out_dir / f"{tid}.png")
        met = compute_metrics(raw, tpl, mask, box, dilate)
        if tid in qa_ids or it.get("qa"):
            comp.save(out_dir / f"comp_{tid}.jpg", quality=88)
            raw.save(out_dir / f"raw_{tid}.jpg", quality=88)
            tpl.save(out_dir / f"tpl_{tid}.jpg", quality=90)
        rec = {"id": tid, "x": it.get("x"), "y": it.get("y"), "seconds": round(secs, 1), "tile": f"{tid}.png", "metrics": met}
        results.append(rec)
        print(f"[batch] {tid} " + " ".join(f"{k}={v}" for k, v in met.items()) + f" | {secs:.1f}s", flush=True)

    payload = {
        "batch": batch, "chunk": chunk, "source": source, "load_seconds": round(load_s, 1),
        "config": {"model": model, "strength": strength, "dilate": dilate, "steps": steps, "guidance": guidance,
                   "seed": seed, "gpu": torch.cuda.get_device_name(0), "torch": torch.__version__,
                   "diffusers": getattr(diffusers, "__version__", "?"), "transformers": transformers.__version__},
        "items": results,
    }
    (Path("/out") / batch / f"results_{chunk}.json").write_text(json.dumps(payload, indent=1), encoding="utf-8")
    out_vol.commit()
    return {"chunk": chunk, "load_seconds": round(load_s, 1), "n": len(results), "secs": [r["seconds"] for r in results]}




THEME_PROMPT = (
    "Transform image 0 (orthographic isometric city map of newyork, tile {tag}) into the exact crisp isometric.nyc / "
    "classic SimCity 2000-3000 daylight architectural pixel-art illustration style of image 1. "
    "Keep every road, intersection, river, coastline, railway, park, and city block in the exact same position and "
    "orientation as image 0 so adjacent tiles stitch seamlessly. "
    "Render razor-sharp, distinct 3D isometric buildings with clean 1px dark architectural outlines, crisp window grids, "
    "varied concrete, limestone, brick, and glass-curtain-wall facades, detailed rooftop HVAC units and water towers, "
    "clean sunlit asphalt avenues with lane markings, lush bright green pixel-art park trees, and crisp blue-teal rivers "
    "and harbors. Full-bleed edge-to-edge isometric map tile, no borders, no frames, no text, no sky horizon. "
    "Redraw every tall tower in image 0 as a detailed isometric skyscraper with stepped setbacks, rooftop spires and crisp "
    "window grids. CRITICAL: Preserve all open ocean, sea, and wide bay water areas strictly as calm empty stylized water "
    "matching the palette \u2014 keep any real bridges intact and NEVER draw buildings, skyscrapers, or city blocks on open water."
)


def _assemble_raw_window(tile_dir, x, y):
    from PIL import Image
    win = Image.new("RGB", (1024, 1024), (0, 0, 0))
    for dy in (0, 1):
        for dx in (0, 1):
            p = tile_dir / f"{x - 1 + dx}_{y - 1 + dy}.webp"
            t = Image.open(p).convert("RGB")
            if t.size != (512, 512):
                t = t.resize((512, 512), Image.LANCZOS)
            win.paste(t, (dx * 512, dy * 512))
    return win


@app.function(
    image=image,
    gpu=DEFAULT_GPU,
    volumes={"/cache": hf_cache, "/out": out_vol},
    timeout=3600,
    scaledown_window=30,
    memory=32768,
)
def run_theme(batch: str, items: list, chunk: str = "0", steps: int = 20, guidance: float = 4.0, seed: int = 42,
              model: str = DEFAULT_MODEL, tile_dir: str = ""):
    import torch
    from PIL import Image
    from diffusers import Flux2KleinPipeline

    device = "cuda"
    out_dir = Path("/out") / batch / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    tdir = Path(tile_dir) if tile_dir else (Path("/out") / batch / "tiles" / "z15")
    style_ref = Image.open(f"{REMOTE_WORK}/isometric_ref.jpg").convert("RGB")

    t_load = time.time()
    try:
        pipe = Flux2KleinPipeline.from_pretrained(model, dtype=torch.bfloat16)
    except TypeError:
        pipe = Flux2KleinPipeline.from_pretrained(model, torch_dtype=torch.bfloat16)
    pipe.to(device)
    pipe.set_progress_bar_config(disable=True)
    load_s = time.time() - t_load

    results = []
    for it in items:
        tid = it["id"]
        x, y = int(it["x"]), int(it["y"])
        raw = _assemble_raw_window(tdir, x, y)
        prompt = THEME_PROMPT.format(tag=f"z15-{it.get('tagx', x)}-{it.get('tagy', y)}")
        gen = torch.Generator(device=device).manual_seed(int(seed))
        t0 = time.time()
        with torch.inference_mode():
            out = pipe(prompt=prompt, image=[raw, style_ref], height=1024, width=1024,
                       num_inference_steps=int(steps), guidance_scale=float(guidance), generator=gen).images[0]
        secs = time.time() - t0
        seed_img = out.convert("RGB")
        seed_img.save(out_dir / f"seed_{tid}.png")
        results.append({"id": tid, "x": x, "y": y, "seconds": round(secs, 1), "seed": f"seed_{tid}.png"})
        print(f"[theme] {tid} {secs:.1f}s", flush=True)

    payload = {"batch": batch, "chunk": chunk, "load_seconds": round(load_s, 1),
               "config": {"model": model, "steps": steps, "guidance": guidance, "seed": seed, "gpu": torch.cuda.get_device_name(0)},
               "items": results}
    (Path("/out") / batch / f"theme_results_{chunk}.json").write_text(json.dumps(payload, indent=1), encoding="utf-8")
    out_vol.commit()
    return {"chunk": chunk, "load_seconds": round(load_s, 1), "n": len(results), "secs": [r["seconds"] for r in results]}


QUADRANTS = [("TL", 0, 0), ("TR", 1, 0), ("BL", 0, 1), ("BR", 1, 1)]


def _border_quadrant(raw_img, box, red_border_w=2):
    from PIL import ImageDraw
    q = raw_img.crop(box).convert("RGB").copy()
    x0, y0, x1, y1 = box
    w = x1 - x0
    d = ImageDraw.Draw(q)
    for i in range(red_border_w):
        d.rectangle([i, i, w - 1 - i, w - 1 - i], outline=(255, 0, 0))
    return q


@app.function(
    image=image,
    gpu=DEFAULT_GPU,
    volumes={"/cache": hf_cache, "/out": out_vol},
    timeout=3600,
    scaledown_window=2,
    memory=32768,
)
def run_windows(batch: str, items: list, chunk: str = "0", dilate: int = 16, strength: float = 1.0,
                steps: int = 20, guidance: float = 4.0, seed: int = 42, model: str = DEFAULT_MODEL,
                tile_dir: str = "", zip_tiles: bool = False, use_ref: bool = False, qa: bool = False,
                ref_mode: str = "full"):
    """Per 2x2 window (x,y = top-left tile): 1 klein-base-4B theme seed + 4 quadrant inpaints (s=1.0 d=16).
    use_ref=True passes the full stylized seed as image_reference for crisp pixel-art results."""
    import io
    import time as _t
    import zipfile
    import torch
    import diffusers
    import transformers
    from PIL import Image
    from diffusers import Flux2KleinPipeline, Flux2KleinInpaintPipeline

    sys.path.insert(0, f"{REMOTE_WORK}/workflow")
    from klein_inpaint import OMNI_PROMPT, build_mask, splice_composite

    t_fn = time.time()
    device = "cuda"
    batch_root = Path("/out") / batch
    out_dir = batch_root / "out"
    tiles_dir = batch_root / "tiles_out" / "z15"
    seeds_dir = batch_root / "seeds"
    zips_dir = batch_root / "zips"
    for d in (out_dir, tiles_dir, seeds_dir, zips_dir):
        d.mkdir(parents=True, exist_ok=True)

    if tile_dir:
        tdir = Path(tile_dir)
    else:
        zp = batch_root / "raw_tiles.zip"
        tdir = Path("/tmp/raw_tiles")
        tdir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zp) as zf:
            zf.extractall(tdir)
        if not any(tdir.glob("*.webp")):
            sub = list(tdir.rglob("*.webp"))
            if sub:
                tdir = sub[0].parent
    style_ref = Image.open(f"{REMOTE_WORK}/isometric_ref.jpg").convert("RGB")

    t_load = time.time()
    try:
        seed_pipe = Flux2KleinPipeline.from_pretrained(model, dtype=torch.bfloat16)
    except TypeError:
        seed_pipe = Flux2KleinPipeline.from_pretrained(model, torch_dtype=torch.bfloat16)
    seed_pipe.to(device)
    seed_pipe.set_progress_bar_config(disable=True)
    inp_pipe = Flux2KleinInpaintPipeline(
        scheduler=seed_pipe.scheduler, vae=seed_pipe.vae, text_encoder=seed_pipe.text_encoder,
        tokenizer=seed_pipe.tokenizer, transformer=seed_pipe.transformer,
        is_distilled=bool(getattr(seed_pipe.config, "is_distilled", False)),
    )
    inp_pipe.to(device)
    inp_pipe.set_progress_bar_config(disable=True)
    load_s = time.time() - t_load
    print(f"[win] pipelines ready in {load_s:.1f}s ({torch.cuda.get_device_name(0)})", flush=True)

    results = []
    for it in items:
        wid = it["id"]
        x0, y0 = int(it["x"]), int(it["y"])
        raw = _assemble_raw_window(tdir, x0 + 1, y0 + 1)
        prompt = THEME_PROMPT.format(tag=f"z15-{x0 + 1}-{y0 + 1}")
        gen = torch.Generator(device=device).manual_seed(int(seed))
        t0 = time.time()
        with torch.inference_mode():
            seed_img = seed_pipe(prompt=prompt, image=[raw, style_ref], height=1024, width=1024,
                                 num_inference_steps=int(steps), guidance_scale=float(guidance),
                                 generator=gen).images[0].convert("RGB")
        seed_s = time.time() - t0
        seed_img.save(seeds_dir / f"seed_{wid}.jpg", quality=88)
        rec = {"id": wid, "x": x0, "y": y0, "seed_seconds": round(seed_s, 1), "tiles": []}
        print(f"[win] {wid} seed {seed_s:.1f}s", flush=True)

        for qname, dx, dy in QUADRANTS:
            tx, ty = x0 + dx, y0 + dy
            box = (dx * 512, dy * 512, dx * 512 + 512, dy * 512 + 512)
            tpl = seed_img.copy()
            if ref_mode != "seed_only":
                tpl.paste(_border_quadrant(raw, box), (box[0], box[1]))
            mask = build_mask((1024, 1024), box, dilate)
            gen = torch.Generator(device=device).manual_seed(int(seed))
            kw = dict(prompt=OMNI_PROMPT, image=tpl, mask_image=mask, height=1024, width=1024,
                      num_inference_steps=int(steps), guidance_scale=float(guidance),
                      strength=float(strength), generator=gen)
            if use_ref:
                kw["image_reference"] = seed_img if ref_mode == "full" else seed_img.crop(box)
            t1 = time.time()
            with torch.inference_mode():
                out = inp_pipe(**kw).images[0]
            secs = time.time() - t1
            raw_out = out.convert("RGB")
            tile = raw_out.crop(box)
            tile.save(tiles_dir / f"{tx}_{ty}.png")
            if qa:
                comp = splice_composite(raw_out, tpl, mask)
                comp.save(out_dir / f"comp_{tx}_{ty}.jpg", quality=80)
                tpl.save(out_dir / f"tpl_{tx}_{ty}.jpg", quality=80)
                raw_out.save(out_dir / f"raw_{tx}_{ty}.jpg", quality=80)
            rec["tiles"].append({"x": tx, "y": ty, "quadrant": qname, "seconds": round(secs, 1)})
            print(f"[win] {wid} {qname} {tx}_{ty} {secs:.1f}s", flush=True)

        results.append(rec)

    if zip_tiles:
        zp = zips_dir / f"tiles_{chunk}.zip"
        with zipfile.ZipFile(zp, "w", zipfile.ZIP_STORED) as zf:
            for p in sorted(tiles_dir.glob("*.png")):
                if p.stem in {f"{t['x']}_{t['y']}" for r in results for t in r["tiles"]}:
                    buf = io.BytesIO()
                    Image.open(p).convert("RGB").save(buf, format="WEBP", quality=90)
                    zf.writestr(p.stem + ".webp", buf.getvalue())
        print(f"[win] zipped {zp.name}", flush=True)

    payload = {
        "batch": batch, "chunk": chunk, "load_seconds": round(load_s, 1), "wall_seconds": round(time.time() - t_fn, 1),
        "config": {"model": model, "strength": strength, "dilate": dilate, "steps": steps, "guidance": guidance,
                   "seed": seed, "use_ref": use_ref, "ref_mode": ref_mode, "gpu": torch.cuda.get_device_name(0),
                   "torch": torch.__version__, "diffusers": getattr(diffusers, "__version__", "?"), "transformers": transformers.__version__},
        "items": results,
    }
    (out_dir / f"windows_results_{chunk}.json").write_text(json.dumps(payload, indent=1), encoding="utf-8")
    out_vol.commit()
    return {"chunk": chunk, "load_seconds": round(load_s, 1), "wall_seconds": payload["wall_seconds"],
            "n_windows": len(results), "n_tiles": sum(len(r["tiles"]) for r in results)}


def _pull(batch: str, local_dir: Path, subdir: str = "out") -> int:
    local_dir.mkdir(parents=True, exist_ok=True)
    pref = f"{batch}/{subdir}"
    n = 0
    try:
        entries = out_vol.listdir(pref, recursive=True)
    except Exception as exc:  # noqa: BLE001
        print("[batch] listdir failed:", exc)
        return 0
    for e in entries:
        if getattr(e.type, "name", "") != "FILE":
            continue
        rel = e.path.lstrip("/")
        name = rel[len(pref):].lstrip("/") if rel.startswith(pref) else Path(rel).name
        dest = local_dir / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"".join(out_vol.read_file(rel)))
        n += 1
    return n


@app.local_entrypoint()
def main(batch: str = "pilot", mode: str = "templates", dilate: int = 16, strength: float = 1.0,
         steps: int = 20, guidance: float = 4.0, seed: int = 42, pull_only: bool = False,
         qa_every: int = 0, items_file: str = "", chunk: str = "0", zip_tiles: bool = False,
         tile_dir: str = "", save_seed_png: bool = False, pull_sub: str = "out", workers: int = 1,
         use_ref: bool = False, qa_flag: bool = False, ref_mode: str = "full"):
    local_dir = HERE / "runs" / batch
    if not pull_only:
        if mode == "templates":
            entries = out_vol.listdir(f"{batch}/templates", recursive=True)
            items = []
            for e in entries:
                if getattr(e.type, "name", "") != "FILE" or not e.path.endswith(".png"):
                    continue
                items.append({"id": Path(e.path).stem, "tpl": "/out/" + e.path.lstrip("/"), "qa": True})
            print(f"[batch] {len(items)} templates ->", run_items.remote(batch=batch, items=items, chunk=chunk, dilate=dilate,
                  strength=strength, steps=steps, guidance=guidance, seed=seed, source="templates"))
        elif mode == "tiles":
            items = json.loads(Path(items_file).read_text(encoding="utf-8"))
            if qa_every:
                for i, it in enumerate(items):
                    if i % qa_every == 0:
                        it["qa"] = True
            print(f"[batch] {len(items)} tile items ->", run_items.remote(batch=batch, items=items, chunk=chunk, dilate=dilate,
                  strength=strength, steps=steps, guidance=guidance, seed=seed, source="tiles"))
        elif mode == "theme":
            items = json.loads(Path(items_file).read_text(encoding="utf-8"))
            print(f"[batch] {len(items)} theme items ->", run_theme.remote(batch=batch, items=items, chunk=chunk,
                  steps=steps, guidance=guidance, seed=seed))
        elif mode == "reftest2":
            print("[batch] reftest2 ->", run_reftest2.remote(batch=batch, dilate=dilate, strength=strength,
                  steps=steps, guidance=guidance, seed=seed))
        elif mode == "reftest":
            print("[batch] reftest ->", run_reftest.remote(batch=batch, dilate=dilate, strength=strength,
                  steps=steps, guidance=guidance, seed=seed))
        elif mode == "windows":
            items = json.loads(Path(items_file).read_text(encoding="utf-8"))
            nw = max(1, int(workers))
            chunks = [items[i::nw] for i in range(nw)]
            chunks = [c for c in chunks if c]
            calls = [run_windows.spawn(batch=batch, items=c, chunk=str(i), dilate=dilate, strength=strength,
                     steps=steps, guidance=guidance, seed=seed, tile_dir=tile_dir, zip_tiles=zip_tiles,
                     use_ref=use_ref, qa=qa_flag, ref_mode=ref_mode) for i, c in enumerate(chunks)]
            outs = [c.get() for c in calls]
            tot_tiles = sum(o.get("n_tiles", 0) for o in outs)
            tot_wall = sum(o.get("wall_seconds", 0) for o in outs)
            print(f"[batch] windows done: {len(outs)} chunks, {tot_tiles} tiles, sum_wall={tot_wall:.0f}s")
            for o in outs:
                print("[chunk]", o)
    if pull_only or True:
        if mode == "windows" or pull_only:
            n = _pull(batch, local_dir / "out", "out")
            nz = _pull(batch, local_dir / "zips", "zips") if (zip_tiles or mode == "windows") else 0
            print(f"[batch] pulled out={n} zips={nz} -> {local_dir}")
        elif pull_sub == "out":
            n = _pull(batch, local_dir, "out")
            print(f"[batch] pulled {n} files -> {local_dir}")
        else:
            n = _pull(batch, local_dir / pull_sub, pull_sub)
            print(f"[batch] pulled {n} files -> {local_dir}")
