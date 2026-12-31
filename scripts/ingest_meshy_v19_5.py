"""
Starcrest v19.5 (STARCREST-157 + STARCREST-161) — Environment Rocks & Alpine Pines Blender Pipeline

Builds 5 environment GLBs into assets_raw/baked_glb/ plus 2 shared Cycles-baked PBR atlases:
  1. alpine_rock_0.glb   (Meshy Tall Stratified Granite Cliff Monolith Spire, 1400-2400 tris, AlpineRockShared)
  2. alpine_rock_1.glb   (Meshy Stepped Flat-Topped Canyon Mesa Crag,         1400-2400 tris, AlpineRockShared)
  3. alpine_rock_2.glb   (Meshy Fractured Alpine Boulder Cluster,             1200-2200 tris, AlpineRockShared)
     -> assets_raw/rock/rock_shared_{albedo,normal,orm}.png (1024x1024 3-island neutral granite atlas)
  4. alpine_pine.glb      (Meshy Gnarled Root-Flared Trunk + 8-whorl spherical-normal PineCanopy, 1000-1700 tris)
  5. alpine_pine_lod1.glb (LOD1 Gnarled Trunk + 5-whorl spherical-normal PineCanopy, 260-460 tris)
     -> assets_raw/foliage/pine_bark_{albedo,normal,orm}.png (512x512 Cycles-baked Meshy bark)

Renders Cycles Metal studio contact sheet:
  - /tmp/starcrest-v19-5-env-assets-studio.jpg (2x4: 4 biome rock tints + neutral close-up + pine LOD0/LOD1 + trunk close-up)

Usage:
  /opt/homebrew/bin/blender --background --python scripts/ingest_meshy_v19_5.py -- \
    [--only rocks,pine] [--skip-renders] [--renders-only] [--samples 20]
"""

import argparse
import json
import math
import os
import random
import subprocess
import sys
import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_MESHY_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "meshy")
BAKED_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
ROCK_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "rock")
FOLIAGE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "foliage")
MODELS_DIR = os.path.join(PROJECT_ROOT, "public", "models")
TEX_CACHE_DIR = "/tmp/starcrest_v19_5_tex"
TILE_DIR = "/tmp/starcrest_v19_5_tiles"

os.makedirs(BAKED_DIR, exist_ok=True)
os.makedirs(ROCK_DIR, exist_ok=True)
os.makedirs(FOLIAGE_DIR, exist_ok=True)
os.makedirs(TEX_CACHE_DIR, exist_ok=True)
os.makedirs(TILE_DIR, exist_ok=True)

ALL_TARGETS = ["rocks", "pine"]

# Non-overlapping equal-area UV regions for the 3 rocks in one 1024x1024 shared atlas
# Each region gets ~30.5% of the 1024x1024 atlas with >= 22px safety gutter
ROCK_ATLAS_SLOTS = [
    (0.014, 0.486, 0.350, 0.986),  # alpine_rock_0 (top-left)
    (0.514, 0.986, 0.350, 0.986),  # alpine_rock_1 (top-right)
    (0.014, 0.986, 0.014, 0.326),  # alpine_rock_2 (bottom band)
]

ROCK_CONFIGS = [
    {
        "key": "alpine_rock_0",
        "root": "AlpineRock0Root",
        "mesh": "GraniteBoulder0",
        "target_tris": 1950,
        "target_radius": 1.76,
        "min_z": -0.75,
        "max_z": 2.15,
        "slot": ROCK_ATLAS_SLOTS[0],
    },
    {
        "key": "alpine_rock_1",
        "root": "AlpineRock1Root",
        "mesh": "GraniteBoulder1",
        "target_tris": 1950,
        "target_radius": 2.18,
        "min_z": -0.75,
        "max_z": 1.55,
        "slot": ROCK_ATLAS_SLOTS[1],
    },
    {
        "key": "alpine_rock_2",
        "root": "AlpineRock2Root",
        "mesh": "GraniteBoulder2",
        "target_tris": 1750,
        "target_radius": 2.08,
        "min_z": -0.75,
        "max_z": 1.45,
        "slot": ROCK_ATLAS_SLOTS[2],
    },
]


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--only", default="")
    p.add_argument("--skip-renders", action="store_true")
    p.add_argument("--renders-only", action="store_true")
    p.add_argument("--sheet", default="/tmp/starcrest-v19-5-env-assets-studio.jpg")
    p.add_argument("--samples", type=int, default=20)
    return p.parse_args(argv)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for col in list(bpy.data.collections):
        bpy.data.collections.remove(col)


def configure_cycles_bake():
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 0
    scene.cycles.transmission_bounces = 0
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 2
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = 0.22
    scene.render.bake.max_ray_distance = 0.45
    scene.render.bake.margin_type = "EXTEND"
    scene.render.bake.margin = 10


def configure_cycles_render(samples=20, width=720, height=540):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    device_set = False
    for backend in ("METAL", "CUDA", "OPTIX"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            for dev in prefs.devices:
                if dev.type != "CPU":
                    dev.use = True
                    device_set = True
            if device_set:
                scene.cycles.device = "GPU"
                break
        except Exception:
            continue
    if not device_set:
        scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.03
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 2
    scene.cycles.transparent_max_bounces = 12
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.15


def import_raw_meshy_joined(key):
    path = os.path.join(RAW_MESHY_DIR, f"{key}.glb")
    if not os.path.exists(path):
        raise FileNotFoundError(f"Missing raw Meshy GLB: {path}")
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in imported if o.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"No mesh objects found when importing raw Meshy GLB: {path}")
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.parent = None
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    # Remove leftover empties from import
    for o in imported:
        if o != obj and o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)
    obj.name = f"{key}_src"
    return obj


def get_world_bbox(obj):
    pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    zs = [p.z for p in pts]
    return Vector((min(xs), min(ys), min(zs))), Vector((max(xs), max(ys), max(zs)))


def clean_and_decimate_mesh(src_obj, name, target_tris, keep_largest_ratio=0.04):
    dup = src_obj.copy()
    dup.data = src_obj.data.copy()
    dup.name = name
    bpy.context.collection.objects.link(dup)

    # Remove tiny disconnected debris islands & weld close verts
    bm = bmesh.new()
    bm.from_mesh(dup.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.002)
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="FIXED")

    # Connected component filtering
    visited = set()
    components = []
    for f in bm.faces:
        if f in visited:
            continue
        stack = [f]
        comp = []
        visited.add(f)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.edges:
                for lf in e.link_faces:
                    if lf not in visited:
                        visited.add(lf)
                        stack.append(lf)
        components.append(comp)
    if len(components) > 1:
        max_len = max(len(c) for c in components)
        to_del = []
        for c in components:
            if len(c) < max(6, int(max_len * keep_largest_ratio)):
                to_del.extend(c)
        if to_del:
            bmesh.ops.delete(bm, geom=to_del, context="FACES")

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(dup.data)
    bm.free()

    cur_tris = len(dup.data.polygons)
    if cur_tris > target_tris:
        ratio = max(0.05, min(0.99, target_tris / float(cur_tris)))
        bpy.ops.object.select_all(action="DESELECT")
        dup.select_set(True)
        bpy.context.view_layer.objects.active = dup
        mod = dup.modifiers.new("Decimate", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Ensure strictly triangulated and smooth shaded
    bm = bmesh.new()
    bm.from_mesh(dup.data)
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="FIXED")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(dup.data)
    bm.free()
    for p in dup.data.polygons:
        p.use_smooth = True

    return dup


