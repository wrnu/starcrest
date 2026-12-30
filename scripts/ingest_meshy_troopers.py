"""
Starcrest v19.2 (STARCREST-153) — Blender 5.3.1 Meshy AI Exo-Troopers & LOD1 Atlas Pipeline

Imports raw Meshy AI A-pose GLBs from assets_raw/meshy/trooper_{light,medium,heavy}.glb,
normalizes orientation/height/albedo, performs 2-stage A-pose -> Starcrest vertical rest-pose
conversion on the canonical 24-bone TrooperArmature, partitions all 6 runtime materials,
mounts class-distinct articulated Tribes jetpacks/wings/nozzles + CommsBeacon, builds
1-primitive UV-banded TrooperLod1Atlas GLBs, and renders dual 6-panel Cycles Metal studio sheets.
"""

import argparse
import functools
import json
import math
import os
import subprocess
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_MESHY_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "meshy")
BAKE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes")
BAKED_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
TILE_DIR = "/tmp/starcrest_v19_2_tiles"

os.makedirs(BAKE_DIR, exist_ok=True)
os.makedirs(BAKED_DIR, exist_ok=True)
os.makedirs(TILE_DIR, exist_ok=True)

# Exact 24 canonical bone definitions matching scripts/build_trooper.py & src/game/trooperAnim.ts.
# All edit bones vertical +Z (roll=0) so glTF rest rotations are exact identity [0, 0, 0, 1].
BONE_SPECS = [
    ("TrooperRoot", None, (0.000, 0.000, 0.000)),
    ("Hips", "TrooperRoot", (0.000, 0.000, 0.990)),
    ("Spine", "Hips", (0.000, 0.000, 1.120)),
    ("Chest", "Spine", (0.000, 0.000, 1.330)),
    ("Neck", "Chest", (0.000, 0.010, 1.595)),
    ("Head", "Neck", (0.000, 0.010, 1.660)),
    ("HelmetVisor", "Head", (0.000, 0.080, 1.762)),
    ("CommsBeacon", "Head", (0.098, -0.005, 1.752)),
    ("Jetpack", "Chest", (0.000, -0.155, 1.430)),
    ("WingL", "Jetpack", (-0.115, -0.175, 1.490)),
    ("WingR", "Jetpack", (0.115, -0.175, 1.490)),
    ("NozzleL", "Jetpack", (-0.088, -0.168, 1.245)),
    ("NozzleR", "Jetpack", (0.088, -0.168, 1.245)),
    ("ShoulderL", "Chest", (-0.215, -0.010, 1.530)),
    ("ElbowL", "ShoulderL", (-0.250, -0.020, 1.250)),
    ("ShoulderR", "Chest", (0.215, -0.010, 1.530)),
    ("ElbowR", "ShoulderR", (0.250, -0.020, 1.250)),
    ("WeaponMount", "ElbowR", (0.265, 0.015, 0.960)),
    ("HipL", "Hips", (-0.105, 0.000, 0.950)),
    ("KneeL", "HipL", (-0.115, 0.010, 0.520)),
    ("AnkleL", "KneeL", (-0.115, -0.010, 0.110)),
    ("HipR", "Hips", (0.105, 0.000, 0.950)),
    ("KneeR", "HipR", (0.115, 0.010, 0.520)),
    ("AnkleR", "KneeR", (0.115, -0.010, 0.110)),
]

REQUIRED_24 = [name for name, _, _ in BONE_SPECS]

TEAM_PALETTE = {
    "crimson_talon": {
        "primary": 0x3E4652,
        "faction": 0xD0262E,
        "trim": 0xD49E42,
        "visor": 0xFFA828,
        "comms": 0xFF5A36,
    },
    "azure_spire": {
        "primary": 0xE4ECF4,
        "faction": 0x1B6ED6,
        "trim": 0x2CB8D8,
        "visor": 0x4CF0FF,
        "comms": 0x46E8FF,
    },
}

