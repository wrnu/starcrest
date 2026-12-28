"""
Starcrest v12B — Self-Contained Cycles 2K 6-Band Architectural Trim Sheet & Pine Bough Atlas (STARCREST-075)

Bakes (works 100% self-contained without cached Poly Haven downloads; blends CC0 if present):
  1. assets_raw/trim/trim_albedo.png  (2048x2048 sRGB, de-lit albedo + subtle AO crevice grime)
  2. assets_raw/trim/trim_normal.png  (2048x2048 Linear, OpenGL Tangent Normal)
  3. assets_raw/trim/trim_orm.png     (2048x2048 Linear, R=AO, G=Roughness, B=Metalness)

6 Architectural Bands (Y in [-2.0, +2.0] -> V in [0.00, 1.00]):
  - Band 0 (v: 0.00-0.18 | Y: -2.00..-1.28): Weathered Brutalist Alpine Concrete w/ formwork, tie-rods & frost dust
  - Band 1 (v: 0.18-0.34 | Y: -1.28..-0.64): Anti-Slip Aerospace Floor & Ramp Decking (diamond/chevron tread + rails)
  - Band 2 (v: 0.34-0.54 | Y: -0.64..+0.16): Chamfered Titanium Exterior Armor Cladding (bolts, louvers, edge wear)
  - Band 3 (v: 0.54-0.68 | Y: +0.16..+0.72): Structural Steel Trusses, Conduits & Yellow-Black Safety Hazard Chevrons
  - Band 4 (v: 0.68-0.85 | Y: +0.72..+1.40): Interior Bunker Wall Paneling (acoustic ribs, conduits, hatches, stencils)
  - Band 5 (v: 0.85-1.00 | Y: +1.40..+2.00): Interior Ceiling Coffered Trusses & Grating (deep coffers, I-beams)

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_trim_sheet.py -- --only trim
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


def find_cc0_map_optional(asset_id, map_name):
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        p = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(p):
            return p
    return None


def make_architectural_material(
    name,
    base_rgb,
    dark_rgb,
    metallic=0.0,
    rough_base=0.55,
    rough_var=0.14,
    noise_scale=14.0,
    aniso_stretch=(1.0, 1.0, 1.0),
    bump_strength=0.22,
    edge_wear_rgb=(0.74, 0.78, 0.83),
    edge_wear_strength=0.32,
    frost_strength=0.0,
    cc0_id=None,
):
    """Self-contained high-frequency procedural Cycles PBR material (optionally blending CC0 if present)."""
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
    mapping.inputs["Scale"].default_value = aniso_stretch
    links.new(tc.outputs["Object"], mapping.inputs["Vector"])

    # Multi-scale procedural grain (macro weathering + crisp micro pitting/brushed grain)
    noise_macro = nodes.new("ShaderNodeTexNoise")
    noise_macro.inputs["Scale"].default_value = noise_scale * 0.45
    noise_macro.inputs["Detail"].default_value = 8.0
    noise_macro.inputs["Roughness"].default_value = 0.62
    links.new(mapping.outputs["Vector"], noise_macro.inputs["Vector"])

    noise_micro = nodes.new("ShaderNodeTexNoise")
    noise_micro.inputs["Scale"].default_value = noise_scale * 3.8
    noise_micro.inputs["Detail"].default_value = 10.0
    noise_micro.inputs["Roughness"].default_value = 0.70
    links.new(mapping.outputs["Vector"], noise_micro.inputs["Vector"])

    # Blend macro + micro into variation factor
    mix_f = nodes.new("ShaderNodeMath")
    mix_f.operation = "MULTIPLY_ADD"
    mix_f.inputs[1].default_value = 0.65
    links.new(noise_macro.outputs["Fac"], mix_f.inputs[0])
    micro_s = nodes.new("ShaderNodeMath")
    micro_s.operation = "MULTIPLY"
    micro_s.inputs[1].default_value = 0.35
    links.new(noise_micro.outputs["Fac"], micro_s.inputs[0])
    links.new(micro_s.outputs["Value"], mix_f.inputs[2])

    # Base color variation
    mix_col = nodes.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    mix_col.inputs["A"].default_value = (dark_rgb[0], dark_rgb[1], dark_rgb[2], 1.0)
    mix_col.inputs["B"].default_value = (base_rgb[0], base_rgb[1], base_rgb[2], 1.0)
    links.new(mix_f.outputs["Value"], mix_col.inputs["Factor"])

    col_sock = mix_col.outputs["Result"]

    # Optional CC0 diffuse blend when local cache exists
    cc0_diff = find_cc0_map_optional(cc0_id, "Diffuse") if cc0_id else None
    if cc0_diff:
        diff_tex = nodes.new("ShaderNodeTexImage")
        diff_tex.image = load_image(cc0_diff, "sRGB")
        diff_tex.projection = "BOX"
        links.new(mapping.outputs["Vector"], diff_tex.inputs["Vector"])
        mix_cc0 = nodes.new("ShaderNodeMix")
        mix_cc0.data_type = "RGBA"
        mix_cc0.blend_type = "OVERLAY"
        mix_cc0.inputs["Factor"].default_value = 0.25
        links.new(col_sock, mix_cc0.inputs["A"])
        links.new(diff_tex.outputs["Color"], mix_cc0.inputs["B"])
        col_sock = mix_cc0.outputs["Result"]

    # Pointiness edge-wear (crisp metallic edge glints or alpine frost along bevel ledges)
    geom = nodes.new("ShaderNodeNewGeometry")
    edge_ramp = nodes.new("ShaderNodeValToRGB")
    edge_ramp.color_ramp.elements[0].position = 0.512
    edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    edge_ramp.color_ramp.elements[1].position = 0.568
    edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

    mix_edge = nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    wear_col = (0.86, 0.91, 0.96, 1.0) if frost_strength > 0.0 else (edge_wear_rgb[0], edge_wear_rgb[1], edge_wear_rgb[2], 1.0)
    mix_edge.inputs["B"].default_value = wear_col
    edge_scale = nodes.new("ShaderNodeMath")
    edge_scale.operation = "MULTIPLY"
    edge_scale.inputs[1].default_value = max(edge_wear_strength, frost_strength)
    links.new(edge_ramp.outputs["Color"], edge_scale.inputs[0])
    links.new(edge_scale.outputs["Value"], mix_edge.inputs["Factor"])
    links.new(col_sock, mix_edge.inputs["A"])
    links.new(mix_edge.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness variation (clamped to crisp PBR range)
    r_sub = nodes.new("ShaderNodeMath")
    r_sub.operation = "SUBTRACT"
    r_sub.inputs[1].default_value = 0.5
    links.new(mix_f.outputs["Value"], r_sub.inputs[0])

    r_mul = nodes.new("ShaderNodeMath")
    r_mul.operation = "MULTIPLY_ADD"
    r_mul.inputs[1].default_value = rough_var * 2.0
    r_mul.inputs[2].default_value = rough_base
    r_mul.use_clamp = True
    links.new(r_sub.outputs["Value"], r_mul.inputs[0])
    links.new(r_mul.outputs["Value"], bsdf.inputs["Roughness"])

    bsdf.inputs["Metallic"].default_value = metallic

    # Crisp micro-surface bump normal
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = bump_strength
    bump.inputs["Distance"].default_value = 0.008
    links.new(mix_f.outputs["Value"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    mat["starcrest_metallic"] = float(metallic)
    return mat


def bm_box(bm, sx, sy, sz, cx, cy, cz, bevel_w=0.0, rot=(0, 0, 0)):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    mat = Matrix.Translation((cx, cy, cz)) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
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
    print("Building 2K 6-Band Architectural Trim Sheet -> assets_raw/trim/")
    print("=" * 80)
    reset_scene()

    mat_concrete = make_architectural_material(
        "TrimConcrete",
        base_rgb=(0.56, 0.60, 0.65),
        dark_rgb=(0.30, 0.34, 0.39),
        metallic=0.05,
        rough_base=0.80,
        rough_var=0.14,
        noise_scale=10.0,
        bump_strength=0.34,
        frost_strength=0.30,
        cc0_id="brushed_concrete_03",
    )
    mat_recess = make_architectural_material(
        "TrimRecessDark",
        base_rgb=(0.14, 0.16, 0.20),
        dark_rgb=(0.07, 0.08, 0.11),
        metallic=0.45,
        rough_base=0.68,
        rough_var=0.12,
        noise_scale=16.0,
        bump_strength=0.22,
    )
    mat_tread = make_architectural_material(
        "TrimTreadSteel",
        base_rgb=(0.28, 0.32, 0.38),
        dark_rgb=(0.16, 0.19, 0.23),
        metallic=0.72,
        rough_base=0.44,
        rough_var=0.14,
        noise_scale=18.0,
        aniso_stretch=(2.4, 1.0, 1.0),
        bump_strength=0.24,
        edge_wear_strength=0.44,
        cc0_id="metal_plate_02",
    )
    mat_titanium = make_architectural_material(
        "TrimTitanium",
        base_rgb=(0.64, 0.70, 0.77),
        dark_rgb=(0.44, 0.49, 0.56),
        metallic=0.86,
        rough_base=0.32,
        rough_var=0.10,
        noise_scale=14.0,
        aniso_stretch=(3.2, 0.8, 1.0),
        bump_strength=0.16,
        edge_wear_rgb=(0.88, 0.92, 0.96),
        edge_wear_strength=0.48,
        cc0_id="metal_plate_02",
    )
    mat_dark_steel = make_architectural_material(
        "TrimDarkSteel",
        base_rgb=(0.24, 0.28, 0.34),
        dark_rgb=(0.13, 0.16, 0.21),
        metallic=0.88,
        rough_base=0.36,
        rough_var=0.12,
        noise_scale=16.0,
        aniso_stretch=(2.5, 1.0, 1.0),
        bump_strength=0.20,
        edge_wear_rgb=(0.76, 0.82, 0.88),
        edge_wear_strength=0.44,
        cc0_id="blue_metal_plate",
    )
    mat_caution = make_architectural_material(
        "TrimCautionYellow",
        base_rgb=(0.94, 0.66, 0.08),
        dark_rgb=(0.68, 0.44, 0.04),
        metallic=0.20,
        rough_base=0.46,
        rough_var=0.16,
        noise_scale=18.0,
        bump_strength=0.20,
        edge_wear_rgb=(0.70, 0.74, 0.78),
        edge_wear_strength=0.35,
    )
    mat_int_wall = make_architectural_material(
        "TrimInteriorWall",
        base_rgb=(0.34, 0.39, 0.46),
        dark_rgb=(0.22, 0.26, 0.32),
        metallic=0.58,
        rough_base=0.42,
        rough_var=0.10,
        noise_scale=15.0,
        aniso_stretch=(2.0, 1.0, 1.0),
        bump_strength=0.15,
        edge_wear_rgb=(0.66, 0.72, 0.80),
        edge_wear_strength=0.36,
    )
    mat_int_panel = make_architectural_material(
        "TrimInteriorLightSlate",
        base_rgb=(0.48, 0.54, 0.62),
        dark_rgb=(0.34, 0.39, 0.46),
        metallic=0.64,
        rough_base=0.36,
        rough_var=0.09,
        noise_scale=14.0,
        bump_strength=0.14,
        edge_wear_rgb=(0.80, 0.85, 0.90),
        edge_wear_strength=0.38,
    )
    mat_stencil = make_architectural_material(
        "TrimStencilAccent",
        base_rgb=(0.78, 0.84, 0.90),
        dark_rgb=(0.56, 0.62, 0.68),
        metallic=0.25,
        rough_base=0.40,
        rough_var=0.08,
        noise_scale=22.0,
        bump_strength=0.10,
        edge_wear_strength=0.18,
    )

    high_objs = []

    # Dark recessed backing plate
    bm_back = bmesh.new()
    bm_box(bm_back, 4.10, 4.10, 0.06, 0.0, 0.0, -0.03)
    high_objs.append(create_obj_from_bm("HP_Backing", bm_back, mat_recess, smooth=False))

    # =========================================================================
    # BAND 0 (v: 0.00..0.18 -> Y: -2.00..-1.28): Weathered Brutalist Alpine Concrete
    # =========================================================================
    bm_b0 = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Two stacked brutalist formwork precast slabs with recessed grout joints
        bm_box(bm_b0, 0.95, 0.31, 0.09, cx, -1.82, 0.045, bevel_w=0.016)
        bm_box(bm_b0, 0.95, 0.30, 0.09, cx, -1.49, 0.045, bevel_w=0.016)
        # Upper frost-dusted coping cornice ledge
        bm_box(bm_b0, 0.98, 0.055, 0.11, cx, -1.31, 0.055, bevel_w=0.010)
    high_objs.append(create_obj_from_bm("HP_Band0_Concrete", bm_b0, mat_concrete))

    bm_b0_bolts = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for bx in (cx - 0.35, cx + 0.35):
            for by in (-1.91, -1.73, -1.58, -1.40):
                bm_cyl(bm_b0_bolts, 0.020, 0.105, bx, by, 0.052, segs=6)
        bm_box(bm_b0_bolts, 0.025, 0.70, 0.055, cx - 0.5, -1.64, 0.028)
    high_objs.append(create_obj_from_bm("HP_Band0_Bolts", bm_b0_bolts, mat_dark_steel, smooth=False))

    # =========================================================================
    # BAND 1 (v: 0.18..0.34 -> Y: -1.28..-0.64): Anti-Slip Aerospace Floor & Ramp Decking
    # =========================================================================
    bm_b1_tread = bmesh.new()
    bm_box(bm_b1_tread, 4.04, 0.60, 0.055, 0.0, -0.96, 0.0275, bevel_w=0.008)
    for row in range(8):
        ry = -1.20 + row * 0.068
        bm_box(bm_b1_tread, 3.96, 0.020, 0.022, 0.0, ry, 0.064, bevel_w=0.004)
        for col in range(16):
            rx = -1.875 + col * 0.25 + (0.055 if row % 2 == 0 else -0.055)
            ang = math.radians(32 if (col + row) % 2 == 0 else -32)
            bm_box(bm_b1_tread, 0.11, 0.018, 0.028, rx, ry, 0.068, bevel_w=0.004, rot=(0, 0, ang))
    high_objs.append(create_obj_from_bm("HP_Band1_Tread", bm_b1_tread, mat_tread))

    bm_b1_rails = bmesh.new()
    for ry in (-1.255, -0.665):
        bm_box(bm_b1_rails, 4.04, 0.052, 0.095, 0.0, ry, 0.0475, bevel_w=0.010)
        for col in range(16):
            rx = -1.875 + col * 0.25
            bm_cyl(bm_b1_rails, 0.015, 0.106, rx, ry, 0.053, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band1_Rails", bm_b1_rails, mat_titanium))

    # =========================================================================
    # BAND 2 (v: 0.34..0.54 -> Y: -0.64..+0.16): Chamfered Titanium Exterior Armor Cladding
    # =========================================================================
    bm_b2_ti = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Upper beveled staggered hull plate
        bm_box(bm_b2_ti, 0.94, 0.34, 0.088, cx, -0.03, 0.044, bevel_w=0.016)
        # Lower flanking armor ribs around recessed cooling louver bay
        bm_box(bm_b2_ti, 0.20, 0.34, 0.095, cx - 0.37, -0.43, 0.0475, bevel_w=0.012)
        bm_box(bm_b2_ti, 0.20, 0.34, 0.095, cx + 0.37, -0.43, 0.0475, bevel_w=0.012)
        bm_box(bm_b2_ti, 0.95, 0.045, 0.102, cx, -0.23, 0.051, bevel_w=0.008)
        bm_box(bm_b2_ti, 0.95, 0.042, 0.102, cx, -0.61, 0.051, bevel_w=0.008)
        for bx in (cx - 0.39, cx + 0.39):
            for by in (-0.14, 0.08, -0.52, -0.34):
                bm_cyl(bm_b2_ti, 0.018, 0.108, bx, by, 0.054, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band2_Titanium", bm_b2_ti, mat_titanium))

    bm_b2_vents = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for s in range(5):
            sy = -0.54 + s * 0.055
            bm_box(bm_b2_vents, 0.52, 0.038, 0.018, cx, sy, 0.042, rot=(math.radians(32), 0.0, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band2_Louvers", bm_b2_vents, mat_dark_steel, smooth=False))

    # =========================================================================
    # BAND 3 (v: 0.54..0.68 -> Y: +0.16..+0.72): Steel Trusses, Conduits & Hazard Chevrons
    # =========================================================================
    bm_b3_steel = bmesh.new()
    # Top & bottom steel flange beams
    bm_box(bm_b3_steel, 4.04, 0.055, 0.095, 0.0, 0.19, 0.048, bevel_w=0.010)
    bm_box(bm_b3_steel, 4.04, 0.055, 0.095, 0.0, 0.69, 0.048, bevel_w=0.010)
    # Dark backing rail for hazard chevron strip (Y: 0.22..0.38)
    bm_box(bm_b3_steel, 4.04, 0.16, 0.072, 0.0, 0.30, 0.036, bevel_w=0.006)
    # Diagonal X-truss girders in upper half (Y: 0.39..0.67)
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b3_steel, 0.07, 0.28, 0.090, cx - 0.46, 0.53, 0.045, bevel_w=0.008)
        ang = math.radians(22 if i % 2 == 0 else -22)
        bm_box(bm_b3_steel, 0.94, 0.055, 0.072, cx, 0.53, 0.044, rot=(0.0, 0.0, ang))
    high_objs.append(create_obj_from_bm("HP_Band3_Truss", bm_b3_steel, mat_dark_steel))

    bm_b3_caut = bmesh.new()
    for i in range(16):
        cx = -1.875 + i * 0.25
        bm_box(bm_b3_caut, 0.125, 0.145, 0.088, cx, 0.30, 0.044, bevel_w=0.006, rot=(0.0, 0.0, math.radians(28)))
    high_objs.append(create_obj_from_bm("HP_Band3_Hazard", bm_b3_caut, mat_caution))

    bm_b3_pipes = bmesh.new()
    for py in (0.47, 0.59):
        bm_cyl(bm_b3_pipes, 0.032, 4.04, 0.0, py, 0.072, segs=12, rot=(0.0, math.pi / 2, 0.0))
        for col in range(8):
            cx = -1.75 + col * 0.5
            bm_cyl(bm_b3_pipes, 0.044, 0.045, cx, py, 0.072, segs=10, rot=(0.0, math.pi / 2, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band3_Pipes", bm_b3_pipes, mat_titanium))

    # =========================================================================
    # BAND 4 (v: 0.68..0.85 -> Y: +0.72..+1.40): Interior Bunker Wall Paneling
    # =========================================================================
    bm_b4_wall = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Lower armored kickplate dado (Y: 0.74..0.92)
        bm_box(bm_b4_wall, 0.95, 0.17, 0.092, cx, 0.825, 0.046, bevel_w=0.012)
        # Upper header trim rail (Y: 1.30..1.38)
        bm_box(bm_b4_wall, 0.96, 0.08, 0.095, cx, 1.345, 0.0475, bevel_w=0.010)
        # Vertical structural rib pilasters framing each wall bay
        bm_box(bm_b4_wall, 0.10, 0.64, 0.105, cx - 0.45, 1.06, 0.0525, bevel_w=0.010)
        bm_box(bm_b4_wall, 0.10, 0.64, 0.105, cx + 0.45, 1.06, 0.0525, bevel_w=0.010)
    high_objs.append(create_obj_from_bm("HP_Band4_WallFrame", bm_b4_wall, mat_int_wall))

    bm_b4_panels = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Mid-wall clean beveled tech wall panels + acoustic horizontal ribs
        bm_box(bm_b4_panels, 0.76, 0.34, 0.078, cx, 1.11, 0.039, bevel_w=0.012)
        for ry in (1.02, 1.11, 1.20):
            bm_box(bm_b4_panels, 0.64, 0.028, 0.088, cx, ry, 0.044, bevel_w=0.004)
        # Maintenance hatch frame on alternating bays
        if i % 2 == 1:
            bm_box(bm_b4_panels, 0.36, 0.18, 0.092, cx, 1.11, 0.046, bevel_w=0.008)
    high_objs.append(create_obj_from_bm("HP_Band4_TechPanels", bm_b4_panels, mat_int_panel))

    bm_b4_conduit = bmesh.new()
    # Recessed horizontal cable conduit channel (Y: 0.92..0.96) + bolts
    bm_cyl(bm_b4_conduit, 0.022, 4.04, 0.0, 0.935, 0.068, segs=10, rot=(0.0, math.pi / 2, 0.0))
    for i in range(4):
        cx = -1.5 + i * 1.0
        for bx in (cx - 0.34, cx + 0.34):
            bm_cyl(bm_b4_conduit, 0.015, 0.102, bx, 0.825, 0.051, segs=6)
            bm_cyl(bm_b4_conduit, 0.015, 0.102, bx, 1.345, 0.051, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band4_Conduit", bm_b4_conduit, mat_dark_steel))

    bm_b4_stencil = bmesh.new()
    # Crisp technical wall stripe & callsign blocks for architectural scale
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b4_stencil, 0.22, 0.024, 0.094, cx - 0.18, 0.87, 0.047)
        bm_box(bm_b4_stencil, 0.09, 0.024, 0.094, cx + 0.02, 0.87, 0.047)
        bm_box(bm_b4_stencil, 0.05, 0.024, 0.094, cx + 0.14, 0.87, 0.047)
    high_objs.append(create_obj_from_bm("HP_Band4_Stencil", bm_b4_stencil, mat_stencil, smooth=False))

    # =========================================================================
    # BAND 5 (v: 0.85..1.00 -> Y: +1.40..+2.00): Interior Ceiling Coffered Trusses & Grating
    # =========================================================================
    bm_b5_beams = bmesh.new()
    # Main longitudinal ceiling I-beam flanges
    for ry in (1.43, 1.70, 1.97):
        bm_box(bm_b5_beams, 4.04, 0.065, 0.115, 0.0, ry, 0.0575, bevel_w=0.010)
    # Cross-beams creating deep architectural coffers
    for i in range(5):
        cx = -2.0 + i * 1.0
        bm_box(bm_b5_beams, 0.075, 0.58, 0.112, cx, 1.70, 0.056, bevel_w=0.010)
    high_objs.append(create_obj_from_bm("HP_Band5_CeilBeams", bm_b5_beams, mat_dark_steel))

    bm_b5_coffer = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for cy in (1.565, 1.835):
            # Recessed beveled coffer acoustic grate slats
            bm_box(bm_b5_coffer, 0.84, 0.18, 0.042, cx, cy, 0.021, bevel_w=0.008)
            for sx in (-0.30, -0.10, 0.10, 0.30):
                bm_box(bm_b5_coffer, 0.032, 0.16, 0.062, cx + sx, cy, 0.031, bevel_w=0.004)
    high_objs.append(create_obj_from_bm("HP_Band5_Coffers", bm_b5_coffer, mat_int_wall))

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
        if bake_type == "NORMAL":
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

    # Bake true de-lit BaseColor via EMIT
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
    img_diff = run_bake("EMIT", "trim_albedo_raw", "sRGB", pass_samples=2)
    for nt, out_n, bsdf_n, emit_bc in saved_albedo_links:
        nt.links.new(bsdf_n.outputs["BSDF"], out_n.inputs["Surface"])
        nt.nodes.remove(emit_bc)

    run_bake("NORMAL", "trim_normal", "Non-Color", pass_samples=2, out_path=os.path.join(TRIM_DIR, "trim_normal.png"))
    img_ao = run_bake("AO", "trim_ao", "Non-Color", pass_samples=8)
    img_rough = run_bake("ROUGHNESS", "trim_rough", "Non-Color", pass_samples=2)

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

    diff_arr = np.array(img_diff.pixels[:], dtype=np.float32).reshape(RES, RES, 4)
    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    r_arr = np.array(img_rough.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    m_arr = np.array(img_metal.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]

    crevice = np.clip(0.74 + 0.26 * ao_arr, 0.70, 1.0)[:, :, None]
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


def main():
    build_trim_sheet()
    print("=== build_trim_sheet.py COMPLETE ===")


if __name__ == "__main__":
    main()
