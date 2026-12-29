"""
Starcrest v16 (STARCREST-100) — AAA Hard-Surface First-Person Arsenal (All 9 Weapons)
& Anatomical Sculpted 1P Armored Gauntlets (Rev 2 — High-Contrast Sculpted Silhouettes)

Blender 5.3.1 Cycles Metal GPU pipeline:
- Distinct Halo Infinite / Titanfall 2 / Destiny 2 sculpted hard-surface silhouettes per weapon
  (skeletal negative-space stocks, angled multi-plane armor cowlings, recessed dark frame vents,
  fluted barrels, copper accelerator coils, Picatinny rails, coated telephoto/reflex optics)
- High-contrast PBR color blocking: deep matte obsidian polymer + dark gunmetal chassis +
  distinct weapon-archetype anodized cowlings + polished titanium bevel wear + warm copper coils
- Cycles Bevel Shader normals + 12spp Ambient Occlusion + Pointiness edge-wear 1K PBR baking
- Anatomical lofted 1P armored gauntlets & articulated fingers gripping pistol & foregrips
- Exact node contracts preserved for Three.js world.ts:
    MuzzlePoint, SpinDisc (discus), BarrelCluster + BarrelTipHeat + EjectPort (chaingun),
    AmmoDrum (grenade)
"""

import functools
import json
import math
import os
import subprocess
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
BAKE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "weapon_bakes")
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
os.makedirs(BAKE_DIR, exist_ok=True)
os.makedirs(OUT_DIR, exist_ok=True)

BAKE_RES = 1024


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def configure_cycles(scene, samples=24, denoise=False, prefer_gpu=True):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = samples >= 16
    scene.cycles.use_denoising = denoise
    if denoise and hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 3 if samples >= 16 else 1
    scene.cycles.diffuse_bounces = 2 if samples >= 16 else 0
    scene.cycles.glossy_bounces = 2 if samples >= 16 else 0
    scene.cycles.ao_bounces = 1
    if prefer_gpu:
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "METAL"
            prefs.refresh_devices()
            has_gpu = False
            for d in prefs.devices:
                use_it = d.type == "METAL"
                d.use = use_it
                if use_it:
                    has_gpu = True
            scene.cycles.device = "GPU" if has_gpu else "CPU"
        except Exception:
            scene.cycles.device = "CPU"
    else:
        scene.cycles.device = "CPU"


