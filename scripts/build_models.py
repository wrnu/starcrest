"""
Starcrest v3 — Environment & Base Blender 5.3.1 PBR Asset Pipeline (STARCREST-011)

Builds & exports raw PBR .glb models into assets_raw/baked_glb/ (for Meshopt + KTX2
compression via scripts/optimize_assets.mjs):
  - base_platform.glb  (12.00 x 4.40 x 12.00m ±0.05m, shared BaseTrimSheet)
  - base_ramp.glb      (7.50 x 4.40 x 11.00m ±0.05m, shared BaseTrimSheet)
  - base_tower.glb     (5.50 x 5.50m shaft, 14.0m roof deck + spire & RadarDish)
  - repair_pad.glb     (shared BaseTrimSheet + animated EmitterRing)
  - flag_pole.glb      (shared BaseTrimSheet + TeamAccent finial)
  - alpine_pine.glb    (LOD0 <= 900 tris, CC0 pine_bark + branch cards + spherical normals)
  - alpine_pine_lod1.glb (LOD1 <= 320 tris)
  - alpine_rock_0..2.glb (3 sculpted granite crags sharing 1 AlpineRockShared Cycles-baked atlas)

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_models.py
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
CONCRETE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "concrete")
FOLIAGE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "foliage")
ROCK_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "rock")
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
os.makedirs(ROCK_DIR, exist_ok=True)
os.makedirs(OUT_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Scene, Cycles & Material Utilities
# ---------------------------------------------------------------------------

def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 4
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 1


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


def get_or_create_gltf_settings_group():
    grp = bpy.data.node_groups.get("glTF Material Output")
    if grp is None:
        grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        grp.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return grp


def make_textured_pbr_material(
    name,
    albedo_path,
    normal_path,
    orm_path,
    alpha_clip=False,
    double_sided=False,
    normal_strength=1.0,
    rough_factor=1.0,
    metal_factor=1.0,
):
    existing = bpy.data.materials.get(name)
    if existing is not None:
        return existing
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # Albedo
    alb = nodes.new("ShaderNodeTexImage")
    alb.image = load_image(albedo_path, "sRGB")
    links.new(alb.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha_clip:
        links.new(alb.outputs["Alpha"], bsdf.inputs["Alpha"])
        mat.blend_method = "CLIP"
        mat.alpha_threshold = 0.5
    mat.use_backface_culling = not double_sided

    # Normal (OpenGL)
    nor = nodes.new("ShaderNodeTexImage")
    nor.image = load_image(normal_path, "Non-Color")
    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = normal_strength
    links.new(nor.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # ORM (R=AO, G=Roughness, B=Metalness)
    orm = nodes.new("ShaderNodeTexImage")
    orm.image = load_image(orm_path, "Non-Color")
    sep = nodes.new("ShaderNodeSeparateColor")
    links.new(orm.outputs["Color"], sep.inputs["Color"])

    if rough_factor == 1.0:
        links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    else:
        rm = nodes.new("ShaderNodeMath")
        rm.operation = "MULTIPLY"
        rm.inputs[1].default_value = rough_factor
        rm.use_clamp = True
        links.new(sep.outputs["Green"], rm.inputs[0])
        links.new(rm.outputs["Value"], bsdf.inputs["Roughness"])

    if metal_factor == 1.0:
        links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    elif metal_factor == 0.0:
        bsdf.inputs["Metallic"].default_value = 0.0
    else:
        mm = nodes.new("ShaderNodeMath")
        mm.operation = "MULTIPLY"
        mm.inputs[1].default_value = metal_factor
        mm.use_clamp = True
        links.new(sep.outputs["Blue"], mm.inputs[0])
        links.new(mm.outputs["Value"], bsdf.inputs["Metallic"])

    # Wire R -> glTF Occlusion
    gltf_node = nodes.new("ShaderNodeGroup")
    gltf_node.node_tree = get_or_create_gltf_settings_group()
    links.new(sep.outputs["Red"], gltf_node.inputs["Occlusion"])

    return mat


def make_solid_material(
    name,
    base_color=(0.5, 0.5, 0.5, 1.0),
    metallic=0.0,
    roughness=0.5,
    coat_weight=0.0,
    coat_roughness=0.15,
    emission_color=None,
    emission_strength=0.0,
):
    existing = bpy.data.materials.get(name)
    if existing is not None:
        return existing
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if emission_color is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = emission_color
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def get_base_palette():
    trim_mat = make_textured_pbr_material(
        "BaseTrimSheet",
        os.path.join(TRIM_DIR, "trim_albedo.png"),
        os.path.join(TRIM_DIR, "trim_normal.png"),
        os.path.join(TRIM_DIR, "trim_orm.png"),
        normal_strength=1.0,
    )
    conc_mat = make_textured_pbr_material(
        "BaseConcrete",
        os.path.join(CONCRETE_DIR, "base_concrete_albedo.png"),
        os.path.join(CONCRETE_DIR, "base_concrete_normal.png"),
        os.path.join(CONCRETE_DIR, "base_concrete_orm.png"),
        normal_strength=1.0,
    )
    return {
        "BaseTrimSheet": trim_mat,
        "BaseConcrete": conc_mat,
        "DarkStructuralSteel": make_solid_material(
            "DarkStructuralSteel", (0.16, 0.19, 0.23, 1.0), metallic=0.62, roughness=0.46
        ),
        "TeamArmor": make_solid_material(
            "TeamArmor", (0.76, 0.78, 0.80, 1.0), metallic=0.22, roughness=0.52, coat_weight=0.10, coat_roughness=0.42
        ),
        "TeamAccent": make_solid_material(
            "TeamAccent", (0.86, 0.88, 0.90, 1.0), metallic=0.42, roughness=0.34, coat_weight=0.20,
            emission_color=(0.88, 0.90, 0.92, 1.0), emission_strength=0.18
        ),
        "TeamBeacon": make_solid_material(
            "TeamBeacon", (0.95, 0.32, 0.38, 1.0), metallic=0.2, roughness=0.18,
            emission_color=(1.0, 0.34, 0.40, 1.0), emission_strength=2.8
        ),
        "WindowGlass": make_solid_material(
            "WindowGlass", (0.04, 0.10, 0.16, 1.0), metallic=0.88, roughness=0.06, coat_weight=1.0, coat_roughness=0.03
        ),
        "RepairEmerald": make_solid_material(
            "RepairEmerald", (0.14, 0.94, 0.56, 1.0), metallic=0.15, roughness=0.14,
            emission_color=(0.18, 0.98, 0.62, 1.0), emission_strength=2.8
        ),
        "CommandGlow": make_solid_material(
            "CommandGlow", (0.28, 0.88, 1.0, 1.0), metallic=0.10, roughness=0.12,
            emission_color=(0.32, 0.95, 1.0, 1.0), emission_strength=2.6
        ),
        "InteriorLight": make_solid_material(
            "InteriorLight", (0.94, 0.97, 1.0, 1.0), metallic=0.05, roughness=0.12,
            emission_color=(0.90, 0.96, 1.0, 1.0), emission_strength=2.8
        ),
        "WarmFloodlight": make_solid_material(
            "WarmFloodlight", (1.0, 0.86, 0.64, 1.0), metallic=0.05, roughness=0.14,
            emission_color=(1.0, 0.82, 0.54, 1.0), emission_strength=3.0
        ),
    }


# ---------------------------------------------------------------------------
# BMesh Builders + Deliberate Trim-Sheet Band UV Mapper
# ---------------------------------------------------------------------------

def make_empty(name, loc=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.location = loc
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def bm_box(bm, sx, sy, sz, center=(0, 0, 0), rot=(0, 0, 0)):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    mat = Matrix.Translation(center) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.transform(bm, matrix=mat, verts=ret["verts"])
    return ret["verts"]


def bm_taper_box(bm, bx, by, tx, ty, h, center=(0, 0, 0), rot=(0, 0, 0)):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    for v in verts:
        if v.co.z > 0:
            v.co.x *= tx
            v.co.y *= ty
        else:
            v.co.x *= bx
            v.co.y *= by
        v.co.z *= h
    mat = Matrix.Translation(center) @ Euler(rot).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=mat, verts=verts)
    return verts


def bm_cyl(bm, r1, r2, h, segs=16, center=(0, 0, 0), rot=(0, 0, 0)):
    ret = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=h
    )
    mat = Matrix.Translation(center) @ Euler(rot).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=mat, verts=ret["verts"])
    return ret["verts"]


def bm_sphere(bm, r, segs=14, rings=10, center=(0, 0, 0)):
    ret = bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=r)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center), verts=ret["verts"])
    return ret["verts"]


# Trim sheet horizontal V bands (matching 6-band build_trim_sheet.py!)
BAND_CONCRETE = (0.010, 0.170)   # Band 0: weathered alpine formwork concrete + frost
BAND_TREAD    = (0.190, 0.330)   # Band 1: anti-slip diamond tread + rails
BAND_ARMOR    = (0.350, 0.530)   # Band 2: chamfered titanium armor cladding + louvers
BAND_TRUSS    = (0.550, 0.670)   # Band 3: steel trusses, conduits + yellow-black hazard chevrons
BAND_INT_WALL = (0.690, 0.840)   # Band 4: interior bunker wall paneling + acoustic ribs
BAND_INT_CEIL = (0.860, 0.990)   # Band 5: interior coffered ceiling trusses & grating


def apply_trim_band_uvs(bm, v_range, u_tile_m=4.0):
    """Box-projects each face cleanly into the requested trim-sheet V band."""
    uv_layer = bm.loops.layers.uv.verify()
    v_min, v_max = v_range
    v_span = v_max - v_min

    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        # Choose 2D face tangent coordinates (u_coord, v_coord)
        coords = []
        for loop in f.loops:
            p = loop.vert.co
            if az >= ax and az >= ay:
                u_c, v_c = p.x, p.y
            elif ax >= ay:
                u_c, v_c = p.y, p.z
            else:
                u_c, v_c = p.x, p.z
            coords.append((u_c, v_c))
        vs = [c[1] for c in coords]
        vmin_f, vmax_f = min(vs), max(vs)
        v_len = max(vmax_f - vmin_f, 1e-4)
        for loop, (u_c, v_c) in zip(f.loops, coords):
            u = u_c / u_tile_m
            t = (v_c - vmin_f) / v_len
            v = v_min + t * v_span
            loop[uv_layer].uv = (u, v)


def finalize_mesh(
    bm,
    name,
    mat,
    bevel_width=0.0,
    bevel_segments=1,
    trim_band=None,
    u_tile_m=4.0,
    smooth=True,
    parent=None,
    triangulate=True,
):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel_width > 0.0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=bevel_segments,
            affect="EDGES",
            clamp_overlap=True,
        )
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    if trim_band is not None:
        apply_trim_band_uvs(bm, trim_band, u_tile_m=u_tile_m)
    else:
        apply_trim_band_uvs(bm, (0.0, 1.0), u_tile_m=u_tile_m)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent

    for poly in mesh.polygons:
        poly.use_smooth = smooth

    if triangulate:
        mod = obj.modifiers.new("Triangulate", "TRIANGULATE")
        mod.quad_method = "FIXED"
        mod.keep_custom_normals = True
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)

    return obj


def export_glb(filename):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()

    # Compute glTF Y-up world bounds (Blender X, Z, -Y -> glTF X, Y, Z)
    min_v = [1e9, 1e9, 1e9]
    max_v = [-1e9, -1e9, -1e9]
    tris = 0
    mats = set()

    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mw = obj.matrix_world
        mesh = obj.data
        for m in mesh.materials:
            if m:
                mats.add(m.name)
        for p in mesh.polygons:
            tris += len(p.vertices) - 2
        for v in mesh.vertices:
            w = mw @ v.co
            gx, gy, gz = w.x, w.z, -w.y
            min_v[0] = min(min_v[0], gx)
            min_v[1] = min(min_v[1], gy)
            min_v[2] = min(min_v[2], gz)
            max_v[0] = max(max_v[0], gx)
            max_v[1] = max(max_v[1], gy)
            max_v[2] = max(max_v[2], gz)

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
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
    print(
        f"  [GLB] {filename:<22} | {tris:5d} tris | {kb:7.1f} KB | "
        f"size=({dx:5.2f}, {dy:5.2f}, {dz:5.2f}) | Y:[{min_v[1]:5.2f}, {max_v[1]:5.2f}] | mats={sorted(mats)}"
    )
    return min_v, max_v, tris, mats


# ---------------------------------------------------------------------------
# 1. base_platform.glb — Exact 12.00 x 4.40 x 12.00m Flag Bastion (BaseTrimSheet)
# ---------------------------------------------------------------------------

def _join_trim_parts(part_list, name, trim_mat, root):
    temp_objs = []
    for sub_name, sub_bm in part_list:
        m = bpy.data.meshes.new(sub_name)
        sub_bm.to_mesh(m)
        sub_bm.free()
        o = bpy.data.objects.new(sub_name, m)
        bpy.context.collection.objects.link(o)
        o.data.materials.append(trim_mat)
        temp_objs.append(o)

    bpy.ops.object.select_all(action="DESELECT")
    for o in temp_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = temp_objs[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.parent = root
    for poly in obj.data.polygons:
        poly.use_smooth = False
    mod = obj.modifiers.new("Tri", "TRIANGULATE")
    mod.quad_method = "FIXED"
    mod.keep_custom_normals = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def _apply_world_box_uvs(bm, tile_m=3.6):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in f.loops:
            co = lp.vert.co
            if az >= ax and az >= ay:
                lp[uv_layer].uv = (co.x / tile_m, co.y / tile_m)
            elif ax >= ay:
                lp[uv_layer].uv = (co.y / tile_m, co.z / tile_m)
            else:
                lp[uv_layer].uv = (co.x / tile_m, co.z / tile_m)


def _finalize_world_mesh(bm, name, mat, root, bevel_width=0.0, tile_m=3.6, smooth=False):
    if bevel_width > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel_width, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _apply_world_box_uvs(bm, tile_m=tile_m)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    obj.parent = root
    for poly in mesh.polygons:
        poly.use_smooth = smooth
    mod = obj.modifiers.new("Tri", "TRIANGULATE")
    mod.quad_method = "FIXED"
    mod.keep_custom_normals = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def build_base_platform():
    """Monumental AAA Terraced Flag Bastion (exact 12.00 x 4.40 x 12.00m playable deck)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BasePlatformRoot", (0, 0, 0))
    W, H, D = 12.0, 4.4, 12.0

    # 1. BaseConcrete: 12-deg battered cast-concrete fortress plinth + 4 corner bastion piers + portal arches
    bm_conc = bmesh.new()
    bm_taper_box(bm_conc, W - 0.16, D - 0.16, W - 1.18, D - 1.18, H - 0.34, center=(0, 0, (H - 0.34) * 0.5))
    bm_taper_box(bm_conc, W, D, W - 0.18, D - 0.18, 0.56, center=(0, 0, 0.28))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_conc, 2.35, 2.35, 1.52, 1.52, H - 0.08, center=(sx * 4.82, sy * 4.82, (H - 0.08) * 0.5))
            bm_taper_box(bm_conc, 0.68, 2.10, 0.42, 1.35, H - 0.32, center=(sx * 4.66, sy * 4.66, (H - 0.32) * 0.5), rot=(0, 0, sx * sy * math.pi * 0.25))
        for py in (-2.05, 2.05):
            bm_taper_box(bm_conc, 0.72, 0.78, 0.48, 0.58, H - 0.38, center=(sx * 5.64, py, (H - 0.38) * 0.5))
        bm_taper_box(bm_conc, 0.78, 4.90, 0.56, 4.50, 0.58, center=(sx * 5.62, 0.0, 3.68))
    _finalize_world_mesh(bm_conc, "PlatformConcreteBastion", p["BaseConcrete"], root, bevel_width=0.05, tile_m=3.8)

    # 2. DarkStructuralSteel: Recessed mechanical arch ribs, louver bays, perimeter deck coping & holo-pedestal claws
    bm_steel = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm_steel, W - 0.04, 0.48, 0.34, center=(0, sgn * (D * 0.5 - 0.26), H - 0.17))
        bm_box(bm_steel, 0.48, D - 0.04, 0.34, center=(sgn * (W * 0.5 - 0.26), 0, H - 0.17))
        bm_box(bm_steel, 0.26, 3.30, 3.10, center=(sgn * 5.42, 0.0, 1.65))
        for lz in range(6):
            bm_box(bm_steel, 0.28, 3.00, 0.16, center=(sgn * 5.58, 0.0, 0.88 + lz * 0.44), rot=(0, sgn * 0.38, 0))
        for sx in (-1.0, 1.0):
            bm_box(bm_steel, 0.26, 0.42, 3.20, center=(sx * 4.25, sgn * 5.52, 2.05), rot=(sgn * 0.18, 0, 0))
    # Sculpted 3-tier octagonal Holo-Flag Emitter Pedestal core + 4 angled matte-steel emitter claws (flush <= 4.42m!)
    bm_cyl(bm_steel, 2.65, 2.45, 0.10, segs=8, center=(0, 0, H - 0.04))
    bm_cyl(bm_steel, 1.92, 1.78, 0.08, segs=8, center=(0, 0, H - 0.01))
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(bm_steel, 0.46, 0.92, 0.30, 0.62, 0.16, center=(ca * 2.02, sa * 2.02, H - 0.04), rot=(0, 0, ang + math.pi * 0.5))
    for sx in (-1.0, 1.0):
        for bx in (-3.95, 3.95):
            bm_taper_box(bm_steel, 0.44, 0.44, 0.32, 0.32, 0.38, center=(bx, sx * 5.62, H - 0.19))
            bm_taper_box(bm_steel, 0.44, 0.44, 0.32, 0.32, 0.38, center=(sx * 5.62, bx, H - 0.19))
    _finalize_world_mesh(bm_steel, "PlatformStructuralSteel", p["DarkStructuralSteel"], root, bevel_width=0.03, tile_m=3.0)

    # 3. BaseTrimSheet: Multi-material tactical flag deck (Band 1 anti-slip + Band 0 inlaid ceramic corner tiles + Band 3 caution)
    bm_deck = bmesh.new()
    bm_box(bm_deck, W - 0.96, D - 0.96, 0.28, center=(0, 0, H - 0.14))
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.4)

    bm_clad = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_clad, 2.65, 2.65, 0.06, center=(sx * 3.85, sy * 3.85, H - 0.028))
        bm_box(bm_clad, 0.30, 6.2, 0.54, center=(sx * 5.72, 0.0, H - 0.58))
    bmesh.ops.bevel(bm_clad, geom=list(bm_clad.edges), offset=0.025, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_clad, faces=bm_clad.faces)
    apply_trim_band_uvs(bm_clad, BAND_CONCRETE, u_tile_m=3.2)

    bm_truss = bmesh.new()
    for sy in (-1.0, 1.0):
        bm_box(bm_truss, 6.8, 0.42, 0.06, center=(0, sy * 5.45, H - 0.025))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts(
        [("p_deck", bm_deck), ("p_clad", bm_clad), ("p_truss", bm_truss)],
        "PlatformTrimDeck",
        p["BaseTrimSheet"],
        root,
    )

    # 4. TeamArmor: Weathered painted faction corner bastion armor shields + pedestal ring
    bm_ta = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_ta, 0.46, 1.65, 0.34, 1.25, 2.35, center=(sx * 4.92, sy * 4.92, 2.55), rot=(0, 0, sx * sy * math.pi * 0.25))
    bm_cyl(bm_ta, 2.28, 2.12, 0.09, segs=8, center=(0, 0, H - 0.03))
    _finalize_world_mesh(bm_ta, "PlatformTeamTrim", p["TeamArmor"], root, bevel_width=0.03, tile_m=2.8)

    # 5. TeamBeacon + WarmFloodlight
    bm_tb = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_tb, 0.14, 0.14, 2.85, center=(sx * 5.66, sy * 5.66, 2.35))
        bm_box(bm_tb, 6.4, 0.10, 0.12, center=(0, sx * 5.96, H - 0.20))
        bm_box(bm_tb, 0.10, 6.4, 0.12, center=(sx * 5.96, 0, H - 0.20))
    bm_cyl(bm_tb, 1.56, 1.56, 0.035, segs=24, center=(0, 0, H + 0.005))
    bm_cyl(bm_tb, 0.92, 0.92, 0.035, segs=16, center=(0, 0, H + 0.005))
    finalize_mesh(bm_tb, "PlatformBeacons", p["TeamBeacon"], smooth=False, parent=root)

    bm_fl = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_fl, 0.38, 0.38, 0.04, center=(sx * 5.15, sy * 5.15, H - 0.01))
    finalize_mesh(bm_fl, "PlatformFloodlights", p["WarmFloodlight"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_platform.glb")
    assert abs((max_v[0] - min_v[0]) - 12.0) <= 0.15, f"Platform width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.06 and abs(min_v[1]) <= 0.05, f"Platform height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 12.0) <= 0.15, f"Platform depth mismatch: {max_v[2]-min_v[2]}"


def build_base_ramp():
    """Cast-Concrete & Exposed Steel-Truss Ski Launch Ramp (exact 7.50 x 4.40 x 11.00m walkable slope)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseRampRoot", (0, 0, 0))
    W, L, H = 7.5, 11.0, 4.4
    hw, hl = W * 0.5, L * 0.5
    slope_angle = math.atan2(H, L)

    bm_conc = bmesh.new()
    dw = hw - 0.54
    cv = [
        bm_conc.verts.new((-dw, hl, 0.0)),
        bm_conc.verts.new(( dw, hl, 0.0)),
        bm_conc.verts.new(( dw, -hl, 0.0)),
        bm_conc.verts.new((-dw, -hl, 0.0)),
        bm_conc.verts.new((-dw, -hl, H - 0.18)),
        bm_conc.verts.new(( dw, -hl, H - 0.18)),
        bm_conc.verts.new(( dw, hl, 0.04)),
        bm_conc.verts.new((-dw, hl, 0.04)),
    ]
    bm_conc.faces.new([cv[0], cv[3], cv[2], cv[1]])
    bm_conc.faces.new([cv[7], cv[6], cv[5], cv[4]])
    bm_conc.faces.new([cv[3], cv[4], cv[5], cv[2]])
    bm_conc.faces.new([cv[0], cv[1], cv[6], cv[7]])
    bm_conc.faces.new([cv[0], cv[7], cv[4], cv[3]])
    bm_conc.faces.new([cv[1], cv[2], cv[5], cv[6]])
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm_conc, 0.58, 1.45, 0.44, 1.15, H - 0.12, center=(sgn * (hw - 0.29), -hl + 0.85, (H - 0.12) * 0.5))
        bm_taper_box(bm_conc, 0.56, 1.25, 0.44, 0.95, 2.20, center=(sgn * (hw - 0.28), 0.0, 1.10))
    _finalize_world_mesh(bm_conc, "RampConcreteAbutments", p["BaseConcrete"], root, bevel_width=0.04, tile_m=3.6)

    bm_steel = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(
            bm_steel, 0.48, math.hypot(L, H) - 0.65, 0.22,
            center=(sgn * (hw - 0.26), 0.0, H * 0.5 - 0.02),
            rot=(-slope_angle, 0.0, 0.0),
        )
        bm_box(bm_steel, 0.44, L - 0.10, 0.22, center=(sgn * (hw - 0.26), 0.0, 0.11))
        for k in range(5):
            f0 = 0.14 + k * 0.17
            y_mid = hl - (f0 + 0.085) * L
            z_mid = (f0 + 0.085) * H * 0.48
            if z_mid > 0.55:
                slen = min(1.95, (z_mid - 0.10) / math.sin(0.45))
                bm_box(bm_steel, 0.14, slen, 0.14, center=(sgn * (hw - 0.18), y_mid, z_mid), rot=(0.45, 0, 0))
                bm_box(bm_steel, 0.14, slen, 0.14, center=(sgn * (hw - 0.18), y_mid, z_mid), rot=(-0.45, 0, 0))
    _finalize_world_mesh(bm_steel, "RampSteelTrusses", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=3.0)

    bm_deck = bmesh.new()
    v = [
        bm_deck.verts.new((-dw, hl, 0.02)),
        bm_deck.verts.new(( dw, hl, 0.02)),
        bm_deck.verts.new(( dw, -hl, H - 0.22)),
        bm_deck.verts.new((-dw, -hl, H - 0.22)),
        bm_deck.verts.new((-dw, -hl, H)),
        bm_deck.verts.new(( dw, -hl, H)),
        bm_deck.verts.new(( dw, hl, 0.08)),
        bm_deck.verts.new((-dw, hl, 0.08)),
    ]
    bm_deck.faces.new([v[0], v[3], v[2], v[1]])
    bm_deck.faces.new([v[7], v[6], v[5], v[4]])
    bm_deck.faces.new([v[3], v[4], v[5], v[2]])
    bm_deck.faces.new([v[0], v[1], v[6], v[7]])
    bm_deck.faces.new([v[0], v[7], v[4], v[3]])
    bm_deck.faces.new([v[1], v[2], v[5], v[6]])
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    uv_layer = bm_deck.loops.layers.uv.verify()
    for f in bm_deck.faces:
        for lp in f.loops:
            u = (lp.vert.co.y + hl) / 3.2
            t = (lp.vert.co.x + dw) / (2 * dw)
            lp[uv_layer].uv = (u, BAND_TREAD[0] + t * (BAND_TREAD[1] - BAND_TREAD[0]))

    bm_truss = bmesh.new()
    bm_box(bm_truss, W - 1.12, 0.46, 0.07, center=(0, hl - 0.24, 0.045))
    bm_box(bm_truss, W - 1.12, 0.46, 0.12, center=(0, -hl + 0.24, H - 0.06))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts([("r_deck", bm_deck), ("r_truss", bm_truss)], "RampTrimDeck", p["BaseTrimSheet"], root)

    bm = bmesh.new()
    for k in range(5):
        frac = 0.16 + k * 0.17
        y_pos = hl - frac * L
        z_pos = frac * H + 0.015
        for sgn in (-1.0, 1.0):
            bm_box(bm, 1.18, 0.22, 0.022, center=(sgn * 0.68, y_pos, z_pos), rot=(-slope_angle, 0.0, sgn * 0.36))
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.07, math.hypot(L, H) - 0.6, 0.07, center=(sgn * (hw - 0.04), 0.0, H * 0.5), rot=(-slope_angle, 0, 0))
    finalize_mesh(bm, "RampChevrons", p["TeamBeacon"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_ramp.glb")
    assert abs((max_v[0] - min_v[0]) - 7.5) <= 0.08, f"Ramp width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.10 and abs(min_v[1]) <= 0.10, f"Ramp height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 11.0) <= 0.25, f"Ramp length mismatch: {max_v[2]-min_v[2]}"


def build_base_tower():
    """Tapered AAA Armored Defense Spire."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseTowerRoot", (0, 0, 0))
    radar = make_empty("RadarDish", (0, 0, 15.0), parent=root)
    make_empty("ExhaustVentL", (-2.52, 0.0, 7.25), parent=root)
    make_empty("ExhaustVentR", ( 2.52, 0.0, 7.25), parent=root)

    bm_conc = bmesh.new()
    bm_cyl(bm_conc, 3.18, 2.38, 3.10, segs=8, center=(0, 0, 1.55))
    bm_cyl(bm_conc, 3.35, 3.16, 0.55, segs=8, center=(0, 0, 0.275))
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(bm_conc, 0.92, 1.65, 0.58, 0.95, 3.60, center=(ca * 2.45, sa * 2.45, 1.80), rot=(0, 0, ang + math.pi * 0.5))
    bm_cyl(bm_conc, 2.15, 2.95, 1.05, segs=8, center=(0, 0, 11.12))
    _finalize_world_mesh(bm_conc, "TowerConcreteBase", p["BaseConcrete"], root, bevel_width=0.05, tile_m=3.6)

    bm_steel = bmesh.new()
    bm_cyl(bm_steel, 2.02, 1.68, 8.20, segs=8, center=(0, 0, 7.10))
    for story_z in (4.5, 7.1, 9.6):
        r_ring = 2.04 - (story_z - 3.0) * 0.042
        bm_cyl(bm_steel, r_ring + 0.16, r_ring + 0.16, 0.24, segs=8, center=(0, 0, story_z + 1.15))
        for sgn in (-1.0, 1.0):
            bm_box(bm_steel, 2.85, 0.14, 0.16, center=(0, sgn * r_ring, story_z), rot=(0, 0.65, 0))
            bm_box(bm_steel, 2.85, 0.14, 0.16, center=(0, sgn * r_ring, story_z), rot=(0, -0.65, 0))
            bm_box(bm_steel, 0.14, 2.85, 0.16, center=(sgn * r_ring, 0, story_z), rot=(0.65, 0, 0))
            bm_box(bm_steel, 0.14, 2.85, 0.16, center=(sgn * r_ring, 0, story_z), rot=(-0.65, 0, 0))
    bm_cyl(bm_steel, 3.04, 3.12, 0.36, segs=8, center=(0, 0, 11.74))
    bm_cyl(bm_steel, 3.12, 2.94, 0.56, segs=8, center=(0, 0, 13.66))
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm_steel, 0.24, 0.32, 1.48, center=(ca * 2.74, sa * 2.74, 12.68), rot=(0, 0, ang))
    bm_cyl(bm_steel, 1.48, 1.28, 0.62, segs=12, center=(0, 0, 14.31))
    bm_cyl(bm_steel, 0.28, 0.10, 4.60, segs=10, center=(0, 0, 16.90))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_cyl(bm_steel, 0.07, 0.04, 4.40, segs=6, center=(sx * 0.40, sy * 0.40, 16.60), rot=(-sy * 0.09, sx * 0.09, 0))
    for rz in (15.4, 16.6, 17.8):
        rad = 0.82 - (rz - 15.4) * 0.15
        bm_box(bm_steel, rad, rad, 0.09, center=(0, 0, rz))
    _finalize_world_mesh(bm_steel, "TowerSteelExoskeleton", p["DarkStructuralSteel"], root, bevel_width=0.03, tile_m=3.0)

    bm_fins = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(bm_fins, 0.68, 1.28, 0.42, 0.72, 8.60, center=(ca * 2.18, sa * 2.18, 7.25), rot=(0, 0, ang + math.pi * 0.5))
        bm_taper_box(bm_fins, 1.95, 0.36, 1.65, 0.26, 0.85, center=(math.cos(k * math.pi * 0.5) * 2.86, math.sin(k * math.pi * 0.5) * 2.86, 13.52), rot=(0, 0, k * math.pi * 0.5 + math.pi * 0.5))
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_fins, 0.72, 1.62, 0.52, 1.38, 1.25, center=(sx * 2.26, 0.0, 7.30))
    bmesh.ops.bevel(bm_fins, geom=list(bm_fins.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_fins, faces=bm_fins.faces)
    apply_trim_band_uvs(bm_fins, BAND_CONCRETE, u_tile_m=3.4)

    bm_deck = bmesh.new()
    bm_cyl(bm_deck, 2.98, 2.98, 0.28, segs=8, center=(0, 0, 13.86))
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.0)

    _join_trim_parts([("t_fins", bm_fins), ("t_deck", bm_deck)], "TowerCladdingAndDeck", p["BaseTrimSheet"], root)

    bm = bmesh.new()
    bm_cyl(bm, 2.66, 2.66, 1.24, segs=8, center=(0, 0, 12.66))
    finalize_mesh(bm, "TowerWindows", p["WindowGlass"], bevel_width=0.02, smooth=False, parent=root)

    bm = bmesh.new()
    bm_cyl(bm, 2.52, 2.52, 0.26, segs=8, center=(0, 0, 12.56))
    finalize_mesh(bm, "TowerCommandMonitors", p["CommandGlow"], smooth=False, parent=root)

    bm_ta = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(bm_ta, 0.34, 0.88, 0.24, 0.54, 7.40, center=(ca * 2.52, sa * 2.52, 7.20), rot=(0, 0, ang + math.pi * 0.5))
    bm_cyl(bm_ta, 3.06, 2.98, 0.34, segs=8, center=(0, 0, 13.78))
    _finalize_world_mesh(bm_ta, "TowerTeamArmor", p["TeamArmor"], root, bevel_width=0.03, tile_m=2.8)

    bm = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm, 0.10, 0.14, 7.80, center=(ca * 2.68, sa * 2.68, 7.20), rot=(0, 0, ang))
        bm_sphere(bm, 0.15, segs=10, rings=8, center=(ca * 2.86, sa * 2.86, 14.12))
    bm_sphere(bm, 0.32, segs=14, rings=10, center=(0, 0, 19.25))
    finalize_mesh(bm, "TowerBeacons", p["TeamBeacon"], smooth=True, parent=root)

    bm = bmesh.new()
    bm_cyl(bm, 0.38, 0.30, 0.72, segs=12, center=(0, 0, 0.36))
    bm_box(bm, 0.36, 1.35, 0.24, center=(0, 0.78, 0.65))
    bm_taper_box(bm, 2.65, 0.18, 2.15, 0.56, 1.42, center=(0, 1.50, 0.92), rot=(-0.22, 0, 0))
    for rx in (-0.95, -0.32, 0.32, 0.95):
        bm_box(bm, 0.08, 0.24, 1.35, center=(rx, 1.38, 0.90), rot=(-0.22, 0, 0))
    for fx, fz in ((-0.75, 0.42), (0.75, 0.42), (0.0, 1.42)):
        bm_cyl(bm, 0.038, 0.025, 1.10, segs=6, center=(fx * 0.5, 1.98, 0.95 + (fz - 0.92) * 0.5), rot=(math.pi * 0.42, 0, -fx * 0.55))
    _finalize_world_mesh(bm, "RadarDishMesh", p["DarkStructuralSteel"], radar, bevel_width=0.02, tile_m=2.6)

    bm = bmesh.new()
    bm_sphere(bm, 0.16, segs=12, rings=8, center=(0, 2.48, 1.08))
    finalize_mesh(bm, "RadarTip", p["TeamBeacon"], smooth=True, parent=radar)

    min_v, max_v, _, _ = export_glb("base_tower.glb")
    assert (max_v[0] - min_v[0]) <= 7.0, f"Tower width too wide: {max_v[0]-min_v[0]}"
    assert abs(min_v[1]) <= 0.05 and max_v[1] >= 18.0, f"Tower height mismatch: {min_v[1]}..{max_v[1]}"