CLASS_TUNING = {
    "light": {
        "xy_ratio": (1.00, 1.00),
        "target_arm_deg": 7.0,
        "dorsal_y_clamp": -0.135,
        "visor_z": (1.670, 1.780),
        "visor_max_x": 0.088,
        "visor_min_y": 0.050,
        "armpit_x": 0.155,
        "armpit_z": 1.375,
        "arm_slope": 0.25,
        "sh_pivot_x": 0.195,
        "sh_pivot_z": 1.445,
        "elbow_frac": 0.46,
    },
    "medium": {
        "xy_ratio": (0.98, 0.98),
        "target_arm_deg": 7.5,
        "dorsal_y_clamp": -0.142,
        "visor_z": (1.735, 1.845),
        "visor_max_x": 0.115,
        "visor_min_y": 0.042,
        "armpit_x": 0.178,
        "armpit_z": 1.455,
        "arm_slope": 0.26,
        "sh_pivot_x": 0.222,
        "sh_pivot_z": 1.535,
        "elbow_frac": 0.46,
    },
    "heavy": {
        "xy_ratio": (0.84, 0.85),
        "target_arm_deg": 9.5,
        "dorsal_y_clamp": -0.168,
        "visor_z": (1.925, 2.030),
        "visor_max_x": 0.112,
        "visor_min_y": 0.045,
        "armpit_x": 0.245,
        "armpit_z": 1.520,
        "arm_slope": 0.24,
        "sh_pivot_x": 0.305,
        "sh_pivot_z": 1.635,
        "elbow_frac": 0.47,
    },
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", default="scripts/meshy_troopers_manifest.json")
    p.add_argument("--only", default="")
    p.add_argument("--skip-renders", action="store_true")
    p.add_argument("--renders-only", action="store_true")
    p.add_argument("--lineup-sheet", default="/tmp/starcrest-v19-2-meshy-troopers-lineup.jpg")
    p.add_argument("--poses-sheet", default="/tmp/starcrest-v19-2-meshy-troopers-poses.jpg")
    p.add_argument("--samples", type=int, default=20)
    return p.parse_args(argv)


def hermite(edge0, edge1, x):
    if abs(edge1 - edge0) < 1e-6:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def srgb_hex_to_linear(hex_int):
    r = ((hex_int >> 16) & 255) / 255.0
    g = ((hex_int >> 8) & 255) / 255.0
    b = (hex_int & 255) / 255.0
    def to_lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (to_lin(r), to_lin(g), to_lin(b))


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    return scene


def configure_cycles(scene, samples=20, width=720, height=820):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    if hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    vt_items = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
    scene.view_settings.view_transform = "AgX" if "AgX" in vt_items else "Filmic"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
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


def set_smooth_shading(mesh_data, smooth=True):
    mesh_data.polygons.foreach_set("use_smooth", [smooth] * len(mesh_data.polygons))


def assign_uv_box_to_bm(bm, uv_box=None, uv_scale=4.5):
    uv_layer = bm.loops.layers.uv.active or bm.loops.layers.uv.new("UVMap")
    xs = [v.co.x for v in bm.verts] or [0.0]
    ys = [v.co.y for v in bm.verts] or [0.0]
    zs = [v.co.z for v in bm.verts] or [0.0]
    mn = Vector((min(xs), min(ys), min(zs)))
    span = Vector((max(max(xs) - mn.x, 1e-4), max(max(ys) - mn.y, 1e-4), max(max(zs) - mn.z, 1e-4)))
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if uv_box is not None:
                if az >= ax and az >= ay:
                    u, v = (co.x - mn.x) / span.x, (co.y - mn.y) / span.y
                elif ax >= ay:
                    u, v = (co.y - mn.y) / span.y, (co.z - mn.z) / span.z
                else:
                    u, v = (co.x - mn.x) / span.x, (co.z - mn.z) / span.z
                u0, v0, u1, v1 = uv_box
                loop[uv_layer].uv = (
                    u0 + max(0.0, min(1.0, u)) * (u1 - u0),
                    v0 + max(0.0, min(1.0, v)) * (v1 - v0),
                )
            else:
                if az >= ax and az >= ay:
                    loop[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
                elif ax >= ay:
                    loop[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)
                else:
                    loop[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)


def add_loft_to_bm(bm, ring_verts_list, cap_bottom=True, cap_top=True):
    rings = [[bm.verts.new(Vector(p)) for p in pts] for pts in ring_verts_list]
    n_rings = len(rings)
    segs = len(rings[0])
    for i in range(n_rings - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(segs):
            jn = (j + 1) % segs
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    if cap_bottom and segs >= 3:
        rb = rings[0]
        vc = bm.verts.new(sum((v.co for v in rb), Vector()) / segs)
        for j in range(segs):
            try:
                bm.faces.new((vc, rb[(j + 1) % segs], rb[j]))
            except ValueError:
                pass
    if cap_top and segs >= 3:
        rt = rings[-1]
        vc = bm.verts.new(sum((v.co for v in rt), Vector()) / segs)
        for j in range(segs):
            try:
                bm.faces.new((vc, rt[j], rt[(j + 1) % segs]))
            except ValueError:
                pass
    return rings


def build_parametric_surface_bm(u_steps, v_steps, eval_fn, close_u=False, flip=False):
    bm = bmesh.new()
    grid = []
    u_count = u_steps if close_u else (u_steps + 1)
    for iv in range(v_steps + 1):
        v = iv / float(v_steps)
        grid.append([bm.verts.new(Vector(eval_fn(iu / float(u_steps), v))) for iu in range(u_count)])
    for iv in range(v_steps):
        for iu in range(u_steps):
            iu_next = (iu + 1) % u_count if close_u else (iu + 1)
            v00, v10, v11, v01 = grid[iv][iu], grid[iv][iu_next], grid[iv + 1][iu_next], grid[iv + 1][iu]
            verts = (v00, v01, v11, v10) if flip else (v00, v10, v11, v01)
            try:
                bm.faces.new(verts)
            except ValueError:
                pass
    return bm


def make_lathe_bm(profile_rz, center=(0, 0, 0), segs=14, axis="Z", rot_euler=(0, 0, 0), cap_ends=True):
    bm = bmesh.new()
    rot_m = Euler(rot_euler, "XYZ").to_matrix()
    ctr = Vector(center)
    rings = []
    for r, h in profile_rz:
        rr = max(1e-4, r)
        pts = []
        for k in range(segs):
            ang = 2.0 * math.pi * k / segs
            if axis == "Z":
                p = Vector((math.cos(ang) * rr, math.sin(ang) * rr, h))
            elif axis == "X":
                p = Vector((h, math.cos(ang) * rr, math.sin(ang) * rr))
            else:
                p = Vector((math.cos(ang) * rr, h, math.sin(ang) * rr))
            pts.append(ctr + rot_m @ p)
        rings.append(pts)
    add_loft_to_bm(bm, rings, cap_bottom=cap_ends, cap_top=cap_ends)
    return bm


def add_box_bm(bm, center, size, rot_euler=(0.0, 0.0, 0.0)):
    sx, sy, sz = size
    mat = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=mat)


def finalize_hardware_part(
    bm, name, mat, parts_out, bone_name, scale_vec,
    uv_box=None, solidify=0.0, bevel=0.0, mirror_x=False, mirror_bone=None,
):
    sx, sy, sz = scale_vec
    def _emit_one(src_bm, obj_name, obj_bone):
        bmesh.ops.recalc_face_normals(src_bm, faces=src_bm.faces)
        for v in src_bm.verts:
            v.co = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
        bmesh.ops.recalc_face_normals(src_bm, faces=src_bm.faces)
        if not any(len(e.link_faces) == 1 for e in src_bm.edges):
            if src_bm.calc_volume(signed=True) < 0.0:
                bmesh.ops.reverse_faces(src_bm, faces=src_bm.faces)
        assign_uv_box_to_bm(src_bm, uv_box=uv_box, uv_scale=4.5)
        me = bpy.data.meshes.new(obj_name)
        src_bm.to_mesh(me)
        obj = bpy.data.objects.new(obj_name, me)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(mat)
        set_smooth_shading(me, True)
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        if solidify > 0.0:
            m = obj.modifiers.new("Solidify", "SOLIDIFY")
            m.thickness = solidify * ((sx + sy + sz) / 3.0)
            m.offset = 0.0
            m.use_even_offset = True
            m.use_rim = True
            bpy.ops.object.modifier_apply(modifier=m.name)
            bm2 = bmesh.new()
            bm2.from_mesh(obj.data)
            bmesh.ops.recalc_face_normals(bm2, faces=bm2.faces)
            if bm2.calc_volume(signed=True) < 0.0:
                bmesh.ops.reverse_faces(bm2, faces=bm2.faces)
            assign_uv_box_to_bm(bm2, uv_box=uv_box, uv_scale=4.5)
            bm2.to_mesh(obj.data)
            bm2.free()
        if bevel > 0.0:
            m = obj.modifiers.new("Bevel", "BEVEL")
            m.width = bevel * ((sx + sy + sz) / 3.0)
            m.segments = 1
            m.limit_method = "ANGLE"
            m.angle_limit = math.radians(35.0)
            m.use_clamp_overlap = True
            bpy.ops.object.modifier_apply(modifier=m.name)
        set_smooth_shading(obj.data, True)
        parts_out.append((obj, obj_bone))

    _emit_one(bm.copy(), name, bone_name)
    if mirror_x:
        bm_m = bm.copy()
        for v in bm_m.verts:
            v.co.x = -v.co.x
        bmesh.ops.reverse_faces(bm_m, faces=bm_m.faces)
        bmesh.ops.recalc_face_normals(bm_m, faces=bm_m.faces)
        r_name = name[:-2] + "_R" if name.endswith("_L") else name + "_R"
        _emit_one(bm_m, r_name, mirror_bone or bone_name)
        bm_m.free()
    bm.free()


def extract_and_normalize_meshy_textures(src_mat, cls):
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
        raise RuntimeError(f"[{cls}] Missing Meshy PBR images: alb={alb_img}, nrm={nrm_img}, orm={orm_img}")

    w, h = alb_img.size[0], alb_img.size[1]
    raw_alb = np.empty(w * h * 4, dtype=np.float32)
    alb_img.pixels.foreach_get(raw_alb)
    rgb = np.clip(raw_alb.reshape((h, w, 4))[:, :, :3], 0.0, 1.0)
    orig_lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
    neutral = orig_lum[:, :, None] * 0.94 + rgb * 0.06

    plate_mask = orig_lum >= 0.22
    p10 = float(np.percentile(orig_lum[plate_mask], 10)) if np.any(plate_mask) else 0.22
    p95 = max(p10 + 0.10, float(np.percentile(orig_lum[plate_mask], 95)) if np.any(plate_mask) else 0.88)

    t_low = np.clip(orig_lum / max(p10, 1e-4), 0.0, 1.0)
    t_hi = np.clip((orig_lum - p10) / (p95 - p10), 0.0, 1.0)
    t_top = np.clip((orig_lum - p95) / max(1.0 - p95, 1e-4), 0.0, 1.0)
    target_lum = np.where(
        orig_lum < p10,
        0.30 + 0.36 * (t_low ** 0.85),
        np.where(orig_lum <= p95, 0.66 + 0.29 * (t_hi ** 0.90), 0.95 + 0.03 * t_top),
    )
    norm_rgb = np.clip(neutral * (target_lum / np.maximum(orig_lum, 1e-4))[:, :, None], 0.0, 1.0)
    norm_rgb = np.where(orig_lum[:, :, None] < 0.02, 0.34, norm_rgb)
    norm_rgba = np.ones((h, w, 4), dtype=np.float32)
    norm_rgba[:, :, :3] = norm_rgb

    alb_path = os.path.join(BAKE_DIR, f"meshy_trooper_{cls}_albedo.png")
    out_alb = bpy.data.images.new(f"meshy_trooper_{cls}_albedo", width=w, height=h, alpha=False)
    out_alb.colorspace_settings.name = "sRGB"
    out_alb.pixels.foreach_set(norm_rgba.ravel())
    out_alb.filepath_raw = alb_path
    out_alb.file_format = "PNG"
    out_alb.save()
    bpy.data.images.remove(out_alb)

    nw, nh = nrm_img.size[0], nrm_img.size[1]
    raw_nrm = np.empty(nw * nh * 4, dtype=np.float32)
    nrm_img.pixels.foreach_get(raw_nrm)
    nrm_path = os.path.join(BAKE_DIR, f"meshy_trooper_{cls}_normal.png")
    out_nrm = bpy.data.images.new(f"meshy_trooper_{cls}_normal", width=nw, height=nh, alpha=False)
    out_nrm.colorspace_settings.name = "Non-Color"
    out_nrm.pixels.foreach_set(raw_nrm)
    out_nrm.filepath_raw = nrm_path
    out_nrm.file_format = "PNG"
    out_nrm.save()
    bpy.data.images.remove(out_nrm)

    ow, oh = orm_img.size[0], orm_img.size[1]
    raw_orm = np.empty(ow * oh * 4, dtype=np.float32)
    orm_img.pixels.foreach_get(raw_orm)
    orm_rgba = raw_orm.reshape((oh, ow, 4)).copy()
    if ow == w and oh == h:
        crev_ao = np.clip(0.58 + 0.42 * np.clip(orig_lum / max(p95, 0.2), 0.0, 1.0), 0.56, 1.0)
        ex_r = orm_rgba[:, :, 0]
        orm_rgba[:, :, 0] = crev_ao if (float(ex_r.mean()) > 0.96 or float(ex_r.mean()) < 0.05) else np.clip(ex_r * 0.6 + crev_ao * 0.4, 0.48, 1.0)
    else:
        orm_rgba[:, :, 0] = np.clip(orm_rgba[:, :, 0], 0.55, 1.0)
    orm_rgba[:, :, 1] = np.clip(orm_rgba[:, :, 1], 0.24, 0.78)
    orm_rgba[:, :, 2] = np.clip(orm_rgba[:, :, 2], 0.14, 0.76)
    orm_rgba[:, :, 3] = 1.0
    orm_path = os.path.join(BAKE_DIR, f"meshy_trooper_{cls}_orm.png")
    out_orm = bpy.data.images.new(f"meshy_trooper_{cls}_orm", width=ow, height=oh, alpha=False)
    out_orm.colorspace_settings.name = "Non-Color"
    out_orm.pixels.foreach_set(orm_rgba.ravel())
    out_orm.filepath_raw = orm_path
    out_orm.file_format = "PNG"
    out_orm.save()
    bpy.data.images.remove(out_orm)

    grid = 24
    pw, ph = max(6, w // (grid * 2)), max(6, h // (grid * 2))
    best_score, best_uv = 1e9, (0.5, 0.5)
    norm_lum = 0.2126 * norm_rgb[:, :, 0] + 0.7152 * norm_rgb[:, :, 1] + 0.0722 * norm_rgb[:, :, 2]
    for gy in range(1, grid - 1):
        for gx in range(1, grid - 1):
            cy, cx = int((gy + 0.5) * h / grid), int((gx + 0.5) * w / grid)
            patch = norm_lum[max(0, cy - ph) : min(h, cy + ph), max(0, cx - pw) : min(w, cx + pw)]
            orig_p = orig_lum[max(0, cy - ph) : min(h, cy + ph), max(0, cx - pw) : min(w, cx + pw)]
            if patch.size == 0 or float(orig_p.min()) < 0.45:
                continue
            score = abs(float(patch.mean()) - 0.86) * 3.0 + float(patch.std()) * 8.0
            if score < best_score:
                best_score, best_uv = score, (cx / w, cy / h)
    pad = 0.014
    armor_uv_patch = (max(0.01, best_uv[0] - pad), max(0.01, best_uv[1] - pad), min(0.99, best_uv[0] + pad), min(0.99, best_uv[1] + pad))
    p50_norm = float(np.percentile(norm_lum[plate_mask], 50)) if np.any(plate_mask) else 0.82
    print(f"  [Tex:{cls}] orig_armor p10/p95={p10:.3f}/{p95:.3f} -> norm p50={p50_norm:.3f} | uv_patch=({armor_uv_patch[0]:.3f},{armor_uv_patch[1]:.3f})")
    return alb_path, nrm_path, orm_path, orig_lum, armor_uv_patch


def build_shared_materials(alb_path, nrm_path, orm_path):
    img_alb = bpy.data.images.load(alb_path, check_existing=True)
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(nrm_path, check_existing=True)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(orm_path, check_existing=True)
    img_orm.colorspace_settings.name = "Non-Color"

    def make_pbr_shared(name):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        mat.use_backface_culling = False
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 1.0
        bsdf.inputs["Metallic"].default_value = 1.0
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

    def make_solid(name, base_color, roughness=0.45, metallic=0.20, emission=None, emission_strength=0.0):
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

    return {
        "ArmorPrimary": make_pbr_shared("ArmorPrimary"),
        "ArmorFaction": make_pbr_shared("ArmorFaction"),
        "ArmorTrim": make_solid("ArmorTrim", (0.76, 0.78, 0.82), roughness=0.28, metallic=0.82),
        "CarbonUndersuit": make_solid("CarbonUndersuit", (0.14, 0.16, 0.19), roughness=0.82, metallic=0.10),
        "VisorGlow": make_solid("VisorGlow", (0.92, 0.96, 1.0), roughness=0.05, metallic=0.65, emission=(0.55, 0.90, 1.0), emission_strength=2.4),
        "CommsGlow": make_solid("CommsGlow", (0.95, 0.98, 1.0), roughness=0.15, metallic=0.20, emission=(0.45, 0.92, 1.0), emission_strength=2.8),
    }


def build_class_jetpack_and_comms(cls, mats, scale_vec, armor_uv_patch, head_right_x):
    parts = []
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    trim = mats["ArmorTrim"]
    carbon = mats["CarbonUndersuit"]
    comms = mats["CommsGlow"]
    sx, sy, sz = scale_vec

    ax_local = max(0.088, min(0.118, head_right_x / sx))
    bm_stalk = make_lathe_bm([(0.008, 0.0), (0.005, 0.055), (0.003, 0.115)], center=(ax_local, -0.006, 1.748), segs=8)
    finalize_hardware_part(bm_stalk, "CommsAntennaStalk", trim, parts, "CommsBeacon", scale_vec)
    bm_tip = bmesh.new()
    add_box_bm(bm_tip, (ax_local, -0.006, 1.872), (0.011, 0.011, 0.022))
    finalize_hardware_part(bm_tip, "CommsAntennaTip", comms, parts, "CommsBeacon", scale_vec)

    if cls == "light":
        pod_prof = [(0.032, -0.145), (0.046, -0.100), (0.058, 0.010), (0.052, 0.110), (0.038, 0.168), (0.020, 0.205)]
        bm_pod = make_lathe_bm(pod_prof, center=(0.0, -0.158, 1.445), segs=16, axis="Z", rot_euler=(-0.08, 0.0, 0.0))
        finalize_hardware_part(bm_pod, "StriderAeroPod", armor, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch)

        noz_prof = [(0.024, -0.140), (0.027, -0.172), (0.019, -0.202), (0.015, -0.182)]
        bm_noz = make_lathe_bm(noz_prof, center=(-0.058, -0.166, 1.438), segs=12, axis="Z", rot_euler=(-0.10, -0.14, 0.0))
        finalize_hardware_part(bm_noz, "JetpackNozzle_L", trim, parts, "NozzleL", scale_vec, mirror_x=True, mirror_bone="NozzleR")

        def delta_wing_fn(u, v):
            x = -0.062 - u * 0.365
            chord = 0.205 * (1.0 - 0.56 * u)
            y = -0.166 - u * 0.142 - (1.0 - v) * 0.058
            z = 1.425 + u * 0.160 + (v - 0.35) * chord
            return Vector((x, y, z))

        bm_dw = build_parametric_surface_bm(6, 4, delta_wing_fn, flip=False)
        finalize_hardware_part(
            bm_dw, "StriderDeltaWing_L", armor, parts, "WingL", scale_vec,
            uv_box=armor_uv_patch, solidify=0.011, bevel=0.002, mirror_x=True, mirror_bone="WingR"
        )

        def wingtip_fn(u, v):
            x = -0.345 - u * 0.102
            y = -0.280 - u * 0.072 - (1.0 - v) * 0.028
            z = 1.542 + u * 0.090 + (v - 0.30) * (0.110 * (1.0 - 0.45 * u))
            return Vector((x, y, z))

        bm_wt = build_parametric_surface_bm(4, 3, wingtip_fn, flip=False)
        finalize_hardware_part(
            bm_wt, "StriderWingtip_L", faction, parts, "WingL", scale_vec,
            uv_box=armor_uv_patch, solidify=0.010, bevel=0.0018, mirror_x=True, mirror_bone="WingR"
        )

        bm_wled = bmesh.new()
        add_box_bm(bm_wled, (-0.445, -0.346, 1.628), (0.016, 0.036, 0.012))
        finalize_hardware_part(bm_wled, "StriderWingStrobe_L", comms, parts, "WingL", scale_vec, mirror_x=True, mirror_bone="WingR")
        bm_core = bmesh.new()
        add_box_bm(bm_core, (0.0, -0.218, 1.460), (0.022, 0.012, 0.125))
        finalize_hardware_part(bm_core, "StriderPackCoreGlow", comms, parts, "Jetpack", scale_vec)
        return parts

    if cls == "heavy":
        pod_x, pod_y, pod_z_ctr = -0.118, -0.202, 1.455
        pod_tilt = (-0.04, -0.02, 0.0)
        heavy_prof = [(0.054, -0.190), (0.068, -0.150), (0.080, -0.062), (0.084, 0.045), (0.080, 0.140), (0.066, 0.190), (0.050, 0.210)]
        bm_pod = make_lathe_bm(heavy_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
        finalize_hardware_part(bm_pod, "HeavyTurbinePod_L", armor, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch, mirror_x=True, mirror_bone="Jetpack")

        shroud_prof = [(0.087, -0.058), (0.089, -0.018), (0.085, 0.020), (0.089, 0.064), (0.086, 0.102)]
        bm_shr = make_lathe_bm(shroud_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
        finalize_hardware_part(bm_shr, "HeavyTurbineShroud_L", trim, parts, "Jetpack", scale_vec, mirror_x=True, mirror_bone="Jetpack")

        noz_prof = [(0.056, -0.185), (0.060, -0.212), (0.052, -0.254), (0.042, -0.254), (0.038, -0.212)]
        bm_noz = make_lathe_bm(noz_prof, center=(pod_x, pod_y, pod_z_ctr), segs=14, axis="Z", rot_euler=pod_tilt)
        finalize_hardware_part(bm_noz, "JetpackNozzle_L", trim, parts, "NozzleL", scale_vec, mirror_x=True, mirror_bone="NozzleR")

        bm_br = bmesh.new()
        add_box_bm(bm_br, (0.0, -0.194, 1.455), (0.165, 0.115, 0.340))
        finalize_hardware_part(bm_br, "HeavyJetpackHousing", armor, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch, bevel=0.007)

        bm_cap = bmesh.new()
        for kz in (1.36, 1.43, 1.50):
            add_box_bm(bm_cap, (0.0, -0.254, kz), (0.088, 0.012, 0.018))
        finalize_hardware_part(bm_cap, "HeavyPackCapacitors", comms, parts, "Jetpack", scale_vec)

        bm_tubes = bmesh.new()
        tube_prof = [(0.025, 0.0), (0.027, 0.02), (0.025, 0.21), (0.029, 0.23), (0.019, 0.23), (0.017, 0.19)]
        for tx in (-0.066, 0.0, 0.066):
            bt = make_lathe_bm(tube_prof, center=(tx, -0.190, 1.622), segs=12, axis="Z", rot_euler=(0.24, 0.0, 0.0))
            vmap = {v: bm_tubes.verts.new(v.co) for v in bt.verts}
            for f in bt.faces:
                try:
                    bm_tubes.faces.new([vmap[v] for v in f.verts])
                except ValueError:
                    pass
            bt.free()
        finalize_hardware_part(bm_tubes, "HeavyMortarRackTubes", trim, parts, "Jetpack", scale_vec)

        bm_cowl = bmesh.new()
        add_box_bm(bm_cowl, (0.0, -0.218, 1.710), (0.215, 0.092, 0.132), (0.22, 0.0, 0.0))
        finalize_hardware_part(bm_cowl, "HeavyMortarRackCowl", faction, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch, bevel=0.005)

        aux_prof = [(0.035, -0.152), (0.039, -0.182), (0.031, -0.222), (0.025, -0.222), (0.023, -0.182)]
        bm_aux = make_lathe_bm(aux_prof, center=(-0.215, -0.195, 1.435), segs=12, axis="Z", rot_euler=(-0.10, -0.22, 0.0))
        finalize_hardware_part(bm_aux, "HeavyAuxNozzle_L", trim, parts, "NozzleL", scale_vec, mirror_x=True, mirror_bone="NozzleR")

        bm_hfin = bmesh.new()
        add_box_bm(bm_hfin, (-0.228, -0.225, 1.495), (0.048, 0.088, 0.200), (0.0, -0.18, 0.25))
        finalize_hardware_part(bm_hfin, "HeavyStabilizerFin_L", faction, parts, "WingL", scale_vec, uv_box=armor_uv_patch, bevel=0.004, mirror_x=True, mirror_bone="WingR")
        return parts

    # MEDIUM (VANGUARD)
    pod_x, pod_y, pod_z_ctr = -0.088, -0.164, 1.445
    pod_tilt = (-0.05, -0.025, 0.0)
    nacelle_prof = [(0.032, -0.165), (0.039, -0.142), (0.048, -0.085), (0.053, 0.005), (0.053, 0.075), (0.047, 0.135), (0.039, 0.168), (0.034, 0.180)]
    bm_pod = make_lathe_bm(nacelle_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
    finalize_hardware_part(bm_pod, "JetpackPod_L", armor, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch, mirror_x=True, mirror_bone="Jetpack")

    cone_prof = [(0.036, 0.176), (0.036, 0.192), (0.031, 0.196), (0.033, 0.205), (0.027, 0.225), (0.019, 0.242), (0.015, 0.245), (0.010, 0.236)]
    bm_cone = make_lathe_bm(cone_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
    finalize_hardware_part(bm_cone, "JetpackTopCone_L", trim, parts, "Jetpack", scale_vec, mirror_x=True, mirror_bone="Jetpack")

    noz_prof = [(0.033, -0.160), (0.034, -0.174), (0.030, -0.180), (0.032, -0.192), (0.027, -0.214), (0.021, -0.214), (0.019, -0.192)]
    bm_noz = make_lathe_bm(noz_prof, center=(pod_x, pod_y, pod_z_ctr), segs=14, axis="Z", rot_euler=pod_tilt)
    finalize_hardware_part(bm_noz, "JetpackNozzle_L", trim, parts, "NozzleL", scale_vec, mirror_x=True, mirror_bone="NozzleR")

    bm_br = bmesh.new()
    add_box_bm(bm_br, (0.0, -0.156, 1.448), (0.145, 0.044, 0.225))
    finalize_hardware_part(bm_br, "JetpackBridge", armor, parts, "Jetpack", scale_vec, uv_box=armor_uv_patch, bevel=0.004)
    bm_rad = bmesh.new()
    add_box_bm(bm_rad, (0.0, -0.174, 1.448), (0.038, 0.022, 0.188))
    finalize_hardware_part(bm_rad, "JetpackSpineCore", carbon, parts, "Jetpack", scale_vec)
    bm_vg = bmesh.new()
    add_box_bm(bm_vg, (0.0, -0.188, 1.452), (0.018, 0.009, 0.125))
    finalize_hardware_part(bm_vg, "JetpackCoreGlow", comms, parts, "Jetpack", scale_vec)

    def fin_fn(u, v):
        x = -0.128 - u * (0.105 * (0.35 + 0.65 * v))
        y = -0.168 - u * (0.072 * (0.4 + 0.6 * v))
        z = 1.355 + v * 0.218 + u * 0.048
        return Vector((x, y, z))

    bm_fin = build_parametric_surface_bm(4, 4, fin_fn, flip=False)
    finalize_hardware_part(
        bm_fin, "JetpackStabilizerWing_L", faction, parts, "WingL", scale_vec,
        uv_box=armor_uv_patch, solidify=0.009, bevel=0.0016, mirror_x=True, mirror_bone="WingR"
    )
    return parts


def _normalize_top4(w_dict):
    items = [(k, v) for k, v in w_dict.items() if v > 1e-4]
    items.sort(key=lambda kv: kv[1], reverse=True)
    items = items[:4]
    total = sum(v for _, v in items)
    return {k: v / total for k, v in items} if total > 1e-6 else {"TrooperRoot": 1.0}


def create_canonical_armature(scale_vec, name="TrooperArmature"):
    sx, sy, sz = scale_vec
    arm_data = bpy.data.armatures.new(f"{name}Data")
    arm_obj = bpy.data.objects.new(name, arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    created = {}
    for b_name, b_parent, b_pos in BONE_SPECS:
        eb = arm_data.edit_bones.new(b_name)
        p = Vector((b_pos[0] * sx, b_pos[1] * sy, b_pos[2] * sz))
        eb.head = p
        eb.tail = Vector((p.x, p.y, p.z + 0.08))
        eb.roll = 0.0
        if b_parent and b_parent in created:
            eb.parent = created[b_parent]
            eb.use_connect = False
        created[b_name] = eb
    bpy.ops.object.mode_set(mode="OBJECT")
    return arm_obj


def measure_apose_arms_and_skin_body(body_obj, cls, scale_vec, visor_vert_indices):
    sx, sy, sz = scale_vec
    tune = CLASS_TUNING[cls]
    me = body_obj.data
    verts = me.vertices
    coords = np.array([(v.co.x, v.co.y, v.co.z) for v in verts], dtype=np.float64)

    armpit_x, armpit_z, arm_slope = tune["armpit_x"], tune["armpit_z"], tune["arm_slope"]
    sh_px, sh_pz = tune["sh_pivot_x"], tune["sh_pivot_z"]

    def is_arm_vert(x, z, side):
        if z < 0.62 * sz or z > 1.72 * sz:
            return False
        cut_x = armpit_x + max(0.0, armpit_z - z) * arm_slope
        return (side * x) > cut_x

    arm_info = {}
    for side, sfx in ((-1.0, "L"), (1.0, "R")):
        sh_pt = Vector((side * sh_px, -0.010 * sy, sh_pz))
        arm_mask = np.array([is_arm_vert(c[0], c[2], side) for c in coords], dtype=bool)
        outer_mask = arm_mask & ((side * coords[:, 0]) > (armpit_x + 0.14))
        if int(outer_mask.sum()) < 15:
            outer_mask = arm_mask
        arm_pts = coords[outer_mask]
        dists = np.linalg.norm(arm_pts - np.array([sh_pt.x, sh_pt.y, sh_pt.z]), axis=1)
        tip_ctr = Vector(arm_pts[dists >= np.percentile(dists, 88)].mean(axis=0))
        arm_vec = tip_ctr - sh_pt
        arm_len = max(0.35, arm_vec.length)
        u_arm = arm_vec.normalized()
        theta_arm = math.atan2(side * u_arm.x, -u_arm.z)
        pitch_arm = math.atan2(u_arm.y, math.hypot(u_arm.x, u_arm.z))
        arm_info[sfx] = {
            "sh_pt": sh_pt,
            "tip_ctr": tip_ctr,
            "u_arm": u_arm,
            "arm_len": arm_len,
            "elbow_dist": arm_len * tune["elbow_frac"],
            "theta_arm": theta_arm,
            "pitch_arm": pitch_arm,
        }
        print(
            f"  [APose:{cls}:{sfx}] verts={int(arm_mask.sum())} | sh={tuple(round(v,3) for v in sh_pt)} "
            f"| tip={tuple(round(v,3) for v in tip_ctr)} | angle={math.degrees(theta_arm):.1f}deg "
            f"| fwd_pitch={math.degrees(pitch_arm):.1f}deg"
        )

    body_obj.vertex_groups.clear()
    vgroups = {}
    def get_vg(bname):
        vg = vgroups.get(bname)
        if vg is None:
            vg = body_obj.vertex_groups.new(name=bname)
            vgroups[bname] = vg
        return vg

    for vi, v in enumerate(verts):
        if vi in visor_vert_indices:
            get_vg("HelmetVisor").add([vi], 1.0, "REPLACE")
            continue
        co = v.co
        nx, nz = co.x / sx, co.z / sz

        if is_arm_vert(co.x, co.z, -1.0):
            info = arm_info["L"]
            d = (co - info["sh_pt"]).dot(info["u_arm"])
            cut_x = armpit_x + max(0.0, armpit_z - co.z) * arm_slope
            w_sh_from_chest = 1.0 if d > 0.14 * sz else hermite(cut_x, cut_x + 0.068 * sx, -co.x)
            w_el = hermite(info["elbow_dist"] - 0.055 * sz, info["elbow_dist"] + 0.055 * sz, d)
            weights = _normalize_top4({"Chest": (1.0 - w_sh_from_chest) * (1.0 - w_el), "ShoulderL": w_sh_from_chest * (1.0 - w_el), "ElbowL": w_el})
        elif is_arm_vert(co.x, co.z, 1.0):
            info = arm_info["R"]
            d = (co - info["sh_pt"]).dot(info["u_arm"])
            cut_x = armpit_x + max(0.0, armpit_z - co.z) * arm_slope
            w_sh_from_chest = 1.0 if d > 0.14 * sz else hermite(cut_x, cut_x + 0.068 * sx, co.x)
            w_el = hermite(info["elbow_dist"] - 0.055 * sz, info["elbow_dist"] + 0.055 * sz, d)
            weights = _normalize_top4({"Chest": (1.0 - w_sh_from_chest) * (1.0 - w_el), "ShoulderR": w_sh_from_chest * (1.0 - w_el), "ElbowR": w_el})
        elif nz < 0.96:
            sfx = "L" if nx < 0.0 else "R"
            w_hips = hermite(0.885, 0.965, nz)
            w_knee_below = 1.0 - hermite(0.455, 0.585, nz)
            w_ankle_below = 1.0 - hermite(0.085, 0.165, nz)
            weights = _normalize_top4({
                "Hips": w_hips,
                f"Hip{sfx}": (1.0 - w_hips) * (1.0 - w_knee_below),
                f"Knee{sfx}": w_knee_below * (1.0 - w_ankle_below),
                f"Ankle{sfx}": w_ankle_below,
            })
        else:
            w_spine_up = hermite(1.03, 1.18, nz)
            w_chest_up = hermite(1.25, 1.40, nz)
            w_neck_up = hermite(1.57, 1.622, nz)
            w_head_up = hermite(1.642, 1.690, nz)
            if cls == "heavy" and nz > 1.58 and (abs(nx) > 0.115 or co.y < -0.105 * sy):
                w_neck_up = 0.0
                w_head_up = 0.0
            weights = _normalize_top4({
                "Hips": 1.0 - w_spine_up,
                "Spine": w_spine_up * (1.0 - w_chest_up),
                "Chest": w_chest_up * (1.0 - w_neck_up),
                "Neck": w_neck_up * (1.0 - w_head_up),
                "Head": w_head_up,
            })
        for bname, w in weights.items():
            get_vg(bname).add([vi], w, "REPLACE")
    return arm_info


def lower_apose_arms_to_vertical_rest(body_obj, cls, scale_vec, arm_info):
    tune = CLASS_TUNING[cls]
    target_rad = math.radians(tune["target_arm_deg"])
    sx, sy, sz = scale_vec

    arm_data = bpy.data.armatures.new("TempLowerArmatureData")
    arm_obj = bpy.data.objects.new("TempLowerArmature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    created = {}
    for b_name, b_parent, b_pos in BONE_SPECS:
        eb = arm_data.edit_bones.new(b_name)
        if b_name == "ShoulderL":
            p = arm_info["L"]["sh_pt"]
        elif b_name == "ShoulderR":
            p = arm_info["R"]["sh_pt"]
        elif b_name == "ElbowL":
            p = arm_info["L"]["sh_pt"] + arm_info["L"]["u_arm"] * arm_info["L"]["elbow_dist"]
        elif b_name == "ElbowR":
            p = arm_info["R"]["sh_pt"] + arm_info["R"]["u_arm"] * arm_info["R"]["elbow_dist"]
        else:
            p = Vector((b_pos[0] * sx, b_pos[1] * sy, b_pos[2] * sz))
        eb.head = p
        eb.tail = Vector((p.x, p.y, p.z + 0.08))
        eb.roll = 0.0
        if b_parent and b_parent in created:
            eb.parent = created[b_parent]
            eb.use_connect = False
        created[b_name] = eb

    bpy.ops.object.mode_set(mode="POSE")
    for side, sfx in ((-1.0, "L"), (1.0, "R")):
        info = arm_info[sfx]
        delta_roll = max(0.0, info["theta_arm"] - target_rad)
        rot_world_y = side * delta_roll
        rot_world_x = -info["pitch_arm"] * 0.72
        q_world = Euler((rot_world_x, rot_world_y, 0.0), "XYZ").to_quaternion()
        pb = arm_obj.pose.bones[f"Shoulder{sfx}"]
        r_rest = pb.bone.matrix_local.to_quaternion()
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = r_rest.inverted() @ q_world @ r_rest

    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    bpy.context.view_layer.objects.active = body_obj
    mod = body_obj.modifiers.new("BakeAPoseLower", "ARMATURE")
    mod.object = arm_obj
    mod.use_vertex_groups = True
    bpy.ops.object.modifier_apply(modifier=mod.name)

    bpy.data.objects.remove(arm_obj, do_unlink=True)
    bpy.data.armatures.remove(arm_data, do_unlink=True)

    wm_target = Vector((0.265 * sx, 0.015 * sy, 0.960 * sz))
    vg_el_r = body_obj.vertex_groups.get("ElbowR")
    r_pts = []
    if vg_el_r:
        gi = vg_el_r.index
        for v in body_obj.data.vertices:
            for g in v.groups:
                if g.group == gi and g.weight > 0.75:
                    r_pts.append((v.co.x, v.co.y, v.co.z))
                    break
    if r_pts:
        rp = np.array(r_pts)
        hand = rp[rp[:, 2] <= np.percentile(rp[:, 2], 18)].mean(axis=0)
        print(f"  [RestPose:{cls}] Lowered R-hand={np.round(hand, 3)} vs WeaponMount={np.round(wm_target, 3)}")


def partition_meshy_materials(body_obj, cls, scale_vec, orig_lum_map, mats):
    sx, sy, sz = scale_vec
    tune = CLASS_TUNING[cls]
    me = body_obj.data
    me.materials.clear()
    mat_order = ["ArmorPrimary", "ArmorFaction", "ArmorTrim", "CarbonUndersuit", "VisorGlow", "CommsGlow"]
    for mname in mat_order:
        me.materials.append(mats[mname])
    m_idx = {name: i for i, name in enumerate(mat_order)}

    h, w = orig_lum_map.shape
    uv_layer = me.uv_layers.active.data
    vz_lo, vz_hi = tune["visor_z"]
    v_max_x, v_min_y = tune["visor_max_x"], tune["visor_min_y"]

    n_polys = len(me.polygons)
    labels = ["ArmorPrimary"] * n_polys
    visor_verts = set()

    for pi, poly in enumerate(me.polygons):
        c, n = poly.center, poly.normal
        us = [uv_layer[li].uv.x for li in poly.loop_indices]
        vs = [uv_layer[li].uv.y for li in poly.loop_indices]
        u = int(np.clip(np.mean(us) % 1.0, 0.0, 0.9999) * w)
        v = int(np.clip(np.mean(vs) % 1.0, 0.0, 0.9999) * h)
        lum = float(orig_lum_map[v, u])

        nx, ny, nz = c.x / sx, c.y / sy, c.z / sz
        ax = abs(nx)

        # 1. VisorGlow: sculpted dark recessed helmet visor slot
        if vz_lo <= c.z <= vz_hi and abs(c.x) <= v_max_x and c.y >= v_min_y and n.y > 0.16 and lum < 0.38:
            chosen = "VisorGlow"
            for vi in poly.vertices:
                visor_verts.add(vi)
        # 2. CarbonUndersuit: dark charcoal flex joints (neck, armpit/bicep, elbow, gloves, waist, groin, inner thigh, back of knee)
        elif lum < 0.22 and (
            (1.56 <= nz <= 1.68 and ax < 0.12)
            or (ax > 0.16 and 0.72 <= nz <= 1.56)
            or (0.42 <= nz <= 1.24 and (ax < 0.14 or ny < -0.02))
        ):
            chosen = "CarbonUndersuit"
        # 3. ArmorTrim: clean boot clamp straps + Vanguard front belt clasp (zero stray groin faces!)
        elif (
            (0.015 <= nz <= 0.075 and lum < 0.42 and ny > 0.03)
            or (cls == "medium" and 1.02 <= nz <= 1.09 and ny > 0.115 and ax < 0.065 and lum < 0.55)
        ):
            chosen = "ArmorTrim"
        # 4. ArmorFaction: clean seam-bounded anatomical armor islands (zero jagged mid-plate cuts!)
        elif lum >= 0.24 and (
            # Outer shoulder pauldrons (surrounded by dark bicep/armpit/collar seams!)
            (1.43 <= nz <= 1.68 and ax > (0.185 if cls != "heavy" else 0.250))
            # Forearm vambrace gauntlets (isolated between dark elbow & dark gloves!)
            or (0.94 <= nz <= 1.25 and ax > (0.245 if cls != "heavy" else 0.285))
            # Isolated outer thigh armor plates (Light & Medium)
            or (cls != "heavy" and 0.65 <= nz <= 0.87 and ax > 0.150)
            # Isolated knee guard caps (all 3 classes)
            or (0.46 <= nz <= 0.60 and ny > 0.040 and 0.055 <= ax <= 0.23)
            # Heavy armored hip tassets (isolated dark-seamed skirt plates!)
            or (cls == "heavy" and 0.78 <= nz <= 1.06 and ax > 0.185 and ny > -0.05)
            # Sculpted center sternum / abdomen accent block (aligned to each class's actual dark panel seam!)
            or (cls == "light" and 1.15 <= nz <= 1.36 and ax < 0.072 and ny > 0.075)
            or (cls == "medium" and 1.22 <= nz <= 1.38 and ax < 0.095 and ny > 0.095)
            or (cls == "heavy" and 1.24 <= nz <= 1.40 and ax < 0.115 and ny > 0.120)
            # Sleek helmet crown / mohawk crest stripe
            or (nz >= 1.78 and ax < 0.042 and c.z > vz_hi)
        ):
            chosen = "ArmorFaction"
        else:
            chosen = "ArmorPrimary"
        labels[pi] = chosen

    # 2-pass topological edge-neighbor majority smoothing between ArmorPrimary & ArmorFaction
    # Eliminates jagged sawtooth triangle tips along livery boundaries!
    edge_to_polys = {}
    for pi, poly in enumerate(me.polygons):
        vs = list(poly.vertices)
        nv = len(vs)
        for k in range(nv):
            a, b = vs[k], vs[(k + 1) % nv]
            ek = (a, b) if a < b else (b, a)
            edge_to_polys.setdefault(ek, []).append(pi)

    neighbors = [[] for _ in range(n_polys)]
    for plist in edge_to_polys.values():
        if len(plist) == 2:
            a, b = plist
            neighbors[a].append(b)
            neighbors[b].append(a)

    for _ in range(2):
        new_labels = list(labels)
        for pi in range(n_polys):
            cur = labels[pi]
            if cur not in ("ArmorPrimary", "ArmorFaction"):
                continue
            nbrs = neighbors[pi]
            if not nbrs:
                continue
            same = sum(1 for nb in nbrs if labels[nb] == cur)
            opp_name = "ArmorFaction" if cur == "ArmorPrimary" else "ArmorPrimary"
            opp = sum(1 for nb in nbrs if labels[nb] == opp_name)
            if opp >= 2 and opp > same:
                new_labels[pi] = opp_name
        labels = new_labels

    counts = {k: 0 for k in mat_order}
    areas = {k: 0.0 for k in mat_order}
    for pi, poly in enumerate(me.polygons):
        lbl = labels[pi]
        poly.material_index = m_idx[lbl]
        counts[lbl] += 1
        areas[lbl] += poly.area

    tot_area = max(sum(areas.values()), 1e-6)
    summary = " | ".join(f"{k}:{counts[k]}({100*areas[k]/tot_area:.1f}%)" for k in mat_order if counts[k] > 0)
    print(f"  [Mats:{cls}] {summary}")
    if len(visor_verts) < 12:
        raise RuntimeError(f"[{cls}] Too few VisorGlow vertices detected ({len(visor_verts)})")
    return visor_verts


def build_and_export_lod1(cls, spec, source_objs):
    lod1_band_ranges = {
        "ArmorPrimary": (0.04, 0.16),
        "ArmorFaction": (0.24, 0.36),
        "ArmorTrim": (0.44, 0.56),
        "CarbonUndersuit": (0.64, 0.76),
        "VisorGlow": (0.84, 0.96),
        "CommsGlow": (0.84, 0.96),
    }
    lod1_mat = bpy.data.materials.new("TrooperLod1Atlas")
    lod1_mat.use_nodes = True
    bsdf = next(n for n in lod1_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.8, 0.8, 0.8, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.40
    bsdf.inputs["Metallic"].default_value = 0.35

    lod1_parts = []
    for src in source_objs:
        me = src.data.copy()
        mat_names = [m.name if m else "ArmorPrimary" for m in me.materials]
        if not me.uv_layers:
            me.uv_layers.new(name="UVMap")
        uv_data = me.uv_layers.active.data
        for poly in me.polygons:
            mname = mat_names[poly.material_index] if poly.material_index < len(mat_names) else "ArmorPrimary"
            u0, u1 = lod1_band_ranges.get(mname, (0.04, 0.16))
            for li in poly.loop_indices:
                uv_data[li].uv.x = u0 + (uv_data[li].uv.x % 1.0) * (u1 - u0)
                uv_data[li].uv.y = 0.10 + (uv_data[li].uv.y % 1.0) * 0.80
        me.materials.clear()
        me.materials.append(lod1_mat)
        for poly in me.polygons:
            poly.material_index = 0
        dup = bpy.data.objects.new(f"LOD1_{src.name}", me)
        dup.matrix_world = src.matrix_world.copy()
        bpy.context.collection.objects.link(dup)
        lod1_parts.append(dup)

    keep = set(lod1_parts)
    for o in list(bpy.context.scene.objects):
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)

    bpy.ops.object.select_all(action="DESELECT")
    for o in lod1_parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = lod1_parts[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(lod1_parts) > 1:
        bpy.ops.object.join()
    lod1 = bpy.context.view_layer.objects.active
    lod1.name = f"Trooper_{cls}_LOD1"
    lod1.vertex_groups.clear()

    cur_tris = sum(max(1, len(p.vertices) - 2) for p in lod1.data.polygons)
    if cur_tris > 2200:
        dec = lod1.modifiers.new("DecimateLOD1", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = 2050.0 / float(cur_tris)
        dec.delimit = {"UV"}
        bpy.ops.object.modifier_apply(modifier=dec.name)
        cur_tris = sum(max(1, len(p.vertices) - 2) for p in lod1.data.polygons)
        if cur_tris > 2500:
            dec2 = lod1.modifiers.new("DecimateLOD1b", "DECIMATE")
            dec2.decimate_type = "COLLAPSE"
            dec2.ratio = 2100.0 / float(cur_tris)
            dec2.delimit = {"UV"}
            bpy.ops.object.modifier_apply(modifier=dec2.name)

    tri = lod1.modifiers.new("TriangulateLOD1", "TRIANGULATE")
    tri.quad_method = "FIXED"
    tri.keep_custom_normals = True
    bpy.ops.object.modifier_apply(modifier=tri.name)
    lod1.data.validate(verbose=False)

    out_path = os.path.join(BAKED_DIR, f"trooper_{cls}_lod1.glb")
    export_glb(out_path, required_nodes=None, max_tris=2800, expected_z_range=tuple(spec["zRange"]), export_skins=False)


def export_glb(out_path, required_nodes=None, max_tris=None, expected_z_range=None, export_skins=False):
    bpy.context.view_layer.update()
    min_v, max_v = [1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]
    tris, mats, node_names = 0, set(), set()
    for obj in bpy.context.scene.objects:
        node_names.add(obj.name)
        if obj.type == "ARMATURE":
            for b in obj.data.bones:
                node_names.add(b.name)
        elif obj.type == "MESH":
            for p in obj.data.polygons:
                tris += max(1, len(p.vertices) - 2)
            for m in obj.data.materials:
                if m:
                    mats.add(m.name)
            mw = obj.matrix_world
            for v in obj.data.vertices:
                w = mw @ v.co
                for k in range(3):
                    min_v[k] = min(min_v[k], w[k])
                    max_v[k] = max(max_v[k], w[k])

    fname = os.path.basename(out_path)
    if required_nodes:
        missing = [n for n in required_nodes if n not in node_names]
        if missing:
            raise RuntimeError(f"Missing required nodes in {fname}: {missing}")
    if max_tris and tris > max_tris:
        raise RuntimeError(f"{fname} exceeded max_tris: {tris} > {max_tris}")
    if expected_z_range:
        lo, hi = expected_z_range
        if min_v[2] < lo - 0.03 or max_v[2] > hi + 0.03:
            raise RuntimeError(f"{fname} Z bounds [{min_v[2]:.3f}, {max_v[2]:.3f}] outside [{lo}, {hi}]")

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=not export_skins,
        export_skins=export_skins,
        export_all_influences=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_lights=False,
        export_cameras=False,
    )
    kb = os.path.getsize(out_path) / 1024.0
    dx, dy, dz = max_v[0] - min_v[0], max_v[1] - min_v[1], max_v[2] - min_v[2]
    print(f"  [GLB] {fname:<24} | {tris:5d} tris | {kb:7.1f} KB | size=({dx:4.2f},{dy:4.2f},{dz:4.2f}) | Z:[{min_v[2]:5.3f},{max_v[2]:5.3f}] | mats={sorted(mats)}")
    return tris


def ingest_trooper_class(spec):
    t0 = time.time()
    cls, asset_key = spec["key"], spec["assetKey"]
    scale_vec = tuple(spec["scale"])
    sx, sy, sz = scale_vec
    target_h = float(spec["targetHeight"])
    tune = CLASS_TUNING[cls]

    raw_glb = os.path.join(RAW_MESHY_DIR, f"{asset_key}.glb")
    if not os.path.exists(raw_glb):
        raise FileNotFoundError(f"Raw Meshy GLB missing: {raw_glb}")

    print(f"\n=== Ingesting {asset_key} ({spec['className']} — {spec['role']}) ===")
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=raw_glb)

    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError(f"[{cls}] No mesh objects imported from {raw_glb}")
    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(mesh_objs) > 1:
        bpy.ops.object.join()
    body = bpy.context.view_layer.objects.active
    body.name = "MeshyBody"
    for o in list(bpy.context.scene.objects):
        if o != body:
            bpy.data.objects.remove(o, do_unlink=True)

    src_mat = body.data.materials[0] if body.data.materials else None
    alb_path, nrm_path, orm_path, orig_lum_map, armor_uv_patch = extract_and_normalize_meshy_textures(src_mat, cls)

    pts = np.array([(v.co.x, v.co.y, v.co.z) for v in body.data.vertices], dtype=np.float64)
    mn, mx = pts.min(axis=0), pts.max(axis=0)
    span = mx - mn
    body.rotation_mode = "XYZ"
    if span[1] > span[0] * 1.15:
        body.rotation_euler.z = math.pi * 0.5
        bpy.ops.object.select_all(action="DESELECT")
        body.select_set(True)
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        pts = np.array([(v.co.x, v.co.y, v.co.z) for v in body.data.vertices], dtype=np.float64)
        mn, mx = pts.min(axis=0), pts.max(axis=0)
        span = mx - mn

    foot_y = float(pts[pts[:, 2] < mn[2] + 0.06 * span[2], 1].mean())
    ankle_y = float(pts[(pts[:, 2] > mn[2] + 0.12 * span[2]) & (pts[:, 2] < mn[2] + 0.22 * span[2]), 1].mean())
    if foot_y < ankle_y:
        body.rotation_euler.z = math.pi
        bpy.ops.object.select_all(action="DESELECT")
        body.select_set(True)
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
        pts = np.array([(v.co.x, v.co.y, v.co.z) for v in body.data.vertices], dtype=np.float64)
        mn, mx = pts.min(axis=0), pts.max(axis=0)
        span = mx - mn

    s_uni = target_h / max(span[2], 1e-4)
    rx_mul, ry_mul = tune["xy_ratio"]
    cx = 0.5 * (mn[0] + mx[0])
    torso_pts = pts[(pts[:, 2] > mn[2] + 0.35 * span[2]) & (pts[:, 2] < mn[2] + 0.78 * span[2]) & (np.abs(pts[:, 0] - cx) < 0.22 * span[2])]
    cy = float(np.median(torso_pts[:, 1])) if len(torso_pts) > 0 else 0.5 * (mn[1] + mx[1])
    z_min = float(mn[2])
    for v in body.data.vertices:
        v.co = Vector(((v.co.x - cx) * s_uni * rx_mul, (v.co.y - cy) * s_uni * ry_mul, (v.co.z - z_min) * s_uni))
    body.data.update()

    y_clamp = tune["dorsal_y_clamp"]
    recessed = 0
    for v in body.data.vertices:
        if abs(v.co.x) < 0.19 * sx and 1.12 * sz <= v.co.z <= 1.64 * sz and v.co.y < y_clamp:
            fx = 1.0 - hermite(0.12 * sx, 0.19 * sx, abs(v.co.x))
            fz = hermite(1.12 * sz, 1.22 * sz, v.co.z) * (1.0 - hermite(1.56 * sz, 1.64 * sz, v.co.z))
            blend = fx * fz
            v.co.y = v.co.y * (1.0 - blend) + (y_clamp + (v.co.y - y_clamp) * 0.15) * blend
            recessed += 1
    if recessed > 0:
        print(f"  [Backplate:{cls}] Recessed {recessed} dorsal vertices behind y={y_clamp:.3f}")

    bm_chk = bmesh.new()
    bm_chk.from_mesh(body.data)
    bmesh.ops.recalc_face_normals(bm_chk, faces=bm_chk.faces)
    bm_chk.to_mesh(body.data)
    bm_chk.free()
    set_smooth_shading(body.data, True)

    head_pts = np.array([(v.co.x, v.co.y, v.co.z) for v in body.data.vertices if 1.68 * sz <= v.co.z <= 1.84 * sz and abs(v.co.x) < 0.16 * sx])
    head_right_x = float(np.percentile(head_pts[:, 0], 96)) if len(head_pts) > 10 else 0.098 * sx

    mats = build_shared_materials(alb_path, nrm_path, orm_path)
    visor_verts = partition_meshy_materials(body, cls, scale_vec, orig_lum_map, mats)
    arm_info = measure_apose_arms_and_skin_body(body, cls, scale_vec, visor_verts)
    lower_apose_arms_to_vertical_rest(body, cls, scale_vec, arm_info)

    z_floor = min(v.co.z for v in body.data.vertices)
    if abs(z_floor) > 1e-4:
        for v in body.data.vertices:
            v.co.z -= z_floor
        body.data.update()

    hw_parts = build_class_jetpack_and_comms(cls, mats, scale_vec, armor_uv_patch, head_right_x)
    for hw_obj, bone_name in hw_parts:
        vg = hw_obj.vertex_groups.new(name=bone_name)
        vg.add(list(range(len(hw_obj.data.vertices))), 1.0, "REPLACE")

    arm_obj = create_canonical_armature(scale_vec, name="TrooperArmature")
    all_parts = [body] + [p[0] for p in hw_parts]
    bpy.ops.object.select_all(action="DESELECT")
    for o in all_parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    skinned = bpy.context.view_layer.objects.active
    skinned.name = "TrooperSkinnedMesh"
    skinned.parent = arm_obj

    for v in skinned.data.vertices:
        if len(v.groups) == 0:
            vg = skinned.vertex_groups.get("TrooperRoot") or skinned.vertex_groups.new(name="TrooperRoot")
            vg.add([v.index], 1.0, "REPLACE")

    # Triangulate BEFORE adding Armature modifier (zero modifier-order warnings!)
    tri = skinned.modifiers.new("TriangulateLOD0", "TRIANGULATE")
    tri.quad_method = "FIXED"
    tri.keep_custom_normals = True
    bpy.ops.object.select_all(action="DESELECT")
    skinned.select_set(True)
    bpy.context.view_layer.objects.active = skinned
    bpy.ops.object.modifier_apply(modifier=tri.name)

    arm_mod = skinned.modifiers.new("TrooperSkin", "ARMATURE")
    arm_mod.object = arm_obj
    arm_mod.use_vertex_groups = True

    bpy.ops.outliner.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)
    export_glb(
        os.path.join(BAKED_DIR, f"{asset_key}.glb"),
        required_nodes=REQUIRED_24,
        max_tris=int(spec["maxTris"]),
        expected_z_range=tuple(spec["zRange"]),
        export_skins=True,
    )

    # Snapshot exact rest-pose mesh directly from skinned for 1-primitive UV-banded LOD1
    build_and_export_lod1(cls, spec, [skinned])
    print(f"=== {asset_key} complete in {time.time() - t0:.1f}s ===")


def apply_runtime_team_tint_blender(team_key):
    pal = TEAM_PALETTE[team_key]
    p_lin = srgb_hex_to_linear(pal["primary"])
    f_lin = srgb_hex_to_linear(pal["faction"])
    t_lin = srgb_hex_to_linear(pal["trim"])
    v_lin = srgb_hex_to_linear(pal["visor"])
    c_lin = srgb_hex_to_linear(pal["comms"])

    def mul_tint(nt, bsdf, rgb_lin):
        bc_in = bsdf.inputs["Base Color"]
        if bc_in.is_linked:
            src = bc_in.links[0].from_socket
            mul = nt.nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            mul.inputs["B"].default_value = (*rgb_lin, 1.0)
            nt.links.new(src, mul.inputs["A"])
            nt.links.new(mul.outputs["Result"], bc_in)
        else:
            bc_in.default_value = (*rgb_lin, 1.0)

    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        n = mat.name.lower()
        if "armorprimary" in n:
            mul_tint(nt, bsdf, p_lin)
        elif "armorfaction" in n:
            mul_tint(nt, bsdf, f_lin)
        elif "armortrim" in n:
            bsdf.inputs["Base Color"].default_value = (*t_lin, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.28
            bsdf.inputs["Metallic"].default_value = 0.80
        elif "carbonundersuit" in n:
            bsdf.inputs["Base Color"].default_value = (0.045, 0.052, 0.062, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.84
            bsdf.inputs["Metallic"].default_value = 0.12
        elif "visorglow" in n:
            bsdf.inputs["Base Color"].default_value = (*v_lin, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.05
            bsdf.inputs["Metallic"].default_value = 0.70
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (*v_lin, 1.0)
                bsdf.inputs["Emission Strength"].default_value = 2.8
        elif "commsglow" in n:
            bsdf.inputs["Base Color"].default_value = (*c_lin, 1.0)
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (*c_lin, 1.0)
                bsdf.inputs["Emission Strength"].default_value = 3.2


def setup_trooper_studio(scene, dark_mode=False, show_grid=True):
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.08, 0.10, 0.14, 1.0) if dark_mode else (0.20, 0.23, 0.27, 1.0)
    bg.inputs["Strength"].default_value = 0.65 if dark_mode else 0.70

    bpy.ops.mesh.primitive_plane_add(size=16.0, location=(0.0, 0.0, -0.002))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    fmat = bpy.data.materials.new("StudioFloorMat")
    fmat.use_nodes = True
    bsdf = next(n for n in fmat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.16, 0.19, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.78
    bsdf.inputs["Metallic"].default_value = 0.08
    floor.data.materials.append(fmat)

    bar_mat = bpy.data.materials.new("HeightGridMat")
    bar_mat.use_nodes = True
    b_bsdf = next(n for n in bar_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b_bsdf.inputs["Base Color"].default_value = (0.35, 0.44, 0.56, 1.0)
    if "Emission Color" in b_bsdf.inputs:
        b_bsdf.inputs["Emission Color"].default_value = (0.32, 0.52, 0.72, 1.0)
        b_bsdf.inputs["Emission Strength"].default_value = 0.55
    for hz in ((0.5, 1.0, 1.5, 2.0) if show_grid else ()):
        bm = bmesh.new()
        add_box_bm(bm, (0.0, -1.6, hz), (2.6, 0.006, 0.008))
        me = bpy.data.meshes.new(f"Grid_{hz}")
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(f"Grid_{hz}", me)
        o.data.materials.append(bar_mat)
        scene.collection.objects.link(o)

    def add_area(name, loc, target, energy, size, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy
        ld.size = size
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = Vector(loc)
        lo.rotation_euler = (Vector(target) - lo.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    add_area("Key", (-2.2, 2.8, 3.0), (0.0, 0.0, 1.08), 320.0, 2.4, (1.0, 0.97, 0.94))
    add_area("Fill", (2.8, 2.2, 2.0), (0.0, 0.0, 1.00), 150.0, 3.0, (0.82, 0.90, 1.0))
    add_area("Rim", (0.8, -3.0, 2.6), (0.0, 0.0, 1.25), 240.0, 2.0, (0.78, 0.92, 1.0))

    cam_d = bpy.data.cameras.new("Cam")
    cam_d.lens = 64.0
    cam = bpy.data.objects.new("Cam", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam


def set_pb_rot(arm_obj, bname, rx=0.0, ry=0.0, rz=0.0, order="XYZ", loc=None):
    pb = arm_obj.pose.bones.get(bname)
    if not pb:
        return
    pb.rotation_mode = order
    pb.rotation_euler = Euler((rx, ry, rz), order)
    if loc is not None:
        pb.location = Vector(loc)


def apply_trooper_anim_pose(arm_obj, pose_name, attach_weapon=False, add_nozzle_plumes=False):
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((0.0, 0.0, 0.0), "XYZ")
        pb.location = Vector((0.0, 0.0, 0.0))

    wm_pitch, wm_yaw = 0.0, 0.0
    if pose_name == "hero_idle":
        set_pb_rot(arm_obj, "Hips", rx=-0.02, ry=-0.08, loc=(0.0, -0.02, 0.0))
        set_pb_rot(arm_obj, "Spine", rx=-0.02, ry=-0.04)
        set_pb_rot(arm_obj, "Chest", rx=-0.02, ry=-0.04)
        set_pb_rot(arm_obj, "Head", rx=0.02, ry=0.14)
        set_pb_rot(arm_obj, "ShoulderL", rx=0.06, ry=-0.06, rz=-0.16, order="YXZ")
        set_pb_rot(arm_obj, "ElbowL", rx=0.22)
        set_pb_rot(arm_obj, "ShoulderR", rx=0.06, ry=0.06, rz=0.16, order="YXZ")
        set_pb_rot(arm_obj, "ElbowR", rx=0.22)
        set_pb_rot(arm_obj, "HipL", rx=0.06, rz=-0.04)
        set_pb_rot(arm_obj, "KneeL", rx=-0.10)
        set_pb_rot(arm_obj, "AnkleL", rx=0.04)
        set_pb_rot(arm_obj, "HipR", rx=-0.05, rz=0.04)
        set_pb_rot(arm_obj, "KneeR", rx=-0.08)
        set_pb_rot(arm_obj, "AnkleR", rx=0.05)
    elif pose_name == "combat_aim":
        set_pb_rot(arm_obj, "Hips", rx=-0.03, ry=-0.14, loc=(0.0, -0.02, 0.0))
        set_pb_rot(arm_obj, "Spine", rx=-0.03, ry=-0.10)
        set_pb_rot(arm_obj, "Chest", rx=-0.02, ry=-0.10)
        set_pb_rot(arm_obj, "Head", rx=0.02, ry=0.30)
        set_pb_rot(arm_obj, "ShoulderL", rx=0.70, ry=-0.58, rz=-0.35, order="YXZ")
        set_pb_rot(arm_obj, "ElbowL", rx=0.73)
        set_pb_rot(arm_obj, "ShoulderR", rx=0.24, ry=0.56, rz=-0.06, order="YXZ")
        set_pb_rot(arm_obj, "ElbowR", rx=1.32)
        set_pb_rot(arm_obj, "HipL", rx=0.14, rz=-0.06)
        set_pb_rot(arm_obj, "KneeL", rx=-0.24)
        set_pb_rot(arm_obj, "AnkleL", rx=0.10)
        set_pb_rot(arm_obj, "HipR", rx=-0.10, rz=0.06)
        set_pb_rot(arm_obj, "KneeR", rx=-0.18)
        set_pb_rot(arm_obj, "AnkleR", rx=0.08)
        wm_pitch, wm_yaw = 0.0, 0.36
    elif pose_name == "ski_tuck":
        set_pb_rot(arm_obj, "Hips", rx=-0.22, ry=0.08, rz=0.16, loc=(0.0, -0.18, 0.0))
        set_pb_rot(arm_obj, "Spine", rx=-0.26)
        set_pb_rot(arm_obj, "Chest", rx=-0.18)
        set_pb_rot(arm_obj, "Head", rx=0.30, rz=-0.08)
        set_pb_rot(arm_obj, "WingL", ry=-0.44, rz=0.24)
        set_pb_rot(arm_obj, "WingR", ry=0.44, rz=-0.24)
        set_pb_rot(arm_obj, "ShoulderL", rx=-0.30, ry=-0.14, rz=-0.46, order="YXZ")
        set_pb_rot(arm_obj, "ElbowL", rx=0.42)
        set_pb_rot(arm_obj, "ShoulderR", rx=0.68, ry=0.16, rz=-0.06, order="YXZ")
        set_pb_rot(arm_obj, "ElbowR", rx=1.08)
        set_pb_rot(arm_obj, "HipL", rx=0.58, rz=-0.12)
        set_pb_rot(arm_obj, "KneeL", rx=-1.08)
        set_pb_rot(arm_obj, "AnkleL", rx=0.46)
        set_pb_rot(arm_obj, "HipR", rx=0.44, rz=0.12)
        set_pb_rot(arm_obj, "KneeR", rx=-0.96)
        set_pb_rot(arm_obj, "AnkleR", rx=0.42)
        wm_pitch, wm_yaw = 0.0, 0.08
    elif pose_name == "jetpack_flight":
        set_pb_rot(arm_obj, "Hips", rx=-0.32, loc=(0.0, 0.08, 0.0))
        set_pb_rot(arm_obj, "Spine", rx=-0.12)
        set_pb_rot(arm_obj, "Chest", rx=-0.06)
        set_pb_rot(arm_obj, "Head", rx=0.22)
        set_pb_rot(arm_obj, "WingL", ry=-0.44, rz=0.242)
        set_pb_rot(arm_obj, "WingR", ry=0.44, rz=-0.242)
        set_pb_rot(arm_obj, "ShoulderL", rx=-0.26, ry=-0.12, rz=-0.52, order="YXZ")
        set_pb_rot(arm_obj, "ElbowL", rx=0.36)
        set_pb_rot(arm_obj, "ShoulderR", rx=0.54, ry=0.18, rz=-0.06, order="YXZ")
        set_pb_rot(arm_obj, "ElbowR", rx=1.12)
        set_pb_rot(arm_obj, "HipL", rx=0.38, rz=-0.08)
        set_pb_rot(arm_obj, "KneeL", rx=-0.78)
        set_pb_rot(arm_obj, "AnkleL", rx=-0.28)
        set_pb_rot(arm_obj, "HipR", rx=-0.26, rz=0.08)
        set_pb_rot(arm_obj, "KneeR", rx=-0.34)
        set_pb_rot(arm_obj, "AnkleR", rx=-0.36)
        wm_pitch, wm_yaw = 0.0, 0.08
    elif pose_name == "heavy_stride":
        set_pb_rot(arm_obj, "Hips", rx=-0.12, ry=0.02, loc=(0.0, -0.02, 0.0))
        set_pb_rot(arm_obj, "Spine", rx=-0.10, ry=-0.16)
        set_pb_rot(arm_obj, "Chest", rx=-0.06, ry=-0.15)
        set_pb_rot(arm_obj, "Head", rx=0.06, ry=0.20)
        set_pb_rot(arm_obj, "ShoulderL", rx=0.86, ry=-0.58, rz=-0.35, order="YXZ")
        set_pb_rot(arm_obj, "ElbowL", rx=0.73)
        set_pb_rot(arm_obj, "ShoulderR", rx=0.36, ry=0.54, rz=-0.06, order="YXZ")
        set_pb_rot(arm_obj, "ElbowR", rx=1.30)
        set_pb_rot(arm_obj, "HipL", rx=0.66)
        set_pb_rot(arm_obj, "KneeL", rx=-0.42)
        set_pb_rot(arm_obj, "AnkleL", rx=0.08)
        set_pb_rot(arm_obj, "HipR", rx=-0.50)
        set_pb_rot(arm_obj, "KneeR", rx=-0.95)
        set_pb_rot(arm_obj, "AnkleR", rx=0.34)
        wm_pitch, wm_yaw = 0.0, 0.36

    wm_pb = arm_obj.pose.bones.get("WeaponMount")
    if wm_pb is not None:
        q_chain = Quaternion()
        for bname in ("Hips", "Spine", "Chest", "ShoulderR", "ElbowR"):
            pb = arm_obj.pose.bones.get(bname)
            if pb:
                q_chain = q_chain @ pb.rotation_euler.to_quaternion()
        q_target = Euler((wm_pitch, wm_yaw, 0.0), "YXZ").to_quaternion()
        wm_pb.rotation_mode = "QUATERNION"
        wm_pb.rotation_quaternion = q_chain.inverted() @ q_target

    bpy.context.view_layer.update()

    if attach_weapon and wm_pb is not None:
        w_glb = os.path.join(BAKED_DIR, "weapon_discus.glb")
        if os.path.exists(w_glb):
            before = set(bpy.context.scene.objects)
            bpy.ops.import_scene.gltf(filepath=w_glb)
            roots = [o for o in bpy.context.scene.objects if o not in before and o.parent is None]
            holder = bpy.data.objects.new("WeaponHolder", None)
            bpy.context.scene.collection.objects.link(holder)
            bone_world = arm_obj.matrix_world @ wm_pb.matrix
            gltf_offset = Matrix.Translation(Vector((0.0, 0.085, -0.05)))
            rx_m90 = Matrix.Rotation(-math.pi * 0.5, 4, "X")
            holder.matrix_world = bone_world @ gltf_offset @ rx_m90 @ Matrix.Diagonal((0.88, 0.88, 0.88, 1.0))
            for r in roots:
                r.parent = holder

    if add_nozzle_plumes:
        pmat = bpy.data.materials.new("CyanNozzleMarker")
        pmat.use_nodes = True
        bsdf = next(n for n in pmat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = (0.15, 0.92, 1.0, 1.0)
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (0.15, 0.92, 1.0, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 4.2
        for nname in ("NozzleL", "NozzleR"):
            npb = arm_obj.pose.bones.get(nname)
            if not npb:
                continue
            bm = bmesh.new()
            bmesh.ops.create_cone(
                bm, cap_ends=True, cap_tris=False, segments=12, radius1=0.048, radius2=0.008, depth=0.44,
                matrix=Matrix.Translation((0.0, -0.30, 0.0)) @ Matrix.Rotation(-math.pi * 0.5, 4, "X"),
            )
            me = bpy.data.meshes.new(f"Plume_{nname}")
            bm.to_mesh(me)
            bm.free()
            po = bpy.data.objects.new(f"Plume_{nname}", me)
            po.data.materials.append(pmat)
            bpy.context.scene.collection.objects.link(po)
            po.matrix_world = arm_obj.matrix_world @ npb.matrix


def compose_sheet(tiles, cols, rows, tile_w, tile_h, out_jpg, title):
    js = f"""
    import sharp from 'sharp';
    const tiles = {json.dumps(tiles)};
    const cols = {cols}, rows = {rows}, w = {tile_w}, h = {tile_h}, hdr = 48;
    const title = {json.dumps(title)};
    const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const comps = [];
    const titleSvg = Buffer.from(`<svg width="${{cols*w}}" height="${{hdr}}"><rect width="${{cols*w}}" height="${{hdr}}" fill="#0d121a"/><text x="20" y="32" font-family="Helvetica,Arial,sans-serif" font-size="22" font-weight="bold" fill="#e6f1ff">${{esc(title)}}</text></svg>`);
    comps.push({{ input: titleSvg, left: 0, top: 0 }});
    for (let i = 0; i < tiles.length; i++) {{
      const t = tiles[i];
      const col = i % cols, row = Math.floor(i / cols);
      const bar = Buffer.from(`<svg width="${{w}}" height="36"><rect width="${{w}}" height="36" fill="rgba(8,12,18,0.82)"/><text x="14" y="24" font-family="Helvetica,Arial,sans-serif" font-size="16" font-weight="bold" fill="#f0f6ff">${{esc(t.label)}}</text></svg>`);
      const buf = await sharp(t.path).resize(w, h).composite([{{ input: bar, left: 0, top: h - 36 }}]).toBuffer();
      comps.push({{ input: buf, left: col * w, top: hdr + row * h }});
    }}
    await sharp({{ create: {{ width: cols * w, height: hdr + rows * h, channels: 3, background: {{ r: 13, g: 18, b: 26 }} }} }})
      .composite(comps)
      .jpeg({{ quality: 92 }})
      .toFile({json.dumps(out_jpg)});
    console.log("WROTE " + {json.dumps(out_jpg)});
    """
    subprocess.run(["node", "--input-type=module", "-e", js], cwd=PROJECT_ROOT, check=True)


def render_lineup_studio_sheet(out_jpg, samples=20):
    w, h = 720, 820
    panels = [
        ("light", "crimson_talon", "STRIDER (Light 1.84m) | Crimson Talon"),
        ("medium", "crimson_talon", "VANGUARD (Medium 1.96m) | Crimson Talon"),
        ("heavy", "crimson_talon", "JUGGERNAUT (Heavy 2.12m) | Crimson Talon"),
        ("light", "azure_spire", "STRIDER (Light 1.84m) | Azure Spire"),
        ("medium", "azure_spire", "VANGUARD (Medium 1.96m) | Azure Spire"),
        ("heavy", "azure_spire", "JUGGERNAUT (Heavy 2.12m) | Azure Spire"),
    ]
    tiles = []
    for idx, (cls, team, label) in enumerate(panels):
        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=w, height=h)
        bpy.ops.import_scene.gltf(filepath=os.path.join(BAKED_DIR, f"trooper_{cls}.glb"))
        apply_runtime_team_tint_blender(team)
        arm = next((o for o in scene.objects if o.type == "ARMATURE"), None)
        if arm:
            apply_trooper_anim_pose(arm, "hero_idle")
        cam = setup_trooper_studio(scene, dark_mode=False)
        cam.data.lens = 64.0
        cam.location = Vector((-0.46, 4.45, 1.28))
        cam.rotation_euler = (Vector((0.0, 0.0, 1.08)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        tile_path = os.path.join(TILE_DIR, f"lineup_{idx}_{cls}_{team}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": label})
    compose_sheet(tiles, 3, 2, w, h, out_jpg, "Starcrest v19.2 (STARCREST-153) — Meshy AI Exo-Troopers Fixed-Camera Lineup (Crimson vs Azure)")


def render_poses_studio_sheet(out_jpg, samples=20):
    w, h = 720, 820
    panels = [
        ("light", "crimson_talon", "combat_aim", True, False, (-1.15, 3.65, 1.28), (0.04, 0.0, 1.02),
         "Strider (Light) | Two-Handed Aim + 3P Spinfusor"),
        ("medium", "azure_spire", "combat_aim", True, False, (-1.20, 3.80, 1.34), (0.04, 0.0, 1.08),
         "Vanguard (Medium) | Two-Handed Aim + 3P Spinfusor"),
        ("heavy", "crimson_talon", "combat_aim", True, False, (-1.35, 4.10, 1.44), (0.04, 0.0, 1.15),
         "Juggernaut (Heavy) | Two-Handed Aim + 3P Spinfusor"),
        ("light", "azure_spire", "ski_tuck", True, True, (-1.85, 3.20, 1.15), (0.0, -0.04, 0.92),
         "Strider (Light) | Alpine Ski Tuck (Knee -1.08, Wings Flared)"),
        ("medium", "crimson_talon", "jetpack_flight", False, True, (1.65, -3.55, 1.48), (0.0, -0.06, 1.12),
         "Vanguard (Medium) | Rear-3/4 Jet Flight (Wings +0.44, Nozzles)"),
        ("heavy", "azure_spire", "heavy_stride", True, False, (2.35, 3.25, 1.32), (0.0, 0.0, 1.08),
         "Juggernaut (Heavy) | Heavy Combat Stride (Leg & Silhouette Check)"),
    ]
    tiles = []
    for idx, (cls, team, pose, weapon, plumes, cam_loc, cam_tgt, label) in enumerate(panels):
        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=w, height=h)
        bpy.ops.import_scene.gltf(filepath=os.path.join(BAKED_DIR, f"trooper_{cls}.glb"))
        apply_runtime_team_tint_blender(team)
        arm = next((o for o in scene.objects if o.type == "ARMATURE"), None)
        if arm:
            apply_trooper_anim_pose(arm, pose, attach_weapon=weapon, add_nozzle_plumes=plumes)
        cam = setup_trooper_studio(scene, dark_mode=True, show_grid=False)
        cam.data.lens = 58.0
        cam.location = Vector(cam_loc)
        cam.rotation_euler = (Vector(cam_tgt) - cam.location).to_track_quat("-Z", "Y").to_euler()
        tile_path = os.path.join(TILE_DIR, f"pose_{idx}_{cls}_{pose}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": label})
    compose_sheet(tiles, 3, 2, w, h, out_jpg, "Starcrest v19.2 (STARCREST-153) — Live trooperAnim.ts Deformation, 3P Weapon & Jetpack Audit")


def main():
    args = parse_args()
    manifest_path = args.manifest if os.path.isabs(args.manifest) else os.path.join(PROJECT_ROOT, args.manifest)
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    only = {s.strip().lower() for s in args.only.split(",") if s.strip()} if args.only else None
    t_all = time.time()
    if not args.renders_only:
        for spec in manifest["assets"]:
            if only and spec["key"] not in only and spec["assetKey"] not in only:
                continue
            ingest_trooper_class(spec)
    if not args.skip_renders:
        print("\n=== Rendering Dual 6-Panel Cycles Metal Studio Sheets ===")
        render_lineup_studio_sheet(args.lineup_sheet, samples=args.samples)
        render_poses_studio_sheet(args.poses_sheet, samples=args.samples)
    print(f"\n=== Starcrest v19.2 Trooper Ingest Pipeline Done in {time.time() - t_all:.1f}s ===")


if __name__ == "__main__":
    main()