def make_empty(name, loc=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.location = loc
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def _find_cc0_w(asset_id, map_name):
    if not asset_id:
        return None
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        fp = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(fp):
            return fp
    return None


def _load_img_w(path, cspace="sRGB"):
    im = bpy.data.images.load(path, check_existing=True)
    im.colorspace_settings.name = cspace
    return im


def make_bake_source_material(
    name,
    base_rgb=(0.06, 0.075, 0.095),
    edge_rgb=(0.56, 0.62, 0.70),
    metallic=0.16,
    rough_base=0.56,
    rough_var=0.09,
    bevel_radius=0.0044,
    edge_wear=0.64,
    grain_scale=85.0,
    aniso_scale=(2.5, 1.0, 1.0),
    bump_strength=0.16,
    knurl=False,
    cc0_id="painted_metal_shutter",
    cc0_tile=(3.2, 3.2, 3.2),
    edge_metallic=0.88,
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

    texcoord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = aniso_scale
    links.new(texcoord.outputs["Object"], mapping.inputs["Vector"])

    cc0_mp = nodes.new("ShaderNodeMapping")
    cc0_mp.inputs["Scale"].default_value = cc0_tile
    links.new(texcoord.outputs["Object"], cc0_mp.inputs["Vector"])

    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = grain_scale
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.66
    links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

    macro = nodes.new("ShaderNodeTexNoise")
    macro.inputs["Scale"].default_value = 14.0
    macro.inputs["Detail"].default_value = 4.0
    links.new(texcoord.outputs["Object"], macro.inputs["Vector"])

    geom = nodes.new("ShaderNodeNewGeometry")
    ramp_edge = nodes.new("ShaderNodeValToRGB")
    ramp_edge.color_ramp.elements[0].position = 0.516
    ramp_edge.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    ramp_edge.color_ramp.elements[1].position = 0.576
    ramp_edge.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], ramp_edge.inputs["Fac"])

    wear_noise_ramp = nodes.new("ShaderNodeMapRange")
    wear_noise_ramp.inputs["From Min"].default_value = 0.25
    wear_noise_ramp.inputs["From Max"].default_value = 0.85
    wear_noise_ramp.inputs["To Min"].default_value = 0.35
    wear_noise_ramp.inputs["To Max"].default_value = 1.0
    links.new(noise.outputs["Fac"], wear_noise_ramp.inputs["Value"])

    mul_wear = nodes.new("ShaderNodeMath")
    mul_wear.operation = "MULTIPLY"
    links.new(ramp_edge.outputs["Color"], mul_wear.inputs[0])
    links.new(wear_noise_ramp.outputs["Result"], mul_wear.inputs[1])

    mul_w_amt = nodes.new("ShaderNodeMath")
    mul_w_amt.operation = "MULTIPLY"
    mul_w_amt.inputs[1].default_value = edge_wear
    links.new(mul_wear.outputs["Value"], mul_w_amt.inputs[0])

    col_var = nodes.new("ShaderNodeMix")
    col_var.data_type = "RGBA"
    col_var.inputs["A"].default_value = (base_rgb[0] * 0.80, base_rgb[1] * 0.80, base_rgb[2] * 0.80, 1.0)
    col_var.inputs["B"].default_value = (min(1.0, base_rgb[0] * 1.18), min(1.0, base_rgb[1] * 1.18), min(1.0, base_rgb[2] * 1.18), 1.0)
    links.new(macro.outputs["Fac"], col_var.inputs["Factor"])
    col_sock = col_var.outputs["Result"]

    cc0_diff = _find_cc0_w(cc0_id, "Diffuse")
    cc0_arm = _find_cc0_w(cc0_id, "arm")
    if cc0_diff and not knurl:
        td = nodes.new("ShaderNodeTexImage")
        td.image = _load_img_w(cc0_diff, "sRGB")
        td.projection = "BOX"
        td.projection_blend = 0.16
        links.new(cc0_mp.outputs["Vector"], td.inputs["Vector"])
        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.22
        hsv.inputs["Value"].default_value = 1.10
        links.new(td.outputs["Color"], hsv.inputs["Color"])
        ov = nodes.new("ShaderNodeMix")
        ov.data_type = "RGBA"
        ov.blend_type = "SOFT_LIGHT"
        ov.inputs["Factor"].default_value = 0.58
        links.new(col_sock, ov.inputs["A"])
        links.new(hsv.outputs["Color"], ov.inputs["B"])
        col_sock = ov.outputs["Result"]

    col_final = nodes.new("ShaderNodeMix")
    col_final.data_type = "RGBA"
    col_final.inputs["B"].default_value = (edge_rgb[0], edge_rgb[1], edge_rgb[2], 1.0)
    links.new(mul_w_amt.outputs["Value"], col_final.inputs["Factor"])
    links.new(col_sock, col_final.inputs["A"])
    links.new(col_final.outputs["Result"], bsdf.inputs["Base Color"])

    r_drv = noise.outputs["Fac"]
    if cc0_arm and not knurl:
        ta = nodes.new("ShaderNodeTexImage")
        ta.image = _load_img_w(cc0_arm, "Non-Color")
        ta.projection = "BOX"
        ta.projection_blend = 0.16
        links.new(cc0_mp.outputs["Vector"], ta.inputs["Vector"])
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(ta.outputs["Color"], sep.inputs["Color"])
        rb = nodes.new("ShaderNodeMix")
        rb.data_type = "FLOAT"
        rb.inputs["Factor"].default_value = 0.60
        links.new(noise.outputs["Fac"], rb.inputs["A"])
        links.new(sep.outputs["Green"], rb.inputs["B"])
        r_drv = rb.outputs["Result"]

    r_range = nodes.new("ShaderNodeMapRange")
    r_range.clamp = True
    r_range.inputs["From Min"].default_value = 0.2
    r_range.inputs["From Max"].default_value = 0.8
    r_range.inputs["To Min"].default_value = max(0.12, rough_base - rough_var)
    r_range.inputs["To Max"].default_value = min(0.95, rough_base + rough_var)
    links.new(r_drv, r_range.inputs["Value"])

    r_final = nodes.new("ShaderNodeMix")
    r_final.data_type = "FLOAT"
    r_final.inputs["B"].default_value = 0.20
    links.new(mul_w_amt.outputs["Value"], r_final.inputs["Factor"])
    links.new(r_range.outputs["Result"], r_final.inputs["A"])
    links.new(r_final.outputs["Result"], bsdf.inputs["Roughness"])

    m_final = nodes.new("ShaderNodeMix")
    m_final.data_type = "FLOAT"
    m_final.inputs["A"].default_value = metallic
    m_final.inputs["B"].default_value = edge_metallic if metallic > 0.08 else metallic
    links.new(mul_w_amt.outputs["Value"], m_final.inputs["Factor"])
    links.new(m_final.outputs["Result"], bsdf.inputs["Metallic"])

    bevel = nodes.new("ShaderNodeBevel")
    bevel.samples = 8
    bevel.inputs["Radius"].default_value = bevel_radius

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = bump_strength
    bump.inputs["Distance"].default_value = 0.0028
    links.new(bevel.outputs["Normal"], bump.inputs["Normal"])

    if knurl:
        vor = nodes.new("ShaderNodeTexVoronoi")
        vor.feature = "F1"
        vor.inputs["Scale"].default_value = 240.0
        vor.inputs["Randomness"].default_value = 0.08
        links.new(texcoord.outputs["Object"], vor.inputs["Vector"])
        bump.inputs["Strength"].default_value = 0.44
        links.new(vor.outputs["Distance"], bump.inputs["Height"])
    else:
        links.new(r_drv, bump.inputs["Height"])

    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def make_emissive_material(name, rgb, strength=3.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    bsdf.inputs["Roughness"].default_value = 0.12
    bsdf.inputs["Metallic"].default_value = 0.10
    bsdf.inputs["Emission Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def make_optic_glass_material(name="OpticGlass", tint=(0.06, 0.56, 0.96)):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (tint[0], tint[1], tint[2], 1.0)
    bsdf.inputs["Roughness"].default_value = 0.04
    bsdf.inputs["Metallic"].default_value = 0.40
    bsdf.inputs["Alpha"].default_value = 0.62
    return mat


def make_weapon_palette(shroud_rgb=(0.13, 0.17, 0.22), accent_rgb=(0.74, 0.36, 0.10), coil_rgb=(0.72, 0.36, 0.14)):
    return {
        # Matte dark cerakote / tactical polymer receiver body (#1E242C)
        "frame": make_bake_source_material(
            "SrcCerakoteFrame", base_rgb=(0.045, 0.056, 0.072), edge_rgb=(0.44, 0.49, 0.56),
            metallic=0.16, rough_base=0.58, rough_var=0.08, bevel_radius=0.0042, edge_wear=0.56,
            grain_scale=95.0, aniso_scale=(1.5, 1.5, 1.5), bump_strength=0.18, cc0_id="painted_metal_shutter",
        ),
        # Dark blued machined steel barrels, rails & bolts (#2A313A)
        "gunmetal": make_bake_source_material(
            "SrcBluedSteel", base_rgb=(0.075, 0.092, 0.118), edge_rgb=(0.64, 0.70, 0.78),
            metallic=0.86, rough_base=0.28, rough_var=0.08, bevel_radius=0.0044, edge_wear=0.72,
            aniso_scale=(1.0, 5.0, 1.0), cc0_id="blue_metal_plate",
        ),
        # Weathered dark satin gun-titanium accents (NOT blinding toy chrome!)
        "titanium": make_bake_source_material(
            "SrcSatinTitanium", base_rgb=(0.20, 0.24, 0.29), edge_rgb=(0.76, 0.80, 0.86),
            metallic=0.68, rough_base=0.38, rough_var=0.08, bevel_radius=0.0040, edge_wear=0.60,
            aniso_scale=(1.0, 5.0, 1.0), cc0_id="metal_plate_02",
        ),
        # Matte-satin painted tactical shroud / furniture
        "shroud": make_bake_source_material(
            "SrcPaintedShroud", base_rgb=tuple(c * 0.62 for c in shroud_rgb), edge_rgb=(0.64, 0.68, 0.74),
            metallic=0.18, rough_base=0.52, rough_var=0.09, bevel_radius=0.0046, edge_wear=0.70,
            aniso_scale=(2.0, 3.0, 2.0), cc0_id="painted_metal_shutter",
        ),
        # Matte military accent stripes / callout markings
        "accent": make_bake_source_material(
            "SrcAccentPaint", base_rgb=tuple(c * 0.78 for c in accent_rgb), edge_rgb=(0.72, 0.74, 0.78),
            metallic=0.16, rough_base=0.48, rough_var=0.09, bevel_radius=0.0036, edge_wear=0.62,
            cc0_id="painted_metal_shutter",
        ),
        # Stippled black tactical rubber pistol grips & cheek rests (#14171B)
        "grip": make_bake_source_material(
            "SrcRubberGrip", base_rgb=(0.025, 0.029, 0.036), edge_rgb=(0.11, 0.12, 0.14),
            metallic=0.04, rough_base=0.86, rough_var=0.05, bevel_radius=0.003, edge_wear=0.08,
            knurl=True, cc0_id="rubber_tiles",
        ),
        # Warm oxidized copper/brass magnetic accelerator coils
        "copper": make_bake_source_material(
            "SrcCopperCoil", base_rgb=coil_rgb, edge_rgb=(0.96, 0.74, 0.42),
            metallic=0.92, rough_base=0.26, rough_var=0.08, bevel_radius=0.0034, edge_wear=0.52,
            aniso_scale=(4.0, 1.0, 4.0), cc0_id="rusty_metal_02",
        ),
        # Machined steel bolt carrier / breech pin
        "chrome": make_bake_source_material(
            "SrcSteelBolt", base_rgb=(0.46, 0.50, 0.56), edge_rgb=(0.86, 0.90, 0.94),
            metallic=0.92, rough_base=0.22, rough_var=0.05, bevel_radius=0.0028, edge_wear=0.32,
            cc0_id="metal_plate_02",
        ),
    }


def make_baked_pbr_material(name, albedo_path, normal_path, orm_path):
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
    img_alb = bpy.data.images.load(albedo_path, check_existing=False)
    img_alb.colorspace_settings.name = "sRGB"
    img_alb.pack()
    tex_alb.image = img_alb
    links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nodes.new("ShaderNodeTexImage")
    img_orm = bpy.data.images.load(orm_path, check_existing=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pack()
    tex_orm.image = img_orm

    sep = nodes.new("ShaderNodeSeparateColor")
    links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    ng_name = "glTF Material Output"
    if ng_name not in bpy.data.node_groups:
        ng = bpy.data.node_groups.new(ng_name, "ShaderNodeTree")
        ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gltf_out = nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = bpy.data.node_groups[ng_name]
    links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nrm = nodes.new("ShaderNodeTexImage")
    img_nrm = bpy.data.images.load(normal_path, check_existing=False)
    img_nrm.colorspace_settings.name = "Non-Color"
    img_nrm.pack()
    tex_nrm.image = img_nrm

    nrm_map = nodes.new("ShaderNodeNormalMap")
    nrm_map.inputs["Strength"].default_value = 1.0
    links.new(tex_nrm.outputs["Color"], nrm_map.inputs["Color"])
    links.new(nrm_map.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


class PartBuilder:
    def __init__(self, palette):
        self.palette = palette
        self.mat_keys = list(palette.keys())
        self.mat_index = {k: i for i, k in enumerate(self.mat_keys)}
        self.bm = bmesh.new()

    def _xform(self, geom_verts, loc=(0, 0, 0), rot=(0, 0, 0)):
        m = Matrix.Translation(loc) @ Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(self.bm, matrix=m, verts=geom_verts)

    def _assign_mat(self, faces, mat_key):
        idx = self.mat_index[mat_key]
        for f in faces:
            f.material_index = idx
            f.smooth = True

    def box(self, size, loc=(0, 0, 0), rot=(0, 0, 0), mat="gunmetal", bevel=0.0035, segs=1):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_cube(self.bm, size=1.0)
        verts = res["verts"]
        bmesh.ops.transform(self.bm, matrix=Matrix.Diagonal((size[0], size[1], size[2], 1.0)), verts=verts)
        if bevel > 0:
            edges = list({e for v in verts for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=min(bevel, min(size) * 0.35), segments=segs, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def taper(self, size_a, size_b, length, axis="Y", loc=(0, 0, 0), rot=(0, 0, 0), mat="gunmetal", bevel=0.0035):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        hl = length * 0.5
        ax, az = size_a[0] * 0.5, size_a[1] * 0.5
        bx, bz = size_b[0] * 0.5, size_b[1] * 0.5
        if axis == "Y":
            pts = [
                (-ax, -hl, -az), (ax, -hl, -az), (ax, -hl, az), (-ax, -hl, az),
                (-bx,  hl, -bz), (bx,  hl, -bz), (bx,  hl, bz), (-bx,  hl, bz),
            ]
        else:
            pts = [
                (-ax, -az, -hl), (ax, -az, -hl), (ax, az, -hl), (-ax, az, -hl),
                (-bx, -bz,  hl), (bx, -bz,  hl), (bx, bz,  hl), (-bx, bz,  hl),
            ]
        vs = [self.bm.verts.new(p) for p in pts]
        for q in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            self.bm.faces.new([vs[i] for i in q])
        if bevel > 0:
            edges = list({e for v in vs for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=bevel, segments=1, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def poly_extrude_x(self, yz_pts, width, x_center=0.0, mat="shroud", bevel=0.0035):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        hw = width * 0.5
        vl = [self.bm.verts.new((x_center - hw, y, z)) for y, z in yz_pts]
        vr = [self.bm.verts.new((x_center + hw, y, z)) for y, z in yz_pts]
        n = len(yz_pts)
        self.bm.faces.new(list(reversed(vl)))
        self.bm.faces.new(vr)
        for i in range(n):
            j = (i + 1) % n
            self.bm.faces.new((vl[i], vl[j], vr[j], vr[i]))
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        if bevel > 0:
            edges = list({e for v in vl + vr for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=min(bevel, hw * 0.45), segments=1, affect="EDGES", clamp_overlap=True)
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._assign_mat(new_f, mat)

    def chamfer_hex_profile(self, width, height, length, chamfer=0.014, loc=(0, 0, 0), rot=(0, 0, 0), mat="gunmetal"):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        hw, hh, hl = width * 0.5, height * 0.5, length * 0.5
        c = min(chamfer, hw * 0.45, hh * 0.45)
        ring_xz = [
            (-hw + c, -hh), (hw - c, -hh), (hw, -hh + c), (hw, hh - c),
            (hw - c, hh), (-hw + c, hh), (-hw, hh - c), (-hw, -hh + c),
        ]
        v0 = [self.bm.verts.new((x, -hl, z)) for x, z in ring_xz]
        v1 = [self.bm.verts.new((x,  hl, z)) for x, z in ring_xz]
        n = len(ring_xz)
        self.bm.faces.new(list(reversed(v0)))
        self.bm.faces.new(v1)
        for i in range(n):
            j = (i + 1) % n
            self.bm.faces.new((v0[i], v0[j], v1[j], v1[i]))
        edges = list({e for v in v0 + v1 for e in v.link_edges})
        bmesh.ops.bevel(self.bm, geom=edges, offset=min(0.0028, c * 0.4), segments=1, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def cyl(self, r1, r2, length, segs=16, axis="Y", loc=(0, 0, 0), rot=(0, 0, 0), mat="gunmetal", bevel=0.002):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=length)
        verts = res["verts"]
        if axis == "Y":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(math.pi * 0.5, 4, "X"), verts=verts)
        elif axis == "X":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(math.pi * 0.5, 4, "Y"), verts=verts)
        if bevel > 0:
            cap_edges = [
                e for v in verts for e in v.link_edges
                if len(e.link_faces) == 2 and abs(e.link_faces[0].normal.dot(e.link_faces[1].normal)) < 0.35
            ]
            if cap_edges:
                bmesh.ops.bevel(self.bm, geom=list(set(cap_edges)), offset=min(bevel, min(r1, r2) * 0.28), segments=1, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def tube(self, r_outer, r_inner, length, segs=18, axis="Y", loc=(0, 0, 0), rot=(0, 0, 0), mat="gunmetal"):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        hl = length * 0.5
        o0, o1, i0, i1 = [], [], [], []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            ca, sa = math.cos(a), math.sin(a)
            o0.append(self.bm.verts.new((ca * r_outer, -hl, sa * r_outer)))
            o1.append(self.bm.verts.new((ca * r_outer,  hl, sa * r_outer)))
            i0.append(self.bm.verts.new((ca * r_inner, -hl, sa * r_inner)))
            i1.append(self.bm.verts.new((ca * r_inner,  hl, sa * r_inner)))
        for k in range(segs):
            nk = (k + 1) % segs
            self.bm.faces.new((o0[k], o0[nk], o1[nk], o1[k]))
            self.bm.faces.new((i0[nk], i0[k], i1[k], i1[nk]))
            self.bm.faces.new((o1[k], o1[nk], i1[nk], i1[k]))
            self.bm.faces.new((i0[k], i0[nk], o0[nk], o0[k]))
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        if axis == "Z":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(-math.pi * 0.5, 4, "X"), verts=new_v)
        elif axis == "X":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(math.pi * 0.5, 4, "Z"), verts=new_v)
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def loft(self, rings, mat="frame", close_ends=True, loc=(0, 0, 0), rot=(0, 0, 0)):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        vrings = [[self.bm.verts.new(p) for p in ring] for ring in rings]
        n = len(vrings[0])
        for r_i in range(len(vrings) - 1):
            a, b = vrings[r_i], vrings[r_i + 1]
            for k in range(n):
                nk = (k + 1) % n
                self.bm.faces.new((a[k], a[nk], b[nk], b[k]))
        if close_ends:
            self.bm.faces.new(list(reversed(vrings[0])))
            self.bm.faces.new(vrings[-1])
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign_mat(new_f, mat)

    def picatinny_rail(self, y0, y1, z_top, width=0.022, mat="gunmetal", teeth_pitch=0.018):
        length = y1 - y0
        yc = (y0 + y1) * 0.5
        self.box((width * 0.76, length, 0.008), (0, yc, z_top - 0.005), mat=mat, bevel=0.001)
        y = y0 + teeth_pitch * 0.5
        while y < y1 - teeth_pitch * 0.3:
            self.box((width, teeth_pitch * 0.55, 0.0055), (0, y, z_top + 0.001), mat=mat, bevel=0.0008)
            y += teeth_pitch

    def skeletal_stock(self, y_join=-0.09, y_butt=-0.30, z_mid=0.005, width=0.052, mat_body="frame", mat_cheek="shroud"):
        self.poly_extrude_x([
            (y_butt + 0.018, z_mid + 0.022), (y_join, z_mid + 0.028),
            (y_join, z_mid + 0.062), (y_butt + 0.032, z_mid + 0.054), (y_butt + 0.018, z_mid + 0.044)
        ], width * 0.92, mat=mat_body, bevel=0.004)
        self.box((width * 1.04, (y_join - y_butt) * 0.58, 0.016), (0, (y_join + y_butt) * 0.52, z_mid + 0.062), mat=mat_cheek, bevel=0.004)
        self.poly_extrude_x([
            (y_butt + 0.018, z_mid - 0.066), (y_join, z_mid - 0.026),
            (y_join, z_mid - 0.004), (y_butt + 0.018, z_mid - 0.042)
        ], width * 0.72, mat="gunmetal", bevel=0.003)
        self.box((width * 0.96, 0.026, 0.122), (0, y_butt + 0.014, z_mid - 0.006), mat=mat_body, bevel=0.004)
        self.box((width * 1.02, 0.018, 0.126), (0, y_butt - 0.004, z_mid - 0.006), mat="grip", bevel=0.004)

    def pistol_grip_assembly(self, y_grip=-0.02, z_top=-0.032):
        rings = []
        n = 12
        profile = [
            (0.0,  0.00, 0.021, 0.032),
            (-0.025, -0.006, 0.019, 0.028),
            (-0.060, -0.016, 0.022, 0.030),
            (-0.095, -0.028, 0.021, 0.031),
            (-0.125, -0.036, 0.023, 0.034),
        ]
        for dz, dy, rx, ry in profile:
            ring = []
            for k in range(n):
                a = 2.0 * math.pi * k / n
                ca, sa = math.cos(a), math.sin(a)
                sx = math.copysign(abs(ca) ** 0.78, ca) * rx
                sy = math.copysign(abs(sa) ** 0.82, sa) * ry
                ring.append((sx, y_grip + dy + sy, z_top + dz))
            rings.append(ring)
        self.loft(rings, mat="grip")
        self.box((0.044, 0.068, 0.014), (0, y_grip - 0.036, z_top - 0.130), rot=(0.24, 0, 0), mat="frame", bevel=0.003)
        self.box((0.018, 0.072, 0.007), (0, y_grip + 0.048, z_top - 0.052), mat="frame", bevel=0.002)
        self.box((0.018, 0.008, 0.048), (0, y_grip + 0.082, z_top - 0.028), rot=(-0.22, 0, 0), mat="frame", bevel=0.002)
        self.box((0.008, 0.012, 0.028), (0, y_grip + 0.045, z_top - 0.024), rot=(-0.38, 0, 0), mat="chrome", bevel=0.002)

    def angled_foregrip(self, y_center=0.24, z_bot=-0.042):
        self.taper((0.046, 0.034), (0.040, 0.026), 0.13, axis="Y", loc=(0, y_center, z_bot - 0.014), rot=(0.06, 0, 0), mat="grip", bevel=0.004)
        self.box((0.050, 0.018, 0.034), (0, y_center + 0.066, z_bot - 0.016), rot=(-0.25, 0, 0), mat="frame", bevel=0.003)

    def hex_bolts(self, positions, radius=0.0052, depth=0.006, axis="X", mat="chrome"):
        for pos in positions:
            self.cyl(radius, radius, depth, segs=6, axis=axis, loc=pos, mat=mat, bevel=0.0008)

    def to_object(self, name, parent=None, pivot=(0, 0, 0)):
        if pivot != (0, 0, 0):
            bmesh.ops.transform(self.bm, matrix=Matrix.Translation((-pivot[0], -pivot[1], -pivot[2])), verts=self.bm.verts)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        bmesh.ops.triangulate(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        obj = bpy.data.objects.new(name, mesh)
        obj.location = pivot
        bpy.context.collection.objects.link(obj)
        for k in self.mat_keys:
            obj.data.materials.append(self.palette[k])
        if parent:
            obj.parent = parent
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
        return obj


def build_emissive_obj(name, parts_fn, mat, parent=None, pivot=(0, 0, 0)):
    pb = PartBuilder({"e": mat})
    parts_fn(pb)
    return pb.to_object(name, parent=parent, pivot=pivot)


def bake_weapon_objs_to_single_pbr(weapon_key, objs, res=BAKE_RES):
    t0 = time.time()
    print(f"  [Bake:{weapon_key}] Unwrapping & Cycles baking {len(objs)} mesh(es) @ {res}x{res}...")

    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(62.0), island_margin=0.008, area_weight=1.0, correct_aspect=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    scene = bpy.context.scene
    configure_cycles(scene, samples=16, denoise=False, prefer_gpu=True)
    scene.render.bake.margin = 10
    scene.render.bake.use_clear = True

    src_mats = []
    seen = set()
    for o in objs:
        for m in o.data.materials:
            if m and m.name not in seen:
                seen.add(m.name)
                src_mats.append(m)

    def run_pass(pass_name, colorspace, bake_type, spp, hook_mode=None):
        scene.cycles.samples = spp
        img = bpy.data.images.new(f"{weapon_key}_{pass_name}", width=res, height=res, alpha=False)
        img.colorspace_settings.name = colorspace
        temp_nodes = []
        saved_links = []

        for m in src_mats:
            nt = m.node_tree
            nodes = nt.nodes
            links = nt.links
            bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
            out = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = img
            for n in nodes:
                n.select = False
            tex.select = True
            nodes.active = tex
            temp_nodes.append((nt, tex, None))
            if hook_mode is not None:
                emis = nodes.new("ShaderNodeEmission")
                inp = bsdf.inputs[hook_mode]
                if inp.is_linked:
                    links.new(inp.links[0].from_socket, emis.inputs["Color"])
                else:
                    val = inp.default_value
                    emis.inputs["Color"].default_value = (val, val, val, 1.0) if isinstance(val, (int, float)) else tuple(val)
                links.new(emis.outputs["Emission"], out.inputs["Surface"])
                temp_nodes[-1] = (nt, tex, emis)
                saved_links.append((nt, bsdf, out))

        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        if bake_type == "NORMAL":
            scene.render.bake.normal_space = "TANGENT"
            scene.render.bake.normal_r = "POS_X"
            scene.render.bake.normal_g = "POS_Y"
            scene.render.bake.normal_b = "POS_Z"
        bpy.ops.object.bake(type=bake_type)

        for nt, bsdf, out in saved_links:
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        for nt, tex, emis in temp_nodes:
            nt.nodes.remove(tex)
            if emis:
                nt.nodes.remove(emis)
        return img

    img_alb = run_pass("albedo", "sRGB", "EMIT", spp=6, hook_mode="Base Color")
    img_rgh = run_pass("rough", "Non-Color", "EMIT", spp=4, hook_mode="Roughness")
    img_mtl = run_pass("metal", "Non-Color", "EMIT", spp=4, hook_mode="Metallic")
    img_ao = run_pass("ao", "Non-Color", "AO", spp=12, hook_mode=None)
    img_nrm = run_pass("normal", "Non-Color", "NORMAL", spp=8, hook_mode=None)

    alb_path = os.path.join(BAKE_DIR, f"weapon_{weapon_key}_albedo.png")
    nrm_path = os.path.join(BAKE_DIR, f"weapon_{weapon_key}_normal.png")
    orm_path = os.path.join(BAKE_DIR, f"weapon_{weapon_key}_orm.png")
    img_alb.filepath_raw = alb_path; img_alb.file_format = "PNG"; img_alb.save()
    img_nrm.filepath_raw = nrm_path; img_nrm.file_format = "PNG"; img_nrm.save()

    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    r_arr = np.array(img_rgh.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    m_arr = np.array(img_mtl.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    orm_arr = np.ones((res, res, 4), dtype=np.float32)
    orm_arr[:, :, 0] = np.clip(0.24 + 0.76 * ao_arr, 0.24, 1.0)
    orm_arr[:, :, 1] = np.clip(r_arr, 0.14, 0.92)
    orm_arr[:, :, 2] = np.clip(m_arr, 0.02, 0.96)

    img_orm = bpy.data.images.new(f"{weapon_key}_orm", width=res, height=res, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels[:] = orm_arr.ravel()
    img_orm.filepath_raw = orm_path; img_orm.file_format = "PNG"; img_orm.save()

    baked_mat = make_baked_pbr_material(f"WeaponChassis_{weapon_key}", alb_path, nrm_path, orm_path)
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(baked_mat)

    print(f"  [Bake:{weapon_key}] Complete in {time.time() - t0:.1f}s")
    return baked_mat


def export_glb(filename):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()
    tris = 0
    mats = set()
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for m in obj.data.materials:
            if m:
                mats.add(m.name)
        for p in obj.data.polygons:
            tris += len(p.vertices) - 2
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_extras=False,
    )
    print(f"  [EXPORT] {filename:24s} | {tris:5d} tris | {len(mats)} mats {sorted(mats)} | {os.path.getsize(out_path)/1024:.1f} KB")


def build_weapon_discus():
    reset_scene()
    root = make_empty("WeaponDiscusRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.18, 0.30, 0.44), accent_rgb=(0.88, 0.56, 0.10))
    m_cyan = make_emissive_material("DiscusPlasmaCyan", (0.04, 0.90, 1.0), strength=3.4)
    m_glass = make_optic_glass_material("OpticGlass", (0.06, 0.65, 0.98))

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.08, y_butt=-0.29, z_mid=0.004, width=0.054)
    pb.poly_extrude_x([
        (-0.09, -0.040), (0.56, -0.026), (0.61, 0.002), (0.36, 0.016), (0.14, 0.072), (-0.09, 0.066)
    ], 0.090, mat="frame", bevel=0.004)
    pb.poly_extrude_x([
        (-0.085, 0.015), (0.16, 0.015), (0.19, 0.064), (0.11, 0.096), (-0.065, 0.086)
    ], 0.114, mat="shroud", bevel=0.005)
    for s in (-1, 1):
        pb.poly_extrude_x([
            (0.14, 0.004), (0.64, 0.010), (0.66, 0.036), (0.56, 0.062), (0.28, 0.072), (0.14, 0.056)
        ], 0.024, x_center=s * 0.064, mat="titanium", bevel=0.003)
        pb.box((0.012, 0.36, 0.018), (s * 0.046, 0.46, 0.032), mat="copper", bevel=0.002)
        pb.cyl(0.020, 0.020, 0.22, segs=16, loc=(s * 0.074, 0.16, -0.002), mat="gunmetal", bevel=0.002)
        for yc in (0.09, 0.14, 0.19, 0.24):
            pb.cyl(0.023, 0.023, 0.013, segs=16, loc=(s * 0.074, yc, -0.002), mat="copper", bevel=0.001)
        for k in range(5):
            pb.box((0.012, 0.018, 0.036), (s * 0.076, 0.34 + k * 0.048, 0.034), rot=(0, 0, s * 0.22), mat="frame", bevel=0.001)
        pb.box((0.008, 0.062, 0.016), (s * 0.059, 0.01, 0.036), mat="accent", bevel=0.001)
    pb.picatinny_rail(-0.06, 0.12, 0.099, width=0.026, mat="gunmetal")
    pb.box((0.054, 0.090, 0.014), (0, 0.03, 0.108), mat="frame", bevel=0.002)
    for s in (-1, 1):
        pb.poly_extrude_x([(-0.01, 0.112), (0.072, 0.112), (0.056, 0.158), (0.002, 0.158)], 0.009, x_center=s * 0.025, mat="gunmetal", bevel=0.0015)
    pb.box((0.054, 0.054, 0.009), (0, 0.030, 0.160), mat="titanium", bevel=0.002)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.032)
    pb.angled_foregrip(y_center=0.25, z_bot=-0.038)
    pb.hex_bolts([(-0.058, -0.02, 0.062), (0.058, -0.02, 0.062), (-0.058, 0.10, 0.062), (0.058, 0.10, 0.062)])
    chassis = pb.to_object("WeaponDiscusChassis", root)

    disc_pivot = (0.0, 0.24, 0.034)
    pb_disc = PartBuilder(pal)
    pb_disc.cyl(0.052, 0.052, 0.016, segs=22, axis="Z", loc=disc_pivot, mat="titanium", bevel=0.002)
    pb_disc.cyl(0.022, 0.022, 0.024, segs=14, axis="Z", loc=disc_pivot, mat="chrome", bevel=0.0015)
    for k in range(6):
        ang = k * math.pi / 3.0
        pb_disc.box((0.013, 0.034, 0.019), (math.cos(ang) * 0.034, disc_pivot[1] + math.sin(ang) * 0.034, disc_pivot[2]), rot=(0, 0, ang), mat="copper", bevel=0.0015)
    spin_disc = pb_disc.to_object("SpinDisc", root, pivot=disc_pivot)

    bake_weapon_objs_to_single_pbr("discus", [chassis, spin_disc])

    build_emissive_obj("SpinDiscGlow", lambda g: g.tube(0.058, 0.047, 0.012, segs=22, axis="Z", loc=(0, 0, 0), mat="e"), m_cyan, parent=spin_disc)
    def _rail_glow(g):
        for s in (-1, 1):
            g.box((0.007, 0.34, 0.009), (s * 0.040, 0.47, 0.032), mat="e", bevel=0.001)
            g.box((0.007, 0.075, 0.008), (s * 0.060, 0.04, 0.074), mat="e", bevel=0.001)
        g.box((0.030, 0.006, 0.008), (0, -0.088, 0.066), mat="e", bevel=0.001)
    build_emissive_obj("DiscusPlasmaGlow", _rail_glow, m_cyan, parent=root)
    build_emissive_obj("DiscusOpticGlass", lambda g: g.box((0.040, 0.004, 0.034), (0, 0.046, 0.136), mat="e", bevel=0.0005), m_glass, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.66, 0.032), root)
    export_glb("weapon_discus.glb")


def build_weapon_chaingun():
    reset_scene()
    root = make_empty("WeaponChaingunRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.24, 0.26, 0.28), accent_rgb=(0.86, 0.52, 0.08), coil_rgb=(0.82, 0.62, 0.20))
    m_heat = make_emissive_material("BarrelTipHeat", (0.22, 0.20, 0.18), strength=0.0)
    m_amber = make_emissive_material("ChaingunAmmoLED", (1.0, 0.48, 0.04), strength=3.4)

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.10, y_butt=-0.30, z_mid=0.010, width=0.068)
    pb.poly_extrude_x([
        (-0.11, -0.042), (0.14, -0.042), (0.18, 0.004), (0.14, 0.092), (-0.08, 0.096), (-0.11, 0.065)
    ], 0.118, mat="frame", bevel=0.005)
    pb.poly_extrude_x([
        (-0.08, 0.018), (0.14, 0.018), (0.12, 0.102), (-0.06, 0.100)
    ], 0.130, mat="shroud", bevel=0.005)
    pb.cyl(0.056, 0.056, 0.18, segs=18, loc=(0, 0.16, 0.028), mat="gunmetal", bevel=0.003)
    for k in range(6):
        pb.cyl(0.063, 0.063, 0.012, segs=18, loc=(0, 0.09 + k * 0.026, 0.028), mat="titanium", bevel=0.001)
    pb.tube(0.068, 0.058, 0.24, segs=18, loc=(0, 0.36, 0.028), mat="gunmetal")
    for s in (-1, 1):
        pb.poly_extrude_x([(0.24, -0.002), (0.48, 0.008), (0.46, 0.052), (0.24, 0.062)], 0.016, x_center=s * 0.068, mat="shroud", bevel=0.0025)
        pb.box((0.010, 0.092, 0.020), (s * 0.068, 0.02, 0.056), mat="accent", bevel=0.0015)
    pb.poly_extrude_x([
        (-0.03, 0.094), (0.01, 0.094), (0.04, 0.138), (0.30, 0.138), (0.33, 0.092), (0.36, 0.092),
        (0.32, 0.156), (0.01, 0.156)
    ], 0.034, mat="gunmetal", bevel=0.003)
    pb.picatinny_rail(0.03, 0.30, 0.160, width=0.024, mat="titanium")
    pb.cyl(0.074, 0.074, 0.115, segs=20, loc=(-0.012, 0.14, -0.096), mat="frame", bevel=0.005)
    pb.cyl(0.078, 0.078, 0.020, segs=20, loc=(-0.012, 0.14, -0.096), mat="titanium", bevel=0.002)
    pb.box((0.054, 0.088, 0.066), (0.052, 0.10, -0.036), rot=(0, 0.42, 0), mat="gunmetal", bevel=0.003)
    for k in range(5):
        pb.cyl(0.0072, 0.0072, 0.038, segs=8, axis="X", loc=(0.062, 0.07 + k * 0.015, -0.028), mat="copper", bevel=0.0005)
    pb.pistol_grip_assembly(y_grip=-0.03, z_top=-0.040)
    pb.angled_foregrip(y_center=0.29, z_bot=-0.052)
    pb.hex_bolts([(-0.067, -0.03, 0.066), (0.067, -0.03, 0.066), (-0.067, 0.07, 0.066), (0.067, 0.07, 0.066)])
    chassis = pb.to_object("WeaponChaingunChassis", root)

    cluster_pivot = (0.0, 0.56, 0.028)
    pb_b = PartBuilder(pal)
    for k in range(6):
        ang = k * math.pi / 3.0
        pb_b.tube(0.0118, 0.0068, 0.54, segs=10, loc=(math.cos(ang) * 0.034, 0.56, cluster_pivot[2] + math.sin(ang) * 0.034), mat="gunmetal")
    pb_b.cyl(0.014, 0.014, 0.56, segs=12, loc=(0, 0.56, 0.028), mat="chrome", bevel=0.001)
    for yc in (0.36, 0.58, 0.78):
        pb_b.cyl(0.051, 0.051, 0.024, segs=18, loc=(0, yc, 0.028), mat="titanium", bevel=0.002)
    barrel_cluster = pb_b.to_object("BarrelCluster", root, pivot=cluster_pivot)

    bake_weapon_objs_to_single_pbr("chaingun", [chassis, barrel_cluster])

    def _heat_tips(g):
        for k in range(6):
            ang = k * math.pi / 3.0
            g.tube(0.0126, 0.0065, 0.068, segs=10, loc=(math.cos(ang) * 0.034, 0.275, math.sin(ang) * 0.034), mat="e")
    build_emissive_obj("ChaingunBarrelTips", _heat_tips, m_heat, parent=barrel_cluster)

    def _led(g):
        g.box((0.038, 0.008, 0.012), (0, -0.114, 0.068), mat="e", bevel=0.001)
        g.box((0.008, 0.055, 0.010), (-0.067, 0.02, 0.072), mat="e", bevel=0.001)
    build_emissive_obj("ChaingunLEDs", _led, m_amber, parent=root)

    make_empty("EjectPort", (0.072, 0.08, 0.048), root)
    make_empty("MuzzlePoint", (0.0, 0.88, 0.028), root)
    export_glb("weapon_chaingun.glb")


def build_weapon_grenade():
    reset_scene()
    root = make_empty("WeaponGrenadeRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.24, 0.30, 0.20), accent_rgb=(0.86, 0.56, 0.08), coil_rgb=(0.82, 0.64, 0.20))
    m_amber = make_emissive_material("GrenadeAmber", (1.0, 0.44, 0.04), strength=3.4)

    pb = PartBuilder(pal)
    pb.box((0.064, 0.028, 0.116), (0, -0.26, -0.008), mat="grip", bevel=0.005)
    pb.box((0.056, 0.022, 0.106), (0, -0.24, -0.008), mat="frame", bevel=0.004)
    for s in (-1, 1):
        pb.cyl(0.0095, 0.0095, 0.22, segs=10, loc=(s * 0.028, -0.14, 0.022), mat="chrome", bevel=0.001)
    pb.poly_extrude_x([(-0.085, -0.042), (0.08, -0.042), (0.08, 0.082), (-0.05, 0.088), (-0.085, 0.055)], 0.096, mat="shroud", bevel=0.005)
    pb.poly_extrude_x([(-0.05, 0.078), (0.31, 0.078), (0.34, 0.102), (0.28, 0.116), (-0.03, 0.114)], 0.068, mat="gunmetal", bevel=0.004)
    pb.picatinny_rail(-0.03, 0.27, 0.120, width=0.024, mat="titanium")
    for s in (-1, 1):
        pb.box((0.007, 0.011, 0.058), (s * 0.021, 0.26, 0.148), mat="gunmetal", bevel=0.001)
    for z_r in (0.136, 0.152, 0.168):
        pb.box((0.042, 0.006, 0.005), (0, 0.26, z_r), mat="titanium", bevel=0.0005)
    pb.box((0.066, 0.26, 0.028), (0, 0.18, -0.062), mat="frame", bevel=0.004)
    pb.poly_extrude_x([(0.25, -0.044), (0.45, -0.028), (0.47, 0.072), (0.27, 0.082)], 0.090, mat="shroud", bevel=0.004)
    pb.tube(0.042, 0.031, 0.30, segs=22, loc=(0, 0.44, 0.034), mat="gunmetal")
    pb.box((0.098, 0.064, 0.090), (0, 0.59, 0.034), mat="titanium", bevel=0.005)
    for s in (-1, 1):
        pb.box((0.012, 0.048, 0.016), (s * 0.048, 0.35, 0.026), mat="accent", bevel=0.001)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.036)
    pb.angled_foregrip(y_center=0.34, z_bot=-0.044)
    pb.hex_bolts([(-0.050, -0.02, 0.052), (0.050, -0.02, 0.052), (-0.047, 0.35, 0.056), (0.047, 0.35, 0.056)])
    chassis = pb.to_object("WeaponGrenadeChassis", root)

    drum_pivot = (0.0, 0.165, 0.016)
    pb_drum = PartBuilder(pal)
    pb_drum.cyl(0.072, 0.072, 0.138, segs=24, loc=drum_pivot, mat="gunmetal", bevel=0.004)
    pb_drum.cyl(0.024, 0.024, 0.156, segs=12, loc=drum_pivot, mat="chrome", bevel=0.002)
    for k in range(6):
        ang = k * math.pi / 3.0
        cx, cz = math.cos(ang) * 0.044, drum_pivot[2] + math.sin(ang) * 0.044
        pb_drum.cyl(0.019, 0.019, 0.148, segs=12, loc=(cx, drum_pivot[1], cz), mat="copper", bevel=0.002)
        ang_r = ang + math.pi / 6.0
        pb_drum.box((0.012, 0.125, 0.018), (math.cos(ang_r) * 0.070, drum_pivot[1], drum_pivot[2] + math.sin(ang_r) * 0.070), rot=(0, ang_r, 0), mat="titanium", bevel=0.002)
    ammo_drum = pb_drum.to_object("AmmoDrum", root, pivot=drum_pivot)

    bake_weapon_objs_to_single_pbr("grenade", [chassis, ammo_drum])

    def _glow(g):
        g.box((0.030, 0.006, 0.010), (0, -0.088, 0.058), mat="e", bevel=0.001)
        g.box((0.008, 0.008, 0.014), (0, 0.26, 0.178), mat="e", bevel=0.001)
    build_emissive_obj("GrenadeGlow", _glow, m_amber, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.625, 0.034), root)
    export_glb("weapon_grenade.glb")


def build_weapon_laser():
    reset_scene()
    root = make_empty("WeaponLaserRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.16, 0.22, 0.30), accent_rgb=(0.14, 0.62, 0.84))
    m_cyan = make_emissive_material("LaserCyan", (0.06, 0.92, 1.0), strength=3.6)
    m_glass = make_optic_glass_material("OpticGlass", (0.04, 0.72, 1.0))

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.10, y_butt=-0.33, z_mid=0.002, width=0.048, mat_cheek="gunmetal")
    pb.poly_extrude_x([(-0.11, -0.036), (0.30, -0.036), (0.34, 0.004), (0.28, 0.082), (-0.09, 0.084)], 0.078, mat="frame", bevel=0.004)
    pb.poly_extrude_x([(-0.07, 0.008), (0.26, 0.018), (0.22, 0.086), (-0.05, 0.086)], 0.088, mat="shroud", bevel=0.004)
    pb.poly_extrude_x([(0.24, 0.046), (0.86, 0.046), (0.89, 0.064), (0.26, 0.078)], 0.036, mat="titanium", bevel=0.003)
    pb.poly_extrude_x([(0.24, -0.018), (0.84, -0.014), (0.86, 0.006), (0.24, 0.006)], 0.036, mat="gunmetal", bevel=0.003)
    pb.tube(0.016, 0.010, 0.60, segs=16, loc=(0, 0.58, 0.026), mat="chrome")
    for k in range(6):
        yc = 0.34 + k * 0.086
        pb.chamfer_hex_profile(0.064, 0.068, 0.020, chamfer=0.010, loc=(0, yc, 0.026), mat="frame")
        pb.cyl(0.023, 0.023, 0.014, segs=14, loc=(0, yc + 0.036, 0.026), mat="copper", bevel=0.001)
    for s in (-1, 1):
        pb.cyl(0.0085, 0.0085, 0.25, segs=10, loc=(s * 0.032, 0.44, -0.034), mat="gunmetal", bevel=0.001)
        pb.box((0.016, 0.024, 0.018), (s * 0.032, 0.56, -0.034), mat="grip", bevel=0.002)
        pb.box((0.008, 0.085, 0.012), (s * 0.046, 0.08, 0.060), mat="accent", bevel=0.001)
    pb.picatinny_rail(-0.07, 0.24, 0.090, width=0.022, mat="gunmetal")
    for ym in (0.01, 0.15):
        pb.box((0.042, 0.026, 0.042), (0, ym, 0.112), mat="frame", bevel=0.003)
    pb.cyl(0.020, 0.020, 0.22, segs=18, loc=(0, 0.08, 0.144), mat="gunmetal", bevel=0.002)
    pb.cyl(0.022, 0.033, 0.085, segs=18, loc=(0, 0.225, 0.144), mat="titanium", bevel=0.002)
    pb.tube(0.034, 0.029, 0.068, segs=18, loc=(0, 0.296, 0.144), mat="frame")
    pb.cyl(0.026, 0.022, 0.065, segs=18, loc=(0, -0.055, 0.144), mat="frame", bevel=0.002)
    pb.cyl(0.012, 0.012, 0.018, segs=12, axis="Z", loc=(0, 0.085, 0.170), mat="titanium", bevel=0.0015)
    pb.cyl(0.011, 0.011, 0.016, segs=12, axis="X", loc=(0.026, 0.085, 0.144), mat="titanium", bevel=0.0015)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.032)
    pb.angled_foregrip(y_center=0.25, z_bot=-0.040)
    pb.hex_bolts([(-0.045, 0.01, 0.052), (0.045, 0.01, 0.052), (-0.045, 0.18, 0.052), (0.045, 0.18, 0.052)])
    chassis = pb.to_object("WeaponLaserChassis", root)

    bake_weapon_objs_to_single_pbr("laser", [chassis])

    def _glow(g):
        g.box((0.016, 0.52, 0.011), (0, 0.56, 0.026), mat="e", bevel=0.001)
        for s in (-1, 1):
            g.box((0.006, 0.22, 0.007), (s * 0.045, 0.10, 0.028), mat="e", bevel=0.001)
        g.box((0.026, 0.006, 0.008), (0, -0.114, 0.056), mat="e", bevel=0.001)
    build_emissive_obj("LaserPlasmaGlow", _glow, m_cyan, parent=root)

    def _glass(g):
        g.cyl(0.028, 0.028, 0.006, segs=18, loc=(0, 0.275, 0.144), mat="e", bevel=0.0)
        g.cyl(0.020, 0.020, 0.006, segs=16, loc=(0, -0.086, 0.144), mat="e", bevel=0.0)
    build_emissive_obj("LaserOpticGlass", _glass, m_glass, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.89, 0.026), root)
    export_glb("weapon_laser.glb")


def build_weapon_mortar():
    reset_scene()
    root = make_empty("WeaponMortarRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.18, 0.28, 0.22), accent_rgb=(0.88, 0.58, 0.08))
    m_emerald = make_emissive_material("MortarEmerald", (0.06, 0.96, 0.34), strength=3.4)

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.08, y_butt=-0.29, z_mid=0.014, width=0.090)
    pb.poly_extrude_x([(-0.09, -0.054), (0.34, -0.044), (0.38, 0.028), (0.30, 0.118), (-0.06, 0.112), (-0.09, 0.072)], 0.142, mat="frame", bevel=0.006)
    pb.poly_extrude_x([(-0.05, 0.012), (0.32, 0.022), (0.28, 0.124), (-0.02, 0.120)], 0.156, mat="shroud", bevel=0.006)
    pb.tube(0.070, 0.054, 0.44, segs=22, loc=(0, 0.44, 0.056), mat="gunmetal")
    pb.tube(0.088, 0.058, 0.10, segs=22, loc=(0, 0.67, 0.056), mat="titanium")
    for s in (-1, 1):
        pb.cyl(0.024, 0.024, 0.28, segs=14, loc=(s * 0.088, 0.34, 0.052), mat="gunmetal", bevel=0.002)
        pb.cyl(0.014, 0.014, 0.26, segs=12, loc=(s * 0.088, 0.52, 0.052), mat="chrome", bevel=0.001)
        pb.box((0.026, 0.044, 0.066), (s * 0.088, 0.62, 0.052), mat="titanium", bevel=0.003)
        pb.box((0.010, 0.11, 0.022), (s * 0.082, 0.08, 0.046), mat="accent", bevel=0.0015)
        for yr in (0.14, 0.24, 0.34):
            pb.box((0.018, 0.024, 0.084), (s * 0.072, yr, -0.048), rot=(0, s * 0.28, 0), mat="titanium", bevel=0.002)
    pb.cyl(0.056, 0.056, 0.24, segs=18, loc=(0, 0.24, -0.055), mat="frame", bevel=0.004)
    pb.box((0.088, 0.24, 0.024), (0, 0.13, 0.134), mat="gunmetal", bevel=0.004)
    pb.picatinny_rail(0.02, 0.24, 0.149, width=0.026, mat="titanium")
    pb.box((0.028, 0.070, 0.048), (-0.066, 0.16, 0.136), mat="frame", bevel=0.003)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.048)
    pb.angled_foregrip(y_center=0.36, z_bot=-0.058)
    pb.hex_bolts([(-0.080, 0.02, 0.082), (0.080, 0.02, 0.082), (-0.080, 0.20, 0.082), (0.080, 0.20, 0.082)])
    chassis = pb.to_object("WeaponMortarChassis", root)

    bake_weapon_objs_to_single_pbr("mortar", [chassis])

    def _glow(g):
        for y in (0.28, 0.44, 0.58):
            g.tube(0.075, 0.069, 0.020, segs=22, loc=(0, y, 0.056), mat="e")
        g.cyl(0.050, 0.050, 0.16, segs=16, loc=(0, 0.24, -0.055), mat="e", bevel=0.001)
        g.box((0.042, 0.008, 0.012), (0, -0.065, 0.106), mat="e", bevel=0.001)
    build_emissive_obj("MortarFusionGlow", _glow, m_emerald, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.73, 0.056), root)
    export_glb("weapon_mortar.glb")


def build_weapon_plasma():
    reset_scene()
    root = make_empty("WeaponPlasmaRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.34, 0.20, 0.14), accent_rgb=(0.90, 0.56, 0.08), coil_rgb=(0.86, 0.46, 0.14))
    m_amber = make_emissive_material("PlasmaAmber", (1.0, 0.52, 0.04), strength=3.6)

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.08, y_butt=-0.28, z_mid=0.004, width=0.064)
    pb.poly_extrude_x([(-0.09, -0.042), (0.30, -0.040), (0.34, 0.022), (0.26, 0.094), (-0.07, 0.092)], 0.104, mat="frame", bevel=0.005)
    pb.poly_extrude_x([(-0.06, 0.012), (0.26, 0.024), (0.22, 0.098), (-0.04, 0.096)], 0.118, mat="shroud", bevel=0.005)
    pb.poly_extrude_x([(-0.04, 0.092), (0.48, 0.080), (0.50, 0.106), (-0.02, 0.112)], 0.056, mat="gunmetal", bevel=0.003)
    pb.picatinny_rail(-0.02, 0.34, 0.114, width=0.024, mat="titanium")
    pb.tube(0.042, 0.026, 0.26, segs=18, loc=(0, 0.44, 0.026), mat="frame")
    for k in range(7):
        pb.chamfer_hex_profile(0.102, 0.098, 0.016, chamfer=0.014, loc=(0, 0.28 + k * 0.040, 0.026), mat="copper" if k % 2 == 0 else "gunmetal")
    for s in (-1, 1):
        pb.cyl(0.032, 0.032, 0.32, segs=16, loc=(s * 0.072, 0.26, 0.024), mat="gunmetal", bevel=0.003)
        pb.cyl(0.034, 0.022, 0.050, segs=16, loc=(s * 0.072, 0.44, 0.024), mat="titanium", bevel=0.002)
        pb.box((0.010, 0.075, 0.018), (s * 0.062, 0.02, 0.052), mat="accent", bevel=0.001)
    pb.taper((0.094, 0.098), (0.072, 0.078), 0.10, loc=(0, 0.56, 0.026), mat="titanium", bevel=0.005)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.036)
    pb.angled_foregrip(y_center=0.28, z_bot=-0.046)
    pb.hex_bolts([(-0.060, 0.01, 0.064), (0.060, 0.01, 0.064), (-0.060, 0.16, 0.064), (0.060, 0.16, 0.064)])
    chassis = pb.to_object("WeaponPlasmaChassis", root)

    bake_weapon_objs_to_single_pbr("plasma", [chassis])

    def _glow(g):
        g.cyl(0.022, 0.022, 0.24, segs=14, loc=(0, 0.48, 0.026), mat="e", bevel=0.001)
        for s in (-1, 1):
            g.box((0.010, 0.22, 0.016), (s * 0.078, 0.26, 0.024), mat="e", bevel=0.001)
        g.box((0.032, 0.006, 0.010), (0, -0.088, 0.068), mat="e", bevel=0.001)
    build_emissive_obj("PlasmaCoreGlow", _glow, m_amber, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.62, 0.026), root)
    export_glb("weapon_plasma.glb")