def build_base_bunker():
    """Monumental AAA Sloped Brutalist Command & Generator Citadel (`base_bunker.glb`)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseBunkerRoot", (0, 0, 0))

    CEIL_Z = 5.6
    ROOF_Z = 6.8

    def add_local_box(bm, x0, x1, z0, z1, zl0, zl1):
        y0 = 32.0 - zl1
        y1 = 32.0 - zl0
        bm_box(bm, abs(x1 - x0), abs(y1 - y0), abs(z1 - z0), center=((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5))

    def add_local_taper(bm, bx, by, tx, ty, h, x_c, zl_c, z_base, rot=(0, 0, 0)):
        bm_taper_box(bm, bx, by, tx, ty, h, center=(x_c, 32.0 - zl_c, z_base + h * 0.5), rot=rot)

    # 1. BaseConcrete: Battered 14-deg Cast-Concrete Fortress Base, 8 Flying Buttress Piers & Rear Bridge Plinth
    bm_conc = bmesh.new()
    add_local_box(bm_conc, -18.0, -8.5, 0.0, 2.80, 21.0, 22.05)
    add_local_box(bm_conc, -3.5, 3.5, 0.0, 2.80, 21.0, 22.05)
    add_local_box(bm_conc, 8.5, 18.0, 0.0, 2.80, 21.0, 22.05)
    add_local_box(bm_conc, -18.0, -2.5, 0.0, 2.80, 41.95, 43.0)
    add_local_box(bm_conc, 2.5, 18.0, 0.0, 2.80, 41.95, 43.0)
    add_local_box(bm_conc, -18.0, -16.95, 0.0, 2.80, 22.2, 29.8)
    add_local_box(bm_conc, -18.0, -16.95, 0.0, 2.80, 34.2, 41.8)
    add_local_box(bm_conc, 16.95, 18.0, 0.0, 2.80, 22.2, 29.8)
    add_local_box(bm_conc, 16.95, 18.0, 0.0, 2.80, 34.2, 41.8)

    add_local_taper(bm_conc, 9.2, 1.25, 8.9, 0.50, 2.95, -13.25, 20.92, 0.0)
    add_local_taper(bm_conc, 6.7, 1.25, 6.4, 0.50, 2.95,   0.00, 20.92, 0.0)
    add_local_taper(bm_conc, 9.2, 1.25, 8.9, 0.50, 2.95,  13.25, 20.92, 0.0)
    add_local_taper(bm_conc, 15.2, 1.25, 14.8, 0.50, 2.95, -10.25, 43.08, 0.0)
    add_local_taper(bm_conc, 15.2, 1.25, 14.8, 0.50, 2.95,  10.25, 43.08, 0.0)
    for sx in (-1.0, 1.0):
        add_local_taper(bm_conc, 1.25, 7.3, 0.50, 7.0, 2.95, sx * 18.08, 26.0, 0.0)
        add_local_taper(bm_conc, 1.25, 7.3, 0.50, 7.0, 2.95, sx * 18.08, 38.0, 0.0)

    for sx in (-1.0, 1.0):
        for zl_c, dir_y in ((21.5, 1.0), (42.5, -1.0)):
            add_local_taper(bm_conc, 2.55, 2.55, 1.65, 1.65, 6.65, sx * 17.45, zl_c, 0.0)
            add_local_taper(bm_conc, 0.92, 2.20, 0.55, 1.15, 5.40, sx * 18.10, zl_c - dir_y * 0.55, 0.0, rot=(0, 0, sx * dir_y * math.pi * 0.25))
        for px in (sx * 9.35, sx * 2.85):
            add_local_taper(bm_conc, 1.25, 1.65, 0.85, 0.85, 6.20, px, 20.95, 0.0)
        for pzl in (29.25, 34.75):
            add_local_taper(bm_conc, 1.65, 1.15, 0.85, 0.78, 5.90, sx * 18.05, pzl, 0.0)
        add_local_taper(bm_conc, 1.35, 1.65, 0.88, 0.85, 6.00, sx * 3.18, 43.05, 0.0)

    add_local_taper(bm_conc, 15.6, 2.90, 14.4, 2.35, 1.55, 0.0, 41.65, ROOF_Z - 0.05)
    _finalize_world_mesh(bm_conc, "BunkerConcreteFortress", p["BaseConcrete"], root, bevel_width=0.055, tile_m=4.0)

    # 2. DarkStructuralSteel: Cantilevered Storm Canopies, Angled I-Beam Struts, Skylight Blast-Shutters & Twin Comms Spires
    bm_steel = bmesh.new()
    for sx in (-1.0, 1.0):
        ax = sx * 6.0
        add_local_taper(bm_steel, 6.4, 2.25, 5.6, 1.35, 0.92, ax, 20.45, 4.72)
        for dx in (-2.55, 2.55):
            bm_box(bm_steel, 0.26, 1.55, 0.26, center=(ax + dx, 32.0 - 20.55, 4.55), rot=(-0.55, 0, 0))
    add_local_taper(bm_steel, 6.2, 2.15, 5.4, 1.30, 0.88, 0.0, 43.55, 4.48)
    for dx in (-2.45, 2.45):
        bm_box(bm_steel, 0.26, 1.45, 0.26, center=(dx, 32.0 - 43.45, 4.35), rot=(0.55, 0, 0))
    for sx in (-1.0, 1.0):
        add_local_taper(bm_steel, 2.10, 5.6, 1.30, 4.8, 0.85, sx * 18.45, 32.0, 4.48)
        for dzl in (-2.25, 2.25):
            bm_box(bm_steel, 1.40, 0.26, 0.26, center=(sx * 18.38, 32.0 - (32.0 + dzl), 4.35), rot=(0, sx * 0.55, 0))

    for sx in (-1.0, 1.0):
        for iz in range(5):
            bm_box(bm_steel, 4.6, 0.26, 0.16, center=(sx * 13.4, 32.0 - 20.92, 3.35 + iz * 0.42), rot=(-0.35, 0, 0))
        bm_cyl(bm_steel, 0.18, 0.18, 12.0, segs=10, center=(sx * 15.8, 32.0 - 33.5, ROOF_Z + 0.16), rot=(math.pi * 0.5, 0, 0))

    for sx in (-1.0, 1.0):
        add_local_taper(bm_steel, 7.6, 0.72, 7.2, 0.44, 0.66, sx * 13.8, 21.42, ROOF_Z - 0.02)
        add_local_taper(bm_steel, 0.72, 6.2, 0.44, 5.8, 0.66, sx * 17.58, 25.0, ROOF_Z - 0.02)
        add_local_taper(bm_steel, 0.72, 6.2, 0.44, 5.8, 0.66, sx * 17.58, 38.6, ROOF_Z - 0.02)

    # Sculpted Octagonal Armored Skylight Cupola + 4 Open 45-deg Hydraulic Blast-Shutter Flaps
    add_local_box(bm_steel, -2.95, 2.95, ROOF_Z - 0.05, ROOF_Z + 0.42, 27.05, 27.58)
    add_local_box(bm_steel, -2.95, 2.95, ROOF_Z - 0.05, ROOF_Z + 0.42, 32.42, 32.95)
    add_local_box(bm_steel, -2.95, -2.42, ROOF_Z - 0.05, ROOF_Z + 0.42, 27.58, 32.42)
    add_local_box(bm_steel, 2.42, 2.95, ROOF_Z - 0.05, ROOF_Z + 0.42, 27.58, 32.42)
    bm_box(bm_steel, 4.6, 1.65, 0.18, center=(0.0, 32.0 - 26.55, ROOF_Z + 0.92), rot=(-0.78, 0, 0))
    bm_box(bm_steel, 4.6, 1.65, 0.18, center=(0.0, 32.0 - 33.45, ROOF_Z + 0.92), rot=( 0.78, 0, 0))
    bm_box(bm_steel, 1.65, 4.6, 0.18, center=(-3.45, 32.0 - 30.0, ROOF_Z + 0.92), rot=(0, -0.78, 0))
    bm_box(bm_steel, 1.65, 4.6, 0.18, center=( 3.45, 32.0 - 30.0, ROOF_Z + 0.92), rot=(0,  0.78, 0))
    for dx in (-1.55, 1.55):
        bm_cyl(bm_steel, 0.08, 0.08, 1.10, segs=8, center=(dx, 32.0 - 26.75, ROOF_Z + 0.56), rot=(0.45, 0, 0))
        bm_cyl(bm_steel, 0.08, 0.08, 1.10, segs=8, center=(dx, 32.0 - 33.25, ROOF_Z + 0.56), rot=(-0.45, 0, 0))
    for dzl in (-1.55, 1.55):
        bm_cyl(bm_steel, 0.08, 0.08, 1.10, segs=8, center=(-3.25, 32.0 - (30.0 + dzl), ROOF_Z + 0.56), rot=(0, -0.45, 0))
        bm_cyl(bm_steel, 0.08, 0.08, 1.10, segs=8, center=( 3.25, 32.0 - (30.0 + dzl), ROOF_Z + 0.56), rot=(0,  0.45, 0))

    # Rear Command Bridge Armored Superstructure Frame + Twin Swept 35-deg Comms Spire Fins
    add_local_taper(bm_steel, 13.8, 2.30, 12.6, 1.95, 1.55, 0.0, 41.65, 8.25)
    add_local_taper(bm_steel, 12.8, 2.45, 11.8, 1.85, 0.58, 0.0, 41.52, 9.75)
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_steel, 0.42, 2.25, 0.22, 1.05, 3.65, center=(sx * 4.85, 32.0 - 41.95, 10.05), rot=(0.38, 0, 0))
        bm_cyl(bm_steel, 0.07, 0.03, 2.15, segs=8, center=(sx * 4.85, 32.0 - 42.35, 11.05), rot=(0.24, 0, 0))
    bm_cyl(bm_steel, 0.85, 0.62, 0.72, segs=12, center=(0.0, 32.0 - 41.65, 10.65))
    bm_taper_box(bm_steel, 3.2, 0.34, 2.5, 0.62, 1.05, center=(0.0, 32.0 - 41.35, 11.25), rot=(-0.18, 0, 0))
    bm_taper_box(bm_steel, 1.55, 1.55, 2.15, 2.15, 1.25, center=(0.0, 32.0 - 26.2, 4.98))
    _finalize_world_mesh(bm_steel, "BunkerStructuralSteel", p["DarkStructuralSteel"], root, bevel_width=0.03, tile_m=3.2)

    # 3. BaseTrimSheet: Matte Ceramic Cladding (Band 0), Anti-Slip Roof Deck (Band 1), Hazard Headers (Band 3), Interior Walls (Band 4), Coffered Ceiling (Band 5)
    bm_clad = bmesh.new()
    add_local_box(bm_clad, -18.0, -8.5, 2.80, ROOF_Z - 0.16, 21.0, 21.65)
    add_local_box(bm_clad, -8.5, -3.5, 4.20, ROOF_Z - 0.16, 21.0, 22.2)
    add_local_box(bm_clad, -3.5, 3.5, 2.80, ROOF_Z - 0.16, 21.0, 21.65)
    add_local_box(bm_clad, 3.5, 8.5, 4.20, ROOF_Z - 0.16, 21.0, 22.2)
    add_local_box(bm_clad, 8.5, 18.0, 2.80, ROOF_Z - 0.16, 21.0, 21.65)
    add_local_box(bm_clad, -18.0, -2.5, 2.80, ROOF_Z - 0.16, 42.35, 43.0)
    add_local_box(bm_clad, -2.5, 2.5, 4.00, ROOF_Z - 0.16, 41.8, 43.0)
    add_local_box(bm_clad, 2.5, 18.0, 2.80, ROOF_Z - 0.16, 42.35, 43.0)
    add_local_box(bm_clad, -18.0, -17.35, 2.80, ROOF_Z - 0.16, 22.2, 29.8)
    add_local_box(bm_clad, -18.0, -16.8, 4.00, ROOF_Z - 0.16, 29.8, 34.2)
    add_local_box(bm_clad, -18.0, -17.35, 2.80, ROOF_Z - 0.16, 34.2, 41.8)
    add_local_box(bm_clad, 17.35, 18.0, 2.80, ROOF_Z - 0.16, 22.2, 29.8)
    add_local_box(bm_clad, 16.8, 18.0, 4.00, ROOF_Z - 0.16, 29.8, 34.2)
    add_local_box(bm_clad, 17.35, 18.0, 2.80, ROOF_Z - 0.16, 34.2, 41.8)
    add_local_box(bm_clad, -18.12, 18.12, CEIL_Z + 0.45, ROOF_Z - 0.12, 20.88, 21.85)
    add_local_box(bm_clad, -18.12, 18.12, CEIL_Z + 0.45, ROOF_Z - 0.12, 42.15, 43.12)
    add_local_box(bm_clad, -18.12, -17.15, CEIL_Z + 0.45, ROOF_Z - 0.12, 21.85, 42.15)
    add_local_box(bm_clad, 17.15, 18.12, CEIL_Z + 0.45, ROOF_Z - 0.12, 21.85, 42.15)
    add_local_taper(bm_clad, 11.4, 2.05, 9.6, 1.55, 0.56, 0.0, 41.68, 10.22)
    bmesh.ops.bevel(bm_clad, geom=list(bm_clad.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_clad, faces=bm_clad.faces)
    apply_trim_band_uvs(bm_clad, BAND_CONCRETE, u_tile_m=3.8)

    bm_deck = bmesh.new()
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 21.0, 27.6)
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 32.4, 43.0)
    add_local_box(bm_deck, -18.0, -2.4, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    add_local_box(bm_deck, 2.4, 18.0, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    add_local_box(bm_deck, -17.6, 17.6, 0.00, 0.04, 21.4, 42.6)
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.6)

    bm_truss = bmesh.new()
    add_local_box(bm_truss, -8.5, -3.5, 4.18, 4.66, 20.94, 22.24)
    add_local_box(bm_truss, 3.5, 8.5, 4.18, 4.66, 20.94, 22.24)
    add_local_box(bm_truss, -2.5, 2.5, 3.98, 4.46, 41.76, 43.06)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 27.25, 27.62)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 32.38, 32.75)
    add_local_box(bm_truss, -2.75, -2.38, CEIL_Z, ROOF_Z, 27.62, 32.38)
    add_local_box(bm_truss, 2.38, 2.75, CEIL_Z, ROOF_Z, 27.62, 32.38)
    for sx in (-1.0, 1.0):
        x_in, x_out = sx * 16.75, sx * 18.02
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 29.45, 29.82)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 34.18, 34.55)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 3.98, 4.38, 29.80, 34.20)
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    bm_int = bmesh.new()
    add_local_box(bm_int, -17.35, -8.5, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, -3.5, 3.5, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, 8.5, 17.35, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, -17.35, -2.5, 0.04, CEIL_Z, 41.8, 42.35)
    add_local_box(bm_int, 2.5, 17.35, 0.04, CEIL_Z, 41.8, 42.35)
    add_local_box(bm_int, -17.35, -16.8, 0.04, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_int, -17.35, -16.8, 0.04, CEIL_Z, 34.2, 41.8)
    add_local_box(bm_int, 16.8, 17.35, 0.04, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_int, 16.8, 17.35, 0.04, CEIL_Z, 34.2, 41.8)
    for sx in (-1.0, 1.0):
        px0, px1 = (sx * 8.6, sx * 9.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 0.04, CEIL_Z, 22.2, 27.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 4.20, CEIL_Z, 27.6, 36.4)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 0.04, CEIL_Z, 36.4, 41.8)
        for rzl in (24.8, 27.4, 36.6, 39.2):
            add_local_box(bm_int, sx * 16.45, sx * 16.80, 0.04, CEIL_Z, rzl - 0.26, rzl + 0.26)
            add_local_box(bm_int, sx * 8.28, sx * 8.60, 0.04, CEIL_Z, rzl - 0.26, rzl + 0.26)
    for rx in (-6.0, -2.8, 2.8, 6.0):
        add_local_box(bm_int, rx - 0.28, rx + 0.28, 0.04, CEIL_Z, 41.45, 41.80)
    bmesh.ops.bevel(bm_int, geom=list(bm_int.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_int, faces=bm_int.faces)
    apply_trim_band_uvs(bm_int, BAND_INT_WALL, u_tile_m=3.6)

    bm_ceil = bmesh.new()
    add_local_box(bm_ceil, -17.15, 17.15, CEIL_Z, ROOF_Z - 0.32, 21.85, 27.6)
    add_local_box(bm_ceil, -17.15, 17.15, CEIL_Z, ROOF_Z - 0.32, 32.4, 42.15)
    add_local_box(bm_ceil, -17.15, -2.4, CEIL_Z, ROOF_Z - 0.32, 27.6, 32.4)
    add_local_box(bm_ceil, 2.4, 17.15, CEIL_Z, ROOF_Z - 0.32, 27.6, 32.4)
    for bzl in (24.8, 35.6, 39.2):
        add_local_box(bm_ceil, -16.8, 16.8, 5.36, CEIL_Z, bzl - 0.24, bzl + 0.24)
    for bx in (-13.2, -5.6, 5.6, 13.2):
        add_local_box(bm_ceil, bx - 0.24, bx + 0.24, 5.38, CEIL_Z, 22.2, 41.8)
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.8)

    _join_trim_parts(
        [("bk_clad", bm_clad), ("bk_deck", bm_deck), ("bk_truss", bm_truss), ("bk_int", bm_int), ("bk_ceil", bm_ceil)],
        "BunkerTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    bm_ta = bmesh.new()
    add_local_box(bm_ta, -18.18, 18.18, 5.62, 6.08, 20.84, 21.02)
    add_local_box(bm_ta, -18.18, 18.18, 5.62, 6.08, 42.98, 43.16)
    add_local_box(bm_ta, -18.18, -17.98, 5.62, 6.08, 20.90, 43.10)
    add_local_box(bm_ta, 17.98, 18.18, 5.62, 6.08, 20.90, 43.10)
    add_local_box(bm_ta, -2.2, 2.2, 2.15, 4.45, 20.82, 21.04)
    add_local_box(bm_ta, -6.2, 6.2, 9.76, 10.22, 40.32, 40.58)
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_ta, 0.50, 1.65, 0.28, 0.85, 2.85, center=(sx * 4.85, 32.0 - 41.85, 10.15), rot=(0.38, 0, 0))
    _finalize_world_mesh(bm_ta, "BunkerTeamArmor", p["TeamArmor"], root, bevel_width=0.03, tile_m=3.0)

    bm_win = bmesh.new()
    add_local_box(bm_win, -5.6, 5.6, 8.65, 9.55, 40.42, 40.66)
    finalize_mesh(bm_win, "BunkerBridgeGlass", p["WindowGlass"], bevel_width=0.02, smooth=False, parent=root)

    bm_cg = bmesh.new()
    add_local_box(bm_cg, -5.2, 5.2, 8.95, 9.24, 40.38, 40.52)
    finalize_mesh(bm_cg, "BunkerBridgeVisorGlow", p["CommandGlow"], smooth=False, parent=root)

    bm_fl = bmesh.new()
    for sx in (-1.0, 1.0):
        add_local_box(bm_fl, sx * 6.0 - 2.1, sx * 6.0 + 2.1, 4.64, 4.74, 19.65, 19.95)
        add_local_box(bm_fl, sx * 18.85, sx * 19.15, 4.40, 4.50, 30.2, 33.8)
    add_local_box(bm_fl, -2.0, 2.0, 4.40, 4.50, 44.05, 44.35)
    finalize_mesh(bm_fl, "BunkerEntryFloodlights", p["WarmFloodlight"], smooth=False, parent=root)

    bm_lit = bmesh.new()
    for lx in (-6.0, 6.0):
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.52, 5.60, 23.2, 23.65)
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.52, 5.60, 26.2, 26.65)
    for lx in (-5.2, 5.2):
        add_local_box(bm_lit, lx - 0.35, lx + 0.35, 5.52, 5.60, 33.4, 40.4)
    add_local_box(bm_lit, -4.6, 4.6, 5.52, 5.60, 39.8, 40.25)
    for sx in (-1.0, 1.0):
        ax = sx * 13.2
        add_local_box(bm_lit, ax - 0.45, ax + 0.45, 5.52, 5.60, 24.4, 39.6)
        add_local_box(bm_lit, ax - 2.4, ax + 2.4, 5.52, 5.60, 31.7, 32.3)
        add_local_box(bm_lit, sx * 8.65, sx * 9.55, 4.16, 4.24, 28.4, 35.6)
    finalize_mesh(bm_lit, "BunkerInteriorLights", p["InteriorLight"], smooth=False, parent=root)

    bm_tb = bmesh.new()
    add_local_box(bm_tb, -1.8, 1.8, 3.15, 3.42, 20.76, 20.86)
    for sx in (-1.0, 1.0):
        add_local_box(bm_tb, sx * 8.58, sx * 8.76, 0.4, 4.1, 20.90, 21.02)
        add_local_box(bm_tb, sx * 3.24, sx * 3.42, 0.4, 4.1, 20.90, 21.02)
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 29.74, 29.88)
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 34.12, 34.26)
        add_local_box(bm_tb, sx * 16.68, sx * 16.82, 2.45, 2.62, 23.0, 29.2)
        add_local_box(bm_tb, sx * 16.68, sx * 16.82, 2.45, 2.62, 34.8, 41.0)
        add_local_box(bm_tb, sx * 2.1, sx * 17.1, 0.03, 0.055, 31.85, 32.15)
        add_local_box(bm_tb, sx * 2.0, sx * 2.28, 0.03, 0.055, 32.0, 36.1)
        bm_sphere(bm_tb, 0.16, segs=10, rings=8, center=(sx * 4.85, 32.0 - 42.65, 11.98))
    add_local_box(bm_tb, -0.18, 0.18, 0.03, 0.055, 22.8, 34.2)
    for sx in (-1.0, 1.0):
        for dzl in (-2.75, 2.75):
            bm_box(bm_tb, 0.28, 0.28, 0.12, center=(sx * 2.75, 32.0 - (30.0 + dzl), ROOF_Z + 0.46))
    finalize_mesh(bm_tb, "BunkerTeamBeacons", p["TeamBeacon"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_bunker.glb")
    assert (max_v[0] - min_v[0]) <= 40.5, f"Bunker width too wide: {max_v[0]-min_v[0]}"
    assert 6.8 <= max_v[1] <= 12.6 and abs(min_v[1]) <= 0.05, f"Bunker height mismatch: {min_v[1]}..{max_v[1]}"
    assert (max_v[2] - min_v[2]) <= 26.8, f"Bunker depth too deep: {max_v[2]-min_v[2]}"


def build_midfield_outpost():
    """Iconic Multi-Material Gull-Wing Forward Tactical Relay Citadel."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("MidfieldOutpostRoot", (0, 0, 0))

    bm_conc = bmesh.new()
    bm_cyl(bm_conc, 5.20, 4.95, 0.14, segs=6, center=(0, 0, 0.07))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_conc, 1.55, 1.55, 1.05, 1.05, 1.10, center=(sx * 3.55, sy * 3.55, 0.55))
            bm_taper_box(bm_conc, 0.65, 1.25, 0.42, 0.80, 0.90, center=(sx * 3.92, sy * 3.92, 0.45), rot=(0, 0, sx * sy * math.pi * 0.25))
    _finalize_world_mesh(bm_conc, "OutpostConcretePlinth", p["BaseConcrete"], root, bevel_width=0.04, tile_m=3.4)

    bm_steel = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_steel, 0.44, 0.48, 3.65, center=(sx * 3.30, sy * 3.30, 2.65), rot=(sy * 0.14, -sx * 0.14, 0.0))
            bm_box(bm_steel, 0.22, 0.24, 2.35, center=(sx * 3.65, sy * 3.30, 1.95), rot=(0, sx * 0.34, 0.0))
        bm_box(bm_steel, 0.34, 8.6, 0.36, center=(sx * 2.85, 0.0, 4.22))
    bm_box(bm_steel, 8.8, 0.56, 0.44, center=(0.0, 0.0, 4.32))
    bm_cyl(bm_steel, 1.85, 1.65, 0.52, segs=8, center=(0.0, 0.0, 4.82))
    bm_cyl(bm_steel, 0.18, 0.10, 2.85, segs=10, center=(0.0, 2.85, 5.95))
    bm_taper_box(bm_steel, 2.20, 0.24, 1.75, 0.48, 0.92, center=(0.0, 2.65, 6.75), rot=(-0.22, 0, 0))
    _finalize_world_mesh(bm_steel, "OutpostSteelFrame", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=3.0)

    bm_wings = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_wings, 4.65, 8.8, 3.85, 7.6, 0.46, center=(sx * 2.75, 0.0, 4.65), rot=(0, -sx * 0.22, 0))
        bm_taper_box(bm_wings, 2.85, 1.15, 2.15, 0.65, 0.42, center=(sx * 2.65, 4.35, 4.58), rot=(-0.24, -sx * 0.18, 0))
        bm_taper_box(bm_wings, 2.85, 1.15, 2.15, 0.65, 0.42, center=(sx * 2.65, -4.35, 4.58), rot=( 0.24, -sx * 0.18, 0))
    bmesh.ops.bevel(bm_wings, geom=list(bm_wings.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_wings, faces=bm_wings.faces)
    apply_trim_band_uvs(bm_wings, BAND_CONCRETE, u_tile_m=3.4)

    bm_ceil = bmesh.new()
    bm_box(bm_ceil, 6.8, 7.2, 0.18, center=(0, 0, 4.02))
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.2)

    bm_truss = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm_truss, 7.8, 0.20, 0.24, center=(0, sgn * 4.20, 4.22))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts([("mo_wings", bm_wings), ("mo_ceil", bm_ceil), ("mo_truss", bm_truss)], "MidfieldOutpostCanopy", p["BaseTrimSheet"], root)

    bm_ta = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_ta, 1.15, 6.8, 0.85, 5.8, 0.16, center=(sx * 3.85, 0.0, 5.08), rot=(0, -sx * 0.22, 0))
    _finalize_world_mesh(bm_ta, "OutpostTeamArmor", p["TeamArmor"], root, bevel_width=0.025, tile_m=2.8)

    bm_glow = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_box(bm_glow, 0.12, 6.2, 0.12, center=(sx * 4.95, 0.0, 5.18))
    bm_cyl(bm_glow, 0.42, 0.42, 0.46, segs=16, center=(0, 0, 4.35))
    bm_sphere(bm_glow, 0.22, segs=12, rings=8, center=(0, 2.85, 7.42))
    finalize_mesh(bm_glow, "MidfieldRelayBeacon", p["CommandGlow"], smooth=True, parent=root)

    bm_lit = bmesh.new()
    bm_box(bm_lit, 3.4, 0.30, 0.08, center=(0, -1.8, 3.90))
    bm_box(bm_lit, 3.4, 0.30, 0.08, center=(0,  1.8, 3.90))
    finalize_mesh(bm_lit, "MidfieldCanopyLights", p["WarmFloodlight"], smooth=False, parent=root)

    export_glb("midfield_outpost.glb")


