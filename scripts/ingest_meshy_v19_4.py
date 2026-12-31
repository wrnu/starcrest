"""
Starcrest v19.4 (STARCREST-156) — Phase 5 Blender 5.3.1 Ingest, Kitbash & Studio Sheet Pipeline

Builds all 7 v19.4 GLBs into assets_raw/baked_glb/:
  1. viewmodel_arms.glb    (Meshy gauntlet_right + gauntlet_left packed into 1 shared 3-tex atlas, 5 mats)
  2. deployable_turret.glb (Meshy deployable_turret split into DeployTurretBase + DeployTurretHead -> -Z)
  3. deployable_inv.glb    (Meshy kitbash from cached inventory_terminal, open -Z bay, exact collider fit)
  4. deployable_sensor.glb (Meshy deployable_sensor balanced around +Y spin axis, 2.05m tall)
  5. deployable_crate.glb  (Meshy deployable_crate, 0.92x0.64x0.68m, TacticalChassis + TacticalAccent)
  6. tactical_mine.glb     (Precision CAD Blender 5.3.1, 0 textures, DarkStructuralSteel + TacticalAccent)
  7. tactical_beacon.glb   (Precision CAD Blender 5.3.1, 0 textures, DarkStructuralSteel + TacticalAccent)

Renders two Cycles Metal studio contact sheets:
  - /tmp/starcrest-v19-4-gauntlets-studio.jpg   (2x3 1P 62-deg FOV with actual public/models/weapon_*.glb)
  - /tmp/starcrest-v19-4-deployables-studio.jpg (2x3 all 6 deployables in two-tone Chassis + TeamAccent)

Usage:
  /opt/homebrew/bin/blender --background --python scripts/ingest_meshy_v19_4.py -- \
    [--only viewmodel_arms,deployable_turret] \
    [--skip-renders] [--renders-only] [--samples 20]
"""

import argparse
import json
import math
import os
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
MODELS_DIR = os.path.join(PROJECT_ROOT, "public", "models")
TEX_CACHE_DIR = "/tmp/starcrest_v19_4_tex"
TILE_DIR = "/tmp/starcrest_v19_4_tiles"

os.makedirs(BAKED_DIR, exist_ok=True)
os.makedirs(TEX_CACHE_DIR, exist_ok=True)
os.makedirs(TILE_DIR, exist_ok=True)

ALL_TARGETS = [
    "viewmodel_arms",
    "deployable_turret",
    "deployable_inv",
    "deployable_sensor",
    "deployable_crate",
    "tactical_mine",
    "tactical_beacon",
]


def srgb_hex_to_linear(hex_int):
    r = ((hex_int >> 16) & 255) / 255.0
    g = ((hex_int >> 8) & 255) / 255.0
    b = (hex_int & 255) / 255.0

    def c(x):
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    return (c(r), c(g), c(b))


TEAM_PALETTE = {
    "crimson_talon": {
        "ArmorPrimary": srgb_hex_to_linear(0x3E4652),
        "ArmorFaction": srgb_hex_to_linear(0xD0262E),
        "ArmorTrim": srgb_hex_to_linear(0xD49E42),
        "VisorGlow": srgb_hex_to_linear(0xFFA828),
        "Accent": srgb_hex_to_linear(0xE04252),
        "AccentBright": srgb_hex_to_linear(0xFF7080),
    },
    "azure_spire": {
        "ArmorPrimary": srgb_hex_to_linear(0xE4ECF4),
        "ArmorFaction": srgb_hex_to_linear(0x1B6ED6),
        "ArmorTrim": srgb_hex_to_linear(0x2CB8D8),
        "VisorGlow": srgb_hex_to_linear(0x4CF0FF),
        "Accent": srgb_hex_to_linear(0x36A2FF),
        "AccentBright": srgb_hex_to_linear(0x62F0FF),
    },
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--only", default="")
    p.add_argument("--skip-renders", action="store_true")
    p.add_argument("--renders-only", action="store_true")
    p.add_argument("--gauntlets-only", action="store_true")
    p.add_argument("--gauntlets-sheet", default="/tmp/starcrest-v19-4-gauntlets-studio.jpg")
    p.add_argument("--deployables-sheet", default="/tmp/starcrest-v19-4-deployables-studio.jpg")
    p.add_argument("--samples", type=int, default=20)
    return p.parse_args(argv)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    return scene


def configure_cycles(scene, samples=20, width=880, height=560):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    if hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 4
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.refresh_devices()
        has_gpu = False
        for d in prefs.devices:
            if d.type == "METAL":
                d.use = True
                has_gpu = True
            else:
                d.use = False
        scene.cycles.device = "GPU" if has_gpu else "CPU"
    except Exception:
        scene.cycles.device = "CPU"


def make_empty(name, loc=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = Vector(loc)
    if parent is not None:
        obj.parent = parent
    return obj


def set_smooth_shading(mesh_data, smooth=True):
    mesh_data.polygons.foreach_set("use_smooth", [smooth] * len(mesh_data.polygons))


def ensure_uv_layer(mesh_obj, uv_box=None):
    me = mesh_obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active
    if uv_box is not None:
        u0, v0, u1, v1 = uv_box
        bm = bmesh.new()
        bm.from_mesh(me)
        uv_bm = bm.loops.layers.uv.verify()
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for lp in f.loops:
                co = lp.vert.co
                if az >= ax and az >= ay:
                    tu, tv = (co.x * 0.5 + 0.5) % 1.0, (co.y * 0.5 + 0.5) % 1.0
                elif ax >= ay:
                    tu, tv = (co.y * 0.5 + 0.5) % 1.0, (co.z * 0.5 + 0.5) % 1.0
                else:
                    tu, tv = (co.x * 0.5 + 0.5) % 1.0, (co.z * 0.5 + 0.5) % 1.0
                lp[uv_bm].uv = (u0 + tu * (u1 - u0), v0 + tv * (v1 - v0))
        bm.to_mesh(me)
        bm.free()
        me.update()
    return uv_layer


def assign_box_uv_to_bm(bm, scale=2.2, uv_box=None):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in f.loops:
            co = lp.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            if uv_box is not None:
                u0, v0, u1, v1 = uv_box
                u = u0 + (u % 1.0) * (u1 - u0)
                v = v0 + (v % 1.0) * (v1 - v0)
            else:
                # Keep UVs inside [0, 1] so KHR_mesh_quantization packs TEXCOORD_0 into Uint16 cleanly
                u = u % 1.0
                v = v % 1.0
            lp[uv_layer].uv = (u, v)


def bm_add_box(bm, size, center=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, bevel_segs=1):
    mat = (
        Matrix.Translation(Vector(center))
        @ Euler(rot, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    )
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    if bevel > 0.0:
        verts = res["verts"]
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=bevel_segs, affect="EDGES", clamp_overlap=True)
    return res["verts"]


def bm_add_cyl(bm, r1, r2, depth, segs=16, center=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, bevel_segs=1):
    mat = Matrix.Translation(Vector(center)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    res = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=mat
    )
    if bevel > 0.0:
        verts = res["verts"]
        edges = list({e for v in verts for e in v.link_edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.55})
        if edges:
            bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=bevel_segs, affect="EDGES", clamp_overlap=True)
    return res["verts"]


def bm_add_torus(bm, major_r, minor_r, maj_segs=24, min_segs=10, center=(0, 0, 0), rot=(0, 0, 0)):
    mat = Matrix.Translation(Vector(center)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    rings = []
    for i in range(maj_segs):
        theta = 2.0 * math.pi * i / maj_segs
        ct, st = math.cos(theta), math.sin(theta)
        ring = []
        for j in range(min_segs):
            phi = 2.0 * math.pi * j / min_segs
            r = major_r + minor_r * math.cos(phi)
            z = minor_r * math.sin(phi)
            p = mat @ Vector((r * ct, r * st, z))
            ring.append(bm.verts.new(p))
        rings.append(ring)
    for i in range(maj_segs):
        r0 = rings[i]
        r1 = rings[(i + 1) % maj_segs]
        for j in range(min_segs):
            jn = (j + 1) % min_segs
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)


def create_mesh_from_bmesh(name, bm, mat, loc=(0, 0, 0), parent=None, uv_scale=2.2, uv_box=None, smooth=True):
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    assign_box_uv_to_bm(bm, scale=uv_scale, uv_box=uv_box)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    set_smooth_shading(me, smooth)
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = Vector(loc)
    if parent is not None:
        obj.parent = parent
    return obj


def import_raw_meshy_joined(asset_key):
    raw_glb = os.path.join(RAW_MESHY_DIR, f"{asset_key}.glb")
    if not os.path.exists(raw_glb):
        raise FileNotFoundError(f"Missing raw Meshy GLB: {raw_glb}")
    bpy.ops.import_scene.gltf(filepath=raw_glb)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"Empty mesh list after importing {raw_glb}")
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.active_object
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in list(bpy.context.scene.objects):
        if o != obj:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj


def extract_meshy_pbr_arrays(src_mat, tag):
    """Return (alb_rgb [H,W,3] float32, nrm_rgba [H,W,4] float32, orm_rgba [H,W,4] float32)."""
    alb_img = nrm_img = orm_img = None
    if src_mat and src_mat.use_nodes and src_mat.node_tree:
        for nd in src_mat.node_tree.nodes:
            if nd.type != "TEX_IMAGE" or not nd.image:
                continue
            for lk in nd.outputs["Color"].links:
                if lk.to_node.type == "BSDF_PRINCIPLED" and lk.to_socket.name == "Base Color":
                    alb_img = nd.image
                elif lk.to_node.type == "NORMAL_MAP":
                    nrm_img = nd.image
                elif lk.to_node.type in ("SEPARATE_COLOR", "SEPARATE_RGB") or lk.to_socket.name in ("Metallic", "Roughness"):
                    orm_img = nd.image
        if alb_img is None or orm_img is None or nrm_img is None:
            for nd in src_mat.node_tree.nodes:
                if nd.type != "TEX_IMAGE" or not nd.image:
                    continue
                nm = nd.image.name.lower()
                if "normal" in nm and nrm_img is None:
                    nrm_img = nd.image
                elif alb_img is None and nd.image.colorspace_settings.name == "sRGB":
                    alb_img = nd.image
                elif orm_img is None and nd.image != nrm_img and nd.image != alb_img:
                    orm_img = nd.image
    if alb_img is None or nrm_img is None or orm_img is None:
        raise RuntimeError(f"[{tag}] Missing Meshy PBR images: alb={alb_img}, nrm={nrm_img}, orm={orm_img}")

    def read_img(im):
        w, h = im.size[0], im.size[1]
        buf = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(buf)
        return buf.reshape((h, w, 4))

    alb = np.clip(read_img(alb_img)[:, :, :3], 0.0, 1.0)
    nrm = np.clip(read_img(nrm_img), 0.0, 1.0)
    orm = np.clip(read_img(orm_img), 0.0, 1.0)
    return alb, nrm, orm