def build_weapon_elf():
    reset_scene()
    root = make_empty("WeaponElfRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.22, 0.18, 0.34), accent_rgb=(0.56, 0.34, 0.92), coil_rgb=(0.84, 0.50, 0.20))
    m_violet = make_emissive_material("ElfViolet", (0.56, 0.24, 1.0), strength=3.6)

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.08, y_butt=-0.27, z_mid=0.002, width=0.056)
    pb.poly_extrude_x([(-0.09, -0.040), (0.28, -0.036), (0.31, 0.024), (0.24, 0.088), (-0.06, 0.086)], 0.094, mat="frame", bevel=0.005)
    pb.poly_extrude_x([(-0.05, 0.010), (0.24, 0.016), (0.20, 0.092), (-0.03, 0.090)], 0.106, mat="shroud", bevel=0.005)
    pb.picatinny_rail(-0.03, 0.20, 0.096, width=0.022, mat="gunmetal")
    pb.cyl(0.042, 0.042, 0.24, segs=18, loc=(0, 0.18, -0.062), mat="frame", bevel=0.004)
    for y_l in (0.10, 0.25):
        pb.cyl(0.046, 0.046, 0.022, segs=18, loc=(0, y_l, -0.062), mat="titanium", bevel=0.002)
    pb.cyl(0.050, 0.042, 0.12, segs=18, loc=(0, 0.31, 0.026), mat="gunmetal", bevel=0.003)
    for k in range(5):
        pb.cyl(0.058, 0.058, 0.015, segs=18, loc=(0, 0.06 + k * 0.054, 0.026), mat="copper", bevel=0.0015)
    for s in (-1, 1):
        fork_rings = []
        pts = [
            (s * 0.036, 0.34, 0.026, 0.018, 0.026),
            (s * 0.074, 0.42, 0.026, 0.016, 0.024),
            (s * 0.088, 0.52, 0.026, 0.014, 0.020),
            (s * 0.072, 0.60, 0.026, 0.012, 0.016),
            (s * 0.050, 0.64, 0.026, 0.009, 0.012),
        ]
        for x, y, z, rx, rz in pts:
            fork_rings.append([(x + math.cos(2*math.pi*k/8)*rx, y, z + math.sin(2*math.pi*k/8)*rz) for k in range(8)])
        pb.loft(fork_rings, mat="titanium")
        for yw, xw in ((0.44, 0.078), (0.50, 0.086), (0.56, 0.080)):
            pb.cyl(0.022, 0.022, 0.016, segs=12, loc=(s * xw, yw, 0.026), mat="copper", bevel=0.001)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.034)
    pb.angled_foregrip(y_center=0.22, z_bot=-0.092)
    pb.hex_bolts([(-0.054, 0.01, 0.056), (0.054, 0.01, 0.056), (-0.054, 0.16, 0.056), (0.054, 0.16, 0.056)])
    chassis = pb.to_object("WeaponElfChassis", root)

    bake_weapon_objs_to_single_pbr("elf", [chassis])

    def _glow(g):
        g.cyl(0.022, 0.012, 0.22, segs=14, loc=(0, 0.42, 0.026), mat="e", bevel=0.001)
        for s in (-1, 1):
            g.cyl(0.015, 0.015, 0.042, segs=12, axis="X", loc=(s * 0.040, 0.635, 0.026), mat="e", bevel=0.001)
        for yr in (0.085, 0.195, 0.305):
            g.tube(0.062, 0.055, 0.012, segs=18, loc=(0, yr, 0.026), mat="e")
        g.box((0.030, 0.006, 0.010), (0, -0.090, 0.062), mat="e", bevel=0.001)
    build_emissive_obj("ElfArcGlow", _glow, m_violet, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.65, 0.026), root)
    export_glb("weapon_elf.glb")