def smart_uv_to_slot(obj, slot=(0.015, 0.985, 0.015, 0.985), angle_limit_deg=66.0, island_margin=0.018):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if not obj.data.uv_layers:
        obj.data.uv_layers.new(name="UVMap")
    obj.data.uv_layers.active_index = 0
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(angle_limit_deg),
        island_margin=island_margin,
        correct_aspect=True,
        scale_to_bounds=True,
    )
    bpy.ops.object.mode_set(mode="OBJECT")

    u0, u1, v0, v1 = slot
    uv_layer = obj.data.uv_layers.active.data
    us = np.array([d.uv[0] for d in uv_layer], dtype=np.float32)
    vs = np.array([d.uv[1] for d in uv_layer], dtype=np.float32)
    umin, umax = float(us.min()), float(us.max())
    vmin, vmax = float(vs.min()), float(vs.max())
    du = max(1e-5, umax - umin)
    dv = max(1e-5, vmax - vmin)
    for d in uv_layer:
        nu = (d.uv[0] - umin) / du
        nv = (d.uv[1] - vmin) / dv
        d.uv[0] = u0 + nu * (u1 - u0)
        d.uv[1] = v0 + nv * (v1 - v0)


def _find_principled(mat):
    if not mat or not mat.use_nodes:
        return None
    for n in mat.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            return n
    return None


def _bake_single_pass(src_obj, low_obj, pass_type, size, colorspace="sRGB", samples=1, emit_mode=None):
    """Bakes one pass from src_obj onto low_obj and returns [H, W, 4] float32 numpy array."""
    scene = bpy.context.scene
    scene.cycles.samples = samples

    img = bpy.data.images.new(f"bake_{pass_type}", width=size, height=size, alpha=True, float_buffer=True)
    img.colorspace_settings.name = colorspace

    # Prepare temporary bake material on low_obj
    low_mat = bpy.data.materials.new(name=f"BakeTarget_{pass_type}")
    low_mat.use_nodes = True
    nt = low_mat.node_tree
    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.image = img
    nt.nodes.active = tex_node
    old_low_mats = list(low_obj.data.materials)
    low_obj.data.materials.clear()
    low_obj.data.materials.append(low_mat)

    # Optionally rewire src_obj materials to Emission for exact albedo/roughness transfer
    saved_links = []
    if emit_mode is not None:
        for mat in src_obj.data.materials:
            if not mat or not mat.use_nodes:
                continue
            snt = mat.node_tree
            out_node = next((n for n in snt.nodes if n.type == "OUTPUT_MATERIAL"), None)
            bsdf = _find_principled(mat)
            if not out_node or not bsdf:
                continue
            orig_surf = list(out_node.inputs["Surface"].links)
            orig_from = orig_surf[0].from_socket if orig_surf else None
            emit = snt.nodes.new("ShaderNodeEmission")
            emit.inputs["Strength"].default_value = 1.0
            if emit_mode == "albedo":
                bc_in = bsdf.inputs["Base Color"]
                if bc_in.is_linked:
                    snt.links.new(bc_in.links[0].from_socket, emit.inputs["Color"])
                else:
                    emit.inputs["Color"].default_value = tuple(bc_in.default_value)
            elif emit_mode == "roughness":
                r_in = bsdf.inputs["Roughness"]
                if r_in.is_linked:
                    snt.links.new(r_in.links[0].from_socket, emit.inputs["Color"])
                else:
                    val = float(r_in.default_value)
                    emit.inputs["Color"].default_value = (val, val, val, 1.0)
            snt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])
            saved_links.append((snt, out_node, emit, orig_from))

    bpy.ops.object.select_all(action="DESELECT")
    src_obj.select_set(True)
    low_obj.select_set(True)
    bpy.context.view_layer.objects.active = low_obj

    if pass_type == "NORMAL":
        bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", use_clear=True)
    elif pass_type == "AO":
        bpy.ops.object.bake(type="AO", use_clear=True)
    else:
        bpy.ops.object.bake(type="EMIT", use_clear=True)

    # Restore src_obj material links
    for snt, out_node, emit, orig_from in saved_links:
        if orig_from is not None:
            snt.links.new(orig_from, out_node.inputs["Surface"])
        snt.nodes.remove(emit)

    # Extract pixel array (Blender bottom-to-top)
    arr = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    arr = arr.reshape((size, size, 4)).copy()

    # Restore low_obj materials & clean up temp image/mat
    low_obj.data.materials.clear()
    for m in old_low_mats:
        low_obj.data.materials.append(m)
    bpy.data.images.remove(img)
    bpy.data.materials.remove(low_mat)
    return arr


def linear_to_srgb(arr):
    a = np.clip(arr, 0.0, 1.0)
    return np.where(a <= 0.0031308, a * 12.92, 1.055 * (a ** (1.0 / 2.4)) - 0.055)


def save_np_png(arr_rgb_or_rgba, out_path, colorspace="sRGB", linear_input=False):
    h, w, c = arr_rgb_or_rgba.shape
    rgba = np.ones((h, w, 4), dtype=np.float32)
    if c == 3:
        rgba[:, :, :3] = arr_rgb_or_rgba
    else:
        rgba = arr_rgb_or_rgba.astype(np.float32)
    rgba = np.clip(rgba, 0.0, 1.0)

    # Blender Image.save() expects linear float pixels when colorspace is sRGB and converts linear->sRGB on PNG write
    # If caller passed already-sRGB data, convert sRGB->linear when using sRGB image OR write via Non-Color.
    # To avoid double gamma conversion, store exact byte-intended values via Non-Color (raw RGB written directly to PNG)!
    if colorspace == "sRGB" and linear_input:
        rgba[:, :, :3] = linear_to_srgb(rgba[:, :, :3])

    im = bpy.data.images.new(os.path.basename(out_path), width=w, height=h, alpha=False, float_buffer=False)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(rgba.ravel())
    im.filepath_raw = out_path
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    return out_path


