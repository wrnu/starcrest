"""
Starcrest v3 — Fast Cycles 2K Hard-Surface Trim Sheet & Pine Bough Atlas (STARCREST-011)

Bakes:
  1. assets_raw/trim/trim_albedo.png  (2048x2048 sRGB, de-lit albedo + subtle AO crevice grime)
  2. assets_raw/trim/trim_normal.png  (2048x2048 Linear, OpenGL Tangent Normal)
  3. assets_raw/trim/trim_orm.png     (2048x2048 Linear, R=AO, G=Roughness, B=Metalness)
  4. assets_raw/foliage/pine_bough_albedo.png (1024x1024 sRGB RGBA with alpha mask)
  5. assets_raw/foliage/pine_bough_normal.png (1024x1024 Linear OpenGL Normal)
  6. assets_raw/foliage/pine_bough_orm.png    (1024x1024 Linear R=AO, G=Roughness, B=Metalness)

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_trim_sheet.py
"""

import functools
import math
import os
import random
import sys
import time
import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector, Euler

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
CC0_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "cc0")
TRIM_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "trim")
FOLIAGE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "foliage")
os.makedirs(TRIM_DIR, exist_ok=True)
os.makedirs(FOLIAGE_DIR, exist_ok=True)


def configure_cycles(samples=4):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 1
    scene.cycles.diffuse_bounces = 0
    scene.cycles.glossy_bounces = 0
    scene.cycles.ao_bounces = 1
    # Fast CPU multithreading on 10-core M1 Max avoids Metal JIT shader warmup overhead
    # for 1-8 sample technical data bakes (~10s total vs ~45s JIT compile).
    use_gpu = "--gpu" in sys.argv
    if use_gpu:
        prefs = bpy.context.preferences.addons.get("cycles")
        if prefs is not None:
            cprefs = prefs.preferences
            try:
                cprefs.compute_device_type = "METAL"
                cprefs.get_devices()
                for d in cprefs.devices:
                    d.use = (d.type == "METAL")
                scene.cycles.device = "GPU"
                return
            except Exception:
                pass
    scene.cycles.device = "CPU"


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    configure_cycles(samples=4)


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def find_cc0_map(asset_id, map_name):
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        p = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(p):
            return p
    raise FileNotFoundError(f"Missing CC0 map {asset_id}/{map_name}")