def build_weapon_blaster():
    reset_scene()
    root = make_empty("WeaponBlasterRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.36, 0.14, 0.20), accent_rgb=(0.86, 0.18, 0.34))
    m_ruby = make_emissive_material("BlasterRuby", (1.0, 0.08, 0.28), strength=3.6)

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.08, y_butt=-0.26, z_mid=-0.002, width=0.052)
    pb.poly_extrude_x([(-0.09, -0.040), (0.24, -0.036), (0.27, 0.026), (0.20, 0.086), (-0.07, 0.084)], 0.086, mat="frame", bevel=0.004)
    pb.poly_extrude_x([(-0.05, 0.010), (0.20, 0.018), (0.18, 0.090), (-0.04, 0.088)], 0.096, mat="shroud", bevel=0.004)
    pb.picatinny_rail(-0.04, 0.20, 0.094, width=0.022, mat="gunmetal")
    for s in (-1, 1):
        pb.poly_extrude_x([(0.16, -0.024), (0.33, -0.014), (0.35, 0.068), (0.18, 0.084)], 0.018, x_center=s * 0.048, mat="titanium", bevel=0.0025)
    pb.poly_extrude_x([(0.24, 0.058), (0.56, 0.052), (0.58, 0.072), (0.26, 0.082)], 0.044, mat="gunmetal", bevel=0.003)
    pb.poly_extrude_x([(0.24, -0.024), (0.55, -0.018), (0.56, 0.002), (0.24, 0.002)], 0.044, mat="frame", bevel=0.003)
    for k in range(5):
        pb.chamfer_hex_profile(0.082, 0.082, 0.014, chamfer=0.012, loc=(0, 0.33 + k * 0.046, 0.028), mat="gunmetal")
    pb.chamfer_hex_profile(0.074, 0.090, 0.044, chamfer=0.012, loc=(0, 0.565, 0.028), mat="titanium")
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.034)
    pb.angled_foregrip(y_center=0.25, z_bot=-0.042)
    pb.hex_bolts([(-0.049, 0.00, 0.054), (0.049, 0.00, 0.054), (-0.049, 0.14, 0.054), (0.049, 0.14, 0.054)])
    chassis = pb.to_object("WeaponBlasterChassis", root)

    bake_weapon_objs_to_single_pbr("blaster", [chassis])

    def _glow(g):
        g.cyl(0.028, 0.028, 0.11, segs=6, loc=(0, 0.24, 0.028), mat="e", bevel=0.002)
        g.cyl(0.015, 0.011, 0.26, segs=12, loc=(0, 0.45, 0.028), mat="e", bevel=0.001)
        for s in (-1, 1):
            g.box((0.007, 0.22, 0.009), (s * 0.045, 0.42, 0.028), mat="e", bevel=0.001)
        g.box((0.028, 0.006, 0.008), (0, -0.092, 0.058), mat="e", bevel=0.001)
    build_emissive_obj("BlasterRubyGlow", _glow, m_ruby, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.60, 0.028), root)
    export_glb("weapon_blaster.glb")


