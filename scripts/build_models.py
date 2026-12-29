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
    return {
        "BaseTrimSheet": trim_mat,
        "TeamArmor": make_solid_material(
            "TeamArmor", (0.76, 0.78, 0.80, 1.0), metallic=0.52, roughness=0.30, coat_weight=0.55, coat_roughness=0.14
        ),
        "TeamAccent": make_solid_material(
            "TeamAccent", (0.88, 0.88, 0.90, 1.0), metallic=0.45, roughness=0.26, coat_weight=0.45,
            emission_color=(0.90, 0.90, 0.92, 1.0), emission_strength=0.25
        ),
        "TeamBeacon": make_solid_material(
            "TeamBeacon", (0.95, 0.32, 0.38, 1.0), metallic=0.2, roughness=0.18,
            emission_color=(1.0, 0.34, 0.40, 1.0), emission_strength=2.6
        ),
        "WindowGlass": make_solid_material(
            "WindowGlass", (0.05, 0.11, 0.17, 1.0), metallic=0.92, roughness=0.06, coat_weight=1.0, coat_roughness=0.03
        ),
        "RepairEmerald": make_solid_material(
            "RepairEmerald", (0.14, 0.94, 0.56, 1.0), metallic=0.15, roughness=0.14,
            emission_color=(0.18, 0.98, 0.62, 1.0), emission_strength=2.8
        ),
        "CommandGlow": make_solid_material(
            "CommandGlow", (0.28, 0.88, 1.0, 1.0), metallic=0.10, roughness=0.12,
            emission_color=(0.32, 0.95, 1.0, 1.0), emission_strength=2.4
        ),
        "InteriorLight": make_solid_material(
            "InteriorLight", (0.94, 0.97, 1.0, 1.0), metallic=0.05, roughness=0.12,
            emission_color=(0.90, 0.96, 1.0, 1.0), emission_strength=2.8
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


def build_base_platform():
    """Fortified AAA sci-fi alpine flag bastion (exact 12.00 x 4.40 x 12.00m collider hull)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BasePlatformRoot", (0, 0, 0))
    W, H, D = 12.0, 4.4, 12.0

    # Band 0: Reinforced concrete lower bunker plinth + recessed blast-door alcoves
    bm_conc = bmesh.new()
    bm_taper_box(bm_conc, W - 0.30, D - 0.30, W - 0.52, D - 0.52, H - 0.32, center=(0, 0, (H - 0.32) * 0.5))
    # Foundation anchor plinth skirt
    bm_taper_box(bm_conc, W - 0.04, D - 0.04, W - 0.22, D - 0.22, 0.55, center=(0, 0, 0.275))
    bmesh.ops.bevel(bm_conc, geom=list(bm_conc.edges), offset=0.06, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_conc, faces=bm_conc.faces)
    apply_trim_band_uvs(bm_conc, BAND_CONCRETE, u_tile_m=3.6)

    # Band 1: Walkable anti-slip aerospace landing deck flush at z = 4.40 + perimeter grate lip
    bm_deck = bmesh.new()
    bm_box(bm_deck, W - 0.06, D - 0.06, 0.26, center=(0, 0, H - 0.13))
    bm_box(bm_deck, 9.2, 9.2, 0.05, center=(0, 0, H - 0.025))
    for sgn in (-1.0, 1.0):
        # Perimeter recessed deck drainage channels
        bm_box(bm_deck, 9.4, 0.28, 0.06, center=(0, sgn * 4.95, H - 0.03))
        bm_box(bm_deck, 0.28, 9.4, 0.06, center=(sgn * 4.95, 0, H - 0.03))
    bmesh.ops.bevel(bm_deck, geom=list(bm_deck.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.2)

    # Band 2: Corner armored titanium bastions, blast-door portals, overhang canopies, wall pilasters
    bm_arm = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            # Heavy chamfered corner bastion towers (outer footprint exactly 12.0 x 12.0)
            bm_taper_box(bm_arm, 2.10, 2.10, 1.56, 1.56, H - 0.12, center=(sx * 4.95, sy * 4.95, (H - 0.12) * 0.5))
            # Diagonal armored corner rib flange
            bm_box(bm_arm, 0.42, 1.65, H - 0.40, center=(sx * 5.05, sy * 5.05, (H - 0.40) * 0.5), rot=(0, 0, sx * sy * math.pi * 0.25))
        # Blast-door portal frames & angled snow canopies on East/West facades (x = +/- 5.85)
        bm_box(bm_arm, 0.44, 0.56, 3.10, center=(sx * 5.74, -1.65, 1.55))
        bm_box(bm_arm, 0.44, 0.56, 3.10, center=(sx * 5.74,  1.65, 1.55))
        bm_taper_box(bm_arm, 0.60, 4.10, 0.36, 3.70, 0.52, center=(sx * 5.68, 0.0, 3.28))
        # Recessed armored blast-door leaf ribs
        bm_box(bm_arm, 0.22, 2.65, 2.85, center=(sx * 5.56, 0.0, 1.44))
        bm_box(bm_arm, 0.28, 2.40, 0.24, center=(sx * 5.62, 0.0, 1.45))
        # North/South side generator louver pilasters & protective brow hoods
        for k in (-2.4, 0.0, 2.4):
            bm_box(bm_arm, 0.54, 0.44, H - 0.36, center=(k, sx * 5.74, (H - 0.36) * 0.5))
        bm_box(bm_arm, 5.6, 0.42, 0.34, center=(0, sx * 5.72, 3.35))
        # Deck perimeter armored bollards (8 total, flush at z <= 4.40)
        for bx in (-3.6, 3.6):
            bm_taper_box(bm_arm, 0.42, 0.42, 0.30, 0.30, 0.48, center=(bx, sx * 5.58, H - 0.24))
            bm_taper_box(bm_arm, 0.42, 0.42, 0.30, 0.30, 0.48, center=(sx * 5.58, bx, H - 0.24))
    bmesh.ops.bevel(bm_arm, geom=list(bm_arm.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_arm, faces=bm_arm.faces)
    apply_trim_band_uvs(bm_arm, BAND_ARMOR, u_tile_m=3.4)

    # Band 3: Dark steel perimeter truss collar, recessed blast-door mechanical tracks & exterior conduits
    bm_truss = bmesh.new()
    bm_box(bm_truss, W - 0.02, D - 0.02, 0.30, center=(0, 0, 0.15))
    for sgn in (-1.0, 1.0):
        # Armored exterior wall conduit pipes
        for k in (-3.2, 3.2):
            bm_cyl(bm_truss, 0.10, 0.10, H - 0.6, segs=8, center=(k, sgn * 5.84, (H - 0.6) * 0.5 + 0.2))
            bm_cyl(bm_truss, 0.10, 0.10, H - 0.6, segs=8, center=(sgn * 5.84, k, (H - 0.6) * 0.5 + 0.2))
        # Recessed intake louver slats on North/South bays
        for iz in range(5):
            bm_box(bm_truss, 4.6, 0.24, 0.14, center=(0, sgn * 5.66, 1.05 + iz * 0.42), rot=(sgn * 0.42, 0, 0))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.2)

    _join_trim_parts(
        [("p0", bm_conc), ("p1", bm_deck), ("p2", bm_arm), ("p3", bm_truss)],
        "PlatformTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    # TeamArmor faction collar bands + sculpted multi-ring holographic Flag Pedestal (flush at z = 4.40)
    bm = bmesh.new()
    bm_box(bm, W - 0.06, D - 0.06, 0.34, center=(0, 0, H - 0.48))
    bm_cyl(bm, 2.35, 2.05, 0.14, segs=8, center=(0, 0, H - 0.07))
    bm_cyl(bm, 1.75, 1.55, 0.08, segs=12, center=(0, 0, H - 0.04))
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        bm_box(bm, 0.44, 0.72, 0.14, center=(math.cos(ang) * 2.15, math.sin(ang) * 2.15, H - 0.07), rot=(0, 0, ang))
    finalize_mesh(bm, "PlatformTeamTrim", p["TeamArmor"], bevel_width=0.035, smooth=False, parent=root)

    # TeamBeacon edge light bars, bollard beacons, blast-door status bars & holographic flag emitter ring
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm, 7.2, 0.12, 0.14, center=(0, sgn * 5.94, H - 0.22))
        bm_box(bm, 0.12, 7.2, 0.14, center=(sgn * 5.94, 0, H - 0.22))
        # Blast-door header status lights
        bm_box(bm, 0.10, 2.4, 0.10, center=(sgn * 5.94, 0, 3.05))
        for bx in (-3.6, 3.6):
            bm_box(bm, 0.22, 0.22, 0.06, center=(bx, sgn * 5.58, H - 0.03))
            bm_box(bm, 0.22, 0.22, 0.06, center=(sgn * 5.58, bx, H - 0.03))
    bm_cyl(bm, 1.55, 1.55, 0.04, segs=24, center=(0, 0, H - 0.02))
    bm_cyl(bm, 0.85, 0.85, 0.04, segs=16, center=(0, 0, H - 0.02))
    finalize_mesh(bm, "PlatformBeacons", p["TeamBeacon"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_platform.glb")
    assert abs((max_v[0] - min_v[0]) - 12.0) <= 0.05, f"Platform width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.05 and abs(min_v[1]) <= 0.05, f"Platform height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 12.0) <= 0.05, f"Platform depth mismatch: {max_v[2]-min_v[2]}"


# ---------------------------------------------------------------------------
# 2. base_ramp.glb — Exact 7.50 x 4.40 x 11.00m Truss-Braced Ski Launch Ramp
# ---------------------------------------------------------------------------

def build_base_ramp():
    """Truss-braced aerospace ski launch ramp (exact 7.50 x 4.40 x 11.00m collider hull)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseRampRoot", (0, 0, 0))
    W, L, H = 7.5, 11.0, 4.4
    hw, hl = W * 0.5, L * 0.5
    slope_angle = math.atan2(H, L)

    # Deck wedge (Band 1 ribbed anti-slip aerospace steel deck)
    bm_deck = bmesh.new()
    dw = hw - 0.52
    v = [
        bm_deck.verts.new((-dw, hl, 0.0)),
        bm_deck.verts.new(( dw, hl, 0.0)),
        bm_deck.verts.new(( dw, -hl, 0.0)),
        bm_deck.verts.new((-dw, -hl, 0.0)),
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
        if f.normal.z > 0.5:
            for lp in f.loops:
                u = (lp.vert.co.y + hl) / 3.0
                t = (lp.vert.co.x + dw) / (2 * dw)
                lp[uv_layer].uv = (u, BAND_TREAD[0] + t * (BAND_TREAD[1] - BAND_TREAD[0]))
        else:
            for lp in f.loops:
                u = (lp.vert.co.y + hl) / 3.6
                t = lp.vert.co.z / H
                lp[uv_layer].uv = (u, BAND_CONCRETE[0] + t * (BAND_CONCRETE[1] - BAND_CONCRETE[0]))

    # Side armored box-girder trusses + vertical structural cross-ribs + maintenance plates
    bm_curbs = bmesh.new()
    for sgn in (-1.0, 1.0):
        x0 = sgn * (hw - 0.52)
        x1 = sgn * (hw - 0.06)
        if x0 > x1:
            x0, x1 = x1, x0
        cv = [
            bm_curbs.verts.new((x0, hl, 0.0)),
            bm_curbs.verts.new((x1, hl, 0.0)),
            bm_curbs.verts.new((x1, -hl, 0.0)),
            bm_curbs.verts.new((x0, -hl, 0.0)),
            bm_curbs.verts.new((x0, -hl, H)),
            bm_curbs.verts.new((x1, -hl, H)),
            bm_curbs.verts.new((x1, hl, 0.18)),
            bm_curbs.verts.new((x0, hl, 0.18)),
        ]
        bm_curbs.faces.new([cv[0], cv[3], cv[2], cv[1]])
        bm_curbs.faces.new([cv[7], cv[6], cv[5], cv[4]])
        bm_curbs.faces.new([cv[3], cv[4], cv[5], cv[2]])
        bm_curbs.faces.new([cv[0], cv[1], cv[6], cv[7]])
        bm_curbs.faces.new([cv[0], cv[7], cv[4], cv[3]])
        bm_curbs.faces.new([cv[1], cv[2], cv[5], cv[6]])
        # Side outer structural buttress ribs & abutment piers (outer X exactly +/- hw = 3.75m)
        for k in range(5):
            frac = 0.12 + k * 0.20
            y_pos = hl - frac * L
            rib_h = max(0.32, frac * H - 0.12)
            bm_box(bm_curbs, 0.24, 0.42, rib_h, center=(sgn * (hw - 0.12), y_pos, rib_h * 0.5))
    bmesh.ops.bevel(bm_curbs, geom=list(bm_curbs.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_curbs, faces=bm_curbs.faces)
    apply_trim_band_uvs(bm_curbs, BAND_ARMOR, u_tile_m=3.4)

    # Dark steel diagonal truss struts & side safety stanchions along outer box-girders
    bm_truss = bmesh.new()
    for sgn in (-1.0, 1.0):
        for k in range(4):
            f0 = 0.12 + k * 0.20
            f1 = f0 + 0.20
            y_mid = hl - ((f0 + f1) * 0.5) * L
            z_mid = ((f0 + f1) * 0.5) * H * 0.48
            if z_mid > 0.72:
                strut_len = min(2.05, (z_mid - 0.12) / math.sin(0.42))
                bm_box(bm_truss, 0.12, strut_len, 0.14, center=(sgn * (hw - 0.07), y_mid, z_mid), rot=(0.42, 0, 0))
                bm_box(bm_truss, 0.12, strut_len, 0.14, center=(sgn * (hw - 0.07), y_mid, z_mid), rot=(-0.42, 0, 0))
    # Low entry & top transition hazard aprons (Band 3 yellow-black chevron trim)
    bm_box(bm_truss, W - 1.10, 0.52, 0.08, center=(0, hl - 0.26, 0.05))
    bm_box(bm_truss, W - 1.10, 0.52, 0.14, center=(0, -hl + 0.26, H - 0.07))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts(
        [("r0", bm_deck), ("r1", bm_curbs), ("r2", bm_truss)],
        "RampTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    # Illuminated runway launch guide chevrons & side runway lights
    bm = bmesh.new()
    for k in range(5):
        frac = 0.15 + k * 0.175
        y_pos = hl - frac * L
        z_pos = frac * H + 0.015
        for sgn in (-1.0, 1.0):
            bm_box(
                bm, 1.30, 0.26, 0.025,
                center=(sgn * 0.74, y_pos, z_pos),
                rot=(-slope_angle, 0.0, sgn * 0.34),
            )
            # Side runway edge marker LEDs
            bm_box(bm, 0.14, 0.34, 0.06, center=(sgn * (hw - 0.26), y_pos, frac * H + 0.04), rot=(-slope_angle, 0, 0))
    for sgn in (-1.0, 1.0):
        bm_box(
            bm, 0.08, math.hypot(L, H) - 0.6, 0.08,
            center=(sgn * (hw - 0.06), 0.0, H * 0.5),
            rot=(-slope_angle, 0, 0),
        )
    finalize_mesh(bm, "RampChevrons", p["TeamBeacon"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_ramp.glb")
    assert abs((max_v[0] - min_v[0]) - 7.5) <= 0.05, f"Ramp width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.05 and abs(min_v[1]) <= 0.05, f"Ramp height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 11.0) <= 0.05, f"Ramp length mismatch: {max_v[2]-min_v[2]}"


# ---------------------------------------------------------------------------
# 3. base_tower.glb — Multi-Story Armored Watchtower + Observation Deck + Spire
# ---------------------------------------------------------------------------

def build_base_tower():
    """Detailed AAA sci-fi alpine watchtower (exact 5.5 x 5.5m shaft, 14.0m deck, spire to 19.4m)."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseTowerRoot", (0, 0, 0))
    radar = make_empty("RadarDish", (0, 0, 15.0), parent=root)
    make_empty("ExhaustVentL", (-2.52, 0.0, 7.25), parent=root)
    make_empty("ExhaustVentR", ( 2.52, 0.0, 7.25), parent=root)
    S, H = 5.5, 14.0

    # Band 0: Flared reinforced concrete plinth footing + foundation buttresses (z = 0..2.6m)
    bm_conc = bmesh.new()
    bm_taper_box(bm_conc, S - 0.06, S - 0.06, 4.90, 4.90, 2.50, center=(0, 0, 1.25))
    # Angled snow-deflector foundation collar
    bm_taper_box(bm_conc, S, S, 4.80, 4.80, 0.45, center=(0, 0, 2.55))
    bmesh.ops.bevel(bm_conc, geom=list(bm_conc.edges), offset=0.06, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_conc, faces=bm_conc.faces)
    apply_trim_band_uvs(bm_conc, BAND_CONCRETE, u_tile_m=3.4)

    # Band 2: 3 stacked multi-bay armored titanium wall stories + corner pilasters + observation deck cornice
    bm_arm = bmesh.new()
    # 3 distinct architectural stories (z = 2.6..5.6, 5.6..8.6, 8.6..11.4 -> crisp non-stretched 2K trim UVs!)
    stories = [(2.6, 5.6, 4.72, 4.56), (5.6, 8.6, 4.56, 4.44), (8.6, 11.4, 4.44, 4.38)]
    for z0, z1, w0, w1 in stories:
        bm_taper_box(bm_arm, w0, w0, w1, w1, z1 - z0, center=(0, 0, (z0 + z1) * 0.5))
        # Story floor separator cornice band
        bm_box(bm_arm, w1 + 0.36, w1 + 0.36, 0.24, center=(0, 0, z1 - 0.12))

    # Heavy chamfered corner structural pilasters (z = 0..13.8)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_arm, 0.96, 0.96, 0.64, 0.64, 13.6, center=(sx * 2.26, sy * 2.26, 6.8))
    # Mid-tower armored equipment balcony & twin cooling louver housings (z = 6.6..7.4)
    bm_box(bm_arm, 5.25, 5.25, 0.44, center=(0, 0, 6.85))
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_arm, 0.68, 1.75, 0.52, 1.55, 1.15, center=(sx * 2.40, 0.0, 7.45))

    # Armored Observation Command Deck (z = 11.4..14.0): angled upper/lower bulkheads + vertical window mullions
    bm_taper_box(bm_arm, 4.70, 4.70, 5.36, 5.36, 0.72, center=(0, 0, 11.78))
    bm_taper_box(bm_arm, 5.36, 5.36, 5.10, 5.10, 0.58, center=(0, 0, 13.45))
    # Recessed angled window mullions around all 4 sides
    for sgn in (-1.0, 1.0):
        for k in (-1.35, 0.0, 1.35):
            bm_box(bm_arm, 0.24, 0.28, 1.24, center=(k, sgn * 2.50, 12.66))
            bm_box(bm_arm, 0.28, 0.24, 1.24, center=(sgn * 2.50, k, 12.66))
    # Armored rooftop radome housing
    bm_cyl(bm_arm, 1.15, 0.85, 0.85, segs=12, center=(0, 0, 14.42))

    bmesh.ops.bevel(bm_arm, geom=list(bm_arm.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_arm, faces=bm_arm.faces)
    apply_trim_band_uvs(bm_arm, BAND_ARMOR, u_tile_m=3.4)

    # Band 1: Roof deck slab flush at z = 14.0 + cantilevered perimeter catwalk lip
    bm_deck = bmesh.new()
    bm_box(bm_deck, S, S, 0.32, center=(0, 0, 13.84))
    bm_box(bm_deck, S - 0.04, S - 0.04, 0.36, center=(0, 0, 11.38))
    bmesh.ops.bevel(bm_deck, geom=list(bm_deck.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.2)

    # Band 3: Exterior diagonal steel X-bracing trusses, vertical conduits & 4-leg rooftop lattice spire mast
    bm_truss = bmesh.new()
    for story_z in (4.1, 7.1, 10.0):
        for sgn in (-1.0, 1.0):
            # Diagonal X-bracing across facade bays
            bm_box(bm_truss, 3.3, 0.14, 0.16, center=(0, sgn * 2.34, story_z), rot=(0, 0.62, 0))
            bm_box(bm_truss, 3.3, 0.14, 0.16, center=(0, sgn * 2.34, story_z), rot=(0, -0.62, 0))
            bm_box(bm_truss, 0.14, 3.3, 0.16, center=(sgn * 2.34, 0, story_z), rot=(0.62, 0, 0))
            bm_box(bm_truss, 0.14, 3.3, 0.16, center=(sgn * 2.34, 0, story_z), rot=(-0.62, 0, 0))
    # Vertical armored exterior conduit stacks
    for sgn in (-1.0, 1.0):
        bm_cyl(bm_truss, 0.11, 0.11, 11.0, segs=8, center=(sgn * 1.35, 2.36, 5.8))
        bm_cyl(bm_truss, 0.11, 0.11, 11.0, segs=8, center=(sgn * 1.35, -2.36, 5.8))
    # Rooftop 4-leg lattice steel truss mast (z = 14.4..19.2)
    bm_cyl(bm_truss, 0.34, 0.12, 4.6, segs=10, center=(0, 0, 16.9))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_cyl(bm_truss, 0.07, 0.04, 4.4, segs=6, center=(sx * 0.42, sy * 0.42, 16.6), rot=(-sy * 0.09, sx * 0.09, 0))
    for rz in (15.4, 16.6, 17.8):
        rad = 0.85 - (rz - 15.4) * 0.15
        bm_box(bm_truss, rad, rad, 0.09, center=(0, 0, rz))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts(
        [("t0", bm_conc), ("t1", bm_arm), ("t2", bm_deck), ("t3", bm_truss)],
        "TowerTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    # Recessed dark reflective observation WindowGlass
    bm = bmesh.new()
    bm_box(bm, 4.78, 4.78, 1.12, center=(0, 0, 12.66))
    finalize_mesh(bm, "TowerWindows", p["WindowGlass"], bevel_width=0.02, smooth=False, parent=root)

    # Interior glowing holographic tactical monitor strips visible through recessed observation windows!
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm, 3.6, 0.06, 0.26, center=(0, sgn * 2.41, 12.56))
        bm_box(bm, 0.06, 3.6, 0.26, center=(sgn * 2.41, 0, 12.56))
    finalize_mesh(bm, "TowerCommandMonitors", p["CommandGlow"], smooth=False, parent=root)

    # Faction TeamArmor collars
    bm = bmesh.new()
    bm_box(bm, 5.26, 5.26, 0.46, center=(0, 0, 13.48))
    bm_box(bm, 5.02, 5.02, 0.40, center=(0, 0, 6.85))
    bm_box(bm, 5.18, 5.18, 0.36, center=(0, 0, 2.55))
    finalize_mesh(bm, "TowerTeamArmor", p["TeamArmor"], bevel_width=0.035, smooth=False, parent=root)

    # Vertical corner aviation & faction beacons + rooftop spire warning beacon
    bm = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_box(bm, 0.14, 0.14, 10.6, center=(sx * 2.58, sx * 2.58, 5.8))
        bm_box(bm, 0.14, 0.14, 10.6, center=(sx * 2.58, -sx * 2.58, 5.8))
    bm_sphere(bm, 0.34, segs=14, rings=10, center=(0, 0, 19.25))
    for sx in (-1.0, 1.0):
        bm_sphere(bm, 0.15, segs=10, rings=8, center=(sx * 2.55, sx * 2.55, 14.08))
    finalize_mesh(bm, "TowerBeacons", p["TeamBeacon"], smooth=True, parent=root)

    # Rotating sculpted ribbed parabolic RadarDish with feedhorn tripod struts
    bm = bmesh.new()
    bm_cyl(bm, 0.38, 0.30, 0.72, segs=12, center=(0, 0, 0.36))
    bm_box(bm, 0.36, 1.35, 0.24, center=(0, 0.78, 0.65))
    # Dish reflector back-plate & angled parabolic segments
    bm_taper_box(bm, 2.65, 0.18, 2.15, 0.56, 1.42, center=(0, 1.50, 0.92), rot=(-0.22, 0, 0))
    for rx in (-0.95, -0.32, 0.32, 0.95):
        bm_box(bm, 0.08, 0.24, 1.35, center=(rx, 1.38, 0.90), rot=(-0.22, 0, 0))
    # Feedhorn tripod struts converging on tip emitter
    for fx, fz in ((-0.75, 0.42), (0.75, 0.42), (0.0, 1.42)):
        bm_cyl(bm, 0.038, 0.025, 1.10, segs=6, center=(fx * 0.5, 1.98, 0.95 + (fz - 0.92) * 0.5), rot=(math.pi * 0.42, 0, -fx * 0.55))
    finalize_mesh(bm, "RadarDishMesh", p["BaseTrimSheet"], bevel_width=0.025, trim_band=BAND_ARMOR, smooth=False, parent=radar)

    bm = bmesh.new()
    bm_sphere(bm, 0.16, segs=12, rings=8, center=(0, 2.48, 1.08))
    finalize_mesh(bm, "RadarTip", p["TeamBeacon"], smooth=True, parent=radar)

    min_v, max_v, _, _ = export_glb("base_tower.glb")
    assert abs((max_v[0] - min_v[0]) - 5.5) <= 0.10, f"Tower width mismatch: {max_v[0]-min_v[0]}"
    assert abs(min_v[1]) <= 0.05 and max_v[1] >= 18.0, f"Tower height mismatch: {min_v[1]}..{max_v[1]}"



# ---------------------------------------------------------------------------
# 3B. base_bunker.glb — Fortified 36x22x6.8m Multi-Room Command & Gen Bunker
# ---------------------------------------------------------------------------

def build_base_bunker():
    """
    Multi-room enclosed Command & Generator Bunker (exact 36.0 x 22.0 x 6.8m collider alignment +/-0.05m).
    Coordinate convention (Blender X, Y, Z -> glTF X, Y_up=Z, Z_fwd=-Y):
      - Local origin at bunker center: X in [-18, +18], Y_bl in [-11, +11], Z_bl in [0, 6.8]
      - z_local = 32.0 - Y_bl:
          * Front outer wall (z_local 21.0..22.2) -> Y_bl in [+9.8, +11.0]
          * Rear outer wall  (z_local 41.8..43.0) -> Y_bl in [-11.0, -9.8]
          * Skylight hatch   (z_local 27.6..32.4) -> Y_bl in [-0.4, +4.4], X in [-2.4, +2.4]
          * Force-field side portals (z_local 29.8..34.2) -> Y_bl in [-2.2, +2.2], X = +/-17.4
          * Indoor turret bracket (z_local 26.2) -> Y_bl = +5.8, X = 0
          * Generator chamber center (z_local 36.0) -> Y_bl = -4.0, X = 0
          * Armory terminals (z_local 32.0) -> Y_bl = 0.0, X = +/-13.2
    """
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseBunkerRoot", (0, 0, 0))

    CEIL_Z = 5.6
    ROOF_Z = 6.8
    ROOF_H = ROOF_Z - CEIL_Z

    def add_local_box(bm, x0, x1, z0, z1, zl0, zl1):
        # Convert z_local -> Blender Y = 32.0 - z_local
        y0 = 32.0 - zl1
        y1 = 32.0 - zl0
        sx = abs(x1 - x0)
        sy = abs(y1 - y0)
        sz = abs(z1 - z0)
        cx = (x0 + x1) * 0.5
        cy = (y0 + y1) * 0.5
        cz = (z0 + z1) * 0.5
        bm_box(bm, sx, sy, sz, center=(cx, cy, cz))

    # --- Band 0: Brutalist Concrete Exterior Plinth, Corner Buttresses & Rear Foundation ---
    bm_conc = bmesh.new()
    # Lower concrete skirt around exterior walls (Z = 0..1.55)
    add_local_box(bm_conc, -18.0, -8.5, 0.0, 1.55, 21.0, 22.2)
    add_local_box(bm_conc, -3.5, 3.5, 0.0, 1.55, 21.0, 22.2)
    add_local_box(bm_conc, 8.5, 18.0, 0.0, 1.55, 21.0, 22.2)
    add_local_box(bm_conc, -18.0, -2.5, 0.0, 1.55, 41.8, 43.0)
    add_local_box(bm_conc, 2.5, 18.0, 0.0, 1.55, 41.8, 43.0)
    add_local_box(bm_conc, -18.0, -16.8, 0.0, 1.55, 22.2, 29.8)
    add_local_box(bm_conc, -18.0, -16.8, 0.0, 1.55, 34.2, 41.8)
    add_local_box(bm_conc, 16.8, 18.0, 0.0, 1.55, 22.2, 29.8)
    add_local_box(bm_conc, 16.8, 18.0, 0.0, 1.55, 34.2, 41.8)
    # Tapered brutalist corner armor piers (flush within +/-18.0, z_local 21..43)
    for sx in (-1.0, 1.0):
        for zl_c in (22.0, 42.0):
            bm_taper_box(bm_conc, 2.1, 2.0, 1.6, 1.5, 3.4, center=(sx * 16.95, 32.0 - zl_c, 1.7))
    bmesh.ops.bevel(bm_conc, geom=list(bm_conc.edges), offset=0.05, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_conc, faces=bm_conc.faces)
    apply_trim_band_uvs(bm_conc, BAND_CONCRETE, u_tile_m=4.0)

    # --- Band 2: Exterior Titanium Armor Cladding, Roof Parapets & Blast Door Hoods ---
    bm_arm = bmesh.new()
    # Upper exterior walls (Z = 1.55..5.6)
    add_local_box(bm_arm, -18.0, -8.5, 1.55, CEIL_Z, 21.0, 21.65)
    add_local_box(bm_arm, -8.5, -3.5, 4.20, CEIL_Z, 21.0, 22.2)
    add_local_box(bm_arm, -3.5, 3.5, 1.55, CEIL_Z, 21.0, 21.65)
    add_local_box(bm_arm, 3.5, 8.5, 4.20, CEIL_Z, 21.0, 22.2)
    add_local_box(bm_arm, 8.5, 18.0, 1.55, CEIL_Z, 21.0, 21.65)

    add_local_box(bm_arm, -18.0, -2.5, 1.55, CEIL_Z, 42.35, 43.0)
    add_local_box(bm_arm, -2.5, 2.5, 4.00, CEIL_Z, 41.8, 43.0)
    add_local_box(bm_arm, 2.5, 18.0, 1.55, CEIL_Z, 42.35, 43.0)

    add_local_box(bm_arm, -18.0, -17.35, 1.55, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_arm, -18.0, -16.8, 4.00, CEIL_Z, 29.8, 34.2)
    add_local_box(bm_arm, -18.0, -17.35, 1.55, CEIL_Z, 34.2, 41.8)

    add_local_box(bm_arm, 17.35, 18.0, 1.55, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_arm, 16.8, 18.0, 4.00, CEIL_Z, 29.8, 34.2)
    add_local_box(bm_arm, 17.35, 18.0, 1.55, CEIL_Z, 34.2, 41.8)

    # Exterior structural pilasters along front/rear/side facades
    for px in (-14.0, -9.2, -3.2, 3.2, 9.2, 14.0):
        add_local_box(bm_arm, px - 0.45, px + 0.45, 0.0, ROOF_Z - 0.2, 20.96, 21.35)
        add_local_box(bm_arm, px - 0.45, px + 0.45, 0.0, ROOF_Z - 0.2, 42.65, 43.04)
    for pzl in (25.5, 29.4, 34.6, 38.5):
        add_local_box(bm_arm, -18.04, -17.65, 0.0, ROOF_Z - 0.2, pzl - 0.45, pzl + 0.45)
        add_local_box(bm_arm, 17.65, 18.04, 0.0, ROOF_Z - 0.2, pzl - 0.45, pzl + 0.45)

    # Snow-shedding beveled roof cornice fascia (exact outer perimeter 36 x 22)
    add_local_box(bm_arm, -18.0, 18.0, CEIL_Z + 0.35, ROOF_Z - 0.16, 21.0, 21.85)
    add_local_box(bm_arm, -18.0, 18.0, CEIL_Z + 0.35, ROOF_Z - 0.16, 42.15, 43.0)
    add_local_box(bm_arm, -18.0, -17.15, CEIL_Z + 0.35, ROOF_Z - 0.16, 21.85, 42.15)
    add_local_box(bm_arm, 17.15, 18.0, CEIL_Z + 0.35, ROOF_Z - 0.16, 21.85, 42.15)

    # Twin Front Airlock cantilevered blast-door brow hoods (flush inside z_local 21.0..43.0)
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_arm, 5.8, 0.56, 5.2, 0.36, 0.72, center=(sx * 6.0, 32.0 - 21.28, 4.65))
    # Rear Flank Tunnel brow hood
    bm_taper_box(bm_arm, 5.8, 0.56, 5.2, 0.36, 0.72, center=(0.0, 32.0 - 42.72, 4.45))

    # Low rooftop tactical cover merlons along front edge (stay <= ROOF_Z + 0.04 so bounding height = 6.8m)
    for rx in (-13.0, -6.0, 6.0, 13.0):
        add_local_box(bm_arm, rx - 2.2, rx + 2.2, ROOF_Z - 0.25, ROOF_Z, 21.1, 21.7)

    bmesh.ops.bevel(bm_arm, geom=list(bm_arm.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_arm, faces=bm_arm.faces)
    apply_trim_band_uvs(bm_arm, BAND_ARMOR, u_tile_m=3.6)

    # --- Band 1: Walkable Rooftop Deck (4 slabs framing Skylight Drop-Shaft) + Interior Floor Apron ---
    bm_deck = bmesh.new()
    # 4 Roof deck top plates (exact Z = 6.50..6.80 leaving 4.8x4.8m skylight open at x in [-2.4,2.4], zl in [27.6,32.4])
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 21.0, 27.6)
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 32.4, 43.0)
    add_local_box(bm_deck, -18.0, -2.4, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    add_local_box(bm_deck, 2.4, 18.0, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    # Recessed interior industrial deck floor apron (flush at Z = 0.00..0.04 so zero player step snag)
    add_local_box(bm_deck, -17.6, 17.6, 0.00, 0.04, 21.4, 42.6)
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    apply_trim_band_uvs(bm_deck, BAND_TREAD, u_tile_m=3.6)

    # --- Band 3: Hazard-Chevron Airlock Headers, Drop-Shaft Collar, Force-Field Emitters & Turret Stanchion ---
    bm_truss = bmesh.new()
    # Front Airlock yellow-black hazard header beams
    add_local_box(bm_truss, -8.5, -3.5, 4.18, 4.62, 20.96, 22.24)
    add_local_box(bm_truss, 3.5, 8.5, 4.18, 4.62, 20.96, 22.24)
    # Rear Flank hazard header beam
    add_local_box(bm_truss, -2.5, 2.5, 3.98, 4.42, 41.76, 43.04)
    # Skylight Drop-Shaft coaming collar & hazard rim (exact 4.8x4.8m opening clear!)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 27.25, 27.62)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 32.38, 32.75)
    add_local_box(bm_truss, -2.75, -2.38, CEIL_Z, ROOF_Z, 27.62, 32.38)
    add_local_box(bm_truss, 2.38, 2.75, CEIL_Z, ROOF_Z, 27.62, 32.38)
    # Recessed Force-Field Emitter Pylons flanking East/West portals
    for sx in (-1.0, 1.0):
        x_in = sx * 16.75
        x_out = sx * 18.02
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 29.45, 29.82)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 34.18, 34.55)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 3.98, 4.38, 29.80, 34.20)
    # Indoor Defense Turret heavy steel ceiling suspension bracket (at X=0, z_local=26.2, Z=4.35..5.6)
    bm_taper_box(bm_truss, 1.55, 1.55, 2.15, 2.15, 1.25, center=(0.0, 32.0 - 26.2, 4.98))
    bmesh.ops.bevel(bm_truss, geom=list(bm_truss.edges), offset=0.03, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    # --- Band 4: High-Tech Interior Bunker Wall Paneling, Partition Bulkheads & Structural Wall Ribs ---
    bm_int = bmesh.new()
    # Inner liner faces of exterior walls (Z = 0.04..5.6)
    add_local_box(bm_int, -17.35, -8.5, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, -3.5, 3.5, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, 8.5, 17.35, 0.04, CEIL_Z, 21.65, 22.2)
    add_local_box(bm_int, -17.35, -2.5, 0.04, CEIL_Z, 41.8, 42.35)
    add_local_box(bm_int, 2.5, 17.35, 0.04, CEIL_Z, 41.8, 42.35)
    add_local_box(bm_int, -17.35, -16.8, 0.04, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_int, -17.35, -16.8, 0.04, CEIL_Z, 34.2, 41.8)
    add_local_box(bm_int, 16.8, 17.35, 0.04, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_int, 16.8, 17.35, 0.04, CEIL_Z, 34.2, 41.8)

    # East & West Interior Partition Bulkheads with wide 8.8m x 4.2m Archways into Armory Wings
    for sx in (-1.0, 1.0):
        px0, px1 = (sx * 8.6, sx * 9.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 0.04, CEIL_Z, 22.2, 27.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 4.20, CEIL_Z, 27.6, 36.4)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 0.04, CEIL_Z, 36.4, 41.8)
        # Interior structural wall ribs every ~3.5m inside Armory Wings & Gen Chamber
        for rzl in (24.8, 27.4, 36.6, 39.2):
            add_local_box(bm_int, sx * 16.45, sx * 16.80, 0.04, CEIL_Z, rzl - 0.26, rzl + 0.26)
            add_local_box(bm_int, sx * 8.28, sx * 8.60, 0.04, CEIL_Z, rzl - 0.26, rzl + 0.26)
    # Generator Core Chamber rear accent wall ribs framing the Reactor Core
    for rx in (-6.0, -2.8, 2.8, 6.0):
        add_local_box(bm_int, rx - 0.28, rx + 0.28, 0.04, CEIL_Z, 41.45, 41.80)

    bmesh.ops.bevel(bm_int, geom=list(bm_int.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_int, faces=bm_int.faces)
    apply_trim_band_uvs(bm_int, BAND_INT_WALL, u_tile_m=3.6)

    # --- Band 5: Coffered Interior Ceiling Slabs & Overhead Structural Rib Beams ---
    bm_ceil = bmesh.new()
    # Lower ceiling underside slabs (Z = 5.60..6.48, matching the 4 roof slabs)
    add_local_box(bm_ceil, -17.15, 17.15, CEIL_Z, ROOF_Z - 0.32, 21.85, 27.6)
    add_local_box(bm_ceil, -17.15, 17.15, CEIL_Z, ROOF_Z - 0.32, 32.4, 42.15)
    add_local_box(bm_ceil, -17.15, -2.4, CEIL_Z, ROOF_Z - 0.32, 27.6, 32.4)
    add_local_box(bm_ceil, 2.4, 17.15, CEIL_Z, ROOF_Z - 0.32, 27.6, 32.4)
    # Exposed interior overhead structural steel I-beams (at Z = 5.36..5.60, high above 2m player!)
    for bzl in (24.8, 35.6, 39.2):
        add_local_box(bm_ceil, -16.8, 16.8, 5.36, CEIL_Z, bzl - 0.24, bzl + 0.24)
    for bx in (-13.2, -5.6, 5.6, 13.2):
        add_local_box(bm_ceil, bx - 0.24, bx + 0.24, 5.38, CEIL_Z, 22.2, 41.8)
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.8)

    _join_trim_parts(
        [
            ("bk_conc", bm_conc),
            ("bk_arm", bm_arm),
            ("bk_deck", bm_deck),
            ("bk_truss", bm_truss),
            ("bk_int", bm_int),
            ("bk_ceil", bm_ceil),
        ],
        "BunkerTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    # --- TeamArmor Exterior Faction Trim Bands ---
    bm_ta = bmesh.new()
    add_local_box(bm_ta, -18.03, 18.03, 5.55, 6.02, 20.97, 21.12)
    add_local_box(bm_ta, -18.03, 18.03, 5.55, 6.02, 42.88, 43.03)
    add_local_box(bm_ta, -18.03, -17.88, 5.55, 6.02, 21.0, 43.0)
    add_local_box(bm_ta, 17.88, 18.03, 5.55, 6.02, 21.0, 43.0)
    # Central front blast-pier faction shield chevron plate
    add_local_box(bm_ta, -2.6, 2.6, 1.75, 4.10, 20.95, 21.06)
    finalize_mesh(bm_ta, "BunkerTeamArmor", p["TeamArmor"], bevel_width=0.03, smooth=False, parent=root)

    # --- InteriorLight Bright Architectural Ceiling Strips (0 extra dynamic point lights!) ---
    bm_lit = bmesh.new()
    # Foyer & Front Airlock overhead light bars
    for lx in (-6.0, 6.0):
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.52, 5.60, 23.2, 23.65)
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.52, 5.60, 26.2, 26.65)
    # Generator Core Chamber bright framing ceiling strips
    for lx in (-5.2, 5.2):
        add_local_box(bm_lit, lx - 0.35, lx + 0.35, 5.52, 5.60, 33.4, 40.4)
    add_local_box(bm_lit, -4.6, 4.6, 5.52, 5.60, 39.8, 40.25)
    # East & West Armory Wing overhead bay lighting strips
    for sx in (-1.0, 1.0):
        ax = sx * 13.2
        add_local_box(bm_lit, ax - 0.45, ax + 0.45, 5.52, 5.60, 24.4, 39.6)
        add_local_box(bm_lit, ax - 2.4, ax + 2.4, 5.52, 5.60, 31.7, 32.3)
    # Interior archway lintel downlights
    for sx in (-1.0, 1.0):
        add_local_box(bm_lit, sx * 8.65, sx * 9.55, 4.16, 4.24, 28.4, 35.6)
    finalize_mesh(bm_lit, "BunkerInteriorLights", p["InteriorLight"], smooth=False, parent=root)

    # --- TeamBeacon Power-Reactive Strips, Floor Power Conduits & Portal Emitters ---
    bm_tb = bmesh.new()
    # Exterior airlock framing beacons & front blast-pier emblem bar
    add_local_box(bm_tb, -2.1, 2.1, 2.85, 3.12, 20.93, 21.02)
    for sx in (-1.0, 1.0):
        add_local_box(bm_tb, sx * 8.58, sx * 8.76, 0.4, 4.1, 20.94, 21.04)
        add_local_box(bm_tb, sx * 3.24, sx * 3.42, 0.4, 4.1, 20.94, 21.04)
        # Force-Field emitter pylon glowing bars
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 29.74, 29.88)
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 34.12, 34.26)
        # Interior Armory wall power rails
        add_local_box(bm_tb, sx * 16.68, sx * 16.82, 2.45, 2.62, 23.0, 29.2)
        add_local_box(bm_tb, sx * 16.68, sx * 16.82, 2.45, 2.62, 34.8, 41.0)
        # Glowing floor power conduits running from Generator Core -> Armory Terminals -> Force Fields!
        add_local_box(bm_tb, sx * 2.1, sx * 17.1, 0.03, 0.055, 31.85, 32.15)
        add_local_box(bm_tb, sx * 2.0, sx * 2.28, 0.03, 0.055, 32.0, 36.1)
    # Central floor conduit spine from Foyer into Generator Core
    add_local_box(bm_tb, -0.18, 0.18, 0.03, 0.055, 22.8, 34.2)
    # Rooftop skylight perimeter warning strips
    add_local_box(bm_tb, -2.55, 2.55, ROOF_Z - 0.03, ROOF_Z + 0.01, 27.32, 27.46)
    add_local_box(bm_tb, -2.55, 2.55, ROOF_Z - 0.03, ROOF_Z + 0.01, 32.54, 32.68)
    finalize_mesh(bm_tb, "BunkerTeamBeacons", p["TeamBeacon"], smooth=False, parent=root)

    min_v, max_v, _, _ = export_glb("base_bunker.glb")
    assert abs((max_v[0] - min_v[0]) - 36.0) <= 0.15, f"Bunker width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 6.8) <= 0.08 and abs(min_v[1]) <= 0.05, f"Bunker height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 22.0) <= 0.15, f"Bunker depth mismatch: {max_v[2]-min_v[2]}"


# ---------------------------------------------------------------------------
# 3C. midfield_outpost.glb — 8.0 x 8.0 x 4.6m Alpine Relay Canopy
# ---------------------------------------------------------------------------

def build_midfield_outpost():
    """Open-sided sci-fi alpine relay shelter framing the neutral Midfield Inventory Terminal."""
    reset_scene()
    p = get_base_palette()
    root = make_empty("MidfieldOutpostRoot", (0, 0, 0))

    # Band 0: Low chamfered foundation footings at the 4 open corners (legs at +/-3.4, +/-3.4 -> wide ski-through!)
    bm_conc = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_conc, 1.15, 1.15, 0.82, 0.82, 0.65, center=(sx * 3.4, sy * 3.4, 0.325))
    bmesh.ops.bevel(bm_conc, geom=list(bm_conc.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_conc, faces=bm_conc.faces)
    apply_trim_band_uvs(bm_conc, BAND_CONCRETE, u_tile_m=3.2)

    # Band 2: 4 canted armor canopy legs + sloped snow-shedding roof hood + dorsal comms fin
    bm_arm = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(
                bm_arm, 0.46, 0.46, 3.65,
                center=(sx * 3.22, sy * 3.22, 2.25),
                rot=(sy * 0.11, -sx * 0.11, 0.0),
            )
    # Tapered sloped snow canopy roof (Z = 3.92..4.52)
    bm_taper_box(bm_arm, 8.0, 8.0, 6.2, 6.2, 0.56, center=(0, 0, 4.22))
    # Dorsal communications fin
    bm_taper_box(bm_arm, 0.42, 4.8, 0.22, 3.6, 0.55, center=(0, 0, 4.72))
    bmesh.ops.bevel(bm_arm, geom=list(bm_arm.edges), offset=0.04, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_arm, faces=bm_arm.faces)
    apply_trim_band_uvs(bm_arm, BAND_ARMOR, u_tile_m=3.4)

    # Band 5: Coffered ceiling underside + cross-trusses
    bm_ceil = bmesh.new()
    bm_box(bm_ceil, 6.6, 6.6, 0.18, center=(0, 0, 3.86))
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.2)

    # Band 3: Perimeter hazard eaves + antenna masts
    bm_truss = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm_truss, 7.6, 0.18, 0.22, center=(0, sgn * 3.92, 3.98))
        bm_box(bm_truss, 0.18, 7.6, 0.22, center=(sgn * 3.92, 0, 3.98))
    bm_cyl(bm_truss, 0.06, 0.03, 1.5, segs=8, center=(0.0, 1.8, 5.45))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    _join_trim_parts(
        [("mo_conc", bm_conc), ("mo_arm", bm_arm), ("mo_ceil", bm_ceil), ("mo_truss", bm_truss)],
        "MidfieldOutpostTrim",
        p["BaseTrimSheet"],
        root,
    )

    # Neutral cyan relay beacon & underside downlights
    bm_glow = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm_glow, 4.2, 0.10, 0.12, center=(0, sgn * 4.00, 4.10))
        bm_box(bm_glow, 0.10, 4.2, 0.12, center=(sgn * 4.00, 0, 4.10))
    bm_box(bm_glow, 0.14, 3.2, 0.14, center=(0, 0, 4.96))
    finalize_mesh(bm_glow, "MidfieldRelayBeacon", p["CommandGlow"], smooth=False, parent=root)

    bm_lit = bmesh.new()
    bm_box(bm_lit, 2.8, 0.28, 0.08, center=(0, -1.6, 3.74))
    bm_box(bm_lit, 2.8, 0.28, 0.08, center=(0, 1.6, 3.74))
    finalize_mesh(bm_lit, "MidfieldCanopyLights", p["InteriorLight"], smooth=False, parent=root)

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
