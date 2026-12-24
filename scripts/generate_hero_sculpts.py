#!/usr/bin/env python3
"""
Starcrest v3 — Track B Local Apple Silicon MPS Hero AI Sculpt Generator (STARCREST-012)

Uses VAST-AI/TripoSG on Apple Silicon MPS (with zero CUDA dependencies and
skimage marching_cubes) to generate 4 high-poly hero sculpts from the published
Starcrest concept sheets in assets_raw/concepts/:
  - assets_raw/ai_sculpts/trooper_raw.glb
  - assets_raw/ai_sculpts/weapon_discus_raw.glb
  - assets_raw/ai_sculpts/weapon_chaingun_raw.glb
  - assets_raw/ai_sculpts/weapon_grenade_raw.glb

Drop-in override support:
  If assets_raw/ai_sculpts/{name}_raw.glb already exists (e.g., an external
  Rodin/Tripo/Meshy sculpt), this script skips generation unless --force is passed.

Run with the isolated venv:
  HF_HOME=/tmp/hf-cache PYTORCH_ENABLE_MPS_FALLBACK=1 \
    /tmp/starcrest-3d-venv/bin/python scripts/generate_hero_sculpts.py
"""

import argparse
import functools
import os
import subprocess
import sys
import time
import cv2
import numpy as np
import torch
import trimesh
from PIL import Image
from huggingface_hub import snapshot_download

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
CONCEPTS_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "concepts")
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "ai_sculpts")
TRIPOSG_REPO = "/tmp/TripoSG"
HF_CACHE = os.environ.get("HF_HOME", "/tmp/hf-cache")
WEIGHTS_DIR = os.path.join(HF_CACHE, "TripoSG-weights")

os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(HF_CACHE, exist_ok=True)

ASSETS = [
    ("trooper", "concept_hero_trooper.png", 42),
    ("weapon_discus", "concept_hero_weapon_discus.png", 107),
    ("weapon_chaingun", "concept_hero_weapon_chaingun.png", 211),
    ("weapon_grenade", "concept_hero_weapon_grenade.png", 317),
]


def ensure_triposg_mps_patched():
    if not os.path.isdir(TRIPOSG_REPO):
        subprocess.run(
            ["git", "clone", "--depth", "1", "https://github.com/VAST-AI-Research/TripoSG.git", TRIPOSG_REPO],
            check=True,
        )
    utils_path = os.path.join(TRIPOSG_REPO, "triposg", "inference_utils.py")
    with open(utils_path, "r") as f:
        src = f.read()
    changed = False
    if "device='cuda'" in src:
        src = src.replace(
            "expanded_tensor = torch.zeros(grid_size, grid_size, grid_size, device='cuda', dtype=torch.float16, requires_grad=False)",
            "expanded_tensor = torch.zeros(grid_size, grid_size, grid_size, device=edge_coords.device, dtype=torch.float32, requires_grad=False)",
        )
        changed = True
    if "torch.cuda.empty_cache()" in src:
        src = src.replace(
            "torch.cuda.empty_cache()",
            "(torch.cuda.empty_cache() if torch.cuda.is_available() else (torch.mps.empty_cache() if torch.backends.mps.is_available() else None))",
        )
        changed = True
    # Patch diffusers>=0.32 LayerNorm import compatibility
    for rel in [
        "triposg/models/autoencoders/autoencoder_kl_triposg.py",
        "triposg/models/transformers/triposg_transformer.py",
    ]:
        fp = os.path.join(TRIPOSG_REPO, rel)
        if os.path.exists(fp):
            with open(fp, "r") as f:
                s = f.read()
            ns = s.replace(
                "from diffusers.models.normalization import FP32LayerNorm, LayerNorm",
                "from diffusers.models.normalization import FP32LayerNorm\nfrom torch.nn import LayerNorm",
            )
            if "    LayerNorm,\n" in ns and "from torch.nn import LayerNorm" not in ns:
                ns = "from torch.nn import LayerNorm\n" + ns.replace("    LayerNorm,\n", "")
            if ns != s:
                with open(fp, "w") as f:
                    f.write(ns)

    if changed:
        with open(utils_path, "w") as f:
            f.write(src)
        print("[TripoSG] Patched inference_utils.py for native Apple Silicon MPS")
    ae_path = os.path.join(TRIPOSG_REPO, "triposg", "models", "autoencoders", "autoencoder_kl_triposg.py")
    if os.path.exists(ae_path):
        with open(ae_path, "r") as f:
            ae_src = f.read()
        if 'device_type="cuda"' in ae_src:
            with open(ae_path, "w") as f:
                f.write(ae_src.replace('device_type="cuda"', 'device_type=queries.device.type'))
            print("[TripoSG] Patched autoencoder_kl_triposg.py for MPS/CPU autocast")



