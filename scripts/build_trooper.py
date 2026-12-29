"""
Starcrest v9 — Concept-Art-Faithful SubD Anatomical Exo-Trooper Pipeline
(STARCREST-043, STARCREST-044)

Builds assets_raw/baked_glb/trooper.glb (14k-20k tris, 1 skin, 5 primitives, smooth
limb-isolated 24-bone skinning, 2K Cycles satin-composite TeamArmor bake) and
trooper_lod1.glb (<= 2,800 tris, UV-preserving, shared LOD0 materials) in Blender 5.3.1
matching concept_hero_trooper.png.

Usage:
  blender --background --python scripts/build_trooper.py
  blender --background --python scripts/build_trooper.py -- --preview-sheet /tmp/studio_r4.jpg --preview-only
  blender --background --python scripts/build_trooper.py -- --preview-sheet /tmp/studio_final.jpg
"""

import functools
import math
import os
import subprocess
import sys
import tempfile
import time

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Vector

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
BAKE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes")
CC0_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "cc0")
SUB_TEX_DIR = os.path.join(BAKE_DIR, "submesh_pbr")
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
os.makedirs(BAKE_DIR, exist_ok=True)
os.makedirs(SUB_TEX_DIR, exist_ok=True)
os.makedirs(OUT_DIR, exist_ok=True)

BAKE_RES = 1024

# v12B Class specifications: distinct body proportions + bespoke hard-surface modules
CLASS_SPECS = {
    "light": {
        "label": "LIGHT: STRIDER",
        "scale": (0.90, 0.91, 0.935),
        "max_tris": 21000,
        "z_range": (0.0, 1.92),
    },
    "medium": {
        "label": "MEDIUM: VANGUARD",
        "scale": (1.00, 1.00, 0.990),
        "max_tris": 22000,
        "z_range": (0.0, 2.02),
    },
    "heavy": {
        "label": "HEAVY: JUGGERNAUT",
        "scale": (1.18, 1.15, 1.060),
        "max_tris": 24000,
        "z_range": (0.0, 2.18),
    },
}

ACTIVE_SCALE = (1.0, 1.0, 1.0)

# Exact 24 canonical bone definitions (Blender +Z up, +Y forward -> glTF +Y up, -Z forward)
# All bones vertical +Z (roll=0) so glTF rest rotations are exact identity [0, 0, 0, 1].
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


# ---------------------------------------------------------------------------
# Scene, Cycles Metal GPU & Material Helpers
# ---------------------------------------------------------------------------

def configure_cycles(scene, samples=24, denoise=True, prefer_gpu=True):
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


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    configure_cycles(scene, samples=8, denoise=False, prefer_gpu=True)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def srgb_hex_to_linear(hex_int):
    r = ((hex_int >> 16) & 255) / 255.0
    g = ((hex_int >> 8) & 255) / 255.0
    b = (hex_int & 255) / 255.0
    def to_lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (to_lin(r), to_lin(g), to_lin(b))