def make_named_export_material(name, base_color=(0.62, 0.63, 0.65, 1.0), roughness=0.90, metallic=0.0, alpha_mask=False, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = _find_principled(mat)
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if alpha_mask:
        mat.blend_method = "CLIP"
        mat.alpha_threshold = 0.5
        mat.use_backface_culling = False
    elif double_sided:
        mat.use_backface_culling = False
    return mat


def export_selected_glb(filepath, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_texcoords=True,
        export_materials="EXPORT",
        export_image_format="NONE",
        export_tangents=False,
        export_vertex_color="NONE",
    )


# =============================================================================
# 1. ROCKS BUILDER: 3 Meshy-7 Rocks -> Single Shared 1024x1024 Neutral Granite Atlas
# =============================================================================

def build_rocks():
    print("\n=== Building v19.5 Meshy-7 Rocks (alpine_rock_0/1/2 + shared rock_shared_*.png) ===")
    reset_scene()
    configure_cycles_bake()

    ATLAS_SIZE = 1024
    # Accumulators in linear / data space (bottom-up Blender pixel coords)
    atlas_alb_lin = np.full((ATLAS_SIZE, ATLAS_SIZE, 3), 0.34, dtype=np.float32)
    atlas_nrm = np.tile(np.array([0.5, 0.5, 1.0], dtype=np.float32), (ATLAS_SIZE, ATLAS_SIZE, 1))
    atlas_ao = np.ones((ATLAS_SIZE, ATLAS_SIZE), dtype=np.float32)
    atlas_rough = np.full((ATLAS_SIZE, ATLAS_SIZE), 0.88, dtype=np.float32)
    atlas_cov = np.zeros((ATLAS_SIZE, ATLAS_SIZE), dtype=np.float32)

    low_rocks = []
    for cfg in ROCK_CONFIGS:
        key = cfg["key"]
        src = import_raw_meshy_joined(key)
        bmin, bmax = get_world_bbox(src)
        span = bmax - bmin
        cx = (bmin.x + bmax.x) * 0.5
        cy = (bmin.y + bmax.y) * 0.5
        cur_rad = max(span.x, span.y) * 0.5
        scale_xy = cfg["target_radius"] / max(1e-4, cur_rad)
        target_h = cfg["max_z"] - cfg["min_z"]
        scale_z = target_h / max(1e-4, span.z)
        # Keep proportions natural (clamp anisotropy so rock silhouettes stay sculptural)
        scale_xy = max(scale_z * 0.65, min(scale_z * 2.25, scale_xy))

        src.location = (-cx * scale_xy, -cy * scale_xy, cfg["min_z"] - bmin.z * scale_z)
        src.scale = (scale_xy, scale_xy, scale_z)
        bpy.ops.object.select_all(action="DESELECT")
        src.select_set(True)
        bpy.context.view_layer.objects.active = src
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

        smin, smax = get_world_bbox(src)
        print(f"  [{key}] Normalized src bounds (Blender Z-up): min=({smin.x:.3f},{smin.y:.3f},{smin.z:.3f}) max=({smax.x:.3f},{smax.y:.3f},{smax.z:.3f})")

        low = clean_and_decimate_mesh(src, cfg["mesh"], cfg["target_tris"])
        smart_uv_to_slot(low, slot=cfg["slot"], angle_limit_deg=64.0, island_margin=0.016)
        tris = len(low.data.polygons)
        print(f"  [{key}] Decimated low mesh: {tris} tris, UV slot={cfg['slot']}")

        # Bake all 4 passes from src -> low into 1024x1024
        alb_raw = _bake_single_pass(src, low, "EMIT", ATLAS_SIZE, colorspace="sRGB", samples=1, emit_mode="albedo")
        nrm_raw = _bake_single_pass(src, low, "NORMAL", ATLAS_SIZE, colorspace="Non-Color", samples=1)
        rgh_raw = _bake_single_pass(src, low, "EMIT", ATLAS_SIZE, colorspace="Non-Color", samples=1, emit_mode="roughness")
        ao_raw = _bake_single_pass(src, low, "AO", ATLAS_SIZE, colorspace="Non-Color", samples=20)

        # Region mask strictly bounded by the rock's slot (+ 6px margin, guaranteed zero overlap!)
        u0, u1, v0, v1 = cfg["slot"]
        x0 = max(0, int(math.floor(u0 * ATLAS_SIZE)) - 6)
        x1 = min(ATLAS_SIZE, int(math.ceil(u1 * ATLAS_SIZE)) + 6)
        y0 = max(0, int(math.floor(v0 * ATLAS_SIZE)) - 6)
        y1 = min(ATLAS_SIZE, int(math.ceil(v1 * ATLAS_SIZE)) + 6)
        region_mask = np.zeros((ATLAS_SIZE, ATLAS_SIZE), dtype=bool)
        region_mask[y0:y1, x0:x1] = True
        valid = region_mask & (alb_raw[:, :, 3] > 0.05)

        atlas_alb_lin[valid] = alb_raw[valid, :3]
        atlas_nrm[valid] = nrm_raw[valid, :3]
        atlas_rough[valid] = rgh_raw[valid, 0]
        atlas_ao[valid] = ao_raw[valid, 0]
        atlas_cov[valid] = 1.0

        low_rocks.append((cfg, low))
        bpy.data.objects.remove(src, do_unlink=True)

    # Normalize rock albedo to neutral mid-light pale grey granite (sRGB ~0.58-0.68) with crisp crevice AO
    # so 4-biome tinting (Mistfall snow-granite, Skybridge cool basalt, Sunscorch terracotta, Starfall obsidian) reads cleanly
    alb_srgb = linear_to_srgb(np.clip(atlas_alb_lin, 0.0, 1.0))
    cov_bool = atlas_cov > 0.5
    lum = 0.2126 * alb_srgb[:, :, 0] + 0.7152 * alb_srgb[:, :, 1] + 0.0722 * alb_srgb[:, :, 2]
    med_lum = float(np.median(lum[cov_bool])) if np.any(cov_bool) else 0.55
    p10 = float(np.percentile(lum[cov_bool], 10)) if np.any(cov_bool) else 0.35
    p90 = float(np.percentile(lum[cov_bool], 90)) if np.any(cov_bool) else 0.75
    print(f"  [rock_shared] Raw baked sRGB lum: median={med_lum:.3f} p10={p10:.3f} p90={p90:.3f}")

    # Desaturate 82% toward neutral granite (slight cool-neutral mineral grain preserved)
    sat_keep = 0.18
    neutral = lum[:, :, None] * (1.0 - sat_keep) + alb_srgb * sat_keep
    # Remap contrast cleanly around target sRGB 0.62 (p10..p90 -> 0.44..0.76) with subtle crevice AO boost
    span_lum = max(0.08, p90 - p10)
    norm_l = (lum - p10) / span_lum
    target_l = np.clip(0.50 + norm_l * 0.30, 0.34, 0.84)
    ao_clean = np.clip(atlas_ao, 0.28, 1.0)
    # Apply subtle crevice contrast from AO into albedo (keeps ledges & cracks razor sharp!)
    target_l = np.clip(target_l * (0.82 + 0.18 * ao_clean), 0.24, 0.84)
    scale_rgb = target_l / np.maximum(0.05, lum)
    final_alb_srgb = np.clip(neutral * scale_rgb[:, :, None], 0.18, 0.84)
    # Fill uncovered gutter pixels with clean neutral mid-grey granite so mipmaps never bleed black
    final_alb_srgb[~cov_bool] = np.array([0.60, 0.61, 0.62], dtype=np.float32)

    final_lum = 0.2126 * final_alb_srgb[:, :, 0] + 0.7152 * final_alb_srgb[:, :, 1] + 0.0722 * final_alb_srgb[:, :, 2]
    print(f"  [rock_shared] Normalized sRGB lum: median={float(np.median(final_lum[cov_bool])):.3f} p10={float(np.percentile(final_lum[cov_bool],10)):.3f} p90={float(np.percentile(final_lum[cov_bool],90)):.3f}")

    # ORM: R=AO, G=Roughness (matte stone 0.78-0.96), B=0.0 (strictly non-metallic!)
    final_orm = np.zeros((ATLAS_SIZE, ATLAS_SIZE, 3), dtype=np.float32)
    final_orm[:, :, 0] = np.where(cov_bool, ao_clean, 0.85)
    final_orm[:, :, 1] = np.where(cov_bool, np.clip(0.76 + atlas_rough * 0.20, 0.76, 0.96), 0.88)
    final_orm[:, :, 2] = 0.0

    # Normal: clean tangent OpenGL normal, flat (0.5, 0.5, 1.0) in uncovered gutter
    final_nrm = np.where(cov_bool[:, :, None], np.clip(atlas_nrm, 0.0, 1.0), np.array([0.5, 0.5, 1.0], dtype=np.float32))

    save_np_png(final_alb_srgb, os.path.join(ROCK_DIR, "rock_shared_albedo.png"), colorspace="sRGB", linear_input=False)
    save_np_png(final_nrm, os.path.join(ROCK_DIR, "rock_shared_normal.png"), colorspace="Non-Color", linear_input=False)
    save_np_png(final_orm, os.path.join(ROCK_DIR, "rock_shared_orm.png"), colorspace="Non-Color", linear_input=False)
    print(f"  Saved 1024x1024 rock_shared_{{albedo,normal,orm}}.png -> {ROCK_DIR}")

    # Assign AlpineRockShared material and export each GLB
    mat_rock = make_named_export_material("AlpineRockShared", base_color=(0.62, 0.63, 0.64, 1.0), roughness=0.90, metallic=0.0)
    for cfg, low in low_rocks:
        low.data.materials.clear()
        low.data.materials.append(mat_rock)
        root = bpy.data.objects.new(cfg["root"], None)
        bpy.context.collection.objects.link(root)
        root.location = (0.0, 0.0, 0.0)
        low.parent = root
        out_path = os.path.join(BAKED_DIR, f"{cfg['key']}.glb")
        export_selected_glb(out_path, [root, low])
        print(f"  Exported {out_path} ({len(low.data.polygons)} tris)")


# =============================================================================
# 2. PINE BUILDER: Meshy-7 Gnarled Trunk + Multi-Tier Spherical-Normal Canopy
# =============================================================================

def sample_trunk_centerline(obj, z_query):
    """Returns approximate (cx, cy) centerline of the sculpted trunk at height z_query."""
    verts = obj.data.vertices
    xs, ys = [], []
    for v in verts:
        if abs(v.co.z - z_query) < 0.65:
            xs.append(v.co.x)
            ys.append(v.co.y)
    if not xs:
        return 0.0, 0.0
    return float(sum(xs) / len(xs)), float(sum(ys) / len(ys))


def build_pine_canopy_mesh(trunk_obj, is_lod1=False):
    rng = random.Random(19501 if not is_lod1 else 19509)
    bm = bmesh.new()
    uv_f = bm.loops.layers.uv.verify()

    def add_bough_card(origin, yaw, droop_rad, roll_rad, length, width, arch=0.22):
        rot_m = Euler((0.0, 0.0, yaw)).to_matrix() @ Euler((-droop_rad, roll_rad, 0.0)).to_matrix()
        orig = Vector(origin)
        rows_local = [
            (0.0, 0.0, 0.0),
            (0.50 * length, arch * 0.45, 0.50),
            (1.00 * length, -arch * 0.22, 1.00),
        ]
        v_rows = []
        for y_l, z_l, v_uv in rows_local:
            hw = width * 0.5
            pL = orig + rot_m @ Vector((-hw, y_l, z_l))
            pC = orig + rot_m @ Vector((0.0, y_l, z_l + (0.09 * width if v_uv == 0.5 else 0.0)))
            pR = orig + rot_m @ Vector((hw, y_l, z_l))
            # Enforce strict under-canopy walk clearance: z >= 2.28m everywhere
            if pL.z < 2.28:
                pL.z = 2.28
            if pC.z < 2.28:
                pC.z = 2.28
            if pR.z < 2.28:
                pR.z = 2.28
            if is_lod1:
                v_rows.append((bm.verts.new(pL), bm.verts.new(pR), v_uv))
            else:
                v_rows.append((bm.verts.new(pL), bm.verts.new(pC), bm.verts.new(pR), v_uv))

        if is_lod1:
            for r in range(len(v_rows) - 1):
                l0, r0, tv0 = v_rows[r]
                l1, r1, tv1 = v_rows[r + 1]
                f = bm.faces.new([l0, r0, r1, l1])
                for lp, uv in zip(f.loops, [(0.0, tv0), (1.0, tv0), (1.0, tv1), (0.0, tv1)]):
                    lp[uv_f].uv = uv
        else:
            for r in range(len(v_rows) - 1):
                l0, c0, r0, tv0 = v_rows[r]
                l1, c1, r1, tv1 = v_rows[r + 1]
                f1 = bm.faces.new([l0, c0, c1, l1])
                for lp, uv in zip(f1.loops, [(0.0, tv0), (0.5, tv0), (0.5, tv1), (0.0, tv1)]):
                    lp[uv_f].uv = uv
                f2 = bm.faces.new([c0, r0, r1, c1])
                for lp, uv in zip(f2.loops, [(0.5, tv0), (1.0, tv0), (1.0, tv1), (0.5, tv1)]):
                    lp[uv_f].uv = uv

    # Multi-tier dense conical spruce whorls (steeper natural droop so zero trunk gaps show; tips strictly >= 2.28m!)
    if not is_lod1:
        # 10 closely-spaced overlapping whorls (~114 cards * 8 tris + 6 apex = ~918 tris; trunk 560 + canopy 918 = ~1478 tris)
        whorls = [
            # (z, count, bough_len, bough_w, droop_deg)
            (3.65, 13, 3.25, 2.55, 23.0),
            (4.35, 13, 3.05, 2.42, 29.0),
            (5.10, 13, 2.82, 2.28, 31.0),
            (5.85, 12, 2.55, 2.12, 31.0),
            (6.60, 12, 2.28, 1.94, 30.0),
            (7.35, 11, 1.98, 1.72, 28.0),
            (8.10, 11, 1.68, 1.50, 26.0),
            (8.85, 10, 1.38, 1.28, 24.0),
            (9.55, 10, 1.12, 1.06, 20.0),
            (10.20, 9, 0.86, 0.84, 14.0),
        ]
    else:
        # 6 overlapping conical tiers (~52 cards * 4 tris + 6 apex = ~214 tris; trunk 170 + canopy 214 = ~384 tris)
        whorls = [
            (3.70, 10, 3.30, 2.75, 24.0),
            (5.05, 10, 2.88, 2.48, 31.0),
            (6.35,  9, 2.40, 2.18, 30.0),
            (7.60,  9, 1.92, 1.82, 28.0),
            (8.85,  8, 1.44, 1.42, 24.0),
            (10.00, 6, 0.98, 1.02, 16.0),
        ]

    for wi, (wz, count, blen, bw, droop_d) in enumerate(whorls):
        tcx, tcy = sample_trunk_centerline(trunk_obj, wz)
        phase = wi * 0.73
        for k in range(count):
            yaw = phase + (k / count) * math.tau + rng.uniform(-0.14, 0.14)
            z_j = wz + rng.uniform(-0.14, 0.16)
            droop = math.radians(droop_d + rng.uniform(-3.5, 4.5))
            roll = math.radians(rng.uniform(-12.0, 12.0))
            ox = tcx + math.cos(yaw) * 0.10
            oy = tcy + math.sin(yaw) * 0.10
            add_bough_card(
                (ox, oy, z_j),
                yaw,
                droop,
                roll,
                blen * rng.uniform(0.92, 1.10),
                bw * rng.uniform(0.94, 1.08),
                arch=0.22,
            )

    # Crossed vertical crown apex leader spire cards (3 star planes, z = 9.15 .. 11.50)
    acx, acy = sample_trunk_centerline(trunk_obj, 9.8)
    for k in range(3):
        ang = k * (math.pi / 3.0) + 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        hw = 0.92
        v0 = bm.verts.new((acx - ca * hw, acy - sa * hw, 9.15))
        v1 = bm.verts.new((acx + ca * hw, acy + sa * hw, 9.15))
        v2 = bm.verts.new((acx + ca * hw, acy + sa * hw, 11.50))
        v3 = bm.verts.new((acx - ca * hw, acy - sa * hw, 11.50))
        f = bm.faces.new([v0, v1, v2, v3])
        for lp, uv in zip(f.loops, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]):
            lp[uv_f].uv = uv

    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="FIXED")
    mesh = bpy.data.meshes.new("PineCanopy")
    bm.to_mesh(mesh)
    bm.free()

    for poly in mesh.polygons:
        poly.use_smooth = True

    # Verify strict clearance invariant
    min_z = min(v.co.z for v in mesh.vertices)
    assert min_z >= 2.25, f"PineCanopy clearance violated: min_z={min_z:.3f} < 2.25"

    # Radial spherical/ellipsoidal custom vertex normals centered at (0, 0, 6.4)
    # so sunlight wraps softly across the conifer crown without harsh flat-card creases
    crown_center = Vector((0.0, 0.0, 6.4))
    vert_normals = []
    for v in mesh.vertices:
        d = v.co - crown_center
        d.z *= 0.65
        if d.length < 1e-4:
            d = Vector((0.0, 0.0, 1.0))
        else:
            d.normalize()
        vert_normals.append(tuple(d))
    mesh.normals_split_custom_set_from_vertices(vert_normals)
    return mesh


