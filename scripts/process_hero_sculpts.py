"""
Starcrest v6 — Cinema-Grade Hard-Surface Sci-Fi Exo-Trooper (19-Node Rig)
& Precision CNC Sci-Fi Hero Weapons + 2K Cycles Multi-Material PBR Baker
(STARCREST-026, STARCREST-030)

Builds & bakes:
  1. trooper.glb (19-node hierarchical articulated sci-fi exo-trooper, 7.5k-11.5k tris)
     + trooper_lod1.glb (<= 2,800 tris, UV-shared with LOD0 TeamArmor)
  2. weapon_discus.glb   (CNC twin-rail Arc Discus Accelerator + holographic reflex sight + SpinDisc + MuzzlePoint)
  3. weapon_chaingun.glb (CNC 6-barrel Rotary Vulcan + BarrelTipHeat + ThermalVentGlow + MuzzlePoint + EjectPort)
  4. weapon_grenade.glb  (CNC Revolving 6-chamber Grenade Launcher + OpticGlass + AmmoDrum + MuzzlePoint)

Outputs raw GLBs to assets_raw/baked_glb/ and shared mechanical CC0 submesh maps to
assets_raw/hero_bakes/submesh_pbr/ for optimize_assets.mjs -> public/models/ & public/textures/.
"""

import functools
import math
import os
import sys
import time
import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Vector

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
CC0_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "cc0")
BAKE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes")
SUB_TEX_DIR = os.path.join(BAKE_DIR, "submesh_pbr")
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
os.makedirs(BAKE_DIR, exist_ok=True)
os.makedirs(SUB_TEX_DIR, exist_ok=True)
os.makedirs(OUT_DIR, exist_ok=True)

BAKE_RES = 2048


# ---------------------------------------------------------------------------
# Scene & Material Helpers
# ---------------------------------------------------------------------------

def find_cc0_map(asset_id, map_name):
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        p = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(p):
            return p
    raise FileNotFoundError(f"Missing CC0 map {asset_id}/{map_name}")


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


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
    scene.cycles.diffuse_bounces = 0
    scene.cycles.glossy_bounces = 0
    scene.cycles.ao_bounces = 1
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0