# ---------------------------------------------------------------------------
# 4. repair_pad.glb — Multi-Tiered Hexagonal Nano-Repair Bay
# ---------------------------------------------------------------------------

def build_repair_pad():
    reset_scene()
    p = get_base_palette()
    root = make_empty("RepairPadRoot", (0, 0, 0))
    emitter_ring = make_empty("EmitterRing", (0, 0, 0.44), parent=root)

    bm_pad = bmesh.new()
    bm_cyl(bm_pad, 4.35, 3.95, 0.34, segs=6, center=(0, 0, 0.17))
    bm_cyl(bm_pad, 3.55, 3.40, 0.10, segs=18, center=(0, 0, 0.36))
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        # Articulated curved nano-emitter arm with hydraulic housing & armored conduits
        bm_taper_box(bm_pad, 0.92, 1.18, 0.70, 0.90, 1.45, center=(ca * 3.60, sa * 3.60, 0.74), rot=(0, 0, ang + math.pi / 2))
        bm_taper_box(bm_pad, 0.66, 0.78, 0.50, 0.58, 1.50, center=(ca * 3.28, sa * 3.28, 2.00), rot=(0.30, 0, ang + math.pi / 2))
        bm_taper_box(bm_pad, 0.48, 0.56, 0.34, 0.40, 1.32, center=(ca * 2.66, sa * 2.66, 3.00), rot=(0.78, 0, ang + math.pi / 2))
        bm_box(bm_pad, 0.62, 0.34, 0.32, center=(ca * 2.22, sa * 2.22, 3.38), rot=(0, 0, ang + math.pi / 2))
        # Side hydraulic strut
        bm_cyl(bm_pad, 0.08, 0.08, 1.45, segs=8, center=(ca * 3.85, sa * 3.85, 1.45), rot=(0.24, 0, ang + math.pi / 2))
    finalize_mesh(bm_pad, "RepairPadArchitecture", p["BaseTrimSheet"], bevel_width=0.04, trim_band=BAND_ARMOR, smooth=False, parent=root)

    bm = bmesh.new()
    bm_cyl(bm, 2.75, 2.75, 0.045, segs=24, center=(0, 0, 0.40))
    bm_cyl(bm, 1.45, 1.45, 0.045, segs=18, center=(0, 0, 0.40))
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        bm_sphere(bm, 0.24, segs=12, rings=8, center=(ca * 2.05, sa * 2.05, 3.36))
    finalize_mesh(bm, "RepairPadGlow", p["RepairEmerald"], smooth=True, parent=root)

    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi * 2.0 / 6.0)
        bm_box(bm, 0.22, 1.32, 0.065, center=(math.cos(ang) * 2.90, math.sin(ang) * 2.90, 0), rot=(0, 0, ang))
    finalize_mesh(bm, "RepairEmitterRing", p["RepairEmerald"], smooth=False, parent=emitter_ring)

    export_glb("repair_pad.glb")


