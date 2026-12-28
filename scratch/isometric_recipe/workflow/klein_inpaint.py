#!/usr/bin/env python3
"""
Latent-space masked quadrant infill harness for FLUX.2-klein-base-4B.

Uses diffusers.Flux2KleinInpaintPipeline, which implements inpainting inside the flow-matching
denoising loop by projecting the unmasked context latents to the current noise level sigma_t and
overwriting the unmasked region at every step:

    z_t <- M * z_t_pred + (1 - M) * ((1 - sigma_t) * z_0_ctx + sigma_t * eps)

Same 1024x1024 omni template / canonical prompt as the Cloudflare Workers AI pipeline, so outputs
are directly comparable with the Workers AI flux-2-dev baseline (bootstrap/out_k9.png: flux-2-dev,
steps 14, seed 42, canonical omni prompt).

Examples
--------
GPU sweep (inside Modal, or any CUDA box with torch + diffusers main):
    python klein_inpaint.py --out runs/sweep_klein4b_base

Local metrics / contact-sheet rebuild only (no torch needed):
    python klein_inpaint.py --sheet-only --out runs/sweep_klein4b_base
"""
import argparse
import json
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
RECIPE = HERE.parent

OMNI_PROMPT = (
    "Fill in the outlined section with the missing pixels corresponding to the <isometric nyc pixel art> "
    "style, removing the border and exactly following the shape/style/structure of the surrounding image "
    "(if present)."
)

DEFAULT_TEMPLATE = RECIPE / "bootstrap" / "tpl_k9_2_0.png"
DEFAULT_DEV_BASELINE = RECIPE / "bootstrap" / "out_k9.png"
DEFAULT_MODEL = "black-forest-labs/FLUX.2-klein-base-4B"
DEFAULT_BOX = (512, 512, 1024, 1024)  # bottom-right quadrant = target


# ---------------------------------------------------------------------------------------------
# Template / mask helpers
# ---------------------------------------------------------------------------------------------
def parse_list(value, cast):
    return [cast(x) for x in str(value).replace(" ", "").split(",") if x != ""]


def parse_box(value):
    parts = [int(float(x)) for x in str(value).split(",")]
    if len(parts) != 4:
        raise ValueError(f"box must be x0,y0,x1,y1, got {value!r}")
    return tuple(parts)


def build_mask(size, box, dilate):
    """Binary 'L' mask: 255 = repaint target quadrant (grown into context by `dilate` px), 0 = lock."""
    w, h = size
    x0, y0, x1, y1 = box
    x0 = max(0, x0 - int(dilate))
    y0 = max(0, y0 - int(dilate))
    x1 = min(w, int(x1))
    y1 = min(h, int(y1))
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rectangle([x0, y0, x1 - 1, y1 - 1], fill=255)
    return mask


def splice_composite(raw, template, mask):
    """Paste pipeline output over the template only where the mask is white (BR quadrant when dilate=0)."""
    raw_a = np.asarray(raw.convert("RGB"), dtype=np.uint8)
    tpl_a = np.asarray(template.convert("RGB"), dtype=np.uint8)
    m = np.asarray(mask.convert("L"), dtype=np.uint8) > 127
    comp = np.where(m[..., None], raw_a, tpl_a)
    return Image.fromarray(comp, "RGB")


# ---------------------------------------------------------------------------------------------
# Metrics (same definitions as workflow/comp_metrics3.py + workflow/eval_outputs.py)
# ---------------------------------------------------------------------------------------------
def _sat(arr):
    a = arr.reshape(-1, 3).astype(np.float32)
    mx = a.max(axis=1)
    mn = a.min(axis=1)
    return float(np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0).mean())