def build_weapon_targeter():
    reset_scene()
    root = make_empty("WeaponTargeterRoot", (0, 0, 0))
    pal = make_weapon_palette(shroud_rgb=(0.18, 0.28, 0.24), accent_rgb=(0.86, 0.60, 0.08))
    m_emerald = make_emissive_material("TargeterEmerald", (0.08, 0.96, 0.42), strength=3.4)
    m_glass = make_optic_glass_material("OpticGlass", (0.06, 0.88, 0.42))

    pb = PartBuilder(pal)
    pb.skeletal_stock(y_join=-0.07, y_butt=-0.22, z_mid=0.006, width=0.066)
    pb.poly_extrude_x([(-0.08, -0.036), (0.20, -0.034), (0.23, 0.034), (0.17, 0.086), (-0.06, 0.084)], 0.114, mat="frame", bevel=0.005)
    pb.poly_extrude_x([(-0.05, 0.012), (0.18, 0.016), (0.16, 0.088), (-0.04, 0.086)], 0.126, mat="shroud", bevel=0.005)
    for s in (-1, 1):
        pb.tube(0.036, 0.028, 0.24, segs=20, loc=(s * 0.044, 0.26, 0.044), mat="gunmetal")
        pb.cyl(0.040, 0.040, 0.028, segs=20, loc=(s * 0.044, 0.30, 0.044), mat="grip", bevel=0.002)
        pb.box((0.010, 0.065, 0.014), (s * 0.066, 0.05, 0.052), mat="accent", bevel=0.001)
    pb.tube(0.024, 0.016, 0.26, segs=16, loc=(0, 0.32, 0.006), mat="titanium")
    pb.cyl(0.028, 0.024, 0.036, segs=16, loc=(0, 0.44, 0.006), mat="chrome", bevel=0.002)
    pb.box((0.034, 0.064, 0.044), (0, 0.07, 0.098), mat="frame", bevel=0.003)
    pb.cyl(0.052, 0.018, 0.022, segs=20, loc=(0, 0.10, 0.144), rot=(-0.65, 0, 0), mat="titanium", bevel=0.002)
    pb.cyl(0.007, 0.007, 0.052, segs=10, loc=(0, 0.122, 0.157), rot=(-0.65, 0, 0), mat="copper", bevel=0.001)
    pb.pistol_grip_assembly(y_grip=-0.02, z_top=-0.034)
    pb.angled_foregrip(y_center=0.22, z_bot=-0.044)
    pb.hex_bolts([(-0.064, 0.00, 0.056), (0.064, 0.00, 0.056), (-0.064, 0.13, 0.056), (0.064, 0.13, 0.056)])
    chassis = pb.to_object("WeaponTargeterChassis", root)

    bake_weapon_objs_to_single_pbr("targeter", [chassis])

    def _glow(g):
        g.cyl(0.014, 0.014, 0.016, segs=14, loc=(0, 0.455, 0.006), mat="e", bevel=0.001)
        g.cyl(0.010, 0.010, 0.014, segs=12, loc=(0, 0.138, 0.167), rot=(-0.65, 0, 0), mat="e", bevel=0.001)
        g.box((0.066, 0.008, 0.018), (0, -0.082, 0.058), mat="e", bevel=0.001)
    build_emissive_obj("TargeterGlow", _glow, m_emerald, parent=root)

    def _glass(g):
        for s in (-1, 1):
            g.cyl(0.028, 0.028, 0.006, segs=18, loc=(s * 0.044, 0.372, 0.044), mat="e", bevel=0.0)
    build_emissive_obj("TargeterOpticGlass", _glass, m_glass, parent=root)

    make_empty("MuzzlePoint", (0.0, 0.47, 0.006), root)
    export_glb("weapon_targeter.glb")