# ---------------------------------------------------------------------------
# 5. flag_pole.glb — Precision-Machined Tapered Titanium Flag Lance
# ---------------------------------------------------------------------------

def build_flag_pole():
    """AAA ceremonial fluted titanium Flag Lance with octagonal socket, stabilizing fins & glowing collar."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("FlagPoleRoot", (0, 0, 0))

    bm = bmesh.new()
    bm_cyl(bm, 0.42, 0.30, 0.24, segs=8, center=(0, 0, 0.12))
    bm_cyl(bm, 0.24, 0.14, 0.26, segs=8, center=(0, 0, 0.34))
    bm_cyl(bm, 0.068, 0.038, 4.18, segs=12, center=(0, 0, 2.24))
    for rz in (0.75, 1.55, 2.45, 3.35, 4.10):
        bm_cyl(bm, 0.095, 0.088, 0.13, segs=12, center=(0, 0, rz))
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_box(bm, 0.06, 0.22, 0.55, center=(math.cos(ang) * 0.16, math.sin(ang) * 0.16, 0.46), rot=(0, 0, ang))
    finalize_mesh(bm, "FlagPoleMast", p["BaseTrimSheet"], bevel_width=0.015, trim_band=BAND_TRUSS, smooth=False, parent=root)

    bm = bmesh.new()
    bm_cyl(bm, 0.12, 0.015, 0.46, segs=8, center=(0, 0, 4.44))
    bm_cyl(bm, 0.18, 0.18, 0.07, segs=8, center=(0, 0, 0.52))
    finalize_mesh(bm, "FlagPoleFinial", p["TeamAccent"], smooth=False, parent=root)

    bm = bmesh.new()
    bm_cyl(bm, 0.27, 0.27, 0.055, segs=16, center=(0, 0, 0.26))
    bm_cyl(bm, 0.082, 0.082, 0.08, segs=12, center=(0, 0, 4.18))
    finalize_mesh(bm, "FlagPoleGlow", p["TeamBeacon"], smooth=False, parent=root)

    export_glb("flag_pole.glb")


# ---------------------------------------------------------------------------
# 6. alpine_pine.glb & alpine_pine_lod1.glb — Branch-Card Conifers + Spherical Normals
# ---------------------------------------------------------------------------

def build_alpine_pine_variant(filename, is_lod1=False):
    reset_scene()
    rng = random.Random(7103 if not is_lod1 else 7109)
    root = make_empty("AlpinePineRoot", (0, 0, 0))

    # Trunk material: CC0 pine_bark
    mat_bark = make_textured_pbr_material(
        "PineBark",
        find_cc0_map("pine_bark", "Diffuse"),
        find_cc0_map("pine_bark", "nor_gl"),
        find_cc0_map("pine_bark", "arm"),
        normal_strength=0.95,
        metal_factor=0.0,
    )
    # Branch card foliage material: Cycles-baked snow-dusted spruce bough alpha card
    mat_foliage = make_textured_pbr_material(
        "PineFoliage",
        os.path.join(FOLIAGE_DIR, "pine_bough_albedo.png"),
        os.path.join(FOLIAGE_DIR, "pine_bough_normal.png"),
        os.path.join(FOLIAGE_DIR, "pine_bough_orm.png"),
        alpha_clip=True,
        double_sided=True,
        normal_strength=0.65,
        metal_factor=0.0,
    )

    # 1. Tapered slightly curved trunk
    bm_trunk = bmesh.new()
    ring_segs = 7 if not is_lod1 else 5
    trunk_h = 10.2
    levels = 6 if not is_lod1 else 4
    rings = []
    for li in range(levels + 1):
        t = li / levels
        z = -0.35 + t * (trunk_h + 0.35)
        r = 0.44 * ((1.0 - t) ** 1.15) + 0.045
        cx = 0.08 * math.sin(t * 3.1)
        cy = 0.06 * math.cos(t * 2.4)
        ring = []
        for s in range(ring_segs):
            a = (s / ring_segs) * math.tau
            flare = 1.25 if li == 0 else 1.0
            vx = cx + math.cos(a) * r * flare
            vy = cy + math.sin(a) * r * flare
            ring.append(bm_trunk.verts.new((vx, vy, z)))
        rings.append(ring)

    uv_t = bm_trunk.loops.layers.uv.verify()
    for li in range(levels):
        r0, r1 = rings[li], rings[li + 1]
        v0 = (li / levels) * 3.5
        v1 = ((li + 1) / levels) * 3.5
        for s in range(ring_segs):
            sn = (s + 1) % ring_segs
            f = bm_trunk.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            u0 = s / ring_segs
            u1 = (s + 1) / ring_segs
            for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                lp[uv_t].uv = uv
    bm_trunk.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm_trunk, faces=bm_trunk.faces)
    m_trunk = bpy.data.meshes.new("PineTrunk")
    bm_trunk.to_mesh(m_trunk)
    bm_trunk.free()
    o_trunk = bpy.data.objects.new("PineTrunk", m_trunk)
    bpy.context.collection.objects.link(o_trunk)
    o_trunk.data.materials.append(mat_bark)
    o_trunk.parent = root
    for poly in m_trunk.polygons:
        poly.use_smooth = True
    mod = o_trunk.modifiers.new("Tri", "TRIANGULATE")
    mod.quad_method = "FIXED"
    mod.keep_custom_normals = True
    bpy.context.view_layer.objects.active = o_trunk
    bpy.ops.object.modifier_apply(modifier=mod.name)

    # 2. Layered whorled bough cards (slightly arched 2-segment cards for realistic 3D volume!)
    bm_fol = bmesh.new()
    uv_f = bm_fol.loops.layers.uv.verify()

    def add_bough_card(origin, yaw, droop_rad, roll_rad, length, width, arch=0.22):
        # 2-quad arched card (4 tris) so bough drapes naturally under snow weight
        # Local card coords: Y goes 0 -> length, X goes -width/2 -> +width/2
        rot_m = Euler((0.0, 0.0, yaw)).to_matrix() @ Euler((-droop_rad, roll_rad, 0.0)).to_matrix()
        orig = Vector(origin)
        rows_local = [
            (0.0, 0.0, 0.0, 0.0),                        # base row (V=0)
            (0.50 * length, arch * 0.45, 0.50, 0.52),    # mid row (V=0.50)
            (1.00 * length, -arch * 0.25, 1.00, 0.36),   # tip row (V=1.00)
        ]
        # Actually map full card width consistently so the bough silhouette stays uncropped
        v_rows = []
        for y_l, z_l, v_uv, _ in rows_local:
            hw = width * 0.5
            pL = orig + rot_m @ Vector((-hw, y_l, z_l))
            pC = orig + rot_m @ Vector((0.0, y_l, z_l + (0.09 * width if v_uv == 0.5 else 0.0)))
            pR = orig + rot_m @ Vector(( hw, y_l, z_l))
            if is_lod1:
                v_rows.append((bm_fol.verts.new(pL), bm_fol.verts.new(pR), v_uv))
            else:
                v_rows.append((bm_fol.verts.new(pL), bm_fol.verts.new(pC), bm_fol.verts.new(pR), v_uv))

        if is_lod1:
            for r in range(len(v_rows) - 1):
                l0, r0, tv0 = v_rows[r]
                l1, r1, tv1 = v_rows[r + 1]
                f = bm_fol.faces.new([l0, r0, r1, l1])
                for lp, uv in zip(f.loops, [(0.0, tv0), (1.0, tv0), (1.0, tv1), (0.0, tv1)]):
                    lp[uv_f].uv = uv
        else:
            for r in range(len(v_rows) - 1):
                l0, c0, r0, tv0 = v_rows[r]
                l1, c1, r1, tv1 = v_rows[r + 1]
                f1 = bm_fol.faces.new([l0, c0, c1, l1])
                for lp, uv in zip(f1.loops, [(0.0, tv0), (0.5, tv0), (0.5, tv1), (0.0, tv1)]):
                    lp[uv_f].uv = uv
                f2 = bm_fol.faces.new([c0, r0, r1, c1])
                for lp, uv in zip(f2.loops, [(0.5, tv0), (1.0, tv0), (1.0, tv1), (0.5, tv1)]):
                    lp[uv_f].uv = uv

    # Whorls from lower skirt (z=2.1) up to crown (z=10.3)
    if not is_lod1:
        whorls = [
            # (z, count, bough_len, bough_w, droop_deg)
            (2.15, 7, 3.15, 2.35, 34),
            (3.25, 7, 2.95, 2.20, 30),
            (4.45, 7, 2.65, 2.00, 26),
            (5.65, 6, 2.30, 1.80, 22),
            (6.85, 6, 1.92, 1.55, 18),
            (8.00, 5, 1.50, 1.25, 14),
            (9.05, 4, 1.12, 0.96, 10),
            (9.85, 4, 0.78, 0.72,  4),
        ]
    else:
        whorls = [
            (2.40, 5, 3.20, 2.55, 32),
            (4.30, 5, 2.70, 2.20, 26),
            (6.30, 5, 2.10, 1.80, 20),
            (8.20, 4, 1.45, 1.30, 14),
            (9.65, 3, 0.90, 0.85,  6),
        ]

    for wi, (wz, count, blen, bw, droop_d) in enumerate(whorls):
        phase = wi * 0.67
        for k in range(count):
            yaw = phase + (k / count) * math.tau + rng.uniform(-0.18, 0.18)
            z_j = wz + rng.uniform(-0.18, 0.18)
            droop = math.radians(droop_d + rng.uniform(-5.0, 6.0))
            roll = math.radians(rng.uniform(-14.0, 14.0))
            # Start slightly inside trunk so no hollow gap
            ox = math.cos(yaw) * 0.08
            oy = math.sin(yaw) * 0.08
            add_bough_card(
                (ox, oy, z_j), yaw, droop, roll,
                blen * rng.uniform(0.90, 1.12),
                bw * rng.uniform(0.92, 1.10),
                arch=0.20,
            )

    # Crossed vertical crown apex spire cards (2 crossed planes at top)
    for k in range(2):
        ang = k * (math.pi * 0.5)
        ca, sa = math.cos(ang), math.sin(ang)
        hw = 0.65
        v0 = bm_fol.verts.new((-ca * hw, -sa * hw, 9.6))
        v1 = bm_fol.verts.new(( ca * hw,  sa * hw, 9.6))
        v2 = bm_fol.verts.new(( ca * hw,  sa * hw, 11.45))
        v3 = bm_fol.verts.new((-ca * hw, -sa * hw, 11.45))
        f = bm_fol.faces.new([v0, v1, v2, v3])
        for lp, uv in zip(f.loops, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]):
            lp[uv_f].uv = uv

    bmesh.ops.triangulate(bm_fol, faces=bm_fol.faces, quad_method="FIXED")
    m_fol = bpy.data.meshes.new("PineCanopy")
    bm_fol.to_mesh(m_fol)
    bm_fol.free()

    o_fol = bpy.data.objects.new("PineCanopy", m_fol)
    bpy.context.collection.objects.link(o_fol)
    o_fol.data.materials.append(mat_foliage)
    o_fol.parent = root
    for poly in m_fol.polygons:
        poly.use_smooth = True

    # Apply outward spherical vertex normals from crown centroid (0, 0, 5.4)
    # so sunlight wraps softly across the entire pine volume!
    crown_center = Vector((0.0, 0.0, 5.4))
    vert_normals = []
    for v in m_fol.vertices:
        d = v.co - crown_center
        d.z *= 0.65  # Gentle upward-outward alpine conifer shading
        if d.length < 1e-4:
            d = Vector((0.0, 0.0, 1.0))
        else:
            d.normalize()
        vert_normals.append(tuple(d))
    m_fol.normals_split_custom_set_from_vertices(vert_normals)

    min_v, max_v, tris, _ = export_glb(filename)
    limit = 320 if is_lod1 else 900
    assert tris <= limit, f"{filename} exceeded triangle budget: {tris} > {limit}"
    assert 9.8 <= max_v[1] <= 12.2, f"{filename} height unexpected: {max_v[1]}"


# ---------------------------------------------------------------------------
# 7. alpine_rock_0..2.glb — 3 Sculpted Granite Crags Sharing 1 Cycles-Baked Atlas
# ---------------------------------------------------------------------------

def build_high_poly_rock(name, seed, scale_xyz=(1.15, 0.95, 0.72)):
    """Sculpts sharp, angular, faceted stratified cliff crags & stepped mesa monoliths (v16 STARCREST-104)."""
    rng = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=5, radius=2.10)

    # Distinct angular silhouettes across variants:
    # seed%3 == 0: towering jagged granite/basalt spire
    # seed%3 == 1: broad flat-topped stratified sandstone/granite mesa outcrop
    # seed%3 == 2: diagonal fractured cliff slab crag
    variant = seed % 3
    if variant == 0:
        sx, sy, sz = 1.05, 0.92, 1.38
    elif variant == 1:
        sx, sy, sz = 1.62, 1.32, 0.88
    else:
        sx, sy, sz = 1.28, 0.88, 1.15

    # Sharp fracture cleavage planes (high 0.88 flatten factor for crisp geological facets!)
    planes = []
    for _ in range(18):
        n = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-0.35, 0.95))).normalized()
        d = rng.uniform(1.05, 1.85)
        planes.append((n, d))

    phase1 = rng.uniform(0, 10)
    phase2 = rng.uniform(0, 10)
    phase3 = rng.uniform(0, 10)

    for v in bm.verts:
        p = v.co.copy()
        p.x *= sx
        p.y *= sy
        p.z *= sz

        # Crisp flat-topped mesa plateau on variant 1
        if variant == 1 and p.z > 0.95:
            p.z = 0.95 + (p.z - 0.95) * 0.14

        # Strong angular geological cleavage facets
        for pn, pd in planes:
            proj = p.dot(pn)
            if proj > pd:
                p -= pn * (proj - pd) * 0.88

        # Terraced horizontal sedimentary strata ledges (reads dramatically in Sunscorch & Skybridge!)
        strata_step = math.floor(p.z * 2.4 + 0.25 * math.sin(p.x * 0.8 + phase1)) / 2.4
        p.z = p.z * 0.72 + strata_step * 0.28
        ledge_in = 0.12 * math.sin(p.z * 4.8 + phase2)
        radial_xy = Vector((p.x, p.y, 0.0))
        if radial_xy.length > 0.15:
            p += radial_xy.normalized() * ledge_in

        # Sharp crystalline fracture micro-ridges
        s2 = 0.075 * abs(math.sin(p.x * 3.4 - p.y * 2.8 + p.z * 1.9 + phase3))
        s3 = 0.032 * math.sin(p.x * 8.8 + p.z * 6.4) * math.cos(p.y * 7.6 - p.x * 3.9)
        n_dir = p.normalized() if p.length > 1e-4 else Vector((0, 0, 1))
        p += n_dir * (-s2 + s3)

        # Grounded broad base skirt so rocks anchor solidly into terrain slopes
        if p.z < -0.50:
            p.z = -0.50 + (p.z + 0.50) * 0.16

        v.co = p

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    for poly in mesh.polygons:
        poly.use_smooth = True
    return obj


def build_alpine_rocks():
    t0 = time.time()
    print("=" * 80)
    print("Sculpting & Baking 3 Granite Rock Variants onto 1 Shared 1K Atlas")
    print("=" * 80)
    reset_scene()

    # High-poly procedural granite + alpine snow-cap material for baking
    hp_mat = bpy.data.materials.new("HP_GraniteSnow")
    hp_mat.use_nodes = True
    nt = hp_mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.38, 0.38, 0.38)
    links.new(tc.outputs["Object"], mapping.inputs["Vector"])

    rock_diff = nodes.new("ShaderNodeTexImage")
    rock_diff.image = load_image(find_cc0_map("dark_rock_02", "Diffuse"), "sRGB")
    rock_diff.projection = "BOX"
    rock_diff.projection_blend = 0.25
    links.new(mapping.outputs["Vector"], rock_diff.inputs["Vector"])

    rock_nor = nodes.new("ShaderNodeTexImage")
    rock_nor.image = load_image(find_cc0_map("dark_rock_02", "nor_gl"), "Non-Color")
    rock_nor.projection = "BOX"
    rock_nor.projection_blend = 0.25
    links.new(mapping.outputs["Vector"], rock_nor.inputs["Vector"])

    rock_arm = nodes.new("ShaderNodeTexImage")
    rock_arm.image = load_image(find_cc0_map("dark_rock_02", "arm"), "Non-Color")
    rock_arm.projection = "BOX"
    rock_arm.projection_blend = 0.25
    links.new(mapping.outputs["Vector"], rock_arm.inputs["Vector"])

    snow_diff = nodes.new("ShaderNodeTexImage")
    snow_diff.image = load_image(find_cc0_map("snow_02", "Diffuse"), "sRGB")
    snow_diff.projection = "BOX"
    snow_diff.projection_blend = 0.25
    links.new(mapping.outputs["Vector"], snow_diff.inputs["Vector"])

    # Upward-facing snow dusting mask from Geometry.Normal.Z
    geom = nodes.new("ShaderNodeNewGeometry")
    sep_n = nodes.new("ShaderNodeSeparateXYZ")
    links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

    snow_mask = nodes.new("ShaderNodeMapRange")
    snow_mask.inputs["From Min"].default_value = 0.68
    snow_mask.inputs["From Max"].default_value = 0.90
    snow_mask.inputs["To Min"].default_value = 0.0
    snow_mask.inputs["To Max"].default_value = 0.42
    snow_mask.clamp = True
    links.new(sep_n.outputs["Z"], snow_mask.inputs["Value"])

    # Cool slate-granite lift on dark_rock_02 + crisp snow cap so boulders match terrain cliffs
    rock_hsv = nodes.new("ShaderNodeHueSaturation")
    rock_hsv.inputs["Saturation"].default_value = 0.28
    links.new(rock_diff.outputs["Color"], rock_hsv.inputs["Color"])
    rock_lift = nodes.new("ShaderNodeVectorMath")
    rock_lift.operation = "MULTIPLY"
    rock_lift.inputs[1].default_value = (2.15, 2.30, 2.55)
    links.new(rock_hsv.outputs["Color"], rock_lift.inputs[0])

    snow_lift = nodes.new("ShaderNodeVectorMath")
    snow_lift.operation = "MULTIPLY"
    snow_lift.inputs[1].default_value = (1.65, 1.72, 1.85)
    links.new(snow_diff.outputs["Color"], snow_lift.inputs[0])

    # Mix rock & snow albedo
    mix_col = nodes.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    links.new(snow_mask.outputs["Result"], mix_col.inputs["Factor"])
    links.new(rock_lift.outputs["Vector"], mix_col.inputs["A"])
    links.new(snow_lift.outputs["Vector"], mix_col.inputs["B"])
    links.new(mix_col.outputs["Result"], bsdf.inputs["Base Color"])

    # Mix roughness
    sep_arm = nodes.new("ShaderNodeSeparateColor")
    links.new(rock_arm.outputs["Color"], sep_arm.inputs["Color"])
    mix_r = nodes.new("ShaderNodeMix")
    mix_r.data_type = "FLOAT"
    mix_r.inputs["B"].default_value = 0.42
    links.new(snow_mask.outputs["Result"], mix_r.inputs["Factor"])
    links.new(sep_arm.outputs["Green"], mix_r.inputs["A"])
    links.new(mix_r.outputs["Result"], bsdf.inputs["Roughness"])

    bsdf.inputs["Metallic"].default_value = 0.0
    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.85
    links.new(rock_nor.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # Build 3 distinct variants spaced apart along X during bake so rays never hit neighbors!
    variants = [
        (0, 9137, (1.18, 0.94, 0.72), (0.00, 0.00)),
        (1, 4813, (0.96, 1.24, 0.86), (0.50, 0.00)),
        (2, 2791, (1.28, 0.82, 0.62), (0.00, 0.50)),
    ]

    hp_objs = []
    lp_objs = []
    for idx, seed, sxyz, (u_off, v_off) in variants:
        x_shift = idx * 12.0
        hp = build_high_poly_rock(f"HP_Rock_{idx}", seed, sxyz)
        hp.location = (x_shift, 0.0, 0.0)
        hp.data.materials.append(hp_mat)
        hp_objs.append(hp)

        # Clone & decimate to ~440 tris for game-ready LP mesh
        lp = hp.copy()
        lp.data = hp.data.copy()
        lp.name = f"LP_Rock_{idx}"
        bpy.context.collection.objects.link(lp)

        bpy.ops.object.select_all(action="DESELECT")
        lp.select_set(True)
        bpy.context.view_layer.objects.active = lp

        dec = lp.modifiers.new("Decimate", "DECIMATE")
        dec.ratio = 440.0 / max(1, len(lp.data.polygons))
        bpy.ops.object.modifier_apply(modifier=dec.name)

        tri = lp.modifiers.new("Triangulate", "TRIANGULATE")
        tri.quad_method = "FIXED"
        tri.keep_custom_normals = True
        bpy.ops.object.modifier_apply(modifier=tri.name)

        # Smart UV project into its own non-overlapping quadrant [u_off..u_off+0.48, v_off..v_off+0.48]
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.04)
        bpy.ops.object.mode_set(mode="OBJECT")

        uv_layer = lp.data.uv_layers.active.data
        for luv in uv_layer:
            luv.uv.x = u_off + 0.01 + luv.uv.x * 0.48
            luv.uv.y = v_off + 0.01 + luv.uv.y * 0.48

        lp_objs.append(lp)

    # Target shared bake material on all 3 LP rocks
    lp_mat = bpy.data.materials.new("LP_RockBakeTarget")
    lp_mat.use_nodes = True
    tex_node = lp_mat.node_tree.nodes.new("ShaderNodeTexImage")
    lp_mat.node_tree.nodes.active = tex_node
    for lp in lp_objs:
        lp.data.materials.clear()
        lp.data.materials.append(lp_mat)

    RES = 1024
    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = True
    bake.cage_extrusion = 0.22
    bake.max_ray_distance = 0.45
    bake.margin = 6

    def bake_all_quadrants(bake_type, img_name, colorspace, spp, out_path=None):
        bpy.context.scene.cycles.samples = spp
        img = bpy.data.images.new(img_name, width=RES, height=RES, alpha=False, float_buffer=False)
        img.colorspace_settings.name = colorspace
        if bake_type == "NORMAL":
            # Initialize neutral OpenGL normal background (0.5, 0.5, 1.0)
            arr = np.zeros((RES, RES, 4), dtype=np.float32)
            arr[:, :, 0] = 0.5
            arr[:, :, 1] = 0.5
            arr[:, :, 2] = 1.0
            arr[:, :, 3] = 1.0
            img.pixels.foreach_set(arr.ravel())
        elif bake_type == "AO":
            arr = np.ones((RES, RES, 4), dtype=np.float32)
            img.pixels.foreach_set(arr.ravel())
        tex_node.image = img

        for i in range(3):
            bake.use_clear = (i == 0 and bake_type not in ("NORMAL", "AO"))
            bpy.ops.object.select_all(action="DESELECT")
            hp_objs[i].select_set(True)
            lp_objs[i].select_set(True)
            bpy.context.view_layer.objects.active = lp_objs[i]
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
        return img

    alb_path = os.path.join(ROCK_DIR, "rock_shared_albedo.png")
    nor_path = os.path.join(ROCK_DIR, "rock_shared_normal.png")
    orm_path = os.path.join(ROCK_DIR, "rock_shared_orm.png")

    bake_all_quadrants("DIFFUSE", "rock_albedo", "sRGB", 2, alb_path)
    bake_all_quadrants("NORMAL", "rock_normal", "Non-Color", 2, nor_path)
    img_ao = bake_all_quadrants("AO", "rock_ao", "Non-Color", 6)
    img_rough = bake_all_quadrants("ROUGHNESS", "rock_rough", "Non-Color", 1)

    ao_a = np.array(img_ao.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    r_a = np.array(img_rough.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[:, :, 0]
    orm = np.ones((RES, RES, 4), dtype=np.float32)
    orm[:, :, 0] = np.clip(ao_a, 0.15, 1.0)
    orm[:, :, 1] = np.clip(r_a, 0.30, 0.95)
    orm[:, :, 2] = 0.0
    img_orm = bpy.data.images.new("rock_orm", width=RES, height=RES, alpha=False, float_buffer=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm.ravel())
    img_orm.filepath_raw = orm_path
    img_orm.file_format = "PNG"
    img_orm.save()

    print(f"  Baked shared 1K rock atlas in {time.time() - t0:.1f}s")

    # Export each rock variant centered at origin, sharing the exact same AlpineRockShared material!
    shared_mat = make_textured_pbr_material(
        "AlpineRockShared", alb_path, nor_path, orm_path,
        normal_strength=1.0, metal_factor=0.0,
    )

    # Save each LP mesh geometry temporarily, then export clean single-rock scenes
    saved_data = []
    for idx, lp in enumerate(lp_objs):
        mesh = lp.data
        verts = [tuple(v.co) for v in mesh.vertices]
        polys = [tuple(p.vertices) for p in mesh.polygons]
        uvs = [tuple(lp.data.uv_layers.active.data[li].uv) for li in range(len(lp.data.loops))]
        saved_data.append((idx, verts, polys, uvs))

    for idx, verts, polys, uvs in saved_data:
        reset_scene()
        mat = make_textured_pbr_material(
            "AlpineRockShared", alb_path, nor_path, orm_path,
            normal_strength=1.0, metal_factor=0.0,
        )
        root = make_empty(f"AlpineRock{idx}Root", (0, 0, 0))
        mesh = bpy.data.meshes.new(f"GraniteBoulder{idx}")
        mesh.from_pydata(verts, [], polys)
        mesh.update()
        uv_layer = mesh.uv_layers.new(name="UVMap")
        for li, uv in enumerate(uvs):
            uv_layer.data[li].uv = uv
        for poly in mesh.polygons:
            poly.use_smooth = True
        obj = bpy.data.objects.new(f"GraniteBoulder{idx}", mesh)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(mat)
        obj.parent = root
        _, _, tris, _ = export_glb(f"alpine_rock_{idx}.glb")
        assert 250 <= tris <= 650, f"alpine_rock_{idx} tris out of range: {tris}"




# =============================================================================
# Starcrest v10 — 3 Classic Weapons + 3 Base Power Grid Assets (STARCREST-049/050)
# Joins sub-meshes per animated node + reuses shared CC0 KTX2 materials so all 6
# GLBs add < 0.20 MiB total and keep live scene draw calls well under <= 95.
# =============================================================================

def _make_v10_mat(name, base_color, metallic=0.6, roughness=0.35, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _v10_box_uv(obj, scale=1.0):
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active.data
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (co.x * scale, co.y * scale)
            elif ax >= ay:
                uv_layer[li].uv = (co.y * scale, co.z * scale)
            else:
                uv_layer[li].uv = (co.x * scale, co.z * scale)


def _v10_add_box(name, size, loc, mat, parent=None, rot=(0, 0, 0), bevel=0.008, uv_scale=2.0):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        bpy.ops.object.modifier_apply(modifier="Bevel")
    for poly in obj.data.polygons:
        poly.use_smooth = True
    _v10_box_uv(obj, uv_scale)
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
    return obj


def _v10_add_cyl(name, radius, depth, loc, mat, parent=None, rot=(0, 0, 0), verts=16, uv_scale=2.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    for poly in obj.data.polygons:
        poly.use_smooth = True
    _v10_box_uv(obj, uv_scale)
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
    return obj


def _v10_join(objs, new_name, parent=None, pivot=(0.0, 0.0, 0.0)):
    """Joins a list of mesh objects into a single multi-material mesh positioned at pivot."""
    if not objs:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = new_name
    # Shift vertices relative to pivot so rotation pivots cleanly at pivot
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    px, py, pz = pivot
    if px != 0.0 or py != 0.0 or pz != 0.0:
        for v in joined.data.vertices:
            v.co.x -= px
            v.co.y -= py
            v.co.z -= pz
        joined.data.update()
        joined.location = (px, py, pz)
    if parent:
        joined.parent = parent
    return joined


def build_weapon_laser():
    """Sleek long-barrel sniper railgun with twin cooling coils & optic scope (2 draw calls)."""
    reset_scene()
    root = make_empty("WeaponLaserRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.62, 0.68, 0.76), metallic=0.86, roughness=0.34)
    m_glow = _make_v10_mat("LaserCyan", (0.35, 0.96, 1.0), metallic=0.1, roughness=0.12, emission=(0.35, 0.96, 1.0), emission_strength=3.2)

    parts = [
        _v10_add_box("Stock", (0.06, 0.28, 0.11), (0, -0.20, -0.02), m_ti, bevel=0.008),
        _v10_add_box("Receiver", (0.085, 0.44, 0.11), (0, 0.08, 0.02), m_ti, bevel=0.01),
        _v10_add_box("PistolGrip", (0.048, 0.07, 0.14), (0, -0.02, -0.10), m_ti, rot=(0.24, 0, 0), bevel=0.006),
        _v10_add_box("ForeGrip", (0.068, 0.24, 0.07), (0, 0.30, -0.02), m_ti, bevel=0.006),
        _v10_add_box("UpperRail", (0.042, 0.56, 0.032), (0, 0.58, 0.055), m_ti, bevel=0.004),
        _v10_add_box("LowerRail", (0.042, 0.54, 0.030), (0, 0.56, -0.005), m_ti, bevel=0.004),
        _v10_add_cyl("InnerBarrel", 0.016, 0.62, (0, 0.58, 0.025), m_ti, rot=(math.pi / 2, 0, 0), verts=14),
        _v10_add_box("LaserCore", (0.024, 0.48, 0.018), (0, 0.54, 0.025), m_glow, bevel=0.002),
        _v10_add_box("ScopeMount", (0.036, 0.18, 0.04), (0, 0.08, 0.09), m_ti, bevel=0.003),
        _v10_add_cyl("ScopeTube", 0.028, 0.28, (0, 0.09, 0.135), m_ti, rot=(math.pi / 2, 0, 0), verts=16),
        _v10_add_cyl("ScopeLensF", 0.024, 0.015, (0, 0.23, 0.135), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
        _v10_add_cyl("ScopeLensR", 0.020, 0.015, (0, -0.05, 0.135), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
    ]
    for i in range(5):
        y = 0.34 + i * 0.095
        parts.append(_v10_add_box(f"CoolCoil_{i}", (0.072, 0.024, 0.072), (0, y, 0.025), m_ti, bevel=0.003))
    _v10_join(parts, "WeaponLaserMesh", root)
    export_glb("weapon_laser.glb")


def build_weapon_mortar():
    """Heavy wide-bore green/titanium siege mortar launcher with drum cradle (2 draw calls)."""
    reset_scene()
    root = make_empty("WeaponMortarRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.58, 0.64, 0.62), metallic=0.84, roughness=0.38)
    m_glow = _make_v10_mat("MortarEmerald", (0.22, 1.0, 0.45), metallic=0.1, roughness=0.15, emission=(0.22, 1.0, 0.45), emission_strength=3.0)

    parts = [
        _v10_add_box("MortarStock", (0.11, 0.28, 0.15), (0, -0.20, 0.0), m_ti, bevel=0.012),
        _v10_add_box("MortarChassis", (0.14, 0.46, 0.16), (0, 0.12, 0.02), m_ti, bevel=0.014),
        _v10_add_box("MortarGrip", (0.052, 0.075, 0.14), (0, -0.02, -0.11), m_ti, rot=(0.22, 0, 0), bevel=0.006),
        _v10_add_box("MortarForegrip", (0.09, 0.20, 0.08), (0, 0.34, -0.06), m_ti, bevel=0.008),
        _v10_add_cyl("FusionDrum", 0.085, 0.16, (0, 0.14, -0.06), m_ti, rot=(0, math.pi / 2, 0), verts=16),
        _v10_add_cyl("LaunchTube", 0.072, 0.62, (0, 0.40, 0.06), m_ti, rot=(math.pi / 2, 0, 0), verts=18),
        _v10_add_cyl("MuzzleCollar", 0.088, 0.09, (0, 0.68, 0.06), m_ti, rot=(math.pi / 2, 0, 0), verts=18),
        _v10_add_box("SightArch", (0.08, 0.18, 0.05), (0, 0.16, 0.145), m_ti, bevel=0.006),
    ]
    for y in (0.26, 0.44, 0.60):
        parts.append(_v10_add_cyl(f"FusionRing_{y:.2f}", 0.078, 0.026, (0, y, 0.06), m_glow, rot=(math.pi / 2, 0, 0), verts=16))
    _v10_join(parts, "WeaponMortarMesh", root)
    export_glb("weapon_mortar.glb")


def build_weapon_plasma():
    """Compact twin-capacitor plasma rifle with glowing amber coils (2 draw calls)."""
    reset_scene()
    root = make_empty("WeaponPlasmaRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.66, 0.68, 0.74), metallic=0.84, roughness=0.34)
    m_glow = _make_v10_mat("PlasmaAmber", (1.0, 0.68, 0.16), metallic=0.1, roughness=0.15, emission=(1.0, 0.68, 0.16), emission_strength=3.2)

    parts = [
        _v10_add_box("PlasmaStock", (0.07, 0.24, 0.12), (0, -0.18, -0.01), m_ti, bevel=0.01),
        _v10_add_box("PlasmaBody", (0.10, 0.42, 0.14), (0, 0.10, 0.02), m_ti, bevel=0.012),
        _v10_add_box("PlasmaGrip", (0.048, 0.07, 0.13), (0, -0.02, -0.10), m_ti, rot=(0.24, 0, 0), bevel=0.006),
        _v10_add_box("PlasmaFore", (0.08, 0.20, 0.07), (0, 0.30, -0.04), m_ti, bevel=0.006),
        _v10_add_box("EmitterShroud", (0.095, 0.22, 0.11), (0, 0.44, 0.02), m_ti, bevel=0.008),
        _v10_add_box("EmitterCore", (0.056, 0.10, 0.064), (0, 0.54, 0.02), m_glow, bevel=0.004),
    ]
    for side in (-1, 1):
        parts.append(_v10_add_cyl(f"CapCoil_{side}", 0.036, 0.34, (side * 0.068, 0.26, 0.03), m_ti, rot=(math.pi / 2, 0, 0), verts=14))
        parts.append(_v10_add_cyl(f"CapGlow_{side}", 0.028, 0.24, (side * 0.072, 0.26, 0.03), m_glow, rot=(math.pi / 2, 0, 0), verts=12))
    _v10_join(parts, "WeaponPlasmaMesh", root)
    export_glb("weapon_plasma.glb")


def build_inventory_terminal():
    """AAA concave sci-fi Armory Resupply Bay — flared armor wings, holo gantry arch, cryo cells & standing pad (2 draw calls)."""
    reset_scene()
    root = make_empty("InventoryTerminalRoot", (0, 0, 0))
    m_base = _make_v10_mat("BaseTrimSheet", (0.66, 0.70, 0.76), metallic=0.68, roughness=0.40)
    m_glow = _make_v10_mat("TerminalStatusGlow", (0.16, 1.0, 0.58), metallic=0.1, roughness=0.12, emission=(0.16, 1.0, 0.58), emission_strength=3.0)

    body_parts = [
        # Stepped octagonal armored platform deck
        _v10_add_cyl("FloorPadOuter", 2.48, 0.24, (0, 0, 0.12), m_base, verts=8, uv_scale=0.32),
        _v10_add_cyl("FloorPadInner", 1.88, 0.14, (0, 0, 0.28), m_base, verts=8, uv_scale=0.40),
        # Armored concave back bulkhead + angled diagnostic console desk
        _v10_add_box("BackSpineCore", (2.25, 0.68, 3.72), (0, 1.42, 1.98), m_base, bevel=0.09, uv_scale=0.28),
        _v10_add_box("BackArmorRibL", (0.44, 0.92, 3.60), (-1.12, 1.32, 1.94), m_base, bevel=0.06, uv_scale=0.32),
        _v10_add_box("BackArmorRibR", (0.44, 0.92, 3.60), ( 1.12, 1.32, 1.94), m_base, bevel=0.06, uv_scale=0.32),
        _v10_add_box("DiagConsole", (1.65, 0.58, 0.42), (0, 1.00, 1.32), m_base, rot=(0.45, 0, 0), bevel=0.05, uv_scale=0.40),
        # Sculpted overhanging holographic gantry arch + dorsal comms fin
        _v10_add_box("TopArchMain", (3.55, 1.72, 0.48), (0, 0.80, 3.82), m_base, bevel=0.08, uv_scale=0.28),
        _v10_add_box("TopArchCrest", (2.20, 1.10, 0.34), (0, 0.95, 4.18), m_base, bevel=0.06, uv_scale=0.35),
    ]
    glow_parts = [
        _v10_add_cyl("PadHaloRing", 1.96, 0.08, (0, 0, 0.31), m_glow, verts=20, uv_scale=0.5),
        _v10_add_box("HoloProjector", (1.75, 0.38, 0.14), (0, 0.48, 3.54), m_glow, bevel=0.02, uv_scale=0.5),
        _v10_add_box("ConsoleScreen", (1.28, 0.08, 0.28), (0, 0.78, 1.48), m_glow, rot=(0.45, 0, 0), bevel=0.015, uv_scale=0.5),
    ]
    for side in (-1, 1):
        # Flared angled side armor wing-pylons + cryo canisters + corner buttress feet
        body_parts.append(_v10_add_box(f"SidePylon_{side}", (0.64, 1.56, 3.45), (side * 1.54, 0.74, 1.88), m_base, rot=(0, 0, -side * 0.28), bevel=0.07, uv_scale=0.32))
        body_parts.append(_v10_add_box(f"PylonFoot_{side}", (0.86, 1.12, 0.55), (side * 1.66, 0.66, 0.38), m_base, rot=(0, 0, -side * 0.28), bevel=0.06, uv_scale=0.35))
        body_parts.append(_v10_add_cyl(f"CryoCell_{side}", 0.22, 2.25, (side * 1.88, 1.05, 1.75), m_base, verts=12, uv_scale=0.45))
        glow_parts.append(_v10_add_box(f"StatusStrip_{side}", (0.14, 0.14, 2.85), (side * 1.18, 0.18, 1.82), m_glow, bevel=0.02, uv_scale=0.5))

    _v10_join(body_parts, "TerminalChassis", root)
    _v10_join(glow_parts, "TerminalStatusGlowMesh", root)
    export_glb("inventory_terminal.glb")


def build_base_generator():
    """AAA Multi-Stage Plasma Fusion Reactor — octagonal pedestal, 4 arched containment buttresses, coolant pipes & tilted gimbal rings."""
    reset_scene()
    root = make_empty("BaseGeneratorRoot", (0, 0, 0))
    m_base = _make_v10_mat("BaseTrimSheet", (0.62, 0.66, 0.72), metallic=0.72, roughness=0.40)
    m_ti = _make_v10_mat("BrushedTitanium", (0.76, 0.80, 0.86), metallic=0.88, roughness=0.28)
    m_core = _make_v10_mat("GeneratorCoreGlow", (0.22, 0.94, 1.0), metallic=0.1, roughness=0.10, emission=(0.22, 0.94, 1.0), emission_strength=3.4)

    chassis_parts = [
        _v10_add_cyl("GenPedestalBase", 2.55, 0.56, (0, 0, 0.28), m_base, verts=8, uv_scale=0.28),
        _v10_add_cyl("GenPedestalTier", 2.15, 0.36, (0, 0, 0.72), m_base, verts=8, uv_scale=0.32),
        _v10_add_cyl("GenCapLower", 2.15, 0.42, (0, 0, 4.22), m_base, verts=8, uv_scale=0.30),
        _v10_add_cyl("GenCapUpper", 1.65, 0.44, (0, 0, 4.62), m_base, verts=8, uv_scale=0.34),
        _v10_add_cyl("GenCrownSpire", 0.52, 1.15, (0, 0, 5.25), m_ti, verts=12, uv_scale=0.45),
    ]
    core_parts = [
        _v10_add_cyl("GeneratorCoreCyl", 0.86, 3.38, (0, 0, 2.48), m_core, verts=18, uv_scale=0.5),
    ]
    for i in range(4):
        ang = i * (math.pi / 2) + math.pi / 4
        ca, sa = math.cos(ang), math.sin(ang)
        # Sculpted arched heavy containment ribs + cooling manifold pipes + glowing vertical conduits
        chassis_parts.append(_v10_add_box(f"ButtressLower_{i}", (0.58, 0.92, 1.65), (ca * 1.98, sa * 1.98, 1.38), m_base, rot=(0, 0, ang), bevel=0.06, uv_scale=0.32))
        chassis_parts.append(_v10_add_box(f"ButtressUpper_{i}", (0.48, 0.76, 1.85), (ca * 1.82, sa * 1.82, 3.15), m_base, rot=(0, 0, ang), bevel=0.05, uv_scale=0.34))
        chassis_parts.append(_v10_add_cyl(f"CoolPipe_{i}", 0.15, 3.25, (ca * 2.26, sa * 2.26, 2.45), m_ti, verts=10, uv_scale=0.5))
        core_parts.append(_v10_add_box(f"CoolantConduit_{i}", (0.14, 0.14, 2.85), (ca * 1.50, sa * 1.50, 2.48), m_core, rot=(0, 0, ang), bevel=0.02, uv_scale=0.5))
    _v10_join(chassis_parts, "GeneratorChassis", root)
    _v10_join(core_parts, "GeneratorCore", root)

    # 3 dramatic angled magnetic containment gimbal rings spinning around the plasma core!
    ring_parts = []
    for idx, (dz, rx, ry) in enumerate(((-0.88, 0.24, 0.0), (0.0, -0.18, 0.22), (0.88, 0.20, -0.18))):
        ring_parts.append(_v10_add_cyl(f"MagRing_{idx}", 1.48, 0.20, (0, 0, 2.48 + dz), m_ti, rot=(rx, ry, 0), verts=18, uv_scale=0.4))
        for k in range(4):
            a2 = k * math.pi * 0.5
            ring_parts.append(_v10_add_box(f"FieldNode_{idx}_{k}", (0.28, 0.28, 0.30), (math.cos(a2) * 1.48, math.sin(a2) * 1.48, 2.48 + dz), m_base, rot=(rx, ry, a2), bevel=0.03, uv_scale=0.5))
    _v10_join(ring_parts, "ContainmentRings", root, pivot=(0.0, 0.0, 2.48))
    export_glb("base_generator.glb")


def build_base_turret():
    """AAA Faceted Armored Sci-Fi Defense Turret (TurretBase -> TurretYaw -> TurretBarrel, exact pivots!)."""
    reset_scene()
    root = make_empty("BaseTurretRoot", (0, 0, 0))
    m_base = _make_v10_mat("BaseTrimSheet", (0.60, 0.64, 0.70), metallic=0.74, roughness=0.38)
    m_gun = _make_v10_mat("GunmetalBarrels", (0.22, 0.25, 0.30), metallic=0.88, roughness=0.32)
    m_glow = _make_v10_mat("TurretSensorGlow", (1.0, 0.36, 0.20), metallic=0.1, roughness=0.10, emission=(1.0, 0.36, 0.20), emission_strength=3.4)

    base_parts = [
        _v10_add_cyl("MountPlinth", 1.48, 0.38, (0, 0, 0.19), m_base, verts=8, uv_scale=0.35),
        _v10_add_cyl("SwivelRing", 1.12, 0.32, (0, 0, 0.52), m_gun, verts=12, uv_scale=0.45),
        _v10_add_cyl("SwivelCollar", 0.88, 0.38, (0, 0, 0.80), m_base, verts=12, uv_scale=0.50),
    ]
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        base_parts.append(_v10_add_box(f"BaseAnchor_{k}", (0.42, 0.58, 0.44), (math.cos(ang) * 1.24, math.sin(ang) * 1.24, 0.24), m_base, rot=(0, 0, ang), bevel=0.04, uv_scale=0.45))
    turret_base = _v10_join(base_parts, "TurretBase", root, pivot=(0.0, 0.0, 0.0))

    yaw_parts = [
        # Sloped faceted armored turret cupola + counterweight rear battery + rooftop radar fin
        _v10_add_box("TurretCore", (1.42, 1.68, 0.86), (0, -0.08, 1.32), m_base, bevel=0.10, uv_scale=0.42),
        _v10_add_box("TurretRoofArmor", (1.16, 1.35, 0.24), (0, -0.14, 1.78), m_base, rot=(0.08, 0, 0), bevel=0.06, uv_scale=0.45),
        _v10_add_box("TurretRearPack", (1.06, 0.58, 0.68), (0, -1.04, 1.30), m_gun, bevel=0.05, uv_scale=0.50),
        _v10_add_box("TurretSensorFin", (0.14, 0.68, 0.38), (0, -0.42, 2.02), m_base, rot=(-0.22, 0, 0), bevel=0.03, uv_scale=0.55),
        # Twin angled outboard ammo-feed cheek pods
        _v10_add_box("TurretCheekL", (0.34, 1.28, 0.66), (-0.82, -0.05, 1.34), m_base, rot=(0, 0.14, 0), bevel=0.05, uv_scale=0.48),
        _v10_add_box("TurretCheekR", (0.34, 1.28, 0.66), ( 0.82, -0.05, 1.34), m_base, rot=(0, -0.14, 0), bevel=0.05, uv_scale=0.48),
        # Recessed armored brow & glowing cyclops targeting optic
        _v10_add_box("SensorBrow", (0.64, 0.28, 0.16), (0, 0.72, 1.70), m_gun, rot=(0.18, 0, 0), bevel=0.03, uv_scale=0.55),
        _v10_add_box("SensorEye", (0.50, 0.16, 0.22), (0, 0.76, 1.54), m_glow, bevel=0.02, uv_scale=0.6),
    ]
    turret_yaw = _v10_join(yaw_parts, "TurretYaw", turret_base, pivot=(0.0, 0.0, 1.05))

    barrel_parts = [
        _v10_add_box("BarrelCradle", (0.94, 0.86, 0.48), (0, 0.72, 1.29), m_gun, bevel=0.05, uv_scale=0.5),
        _v10_add_box("BarrelRecoilBlock", (0.76, 0.42, 0.32), (0, 1.22, 1.29), m_base, bevel=0.04, uv_scale=0.5),
    ]
    for side in (-1, 1):
        barrel_parts.append(_v10_add_cyl(f"BarrelJacket_{side}", 0.145, 0.95, (side * 0.28, 1.48, 1.29), m_base, rot=(math.pi / 2, 0, 0), verts=14, uv_scale=0.6))
        barrel_parts.append(_v10_add_cyl(f"BarrelTube_{side}", 0.105, 2.15, (side * 0.28, 1.74, 1.29), m_gun, rot=(math.pi / 2, 0, 0), verts=14, uv_scale=0.6))
        barrel_parts.append(_v10_add_cyl(f"BarrelBrake_{side}", 0.155, 0.28, (side * 0.28, 2.74, 1.29), m_gun, rot=(math.pi / 2, 0, 0), verts=14, uv_scale=0.6))
    turret_barrel = _v10_join(barrel_parts, "TurretBarrel", turret_yaw, pivot=(0.0, 0.35, 1.29))
    turret_barrel.location = (0.0, 0.35, 0.24)
    export_glb("base_turret.glb")


def build_weapon_elf():
    """Iconic Tribes ELF Projector — ergonomic receiver, ventral induction battery, curved twin-prong Tesla fork & violet rings."""
    reset_scene()
    root = make_empty("WeaponElfRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.60, 0.64, 0.72), metallic=0.86, roughness=0.32)
    m_carb = _make_v10_mat("CarbonUndersuit", (0.20, 0.22, 0.26), metallic=0.14, roughness=0.78)
    m_glow = _make_v10_mat("ElfViolet", (0.61, 0.40, 1.0), metallic=0.12, roughness=0.12, emission=(0.61, 0.40, 1.0), emission_strength=3.2)

    parts = [
        _v10_add_box("ElfStock", (0.068, 0.22, 0.115), (0, -0.18, -0.015), m_carb, bevel=0.009),
        _v10_add_box("ElfReceiver", (0.095, 0.38, 0.125), (0, 0.08, 0.02), m_ti, bevel=0.012),
        _v10_add_box("ElfTopSpine", (0.058, 0.34, 0.036), (0, 0.10, 0.092), m_ti, bevel=0.006),
        _v10_add_box("ElfGrip", (0.046, 0.068, 0.135), (0, -0.02, -0.10), m_carb, rot=(0.24, 0, 0), bevel=0.006),
        _v10_add_cyl("InductionBattery", 0.044, 0.24, (0, 0.16, -0.068), m_carb, rot=(math.pi / 2, 0, 0), verts=14),
        _v10_add_box("BatteryCradle", (0.072, 0.20, 0.048), (0, 0.16, -0.042), m_ti, bevel=0.005),
        _v10_add_cyl("EmitterHub", 0.056, 0.10, (0, 0.31, 0.025), m_ti, rot=(math.pi / 2, 0, 0), verts=16),
        _v10_add_cyl("ArcCore", 0.028, 0.18, (0, 0.40, 0.025), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
    ]
    # Curved twin-prong Tesla tuning fork emitting forward toward MuzzlePoint
    for side in (-1, 1):
        parts.append(_v10_add_box(f"ForkBase_{side}", (0.030, 0.14, 0.044), (side * 0.064, 0.38, 0.025), m_ti, rot=(0, 0, -side * 0.26), bevel=0.005))
        parts.append(_v10_add_box(f"ForkMid_{side}", (0.026, 0.18, 0.036), (side * 0.082, 0.51, 0.025), m_ti, rot=(0, 0, side * 0.08), bevel=0.004))
        parts.append(_v10_add_box(f"ForkTip_{side}", (0.022, 0.08, 0.028), (side * 0.064, 0.61, 0.025), m_ti, rot=(0, 0, side * 0.38), bevel=0.003))
        parts.append(_v10_add_cyl(f"ForkNode_{side}", 0.017, 0.055, (side * 0.048, 0.625, 0.025), m_glow, rot=(0, math.pi / 2, 0), verts=12))
    # Glowing violet transformer rings along the spine
    for idx, y in enumerate((0.02, 0.12, 0.22, 0.34)):
        parts.append(_v10_add_cyl(f"TeslaRing_{idx}", 0.060 if idx < 3 else 0.046, 0.018, (0, y, 0.025), m_glow, rot=(math.pi / 2, 0, 0), verts=16))

    _v10_join(parts, "WeaponElfMesh", root)
    make_empty("MuzzlePoint", (0.0, 0.63, 0.025), root)
    export_glb("weapon_elf.glb")


def build_weapon_blaster():
    """Sleek Ricochet Blaster carbine — angled prism housing, twin recessed mirror rails, ribbed shroud & ruby crystal."""
    reset_scene()
    root = make_empty("WeaponBlasterRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.64, 0.66, 0.72), metallic=0.86, roughness=0.30)
    m_carb = _make_v10_mat("CarbonUndersuit", (0.19, 0.21, 0.24), metallic=0.14, roughness=0.78)
    m_glow = _make_v10_mat("BlasterRuby", (1.0, 0.17, 0.40), metallic=0.12, roughness=0.10, emission=(1.0, 0.17, 0.40), emission_strength=3.2)

    parts = [
        _v10_add_box("BlasterStock", (0.060, 0.22, 0.105), (0, -0.17, -0.015), m_carb, bevel=0.008),
        _v10_add_box("BlasterBody", (0.088, 0.36, 0.120), (0, 0.06, 0.02), m_ti, bevel=0.011),
        _v10_add_box("BlasterGrip", (0.044, 0.065, 0.13), (0, -0.02, -0.10), m_carb, rot=(0.24, 0, 0), bevel=0.006),
        _v10_add_box("BlasterForegrip", (0.064, 0.18, 0.056), (0, 0.25, -0.045), m_carb, bevel=0.006),
        # Angled prism housing & upper/lower recessed mirror rails
        _v10_add_box("PrismHousing", (0.098, 0.16, 0.128), (0, 0.24, 0.028), m_ti, rot=(0.08, 0, 0), bevel=0.010),
        _v10_add_box("MirrorRailTop", (0.046, 0.34, 0.026), (0, 0.41, 0.066), m_ti, bevel=0.004),
        _v10_add_box("MirrorRailBot", (0.046, 0.32, 0.026), (0, 0.40, -0.012), m_ti, bevel=0.004),
        # Glowing ruby refraction crystal & emitter channel
        _v10_add_box("RubyCrystal", (0.042, 0.11, 0.052), (0, 0.25, 0.032), m_glow, rot=(0, math.pi / 4, 0), bevel=0.003),
        _v10_add_cyl("RubyEmitterCore", 0.018, 0.28, (0, 0.44, 0.028), m_glow, rot=(math.pi / 2, 0, 0), verts=12),
        _v10_add_box("MuzzleFocusGate", (0.072, 0.045, 0.092), (0, 0.56, 0.028), m_ti, bevel=0.005),
    ]
    # Ribbed heat-sink barrel shroud
    for i in range(5):
        y = 0.32 + i * 0.052
        parts.append(_v10_add_box(f"HeatRib_{i}", (0.082, 0.018, 0.086), (0, y, 0.028), m_ti, bevel=0.003))
    for side in (-1, 1):
        parts.append(_v10_add_box(f"RubySideStrip_{side}", (0.010, 0.22, 0.014), (side * 0.046, 0.41, 0.028), m_glow, bevel=0.002))

    _v10_join(parts, "WeaponBlasterMesh", root)
    make_empty("MuzzlePoint", (0.0, 0.585, 0.028), root)
    export_glb("weapon_blaster.glb")


def build_weapon_targeter():
    """Compact tactical Targeting Laser designator — stubby rangefinder chassis, dual binocular optics, mini telemetry dish & emerald aperture."""
    reset_scene()
    root = make_empty("WeaponTargeterRoot", (0, 0, 0))
    m_ti = _make_v10_mat("BrushedTitanium", (0.58, 0.64, 0.64), metallic=0.84, roughness=0.34)
    m_carb = _make_v10_mat("CarbonUndersuit", (0.18, 0.21, 0.22), metallic=0.14, roughness=0.78)
    m_glow = _make_v10_mat("TargeterEmerald", (0.28, 1.0, 0.55), metallic=0.12, roughness=0.10, emission=(0.28, 1.0, 0.55), emission_strength=3.0)

    parts = [
        _v10_add_box("TgtChassis", (0.115, 0.30, 0.115), (0, 0.06, 0.02), m_ti, bevel=0.012),
        _v10_add_box("TgtButtPad", (0.075, 0.14, 0.095), (0, -0.14, -0.005), m_carb, bevel=0.008),
        _v10_add_box("TgtGrip", (0.046, 0.065, 0.13), (0, -0.02, -0.095), m_carb, rot=(0.24, 0, 0), bevel=0.006),
        _v10_add_box("TgtForeGrip", (0.074, 0.15, 0.052), (0, 0.22, -0.042), m_carb, bevel=0.006),
        # Dual binocular optic pods + emerald lenses
        _v10_add_cyl("OpticPodL", 0.036, 0.24, (-0.044, 0.24, 0.042), m_ti, rot=(math.pi / 2, 0, 0), verts=16),
        _v10_add_cyl("OpticPodR", 0.036, 0.24, (0.044, 0.24, 0.042), m_ti, rot=(math.pi / 2, 0, 0), verts=16),
        _v10_add_cyl("OpticLensL", 0.026, 0.018, (-0.044, 0.36, 0.042), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
        _v10_add_cyl("OpticLensR", 0.026, 0.018, (0.044, 0.36, 0.042), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
        # Central designator barrel & emerald aperture
        _v10_add_cyl("LaserBarrel", 0.024, 0.28, (0, 0.29, 0.005), m_ti, rot=(math.pi / 2, 0, 0), verts=14),
        _v10_add_cyl("ApertureLens", 0.020, 0.020, (0, 0.43, 0.005), m_glow, rot=(math.pi / 2, 0, 0), verts=14),
        # Top mini-telemetry dish & rangefinder mast
        _v10_add_box("DishBracket", (0.034, 0.06, 0.05), (0, 0.08, 0.095), m_ti, bevel=0.004),
        _v10_add_cyl("TelemetryDish", 0.046, 0.018, (0, 0.10, 0.135), m_ti, rot=(0.85, 0, 0), verts=14),
        _v10_add_cyl("DishFeed", 0.008, 0.045, (0, 0.125, 0.145), m_glow, rot=(0.85, 0, 0), verts=10),
        _v10_add_box("StatusStrip", (0.062, 0.016, 0.016), (0, -0.095, 0.065), m_glow, bevel=0.002),
    ]
    _v10_join(parts, "WeaponTargeterMesh", root)
    make_empty("MuzzlePoint", (0.0, 0.445, 0.005), root)
    export_glb("weapon_targeter.glb")


def build_viewmodel_arms():
    """Sculpted 1P armored trigger & foregrip gauntlets/forearms (3 shared materials = 3 primitives, team-liveried)."""
    reset_scene()
    root = make_empty("ViewmodelArmsRoot", (0, 0, 0))
    m_primary = _make_v10_mat("ArmorPrimary", (0.72, 0.76, 0.82), metallic=0.38, roughness=0.38)
    m_faction = _make_v10_mat("ArmorFaction", (0.78, 0.22, 0.26), metallic=0.34, roughness=0.36)
    m_carb = _make_v10_mat("CarbonUndersuit", (0.18, 0.20, 0.24), metallic=0.14, roughness=0.78)

    parts = [
        # --- RIGHT TRIGGER GAUNTLET & FOREARM ---
        # Carbon glove palm & curled fingers around pistol grip
        _v10_add_box("R_Palm", (0.066, 0.085, 0.056), (0.008, -0.032, -0.086), m_carb, rot=(0.20, 0, -0.06), bevel=0.008),
        _v10_add_box("R_Fingers", (0.058, 0.044, 0.068), (-0.016, 0.005, -0.096), m_carb, rot=(0.24, 0.12, 0), bevel=0.007),
        _v10_add_box("R_Thumb", (0.024, 0.054, 0.026), (-0.026, -0.018, -0.056), m_carb, rot=(-0.15, 0.30, 0), bevel=0.005),
        # Armored backhand & knuckle guard (faction war-paint + primary shell)
        _v10_add_box("R_BackPlate", (0.072, 0.076, 0.026), (0.022, -0.042, -0.062), m_faction, rot=(0.22, -0.10, -0.18), bevel=0.006),
        _v10_add_box("R_KnuckleGuard", (0.066, 0.026, 0.024), (0.014, -0.002, -0.066), m_primary, rot=(0.20, 0, -0.14), bevel=0.005),
        # Wrist joint & articulated armored forearm bracer angling cleanly to lower-right
        _v10_add_cyl("R_WristJoint", 0.038, 0.075, (0.034, -0.112, -0.116), m_carb, rot=(1.22, 0.0, -0.24), verts=12),
        _v10_add_box("R_BracerCore", (0.096, 0.220, 0.086), (0.074, -0.245, -0.168), m_primary, rot=(0.34, 0.0, -0.24), bevel=0.012),
        _v10_add_box("R_BracerVane", (0.032, 0.185, 0.056), (0.118, -0.238, -0.156), m_faction, rot=(0.34, 0.0, -0.24), bevel=0.007),
        _v10_add_box("R_BracerCuff", (0.106, 0.044, 0.096), (0.046, -0.148, -0.132), m_faction, rot=(0.34, 0.0, -0.24), bevel=0.006),

        # --- LEFT SUPPORT FOREGRIP GAUNTLET & FOREARM ---
        # Carbon glove cupping under foregrip
        _v10_add_box("L_Palm", (0.072, 0.088, 0.046), (-0.026, 0.215, -0.076), m_carb, rot=(-0.10, 0.36, 0.32), bevel=0.008),
        _v10_add_box("L_Fingers", (0.068, 0.058, 0.036), (0.012, 0.242, -0.064), m_carb, rot=(0.05, 0.22, 0.48), bevel=0.007),
        _v10_add_box("L_Thumb", (0.024, 0.060, 0.026), (-0.048, 0.235, -0.048), m_carb, rot=(0.12, -0.25, 0.20), bevel=0.005),
        # Outer armored gauntlet shield plate
        _v10_add_box("L_BackPlate", (0.028, 0.082, 0.064), (-0.064, 0.198, -0.076), m_faction, rot=(-0.12, 0.42, 0.26), bevel=0.006),
        # Left wrist joint & angled forearm sweeping toward lower-left
        _v10_add_cyl("L_WristJoint", 0.038, 0.082, (-0.082, 0.125, -0.112), m_carb, rot=(1.18, 0.0, 0.62), verts=12),
        _v10_add_box("L_BracerCore", (0.094, 0.245, 0.086), (-0.172, -0.015, -0.174), m_primary, rot=(0.36, 0.0, 0.62), bevel=0.012),
        _v10_add_box("L_BracerVane", (0.034, 0.195, 0.054), (-0.218, -0.002, -0.162), m_faction, rot=(0.36, 0.0, 0.62), bevel=0.007),
        _v10_add_box("L_BracerCuff", (0.104, 0.044, 0.094), (-0.108, 0.088, -0.128), m_faction, rot=(0.36, 0.0, 0.62), bevel=0.006),
    ]
    _v10_join(parts, "ViewmodelArmsMesh", root)
    export_glb("viewmodel_arms.glb")


def main():
    print("=" * 96)
    print("Starcrest v3 (STARCREST-011) — Environment & Base PBR Asset Pipeline | Blender", bpy.app.version_string)
    print("=" * 96)
    only = None
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only = sys.argv[idx + 1].lower()
    if only == "buildings":
        build_base_platform()
        build_base_ramp()
        build_base_tower()
        build_base_bunker()
        build_midfield_outpost()
    if only in (None, "bases"):
        build_base_platform()
        build_base_ramp()
        build_base_tower()
        build_base_bunker()
        build_midfield_outpost()
        build_repair_pad()
        build_flag_pole()
    if only in (None, "scenery", "pines"):
        build_alpine_pine_variant("alpine_pine.glb", is_lod1=False)
        build_alpine_pine_variant("alpine_pine_lod1.glb", is_lod1=True)
    if only in (None, "scenery", "rocks"):
        build_alpine_rocks()
    if only in (None, "v10", "weapons"):
        build_weapon_laser()
        build_weapon_mortar()
        build_weapon_plasma()
    if only in (None, "v15", "weapons"):
        build_weapon_elf()
        build_weapon_blaster()
        build_weapon_targeter()
        build_viewmodel_arms()
    if only in (None, "v10", "base_systems"):
        build_inventory_terminal()
        build_base_generator()
        build_base_turret()
    print("=== STARCREST-011 Blender exports complete! ===")


if __name__ == "__main__":
    main()