def _red_mask(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    return (r > 90) & (r > g * 1.6) & (r > b * 1.6) & (g < 110)


def compute_metrics(raw, template, mask, box=DEFAULT_BOX, dilate=0):
    """Metrics on the raw 1024 output (drift, red border) and on the spliced composite (sharpness/sat/seams)."""
    raw_a = np.asarray(raw.convert("RGB"), dtype=np.float32)
    tpl_a = np.asarray(template.convert("RGB"), dtype=np.float32)
    m = np.asarray(mask.convert("L"), dtype=np.uint8) > 127
    comp_a = np.where(m[..., None], raw_a, tpl_a).astype(np.uint8)
    comp = Image.fromarray(comp_a, "RGB")

    # context drift on locked pixels: should be VAE round-trip only (tiny), vs 17-45 for CF endpoints
    locked = ~m
    ctx_mae = float(np.abs(raw_a - tpl_a)[locked].mean()) if locked.any() else 0.0

    # red border residue (raw output, target quadrant edges)
    x0, y0, x1, y1 = box
    red = _red_mask(raw_a[y0:y1, x0:x1])
    edge_red = float(
        np.concatenate([red[:3].ravel(), red[-3:].ravel(), red[:, :3].ravel(), red[:, -3:].ravel()]).mean()
    )

    # sharpness / saturation on spliced composite
    comp_l = comp.convert("L")
    lum = np.asarray(comp_l, dtype=np.float32)
    lum_blur = np.asarray(comp_l.filter(ImageFilter.GaussianBlur(2)), dtype=np.float32)
    hf = np.abs(lum - lum_blur)
    bh, bw = y1 - y0, x1 - x0

    def qhf(yy, xx):
        return float(hf[yy:yy + bh, xx:xx + bw].mean())

    hf_br = qhf(y0, x0)
    hf_ctx = float(np.mean([qhf(y0, 0), qhf(0, 0), qhf(0, x0)]))
    hf_ratio = hf_br / hf_ctx if hf_ctx else 0.0

    sat_br = _sat(comp_a[y0:y1, x0:x1])
    sat_ctx = _sat(comp_a[locked])
    sat_ratio = sat_br / sat_ctx if sat_ctx else 0.0

    # boundary seams at the locked/generated boundary (x=512, y=512 when dilate=0)
    bx = x0 - int(dilate)
    by = y0 - int(dilate)
    ys = slice(by + 4, y1 - 4)
    xs = slice(bx + 4, x1 - 4)
    seam_v = float(
        np.abs(lum[ys, bx] - lum[ys, bx - 1]).mean()
        / max(np.abs(lum[ys, bx + 56] - lum[ys, bx + 55]).mean(), 1e-6)
    )
    seam_h = float(
        np.abs(lum[by, xs] - lum[by - 1, xs]).mean()
        / max(np.abs(lum[by + 56, xs] - lum[by + 55, xs]).mean(), 1e-6)
    )
    return {
        "ctxMAE": round(ctx_mae, 2),
        "edge_red": round(edge_red, 3),
        "hf_br": round(hf_br, 2),
        "hf_ctx": round(hf_ctx, 2),
        "hfRatio": round(hf_ratio, 2),
        "sat_br": round(sat_br, 3),
        "sat_ctx": round(sat_ctx, 3),
        "satRatio": round(sat_ratio, 2),
        "seamV": round(seam_v, 2),
        "seamH": round(seam_h, 2),
    }


# ---------------------------------------------------------------------------------------------
# GPU sweep (torch/diffusers imported lazily)
# ---------------------------------------------------------------------------------------------
def run_sweep(args, out_dir):
    import torch
    import diffusers
    import transformers
    from diffusers import Flux2KleinInpaintPipeline

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU required for Flux2KleinInpaintPipeline (use modal_klein_inpaint.py off-box)")
    device = "cuda"
    gpu_name = torch.cuda.get_device_name(0)
    print(f"[klein] torch {torch.__version__} cuda {torch.version.cuda} gpu {gpu_name}", flush=True)
    print(f"[klein] diffusers {getattr(diffusers, '__version__', '?')} transformers {transformers.__version__}", flush=True)

    tpl = Image.open(args.template).convert("RGB")
    if tpl.size != (1024, 1024):
        raise ValueError(f"template must be 1024x1024, got {tpl.size} ({args.template})")
    box = parse_box(args.box)

    out_dir.mkdir(parents=True, exist_ok=True)
    tpl.save(out_dir / "template.png")

    # Workers AI flux-2-dev baseline on the same template (precomputed bootstrap/out_k9.png)
    dev_img = Image.open(args.dev_baseline).convert("RGB")
    if dev_img.size != tpl.size:
        dev_img = dev_img.resize(tpl.size, Image.LANCZOS)
    dev_img.save(out_dir / "cf_dev_raw.png")
    zero_mask = build_mask(tpl.size, box, 0)
    splice_composite(dev_img, tpl, zero_mask).save(out_dir / "cf_dev_composite.png")
    baseline_metrics = compute_metrics(dev_img, tpl, zero_mask, box, 0)

    masks = {}
    mask_dir = out_dir / "masks"
    mask_dir.mkdir(exist_ok=True)
    for d in args.dilates:
        masks[d] = build_mask(tpl.size, box, d)
        masks[d].save(mask_dir / f"mask_d{d}.png")

    t_load = time.time()
    print(f"[klein] loading {args.model} (bfloat16) ...", flush=True)
    try:
        pipe = Flux2KleinInpaintPipeline.from_pretrained(args.model, dtype=torch.bfloat16)
    except TypeError:  # older diffusers only knows torch_dtype
        pipe = Flux2KleinInpaintPipeline.from_pretrained(args.model, torch_dtype=torch.bfloat16)
    if args.lora:
        kw = {}
        if args.lora_weight_name:
            kw["weight_name"] = args.lora_weight_name
        print(f"[klein] loading LoRA {args.lora} {kw} adapter={args.adapter_name}", flush=True)
        try:
            pipe.load_lora_weights(args.lora, adapter_name=args.adapter_name, **kw)
            pipe.set_adapters([args.adapter_name], adapter_weights=[float(args.lora_scale)])
        except TypeError:
            pipe.load_lora_weights(args.lora, **kw)
    pipe.to(device)
    pipe.set_progress_bar_config(disable=True)
    load_s = time.time() - t_load
    print(f"[klein] pipeline ready in {load_s:.1f}s", flush=True)

    runs = []
    t_all = time.time()
    for strength in args.strengths:
        for dilate in args.dilates:
            mask = masks[dilate]
            gen = torch.Generator(device=device).manual_seed(int(args.seed))
            t0 = time.time()
            with torch.inference_mode():
                out = pipe(
                    prompt=OMNI_PROMPT,
                    image=tpl,
                    mask_image=mask,
                    height=1024,
                    width=1024,
                    num_inference_steps=int(args.steps),
                    guidance_scale=float(args.guidance),
                    strength=float(strength),
                    generator=gen,
                ).images[0]
            secs = time.time() - t0
            raw = out.convert("RGB")
            comp = splice_composite(raw, tpl, mask)
            raw_name = f"raw_s{strength:.2f}_d{dilate}.png"
            comp_name = f"comp_s{strength:.2f}_d{dilate}.png"
            raw.save(out_dir / raw_name)
            comp.save(out_dir / comp_name)
            met = compute_metrics(raw, tpl, mask, box, dilate)
            runs.append(
                {
                    "strength": float(strength),
                    "dilate": int(dilate),
                    "raw": raw_name,
                    "composite": comp_name,
                    "seconds": round(secs, 1),
                    "metrics": met,
                }
            )
            print(
                f"[klein] s={strength:.2f} d={dilate} | "
                + " ".join(f"{k}={v}" for k, v in met.items())
                + f" | {secs:.1f}s",
                flush=True,
            )

    results = {
        "config": {
            "harness": "workflow/klein_inpaint.py",
            "model": args.model,
            "prompt": OMNI_PROMPT,
            "template": str(args.template),
            "dev_baseline": str(args.dev_baseline),
            "box": list(box),
            "strengths": [float(s) for s in args.strengths],
            "dilates": [int(d) for d in args.dilates],
            "num_inference_steps": int(args.steps),
            "guidance_scale": float(args.guidance),
            "seed": int(args.seed),
            "lora": args.lora or None,
            "lora_weight_name": args.lora_weight_name or None,
            "lora_scale": float(args.lora_scale),
            "gpu": gpu_name,
            "torch": torch.__version__,
            "torch_cuda": torch.version.cuda,
            "diffusers": getattr(diffusers, "__version__", "unknown"),
            "transformers": transformers.__version__,
            "load_seconds": round(load_s, 1),
            "total_seconds": round(time.time() - t_all, 1),
        },
        "dev_baseline": {
            "source": "Cloudflare Workers AI @cf/black-forest-labs/flux-2-dev (steps 14, seed 42, canonical omni prompt, 1024x1024, 1 template input)",
            "raw": "cf_dev_raw.png",
            "composite": "cf_dev_composite.png",
            "metrics": baseline_metrics,
        },
        "runs": runs,
    }
    (out_dir / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    return results


# ---------------------------------------------------------------------------------------------
# Contact sheet + summary (PIL/numpy only)
# ---------------------------------------------------------------------------------------------
def _font(size=11):
    for name in (
        "arial.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "DejaVuSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    try:
        return ImageFont.load_default(size=size)
    except Exception:
        return ImageFont.load_default()


def _fmt_metrics(m):
    return (
        f"ctxMAE {m['ctxMAE']} edgeRed {m['edge_red']} hfR {m['hfRatio']} "
        f"satR {m['satRatio']} seam {m['seamV']}/{m['seamH']}"
    )


def summary_lines(results):
    lines = []
    lines.append(
        "legend: ctxMAE = mean|raw-template| on locked context (VAE round-trip only; flux-2-dev baseline ~17.6); "
        "edge_red = red border fraction on target-quadrant 3px edge strips (0 = removed); "
        "hfRatio = target high-freq / context high-freq on spliced composite; satRatio = target sat / context sat; "
        "seamV/seamH = gradient at the locked/generated boundary (x = y = 512 - dilate; 512 when dilate=0) / interior gradient; "
        "at dilate>0 the seam is measured at the new boundary (the dilated strip is model-generated)"
    )
    hdr = f"{'run':34s} {'ctxMAE':>7s} {'edgeRed':>7s} {'hfR':>5s} {'satR':>5s} {'seamV':>6s} {'seamH':>6s} {'secs':>6s}"
    lines.append(hdr)
    b = results["dev_baseline"]["metrics"]
    lines.append(
        f"{'BASELINE flux-2-dev (Workers AI)':34s} {b['ctxMAE']:7.2f} {b['edge_red']:7.3f} {b['hfRatio']:5.2f} "
        f"{b['satRatio']:5.2f} {b['seamV']:6.2f} {b['seamH']:6.2f} {'-':>6s}"
    )
    for r in results["runs"]:
        m = r["metrics"]
        name = f"klein-base-4B s={r['strength']:.2f} d={r['dilate']}"
        lines.append(
            f"{name:34s} {m['ctxMAE']:7.2f} {m['edge_red']:7.3f} {m['hfRatio']:5.2f} "
            f"{m['satRatio']:5.2f} {m['seamV']:6.2f} {m['seamH']:6.2f} {r['seconds']:6.1f}"
        )
    return lines


def build_sheet(out_dir):
    out_dir = Path(out_dir)
    results = json.loads((out_dir / "results.json").read_text(encoding="utf-8"))
    box = tuple(results["config"]["box"])
    x0 = box[0]
    b = results["dev_baseline"]

    rows = [
        (
            "IN  template.png  (tpl_k9_2_0: 3 klein-9b pixel-art quadrants + BR raw whitebox crop with 2px red border = mask target)",
            out_dir / "template.png",
            out_dir / "template.png",
        ),
        (
            f"BASELINE Workers AI flux-2-dev steps 14 seed 42 | {b['raw']} -> {b['composite']} | {_fmt_metrics(b['metrics'])}",
            out_dir / b["raw"],
            out_dir / b["composite"],
        ),
    ]
    for r in results["runs"]:
        rows.append(
            (
                f"klein-base-4B s={r['strength']:.2f} d={r['dilate']} boundary{x0 - r['dilate']} | {r['raw']} -> {r['composite']} | "
                f"{_fmt_metrics(r['metrics'])} | {r['seconds']:.1f}s",
                out_dir / r["raw"],
                out_dir / r["composite"],
            )
        )

    cell = 336
    lbl = 34
    width = cell * 3
    sheet = Image.new("RGB", (width, (cell + lbl) * len(rows)), (16, 16, 16))
    draw = ImageDraw.Draw(sheet)
    f = _font(11)
    tags = ("RAW 1024x1024", "SPLICED COMPOSITE", "TARGET QUADRANT 2x")
    for i, (label, raw_path, comp_path) in enumerate(rows):
        y = i * (cell + lbl)
        draw.text((6, y + 10), label[:168], fill=(235, 235, 235), font=f)
        raw_im = Image.open(raw_path).convert("RGB")
        comp_im = Image.open(comp_path).convert("RGB")
        sheet.paste(raw_im.resize((cell, cell), Image.LANCZOS), (0, y + lbl))
        sheet.paste(comp_im.resize((cell, cell), Image.LANCZOS), (cell, y + lbl))
        crop = comp_im.crop(box)
        sheet.paste(crop.resize((cell, cell), Image.LANCZOS), (cell * 2, y + lbl))
        for j, tag in enumerate(tags):
            tx = j * cell + 5
            ty = y + lbl + 4
            draw.rectangle([tx - 2, ty - 1, tx + 6 * len(tag) + 4, ty + 12], fill=(0, 0, 0))
            draw.text((tx, ty), tag, fill=(255, 255, 255), font=f)
    sheet_path = out_dir / "contact_sheet.png"
    sheet.save(sheet_path)
    lines = summary_lines(results)
    (out_dir / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return sheet_path, lines


# ---------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--template", default=str(DEFAULT_TEMPLATE))
    ap.add_argument("--dev-baseline", default=str(DEFAULT_DEV_BASELINE), help="Workers AI flux-2-dev raw 1024 output on the same template")
    ap.add_argument("--out", required=True, help="output directory (results.json, raw/composite PNGs, masks, contact_sheet.png)")
    ap.add_argument("--strengths", default="0.85,0.90,0.95,1.0")
    ap.add_argument("--dilates", default="0,4,8", help="mask dilation in pixels into the context quadrant (default sweep 0,4,8)")
    ap.add_argument("--box", default=",".join(str(x) for x in DEFAULT_BOX), help="target quadrant x0,y0,x1,y1")
    ap.add_argument("--steps", type=int, default=20)
    ap.add_argument("--guidance", type=float, default=4.0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--lora", default="", help="optional LoRA path/repo for pipe.load_lora_weights")
    ap.add_argument("--lora-weight-name", default="")
    ap.add_argument("--lora-scale", type=float, default=1.0)
    ap.add_argument("--adapter-name", default="omni")
    ap.add_argument("--sheet-only", action="store_true", help="rebuild contact_sheet.png + summary.txt from existing results.json (no torch)")
    args = ap.parse_args()
    args.strengths = parse_list(args.strengths, float)
    args.dilates = parse_list(args.dilates, int)
    out_dir = Path(args.out)

    if not args.sheet_only:
        run_sweep(args, out_dir)
    sheet_path, lines = build_sheet(out_dir)
    print("\n".join(lines))
    print(f"[klein] sheet: {sheet_path}")


if __name__ == "__main__":
    main()