def make_empty(name, location=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.08
    obj.location = location
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def make_solid_material(
    name,
    base_color,
    roughness=0.42,
    metallic=0.15,
    emission=None,
    emission_strength=0.0,
    alpha=1.0,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if alpha < 0.99:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else None
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def make_baked_pbr_material(name, albedo_path, normal_path, orm_path, base_tint=(1.0, 1.0, 1.0), normal_strength=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_alb = nodes.new("ShaderNodeTexImage")
    tex_alb.image = load_image(albedo_path, "sRGB")
    if base_tint != (1.0, 1.0, 1.0):
        mul = nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        mul.inputs["B"].default_value = (*base_tint, 1.0)
        links.new(tex_alb.outputs["Color"], mul.inputs["A"])
        links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
    else:
        links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])

    tex_nrm = nodes.new("ShaderNodeTexImage")
    tex_nrm.image = load_image(normal_path, "Non-Color")
    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = normal_strength
    links.new(tex_nrm.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    tex_orm = nodes.new("ShaderNodeTexImage")
    tex_orm.image = load_image(orm_path, "Non-Color")
    sep = nodes.new("ShaderNodeSeparateColor")
    links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    ng_name = "glTF Material Output"
    ng = bpy.data.node_groups.get(ng_name)
    if ng is None:
        ng = bpy.data.node_groups.new(ng_name, "ShaderNodeTree")
        ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gltf_out = nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = ng
    links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    return mat


def prepare_cc0_submesh_textures(tag, cc0_id, tint, rough_mult, rough_bias, metallic_val):
    """Generates calibrated 1024px CC0 albedo/normal/ORM PNGs for shared mechanical sub-meshes."""
    alb_path = os.path.join(SUB_TEX_DIR, f"{tag}_albedo.png")
    nrm_path = os.path.join(SUB_TEX_DIR, f"{tag}_normal.png")
    orm_path = os.path.join(SUB_TEX_DIR, f"{tag}_orm.png")

    RES = 1024
    diff_img = bpy.data.images.load(find_cc0_map(cc0_id, "Diffuse"), check_existing=False)
    diff_img.colorspace_settings.name = "sRGB"
    diff_img.scale(RES, RES)
    arr = np.array(diff_img.pixels[:], dtype=np.float32).reshape((RES, RES, 4))
    bpy.data.images.remove(diff_img)

    # Lift & desaturate metal scans so brushed steel / gunmetal gleams crisply
    rgb = arr[:, :, :3]
    lum = 0.299 * rgb[:, :, 0:1] + 0.587 * rgb[:, :, 1:2] + 0.114 * rgb[:, :, 2:3]
    sat = 0.25 if cc0_id in ("metal_plate_02", "blue_metal_plate") else 0.55
    rgb = lum + (rgb - lum) * sat
    gain = 3.2 if cc0_id == "metal_plate_02" else (4.2 if cc0_id == "blue_metal_plate" else 1.45)
    rgb = np.clip(rgb * gain * np.array(tint, dtype=np.float32), 0.0, 0.96)
    out_alb = np.concatenate([rgb, np.ones((RES, RES, 1), dtype=np.float32)], axis=2)

    img_a = bpy.data.images.new(f"{tag}_alb_tmp", width=RES, height=RES, alpha=False)
    img_a.colorspace_settings.name = "sRGB"
    img_a.pixels.foreach_set(out_alb.ravel())
    img_a.filepath_raw = alb_path
    img_a.file_format = "PNG"
    img_a.save()
    bpy.data.images.remove(img_a)

    nor_img = bpy.data.images.load(find_cc0_map(cc0_id, "nor_gl"), check_existing=False)
    nor_img.colorspace_settings.name = "Non-Color"
    nor_img.scale(RES, RES)
    nor_img.filepath_raw = nrm_path
    nor_img.file_format = "PNG"
    nor_img.save()
    bpy.data.images.remove(nor_img)

    arm_img = bpy.data.images.load(find_cc0_map(cc0_id, "arm"), check_existing=False)
    arm_img.colorspace_settings.name = "Non-Color"
    arm_img.scale(RES, RES)
    arm_arr = np.array(arm_img.pixels[:], dtype=np.float32).reshape((RES, RES, 4))
    bpy.data.images.remove(arm_img)

    ao = np.clip(arm_arr[:, :, 0], 0.30, 1.0)
    rough = np.clip(arm_arr[:, :, 1] * rough_mult + rough_bias, 0.10, 0.95)
    metal = np.full((RES, RES), float(metallic_val), dtype=np.float32)
    orm_arr = np.stack([ao, rough, metal, np.ones((RES, RES), dtype=np.float32)], axis=2)

    img_o = bpy.data.images.new(f"{tag}_orm_tmp", width=RES, height=RES, alpha=False)
    img_o.colorspace_settings.name = "Non-Color"
    img_o.pixels.foreach_set(orm_arr.ravel())
    img_o.filepath_raw = orm_path
    img_o.file_format = "PNG"
    img_o.save()
    bpy.data.images.remove(img_o)

    return alb_path, nrm_path, orm_path


def generate_woven_carbon_textures():
    """Synthesizes crisp 1024x1024 interlocking twill/hex woven carbon-fiber PBR maps (STARCREST-030)."""
    alb_path = os.path.join(SUB_TEX_DIR, "sub_carbon_albedo.png")
    nrm_path = os.path.join(SUB_TEX_DIR, "sub_carbon_normal.png")
    orm_path = os.path.join(SUB_TEX_DIR, "sub_carbon_orm.png")
    if os.path.exists(alb_path) and os.path.exists(nrm_path) and os.path.exists(orm_path):
        return alb_path, nrm_path, orm_path

    RES = 1024
    # 64 repeating 2x2 twill carbon weave cells across 1024px (16px per weave cell -> crisp up close!)
    y_idx, x_idx = np.mgrid[0:RES, 0:RES].astype(np.float32)
    cells = 64.0
    u = (x_idx / RES) * cells
    v = (y_idx / RES) * cells

    # 2x2 twill weave pattern
    iu = np.floor(u).astype(np.int32)
    iv = np.floor(v).astype(np.int32)
    fu = u - iu
    fv = v - iv

    twill = ((iu + iv) % 4) < 2  # True = warp (horizontal fiber), False = weft (vertical fiber)
    # Fiber curvature dome profile across each tow
    warp_h = np.sin(np.clip(fu, 0.0, 1.0) * math.pi) * (0.65 + 0.35 * np.sin(np.clip(fv, 0.0, 1.0) * math.pi))
    weft_h = np.sin(np.clip(fv, 0.0, 1.0) * math.pi) * (0.65 + 0.35 * np.sin(np.clip(fu, 0.0, 1.0) * math.pi))
    height = np.where(twill, warp_h, weft_h)

    # Fine individual carbon micro-filaments inside each tow
    fil_u = 0.06 * np.sin(v * math.pi * 6.0)
    fil_v = 0.06 * np.sin(u * math.pi * 6.0)
    height = np.clip(height + np.where(twill, fil_u, fil_v), 0.0, 1.0)

    # Subtle macro hexagonal ballistic seam grid (8 cells across 1024px)
    hu = (x_idx / RES) * 8.0
    hv = (y_idx / RES) * 8.0
    seam = np.maximum(
        np.exp(-((np.abs(hu - np.round(hu))) * 22.0) ** 2),
        np.exp(-((np.abs(hv - np.round(hv))) * 22.0) ** 2),
    )
    height = np.clip(height * (1.0 - 0.38 * seam), 0.0, 1.0)

    # Albedo: sleek dark graphite-charcoal with directional anisotropic tow contrast
    base_lum = np.where(twill, 0.14 + 0.12 * height, 0.09 + 0.09 * height) * (1.0 - 0.35 * seam)
    alb_r = np.clip(base_lum * 0.94, 0.03, 0.45)
    alb_g = np.clip(base_lum * 0.98, 0.03, 0.48)
    alb_b = np.clip(base_lum * 1.08, 0.04, 0.52)
    alb = np.stack([alb_r, alb_g, alb_b, np.ones((RES, RES), dtype=np.float32)], axis=2)

    img_a = bpy.data.images.new("sub_carbon_alb", width=RES, height=RES, alpha=False)
    img_a.colorspace_settings.name = "sRGB"
    img_a.pixels.foreach_set(alb.astype(np.float32).ravel())
    img_a.filepath_raw = alb_path
    img_a.file_format = "PNG"
    img_a.save()
    bpy.data.images.remove(img_a)

    # Tangent-space OpenGL normal from periodic height derivatives
    dx = (np.roll(height, 1, axis=1) - np.roll(height, -1, axis=1)) * 2.4
    dy = (np.roll(height, 1, axis=0) - np.roll(height, -1, axis=0)) * 2.4
    inv_len = 1.0 / np.sqrt(dx * dx + dy * dy + 1.0)
    nx = np.clip(dx * inv_len * 0.5 + 0.5, 0.0, 1.0)
    ny = np.clip(dy * inv_len * 0.5 + 0.5, 0.0, 1.0)
    nz = np.clip(inv_len * 0.5 + 0.5, 0.5, 1.0)
    nrm = np.stack([nx, ny, nz, np.ones((RES, RES), dtype=np.float32)], axis=2)

    img_n = bpy.data.images.new("sub_carbon_nrm", width=RES, height=RES, alpha=False)
    img_n.colorspace_settings.name = "Non-Color"
    img_n.pixels.foreach_set(nrm.astype(np.float32).ravel())
    img_n.filepath_raw = nrm_path
    img_n.file_format = "PNG"
    img_n.save()
    bpy.data.images.remove(img_n)

    # ORM: deep crevice AO, glossy resin coat roughness (0.28..0.52), subtle carbon sheen metalness (0.18)
    ao = np.clip(0.55 + 0.45 * height - 0.25 * seam, 0.22, 1.0)
    rough = np.clip(np.where(twill, 0.30, 0.44) + (1.0 - height) * 0.14 + seam * 0.22, 0.22, 0.78)
    metal = np.full((RES, RES), 0.18, dtype=np.float32)
    orm = np.stack([ao, rough, metal, np.ones((RES, RES), dtype=np.float32)], axis=2)

    img_o = bpy.data.images.new("sub_carbon_orm", width=RES, height=RES, alpha=False)
    img_o.colorspace_settings.name = "Non-Color"
    img_o.pixels.foreach_set(orm.astype(np.float32).ravel())
    img_o.filepath_raw = orm_path
    img_o.file_format = "PNG"
    img_o.save()
    bpy.data.images.remove(img_o)

    print("  [GEN] 1024x1024 Woven Carbon-Fiber PBR maps -> assets_raw/hero_bakes/submesh_pbr/sub_carbon_*.png")
    return alb_path, nrm_path, orm_path


def make_cc0_submesh_material(name, tag, cc0_id, tint, rough_mult=0.85, rough_bias=0.04, metallic=0.88, normal_strength=0.95):
    if tag == "sub_carbon":
        alb_p, nrm_p, orm_p = generate_woven_carbon_textures()
    else:
        alb_p, nrm_p, orm_p = prepare_cc0_submesh_textures(tag, cc0_id, tint, rough_mult, rough_bias, metallic)
    return make_baked_pbr_material(name, alb_p, nrm_p, orm_p, normal_strength=normal_strength)


# ---------------------------------------------------------------------------
# Hard-Surface BMesh Primitives & Cycles 2K Armor/Chassis PBR Baker
# ---------------------------------------------------------------------------

def bm_box(bm, sx, sy, sz, center=(0, 0, 0), rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    return ret["verts"]


def bm_taper_box(bm, bx, by, tx, ty, h, center=(0, 0, 0), rot=(0, 0, 0)):
    """Trapezoidal armored prism centered at `center`, extending -h/2..+h/2 along local Z."""
    hx0, hy0 = bx * 0.5, by * 0.5
    hx1, hy1 = tx * 0.5, ty * 0.5
    hz = h * 0.5
    coords = [
        (-hx0, -hy0, -hz), (hx0, -hy0, -hz), (hx0, hy0, -hz), (-hx0, hy0, -hz),
        (-hx1, -hy1,  hz), (hx1, -hy1,  hz), (hx1, hy1,  hz), (-hx1, hy1,  hz),
    ]
    verts = [bm.verts.new(c) for c in coords]
    faces = [
        (0, 3, 2, 1), (4, 5, 6, 7),
        (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
    ]
    for f in faces:
        bm.faces.new([verts[i] for i in f])
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m, verts=verts)
    return verts


def bm_cyl(bm, r1, r2, depth, segs=16, center=(0, 0, 0), rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    ret = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=m)
    return ret["verts"]


def bm_sphere(bm, radius, segs=14, rings=10, center=(0, 0, 0), scale=(1, 1, 1), rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    ret = bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius, matrix=m)
    return ret["verts"]


def bm_capsule(bm, r, length, segs=12, center=(0, 0, 0), rot=(0, 0, 0)):
    """Rounded limb/joint capsule along local Z."""
    half = max(0.005, (length - 2.0 * r) * 0.5)
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    v1 = bm_cyl(bm, r, r, half * 2.0, segs=segs)
    v2 = bm_sphere(bm, r, segs=segs, rings=6, center=(0, 0, half))
    v3 = bm_sphere(bm, r, segs=segs, rings=6, center=(0, 0, -half))
    all_v = list(v1) + list(v2) + list(v3)
    bmesh.ops.transform(bm, matrix=m, verts=all_v)
    return all_v


def create_detail_mesh(bm, name, mat, parent=None, bevel=0.0, bevel_segs=1, uv_scale=3.4, smooth=True):
    """Creates a clean hard-surface mesh with bevels, metric box UVs, and triangulation."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=bevel_segs, affect="EDGES", clamp_overlap=True)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * uv_scale, co.y * uv_scale
            elif ax >= ay:
                u, v = co.y * uv_scale, co.z * uv_scale
            else:
                u, v = co.x * uv_scale, co.z * uv_scale
            loop[uv_layer].uv = (u, v)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    for p in mesh.polygons:
        p.use_smooth = smooth
    mod = obj.modifiers.new("Triangulate", "TRIANGULATE")
    mod.quad_method = "FIXED"
    mod.keep_custom_normals = True
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def build_cycles_armor_bake_material(style):
    """Builds a rich Cycles procedural + CC0 aerospace armor shader for 2K self-baking."""
    mat = bpy.data.materials.new(name=f"BakeSrc_{style}")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nodes.new("ShaderNodeTexCoord")
    geom = nodes.new("ShaderNodeNewGeometry")

    if style == "trooper":
        cc0_a, cc0_b = "metal_plate_02", "blue_metal_plate"
        tint_a = (0.86, 0.90, 0.96, 1.0)
        tint_b = (0.58, 0.66, 0.78, 1.0)
        lin_a, lin_b = 3.6, 4.4
        uv_s = 2.6
        metal_val = 0.72
        rough_base = 0.28
        edge_col = (0.94, 0.97, 1.0, 1.0)
        edge_strength = 0.56
    elif style == "weapon_discus":
        cc0_a, cc0_b = "blue_metal_plate", "metal_plate_02"
        tint_a = (0.68, 0.78, 0.90, 1.0)
        tint_b = (0.88, 0.92, 0.98, 1.0)
        lin_a, lin_b = 4.6, 3.8
        uv_s = 3.8
        metal_val = 0.86
        rough_base = 0.24
        edge_col = (0.95, 0.98, 1.0, 1.0)
        edge_strength = 0.62
    elif style == "weapon_chaingun":
        cc0_a, cc0_b = "metal_plate_02", "blue_metal_plate"
        tint_a = (0.48, 0.52, 0.58, 1.0)
        tint_b = (0.64, 0.68, 0.74, 1.0)
        lin_a, lin_b = 3.2, 3.6
        uv_s = 4.0
        metal_val = 0.90
        rough_base = 0.30
        edge_col = (0.88, 0.92, 0.96, 1.0)
        edge_strength = 0.65
    else:  # weapon_grenade
        cc0_a, cc0_b = "metal_plate_02", "blue_metal_plate"
        tint_a = (0.56, 0.60, 0.54, 1.0)
        tint_b = (0.72, 0.76, 0.80, 1.0)
        lin_a, lin_b = 3.4, 3.8
        uv_s = 3.8
        metal_val = 0.82
        rough_base = 0.32
        edge_col = (0.90, 0.93, 0.95, 1.0)
        edge_strength = 0.58

    def add_cc0(cid, scale, tint, gain):
        mp = nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (scale, scale, scale)
        links.new(tc.outputs["Object"], mp.inputs["Vector"])

        d = nodes.new("ShaderNodeTexImage")
        d.image = load_image(find_cc0_map(cid, "Diffuse"), "sRGB")
        d.projection = "BOX"
        d.projection_blend = 0.2
        links.new(mp.outputs["Vector"], d.inputs["Vector"])

        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.20
        links.new(d.outputs["Color"], hsv.inputs["Color"])

        vm = nodes.new("ShaderNodeVectorMath")
        vm.operation = "MULTIPLY"
        vm.inputs[1].default_value = (tint[0] * gain, tint[1] * gain, tint[2] * gain)
        links.new(hsv.outputs["Color"], vm.inputs[0])

        arm = nodes.new("ShaderNodeTexImage")
        arm.image = load_image(find_cc0_map(cid, "arm"), "Non-Color")
        arm.projection = "BOX"
        arm.projection_blend = 0.2
        links.new(mp.outputs["Vector"], arm.inputs["Vector"])
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(arm.outputs["Color"], sep.inputs["Color"])

        nor = nodes.new("ShaderNodeTexImage")
        nor.image = load_image(find_cc0_map(cid, "nor_gl"), "Non-Color")
        nor.projection = "BOX"
        nor.projection_blend = 0.2
        links.new(mp.outputs["Vector"], nor.inputs["Vector"])

        return vm.outputs["Vector"], sep.outputs["Green"], nor.outputs["Color"]

    col_a, r_a, n_a = add_cc0(cc0_a, uv_s, tint_a, lin_a)
    col_b, r_b, n_b = add_cc0(cc0_b, uv_s * 1.15, tint_b, lin_b)

    # Spatial zone blend (top/upper accents vs lower plates)
    sep_xyz = nodes.new("ShaderNodeSeparateXYZ")
    links.new(tc.outputs["Object"], sep_xyz.inputs["Vector"])
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 6.5
    noise.inputs["Detail"].default_value = 4.0
    links.new(tc.outputs["Object"], noise.inputs["Vector"])

    zone_mix = nodes.new("ShaderNodeMath")
    zone_mix.operation = "MULTIPLY_ADD"
    zone_mix.inputs[1].default_value = 0.45
    zone_mix.inputs[2].default_value = 0.25
    zone_mix.use_clamp = True
    links.new(noise.outputs["Fac"], zone_mix.inputs[0])

    mix_col = nodes.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    links.new(zone_mix.outputs["Value"], mix_col.inputs["Factor"])
    links.new(col_a, mix_col.inputs["A"])
    links.new(col_b, mix_col.inputs["B"])

    # Sharp metallic chamfer edge-wear from Geometry Pointiness
    edge_ramp = nodes.new("ShaderNodeValToRGB")
    edge_ramp.color_ramp.elements[0].position = 0.512
    edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    edge_ramp.color_ramp.elements[1].position = 0.555
    edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

    edge_mul = nodes.new("ShaderNodeMath")
    edge_mul.operation = "MULTIPLY"
    edge_mul.inputs[1].default_value = edge_strength
    links.new(edge_ramp.outputs["Color"], edge_mul.inputs[0])

    mix_edge = nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    mix_edge.inputs["B"].default_value = edge_col
    links.new(edge_mul.outputs["Value"], mix_edge.inputs["Factor"])
    links.new(mix_col.outputs["Result"], mix_edge.inputs["A"])

    # AO crevice grime darkening
    ao_node = nodes.new("ShaderNodeAmbientOcclusion")
    ao_node.samples = 8
    ao_node.inputs["Distance"].default_value = 0.28
    ao_ramp = nodes.new("ShaderNodeMapRange")
    ao_ramp.inputs["From Min"].default_value = 0.20
    ao_ramp.inputs["From Max"].default_value = 0.95
    ao_ramp.inputs["To Min"].default_value = 0.48
    ao_ramp.inputs["To Max"].default_value = 1.04
    ao_ramp.clamp = True
    links.new(ao_node.outputs["AO"], ao_ramp.inputs["Value"])

    col_final = nodes.new("ShaderNodeMix")
    col_final.data_type = "RGBA"
    col_final.blend_type = "MULTIPLY"
    col_final.inputs["Factor"].default_value = 1.0
    links.new(mix_edge.outputs["Result"], col_final.inputs["A"])
    links.new(ao_ramp.outputs["Result"], col_final.inputs["B"])
    links.new(col_final.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: base CC0 roughness minus polished edge-wear
    r_blend = nodes.new("ShaderNodeMix")
    r_blend.data_type = "FLOAT"
    links.new(zone_mix.outputs["Value"], r_blend.inputs["Factor"])
    links.new(r_a, r_blend.inputs["A"])
    links.new(r_b, r_blend.inputs["B"])

    r_cal = nodes.new("ShaderNodeMath")
    r_cal.operation = "MULTIPLY_ADD"
    r_cal.inputs[1].default_value = 0.55
    r_cal.inputs[2].default_value = rough_base
    r_cal.use_clamp = True
    links.new(r_blend.outputs["Result"], r_cal.inputs[0])

    r_edge = nodes.new("ShaderNodeMath")
    r_edge.operation = "SUBTRACT"
    r_edge.use_clamp = True
    links.new(r_cal.outputs["Value"], r_edge.inputs[0])
    e_r = nodes.new("ShaderNodeMath")
    e_r.operation = "MULTIPLY"
    e_r.inputs[1].default_value = 0.16
    links.new(edge_mul.outputs["Value"], e_r.inputs[0])
    links.new(e_r.outputs["Value"], r_edge.inputs[1])
    links.new(r_edge.outputs["Value"], bsdf.inputs["Roughness"])

    # Metallic: high satin metal + even higher on worn edges
    m_edge = nodes.new("ShaderNodeMath")
    m_edge.operation = "ADD"
    m_edge.use_clamp = True
    m_edge.inputs[0].default_value = metal_val
    m_add = nodes.new("ShaderNodeMath")
    m_add.operation = "MULTIPLY"
    m_add.inputs[1].default_value = 0.18
    links.new(edge_mul.outputs["Value"], m_add.inputs[0])
    links.new(m_add.outputs["Value"], m_edge.inputs[1])
    links.new(m_edge.outputs["Value"], bsdf.inputs["Metallic"])

    # Crisp surface micro-normal from CC0 brushed steel
    n_mix = nodes.new("ShaderNodeMix")
    n_mix.data_type = "RGBA"
    links.new(zone_mix.outputs["Value"], n_mix.inputs["Factor"])
    links.new(n_a, n_mix.inputs["A"])
    links.new(n_b, n_mix.inputs["B"])

    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.65
    links.new(n_mix.outputs["Result"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat, col_final.outputs["Result"], m_edge.outputs["Value"]


def unwrap_and_bake_objects_2k(objs, prefix, style):
    """
    Jointly UV-packs a list of hard-surface mesh objects onto a single crisp 2048x2048 UV atlas,
    then self-bakes Cycles EMIT BaseColor, Tangent Normal, and packed ORM (AO/Rough/Metal).
    """
    t0 = time.time()
    # Select all target objects and Smart-UV pack together so their UVs never overlap
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.015, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    bake_mat, bc_sock, metal_sock = build_cycles_armor_bake_material(style)
    nt = bake_mat.node_tree
    nodes = nt.nodes
    links = nt.links
    out_n = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
    bsdf_n = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    tex_node = nodes.new("ShaderNodeTexImage")
    nodes.active = tex_node

    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(bake_mat)

    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = False
    bake.margin = 12
    bake.use_clear = True

    alb_path = os.path.join(BAKE_DIR, f"{prefix}_albedo.png")
    nrm_path = os.path.join(BAKE_DIR, f"{prefix}_normal.png")
    orm_path = os.path.join(BAKE_DIR, f"{prefix}_orm.png")

    def run_pass(bake_type, name, colorspace, samples=2, out_path=None):
        bpy.context.scene.cycles.samples = samples
        img = bpy.data.images.new(name, width=BAKE_RES, height=BAKE_RES, alpha=False)
        img.colorspace_settings.name = colorspace
        tex_node.image = img
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        if bake_type == "NORMAL":
            bake.normal_space = "TANGENT"
            bake.normal_r = "POS_X"
            bake.normal_g = "POS_Y"
            bake.normal_b = "POS_Z"
        bpy.ops.object.bake(type=bake_type)
        if out_path:
            img.filepath_raw = out_path
            img.file_format = "PNG"
            img.save()
        return img

    # 1. BaseColor via EMIT (avoids (1 - metallic) darkening!)
    emit_bc = nodes.new("ShaderNodeEmission")
    links.new(bc_sock, emit_bc.inputs["Color"])
    links.new(emit_bc.outputs["Emission"], out_n.inputs["Surface"])
    run_pass("EMIT", f"{prefix}_alb", "sRGB", samples=2, out_path=alb_path)
    links.new(bsdf_n.outputs["BSDF"], out_n.inputs["Surface"])
    nodes.remove(emit_bc)

    # 2. Tangent Normal
    run_pass("NORMAL", f"{prefix}_nrm", "Non-Color", samples=1, out_path=nrm_path)

    # 3. AO + Roughness + Metallic -> Packed ORM
    img_ao = run_pass("AO", f"{prefix}_ao", "Non-Color", samples=6)
    img_rough = run_pass("ROUGHNESS", f"{prefix}_rough", "Non-Color", samples=1)

    emit_m = nodes.new("ShaderNodeEmission")
    links.new(metal_sock, emit_m.inputs["Color"])
    links.new(emit_m.outputs["Emission"], out_n.inputs["Surface"])
    img_metal = run_pass("EMIT", f"{prefix}_metal", "Non-Color", samples=1)
    links.new(bsdf_n.outputs["BSDF"], out_n.inputs["Surface"])
    nodes.remove(emit_m)

    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    r_arr = np.array(img_rough.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    m_arr = np.array(img_metal.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    orm = np.stack([
        np.clip(ao_arr, 0.22, 1.0),
        np.clip(r_arr, 0.08, 0.96),
        np.clip(m_arr, 0.0, 1.0),
        np.ones((BAKE_RES, BAKE_RES), dtype=np.float32),
    ], axis=2)

    img_orm = bpy.data.images.new(f"{prefix}_orm", width=BAKE_RES, height=BAKE_RES, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm.ravel())
    img_orm.filepath_raw = orm_path
    img_orm.file_format = "PNG"
    img_orm.save()

    for tmp in (img_ao, img_rough, img_metal, img_orm):
        bpy.data.images.remove(tmp)

    print(f"  [BAKE] 2K Cycles PBR ({prefix}, {len(objs)} parts) finished in {time.time() - t0:.1f}s")
    return alb_path, nrm_path, orm_path


def export_glb(filename, required_nodes=None, max_tris=None, expected_y_range=None, export_skins=False):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()

    min_v = [1e9, 1e9, 1e9]
    max_v = [-1e9, -1e9, -1e9]
    tris = 0
    nodes = set()
    mats = set()

    for obj in bpy.context.scene.objects:
        nodes.add(obj.name)
        if obj.type == "ARMATURE":
            for b in obj.data.bones:
                nodes.add(b.name)
        if obj.type != "MESH":
            continue
        mw = obj.matrix_world
        for m in obj.data.materials:
            if m:
                mats.add(m.name)
        for p in obj.data.polygons:
            tris += len(p.vertices) - 2
        for v in obj.data.vertices:
            w = mw @ v.co
            gx, gy, gz = w.x, w.z, -w.y
            min_v[0] = min(min_v[0], gx)
            min_v[1] = min(min_v[1], gy)
            min_v[2] = min(min_v[2], gz)
            max_v[0] = max(max_v[0], gx)
            max_v[1] = max(max_v[1], gy)
            max_v[2] = max(max_v[2], gz)

    if required_nodes:
        missing = [n for n in required_nodes if n not in nodes]
        assert not missing, f"{filename} missing required nodes: {missing}"
    if max_tris is not None:
        assert tris <= max_tris, f"{filename} exceeded triangle budget: {tris} > {max_tris}"
    if expected_y_range is not None:
        lo, hi = expected_y_range
        assert abs(min_v[1] - lo) <= 0.08 and abs(max_v[1] - hi) <= 0.08, (
            f"{filename} Y bounds [{min_v[1]:.2f}, {max_v[1]:.2f}] outside expected [{lo}, {hi}]"
        )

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
    print(
        f"  [GLB] {filename:<22} | {tris:5d} tris | {kb:7.1f} KB | "
        f"size=({dx:5.2f}, {dy:5.2f}, {dz:5.2f}) | Y:[{min_v[1]:5.2f}, {max_v[1]:5.2f}] | mats={sorted(mats)}"
    )


# ---------------------------------------------------------------------------
# 1. Hard-Surface Articulated Sci-Fi Exo-Trooper (19-Node Rig) — STARCREST-026
# ---------------------------------------------------------------------------

def process_trooper():
    print("\n=== Building Hero: trooper.glb + trooper_lod1.glb (v6 19-Node Hard-Surface Exo-Trooper) ===")
    reset_scene()

    # Materials (placeholder armor_mat replaced after 2K Cycles bake)
    armor_placeholder = make_solid_material("TeamArmorTemp", (0.78, 0.82, 0.88), roughness=0.30, metallic=0.72)
    carbon_mat = make_cc0_submesh_material("CarbonUndersuit", "sub_carbon", None, (1, 1, 1), normal_strength=1.0)
    titanium_mat = make_cc0_submesh_material(
        "BrushedTitanium", "sub_titanium", "metal_plate_02",
        tint=(0.94, 0.98, 1.04), rough_mult=0.62, rough_bias=0.02, metallic=0.92, normal_strength=0.95
    )
    visor_mat = make_solid_material(
        "VisorGlow", (0.20, 0.90, 1.0), roughness=0.05, metallic=0.45,
        emission=(0.25, 0.95, 1.0), emission_strength=2.3
    )
    accent_mat = make_solid_material(
        "TeamAccent", (0.30, 0.92, 1.0), roughness=0.18, metallic=0.40,
        emission=(0.35, 1.25, 1.60), emission_strength=2.2
    )
    comms_mat = make_solid_material(
        "CommsGlow", (0.25, 0.95, 1.0), roughness=0.14, metallic=0.30,
        emission=(0.30, 1.60, 2.0), emission_strength=2.6
    )

    # Exact 19-Node Kinematic Hierarchy (Blender +Z up, +Y forward -> glTF +Y up, -Z forward)
    root = make_empty("TrooperRoot", (0, 0, 0))
    hips = make_empty("Hips", (0, 0, 0.96), parent=root)
    spine = make_empty("Spine", (0, 0, 0.14), parent=hips)
    chest = make_empty("Chest", (0, 0, 0.24), parent=spine)
    neck = make_empty("Neck", (0, 0.01, 0.30), parent=chest)
    head = make_empty("Head", (0, 0.01, 0.09), parent=neck)

    jetpack = make_empty("Jetpack", (0, -0.22, 0.08), parent=chest)
    wing_l = make_empty("WingL", (-0.18, -0.06, 0.12), parent=jetpack)
    wing_r = make_empty("WingR", ( 0.18, -0.06, 0.12), parent=jetpack)
    nozzle_l = make_empty("NozzleL", (-0.14, -0.05, -0.26), parent=jetpack)
    nozzle_r = make_empty("NozzleR", ( 0.14, -0.05, -0.26), parent=jetpack)

    shoulder_l = make_empty("ShoulderL", (-0.27, 0.0, 0.22), parent=chest)
    elbow_l = make_empty("ElbowL", (0.0, 0.0, -0.28), parent=shoulder_l)
    shoulder_r = make_empty("ShoulderR", ( 0.27, 0.0, 0.22), parent=chest)
    elbow_r = make_empty("ElbowR", (0.0, 0.0, -0.28), parent=shoulder_r)
    weapon_mount = make_empty("WeaponMount", (0.02, 0.08, -0.24), parent=elbow_r)

    hip_l = make_empty("HipL", (-0.13, 0.0, -0.04), parent=hips)
    knee_l = make_empty("KneeL", (0.0, 0.01, -0.42), parent=hip_l)
    ankle_l = make_empty("AnkleL", (0.0, 0.02, -0.40), parent=knee_l)

    hip_r = make_empty("HipR", ( 0.13, 0.0, -0.04), parent=hips)
    knee_r = make_empty("KneeR", (0.0, 0.01, -0.42), parent=hip_r)
    ankle_r = make_empty("AnkleR", (0.0, 0.02, -0.40), parent=knee_r)

    armor_objs = []

    # --- HIPS: Pelvis armor, hip tassets, tactical belt, cryo-cells ---
    bm = bmesh.new()
    bm_taper_box(bm, 0.34, 0.24, 0.38, 0.26, 0.18, center=(0, 0.0, 0.01))
    bm_taper_box(bm, 0.15, 0.22, 0.19, 0.25, 0.16, center=(0, 0.03, -0.05))  # codpiece
    for sgn in (-1.0, 1.0):
        # Side hip armor tassets
        bm_taper_box(bm, 0.06, 0.18, 0.08, 0.20, 0.18, center=(sgn * 0.20, 0.0, -0.02), rot=(0, sgn * 0.16, 0))
    armor_objs.append(create_detail_mesh(bm, "HipsArmor", armor_placeholder, parent=hips, bevel=0.014, smooth=False))

    bm = bmesh.new()
    bm_sphere(bm, 0.145, segs=12, rings=8, center=(0, 0, 0.04), scale=(1.15, 0.88, 0.85))
    bm_box(bm, 0.39, 0.27, 0.055, center=(0, 0, 0.095))
    create_detail_mesh(bm, "HipsCarbonBelt", carbon_mat, parent=hips, bevel=0.008, uv_scale=4.5)

    bm = bmesh.new()
    bm_box(bm, 0.11, 0.045, 0.068, center=(0, 0.14, 0.095))  # belt buckle
    for sgn in (-1.0, 1.0):
        bm_cyl(bm, 0.024, 0.024, 0.09, segs=10, center=(sgn * 0.15, 0.11, 0.095))  # cryo-cells
        bm_cyl(bm, 0.024, 0.024, 0.09, segs=10, center=(sgn * 0.14, -0.11, 0.095))
    armor_objs.append(create_detail_mesh(bm, "HipsHardware", armor_placeholder, parent=hips, bevel=0.004, smooth=False))

    # --- SPINE: Segmented ballistic ab flex-plates + carbon core ---
    bm = bmesh.new()
    for iz, (w, d) in enumerate([(0.30, 0.22), (0.33, 0.24), (0.36, 0.25)]):
        bm_taper_box(bm, w, d, w * 1.04, d * 1.02, 0.065, center=(0, 0.02, 0.03 + iz * 0.075))
    armor_objs.append(create_detail_mesh(bm, "SpineArmor", armor_placeholder, parent=spine, bevel=0.010, smooth=False))

    bm = bmesh.new()
    bm_cyl(bm, 0.135, 0.150, 0.28, segs=14, center=(0, 0, 0.11))
    create_detail_mesh(bm, "SpineCarbonCore", carbon_mat, parent=spine, uv_scale=4.8)

    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_cyl(bm, 0.018, 0.018, 0.22, segs=8, center=(sgn * 0.08, -0.12, 0.11))  # dorsal spine pistons
    armor_objs.append(create_detail_mesh(bm, "SpinePistons", armor_placeholder, parent=spine, smooth=False))

    # --- CHEST: Heroic V-taper angular pectoral plates, gorget collar, arc core ---
    bm = bmesh.new()
    bm_taper_box(bm, 0.36, 0.26, 0.48, 0.30, 0.30, center=(0, 0.01, 0.14))
    # Angled pectoral plates (L/R)
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.19, 0.10, 0.22, 0.08, 0.18, center=(sgn * 0.115, 0.145, 0.16), rot=(-0.18, 0, -sgn * 0.22))
        # Collarbone shoulder straps
        bm_box(bm, 0.10, 0.22, 0.06, center=(sgn * 0.17, 0.0, 0.29), rot=(0.12, -sgn * 0.18, 0))
        # Lateral rib guards
        bm_box(bm, 0.06, 0.20, 0.20, center=(sgn * 0.23, 0.0, 0.12), rot=(0, -sgn * 0.14, 0))
    # Armored high gorget collar framing neck
    bm_taper_box(bm, 0.26, 0.22, 0.24, 0.20, 0.08, center=(0, -0.01, 0.31))
    # Dorsal backplate housing
    bm_taper_box(bm, 0.32, 0.10, 0.38, 0.12, 0.26, center=(0, -0.13, 0.15))
    armor_objs.append(create_detail_mesh(bm, "ChestArmor", armor_placeholder, parent=chest, bevel=0.014, smooth=False))

    bm = bmesh.new()
    bm_sphere(bm, 0.12, segs=12, rings=8, center=(0, 0.0, 0.28), scale=(1.2, 1.0, 0.6))
    bm.free()

    bm = bmesh.new()
    # Glowing hexagonal/angular chest arc core + dorsal vent strips
    bm_cyl(bm, 0.052, 0.042, 0.032, segs=6, center=(0, 0.192, 0.175), rot=(math.pi / 2, 0, 0))
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.095, 0.018, 0.022, center=(sgn * 0.125, 0.185, 0.23), rot=(0, 0, -sgn * 0.24))
    create_detail_mesh(bm, "ChestArcCore", accent_mat, parent=chest, bevel=0.004)

    # --- NECK & HEAD: Carbon neck seal + sculpted tactical helmet + panoramic HUD visor + comms beacon ---
    bm = bmesh.new()
    bm_cyl(bm, 0.072, 0.066, 0.11, segs=14, center=(0, 0, 0.045))
    create_detail_mesh(bm, "NeckCarbonSeal", carbon_mat, parent=neck, uv_scale=5.5)

    bm = bmesh.new()
    # Main helmet cranium shell (angular heroic sci-fi proportions)
    bm_taper_box(bm, 0.215, 0.255, 0.185, 0.230, 0.16, center=(0, -0.01, 0.155))
    # Armored brow visor hood overhanging the panoramic visor
    bm_taper_box(bm, 0.210, 0.12, 0.175, 0.09, 0.065, center=(0, 0.085, 0.205), rot=(0.24, 0, 0))
    # Top dorsal helmet crest ridge
    bm_taper_box(bm, 0.065, 0.24, 0.042, 0.20, 0.045, center=(0, -0.01, 0.242))
    # Angled mandible / jaw armor plates
    bm_taper_box(bm, 0.185, 0.19, 0.215, 0.23, 0.085, center=(0, 0.018, 0.052))
    bm_taper_box(bm, 0.110, 0.08, 0.130, 0.09, 0.065, center=(0, 0.105, 0.048), rot=(-0.22, 0, 0))
    # Side ear comms pods
    for sgn in (-1.0, 1.0):
        bm_cyl(bm, 0.048, 0.042, 0.048, segs=10, center=(sgn * 0.115, -0.01, 0.115), rot=(0, math.pi / 2, 0))
    armor_objs.append(create_detail_mesh(bm, "HeadArmor", armor_placeholder, parent=head, bevel=0.012, smooth=False))

    # Chin breather grille & side vent bars (BrushedTitanium)
    bm = bmesh.new()
    bm_box(bm, 0.068, 0.036, 0.042, center=(0, 0.140, 0.042), rot=(-0.20, 0, 0))
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.025, 0.055, 0.035, center=(sgn * 0.082, 0.095, 0.055), rot=(0, 0, sgn * 0.35))
    armor_objs.append(create_detail_mesh(bm, "HelmetBreather", armor_placeholder, parent=head, bevel=0.003, smooth=False))

    # Swept panoramic iridescent HUD visor (exact required node name: HelmetVisor)
    bm = bmesh.new()
    bm_sphere(bm, 0.122, segs=18, rings=10, center=(0, 0.062, 0.132), scale=(0.92, 0.68, 0.56))
    create_detail_mesh(bm, "HelmetVisor", visor_mat, parent=head, smooth=True)

    # Ear tactical antenna + glowing speaking comms LED (exact required node name: CommsBeacon)
    comms_beacon = make_empty("CommsBeacon", (0.128, -0.015, 0.135), parent=head)
    bm = bmesh.new()
    bm_cyl(bm, 0.008, 0.005, 0.16, segs=8, center=(0.012, -0.01, 0.075), rot=(-0.18, 0.08, 0))
    create_detail_mesh(bm, "CommsAntenna", titanium_mat, parent=comms_beacon, uv_scale=6.0)
    bm = bmesh.new()
    bm_sphere(bm, 0.018, segs=10, rings=8, center=(0.014, 0.012, 0.0))
    bm_sphere(bm, 0.012, segs=8, rings=6, center=(0.018, -0.022, 0.155))
    create_detail_mesh(bm, "CommsBeaconLed", comms_mat, parent=comms_beacon, smooth=True)

    # --- JETPACK: Sculpted twin-pod aero jetpack + articulated aero wings + machined nozzles ---
    bm = bmesh.new()
    bm_taper_box(bm, 0.32, 0.18, 0.36, 0.20, 0.36, center=(0, 0.0, 0.02))
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.13, 0.17, 0.15, 0.20, 0.38, center=(sgn * 0.135, -0.04, 0.01))
        # Upper intake cowlings
        bm_taper_box(bm, 0.12, 0.14, 0.09, 0.10, 0.10, center=(sgn * 0.135, -0.03, 0.23), rot=(-0.20, 0, 0))
    armor_objs.append(create_detail_mesh(bm, "JetpackArmor", armor_placeholder, parent=jetpack, bevel=0.012, smooth=False))

    bm = bmesh.new()
    bm_box(bm, 0.055, 0.045, 0.26, center=(0, -0.105, 0.03))
    create_detail_mesh(bm, "JetpackPlasmaSpine", accent_mat, parent=jetpack, bevel=0.005)

    # Articulated aero thruster wings (WingL / WingR)
    for wing_node, sgn in ((wing_l, -1.0), (wing_r, 1.0)):
        bm = bmesh.new()
        bm_taper_box(bm, 0.26, 0.045, 0.16, 0.030, 0.18, center=(sgn * 0.11, -0.03, 0.02), rot=(0.15, -sgn * 0.45, sgn * 0.25))
        armor_objs.append(create_detail_mesh(bm, f"{wing_node.name}Armor", armor_placeholder, parent=wing_node, bevel=0.008, smooth=False))
        bm = bmesh.new()
        bm_box(bm, 0.18, 0.018, 0.024, center=(sgn * 0.13, -0.05, 0.03), rot=(0.15, -sgn * 0.45, sgn * 0.25))
        bm.free()

    # Machined titanium thruster nozzle bells (NozzleL / NozzleR)
    for noz, tag in ((nozzle_l, "L"), (nozzle_r, "R")):
        bm = bmesh.new()
        bm_cyl(bm, 0.078, 0.052, 0.15, segs=14, center=(0, 0, -0.02))
        bm_cyl(bm, 0.066, 0.066, 0.035, segs=14, center=(0, 0, 0.06))
        create_detail_mesh(bm, f"ThrusterBell{tag}", titanium_mat, parent=noz, bevel=0.004, uv_scale=5.0)

    # --- ARMS: ShoulderL/R (pauldron + bicep) -> ElbowL/R (forearm + gauntlet) ---
    for sh_node, el_node, sgn, tag in ((shoulder_l, elbow_l, -1.0, "L"), (shoulder_r, elbow_r, 1.0, "R")):
        # Ball-joint carbon shoulder seal (zero gap at extreme rotation!)
        bm = bmesh.new()
        bm_sphere(bm, 0.086, segs=12, rings=8, center=(0, 0, 0.0))
        bm_cyl(bm, 0.062, 0.056, 0.26, segs=12, center=(0, 0, -0.14))
        create_detail_mesh(bm, f"ShoulderCarbon{tag}", carbon_mat, parent=sh_node, uv_scale=5.0)

        # Layered angled sci-fi pauldron + armored bicep cuff
        bm = bmesh.new()
        bm_taper_box(bm, 0.19, 0.21, 0.14, 0.16, 0.16, center=(sgn * 0.045, 0.0, 0.025), rot=(0, sgn * 0.34, 0))
        bm_taper_box(bm, 0.14, 0.16, 0.10, 0.12, 0.07, center=(sgn * 0.055, 0.0, 0.095), rot=(0, sgn * 0.45, 0))
        bm_taper_box(bm, 0.125, 0.135, 0.135, 0.145, 0.17, center=(sgn * 0.008, 0.0, -0.155))
        armor_objs.append(create_detail_mesh(bm, f"ShoulderArmor{tag}", armor_placeholder, parent=sh_node, bevel=0.010, smooth=False))

        bm = bmesh.new()
        bm_box(bm, 0.022, 0.11, 0.026, center=(sgn * 0.135, 0.0, 0.03), rot=(0, sgn * 0.34, 0))
        bm.free()

        # Elbow ball-joint carbon seal + forearm undersuit
        bm = bmesh.new()
        bm_sphere(bm, 0.062, segs=10, rings=8, center=(0, 0, 0.0))
        bm_cyl(bm, 0.052, 0.044, 0.24, segs=10, center=(0, 0, -0.12))
        create_detail_mesh(bm, f"ElbowCarbon{tag}", carbon_mat, parent=el_node, uv_scale=5.2)

        # Forearm vambrace + armored gauntlet + hand
        bm = bmesh.new()
        bm_taper_box(bm, 0.105, 0.115, 0.125, 0.135, 0.21, center=(0, 0.005, -0.125))
        bm_taper_box(bm, 0.088, 0.105, 0.098, 0.112, 0.095, center=(0, 0.010, -0.265))
        armor_objs.append(create_detail_mesh(bm, f"ForearmArmor{tag}", armor_placeholder, parent=el_node, bevel=0.008, smooth=False))

        # Holographic tactical wrist-pad on left forearm
        if tag == "L":
            bm = bmesh.new()
            bm_box(bm, 0.058, 0.095, 0.016, center=(-0.056, 0.01, -0.13), rot=(0, 0.22, 0))
            create_detail_mesh(bm, "WristHoloPad", accent_mat, parent=el_node)

    # --- LEGS: HipL/R -> KneeL/R -> AnkleL/R (with ski mag-rails flush at z = 0.0) ---
    for hip_node, knee_node, ankle_node, sgn, tag in (
        (hip_l, knee_l, ankle_l, -1.0, "L"),
        (hip_r, knee_r, ankle_r, 1.0, "R"),
    ):
        # Hip ball joint + thigh carbon undersuit
        bm = bmesh.new()
        bm_sphere(bm, 0.095, segs=12, rings=8, center=(0, 0, 0.0))
        bm_cyl(bm, 0.082, 0.068, 0.40, segs=12, center=(0, 0, -0.21))
        create_detail_mesh(bm, f"ThighCarbon{tag}", carbon_mat, parent=hip_node, uv_scale=4.8)

        # Sculpted thigh cuisse armor
        bm = bmesh.new()
        bm_taper_box(bm, 0.155, 0.175, 0.185, 0.205, 0.34, center=(sgn * 0.012, 0.010, -0.205))
        bm_box(bm, 0.050, 0.15, 0.26, center=(sgn * 0.095, 0.0, -0.20), rot=(0, sgn * 0.08, 0))
        armor_objs.append(create_detail_mesh(bm, f"ThighArmor{tag}", armor_placeholder, parent=hip_node, bevel=0.011, smooth=False))

        # Knee ball-joint carbon seal + calf undersuit
        bm = bmesh.new()
        bm_sphere(bm, 0.074, segs=10, rings=8, center=(0, 0, 0.0))
        bm_cyl(bm, 0.066, 0.056, 0.38, segs=12, center=(0, 0, -0.20))
        create_detail_mesh(bm, f"ShinCarbon{tag}", carbon_mat, parent=knee_node, uv_scale=4.8)

        # Armored knee-cop, sculpted greave, and calf aero-stabilizer fin
        bm = bmesh.new()
        bm_taper_box(bm, 0.125, 0.11, 0.140, 0.125, 0.125, center=(0, 0.065, 0.01), rot=(-0.16, 0, 0))  # knee-cop
        bm_taper_box(bm, 0.135, 0.155, 0.165, 0.185, 0.34, center=(0, 0.012, -0.21))  # greave
        bm_taper_box(bm, 0.065, 0.10, 0.085, 0.14, 0.22, center=(0, -0.095, -0.17), rot=(0.18, 0, 0))  # calf aero booster
        armor_objs.append(create_detail_mesh(bm, f"ShinArmor{tag}", armor_placeholder, parent=knee_node, bevel=0.010, smooth=False))

        # Ankle ball-joint carbon seal
        bm = bmesh.new()
        bm_sphere(bm, 0.058, segs=10, rings=6, center=(0, 0, 0.0))
        bm.free()

        # Armored combat boot (world Z of ankle = 0.96 - 0.04 - 0.42 - 0.40 = 0.10m; sole at -0.10 -> z=0.00!)
        bm = bmesh.new()
        bm_taper_box(bm, 0.135, 0.275, 0.120, 0.215, 0.090, center=(0, 0.045, -0.035))
        bm_taper_box(bm, 0.125, 0.11, 0.115, 0.09, 0.065, center=(0, 0.135, -0.045), rot=(0.22, 0, 0))
        armor_objs.append(create_detail_mesh(bm, f"BootArmor{tag}", armor_placeholder, parent=ankle_node, bevel=0.008, smooth=False))

        # Twin machined titanium ski mag-rails flush at z = 0.0 (local -0.090..-0.100)
        bm = bmesh.new()
        for rx in (-0.046, 0.046):
            bm_box(bm, 0.028, 0.35, 0.024, center=(rx, 0.055, -0.088))
            bm_box(bm, 0.026, 0.06, 0.022, center=(rx, 0.245, -0.072), rot=(0.45, 0, 0))  # upturned ski tip
        create_detail_mesh(bm, f"SkiRails{tag}", titanium_mat, parent=ankle_node, bevel=0.004, uv_scale=5.0)

    # Join multiple armor pieces sharing the same parent bone into 1 clean mesh per bone (cuts draw calls!)
    by_parent = {}
    for o in armor_objs:
        by_parent.setdefault(o.parent, []).append(o)
    merged_armor = []
    for par, group in by_parent.items():
        if len(group) == 1:
            merged_armor.append(group[0])
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in group:
            o.select_set(True)
        bpy.context.view_layer.objects.active = group[0]
        bpy.ops.object.join()
        merged_armor.append(bpy.context.view_layer.objects.active)
    armor_objs = merged_armor

    # Bake crisp 2K Cycles PBR across all TeamArmor plates together!
    alb_path, nrm_path, orm_path = unwrap_and_bake_objects_2k(armor_objs, "trooper", style="trooper")
    team_armor_mat = make_baked_pbr_material("TeamArmor", alb_path, nrm_path, orm_path, normal_strength=1.08)
    for o in armor_objs:
        o.data.materials.clear()
        o.data.materials.append(team_armor_mat)

    # Snapshot armor meshes for UV-preserving LOD1 BEFORE collapsing LOD0 into a single SkinnedMesh
    bpy.context.view_layer.update()
    lod1_snapshots = [(o.name, o.data.copy(), o.matrix_world.copy()) for o in armor_objs]

    # Convert all 38 rig-parented meshes into ONE single multi-primitive SkinnedMesh (6 draw calls total!)
    # rigidly weighted (1.0) to an identical 24-bone Armature with exact identity glTF bone rest rotations.
    rig_empties = [
        root, hips, spine, chest, neck, head, comms_beacon,
        jetpack, wing_l, wing_r, nozzle_l, nozzle_r,
        shoulder_l, elbow_l, shoulder_r, elbow_r, weapon_mount,
        hip_l, knee_l, ankle_l, hip_r, knee_r, ankle_r,
    ]
    visor_obj = bpy.data.objects.get("HelmetVisor")
    bone_specs = []
    for emp in rig_empties:
        bone_specs.append((emp.name, emp.parent.name if emp.parent else None, emp.matrix_world.translation.copy()))
        if emp is head and visor_obj is not None:
            bone_specs.append(("HelmetVisor", "Head", visor_obj.matrix_world.translation.copy()))

    # Create Armature with vertical +Z bones (roll=0) -> exact identity [0,0,0,1] rest rotation in glTF (+Y up)!
    arm_data = bpy.data.armatures.new("TrooperArmatureData")
    arm_obj = bpy.data.objects.new("TrooperArmature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    created_bones = {}
    for b_name, b_parent, b_pos in bone_specs:
        eb = arm_data.edit_bones.new(b_name)
        eb.head = b_pos
        eb.tail = Vector((b_pos.x, b_pos.y, b_pos.z + 0.08))
        eb.roll = 0.0
        if b_parent and b_parent in created_bones:
            eb.parent = created_bones[b_parent]
            eb.use_connect = False
        created_bones[b_name] = eb
    bpy.ops.object.mode_set(mode="OBJECT")

    # Apply world transforms to every mesh and assign rigid 1.0 weight to its corresponding bone
    mesh_objs = [o for o in list(bpy.context.scene.objects) if o.type == "MESH"]
    for obj in mesh_objs:
        bone_name = "HelmetVisor" if obj.name == "HelmetVisor" else (obj.parent.name if obj.parent else "TrooperRoot")
        if bone_name not in created_bones:
            bone_name = "TrooperRoot"
        mw = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = mw
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        vg = obj.vertex_groups.new(name=bone_name)
        v_indices = list(range(len(obj.data.vertices)))
        if v_indices:
            vg.add(v_indices, 1.0, "REPLACE")

    # Join all 38 meshes into ONE multi-material SkinnedMesh (6 primitives = 6 draw calls total!)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in mesh_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.object.join()
    skinned_mesh = bpy.context.view_layer.objects.active
    skinned_mesh.name = "TrooperSkinnedMesh"
    skinned_mesh.parent = arm_obj
    arm_mod = skinned_mesh.modifiers.new("TrooperSkin", "ARMATURE")
    arm_mod.object = arm_obj
    arm_mod.use_vertex_groups = True

    # Triangulate cleanly before exporting skinned mesh (since export_apply=False preserves Armature modifier)
    tri_lod0 = skinned_mesh.modifiers.new("TriangulateLOD0", "TRIANGULATE")
    tri_lod0.quad_method = "FIXED"
    tri_lod0.keep_custom_normals = True
    bpy.ops.object.select_all(action="DESELECT")
    skinned_mesh.select_set(True)
    bpy.context.view_layer.objects.active = skinned_mesh
    bpy.ops.object.modifier_apply(modifier=tri_lod0.name)

    # Remove original rig Empties so bone nodes own the exact canonical rig names
    for emp in rig_empties:
        if emp.name in bpy.data.objects:
            bpy.data.objects.remove(emp, do_unlink=True)

    required_19 = [
        "TrooperRoot", "Hips", "Spine", "Chest", "Neck", "Head", "HelmetVisor", "CommsBeacon",
        "Jetpack", "WingL", "WingR", "NozzleL", "NozzleR",
        "ShoulderL", "ElbowL", "ShoulderR", "ElbowR", "WeaponMount",
        "HipL", "KneeL", "AnkleL", "HipR", "KneeR", "AnkleR",
    ]
    export_glb("trooper.glb", required_nodes=required_19, max_tris=12500, expected_y_range=(0.0, 2.04), export_skins=True)

    # Build clean UV-preserving LOD1 (<= 2,800 tris) from the snapshotted armor meshes
    lod1_clones = []
    for name, dup_mesh, mw in lod1_snapshots:
        dup = bpy.data.objects.new(f"LOD1_{name}", dup_mesh)
        dup.matrix_world = mw
        bpy.context.collection.objects.link(dup)
        lod1_clones.append(dup)

    # Clear LOD0 scene objects
    keep_set = set(lod1_clones)
    for obj in list(bpy.context.scene.objects):
        if obj not in keep_set:
            bpy.data.objects.remove(obj, do_unlink=True)

    bpy.ops.object.select_all(action="DESELECT")
    for o in lod1_clones:
        o.select_set(True)
    bpy.context.view_layer.objects.active = lod1_clones[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    lod1 = bpy.context.view_layer.objects.active
    lod1.name = "TrooperLOD1"
    cur_tris = sum(len(p.vertices) - 2 for p in lod1.data.polygons)
    if cur_tris > 2200:
        dec = lod1.modifiers.new("DecimateLOD1", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = 2150.0 / float(cur_tris)
        bpy.ops.object.modifier_apply(modifier=dec.name)
    tri = lod1.modifiers.new("TriangulateLOD1", "TRIANGULATE")
    tri.quad_method = "FIXED"
    tri.keep_custom_normals = True
    bpy.ops.object.modifier_apply(modifier=tri.name)
    lod1.data.materials.clear()
    lod1.data.materials.append(team_armor_mat)

    export_glb("trooper_lod1.glb", max_tris=2800, expected_y_range=(0.0, 2.04))


# ---------------------------------------------------------------------------
# 2. CNC Hard-Surface Sci-Fi Weapons — STARCREST-030
# ---------------------------------------------------------------------------

def process_weapon_discus():
    print("\n=== Building Hero: weapon_discus.glb (v6 CNC Twin-Rail Arc Discus Accelerator) ===")
    reset_scene()

    chassis_placeholder = make_solid_material("DiscusChassisTemp", (0.72, 0.80, 0.90), roughness=0.25, metallic=0.86)
    titanium_mat = make_cc0_submesh_material(
        "BrushedTitanium", "sub_titanium", "metal_plate_02",
        tint=(0.94, 0.98, 1.04), rough_mult=0.62, rough_bias=0.02, metallic=0.92, normal_strength=0.95
    )
    carbon_mat = make_cc0_submesh_material("CarbonUndersuit", "sub_carbon", None, (1, 1, 1), normal_strength=1.0)
    plasma_mat = make_solid_material(
        "PlasmaCyan", (0.28, 0.96, 1.0), roughness=0.08, metallic=0.10,
        emission=(0.45, 2.20, 2.80), emission_strength=2.8
    )
    optic_mat = make_solid_material(
        "OpticGlass", (0.18, 0.90, 1.0), roughness=0.04, metallic=0.35,
        emission=(0.25, 1.45, 1.85), emission_strength=1.8
    )

    root = make_empty("WeaponDiscusRoot", (0, 0, 0))
    muzzle = make_empty("MuzzlePoint", (0, 0.62, 0.042), parent=root)
    spin_disc = make_empty("SpinDisc", (0, 0.30, 0.048), parent=root)

    chassis_objs = []

    # Main CNC chamfered twin-rail receiver chassis (faces +Y in Blender -> -Z in Three.js)
    bm = bmesh.new()
    # Rear receiver block
    bm_taper_box(bm, 0.115, 0.36, 0.098, 0.34, 0.135, center=(0, 0.02, 0.015))
    # Lower forward frame spine
    bm_taper_box(bm, 0.092, 0.44, 0.078, 0.40, 0.068, center=(0, 0.34, -0.015))
    # Left & Right chamfered electromagnetic rail shrouds flanking open disc channel
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.036, 0.50, 0.028, 0.46, 0.068, center=(sgn * 0.064, 0.36, 0.045))
        # Outer ventilated stabilizer cheek plates
        bm_box(bm, 0.018, 0.24, 0.050, center=(sgn * 0.082, 0.24, 0.038))
        # Front tapered emitter prong blades
        bm_taper_box(bm, 0.026, 0.12, 0.016, 0.08, 0.044, center=(sgn * 0.060, 0.60, 0.045))
    # Rear stock cheek-rest
    bm_taper_box(bm, 0.082, 0.22, 0.068, 0.20, 0.092, center=(0, -0.18, 0.010))
    chassis_objs.append(create_detail_mesh(bm, "DiscusChassis", chassis_placeholder, parent=root, bevel=0.007, smooth=False))

    # BrushedTitanium mechanical hardware: Picatinny top rail, reflex sight hood, magnetic guide clamps
    bm = bmesh.new()
    bm_box(bm, 0.042, 0.28, 0.018, center=(0, 0.04, 0.092))
    for k in range(8):
        bm_box(bm, 0.048, 0.014, 0.012, center=(0, -0.07 + k * 0.032, 0.104))
    # Holographic reflex sight CNC housing
    bm_box(bm, 0.066, 0.088, 0.016, center=(0, 0.06, 0.114))
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.010, 0.078, 0.056, center=(sgn * 0.030, 0.06, 0.146), rot=(0, -sgn * 0.12, 0))
    bm_box(bm, 0.062, 0.074, 0.010, center=(0, 0.06, 0.172))
    # Twin front barrel stabilizer bridges & muzzle collar
    bm_box(bm, 0.140, 0.032, 0.024, center=(0, 0.50, -0.028))
    bm_box(bm, 0.148, 0.030, 0.022, center=(0, 0.22, -0.030))
    create_detail_mesh(bm, "DiscusTitaniumHardware", titanium_mat, parent=root, bevel=0.003, uv_scale=5.5, smooth=False)

    # CarbonUndersuit ergonomic pistol grip, foregrip & buttpad
    bm = bmesh.new()
    bm_taper_box(bm, 0.048, 0.065, 0.044, 0.058, 0.145, center=(0, -0.065, -0.095), rot=(-0.32, 0, 0))
    bm_taper_box(bm, 0.056, 0.18, 0.048, 0.16, 0.048, center=(0, 0.28, -0.058))
    bm_box(bm, 0.068, 0.032, 0.115, center=(0, -0.295, -0.005))
    create_detail_mesh(bm, "DiscusCarbonGrips", carbon_mat, parent=root, bevel=0.006, uv_scale=5.0)

    # Holographic sight glowing reticle glass
    bm = bmesh.new()
    bm_box(bm, 0.048, 0.005, 0.044, center=(0, 0.06, 0.146))
    create_detail_mesh(bm, "DiscusOpticGlass", optic_mat, parent=root, smooth=False)

    # Glowing twin plasma accelerator coils & side energy conduits
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.010, 0.42, 0.016, center=(sgn * 0.045, 0.36, 0.046))
        for k in range(5):
            bm_box(bm, 0.014, 0.024, 0.018, center=(sgn * 0.086, 0.16 + k * 0.068, 0.046))
    create_detail_mesh(bm, "DiscusPlasmaCoils", plasma_mat, parent=root, bevel=0.002)

    # Spinning machined Arc Discus energy disc seated in slot
    bm = bmesh.new()
    bm_cyl(bm, 0.072, 0.072, 0.014, segs=24)
    create_detail_mesh(bm, "SpinDiscCore", plasma_mat, parent=spin_disc)
    bm = bmesh.new()
    bm_cyl(bm, 0.030, 0.030, 0.022, segs=12)
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_box(bm, 0.010, 0.058, 0.018, center=(math.cos(ang) * 0.034, math.sin(ang) * 0.034, 0), rot=(0, 0, ang))
    create_detail_mesh(bm, "SpinDiscHub", titanium_mat, parent=spin_disc, uv_scale=6.0)

    alb_path, nrm_path, orm_path = unwrap_and_bake_objects_2k(chassis_objs, "weapon_discus", style="weapon_discus")
    chassis_mat = make_baked_pbr_material("DiscusChassisPBR", alb_path, nrm_path, orm_path, normal_strength=1.08)
    for o in chassis_objs:
        o.data.materials.clear()
        o.data.materials.append(chassis_mat)

    export_glb("weapon_discus.glb", required_nodes=["SpinDisc", "MuzzlePoint"], max_tris=6500)


def process_weapon_chaingun():
    print("\n=== Building Hero: weapon_chaingun.glb (v6 CNC 6-Barrel Rotary Vulcan Minigun) ===")
    reset_scene()

    chassis_placeholder = make_solid_material("ChaingunChassisTemp", (0.50, 0.54, 0.60), roughness=0.30, metallic=0.90)
    barrel_mat = make_cc0_submesh_material(
        "GunmetalBarrels", "sub_gunmetal", "metal_plate_02",
        tint=(0.46, 0.50, 0.56), rough_mult=0.66, rough_bias=0.04, metallic=0.94, normal_strength=1.0
    )
    titanium_mat = make_cc0_submesh_material(
        "BrushedTitanium", "sub_titanium", "metal_plate_02",
        tint=(0.94, 0.98, 1.04), rough_mult=0.62, rough_bias=0.02, metallic=0.92, normal_strength=0.95
    )
    carbon_mat = make_cc0_submesh_material("CarbonUndersuit", "sub_carbon", None, (1, 1, 1), normal_strength=1.0)
    thermal_mat = make_solid_material(
        "ThermalVentGlow", (0.98, 0.42, 0.10), roughness=0.18, metallic=0.25,
        emission=(2.2, 0.72, 0.14), emission_strength=2.2
    )
    barrel_heat_mat = make_solid_material(
        "BarrelTipHeat", (0.28, 0.30, 0.34), roughness=0.32, metallic=0.92,
        emission=(0.0, 0.0, 0.0), emission_strength=0.0
    )
    optic_mat = make_solid_material(
        "OpticGlass", (1.0, 0.68, 0.20), roughness=0.05, metallic=0.30,
        emission=(1.6, 0.85, 0.20), emission_strength=1.5
    )

    root = make_empty("WeaponChaingunRoot", (0, 0, 0))
    barrels = make_empty("BarrelCluster", (0, 0.30, 0.022), parent=root)
    muzzle = make_empty("MuzzlePoint", (0, 0.84, 0.022), parent=root)
    eject_port = make_empty("EjectPort", (0.105, 0.12, 0.040), parent=root)

    chassis_objs = []

    # Heavy beveled industrial rotary receiver housing
    bm = bmesh.new()
    bm_taper_box(bm, 0.165, 0.38, 0.145, 0.34, 0.165, center=(0, 0.04, 0.015))
    # Forward rotary motor collar shroud
    bm_cyl(bm, 0.088, 0.082, 0.14, segs=12, center=(0, 0.25, 0.022), rot=(math.pi / 2, 0, 0))
    # Side armored heat-sink cowls
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.032, 0.24, 0.022, 0.20, 0.085, center=(sgn * 0.086, 0.11, 0.035))
    # Rear counterbalance stock & hydraulic damper
    bm_taper_box(bm, 0.115, 0.18, 0.095, 0.16, 0.115, center=(0, -0.19, 0.005))
    # Heavy underside cylindrical ammunition drum & feed chute
    bm_cyl(bm, 0.095, 0.095, 0.175, segs=16, center=(0, 0.06, -0.135), rot=(0, math.pi / 2, 0))
    bm_box(bm, 0.072, 0.105, 0.075, center=(0, 0.08, -0.065))
    chassis_objs.append(create_detail_mesh(bm, "ChaingunReceiver", chassis_placeholder, parent=root, bevel=0.007, smooth=False))

    # Top armored carry handle + reflex sight housing + ejection chute collar (BrushedTitanium)
    bm = bmesh.new()
    bm_box(bm, 0.032, 0.28, 0.020, center=(0, 0.04, 0.148))
    bm_box(bm, 0.036, 0.032, 0.060, center=(0, -0.09, 0.118))
    bm_box(bm, 0.036, 0.032, 0.060, center=(0, 0.17, 0.118))
    # Reflex optic hood on top carry handle
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.008, 0.064, 0.046, center=(sgn * 0.026, 0.05, 0.180))
    bm_box(bm, 0.056, 0.064, 0.008, center=(0, 0.05, 0.202))
    # Right-side brass ejection deflector port
    bm_box(bm, 0.032, 0.085, 0.048, center=(0.086, 0.12, 0.042))
    create_detail_mesh(bm, "ChaingunHardware", titanium_mat, parent=root, bevel=0.003, uv_scale=5.5, smooth=False)

    # CarbonUndersuit ergonomic grip & fore-cradle
    bm = bmesh.new()
    bm_taper_box(bm, 0.050, 0.066, 0.046, 0.058, 0.145, center=(0, -0.10, -0.105), rot=(-0.28, 0, 0))
    bm_box(bm, 0.115, 0.030, 0.115, center=(0, -0.285, 0.0))
    create_detail_mesh(bm, "ChaingunCarbonGrip", carbon_mat, parent=root, bevel=0.006, uv_scale=5.0)

    bm = bmesh.new()
    bm_box(bm, 0.042, 0.005, 0.036, center=(0, 0.05, 0.180))
    create_detail_mesh(bm, "ChaingunOpticGlass", optic_mat, parent=root, smooth=False)

    # Glowing amber ThermalVentGlow heat-sink fins
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        for vy in (0.04, 0.10, 0.16, 0.22):
            bm_box(bm, 0.010, 0.036, 0.018, center=(sgn * 0.098, vy, 0.042))
    create_detail_mesh(bm, "ThermalVents", thermal_mat, parent=root)

    # 6-barrel machined BarrelCluster + ventilated muzzle clamp rings + separate BarrelTipHeat sleeves!
    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi / 3.0)
        bx = math.cos(ang) * 0.044
        bz = math.sin(ang) * 0.044
        bm_cyl(bm, 0.0135, 0.0135, 0.42, segs=10, center=(bx, 0.20, bz), rot=(math.pi / 2, 0, 0))
    # Central rotor drive axle
    bm_cyl(bm, 0.018, 0.018, 0.50, segs=10, center=(0, 0.24, 0), rot=(math.pi / 2, 0, 0))
    create_detail_mesh(bm, "RotaryBarrels", barrel_mat, parent=barrels, uv_scale=5.0)

    # Separate glowing heat-reactive barrel tips (driven dynamically by chaingunHeat in world.ts!)
    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi / 3.0)
        bx = math.cos(ang) * 0.044
        bz = math.sin(ang) * 0.044
        bm_cyl(bm, 0.0145, 0.0142, 0.16, segs=10, center=(bx, 0.46, bz), rot=(math.pi / 2, 0, 0))
    create_detail_mesh(bm, "BarrelHeatTips", barrel_heat_mat, parent=barrels, uv_scale=5.0)

    # Ventilated barrel clamp rings
    bm = bmesh.new()
    for cy in (0.05, 0.26, 0.42, 0.51):
        bm_cyl(bm, 0.068, 0.068, 0.026, segs=18, center=(0, cy, 0), rot=(math.pi / 2, 0, 0))
    create_detail_mesh(bm, "BarrelClampRings", titanium_mat, parent=barrels, bevel=0.003, uv_scale=5.5)

    alb_path, nrm_path, orm_path = unwrap_and_bake_objects_2k(chassis_objs, "weapon_chaingun", style="weapon_chaingun")
    chassis_mat = make_baked_pbr_material("ChaingunChassisPBR", alb_path, nrm_path, orm_path, normal_strength=1.08)
    for o in chassis_objs:
        o.data.materials.clear()
        o.data.materials.append(chassis_mat)

    export_glb("weapon_chaingun.glb", required_nodes=["BarrelCluster", "MuzzlePoint", "EjectPort"], max_tris=6500)


def process_weapon_grenade():
    print("\n=== Building Hero: weapon_grenade.glb (v6 CNC Revolving Tactical Grenade Launcher) ===")
    reset_scene()

    chassis_placeholder = make_solid_material("GrenadeChassisTemp", (0.58, 0.62, 0.56), roughness=0.32, metallic=0.82)
    drum_mat = make_cc0_submesh_material(
        "GunmetalDrum", "sub_gunmetal", "metal_plate_02",
        tint=(0.48, 0.52, 0.56), rough_mult=0.70, rough_bias=0.04, metallic=0.90, normal_strength=1.0
    )
    titanium_mat = make_cc0_submesh_material(
        "BrushedTitanium", "sub_titanium", "metal_plate_02",
        tint=(0.94, 0.98, 1.04), rough_mult=0.64, rough_bias=0.02, metallic=0.92, normal_strength=0.95
    )
    carbon_mat = make_cc0_submesh_material("CarbonUndersuit", "sub_carbon", None, (1, 1, 1), normal_strength=1.0)
    amber_mat = make_solid_material(
        "OrdnanceAmber", (0.98, 0.56, 0.14), roughness=0.18, metallic=0.25,
        emission=(2.2, 0.88, 0.16), emission_strength=2.3
    )
    optic_mat = make_solid_material(
        "OpticGlass", (1.0, 0.72, 0.22), roughness=0.04, metallic=0.35,
        emission=(1.8, 1.05, 0.22), emission_strength=1.8
    )

    root = make_empty("WeaponGrenadeRoot", (0, 0, 0))
    muzzle = make_empty("MuzzlePoint", (0, 0.60, 0.042), parent=root)
    drum = make_empty("AmmoDrum", (0, 0.14, 0.005), parent=root)
    grenade_drum_alias = make_empty("GrenadeDrum", (0, 0, 0), parent=drum)

    chassis_objs = []

    # Precision aerospace grenade receiver + ventilated octagonal barrel shroud
    bm = bmesh.new()
    # Rear breech block & top bridge over drum
    bm_taper_box(bm, 0.115, 0.22, 0.105, 0.20, 0.135, center=(0, -0.06, 0.020))
    bm_box(bm, 0.088, 0.26, 0.045, center=(0, 0.14, 0.108))  # top receiver bridge
    bm_box(bm, 0.072, 0.24, 0.036, center=(0, 0.14, -0.102))  # lower receiver cradle
    # Forward barrel shroud (ventilated heavy ordnance tube)
    bm_cyl(bm, 0.056, 0.050, 0.32, segs=8, center=(0, 0.40, 0.042), rot=(math.pi / 2, 0, 0))
    bm_taper_box(bm, 0.098, 0.24, 0.082, 0.22, 0.085, center=(0, 0.36, 0.022))
    # Rear tactical stock frame
    bm_taper_box(bm, 0.072, 0.20, 0.064, 0.18, 0.095, center=(0, -0.22, 0.015))
    chassis_objs.append(create_detail_mesh(bm, "GrenadeReceiver", chassis_placeholder, parent=root, bevel=0.007, smooth=False))

    # BrushedTitanium heavy muzzle brake, barrel inner liner, flip-up ballistic rangefinder optic frame
    bm = bmesh.new()
    bm_cyl(bm, 0.044, 0.044, 0.09, segs=12, center=(0, 0.565, 0.042), rot=(math.pi / 2, 0, 0))
    bm_box(bm, 0.104, 0.065, 0.074, center=(0, 0.56, 0.042))
    # Top Picatinny rail + flip-up rangefinder optic housing
    bm_box(bm, 0.040, 0.24, 0.016, center=(0, 0.14, 0.138))
    bm_box(bm, 0.064, 0.052, 0.014, center=(0, 0.08, 0.152))
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.009, 0.046, 0.062, center=(sgn * 0.028, 0.08, 0.186))
    bm_box(bm, 0.060, 0.046, 0.009, center=(0, 0.08, 0.216))
    create_detail_mesh(bm, "GrenadeHardware", titanium_mat, parent=root, bevel=0.003, uv_scale=5.5, smooth=False)

    # CarbonUndersuit ergonomic stock pad, pistol grip & ribbed tactical foregrip
    bm = bmesh.new()
    bm_taper_box(bm, 0.048, 0.064, 0.044, 0.058, 0.140, center=(0, -0.09, -0.095), rot=(-0.30, 0, 0))
    bm_cyl(bm, 0.026, 0.024, 0.125, segs=10, center=(0, 0.38, -0.065), rot=(0.14, 0, 0))
    bm_box(bm, 0.070, 0.030, 0.120, center=(0, -0.325, 0.005))
    create_detail_mesh(bm, "GrenadeCarbonGrips", carbon_mat, parent=root, bevel=0.005, uv_scale=5.0)

    # Illuminated ballistic rangefinder glass + ChamberIndicator amber LED
    bm = bmesh.new()
    bm_box(bm, 0.044, 0.005, 0.050, center=(0, 0.08, 0.186))
    create_detail_mesh(bm, "GrenadeOpticGlass", optic_mat, parent=root, smooth=False)

    bm = bmesh.new()
    bm_box(bm, 0.036, 0.088, 0.010, center=(0, 0.22, 0.136))
    create_detail_mesh(bm, "ChamberIndicator", amber_mat, parent=root)

    # Precision fluted 6-chamber rotating drum + visible seated grenade warheads
    bm = bmesh.new()
    bm_cyl(bm, 0.094, 0.094, 0.168, segs=18, center=(0, 0, 0), rot=(math.pi / 2, 0, 0))
    for k in range(6):
        ang = k * (math.pi / 3.0) + math.pi / 6.0
        bm_cyl(bm, 0.018, 0.018, 0.172, segs=8, center=(math.cos(ang) * 0.082, 0, math.sin(ang) * 0.082), rot=(math.pi / 2, 0, 0))
    create_detail_mesh(bm, "CylinderHousing", drum_mat, parent=grenade_drum_alias, uv_scale=4.5)

    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi / 3.0)
        cx = math.cos(ang) * 0.054
        cz = math.sin(ang) * 0.054
        bm_cyl(bm, 0.023, 0.020, 0.186, segs=12, center=(cx, 0.004, cz), rot=(math.pi / 2, 0, 0))
        bm_sphere(bm, 0.020, segs=10, rings=6, center=(cx, 0.095, cz), scale=(1.0, 1.25, 1.0))
    create_detail_mesh(bm, "GrenadeShellBands", amber_mat, parent=grenade_drum_alias)

    alb_path, nrm_path, orm_path = unwrap_and_bake_objects_2k(chassis_objs, "weapon_grenade", style="weapon_grenade")
    chassis_mat = make_baked_pbr_material("GrenadeChassisPBR", alb_path, nrm_path, orm_path, normal_strength=1.08)
    for o in chassis_objs:
        o.data.materials.clear()
        o.data.materials.append(chassis_mat)

    export_glb("weapon_grenade.glb", required_nodes=["AmmoDrum", "GrenadeDrum", "MuzzlePoint"], max_tris=6500)


def main():
    t0 = time.time()
    print("=" * 80)
    print("Starcrest v6 — Cinema Hard-Surface Exo-Trooper & CNC Hero Weapons Baker")
    print("=" * 80)

    only = None
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only = sys.argv[idx + 1].lower()

    if only in (None, "trooper"):
        process_trooper()
    if only in (None, "discus"):
        process_weapon_discus()
    if only in (None, "chaingun"):
        process_weapon_chaingun()
    if only in (None, "grenade"):
        process_weapon_grenade()

    print(f"\nHero v6 baking complete in {time.time() - t0:.1f}s!")


if __name__ == "__main__":
    main()