def _add_anatomical_tube(bm, spine_pts, segs=14, mat_idx=0):
    vrings = []
    for i, (pos, rx, rz, roll) in enumerate(spine_pts):
        p = Vector(pos)
        if i == 0:
            tang = (Vector(spine_pts[1][0]) - p).normalized()
        elif i == len(spine_pts) - 1:
            tang = (p - Vector(spine_pts[i - 1][0])).normalized()
        else:
            tang = (Vector(spine_pts[i + 1][0]) - Vector(spine_pts[i - 1][0])).normalized()
        up_ref = Vector((0, 0, 1)) if abs(tang.z) < 0.92 else Vector((1, 0, 0))
        right = tang.cross(up_ref).normalized()
        up = right.cross(tang).normalized()
        cr, sr = math.cos(roll), math.sin(roll)
        r_vec = right * cr + up * sr
        u_vec = -right * sr + up * cr
        ring = []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            ca, sa = math.cos(a), math.sin(a)
            sx = math.copysign(abs(ca) ** 0.86, ca) * rx
            sz = math.copysign(abs(sa) ** 0.86, sa) * rz
            ring.append(bm.verts.new(p + r_vec * sx + u_vec * sz))
        vrings.append(ring)

    new_faces = []
    for r_i in range(len(vrings) - 1):
        a, b = vrings[r_i], vrings[r_i + 1]
        for k in range(segs):
            nk = (k + 1) % segs
            new_faces.append(bm.faces.new((a[k], a[nk], b[nk], b[k])))
    new_faces.append(bm.faces.new(list(reversed(vrings[0]))))
    new_faces.append(bm.faces.new(vrings[-1]))
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)
    for f in new_faces:
        f.material_index = mat_idx
        f.smooth = True