def resize_nearest_or_bilinear(arr, out_h, out_w):
    """Fast pure-numpy bilinear resize for [H, W, C] float32 arrays."""
    h, w, c = arr.shape
    if h == out_h and w == out_w:
        return arr.copy()
    ys = np.linspace(0, h - 1, out_h, dtype=np.float32)
    xs = np.linspace(0, w - 1, out_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, h - 1)
    x1 = np.minimum(x0 + 1, w - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = arr[y0][:, x0] * (1.0 - wx) + arr[y0][:, x1] * wx
    bot = arr[y1][:, x0] * (1.0 - wx) + arr[y1][:, x1] * wx
    return (top * (1.0 - wy) + bot * wy).astype(np.float32)


def save_np_png(arr_rgba, out_path, colorspace="sRGB"):
    h, w, c = arr_rgba.shape
    if c == 3:
        rgba = np.ones((h, w, 4), dtype=np.float32)
        rgba[:, :, :3] = arr_rgba
    else:
        rgba = arr_rgba.astype(np.float32)
    rgba = np.clip(rgba, 0.0, 1.0)
    im = bpy.data.images.new(os.path.basename(out_path), width=w, height=h, alpha=False)
    im.colorspace_settings.name = colorspace
    im.pixels.foreach_set(rgba.ravel())
    im.filepath_raw = out_path
    im.file_format = "PNG"
    im.save()
    bpy.data.images.remove(im)
    return out_path


def normalize_neutral_armor_albedo(alb_rgb, plate_thresh=0.22, lo_out=0.68, hi_out=0.95):
    """Normalize light-titanium armor plates to clean neutral tintable sRGB [lo_out..hi_out]."""
    orig_lum = 0.2126 * alb_rgb[:, :, 0] + 0.7152 * alb_rgb[:, :, 1] + 0.0722 * alb_rgb[:, :, 2]
    neutral = orig_lum[:, :, None] * 0.94 + alb_rgb * 0.06
    plate_mask = orig_lum >= plate_thresh
    p10 = float(np.percentile(orig_lum[plate_mask], 10)) if np.any(plate_mask) else plate_thresh
    p95 = max(p10 + 0.10, float(np.percentile(orig_lum[plate_mask], 95)) if np.any(plate_mask) else 0.88)

    t_low = np.clip(orig_lum / max(p10, 1e-4), 0.0, 1.0)
    t_hi = np.clip((orig_lum - p10) / (p95 - p10), 0.0, 1.0)
    t_top = np.clip((orig_lum - p95) / max(1.0 - p95, 1e-4), 0.0, 1.0)
    target_lum = np.where(
        orig_lum < p10,
        0.30 + (lo_out - 0.30) * (t_low ** 0.85),
        np.where(orig_lum <= p95, lo_out + (hi_out - lo_out) * (t_hi ** 0.90), hi_out + 0.03 * t_top),
    )
    norm_rgb = np.clip(neutral * (target_lum / np.maximum(orig_lum, 1e-4))[:, :, None], 0.0, 1.0)
    norm_rgb = np.where(orig_lum[:, :, None] < 0.02, 0.34, norm_rgb)
    return norm_rgb, orig_lum, p95


def make_pbr_tex_material(name, img_alb, img_nrm, img_orm, roughness_mult=1.0, metallic_mult=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness_mult
    bsdf.inputs["Metallic"].default_value = metallic_mult
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    t_alb = nt.nodes.new("ShaderNodeTexImage")
    t_alb.image = img_alb
    nt.links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])

    t_orm = nt.nodes.new("ShaderNodeTexImage")
    t_orm.image = img_orm
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(t_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    grp_name = "glTF Material Output"
    ng = bpy.data.node_groups.get(grp_name)
    if ng is None:
        ng = bpy.data.node_groups.new(grp_name, "ShaderNodeTree")
        ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gnode = nt.nodes.new("ShaderNodeGroup")
    gnode.node_tree = ng
    nt.links.new(sep.outputs["Red"], gnode.inputs["Occlusion"])

    t_nrm = nt.nodes.new("ShaderNodeTexImage")
    t_nrm.image = img_nrm
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 1.0
    nt.links.new(t_nrm.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def make_solid_material(name, base_color, roughness=0.45, metallic=0.20, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def find_bright_neutral_uv_patch(alb_rgb):
    """Find a clean uniform bright UV patch on an albedo atlas for procedural accent accents."""
    h, w, _ = alb_rgb.shape
    lum = 0.2126 * alb_rgb[:, :, 0] + 0.7152 * alb_rgb[:, :, 1] + 0.0722 * alb_rgb[:, :, 2]
    grid = 24
    pw, ph = max(4, w // (grid * 2)), max(4, h // (grid * 2))
    best_score, best_uv = 1e9, (0.5, 0.5)
    for gy in range(1, grid - 1):
        for gx in range(1, grid - 1):
            cy, cx = int((gy + 0.5) * h / grid), int((gx + 0.5) * w / grid)
            patch = lum[max(0, cy - ph) : min(h, cy + ph), max(0, cx - pw) : min(w, cx + pw)]
            if patch.size == 0 or float(patch.min()) < 0.55:
                continue
            score = abs(float(patch.mean()) - 0.88) * 3.0 + float(patch.std()) * 8.0
            if score < best_score:
                best_score, best_uv = score, (cx / w, cy / h)
    pad = 0.015
    return (
        max(0.01, best_uv[0] - pad),
        max(0.01, best_uv[1] - pad),
        min(0.99, best_uv[0] + pad),
        min(0.99, best_uv[1] + pad),
    )


def sample_poly_orig_lum(me, orig_lum):
    """Compute average original albedo luminance per polygon using UV0."""
    h, w = orig_lum.shape
    uv_layer = me.uv_layers.active.data
    res = np.zeros(len(me.polygons), dtype=np.float32)
    for i, poly in enumerate(me.polygons):
        us = []
        vs = []
        for li in poly.loop_indices:
            uv = uv_layer[li].uv
            us.append(uv.x % 1.0)
            vs.append(uv.y % 1.0)
        u = float(np.mean(us))
        v = float(np.mean(vs))
        px = min(w - 1, max(0, int(u * w)))
        py = min(h - 1, max(0, int(v * h)))
        res[i] = orig_lum[py, px]
    return res


def export_baked_glb(asset_key, raw_tris=0):
    out_glb = os.path.join(BAKED_DIR, f"{asset_key}.glb")
    bpy.context.view_layer.update()
    final_tris = 0
    mn_all = Vector((1e9, 1e9, 1e9))
    mx_all = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            final_tris += sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
            mw = o.matrix_world
            for v in o.data.vertices:
                p = mw @ v.co
                mn_all.x = min(mn_all.x, p.x)
                mn_all.y = min(mn_all.y, p.y)
                mn_all.z = min(mn_all.z, p.z)
                mx_all.x = max(mx_all.x, p.x)
                mx_all.y = max(mx_all.y, p.y)
                mx_all.z = max(mx_all.z, p.z)

    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=(asset_key not in ("tactical_mine", "tactical_beacon")),
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    gl_min = (mn_all.x, mn_all.z, -mx_all.y)
    gl_max = (mx_all.x, mx_all.z, -mn_all.y)
    print(
        f"[ingest] {asset_key:<20} tris={final_tris:>5} (raw={raw_tris:>5}) "
        f"glTF X=[{gl_min[0]:+.3f},{gl_max[0]:+.3f}] Y=[{gl_min[1]:+.3f},{gl_max[1]:+.3f}] Z=[{gl_min[2]:+.3f},{gl_max[2]:+.3f}] "
        f"out={(os.path.getsize(out_glb)/1024):.1f} KB",
        flush=True,
    )
    return out_glb


# =============================================================================
# 1. VIEWMODEL ARMS (Dual Meshy Gauntlets -> 1 Shared 3-Texture Atlas, 5 Mats)
# =============================================================================

def build_viewmodel_arms():
    # Step A: Extract & normalize both raw arms' PBR textures first
    reset_scene()
    obj_r = import_raw_meshy_joined("gauntlet_right")
    alb_r, nrm_r, orm_r = extract_meshy_pbr_arrays(obj_r.data.materials[0], "gauntlet_right")
    norm_r, lum_r, p95_r = normalize_neutral_armor_albedo(alb_r, plate_thresh=0.22, lo_out=0.68, hi_out=0.95)
    # Build crevice AO into ORM R channel
    crev_r = np.clip(0.58 + 0.42 * np.clip(lum_r / max(p95_r, 0.2), 0.0, 1.0), 0.56, 1.0)
    orm_r[:, :, 0] = np.clip(orm_r[:, :, 0] * 0.55 + crev_r * 0.45, 0.50, 1.0)
    orm_r[:, :, 1] = np.clip(orm_r[:, :, 1], 0.24, 0.76)
    orm_r[:, :, 2] = np.clip(orm_r[:, :, 2], 0.16, 0.74)
    orm_r[:, :, 3] = 1.0

    reset_scene()
    obj_l = import_raw_meshy_joined("gauntlet_left")
    alb_l, nrm_l, orm_l = extract_meshy_pbr_arrays(obj_l.data.materials[0], "gauntlet_left")
    norm_l, lum_l, p95_l = normalize_neutral_armor_albedo(alb_l, plate_thresh=0.22, lo_out=0.68, hi_out=0.95)
    crev_l = np.clip(0.58 + 0.42 * np.clip(lum_l / max(p95_l, 0.2), 0.0, 1.0), 0.56, 1.0)
    orm_l[:, :, 0] = np.clip(orm_l[:, :, 0] * 0.55 + crev_l * 0.45, 0.50, 1.0)
    orm_l[:, :, 1] = np.clip(orm_l[:, :, 1], 0.24, 0.76)
    orm_l[:, :, 2] = np.clip(orm_l[:, :, 2], 0.16, 0.74)
    orm_l[:, :, 3] = 1.0

    # Pack into ONE shared dual-arm atlas (U in [0..0.5] = right arm, U in [0.5..1.0] = left arm)
    alb_atlas = np.concatenate(
        [resize_nearest_or_bilinear(norm_r, 1024, 512), resize_nearest_or_bilinear(norm_l, 1024, 512)],
        axis=1,
    )
    # Note: mirroring right arm flips tangent-space X/Y subtly; Meshy normals are gentle panel bevels,
    # keeping tangent-space R flipped on mirrored half preserves panel bevel lighting cleanly!
    nrm_r_mir = nrm_r.copy()
    nrm_r_mir[:, :, 0] = 1.0 - nrm_r_mir[:, :, 0]
    nrm_atlas = np.concatenate(
        [resize_nearest_or_bilinear(nrm_r_mir, 512, 256), resize_nearest_or_bilinear(nrm_l, 512, 256)],
        axis=1,
    )
    orm_atlas = np.concatenate(
        [resize_nearest_or_bilinear(orm_r, 512, 256), resize_nearest_or_bilinear(orm_l, 512, 256)],
        axis=1,
    )

    alb_path = save_np_png(alb_atlas, os.path.join(TEX_CACHE_DIR, "viewmodel_arms_albedo.png"), "sRGB")
    nrm_path = save_np_png(nrm_atlas, os.path.join(TEX_CACHE_DIR, "viewmodel_arms_normal.png"), "Non-Color")
    orm_path = save_np_png(orm_atlas, os.path.join(TEX_CACHE_DIR, "viewmodel_arms_orm.png"), "Non-Color")

    # Step B: Build fresh scene, import both gauntlets, orient & align to exact 1P weapon grips
    reset_scene()
    img_alb = bpy.data.images.load(alb_path)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path)
    img_orm.colorspace_settings.name = "Non-Color"

    mat_primary = make_pbr_tex_material("ArmorPrimary", img_alb, img_nrm, img_orm)
    mat_faction = make_pbr_tex_material("ArmorFaction", img_alb, img_nrm, img_orm)
    mat_trim = make_solid_material("ArmorTrim", (0.76, 0.78, 0.82), roughness=0.28, metallic=0.82)
    mat_carbon = make_solid_material("CarbonUndersuit", (0.14, 0.16, 0.19), roughness=0.82, metallic=0.10)
    mat_visor = make_solid_material(
        "VisorGlow", (0.92, 0.96, 1.0), roughness=0.05, metallic=0.65, emission=(0.55, 0.90, 1.0), emission_strength=2.4
    )
    all_mats = [mat_primary, mat_faction, mat_trim, mat_carbon, mat_visor]

    # --- RIGHT TRIGGER GAUNTLET ---
    r_glb = os.path.join(RAW_MESHY_DIR, "gauntlet_right.glb")
    bpy.ops.import_scene.gltf(filepath=r_glb)
    r_meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not r_meshes:
        raise RuntimeError(f"No meshes imported from {r_glb}")
    bpy.ops.object.select_all(action="DESELECT")
    for m in r_meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = r_meshes[0]
    if len(r_meshes) > 1:
        bpy.ops.object.join()
    r_obj = bpy.context.active_object
    r_obj.name = "GauntletRight"
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in list(bpy.context.scene.objects):
        if o != r_obj:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    raw_tris_r = sum(max(0, len(p.vertices) - 2) for p in r_obj.data.polygons)

    # Sample original luminance BEFORE UV remap
    poly_lum_r = sample_poly_orig_lum(r_obj.data, lum_r)

    # Mirror raw Y -> -Y to convert left-sculpted raw mesh into exact anatomical RIGHT hand,
    # then flip face winding so normals point strictly outward!
    bm = bmesh.new()
    bm.from_mesh(r_obj.data)
    for v in bm.verts:
        v.co.y = -v.co.y
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(r_obj.data)
    bm.free()

    # Rotate -90 deg around Z: raw fingers (-X) -> Blender +Y (forward), raw palm (-Y) -> Blender -X (inward), thumb (+Z) -> +Z
    r_obj.data.transform(Matrix.Rotation(-math.pi * 0.5, 4, "Z"))
    # Measure raw axis along +Y (fingers at max_y, elbow at min_y)
    rvs = [v.co for v in r_obj.data.vertices]
    r_mn = Vector((min(v.x for v in rvs), min(v.y for v in rvs), min(v.z for v in rvs)))
    r_mx = Vector((max(v.x for v in rvs), max(v.y for v in rvs), max(v.z for v in rvs)))
    r_len = r_mx.y - r_mn.y
    # Target forearm+hand length 0.48m so armored bracer exits cleanly off bottom-right (zero visible elbow stump!)
    r_scale = 0.48 / max(r_len, 1e-4)
    # Pivot right at the curled palm/grip cavity (~76% from elbow to fingertip, z at raw palm ctr -0.31)
    r_grip_raw = Vector((
        (r_mn.x + r_mx.x) * 0.5 + 0.06,
        r_mn.y + r_len * 0.76,
        -0.31,
    ))
    for v in r_obj.data.vertices:
        v.co = (v.co - r_grip_raw) * r_scale

    # Raw forearm bends +21.6 deg UP toward elbow; rotX(+0.74 rad = +42 deg) cancels that bend and
    # sweeps the armored bracer smoothly down-back-right off the bottom-right viewport edge while
    # snugging the right trigger hand directly onto the pistol grip/trigger at (0.010, -0.036, -0.102)!
    r_pose = (
        Matrix.Translation(Vector((0.010, -0.036, -0.102)))
        @ Euler((0.74, -0.08, 0.24), "XYZ").to_matrix().to_4x4()
    )
    # Store local pre-pose Y/X/Z per poly for clean anatomical material partitioning
    poly_local_r = [p.center.copy() for p in r_obj.data.polygons]
    r_obj.data.transform(r_pose)
    r_obj.data.update()

    # Remap UVs to left half of shared atlas U in [0.002, 0.498]
    uv_r = r_obj.data.uv_layers.active.data
    for lp in uv_r:
        lp.uv.x = 0.002 + (lp.uv.x % 1.0) * 0.496
        lp.uv.y = 0.002 + (lp.uv.y % 1.0) * 0.996

    # Partition right gauntlet into ArmorPrimary(0), ArmorFaction(1), ArmorTrim(2), CarbonUndersuit(3), VisorGlow(4)
    r_obj.data.materials.clear()
    for m in all_mats:
        r_obj.data.materials.append(m)
    for i, poly in enumerate(r_obj.data.polygons):
        c = poly_local_r[i]  # c.y > 0 = fingers, c.y ~ 0 = palm, c.y < -0.08 = forearm bracer; c.x > 0 = outer-right
        lum = float(poly_lum_r[i])
        if lum < 0.25 or c.y > 0.015:
            # Articulated glove fingers, palm pad & dark wrist servo joint
            if c.y > -0.015 and c.y < 0.032 and c.x > 0.018 and c.z > 0.012 and lum >= 0.30:
                poly.material_index = 2  # ArmorTrim knuckle guard
            else:
                poly.material_index = 3  # CarbonUndersuit
        elif -0.085 <= c.y <= -0.048:
            # Wrist servo collar cuff
            poly.material_index = 2 if c.z > -0.005 else 1
        elif c.y > -0.048:
            # Backhand armored plate -> ArmorFaction
            poly.material_index = 1 if c.x > 0.004 else 0
        else:
            # Forearm bracer: raised outer-right armor vane -> ArmorFaction, main shell -> ArmorPrimary
            if c.x > 0.022 and c.z > -0.018:
                poly.material_index = 1  # ArmorFaction outer bracer vane
            elif c.z > 0.036 and c.y < -0.14:
                poly.material_index = 2  # ArmorTrim upper clasp ridge
            else:
                poly.material_index = 0  # ArmorPrimary

    # --- LEFT FOREGRIP SUPPORT GAUNTLET ---
    before_objs = set(bpy.context.scene.objects)
    l_glb = os.path.join(RAW_MESHY_DIR, "gauntlet_left.glb")
    bpy.ops.import_scene.gltf(filepath=l_glb)
    new_objs = [o for o in bpy.context.scene.objects if o not in before_objs]
    l_meshes = [o for o in new_objs if o.type == "MESH"]
    if not l_meshes:
        raise RuntimeError(f"No meshes imported from {l_glb}")
    bpy.ops.object.select_all(action="DESELECT")
    for m in l_meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = l_meshes[0]
    if len(l_meshes) > 1:
        bpy.ops.object.join()
    l_obj = bpy.context.active_object
    l_obj.name = "GauntletLeft"
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in new_objs:
        if o != l_obj and o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    raw_tris_l = sum(max(0, len(p.vertices) - 2) for p in l_obj.data.polygons)

    poly_lum_l = sample_poly_orig_lum(l_obj.data, lum_l)

    # Rotate 180 deg around Z: raw fingers (-Y) -> Blender +Y (forward), raw elbow (+Y) -> -Y, palm (+Z) -> +Z (cupped upward!), thumb (+X) -> -X (left side of barrel!)
    l_obj.data.transform(Matrix.Rotation(math.pi, 4, "Z"))
    lvs = [v.co for v in l_obj.data.vertices]
    l_mn = Vector((min(v.x for v in lvs), min(v.y for v in lvs), min(v.z for v in lvs)))
    l_mx = Vector((max(v.x for v in lvs), max(v.y for v in lvs), max(v.z for v in lvs)))
    l_len = l_mx.y - l_mn.y
    # Target forearm+hand length 0.51m so armored bracer sweeps cleanly off bottom-left (zero visible elbow stump!)
    l_scale = 0.51 / max(l_len, 1e-4)
    # Pivot right at the cupped palm cavity (~76% from elbow to fingertip, z at raw palm ctr -0.22)
    l_grip_raw = Vector((
        (l_mn.x + l_mx.x) * 0.5,
        l_mn.y + l_len * 0.76,
        -0.22,
    ))
    for v in l_obj.data.vertices:
        v.co = (v.co - l_grip_raw) * l_scale

    # Smoothly straighten the raw Meshy upward elbow curve (y < -0.07) so the left forearm bracer
    # forms a sleek straight anatomical sweep back-down-left toward the player's left shoulder
    # instead of plunging vertically downward below the foregrip during [I] Weapon Inspect!
    for v in l_obj.data.vertices:
        if v.co.y < -0.07:
            t = -0.07 - v.co.y
            v.co.z -= 0.52 * (t ** 1.25)

    # Palm cup cradled under foregrip at (-0.024, +0.214, -0.080), forearm bracer sweeping in a sleek
    # natural diagonal back-down-left toward (-0.145, -0.075, -0.175) (~16 deg down, ~20 deg left)
    # so both 1P 62-deg FOV and [I] Weapon Inspect show an authentic ergonomic forearm sweep!
    l_pose = (
        Matrix.Translation(Vector((-0.024, 0.214, -0.080)))
        @ Euler((0.28, 0.12, -0.32), "XYZ").to_matrix().to_4x4()
    )
    poly_local_l = [p.center.copy() for p in l_obj.data.polygons]
    l_obj.data.transform(l_pose)
    l_obj.data.update()

    # Remap UVs to right half of shared atlas U in [0.502, 0.998]
    l_obj.data.uv_layers.active.name = r_obj.data.uv_layers.active.name
    uv_l = l_obj.data.uv_layers.active.data
    for lp in uv_l:
        lp.uv.x = 0.502 + (lp.uv.x % 1.0) * 0.496
        lp.uv.y = 0.002 + (lp.uv.y % 1.0) * 0.996

    l_obj.data.materials.clear()
    for m in all_mats:
        l_obj.data.materials.append(m)
    for i, poly in enumerate(l_obj.data.polygons):
        c = poly_local_l[i]  # c.y > 0 = fingers, c.y ~ 0 = palm, c.y < -0.08 = forearm; c.x < 0 = outer-left
        lum = float(poly_lum_l[i])
        if lum < 0.25 or c.y > 0.012:
            if c.y > -0.030 and c.y < 0.025 and c.x < -0.022 and lum >= 0.30:
                poly.material_index = 2  # ArmorTrim outer knuckle guard
            else:
                poly.material_index = 3  # CarbonUndersuit
        elif -0.085 <= c.y <= -0.045:
            poly.material_index = 2 if c.z > 0.0 else 1
        elif c.y > -0.045:
            poly.material_index = 1 if c.x < -0.006 else 0
        else:
            if c.x < -0.020 and c.z > -0.015:
                poly.material_index = 1  # ArmorFaction outer left bracer shield vane
            elif c.z > 0.025 and -0.17 <= c.y <= -0.085 and c.x > -0.018:
                poly.material_index = 2  # ArmorTrim bezel surround around wrist telemetry
            else:
                poly.material_index = 0  # ArmorPrimary

    # Add crisp recessed left-wrist tactical telemetry screen (VisorGlow) angled toward 1P camera!
    bm_vis = bmesh.new()
    # Positioned on upper-inner left forearm cuff in local space (matching straightened forearm), then transformed by l_pose
    bm_add_box(bm_vis, (0.028, 0.058, 0.009), (0.014, -0.145, 0.022), rot=(-0.08, 0.25, 0.0), bevel=0.002)
    bm_add_box(bm_vis, (0.010, 0.014, 0.008), (0.026, -0.108, 0.018), rot=(-0.08, 0.32, 0.0), bevel=0.001)
    for v in bm_vis.verts:
        v.co = l_pose @ v.co
    vis_obj = create_mesh_from_bmesh("LeftWristTelemetry", bm_vis, mat_visor, uv_scale=8.0, smooth=False)
    vis_obj.data.uv_layers.active.name = r_obj.data.uv_layers.active.name

    # Join right arm + left arm + telemetry strip into single clean ViewmodelArmsMesh under ViewmodelArmsRoot
    bpy.ops.object.select_all(action="DESELECT")
    r_obj.select_set(True)
    l_obj.select_set(True)
    vis_obj.select_set(True)
    bpy.context.view_layer.objects.active = r_obj
    bpy.ops.object.join()
    arms_obj = bpy.context.active_object
    arms_obj.name = "ViewmodelArmsMesh"
    arms_obj.data.name = "ViewmodelArmsMesh"
    while len(arms_obj.data.uv_layers) > 1:
        arms_obj.data.uv_layers.remove(arms_obj.data.uv_layers[-1])

    # Sightline & envelope safety verification (in glTF coordinates: X=x, Y=z, Z=-y)
    # Clamp any outlier fingertip/elbow vertices strictly within spec envelope:
    # X in [-0.36, +0.22], glTF Y (Blender Z) in [-0.32, -0.02], glTF Z (-Blender Y) in [-0.30, +0.44]
    clipped_sight = 0
    for v in arms_obj.data.vertices:
        gx, gy, gz = v.co.x, v.co.z, -v.co.y
        if -0.045 <= gx <= 0.045 and gz < -0.24 and gy > -0.025:
            v.co.z = -0.025
            clipped_sight += 1
        # Keep strictly inside overall envelope
        v.co.x = max(-0.355, min(0.215, v.co.x))
        v.co.z = max(-0.315, min(-0.022, v.co.z))
        v.co.y = max(-0.435, min(0.295, v.co.y))
    arms_obj.data.update()
    if clipped_sight > 0:
        print(f"  [viewmodel_arms] clamped {clipped_sight} sightline-corridor vertices below Y=-0.025")

    root = make_empty("ViewmodelArmsRoot", (0, 0, 0))
    arms_obj.parent = root
    export_baked_glb("viewmodel_arms", raw_tris_r + raw_tris_l)


# =============================================================================
# 2. DEPLOYABLE TURRET (Split DeployTurretBase + DeployTurretHead -> -Z glTF)
# =============================================================================

def build_deployable_turret():
    reset_scene()
    obj = import_raw_meshy_joined("deployable_turret")
    raw_tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
    alb, nrm, orm = extract_meshy_pbr_arrays(obj.data.materials[0], "deployable_turret")

    # Save rich gunmetal/titanium albedo for Chassis + bright normalized neutral albedo for Accent?
    # Spec: "All 4 primitives share ONE single 3-texture KTX2 atlas (albedo + normal + orm)!"
    # Normalize the turret's bright plates to clean neutral titanium [0.64..0.94] so BOTH TacticalChassis
    # (untinted 0xffffff -> crisp metallic titanium/dark gunmetal!) AND TacticalAccent (tinted Crimson/Azure!)
    # look razor-sharp on the exact same 3-texture atlas!
    norm_alb, orig_lum, p95 = normalize_neutral_armor_albedo(alb, plate_thresh=0.22, lo_out=0.64, hi_out=0.94)
    # Deepen dark mechanical recesses slightly so Chassis reads rich metallic gunmetal+titanium contrast
    dark_mask = orig_lum < 0.28
    chassis_alb = norm_alb.copy()
    chassis_alb[dark_mask] *= 0.72
    crev = np.clip(0.56 + 0.44 * np.clip(orig_lum / max(p95, 0.2), 0.0, 1.0), 0.52, 1.0)
    orm[:, :, 0] = np.clip(orm[:, :, 0] * 0.55 + crev * 0.45, 0.48, 1.0)
    orm[:, :, 1] = np.clip(orm[:, :, 1], 0.26, 0.72)
    orm[:, :, 2] = np.clip(orm[:, :, 2], 0.28, 0.86)
    orm[:, :, 3] = 1.0

    alb_path = save_np_png(chassis_alb, os.path.join(TEX_CACHE_DIR, "deployable_turret_albedo.png"), "sRGB")
    nrm_path = save_np_png(nrm, os.path.join(TEX_CACHE_DIR, "deployable_turret_normal.png"), "Non-Color")
    orm_path = save_np_png(orm, os.path.join(TEX_CACHE_DIR, "deployable_turret_orm.png"), "Non-Color")

    img_alb = bpy.data.images.load(alb_path)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path)
    img_orm.colorspace_settings.name = "Non-Color"

    mat_chassis = make_pbr_tex_material("TacticalChassis", img_alb, img_nrm, img_orm)
    mat_accent = make_pbr_tex_material("TacticalAccent", img_alb, img_nrm, img_orm)

    # Rotate 180 deg around Blender Z so barrels point strictly +Y Blender (= -Z glTF!)
    obj.data.transform(Matrix.Rotation(math.pi, 4, "Z"))
    obj.data.update()

    # Locate exact gimbal neck center around raw Z in [0.18, 0.30]
    neck_pts = [v.co for v in obj.data.vertices if 0.18 <= v.co.z <= 0.30]
    neck_cx = float(np.mean([p.x for p in neck_pts]))
    neck_cy = float(np.mean([p.y for p in neck_pts]))
    split_z = 0.245

    # Shift XY so gimbal neck sits strictly at (0, 0) for concentric yaw rotation!
    for v in obj.data.vertices:
        v.co.x -= neck_cx
        v.co.y -= neck_cy
    obj.data.update()

    def build_half(name, keep_above):
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(
            bm,
            geom=geom,
            plane_co=Vector((0.0, 0.0, split_z)),
            plane_no=Vector((0.0, 0.0, 1.0)),
            clear_inner=keep_above,
            clear_outer=not keep_above,
        )
        # Fill any open neck cut boundary loop cleanly
        open_edges = [e for e in bm.edges if e.is_boundary]
        if open_edges:
            bmesh.ops.contextual_create(bm, geom=open_edges)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.validate(verbose=False)
        set_smooth_shading(me, True)
        me.materials.append(mat_chassis)
        me.materials.append(mat_accent)
        o = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(o)
        return o

    base_obj = build_half("DeployTurretBase", keep_above=False)
    head_obj = build_half("DeployTurretHead", keep_above=True)
    bpy.data.objects.remove(obj, do_unlink=True)

    # Scale DeployTurretBase: grounded at Z=0.0, height=1.18m, X/Y strictly within [-0.60, +0.60]
    bvs = [v.co for v in base_obj.data.vertices]
    b_zmin, b_zmax = min(v.z for v in bvs), max(v.z for v in bvs)
    b_rmax_x = max(abs(v.x) for v in bvs)
    b_rmax_y = max(abs(v.y) for v in bvs)
    b_sxy = 0.60 / max(b_rmax_x, b_rmax_y, 1e-4)
    b_sz = 1.18 / max(b_zmax - b_zmin, 1e-4)
    for v in base_obj.data.vertices:
        v.co.x *= b_sxy
        v.co.y *= b_sxy
        v.co.z = (v.co.z - b_zmin) * b_sz
    base_obj.data.update()

    # Scale DeployTurretHead: centered at gimbal pivot (0,0,0), barrels extending along +Y Blender (-Z glTF) to y=+1.24m!
    hvs = [v.co for v in head_obj.data.vertices]
    h_zmin, h_zmax = min(v.z for v in hvs), max(v.z for v in hvs)
    h_ymax = max(v.y for v in hvs)  # barrel tips
    # Uniform-ish scaling anchored at gimbal neck (0, 0, h_zmin)
    h_sy = 1.24 / max(h_ymax, 1e-4)
    h_sx = min(h_sy * 0.96, 0.44 / max(max(abs(v.x) for v in hvs), 1e-4))
    h_sz = 0.64 / max(h_zmax - h_zmin, 1e-4)
    for v in head_obj.data.vertices:
        v.co.x *= h_sx
        v.co.y *= h_sy
        # Seat bottom of head neck at z = -0.09 (meets 1.18m collar cleanly when instanced at y + 1.25m!)
        v.co.z = (v.co.z - h_zmin) * h_sz - 0.09
    head_obj.data.update()

    # Partition faces cleanly into TacticalChassis (0) + TacticalAccent (1)
    b_lums = sample_poly_orig_lum(base_obj.data, orig_lum)
    for i, poly in enumerate(base_obj.data.polygons):
        c = poly.center
        # Highlight upper leg shin armor plates & top gimbal collar band in TacticalAccent
        if (0.96 <= c.z <= 1.14 and b_lums[i] >= 0.34) or (0.36 <= c.z <= 0.72 and math.hypot(c.x, c.y) > 0.24 and b_lums[i] >= 0.45):
            poly.material_index = 1
        else:
            poly.material_index = 0

    h_lums = sample_poly_orig_lum(head_obj.data, orig_lum)
    for i, poly in enumerate(head_obj.data.polygons):
        c = poly.center
        # Highlight outer armored cheek stripes + top optic visor housing while keeping core & rear housing dark titanium
        if (abs(c.x) > 0.21 and -0.12 <= c.y <= 0.36 and 0.06 <= c.z <= 0.26 and h_lums[i] >= 0.36) or (c.z > 0.37 and abs(c.x) <= 0.16 and c.y > 0.02 and h_lums[i] >= 0.30):
            poly.material_index = 1
        else:
            poly.material_index = 0

    root = make_empty("DeployableTurretRoot", (0, 0, 0))
    base_obj.parent = root
    head_obj.parent = root
    export_baked_glb("deployable_turret", raw_tris)


# =============================================================================
# 3. DEPLOYABLE INV (Meshy Kitbash from cached inventory_terminal, 0 Credits)
# =============================================================================

def build_deployable_inv():
    reset_scene()
    obj = import_raw_meshy_joined("inventory_terminal")
    raw_tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
    alb, nrm, orm = extract_meshy_pbr_arrays(obj.data.materials[0], "inventory_terminal")

    # Brighten slightly on neutral highlights while keeping dark armored gantry contrast,
    # and carve a bright neutral UV corner patch for TacticalAccent holo/capacitor strips!
    alb_mod = np.clip(alb * 1.15, 0.0, 1.0)
    # Paint a clean bright neutral tile in bottom-left 16x16 corner? No — avoid corrupting existing UVs;
    # instead find/normalize a bright patch or keep TacticalAccent on the same atlas with clean bright UVs.
    # Actually, let's check if the top-right 32x32 of inventory_terminal is unused, or better:
    # check UV coverage or brighten TacticalAccent via vertex/UV mapping to the brightest existing patch!
    norm_alb, orig_lum, _ = normalize_neutral_armor_albedo(alb, plate_thresh=0.16, lo_out=0.62, hi_out=0.92)
    # Blend: keep rich dark titanium on Chassis while lifting bright panels enough for TacticalAccent
    final_alb = np.clip(alb * 0.45 + norm_alb * 0.55, 0.0, 1.0)
    uv_bright = find_bright_neutral_uv_patch(final_alb)
    orm[:, :, 1] = np.clip(orm[:, :, 1], 0.28, 0.72)
    orm[:, :, 2] = np.clip(orm[:, :, 2], 0.26, 0.84)
    orm[:, :, 3] = 1.0

    alb_path = save_np_png(final_alb, os.path.join(TEX_CACHE_DIR, "deployable_inv_albedo.png"), "sRGB")
    nrm_path = save_np_png(nrm, os.path.join(TEX_CACHE_DIR, "deployable_inv_normal.png"), "Non-Color")
    orm_path = save_np_png(orm, os.path.join(TEX_CACHE_DIR, "deployable_inv_orm.png"), "Non-Color")

    img_alb = bpy.data.images.load(alb_path)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path)
    img_orm.colorspace_settings.name = "Non-Color"

    mat_chassis = make_pbr_tex_material("TacticalChassis", img_alb, img_nrm, img_orm)
    mat_accent = make_pbr_tex_material("TacticalAccent", img_alb, img_nrm, img_orm)

    # Rotate 180 deg around Z: solid back gantry -> -Y Blender (+Z glTF!), open front bay -> +Y Blender (-Z glTF!)
    obj.data.transform(Matrix.Rotation(math.pi, 4, "Z"))
    vs = [v.co for v in obj.data.vertices]
    mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    z_split_raw = mn.z + (mx.z - mn.z) * 0.24  # top of octagonal deck pad in raw mesh

    # Smoothly map:
    # - Pad (z <= z_split_raw): X,Y into radius <= 1.42m, Z into [0.00, 0.175m] (exact smooth step-up <= 0.18m!)
    # - Upper gantry & pylons (z > z_split_raw): X into [-1.18, +1.18], Y_bld into [-0.98, -0.05] (= Z_gltf [+0.05, +0.98]!)
    #   so front bay (Z_gltf < 0.0 / Y_bld > 0.0) has ZERO upper geometry!
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5
    sx_pad = 1.40 / max((mx.x - mn.x) * 0.5, 1e-4)
    sy_pad = 1.40 / max((mx.y - mn.y) * 0.5, 1e-4)

    upper_pts = [v for v in vs if v.z > z_split_raw]
    u_xmin, u_xmax = min(v.x for v in upper_pts), max(v.x for v in upper_pts)
    u_ymin, u_ymax = min(v.y for v in upper_pts), max(v.y for v in upper_pts)
    u_cx = (u_xmin + u_xmax) * 0.5

    for v in obj.data.vertices:
        if v.co.z <= z_split_raw:
            t_z = (v.co.z - mn.z) / max(z_split_raw - mn.z, 1e-4)
            v.co.x = (v.co.x - cx) * sx_pad
            v.co.y = (v.co.y - cy) * sy_pad
            v.co.z = t_z * 0.175
        else:
            t_z = (v.co.z - z_split_raw) / max(mx.z - z_split_raw, 1e-4)
            # Blend X/Y smoothly near the deck transition so there is zero seam tear
            blend = min(1.0, t_z * 8.0)
            px = (v.co.x - cx) * sx_pad
            py = (v.co.y - cy) * sy_pad
            ux = (v.co.x - u_cx) * (1.16 / max((u_xmax - u_xmin) * 0.5, 1e-4))
            # Map raw [u_ymin..u_ymax] strictly into Blender Y [-0.98..-0.06] (= glTF Z [+0.06..+0.98])
            ty = (v.co.y - u_ymin) / max(u_ymax - u_ymin, 1e-4)
            uy = -0.98 + ty * 0.92
            v.co.x = px * (1.0 - blend) + ux * blend
            v.co.y = py * (1.0 - blend) + uy * blend
            v.co.z = 0.175 + t_z * (2.35 - 0.175)
            # Guarantee strict front-bay clearance (glTF Z < 0.0 -> Blender Y > 0.0)
            if v.co.y > -0.04:
                if v.co.z <= 0.26:
                    v.co.z = 0.175
                else:
                    v.co.y = -0.04
    obj.data.update()

    # Assign TacticalChassis to base kitbash mesh
    obj.data.materials.clear()
    obj.data.materials.append(mat_chassis)
    obj.name = "DeployableInvChassis"

    # Build crisp TacticalAccent geometry (holo arch emitter, inner octagonal pad ring, vertical capacitor strips)
    bm_acc = bmesh.new()
    # Inner standing pad octagonal glow ring at Z = 0.178m (flush with pad!)
    bm_add_torus(bm_acc, 1.06, 0.016, maj_segs=8, min_segs=8, center=(0.0, 0.0, 0.168), rot=(0, 0, math.pi / 8.0))
    # Overhead holo-emitter arch bar at Z = 2.24m, Y_bld = -0.26m (= glTF Z +0.26m)
    bm_add_box(bm_acc, (1.68, 0.16, 0.09), (0.0, -0.26, 2.24), bevel=0.012)
    # Sleek recessed holographic console telemetry bars & frame tucked inside back gantry (Y_bld = -0.68m)
    bm_add_box(bm_acc, (0.96, 0.04, 0.055), (0.0, -0.68, 1.72), bevel=0.008)
    bm_add_box(bm_acc, (0.82, 0.04, 0.045), (0.0, -0.68, 1.54), bevel=0.008)
    bm_add_box(bm_acc, (0.64, 0.04, 0.045), (0.0, -0.68, 1.38), bevel=0.008)
    bm_add_box(bm_acc, (0.96, 0.04, 0.055), (0.0, -0.68, 1.22), bevel=0.008)
    # Twin vertical capacitor status strips on inner side pylons (X = +-0.86m, Y_bld = -0.26m)
    for s in (-1, 1):
        bm_add_box(bm_acc, (0.07, 0.12, 1.62), (s * 0.86, -0.26, 1.16), bevel=0.01)
    acc_obj = create_mesh_from_bmesh("DeployableInvAccent", bm_acc, mat_accent, uv_scale=1.0, uv_box=uv_bright, smooth=True)

    # Verify strict front-bay clearance: 0 vertices with glTF Z < 0.0 (Blender Y > 0.0), |X| <= 0.75, Y_gltf in (0.19, 2.0)
    for o in (obj, acc_obj):
        for v in o.data.vertices:
            gx, gy, gz = v.co.x, v.co.z, -v.co.y
            assert not (gz < 0.0 and abs(gx) <= 0.75 and 0.19 < gy < 2.0), (
                f"deployable_inv front-bay obstruction at glTF ({gx:.3f},{gy:.3f},{gz:.3f})"
            )

    # Join into 1 mesh with 2 primitives (TacticalChassis + TacticalAccent)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    acc_obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = "DeployableInvMesh"
    root = make_empty("DeployableInvRoot", (0, 0, 0))
    merged.parent = root
    export_baked_glb("deployable_inv", raw_tris)


# =============================================================================
# 4. DEPLOYABLE SENSOR (Pulse Radar Pylon, 2.05m Tall, Balanced Around +Y Spin)
# =============================================================================

def build_deployable_sensor():
    reset_scene()
    obj = import_raw_meshy_joined("deployable_sensor")
    raw_tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
    alb, nrm, orm = extract_meshy_pbr_arrays(obj.data.materials[0], "deployable_sensor")

    norm_alb, orig_lum, p95 = normalize_neutral_armor_albedo(alb, plate_thresh=0.22, lo_out=0.66, hi_out=0.95)
    dark_mask = orig_lum < 0.28
    final_alb = norm_alb.copy()
    final_alb[dark_mask] *= 0.72
    crev = np.clip(0.56 + 0.44 * np.clip(orig_lum / max(p95, 0.2), 0.0, 1.0), 0.52, 1.0)
    orm[:, :, 0] = np.clip(orm[:, :, 0] * 0.55 + crev * 0.45, 0.48, 1.0)
    orm[:, :, 1] = np.clip(orm[:, :, 1], 0.26, 0.72)
    orm[:, :, 2] = np.clip(orm[:, :, 2], 0.26, 0.84)
    orm[:, :, 3] = 1.0

    alb_path = save_np_png(final_alb, os.path.join(TEX_CACHE_DIR, "deployable_sensor_albedo.png"), "sRGB")
    nrm_path = save_np_png(nrm, os.path.join(TEX_CACHE_DIR, "deployable_sensor_normal.png"), "Non-Color")
    orm_path = save_np_png(orm, os.path.join(TEX_CACHE_DIR, "deployable_sensor_orm.png"), "Non-Color")

    img_alb = bpy.data.images.load(alb_path)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path)
    img_orm.colorspace_settings.name = "Non-Color"

    mat_chassis = make_pbr_tex_material("TacticalChassis", img_alb, img_nrm, img_orm)
    mat_accent = make_pbr_tex_material("TacticalAccent", img_alb, img_nrm, img_orm)

    # Center mast XY on (0,0) for wobble-free +Y spin, ground at Z=0.0, fit strictly in X,Y in [-0.48,+0.48], Z in [0.0, 2.05]
    vs = [v.co for v in obj.data.vertices]
    zmin, zmax = min(v.z for v in vs), max(v.z for v in vs)
    # Find mast shaft centroid in middle Z band [25%..60%] so spin axis runs dead-center through the mast!
    mast_pts = [v for v in vs if zmin + 0.25 * (zmax - zmin) <= v.z <= zmin + 0.60 * (zmax - zmin)]
    mcx = float(np.mean([v.x for v in mast_pts]))
    mcy = float(np.mean([v.y for v in mast_pts]))
    sz_z = 2.05 / max(zmax - zmin, 1e-4)
    max_r = max(max(abs(v.x - mcx), abs(v.y - mcy)) for v in vs)
    sxy = min(sz_z, 0.48 / max(max_r, 1e-4))
    for v in obj.data.vertices:
        v.co.x = (v.co.x - mcx) * sxy
        v.co.y = (v.co.y - mcy) * sxy
        v.co.z = (v.co.z - zmin) * sz_z
    obj.data.update()

    # Partition into TacticalChassis (0) + TacticalAccent (1):
    # Highlight parabolic dish inner reflector face & feed horn + mid-mast collar band in TacticalAccent!
    p_lums = sample_poly_orig_lum(obj.data, orig_lum)
    obj.data.materials.clear()
    obj.data.materials.append(mat_chassis)
    obj.data.materials.append(mat_accent)
    for i, poly in enumerate(obj.data.polygons):
        c = poly.center
        if (c.z >= 1.38 and p_lums[i] >= 0.36) or (0.86 <= c.z <= 1.04 and p_lums[i] >= 0.38):
            poly.material_index = 1
        else:
            poly.material_index = 0

    obj.name = "DeployableSensorMesh"
    root = make_empty("DeployableSensorRoot", (0, 0, 0))
    obj.parent = root
    export_baked_glb("deployable_sensor", raw_tris)