def make_pbr_cc0_material(
    name,
    cc0_id,
    tint=(1.0, 1.0, 1.0, 1.0),
    metallic=0.0,
    rough_mult=1.0,
    rough_bias=0.0,
    uv_scale=0.75,
    edge_wear_strength=0.28,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    links.new(tc.outputs["Object"], mapping.inputs["Vector"])

    diff_tex = nodes.new("ShaderNodeTexImage")
    diff_tex.image = load_image(find_cc0_map(cc0_id, "Diffuse"), "sRGB")
    diff_tex.projection = "BOX"
    diff_tex.projection_blend = 0.15
    links.new(mapping.outputs["Vector"], diff_tex.inputs["Vector"])

    arm_tex = nodes.new("ShaderNodeTexImage")
    arm_tex.image = load_image(find_cc0_map(cc0_id, "arm"), "Non-Color")
    arm_tex.projection = "BOX"
    arm_tex.projection_blend = 0.15
    links.new(mapping.outputs["Vector"], arm_tex.inputs["Vector"])

    nor_tex = nodes.new("ShaderNodeTexImage")
    nor_tex.image = load_image(find_cc0_map(cc0_id, "nor_gl"), "Non-Color")
    nor_tex.projection = "BOX"
    nor_tex.projection_blend = 0.15
    links.new(mapping.outputs["Vector"], nor_tex.inputs["Vector"])

    # Desaturate warm metal rust & lift linear reflectance for crisp aerospace PBR metals
    hsv_trim = nodes.new("ShaderNodeHueSaturation")
    hsv_trim.inputs["Saturation"].default_value = 0.22 if cc0_id in ("metal_plate_02", "blue_metal_plate") else 0.65
    links.new(diff_tex.outputs["Color"], hsv_trim.inputs["Color"])

    lin_gain = 3.8 if cc0_id == "metal_plate_02" else (5.0 if cc0_id == "blue_metal_plate" else 1.25)
    mix_tint = nodes.new("ShaderNodeVectorMath")
    mix_tint.operation = "MULTIPLY"
    mix_tint.inputs[1].default_value = (tint[0] * lin_gain, tint[1] * lin_gain, tint[2] * lin_gain)
    links.new(hsv_trim.outputs["Color"], mix_tint.inputs[0])

    # Pointiness edge-wear (instant, zero extra rays!)
    geom = nodes.new("ShaderNodeNewGeometry")
    edge_ramp = nodes.new("ShaderNodeValToRGB")
    edge_ramp.color_ramp.elements[0].position = 0.515
    edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    edge_ramp.color_ramp.elements[1].position = 0.57
    edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

    mix_edge = nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    mix_edge.blend_type = "MIX"
    mix_edge.inputs["B"].default_value = (0.72, 0.76, 0.80, 1.0)
    edge_scale = nodes.new("ShaderNodeMath")
    edge_scale.operation = "MULTIPLY"
    edge_scale.inputs[1].default_value = edge_wear_strength
    links.new(edge_ramp.outputs["Color"], edge_scale.inputs[0])
    links.new(edge_scale.outputs["Value"], mix_edge.inputs["Factor"])
    links.new(mix_tint.outputs["Vector"], mix_edge.inputs["A"])
    links.new(mix_edge.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness from ARM.G
    sep_arm = nodes.new("ShaderNodeSeparateColor")
    links.new(arm_tex.outputs["Color"], sep_arm.inputs["Color"])
    r_mul = nodes.new("ShaderNodeMath")
    r_mul.operation = "MULTIPLY_ADD"
    r_mul.inputs[1].default_value = rough_mult
    r_mul.inputs[2].default_value = rough_bias
    r_mul.use_clamp = True
    links.new(sep_arm.outputs["Green"], r_mul.inputs[0])
    links.new(r_mul.outputs["Value"], bsdf.inputs["Roughness"])

    bsdf.inputs["Metallic"].default_value = metallic

    # Normal from CC0 normal map + real geometric bevels on the high-poly mesh
    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.85
    links.new(nor_tex.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    mat["starcrest_metallic"] = float(metallic)
    return mat


def bm_box(bm, sx, sy, sz, cx, cy, cz, bevel_w=0.0):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    mat = Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.transform(bm, matrix=mat, verts=verts)
    if bevel_w > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel_w, segments=2, affect="EDGES", clamp_overlap=True)


def bm_cyl(bm, r, h, cx, cy, cz, segs=12, rot=(0, 0, 0)):
    ret = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r, radius2=r, depth=h
    )
    verts = ret["verts"]
    mat = Matrix.Translation((cx, cy, cz)) @ Euler(rot).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=mat, verts=verts)


def create_obj_from_bm(name, bm, mat, smooth=True):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = smooth
    return obj