def _add_faceted_plate(bm, size_a, size_b, length, loc, rot, mat_idx=0, bevel=0.005):
    before_v = set(bm.verts)
    before_f = set(bm.faces)
    hl = length * 0.5
    ax, az = size_a[0] * 0.5, size_a[1] * 0.5
    bx, bz = size_b[0] * 0.5, size_b[1] * 0.5
    pts = [
        (-ax, -hl, -az), (ax, -hl, -az), (ax, -hl, az), (-ax, -hl, az),
        (-bx,  hl, -bz), (bx,  hl, -bz), (bx,  hl, bz), (-bx,  hl, bz),
    ]
    vs = [bm.verts.new(p) for p in pts]
    for q in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        bm.faces.new([vs[i] for i in q])
    edges = list({e for v in vs for e in v.link_edges})
    bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    new_v = [v for v in bm.verts if v not in before_v]
    new_f = [f for f in bm.faces if f not in before_f]
    bmesh.ops.recalc_face_normals(bm, faces=new_f)
    m = Matrix.Translation(loc) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m, verts=new_v)
    for f in new_f:
        f.material_index = mat_idx
        f.smooth = True


def build_viewmodel_arms():
    reset_scene()
    root = make_empty("ViewmodelArmsRoot", (0, 0, 0))

    m_primary_src = make_bake_source_material(
        "ArmorPrimaryBakeSrc", base_rgb=(0.76, 0.78, 0.80), edge_rgb=(0.96, 0.97, 0.99),
        metallic=0.18, rough_base=0.52, rough_var=0.08, bevel_radius=0.005, edge_wear=0.68, cc0_id="painted_metal_shutter",
    )
    m_faction_src = make_bake_source_material(
        "ArmorFactionBakeSrc", base_rgb=(0.80, 0.81, 0.83), edge_rgb=(0.98, 0.99, 1.0),
        metallic=0.18, rough_base=0.50, rough_var=0.08, bevel_radius=0.0045, edge_wear=0.72, cc0_id="painted_metal_shutter",
    )
    m_trim = make_emissive_material("ArmorTrim", (0.78, 0.80, 0.84), strength=0.0)
    m_trim.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 0.84
    m_trim.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.28

    m_carb = make_emissive_material("CarbonUndersuit", (0.14, 0.16, 0.20), strength=0.0)
    m_carb.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 0.12
    m_carb.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.80

    m_glow = make_emissive_material("VisorGlow", (0.16, 0.92, 1.0), strength=2.6)

    bm_pri, bm_fac, bm_trm, bm_crb, bm_glw = bmesh.new(), bmesh.new(), bmesh.new(), bmesh.new(), bmesh.new()

    _add_anatomical_tube(bm_crb, [
        ((0.125, -0.375, -0.225), 0.048, 0.044, -0.22),
        ((0.086, -0.255, -0.172), 0.042, 0.038, -0.20),
        ((0.046, -0.145, -0.126), 0.033, 0.029, -0.18),
        ((0.026, -0.092, -0.104), 0.031, 0.026, -0.14),
        ((0.012, -0.044, -0.086), 0.033, 0.024, -0.10),
    ], segs=16)
    for t in (0.0, 0.35, 0.70):
        px, py, pz = 0.046 - t * 0.018, -0.142 + t * 0.048, -0.124 + t * 0.020
        _add_anatomical_tube(bm_crb, [
            ((px + 0.004, py - 0.008, pz - 0.004), 0.036, 0.032, -0.18),
            ((px - 0.004, py + 0.008, pz + 0.004), 0.036, 0.032, -0.18),
        ], segs=14)
    _add_anatomical_tube(bm_crb, [
        ((0.018, -0.016, -0.068), 0.0095, 0.0090, 0.0),
        ((0.016,  0.014, -0.062), 0.0085, 0.0082, 0.0),
        ((0.006,  0.030, -0.058), 0.0072, 0.0070, 0.0),
    ], segs=10)
    for fz, fy_off, r_f in ((-0.084, 0.0, 0.0096), (-0.102, -0.006, 0.0090), (-0.119, -0.012, 0.0080)):
        _add_anatomical_tube(bm_crb, [
            ((0.016, -0.022 + fy_off, fz), r_f, r_f * 0.92, 0.0),
            ((0.010,  0.004 + fy_off, fz - 0.004), r_f * 0.92, r_f * 0.88, 0.0),
            ((-0.014, 0.008 + fy_off, fz - 0.006), r_f * 0.84, r_f * 0.80, 0.0),
            ((-0.024, -0.012 + fy_off, fz - 0.004), r_f * 0.72, r_f * 0.72, 0.0),
        ], segs=10)
    _add_anatomical_tube(bm_crb, [
        ((-0.012, -0.052, -0.072), 0.012, 0.010, 0.0),
        ((-0.026, -0.032, -0.060), 0.0105, 0.0095, 0.0),
        ((-0.024, -0.008, -0.056), 0.0088, 0.0082, 0.0),
    ], segs=10)
    _add_anatomical_tube(bm_pri, [
        ((0.125, -0.375, -0.222), 0.056, 0.050, -0.22),
        ((0.096, -0.285, -0.184), 0.052, 0.046, -0.20),
        ((0.066, -0.195, -0.146), 0.044, 0.040, -0.18),
        ((0.048, -0.145, -0.126), 0.040, 0.035, -0.18),
    ], segs=12)
    _add_faceted_plate(bm_fac, (0.062, 0.034), (0.044, 0.024), 0.21, (0.098, -0.258, -0.154), (0.36, 0.26, -0.24), bevel=0.005)
    _add_faceted_plate(bm_fac, (0.058, 0.020), (0.052, 0.016), 0.068, (0.024, -0.048, -0.066), (0.24, 0.20, -0.16), bevel=0.004)
    _add_faceted_plate(bm_trm, (0.058, 0.018), (0.054, 0.016), 0.024, (0.018, -0.014, -0.064), (0.22, 0.16, -0.14), bevel=0.003)
    # Bolted chamfered individual knuckle armor plates & segmented finger-bridge guards (right hand)
    for kz, ky in ((-0.068, -0.006), (-0.084, -0.008), (-0.101, -0.014), (-0.118, -0.020)):
        _add_faceted_plate(bm_trm, (0.016, 0.014), (0.013, 0.011), 0.015, (0.020, ky, kz), (0.18, 0.14, -0.12), bevel=0.002)
        _add_faceted_plate(bm_pri, (0.014, 0.012), (0.011, 0.010), 0.014, (0.015, ky + 0.018, kz - 0.002), (0.12, 0.10, -0.10), bevel=0.002)
    # Right forearm outer bolted tactical armor rib + wrist latch
    _add_faceted_plate(bm_trm, (0.018, 0.016), (0.014, 0.012), 0.14, (0.068, -0.225, -0.132), (0.36, 0.22, -0.24), bevel=0.003)
    _add_faceted_plate(bm_trm, (0.088, 0.076), (0.082, 0.070), 0.028, (0.050, -0.148, -0.128), (0.36, 0.0, -0.24), bevel=0.004)

    _add_anatomical_tube(bm_crb, [
        ((-0.265, -0.155, -0.245), 0.050, 0.046, 0.56),
        ((-0.185, -0.025, -0.182), 0.044, 0.040, 0.52),
        ((-0.105,  0.095, -0.124), 0.034, 0.030, 0.46),
        ((-0.064,  0.158, -0.094), 0.031, 0.026, 0.38),
        ((-0.028,  0.222, -0.074), 0.034, 0.024, 0.28),
    ], segs=16)
    for t in (0.0, 0.35, 0.70):
        px, py, pz = -0.105 + t * 0.036, 0.095 + t * 0.056, -0.124 + t * 0.026
        _add_anatomical_tube(bm_crb, [
            ((px - 0.005, py - 0.007, pz - 0.004), 0.037, 0.033, 0.46),
            ((px + 0.005, py + 0.007, pz + 0.004), 0.037, 0.033, 0.46),
        ], segs=14)
    for fy, r_f in ((0.258, 0.0094), (0.240, 0.0096), (0.222, 0.0090), (0.205, 0.0080)):
        _add_anatomical_tube(bm_crb, [
            ((-0.014, fy, -0.080), r_f, r_f * 0.90, 0.0),
            (( 0.016, fy + 0.004, -0.078), r_f * 0.92, r_f * 0.88, 0.0),
            (( 0.030, fy + 0.002, -0.058), r_f * 0.82, r_f * 0.80, 0.0),
        ], segs=10)
    _add_anatomical_tube(bm_crb, [
        ((-0.044, 0.205, -0.068), 0.0115, 0.010, 0.0),
        ((-0.052, 0.236, -0.052), 0.010, 0.0092, 0.0),
        ((-0.046, 0.264, -0.044), 0.0086, 0.0080, 0.0),
    ], segs=10)
    _add_anatomical_tube(bm_pri, [
        ((-0.265, -0.155, -0.242), 0.058, 0.052, 0.56),
        ((-0.205, -0.055, -0.194), 0.053, 0.047, 0.52),
        ((-0.140,  0.048, -0.145), 0.045, 0.041, 0.48),
        ((-0.105,  0.095, -0.124), 0.040, 0.036, 0.46),
    ], segs=12)
    _add_faceted_plate(bm_fac, (0.064, 0.036), (0.046, 0.024), 0.22, (-0.188, -0.006, -0.156), (0.38, -0.30, 0.58), bevel=0.005)
    _add_faceted_plate(bm_fac, (0.022, 0.056), (0.018, 0.048), 0.072, (-0.058, 0.206, -0.074), (-0.08, 0.34, 0.30), bevel=0.004)
    _add_faceted_plate(bm_trm, (0.088, 0.076), (0.082, 0.070), 0.028, (-0.108, 0.090, -0.126), (0.38, 0.0, 0.58), bevel=0.004)
    # Left hand bolted knuckle armor plates & segmented finger guards + forearm tactical rib
    for fy in (0.256, 0.238, 0.220, 0.203):
        _add_faceted_plate(bm_trm, (0.016, 0.014), (0.013, 0.011), 0.015, (-0.016, fy, -0.084), (-0.08, 0.30, 0.28), bevel=0.002)
        _add_faceted_plate(bm_pri, (0.014, 0.012), (0.011, 0.010), 0.014, ( 0.014, fy + 0.004, -0.082), (-0.05, 0.22, 0.22), bevel=0.002)
    _add_faceted_plate(bm_trm, (0.018, 0.016), (0.014, 0.012), 0.15, (-0.165, 0.015, -0.134), (0.38, -0.22, 0.58), bevel=0.003)
    _add_faceted_plate(bm_glw, (0.014, 0.010), (0.014, 0.010), 0.046, (-0.142, 0.048, -0.106), (0.38, -0.15, 0.58), bevel=0.001)

    def _bm_to_obj(bm, name, mat):
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(name)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(mat)
        obj.parent = root
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
        return obj

    obj_pri = _bm_to_obj(bm_pri, "GauntletsArmorPrimary", m_primary_src)
    obj_fac = _bm_to_obj(bm_fac, "GauntletsArmorFaction", m_faction_src)
    obj_trm = _bm_to_obj(bm_trm, "GauntletsArmorTrim", m_trim)
    obj_crb = _bm_to_obj(bm_crb, "GauntletsCarbon", m_carb)
    obj_glw = _bm_to_obj(bm_glw, "GauntletsTelemetry", m_glow)

    for o in (obj_trm, obj_crb, obj_glw):
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.01)
        bpy.ops.object.mode_set(mode="OBJECT")

    baked = bake_weapon_objs_to_single_pbr("gauntlets", [obj_pri, obj_fac], res=1024)
    baked.name = "ArmorPrimary"
    fac_mat = baked.copy()
    fac_mat.name = "ArmorFaction"
    obj_fac.data.materials.clear()
    obj_fac.data.materials.append(fac_mat)
    export_glb("viewmodel_arms.glb")


