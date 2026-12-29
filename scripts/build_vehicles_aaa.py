"""
Starcrest v16 (STARCREST-101) — AAA Sculpted Aerospace Vehicles
(`vehicle_shrike.glb`, `vehicle_valkyrie.glb`, `vehicle_goliath.glb`)

Blender 5.3.1 Cycles Metal GPU pipeline:
- True lofted chined aerospace hulls, sculpted airfoil wings, recessed turbine intakes,
  visible interior armored cockpits with glowing holographic dashboards behind clearcoat canopies,
  outboard treaded boarding skids & gunwale roll-cages aligned to VEHICLE_CONFIGS.seatOffsets
- Exact named nodes for runtime Three.js animation:
    Shrike:   ThrusterL, ThrusterR, WingtipL, WingtipR
    Valkyrie: NacelleL (child ThrusterL), NacelleR (child ThrusterR), ThrusterC, WingtipL, WingtipR
    Goliath:  ChinTurret, ThrusterL, ThrusterR, ThrusterBL, ThrusterBR, WingtipL, WingtipR
- Team-sensitive materials (`ArmorFaction`, `TeamGlow`, `VehicleCanopy`) + Cycles-baked 1K PBR
  airframe (`VehicleChassis_<kind>`) with Bevel Shader normals + 12spp AO + edge-wear!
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
BAKE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "vehicle_bakes")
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


# ---------------------------------------------------------------------------
# Aerospace PBR Source Materials for Cycles Bevel + AO + Panel-Wear Baking
# ---------------------------------------------------------------------------

def _find_cc0(asset_id, map_name):
    if not asset_id:
        return None
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        fp = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(fp):
            return fp
    return None


def _load_img(path, cspace="sRGB"):
    im = bpy.data.images.load(path, check_existing=True)
    im.colorspace_settings.name = cspace
    return im


def make_aero_source_mat(
    name,
    base_rgb=(0.11, 0.135, 0.165),
    edge_rgb=(0.66, 0.71, 0.78),
    metallic=0.22,
    rough_base=0.48,
    rough_var=0.07,
    bevel_radius=0.022,
    edge_wear=0.52,
    cc0_id="blue_metal_plate",
    cc0_tile=(2.2, 2.2, 2.2),
    panel_scale=1.45,
    soot_tail_y=-1.4,
    soot_strength=0.30,
    bump_strength=0.68,
    micro_bump=0.08,
    is_faction=False,
):
    """
    Starcrest v16.1 R2 Military Aerospace PBR Shader:
      - True 3D Triplanar aircraft panel seams (XY/YZ/XZ blended by abs(Normal)^6 -> zero side-wall stretching)
      - Flush aerospace rivet rows masked cleanly along panel seam borders
      - True geometric curvature edge wear via Distance(Geometry.Normal, Bevel.Normal) (ZERO coarse-mesh Pointiness bleed!)
      - Crisp matte-satin military composite finish with subtle fine brushed-alloy micro-grain (ZERO low-freq cloud bump!)
      - Directional rear exhaust soot streaks toward -Y tail
    """
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nodes.new("ShaderNodeTexCoord")
    geom = nodes.new("ShaderNodeNewGeometry")

    mp = nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = cc0_tile
    links.new(tc.outputs["Object"], mp.inputs["Vector"])

    # Subtle aerodynamic airflow tonal variation (color/roughness ONLY — never in normal bump!)
    streak_mp = nodes.new("ShaderNodeMapping")
    streak_mp.inputs["Scale"].default_value = (2.4, 0.55, 2.2)
    links.new(tc.outputs["Object"], streak_mp.inputs["Vector"])
    noise_streak = nodes.new("ShaderNodeTexNoise")
    noise_streak.inputs["Scale"].default_value = 3.2
    noise_streak.inputs["Detail"].default_value = 6.0
    noise_streak.inputs["Roughness"].default_value = 0.62
    links.new(streak_mp.outputs["Vector"], noise_streak.inputs["Vector"])

    # High-frequency micro-chipping / brushed metal scratch noise
    noise_chip = nodes.new("ShaderNodeTexNoise")
    noise_chip.inputs["Scale"].default_value = 26.0
    noise_chip.inputs["Detail"].default_value = 8.0
    noise_chip.inputs["Roughness"].default_value = 0.68
    links.new(tc.outputs["Object"], noise_chip.inputs["Vector"])

    # --- True 3D Triplanar Blending Weights from abs(Normal)^6 ---
    sep_n = nodes.new("ShaderNodeSeparateXYZ")
    links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

    def _axis_pow(sock):
        ab = nodes.new("ShaderNodeMath")
        ab.operation = "ABSOLUTE"
        links.new(sock, ab.inputs[0])
        pw = nodes.new("ShaderNodeMath")
        pw.operation = "POWER"
        pw.inputs[1].default_value = 6.0
        links.new(ab.outputs["Value"], pw.inputs[0])
        return pw.outputs["Value"]

    px = _axis_pow(sep_n.outputs["X"])
    py = _axis_pow(sep_n.outputs["Y"])
    pz = _axis_pow(sep_n.outputs["Z"])

    sum_xy = nodes.new("ShaderNodeMath"); sum_xy.operation = "ADD"
    links.new(px, sum_xy.inputs[0]); links.new(py, sum_xy.inputs[1])
    sum_xyz = nodes.new("ShaderNodeMath"); sum_xyz.operation = "ADD"
    links.new(sum_xy.outputs["Value"], sum_xyz.inputs[0]); links.new(pz, sum_xyz.inputs[1])
    sum_safe = nodes.new("ShaderNodeMath"); sum_safe.operation = "MAXIMUM"
    sum_safe.inputs[1].default_value = 0.0001
    links.new(sum_xyz.outputs["Value"], sum_safe.inputs[0])

    def _div(num):
        d = nodes.new("ShaderNodeMath"); d.operation = "DIVIDE"
        links.new(num, d.inputs[0]); links.new(sum_safe.outputs["Value"], d.inputs[1])
        return d.outputs["Value"]

    wx, wy, wz = _div(px), _div(py), _div(pz)

    sep_o = nodes.new("ShaderNodeSeparateXYZ")
    links.new(tc.outputs["Object"], sep_o.inputs["Vector"])

    def _plane_vec(sa, sb):
        c = nodes.new("ShaderNodeCombineXYZ")
        links.new(sa, c.inputs["X"])
        links.new(sb, c.inputs["Y"])
        return c.outputs["Vector"]

    v_xy = _plane_vec(sep_o.outputs["X"], sep_o.outputs["Y"])
    v_yz = _plane_vec(sep_o.outputs["Y"], sep_o.outputs["Z"])
    v_xz = _plane_vec(sep_o.outputs["X"], sep_o.outputs["Z"])

    def _make_brick(vec_sock, mortar_size, smooth=0.08):
        b = nodes.new("ShaderNodeTexBrick")
        b.offset = 0.5
        b.offset_frequency = 2
        b.squash = 1.0
        b.inputs["Color1"].default_value = (1.0, 1.0, 1.0, 1.0)
        b.inputs["Color2"].default_value = (0.88, 0.90, 0.93, 1.0)
        b.inputs["Mortar"].default_value = (0.10, 0.12, 0.15, 1.0)
        b.inputs["Scale"].default_value = panel_scale
        b.inputs["Mortar Size"].default_value = mortar_size
        b.inputs["Mortar Smooth"].default_value = smooth
        b.inputs["Brick Width"].default_value = 0.88
        b.inputs["Row Height"].default_value = 0.52
        links.new(vec_sock, b.inputs["Vector"])
        return b

    b_xy = _make_brick(v_xy, 0.015, 0.08)
    b_yz = _make_brick(v_yz, 0.015, 0.08)
    b_xz = _make_brick(v_xz, 0.015, 0.08)

    # Wide mortar pass strictly for rivet-border mask along panel edges
    bw_xy = _make_brick(v_xy, 0.056, 0.0)
    bw_yz = _make_brick(v_yz, 0.056, 0.0)
    bw_xz = _make_brick(v_xz, 0.056, 0.0)

    def _tri_scalar(f_xy, f_yz, f_xz):
        m_z = nodes.new("ShaderNodeMath"); m_z.operation = "MULTIPLY"
        links.new(wz, m_z.inputs[0]); links.new(f_xy, m_z.inputs[1])
        m_x = nodes.new("ShaderNodeMath"); m_x.operation = "MULTIPLY"
        links.new(wx, m_x.inputs[0]); links.new(f_yz, m_x.inputs[1])
        m_y = nodes.new("ShaderNodeMath"); m_y.operation = "MULTIPLY"
        links.new(wy, m_y.inputs[0]); links.new(f_xz, m_y.inputs[1])
        a1 = nodes.new("ShaderNodeMath"); a1.operation = "ADD"
        links.new(m_z.outputs["Value"], a1.inputs[0]); links.new(m_x.outputs["Value"], a1.inputs[1])
        a2 = nodes.new("ShaderNodeMath"); a2.operation = "ADD"; a2.use_clamp = True
        links.new(a1.outputs["Value"], a2.inputs[0]); links.new(m_y.outputs["Value"], a2.inputs[1])
        return a2.outputs["Value"]

    def _tri_color(c_xy, c_yz, c_xz):
        s_z = nodes.new("ShaderNodeVectorMath"); s_z.operation = "SCALE"
        links.new(c_xy, s_z.inputs[0]); links.new(wz, s_z.inputs["Scale"])
        s_x = nodes.new("ShaderNodeVectorMath"); s_x.operation = "SCALE"
        links.new(c_yz, s_x.inputs[0]); links.new(wx, s_x.inputs["Scale"])
        s_y = nodes.new("ShaderNodeVectorMath"); s_y.operation = "SCALE"
        links.new(c_xz, s_y.inputs[0]); links.new(wy, s_y.inputs["Scale"])
        a1 = nodes.new("ShaderNodeVectorMath"); a1.operation = "ADD"
        links.new(s_z.outputs["Vector"], a1.inputs[0]); links.new(s_x.outputs["Vector"], a1.inputs[1])
        a2 = nodes.new("ShaderNodeVectorMath"); a2.operation = "ADD"
        links.new(a1.outputs["Vector"], a2.inputs[0]); links.new(s_y.outputs["Vector"], a2.inputs[1])
        return a2.outputs["Vector"]

    seam_fac = _tri_scalar(b_xy.outputs["Fac"], b_yz.outputs["Fac"], b_xz.outputs["Fac"])
    panel_col = _tri_color(b_xy.outputs["Color"], b_yz.outputs["Color"], b_xz.outputs["Color"])
    wide_fac = _tri_scalar(bw_xy.outputs["Fac"], bw_yz.outputs["Fac"], bw_xz.outputs["Fac"])

    # Border band flanking every aircraft panel seam -> flush machined rivet rows
    border_band = nodes.new("ShaderNodeMath")
    border_band.operation = "SUBTRACT"
    border_band.use_clamp = True
    links.new(wide_fac, border_band.inputs[0])
    links.new(seam_fac, border_band.inputs[1])

    vor_riv = nodes.new("ShaderNodeTexVoronoi")
    vor_riv.feature = "F1"
    vor_riv.inputs["Scale"].default_value = panel_scale * 18.0
    vor_riv.inputs["Randomness"].default_value = 0.0
    links.new(tc.outputs["Object"], vor_riv.inputs["Vector"])

    riv_dot = nodes.new("ShaderNodeMapRange")
    riv_dot.clamp = True
    riv_dot.inputs["From Min"].default_value = 0.0
    riv_dot.inputs["From Max"].default_value = 0.20
    riv_dot.inputs["To Min"].default_value = 1.0
    riv_dot.inputs["To Max"].default_value = 0.0
    links.new(vor_riv.outputs["Distance"], riv_dot.inputs["Value"])

    rivet_mask = nodes.new("ShaderNodeMath")
    rivet_mask.operation = "MULTIPLY"
    rivet_mask.use_clamp = True
    links.new(border_band.outputs["Value"], rivet_mask.inputs[0])
    links.new(riv_dot.outputs["Result"], rivet_mask.inputs[1])

    # Subtle base paint tonal breakup (tight +-7% so flat hulls stay sleek, never blotchy)
    col_var = nodes.new("ShaderNodeMix")
    col_var.data_type = "RGBA"
    col_var.inputs["A"].default_value = (base_rgb[0] * 0.93, base_rgb[1] * 0.93, base_rgb[2] * 0.94, 1.0)
    col_var.inputs["B"].default_value = (min(1.0, base_rgb[0] * 1.07), min(1.0, base_rgb[1] * 1.07), min(1.0, base_rgb[2] * 1.07), 1.0)
    links.new(noise_streak.outputs["Fac"], col_var.inputs["Factor"])
    col_sock = col_var.outputs["Result"]

    # Real CC0 Poly Haven Diffuse + ARM micro-patina (subtle brushed alloy, zero shutter stripes!)
    cc0_diff = _find_cc0(cc0_id, "Diffuse")
    cc0_arm = _find_cc0(cc0_id, "arm")

    if cc0_diff:
        td = nodes.new("ShaderNodeTexImage")
        td.image = _load_img(cc0_diff, "sRGB")
        td.projection = "BOX"
        td.projection_blend = 0.22
        links.new(mp.outputs["Vector"], td.inputs["Vector"])
        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.10 if is_faction else 0.16
        hsv.inputs["Value"].default_value = 1.06
        links.new(td.outputs["Color"], hsv.inputs["Color"])
        ov = nodes.new("ShaderNodeMix")
        ov.data_type = "RGBA"
        ov.blend_type = "SOFT_LIGHT"
        ov.inputs["Factor"].default_value = 0.22 if is_faction else 0.30
        links.new(col_sock, ov.inputs["A"])
        links.new(hsv.outputs["Color"], ov.inputs["B"])
        col_sock = ov.outputs["Result"]

    # Multiply crisp triplanar aircraft panels & dark recessed seams
    m_panel = nodes.new("ShaderNodeMix")
    m_panel.data_type = "RGBA"
    m_panel.blend_type = "MULTIPLY"
    m_panel.inputs["Factor"].default_value = 0.90
    links.new(col_sock, m_panel.inputs["A"])
    links.new(panel_col, m_panel.inputs["B"])
    col_sock = m_panel.outputs["Result"]

    # Darken flush rivet centers subtly along panel edges
    riv_dark_fac = nodes.new("ShaderNodeMath")
    riv_dark_fac.operation = "MULTIPLY"
    riv_dark_fac.inputs[1].default_value = 0.45
    links.new(rivet_mask.outputs["Value"], riv_dark_fac.inputs[0])

    m_riv = nodes.new("ShaderNodeMix")
    m_riv.data_type = "RGBA"
    m_riv.inputs["B"].default_value = (0.04, 0.045, 0.055, 1.0)
    links.new(riv_dark_fac.outputs["Value"], m_riv.inputs["Factor"])
    links.new(col_sock, m_riv.inputs["A"])
    col_sock = m_riv.outputs["Result"]

    # Directional rear thruster exhaust soot darkening (toward -Y tail)
    if soot_strength > 0.0:
        soot_y = nodes.new("ShaderNodeMapRange")
        soot_y.clamp = True
        soot_y.inputs["From Min"].default_value = soot_tail_y - 1.6
        soot_y.inputs["From Max"].default_value = soot_tail_y + 0.7
        soot_y.inputs["To Min"].default_value = soot_strength
        soot_y.inputs["To Max"].default_value = 0.0
        links.new(sep_o.outputs["Y"], soot_y.inputs["Value"])

        soot_mul = nodes.new("ShaderNodeMath")
        soot_mul.operation = "MULTIPLY"
        links.new(soot_y.outputs["Result"], soot_mul.inputs[0])
        links.new(noise_streak.outputs["Fac"], soot_mul.inputs[1])

        m_soot = nodes.new("ShaderNodeMix")
        m_soot.data_type = "RGBA"
        m_soot.inputs["B"].default_value = (0.035, 0.038, 0.045, 1.0)
        links.new(soot_mul.outputs["Value"], m_soot.inputs["Factor"])
        links.new(col_sock, m_soot.inputs["A"])
        col_sock = m_soot.outputs["Result"]

    # Cycles Bevel node (used for BOTH crisp rounded normals AND true geometric edge-wear mask!)
    bevel = nodes.new("ShaderNodeBevel")
    bevel.samples = 8
    bevel.inputs["Radius"].default_value = bevel_radius

    # True curvature edge-wear: Distance(Geometry.Normal, Bevel.Normal) == 0 on ALL flat hull faces!
    edge_dist = nodes.new("ShaderNodeVectorMath")
    edge_dist.operation = "DISTANCE"
    links.new(geom.outputs["Normal"], edge_dist.inputs[0])
    links.new(bevel.outputs["Normal"], edge_dist.inputs[1])

    edge_map = nodes.new("ShaderNodeMapRange")
    edge_map.clamp = True
    edge_map.inputs["From Min"].default_value = 0.055
    edge_map.inputs["From Max"].default_value = 0.30
    edge_map.inputs["To Min"].default_value = 0.0
    edge_map.inputs["To Max"].default_value = 1.0
    links.new(edge_dist.outputs["Value"], edge_map.inputs["Value"])

    chip_map = nodes.new("ShaderNodeMapRange")
    chip_map.clamp = True
    chip_map.inputs["From Min"].default_value = 0.32
    chip_map.inputs["From Max"].default_value = 0.72
    chip_map.inputs["To Min"].default_value = 0.25
    chip_map.inputs["To Max"].default_value = 1.0
    links.new(noise_chip.outputs["Fac"], chip_map.inputs["Value"])

    wear_chip = nodes.new("ShaderNodeMath")
    wear_chip.operation = "MULTIPLY"
    links.new(edge_map.outputs["Result"], wear_chip.inputs[0])
    links.new(chip_map.outputs["Result"], wear_chip.inputs[1])

    wear_mul = nodes.new("ShaderNodeMath")
    wear_mul.operation = "MULTIPLY"
    wear_mul.use_clamp = True
    wear_mul.inputs[1].default_value = edge_wear
    links.new(wear_chip.outputs["Value"], wear_mul.inputs[0])

    col_final = nodes.new("ShaderNodeMix")
    col_final.data_type = "RGBA"
    col_final.inputs["B"].default_value = (*edge_rgb, 1.0)
    links.new(wear_mul.outputs["Value"], col_final.inputs["Factor"])
    links.new(col_sock, col_final.inputs["A"])
    links.new(col_final.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: crisp satin-matte military composite + rougher panel seams + metallic chipped edges
    r_drv = noise_streak.outputs["Fac"]
    cc0_r_sock = None
    if cc0_arm:
        ta = nodes.new("ShaderNodeTexImage")
        ta.image = _load_img(cc0_arm, "Non-Color")
        ta.projection = "BOX"
        ta.projection_blend = 0.22
        links.new(mp.outputs["Vector"], ta.inputs["Vector"])
        sep_arm = nodes.new("ShaderNodeSeparateColor")
        links.new(ta.outputs["Color"], sep_arm.inputs["Color"])
        cc0_r_sock = sep_arm.outputs["Green"]
        rb = nodes.new("ShaderNodeMix")
        rb.data_type = "FLOAT"
        rb.inputs["Factor"].default_value = 0.50
        links.new(noise_streak.outputs["Fac"], rb.inputs["A"])
        links.new(cc0_r_sock, rb.inputs["B"])
        r_drv = rb.outputs["Result"]

    r_map = nodes.new("ShaderNodeMapRange")
    r_map.clamp = True
    r_map.inputs["From Min"].default_value = 0.22
    r_map.inputs["From Max"].default_value = 0.78
    r_map.inputs["To Min"].default_value = max(0.18, rough_base - rough_var)
    r_map.inputs["To Max"].default_value = min(0.92, rough_base + rough_var)
    links.new(r_drv, r_map.inputs["Value"])

    r_seam = nodes.new("ShaderNodeMix")
    r_seam.data_type = "FLOAT"
    r_seam.inputs["B"].default_value = 0.78
    links.new(seam_fac, r_seam.inputs["Factor"])
    links.new(r_map.outputs["Result"], r_seam.inputs["A"])

    r_final = nodes.new("ShaderNodeMix")
    r_final.data_type = "FLOAT"
    r_final.inputs["B"].default_value = 0.22
    links.new(wear_mul.outputs["Value"], r_final.inputs["Factor"])
    links.new(r_seam.outputs["Result"], r_final.inputs["A"])
    links.new(r_final.outputs["Result"], bsdf.inputs["Roughness"])

    # Metallic: clean satin military composite across flat panels + gleaming bare titanium ONLY on chipped edges!
    m_final = nodes.new("ShaderNodeMix")
    m_final.data_type = "FLOAT"
    m_final.inputs["A"].default_value = metallic
    m_final.inputs["B"].default_value = 0.86 if metallic > 0.10 else metallic
    links.new(wear_mul.outputs["Value"], m_final.inputs["Factor"])
    links.new(m_final.outputs["Result"], bsdf.inputs["Metallic"])

    # Normal: Cycles Bevel -> crisp triplanar panel-seam grooves + flush rivet dimples -> subtle fine micro-grain
    # (ZERO low-frequency noise_streak in bump!)
    seam_depth = nodes.new("ShaderNodeMath")
    seam_depth.operation = "MULTIPLY"
    seam_depth.inputs[1].default_value = 0.88
    links.new(seam_fac, seam_depth.inputs[0])

    riv_depth = nodes.new("ShaderNodeMath")
    riv_depth.operation = "MULTIPLY"
    riv_depth.inputs[1].default_value = 0.36
    links.new(rivet_mask.outputs["Value"], riv_depth.inputs[0])

    groove_sum = nodes.new("ShaderNodeMath")
    groove_sum.operation = "ADD"
    groove_sum.use_clamp = True
    links.new(seam_depth.outputs["Value"], groove_sum.inputs[0])
    links.new(riv_depth.outputs["Value"], groove_sum.inputs[1])

    groove_h = nodes.new("ShaderNodeMath")
    groove_h.operation = "SUBTRACT"
    groove_h.inputs[0].default_value = 1.0
    links.new(groove_sum.outputs["Value"], groove_h.inputs[1])

    bump_panel = nodes.new("ShaderNodeBump")
    bump_panel.inputs["Strength"].default_value = bump_strength
    bump_panel.inputs["Distance"].default_value = 0.008
    links.new(bevel.outputs["Normal"], bump_panel.inputs["Normal"])
    links.new(groove_h.outputs["Value"], bump_panel.inputs["Height"])
    nrm_sock = bump_panel.outputs["Normal"]

    if micro_bump > 0.0:
        micro_h = cc0_r_sock if cc0_r_sock is not None else noise_chip.outputs["Fac"]
        bump_micro = nodes.new("ShaderNodeBump")
        bump_micro.inputs["Strength"].default_value = micro_bump
        bump_micro.inputs["Distance"].default_value = 0.0018
        links.new(nrm_sock, bump_micro.inputs["Normal"])
        links.new(micro_h, bump_micro.inputs["Height"])
        nrm_sock = bump_micro.outputs["Normal"]

    links.new(nrm_sock, bsdf.inputs["Normal"])
    return mat


def make_vehicle_palette():
    return {
        # Primary Airframe: matte-satin military stealth slate-graphite composite
        "hull": make_aero_source_mat(
            "SrcAeroHull", (0.115, 0.140, 0.172), (0.64, 0.69, 0.76),
            metallic=0.22, rough_base=0.46, rough_var=0.07, edge_wear=0.56,
            cc0_id="blue_metal_plate", cc0_tile=(2.2, 2.2, 2.2), panel_scale=1.45,
            soot_strength=0.34, bump_strength=0.72, micro_bump=0.07,
        ),
        # Secondary Tactical Gunship-Grey Sub-Plates & Stabilizers
        "titanium": make_aero_source_mat(
            "SrcAeroTi", (0.25, 0.285, 0.335), (0.76, 0.80, 0.86),
            metallic=0.36, rough_base=0.42, rough_var=0.06, edge_wear=0.52,
            cc0_id="metal_plate_02", cc0_tile=(2.4, 2.4, 2.4), panel_scale=1.7,
            soot_strength=0.22, bump_strength=0.62, micro_bump=0.07,
        ),
        # Matte Stealth Charcoal / Woven Carbon-Fiber Canopy Mullions, Spars & Chin Turret
        "dark": make_aero_source_mat(
            "SrcAeroDark", (0.045, 0.052, 0.062), (0.34, 0.38, 0.44),
            metallic=0.18, rough_base=0.56, rough_var=0.06, edge_wear=0.38,
            cc0_id="denim_fabric", cc0_tile=(3.6, 3.6, 3.6), panel_scale=2.2,
            soot_strength=0.24, bump_strength=0.45, micro_bump=0.18,
        ),
        # Scorched Heat-Blued Burnt-Titanium Exhaust Nozzles
        "nozzle": make_aero_source_mat(
            "SrcAeroNozzle", (0.24, 0.19, 0.16), (0.64, 0.56, 0.48),
            metallic=0.90, rough_base=0.26, rough_var=0.07, edge_wear=0.42,
            cc0_id="rusty_metal_02", cc0_tile=(2.0, 2.0, 2.0), panel_scale=2.4,
            soot_strength=0.42, bump_strength=0.48, micro_bump=0.12,
        ),
        # Matte Anti-Slip Boarding Skid Tread
        "tread": make_aero_source_mat(
            "SrcAeroTread", (0.065, 0.074, 0.085), (0.24, 0.26, 0.30),
            metallic=0.12, rough_base=0.80, rough_var=0.06, edge_wear=0.24,
            cc0_id="rubber_tiles", cc0_tile=(2.8, 2.8, 2.8), panel_scale=3.0,
            soot_strength=0.10, bump_strength=0.42, micro_bump=0.26,
        ),
        # Weathered Amber/Yellow Danger Decals & Intake Warning Stripes
        "caution": make_aero_source_mat(
            "SrcAeroCaution", (0.80, 0.48, 0.05), (0.62, 0.65, 0.70),
            metallic=0.12, rough_base=0.50, rough_var=0.07, edge_wear=0.48,
            cc0_id="blue_metal_plate", cc0_tile=(2.4, 2.4, 2.4), panel_scale=2.4,
            soot_strength=0.18, bump_strength=0.45, micro_bump=0.06,
        ),
        # Matte Off-White Squadron Identification Stripes
        "stripe": make_aero_source_mat(
            "SrcAeroStripe", (0.68, 0.71, 0.74), (0.84, 0.86, 0.88),
            metallic=0.10, rough_base=0.52, rough_var=0.06, edge_wear=0.38,
            cc0_id="blue_metal_plate", cc0_tile=(2.4, 2.4, 2.4), panel_scale=2.0,
            soot_strength=0.20, bump_strength=0.48, micro_bump=0.06,
        ),
    }


def make_canopy_material():
    mat = bpy.data.materials.new(name="VehicleCanopy")
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.03, 0.09, 0.16, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.05
    bsdf.inputs["Metallic"].default_value = 0.28
    bsdf.inputs["Alpha"].default_value = 0.68
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.04
    return mat


def make_team_glow_material():
    mat = bpy.data.materials.new(name="TeamGlow")
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.25, 0.92, 1.0, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.14
    bsdf.inputs["Metallic"].default_value = 0.10
    bsdf.inputs["Emission Color"].default_value = (0.25, 0.92, 1.0, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 3.2
    return mat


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


# ---------------------------------------------------------------------------
# Aerospace Loft & Hard-Surface BMesh Builder
# ---------------------------------------------------------------------------

class AeroBuilder:
    def __init__(self, palette):
        self.palette = palette
        self.mat_keys = list(palette.keys())
        self.mat_index = {k: i for i, k in enumerate(self.mat_keys)}
        self.bm = bmesh.new()

    def _xform(self, verts, loc=(0, 0, 0), rot=(0, 0, 0)):
        m = Matrix.Translation(loc) @ Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(self.bm, matrix=m, verts=verts)

    def _assign(self, faces, mat_key):
        idx = self.mat_index[mat_key]
        for f in faces:
            f.material_index = idx
            f.smooth = True

    def loft_chined_hull(self, stations, mat="hull", close_ends=True):
        """
        Lofts a sculpted stealth/aerospace chined fuselage along +Y.
        Each station is (y, half_width, z_top, z_chine, z_bot, chine_ratio_top, chine_ratio_bot).
        Produces an 8-point faceted octagonal aerospace cross-section at every station!
        """
        before_f = set(self.bm.faces)
        vrings = []
        for y, hw, zt, zc, zb, rt, rb in stations:
            pts = [
                (-hw * rb, y, zb),
                ( hw * rb, y, zb),
                ( hw,      y, zc),
                ( hw * rt, y, zt),
                (-hw * rt, y, zt),
                (-hw,      y, zc),
            ]
            vrings.append([self.bm.verts.new(p) for p in pts])
        n = 6
        for i in range(len(vrings) - 1):
            a, b = vrings[i], vrings[i + 1]
            for k in range(n):
                nk = (k + 1) % n
                self.bm.faces.new((a[k], a[nk], b[nk], b[k]))
        if close_ends:
            self.bm.faces.new(list(reversed(vrings[0])))
            self.bm.faces.new(vrings[-1])
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._assign(new_f, mat)

    def airfoil_wing(self, root_pts, tip_pts, mat="hull", mirror_x=True):
        """
        Sculpts a true tapered aerospace airfoil wing from root chord to tip chord.
        root_pts / tip_pts: (x, y_lead, y_trail, z_center, thickness)
        """
        for sgn in ((-1, 1) if mirror_x else (1,)):
            before_f = set(self.bm.faces)
            rings = []
            for x, yl, yt, zc, th in (root_pts, tip_pts):
                ym1 = yl - (yl - yt) * 0.28
                ym2 = yl - (yl - yt) * 0.68
                ht = th * 0.5
                ring_yz = [
                    (yl,  zc),
                    (ym1, zc + ht),
                    (ym2, zc + ht * 0.72),
                    (yt,  zc - ht * 0.08),
                    (ym2, zc - ht * 0.55),
                    (ym1, zc - ht * 0.72),
                ]
                rings.append([self.bm.verts.new((sgn * x, y, z)) for y, z in ring_yz])
            n = len(rings[0])
            a, b = rings[0], rings[1]
            for k in range(n):
                nk = (k + 1) % n
                self.bm.faces.new((a[k], a[nk], b[nk], b[k]))
            self.bm.faces.new(list(reversed(a)))
            self.bm.faces.new(b)
            new_f = [f for f in self.bm.faces if f not in before_f]
            bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
            self._assign(new_f, mat)

    def fin(self, x_base, x_tip, y_lead_b, y_trail_b, y_lead_t, y_trail_t, z_base, z_tip, thick=0.14, mat="hull", mirror_x=True):
        """Swept beveled aerodynamic tail stabilizer fin or winglet."""
        for sgn in ((-1, 1) if mirror_x else (1,)):
            before_f = set(self.bm.faces)
            ht = thick * 0.5
            ht2 = thick * 0.34
            a = [
                self.bm.verts.new((sgn * x_base, y_lead_b, z_base)),
                self.bm.verts.new((sgn * x_base + ht, (y_lead_b + y_trail_b) * 0.55, z_base)),
                self.bm.verts.new((sgn * x_base, y_trail_b, z_base)),
                self.bm.verts.new((sgn * x_base - ht, (y_lead_b + y_trail_b) * 0.55, z_base)),
            ]
            b = [
                self.bm.verts.new((sgn * x_tip, y_lead_t, z_tip)),
                self.bm.verts.new((sgn * x_tip + ht2, (y_lead_t + y_trail_t) * 0.55, z_tip)),
                self.bm.verts.new((sgn * x_tip, y_trail_t, z_tip)),
                self.bm.verts.new((sgn * x_tip - ht2, (y_lead_t + y_trail_t) * 0.55, z_tip)),
            ]
            for k in range(4):
                nk = (k + 1) % 4
                self.bm.faces.new((a[k], a[nk], b[nk], b[k]))
            self.bm.faces.new(list(reversed(a)))
            self.bm.faces.new(b)
            new_f = [f for f in self.bm.faces if f not in before_f]
            bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
            self._assign(new_f, mat)

    def box(self, size, loc=(0, 0, 0), rot=(0, 0, 0), mat="hull", bevel=0.025):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_cube(self.bm, size=1.0)
        verts = res["verts"]
        bmesh.ops.transform(self.bm, matrix=Matrix.Diagonal((size[0], size[1], size[2], 1.0)), verts=verts)
        if bevel > 0:
            edges = list({e for v in verts for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=min(bevel, min(size) * 0.34), segments=1, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        self._xform(new_v, loc, rot)
        self._assign(new_f, mat)

    def cyl(self, r1, r2, length, segs=18, axis="Y", loc=(0, 0, 0), rot=(0, 0, 0), mat="hull", bevel=0.012):
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=length)
        verts = res["verts"]
        if axis == "Y":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(math.pi * 0.5, 4, "X"), verts=verts)
        elif axis == "X":
            bmesh.ops.transform(self.bm, matrix=Matrix.Rotation(math.pi * 0.5, 4, "Y"), verts=verts)
        if bevel > 0:
            cap_e = [e for v in verts for e in v.link_edges if len(e.link_faces) == 2 and abs(e.link_faces[0].normal.dot(e.link_faces[1].normal)) < 0.35]
            if cap_e:
                bmesh.ops.bevel(self.bm, geom=list(set(cap_e)), offset=min(bevel, min(r1, r2) * 0.25), segments=1, affect="EDGES", clamp_overlap=True)
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign(new_f, mat)

    def nozzle_bell(self, r_front, r_back, length, wall=0.05, segs=20, loc=(0, 0, 0), rot=(0, 0, 0), mat="nozzle"):
        """Hollow sculpted jet exhaust bell with internal turbine blades!"""
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        hl = length * 0.5
        o0, o1, i0, i1 = [], [], [], []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            ca, sa = math.cos(a), math.sin(a)
            o0.append(self.bm.verts.new((ca * r_back,  -hl, sa * r_back)))
            o1.append(self.bm.verts.new((ca * r_front,  hl, sa * r_front)))
            i0.append(self.bm.verts.new((ca * max(0.05, r_back - wall),  -hl, sa * max(0.05, r_back - wall))))
            i1.append(self.bm.verts.new((ca * max(0.05, r_front - wall),  hl, sa * max(0.05, r_front - wall))))
        for k in range(segs):
            nk = (k + 1) % segs
            self.bm.faces.new((o0[k], o0[nk], o1[nk], o1[k]))
            self.bm.faces.new((i0[nk], i0[k], i1[k], i1[nk]))
            self.bm.faces.new((o1[k], o1[nk], i1[nk], i1[k]))
            self.bm.faces.new((i0[k], i0[nk], o0[nk], o0[k]))
        new_v = [v for v in self.bm.verts if v not in before_v]
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._xform(new_v, loc, rot)
        self._assign(new_f, mat)
        # Inner turbine spinner cone + radial fan blades
        self.cyl(r_front * 0.22, 0.03, length * 0.55, segs=12, loc=(loc[0], loc[1] + length * 0.1, loc[2]), rot=rot, mat="dark", bevel=0.0)
        for k in range(8):
            ang = k * math.pi / 4.0
            bx = loc[0] + math.cos(ang) * (r_front * 0.48)
            bz = loc[2] + math.sin(ang) * (r_front * 0.48)
            self.box((r_front * 0.65, 0.04, 0.07), (bx, loc[1] + length * 0.12, bz), rot=(0.25, ang, 0), mat="titanium", bevel=0.005)

    def cockpit_interior(self, seat_loc, width=0.82):
        """Visible armored pilot seat + headrest + angled flight console cleanly below canopy ceiling!"""
        sx, sy, sz = seat_loc
        # Bucket seat pan & reclined backrest + low-profile headrest capped strictly <= sz + 0.46
        self.box((width * 0.68, 0.52, 0.10), (sx, sy, sz - 0.16), mat="dark", bevel=0.02)
        self.box((width * 0.62, 0.13, 0.52), (sx, sy - 0.22, sz + 0.10), rot=(0.18, 0, 0), mat="dark", bevel=0.022)
        self.box((width * 0.42, 0.14, 0.16), (sx, sy - 0.27, sz + 0.37), rot=(0.14, 0, 0), mat="titanium", bevel=0.018)
        # Sculpted dashboard glare-shield ahead of pilot
        self.box((width * 0.88, 0.32, 0.20), (sx, sy + 0.62, sz + 0.04), rot=(-0.22, 0, 0), mat="dark", bevel=0.02)

    def strut(self, p0, p1, r=0.024, segs=8, mat="dark"):
        """Exact point-to-point cylindrical/octagonal structural bar from p0 to p1 (zero Euler pitch sign bugs!)."""
        v0 = Vector(p0)
        v1 = Vector(p1)
        d = v1 - v0
        length = d.length
        if length < 1e-4:
            return
        before_v = set(self.bm.verts)
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_cone(
            self.bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r, radius2=r, depth=length
        )
        verts = res["verts"]
        dn = d.normalized()
        z_axis = Vector((0.0, 0.0, 1.0))
        if dn.dot(z_axis) < -0.9999:
            rot_m = Matrix.Rotation(math.pi, 4, "X")
        else:
            rot_m = z_axis.rotation_difference(dn).to_matrix().to_4x4()
        xf = Matrix.Translation((v0 + v1) * 0.5) @ rot_m
        bmesh.ops.transform(self.bm, matrix=xf, verts=verts)
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._assign(new_f, mat)

    def joint_hub(self, pt, r=0.026, mat="dark"):
        """Compact miter lug at canopy frame strut intersections for airtight welded corners."""
        before_f = set(self.bm.faces)
        res = bmesh.ops.create_icosphere(self.bm, subdivisions=1, radius=r)
        bmesh.ops.transform(self.bm, matrix=Matrix.Translation(pt), verts=res["verts"])
        new_f = [f for f in self.bm.faces if f not in before_f]
        bmesh.ops.recalc_face_normals(self.bm, faces=new_f)
        self._assign(new_f, mat)

    def canopy_frame_from_stations(self, stations, mat="dark", bar_r=0.026, pad=0.006, center_spine=True):
        """
        Builds a mathematically exact armored canopy frame directly from the same `stations`
        array passed to `loft_chined_hull(...)` for the canopy glass:
        - Offsets radially outward by `+pad` (6mm) so struts hug the glass with 0.0mm gap
        - Connects longitudinal roof rails, mid-chine rails, lower sills, optional centerline bridge spine,
          and transverse canopy arches at every station with welded corner hubs.
        """
        rings = []
        for y, hw, zt, zc, zb, rt, rb in stations:
            rings.append({
                "bl": Vector((-hw * rb - pad * 0.6, y, zb + pad * 0.3)),
                "ml": Vector((-hw - pad,            y, zc)),
                "tl": Vector((-hw * rt - pad * 0.7, y, zt + pad * 0.7)),
                "tc": Vector((0.0,                  y, zt + pad)),
                "tr": Vector(( hw * rt + pad * 0.7, y, zt + pad * 0.7)),
                "mr": Vector(( hw + pad,            y, zc)),
                "br": Vector(( hw * rb + pad * 0.6, y, zb + pad * 0.3)),
            })
        n = len(rings)
        # Longitudinal rails connecting consecutive stations
        for i in range(n - 1):
            a, b = rings[i], rings[i + 1]
            self.strut(a["bl"], b["bl"], r=bar_r * 1.15, mat=mat)
            self.strut(a["br"], b["br"], r=bar_r * 1.15, mat=mat)
            self.strut(a["ml"], b["ml"], r=bar_r * 0.90, mat=mat)
            self.strut(a["mr"], b["mr"], r=bar_r * 0.90, mat=mat)
            self.strut(a["tl"], b["tl"], r=bar_r, mat=mat)
            self.strut(a["tr"], b["tr"], r=bar_r, mat=mat)
            if center_spine:
                self.strut(a["tc"], b["tc"], r=bar_r * 1.05, mat=mat)
        # Transverse canopy arches & welded corner hubs at each station
        for i, rg in enumerate(rings):
            arch_r = bar_r * (1.08 if i in (0, n - 1) else 0.96)
            seq = ["bl", "ml", "tl", "tc", "tr", "mr", "br"] if center_spine else ["bl", "ml", "tl", "tr", "mr", "br"]
            for k in range(len(seq) - 1):
                self.strut(rg[seq[k]], rg[seq[k + 1]], r=arch_r, mat=mat)
            for key in seq:
                self.joint_hub(rg[key], r=arch_r * 1.04, mat=mat)

    def to_object(self, name, parent=None, pivot=(0, 0, 0)):
        if pivot != (0, 0, 0):
            bmesh.ops.transform(self.bm, matrix=Matrix.Translation((-pivot[0], -pivot[1], -pivot[2])), verts=self.bm.verts)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        sharp_edges = [
            e for e in self.bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(36.0)
        ]
        if sharp_edges:
            bmesh.ops.split_edges(self.bm, edges=sharp_edges)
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


def bake_vehicle_objs(kind_key, objs, mat_name, res=BAKE_RES):
    t0 = time.time()
    print(f"  [Bake:{kind_key}:{mat_name}] Unwrapping & Cycles baking {len(objs)} mesh(es) @ {res}x{res}...")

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
        img = bpy.data.images.new(f"{kind_key}_{mat_name}_{pass_name}", width=res, height=res, alpha=False)
        img.colorspace_settings.name = colorspace
        temp_nodes, saved_links = [], []

        for m in src_mats:
            nt = m.node_tree
            nodes, links = nt.nodes, nt.links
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
    img_ao = run_pass("ao", "Non-Color", "AO", spp=10, hook_mode=None)
    img_nrm = run_pass("normal", "Non-Color", "NORMAL", spp=8, hook_mode=None)

    tag = f"veh_{kind_key}_{mat_name}"
    alb_path = os.path.join(BAKE_DIR, f"{tag}_albedo.png")
    nrm_path = os.path.join(BAKE_DIR, f"{tag}_normal.png")
    orm_path = os.path.join(BAKE_DIR, f"{tag}_orm.png")
    alb_arr = np.array(img_alb.pixels[:], dtype=np.float32).reshape((res, res, 4))
    ao_arr_pre = np.array(img_ao.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    alb_arr[:, :, :3] = np.clip(alb_arr[:, :, :3] * np.clip(0.66 + 0.34 * ao_arr_pre, 0.58, 1.0)[:, :, None], 0.0, 1.0)
    img_alb.pixels.foreach_set(alb_arr.ravel())
    img_alb.filepath_raw = alb_path; img_alb.file_format = "PNG"; img_alb.save()
    img_nrm.filepath_raw = nrm_path; img_nrm.file_format = "PNG"; img_nrm.save()

    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    r_arr = np.array(img_rgh.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    m_arr = np.array(img_mtl.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    orm_arr = np.ones((res, res, 4), dtype=np.float32)
    orm_arr[:, :, 0] = np.clip(0.22 + 0.78 * ao_arr, 0.22, 1.0)
    orm_arr[:, :, 1] = np.clip(r_arr, 0.18, 0.92)
    orm_arr[:, :, 2] = np.clip(m_arr, 0.04, 0.94)

    img_orm = bpy.data.images.new(f"{tag}_orm", width=res, height=res, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels[:] = orm_arr.ravel()
    img_orm.filepath_raw = orm_path; img_orm.file_format = "PNG"; img_orm.save()

    baked = make_baked_pbr_material(mat_name, alb_path, nrm_path, orm_path)
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(baked)
    print(f"  [Bake:{kind_key}:{mat_name}] Done in {time.time() - t0:.1f}s")
    return baked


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


# ---------------------------------------------------------------------------
# 1. SHRIKE SCOUT (`vehicle_shrike.glb`) — Chined Stealth Forward-Swept Fighter
# ---------------------------------------------------------------------------

def build_vehicle_shrike():
    reset_scene()
    root = make_empty("VehicleShrikeRoot", (0, 0, 0))
    pal = make_vehicle_palette()
    fac_pal = {"fac": make_aero_source_mat("SrcShrikeFaction", (0.84, 0.85, 0.87), (0.94, 0.96, 0.98), metallic=0.14, rough_base=0.46, bevel_radius=0.022, edge_wear=0.42, cc0_id="blue_metal_plate", cc0_tile=(2.2, 2.2, 2.2), panel_scale=1.5, soot_strength=0.28, bump_strength=0.68, micro_bump=0.06, is_faction=True)}
    m_canopy = make_canopy_material()
    m_glow = make_team_glow_material()

    ab = AeroBuilder(pal)
    # Chined stealth aerospace fuselage (Blender +Y = nose at +3.85, tail at -2.45)
    ab.loft_chined_hull([
        (-2.35, 0.86,  0.34,  0.04, -0.32, 0.72, 0.76),
        (-1.20, 0.98,  0.42,  0.06, -0.38, 0.78, 0.78),
        ( 0.00, 0.94,  0.40,  0.05, -0.40, 0.74, 0.74),
        ( 1.25, 0.78,  0.34,  0.02, -0.34, 0.68, 0.68),
        ( 2.45, 0.54,  0.22, -0.02, -0.26, 0.60, 0.62),
        ( 3.55, 0.24,  0.06, -0.08, -0.18, 0.52, 0.56),
        ( 3.95, 0.05, -0.06, -0.10, -0.14, 0.40, 0.45),
    ], mat="hull")
    # Ventral keel spine + recessed landing skids
    ab.loft_chined_hull([
        (-1.80, 0.42, -0.30, -0.40, -0.52, 0.85, 0.60),
        ( 0.50, 0.46, -0.32, -0.44, -0.56, 0.85, 0.62),
        ( 2.60, 0.28, -0.20, -0.32, -0.42, 0.80, 0.55),
    ], mat="dark")
    # Sculpted twin outboard jet engine nacelles + recessed air intakes + vectoring exhaust bells
    for s in (-1, 1):
        ab.box((0.56, 2.35, 0.54), (s * 0.74, -1.05, 0.05), mat="hull", bevel=0.05)
        # Forward slanted stealth air intake scoop with dark intake cavity & splitter plate
        ab.box((0.52, 0.55, 0.46), (s * 0.74, 0.28, 0.05), rot=(0, 0, s * 0.06), mat="titanium", bevel=0.03)
        ab.box((0.38, 0.22, 0.32), (s * 0.74, 0.48, 0.05), mat="dark", bevel=0.01)
        # Vectoring jet exhaust bell with internal turbine fan
        ab.nozzle_bell(0.26, 0.21, 0.62, wall=0.045, segs=18, loc=(s * 0.74, -2.42, 0.05), mat="nozzle")
        # Twin under-nose recessed pulse laser cannon pods
        ab.cyl(0.085, 0.11, 1.35, segs=14, loc=(s * 0.44, 2.65, -0.28), mat="dark", bevel=0.01)
        ab.cyl(0.055, 0.065, 0.55, segs=12, loc=(s * 0.44, 3.45, -0.28), mat="titanium", bevel=0.008)
        # Caution intake warning chevrons
        ab.box((0.06, 0.42, 0.10), (s * 1.03, 0.05, 0.08), mat="caution", bevel=0.008)
    # Forward-swept aerodynamic airfoil gull-wings (inner structural titanium root)
    ab.airfoil_wing((0.76, 0.95, -0.85, -0.02, 0.24), (2.48, 1.55, 0.35, 0.14, 0.13), mat="hull", mirror_x=True)
    # Canted aerodynamic winglets + twin V-tail stabilizer roots
    ab.fin(2.44, 2.68, 1.52, 0.38, 1.35, 0.42, 0.10, 0.68, thick=0.10, mat="titanium", mirror_x=True)
    ab.fin(0.78, 1.32, -0.55, -2.18, -1.05, -2.36, 0.28, 1.24, thick=0.12, mat="hull", mirror_x=True)
    # Exact canopy stations shared between clearcoat glass and 3D armored mullion frame
    shrike_canopy_stations = [
        (-0.55, 0.46, 0.56, 0.44, 0.32, 0.74, 0.95),
        ( 0.15, 0.52, 0.82, 0.58, 0.34, 0.68, 0.95),
        ( 1.05, 0.46, 0.76, 0.52, 0.32, 0.64, 0.92),
        ( 1.92, 0.30, 0.40, 0.30, 0.20, 0.60, 0.90),
    ]
    # Visible armored interior pilot seat + glare-shield cleanly below canopy ceiling (headrest top z=0.60 vs canopy 0.79)
    ab.cockpit_interior((0.0, 0.36, 0.14), width=0.72)
    ab.canopy_frame_from_stations(shrike_canopy_stations, mat="dark", bar_r=0.022, pad=0.006, center_spine=False)
    for s in (-1, 1):
        # Intake stator louver blades + wingtip sensor pods + squadron stripes
        for iz in (-0.10, 0.05, 0.20):
            ab.box((0.36, 0.14, 0.03), (s * 0.74, 0.52, iz), rot=(0.25, 0, 0), mat="titanium", bevel=0.004)
        ab.cyl(0.08, 0.05, 0.92, segs=12, loc=(s * 2.58, 1.22, 0.16), mat="dark", bevel=0.01)
        ab.box((0.18, 0.75, 0.05), (s * 1.75, 0.95, 0.15), rot=(0, 0, -s * 0.28), mat="stripe", bevel=0.006)
        ab.box((0.06, 0.36, 0.12), (s * 1.04, -0.35, 0.12), mat="stripe", bevel=0.006)
    hull_obj = ab.to_object("ShrikeAirframe", root)

    # Faction war-paint livery armor panels (`ArmorFaction` — team-tinted crimson/azure!)
    fb = AeroBuilder(fac_pal)
    # Swept wing faction leading-edge stripes & dorsal nose war-paint cowl
    fb.airfoil_wing((0.88, 0.98, 0.28, 0.06, 0.12), (2.42, 1.56, 1.02, 0.20, 0.08), mat="fac", mirror_x=True)
    fb.loft_chined_hull([
        (1.88, 0.48, 0.32, 0.24, 0.16, 0.68, 0.82),
        (2.65, 0.38, 0.24, 0.16, 0.10, 0.64, 0.78),
        (3.45, 0.18, 0.10, 0.04, 0.00, 0.56, 0.70),
    ], mat="fac")
    for s in (-1, 1):
        fb.box((0.52, 1.55, 0.12), (s * 0.74, -1.05, 0.35), mat="fac", bevel=0.02)
    fb.fin(0.84, 1.28, -0.75, -1.75, -1.12, -2.05, 0.42, 1.18, thick=0.15, mat="fac", mirror_x=True)
    fac_obj = fb.to_object("ShrikeFactionLivery", root)

    bake_vehicle_objs("shrike", [hull_obj], "VehicleChassis_shrike")
    bake_vehicle_objs("shrike", [fac_obj], "ArmorFaction")

    # Faceted clearcoat cockpit canopy
    cb = AeroBuilder({"c": m_canopy})
    cb.loft_chined_hull(shrike_canopy_stations, mat="c")
    cb.to_object("ShrikeCanopy", root)

    # Glowing cockpit holo-HUD + thruster core rings + wingtip strobes (`TeamGlow`)
    gb = AeroBuilder({"g": m_glow})
    gb.box((0.46, 0.03, 0.18), (0, 1.02, 0.52), rot=(-0.38, 0, 0), mat="g", bevel=0.004)
    for s in (-1, 1):
        gb.cyl(0.17, 0.17, 0.08, segs=16, loc=(s * 0.74, -2.42, 0.05), mat="g", bevel=0.005)
        gb.box((0.08, 0.24, 0.06), (s * 2.58, 1.44, 0.16), mat="g", bevel=0.005)
    gb.to_object("ShrikeTeamGlow", root)

    make_empty("ThrusterL", (-0.74, -2.72, 0.05), root)
    make_empty("ThrusterR", ( 0.74, -2.72, 0.05), root)
    make_empty("WingtipL", (-2.64, 1.25, 0.58), root)
    make_empty("WingtipR", ( 2.64, 1.25, 0.58), root)
    export_glb("vehicle_shrike.glb")


# ---------------------------------------------------------------------------
# 2. VALKYRIE LPC (`vehicle_valkyrie.glb`) — 3-Seat Tactical VTOL Dropship
# ---------------------------------------------------------------------------

def build_vehicle_valkyrie():
    reset_scene()
    root = make_empty("VehicleValkyrieRoot", (0, 0, 0))
    pal = make_vehicle_palette()
    fac_pal = {"fac": make_aero_source_mat("SrcValkyrieFaction", (0.84, 0.85, 0.87), (0.94, 0.96, 0.98), metallic=0.14, rough_base=0.46, bevel_radius=0.024, edge_wear=0.42, cc0_id="blue_metal_plate", cc0_tile=(2.2, 2.2, 2.2), panel_scale=1.45, soot_strength=0.26, bump_strength=0.68, micro_bump=0.06, is_faction=True)}
    m_canopy = make_canopy_material()
    m_glow = make_team_glow_material()

    ab = AeroBuilder(pal)
    # Sculpted Pelican/Valkyrie angular troop fuselage (pilot at y=+1.6, z=+0.35; skids at x=±1.75, y=-0.55, z=-0.13)
    ab.loft_chined_hull([
        (-2.85, 1.05,  0.66,  0.14, -0.44, 0.72, 0.76),
        (-1.45, 1.24,  0.76,  0.18, -0.48, 0.78, 0.82),
        ( 0.45, 1.24,  0.76,  0.18, -0.48, 0.78, 0.82),
        ( 2.15, 1.06,  0.64,  0.10, -0.44, 0.72, 0.76),
        ( 3.25, 0.84,  0.42,  0.00, -0.38, 0.64, 0.68),
        ( 3.92, 0.46,  0.14, -0.10, -0.32, 0.54, 0.60),
    ], mat="hull")
    # Rear ventral boarding ramp & center auxiliary thruster housing
    ab.nozzle_bell(0.28, 0.24, 0.56, wall=0.05, segs=16, loc=(0, -3.05, 0.05), mat="nozzle")
    # Outboard armored boarding skids (top deck strictly flush at z = -0.13 matching VEHICLE_CONFIGS.lpc.seatOffsets!)
    for s in (-1, 1):
        ab.box((1.06, 3.45, 0.22), (s * 1.75, -0.55, -0.24), mat="tread", bevel=0.025)
        ab.box((1.12, 3.55, 0.08), (s * 1.75, -0.55, -0.36), mat="hull", bevel=0.02)
        # Forward angled splash guard shield protecting seated passengers
        ab.box((0.92, 0.14, 0.52), (s * 1.75, 1.12, 0.08), rot=(-0.38, 0, 0), mat="titanium", bevel=0.02)
        # Tubular tactical safety grab-rails & vertical stanchions at outer edge x=±2.24
        ab.cyl(0.042, 0.042, 3.15, segs=10, loc=(s * 2.24, -0.55, 0.22), mat="titanium", bevel=0.005)
        for py in (-1.95, -0.55, 0.85):
            ab.cyl(0.036, 0.036, 0.36, segs=10, axis="Z", loc=(s * 2.24, py, 0.04), mat="dark", bevel=0.005)
        # Caution step strip along skid outer lip
        ab.box((0.08, 3.10, 0.07), (s * 2.27, -0.55, -0.18), mat="caution", bevel=0.008)
        # Twin chin plasma cannon pods under nose
        ab.cyl(0.12, 0.14, 1.45, segs=14, loc=(s * 0.52, 3.45, -0.34), mat="dark", bevel=0.012)
        ab.cyl(0.08, 0.09, 0.45, segs=12, loc=(s * 0.52, 4.25, -0.34), mat="titanium", bevel=0.008)
    # High-mounted swept VTOL wing pylons
    ab.airfoil_wing((1.05, 0.15, -1.65, 0.56, 0.28), (2.35, -0.35, -1.85, 0.72, 0.22), mat="hull", mirror_x=True)
    # Twin canted tail stabilizer fins
    ab.fin(0.95, 1.52, -1.35, -2.85, -1.95, -3.05, 0.56, 1.64, thick=0.14, mat="hull", mirror_x=True)
    # Exact panoramic multi-pane canopy stations shared between glass and 3D frame mullions
    valkyrie_canopy_stations = [
        (0.85, 0.84, 0.92, 0.74, 0.54, 0.74, 0.94),
        (1.75, 0.84, 0.98, 0.74, 0.52, 0.70, 0.94),
        (2.55, 0.72, 0.76, 0.56, 0.42, 0.64, 0.92),
        (3.15, 0.54, 0.46, 0.34, 0.24, 0.58, 0.90),
    ]
    # Visible interior armored pilot seat & dashboard (headrest top z=0.76 vs canopy 0.95 -> 19cm headroom)
    ab.cockpit_interior((0.0, 1.60, 0.30), width=1.14)
    ab.canopy_frame_from_stations(valkyrie_canopy_stations, mat="dark", bar_r=0.028, pad=0.006, center_spine=True)
    for s in (-1, 1):
        # Hydraulic VTOL wing-root tilt pistons & squadron dorsal stripe
        ab.cyl(0.08, 0.08, 0.95, segs=10, axis="X", loc=(s * 1.62, -1.10, 0.62), mat="titanium", bevel=0.01)
        ab.box((0.24, 1.45, 0.06), (s * 1.12, -0.45, 0.76), mat="stripe", bevel=0.008)
        ab.box((0.08, 0.42, 0.16), (s * 1.26, 0.75, 0.28), mat="caution", bevel=0.008)
    # Armored chin FLIR optical sensor ball
    ab.cyl(0.24, 0.20, 0.24, segs=14, axis="Z", loc=(0, 3.68, -0.34), mat="dark", bevel=0.02)
    hull_obj = ab.to_object("ValkyrieAirframe", root)

    # Articulated VTOL Tilt-Jet Nacelles (`NacelleL`, `NacelleR` — tilt with pitch/thrust in world.ts!)
    nacelle_objs = []
    nacelle_fac_objs = []
    for s, tag in ((-1, "L"), (1, "R")):
        piv = (s * 2.18, -1.10, 0.72)
        nb = AeroBuilder(pal)
        nb.loft_chined_hull([
            (-2.45, 0.42, 1.06, 0.72, 0.36, 0.74, 0.74),
            (-1.25, 0.48, 1.12, 0.74, 0.34, 0.78, 0.78),
            ( 0.15, 0.44, 1.04, 0.72, 0.38, 0.74, 0.74),
            ( 0.42, 0.36, 0.96, 0.72, 0.44, 0.68, 0.68),
        ], mat="hull")
        # Translate nacelle mesh to x = s * 2.18
        bmesh.ops.transform(nb.bm, matrix=Matrix.Translation((s * 2.18, 0, 0)), verts=nb.bm.verts)
        # Forward intake turbine fan shroud + rear vectoring thruster bell
        nb.nozzle_bell(0.36, 0.31, 0.68, wall=0.055, segs=18, loc=(s * 2.18, -2.58, 0.72), mat="nozzle")
        nb.box((0.52, 0.24, 0.42), (s * 2.18, 0.32, 0.72), mat="dark", bevel=0.015)
        n_obj = nb.to_object(f"Nacelle{tag}", root, pivot=piv)
        nacelle_objs.append(n_obj)

        # Faction top cowl attached as child of Nacelle so it tilts seamlessly!
        nfb = AeroBuilder(fac_pal)
        nfb.box((0.76, 1.85, 0.16), (s * 2.18, -1.10, 1.14), mat="fac", bevel=0.03)
        nf_obj = nfb.to_object(f"NacelleCowl{tag}", n_obj, pivot=piv)
        nf_obj.location = (0, 0, 0)
        nacelle_fac_objs.append(nf_obj)

        # Thruster anchor empty parented to Nacelle
        make_empty(f"Thruster{tag}", (0.0, -1.78, 0.0), n_obj)

    # Faction war-paint livery carapace (`ArmorFaction`)
    fb = AeroBuilder(fac_pal)
    fb.loft_chined_hull([
        (-2.25, 0.88, 0.92, 0.80, 0.72, 0.74, 0.90),
        ( 0.35, 0.94, 0.94, 0.82, 0.74, 0.78, 0.90),
        ( 0.90, 0.84, 0.88, 0.78, 0.70, 0.72, 0.88),
    ], mat="fac")
    fb.loft_chined_hull([
        (3.10, 0.64, 0.42, 0.34, 0.24, 0.62, 0.82),
        (3.75, 0.42, 0.24, 0.16, 0.10, 0.56, 0.76),
    ], mat="fac")
    fb.fin(1.02, 1.48, -1.55, -2.55, -2.02, -2.85, 0.72, 1.58, thick=0.17, mat="fac", mirror_x=True)
    fac_obj = fb.to_object("ValkyrieFactionLivery", root)

    bake_vehicle_objs("valkyrie", [hull_obj] + nacelle_objs, "VehicleChassis_valkyrie")
    bake_vehicle_objs("valkyrie", [fac_obj] + nacelle_fac_objs, "ArmorFaction")

    # Panoramic multi-pane clearcoat cockpit canopy
    cb = AeroBuilder({"c": m_canopy})
    cb.loft_chined_hull(valkyrie_canopy_stations, mat="c")
    cb.to_object("ValkyrieCanopy", root)

    # Glowing cockpit consoles + nav lights + thruster core rings
    gb = AeroBuilder({"g": m_glow})
    gb.box((0.92, 0.04, 0.22), (0, 2.24, 0.54), rot=(-0.38, 0, 0), mat="g", bevel=0.005)
    gb.cyl(0.20, 0.20, 0.08, segs=16, loc=(0, -3.05, 0.05), mat="g", bevel=0.005)
    for s in (-1, 1):
        gb.box((0.12, 0.32, 0.08), (s * 2.68, -1.10, 0.74), mat="g", bevel=0.006)
    gb.to_object("ValkyrieTeamGlow", root)

    make_empty("ThrusterC", (0.0, -3.38, 0.05), root)
    make_empty("WingtipL", (-2.68, -1.40, 0.78), root)
    make_empty("WingtipR", ( 2.68, -1.40, 0.78), root)
    export_glb("vehicle_valkyrie.glb")


# ---------------------------------------------------------------------------
# 3. GOLIATH HPC (`vehicle_goliath.glb`) — 5-Seat Heavy Twin-Boom Gunship
# ---------------------------------------------------------------------------

def build_vehicle_goliath():
    reset_scene()
    root = make_empty("VehicleGoliathRoot", (0, 0, 0))
    pal = make_vehicle_palette()
    fac_pal = {"fac": make_aero_source_mat("SrcGoliathFaction", (0.84, 0.85, 0.87), (0.94, 0.96, 0.98), metallic=0.14, rough_base=0.46, bevel_radius=0.026, edge_wear=0.42, cc0_id="blue_metal_plate", cc0_tile=(2.2, 2.2, 2.2), panel_scale=1.35, soot_strength=0.28, bump_strength=0.68, micro_bump=0.06, is_faction=True)}
    m_canopy = make_canopy_material()
    m_glow = make_team_glow_material()

    ab = AeroBuilder(pal)
    # Monumental armored gunship fuselage (pilot at y=+2.4, z=+0.55; 4 gunwale seats at x=±2.25, z=+0.07, y=+0.45/-1.55)
    ab.loft_chined_hull([
        (-3.45, 1.46,  0.96,  0.22, -0.58, 0.74, 0.78),
        (-1.80, 1.62,  1.06,  0.26, -0.62, 0.78, 0.82),
        ( 0.85, 1.62,  1.06,  0.26, -0.62, 0.78, 0.82),
        ( 2.85, 1.44,  0.94,  0.18, -0.56, 0.74, 0.78),
        ( 4.05, 1.12,  0.64,  0.04, -0.48, 0.66, 0.72),
        ( 4.78, 0.64,  0.26, -0.10, -0.40, 0.56, 0.62),
    ], mat="hull")
    # Dorsal sensor & comms spine running along carapace
    ab.box((0.52, 3.60, 0.34), (0, -0.65, 1.24), mat="dark", bevel=0.03)
    # Deep 2-seat armored side troop gunwale bays (deck top strictly flush at z = +0.07!)
    for s in (-1, 1):
        ab.box((1.28, 4.95, 0.28), (s * 2.25, -0.50, -0.07), mat="tread", bevel=0.03)
        ab.box((1.34, 5.05, 0.12), (s * 2.25, -0.50, -0.24), mat="hull", bevel=0.025)
        # Protective waist gunwale parapet + angled overhead roll-cage struts
        ab.box((0.14, 4.75, 0.42), (s * 2.84, -0.50, 0.28), mat="hull", bevel=0.02)
        ab.box((0.10, 4.55, 0.08), (s * 2.89, -0.50, 0.04), mat="caution", bevel=0.01)
        for ry in (-2.55, -0.55, 1.45):
            ab.cyl(0.055, 0.055, 1.25, segs=10, axis="Z", loc=(s * 2.65, ry, 0.92), rot=(0, -s * 0.26, 0), mat="titanium", bevel=0.006)
        # Heavy outboard twin engine booms (y = -3.75..+1.15)
        ab.box((0.96, 4.85, 1.02), (s * 2.88, -1.35, 0.84), mat="hull", bevel=0.07)
        ab.box((0.72, 0.35, 0.64), (s * 2.88, 1.05, 0.84), mat="dark", bevel=0.02)
        # Main twin boom exhaust bells + inner auxiliary hull thrusters
        ab.nozzle_bell(0.42, 0.36, 0.76, wall=0.06, segs=20, loc=(s * 2.88, -3.96, 0.84), mat="nozzle")
        ab.nozzle_bell(0.28, 0.24, 0.56, wall=0.05, segs=16, loc=(s * 1.12, -3.65, -0.25), mat="nozzle")
    # Swept high-tail bridge stabilizer wing joining twin booms + canted vertical fins
    ab.airfoil_wing((0.0, -2.55, -3.85, 1.32, 0.32), (3.05, -2.75, -3.95, 1.38, 0.28), mat="hull", mirror_x=True)
    ab.fin(2.86, 3.24, -1.95, -3.75, -2.45, -3.98, 1.32, 2.48, thick=0.18, mat="hull", mirror_x=True)
    # Exact armored bridge canopy stations shared between glass and 3D frame mullions
    goliath_canopy_stations = [
        (1.65, 1.10, 1.22, 0.98, 0.76, 0.76, 0.94),
        (2.65, 1.10, 1.28, 1.00, 0.74, 0.72, 0.94),
        (3.45, 0.94, 1.02, 0.78, 0.60, 0.66, 0.92),
        (4.05, 0.72, 0.68, 0.50, 0.36, 0.60, 0.90),
    ]
    # Visible armored bridge pilot seat & console (headrest top z=0.96 vs canopy 1.25 -> 29cm headroom)
    ab.cockpit_interior((0.0, 2.40, 0.50), width=1.40)
    ab.canopy_frame_from_stations(goliath_canopy_stations, mat="dark", bar_r=0.034, pad=0.006, center_spine=True)
    for s in (-1, 1):
        # Dorsal armored radiator louver vents & boom intake stator blades + squadron chevrons
        for ly in (-2.0, -1.5, -1.0, -0.5, 0.0):
            ab.box((0.46, 0.24, 0.10), (s * 1.38, ly, 1.06), rot=(0.24, 0, 0), mat="dark", bevel=0.01)
        for iz in (0.58, 0.84, 1.10):
            ab.box((0.66, 0.18, 0.05), (s * 2.88, 1.12, iz), rot=(0.22, 0, 0), mat="titanium", bevel=0.008)
        ab.box((0.28, 1.85, 0.08), (s * 2.88, -0.15, 1.36), mat="stripe", bevel=0.01)
        ab.box((0.10, 0.56, 0.20), (s * 3.38, 0.55, 0.86), mat="caution", bevel=0.01)
        # Rear armored heat-shield collars flanking main boom nozzles
        ab.box((1.08, 0.55, 0.12), (s * 2.88, -3.72, 1.34), mat="titanium", bevel=0.015)
    hull_obj = ab.to_object("GoliathAirframe", root)

    # Named underslung Heavy Chin Mortar Turret (`ChinTurret`)
    turret_piv = (0.0, 3.45, -0.62)
    tb = AeroBuilder(pal)
    tb.box((0.98, 1.18, 0.56), (0, 3.45, -0.62), mat="dark", bevel=0.04)
    tb.cyl(0.46, 0.42, 0.24, segs=16, axis="Z", loc=(0, 3.45, -0.34), mat="titanium", bevel=0.02)
    tb.nozzle_bell(0.32, 0.28, 1.85, wall=0.06, segs=18, loc=(0, 4.65, -0.68), mat="nozzle")
    for yc in (4.15, 4.75, 5.25):
        tb.cyl(0.36, 0.36, 0.12, segs=18, loc=(0, yc, -0.68), mat="titanium", bevel=0.015)
    chin_turret = tb.to_object("ChinTurret", root, pivot=turret_piv)

    # Faction war-paint heavy reactive armor carapace (`ArmorFaction`)
    fb = AeroBuilder(fac_pal)
    fb.loft_chined_hull([
        (-2.65, 1.24, 1.24, 1.10, 0.98, 0.76, 0.92),
        ( 1.10, 1.28, 1.26, 1.12, 1.00, 0.78, 0.92),
        ( 1.70, 1.16, 1.18, 1.04, 0.94, 0.72, 0.90),
    ], mat="fac")
    fb.loft_chined_hull([
        (4.00, 0.82, 0.60, 0.46, 0.36, 0.64, 0.84),
        (4.62, 0.56, 0.36, 0.24, 0.16, 0.56, 0.78),
    ], mat="fac")
    for s in (-1, 1):
        fb.box((0.88, 3.45, 0.20), (s * 2.88, -1.25, 1.40), mat="fac", bevel=0.035)
    fb.box((5.2, 0.65, 0.14), (0, -3.28, 1.54), mat="fac", bevel=0.025)
    fb.fin(2.90, 3.20, -2.15, -3.45, -2.55, -3.75, 1.48, 2.40, thick=0.22, mat="fac", mirror_x=True)
    fac_obj = fb.to_object("GoliathFactionLivery", root)

    bake_vehicle_objs("goliath", [hull_obj, chin_turret], "VehicleChassis_goliath")
    bake_vehicle_objs("goliath", [fac_obj], "ArmorFaction")

    # Faceted armored bridge clearcoat canopy
    cb = AeroBuilder({"c": m_canopy})
    cb.loft_chined_hull(goliath_canopy_stations, mat="c")
    cb.to_object("GoliathCanopy", root)

    # Glowing bridge holo-consoles + quad thruster core rings + nav beacons
    gb = AeroBuilder({"g": m_glow})
    gb.box((1.24, 0.05, 0.26), (0, 3.10, 0.82), rot=(-0.38, 0, 0), mat="g", bevel=0.006)
    for s in (-1, 1):
        gb.cyl(0.28, 0.28, 0.10, segs=18, loc=(s * 2.88, -3.96, 0.84), mat="g", bevel=0.006)
        gb.cyl(0.18, 0.18, 0.08, segs=14, loc=(s * 1.12, -3.65, -0.25), mat="g", bevel=0.006)
        gb.box((0.14, 0.42, 0.10), (s * 3.42, -1.35, 0.86), mat="g", bevel=0.008)
    gb.to_object("GoliathTeamGlow", root)

    make_empty("ThrusterL",  (-2.88, -4.34,  0.84), root)
    make_empty("ThrusterR",  ( 2.88, -4.34,  0.84), root)
    make_empty("ThrusterBL", (-1.12, -3.96, -0.25), root)
    make_empty("ThrusterBR", ( 1.12, -3.96, -0.25), root)
    make_empty("WingtipL",   (-3.36, -3.20,  2.42), root)
    make_empty("WingtipR",   ( 3.36, -3.20,  2.42), root)
    export_glb("vehicle_goliath.glb")


# ---------------------------------------------------------------------------
# High-Res 3x2 Studio Contact Sheet Renderer (`starcrest-v16-vehicles-studio.jpg`)
# ---------------------------------------------------------------------------

def render_vehicles_studio_sheet(out_jpg_path):
    print(f"\n=== Rendering AAA Vehicles Studio Contact Sheet -> {out_jpg_path} ===")
    items = [
        ("vehicle_shrike.glb",   "crimson", "01. SHRIKE SCOUT — CRIMSON TALON"),
        ("vehicle_valkyrie.glb", "crimson", "02. VALKYRIE LPC — CRIMSON TALON"),
        ("vehicle_goliath.glb",  "crimson", "03. GOLIATH HPC — CRIMSON TALON"),
        ("vehicle_shrike.glb",   "azure",   "04. SHRIKE SCOUT — AZURE SPIRE"),
        ("vehicle_valkyrie.glb", "azure",   "05. VALKYRIE LPC — AZURE SPIRE"),
        ("vehicle_goliath.glb",  "azure",   "06. GOLIATH HPC — AZURE SPIRE"),
    ]
    tile_w, tile_h = 840, 520
    tmp_dir = os.path.join(BAKE_DIR, "studio_tiles")
    os.makedirs(tmp_dir, exist_ok=True)
    tiles = []

    for idx, (fname, team, label) in enumerate(items):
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
        scene.view_settings.exposure = 0.40

        world = bpy.data.worlds.new("VehStudioWorld")
        scene.world = world
        world.use_nodes = True
        bg = world.node_tree.nodes["Background"]
        bg.inputs["Color"].default_value = (0.032, 0.044, 0.064, 1.0)
        bg.inputs["Strength"].default_value = 0.95

        bpy.ops.import_scene.gltf(filepath=glb_path)

        # Apply faction tint for visual verification
        fac_col = (0.82, 0.14, 0.18, 1.0) if team == "crimson" else (0.10, 0.42, 0.86, 1.0)
        glow_col = (1.0, 0.36, 0.18, 1.0) if team == "crimson" else (0.20, 0.92, 1.0, 1.0)
        for m in bpy.data.materials:
            if not m.use_nodes:
                continue
            bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if not bsdf:
                continue
            if m.name.startswith("ArmorFaction"):
                mul = m.node_tree.nodes.new("ShaderNodeMix")
                mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
                mul.inputs["Factor"].default_value = 1.0
                mul.inputs["B"].default_value = fac_col
                if bsdf.inputs["Base Color"].is_linked:
                    m.node_tree.links.new(bsdf.inputs["Base Color"].links[0].from_socket, mul.inputs["A"])
                m.node_tree.links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
            elif m.name.startswith("TeamGlow"):
                bsdf.inputs["Base Color"].default_value = glow_col
                bsdf.inputs["Emission Color"].default_value = glow_col
                bsdf.inputs["Emission Strength"].default_value = 3.5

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
        extent = max((max_v - min_v).length, 4.0)

        # Subtle glossy hangar floor below vehicle
        bpy.ops.mesh.primitive_plane_add(size=40.0, location=(0, 0, min_v.z - 0.18))
        floor = bpy.context.active_object
        fmat = bpy.data.materials.new("HangarFloor")
        fmat.use_nodes = True
        fbsdf = next(n for n in fmat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        fbsdf.inputs["Base Color"].default_value = (0.04, 0.05, 0.07, 1.0)
        fbsdf.inputs["Roughness"].default_value = 0.28
        fbsdf.inputs["Metallic"].default_value = 0.25
        floor.data.materials.append(fmat)

        def add_area(name, loc, target, energy, size, color):
            ld = bpy.data.lights.new(name, type="AREA")
            ld.energy = energy; ld.size = size; ld.color = color
            lo = bpy.data.objects.new(name, ld)
            lo.location = loc
            lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            bpy.context.collection.objects.link(lo)

        add_area("Key", center + Vector((7.5, 6.5, 8.5)), center, 4200.0, 6.0, (1.0, 0.96, 0.90))
        add_area("Rim", center + Vector((-8.5, -5.5, 5.5)), center, 2800.0, 5.0, (0.48, 0.78, 1.0))
        add_area("Fill", center + Vector((-4.0, 7.5, 2.5)), center, 1100.0, 6.0, (0.86, 0.92, 1.0))

        cam_data = bpy.data.cameras.new("Cam")
        cam_data.lens = 42.0
        cam_obj = bpy.data.objects.new("Cam", cam_data)
        bpy.context.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        cam_pos = center + Vector((0.88, 0.92, 0.42)) * (extent * 0.92)
        cam_obj.location = cam_pos
        cam_obj.rotation_euler = (center - cam_pos).to_track_quat("-Z", "Y").to_euler()

        tile_path = os.path.join(tmp_dir, f"veh_{idx:02d}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": label})

    manifest_path = os.path.join(tmp_dir, "vehicles_manifest.json")
    with open(manifest_path, "w") as f:
        json.dump({
            "title": "STARCREST v16 (STARCREST-101) — AAA SCULPTED AEROSPACE VEHICLES (CRIMSON TALON & AZURE SPIRE)",
            "subtitle": "Shrike Scout Interceptor | Valkyrie LPC VTOL Dropship | Goliath HPC Heavy Gunship | Cycles Bevel-Baked PBR + Clearcoat Canopies",
            "cols": 3, "rows": 2, "tileW": tile_w, "tileH": tile_h,
            "tiles": tiles, "outPath": out_jpg_path,
        }, f, indent=2)

    node_bin = "/Users/warren/.local/bin/node" if os.path.exists("/Users/warren/.local/bin/node") else "node"
    subprocess.run([node_bin, os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest_path], check=True)


def main():
    t0 = time.time()
    print("=" * 92)
    print("Starcrest v16 (STARCREST-101) — AAA Sculpted Vehicles | Blender", bpy.app.version_string)
    print("=" * 92)
    builders = {
        "shrike": build_vehicle_shrike,
        "valkyrie": build_vehicle_valkyrie,
        "goliath": build_vehicle_goliath,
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
        render_vehicles_studio_sheet(render_sheet)
    print(f"\n=== STARCREST-101 Pipeline finished in {time.time() - t0:.1f}s ===")


if __name__ == "__main__":
    main()