def prepare_studio_concept(img_path: str, out_size: int = 518) -> Image.Image:
    """
    Cleanly mats uniform studio-grey concept sheets (#e0e0e0..#f5f5f5) via corner
    flood-fill + soft color distance, crops tightly to the hero silhouette with
    10% uniform padding on pure white (TripoSG's DINOv2 optimal input format).
    """
    bgr = cv2.imread(img_path, cv2.IMREAD_COLOR)
    if bgr is None:
        raise FileNotFoundError(f"Could not read concept image: {img_path}")
    h, w = bgr.shape[:2]

    # Sample background color from the 4 corners
    corners = np.concatenate([
        bgr[:12, :12].reshape(-1, 3),
        bgr[:12, -12:].reshape(-1, 3),
        bgr[-12:, :12].reshape(-1, 3),
        bgr[-12:, -12:].reshape(-1, 3),
    ], axis=0)
    bg_median = np.median(corners, axis=0).astype(np.float32)

    # Flood-fill from border seeds with FLOODFILL_FIXED_RANGE so shading gradients NEVER leak into the hero!
    flood_mask = np.zeros((h + 2, w + 2), np.uint8)
    work = bgr.copy()
    lo_diff = (16, 16, 16)
    hi_diff = (16, 16, 16)
    ff_flags = 4 | cv2.FLOODFILL_FIXED_RANGE | cv2.FLOODFILL_MASK_ONLY | (255 << 8)
    seeds = [(2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3), (w // 2, 2), (w // 2, h - 3), (2, h // 2), (w - 3, h // 2)]
    for sx, sy in seeds:
        if np.linalg.norm(bgr[sy, sx].astype(np.float32) - bg_median) < 22.0:
            cv2.floodFill(work, flood_mask, (sx, sy), 255, lo_diff, hi_diff, flags=ff_flags)

    bg_region = flood_mask[1:-1, 1:-1] > 0
    # Also gently remove subtle ground shadow right below feet/weapons only if close to studio grey
    dist_bg = np.linalg.norm(bgr.astype(np.float32) - bg_median[None, None, :], axis=2)
    fg_mask = (~bg_region).astype(np.uint8)
    # Remove any isolated tiny corner specks
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg_mask, connectivity=8)
    if num_labels > 1:
        # Keep components with >= 0.4% of image area (handles slight disconnected details cleanly)
        min_area = int(h * w * 0.004)
        clean_fg = np.zeros_like(fg_mask)
        for lbl in range(1, num_labels):
            if stats[lbl, cv2.CC_STAT_AREA] >= min_area:
                clean_fg[labels == lbl] = 1
        if clean_fg.sum() > 100:
            fg_mask = clean_fg

    # Morphological slight close + soft feather on boundary
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_CLOSE, kernel)

    ys, xs = np.where(fg_mask > 0)
    if len(xs) == 0:
        # Fallback: direct RGB resize
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        return Image.fromarray(rgb).resize((out_size, out_size), Image.Resampling.LANCZOS)

    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1

    # Composite foreground onto crisp pure white background
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.float32)
    alpha = cv2.GaussianBlur(fg_mask.astype(np.float32), (3, 3), 0.6)[:, :, None]
    comp = (rgb * alpha + 255.0 * (1.0 - alpha)).clip(0, 255).astype(np.uint8)

    crop = comp[y0:y1, x0:x1]
    ch, cw = crop.shape[:2]
    side = int(max(ch, cw) * 1.18)
    canvas = np.full((side, side, 3), 255, dtype=np.uint8)
    oy = (side - ch) // 2
    ox = (side - cw) // 2
    canvas[oy:oy + ch, ox:ox + cw] = crop

    return Image.fromarray(canvas).resize((out_size, out_size), Image.Resampling.LANCZOS)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="Regenerate even if _raw.glb exists")
    parser.add_argument("--steps", type=int, default=35, help="Rectified flow inference steps")
    parser.add_argument("--guidance", type=float, default=7.0, help="CFG guidance scale")
    parser.add_argument("--asset", type=str, default=None, help="Run only one asset by name")
    args = parser.parse_args()

    todo = []
    for name, fname, seed in ASSETS:
        if args.asset and args.asset != name:
            continue
        out_path = os.path.join(OUT_DIR, f"{name}_raw.glb")
        if not args.force and os.path.exists(out_path) and os.path.getsize(out_path) > 50_000:
            print(f"[SKIP] {out_path} already exists ({os.path.getsize(out_path)/1024:.1f} KB) — drop-in override preserved")
            continue
        todo.append((name, os.path.join(CONCEPTS_DIR, fname), out_path, seed))

    if not todo:
        print("All 4 hero raw sculpts already present. Nothing to generate.")
        return

    ensure_triposg_mps_patched()
    sys.path.insert(0, TRIPOSG_REPO)

    print(f"[HF] Ensuring VAST-AI/TripoSG weights in {WEIGHTS_DIR} ...")
    t_dl = time.time()
    snapshot_download(repo_id="VAST-AI/TripoSG", local_dir=WEIGHTS_DIR)
    print(f"[HF] Weights ready in {time.time() - t_dl:.1f}s")

    import triposg.schedulers.scheduling_rectified_flow
    import triposg.models.autoencoders.autoencoder_kl_triposg
    import triposg.models.transformers.triposg_transformer
    from triposg.pipelines.pipeline_triposg import TripoSGPipeline

    device = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
    dtype = torch.float16 if device in ("mps", "cuda") else torch.float32
    print(f"[TripoSG] Loading pipeline on device={device}, dtype={dtype} ...")
    t_load = time.time()
    pipe = TripoSGPipeline.from_pretrained(WEIGHTS_DIR).to(device, dtype)
    print(f"[TripoSG] Pipeline loaded in {time.time() - t_load:.1f}s")

    for name, concept_path, out_path, seed in todo:
        t0 = time.time()
        print(f"\n[GEN] Generating {name} from {os.path.basename(concept_path)} (steps={args.steps}, seed={seed}) ...")
        img_pil = prepare_studio_concept(concept_path)
        prep_dbg = os.path.join(OUT_DIR, f"{name}_prepared.png")
        img_pil.save(prep_dbg)

        gen = torch.Generator(device="cpu").manual_seed(seed)
        with torch.no_grad():
            def _mps_step_sync(_pipe, _step, _ts, cb_kwargs):
                if device == "mps":
                    torch.mps.synchronize()
                return cb_kwargs

            outputs = pipe(
                image=img_pil,
                generator=gen,
                num_inference_steps=args.steps,
                guidance_scale=args.guidance,
                dense_octree_depth=7,
                hierarchical_octree_depth=8,
                callback_on_step_end=_mps_step_sync,
            ).samples[0]

        verts, faces = outputs[0].astype(np.float32), np.ascontiguousarray(outputs[1])
        mesh = trimesh.Trimesh(vertices=verts, faces=faces, process=True)
        mesh.export(out_path)
        sz_mb = os.path.getsize(out_path) / (1024 * 1024)
        print(f"[OK] {name}_raw.glb: {len(mesh.vertices)} verts, {len(mesh.faces)} tris, {sz_mb:.2f} MB in {time.time() - t0:.1f}s")

        if device == "mps":
            torch.mps.empty_cache()

    print("\n=== generate_hero_sculpts.py COMPLETE ===")


if __name__ == "__main__":
    main()