def render_weapons_studio_sheet(out_jpg_path):
    print(f"\n=== Rendering AAA Weapons & Gauntlets Studio Contact Sheet -> {out_jpg_path} ===")
    items = [
        ("weapon_discus.glb",   "01. ARC DISCUS (SPINFUSOR)",   False),
        ("weapon_chaingun.glb", "02. ROTARY CHAINGUN",          False),
        ("weapon_grenade.glb",  "03. GRENADE LAUNCHER",         False),
        ("weapon_laser.glb",    "04. RAIL LASER RIFLE",         False),
        ("weapon_mortar.glb",   "05. FUSION MORTAR",            False),
        ("weapon_plasma.glb",   "06. PLASMA CANNON",            False),
        ("weapon_elf.glb",      "07. ELF PROJECTOR",            False),
        ("weapon_blaster.glb",  "08. RICOCHET BLASTER",         False),
        ("weapon_targeter.glb", "09. TARGETING LASER",          False),
        ("viewmodel_arms.glb",  "10. 1P ARMORED GAUNTLETS",     True),
    ]

    tile_w, tile_h = 640, 440
    cols, rows = 5, 2
    tmp_dir = os.path.join(BAKE_DIR, "studio_tiles")
    os.makedirs(tmp_dir, exist_ok=True)
    tile_entries = []

    for idx, (fname, label, is_arms) in enumerate(items):
        glb_path = os.path.join(OUT_DIR, fname)
        if not os.path.exists(glb_path):
            continue

        reset_scene()
        scene = bpy.context.scene
        configure_cycles(scene, samples=32, denoise=True, prefer_gpu=True)
        scene.render.resolution_x = tile_w
        scene.render.resolution_y = tile_h
        scene.render.image_settings.file_format = "PNG"
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Punchy"
        scene.view_settings.exposure = 0.50

        world = bpy.data.worlds.new("StudioWorld")
        scene.world = world
        world.use_nodes = True
        bg = world.node_tree.nodes["Background"]
        bg.inputs["Color"].default_value = (0.028, 0.038, 0.056, 1.0)
        bg.inputs["Strength"].default_value = 0.95

        bpy.ops.import_scene.gltf(filepath=glb_path)
        if is_arms:
            discus_path = os.path.join(OUT_DIR, "weapon_discus.glb")
            if os.path.exists(discus_path):
                bpy.ops.import_scene.gltf(filepath=discus_path)
            for m in bpy.data.materials:
                if not m.use_nodes:
                    continue
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if not bsdf:
                    continue
                if m.name.startswith("ArmorPrimary"):
                    mul = m.node_tree.nodes.new("ShaderNodeMix")
                    mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
                    mul.inputs["Factor"].default_value = 1.0
                    mul.inputs["B"].default_value = (0.24, 0.28, 0.34, 1.0)
                    if bsdf.inputs["Base Color"].is_linked:
                        m.node_tree.links.new(bsdf.inputs["Base Color"].links[0].from_socket, mul.inputs["A"])
                    m.node_tree.links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
                elif m.name.startswith("ArmorFaction"):
                    mul = m.node_tree.nodes.new("ShaderNodeMix")
                    mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
                    mul.inputs["Factor"].default_value = 1.0
                    mul.inputs["B"].default_value = (0.82, 0.14, 0.18, 1.0)
                    if bsdf.inputs["Base Color"].is_linked:
                        m.node_tree.links.new(bsdf.inputs["Base Color"].links[0].from_socket, mul.inputs["A"])
                    m.node_tree.links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])

        min_v = Vector((1e9, 1e9, 1e9))
        max_v = Vector((-1e9, -1e9, -1e9))
        for o in bpy.context.scene.objects:
            if o.type != "MESH":
                continue
            for corner in o.bound_box:
                w = o.matrix_world @ Vector(corner)
                min_v.x = min(min_v.x, w.x); min_v.y = min(min_v.y, w.y); min_v.z = min(min_v.z, w.z)
                max_v.x = max(max_v.x, w.x); max_v.y = max(max_v.y, w.y); max_v.z = max(max_v.z, w.z)
        center = (min_v + max_v) * 0.5
        extent = max((max_v - min_v).length, 0.52)

        def add_area(name, loc, target, energy, size, color):
            ld = bpy.data.lights.new(name, type="AREA")
            ld.energy = energy; ld.size = size; ld.color = color
            lo = bpy.data.objects.new(name, ld)
            lo.location = loc
            lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            bpy.context.collection.objects.link(lo)

        add_area("Key", center + Vector((1.7, 1.2, 1.6)), center, 220.0, 1.3, (1.0, 0.96, 0.90))
        add_area("Rim", center + Vector((-1.8, -1.2, 1.2)), center, 150.0, 1.1, (0.48, 0.78, 1.0))
        add_area("Fill", center + Vector((0.4, -1.7, -0.5)), center, 72.0, 1.8, (0.85, 0.90, 1.0))

        cam_data = bpy.data.cameras.new("Cam")
        cam_data.lens = 48.0 if not is_arms else 40.0
        cam_obj = bpy.data.objects.new("Cam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        if is_arms:
            target = Vector((0.02, 0.14, -0.02))
            cam_pos = Vector((-0.26, -0.44, 0.18))
            cam_obj.location = cam_pos
            cam_obj.rotation_euler = (target - cam_pos).to_track_quat("-Z", "Y").to_euler()
        else:
            cam_pos = center + Vector((1.24, -0.34, 0.34)) * (extent * 1.18)
            cam_obj.location = cam_pos
            cam_obj.rotation_euler = (center - cam_pos).to_track_quat("-Z", "Y").to_euler()

        tile_path = os.path.join(tmp_dir, f"tile_{idx:02d}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tile_entries.append({"path": tile_path, "label": label})

    manifest_path = os.path.join(tmp_dir, "weapons_manifest.json")
    with open(manifest_path, "w") as f:
        json.dump({
            "title": "STARCREST v16 (STARCREST-100) — AAA HARD-SURFACE 1P ARSENAL & ARMORED GAUNTLETS",
            "subtitle": "All 9 Weapons + Anatomical 1P Gauntlets | Blender 5.3.1 Cycles Metal Bevel Normals + Baked AO + Edge-Wear PBR",
            "cols": cols, "rows": rows, "tileW": tile_w, "tileH": tile_h,
            "tiles": tile_entries, "outPath": out_jpg_path,
        }, f, indent=2)

    node_bin = "/Users/warren/.local/bin/node" if os.path.exists("/Users/warren/.local/bin/node") else "node"
    subprocess.run([node_bin, os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest_path], check=True)


def main():
    t0 = time.time()
    print("=" * 92)
    print("Starcrest v16 (STARCREST-100) — AAA Hard-Surface Weapons & 1P Gauntlets | Blender", bpy.app.version_string)
    print("=" * 92)
    builders = {
        "discus": build_weapon_discus,
        "chaingun": build_weapon_chaingun,
        "grenade": build_weapon_grenade,
        "laser": build_weapon_laser,
        "mortar": build_weapon_mortar,
        "plasma": build_weapon_plasma,
        "elf": build_weapon_elf,
        "blaster": build_weapon_blaster,
        "targeter": build_weapon_targeter,
        "arms": build_viewmodel_arms,
    }
    only = None
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only = set(sys.argv[idx + 1].split(","))
    render_sheet = None
    if "--render-sheet" in sys.argv:
        idx = sys.argv.index("--render-sheet")
        if idx + 1 < len(sys.argv):
            render_sheet = sys.argv[idx + 1]
    if "--render-only" not in sys.argv:
        for k, fn in builders.items():
            if only is not None and k not in only:
                continue
            fn()
    if render_sheet:
        render_weapons_studio_sheet(render_sheet)
    print(f"\n=== STARCREST-100 Pipeline finished in {time.time() - t0:.1f}s ===")


if __name__ == "__main__":
    main()