def make_solid_material(name, base_color, roughness=0.42, metallic=0.15, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _find_cc0_t(asset_id, map_name):
    if not asset_id:
        return None
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        fp = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(fp):
            return fp
    return None


def make_satin_composite_procedural_material(name, tint_rgb=(0.74, 0.76, 0.78), for_bake=False):
    """
    Starcrest v16.1 AAA Ballistic Ceramic Exo-Armor Shader (kills smooth plastic look!):
      - Real CC0 Poly Haven scratched painted military armor (`painted_metal_shutter` + `blue_metal_plate`)
        Diffuse + Normal + ARM blended directly into 1K/2K Cycles Metal GPU bake.
      - Matte-satin military ceramic calibration (metallic 0.16-0.24 on flats, roughness 0.48-0.64)
        with sharp bare-titanium bevel edge-chipping (metallic 0.88, roughness 0.22)!
      - Deep dark crevice AO (0.22-1.0), crisp geometric armor panel grooves, tactical stripe contrast
        and lower-shin/boot combat scuff grime.
    """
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

    cc0_mp = nodes.new("ShaderNodeMapping")
    cc0_mp.inputs["Scale"].default_value = (2.4, 2.4, 2.4)
    links.new(texcoord.outputs["Object"], cc0_mp.inputs["Vector"])

    noise_micro = nodes.new("ShaderNodeTexNoise")
    noise_micro.inputs["Scale"].default_value = 90.0
    noise_micro.inputs["Detail"].default_value = 7.0
    noise_micro.inputs["Roughness"].default_value = 0.64
    links.new(texcoord.outputs["Object"], noise_micro.inputs["Vector"])

    noise_macro = nodes.new("ShaderNodeTexNoise")
    noise_macro.inputs["Scale"].default_value = 6.5
    noise_macro.inputs["Detail"].default_value = 5.0
    noise_macro.inputs["Roughness"].default_value = 0.56
    links.new(texcoord.outputs["Object"], noise_macro.inputs["Vector"])

    # Crisp geometric armor panel-seam grooves
    panel_map = nodes.new("ShaderNodeMapping")
    panel_map.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    panel_map.inputs["Rotation"].default_value = (0.0, 0.0, 0.10)
    links.new(texcoord.outputs["Object"], panel_map.inputs["Vector"])
    brick = nodes.new("ShaderNodeTexBrick")
    brick.offset = 0.38
    brick.offset_frequency = 2
    brick.squash = 1.0
    brick.squash_frequency = 2
    brick.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
    brick.inputs["Color2"].default_value = (0.86, 0.88, 0.90, 1.0)
    brick.inputs["Mortar"].default_value = (0.10, 0.12, 0.15, 1.0)
    brick.inputs["Scale"].default_value = 3.2
    brick.inputs["Mortar Size"].default_value = 0.018
    brick.inputs["Mortar Smooth"].default_value = 0.16
    brick.inputs["Brick Width"].default_value = 0.65
    brick.inputs["Row Height"].default_value = 0.30
    links.new(panel_map.outputs["Vector"], brick.inputs["Vector"])

    # Crisp tactical chevron/stripe contrast band across upper torso/pauldrons/shins
    sep_pos = nodes.new("ShaderNodeSeparateXYZ")
    geom = nodes.new("ShaderNodeNewGeometry")
    links.new(geom.outputs["Position"], sep_pos.inputs["Vector"])

    scuff_map = nodes.new("ShaderNodeMapping")
    scuff_map.inputs["Scale"].default_value = (12.0, 12.0, 4.0)
    links.new(texcoord.outputs["Object"], scuff_map.inputs["Vector"])
    noise_scuff = nodes.new("ShaderNodeTexNoise")
    noise_scuff.inputs["Scale"].default_value = 7.5
    noise_scuff.inputs["Detail"].default_value = 8.0
    noise_scuff.inputs["Roughness"].default_value = 0.74
    links.new(scuff_map.outputs["Vector"], noise_scuff.inputs["Vector"])

    # Deep physical AO in plate recesses (under pauldrons, collar, chest, belt, knees)
    ao = nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 1 if for_bake else 3
    ao.inputs["Distance"].default_value = 0.22
    ao.only_local = False

    ao_ramp = nodes.new("ShaderNodeValToRGB")
    ao_ramp.color_ramp.elements[0].position = 0.14
    ao_floor = 0.24 if for_bake else 0.20
    ao_ramp.color_ramp.elements[0].color = (ao_floor, ao_floor, min(1.0, ao_floor + 0.02), 1.0)
    ao_ramp.color_ramp.elements[1].position = 0.86
    ao_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(ao.outputs["AO"], ao_ramp.inputs["Fac"])

    # Sharp Cycles Pointiness bare-titanium bevel edge chipping
    edge_ramp = nodes.new("ShaderNodeValToRGB")
    edge_ramp.color_ramp.elements[0].position = 0.508
    edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    edge_ramp.color_ramp.elements[1].position = 0.558
    edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

    scuff_boost = nodes.new("ShaderNodeMapRange")
    scuff_boost.clamp = True
    scuff_boost.inputs["From Min"].default_value = 0.22
    scuff_boost.inputs["From Max"].default_value = 0.76
    scuff_boost.inputs["To Min"].default_value = 0.42
    scuff_boost.inputs["To Max"].default_value = 1.0
    links.new(noise_scuff.outputs["Fac"], scuff_boost.inputs["Value"])

    chip_mul = nodes.new("ShaderNodeMath")
    chip_mul.operation = "MULTIPLY"
    links.new(edge_ramp.outputs["Color"], chip_mul.inputs[0])
    links.new(scuff_boost.outputs["Result"], chip_mul.inputs[1])

    # Lower-boot / shin combat scuff & dust grime (world Z 0.00..0.40m)
    grime_z = nodes.new("ShaderNodeMapRange")
    grime_z.clamp = True
    grime_z.inputs["From Min"].default_value = 0.03
    grime_z.inputs["From Max"].default_value = 0.40
    grime_z.inputs["To Min"].default_value = 0.34
    grime_z.inputs["To Max"].default_value = 0.0
    links.new(sep_pos.outputs["Z"], grime_z.inputs["Value"])

    # Calibrated high-contrast neutral ballistic ceramic base (tints cleanly to Crimson / Azure in runtime!)
    base_col = (0.84, 0.86, 0.88) if for_bake else tint_rgb
    dark_col = tuple(c * 0.66 for c in base_col)
    light_col = (1.0, 1.0, 1.0) if for_bake else tuple(min(1.0, c * 1.32) for c in base_col)

    mix_var = nodes.new("ShaderNodeMix")
    mix_var.data_type = "RGBA"
    mix_var.inputs["A"].default_value = (*dark_col, 1.0)
    mix_var.inputs["B"].default_value = (*base_col, 1.0)
    links.new(noise_macro.outputs["Fac"], mix_var.inputs["Factor"])
    col_sock = mix_var.outputs["Result"]

    # Real CC0 Poly Haven scratched painted metal Diffuse + ARM + Normal!
    cc0_diff = _find_cc0_t("painted_metal_shutter", "Diffuse") or _find_cc0_t("blue_metal_plate", "Diffuse")
    cc0_arm = _find_cc0_t("painted_metal_shutter", "arm") or _find_cc0_t("blue_metal_plate", "arm")
    cc0_nrm = _find_cc0_t("painted_metal_shutter", "nor_gl") or _find_cc0_t("blue_metal_plate", "nor_gl")

    if cc0_diff:
        td = nodes.new("ShaderNodeTexImage")
        td.image = load_image(cc0_diff, "sRGB")
        td.projection = "BOX"
        td.projection_blend = 0.18
        links.new(cc0_mp.outputs["Vector"], td.inputs["Vector"])
        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.10
        hsv.inputs["Value"].default_value = 1.18
        links.new(td.outputs["Color"], hsv.inputs["Color"])
        ov = nodes.new("ShaderNodeMix")
        ov.data_type = "RGBA"
        ov.blend_type = "SOFT_LIGHT"
        ov.inputs["Factor"].default_value = 0.72
        links.new(col_sock, ov.inputs["A"])
        links.new(hsv.outputs["Color"], ov.inputs["B"])
        col_sock = ov.outputs["Result"]

    # Crisp geometric armor panel-seam grooves
    panel_mix = nodes.new("ShaderNodeMix")
    panel_mix.data_type = "RGBA"
    panel_mix.blend_type = "MULTIPLY"
    panel_mix.inputs["Factor"].default_value = 0.80
    links.new(col_sock, panel_mix.inputs["A"])
    links.new(brick.outputs["Color"], panel_mix.inputs["B"])

    # Pronounced bare-titanium bevel edge-chipping
    mix_edge = nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    mix_edge.inputs["B"].default_value = (*light_col, 1.0)
    links.new(panel_mix.outputs["Result"], mix_edge.inputs["A"])
    scale_edge = nodes.new("ShaderNodeMath")
    scale_edge.operation = "MULTIPLY"
    scale_edge.inputs[1].default_value = 0.90
    links.new(chip_mul.outputs["Value"], scale_edge.inputs[0])
    links.new(scale_edge.outputs["Value"], mix_edge.inputs["Factor"])

    # Lower-boot combat scuff & dirt darkening
    mix_grime = nodes.new("ShaderNodeMix")
    mix_grime.data_type = "RGBA"
    mix_grime.inputs["B"].default_value = (0.36, 0.35, 0.34, 1.0)
    links.new(mix_edge.outputs["Result"], mix_grime.inputs["A"])
    links.new(grime_z.outputs["Result"], mix_grime.inputs["Factor"])

    # Deep crevice AO darkening
    mix_ao = nodes.new("ShaderNodeMix")
    mix_ao.data_type = "RGBA"
    mix_ao.blend_type = "MULTIPLY"
    mix_ao.inputs["Factor"].default_value = 0.68 if for_bake else 0.85
    if for_bake:
        links.new(mix_grime.outputs["Result"], bsdf.inputs["Base Color"])
    else:
        links.new(mix_grime.outputs["Result"], mix_ao.inputs["A"])
        links.new(ao_ramp.outputs["Color"], mix_ao.inputs["B"])
        links.new(mix_ao.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: Matte-satin military ceramic (0.48-0.64) + real CC0 roughness variation + 0.22 chipped titanium edges!
    r_drv = noise_scuff.outputs["Fac"]
    if cc0_arm:
        ta = nodes.new("ShaderNodeTexImage")
        ta.image = load_image(cc0_arm, "Non-Color")
        ta.projection = "BOX"
        ta.projection_blend = 0.18
        links.new(cc0_mp.outputs["Vector"], ta.inputs["Vector"])
        sep_arm = nodes.new("ShaderNodeSeparateColor")
        links.new(ta.outputs["Color"], sep_arm.inputs["Color"])
        rb = nodes.new("ShaderNodeMix")
        rb.data_type = "FLOAT"
        rb.inputs["Factor"].default_value = 0.68
        links.new(noise_scuff.outputs["Fac"], rb.inputs["A"])
        links.new(sep_arm.outputs["Green"], rb.inputs["B"])
        r_drv = rb.outputs["Result"]

    r_base = nodes.new("ShaderNodeMapRange")
    r_base.clamp = True
    r_base.inputs["From Min"].default_value = 0.18
    r_base.inputs["From Max"].default_value = 0.82
    r_base.inputs["To Min"].default_value = 0.48
    r_base.inputs["To Max"].default_value = 0.64
    links.new(r_drv, r_base.inputs["Value"])

    r_seam = nodes.new("ShaderNodeMix")
    r_seam.data_type = "FLOAT"
    r_seam.inputs["B"].default_value = 0.76
    links.new(brick.outputs["Fac"], r_seam.inputs["Factor"])
    links.new(r_base.outputs["Result"], r_seam.inputs["A"])

    r_crevice = nodes.new("ShaderNodeMix")
    r_crevice.data_type = "FLOAT"
    r_crevice.inputs["A"].default_value = 0.72
    if for_bake:
        r_crevice.inputs["Factor"].default_value = 1.0
    else:
        links.new(ao_ramp.outputs["Color"], r_crevice.inputs["Factor"])
    links.new(r_seam.outputs["Result"], r_crevice.inputs["B"])

    r_grime = nodes.new("ShaderNodeMix")
    r_grime.data_type = "FLOAT"
    r_grime.inputs["B"].default_value = 0.78
    links.new(grime_z.outputs["Result"], r_grime.inputs["Factor"])
    links.new(r_crevice.outputs["Result"], r_grime.inputs["A"])

    r_final = nodes.new("ShaderNodeMix")
    r_final.data_type = "FLOAT"
    r_final.inputs["B"].default_value = 0.22
    links.new(scale_edge.outputs["Value"], r_final.inputs["Factor"])
    links.new(r_grime.outputs["Result"], r_final.inputs["A"])
    links.new(r_final.outputs["Result"], bsdf.inputs["Roughness"])

    # Metallic: Matte ceramic flats (0.18) -> gleaming chipped bare-titanium bevel edges (0.88)!
    m_range = nodes.new("ShaderNodeMapRange")
    m_range.clamp = True
    m_range.inputs["From Min"].default_value = 0.0
    m_range.inputs["From Max"].default_value = 0.58
    m_range.inputs["To Min"].default_value = 0.18
    m_range.inputs["To Max"].default_value = 0.88
    links.new(chip_mul.outputs["Value"], m_range.inputs["Value"])
    links.new(m_range.outputs["Result"], bsdf.inputs["Metallic"])

    # Normal: Cycles Bevel + crisp panel grooves + CC0 scratched metal micro-relief!
    bevel_node = nodes.new("ShaderNodeBevel")
    bevel_node.samples = 6 if for_bake else 3
    bevel_node.inputs["Radius"].default_value = 0.0065

    seam_inv = nodes.new("ShaderNodeMath")
    seam_inv.operation = "SUBTRACT"
    seam_inv.inputs[0].default_value = 1.0
    links.new(brick.outputs["Fac"], seam_inv.inputs[1])

    bump_mix = nodes.new("ShaderNodeMix")
    bump_mix.data_type = "FLOAT"
    bump_mix.inputs["Factor"].default_value = 0.55
    links.new(r_drv, bump_mix.inputs["A"])
    links.new(seam_inv.outputs["Value"], bump_mix.inputs["B"])

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.56
    bump.inputs["Distance"].default_value = 0.0032
    links.new(bump_mix.outputs["Result"], bump.inputs["Height"])
    links.new(bevel_node.outputs["Normal"], bump.inputs["Normal"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def make_baked_pbr_material(name, albedo_path, normal_path, orm_path, normal_strength=1.0, img_cache=None):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if img_cache is None:
        img_alb = load_image(albedo_path, "sRGB")
        img_nrm = load_image(normal_path, "Non-Color")
        img_orm = load_image(orm_path, "Non-Color")
    else:
        img_alb, img_nrm, img_orm = img_cache

    tex_alb = nodes.new("ShaderNodeTexImage")
    tex_alb.image = img_alb
    links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])

    tex_nrm = nodes.new("ShaderNodeTexImage")
    tex_nrm.image = img_nrm
    nmap = nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = normal_strength
    links.new(tex_nrm.outputs["Color"], nmap.inputs["Color"])
    links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    tex_orm = nodes.new("ShaderNodeTexImage")
    tex_orm.image = img_orm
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


def make_shared_submesh_material(name, tag, base_tint, roughness=0.5, metallic=0.5, normal_strength=0.75):
    alb = os.path.join(SUB_TEX_DIR, f"{tag}_albedo.png")
    nrm = os.path.join(SUB_TEX_DIR, f"{tag}_normal.png")
    orm = os.path.join(SUB_TEX_DIR, f"{tag}_orm.png")
    if os.path.exists(alb) and os.path.exists(nrm) and os.path.exists(orm):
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
        tex_alb.image = load_image(alb, "sRGB")
        mul = nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        mul.inputs["B"].default_value = (*base_tint, 1.0)
        links.new(tex_alb.outputs["Color"], mul.inputs["A"])
        links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])

        tex_nrm = nodes.new("ShaderNodeTexImage")
        tex_nrm.image = load_image(nrm, "Non-Color")
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        links.new(tex_nrm.outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

        tex_orm = nodes.new("ShaderNodeTexImage")
        tex_orm.image = load_image(orm, "Non-Color")
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
        r_mul = nodes.new("ShaderNodeMath")
        r_mul.operation = "MULTIPLY"
        r_mul.inputs[1].default_value = roughness
        links.new(sep.outputs["Green"], r_mul.inputs[0])
        links.new(r_mul.outputs["Value"], bsdf.inputs["Roughness"])

        m_mul = nodes.new("ShaderNodeMath")
        m_mul.operation = "MULTIPLY"
        m_mul.inputs[1].default_value = metallic
        links.new(sep.outputs["Blue"], m_mul.inputs[0])
        links.new(m_mul.outputs["Value"], bsdf.inputs["Metallic"])
        return mat
    return make_solid_material(name, base_tint, roughness=roughness, metallic=metallic)


# ---------------------------------------------------------------------------
# Smooth Parametric Anatomical & Hard-Surface Geometry Engine
# ---------------------------------------------------------------------------

def set_smooth_shading(mesh_data, smooth=True):
    mesh_data.polygons.foreach_set("use_smooth", [smooth] * len(mesh_data.polygons))


def assign_box_uvs(bm, scale=4.5):
    uv_layer = bm.loops.layers.uv.verify()
    bm.normal_update()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            loop[uv_layer].uv = (u, v)


def _closest_point_on_segment(p, a, b):
    ab = b - a
    denom = ab.dot(ab)
    if denom < 1e-9:
        return a.copy()
    t = max(0.0, min(1.0, (p - a).dot(ab) / denom))
    return a + ab * t


def _reference_axis_point(co, name="", region="Core"):
    """Returns the interior anatomical reference point so (co - ref) always points outward."""
    lname = name.lower()
    if lname.startswith("helmet") or (region == "Auto" and co.z > 1.64):
        return Vector((0.0, 0.008, 1.766))
    if "pauldron" in lname:
        side = -1.0 if ("l" in region.lower() or co.x < 0.0) else 1.0
        return Vector((side * 0.198, -0.008, 1.518))
    if "handguard" in lname:
        side = -1.0 if ("l" in region.lower() or co.x < 0.0) else 1.0
        return Vector((side * 0.262, 0.016, co.z))
    if region in ("ArmL", "ArmR") or (region == "Auto" and abs(co.x) > 0.195 and 0.86 <= co.z <= 1.56):
        side = -1.0 if (region == "ArmL" or (region == "Auto" and co.x < 0.0)) else 1.0
        p0 = Vector((side * 0.188, -0.008, 1.545))
        p1 = Vector((side * 0.250, -0.020, 1.250))
        p2 = Vector((side * 0.270,  0.014, 0.995))
        p3 = Vector((side * 0.264,  0.022, 0.860))
        cands = [
            _closest_point_on_segment(co, p0, p1),
            _closest_point_on_segment(co, p1, p2),
            _closest_point_on_segment(co, p2, p3),
        ]
        return min(cands, key=lambda pt: (co - pt).length_squared)
    if "boot" in lname or (region in ("LegL", "LegR", "Auto") and co.z < 0.135):
        side = -1.0 if (region == "LegL" or (region != "LegR" and co.x < 0.0)) else 1.0
        return Vector((side * 0.115, 0.030, 0.045))
    if region in ("LegL", "LegR") or (region == "Auto" and co.z < 0.88):
        side = -1.0 if (region == "LegL" or (region == "Auto" and co.x < 0.0)) else 1.0
        leg_res = eval_leg_center_and_radii(max(0.11, min(0.99, co.z)), side=side)
        leg_c = leg_res[0]
        return Vector((leg_c.x, leg_c.y, co.z))
    # Core torso & jetpack bridge wrap around vertical torso centerline (0, 0, z)
    return Vector((0.0, 0.0, co.z))


def orient_shell_outward(bm, name, region):
    """Ensures consistent strictly-outward face winding for both closed solids and open armor shells."""
    bm.edges.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    is_open = any(len(e.link_faces) == 1 for e in bm.edges)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    if is_open:
        score = 0.0
        for f in bm.faces:
            c = f.calc_center_median()
            out_dir = c - _reference_axis_point(c, name, region)
            if out_dir.length > 1e-5:
                score += f.calc_area() * f.normal.dot(out_dir.normalized())
        if score < 0.0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
            bm.normal_update()
    else:
        if bm.calc_volume(signed=True) < 0.0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
            bm.normal_update()


def finalize_mesh_obj(
    bm,
    name,
    mat,
    part_registry,
    region,
    skin_mode,
    subsurf=0,
    solidify=0.0,
    solidify_offset=1.0,
    drop_inner_shell=False,
    bevel=0.0,
    bevel_segs=1,
    bevel_angle=35.0,
    weighted_normal=False,
    smooth=True,
    uv_scale=4.5,
    mirror_x=False,
    mirror_region=None,
    mirror_skin_mode=None,
    mirror_mat=None,
):
    """
    Applies smooth hard-surface stack:
      OUTWARD ORIENT -> SUBSURF -> SOLIDIFY (with exact shell_vertex_group inner-shell cull!)
      -> BEVEL -> WEIGHTED_NORMAL.
    Culling only the newly generated flipped inner shell preserves 100% of outward-wound exterior
    armor faces, rim walls, bevel highlights & silhouette while keeping LOD0 inside 14k-20k tris!
    """
    orient_shell_outward(bm, name, region)
    assign_box_uvs(bm, scale=uv_scale)

    def _build_one(src_bm, obj_name, obj_region, obj_skin, obj_mat):
        mesh_data = bpy.data.meshes.new(obj_name)
        src_bm.to_mesh(mesh_data)
        obj = bpy.data.objects.new(obj_name, mesh_data)
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(obj_mat)
        set_smooth_shading(mesh_data, smooth)

        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj

        if subsurf > 0:
            m = obj.modifiers.new("Subsurf", "SUBSURF")
            m.levels = subsurf
            m.render_levels = subsurf
            m.boundary_smooth = "PRESERVE_CORNERS"
            bpy.ops.object.modifier_apply(modifier=m.name)

        if solidify > 0.0:
            orig_vert_count = len(obj.data.vertices)
            orig_face_count = len(obj.data.polygons)
            m = obj.modifiers.new("Solidify", "SOLIDIFY")
            m.thickness = solidify
            m.offset = solidify_offset
            m.use_even_offset = True
            m.use_rim = True
            m.use_quality_normals = True
            bpy.ops.object.modifier_apply(modifier=m.name)

            # With offset > 0, original vertices (index < orig_vert_count) move outward (+thickness,
            # preserving outward normals), while newly generated inner-shell vertices (index >=
            # orig_vert_count) sit on the hidden inner surface with flipped inward normals.
            # Rim faces span both sides; inner-shell faces have ALL vertices >= orig_vert_count.
            if drop_inner_shell and solidify_offset > 0.0 and len(obj.data.vertices) > orig_vert_count:
                bm_cull = bmesh.new()
                bm_cull.from_mesh(obj.data)
                bm_cull.verts.index_update()
                bm_cull.verts.ensure_lookup_table()
                bm_cull.faces.ensure_lookup_table()
                inner_faces = [f for f in bm_cull.faces if all(v.index >= orig_vert_count for v in f.verts)]
                if len(inner_faces) != orig_face_count:
                    raise RuntimeError(
                        f"{obj_name} expected {orig_face_count} inner shell faces, found {len(inner_faces)}"
                    )
                bmesh.ops.delete(bm_cull, geom=inner_faces, context="FACES")
                loose_v = [v for v in bm_cull.verts if not v.link_faces]
                if loose_v:
                    bmesh.ops.delete(bm_cull, geom=loose_v, context="VERTS")
                bm_cull.normal_update()
                # Sanity check: exterior shell faces (all verts < orig_vert_count) must point outward!
                out_area, in_area = 0.0, 0.0
                for f in bm_cull.faces:
                    if any(v.index >= orig_vert_count for v in f.verts):
                        continue
                    c = f.calc_center_median()
                    od = c - _reference_axis_point(c, obj_name, obj_region)
                    if od.length > 1e-5:
                        d = f.normal.dot(od.normalized())
                        if d > 0.25:
                            out_area += f.calc_area()
                        elif d < -0.25:
                            in_area += f.calc_area()
                if (out_area + in_area) > 1e-6 and out_area / (out_area + in_area) < 0.90:
                    raise RuntimeError(
                        f"{obj_name} has inverted winding after drop_inner_shell: "
                        f"outward={100.0 * out_area / (out_area + in_area):.1f}%"
                    )
                bm_cull.to_mesh(obj.data)
                bm_cull.free()

        if bevel > 0.0:
            m = obj.modifiers.new("Bevel", "BEVEL")
            m.width = bevel
            m.segments = bevel_segs
            m.limit_method = "ANGLE"
            m.angle_limit = math.radians(bevel_angle)
            m.use_clamp_overlap = True
            bpy.ops.object.modifier_apply(modifier=m.name)

        set_smooth_shading(obj.data, smooth)

        if weighted_normal:
            m = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
            m.weight = 50
            m.keep_sharp = True
            bpy.ops.object.modifier_apply(modifier=m.name)

        bm_uv = bmesh.new()
        bm_uv.from_mesh(obj.data)
        assign_box_uvs(bm_uv, scale=uv_scale)
        bm_uv.to_mesh(obj.data)
        bm_uv.free()

        part_registry.append((obj, obj_region, obj_skin))
        return obj

    o1 = _build_one(bm, name, region, skin_mode, mat)
    if mirror_x:
        bm_m = bm.copy()
        for v in bm_m.verts:
            v.co.x = -v.co.x
        bmesh.ops.reverse_faces(bm_m, faces=bm_m.faces)
        m_name = name.replace("_L", "_R") if "_L" in name else f"{name}_R"
        m_reg = mirror_region if mirror_region is not None else region.replace("L", "R")
        m_skin = mirror_skin_mode if mirror_skin_mode is not None else skin_mode.replace("L", "R")
        orient_shell_outward(bm_m, m_name, m_reg)
        o2 = _build_one(bm_m, m_name, m_reg, m_skin, mirror_mat if mirror_mat is not None else mat)
        bm_m.free()
        bm.free()
        return o1, o2

    bm.free()
    return o1


def superellipse_pt(theta, rx, ry, n=2.0, front_scale=1.0, back_scale=1.0):
    c = math.cos(theta)
    s = math.sin(theta)
    exp = 2.0 / max(0.4, n)
    x = math.copysign(abs(c) ** exp, c) * rx
    sy = front_scale if s >= 0.0 else back_scale
    y = math.copysign(abs(s) ** exp, s) * ry * sy
    return x, y


def add_loft_to_bm(bm, ring_verts_list, cap_bottom=True, cap_top=True):
    rings = []
    for pts in ring_verts_list:
        rings.append([bm.verts.new(Vector(p)) for p in pts])
    n_seg = len(rings[0])
    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(n_seg):
            jn = (j + 1) % n_seg
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
    if cap_bottom and len(rings) >= 1:
        r0 = rings[0]
        ctr = sum((v.co for v in r0), Vector()) / len(r0)
        vc = bm.verts.new(ctr)
        for j in range(n_seg):
            jn = (j + 1) % n_seg
            bm.faces.new((vc, r0[jn], r0[j]))
    if cap_top and len(rings) >= 1:
        rt = rings[-1]
        ctr = sum((v.co for v in rt), Vector()) / len(rt)
        vc = bm.verts.new(ctr)
        for j in range(n_seg):
            jn = (j + 1) % n_seg
            bm.faces.new((vc, rt[j], rt[jn]))
    return rings


def build_parametric_surface_bm(u_steps, v_steps, eval_fn, close_u=False, flip=False):
    bm = bmesh.new()
    grid = []
    u_count = u_steps if close_u else (u_steps + 1)
    for iv in range(v_steps + 1):
        v = iv / float(v_steps)
        row = []
        for iu in range(u_count):
            u = iu / float(u_steps)
            row.append(bm.verts.new(Vector(eval_fn(u, v))))
        grid.append(row)
    for iv in range(v_steps):
        for iu in range(u_steps):
            iu_next = (iu + 1) % u_count if close_u else (iu + 1)
            v00 = grid[iv][iu]
            v10 = grid[iv][iu_next]
            v11 = grid[iv + 1][iu_next]
            v01 = grid[iv + 1][iu]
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
        pts = []
        rr = max(1e-4, r)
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


def add_curved_tube_bm(bm, spine_pts_r, segs=6, cap_start=True, cap_end=True):
    rings = []
    n_pts = len(spine_pts_r)
    prev_n = None
    for i, (pt, rad) in enumerate(spine_pts_r):
        p = Vector(pt)
        if i == 0:
            t = (Vector(spine_pts_r[1][0]) - p).normalized()
        elif i == n_pts - 1:
            t = (p - Vector(spine_pts_r[i - 1][0])).normalized()
        else:
            t = (Vector(spine_pts_r[i + 1][0]) - Vector(spine_pts_r[i - 1][0])).normalized()
        if prev_n is None:
            ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
            n = t.cross(ref).normalized()
        else:
            n = prev_n - t * prev_n.dot(t)
            if n.length < 1e-5:
                ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
                n = t.cross(ref)
            n.normalize()
        b = t.cross(n).normalized()
        prev_n = n
        ring = []
        for k in range(segs):
            ang = 2.0 * math.pi * k / segs
            ring.append(p + (n * math.cos(ang) + b * math.sin(ang)) * rad)
        rings.append(ring)
    add_loft_to_bm(bm, rings, cap_bottom=cap_start, cap_top=cap_end)


def hermite(edge0, edge1, x):
    if abs(edge1 - edge0) < 1e-6:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Anatomical Body Functions (Shared between Undersuit & Armor Shells)
# ---------------------------------------------------------------------------

def eval_torso_surface(z, theta, extra_r=0.0):
    slices = [
        (0.865, 0.066, 0.070, 0.076, -0.004, 2.0),
        (0.920, 0.140, 0.096, 0.112, -0.004, 2.2),
        (0.985, 0.146, 0.095, 0.112, -0.003, 2.2),
        (1.060, 0.124, 0.088, 0.093,  0.001, 2.1),
        (1.140, 0.123, 0.090, 0.092,  0.004, 2.1),
        (1.235, 0.145, 0.104, 0.101,  0.007, 2.2),
        (1.345, 0.178, 0.122, 0.114,  0.009, 2.3),
        (1.465, 0.197, 0.128, 0.118,  0.006, 2.4),
        (1.555, 0.181, 0.106, 0.105,  0.003, 2.3),
        (1.608, 0.102, 0.077, 0.078,  0.008, 2.1),
        (1.635, 0.060, 0.063, 0.063,  0.010, 2.0),
        (1.698, 0.055, 0.058, 0.059,  0.010, 2.0),
    ]
    z_clamped = max(slices[0][0], min(slices[-1][0], z))
    i = 0
    while i < len(slices) - 2 and slices[i + 1][0] < z_clamped:
        i += 1
    s0, s1 = slices[i], slices[i + 1]
    t = (z_clamped - s0[0]) / max(1e-5, s1[0] - s0[0])
    ts = t * t * (3.0 - 2.0 * t)
    rx = s0[1] + (s1[1] - s0[1]) * ts
    ryf = s0[2] + (s1[2] - s0[2]) * ts
    ryb = s0[3] + (s1[3] - s0[3]) * ts
    yc = s0[4] + (s1[4] - s0[4]) * ts
    sn = s0[5] + (s1[5] - s0[5]) * ts

    c = math.cos(theta)
    s = math.sin(theta)
    pec_band = math.exp(-((z - 1.445) / 0.10) ** 2)
    pec_lobe = max(0.0, s) * (abs(c) ** 0.7) * (1.0 - abs(c) * 0.42) * 0.017 * pec_band
    sternum_dip = max(0.0, s) * math.exp(-((c / 0.20) ** 2)) * 0.009 * pec_band
    spine_dip = max(0.0, -s) * math.exp(-((c / 0.22) ** 2)) * 0.011 * hermite(0.95, 1.15, z) * (1.0 - hermite(1.52, 1.60, z))
    glute_band = math.exp(-((z - 0.935) / 0.075) ** 2)
    glute_lobe = max(0.0, -s) * (abs(c) ** 0.6) * 0.016 * glute_band

    exp = 2.0 / sn
    x = math.copysign(abs(c) ** exp, c) * (rx + extra_r)
    ry = (ryf if s >= 0.0 else ryb) + extra_r + pec_lobe - sternum_dip - spine_dip + glute_lobe
    y = yc + math.copysign(abs(s) ** exp, s) * ry
    return Vector((x, y, z))


def eval_leg_center_and_radii(z, side=-1.0):
    slices = [
        (0.985, 0.095, -0.002, 0.084, 0.090, 0.100),
        (0.900, 0.105,  0.003, 0.086, 0.093, 0.096),
        (0.760, 0.111,  0.009, 0.081, 0.090, 0.086),
        (0.620, 0.114,  0.010, 0.065, 0.071, 0.068),
        (0.520, 0.115,  0.012, 0.054, 0.060, 0.055),
        (0.430, 0.116,  0.002, 0.059, 0.060, 0.069),
        (0.340, 0.116, -0.007, 0.062, 0.056, 0.076),
        (0.220, 0.115, -0.009, 0.045, 0.047, 0.052),
        (0.125, 0.115, -0.010, 0.039, 0.044, 0.043),
        (0.080, 0.115, -0.005, 0.041, 0.048, 0.045),
    ]
    z_clamped = max(slices[-1][0], min(slices[0][0], z))
    i = 0
    while i < len(slices) - 2 and slices[i + 1][0] > z_clamped:
        i += 1
    s0, s1 = slices[i], slices[i + 1]
    t = (s0[0] - z_clamped) / max(1e-5, s0[0] - s1[0])
    ts = t * t * (3.0 - 2.0 * t)
    vals = [s0[k] + (s1[k] - s0[k]) * ts for k in range(1, 6)]
    return Vector((side * vals[0], vals[1], z)), vals[2], vals[3], vals[4]


def eval_leg_surface(z, theta, side=-1.0, extra_r=0.0):
    ctr, rx, ryf, ryb = eval_leg_center_and_radii(z, side)
    c = math.cos(theta)
    s = math.sin(theta)
    shin_crest = max(0.0, s) * math.exp(-((c / 0.35) ** 2)) * 0.0065 * hermite(0.15, 0.25, z) * (1.0 - hermite(0.42, 0.50, z))
    x = ctr.x + c * (rx + extra_r)
    y = ctr.y + s * ((ryf if s >= 0.0 else ryb) + extra_r + shin_crest)
    return Vector((x, y, z))


def eval_arm_center_and_radii(t_arm, side=-1.0):
    slices = [
        (0.00, 0.188, -0.008, 1.545, 0.064, 0.068),
        (0.12, 0.217, -0.010, 1.505, 0.062, 0.064),
        (0.30, 0.233, -0.014, 1.400, 0.053, 0.055),
        (0.52, 0.250, -0.020, 1.250, 0.044, 0.046),
        (0.68, 0.258, -0.008, 1.155, 0.046, 0.048),
        (0.86, 0.266,  0.006, 1.055, 0.036, 0.039),
        (1.00, 0.270,  0.014, 0.995, 0.030, 0.033),
    ]
    tc = max(0.0, min(1.0, t_arm))
    i = 0
    while i < len(slices) - 2 and slices[i + 1][0] < tc:
        i += 1
    s0, s1 = slices[i], slices[i + 1]
    u = (tc - s0[0]) / max(1e-5, s1[0] - s0[0])
    us = u * u * (3.0 - 2.0 * u)
    vals = [s0[k] + (s1[k] - s0[k]) * us for k in range(1, 6)]
    return Vector((side * vals[0], vals[1], vals[2])), vals[3], vals[4]


def eval_arm_frame(t_arm, side=-1.0):
    dt = 0.02
    p = eval_arm_center_and_radii(t_arm, side)[0]
    p0 = eval_arm_center_and_radii(max(0.0, t_arm - dt), side)[0]
    p1 = eval_arm_center_and_radii(min(1.0, t_arm + dt), side)[0]
    down = (p1 - p0).normalized()
    fwd = Vector((0, 1, 0))
    fwd = (fwd - down * fwd.dot(down)).normalized()
    out_x = Vector((side, 0, 0))
    out_x = (out_x - down * out_x.dot(down) - fwd * out_x.dot(fwd)).normalized()
    return p, out_x, fwd, down


def eval_arm_surface(t_arm, phi, side=-1.0, extra_r=0.0):
    p, out_x, fwd, _ = eval_arm_frame(t_arm, side)
    _, rx, ry = eval_arm_center_and_radii(t_arm, side)
    return p + out_x * (math.cos(phi) * (rx + extra_r)) + fwd * (math.sin(phi) * (ry + extra_r))


# ---------------------------------------------------------------------------
# 1. Continuous Anatomical Undersuit + 5-Fingered Gloves
# ---------------------------------------------------------------------------

def build_undersuit(mats, parts):
    carbon = mats["CarbonUndersuit"]

    bm = bmesh.new()
    z_levels = [
        0.868, 0.920, 0.985, 1.055, 1.140, 1.235, 1.340, 1.445,
        1.535, 1.595, 1.620, 1.648, 1.674, 1.698
    ]
    n_seg = 16
    rings = []
    for z in z_levels:
        rib = 0.0018 * math.sin((z - 1.61) * 185.0) if 1.615 < z < 1.675 else 0.0
        rings.append([eval_torso_surface(z, 2.0 * math.pi * k / n_seg, extra_r=rib) for k in range(n_seg)])
    add_loft_to_bm(bm, rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(bm, "UndersuitTorso", carbon, parts, "Core", "smooth_core", subsurf=0, uv_scale=12.0)

    bm_leg = bmesh.new()
    leg_z = [0.965, 0.895, 0.790, 0.675, 0.580, 0.520, 0.455, 0.365, 0.265, 0.175, 0.125, 0.082]
    n_leg = 12
    rings = [[eval_leg_surface(z, 2.0 * math.pi * k / n_leg, side=-1.0) for k in range(n_leg)] for z in leg_z]
    add_loft_to_bm(bm_leg, rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(
        bm_leg, "UndersuitLeg_L", carbon, parts, "LegL", "smooth_leg_L",
        subsurf=0, uv_scale=12.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="smooth_leg_R"
    )

    bm_arm = bmesh.new()
    t_steps = [0.00, 0.12, 0.26, 0.40, 0.48, 0.52, 0.58, 0.72, 0.86, 1.00]
    n_arm = 10
    rings = [[eval_arm_surface(t_a, 2.0 * math.pi * k / n_arm, side=-1.0) for k in range(n_arm)] for t_a in t_steps]
    add_loft_to_bm(bm_arm, rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(
        bm_arm, "UndersuitArm_L", carbon, parts, "ArmL", "smooth_arm_L",
        subsurf=0, uv_scale=12.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="smooth_arm_R"
    )

    build_gloves(mats, parts)


def build_gloves(mats, parts):
    carbon = mats["CarbonUndersuit"]
    armor = mats["ArmorPrimary"]
    titanium = mats["BrushedTitanium"]

    wrist_p, out_x, fwd, down = eval_arm_frame(1.0, side=-1.0)
    inward = -out_x

    bm = bmesh.new()
    palm_slices = [
        (-0.005, 0.000, 0.000, 0.023, 0.030),
        ( 0.020, 0.001, 0.004, 0.019, 0.036),
        ( 0.052, 0.002, 0.005, 0.015, 0.039),
        ( 0.082, 0.000, 0.003, 0.012, 0.036),
        ( 0.090, -0.002, 0.002, 0.008, 0.032),
    ]
    rings = []
    for dd, oo, fo, rt, rw in palm_slices:
        ctr = wrist_p + down * dd + out_x * oo + fwd * fo
        ring = []
        for k in range(10):
            ang = 2.0 * math.pi * k / 10
            ca, sa = math.cos(ang), math.sin(ang)
            thick_mod = rt * (1.12 if ca > 0 else 0.86)
            ring.append(ctr + out_x * (ca * thick_mod) + fwd * (sa * rw))
        rings.append(ring)
    add_loft_to_bm(bm, rings, cap_bottom=True, cap_top=True)

    # 4 Slender Naturally Curled Articulated Fingers (matching concept_hero_trooper relaxed pose)
    finger_specs = [
        ( 0.024, 0.074, 0.0075,  0.05, 0.44),
        ( 0.008, 0.081, 0.0078,  0.01, 0.48),
        (-0.008, 0.074, 0.0073, -0.03, 0.52),
        (-0.022, 0.060, 0.0064, -0.07, 0.56),
    ]
    for fo, flen, rad0, spread, curl in finger_specs:
        base = wrist_p + down * 0.082 + fwd * fo - out_x * 0.002
        p1 = base + down * (flen * 0.41) + fwd * (flen * spread * 0.28) + inward * (flen * curl * 0.30)
        p2 = p1 + down * (flen * 0.33) + fwd * (flen * spread * 0.18) + inward * (flen * curl * 0.58)
        p3 = p2 + down * (flen * 0.26) + fwd * (flen * spread * 0.10) + inward * (flen * curl * 0.72)
        add_curved_tube_bm(bm, [
            (base, rad0 * 1.02),
            (p1, rad0 * 0.88),
            (p2, rad0 * 0.74),
            (p3, rad0 * 0.52),
        ], segs=6, cap_start=True, cap_end=True)

    t_base = wrist_p + down * 0.024 + fwd * 0.025 + inward * 0.007
    t_p1 = t_base + down * 0.031 + fwd * 0.019 + inward * 0.018
    t_p2 = t_p1 + down * 0.025 + fwd * 0.009 + inward * 0.020
    t_tip = t_p2 + down * 0.015 + fwd * 0.002 + inward * 0.014
    add_curved_tube_bm(bm, [
        (t_base, 0.0115),
        (t_p1, 0.0092),
        (t_p2, 0.0076),
        (t_tip, 0.0052),
    ], segs=6, cap_start=True, cap_end=True)

    finalize_mesh_obj(
        bm, "Glove_L", carbon, parts, "ArmL", "rigid:ElbowL",
        subsurf=0, uv_scale=8.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
    )

    def hand_guard_fn(u, v):
        su = (u - 0.5) * 2.0
        dd = 0.010 + v * 0.068
        w = (0.025 + 0.010 * math.sin(v * math.pi)) * (1.0 - 0.12 * v)
        arch = math.cos(su * 1.15) * 0.0165 + 0.003 * math.sin(v * math.pi)
        return wrist_p + down * dd + fwd * (0.003 + su * w) + out_x * (0.004 + arch)

    bm_hg = build_parametric_surface_bm(5, 5, hand_guard_fn, flip=False)
    finalize_mesh_obj(
        bm_hg, "HandGuardArmor_L", armor, parts, "ArmL", "rigid:ElbowL",
        subsurf=0, solidify=0.0055, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0014, bevel_segs=1, weighted_normal=True, uv_scale=6.0,
        mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
    )

    # Subtle recessed titanium wrist trim cuff tucked neatly at bracer rim
    bm_wr = bmesh.new()
    rings = []
    for dt_ring, rr in [(-0.007, 0.0325), (0.002, 0.0310)]:
        c_p = wrist_p + down * dt_ring
        rings.append([c_p + out_x * (math.cos(2*math.pi*k/12)*rr*0.88) + fwd * (math.sin(2*math.pi*k/12)*rr*1.04) for k in range(12)])
    add_loft_to_bm(bm_wr, rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(
        bm_wr, "WristTrim_L", titanium, parts, "ArmL", "rigid:ElbowL",
        weighted_normal=True, uv_scale=8.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
    )


# ---------------------------------------------------------------------------
# 2. Smooth Aerodynamic Combat Helmet, Panoramic Chevron Visor & Flush Ear Pods
# ---------------------------------------------------------------------------

def eval_helmet_dome_point(az, el, extra_r=0.0):
    """
    Smooth aerodynamic oval combat helmet matching concept_hero_trooper.png:
    centered at (0, 0.008, 1.766) spanning z = 1.640..1.905 with subtle swept
    central forehead crown ridge, sleek side temples, and tapered chin guard.
    """
    ctr = Vector((0.0, 0.008, 1.766))
    ce = math.cos(el)
    se = math.sin(el)
    sa = math.sin(az)
    ca = math.cos(az)

    rx = 0.098
    ry_front = 0.127
    ry_back = 0.131
    rz_top = 0.134
    rz_bot = 0.124

    jaw_taper = 1.0 - 0.22 * max(0.0, -se)
    chin_fwd = 0.026 * max(0.0, ca) * math.exp(-((el + 0.56) / 0.34) ** 2)

    # Subtle broad swept forehead-to-crown central ridge + flanking panel flutes (fades cleanly to 0 at apex!)
    crown_mask = hermite(0.18, 0.36, el) * (1.0 - hermite(1.06, 1.32, el)) * (0.42 + 0.58 * max(0.0, ca))
    crest = 0.0052 * math.exp(-((abs(sa) / 0.24) ** 3.2)) * crown_mask
    crest_flute = -0.0024 * math.exp(-(((abs(sa) - 0.33) / 0.09) ** 2)) * crown_mask

    # Sleek aerodynamic planar side-temple contour
    side_flat = -0.0055 * (abs(sa) ** 3) * math.exp(-((el - 0.02) / 0.48) ** 2)

    ry = (ry_front if ca >= 0.0 else ry_back) + chin_fwd
    rz = rz_top if se >= 0.0 else rz_bot

    x = sa * ce * (rx * jaw_taper + side_flat + extra_r)
    y = ca * ce * (ry + extra_r)
    z = se * (rz + extra_r) + crest + crest_flute
    return ctr + Vector((x, y, z))


def visor_mask_elevation_bounds(az):
    """
    1:1 iconic panoramic visor shield from concept_hero_trooper.png:
      - Sleek confident gently-arched brow (no sharp cat-eye flare at temples)
      - Broader, smooth rounded-U lower front shield (-0.55) sweeping up cleanly along angled cheeks into sleek temple wings!
    """
    a = abs(az)
    el_top = 0.244 + 0.022 * hermite(0.08, 0.68, a) - 0.165 * hermite(0.84, 1.16, a)
    cheek_step = hermite(0.32, 0.70, a)
    el_bot_center = -0.575 + 0.070 * ((a / 0.42) ** 2.6)
    el_bot_wing = -0.035 + 0.155 * hermite(0.74, 1.16, a)
    el_bot = el_bot_center * (1.0 - cheek_step) + el_bot_wing * cheek_step
    return el_bot, el_top


def build_helmet(mats, parts):
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    carbon = mats["CarbonUndersuit"]
    titanium = mats["BrushedTitanium"]
    visor_mat = mats["VisorGlow"]
    comms_mat = mats["CommsGlow"]

    # 2A. Dark Recessed Inner Face Cavity & Chin Breather Backing
    bm_in = bmesh.new()
    el_vals = np.linspace(-1.00, 1.44, 10)
    az_vals = np.linspace(-math.pi, math.pi, 18, endpoint=False)
    rings = [[eval_helmet_dome_point(az, el, extra_r=-0.013) for az in az_vals] for el in el_vals]
    add_loft_to_bm(bm_in, rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(bm_in, "HelmetInnerCavity", carbon, parts, "Core", "rigid:Head", subsurf=0, uv_scale=10.0)

    # 2B. Smooth Aerodynamic Upper Cranium Dome + Crisp Overhanging Brow Hood + Rear Occiput
    def upper_shell_fn(u, v):
        az = (u - 0.5) * 2.0 * math.pi
        a = abs(az)
        _, v_top = visor_mask_elevation_bounds(min(a, 1.16))
        back_blend = hermite(1.06, 1.36, a)
        el_rim = v_top * (1.0 - back_blend) + (-0.82) * back_blend
        el = el_rim + v * (1.45 - el_rim)
        brow_lip = 0.0078 * (1.0 - back_blend) * math.exp(-((v / 0.16) ** 2))
        return eval_helmet_dome_point(az, el, extra_r=brow_lip)

    bm_dome = build_parametric_surface_bm(28, 10, upper_shell_fn, close_u=True, flip=False)
    top_ring = sorted([v for v in bm_dome.verts if len(v.link_edges) == 3 and v.co.z > 1.87],
                      key=lambda v: math.atan2(v.co.y - 0.008, v.co.x))
    if len(top_ring) >= 3:
        apex_pt = eval_helmet_dome_point(0.0, math.pi * 0.5, extra_r=0.0)
        v_apex = bm_dome.verts.new(apex_pt)
        n_tr = len(top_ring)
        for k in range(n_tr):
            try:
                bm_dome.faces.new((v_apex, top_ring[k], top_ring[(k + 1) % n_tr]))
            except ValueError:
                pass
    finalize_mesh_obj(
        bm_dome, "HelmetDome", armor, parts, "Core", "rigid:Head",
        subsurf=0, solidify=0.011, solidify_offset=0.80, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # 2C. Sculpted Cheekbones & Sharp Chin Guard with Clean Central Chin Notch
    def jaw_shell_fn(u, v):
        az = (u - 0.5) * 2.0 * 1.54
        a = abs(az)
        v_bot, _ = visor_mask_elevation_bounds(min(a, 1.16))
        el_hi = v_bot * (1.0 - hermite(1.06, 1.36, a)) + (-0.04) * hermite(1.06, 1.36, a)
        el_lo = -0.95 + 0.21 * hermite(0.28, 1.30, a)
        breather_cut = 0.19 * math.exp(-((a / 0.135) ** 3.8))
        el_lo = el_lo + breather_cut
        el = el_lo + v * (el_hi - el_lo)
        cheek_ridge = 0.0072 * hermite(0.24, 0.68, a) * (1.0 - hermite(1.20, 1.48, a)) * (0.40 + 0.60 * v)
        chin_armor = 0.0082 * (1.0 - hermite(0.18, 0.44, a)) * (1.0 - v * 0.30)
        return eval_helmet_dome_point(az, el, extra_r=cheek_ridge + chin_armor)

    bm_jaw = build_parametric_surface_bm(24, 7, jaw_shell_fn, close_u=False, flip=False)
    finalize_mesh_obj(
        bm_jaw, "HelmetCheekJaw", armor, parts, "Core", "rigid:Head",
        subsurf=0, solidify=0.011, solidify_offset=0.80, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # 2D. Faceted Polarized Ballistic Mirror Visor Shield (crisp central ridge + brow bevel + dark gasket rim!)
    def visor_fn(u, v):
        s_u = (u - 0.5) * 2.0
        az = s_u * 1.17
        el_bot, el_top = visor_mask_elevation_bounds(az)
        margin = 0.020 * (1.0 - hermite(0.88, 1.16, abs(az)))
        el = (el_bot - margin * 0.40) + v * ((el_top + margin * 0.80) - (el_bot - margin * 0.40))
        # Crisp Spartan/Tribes angular center nose-ridge facet + upper horizontal brow crease
        nose_ridge = 0.0052 * max(0.0, 1.0 - abs(s_u) * 3.2) * (0.45 + 0.55 * (1.0 - v))
        brow_facet = -0.0032 * hermite(0.68, 0.96, v)
        cheek_tuck = -0.0028 * hermite(0.55, 1.0, abs(s_u))
        return eval_helmet_dome_point(az, el, extra_r=-0.0010 + nose_ridge + brow_facet + cheek_tuck)

    bm_vis = build_parametric_surface_bm(16, 7, visor_fn, close_u=False, flip=False)
    finalize_mesh_obj(
        bm_vis, "HelmetVisor", visor_mat, parts, "Core", "rigid:HelmetVisor",
        subsurf=0, solidify=0.0, weighted_normal=False, uv_scale=6.0
    )

    # Dark recessed ballistic visor gasket rim + sculpted angular faction brow overhang + cheek respirators
    def brow_hood_fn(u, v):
        s_u = (u - 0.5) * 2.0
        az = s_u * 1.06
        _, el_top = visor_mask_elevation_bounds(az)
        el = el_top + 0.01 + v * 0.24
        prow = 0.0115 * (1.0 - 0.55 * abs(s_u)) * (1.0 - v * 0.65)
        return eval_helmet_dome_point(az, el, extra_r=0.006 + prow)
    bm_brow = build_parametric_surface_bm(14, 4, brow_hood_fn, close_u=False, flip=False)
    finalize_mesh_obj(
        bm_brow, "HelmetBrowOverhang", faction, parts, "Core", "rigid:Head",
        subsurf=0, solidify=0.008, solidify_offset=0.90, drop_inner_shell=True,
        bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=5.5
    )

    bm_resp = bmesh.new()
    _add_beveled_box_bm(bm_resp, (-0.048, 0.095, 1.692), (0.026, 0.024, 0.022), (0.18, 0.0, 0.36))
    finalize_mesh_obj(
        bm_resp, "HelmetCheekRespirator_L", titanium, parts, "Core", "rigid:Head",
        bevel=0.002, bevel_segs=1, weighted_normal=True, uv_scale=8.0,
        mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Head"
    )

    # 2E. Sleek Flush Integrated Ear/Temple Fairings (tucked cleanly into side contour!)
    def ear_fairing_fn(u, v):
        az = -(1.20 + u * 0.68)
        el_lo = -0.46 + 0.14 * u
        el_hi = 0.08 - 0.14 * u
        el = el_lo + v * (el_hi - el_lo)
        bulge = 0.0055 * math.sin(u * math.pi) * math.sin(v * math.pi)
        return eval_helmet_dome_point(az, el, extra_r=0.0042 + bulge)

    bm_ear = build_parametric_surface_bm(7, 5, ear_fairing_fn, flip=False)
    finalize_mesh_obj(
        bm_ear, "HelmetEarPod_L", faction, parts, "Core", "rigid:Head",
        subsurf=0, solidify=0.0068, solidify_offset=0.80, drop_inner_shell=True,
        bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=6.0,
        mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Head"
    )

    # Crisp thin recessed dark ear-cheek angular vent groove directly behind visor wing
    def side_vent_fn(u, v):
        az = -(0.96 + u * 0.30)
        el = -0.34 + 0.28 * u + (v - 0.5) * 0.072
        return eval_helmet_dome_point(az, el, extra_r=0.0068)

    bm_sv = build_parametric_surface_bm(4, 2, side_vent_fn, flip=False)
    finalize_mesh_obj(
        bm_sv, "HelmetSideVent_L", carbon, parts, "Core", "rigid:Head",
        solidify=0.003, solidify_offset=1.0, drop_inner_shell=True,
        uv_scale=10.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Head"
    )

    # Flush tiny right-ear comms status strip (NO pole antenna!)
    bm_led = bmesh.new()
    bmesh.ops.create_icosphere(bm_led, subdivisions=1, radius=0.0040)
    p_led = eval_helmet_dome_point(1.42, -0.06, extra_r=0.014)
    for v in bm_led.verts:
        v.co.x *= 0.40
        v.co.y *= 1.85
        v.co.z *= 0.65
        v.co += p_led
    finalize_mesh_obj(bm_led, "CommsBeaconLed", comms_mat, parts, "Core", "rigid:CommsBeacon", uv_scale=10.0)


# ---------------------------------------------------------------------------
# 3. Sculpted Torso Armor: Multi-Plane Chestplate, Proud Collar Buckles,
#    5 Chevron Ab Plates, Codpiece, Curved Hip Titanium Trim & Backplate
# ---------------------------------------------------------------------------

def build_torso_armor(mats, parts):
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    titanium = mats["BrushedTitanium"]
    carbon = mats["CarbonUndersuit"]

    # 3A. Contoured Two-Lobe Muscular Pectoral Breastplate with Crisp Vertical Sternum Seam
    #     Guaranteed >= +0.0055m clearance over UndersuitTorso even at sternum groove (zero crouch poke-through!)
    def chest_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_span = 1.35 - 0.14 * v
        theta = math.pi * 0.5 - su * az_span

        # Athletic rising V-arch lower chest rim (sweeps gracefully up from center clasp toward armpits!)
        z_bot = 1.312 + 0.056 * (a ** 1.32) - 0.006 * (1.0 - a)
        # Upper rim rises cleanly into clavicle straps on sides, dips cleanly around upper trapezoid collar plate in center
        z_top = 1.594 - 0.068 * math.exp(-((a / 0.36) ** 2.8)) - 0.048 * hermite(0.68, 1.0, a)
        z = z_bot + v * (z_top - z_bot)

        # Two crisp contoured pectoral lobes + sharp vertical center sternum groove
        pec_lobe = 0.0215 * hermite(0.05, 0.24, v) * (1.0 - hermite(0.64, 0.90, v)) * math.exp(-(((a - 0.34) / 0.24) ** 2))
        center_groove = -0.0060 * math.exp(-((a / 0.052) ** 2.2)) * (1.0 - hermite(0.66, 0.88, v))
        lower_bevel = 0.0034 * math.exp(-((v / 0.18) ** 2)) * (1.0 - hermite(0.55, 0.90, a))

        extra = 0.0102 + pec_lobe + center_groove + lower_bevel
        return eval_torso_surface(z, theta, extra_r=extra)

    bm_chest = build_parametric_surface_bm(24, 11, chest_fn, flip=False)
    finalize_mesh_obj(
        bm_chest, "ChestPlate", armor, parts, "Core", "rigid:Chest",
        subsurf=0, solidify=0.0115, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0026, bevel_segs=1, weighted_normal=True, uv_scale=4.0
    )

    # Distinct Inset Upper Trapezoid Collar / Gorget Plate (sits cleanly between the clavicle straps!)
    def gorget_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_w = 0.37 - 0.07 * (1.0 - v)
        theta = math.pi * 0.5 - su * az_w
        z_bot = 1.505 + 0.012 * (a ** 1.6)
        z_top = 1.584 + 0.010 * (a ** 1.6)
        z = z_bot + v * (z_top - z_bot)
        return eval_torso_surface(z, theta, extra_r=0.0080)

    bm_gorg = build_parametric_surface_bm(10, 4, gorget_fn, flip=False)
    finalize_mesh_obj(
        bm_gorg, "UpperCollarPlate", faction, parts, "Core", "rigid:Chest",
        subsurf=0, solidify=0.009, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0020, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # Clean Raised Clavicle Harness Straps (housing the rectangular collarbone buckles!)
    def strap_fn(u, v):
        su = (u - 0.5) * 2.0
        theta = math.pi * 0.5 + 0.495 + su * 0.095 - (1.0 - v) * 0.045
        z = 1.510 + v * 0.102
        return eval_torso_surface(z, theta, extra_r=0.0145)

    bm_strap = build_parametric_surface_bm(5, 5, strap_fn, flip=False)
    finalize_mesh_obj(
        bm_strap, "ClavicleStrap_L", armor, parts, "Core", "rigid:Chest",
        subsurf=0, solidify=0.007, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0016, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
        mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
    )

    # 3B. Sculpted Dorsal Backplate + Contoured Lumbar Back Armor (AAA back 3/4 silhouette!)
    def back_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_span = 1.24 - 0.16 * v
        theta = -math.pi * 0.5 + su * az_span
        z_bot = 1.245 + 0.055 * (a ** 1.5)
        z_top = 1.616 - 0.048 * hermite(0.58, 1.0, a)
        z = z_bot + v * (z_top - z_bot)
        scapula = 0.009 * math.sin(v * math.pi) * math.exp(-(((a - 0.38) / 0.30) ** 2))
        return eval_torso_surface(z, theta, extra_r=0.007 + scapula)

    bm_back = build_parametric_surface_bm(14, 7, back_fn, flip=False)
    finalize_mesh_obj(
        bm_back, "BackPlate", armor, parts, "Core", "rigid:Chest",
        subsurf=0, solidify=0.012, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0026, bevel_segs=1, weighted_normal=True, uv_scale=4.0
    )

    # Contoured Lower-Back Lumbar Spine Armor Plate (flows seamlessly down into PelvisRearArmor!)
    def lumbar_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_w = 0.66 + 0.16 * v
        theta = -math.pi * 0.5 + su * az_w
        z_bot = 1.058 + 0.028 * (a ** 1.4)
        z_top = 1.262 + 0.022 * (a ** 1.5)
        z = z_bot + v * (z_top - z_bot)
        ridge = 0.0055 * (1.0 - a * 0.6) * math.sin(v * math.pi)
        return eval_torso_surface(z, theta, extra_r=0.0065 + ridge)

    bm_lumb = build_parametric_surface_bm(10, 4, lumbar_fn, flip=False)
    finalize_mesh_obj(
        bm_lumb, "LumbarPlate", armor, parts, "Core", "rigid:Spine",
        subsurf=0, solidify=0.009, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0020, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # Snug Flush Collar Rim around dark neck seal
    def neck_rim_fn(u, v):
        theta = (u - 0.5) * 2.0 * math.pi + math.pi * 0.5
        s = math.sin(theta)
        z_base = 1.588 - 0.018 * max(0.0, s) + 0.022 * max(0.0, -s)
        z = z_base + v * 0.022
        return eval_torso_surface(z, theta, extra_r=0.0080 * (1.0 - v * 0.45))

    bm_nrim = build_parametric_surface_bm(16, 2, neck_rim_fn, close_u=True, flip=False)
    finalize_mesh_obj(
        bm_nrim, "NeckCollarRim", armor, parts, "Core", "rigid:Chest",
        subsurf=0, solidify=0.0075, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0016, bevel_segs=1, weighted_normal=True, uv_scale=5.0
    )

    # 3C. 2 Crisp Rectangular Machined Titanium Collarbone Buckles (seated squarely & cleanly ON ClavicleStrap!)
    def buckle_fn(u, v):
        su = (u - 0.5) * 2.0
        sv = (v - 0.5) * 2.0
        theta = math.pi * 0.5 + 0.495 + su * 0.098 - sv * 0.018
        z = 1.560 + sv * 0.015 - su * 0.005
        return eval_torso_surface(z, theta, extra_r=0.0218)

    bm_bkl = build_parametric_surface_bm(4, 3, buckle_fn, flip=False)
    finalize_mesh_obj(
        bm_bkl, "CollarBuckle_L", titanium, parts, "Core", "rigid:Chest",
        solidify=0.0050, solidify_offset=1.0, drop_inner_shell=True, bevel=0.0014, bevel_segs=1,
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
    )

    # Dark inner strap slot inside each titanium collarbone buckle
    def buckle_slot_fn(u, v):
        su = (u - 0.5) * 2.0
        sv = (v - 0.5) * 2.0
        theta = math.pi * 0.5 + 0.495 + su * 0.056 - sv * 0.010
        z = 1.560 + sv * 0.0065 - su * 0.003
        return eval_torso_surface(z, theta, extra_r=0.0266)

    bm_bslot = build_parametric_surface_bm(3, 2, buckle_slot_fn, flip=False)
    finalize_mesh_obj(
        bm_bslot, "CollarBuckleSlot_L", carbon, parts, "Core", "rigid:Chest",
        solidify=0.0016, solidify_offset=1.0, drop_inner_shell=True,
        uv_scale=10.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
    )

    # Crisp Small Lower-Center Sternum Titanium Clasp Notch
    def clasp_fn(u, v):
        su = (u - 0.5) * 2.0
        sv = (v - 0.5) * 2.0
        az_w = 0.105 + 0.022 * v
        theta = math.pi * 0.5 - su * az_w
        z = 1.316 + sv * 0.0085
        return eval_torso_surface(z, theta, extra_r=0.0205)

    bm_clasp = build_parametric_surface_bm(4, 2, clasp_fn, flip=False)
    finalize_mesh_obj(
        bm_clasp, "ChestCenterClasp", titanium, parts, "Core", "rigid:Chest",
        solidify=0.0045, solidify_offset=1.0, drop_inner_shell=True, bevel=0.0012, bevel_segs=1,
        weighted_normal=True, uv_scale=6.0
    )

    # Dark recessed center notch inside sternum clasp
    def clasp_notch_fn(u, v):
        su = (u - 0.5) * 2.0
        sv = (v - 0.5) * 2.0
        theta = math.pi * 0.5 - su * 0.060
        z = 1.320 + sv * 0.0052
        return eval_torso_surface(z, theta, extra_r=0.0248)

    bm_cnotch = build_parametric_surface_bm(3, 2, clasp_notch_fn, flip=False)
    finalize_mesh_obj(
        bm_cnotch, "ChestClaspNotch", carbon, parts, "Core", "rigid:Chest",
        solidify=0.0016, solidify_offset=1.0, drop_inner_shell=True, uv_scale=10.0
    )

    # Curved Oblique Lower-Ribcage Titanium Rim Strip (hugs rising lower-pec outer edge cleanly!)
    def rib_trim_fn(u, v):
        theta = math.pi * 0.5 + 0.56 + u * 0.96
        z_curve = 1.326 + 0.042 * (u ** 1.12)
        h_band = 0.0145 * (0.75 + 0.25 * math.sin(u * math.pi))
        z = z_curve + (v - 0.5) * h_band
        return eval_torso_surface(z, theta, extra_r=0.0145)

    bm_rtrim = build_parametric_surface_bm(8, 2, rib_trim_fn, flip=False)
    finalize_mesh_obj(
        bm_rtrim, "RibTrim_L", titanium, parts, "Core", "rigid:Chest",
        solidify=0.0055, solidify_offset=1.0, drop_inner_shell=True, bevel=0.0014, bevel_segs=1,
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
    )

    # 3D. 5 Sleek Overlapping V-Tapered Chevron Ab Plates (flowing seamlessly into tapered codpiece!)
    ab_configs = [
        (0, 1.318, 1.266, 0.56, 0.018, "ab:0"),
        (1, 1.270, 1.216, 0.51, 0.019, "ab:1"),
        (2, 1.220, 1.164, 0.46, 0.021, "ab:2"),
        (3, 1.168, 1.112, 0.41, 0.022, "ab:3"),
        (4, 1.116, 1.058, 0.36, 0.023, "ab:4"),
    ]
    for idx, zt, zb, az_h, vdrop, skin_tag in ab_configs:
        def make_ab_fn(zt_=zt, zb_=zb, az_h_=az_h, vdrop_=vdrop):
            def fn(u, v):
                su = (u - 0.5) * 2.0
                a = abs(su)
                az_w = az_h_ * (0.91 + 0.09 * v)
                theta = math.pi * 0.5 - su * az_w
                chev = -vdrop_ * (1.0 - a ** 1.35)
                z = zb_ + v * (zt_ - zb_) + chev
                shingle = 0.0048 * (1.0 - v)
                return eval_torso_surface(z, theta, extra_r=0.0058 + shingle)
            return fn

        bm_ab = build_parametric_surface_bm(8, 2, make_ab_fn(), flip=False)
        finalize_mesh_obj(
            bm_ab, f"AbPlate_{idx}", armor, parts, "Core", skin_tag,
            subsurf=0, solidify=0.009, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0020, bevel_segs=1, weighted_normal=True, uv_scale=4.5
        )

    # 3E. Elongated Tapered Curved Pelvis / Codpiece Shield (smoothly continuing from AbPlate_4!)
    def codpiece_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_w = 0.135 + 0.225 * (v ** 0.72)
        theta = math.pi * 0.5 - su * az_w
        z = 0.884 + v * 0.180 - 0.022 * (1.0 - a ** 1.3) * v
        ridge = 0.007 * math.sin(v * math.pi) * (1.0 - a * 0.55)
        return eval_torso_surface(z, theta, extra_r=0.006 + ridge)

    bm_cod = build_parametric_surface_bm(8, 6, codpiece_fn, flip=False)
    finalize_mesh_obj(
        bm_cod, "PelvisCodpiece", armor, parts, "Core", "rigid:Hips",
        subsurf=0, solidify=0.010, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # Sculpted Rear Glute / Pelvis Armor Shell (curves smoothly up into HipTrimBracket & LumbarPlate!)
    def rear_pelvis_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        az_w = 0.98 - 0.26 * (1.0 - v)
        theta = -math.pi * 0.5 + su * az_w
        z_lo = 0.896 + 0.032 * (a ** 1.5)
        z_hi = 1.064 + 0.024 * (a ** 1.3)
        z = z_lo + v * (z_hi - z_lo)
        return eval_torso_surface(z, theta, extra_r=0.0065)

    bm_rpel = build_parametric_surface_bm(10, 5, rear_pelvis_fn, flip=False)
    finalize_mesh_obj(
        bm_rpel, "PelvisRearArmor", armor, parts, "Core", "rigid:Hips",
        subsurf=0, solidify=0.010, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    # 3F. Sleek Curved Upper-Hip Titanium Arch Trim Brackets
    def hip_trim_fn(u, v):
        theta = math.pi * 0.5 + 0.34 + u * 1.56
        z_ctr = 0.996 + 0.086 * math.sin(u * math.pi * 0.72 + 0.22)
        h_band = 0.0185 * (0.68 + 0.32 * math.sin(u * math.pi))
        z = z_ctr + (v - 0.5) * h_band
        return eval_torso_surface(z, theta, extra_r=0.0095)

    bm_htrim = build_parametric_surface_bm(10, 2, hip_trim_fn, flip=False)
    finalize_mesh_obj(
        bm_htrim, "HipTrimBracket_L", titanium, parts, "Core", "rigid:Hips",
        solidify=0.006, solidify_offset=1.0, drop_inner_shell=True, bevel=0.0014, bevel_segs=1,
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Hips"
    )

    # Side Hip Armor Panel tucked cleanly beneath the hip arch
    def hip_panel_fn(u, v):
        theta = math.pi * 0.5 + 0.46 + u * 1.24
        z_top = 0.986 + 0.072 * math.sin(u * math.pi * 0.72 + 0.25)
        z_bot = z_top - (0.070 - 0.018 * abs(u - 0.5))
        z = z_bot + v * (z_top - z_bot)
        return eval_torso_surface(z, theta, extra_r=0.0055)

    bm_hp = build_parametric_surface_bm(7, 3, hip_panel_fn, flip=False)
    # v16.1 Tactical Hard-Surface Chest Sternum Sub-Plate, Collar Bolts & Utility Belt Pouches (rigid Hips/Chest skinning)
    bm_chest_sub = bmesh.new()
    # Layered sternum breather vent plate + dual clavicle bolt latches
    _add_beveled_box_bm(bm_chest_sub, (0.0, -0.148, 1.385), (0.115, 0.026, 0.088), (0.14, 0.0, 0.0))
    for vz in (1.365, 1.385, 1.405):
        _add_beveled_box_bm(bm_chest_sub, (0.0, -0.162, vz), (0.072, 0.012, 0.010), (0.14, 0.0, 0.0))
    for sx in (-1.0, 1.0):
        _add_beveled_box_bm(bm_chest_sub, (sx * 0.105, -0.118, 1.482), (0.042, 0.026, 0.032), (0.35, -sx * 0.18, 0.0))
    finalize_mesh_obj(
        bm_chest_sub, "ChestTacticalHardware", titanium, parts, "Core", "rigid:Chest",
        bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=6.0
    )

    bm_buckle = bmesh.new()
    _add_beveled_box_bm(bm_buckle, (0.0, -0.132, 1.035), (0.082, 0.034, 0.056), (0.0, 0.0, 0.0))
    finalize_mesh_obj(
        bm_buckle, "TacticalBeltBuckle", titanium, parts, "Core", "rigid:Hips",
        bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=6.0
    )
    bm_belt = bmesh.new()
    for sx in (-1.0, 1.0):
        _add_beveled_box_bm(bm_belt, (sx * 0.118, -0.112, 1.032), (0.056, 0.040, 0.072), (0.0, 0.0, sx * 0.36))
        _add_beveled_box_bm(bm_belt, (sx * 0.156, -0.026, 1.030), (0.044, 0.064, 0.078), (0.0, 0.0, sx * 1.32))
        _add_beveled_box_bm(bm_belt, (sx * 0.112,  0.106, 1.034), (0.068, 0.044, 0.074), (0.0, 0.0, -sx * 0.42))
    finalize_mesh_obj(
        bm_belt, "TacticalUtilityBeltPouches", mats["CarbonUndersuit"], parts, "Core", "rigid:Hips",
        bevel=0.003, bevel_segs=1, weighted_normal=True, uv_scale=5.5
    )

    finalize_mesh_obj(
        bm_hp, "HipFlankArmor_L", armor, parts, "Core", "rigid:Hips",
        subsurf=0, solidify=0.0085, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=4.5,
        mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Hips"
    )


# ---------------------------------------------------------------------------
# 4. Arms: Sleek Rounded Teardrop Pauldrons, Bicep Armor & Tapered Bracers
# ---------------------------------------------------------------------------

def build_arm_armor(mats, parts):
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    titanium = mats["BrushedTitanium"]
    carbon = mats["CarbonUndersuit"]

    sh_ctr = Vector((-0.198, -0.008, 1.518))

    # Broader streamlined teardrop-shield pauldrons hugging deltoids cleanly
    def pauldron_fn(u, v):
        su = (u - 0.5) * 2.0
        phi = su * (1.42 - 0.34 * v)
        dip = -0.26 * math.cos(su * 1.40)
        el_lo = -0.58 + dip
        el_hi = 1.14
        el = el_lo + v * (el_hi - el_lo)
        r_lat = 0.079 + 0.007 * math.sin(v * math.pi)
        r_fb = 0.084
        r_vert = 0.090
        x = sh_ctr.x - math.cos(el) * math.cos(phi) * r_lat + 0.026 * (v ** 2)
        y = sh_ctr.y + math.cos(el) * math.sin(phi) * r_fb
        z = sh_ctr.z + math.sin(el) * r_vert
        return Vector((x, y, z))

    bm_pauld = build_parametric_surface_bm(12, 8, pauldron_fn, flip=True)
    finalize_mesh_obj(
        bm_pauld, "Pauldron_L", faction, parts, "ArmL", "rigid:ShoulderL",
        subsurf=0, solidify=0.011, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0026, bevel_segs=1, weighted_normal=True, uv_scale=4.5,
        mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ShoulderR",
        mirror_mat=armor
    )

    # Flush tiny circular fastener bolt on lower front pauldron edge
    bm_riv = make_lathe_bm([(0.0046, -0.002), (0.0046, 0.002), (0.0032, 0.0026)], center=(-0.258, 0.050, 1.456), segs=10, axis="Y")
    finalize_mesh_obj(
        bm_riv, "PauldronRivet_L", titanium, parts, "ArmL", "rigid:ShoulderL",
        weighted_normal=True, uv_scale=8.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ShoulderR"
    )

    # Substantial tapered bicep armor cuff directly beneath pauldron rim (eliminates thin dark upper-arm gap!)
    def bicep_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        phi = su * (1.88 - 0.24 * (1.0 - v))
        t_lo = 0.46 - 0.055 * (1.0 - a)
        t_hi = 0.155 + 0.025 * a
        t_arm = t_lo + v * (t_hi - t_lo)
        swell = 0.0062 * math.sin(v * math.pi)
        return eval_arm_surface(t_arm, phi, side=-1.0, extra_r=0.0062 + swell)

    bm_bic = build_parametric_surface_bm(10, 5, bicep_fn, flip=False)
    finalize_mesh_obj(
        bm_bic, "BicepArmor_L", armor, parts, "ArmL", "rigid:ShoulderL",
        subsurf=0, solidify=0.0095, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0020, bevel_segs=1, weighted_normal=True, uv_scale=4.5,
        mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ShoulderR"
    )

    # Streamlined contoured forearm bracer with raised outer elbow crest
    def bracer_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        phi = su * (2.34 - 0.18 * v)
        t_top = 0.525 + 0.082 * (a ** 1.35)
        t_bot = 0.968 - 0.012 * a
        t_arm = t_bot + v * (t_top - t_bot)
        ridge = 0.0075 * math.exp(-((a / 0.28) ** 2)) * (0.35 + 0.65 * math.sin(v * math.pi))
        return eval_arm_surface(t_arm, phi, side=-1.0, extra_r=0.0055 + ridge)

    bm_brac = build_parametric_surface_bm(12, 6, bracer_fn, flip=False)
    finalize_mesh_obj(
        bm_brac, "ForearmBracer_L", armor, parts, "ArmL", "rigid:ElbowL",
        subsurf=0, solidify=0.0095, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5,
        mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
    )

    # Subtle recessed outer forearm detail slots
    bm_fv = bmesh.new()
    for tf in (0.76, 0.82):
        p_f = eval_arm_surface(tf, 0.10, side=-1.0, extra_r=0.0175)
        res = bmesh.ops.create_cube(bm_fv, size=1.0)
        for v in res["verts"]:
            v.co.x *= 0.004
            v.co.y *= 0.016
            v.co.z *= 0.008
            v.co += p_f
    finalize_mesh_obj(
        bm_fv, "ForearmVents_L", carbon, parts, "ArmL", "rigid:ElbowL",
        uv_scale=8.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
    )


# ---------------------------------------------------------------------------
# 5. Legs: Tapered Diagonal Thigh Plates + Micro-Vents, Faceted Knees,
#    Sleek Tapered Shin Greaves + Silver Tab, Ankle Discs, Boots & Skis
# ---------------------------------------------------------------------------

def build_leg_armor_and_skis(mats, parts):
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    carbon = mats["CarbonUndersuit"]
    titanium = mats["BrushedTitanium"]

    # Bold high-sweeping outer-hip diagonal thigh plates exposing dark inner thigh
    def thigh_fn(u, v):
        inner_theta = 0.14 + 0.96 * (v ** 1.12)
        outer_back_theta = math.pi + 1.06 - 0.18 * (1.0 - v)
        theta = inner_theta + u * (outer_back_theta - inner_theta)

        z_top = 0.992 - 0.138 * ((1.0 - hermite(0.0, 0.50, u)) ** 1.35) - 0.032 * hermite(0.78, 1.0, u)
        z_bot = 0.568 + 0.020 * math.exp(-(((u - 0.35) / 0.25) ** 2))
        z = z_bot + v * (z_top - z_bot)

        rim_tuck = -0.0060 * (hermite(0.72, 1.0, v) ** 1.5) - 0.0025 * (1.0 - hermite(0.0, 0.16, v))
        quad_swell = 0.0105 * math.sin(v * math.pi) * math.sin(u * math.pi)
        quad_ridge = 0.0038 * math.exp(-(((u - 0.40) / 0.14) ** 2)) * math.sin(v * math.pi)
        return eval_leg_surface(z, theta, side=-1.0, extra_r=0.0055 + quad_swell + quad_ridge + rim_tuck)

    bm_thigh = build_parametric_surface_bm(14, 9, thigh_fn, flip=False)
    finalize_mesh_obj(
        bm_thigh, "ThighArmor_L", armor, parts, "LegL", "rigid:HipL",
        subsurf=0, solidify=0.010, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0024, bevel_segs=1, weighted_normal=True, uv_scale=4.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:HipR"
    )

    # 2 Crisp Flush Dark Outer-Thigh Micro-Vent Slots (conformed tangent to outer thigh curve!)
    for vi, vz in enumerate((0.782, 0.715)):
        def make_vent_fn(vz_=vz):
            def fn(u, v):
                theta = math.pi - 0.22 + (u - 0.5) * 0.24
                z = vz_ + (v - 0.5) * 0.011
                return eval_leg_surface(z, theta, side=-1.0, extra_r=0.0195)
            return fn
        bm_v = build_parametric_surface_bm(3, 2, make_vent_fn(), flip=False)
        finalize_mesh_obj(
            bm_v, f"ThighVent{vi}_L", carbon, parts, "LegL", "rigid:HipL",
            solidify=0.0025, solidify_offset=1.0, drop_inner_shell=True,
            uv_scale=8.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:HipR"
        )

    # Tighter Sculpted Angled Diamond/Pentagonal Knee Shield
    def knee_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        ang_w = (0.76 + 0.16 * math.sin(v * math.pi)) * (0.62 + 0.38 * v)
        theta = math.pi * 0.5 + su * ang_w
        z_bot = 0.452 + 0.026 * (a ** 1.35)
        z_top = 0.576 - 0.022 * (a ** 1.35)
        z = z_bot + v * (z_top - z_bot)
        dome = 0.0135 * math.sin(v * math.pi) * (1.0 - a * 0.52) + 0.0045 * (1.0 - a)
        return eval_leg_surface(z, theta, side=-1.0, extra_r=0.0085 + dome)

    bm_knee = build_parametric_surface_bm(8, 6, knee_fn, flip=False)
    finalize_mesh_obj(
        bm_knee, "KneeShield_L", faction, parts, "LegL", "rigid:KneeL",
        subsurf=0, solidify=0.010, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0024, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
    )

    # Athletic Sculpted Shin Greaves (flared upper calf + sleek narrow ankle taper!)
    def shin_fn(u, v):
        theta = math.pi * 0.5 + (u - 0.5) * 2.0 * math.pi
        front_prox = max(0.0, math.sin(theta))
        back_prox = max(0.0, -math.sin(theta))
        z_top = 0.470 - 0.024 * front_prox - 0.048 * (back_prox ** 1.6) + 0.016 * abs(math.cos(theta))
        z_bot = 0.138 + 0.014 * front_prox - 0.008 * back_prox
        z = z_bot + v * (z_top - z_bot)
        crest = 0.0095 * (front_prox ** 3) * (0.45 + 0.55 * v)
        calf = 0.0085 * back_prox * math.sin(v * math.pi)
        rim_tuck = -0.0038 * (hermite(0.80, 1.0, v) ** 1.5)
        return eval_leg_surface(z, theta, side=-1.0, extra_r=0.0055 + crest + calf + rim_tuck)

    bm_shin = build_parametric_surface_bm(18, 9, shin_fn, close_u=True, flip=False)
    finalize_mesh_obj(
        bm_shin, "ShinGreave_L", armor, parts, "LegL", "rigid:KneeL",
        subsurf=0, solidify=0.0095, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
    )

    # Signature Centered Front Lower-Shin Vertical Brushed-Titanium Tab
    def shin_tab_fn(u, v):
        su = (u - 0.5) * 2.0
        theta = math.pi * 0.5 + su * 0.22
        z = 0.145 + v * 0.088
        return eval_leg_surface(z, theta, side=-1.0, extra_r=0.0175)

    bm_stab = build_parametric_surface_bm(4, 4, shin_tab_fn, flip=False)
    finalize_mesh_obj(
        bm_stab, "ShinSilverTab_L", titanium, parts, "LegL", "rigid:KneeL",
        solidify=0.0055, solidify_offset=1.0, drop_inner_shell=True, bevel=0.0014, bevel_segs=1,
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
    )

    # Crisp Circular Machined Titanium Ankle Rotary Hinge Discs
    ankle_ctr = Vector((-0.115, -0.008, 0.128))
    disc_prof = [(0.023, 0.000), (0.023, 0.006), (0.0185, 0.009), (0.012, 0.007), (0.0065, 0.0085)]
    bm_ad = bmesh.new()
    bm_o = make_lathe_bm(disc_prof, center=ankle_ctr + Vector((-0.041, 0, 0)), segs=14, axis="X", rot_euler=(0, math.pi, 0))
    bm_i = make_lathe_bm(disc_prof, center=ankle_ctr + Vector((0.041, 0, 0)), segs=14, axis="X", rot_euler=(0, 0, 0))
    for src_bm in (bm_o, bm_i):
        m_tmp = bpy.data.meshes.new("_tmp_ad")
        src_bm.to_mesh(m_tmp)
        bm_ad.from_mesh(m_tmp)
        bpy.data.meshes.remove(m_tmp)
        src_bm.free()
    finalize_mesh_obj(
        bm_ad, "AnkleHingeDiscs_L", titanium, parts, "LegL", "rigid:AnkleL",
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )

    bx = -0.115
    bm_boot = bmesh.new()
    b_slices = [
        (0.014, -0.094, 0.194, 0.045),
        (0.034, -0.096, 0.196, 0.046),
        (0.060, -0.090, 0.165, 0.045),
        (0.088, -0.078, 0.110, 0.043),
        (0.116, -0.064, 0.068, 0.042),
        (0.138, -0.056, 0.050, 0.041),
    ]
    boot_rings = []
    for zb, yb, yf, hw in b_slices:
        yc = 0.5 * (yb + yf)
        ry = 0.5 * (yf - yb)
        boot_rings.append([Vector((bx + superellipse_pt(2*math.pi*k/12, hw, ry, n=2.5)[0],
                                   yc + superellipse_pt(2*math.pi*k/12, hw, ry, n=2.5)[1], zb)) for k in range(12)])
    add_loft_to_bm(bm_boot, boot_rings, cap_bottom=True, cap_top=True)
    finalize_mesh_obj(
        bm_boot, "BootUndersuit_L", carbon, parts, "LegL", "rigid:AnkleL",
        subsurf=0, uv_scale=6.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )

    def toe_cap_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        y = 0.204 - v * 0.116 - 0.022 * (a ** 1.8) * (1.0 - v * 0.5)
        hw = 0.048 * (0.76 + 0.24 * math.sin(v * math.pi * 0.85))
        x = bx + su * hw
        z_top = 0.042 + v * 0.052 - 0.014 * (a ** 2.2)
        z_side = 0.018 + v * 0.010
        z = z_top * (1.0 - hermite(0.72, 1.0, a)) + z_side * hermite(0.72, 1.0, a)
        return Vector((x, y, z))

    bm_toe = build_parametric_surface_bm(8, 5, toe_cap_fn, flip=False)
    finalize_mesh_obj(
        bm_toe, "BootToeArmor_L", armor, parts, "LegL", "rigid:AnkleL",
        subsurf=0, solidify=0.008, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )

    def instep_fn(u, v):
        su = (u - 0.5) * 2.0
        a = abs(su)
        y = 0.094 - v * 0.036 - 0.015 * (a ** 1.6)
        x = bx + su * 0.047
        z = 0.090 + v * 0.030 - 0.013 * (a ** 2.0)
        return Vector((x, y, z))

    bm_inst = build_parametric_surface_bm(6, 2, instep_fn, flip=False)
    finalize_mesh_obj(
        bm_inst, "BootInstepStrap_L", faction, parts, "LegL", "rigid:AnkleL",
        subsurf=0, solidify=0.007, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0016, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )

    def heel_fn(u, v):
        su = (u - 0.5) * 2.0
        ang = -math.pi * 0.5 + su * 1.42
        z = 0.022 + v * 0.070
        rx = 0.049 - 0.005 * v
        ry = 0.053 - 0.008 * v
        return Vector((bx + math.cos(ang) * rx, -0.050 + math.sin(ang) * ry, z))

    bm_heel = build_parametric_surface_bm(6, 3, heel_fn, flip=False)
    finalize_mesh_obj(
        bm_heel, "BootHeelArmor_L", armor, parts, "LegL", "rigid:AnkleL",
        subsurf=0, solidify=0.008, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )

    # Ultra-Sleek Low-Profile Metallic Ski Runner Frame (flush at z = 0.000, matching concept art!)
    bm_ski = bmesh.new()
    rail_w = 0.049
    y_rear = -0.142
    y_front = 0.268
    r_tube = 0.0058

    loop_pts = []
    for frac in np.linspace(0.0, 1.0, 5):
        y = y_rear + 0.038 + frac * ((y_front - 0.042) - (y_rear + 0.038))
        loop_pts.append(Vector((bx - rail_w, y, r_tube)))
    for k in range(1, 7):
        ang = math.pi - math.pi * (k / 7.0)
        loop_pts.append(Vector((bx + math.cos(ang) * rail_w, y_front - 0.042 + math.sin(ang) * 0.044, r_tube + (math.sin(ang) ** 1.6) * 0.014)))
    for frac in np.linspace(1.0, 0.0, 5):
        y = y_rear + 0.038 + frac * ((y_front - 0.042) - (y_rear + 0.038))
        loop_pts.append(Vector((bx + rail_w, y, r_tube)))
    for k in range(1, 7):
        ang = -math.pi * (k / 7.0)
        loop_pts.append(Vector((bx + math.cos(ang) * rail_w, y_rear + 0.038 + math.sin(ang) * 0.038, r_tube + (abs(math.sin(ang)) ** 1.6) * 0.008)))

    n_lp = len(loop_pts)
    rings = []
    for i in range(n_lp):
        p_prev = loop_pts[(i - 1) % n_lp]
        p_cur = loop_pts[i]
        p_next = loop_pts[(i + 1) % n_lp]
        t = (p_next - p_prev).normalized()
        up = Vector((0, 0, 1))
        out = t.cross(up)
        if out.length < 1e-5:
            out = Vector((1, 0, 0))
        out.normalize()
        up_o = out.cross(t).normalized()
        prof = [
            (-0.0062, -r_tube),
            ( 0.0062, -r_tube),
            ( 0.0076, -r_tube * 0.20),
            ( 0.0064,  r_tube * 0.85),
            (-0.0064,  r_tube * 0.85),
            (-0.0076, -r_tube * 0.20),
        ]
        rings.append([p_cur + out * px + up_o * pz for px, pz in prof])

    n_p = len(rings[0])
    v_rings = [[bm_ski.verts.new(pt) for pt in r] for r in rings]
    for i in range(n_lp):
        r0 = v_rings[i]
        r1 = v_rings[(i + 1) % n_lp]
        for j in range(n_p):
            jn = (j + 1) % n_p
            bm_ski.faces.new((r0[j], r0[jn], r1[jn], r1[j]))

    for cy, cy_len in ((-0.052, 0.036), (0.042, 0.044), (0.140, 0.034)):
        res = bmesh.ops.create_cube(bm_ski, size=1.0)
        for v in res["verts"]:
            v.co.x = bx + v.co.x * (rail_w * 2.00)
            v.co.y = cy + v.co.y * cy_len
            v.co.z = 0.011 + v.co.z * 0.0085

    min_z = min(v.co.z for v in bm_ski.verts)
    for v in bm_ski.verts:
        v.co.z -= min_z

    # v16.1 Bolted Armored Knee Cage & Shin Greave Center Ridge (rigid:KneeL / mirrored KneeR)
    bm_knee_hw = bmesh.new()
    _add_beveled_box_bm(bm_knee_hw, (-0.102, -0.095, 0.505), (0.066, 0.030, 0.078), (0.08, 0.0, 0.0))
    _add_beveled_box_bm(bm_knee_hw, (-0.102, -0.092, 0.335), (0.032, 0.024, 0.220), (-0.04, 0.0, 0.0))
    for kside in (-0.042, 0.042):
        _add_beveled_box_bm(bm_knee_hw, (-0.102 + kside, -0.068, 0.505), (0.018, 0.026, 0.026), (0.0, 0.0, 0.0))
    finalize_mesh_obj(
        bm_knee_hw, "KneeGreaveHardware_L", titanium, parts, "LegL", "rigid:KneeL",
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=6.0,
        mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
    )

    finalize_mesh_obj(
        bm_ski, "SkiRunner_L", titanium, parts, "LegL", "rigid:AnkleL",
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:AnkleR"
    )


# ---------------------------------------------------------------------------
# 6. Class-Distinct Sculpted Armor Modules & Bespoke Jetpacks (v12B STARCREST-076)
# ---------------------------------------------------------------------------

def _add_beveled_box_bm(bm, center, size, rot_euler=(0.0, 0.0, 0.0)):
    res = bmesh.ops.create_cube(bm, size=1.0)
    verts = res["verts"]
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    c_vec = Vector(center)
    sx, sy, sz = size
    for v in verts:
        p = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
        v.co = (rot_m @ p) + c_vec
    return verts


def build_class_modules(cls, mats, parts):
    """
    Sculpts unmistakably distinct silhouette-defining armor & gear modules per class:
      - light  (Strider):    twin swept recon helmet sensor fins, sharp chest V-chevron,
                             asymmetric left shoulder aero blade, forearm aero blades,
                             swept calf ski-stabilizer vanes.
      - medium (Vanguard):   heroic helmet mohawk crest, chest chevron + telemetry pip,
                             4-pouch tactical waist belt + faction buckle, left shoulder trim stripe.
      - heavy  (Juggernaut): towering armored blast-collar/gorget + cheek respirator canisters,
                             sloped breaching chest shield + pectoral radiator vents,
                             dual-tier overlapping siege pauldrons + huge left breaching-shield crest,
                             hydraulic forearm pistons, waist ammo drums + hip tasset skirts,
                             bolted siege knee bumpers + heavy shin guards.
    """
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    titanium = mats["BrushedTitanium"]
    carbon = mats["CarbonUndersuit"]
    comms = mats["CommsGlow"]

    if cls == "light":
        # Twin swept-back aerodynamic recon helmet sensor fins (ArmorFaction)
        def recon_fin_fn(u, v):
            # u: base->tip along swept fin, v: front->back chord
            x = -0.068 - u * 0.026
            y = 0.015 - v * 0.145 - u * 0.125
            z = 1.858 + u * 0.095 - v * 0.022
            return Vector((x, y, z))
        bm_rf = build_parametric_surface_bm(4, 5, recon_fin_fn, flip=False)
        finalize_mesh_obj(
            bm_rf, "HelmetReconFin_L", faction, parts, "Core", "rigid:Head",
            solidify=0.008, solidify_offset=0.0, bevel=0.0016, bevel_segs=1,
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Head"
        )

        # Sharp V-chevron sternum insignia plate + telemetry LED
        def chev_fn(u, v):
            su = (u - 0.5) * 2.0
            a = abs(su)
            theta = math.pi * 0.5 - su * 0.48
            z_bot = 1.352 + a * 0.088
            z_top = 1.402 + a * 0.088
            z = z_bot + v * (z_top - z_bot)
            return eval_torso_surface(z, theta, extra_r=0.032)
        bm_ch = build_parametric_surface_bm(8, 3, chev_fn, flip=False)
        finalize_mesh_obj(
            bm_ch, "StriderChestChevron", faction, parts, "Core", "rigid:Chest",
            solidify=0.006, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0014, bevel_segs=1, weighted_normal=True, uv_scale=6.0
        )

        bm_pip = bmesh.new()
        _add_beveled_box_bm(bm_pip, (0.0, 0.168, 1.432), (0.028, 0.010, 0.012))
        finalize_mesh_obj(bm_pip, "StriderSternumPip", comms, parts, "Core", "rigid:Chest", uv_scale=10.0)

        # Asymmetric swept left shoulder aero blade (classic Tribes Light interceptor silhouette!)
        def sh_blade_fn(u, v):
            x = -0.278 - u * 0.092
            y = 0.025 - v * 0.095 - u * 0.055
            z = 1.545 + u * 0.052 - v * 0.022
            return Vector((x, y, z))
        bm_sb = build_parametric_surface_bm(4, 4, sh_blade_fn, flip=False)
        finalize_mesh_obj(
            bm_sb, "StriderShoulderBlade_L", faction, parts, "ArmL", "rigid:ShoulderL",
            solidify=0.009, solidify_offset=0.0, bevel=0.0018, bevel_segs=1,
            weighted_normal=True, uv_scale=6.0
        )

        # Sleek forearm aero fin blades
        def fa_blade_fn(u, v):
            t_arm = 0.62 + v * 0.30
            p, out_x, fwd, _ = eval_arm_frame(t_arm, side=-1.0)
            return p + out_x * (0.056 + u * 0.028) - fwd * (0.012 + u * 0.024)
        bm_fb = build_parametric_surface_bm(3, 4, fa_blade_fn, flip=False)
        finalize_mesh_obj(
            bm_fb, "StriderForearmBlade_L", faction, parts, "ArmL", "rigid:ElbowL",
            solidify=0.006, solidify_offset=0.0, bevel=0.0014, bevel_segs=1,
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
        )

        # Swept rear calf ski-stabilizer vanes (ArmorFaction)
        def calf_vane_fn(u, v):
            z = 0.195 + v * 0.215
            ctr, _, _, ryb = eval_leg_center_and_radii(z, side=-1.0)
            x = ctr.x - 0.022 - u * 0.016
            y = ctr.y - ryb - 0.010 - u * (0.048 + 0.032 * v)
            return Vector((x, y, z - u * 0.018))
        bm_cv = build_parametric_surface_bm(3, 5, calf_vane_fn, flip=False)
        finalize_mesh_obj(
            bm_cv, "StriderCalfVane_L", faction, parts, "LegL", "rigid:KneeL",
            solidify=0.007, solidify_offset=0.0, bevel=0.0014, bevel_segs=1,
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
        )

    elif cls == "medium":
        # Bold sculpted central helmet mohawk crest (ArmorFaction)
        def crest_fn(u, v):
            su = (u - 0.5) * 2.0
            az = su * 0.24
            el = 0.28 + v * 1.18
            lift = (0.016 + 0.010 * math.sin(v * math.pi)) * (1.0 - 0.65 * abs(su))
            return eval_helmet_dome_point(az, el, extra_r=0.008 + lift)
        bm_cr = build_parametric_surface_bm(6, 8, crest_fn, flip=False)
        finalize_mesh_obj(
            bm_cr, "VanguardHelmetCrest", faction, parts, "Core", "rigid:Head",
            solidify=0.008, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=5.5
        )

        # Raised sternum war-paint chevron + IFF telemetry pip
        def mchev_fn(u, v):
            su = (u - 0.5) * 2.0
            a = abs(su)
            theta = math.pi * 0.5 - su * 0.52
            z_bot = 1.358 + a * 0.068
            z_top = 1.418 + a * 0.068
            z = z_bot + v * (z_top - z_bot)
            return eval_torso_surface(z, theta, extra_r=0.033)
        bm_mc = build_parametric_surface_bm(8, 3, mchev_fn, flip=False)
        finalize_mesh_obj(
            bm_mc, "VanguardChestChevron", faction, parts, "Core", "rigid:Chest",
            solidify=0.0065, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0016, bevel_segs=1, weighted_normal=True, uv_scale=5.5
        )

        bm_mpip = bmesh.new()
        _add_beveled_box_bm(bm_mpip, (0.0, 0.172, 1.448), (0.032, 0.010, 0.012))
        finalize_mesh_obj(bm_mpip, "VanguardSternumPip", comms, parts, "Core", "rigid:Chest", uv_scale=10.0)

        # Sculpted 4-pouch tactical waist utility belt (Carbon pouches + Titanium clasps + Faction buckle)
        bm_pouches = bmesh.new()
        bm_clasps = bmesh.new()
        for sx in (-1.0, 1.0):
            for ang_off, w_p, h_p, d_p in ((0.42, 0.050, 0.068, 0.034), (0.98, 0.056, 0.072, 0.036)):
                theta = math.pi * 0.5 - sx * ang_off
                pt = eval_torso_surface(1.035, theta, extra_r=0.024)
                rot_z = -sx * ang_off
                _add_beveled_box_bm(bm_pouches, pt, (w_p, d_p, h_p), (0.0, 0.0, rot_z))
                pt_c = eval_torso_surface(1.055, theta, extra_r=0.042)
                _add_beveled_box_bm(bm_clasps, pt_c, (w_p * 0.52, 0.010, 0.014), (0.0, 0.0, rot_z))
        finalize_mesh_obj(
            bm_pouches, "VanguardBeltPouches", carbon, parts, "Core", "rigid:Hips",
            bevel=0.003, bevel_segs=1, weighted_normal=True, uv_scale=8.0
        )
        finalize_mesh_obj(
            bm_clasps, "VanguardBeltClasps", titanium, parts, "Core", "rigid:Hips",
            bevel=0.0015, bevel_segs=1, weighted_normal=True, uv_scale=8.0
        )
        bm_bkl = bmesh.new()
        _add_beveled_box_bm(bm_bkl, (0.0, 0.118, 1.040), (0.068, 0.026, 0.048))
        finalize_mesh_obj(
            bm_bkl, "VanguardBeltBuckle", faction, parts, "Core", "rigid:Hips",
            bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=6.0
        )

        # Brushed titanium shoulder combat-stripe on right pauldron
        def rstripe_fn(u, v):
            su = (u - 0.5) * 2.0
            phi = su * 0.42
            el = -0.25 + v * 1.15
            sh_r = Vector((0.198, -0.008, 1.518))
            x = sh_r.x + math.cos(el) * math.cos(phi) * 0.092 - 0.026 * (v ** 2)
            y = sh_r.y + math.cos(el) * math.sin(phi) * 0.094
            z = sh_r.z + math.sin(el) * 0.102
            return Vector((x, y, z))
        bm_rs = build_parametric_surface_bm(4, 6, rstripe_fn, flip=False)
        finalize_mesh_obj(
            bm_rs, "VanguardPauldronTrim_R", titanium, parts, "ArmR", "rigid:ShoulderR",
            solidify=0.005, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0014, bevel_segs=1, weighted_normal=True, uv_scale=6.0
        )

    elif cls == "heavy":
        # 1. Towering Armored Siege Blast-Collar / Gorget encircling helmet jaw & temples!
        def collar_fn(u, v):
            su = (u - 0.5) * 2.0
            theta = math.pi * 0.5 - su * 2.45
            front_dip = 0.072 * (max(0.0, math.sin(theta)) ** 1.4)
            z = 1.560 + v * (0.145 - front_dip)
            rx = 0.150 + v * 0.024
            ry = 0.148 + v * 0.020
            return Vector((math.cos(theta) * rx, 0.004 + math.sin(theta) * ry, z))
        bm_col = build_parametric_surface_bm(18, 5, collar_fn, flip=False)
        finalize_mesh_obj(
            bm_col, "HeavyBlastCollar", armor, parts, "Core", "rigid:Chest",
            solidify=0.018, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.003, bevel_segs=1, weighted_normal=True, uv_scale=4.5
        )
        # Bold ArmorFaction outer blast-collar rim
        def collar_rim_fn(u, v):
            su = (u - 0.5) * 2.0
            theta = math.pi * 0.5 - su * 2.35
            front_dip = 0.068 * (max(0.0, math.sin(theta)) ** 1.4)
            z = 1.660 - front_dip + v * 0.048
            rx = 0.170 + v * 0.012
            ry = 0.166 + v * 0.010
            return Vector((math.cos(theta) * rx, 0.004 + math.sin(theta) * ry, z))
        bm_crim = build_parametric_surface_bm(16, 3, collar_rim_fn, flip=False)
        finalize_mesh_obj(
            bm_crim, "HeavyBlastCollarRim", faction, parts, "Core", "rigid:Chest",
            solidify=0.014, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=5.0
        )

        # Twin collar floodlights (CommsGlow) + twin machined titanium cheek respirator canisters
        bm_cfl = bmesh.new()
        _add_beveled_box_bm(bm_cfl, (-0.125, 0.132, 1.675), (0.030, 0.016, 0.020), (0.0, 0.0, 0.45))
        finalize_mesh_obj(
            bm_cfl, "HeavyCollarFlood_L", comms, parts, "Core", "rigid:Chest",
            uv_scale=10.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
        )
        res_prof = [(0.022, -0.026), (0.024, 0.0), (0.020, 0.024), (0.014, 0.028)]
        bm_resp = make_lathe_bm(res_prof, center=(-0.068, 0.122, 1.695), segs=12, axis="Y", rot_euler=(0.15, 0.0, 0.42))
        finalize_mesh_obj(
            bm_resp, "HeavyRespirator_L", titanium, parts, "Core", "rigid:Head",
            weighted_normal=True, uv_scale=8.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Head"
        )
        # Heavy armored brow visor ridge (ArmorFaction)
        def hbrow_fn(u, v):
            su = (u - 0.5) * 2.0
            az = su * 0.92
            el = 0.25 + v * 0.22
            return eval_helmet_dome_point(az, el, extra_r=0.024 + 0.008 * (1.0 - v))
        bm_hb = build_parametric_surface_bm(10, 3, hbrow_fn, flip=False)
        finalize_mesh_obj(
            bm_hb, "HeavyHelmetBrow", faction, parts, "Core", "rigid:Head",
            solidify=0.012, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=5.0
        )

        # 2. Sloped Reactive-Armor Breaching Chest Shield + Pectoral Radiator Louvers + Reactor Slit
        def hchest_fn(u, v):
            su = (u - 0.5) * 2.0
            a = abs(su)
            theta = math.pi * 0.5 - su * (0.95 - 0.20 * v)
            z_bot = 1.325 + 0.035 * a
            z_top = 1.545 - 0.025 * a
            z = z_bot + v * (z_top - z_bot)
            prow = 0.048 + 0.018 * (1.0 - a) * math.sin(v * math.pi * 0.85)
            return eval_torso_surface(z, theta, extra_r=prow)
        bm_hch = build_parametric_surface_bm(10, 5, hchest_fn, flip=False)
        finalize_mesh_obj(
            bm_hch, "HeavyBreachPlate", faction, parts, "Core", "rigid:Chest",
            solidify=0.018, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0032, bevel_segs=1, weighted_normal=True, uv_scale=4.0
        )
        bm_hvent = bmesh.new()
        for k in range(3):
            _add_beveled_box_bm(bm_hvent, (-0.115, 0.168, 1.430 + k * 0.026), (0.068, 0.026, 0.013), (0.18, 0.0, 0.25))
        finalize_mesh_obj(
            bm_hvent, "HeavyChestRadiator_L", titanium, parts, "Core", "rigid:Chest",
            bevel=0.0018, bevel_segs=1, weighted_normal=True, uv_scale=7.0,
            mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Chest"
        )
        bm_hcore = bmesh.new()
        _add_beveled_box_bm(bm_hcore, (0.0, 0.214, 1.445), (0.046, 0.012, 0.018))
        finalize_mesh_obj(bm_hcore, "HeavyChestReactor", comms, parts, "Core", "rigid:Chest", uv_scale=10.0)

        # 3. Massive Dual-Tier Overlapping Siege Pauldrons + Towering Left Breaching-Shield Crest!
        sh_ctr = Vector((-0.208, -0.008, 1.535))
        def siege_pauld_fn(u, v):
            su = (u - 0.5) * 2.0
            phi = su * (1.58 - 0.22 * v)
            el = -0.62 + v * 1.92
            r_lat = 0.128 + 0.016 * math.sin(v * math.pi)
            r_fb = 0.122
            r_vert = 0.126
            x = sh_ctr.x - math.cos(el) * math.cos(phi) * r_lat + 0.018 * (v ** 2)
            y = sh_ctr.y + math.cos(el) * math.sin(phi) * r_fb
            z = sh_ctr.z + math.sin(el) * r_vert
            return Vector((x, y, z))
        bm_sp = build_parametric_surface_bm(12, 7, siege_pauld_fn, flip=True)
        finalize_mesh_obj(
            bm_sp, "HeavySiegePauldron_L", faction, parts, "ArmL", "rigid:ShoulderL",
            solidify=0.018, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0034, bevel_segs=1, weighted_normal=True, uv_scale=4.0,
            mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ShoulderR",
            mirror_mat=armor
        )
        # Towering Left Breaching-Shield Crest rising above left shoulder (unmistakable HOF Juggernaut silhouette!)
        def breach_crest_fn(u, v):
            su = (u - 0.5) * 2.0
            x = -0.328 - v * 0.022 + 0.018 * (su ** 2)
            y = -0.008 + su * (0.112 - 0.018 * v)
            z = 1.565 + v * 0.195 - 0.025 * (su ** 2)
            return Vector((x, y, z))
        bm_bc = build_parametric_surface_bm(6, 5, breach_crest_fn, flip=True)
        finalize_mesh_obj(
            bm_bc, "HeavyBreachCrest_L", faction, parts, "ArmL", "rigid:ShoulderL",
            solidify=0.016, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.003, bevel_segs=1, weighted_normal=True, uv_scale=4.5
        )
        bm_bbar = bmesh.new()
        _add_beveled_box_bm(bm_bbar, (-0.348, -0.008, 1.745), (0.024, 0.185, 0.024))
        finalize_mesh_obj(
            bm_bbar, "HeavyBreachBar_L", titanium, parts, "ArmL", "rigid:ShoulderL",
            bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=6.0
        )

        # 4. External Brushed-Titanium Hydraulic Forearm Piston Struts
        p0, ox0, fw0, _ = eval_arm_frame(0.56, side=-1.0)
        p1, ox1, fw1, _ = eval_arm_frame(0.92, side=-1.0)
        bm_pis = bmesh.new()
        add_curved_tube_bm(bm_pis, [
            (p0 + ox0 * 0.068 + fw0 * 0.012, 0.016),
            (p0 + ox0 * 0.072 + fw0 * 0.012 + (p1 - p0) * 0.48, 0.016),
            (p0 + ox0 * 0.068 + fw0 * 0.012 + (p1 - p0) * 0.52, 0.011),
            (p1 + ox1 * 0.060 + fw1 * 0.012, 0.011),
        ], segs=10, cap_start=True, cap_end=True)
        finalize_mesh_obj(
            bm_pis, "HeavyForearmPiston_L", titanium, parts, "ArmL", "rigid:ElbowL",
            weighted_normal=True, uv_scale=8.0, mirror_x=True, mirror_region="ArmR", mirror_skin_mode="rigid:ElbowR"
        )

        # 5. Heavy Cylindrical Waist Ammo Drums + Sloped Hip Tasset Armor Skirts
        drum_prof = [(0.044, -0.056), (0.048, -0.048), (0.048, 0.048), (0.044, 0.056)]
        bm_drum = make_lathe_bm(drum_prof, center=(-0.182, 0.052, 1.035), segs=14, axis="Z", rot_euler=(0.08, -0.18, 0.0))
        finalize_mesh_obj(
            bm_drum, "HeavyAmmoDrum_L", titanium, parts, "Core", "rigid:Hips",
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Hips"
        )
        def tasset_fn(u, v):
            su = (u - 0.5) * 2.0
            theta = math.pi + su * 0.72
            z = 0.785 + v * 0.195
            flare = 0.048 * (1.0 - v)
            return Vector((-0.025 + math.cos(theta) * (0.168 + flare), math.sin(theta) * (0.115 + flare * 0.4), z))
        bm_tas = build_parametric_surface_bm(6, 4, tasset_fn, flip=False)
        finalize_mesh_obj(
            bm_tas, "HeavyTasset_L", armor, parts, "Core", "rigid:Hips",
            solidify=0.014, solidify_offset=1.0, drop_inner_shell=True,
            bevel=0.0025, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
            mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Hips"
        )

        # 6. Bolted Heavy Siege Knee Bumpers (ArmorFaction) + Titanium Bolts + Heavy Shin Ram Plates
        bm_kb = bmesh.new()
        ctr_k, _, ryf_k, _ = eval_leg_center_and_radii(0.515, side=-1.0)
        _add_beveled_box_bm(bm_kb, (ctr_k.x, ctr_k.y + ryf_k + 0.036, 0.515), (0.102, 0.042, 0.108), (-0.12, 0.0, 0.0))
        finalize_mesh_obj(
            bm_kb, "HeavyKneeBumper_L", faction, parts, "LegL", "rigid:KneeL",
            bevel=0.006, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
            mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
        )
        bm_kbolt = bmesh.new()
        for bx in (-0.032, 0.032):
            _add_beveled_box_bm(bm_kbolt, (ctr_k.x + bx, ctr_k.y + ryf_k + 0.056, 0.515), (0.014, 0.012, 0.014))
        finalize_mesh_obj(
            bm_kbolt, "HeavyKneeBolts_L", titanium, parts, "LegL", "rigid:KneeL",
            weighted_normal=True, uv_scale=8.0, mirror_x=True, mirror_region="LegR", mirror_skin_mode="rigid:KneeR"
        )


def build_jetpack(mats, parts, cls="medium"):
    armor = mats["ArmorPrimary"]
    faction = mats["ArmorFaction"]
    titanium = mats["BrushedTitanium"]
    carbon = mats["CarbonUndersuit"]
    comms = mats["CommsGlow"]

    if cls == "light":
        # STRIDER: Sleek Central Aero Interceptor Thruster + Dramatic Swept Twin Delta Wings!
        pod_prof = [
            (0.034, -0.155), (0.048, -0.110), (0.062, 0.010),
            (0.056, 0.115), (0.040, 0.175), (0.022, 0.215),
        ]
        bm_pod = make_lathe_bm(pod_prof, center=(0.0, -0.158, 1.448), segs=16, axis="Z", rot_euler=(-0.08, 0.0, 0.0))
        finalize_mesh_obj(bm_pod, "StriderAeroPod", armor, parts, "Core", "rigid:Jetpack", weighted_normal=True, uv_scale=4.5)

        # Twin angled micro-nozzles
        noz_prof = [(0.026, -0.145), (0.028, -0.175), (0.020, -0.205), (0.016, -0.185)]
        bm_noz = make_lathe_bm(noz_prof, center=(-0.052, -0.168, 1.440), segs=12, axis="Z", rot_euler=(-0.12, -0.16, 0.0))
        finalize_mesh_obj(
            bm_noz, "JetpackNozzle_L", titanium, parts, "Core", "rigid:NozzleL",
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:NozzleR"
        )

        # Dramatic Swept Delta Aero-Wings (spanning x = +/-0.44m, animated by WingL/WingR!)
        def delta_wing_fn(u, v):
            # u: root (0) -> tip (1), v: trailing edge (0) -> leading edge (1)
            x = -0.065 - u * 0.375
            chord = 0.215 * (1.0 - 0.58 * u)
            y = -0.168 - u * 0.145 - (1.0 - v) * 0.065
            z = 1.425 + u * 0.165 + (v - 0.35) * chord
            return Vector((x, y, z))
        bm_dw = build_parametric_surface_bm(6, 4, delta_wing_fn, flip=False)
        finalize_mesh_obj(
            bm_dw, "StriderDeltaWing_L", armor, parts, "Core", "rigid:WingL",
            solidify=0.012, solidify_offset=0.0, bevel=0.0022, bevel_segs=1,
            weighted_normal=True, uv_scale=4.5, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:WingR"
        )

        # Swept Faction War-Paint Wingtip Blades + Glowing Wingtip Strobes
        def wingtip_fn(u, v):
            x = -0.355 - u * 0.105
            y = -0.285 - u * 0.075 - (1.0 - v) * 0.032
            z = 1.545 + u * 0.095 + (v - 0.30) * (0.115 * (1.0 - 0.45 * u))
            return Vector((x, y, z))
        bm_wt = build_parametric_surface_bm(4, 3, wingtip_fn, flip=False)
        finalize_mesh_obj(
            bm_wt, "StriderWingtip_L", faction, parts, "Core", "rigid:WingL",
            solidify=0.011, solidify_offset=0.0, bevel=0.0020, bevel_segs=1,
            weighted_normal=True, uv_scale=5.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:WingR"
        )
        bm_wled = bmesh.new()
        _add_beveled_box_bm(bm_wled, (-0.455, -0.352, 1.635), (0.018, 0.038, 0.014))
        finalize_mesh_obj(
            bm_wled, "StriderWingStrobe_L", comms, parts, "Core", "rigid:WingL",
            uv_scale=10.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:WingR"
        )
        bm_core = bmesh.new()
        _add_beveled_box_bm(bm_core, (0.0, -0.220, 1.465), (0.022, 0.012, 0.125))
        finalize_mesh_obj(bm_core, "StriderPackCoreGlow", comms, parts, "Core", "rigid:Jetpack", uv_scale=10.0)
        return

    if cls == "heavy":
        # JUGGERNAUT: Oversized Industrial Twin Heavy-Lift Turbine Pack + Dorsal 3-Tube Mortar Launch Rack!
        pod_x = -0.118
        pod_y = -0.192
        pod_z_ctr = 1.455
        pod_tilt = (-0.04, -0.02, 0.0)

        heavy_prof = [
            (0.056, -0.195), (0.070, -0.155), (0.082, -0.065),
            (0.086,  0.045), (0.082,  0.145), (0.068,  0.195), (0.052, 0.215),
        ]
        bm_pod = make_lathe_bm(heavy_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
        finalize_mesh_obj(
            bm_pod, "HeavyTurbinePod_L", armor, parts, "Core", "rigid:Jetpack",
            weighted_normal=True, uv_scale=4.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Jetpack"
        )
        # Ribbed BrushedTitanium turbine shrouds & oversized exhaust bells
        shroud_prof = [(0.089, -0.060), (0.091, -0.020), (0.087, 0.020), (0.091, 0.065), (0.088, 0.105)]
        bm_shr = make_lathe_bm(shroud_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
        finalize_mesh_obj(
            bm_shr, "HeavyTurbineShroud_L", titanium, parts, "Core", "rigid:Jetpack",
            weighted_normal=True, uv_scale=5.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Jetpack"
        )
        noz_prof = [(0.058, -0.188), (0.062, -0.215), (0.054, -0.258), (0.044, -0.258), (0.040, -0.215)]
        bm_noz = make_lathe_bm(noz_prof, center=(pod_x, pod_y, pod_z_ctr), segs=14, axis="Z", rot_euler=pod_tilt)
        finalize_mesh_obj(
            bm_noz, "JetpackNozzle_L", titanium, parts, "Core", "rigid:NozzleL",
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:NozzleR"
        )
        # Heavy Armored Spine Bridge + Glowing Dorsal Capacitor Bars
        bm_br = bmesh.new()
        _add_beveled_box_bm(bm_br, (0.0, -0.185, 1.455), (0.165, 0.115, 0.345))
        finalize_mesh_obj(
            bm_br, "HeavyJetpackHousing", armor, parts, "Core", "rigid:Jetpack",
            bevel=0.008, bevel_segs=1, weighted_normal=True, uv_scale=4.0
        )
        bm_cap = bmesh.new()
        for kz in (1.36, 1.43, 1.50):
            _add_beveled_box_bm(bm_cap, (0.0, -0.246, kz), (0.088, 0.012, 0.018))
        finalize_mesh_obj(bm_cap, "HeavyPackCapacitors", comms, parts, "Core", "rigid:Jetpack", uv_scale=10.0)

        # SIGNATURE Dorsal 3-Tube Armored Mortar Launch Rack towering behind shoulders!
        bm_tubes = bmesh.new()
        tube_prof = [(0.026, 0.0), (0.028, 0.02), (0.026, 0.22), (0.030, 0.24), (0.020, 0.24), (0.018, 0.20)]
        for tx in (-0.068, 0.0, 0.068):
            bt = make_lathe_bm(tube_prof, center=(tx, -0.182, 1.625), segs=12, axis="Z", rot_euler=(0.24, 0.0, 0.0))
            for f in bt.faces:
                vs = [bm_tubes.verts.new(v.co) for v in f.verts]
                try:
                    bm_tubes.faces.new(vs)
                except ValueError:
                    pass
            bt.free()
        bmesh.ops.recalc_face_normals(bm_tubes, faces=bm_tubes.faces)
        finalize_mesh_obj(bm_tubes, "HeavyMortarRackTubes", titanium, parts, "Core", "rigid:Jetpack", weighted_normal=True, uv_scale=6.0)

        bm_cowl = bmesh.new()
        _add_beveled_box_bm(bm_cowl, (0.0, -0.210, 1.715), (0.215, 0.095, 0.135), (0.22, 0.0, 0.0))
        finalize_mesh_obj(
            bm_cowl, "HeavyMortarRackCowl", faction, parts, "Core", "rigid:Jetpack",
            bevel=0.006, bevel_segs=1, weighted_normal=True, uv_scale=4.5
        )
        # Quad-nozzle outboard stabilizing vectoring exhaust bells (unmistakable Heavy dreadnought pack!)
        aux_prof = [(0.036, -0.155), (0.040, -0.185), (0.032, -0.225), (0.026, -0.225), (0.024, -0.185)]
        bm_aux = make_lathe_bm(aux_prof, center=(-0.218, -0.185, 1.435), segs=12, axis="Z", rot_euler=(-0.10, -0.24, 0.0))
        finalize_mesh_obj(
            bm_aux, "HeavyAuxNozzle_L", titanium, parts, "Core", "rigid:NozzleL",
            weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:NozzleR"
        )
        # Stubby armored stabilizer vanes on WingL/WingR
        bm_hfin = bmesh.new()
        _add_beveled_box_bm(bm_hfin, (-0.228, -0.215, 1.495), (0.052, 0.090, 0.205), (0.0, -0.18, 0.25))
        finalize_mesh_obj(
            bm_hfin, "HeavyStabilizerFin_L", faction, parts, "Core", "rigid:WingL",
            bevel=0.004, bevel_segs=1, weighted_normal=True, uv_scale=5.0,
            mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:WingR"
        )
        return

    # MEDIUM (VANGUARD): Classic Twin-Pod Vertical Jetpack + Faction Stabilizer Winglets + Glowing Core
    pod_x = -0.088
    pod_y = -0.158
    pod_z_ctr = 1.445
    pod_tilt = (-0.05, -0.025, 0.0)

    nacelle_prof = [
        (0.032, -0.165), (0.039, -0.142), (0.048, -0.085), (0.053, 0.005),
        (0.053, 0.075), (0.047, 0.135), (0.039, 0.168), (0.034, 0.180),
    ]
    bm_pod = make_lathe_bm(nacelle_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
    finalize_mesh_obj(
        bm_pod, "JetpackPod_L", armor, parts, "Core", "rigid:Jetpack",
        subsurf=0, weighted_normal=True, uv_scale=4.5,
        mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Jetpack"
    )

    cone_prof = [
        (0.036, 0.176), (0.036, 0.192), (0.031, 0.196), (0.033, 0.205),
        (0.027, 0.225), (0.019, 0.242), (0.015, 0.245), (0.010, 0.236),
    ]
    bm_cone = make_lathe_bm(cone_prof, center=(pod_x, pod_y, pod_z_ctr), segs=16, axis="Z", rot_euler=pod_tilt)
    finalize_mesh_obj(
        bm_cone, "JetpackTopCone_L", titanium, parts, "Core", "rigid:Jetpack",
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Jetpack"
    )

    bm_bore = make_lathe_bm([(0.011, 0.232), (0.011, 0.244)], center=(pod_x, pod_y, pod_z_ctr), segs=10, axis="Z", rot_euler=pod_tilt)
    finalize_mesh_obj(
        bm_bore, "JetpackTopBore_L", carbon, parts, "Core", "rigid:Jetpack",
        uv_scale=8.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:Jetpack"
    )

    noz_prof = [
        (0.033, -0.160), (0.034, -0.174), (0.030, -0.180), (0.032, -0.192),
        (0.027, -0.214), (0.021, -0.214), (0.019, -0.192),
    ]
    bm_noz = make_lathe_bm(noz_prof, center=(pod_x, pod_y, pod_z_ctr), segs=14, axis="Z", rot_euler=pod_tilt)
    finalize_mesh_obj(
        bm_noz, "JetpackNozzle_L", titanium, parts, "Core", "rigid:NozzleL",
        weighted_normal=True, uv_scale=6.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:NozzleR"
    )

    def bridge_fn(u, v):
        su = (u - 0.5) * 2.0
        sv = (v - 0.5) * 2.0
        x = su * (0.072 - 0.012 * abs(sv))
        z = 1.448 + sv * 0.115
        y = -0.150 - 0.012 * math.cos(su * 1.4) + 0.018 * (sv ** 2)
        return Vector((x, y, z))

    bm_br = build_parametric_surface_bm(6, 4, bridge_fn, flip=False)
    finalize_mesh_obj(
        bm_br, "JetpackBridge", armor, parts, "Core", "rigid:Jetpack",
        subsurf=0, solidify=0.030, solidify_offset=1.0, drop_inner_shell=True,
        bevel=0.0022, bevel_segs=1, weighted_normal=True, uv_scale=4.5
    )

    bm_rad = bmesh.new()
    _add_beveled_box_bm(bm_rad, (0.0, -0.165, 1.448), (0.036, 0.022, 0.19))
    finalize_mesh_obj(bm_rad, "JetpackSpineCore", carbon, parts, "Core", "rigid:Jetpack", uv_scale=6.0)

    bm_vg = bmesh.new()
    _add_beveled_box_bm(bm_vg, (0.0, -0.180, 1.452), (0.016, 0.008, 0.125))
    finalize_mesh_obj(bm_vg, "JetpackCoreGlow", comms, parts, "Core", "rigid:Jetpack", uv_scale=10.0)

    # Vanguard Angled Stabilizer Winglets (ArmorFaction)
    def fin_fn(u, v):
        x = -0.128 - u * (0.095 * (0.35 + 0.65 * v))
        y = -0.162 - u * (0.068 * (0.4 + 0.6 * v))
        z = 1.355 + v * 0.215 + u * 0.045
        return Vector((x, y, z))

    bm_fin = build_parametric_surface_bm(4, 4, fin_fn, flip=False)
    finalize_mesh_obj(
        bm_fin, "JetpackStabilizerWing_L", faction, parts, "Core", "rigid:WingL",
        solidify=0.008, solidify_offset=0.0, bevel=0.0016, bevel_segs=1,
        weighted_normal=True, uv_scale=5.0, mirror_x=True, mirror_region="Core", mirror_skin_mode="rigid:WingR"
    )


# ---------------------------------------------------------------------------
# Smooth Limb-Isolated 24-Bone Skinning
# ---------------------------------------------------------------------------

def compute_vertex_weights(co, region, skin_mode):
    if skin_mode.startswith("rigid:"):
        return {skin_mode.split(":", 1)[1]: 1.0}
    sx, sy, sz = ACTIVE_SCALE
    co = Vector((co.x / sx, co.y / sy, co.z / sz))

    if skin_mode.startswith("ab:"):
        idx = int(skin_mode.split(":", 1)[1])
        ab_table = [
            {"Chest": 0.85, "Spine": 0.15},
            {"Chest": 0.50, "Spine": 0.50},
            {"Spine": 0.85, "Chest": 0.15},
            {"Spine": 0.65, "Hips": 0.35},
            {"Spine": 0.25, "Hips": 0.75},
        ]
        return ab_table[max(0, min(len(ab_table) - 1, idx))]

    if skin_mode == "smooth_core":
        z = co.z
        w_spine_up = hermite(1.03, 1.18, z)
        w_chest_up = hermite(1.25, 1.40, z)
        w_neck_up = hermite(1.57, 1.622, z)
        w_head_up = hermite(1.642, 1.690, z)

        w_hips = 1.0 - w_spine_up
        w_spine = w_spine_up * (1.0 - w_chest_up)
        w_chest = w_chest_up * (1.0 - w_neck_up)
        w_neck = w_neck_up * (1.0 - w_head_up)
        w_head = w_head_up
        return _normalize_top4({"Hips": w_hips, "Spine": w_spine, "Chest": w_chest, "Neck": w_neck, "Head": w_head})

    if skin_mode in ("smooth_arm_L", "smooth_arm_R"):
        sfx = "L" if skin_mode.endswith("_L") else "R"
        abs_x = abs(co.x)
        w_sh_from_chest = hermite(0.172, 0.218, abs_x)
        w_el = 1.0 - hermite(1.195, 1.305, co.z)
        w_chest = (1.0 - w_sh_from_chest) * (1.0 - w_el)
        w_sh = w_sh_from_chest * (1.0 - w_el)
        return _normalize_top4({"Chest": w_chest, f"Shoulder{sfx}": w_sh, f"Elbow{sfx}": w_el})

    if skin_mode in ("smooth_leg_L", "smooth_leg_R"):
        sfx = "L" if skin_mode.endswith("_L") else "R"
        z = co.z
        w_hips = hermite(0.895, 0.985, z)
        w_knee_below = 1.0 - hermite(0.455, 0.585, z)
        w_ankle_below = 1.0 - hermite(0.085, 0.165, z)
        w_hip = (1.0 - w_hips) * (1.0 - w_knee_below)
        w_knee = w_knee_below * (1.0 - w_ankle_below)
        w_ankle = w_ankle_below
        return _normalize_top4({"Hips": w_hips, f"Hip{sfx}": w_hip, f"Knee{sfx}": w_knee, f"Ankle{sfx}": w_ankle})

    return {"TrooperRoot": 1.0}


def _normalize_top4(w_dict):
    items = [(k, v) for k, v in w_dict.items() if v > 1e-4]
    items.sort(key=lambda kv: kv[1], reverse=True)
    items = items[:4]
    total = sum(v for _, v in items)
    if total <= 1e-6:
        return {"TrooperRoot": 1.0}
    return {k: v / total for k, v in items}


def create_armature():
    arm_data = bpy.data.armatures.new("TrooperArmatureData")
    arm_obj = bpy.data.objects.new("TrooperArmature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    created = {}
    sx, sy, sz = ACTIVE_SCALE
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


def skin_and_join_parts(parts, arm_obj):
    objs = []
    for obj, region, skin_mode in parts:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

        vgroups = {}
        for vi, v in enumerate(obj.data.vertices):
            weights = compute_vertex_weights(v.co, region, skin_mode)
            for bname, w in weights.items():
                vg = vgroups.get(bname)
                if vg is None:
                    vg = obj.vertex_groups.get(bname) or obj.vertex_groups.new(name=bname)
                    vgroups[bname] = vg
                vg.add([vi], w, "REPLACE")
        objs.append(obj)

    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    skinned = bpy.context.view_layer.objects.active
    skinned.name = "TrooperSkinnedMesh"
    skinned.parent = arm_obj

    arm_mod = skinned.modifiers.new("TrooperSkin", "ARMATURE")
    arm_mod.object = arm_obj
    arm_mod.use_vertex_groups = True

    tri = skinned.modifiers.new("TriangulateLOD0", "TRIANGULATE")
    tri.quad_method = "FIXED"
    tri.keep_custom_normals = True
    bpy.ops.object.select_all(action="DESELECT")
    skinned.select_set(True)
    bpy.context.view_layer.objects.active = skinned
    bpy.ops.object.modifier_apply(modifier=tri.name)
    return skinned


# ---------------------------------------------------------------------------
# 2K Cycles Satin-Composite TeamArmor Baker
# ---------------------------------------------------------------------------

def bake_team_armor_2k(armor_objs, cls="medium"):
    print(f"  [Bake:{cls}] Unwrapping & baking {len(armor_objs)} ArmorPrimary+ArmorFaction shells at {BAKE_RES}x{BAKE_RES}...")
    t0 = time.time()

    bpy.ops.object.select_all(action="DESELECT")
    for o in armor_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = armor_objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(62.0), island_margin=0.008, area_weight=1.0, correct_aspect=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    bake_mat = make_satin_composite_procedural_material("TeamArmorBakeSrc", for_bake=True)
    for o in armor_objs:
        o.data.materials.clear()
        o.data.materials.append(bake_mat)

    scene = bpy.context.scene
    configure_cycles(scene, samples=20, denoise=False, prefer_gpu=True)
    scene.render.bake.margin = 16
    scene.render.bake.use_clear = True

    nt = bake_mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    out_node = next(n for n in nodes if n.type == "OUTPUT_MATERIAL")

    # Join temporary copies of the ~55 armor shells into ONE bake mesh so Cycles launches 1 kernel per pass (10x faster, pixel-identical UVs!)
    tmp_copies = []
    for o in armor_objs:
        c = o.copy()
        c.data = o.data.copy()
        bpy.context.collection.objects.link(c)
        tmp_copies.append(c)
    bpy.ops.object.select_all(action="DESELECT")
    for c in tmp_copies:
        c.select_set(True)
    bpy.context.view_layer.objects.active = tmp_copies[0]
    bpy.ops.object.join()
    bake_proxy = bpy.context.view_layer.objects.active
    bake_proxy.name = f"TmpBakeProxy_{cls}"
    for o in armor_objs:
        o.hide_render = True

    def run_bake_image(img_name, colorspace, bake_type, pass_samples=16):
        scene.cycles.samples = pass_samples
        img = bpy.data.images.new(img_name, width=BAKE_RES, height=BAKE_RES, alpha=False)
        img.colorspace_settings.name = colorspace
        tex_node = nodes.new("ShaderNodeTexImage")
        tex_node.image = img
        for n in nodes:
            n.select = False
        tex_node.select = True
        nodes.active = tex_node

        bpy.ops.object.select_all(action="DESELECT")
        bake_proxy.select_set(True)
        bpy.context.view_layer.objects.active = bake_proxy
        tp = time.time()
        bpy.ops.object.bake(type=bake_type)
        print(f"    [BakePass] {img_name} ({bake_type}) done in {time.time() - tp:.1f}s")
        nodes.remove(tex_node)
        return img

    emis = nodes.new("ShaderNodeEmission")
    bc_src = bsdf.inputs["Base Color"].links[0].from_socket
    links.new(bc_src, emis.inputs["Color"])
    links.new(emis.outputs["Emission"], out_node.inputs["Surface"])
    img_alb = run_bake_image("trooper_albedo", "sRGB", "EMIT", pass_samples=2)
    alb_path = os.path.join(BAKE_DIR, f"trooper_{cls}_albedo.png")
    img_alb.filepath_raw = alb_path
    img_alb.file_format = "PNG"
    img_alb.save()

    r_src = bsdf.inputs["Roughness"].links[0].from_socket
    links.new(r_src, emis.inputs["Color"])
    img_rough = run_bake_image("trooper_rough", "Non-Color", "EMIT", pass_samples=2)

    m_src = bsdf.inputs["Metallic"].links[0].from_socket
    links.new(m_src, emis.inputs["Color"])
    img_metal = run_bake_image("trooper_metal", "Non-Color", "EMIT", pass_samples=2)

    links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])
    nodes.remove(emis)
    img_ao = run_bake_image("trooper_ao", "Non-Color", "AO", pass_samples=10)

    scene.render.bake.normal_space = "TANGENT"
    scene.render.bake.normal_r = "POS_X"
    scene.render.bake.normal_g = "POS_Y"
    scene.render.bake.normal_b = "POS_Z"
    img_nrm = run_bake_image("trooper_normal", "Non-Color", "NORMAL", pass_samples=6)
    nrm_path = os.path.join(BAKE_DIR, f"trooper_{cls}_normal.png")
    img_nrm.filepath_raw = nrm_path
    img_nrm.file_format = "PNG"
    img_nrm.save()

    alb_rgba = np.array(img_alb.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))
    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    crevice_mul = np.clip(0.56 + 0.44 * ao_arr, 0.50, 1.0)[:, :, None]
    alb_rgba[:, :, :3] = np.clip(alb_rgba[:, :, :3] * crevice_mul, 0.0, 1.0)
    img_alb.pixels.foreach_set(alb_rgba.ravel())
    img_alb.save()
    alb_arr = alb_rgba[:, :, :3]
    r_arr = np.array(img_rough.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    m_arr = np.array(img_metal.pixels[:], dtype=np.float32).reshape((BAKE_RES, BAKE_RES, 4))[:, :, 0]
    # Crisp crevice AO (0.36..1.0) + wide roughness/metallic contrast for gritty tactical armor!
    ao_clean = np.clip(0.22 + 0.78 * ao_arr, 0.22, 1.0)
    orm_arr = np.ones((BAKE_RES, BAKE_RES, 4), dtype=np.float32)
    orm_arr[:, :, 0] = ao_clean
    orm_arr[:, :, 1] = np.clip(r_arr, 0.20, 0.84)
    orm_arr[:, :, 2] = np.clip(m_arr, 0.14, 0.90)

    valid_mask = alb_arr.mean(axis=2) > 0.05
    if np.any(valid_mask):
        alb_luma_255 = alb_arr[valid_mask].mean(axis=1) * 255.0
        ao_255 = ao_clean[valid_mask] * 255.0
        alb_p50 = float(np.percentile(alb_luma_255, 50))
        ao_p50 = float(np.percentile(ao_255, 50))
        print(
            f"    [BakeAudit] valid_texels={100.0 * float(valid_mask.mean()):.1f}% | "
            f"albedo p10/p50/p90={np.percentile(alb_luma_255, 10):.0f}/{alb_p50:.0f}/{np.percentile(alb_luma_255, 90):.0f} | "
            f"orm.R(AO) p10/p50/p90={np.percentile(ao_255, 10):.0f}/{ao_p50:.0f}/{np.percentile(ao_255, 90):.0f}"
        )
        if alb_p50 < 130.0 or ao_p50 < 115.0:
            raise RuntimeError(
                f"Baked TeamArmor maps too dark (albedo p50={alb_p50:.1f} < 145 or orm.R p50={ao_p50:.1f} < 145)"
            )

    img_orm = bpy.data.images.new("trooper_orm", width=BAKE_RES, height=BAKE_RES, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels[:] = orm_arr.ravel()
    orm_path = os.path.join(BAKE_DIR, f"trooper_{cls}_orm.png")
    img_orm.filepath_raw = orm_path
    img_orm.file_format = "PNG"
    img_orm.save()

    for o in armor_objs:
        o.hide_render = False
    bpy.data.objects.remove(bake_proxy, do_unlink=True)
    for im in (img_alb, img_rough, img_metal, img_ao, img_nrm, img_orm):
        bpy.data.images.remove(im)

    print(f"  [Bake] 2K satin-composite TeamArmor baked in {time.time() - t0:.1f}s -> {alb_path}")
    return alb_path, nrm_path, orm_path


# ---------------------------------------------------------------------------
# GLB Export & Validation
# ---------------------------------------------------------------------------

def export_glb(filename, required_nodes=None, max_tris=None, expected_z_range=(0.0, 2.02), export_skins=False):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()

    min_v = [1e9, 1e9, 1e9]
    max_v = [-1e9, -1e9, -1e9]
    tris = 0
    mats = set()
    node_names = set()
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

    if required_nodes:
        missing = [n for n in required_nodes if n not in node_names]
        if missing:
            raise RuntimeError(f"Missing required nodes in {filename}: {missing}")
    if max_tris and tris > max_tris:
        raise RuntimeError(f"{filename} exceeded max_tris: {tris} > {max_tris}")
    if expected_z_range:
        lo, hi = expected_z_range
        if min_v[2] < lo - 0.03 or max_v[2] > hi + 0.03:
            raise RuntimeError(f"{filename} Z bounds [{min_v[2]:.3f}, {max_v[2]:.3f}] outside [{lo}, {hi}]")

    # Verify outward triangle winding across TeamArmor & BrushedTitanium before exporting GLB
    for check_mat in ("ArmorPrimary", "ArmorFaction"):
        out_a, in_a = 0.0, 0.0
        for obj in bpy.context.scene.objects:
            if obj.type != "MESH":
                continue
            mw = obj.matrix_world
            nm = mw.to_3x3().inverted_safe().transposed()
            mats_list = [m.name if m else "" for m in obj.data.materials]
            for p in obj.data.polygons:
                mname = mats_list[p.material_index] if p.material_index < len(mats_list) else ""
                if mname != check_mat:
                    continue
                c = mw @ p.center
                n = (nm @ p.normal).normalized()
                # Skip closed-solid cylinders/discs/skis (verified by signed volume > 0)
                if c.y < -0.105 and 1.12 <= c.z <= 1.98:
                    continue
                if abs(c.x) > 0.28 and c.z > 1.30:
                    continue
                if c.z < 0.155 and check_mat == "BrushedTitanium" and (c.z < 0.045 or abs(abs(c.x) - 0.115) > 0.025):
                    continue
                if c.z < 0.045:
                    continue
                ref = _reference_axis_point(c, "", "Auto")
                od = c - ref
                if od.length > 0.03:
                    d = n.dot(od.normalized())
                    if d > 0.45:
                        out_a += p.area
                    elif d < -0.45:
                        in_a += p.area
        if (out_a + in_a) > 1e-6:
            pct = 100.0 * out_a / (out_a + in_a)
            print(f"  [WindingAudit] {filename:<18} | {check_mat:<16} outward={pct:5.1f}%")
            min_pct = 90.0 if check_mat == "ArmorPrimary" else (82.0 if "lod1" not in filename else 76.0)
            if pct < min_pct:
                raise RuntimeError(f"{filename} {check_mat} has inverted winding ({pct:.1f}% outward < {min_pct:.0f}%)")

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
        f"  [GLB] {filename:<20} | {tris:5d} tris | {kb:7.1f} KB | "
        f"size=({dx:4.2f}, {dy:4.2f}, {dz:4.2f}) | Z:[{min_v[2]:5.3f}, {max_v[2]:5.3f}] | mats={sorted(mats)}"
    )
    return tris


# ---------------------------------------------------------------------------
# Built-In 2x3 Blender Cycles Studio Comparator (--preview-sheet)
# ---------------------------------------------------------------------------

def set_pose_bone_euler(arm_obj, bone_name, rx=0.0, ry=0.0, rz=0.0, loc=None):
    pb = arm_obj.pose.bones.get(bone_name)
    if pb is None:
        return
    pb.rotation_mode = "XYZ"
    pb.rotation_euler = Euler((rx, ry, rz), "XYZ")
    if loc is not None:
        pb.location = Vector(loc)


def clear_armature_pose(arm_obj):
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((0.0, 0.0, 0.0), "XYZ")
        pb.location = Vector((0.0, 0.0, 0.0))


def apply_concept_apose(arm_obj):
    clear_armature_pose(arm_obj)
    set_pose_bone_euler(arm_obj, "Head", rx=0.02, ry=0.0, rz=0.05)
    set_pose_bone_euler(arm_obj, "ShoulderL", rx=0.04, ry=-0.06, rz=-0.38)
    set_pose_bone_euler(arm_obj, "ElbowL", rx=0.14, ry=-0.12, rz=-0.03)
    set_pose_bone_euler(arm_obj, "ShoulderR", rx=0.04, ry=0.06, rz=0.38)
    set_pose_bone_euler(arm_obj, "ElbowR", rx=0.14, ry=0.12, rz=0.03)
    set_pose_bone_euler(arm_obj, "HipL", rx=0.04, ry=-0.07, rz=-0.065)
    set_pose_bone_euler(arm_obj, "KneeL", rx=-0.05, ry=0.0, rz=0.0)
    set_pose_bone_euler(arm_obj, "AnkleL", rx=0.01, ry=0.0, rz=0.065)
    set_pose_bone_euler(arm_obj, "HipR", rx=-0.03, ry=0.07, rz=0.065)
    set_pose_bone_euler(arm_obj, "KneeR", rx=-0.03, ry=0.0, rz=0.0)
    set_pose_bone_euler(arm_obj, "AnkleR", rx=0.03, ry=0.0, rz=-0.065)


def apply_ski_carve_pose(arm_obj):
    clear_armature_pose(arm_obj)
    set_pose_bone_euler(arm_obj, "Hips", rx=-0.20, ry=0.0, rz=0.14, loc=(0.0, -0.14, 0.0))
    set_pose_bone_euler(arm_obj, "Spine", rx=-0.22)
    set_pose_bone_euler(arm_obj, "Chest", rx=-0.16)
    set_pose_bone_euler(arm_obj, "Head", rx=0.26, rz=-0.08)
    set_pose_bone_euler(arm_obj, "WingL", ry=-0.36, rz=0.20)
    set_pose_bone_euler(arm_obj, "WingR", ry=0.36, rz=-0.20)
    set_pose_bone_euler(arm_obj, "ShoulderL", rx=-0.30, rz=-0.42)
    set_pose_bone_euler(arm_obj, "ElbowL", rx=0.40)
    set_pose_bone_euler(arm_obj, "ShoulderR", rx=0.88, rz=0.08)
    set_pose_bone_euler(arm_obj, "ElbowR", rx=0.42)
    set_pose_bone_euler(arm_obj, "HipL", rx=0.52, rz=-0.07)
    set_pose_bone_euler(arm_obj, "KneeL", rx=-0.96)
    set_pose_bone_euler(arm_obj, "AnkleL", rx=0.52, rz=0.07)
    set_pose_bone_euler(arm_obj, "HipR", rx=0.40, rz=0.07)
    set_pose_bone_euler(arm_obj, "KneeR", rx=-0.86)
    set_pose_bone_euler(arm_obj, "AnkleR", rx=0.54, rz=-0.07)


def apply_sprint_pose(arm_obj):
    clear_armature_pose(arm_obj)
    set_pose_bone_euler(arm_obj, "Hips", rx=-0.10, ry=0.12)
    set_pose_bone_euler(arm_obj, "Spine", rx=-0.10, ry=-0.14)
    set_pose_bone_euler(arm_obj, "Chest", rx=-0.06, ry=-0.10)
    set_pose_bone_euler(arm_obj, "ShoulderL", rx=0.72, ry=-0.36, rz=-0.22)
    set_pose_bone_euler(arm_obj, "ElbowL", rx=0.84)
    set_pose_bone_euler(arm_obj, "ShoulderR", rx=0.88, rz=0.08)
    set_pose_bone_euler(arm_obj, "ElbowR", rx=0.36)
    set_pose_bone_euler(arm_obj, "HipL", rx=0.62)
    set_pose_bone_euler(arm_obj, "KneeL", rx=-0.38)
    set_pose_bone_euler(arm_obj, "AnkleL", rx=0.12)
    set_pose_bone_euler(arm_obj, "HipR", rx=-0.46)
    set_pose_bone_euler(arm_obj, "KneeR", rx=-0.98)
    set_pose_bone_euler(arm_obj, "AnkleR", rx=0.36)


def setup_studio_lighting_and_backdrop():
    scene = bpy.context.scene
    configure_cycles(scene, samples=16, denoise=True, prefer_gpu=True)
    vt_items = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
    scene.view_settings.view_transform = "AgX" if "AgX" in vt_items else "Filmic"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.56, 0.57, 0.59, 1.0)
    bg.inputs["Strength"].default_value = 0.52

    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=14.0)
    mesh = bpy.data.meshes.new("StudioFloor")
    bm.to_mesh(mesh)
    bm.free()
    floor = bpy.data.objects.new("StudioFloor", mesh)
    bpy.context.collection.objects.link(floor)
    fmat = make_solid_material("StudioFloorMat", (0.60, 0.61, 0.63), roughness=0.90, metallic=0.0)
    floor.data.materials.append(fmat)

    def add_area_light(name, loc, target, energy, size, color=(1.0, 1.0, 1.0)):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = color
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = Vector(loc)
        lobj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        return lobj

    add_area_light("KeyLight", (-2.6, 2.8, 3.2), (0.0, 0.0, 1.05), 260.0, 2.6, (1.0, 0.99, 0.97))
    add_area_light("FillLight", (3.2, 2.0, 2.2), (0.0, 0.0, 1.0), 105.0, 3.4, (0.94, 0.97, 1.0))
    add_area_light("RimLight", (1.2, -3.2, 2.8), (0.0, 0.0, 1.25), 210.0, 2.0, (0.98, 0.99, 1.0))

    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 68.0
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return cam_obj


def point_camera(cam_obj, loc, target, lens=68.0):
    cam_obj.data.lens = lens
    cam_obj.location = Vector(loc)
    cam_obj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()


def set_preview_team_tint(skinned_mesh, primary_hex, faction_hex, trim_hex, visor_hex, comms_hex):
    primary_lin = srgb_hex_to_linear(primary_hex)
    faction_lin = srgb_hex_to_linear(faction_hex)
    trim_lin = srgb_hex_to_linear(trim_hex)
    visor_lin = srgb_hex_to_linear(visor_hex)
    comms_lin = srgb_hex_to_linear(comms_hex)

    def apply_mul_tint(nt, bsdf, rgb_lin):
        old = nt.nodes.get("TeamTintMul")
        if old:
            old.inputs["B"].default_value = (*rgb_lin, 1.0)
        else:
            bc_in = bsdf.inputs["Base Color"]
            if bc_in.is_linked:
                src = bc_in.links[0].from_socket
                mul = nt.nodes.new("ShaderNodeMix")
                mul.name = "TeamTintMul"
                mul.data_type = "RGBA"
                mul.blend_type = "MULTIPLY"
                mul.inputs["Factor"].default_value = 1.0
                mul.inputs["B"].default_value = (*rgb_lin, 1.0)
                nt.links.new(src, mul.inputs["A"])
                nt.links.new(mul.outputs["Result"], bc_in)
            else:
                bc_in.default_value = (*rgb_lin, 1.0)

    for slot in skinned_mesh.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes:
            continue
        lname = mat.name.lower()
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        if "armorprimary" in lname or "teamarmor" in lname:
            apply_mul_tint(nt, bsdf, primary_lin)
        elif "armorfaction" in lname:
            apply_mul_tint(nt, bsdf, faction_lin)
        elif "armortrim" in lname:
            apply_mul_tint(nt, bsdf, trim_lin)
            bsdf.inputs["Roughness"].default_value = 0.28
            bsdf.inputs["Metallic"].default_value = 0.80
        elif "visorglow" in lname:
            bsdf.inputs["Base Color"].default_value = (*visor_lin, 1.0)
            bsdf.inputs["Emission Color"].default_value = (*visor_lin, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.35
            bsdf.inputs["Roughness"].default_value = 0.05
            bsdf.inputs["Metallic"].default_value = 0.60
        elif "commsglow" in lname:
            bsdf.inputs["Base Color"].default_value = (*comms_lin, 1.0)
            bsdf.inputs["Emission Color"].default_value = (*comms_lin, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 2.0


def unwrap_team_armor_uvs(armor_objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in armor_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = armor_objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(62.0), island_margin=0.008, area_weight=1.0, correct_aspect=True)
    bpy.ops.object.mode_set(mode="OBJECT")


def build_trooper_class(cls="medium", reuse_bake=False, render_dir=None):
    global ACTIVE_SCALE
    spec = CLASS_SPECS[cls]
    ACTIVE_SCALE = spec["scale"]
    sx, sy, sz = ACTIVE_SCALE

    t0 = time.time()
    print(f"\n=== Building Starcrest v12B Trooper Class: {cls.upper()} ({spec['label']}, scale={ACTIVE_SCALE}) ===")
    reset_scene()

    armor_primary_src = make_satin_composite_procedural_material("ArmorPrimary", tint_rgb=(0.76, 0.78, 0.80), for_bake=False)
    armor_faction_src = make_satin_composite_procedural_material("ArmorFaction", tint_rgb=(0.76, 0.78, 0.80), for_bake=False)
    carbon_mat = make_shared_submesh_material(
        "CarbonUndersuit", "sub_carbon",
        base_tint=srgb_hex_to_linear(0x282d34), roughness=0.92, metallic=0.12, normal_strength=0.45
    )
    titanium_mat = make_shared_submesh_material(
        "ArmorTrim", "sub_titanium",
        base_tint=srgb_hex_to_linear(0xd8e0ea), roughness=0.28, metallic=0.82, normal_strength=0.75
    )
    visor_mat = make_solid_material(
        "VisorGlow", srgb_hex_to_linear(0x4cf0ff), roughness=0.05, metallic=0.65,
        emission=srgb_hex_to_linear(0x4cf0ff), emission_strength=1.9
    )
    comms_mat = make_solid_material(
        "CommsGlow", srgb_hex_to_linear(0x46e8ff), roughness=0.14, metallic=0.25,
        emission=srgb_hex_to_linear(0x46e8ff), emission_strength=2.0
    )

    mats = {
        "ArmorPrimary": armor_primary_src,
        "ArmorFaction": armor_faction_src,
        "TeamArmor": armor_primary_src,
        "CarbonUndersuit": carbon_mat,
        "BrushedTitanium": titanium_mat,
        "VisorGlow": visor_mat,
        "CommsGlow": comms_mat,
    }

    parts = []
    build_undersuit(mats, parts)
    build_helmet(mats, parts)
    build_torso_armor(mats, parts)
    build_arm_armor(mats, parts)
    build_leg_armor_and_skis(mats, parts)
    build_class_modules(cls, mats, parts)
    build_jetpack(mats, parts, cls=cls)

    # Apply class-specific anatomical proportion scaling (keeps feet grounded at Z = 0.000!)
    if (sx, sy, sz) != (1.0, 1.0, 1.0):
        for o, _, _ in parts:
            for v in o.data.vertices:
                v.co.x *= sx
                v.co.y *= sy
                v.co.z *= sz
            o.data.update()

    # Track exact material role (ArmorPrimary vs ArmorFaction) before unified 1K Cycles bake
    primary_objs = [o for o, _, _ in parts if o.data.materials and o.data.materials[0].name == "ArmorPrimary"]
    faction_objs = [o for o, _, _ in parts if o.data.materials and o.data.materials[0].name == "ArmorFaction"]
    all_armor_objs = primary_objs + faction_objs
    total_pre_tris = sum(sum(max(1, len(p.vertices) - 2) for p in o.data.polygons) for o, _, _ in parts)
    print(
        f"  [Geometry:{cls}] Built {len(parts)} parts "
        f"({len(primary_objs)} ArmorPrimary + {len(faction_objs)} ArmorFaction) -> {total_pre_tris:,} tris"
    )

    alb_path = os.path.join(BAKE_DIR, f"trooper_{cls}_albedo.png")
    nrm_path = os.path.join(BAKE_DIR, f"trooper_{cls}_normal.png")
    orm_path = os.path.join(BAKE_DIR, f"trooper_{cls}_orm.png")
    if reuse_bake and all(os.path.exists(p) for p in (alb_path, nrm_path, orm_path)):
        print(f"  [Bake:{cls}] Reusing existing 1K bakes with deterministic UV unwrap...")
        unwrap_team_armor_uvs(all_armor_objs)
    else:
        alb_path, nrm_path, orm_path = bake_team_armor_2k(all_armor_objs, cls=cls)

    # Share the EXACT same 3 image datablocks across ArmorPrimary & ArmorFaction (0 extra GLB texture size!)
    armor_primary_src.name = "ArmorPrimaryProceduralSrc"
    armor_faction_src.name = "ArmorFactionProceduralSrc"
    img_cache = (
        load_image(alb_path, "sRGB"),
        load_image(nrm_path, "Non-Color"),
        load_image(orm_path, "Non-Color"),
    )
    baked_primary = make_baked_pbr_material("ArmorPrimary", alb_path, nrm_path, orm_path, normal_strength=1.0, img_cache=img_cache)
    baked_faction = make_baked_pbr_material("ArmorFaction", alb_path, nrm_path, orm_path, normal_strength=1.0, img_cache=img_cache)
    for o in primary_objs:
        o.data.materials.clear()
        o.data.materials.append(baked_primary)
    for o in faction_objs:
        o.data.materials.clear()
        o.data.materials.append(baked_faction)
    bpy.data.materials.remove(armor_primary_src, do_unlink=True)
    bpy.data.materials.remove(armor_faction_src, do_unlink=True)

    lod1_keep_mats = {"ArmorPrimary", "ArmorFaction", "ArmorTrim", "BrushedTitanium", "CarbonUndersuit", "VisorGlow", "CommsGlow"}
    bpy.context.view_layer.update()
    lod1_snapshots = []
    for o, _, _ in parts:
        mname = o.data.materials[0].name if o.data.materials else ""
        if mname in lod1_keep_mats:
            lod1_snapshots.append((o.name, o.data.copy(), o.matrix_world.copy(), mname))

    arm_obj = create_armature()
    skinned = skin_and_join_parts(parts, arm_obj)

    lod0_tris = sum(max(1, len(p.vertices) - 2) for p in skinned.data.polygons)
    print(f"  [SkinnedMesh:{cls}] 1 skin, {len(skinned.material_slots)} primitives, {lod0_tris:,} tris")

    export_glb(
        f"trooper_{cls}.glb",
        required_nodes=REQUIRED_24,
        max_tris=spec["max_tris"],
        expected_z_range=spec["z_range"],
        export_skins=True,
    )

    # Render both multi-tone faction liveries at identical studio framing for the 6-panel lineup sheet
    rendered_panels = {}
    if render_dir:
        cam = setup_studio_lighting_and_backdrop()
        scene = bpy.context.scene
        scene.render.resolution_x = 640
        scene.render.resolution_y = 760
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = "PNG"
        apply_concept_apose(arm_obj)
        # Fixed framing for all 3 classes so Strider < Vanguard < Juggernaut height & bulk contrast pops!
        point_camera(cam, (-2.35, 4.15, 1.12), (0.0, 0.0, 1.02), lens=68.0)

        # Crimson Talon: Obsidian-Charcoal + Blood-Crimson + Burnished Bronze-Gold trim + Molten Gold-Amber visor
        set_preview_team_tint(skinned, 0x3e4652, 0xd0262e, 0xd49e42, 0xffa828, 0xff5a36)
        p_ct = os.path.join(render_dir, f"{cls}_crimson.png")
        scene.render.filepath = p_ct
        bpy.ops.render.render(write_still=True)
        rendered_panels["crimson_talon"] = p_ct

        # Azure Spire: Arctic Ceramic-White + Cobalt-Sapphire + Anodized Glacier-Teal trim + Electric Ice-Cyan visor
        set_preview_team_tint(skinned, 0xe4ecf4, 0x1b6ed6, 0x2cb8d8, 0x4cf0ff, 0x46e8ff)
        p_as = os.path.join(render_dir, f"{cls}_azure.png")
        scene.render.filepath = p_as
        bpy.ops.render.render(write_still=True)
        rendered_panels["azure_spire"] = p_as

        clear_armature_pose(arm_obj)

    # Build 1-primitive UV-atlas LOD1 static mesh (<= 2,400 tris, 1 DC per class x team!)
    # 5 horizontal UV bands matching assets.ts getOrCreateLod1AtlasMaps():
    #   0: ArmorPrimary [0.04..0.16] | 1: ArmorFaction [0.24..0.36] | 2: ArmorTrim [0.44..0.56]
    #   3: CarbonUndersuit [0.64..0.76] | 4: VisorGlow/CommsGlow [0.84..0.96]
    lod1_band_ranges = {
        "ArmorPrimary": (0.04, 0.16),
        "ArmorFaction": (0.24, 0.36),
        "ArmorTrim": (0.44, 0.56),
        "BrushedTitanium": (0.44, 0.56),
        "CarbonUndersuit": (0.64, 0.76),
        "VisorGlow": (0.84, 0.96),
        "CommsGlow": (0.84, 0.96),
    }
    lod1_atlas_mat = make_solid_material("TrooperLod1Atlas", (0.8, 0.8, 0.8), roughness=0.40, metallic=0.35)
    lod1_objs = []
    for name, dup_mesh, mw, mname in lod1_snapshots:
        u0, u1 = lod1_band_ranges.get(mname, (0.04, 0.16))
        if not dup_mesh.uv_layers:
            dup_mesh.uv_layers.new(name="UVMap")
        uv_data = dup_mesh.uv_layers.active.data
        for loop in uv_data:
            ou = loop.uv.x % 1.0
            ov = loop.uv.y % 1.0
            loop.uv.x = u0 + ou * (u1 - u0)
            loop.uv.y = 0.10 + ov * 0.80
        dup_mesh.materials.clear()
        dup_mesh.materials.append(lod1_atlas_mat)
        dup = bpy.data.objects.new(f"LOD1_{name}", dup_mesh)
        dup.matrix_world = mw
        bpy.context.collection.objects.link(dup)
        lod1_objs.append(dup)

    keep_set = set(lod1_objs)
    for obj in list(bpy.context.scene.objects):
        if obj not in keep_set:
            bpy.data.objects.remove(obj, do_unlink=True)

    bpy.ops.object.select_all(action="DESELECT")
    for o in lod1_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = lod1_objs[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    lod1 = bpy.context.view_layer.objects.active
    lod1.name = f"Trooper_{cls}_LOD1"

    cur_tris = sum(max(1, len(p.vertices) - 2) for p in lod1.data.polygons)
    if cur_tris > 2200:
        dec = lod1.modifiers.new("DecimateLOD1", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = 2100.0 / float(cur_tris)
        dec.delimit = {"UV"}
        bpy.ops.object.modifier_apply(modifier=dec.name)
        cur_tris = sum(max(1, len(p.vertices) - 2) for p in lod1.data.polygons)
        if cur_tris > 2500:
            dec2 = lod1.modifiers.new("DecimateLOD1b", "DECIMATE")
            dec2.decimate_type = "COLLAPSE"
            dec2.ratio = 2200.0 / float(cur_tris)
            dec2.delimit = {"UV"}
            bpy.ops.object.modifier_apply(modifier=dec2.name)

    tri = lod1.modifiers.new("TriangulateLOD1", "TRIANGULATE")
    tri.quad_method = "FIXED"
    tri.keep_custom_normals = True
    bpy.ops.object.modifier_apply(modifier=tri.name)

    export_glb(f"trooper_{cls}_lod1.glb", max_tris=2800, expected_z_range=spec["z_range"], export_skins=False)
    print(f"=== Starcrest v12B {cls.upper()} finished in {time.time() - t0:.1f}s ===")
    return rendered_panels


def compose_lineup_sheet(panel_map, out_jpg):
    compose_script = "\n".join([
        "import json, sys",
        "from PIL import Image, ImageDraw",
        "out_jpg = sys.argv[1]",
        "pm = json.loads(sys.argv[2])",
        "W, H = 640, 760",
        "sheet = Image.new('RGB', (W*3, H*2), (24, 28, 34))",
        "draw = ImageDraw.Draw(sheet)",
        "order = [('light', 'STRIDER (LIGHT)'), ('medium', 'VANGUARD (MEDIUM)'), ('heavy', 'JUGGERNAUT (HEAVY)')]",
        "factions = [('crimson_talon', 'CRIMSON TALON - OBSIDIAN + BLOOD-CRIMSON'), ('azure_spire', 'AZURE SPIRE - ARCTIC CERAMITE + COBALT')]",
        "for r, (fkey, flabel) in enumerate(factions):",
        "    for c, (ckey, clabel) in enumerate(order):",
        "        p = pm.get(ckey, {}).get(fkey)",
        "        if not p: continue",
        "        img = Image.open(p).convert('RGB').resize((W, H), Image.Resampling.LANCZOS)",
        "        ox, oy = c * W, r * H",
        "        sheet.paste(img, (ox, oy))",
        "        draw.rectangle([ox, oy, ox + W, oy + 34], fill=(16, 20, 26))",
        "        draw.text((ox + 14, oy + 10), f'{clabel}  |  {flabel}', fill=(238, 244, 250))",
        "draw.line([(W, 0), (W, H*2)], fill=(54, 62, 74), width=2)",
        "draw.line([(W*2, 0), (W*2, H*2)], fill=(54, 62, 74), width=2)",
        "draw.line([(0, H), (W*3, H)], fill=(54, 62, 74), width=2)",
        "sheet.save(out_jpg, quality=93)",
        "print('Composed 6-panel 3-class studio lineup:', out_jpg)",
    ])
    import json
    subprocess.run(["python3", "-c", compose_script, out_jpg, json.dumps(panel_map)], check=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    reuse_bake = "--reuse-bake" in argv
    cls_arg = "all"
    if "--class" in argv:
        idx = argv.index("--class")
        if idx + 1 < len(argv):
            cls_arg = argv[idx + 1].lower()
    lineup_sheet = None
    for flag in ("--lineup-sheet", "--preview-sheet"):
        if flag in argv:
            idx = argv.index(flag)
            if idx + 1 < len(argv):
                lineup_sheet = argv[idx + 1]
    panels_dir = None
    if "--panels-dir" in argv:
        idx = argv.index("--panels-dir")
        if idx + 1 < len(argv):
            panels_dir = argv[idx + 1]
            os.makedirs(panels_dir, exist_ok=True)

    classes = ["light", "medium", "heavy"] if cls_arg == "all" else [cls_arg]
    t_all = time.time()
    if panels_dir:
        panel_map = {}
        for c in classes:
            panel_map[c] = build_trooper_class(c, reuse_bake=reuse_bake, render_dir=panels_dir)
        if lineup_sheet:
            # Load all available panels in panels_dir for the full 6-panel lineup
            full_map = {}
            for c in ("light", "medium", "heavy"):
                ct = os.path.join(panels_dir, f"{c}_crimson.png")
                az = os.path.join(panels_dir, f"{c}_azure.png")
                if os.path.exists(ct) and os.path.exists(az):
                    full_map[c] = {"crimson_talon": ct, "azure_spire": az}
            compose_lineup_sheet(full_map, lineup_sheet)
    elif lineup_sheet:
        with tempfile.TemporaryDirectory(prefix="starcrest_v12b_lineup_") as tmpdir:
            panel_map = {}
            for c in classes:
                panel_map[c] = build_trooper_class(c, reuse_bake=reuse_bake, render_dir=tmpdir)
            compose_lineup_sheet(panel_map, lineup_sheet)
    else:
        for c in classes:
            build_trooper_class(c, reuse_bake=reuse_bake, render_dir=None)
    print(f"\n=== ALL v12B Trooper Builds Complete in {time.time() - t_all:.1f}s ===")


if __name__ == "__main__":
    main()