# =============================================================================
# 5. DEPLOYABLE CRATE (Ammo Crate & Scavenge Death-Drop Pack)
# =============================================================================

def build_deployable_crate():
    reset_scene()
    obj = import_raw_meshy_joined("deployable_crate")
    raw_tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)
    alb, nrm, orm = extract_meshy_pbr_arrays(obj.data.materials[0], "deployable_crate")

    norm_alb, orig_lum, p95 = normalize_neutral_armor_albedo(alb, plate_thresh=0.22, lo_out=0.68, hi_out=0.95)
    dark_mask = orig_lum < 0.28
    final_alb = norm_alb.copy()
    final_alb[dark_mask] *= 0.68
    crev = np.clip(0.56 + 0.44 * np.clip(orig_lum / max(p95, 0.2), 0.0, 1.0), 0.52, 1.0)
    orm[:, :, 0] = np.clip(orm[:, :, 0] * 0.55 + crev * 0.45, 0.48, 1.0)
    orm[:, :, 1] = np.clip(orm[:, :, 1], 0.28, 0.72)
    orm[:, :, 2] = np.clip(orm[:, :, 2], 0.24, 0.80)
    orm[:, :, 3] = 1.0

    alb_path = save_np_png(final_alb, os.path.join(TEX_CACHE_DIR, "deployable_crate_albedo.png"), "sRGB")
    nrm_path = save_np_png(nrm, os.path.join(TEX_CACHE_DIR, "deployable_crate_normal.png"), "Non-Color")
    orm_path = save_np_png(orm, os.path.join(TEX_CACHE_DIR, "deployable_crate_orm.png"), "Non-Color")

    img_alb = bpy.data.images.load(alb_path)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path)
    img_orm.colorspace_settings.name = "Non-Color"

    mat_chassis = make_pbr_tex_material("TacticalChassis", img_alb, img_nrm, img_orm)
    mat_accent = make_pbr_tex_material("TacticalAccent", img_alb, img_nrm, img_orm)

    # Fit strictly into X in [-0.46, +0.46], Y_gltf (Blender Z) in [0.0, 0.64], Z_gltf (Blender Y) in [-0.34, +0.34]
    vs = [v.co for v in obj.data.vertices]
    mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    cx, cy = (mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5
    sx = 0.90 / max(mx.x - mn.x, 1e-4)
    sy = 0.66 / max(mx.y - mn.y, 1e-4)
    sz = 0.62 / max(mx.z - mn.z, 1e-4)
    for v in obj.data.vertices:
        v.co.x = (v.co.x - cx) * sx
        v.co.y = (v.co.y - cy) * sy
        v.co.z = (v.co.z - mn.z) * sz
    obj.data.update()

    # Keep Meshy crate body cleanly on TacticalChassis (0) and mount razor-sharp beveled CAD TacticalAccent (1)
    # recessed status bars, vertical clasp trim plates, and top emblem strip (sharing the exact 3-texture atlas)!
    uv_bright = find_bright_neutral_uv_patch(final_alb)
    obj.data.materials.clear()
    obj.data.materials.append(mat_chassis)
    obj.name = "DeployableCrateChassis"

    bm_ca = bmesh.new()
    # Front & rear horizontal illuminated status bar strips recessed into crate faces (y = +-0.328)
    for sy_sgn in (-1, 1):
        bm_add_box(bm_ca, (0.28, 0.024, 0.048), (0.0, sy_sgn * 0.326, 0.30), bevel=0.004)
        # Dual vertical clasp accent strips framing the status bar
        for sx_sgn in (-1, 1):
            bm_add_box(bm_ca, (0.055, 0.028, 0.38), (sx_sgn * 0.215, sy_sgn * 0.324, 0.32), bevel=0.005)
    # Left & right side status bar strips (x = +-0.448)
    for sx_sgn in (-1, 1):
        bm_add_box(bm_ca, (0.024, 0.20, 0.046), (sx_sgn * 0.446, 0.0, 0.30), bevel=0.004)
    # Top lid tactical emblem strip & clasp caps (z = 0.616)
    bm_add_box(bm_ca, (0.24, 0.14, 0.018), (0.0, 0.0, 0.614), bevel=0.004)
    for sx_sgn in (-1, 1):
        bm_add_box(bm_ca, (0.060, 0.56, 0.018), (sx_sgn * 0.215, 0.0, 0.612), bevel=0.004)
    acc_crate = create_mesh_from_bmesh("DeployableCrateAccent", bm_ca, mat_accent, uv_scale=1.0, uv_box=uv_bright, smooth=False)

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    acc_crate.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = "DeployableCrateMesh"
    root = make_empty("DeployableCrateRoot", (0, 0, 0))
    merged.parent = root
    export_baked_glb("deployable_crate", raw_tris)


# =============================================================================
# 6. TACTICAL MINE (Precision CAD Blender 5.3.1, 0 Credits, 0 Embedded Textures)
# =============================================================================

def build_tactical_mine():
    reset_scene()
    mat_steel = make_solid_material("DarkStructuralSteel", (0.20, 0.23, 0.27), roughness=0.45, metallic=0.80)
    mat_accent = make_solid_material("TacticalAccent", (0.94, 0.96, 0.98), roughness=0.24, metallic=0.26)

    bm_ch = bmesh.new()
    # Lower heavy octagonal base skirt (r=0.48 -> 0.45, h=0.075)
    bm_add_cyl(bm_ch, 0.48, 0.45, 0.075, segs=8, center=(0, 0, 0.0375), rot=(0, 0, math.pi / 8.0), bevel=0.010)
    # Upper chamfered armor carapace (r=0.44 -> 0.33, h=0.085)
    bm_add_cyl(bm_ch, 0.43, 0.32, 0.085, segs=8, center=(0, 0, 0.115), rot=(0, 0, math.pi / 8.0), bevel=0.010)
    # Recessed central pressure dome housing
    bm_add_cyl(bm_ch, 0.22, 0.17, 0.052, segs=12, center=(0, 0, 0.180), bevel=0.008)
    # 4 machined corner anchor clamps + radial blast vent ribs
    for i in range(4):
        a = i * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(a), math.sin(a)
        bm_add_box(bm_ch, (0.12, 0.095, 0.095), (ca * 0.37, sa * 0.37, 0.095), rot=(0, 0, a), bevel=0.009)
        bm_add_box(bm_ch, (0.09, 0.055, 0.032), (ca * 0.26, sa * 0.26, 0.165), rot=(0, 0.22, a), bevel=0.005)
    for i in range(4):
        a = i * math.pi * 0.5
        ca, sa = math.cos(a), math.sin(a)
        bm_add_box(bm_ch, (0.09, 0.14, 0.045), (ca * 0.35, sa * 0.35, 0.135), rot=(0, 0, a), bevel=0.006)
    ch_obj = create_mesh_from_bmesh("TacticalMineChassis", bm_ch, mat_steel, uv_scale=3.2, smooth=False)

    bm_ac = bmesh.new()
    # Upper armed status halo ring around pressure dome
    bm_add_torus(bm_ac, 0.255, 0.022, maj_segs=14, min_segs=6, center=(0, 0, 0.172))
    # Central arming core cap
    bm_add_cyl(bm_ac, 0.095, 0.085, 0.024, segs=10, center=(0, 0, 0.208), bevel=0.004)
    # 4 corner LED indicator studs
    for i in range(4):
        a = i * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(a), math.sin(a)
        bm_add_box(bm_ac, (0.055, 0.045, 0.022), (ca * 0.38, sa * 0.38, 0.150), rot=(0, 0, a), bevel=0.004)
    ac_obj = create_mesh_from_bmesh("TacticalMineAccent", bm_ac, mat_accent, uv_scale=4.0, smooth=True)

    bpy.ops.object.select_all(action="DESELECT")
    ch_obj.select_set(True)
    ac_obj.select_set(True)
    bpy.context.view_layer.objects.active = ch_obj
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = "TacticalMineMesh"
    root = make_empty("TacticalMineRoot", (0, 0, 0))
    merged.parent = root
    export_baked_glb("tactical_mine", 0)


# =============================================================================
# 7. TACTICAL BEACON (Precision CAD Blender 5.3.1, 0 Credits, 0 Embedded Textures)
# =============================================================================

def build_tactical_beacon():
    reset_scene()
    mat_steel = make_solid_material("DarkStructuralSteel", (0.20, 0.23, 0.27), roughness=0.45, metallic=0.80)
    mat_accent = make_solid_material("TacticalAccent", (0.94, 0.96, 0.98), roughness=0.24, metallic=0.26)

    bm_ch = bmesh.new()
    # Armored octagonal foot plinth
    bm_add_cyl(bm_ch, 0.34, 0.26, 0.14, segs=8, center=(0, 0, 0.07), rot=(0, 0, math.pi / 8.0), bevel=0.012)
    # Lower structural collar
    bm_add_cyl(bm_ch, 0.22, 0.18, 0.16, segs=8, center=(0, 0, 0.21), bevel=0.008)
    # Tapered fluted pylon core
    bm_add_cyl(bm_ch, 0.145, 0.072, 1.04, segs=8, center=(0, 0, 0.78), bevel=0.006)
    # Mid-shaft telemetry collar & upper emitter collar
    bm_add_cyl(bm_ch, 0.155, 0.145, 0.09, segs=8, center=(0, 0, 0.68), bevel=0.008)
    bm_add_cyl(bm_ch, 0.125, 0.145, 0.12, segs=8, center=(0, 0, 1.28), bevel=0.008)
    # 3 chamfered hydraulic stabilizer fins + 3 tri-prong emitter brackets
    for i in range(3):
        a = i * 2.0 * math.pi / 3.0
        ca, sa = math.cos(a), math.sin(a)
        bm_add_box(bm_ch, (0.24, 0.065, 0.52), (ca * 0.22, sa * 0.22, 0.31), rot=(0, -0.30, a), bevel=0.008)
        bm_add_box(bm_ch, (0.14, 0.095, 0.08), (ca * 0.32, sa * 0.32, 0.045), rot=(0, 0, a), bevel=0.006)
        # Upper tri-prong emitter arms cradling the holo crown
        bm_add_box(bm_ch, (0.10, 0.042, 0.24), (ca * 0.14, sa * 0.14, 1.40), rot=(0, 0.34, a), bevel=0.005)
    ch_obj = create_mesh_from_bmesh("TacticalBeaconChassis", bm_ch, mat_steel, uv_scale=2.8, smooth=False)

    bm_ac = bmesh.new()
    # Floating holographic beacon halo ring & central emitter crystal
    bm_add_torus(bm_ac, 0.21, 0.024, maj_segs=14, min_segs=6, center=(0, 0, 1.47))
    bm_add_cyl(bm_ac, 0.085, 0.035, 0.16, segs=6, center=(0, 0, 1.42), bevel=0.005)
    # Base ring + 3 vertical fin light strips
    bm_add_torus(bm_ac, 0.30, 0.018, maj_segs=12, min_segs=6, center=(0, 0, 0.18))
    for i in range(3):
        a = i * 2.0 * math.pi / 3.0
        ca, sa = math.cos(a), math.sin(a)
        bm_add_box(bm_ac, (0.045, 0.028, 0.36), (ca * 0.29, sa * 0.29, 0.34), rot=(0, -0.30, a), bevel=0.004)
    ac_obj = create_mesh_from_bmesh("TacticalBeaconAccent", bm_ac, mat_accent, uv_scale=4.0, smooth=True)

    bpy.ops.object.select_all(action="DESELECT")
    ch_obj.select_set(True)
    ac_obj.select_set(True)
    bpy.context.view_layer.objects.active = ch_obj
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = "TacticalBeaconMesh"
    root = make_empty("TacticalBeaconRoot", (0, 0, 0))
    merged.parent = root
    export_baked_glb("tactical_beacon", 0)


# =============================================================================
# STUDIO RENDERING (Cycles Metal Dual Contact Sheets)
# =============================================================================

def tint_arm_materials_for_team(team):
    pal = TEAM_PALETTE[team]
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        nm = mat.name
        if nm.startswith("ArmorPrimary") or nm.startswith("ArmorFaction"):
            col = pal["ArmorPrimary"] if nm.startswith("ArmorPrimary") else pal["ArmorFaction"]
            bc = bsdf.inputs["Base Color"]
            if bc.is_linked:
                src_sock = bc.links[0].from_socket
                nt.links.remove(bc.links[0])
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = (*col, 1.0)
                nt.links.new(src_sock, mix.inputs[6])
                nt.links.new(mix.outputs[2], bc)
            else:
                bc.default_value = (*col, 1.0)
        elif nm.startswith("ArmorTrim"):
            bsdf.inputs["Base Color"].default_value = (*pal["ArmorTrim"], 1.0)
            bsdf.inputs["Metallic"].default_value = 0.82
            bsdf.inputs["Roughness"].default_value = 0.28
        elif nm.startswith("CarbonUndersuit"):
            bsdf.inputs["Base Color"].default_value = (*srgb_hex_to_linear(0x22272F), 1.0)
            bsdf.inputs["Metallic"].default_value = 0.12
            bsdf.inputs["Roughness"].default_value = 0.78
        elif nm.startswith("VisorGlow"):
            c = pal["VisorGlow"]
            bsdf.inputs["Base Color"].default_value = (*c, 1.0)
            bsdf.inputs["Emission Color"].default_value = (*c, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 3.0


def tint_deployable_accent_for_render(accent_hex, offline=False):
    col = srgb_hex_to_linear(accent_hex)
    chassis_mult = srgb_hex_to_linear(0x5A606A) if offline else (1.0, 1.0, 1.0)
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        low = mat.name.lower()
        if "tacticalaccent" in low:
            bc = bsdf.inputs["Base Color"]
            if bc.is_linked:
                src_sock = bc.links[0].from_socket
                nt.links.remove(bc.links[0])
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = (*col, 1.0)
                nt.links.new(src_sock, mix.inputs[6])
                nt.links.new(mix.outputs[2], bc)
            else:
                bc.default_value = (*col, 1.0)
            bsdf.inputs["Emission Color"].default_value = (*col, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 0.85 if not offline else 0.15
        elif "darkstructuralsteel" in low:
            bsdf.inputs["Base Color"].default_value = (*srgb_hex_to_linear(0x323A44), 1.0)
            bsdf.inputs["Metallic"].default_value = 0.78
            bsdf.inputs["Roughness"].default_value = 0.44
        elif "tacticalchassis" in low and offline:
            bc = bsdf.inputs["Base Color"]
            if bc.is_linked:
                src_sock = bc.links[0].from_socket
                nt.links.remove(bc.links[0])
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = (*chassis_mult, 1.0)
                nt.links.new(src_sock, mix.inputs[6])
                nt.links.new(mix.outputs[2], bc)


def setup_studio_world(scene, dark=False):
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.045, 0.062, 0.088, 1.0) if dark else (0.09, 0.125, 0.175, 1.0)
    bg.inputs["Strength"].default_value = 1.25


def compose_sheet(tiles, cols, rows, tile_w, tile_h, out_jpg, title, label_top=False):
    js = f"""
    import sharp from 'sharp';
    const tiles = {json.dumps(tiles)};
    const cols = {cols}, rows = {rows}, w = {tile_w}, h = {tile_h}, hdr = 46;
    const title = {json.dumps(title)};
    const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    const comps = [];
    const titleSvg = Buffer.from(`<svg width="${{cols*w}}" height="${{hdr}}"><rect width="${{cols*w}}" height="${{hdr}}" fill="#0b1018"/><text x="18" y="31" font-family="Helvetica,Arial,sans-serif" font-size="22" font-weight="bold" fill="#e6f1ff">${{esc(title)}}</text></svg>`);
    comps.push({{ input: titleSvg, left: 0, top: 0 }});
    for (let i = 0; i < tiles.length; i++) {{
      const t = tiles[i];
      const col = i % cols, row = Math.floor(i / cols);
      const bar = Buffer.from(`<svg width="${{w}}" height="34"><rect width="${{w}}" height="34" fill="rgba(8,12,18,0.82)"/><text x="12" y="23" font-family="Helvetica,Arial,sans-serif" font-size="15" font-weight="bold" fill="#f0f6ff">${{esc(t.label)}}</text></svg>`);
      const buf = await sharp(t.path).resize(w, h).composite([{{ input: bar, left: 0, top: {"0" if label_top else "h - 34"} }}]).toBuffer();
      comps.push({{ input: buf, left: col * w, top: hdr + row * h }});
    }}
    await sharp({{ create: {{ width: cols * w, height: hdr + rows * h, channels: 3, background: {{ r: 11, g: 16, b: 24 }} }} }})
      .composite(comps)
      .jpeg({{ quality: 91 }})
      .toFile({json.dumps(out_jpg)});
    console.log("WROTE " + {json.dumps(out_jpg)});
    """
    subprocess.run(["node", "--input-type=module", "-e", js], cwd=PROJECT_ROOT, check=True)


def render_gauntlets_studio_sheet(out_jpg, samples=20):
    """2x3 1P 62-deg FOV viewmodel sheet with ACTUAL public/models/weapon_*.glb mounted at exact world.ts transforms."""
    w, h = 880, 520
    weapon_cfg = {
        "discus":   ((0.78, 0.78, 0.78), (0.00, 0.00, 0.00)),
        "chaingun": ((0.74, 0.74, 0.74), (0.02, -0.02, 0.04)),
        "mortar":   ((0.78, 0.78, 0.78), (0.03, -0.03, 0.04)),
        "laser":    ((0.76, 0.76, 0.76), (0.01, -0.01, 0.02)),
        "plasma":   ((0.80, 0.80, 0.80), (0.01, -0.01, 0.02)),
    }
    specs = [
        ("discus",   "crimson_talon", False, "1P 62° FOV | Crimson Talon + Spinfusor (Discus)"),
        ("chaingun", "crimson_talon", False, "1P 62° FOV | Crimson Talon + Chaingun"),
        ("mortar",   "crimson_talon", False, "1P 62° FOV | Crimson Talon + Fusion Mortar"),
        ("laser",    "azure_spire",   False, "1P 62° FOV | Azure Spire + Rail Laser"),
        ("plasma",   "azure_spire",   False, "1P 62° FOV | Azure Spire + Plasma Cannon"),
        ("discus",   "azure_spire",   True,  "[I] Weapon Inspect Angle | Azure Spire Gauntlets & Wrist Telemetry"),
    ]
    arms_glb = os.path.join(BAKED_DIR, "viewmodel_arms.glb")
    tiles = []
    for idx, (wk, team, inspect, label) in enumerate(specs):
        reset_scene()
        scene = bpy.context.scene
        configure_cycles(scene, samples=samples, width=w, height=h)
        setup_studio_world(scene, dark=True)

        # Match world.ts:652 viewmodel lighting
        bpy.ops.object.light_add(type="SUN", location=(4, -3, 6))
        sun = bpy.context.active_object
        sun.data.energy = 3.2
        sun.data.color = (1.0, 0.96, 0.90)
        sun.rotation_euler = (math.radians(48), math.radians(16), math.radians(-30))

        bpy.ops.object.light_add(type="AREA", location=(-1.4, 0.8, 0.9))
        rim = bpy.context.active_object
        rim.data.energy = 35.0
        rim.data.size = 1.4
        rim.data.color = (0.55, 0.82, 1.0)
        rim.rotation_euler = (math.radians(65), 0, math.radians(-125))

        # ViewmodelRoot in Blender space: glTF (0.24, -0.22, -0.48) -> Blender (0.24, +0.48, -0.22)
        vm_root = make_empty("ViewmodelRoot", (0.24, 0.48, -0.22))
        if inspect:
            # [I] Weapon Inspect hero pose lifted slightly to showcase BOTH sculpted gauntlets, fingers & wrist telemetry
            vm_root.location = Vector((0.12, 0.44, -0.08))
            vm_root.rotation_euler = Euler((0.18, -0.26, 0.68), "XYZ")

        # Mount actual public/models/weapon_<wk>.glb (or baked_glb fallback)
        w_path = os.path.join(BAKED_DIR, f"weapon_{wk}.glb")
        if not os.path.exists(w_path):
            w_path = os.path.join(MODELS_DIR, f"weapon_{wk}.glb")
        before = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=w_path)
        w_roots = [o for o in scene.objects if o not in before and o.parent is None]
        w_grp = make_empty("WeaponHolder", (0, 0, 0), parent=vm_root)
        sc, pos_gl = weapon_cfg[wk]
        # glTF (x, y, z) -> Blender (x, -z, y)
        w_grp.location = Vector((pos_gl[0], -pos_gl[2], pos_gl[1]))
        w_grp.scale = Vector((sc[0], sc[2], sc[1]))
        for o in w_roots:
            o.parent = w_grp

        # Mount viewmodel_arms.glb at exact world.ts scale = 0.82
        before_a = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=arms_glb)
        a_roots = [o for o in scene.objects if o not in before_a and o.parent is None]
        a_grp = make_empty("ArmsHolder", (0, 0, 0), parent=vm_root)
        a_grp.scale = Vector((0.82, 0.82, 0.82))
        for o in a_roots:
            o.parent = a_grp

        tint_arm_materials_for_team(team)

        # Dedicated 62-deg vertical FOV camera at origin looking along +Y Blender (= -Z glTF)
        cam_data = bpy.data.cameras.new("VMCam")
        cam_data.lens_unit = "FOV"
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(62.0)
        cam_data.clip_start = 0.02
        cam = bpy.data.objects.new("VMCam", cam_data)
        scene.collection.objects.link(cam)
        cam.location = Vector((0.0, 0.0, 0.0))
        cam.rotation_euler = Euler((math.pi * 0.5, 0.0, 0.0), "XYZ")
        scene.camera = cam

        tile_p = os.path.join(TILE_DIR, f"gauntlet_{idx}_{wk}_{team}.png")
        scene.render.filepath = tile_p
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_p, "label": label})

    compose_sheet(
        tiles,
        cols=3,
        rows=2,
        tile_w=w,
        tile_h=h,
        out_jpg=out_jpg,
        title="Starcrest v19.4 (STARCREST-156) — 1P Armored Gauntlets Studio Gate (62° FOV + Actual v19.0 Weapons)",
        label_top=True,
    )