def build_trim_sheet():
    t0 = time.time()
    print("=" * 80)
    print("Building 2K Hard-Surface Trim Sheet -> assets_raw/trim/")
    print("=" * 80)
    reset_scene()

    mat_concrete = make_pbr_cc0_material(
        "TrimConcrete", "brushed_concrete_03",
        tint=(0.76, 0.81, 0.86, 1.0), metallic=0.04, rough_mult=0.95, rough_bias=0.06,
        uv_scale=0.65, edge_wear_strength=0.22
    )
    mat_concrete_dark = make_pbr_cc0_material(
        "TrimConcreteRecess", "brushed_concrete_03",
        tint=(0.30, 0.34, 0.40, 1.0), metallic=0.12, rough_mult=1.0, rough_bias=0.10,
        uv_scale=0.75, edge_wear_strength=0.14
    )
    mat_tread = make_pbr_cc0_material(
        "TrimTreadDark", "metal_plate_02",
        tint=(0.36, 0.40, 0.46, 1.0), metallic=0.65, rough_mult=0.88, rough_bias=0.14,
        uv_scale=0.9, edge_wear_strength=0.36
    )
    mat_titanium = make_pbr_cc0_material(
        "TrimTitanium", "metal_plate_02",
        tint=(0.82, 0.87, 0.92, 1.0), metallic=0.88, rough_mult=0.72, rough_bias=0.02,
        uv_scale=0.8, edge_wear_strength=0.42
    )
    mat_dark_steel = make_pbr_cc0_material(
        "TrimDarkSteel", "blue_metal_plate",
        tint=(0.56, 0.62, 0.70, 1.0), metallic=0.86, rough_mult=0.80, rough_bias=0.04,
        uv_scale=0.85, edge_wear_strength=0.40
    )
    mat_caution = make_pbr_cc0_material(
        "TrimCaution", "metal_plate_02",
        tint=(0.94, 0.64, 0.14, 1.0), metallic=0.28, rough_mult=0.82, rough_bias=0.10,
        uv_scale=1.0, edge_wear_strength=0.28
    )

    high_objs = []

    # Backing plate
    bm_back = bmesh.new()
    bm_box(bm_back, 4.10, 4.10, 0.06, 0.0, 0.0, -0.03)
    high_objs.append(create_obj_from_bm("HP_Backing", bm_back, mat_concrete_dark, smooth=False))

    # BAND 0 (V: 0.00..0.30 -> Y: -2.00..-0.80): Reinforced Concrete Wall Slabs
    bm_b0 = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b0, 0.94, 0.54, 0.09, cx, -1.70, 0.045, bevel_w=0.020)
        bm_box(bm_b0, 0.94, 0.54, 0.09, cx, -1.10, 0.045, bevel_w=0.020)
        bm_box(bm_b0, 0.98, 0.07, 0.11, cx, -0.835, 0.055, bevel_w=0.012)
    high_objs.append(create_obj_from_bm("HP_Band0_Concrete", bm_b0, mat_concrete))

    bm_b0_steel = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for bx in (cx - 0.34, cx + 0.34):
            for by in (-1.84, -1.56, -1.24, -0.96):
                bm_cyl(bm_b0_steel, 0.026, 0.105, bx, by, 0.052, segs=6)
        bm_box(bm_b0_steel, 0.03, 1.18, 0.06, cx - 0.5, -1.40, 0.03)
    high_objs.append(create_obj_from_bm("HP_Band0_Fasteners", bm_b0_steel, mat_dark_steel, smooth=False))

    # BAND 1 (V: 0.30..0.55 -> Y: -0.80..+0.20): Anti-Slip Ski-Ramp Deck Tread
    bm_b1_tread = bmesh.new()
    bm_box(bm_b1_tread, 4.04, 0.96, 0.055, 0.0, -0.30, 0.0275, bevel_w=0.010)
    for row in range(11):
        ry = -0.70 + row * 0.08
        bm_box(bm_b1_tread, 3.96, 0.032, 0.025, 0.0, ry, 0.068, bevel_w=0.005)
        for col in range(16):
            rx = -1.875 + col * 0.25 + (0.06 if row % 2 == 0 else -0.06)
            bm_box(bm_b1_tread, 0.12, 0.022, 0.032, rx, ry, 0.072, bevel_w=0.005)
    high_objs.append(create_obj_from_bm("HP_Band1_Tread", bm_b1_tread, mat_tread))

    bm_b1_rails = bmesh.new()
    for ry in (-0.77, 0.17):
        bm_box(bm_b1_rails, 4.04, 0.07, 0.095, 0.0, ry, 0.0475, bevel_w=0.014)
        for col in range(16):
            rx = -1.875 + col * 0.25
            bm_cyl(bm_b1_rails, 0.018, 0.108, rx, ry, 0.054, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band1_Rails", bm_b1_rails, mat_titanium))

    # BAND 2 (V: 0.55..0.80 -> Y: +0.20..+1.20): Brushed Titanium Armor + Intake Louvers
    bm_b2_ti = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b2_ti, 0.94, 0.44, 0.085, cx, 0.94, 0.0425, bevel_w=0.018)
        bm_box(bm_b2_ti, 0.18, 0.36, 0.095, cx - 0.38, 0.50, 0.0475, bevel_w=0.014)
        bm_box(bm_b2_ti, 0.18, 0.36, 0.095, cx + 0.38, 0.50, 0.0475, bevel_w=0.014)
        bm_box(bm_b2_ti, 0.94, 0.06, 0.10, cx, 0.70, 0.05, bevel_w=0.010)
        bm_box(bm_b2_ti, 0.94, 0.055, 0.10, cx, 0.30, 0.05, bevel_w=0.010)
        for bx in (cx - 0.39, cx + 0.39):
            for by in (0.80, 1.08, 0.40, 0.60):
                bm_cyl(bm_b2_ti, 0.020, 0.108, bx, by, 0.054, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band2_Titanium", bm_b2_ti, mat_titanium))

    bm_b2_vents = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for s in range(5):
            sy = 0.37 + s * 0.065
            ret = bmesh.ops.create_cube(bm_b2_vents, size=1.0)
            mat_x = (
                Matrix.Translation((cx, sy, 0.042))
                @ Euler((math.radians(32), 0.0, 0.0)).to_matrix().to_4x4()
                @ Matrix.Diagonal((0.56, 0.045, 0.018, 1.0))
            )
            bmesh.ops.transform(bm_b2_vents, matrix=mat_x, verts=ret["verts"])
    high_objs.append(create_obj_from_bm("HP_Band2_Louvers", bm_b2_vents, mat_dark_steel, smooth=False))

    bm_b2_caut = bmesh.new()
    for i in range(16):
        cx = -1.875 + i * 0.25
        if i % 2 == 0:
            ret = bmesh.ops.create_cube(bm_b2_caut, size=1.0)
            mat_c = (
                Matrix.Translation((cx, 0.238, 0.044))
                @ Euler((0.0, 0.0, math.radians(28))).to_matrix().to_4x4()
                @ Matrix.Diagonal((0.145, 0.058, 0.086, 1.0))
            )
            bmesh.ops.transform(bm_b2_caut, matrix=mat_c, verts=ret["verts"])
    high_objs.append(create_obj_from_bm("HP_Band2_Caution", bm_b2_caut, mat_caution))

    # BAND 3 (V: 0.80..1.00 -> Y: +1.20..+2.00): Dark-Steel Structural Trusses & Conduits
    bm_b3_steel = bmesh.new()
    bm_box(bm_b3_steel, 4.04, 0.09, 0.10, 0.0, 1.25, 0.05, bevel_w=0.014)
    bm_box(bm_b3_steel, 4.04, 0.09, 0.10, 0.0, 1.95, 0.05, bevel_w=0.014)
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b3_steel, 0.09, 0.72, 0.095, cx - 0.45, 1.60, 0.0475, bevel_w=0.012)
        ret = bmesh.ops.create_cube(bm_b3_steel, size=1.0)
        mat_d = (
            Matrix.Translation((cx, 1.60, 0.045))
            @ Euler((0.0, 0.0, math.radians(34 if i % 2 == 0 else -34))).to_matrix().to_4x4()
            @ Matrix.Diagonal((0.98, 0.075, 0.07, 1.0))
        )
        bmesh.ops.transform(bm_b3_steel, matrix=mat_d, verts=ret["verts"])
    high_objs.append(create_obj_from_bm("HP_Band3_Truss", bm_b3_steel, mat_dark_steel))

    bm_b3_pipes = bmesh.new()
    for py in (1.44, 1.60, 1.76):
        bm_cyl(bm_b3_pipes, 0.042, 4.04, 0.0, py, 0.072, segs=14, rot=(0.0, math.pi / 2, 0.0))
        for col in range(8):
            cx = -1.75 + col * 0.5
            bm_cyl(bm_b3_pipes, 0.056, 0.055, cx, py, 0.072, segs=12, rot=(0.0, math.pi / 2, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band3_Conduits", bm_b3_pipes, mat_titanium))

    # Target bake quad
    bm_lp = bmesh.new()
    v0 = bm_lp.verts.new((-2.0, -2.0, 0.0))
    v1 = bm_lp.verts.new(( 2.0, -2.0, 0.0))
    v2 = bm_lp.verts.new(( 2.0,  2.0, 0.0))
    v3 = bm_lp.verts.new((-2.0,  2.0, 0.0))
    f = bm_lp.faces.new([v0, v1, v2, v3])
    uv_layer = bm_lp.loops.layers.uv.new("UVMap")
    for loop, uv in zip(f.loops, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]):
        loop[uv_layer].uv = uv
    mesh_lp = bpy.data.meshes.new("LP_TrimPlane")
    bm_lp.to_mesh(mesh_lp)
    bm_lp.free()
    lp_obj = bpy.data.objects.new("LP_TrimPlane", mesh_lp)
    bpy.context.collection.objects.link(lp_obj)

    lp_mat = bpy.data.materials.new("LP_BakeTarget")
    lp_mat.use_nodes = True
    lp_obj.data.materials.append(lp_mat)
    tex_node = lp_mat.node_tree.nodes.new("ShaderNodeTexImage")
    lp_mat.node_tree.nodes.active = tex_node

    def select_for_bake():
        bpy.ops.object.select_all(action="DESELECT")
        for o in high_objs:
            o.select_set(True)
        lp_obj.select_set(True)
        bpy.context.view_layer.objects.active = lp_obj

    RES = 2048
    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = True
    bake.cage_extrusion = 0.25
    bake.max_ray_distance = 0.45
    bake.margin = 8
    bake.use_clear = True

    def run_bake(bake_type, img_name, colorspace, pass_samples=2, out_path=None):
        tp = time.time()
        bpy.context.scene.cycles.samples = pass_samples
        img = bpy.data.images.new(img_name, width=RES, height=RES, alpha=False, float_buffer=False)
        img.colorspace_settings.name = colorspace
        tex_node.image = img
        select_for_bake()
        if bake_type == "DIFFUSE":
            bake.use_pass_direct = False
            bake.use_pass_indirect = False
            bake.use_pass_color = True
            bpy.ops.object.bake(type="DIFFUSE")
        elif bake_type == "NORMAL":
            bake.normal_space = "TANGENT"
            bake.normal_r = "POS_X"
            bake.normal_g = "POS_Y"
            bake.normal_b = "POS_Z"
            bpy.ops.object.bake(type="NORMAL")
        else:
            bpy.ops.object.bake(type=bake_type)
        if out_path:
            img.filepath_raw = out_path
            img.file_format = "PNG"
            img.save()
        print(f"    {img_name} ({bake_type}, {pass_samples} spp) baked in {time.time() - tp:.1f}s")
        return img

    # Bake true de-lit BaseColor via EMIT so metallic titanium/steel panels are NOT darkened by (1 - metallic)
    saved_albedo_links = []
    for o in high_objs:
        mat = o.data.materials[0]
        nt = mat.node_tree
        out_n = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
        bsdf_n = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        bc_sock = bsdf_n.inputs["Base Color"].links[0].from_socket
        emit_bc = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(bc_sock, emit_bc.inputs["Color"])
        nt.links.new(emit_bc.outputs["Emission"], out_n.inputs["Surface"])
        saved_albedo_links.append((nt, out_n, bsdf_n, emit_bc))
    img_diff = run_bake("EMIT", "trim_albedo_raw", "sRGB", pass_samples=1)
    for nt, out_n, bsdf_n, emit_bc in saved_albedo_links:
        nt.links.new(bsdf_n.outputs["BSDF"], out_n.inputs["Surface"])
        nt.nodes.remove(emit_bc)
    run_bake("NORMAL", "trim_normal", "Non-Color", pass_samples=1, out_path=os.path.join(TRIM_DIR, "trim_normal.png"))
    img_ao = run_bake("AO", "trim_ao", "Non-Color", pass_samples=8)
    img_rough = run_bake("ROUGHNESS", "trim_rough", "Non-Color", pass_samples=1)

    saved_links = []
    for o in high_objs:
        mat = o.data.materials[0]
        mval = float(mat.get("starcrest_metallic", 0.0))
        nt = mat.node_tree
        out_n = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
        emit_n = nt.nodes.new("ShaderNodeEmission")
        emit_n.inputs["Color"].default_value = (mval, mval, mval, 1.0)
        emit_n.inputs["Strength"].default_value = 1.0
        old_from = out_n.inputs["Surface"].links[0].from_socket
        saved_links.append((nt, out_n, old_from, emit_n))
        nt.links.new(emit_n.outputs["Emission"], out_n.inputs["Surface"])

    img_metal = run_bake("EMIT", "trim_metal", "Non-Color", pass_samples=1)

    for nt, out_n, old_from, emit_n in saved_links:
        nt.links.new(old_from, out_n.inputs["Surface"])
        nt.nodes.remove(emit_n)

    # Composite subtle crevice grime into de-lit albedo + pack ORM (R=AO, G=Roughness, B=Metalness)
    diff_arr = np.array(img_diff.pixels[:], dtype=np.float32).reshape(RES, RES, 4)
    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    r_arr = np.array(img_rough.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    m_arr = np.array(img_metal.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]

    # Subtle grime darkening in deep crevices only (preserves de-lit albedo)
    crevice = np.clip(0.76 + 0.24 * ao_arr, 0.72, 1.0)[:, :, None]
    diff_arr[:, :, :3] = np.clip(diff_arr[:, :, :3] * crevice, 0.0, 1.0)
    img_alb = bpy.data.images.new("trim_albedo", width=RES, height=RES, alpha=False, float_buffer=False)
    img_alb.colorspace_settings.name = "sRGB"
    img_alb.pixels.foreach_set(diff_arr.ravel())
    img_alb.filepath_raw = os.path.join(TRIM_DIR, "trim_albedo.png")
    img_alb.file_format = "PNG"
    img_alb.save()

    orm_rgba = np.ones((RES, RES, 4), dtype=np.float32)
    orm_rgba[:, :, 0] = np.clip(ao_arr, 0.0, 1.0)
    orm_rgba[:, :, 1] = np.clip(r_arr, 0.08, 1.0)
    orm_rgba[:, :, 2] = np.clip(m_arr, 0.0, 1.0)
    img_orm = bpy.data.images.new("trim_orm", width=RES, height=RES, alpha=False, float_buffer=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm_rgba.ravel())
    img_orm.filepath_raw = os.path.join(TRIM_DIR, "trim_orm.png")
    img_orm.file_format = "PNG"
    img_orm.save()

    for f in ("trim_albedo.png", "trim_normal.png", "trim_orm.png"):
        p = os.path.join(TRIM_DIR, f)
        print(f"  [OK] {f}: {os.path.getsize(p) / 1024:.1f} KB")
    print(f"Trim sheet finished in {time.time() - t0:.1f}s")


def build_pine_bough_atlas():
    t0 = time.time()
    print("=" * 80)
    print("Rendering 1K Pine Bough Alpha Card Atlas -> assets_raw/foliage/")
    print("=" * 80)
    reset_scene()
    configure_cycles(samples=4)

    rng = random.Random(4207)

    def simple_mat(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        return m

    mat_twig = simple_mat("TwigBark")
    mat_needle_dark = simple_mat("NeedleDark")
    mat_needle_mid = simple_mat("NeedleMid")
    mat_needle_tip = simple_mat("NeedleTip")
    mat_snow = simple_mat("BoughSnow")

    bm_twig = bmesh.new()
    bm_nd = bmesh.new()
    bm_nm = bmesh.new()
    bm_nt = bmesh.new()
    bm_sn = bmesh.new()

    def add_tapered_seg(bm, p0, p1, r0, r1, segs=5):
        v0, v1 = Vector(p0), Vector(p1)
        diff = v1 - v0
        length = diff.length
        if length < 1e-4:
            return
        mid = (v0 + v1) * 0.5
        quat = Vector((0, 0, 1)).rotation_difference(diff.normalized())
        ret = bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r0, radius2=r1, depth=length
        )
        mat = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=mat, verts=ret["verts"])

    def populate_twig_with_needles(p0, p1, needle_len, density, snow_prob=0.10):
        v0, v1 = Vector(p0), Vector(p1)
        axis = (v1 - v0).normalized()
        perp = axis.cross(Vector((0, 0, 1)))
        if perp.length < 1e-3:
            perp = Vector((1, 0, 0))
        perp.normalize()
        for i in range(density):
            t = (i + rng.uniform(0.1, 0.9)) / density
            base = v0.lerp(v1, t)
            for side in (-1, 1):
                ang = rng.uniform(0.35, 1.05) * side
                z_lift = rng.uniform(-0.18, 0.42)
                n_dir = (axis * math.cos(abs(ang)) + perp * math.sin(ang) + Vector((0, 0, z_lift))).normalized()
                n_len = needle_len * rng.uniform(0.75, 1.25)
                tip = base + n_dir * n_len
                r_pick = rng.random()
                target_bm = bm_nd if r_pick < 0.38 else (bm_nm if r_pick < 0.80 else bm_nt)
                add_tapered_seg(target_bm, base, tip, 0.0155, 0.0038, segs=4)
            if rng.random() < snow_prob and t > 0.35:
                sp = base + perp * rng.uniform(-0.04, 0.04) + Vector((0, 0, rng.uniform(0.025, 0.050)))
                ret = bmesh.ops.create_icosphere(bm_sn, subdivisions=1, radius=rng.uniform(0.016, 0.032))
                mat = Matrix.Translation(sp) @ Matrix.Diagonal((1.20, 1.05, 0.45, 1.0))
                bmesh.ops.transform(bm_sn, matrix=mat, verts=ret["verts"])

    spine_pts = [
        (0.0, -0.94, 0.0),
        (0.02, -0.52, 0.02),
        (-0.02, -0.05, 0.03),
        (0.01, 0.42, 0.02),
        (0.0, 0.88, 0.0),
    ]
    for i in range(len(spine_pts) - 1):
        r0 = 0.042 * (1.0 - i * 0.18)
        r1 = 0.042 * (1.0 - (i + 1) * 0.18)
        add_tapered_seg(bm_twig, spine_pts[i], spine_pts[i + 1], r0, max(0.010, r1), segs=6)
        populate_twig_with_needles(spine_pts[i], spine_pts[i + 1], 0.18, 26, snow_prob=0.10)

    branch_specs = [
        (-0.78, -1, 0.76, 48, 0.08), (-0.76,  1, 0.74, 46, 0.08),
        (-0.56, -1, 0.88, 54, 0.09), (-0.54,  1, 0.90, 52, 0.09),
        (-0.34, -1, 0.86, 52, 0.10), (-0.32,  1, 0.84, 50, 0.10),
        (-0.10, -1, 0.78, 48, 0.11), (-0.08,  1, 0.80, 47, 0.11),
        ( 0.14, -1, 0.68, 44, 0.12), ( 0.16,  1, 0.66, 43, 0.12),
        ( 0.38, -1, 0.54, 38, 0.13), ( 0.40,  1, 0.52, 38, 0.13),
        ( 0.60, -1, 0.36, 32, 0.14), ( 0.62,  1, 0.36, 32, 0.14),
    ]
    for ys, side, blen, ang_d, sp in branch_specs:
        ang = math.radians(ang_d) * side
        p0 = Vector((0.0, ys, 0.01))
        bdir = Vector((math.sin(ang), math.cos(ang), 0.02)).normalized()
        p1 = p0 + bdir * blen
        add_tapered_seg(bm_twig, p0, p1, 0.022, 0.006, segs=5)
        populate_twig_with_needles(p0, p1, 0.165, 22, snow_prob=sp)
        for sub_t in (0.35, 0.65):
            sp0 = p0.lerp(p1, sub_t)
            for s_side in (-1, 1):
                sang = ang + math.radians(34) * s_side
                sdir = Vector((math.sin(sang), math.cos(sang), 0.03)).normalized()
                sp1 = sp0 + sdir * (blen * 0.34)
                add_tapered_seg(bm_twig, sp0, sp1, 0.011, 0.004, segs=4)
                populate_twig_with_needles(sp0, sp1, 0.13, 10, snow_prob=sp * 0.8)

    create_obj_from_bm("BoughTwig", bm_twig, mat_twig)
    create_obj_from_bm("BoughNeedlesDark", bm_nd, mat_needle_dark)
    create_obj_from_bm("BoughNeedlesMid", bm_nm, mat_needle_mid)
    create_obj_from_bm("BoughNeedlesTip", bm_nt, mat_needle_tip)
    create_obj_from_bm("BoughSnow", bm_sn, mat_snow)

    scene = bpy.context.scene
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0

    cam_data = bpy.data.cameras.new("OrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 2.02
    cam_obj = bpy.data.objects.new("OrthoCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, 0.0, 2.0)
    scene.camera = cam_obj

    mat_cols = [
        (mat_twig, (0.16, 0.11, 0.07, 1.0), 0.90),
        (mat_needle_dark, (0.055, 0.145, 0.078, 1.0), 0.68),
        (mat_needle_mid, (0.092, 0.210, 0.112, 1.0), 0.62),
        (mat_needle_tip, (0.145, 0.275, 0.145, 1.0), 0.56),
        (mat_snow, (0.87, 0.92, 0.97, 1.0), 0.42),
    ]

    # 1. Albedo RGBA (fast Emission pass, 4 spp)
    scene.cycles.samples = 4
    for m, col, _ in mat_cols:
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        emit = nt.nodes.new("ShaderNodeEmission")
        emit.inputs["Color"].default_value = col
        nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    scene.render.filepath = os.path.join(FOLIAGE_DIR, "pine_bough_albedo.png")
    bpy.ops.render.render(write_still=True)

    # 2. Normal RGB (2 spp)
    scene.cycles.samples = 2
    scene.render.film_transparent = False
    scene.render.image_settings.color_mode = "RGB"
    scene.view_settings.view_transform = "Raw"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("FlatNormalWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.5, 0.5, 1.0, 1.0)
        bg.inputs["Strength"].default_value = 1.0

    for m, _, _ in mat_cols:
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        emit = nt.nodes.new("ShaderNodeEmission")
        geom = nt.nodes.new("ShaderNodeNewGeometry")
        ma = nt.nodes.new("ShaderNodeVectorMath")
        ma.operation = "MULTIPLY_ADD"
        ma.inputs[1].default_value = (0.5, 0.5, 0.5)
        ma.inputs[2].default_value = (0.5, 0.5, 0.5)
        nt.links.new(geom.outputs["Normal"], ma.inputs[0])
        nt.links.new(ma.outputs["Vector"], emit.inputs["Color"])
        nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    scene.render.filepath = os.path.join(FOLIAGE_DIR, "pine_bough_normal.png")
    bpy.ops.render.render(write_still=True)

    # 3. ORM RGB (R=AO, G=Roughness, B=0.0, 4 spp)
    scene.cycles.samples = 4
    if bg:
        bg.inputs["Color"].default_value = (1.0, 0.65, 0.0, 1.0)
    for m, _, rough in mat_cols:
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        emit = nt.nodes.new("ShaderNodeEmission")
        ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao.samples = 4
        ao.inputs["Distance"].default_value = 0.25
        comb = nt.nodes.new("ShaderNodeCombineColor")
        comb.inputs["Green"].default_value = rough
        comb.inputs["Blue"].default_value = 0.0
        nt.links.new(ao.outputs["AO"], comb.inputs["Red"])
        nt.links.new(comb.outputs["Color"], emit.inputs["Color"])
        nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    scene.render.filepath = os.path.join(FOLIAGE_DIR, "pine_bough_orm.png")
    bpy.ops.render.render(write_still=True)

    for f in ("pine_bough_albedo.png", "pine_bough_normal.png", "pine_bough_orm.png"):
        p = os.path.join(FOLIAGE_DIR, f)
        print(f"  [OK] {f}: {os.path.getsize(p) / 1024:.1f} KB")
    print(f"Pine bough atlas finished in {time.time() - t0:.1f}s")


def main():
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]
    if only in (None, "trim"):
        build_trim_sheet()
    if only in (None, "foliage"):
        build_pine_bough_atlas()
    print("=== build_trim_sheet.py COMPLETE ===")


if __name__ == "__main__":
    main()