def build_pines():
    print("\n=== Building v19.5 Meshy-7 Alpine Pines (alpine_pine.glb + alpine_pine_lod1.glb + pine_bark_*.png) ===")
    reset_scene()
    configure_cycles_bake()

    src = import_raw_meshy_joined("pine_trunk")
    bmin, bmax = get_world_bbox(src)
    span = bmax - bmin
    # Check if root flare is at bottom vs top (compare mean radial extent of bottom 15% vs top 15%)
    z_lo = bmin.z + span.z * 0.15
    z_hi = bmax.z - span.z * 0.15
    cx0, cy0 = (bmin.x + bmax.x) * 0.5, (bmin.y + bmax.y) * 0.5
    rad_lo = [math.hypot(v.co.x - cx0, v.co.y - cy0) for v in src.data.vertices if v.co.z <= z_lo]
    rad_hi = [math.hypot(v.co.x - cx0, v.co.y - cy0) for v in src.data.vertices if v.co.z >= z_hi]
    mean_lo = sum(rad_lo) / max(1, len(rad_lo))
    mean_hi = sum(rad_hi) / max(1, len(rad_hi))
    print(f"  [pine_trunk] Orientation check: mean_rad_lo={mean_lo:.3f}, mean_rad_hi={mean_hi:.3f}")
    if mean_hi > mean_lo * 1.15:
        print("  [pine_trunk] Flipping upright (roots were at top)")
        src.rotation_euler = (math.pi, 0.0, 0.0)
        bpy.ops.object.select_all(action="DESELECT")
        src.select_set(True)
        bpy.context.view_layer.objects.active = src
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        bmin, bmax = get_world_bbox(src)
        span = bmax - bmin

    # Normalize height to z in [-0.45, +10.20] (10.65m tall, flared roots buried cleanly to -0.45m)
    target_min_z = -0.26
    target_max_z = 10.20
    scale_z = (target_max_z - target_min_z) / max(1e-4, span.z)

    # Measure trunk radius around z=1.0m..2.5m (breast height) in normalized Z coordinates
    mid_z_raw_lo = bmin.z + (1.0 - target_min_z) / scale_z
    mid_z_raw_hi = bmin.z + (2.4 - target_min_z) / scale_z
    mid_verts = [v for v in src.data.vertices if mid_z_raw_lo <= v.co.z <= mid_z_raw_hi]
    if mid_verts:
        mcx = sum(v.co.x for v in mid_verts) / len(mid_verts)
        mcy = sum(v.co.y for v in mid_verts) / len(mid_verts)
        mid_r = float(np.percentile([math.hypot(v.co.x - mcx, v.co.y - mcy) for v in mid_verts], 75))
    else:
        mcx, mcy = (bmin.x + bmax.x) * 0.5, (bmin.y + bmax.y) * 0.5
        mid_r = max(span.x, span.y) * 0.25

    # Match scenery.ts trunk radius ~0.46m at y=1.0..2.0m (diameter ~0.92m) while preserving natural root flare below
    target_mid_r = 0.46
    scale_xy = target_mid_r / max(1e-4, mid_r)
    # Clamp XY scale so buttress roots don't exceed ~1.25m radius
    max_raw_r = max(math.hypot(v.co.x - mcx, v.co.y - mcy) for v in src.data.vertices)
    if max_raw_r * scale_xy > 1.25:
        scale_xy = 1.25 / max(1e-4, max_raw_r)

    src.location = (-mcx * scale_xy, -mcy * scale_xy, target_min_z - bmin.z * scale_z)
    src.scale = (scale_xy, scale_xy, scale_z)
    bpy.ops.object.select_all(action="DESELECT")
    src.select_set(True)
    bpy.context.view_layer.objects.active = src
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    smin, smax = get_world_bbox(src)
    print(f"  [pine_trunk] Normalized bounds (Z-up): min=({smin.x:.3f},{smin.y:.3f},{smin.z:.3f}) max=({smax.x:.3f},{smax.y:.3f},{smax.z:.3f})")

    # Build LOD0 trunk (~560 tris) and Cycles-bake 512x512 pine_bark_{albedo,normal,orm}.png
    trunk_lod0 = clean_and_decimate_mesh(src, "PineTrunk", target_tris=560)
    smart_uv_to_slot(trunk_lod0, slot=(0.015, 0.985, 0.015, 0.985), angle_limit_deg=66.0, island_margin=0.020)
    print(f"  [pine_trunk] LOD0 trunk tris: {len(trunk_lod0.data.polygons)}")

    BARK_SIZE = 512
    alb_raw = _bake_single_pass(src, trunk_lod0, "EMIT", BARK_SIZE, colorspace="sRGB", samples=1, emit_mode="albedo")
    nrm_raw = _bake_single_pass(src, trunk_lod0, "NORMAL", BARK_SIZE, colorspace="Non-Color", samples=1)
    rgh_raw = _bake_single_pass(src, trunk_lod0, "EMIT", BARK_SIZE, colorspace="Non-Color", samples=1, emit_mode="roughness")
    ao_raw = _bake_single_pass(src, trunk_lod0, "AO", BARK_SIZE, colorspace="Non-Color", samples=20)

    cov = alb_raw[:, :, 3] > 0.05
    alb_srgb = linear_to_srgb(np.clip(alb_raw[:, :, :3], 0.0, 1.0))
    ao_clean = np.clip(ao_raw[:, :, 0], 0.25, 1.0)
    # Keep rich dark grey-brown alpine spruce bark with subtle AO crevice depth
    alb_srgb = np.clip(alb_srgb * (0.82 + 0.18 * ao_clean[:, :, None]), 0.04, 0.72)
    alb_srgb[~cov] = np.array([0.24, 0.20, 0.17], dtype=np.float32)

    bark_orm = np.zeros((BARK_SIZE, BARK_SIZE, 3), dtype=np.float32)
    bark_orm[:, :, 0] = np.where(cov, ao_clean, 0.85)
    bark_orm[:, :, 1] = np.where(cov, np.clip(0.80 + rgh_raw[:, :, 0] * 0.16, 0.80, 0.96), 0.90)
    bark_orm[:, :, 2] = 0.0
    bark_nrm = np.where(cov[:, :, None], np.clip(nrm_raw[:, :, :3], 0.0, 1.0), np.array([0.5, 0.5, 1.0], dtype=np.float32))

    save_np_png(alb_srgb, os.path.join(FOLIAGE_DIR, "pine_bark_albedo.png"), colorspace="sRGB", linear_input=False)
    save_np_png(bark_nrm, os.path.join(FOLIAGE_DIR, "pine_bark_normal.png"), colorspace="Non-Color", linear_input=False)
    save_np_png(bark_orm, os.path.join(FOLIAGE_DIR, "pine_bark_orm.png"), colorspace="Non-Color", linear_input=False)
    print(f"  Saved 512x512 pine_bark_{{albedo,normal,orm}}.png -> {FOLIAGE_DIR}")

    # Build LOD1 trunk (~170 tris) by decimating LOD0 so it inherits the EXACT SAME UV layout!
    trunk_lod1 = trunk_lod0.copy()
    trunk_lod1.data = trunk_lod0.data.copy()
    trunk_lod1.name = "PineTrunkLOD1"
    bpy.context.collection.objects.link(trunk_lod1)
    bpy.ops.object.select_all(action="DESELECT")
    trunk_lod1.select_set(True)
    bpy.context.view_layer.objects.active = trunk_lod1
    mod = trunk_lod1.modifiers.new("DecimateLOD1", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = max(0.15, min(0.8, 170.0 / max(1, len(trunk_lod1.data.polygons))))
    mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in trunk_lod1.data.polygons:
        p.use_smooth = True
    print(f"  [pine_trunk] LOD1 trunk tris: {len(trunk_lod1.data.polygons)}")

    bpy.data.objects.remove(src, do_unlink=True)

    # Export LOD0 and LOD1 with shared material names (PineBark + PineFoliage MASK)
    mat_bark = make_named_export_material("PineBark", base_color=(0.30, 0.25, 0.21, 1.0), roughness=0.92, metallic=0.0)
    mat_fol = make_named_export_material(
        "PineFoliage", base_color=(0.24, 0.34, 0.24, 1.0), roughness=0.88, metallic=0.0, alpha_mask=True, double_sided=True
    )

    for is_lod1, trunk_obj, fname in [
        (False, trunk_lod0, "alpine_pine.glb"),
        (True, trunk_lod1, "alpine_pine_lod1.glb"),
    ]:
        trunk_obj.name = "PineTrunk"
        trunk_obj.data.materials.clear()
        trunk_obj.data.materials.append(mat_bark)

        canopy_mesh = build_pine_canopy_mesh(trunk_obj, is_lod1=is_lod1)
        canopy_obj = bpy.data.objects.new("PineCanopy", canopy_mesh)
        bpy.context.collection.objects.link(canopy_obj)
        canopy_obj.data.materials.append(mat_fol)

        root = bpy.data.objects.new("AlpinePineRoot", None)
        bpy.context.collection.objects.link(root)
        root.location = (0.0, 0.0, 0.0)
        trunk_obj.parent = root
        canopy_obj.parent = root

        total_tris = len(trunk_obj.data.polygons) + len(canopy_obj.data.polygons)
        out_path = os.path.join(BAKED_DIR, fname)
        export_selected_glb(out_path, [root, trunk_obj, canopy_obj])
        print(f"  Exported {out_path}: trunk={len(trunk_obj.data.polygons)} + canopy={len(canopy_obj.data.polygons)} = {total_tris} tris")

        # Clean up exported objects so LOD1 gets exact node name PineTrunk (no .001 suffix)
        trunk_obj.parent = None
        bpy.data.objects.remove(canopy_obj, do_unlink=True)
        bpy.data.objects.remove(root, do_unlink=True)
        bpy.data.objects.remove(trunk_obj, do_unlink=True)


# =============================================================================
# 3. STUDIO CONTACT SHEET RENDERER (2x4 Grid)
# =============================================================================

def decode_ktx2_to_pngs():
    """Decodes shipped public/textures/*.ktx2 into /tmp/starcrest_v19_5_tex/ for accurate Cycles studio renders."""
    js = r"""
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const basisDir = path.resolve("node_modules/three/examples/jsm/libs/basis");
const code = fs.readFileSync(path.join(basisDir, "basis_transcoder.js"), "utf8");
const BASIS = new Function("require", "__dirname", code + "\nreturn BASIS;")(require, basisDir);
const mod = await BASIS({ wasmBinary: fs.readFileSync(path.join(basisDir, "basis_transcoder.wasm")) });
mod.initializeBasis();

const names = JSON.parse(process.argv[1]);
const outDir = process.argv[2];
fs.mkdirSync(outDir, { recursive: true });
const RGBA32 = 13;

for (const name of names) {
  const buf = fs.readFileSync(path.join("public/textures", `${name}.ktx2`));
  const ktx2 = new mod.KTX2File(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  ktx2.startTranscoding();
  const w = ktx2.getWidth(), h = ktx2.getHeight();
  const out = new Uint8Array(ktx2.getImageTranscodedSizeInBytes(0, 0, 0, RGBA32));
  ktx2.transcodeImage(out, 0, 0, 0, RGBA32, 0, -1, -1);
  await sharp(Buffer.from(out.buffer, out.byteOffset, out.byteLength), {
    raw: { width: w, height: h, channels: 4 },
  }).png().toFile(path.join(outDir, `${name}.png`));
  ktx2.close();
  ktx2.delete();
}
"""
    names = [
        "rock_shared_albedo", "rock_shared_normal", "rock_shared_orm",
        "pine_bark_albedo", "pine_bark_normal", "pine_bark_orm",
        "pine_bough_albedo", "pine_bough_normal", "pine_bough_orm",
    ]
    subprocess.run(
        ["node", "--input-type=module", "-e", js, json.dumps(names), TEX_CACHE_DIR],
        cwd=PROJECT_ROOT,
        check=True,
    )


def build_rock_biome_material(name, tint_rgb=(1.0, 1.0, 1.0), snow_gain=0.0):
    """Replicates materials.ts injectAlpineSurfaceShader rock tinting & snow cap in Cycles."""
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_alb = nt.nodes.new("ShaderNodeTexImage")
    tex_alb.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "rock_shared_albedo.png"), check_existing=True)
    tex_alb.image.colorspace_settings.name = "sRGB"

    tex_nrm = nt.nodes.new("ShaderNodeTexImage")
    tex_nrm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "rock_shared_normal.png"), check_existing=True)
    tex_nrm.image.colorspace_settings.name = "Non-Color"

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "rock_shared_orm.png"), check_existing=True)
    tex_orm.image.colorspace_settings.name = "Non-Color"

    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])

    # Multiply albedo * AO * biome rock tint
    ao_mix = nt.nodes.new("ShaderNodeMix")
    ao_mix.data_type = "RGBA"
    ao_mix.blend_type = "MULTIPLY"
    ao_mix.inputs["Factor"].default_value = 0.75
    nt.links.new(tex_alb.outputs["Color"], ao_mix.inputs[6])
    nt.links.new(sep.outputs["Red"], ao_mix.inputs[7])

    tint_mix = nt.nodes.new("ShaderNodeMix")
    tint_mix.data_type = "RGBA"
    tint_mix.blend_type = "MULTIPLY"
    tint_mix.inputs["Factor"].default_value = 1.0
    tint_mix.inputs[7].default_value = (tint_rgb[0], tint_rgb[1], tint_rgb[2], 1.0)
    nt.links.new(ao_mix.outputs[2], tint_mix.inputs[6])

    if snow_gain > 0.01:
        # Top-facing snow cap matching injectAlpineSurfaceShader (world normal.z in Blender = Y in Three.js)
        geom = nt.nodes.new("ShaderNodeNewGeometry")
        sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])
        ramp = nt.nodes.new("ShaderNodeMapRange")
        ramp.inputs["From Min"].default_value = 0.56
        ramp.inputs["From Max"].default_value = 0.80
        ramp.inputs["To Min"].default_value = 0.0
        ramp.inputs["To Max"].default_value = min(0.92, 0.86 * snow_gain)
        nt.links.new(sep_n.outputs["Z"], ramp.inputs["Value"])

        snow_mix = nt.nodes.new("ShaderNodeMix")
        snow_mix.data_type = "RGBA"
        snow_mix.inputs[7].default_value = (0.72, 0.80, 0.94, 1.0)  # linear ~sRGB (0.84, 0.90, 0.97)
        nt.links.new(ramp.outputs["Result"], snow_mix.inputs["Factor"])
        nt.links.new(tint_mix.outputs[2], snow_mix.inputs[6])
        nt.links.new(snow_mix.outputs[2], bsdf.inputs["Base Color"])

        r_mix = nt.nodes.new("ShaderNodeMix")
        r_mix.data_type = "FLOAT"
        r_mix.inputs[3].default_value = 0.42
        nt.links.new(ramp.outputs["Result"], r_mix.inputs["Factor"])
        nt.links.new(sep.outputs["Green"], r_mix.inputs[2])
        nt.links.new(r_mix.outputs[0], bsdf.inputs["Roughness"])
    else:
        nt.links.new(tint_mix.outputs[2], bsdf.inputs["Base Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])

    bsdf.inputs["Metallic"].default_value = 0.0
    nrm_node = nt.nodes.new("ShaderNodeNormalMap")
    nrm_node.inputs["Strength"].default_value = 1.15
    nt.links.new(tex_nrm.outputs["Color"], nrm_node.inputs["Color"])
    nt.links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def build_pine_studio_materials():
    # PineBark
    mat_bark = bpy.data.materials.new(name="StudioPineBark")
    mat_bark.use_nodes = True
    nt = mat_bark.node_tree
    bsdf = _find_principled(mat_bark)
    t_alb = nt.nodes.new("ShaderNodeTexImage")
    t_alb.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bark_albedo.png"), check_existing=True)
    t_alb.image.colorspace_settings.name = "sRGB"
    t_nrm = nt.nodes.new("ShaderNodeTexImage")
    t_nrm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bark_normal.png"), check_existing=True)
    t_nrm.image.colorspace_settings.name = "Non-Color"
    t_orm = nt.nodes.new("ShaderNodeTexImage")
    t_orm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bark_orm.png"), check_existing=True)
    t_orm.image.colorspace_settings.name = "Non-Color"
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(t_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    bsdf.inputs["Metallic"].default_value = 0.0
    nrm = nt.nodes.new("ShaderNodeNormalMap")
    nrm.inputs["Strength"].default_value = 1.05
    nt.links.new(t_nrm.outputs["Color"], nrm.inputs["Color"])
    nt.links.new(nrm.outputs["Normal"], bsdf.inputs["Normal"])

    # PineFoliage (alpha-clipped bough cards)
    mat_fol = bpy.data.materials.new(name="StudioPineFoliage")
    mat_fol.use_nodes = True
    nt = mat_fol.node_tree
    bsdf = _find_principled(mat_fol)
    f_alb = nt.nodes.new("ShaderNodeTexImage")
    f_alb.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bough_albedo.png"), check_existing=True)
    f_alb.image.colorspace_settings.name = "sRGB"
    f_nrm = nt.nodes.new("ShaderNodeTexImage")
    f_nrm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bough_normal.png"), check_existing=True)
    f_nrm.image.colorspace_settings.name = "Non-Color"
    f_orm = nt.nodes.new("ShaderNodeTexImage")
    f_orm.image = bpy.data.images.load(os.path.join(TEX_CACHE_DIR, "pine_bough_orm.png"), check_existing=True)
    f_orm.image.colorspace_settings.name = "Non-Color"
    sep_f = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(f_orm.outputs["Color"], sep_f.inputs["Color"])
    nt.links.new(f_alb.outputs["Color"], bsdf.inputs["Base Color"])
    # Binary alpha mask @ 0.5 threshold matching alphaMode: MASK
    thresh = nt.nodes.new("ShaderNodeMath")
    thresh.operation = "GREATER_THAN"
    thresh.inputs[1].default_value = 0.5
    nt.links.new(f_alb.outputs["Alpha"], thresh.inputs[0])
    nt.links.new(thresh.outputs["Value"], bsdf.inputs["Alpha"])
    nt.links.new(sep_f.outputs["Green"], bsdf.inputs["Roughness"])
    bsdf.inputs["Metallic"].default_value = 0.0
    nrm_f = nt.nodes.new("ShaderNodeNormalMap")
    nrm_f.inputs["Strength"].default_value = 0.85
    nt.links.new(f_nrm.outputs["Color"], nrm_f.inputs["Color"])
    nt.links.new(nrm_f.outputs["Normal"], bsdf.inputs["Normal"])
    return mat_bark, mat_fol


def setup_studio_lighting(bg_rgb=(0.06, 0.08, 0.11), sun_rgb=(1.0, 0.96, 0.90), sun_energy=4.2, sun_rot=(0.82, 0.18, 0.65), ground_rgb=(0.14, 0.16, 0.19)):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (*bg_rgb, 1.0)
        bg.inputs["Strength"].default_value = 1.0

    # Ground plinth
    bpy.ops.mesh.primitive_plane_add(size=80.0, location=(0, 0, 0))
    ground = bpy.context.active_object
    gmat = bpy.data.materials.new("StudioGround")
    gmat.use_nodes = True
    bsdf = _find_principled(gmat)
    bsdf.inputs["Base Color"].default_value = (*ground_rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.92
    ground.data.materials.append(gmat)

    # Key sun
    ld = bpy.data.lights.new("KeySun", type="SUN")
    ld.energy = sun_energy
    ld.color = sun_rgb
    ld.angle = math.radians(2.2)
    sun = bpy.data.objects.new("KeySun", ld)
    bpy.context.collection.objects.link(sun)
    sun.rotation_euler = sun_rot

    # Cool fill area light
    fd = bpy.data.lights.new("FillArea", type="AREA")
    fd.energy = 160.0
    fd.color = (0.72, 0.84, 1.0)
    fd.size = 10.0
    fill = bpy.data.objects.new("FillArea", fd)
    bpy.context.collection.objects.link(fill)
    fill.location = (-8.0, -7.0, 6.0)
    fill.rotation_euler = (math.radians(58), 0.0, math.radians(-42))


def set_camera_look_at(loc, target, lens=45.0):
    cd = bpy.data.cameras.new("Cam")
    cd.lens = lens
    cd.clip_start = 0.1
    cd.clip_end = 250.0
    cam = bpy.data.objects.new("Cam", cd)
    bpy.context.collection.objects.link(cam)
    cam.location = Vector(loc)
    direction = Vector(target) - Vector(loc)
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def import_baked_for_studio(glb_name):
    # Render from the raw baked_glb (exact geometry & UVs) with decoded KTX2 textures applied!
    # Wait: using baked_glb avoids Blender's glTF importer Meshopt quirks while testing the EXACT decoded KTX2 textures.
    path = os.path.join(BAKED_DIR, glb_name)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.data.objects if o not in before]
    return [o for o in objs if o.type == "MESH"]


def render_studio_sheet(out_sheet, samples=20):
    print("\n=== Rendering v19.5 Studio Contact Sheet (2x4 Grid) ===")
    decode_ktx2_to_pngs()

    tiles = []

    # Row 1: 4 Biome Rock Lineups (Mistfall Snow, Skybridge Basalt, Sunscorch Terracotta, Starfall Obsidian)
    biome_specs = [
        (
            "rock_biome_mistfall.png",
            "Mistfall Valley — Snow-Granite (1,1,1 + Snow)",
            (1.0, 1.0, 1.0), 1.0,
            (0.18, 0.25, 0.36), (1.0, 0.98, 0.95), 4.2, (0.76, 0.18, 0.62), (0.64, 0.70, 0.78),
        ),
        (
            "rock_biome_skybridge.png",
            "Skybridge Canyon — Twilight Basalt (0.76,0.78,0.92)",
            (0.76, 0.78, 0.92), 0.0,
            (0.08, 0.10, 0.18), (1.0, 0.78, 0.56), 4.4, (0.98, 0.15, 0.85), (0.14, 0.15, 0.20),
        ),
        (
            "rock_biome_sunscorch.png",
            "Sunscorch Basin — Terracotta (1.55,0.72,0.40)",
            (1.55, 0.72, 0.40), 0.0,
            (0.28, 0.22, 0.16), (1.0, 0.90, 0.74), 4.6, (0.64, 0.22, 0.55), (0.36, 0.19, 0.10),
        ),
        (
            "rock_biome_starfall.png",
            "Starfall Caldera — Volcanic Obsidian (0.50,0.44,0.48)",
            (0.50, 0.44, 0.48), 0.0,
            (0.05, 0.04, 0.06), (1.0, 0.62, 0.40), 4.0, (0.85, 0.15, 0.72), (0.07, 0.06, 0.07),
        ),
    ]

    for fname, label, tint, snow, bg, sun_c, sun_e, sun_r, gnd in biome_specs:
        reset_scene()
        configure_cycles_render(samples=samples, width=720, height=540)
        setup_studio_lighting(bg_rgb=bg, sun_rgb=sun_c, sun_energy=sun_e, sun_rot=sun_r, ground_rgb=gnd)
        mat = build_rock_biome_material("RockMat", tint_rgb=tint, snow_gain=snow)
        positions = [(-4.1, 0.0, -0.15), (0.0, 0.35, -0.12), (4.2, -0.1, -0.12)]
        yaws = [0.35, -0.45, 0.75]
        for idx, (px, py, pz) in enumerate(positions):
            meshes = import_baked_for_studio(f"alpine_rock_{idx}.glb")
            for m in meshes:
                m.parent = None
                m.location = (px, py, pz)
                m.rotation_euler = (0.0, 0.0, yaws[idx])
                m.data.materials.clear()
                m.data.materials.append(mat)
        set_camera_look_at((0.0, -15.6, 5.0), (0.0, 0.0, 0.95), lens=42.0)
        tile_path = os.path.join(TILE_DIR, fname)
        bpy.context.scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append((tile_path, label))

    # Tile 5: Neutral Studio Close-Up of Rock 0 / 1 / 2 Strata & Crevice Detail
    reset_scene()
    configure_cycles_render(samples=samples, width=720, height=540)
    setup_studio_lighting(bg_rgb=(0.10, 0.11, 0.13), sun_rgb=(1.0, 0.98, 0.95), sun_energy=4.0, sun_rot=(0.72, 0.25, 0.55), ground_rgb=(0.16, 0.17, 0.19))
    mat_neut = build_rock_biome_material("RockNeutral", tint_rgb=(1.0, 1.0, 1.0), snow_gain=0.0)
    for idx, (px, yaw) in enumerate([(-4.0, 1.25), (0.0, 0.60), (4.1, -0.90)]):
        meshes = import_baked_for_studio(f"alpine_rock_{idx}.glb")
        for m in meshes:
            m.parent = None
            m.location = (px, 0.0, -0.10)
            m.rotation_euler = (0.0, 0.0, yaw)
            m.data.materials.clear()
            m.data.materials.append(mat_neut)
    set_camera_look_at((0.0, -14.8, 3.8), (0.0, 0.0, 0.90), lens=42.0)
    t5 = os.path.join(TILE_DIR, "rocks_neutral_closeup.png")
    bpy.context.scene.render.filepath = t5
    bpy.ops.render.render(write_still=True)
    tiles.append((t5, "Neutral Granite Detail — Rock 0 / 1 / 2 (1-DC Shared Atlas)"))

    # Tile 6: alpine_pine.glb (LOD0 Full Silhouette + 1.7m Trooper Clearance Reference Pole)
    # Tile 7: alpine_pine_lod1.glb (LOD1 Full Silhouette — same camera for parity)
    for fname, glb, label in [
        ("pine_lod0_full.png", "alpine_pine.glb", "alpine_pine.glb (LOD0) — Full Silhouette + 1.7m Ref"),
        ("pine_lod1_full.png", "alpine_pine_lod1.glb", "alpine_pine_lod1.glb (LOD1) — Distant Parity"),
    ]:
        reset_scene()
        configure_cycles_render(samples=samples, width=720, height=540)
        setup_studio_lighting(bg_rgb=(0.14, 0.21, 0.30), sun_rgb=(1.0, 0.96, 0.88), sun_energy=4.4, sun_rot=(0.75, 0.22, 0.58), ground_rgb=(0.24, 0.28, 0.24))
        mat_bark, mat_fol = build_pine_studio_materials()
        meshes = import_baked_for_studio(glb)
        for m in meshes:
            m.parent = None
            m.location = (0.0, 0.0, -0.05)
            m.data.materials.clear()
            if "canopy" in m.name.lower():
                m.data.materials.append(mat_fol)
            else:
                m.data.materials.append(mat_bark)
        # Subtle 1.70m trooper height reference bar at x=2.6m (shows >= 2.25m under-canopy walk clearance)
        bpy.ops.mesh.primitive_cylinder_add(radius=0.07, depth=1.70, location=(2.6, 0.0, 0.85))
        ref_bar = bpy.context.active_object
        rmat = bpy.data.materials.new("RefBar")
        rmat.use_nodes = True
        _find_principled(rmat).inputs["Base Color"].default_value = (0.95, 0.55, 0.12, 1.0)
        ref_bar.data.materials.append(rmat)

        set_camera_look_at((0.3, -19.5, 5.8), (0.2, 0.0, 5.5), lens=42.0)
        tp = os.path.join(TILE_DIR, fname)
        bpy.context.scene.render.filepath = tp
        bpy.ops.render.render(write_still=True)
        tiles.append((tp, label))

    # Tile 8: alpine_pine.glb Close-Up — Gnarled Root-Flare Trunk & Under-Canopy Clearance
    reset_scene()
    configure_cycles_render(samples=samples, width=720, height=540)
    setup_studio_lighting(bg_rgb=(0.12, 0.17, 0.23), sun_rgb=(1.0, 0.94, 0.84), sun_energy=4.6, sun_rot=(0.82, 0.18, 0.72), ground_rgb=(0.22, 0.25, 0.21))
    mat_bark, mat_fol = build_pine_studio_materials()
    meshes = import_baked_for_studio("alpine_pine.glb")
    for m in meshes:
        m.parent = None
        m.location = (0.0, 0.0, -0.02)
        m.data.materials.clear()
        if "canopy" in m.name.lower():
            m.data.materials.append(mat_fol)
        else:
            m.data.materials.append(mat_bark)
    set_camera_look_at((1.9, -4.9, 1.65), (0.0, 0.0, 1.35), lens=44.0)
    t8 = os.path.join(TILE_DIR, "pine_trunk_closeup.png")
    bpy.context.scene.render.filepath = t8
    bpy.ops.render.render(write_still=True)
    tiles.append((t8, "alpine_pine.glb Close-Up — Gnarled Root-Flare Trunk"))

    # Composite 2x4 contact sheet with sharp (argv-only, full XML escaping)
    compose_js = r"""
import sharp from "sharp";

const tiles = JSON.parse(process.argv[1]);
const outPath = process.argv[2];
const W = 720, H = 540, COLS = 4, ROWS = 2, PAD = 12, HEADER = 44;
const totalW = COLS * W + (COLS + 1) * PAD;
const totalH = HEADER + ROWS * H + (ROWS + 1) * PAD;

const esc = (s) => String(s)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const overlays = [];
const headerSvg = `<svg width="${totalW}" height="${HEADER}">
  <rect width="100%" height="100%" fill="#0c1118"/>
  <text x="18" y="29" font-family="Helvetica,Arial,sans-serif" font-size="18" font-weight="700" fill="#eef4fc">
    Starcrest v19.5 (STARCREST-157) — Meshy-7 Environment Rocks (4 Biomes) &amp; Gnarled Alpine Pines Studio Gate
  </text>
</svg>`;
overlays.push({ input: Buffer.from(headerSvg), left: 0, top: 0 });

for (let i = 0; i < tiles.length; i++) {
  const [imgPath, label] = tiles[i];
  const col = i % COLS;
  const row = Math.floor(i / COLS);
  const left = PAD + col * (W + PAD);
  const top = HEADER + PAD + row * (H + PAD);
  overlays.push({ input: imgPath, left, top });
  const barSvg = `<svg width="${W}" height="32">
    <rect width="100%" height="100%" fill="rgba(10,14,22,0.78)"/>
    <text x="12" y="21" font-family="Helvetica,Arial,sans-serif" font-size="14" font-weight="600" fill="#f0f6ff">${esc(label)}</text>
  </svg>`;
  overlays.push({ input: Buffer.from(barSvg), left, top: top + H - 32 });
}

await sharp({
  create: { width: totalW, height: totalH, channels: 3, background: { r: 12, g: 17, b: 24 } },
})
  .composite(overlays)
  .jpeg({ quality: 92 })
  .toFile(outPath);
console.log("Composed studio sheet:", outPath);
"""
    subprocess.run(
        ["node", "--input-type=module", "-e", compose_js, json.dumps(tiles), out_sheet],
        cwd=PROJECT_ROOT,
        check=True,
    )


def main():
    args = parse_args()
    if args.only:
        requested = [x.strip() for x in args.only.split(",") if x.strip()]
        unknown = [t for t in requested if t not in ALL_TARGETS]
        if unknown:
            raise SystemExit(f"Unknown --only target(s): {', '.join(unknown)}. Allowed: {', '.join(ALL_TARGETS)}")
        targets = requested
    else:
        targets = list(ALL_TARGETS)

    if not args.renders_only:
        if "rocks" in targets:
            build_rocks()
        if "pine" in targets:
            build_pines()

    if not args.skip_renders:
        render_studio_sheet(args.sheet, samples=args.samples)


if __name__ == "__main__":
    main()