def render_deployables_studio_sheet(out_jpg, samples=20):
    """2x3 studio sheet of all 6 tactical deployables in live two-tone Chassis + TeamAccent livery."""
    w, h = 840, 560
    specs = [
        ("deployable_turret", 0xE04252, (2.05, 2.55, 1.65),  (0.0, 0.20, 0.92),  "Deployable Sentry Turret | Crimson Talon (Front 3/4, Head Y+1.25m, Barrels -Z)"),
        ("deployable_inv",    0x45FF9A, (2.95, 3.65, 2.25),  (0.0, -0.10, 1.12), "Remote Inventory Station | Powered Emerald (Open -Z Walk-In Bay)"),
        ("deployable_sensor", 0x36A2FF, (2.25, -2.75, 1.85), (0.0, 0.0, 1.05),   "Pulse Radar Sensor | Azure Spire (2.05m Tall, Balanced +Y Spin)"),
        ("deployable_crate",  0xFFD24C, (1.18, -1.28, 0.88), (0.0, 0.0, 0.30),   "Ammo / Scavenge Crate | Gold Ammo Accent (0.90x0.62x0.66m)"),
        ("tactical_mine",     0xFF4058, (0.76, -0.86, 0.58), (0.0, 0.0, 0.11),   "Proximity Mine | Armed Crimson Halo (CAD, 0 Embedded Textures)"),
        ("tactical_beacon",   0x4CEEFF, (1.95, -2.45, 1.30), (0.0, 0.0, 0.78),   "Field Spotter Beacon | Azure Cyan Crown (CAD, 0 Embedded Textures)"),
    ]
    tiles = []
    for idx, (asset_key, accent_hex, cam_pos, target, label) in enumerate(specs):
        reset_scene()
        scene = bpy.context.scene
        configure_cycles(scene, samples=samples, width=w, height=h)
        setup_studio_world(scene, dark=False)

        # Studio floor disc
        bpy.ops.mesh.primitive_cylinder_add(radius=6.0, depth=0.04, location=(0, 0, -0.02))
        floor = bpy.context.active_object
        fmat = make_solid_material("StudioFloor", (0.08, 0.10, 0.13), roughness=0.72, metallic=0.12)
        floor.data.materials.append(fmat)

        # 3-point studio lighting
        bpy.ops.object.light_add(type="SUN", location=(4, -4, 7))
        sun = bpy.context.active_object
        sun.data.energy = 3.2
        sun.data.color = (1.0, 0.96, 0.90)
        sun.rotation_euler = (math.radians(46), math.radians(14), math.radians(-35))

        bpy.ops.object.light_add(type="AREA", location=(-3.2, 2.5, 3.0))
        rim = bpy.context.active_object
        rim.data.energy = 110.0
        rim.data.size = 2.5
        rim.data.color = (0.52, 0.80, 1.0)
        rim.rotation_euler = (math.radians(58), 0, math.radians(-135))

        glb_path = os.path.join(BAKED_DIR, f"{asset_key}.glb")
        bpy.ops.import_scene.gltf(filepath=glb_path)

        # For deployable_turret, position DeployTurretHead at runtime gimbal height Z=1.25m & slight +22 deg yaw to prove separation!
        if asset_key == "deployable_turret":
            head = bpy.data.objects.get("DeployTurretHead")
            if head is not None:
                head.location = Vector((0.0, 0.0, 1.25))
                head.rotation_euler = Euler((math.radians(-6.0), 0.0, math.radians(22.0)), "XYZ")

        tint_deployable_accent_for_render(accent_hex, offline=False)

        cam_data = bpy.data.cameras.new("Cam")
        cam_data.lens = 42.0
        cam = bpy.data.objects.new("Cam", cam_data)
        scene.collection.objects.link(cam)
        cam.location = Vector(cam_pos)
        cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam

        tile_p = os.path.join(TILE_DIR, f"deployable_{idx}_{asset_key}.png")
        scene.render.filepath = tile_p
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_p, "label": label})

    compose_sheet(
        tiles,
        cols=3,
        rows=2,
        tile_w=w,
        tile_h=h,
        out_jpg=out_jpg,
        title="Starcrest v19.4 (STARCREST-156) — Tactical Deployables Studio Gate (Two-Tone Chassis + TeamAccent)",
    )


def main():
    args = parse_args()
    only = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    if only:
        unknown = sorted(only - set(ALL_TARGETS))
        if unknown:
            raise SystemExit(
                f"Unknown --only target(s): {', '.join(unknown)}. Valid targets: {', '.join(ALL_TARGETS)}"
            )

    builders = {
        "viewmodel_arms": build_viewmodel_arms,
        "deployable_turret": build_deployable_turret,
        "deployable_inv": build_deployable_inv,
        "deployable_sensor": build_deployable_sensor,
        "deployable_crate": build_deployable_crate,
        "tactical_mine": build_tactical_mine,
        "tactical_beacon": build_tactical_beacon,
    }

    if not args.renders_only:
        for key in ALL_TARGETS:
            if only and key not in only:
                continue
            builders[key]()

    if not args.skip_renders:
        render_gauntlets_studio_sheet(args.gauntlets_sheet, samples=args.samples)
        if not args.gauntlets_only:
            render_deployables_studio_sheet(args.deployables_sheet, samples=args.samples)


if __name__ == "__main__":
    main()
