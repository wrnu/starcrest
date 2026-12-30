"""
Starcrest v16.1 (STARCREST-106) — Photoreal CC0 + Cycles Architectural Material Pipeline

Bakes ALL THREE shared architectural & tactical PBR atlases using real CC0 Poly Haven
Diffuse + Normal (nor_gl) + ARM maps blended into high-poly Cycles Metal GPU baking:
  1. assets_raw/concrete/base_concrete_{albedo,normal,orm}.png   (1024x1024 — strictly matte brutalist cast concrete)
  2. assets_raw/trim/trim_{albedo,normal,orm}.png                (2048x2048 — 6 matte-satin military sci-fi bands)
  3. assets_raw/hero_bakes/submesh_pbr/sub_{carbon,titanium,rubber_dark}_{albedo,normal,orm}.png (512x512)

Strict Material Calibration Gate (zero corrugated tin-foil chrome!):
  - base_concrete: avg metallic <= 0.05, avg roughness >= 0.76
  - base_trim Bands 0, 1, 4: avg metallic <= 0.25
  - base_trim ALL 6 bands: avg roughness >= 0.48

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_trim_sheet.py
"""

import functools
import math
import os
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
DECK_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "deck")
SUB_TEX_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes", "submesh_pbr")
os.makedirs(TRIM_DIR, exist_ok=True)
os.makedirs(CONCRETE_DIR, exist_ok=True)
os.makedirs(DECK_DIR, exist_ok=True)
os.makedirs(SUB_TEX_DIR, exist_ok=True)


def configure_cycles(samples=8, prefer_gpu=True):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 0
    scene.cycles.ao_bounces = 1
    if prefer_gpu:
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
    else:
        scene.cycles.device = "CPU"


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    configure_cycles(samples=8, prefer_gpu=True)


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def find_cc0_map_optional(asset_id, map_name):
    if not asset_id:
        return None
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        p = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(p):
            return p
    return None


def srgb_hex_to_linear(hex_str):
    h = hex_str.lstrip("#")
    vals = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals)


def make_cc0_architectural_material(
    name,
    base_hex,
    dark_hex,
    metallic=0.12,
    rough_min=0.54,
    rough_max=0.68,
    cc0_id=None,
    cc0_tile=(1.5, 1.5, 1.5),
    cc0_diff_strength=0.72,
    cc0_normal_strength=0.55,
    cc0_rough_strength=0.65,
    edge_wear_rgb=(0.56, 0.60, 0.65),
    edge_wear_strength=0.28,
    edge_wear_metallic=0.72,
    rain_streak_strength=0.14,
    bump_strength=0.12,
    noise_scale=9.0,
):
    """
    Photoreal Cycles PBR material blending real CC0 Poly Haven Diffuse + Normal + ARM maps
    (0.65-0.85 real surface detail) with calibrated military sci-fi matte-satin roughness/metallic,
    Cycles pointiness edge-wear, and subtle vertical rain weathering.
    """
    base_rgb = srgb_hex_to_linear(base_hex) if isinstance(base_hex, str) else base_hex
    dark_rgb = srgb_hex_to_linear(dark_hex) if isinstance(dark_hex, str) else dark_hex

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
    mp = nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = cc0_tile
    links.new(tc.outputs["Object"], mp.inputs["Vector"])

    # Macro weathering noise (broad tonal breakup)
    noise_macro = nodes.new("ShaderNodeTexNoise")
    noise_macro.inputs["Scale"].default_value = noise_scale * 0.45
    noise_macro.inputs["Detail"].default_value = 6.0
    noise_macro.inputs["Roughness"].default_value = 0.60
    links.new(tc.outputs["Object"], noise_macro.inputs["Vector"])

    # Vertical rain-streak grime mapping (stretched vertically along Y on trim plane)
    rain_mp = nodes.new("ShaderNodeMapping")
    rain_mp.inputs["Scale"].default_value = (14.0, 2.2, 4.0)
    links.new(tc.outputs["Object"], rain_mp.inputs["Vector"])
    noise_rain = nodes.new("ShaderNodeTexNoise")
    noise_rain.inputs["Scale"].default_value = 2.6
    noise_rain.inputs["Detail"].default_value = 7.0
    noise_rain.inputs["Roughness"].default_value = 0.68
    links.new(rain_mp.outputs["Vector"], noise_rain.inputs["Vector"])

    # Base calibrated military palette
    mix_base = nodes.new("ShaderNodeMix")
    mix_base.data_type = "RGBA"
    mix_base.inputs["A"].default_value = (*dark_rgb, 1.0)
    mix_base.inputs["B"].default_value = (*base_rgb, 1.0)
    links.new(noise_macro.outputs["Fac"], mix_base.inputs["Factor"])
    col_sock = mix_base.outputs["Result"]

    # Real CC0 Poly Haven Diffuse + ARM + Normal integration!
    cc0_diff = find_cc0_map_optional(cc0_id, "Diffuse")
    cc0_arm = find_cc0_map_optional(cc0_id, "arm")
    cc0_nrm = find_cc0_map_optional(cc0_id, "nor_gl")

    if cc0_diff:
        t_diff = nodes.new("ShaderNodeTexImage")
        t_diff.image = load_image(cc0_diff, "sRGB")
        t_diff.projection = "BOX"
        t_diff.projection_blend = 0.15
        links.new(mp.outputs["Vector"], t_diff.inputs["Vector"])

        # Normalize CC0 value contrast & tint to target palette using Overlay + Multiply micro-detail
        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.32
        hsv.inputs["Value"].default_value = 1.12
        links.new(t_diff.outputs["Color"], hsv.inputs["Color"])

        mix_ov = nodes.new("ShaderNodeMix")
        mix_ov.data_type = "RGBA"
        mix_ov.blend_type = "SOFT_LIGHT"
        mix_ov.inputs["Factor"].default_value = cc0_diff_strength
        links.new(col_sock, mix_ov.inputs["A"])
        links.new(hsv.outputs["Color"], mix_ov.inputs["B"])
        col_sock = mix_ov.outputs["Result"]

        # Blend subtle real CC0 micro-variation directly (preserving real photogrammetry grit)
        mix_real = nodes.new("ShaderNodeMix")
        mix_real.data_type = "RGBA"
        mix_real.blend_type = "MULTIPLY"
        mix_real.inputs["Factor"].default_value = min(0.45, cc0_diff_strength * 0.55)
        links.new(col_sock, mix_real.inputs["A"])
        links.new(hsv.outputs["Color"], mix_real.inputs["B"])
        # Compensate brightness gently so multiply doesn't crush shadows
        bc_lift = nodes.new("ShaderNodeBrightContrast")
        bc_lift.inputs["Bright"].default_value = 0.04
        bc_lift.inputs["Contrast"].default_value = 0.06
        links.new(mix_real.outputs["Result"], bc_lift.inputs["Color"])
        col_sock = bc_lift.outputs["Color"]

    # Subtle vertical rain-streak darkening
    if rain_streak_strength > 0.0:
        rain_ramp = nodes.new("ShaderNodeValToRGB")
        rain_ramp.color_ramp.elements[0].position = 0.42
        rain_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        rain_ramp.color_ramp.elements[1].position = 0.78
        rain_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
        links.new(noise_rain.outputs["Fac"], rain_ramp.inputs["Fac"])

        rain_amt = nodes.new("ShaderNodeMath")
        rain_amt.operation = "MULTIPLY"
        rain_amt.inputs[1].default_value = rain_streak_strength
        links.new(rain_ramp.outputs["Color"], rain_amt.inputs[0])

        mix_rain = nodes.new("ShaderNodeMix")
        mix_rain.data_type = "RGBA"
        mix_rain.inputs["B"].default_value = (dark_rgb[0] * 0.58, dark_rgb[1] * 0.58, dark_rgb[2] * 0.60, 1.0)
        links.new(rain_amt.outputs["Value"], mix_rain.inputs["Factor"])
        links.new(col_sock, mix_rain.inputs["A"])
        col_sock = mix_rain.outputs["Result"]

    # Crisp Pointiness bevel edge-wear (subtle chipped bare-metal or concrete edge highlight)
    geom = nodes.new("ShaderNodeNewGeometry")
    edge_ramp = nodes.new("ShaderNodeValToRGB")
    edge_ramp.color_ramp.elements[0].position = 0.515
    edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    edge_ramp.color_ramp.elements[1].position = 0.570
    edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

    edge_scale = nodes.new("ShaderNodeMath")
    edge_scale.operation = "MULTIPLY"
    edge_scale.inputs[1].default_value = edge_wear_strength
    links.new(edge_ramp.outputs["Color"], edge_scale.inputs[0])

    mix_edge = nodes.new("ShaderNodeMix")
    mix_edge.data_type = "RGBA"
    mix_edge.inputs["B"].default_value = (*edge_wear_rgb, 1.0)
    links.new(edge_scale.outputs["Value"], mix_edge.inputs["Factor"])
    links.new(col_sock, mix_edge.inputs["A"])
    links.new(mix_edge.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: driven by real CC0 ARM Green channel + macro noise, strictly clamped to [rough_min, rough_max]
    r_driver = noise_macro.outputs["Fac"]
    if cc0_arm:
        t_arm = nodes.new("ShaderNodeTexImage")
        t_arm.image = load_image(cc0_arm, "Non-Color")
        t_arm.projection = "BOX"
        t_arm.projection_blend = 0.15
        links.new(mp.outputs["Vector"], t_arm.inputs["Vector"])
        sep_arm = nodes.new("ShaderNodeSeparateColor")
        links.new(t_arm.outputs["Color"], sep_arm.inputs["Color"])

        r_blend = nodes.new("ShaderNodeMix")
        r_blend.data_type = "FLOAT"
        r_blend.inputs["Factor"].default_value = cc0_rough_strength
        links.new(noise_macro.outputs["Fac"], r_blend.inputs["A"])
        links.new(sep_arm.outputs["Green"], r_blend.inputs["B"])
        r_driver = r_blend.outputs["Result"]

    r_map = nodes.new("ShaderNodeMapRange")
    r_map.clamp = True
    r_map.inputs["From Min"].default_value = 0.15
    r_map.inputs["From Max"].default_value = 0.85
    r_map.inputs["To Min"].default_value = rough_min
    r_map.inputs["To Max"].default_value = rough_max
    links.new(r_driver, r_map.inputs["Value"])

    # Slight edge polish only on edges
    r_edge = nodes.new("ShaderNodeMix")
    r_edge.data_type = "FLOAT"
    r_edge.inputs["B"].default_value = max(0.36, rough_min - 0.14)
    links.new(edge_scale.outputs["Value"], r_edge.inputs["Factor"])
    links.new(r_map.outputs["Result"], r_edge.inputs["A"])
    links.new(r_edge.outputs["Result"], bsdf.inputs["Roughness"])

    # Metallic: flat calibrated dielectric/matte-composite with subtle bare-metal edge wear only where appropriate
    m_edge = nodes.new("ShaderNodeMix")
    m_edge.data_type = "FLOAT"
    m_edge.inputs["A"].default_value = metallic
    m_edge.inputs["B"].default_value = edge_wear_metallic if metallic > 0.06 else metallic
    links.new(edge_scale.outputs["Value"], m_edge.inputs["Factor"])
    links.new(m_edge.outputs["Result"], bsdf.inputs["Metallic"])

    # Normal: real CC0 nor_gl normal map + subtle micro-bump
    nrm_sock = None
    if cc0_nrm:
        t_nrm = nodes.new("ShaderNodeTexImage")
        t_nrm.image = load_image(cc0_nrm, "Non-Color")
        t_nrm.projection = "BOX"
        t_nrm.projection_blend = 0.15
        links.new(mp.outputs["Vector"], t_nrm.inputs["Vector"])
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = cc0_normal_strength
        links.new(t_nrm.outputs["Color"], nmap.inputs["Color"])
        nrm_sock = nmap.outputs["Normal"]

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = bump_strength
    bump.inputs["Distance"].default_value = 0.005
    links.new(noise_macro.outputs["Fac"], bump.inputs["Height"])
    if nrm_sock is not None:
        links.new(nrm_sock, bump.inputs["Normal"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def bm_box(bm, sx, sy, sz, cx, cy, cz, bevel_w=0.0, rot=(0, 0, 0)):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    verts = ret["verts"]
    mat = Matrix.Translation((cx, cy, cz)) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.transform(bm, matrix=mat, verts=verts)
    if bevel_w > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel_w, segments=2, affect="EDGES", clamp_overlap=True)


def bm_cyl(bm, r, h, cx, cy, cz, segs=12, rot=(0, 0, 0), r2=None):
    ret = bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r, radius2=(r if r2 is None else r2), depth=h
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


def bake_planar_atlas(high_objs, out_dir, prefix, res, plane_half=2.0, ao_samples=12, ao_floor=0.38):
    """Generic high-to-low planar Cycles baker outputting Albedo, Tangent Normal & ORM PNGs + numpy arrays."""
    bm_lp = bmesh.new()
    h = plane_half
    v0 = bm_lp.verts.new((-h, -h, 0.0))
    v1 = bm_lp.verts.new(( h, -h, 0.0))
    v2 = bm_lp.verts.new(( h,  h, 0.0))
    v3 = bm_lp.verts.new((-h,  h, 0.0))
    f = bm_lp.faces.new([v0, v1, v2, v3])
    uv_layer = bm_lp.loops.layers.uv.new("UVMap")
    for loop, uv in zip(f.loops, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]):
        loop[uv_layer].uv = uv
    mesh_lp = bpy.data.meshes.new(f"LP_{prefix}")
    bm_lp.to_mesh(mesh_lp)
    bm_lp.free()
    lp_obj = bpy.data.objects.new(f"LP_{prefix}", mesh_lp)
    bpy.context.collection.objects.link(lp_obj)

    lp_mat = bpy.data.materials.new(f"LP_Mat_{prefix}")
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

    bake = bpy.context.scene.render.bake
    bake.use_selected_to_active = True
    bake.cage_extrusion = 0.25
    bake.max_ray_distance = 0.45
    bake.margin = 8
    bake.use_clear = True

    unique_mats = []
    seen = set()
    for o in high_objs:
        m = o.data.materials[0]
        if m.name not in seen:
            seen.add(m.name)
            unique_mats.append(m)

    def run_bake(bake_type, img_name, colorspace, pass_samples=4, out_path=None, hook_input=None):
        tp = time.time()
        bpy.context.scene.cycles.samples = pass_samples
        img = bpy.data.images.new(img_name, width=res, height=res, alpha=False, float_buffer=False)
        img.colorspace_settings.name = colorspace
        tex_node.image = img

        saved = []
        if hook_input is not None:
            for mat in unique_mats:
                nt = mat.node_tree
                out_n = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
                bsdf_n = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
                emit_n = nt.nodes.new("ShaderNodeEmission")
                inp = bsdf_n.inputs[hook_input]
                if inp.is_linked:
                    nt.links.new(inp.links[0].from_socket, emit_n.inputs["Color"])
                else:
                    val = inp.default_value
                    emit_n.inputs["Color"].default_value = (val, val, val, 1.0) if isinstance(val, (int, float)) else tuple(val)
                nt.links.new(emit_n.outputs["Emission"], out_n.inputs["Surface"])
                saved.append((nt, out_n, bsdf_n, emit_n))

        select_for_bake()
        if bake_type == "NORMAL":
            bake.normal_space = "TANGENT"
            bake.normal_r = "POS_X"
            bake.normal_g = "POS_Y"
            bake.normal_b = "POS_Z"
        bpy.ops.object.bake(type=bake_type)

        for nt, out_n, bsdf_n, emit_n in saved:
            nt.links.new(bsdf_n.outputs["BSDF"], out_n.inputs["Surface"])
            nt.nodes.remove(emit_n)

        if out_path:
            img.filepath_raw = out_path
            img.file_format = "PNG"
            img.save()
        print(f"    {img_name:<22} ({bake_type:<6}, {pass_samples:2d} spp) baked in {time.time() - tp:.1f}s")
        return img

    img_diff = run_bake("EMIT", f"{prefix}_alb_raw", "sRGB", pass_samples=2, hook_input="Base Color")
    nrm_path = os.path.join(out_dir, f"{prefix}_normal.png")
    run_bake("NORMAL", f"{prefix}_normal", "Non-Color", pass_samples=2, out_path=nrm_path)
    img_ao = run_bake("AO", f"{prefix}_ao", "Non-Color", pass_samples=ao_samples)
    img_rough = run_bake("EMIT", f"{prefix}_rough", "Non-Color", pass_samples=1, hook_input="Roughness")
    img_metal = run_bake("EMIT", f"{prefix}_metal", "Non-Color", pass_samples=1, hook_input="Metallic")

    diff_arr = np.array(img_diff.pixels[:], dtype=np.float32).reshape(res, res, 4)
    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape(res, res, 4)[:, :, 0]
    r_arr = np.array(img_rough.pixels[:], dtype=np.float32).reshape(res, res, 4)[:, :, 0]
    m_arr = np.array(img_metal.pixels[:], dtype=np.float32).reshape(res, res, 4)[:, :, 0]

    ao_clean = np.clip(ao_floor + (1.0 - ao_floor) * ao_arr, ao_floor, 1.0)
    crevice = np.clip(0.68 + 0.32 * ao_arr, 0.62, 1.0)[:, :, None]
    diff_arr[:, :, :3] = np.clip(diff_arr[:, :, :3] * crevice, 0.0, 1.0)

    alb_path = os.path.join(out_dir, f"{prefix}_albedo.png")
    img_alb = bpy.data.images.new(f"{prefix}_albedo", width=res, height=res, alpha=False, float_buffer=False)
    img_alb.colorspace_settings.name = "sRGB"
    img_alb.pixels.foreach_set(diff_arr.ravel())
    img_alb.filepath_raw = alb_path
    img_alb.file_format = "PNG"
    img_alb.save()

    orm_rgba = np.ones((res, res, 4), dtype=np.float32)
    orm_rgba[:, :, 0] = ao_clean
    orm_rgba[:, :, 1] = np.clip(r_arr, 0.14, 0.98)
    orm_rgba[:, :, 2] = np.clip(m_arr, 0.0, 0.96)

    orm_path = os.path.join(out_dir, f"{prefix}_orm.png")
    img_orm = bpy.data.images.new(f"{prefix}_orm", width=res, height=res, alpha=False, float_buffer=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm_rgba.ravel())
    img_orm.filepath_raw = orm_path
    img_orm.file_format = "PNG"
    img_orm.save()

    for f in (f"{prefix}_albedo.png", f"{prefix}_normal.png", f"{prefix}_orm.png"):
        p = os.path.join(out_dir, f)
        print(f"  [OK] {f:<28}: {os.path.getsize(p) / 1024:7.1f} KB")
    return diff_arr[:, :, :3], ao_clean, orm_rgba[:, :, 1], orm_rgba[:, :, 2]


# =============================================================================
# 1. Architectural Brutalist Cast Concrete (`base_concrete_{albedo,normal,orm}`)
# =============================================================================

def build_base_concrete():
    t0 = time.time()
    print("=" * 80)
    print("1/3 Building 1K Brutalist Architectural Cast Concrete -> assets_raw/concrete/")
    print("=" * 80)
    reset_scene()

    mat_conc = make_cc0_architectural_material(
        "BrutalistCastConcrete",
        base_hex="#7A8088",
        dark_hex="#565C64",
        metallic=0.01,
        rough_min=0.78,
        rough_max=0.92,
        cc0_id="concrete_wall_008",
        cc0_tile=(0.75, 0.75, 0.75),
        cc0_diff_strength=0.82,
        cc0_normal_strength=0.85,
        cc0_rough_strength=0.78,
        edge_wear_rgb=(0.68, 0.70, 0.73),
        edge_wear_strength=0.22,
        edge_wear_metallic=0.02,
        rain_streak_strength=0.22,
        bump_strength=0.14,
        noise_scale=6.5,
    )
    mat_seam = make_cc0_architectural_material(
        "ConcreteSeamDark",
        base_hex="#33373D",
        dark_hex="#1F2227",
        metallic=0.02,
        rough_min=0.86,
        rough_max=0.96,
        cc0_id="brushed_concrete_03",
        cc0_tile=(1.2, 1.2, 1.2),
        cc0_diff_strength=0.55,
        cc0_normal_strength=0.50,
        edge_wear_strength=0.05,
        rain_streak_strength=0.10,
    )
    mat_tie = make_cc0_architectural_material(
        "ConcreteFormTie",
        base_hex="#3A3F46",
        dark_hex="#23272C",
        metallic=0.18,
        rough_min=0.74,
        rough_max=0.88,
        cc0_id="rusty_metal_02",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.55,
        cc0_normal_strength=0.45,
        edge_wear_strength=0.10,
    )

    high_objs = []
    # Dark recessed expansion seam backing
    bm_back = bmesh.new()
    bm_box(bm_back, 4.20, 4.20, 0.05, 0.0, 0.0, -0.025)
    high_objs.append(create_obj_from_bm("Conc_Backing", bm_back, mat_seam, smooth=False))

    # 2x4 architectural poured-concrete formwork lift panels with crisp beveled expansion seams
    bm_slabs = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.5, -0.5, 0.5, 1.5):
            bm_box(bm_slabs, 1.945, 0.962, 0.096, ix, iy, 0.048, bevel_w=0.024)
    high_objs.append(create_obj_from_bm("Conc_Slabs", bm_slabs, mat_conc, smooth=True))

    # Recessed dark chamfered form-tie collars + recessed expansion joint channels
    bm_ties = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.5, -0.5, 0.5, 1.5):
            for ox in (-0.62, 0.0, 0.62):
                bm_cyl(bm_ties, 0.046, 0.072, ix + ox, iy, 0.038, segs=12, r2=0.034)
                bm_cyl(bm_ties, 0.024, 0.098, ix + ox, iy, 0.049, segs=8, r2=0.020)
    high_objs.append(create_obj_from_bm("Conc_Ties", bm_ties, mat_tie, smooth=True))

    alb, ao, rough, metal = bake_planar_atlas(high_objs, CONCRETE_DIR, "base_concrete", res=1024, ao_samples=12, ao_floor=0.40)
    m_avg = float(metal.mean())
    r_avg = float(rough.mean())
    print(f"  [Audit:base_concrete] avg_alb={alb.mean():.3f} | avg_ao={ao.mean():.3f} | avg_rough={r_avg:.3f} | avg_metal={m_avg:.3f}")
    assert m_avg <= 0.05, f"base_concrete metallic {m_avg:.3f} > 0.05!"
    assert r_avg >= 0.76, f"base_concrete roughness {r_avg:.3f} < 0.76!"
    print(f"Base concrete finished in {time.time() - t0:.1f}s")


# =============================================================================
# 1B. Seamless 2D-Tileable Aerospace Deck Plating (`base_deck_{albedo,normal,orm}`)
# =============================================================================

def build_base_deck():
    t0 = time.time()
    print("=" * 80)
    print("1B/4 Building 1K Seamless 2D-Tileable Aerospace Deck Plating -> assets_raw/deck/")
    print("=" * 80)
    reset_scene()

    # Dark-slate military aerospace deck plating (#363E48, metallic 0.25-0.42, rough 0.56-0.74)
    mat_deck_plate = make_cc0_architectural_material(
        "DeckPlateSlate",
        base_hex="#3A434E",
        dark_hex="#2B323B",
        metallic=0.32,
        rough_min=0.58,
        rough_max=0.74,
        cc0_id="metal_plate_02",
        cc0_tile=(1.6, 1.6, 1.6),
        cc0_diff_strength=0.68,
        cc0_normal_strength=0.62,
        cc0_rough_strength=0.68,
        edge_wear_rgb=(0.56, 0.61, 0.68),
        edge_wear_strength=0.34,
        edge_wear_metallic=0.68,
        rain_streak_strength=0.05,
        bump_strength=0.14,
        noise_scale=8.0,
    )
    mat_tread = make_cc0_architectural_material(
        "DeckAntiSlipTread",
        base_hex="#323A44",
        dark_hex="#252B33",
        metallic=0.26,
        rough_min=0.62,
        rough_max=0.78,
        cc0_id="rubber_tiles",
        cc0_tile=(3.4, 3.4, 3.4),
        cc0_diff_strength=0.62,
        cc0_normal_strength=0.72,
        cc0_rough_strength=0.72,
        edge_wear_rgb=(0.50, 0.55, 0.62),
        edge_wear_strength=0.24,
        edge_wear_metallic=0.52,
        rain_streak_strength=0.03,
        bump_strength=0.16,
        noise_scale=11.0,
    )
    mat_channel = make_cc0_architectural_material(
        "DeckDrainChannel",
        base_hex="#1D2229",
        dark_hex="#12161B",
        metallic=0.40,
        rough_min=0.60,
        rough_max=0.76,
        cc0_id="blue_metal_plate",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.55,
        cc0_normal_strength=0.50,
        edge_wear_rgb=(0.48, 0.53, 0.58),
        edge_wear_strength=0.22,
        edge_wear_metallic=0.64,
        rain_streak_strength=0.0,
    )
    mat_hatch_frame = make_cc0_architectural_material(
        "DeckHatchSteel",
        base_hex="#46505C",
        dark_hex="#313943",
        metallic=0.44,
        rough_min=0.50,
        rough_max=0.66,
        cc0_id="metal_plate_02",
        cc0_tile=(2.2, 2.2, 2.2),
        cc0_diff_strength=0.65,
        cc0_normal_strength=0.58,
        edge_wear_rgb=(0.64, 0.69, 0.76),
        edge_wear_strength=0.38,
        edge_wear_metallic=0.76,
        rain_streak_strength=0.04,
    )

    high_objs = []

    # Dark recessed perimeter drainage trough backing (tiles seamlessly across -2..+2)
    bm_back = bmesh.new()
    bm_box(bm_back, 4.24, 4.24, 0.05, 0.0, 0.0, -0.025)
    high_objs.append(create_obj_from_bm("Deck_DrainBacking", bm_back, mat_channel, smooth=False))

    # 2x2 modular beveled aerospace steel deck plates (with crisp expansion & drainage channels)
    bm_plates = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.0, 1.0):
            bm_box(bm_plates, 1.88, 1.88, 0.088, ix, iy, 0.044, bevel_w=0.020)
            # Secondary chamfered inset deck sub-plate (thick enough for clean bevel, zero normal flip)
            bm_box(bm_plates, 1.56, 1.56, 0.024, ix, iy, 0.086, bevel_w=0.005)
    bmesh.ops.recalc_face_normals(bm_plates, faces=bm_plates.faces)
    high_objs.append(create_obj_from_bm("Deck_MainPlates", bm_plates, mat_deck_plate, smooth=True))

    # Anti-slip diamond / hex tread islands & diagonal grip ribs on every plate
    bm_tread = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.0, 1.0):
            is_hatch = (ix * iy > 0)
            if is_hatch:
                # Perimeter anti-slip strips framing the central bolted access hatch
                for side in (-0.60, 0.60):
                    bm_box(bm_tread, 1.38, 0.20, 0.016, ix, iy + side, 0.102, bevel_w=0.003)
                    bm_box(bm_tread, 0.20, 0.96, 0.016, ix + side, iy, 0.102, bevel_w=0.003)
            else:
                # Full recessed anti-slip tread bed with diamond chevron tread lugs
                bm_box(bm_tread, 1.36, 1.36, 0.016, ix, iy, 0.102, bevel_w=0.003)
                for gx in range(-3, 4):
                    for gy in range(-3, 4):
                        ang = math.radians(45 if (gx + gy) % 2 == 0 else -45)
                        bm_box(
                            bm_tread,
                            0.125,
                            0.028,
                            0.014,
                            ix + gx * 0.185,
                            iy + gy * 0.185,
                            0.112,
                            bevel_w=0.003,
                            rot=(0.0, 0.0, ang),
                        )
    bmesh.ops.recalc_face_normals(bm_tread, faces=bm_tread.faces)
    high_objs.append(create_obj_from_bm("Deck_AntiSlipTreads", bm_tread, mat_tread, smooth=True))

    # Bolted maintenance access hatches (2 opposing quadrants) + drainage grate cross-bars + corner fasteners
    bm_hatch = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.0, 1.0):
            # Corner hex bolts on every main plate
            for bx in (-0.82, 0.82):
                for by in (-0.82, 0.82):
                    bm_cyl(bm_hatch, 0.028, 0.102, ix + bx, iy + by, 0.051, segs=6)
            if ix * iy > 0:
                # Recessed bolted hatch lid with twin recessed lift-bar brackets
                bm_box(bm_hatch, 0.90, 0.90, 0.024, ix, iy, 0.102, bevel_w=0.010)
                for hy in (-0.30, 0.30):
                    bm_box(bm_hatch, 0.44, 0.055, 0.014, ix, iy + hy, 0.115, bevel_w=0.004)
                for bx in (-0.36, 0.36):
                    for by in (-0.36, 0.36):
                        bm_cyl(bm_hatch, 0.022, 0.120, ix + bx, iy + by, 0.060, segs=6)
    # Periodic drainage grate slats along the cross-seams (x=0, y=0, x=±2, y=±2) — seamless wrap!
    for k in range(-16, 17):
        pos = k * 0.25
        bm_box(bm_hatch, 0.088, 0.048, 0.068, 0.0, pos, 0.034, bevel_w=0.005)
        bm_box(bm_hatch, 0.048, 0.088, 0.068, pos, 0.0, 0.034, bevel_w=0.005)
        bm_box(bm_hatch, 0.088, 0.048, 0.068, -2.0, pos, 0.034, bevel_w=0.005)
        bm_box(bm_hatch, 0.088, 0.048, 0.068,  2.0, pos, 0.034, bevel_w=0.005)
        bm_box(bm_hatch, 0.048, 0.088, 0.068, pos, -2.0, 0.034, bevel_w=0.005)
        bm_box(bm_hatch, 0.048, 0.088, 0.068, pos,  2.0, 0.034, bevel_w=0.005)
    high_objs.append(create_obj_from_bm("Deck_HatchesAndGrates", bm_hatch, mat_hatch_frame, smooth=True))

    alb, ao, rough, metal = bake_planar_atlas(high_objs, DECK_DIR, "base_deck", res=1024, ao_samples=12, ao_floor=0.38)
    m_avg = float(metal.mean())
    r_avg = float(rough.mean())
    print(f"  [Audit:base_deck] avg_alb={alb.mean():.3f} | avg_ao={ao.mean():.3f} | avg_rough={r_avg:.3f} | avg_metal={m_avg:.3f}")
    assert 0.20 <= m_avg <= 0.45, f"base_deck metallic {m_avg:.3f} outside [0.20, 0.45]!"
    assert 0.54 <= r_avg <= 0.78, f"base_deck roughness {r_avg:.3f} outside [0.54, 0.78]!"
    print(f"Base deck finished in {time.time() - t0:.1f}s")


# =============================================================================
# 2. Matte-Satin Military Sci-Fi 6-Band Trim Sheet (`trim_{albedo,normal,orm}`)
# =============================================================================

def build_trim_sheet():
    t0 = time.time()
    print("=" * 80)
    print("2/3 Building 2K Matte-Satin Military Sci-Fi 6-Band Trim Sheet -> assets_raw/trim/")
    print("=" * 80)
    reset_scene()

    # Recessed dark structural shadow-gap backing
    mat_recess = make_cc0_architectural_material(
        "TrimRecess",
        base_hex="#181C22",
        dark_hex="#0F1217",
        metallic=0.22,
        rough_min=0.72,
        rough_max=0.86,
        cc0_id="metal_plate_02",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.40,
        cc0_normal_strength=0.35,
        edge_wear_strength=0.08,
        rain_streak_strength=0.0,
    )

    # Band 0: Matte Ceramic-Composite Exterior Cladding (#5E6772, metallic=0.12, rough 0.54-0.68)
    mat_b0_cladding = make_cc0_architectural_material(
        "TrimB0_CeramicCladding",
        base_hex="#636C78",
        dark_hex="#4D5560",
        metallic=0.12,
        rough_min=0.55,
        rough_max=0.69,
        cc0_id="painted_metal_shutter",
        cc0_tile=(1.2, 1.2, 1.2),
        cc0_diff_strength=0.70,
        cc0_normal_strength=0.55,
        cc0_rough_strength=0.68,
        edge_wear_rgb=(0.56, 0.60, 0.66),
        edge_wear_strength=0.26,
        edge_wear_metallic=0.45,
        rain_streak_strength=0.18,
        bump_strength=0.10,
    )

    # Band 1: Tactical Anti-Slip Walkway & Flight Deck (#2F353D, metallic=0.20, rough 0.64-0.80)
    mat_b1_deck = make_cc0_architectural_material(
        "TrimB1_AntiSlipDeck",
        base_hex="#363D46",
        dark_hex="#262C33",
        metallic=0.13,
        rough_min=0.64,
        rough_max=0.80,
        cc0_id="rubber_tiles",
        cc0_tile=(3.2, 3.2, 3.2),
        cc0_diff_strength=0.68,
        cc0_normal_strength=0.70,
        cc0_rough_strength=0.72,
        edge_wear_rgb=(0.44, 0.48, 0.54),
        edge_wear_strength=0.24,
        edge_wear_metallic=0.26,
        rain_streak_strength=0.08,
        bump_strength=0.14,
    )
    mat_b1_stripe = make_cc0_architectural_material(
        "TrimB1_SafetyStripe",
        base_hex="#B88428",
        dark_hex="#825A18",
        metallic=0.10,
        rough_min=0.62,
        rough_max=0.78,
        cc0_id="painted_metal_shutter",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.60,
        cc0_normal_strength=0.45,
        edge_wear_rgb=(0.45, 0.48, 0.52),
        edge_wear_strength=0.25,
        edge_wear_metallic=0.20,
        rain_streak_strength=0.12,
    )

    # Band 2: Heavy Charcoal Armored Bulkhead & Mechanical Louvers (#252B33, metallic=0.42, rough 0.48-0.62)
    mat_b2_armor = make_cc0_architectural_material(
        "TrimB2_CharcoalArmor",
        base_hex="#2D343E",
        dark_hex="#1D2229",
        metallic=0.42,
        rough_min=0.49,
        rough_max=0.63,
        cc0_id="blue_metal_plate",
        cc0_tile=(1.6, 1.6, 1.6),
        cc0_diff_strength=0.68,
        cc0_normal_strength=0.62,
        cc0_rough_strength=0.70,
        edge_wear_rgb=(0.56, 0.61, 0.68),
        edge_wear_strength=0.38,
        edge_wear_metallic=0.76,
        rain_streak_strength=0.14,
    )

    # Band 3: Structural Steel Girder Frame, Conduits & Caution Chevrons (#2B323C, metallic=0.62, rough 0.45-0.58)
    mat_b3_steel = make_cc0_architectural_material(
        "TrimB3_StructSteel",
        base_hex="#303843",
        dark_hex="#1E232B",
        metallic=0.62,
        rough_min=0.46,
        rough_max=0.58,
        cc0_id="metal_plate_02",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.70,
        cc0_normal_strength=0.65,
        cc0_rough_strength=0.68,
        edge_wear_rgb=(0.64, 0.68, 0.74),
        edge_wear_strength=0.40,
        edge_wear_metallic=0.84,
        rain_streak_strength=0.10,
    )
    mat_b3_pipe = make_cc0_architectural_material(
        "TrimB3_PipeSteel",
        base_hex="#4C5562",
        dark_hex="#333A44",
        metallic=0.68,
        rough_min=0.42,
        rough_max=0.54,
        cc0_id="rusty_metal_02",
        cc0_tile=(2.5, 2.5, 2.5),
        cc0_diff_strength=0.65,
        cc0_normal_strength=0.55,
        edge_wear_rgb=(0.72, 0.76, 0.80),
        edge_wear_strength=0.35,
        edge_wear_metallic=0.86,
        rain_streak_strength=0.06,
    )
    mat_b3_caution = make_cc0_architectural_material(
        "TrimB3_Caution",
        base_hex="#C88D16",
        dark_hex="#8E5F0A",
        metallic=0.14,
        rough_min=0.54,
        rough_max=0.68,
        cc0_id="painted_metal_shutter",
        cc0_tile=(2.4, 2.4, 2.4),
        cc0_diff_strength=0.65,
        cc0_normal_strength=0.50,
        edge_wear_rgb=(0.44, 0.47, 0.52),
        edge_wear_strength=0.32,
        edge_wear_metallic=0.42,
        rain_streak_strength=0.10,
    )

    # Band 4: Bright High-Tech Interior Command/Armory Bulkheads (#75808C, metallic=0.10, rough 0.55-0.68)
    mat_b4_panel = make_cc0_architectural_material(
        "TrimB4_IntPanel",
        base_hex="#7A8592",
        dark_hex="#636D7A",
        metallic=0.10,
        rough_min=0.56,
        rough_max=0.69,
        cc0_id="painted_metal_shutter",
        cc0_tile=(1.4, 1.4, 1.4),
        cc0_diff_strength=0.62,
        cc0_normal_strength=0.48,
        cc0_rough_strength=0.64,
        edge_wear_rgb=(0.74, 0.78, 0.82),
        edge_wear_strength=0.22,
        edge_wear_metallic=0.30,
        rain_streak_strength=0.06,
    )
    mat_b4_mullion = make_cc0_architectural_material(
        "TrimB4_IntMullion",
        base_hex="#2B313A",
        dark_hex="#1D2228",
        metallic=0.16,
        rough_min=0.54,
        rough_max=0.66,
        cc0_id="blue_metal_plate",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.60,
        cc0_normal_strength=0.50,
        edge_wear_rgb=(0.50, 0.55, 0.60),
        edge_wear_strength=0.25,
        edge_wear_metallic=0.34,
        rain_streak_strength=0.04,
    )
    mat_stencil = make_cc0_architectural_material(
        "TrimStencil",
        base_hex="#AAB4C0",
        dark_hex="#88929E",
        metallic=0.08,
        rough_min=0.56,
        rough_max=0.68,
        cc0_id="painted_metal_shutter",
        cc0_tile=(2.0, 2.0, 2.0),
        cc0_diff_strength=0.50,
        cc0_normal_strength=0.30,
        edge_wear_strength=0.10,
        rain_streak_strength=0.04,
    )

    # Band 5: Coffered Structural Ceiling Vaulting (#333B46, metallic=0.48, rough 0.50-0.64)
    mat_b5_ceil = make_cc0_architectural_material(
        "TrimB5_CeilCoffer",
        base_hex="#363F4B",
        dark_hex="#232932",
        metallic=0.48,
        rough_min=0.51,
        rough_max=0.65,
        cc0_id="metal_plate_02",
        cc0_tile=(1.8, 1.8, 1.8),
        cc0_diff_strength=0.68,
        cc0_normal_strength=0.58,
        cc0_rough_strength=0.66,
        edge_wear_rgb=(0.60, 0.65, 0.72),
        edge_wear_strength=0.30,
        edge_wear_metallic=0.74,
        rain_streak_strength=0.05,
    )

    high_objs = []

    # Recessed dark backing across full 4x4m atlas
    bm_back = bmesh.new()
    bm_box(bm_back, 4.16, 4.16, 0.06, 0.0, 0.0, -0.03)
    high_objs.append(create_obj_from_bm("HP_Backing", bm_back, mat_recess, smooth=False))

    # =========================================================================
    # BAND 0 (v: 0.00..0.18 -> Y: -2.00..-1.28): Matte Ceramic-Composite Exterior Cladding
    # ZERO corrugated ripples! Large monolithic chamfered slabs + corner bolt pockets.
    # =========================================================================
    bm_b0 = bmesh.new()
    for i in range(2):
        cx = -1.0 + i * 2.0
        # Large lower monolithic matte composite slab
        bm_box(bm_b0, 1.94, 0.36, 0.095, cx, -1.80, 0.0475, bevel_w=0.022)
        # Upper monolithic chamfered architectural slab
        bm_box(bm_b0, 1.94, 0.27, 0.095, cx, -1.455, 0.0475, bevel_w=0.020)
        # Clean structural top coping ledge
        bm_box(bm_b0, 1.98, 0.045, 0.108, cx, -1.305, 0.054, bevel_w=0.010)
    high_objs.append(create_obj_from_bm("HP_Band0_Cladding", bm_b0, mat_b0_cladding))

    bm_b0_bolts = bmesh.new()
    for i in range(2):
        cx = -1.0 + i * 2.0
        for bx in (cx - 0.84, cx + 0.84):
            for by in (-1.91, -1.69, -1.53, -1.38):
                bm_cyl(bm_b0_bolts, 0.018, 0.102, bx, by, 0.051, segs=6)
        # Clean vertical expansion joint trim strip
        bm_box(bm_b0_bolts, 0.028, 0.70, 0.052, cx - 1.0, -1.64, 0.026)
    high_objs.append(create_obj_from_bm("HP_Band0_Fasteners", bm_b0_bolts, mat_b4_mullion, smooth=False))

    # =========================================================================
    # BAND 1 (v: 0.18..0.34 -> Y: -1.28..-0.64): Tactical Anti-Slip Walkway & Flight Deck
    # Crisp modular anti-slip plates + drainage grates + weathered amber edge strips.
    # =========================================================================
    bm_b1_deck = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b1_deck, 0.96, 0.54, 0.072, cx, -0.96, 0.036, bevel_w=0.014)
        # Raised modular grip pad island inside each deck tile
        bm_box(bm_b1_deck, 0.78, 0.34, 0.014, cx, -0.96, 0.076, bevel_w=0.005)
    high_objs.append(create_obj_from_bm("HP_Band1_Deck", bm_b1_deck, mat_b1_deck))

    bm_b1_grate = bmesh.new()
    for ry in (-1.255, -0.665):
        bm_box(bm_b1_grate, 4.04, 0.048, 0.088, 0.0, ry, 0.044, bevel_w=0.008)
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Recessed steel drainage grate slots near top/bottom edge of tile
        for sx in (-0.30, -0.18, -0.06, 0.06, 0.18, 0.30):
            bm_box(bm_b1_grate, 0.045, 0.055, 0.078, cx + sx, -1.175, 0.039, bevel_w=0.004)
            bm_box(bm_b1_grate, 0.045, 0.055, 0.078, cx + sx, -0.745, 0.039, bevel_w=0.004)
    high_objs.append(create_obj_from_bm("HP_Band1_Grates", bm_b1_grate, mat_b4_mullion))

    bm_b1_stripe = bmesh.new()
    # Weathered tactical amber/off-white safety deck edge dashes
    for i in range(8):
        cx = -1.75 + i * 0.50
        bm_box(bm_b1_stripe, 0.28, 0.024, 0.084, cx, -1.215, 0.042, bevel_w=0.003)
        bm_box(bm_b1_stripe, 0.28, 0.024, 0.084, cx, -0.705, 0.042, bevel_w=0.003)
    high_objs.append(create_obj_from_bm("HP_Band1_Stripes", bm_b1_stripe, mat_b1_stripe))

    # =========================================================================
    # BAND 2 (v: 0.34..0.54 -> Y: -0.64..+0.16): Heavy Charcoal Armored Bulkhead & Louvers
    # =========================================================================
    bm_b2_armor = bmesh.new()
    for i in range(2):
        cx = -1.0 + i * 2.0
        # Heavy upper & lower beveled dark charcoal armor cassettes
        bm_box(bm_b2_armor, 1.92, 0.44, 0.095, cx, -0.07, 0.0475, bevel_w=0.022)
        bm_box(bm_b2_armor, 1.92, 0.27, 0.095, cx, -0.47, 0.0475, bevel_w=0.020)
        # Bolted inspection hatch plate on left half
        if i == 0:
            bm_box(bm_b2_armor, 0.84, 0.28, 0.026, cx, -0.07, 0.104, bevel_w=0.010)
            for bx in (cx - 0.36, cx + 0.36):
                for by in (-0.17, 0.03):
                    bm_cyl(bm_b2_armor, 0.016, 0.122, bx, by, 0.061, segs=6)
        # Corner hex bolts on main cassettes
        for bx in (cx - 0.85, cx + 0.85):
            for by in (-0.22, 0.08, -0.55, -0.39):
                bm_cyl(bm_b2_armor, 0.018, 0.106, bx, by, 0.053, segs=6)
    high_objs.append(create_obj_from_bm("HP_Band2_Armor", bm_b2_armor, mat_b2_armor))

    bm_b2_louvers = bmesh.new()
    # Deep recessed radiator louver bay on right cassette
    for s_idx in range(4):
        sy = -0.18 + s_idx * 0.068
        bm_box(bm_b2_louvers, 0.96, 0.044, 0.026, 1.0, sy, 0.100, bevel_w=0.004, rot=(math.radians(26), 0.0, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band2_Louvers", bm_b2_louvers, mat_b3_steel, smooth=False))

    bm_b2_stencil = bmesh.new()
    # Crisp painted military callout bars ("SEC-01" block silhouette)
    bm_box(bm_b2_stencil, 0.26, 0.026, 0.098, -1.62, -0.47, 0.049)
    bm_box(bm_b2_stencil, 0.10, 0.026, 0.098, -1.40, -0.47, 0.049)
    bm_box(bm_b2_stencil, 0.06, 0.026, 0.098, -1.28, -0.47, 0.049)
    high_objs.append(create_obj_from_bm("HP_Band2_Stencil", bm_b2_stencil, mat_stencil, smooth=False))

    # =========================================================================
    # BAND 3 (v: 0.54..0.68 -> Y: +0.16..+0.72): Structural Steel Girders, Conduits & Chevrons
    # =========================================================================
    bm_b3_steel = bmesh.new()
    bm_box(bm_b3_steel, 4.04, 0.052, 0.096, 0.0, 0.19, 0.048, bevel_w=0.010)
    bm_box(bm_b3_steel, 4.04, 0.052, 0.096, 0.0, 0.69, 0.048, bevel_w=0.010)
    bm_box(bm_b3_steel, 4.04, 0.155, 0.070, 0.0, 0.30, 0.035, bevel_w=0.006)
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b3_steel, 0.075, 0.28, 0.092, cx - 0.46, 0.53, 0.046, bevel_w=0.008)
        ang = math.radians(22 if i % 2 == 0 else -22)
        bm_box(bm_b3_steel, 0.94, 0.058, 0.072, cx, 0.53, 0.044, rot=(0.0, 0.0, ang))
    high_objs.append(create_obj_from_bm("HP_Band3_Truss", bm_b3_steel, mat_b3_steel))

    bm_b3_caut = bmesh.new()
    for i in range(16):
        cx = -1.875 + i * 0.25
        bm_box(bm_b3_caut, 0.122, 0.140, 0.086, cx, 0.30, 0.043, bevel_w=0.005, rot=(0.0, 0.0, math.radians(28)))
    high_objs.append(create_obj_from_bm("HP_Band3_Hazard", bm_b3_caut, mat_b3_caution))

    bm_b3_pipes = bmesh.new()
    for py in (0.47, 0.59):
        bm_cyl(bm_b3_pipes, 0.030, 4.04, 0.0, py, 0.072, segs=12, rot=(0.0, math.pi / 2, 0.0))
        for col in range(8):
            cx = -1.75 + col * 0.5
            bm_cyl(bm_b3_pipes, 0.042, 0.044, cx, py, 0.072, segs=10, rot=(0.0, math.pi / 2, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band3_Pipes", bm_b3_pipes, mat_b3_pipe))

    # =========================================================================
    # BAND 4 (v: 0.68..0.85 -> Y: +0.72..+1.40): Bright High-Tech Interior Command/Armory Bulkheads
    # =========================================================================
    bm_b4_mullions = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Heavy riveted dado kickplate, upper structural fascia rail & deep vertical bulkhead ribs
        bm_box(bm_b4_mullions, 0.96, 0.15, 0.098, cx, 0.80, 0.049, bevel_w=0.012)
        bm_box(bm_b4_mullions, 0.96, 0.08, 0.100, cx, 1.355, 0.050, bevel_w=0.010)
        bm_box(bm_b4_mullions, 0.095, 0.66, 0.112, cx - 0.455, 1.06, 0.056, bevel_w=0.012)
        bm_box(bm_b4_mullions, 0.095, 0.66, 0.112, cx + 0.455, 1.06, 0.056, bevel_w=0.012)
        # Riveted dado bolts & recessed pipe clamp brackets
        for rx in (-0.34, 0.0, 0.34):
            bm_cyl(bm_b4_mullions, 0.015, 0.106, cx + rx, 0.82, 0.053, segs=6)
            bm_box(bm_b4_mullions, 0.036, 0.055, 0.082, cx + rx, 0.905, 0.041, bevel_w=0.004)
    # Twin recessed power conduit pipes running along lower dado channel
    bm_cyl(bm_b4_mullions, 0.022, 4.04, 0.0, 0.905, 0.072, segs=10, rot=(0.0, math.pi / 2, 0.0))
    bm_cyl(bm_b4_mullions, 0.014, 4.04, 0.0, 0.945, 0.068, segs=8, rot=(0.0, math.pi / 2, 0.0))
    high_objs.append(create_obj_from_bm("HP_Band4_Mullions", bm_b4_mullions, mat_b4_mullion))

    bm_b4_panels = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        # Clean bright matte cool grey-white composite command panels
        bm_box(bm_b4_panels, 0.80, 0.37, 0.084, cx, 1.12, 0.042, bevel_w=0.014)
        # Subtle recessed architectural shadow line
        if i % 2 == 1:
            bm_box(bm_b4_panels, 0.42, 0.20, 0.095, cx, 1.12, 0.0475, bevel_w=0.008)
    high_objs.append(create_obj_from_bm("HP_Band4_Panels", bm_b4_panels, mat_b4_panel))

    bm_b4_stencil = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        bm_box(bm_b4_stencil, 0.24, 0.020, 0.096, cx - 0.16, 0.83, 0.048)
        bm_box(bm_b4_stencil, 0.08, 0.020, 0.096, cx + 0.04, 0.83, 0.048)
    high_objs.append(create_obj_from_bm("HP_Band4_Stencil", bm_b4_stencil, mat_stencil, smooth=False))

    # =========================================================================
    # BAND 5 (v: 0.85..1.00 -> Y: +1.40..+2.00): Coffered Structural Ceiling Vaulting
    # =========================================================================
    bm_b5_beams = bmesh.new()
    for ry in (1.43, 1.70, 1.97):
        bm_box(bm_b5_beams, 4.04, 0.065, 0.115, 0.0, ry, 0.0575, bevel_w=0.010)
    for i in range(5):
        cx = -2.0 + i * 1.0
        bm_box(bm_b5_beams, 0.075, 0.58, 0.112, cx, 1.70, 0.056, bevel_w=0.010)
    high_objs.append(create_obj_from_bm("HP_Band5_CeilBeams", bm_b5_beams, mat_b3_steel))

    bm_b5_coffer = bmesh.new()
    for i in range(4):
        cx = -1.5 + i * 1.0
        for cy in (1.565, 1.835):
            bm_box(bm_b5_coffer, 0.84, 0.18, 0.044, cx, cy, 0.022, bevel_w=0.008)
            for sx in (-0.30, -0.10, 0.10, 0.30):
                bm_box(bm_b5_coffer, 0.032, 0.16, 0.064, cx + sx, cy, 0.032, bevel_w=0.004)
    high_objs.append(create_obj_from_bm("HP_Band5_Coffers", bm_b5_coffer, mat_b5_ceil))

    alb, ao, rough, metal = bake_planar_atlas(high_objs, TRIM_DIR, "trim", res=2048, ao_samples=6, ao_floor=0.34)

    # STRICT PIXEL AUDIT GATE PER BAND (Blender image Y=0 is bottom = V=0)
    RES = 2048
    bands = [
        ("Band0_Cladding", 0.00, 0.18, 0.25, 0.48),
        ("Band1_Deck",     0.18, 0.34, 0.25, 0.48),
        ("Band2_Armor",    0.34, 0.54, 0.55, 0.48),
        ("Band3_Truss",    0.54, 0.68, 0.72, 0.48),
        ("Band4_Interior", 0.68, 0.85, 0.25, 0.48),
        ("Band5_Ceiling",  0.85, 1.00, 0.62, 0.48),
    ]
    print("  [Audit:base_trim] Per-Band PBR Calibration Verification:")
    for bname, v0, v1, max_m, min_r in bands:
        y0, y1 = int(v0 * RES), int(v1 * RES)
        bm_avg = float(metal[y0:y1, :].mean())
        br_avg = float(rough[y0:y1, :].mean())
        ba_avg = float(ao[y0:y1, :].mean())
        bl_avg = float(alb[y0:y1, :, :].mean())
        print(f"    {bname:<16} v=[{v0:.2f},{v1:.2f}] | alb={bl_avg:.3f} | ao={ba_avg:.3f} | rough={br_avg:.3f} (>={min_r:.2f}) | metal={bm_avg:.3f} (<={max_m:.2f})")
        assert bm_avg <= max_m, f"{bname} metallic {bm_avg:.3f} exceeds {max_m:.2f}!"
        assert br_avg >= min_r, f"{bname} roughness {br_avg:.3f} below {min_r:.2f}!"
    print(f"Trim sheet finished in {time.time() - t0:.1f}s")


# =============================================================================
# 3. Upgraded Seamless Shared Submesh PBR Sets (`sub_carbon`, `sub_titanium`, `sub_rubber_dark`)
# =============================================================================

def build_submesh_pbr_sets():
    t0 = time.time()
    print("=" * 80)
    print("3/3 Building High-Relief Woven Kevlar (`sub_carbon`), Weathered Steel (`sub_titanium`) & Grip (`sub_rubber_dark`)")
    print("=" * 80)

    # --- A. High-Relief Woven Ballistic Kevlar / Hex-Weave (`sub_carbon_*`, 512x512) ---
    reset_scene()
    mat_kev_a = make_cc0_architectural_material(
        "KevlarStrandA",
        base_hex="#232830",
        dark_hex="#15191F",
        metallic=0.07,
        rough_min=0.72,
        rough_max=0.86,
        cc0_id="denim_fabric",
        cc0_tile=(3.5, 3.5, 3.5),
        cc0_diff_strength=0.72,
        cc0_normal_strength=0.90,
        cc0_rough_strength=0.75,
        edge_wear_rgb=(0.30, 0.34, 0.40),
        edge_wear_strength=0.16,
        edge_wear_metallic=0.10,
        rain_streak_strength=0.0,
        bump_strength=0.18,
    )
    mat_kev_b = make_cc0_architectural_material(
        "KevlarStrandB",
        base_hex="#1A1E25",
        dark_hex="#0E1116",
        metallic=0.09,
        rough_min=0.70,
        rough_max=0.84,
        cc0_id="denim_fabric",
        cc0_tile=(3.5, 3.5, 3.5),
        cc0_diff_strength=0.68,
        cc0_normal_strength=0.85,
        cc0_rough_strength=0.72,
        edge_wear_rgb=(0.28, 0.32, 0.38),
        edge_wear_strength=0.14,
        edge_wear_metallic=0.12,
        rain_streak_strength=0.0,
        bump_strength=0.16,
    )
    high_objs = []
    bm_bg = bmesh.new()
    bm_box(bm_bg, 4.2, 4.2, 0.04, 0.0, 0.0, -0.02)
    high_objs.append(create_obj_from_bm("KevBG", bm_bg, mat_kev_b, smooth=False))

    # Crisp 2x2 ballistic Kevlar twill weave tiles across 4x4m (16x16 grid = super legible weave relief!)
    bm_w1 = bmesh.new()
    bm_w2 = bmesh.new()
    N = 16
    cell = 4.0 / N
    for ix in range(N):
        for iy in range(N):
            cx = -2.0 + (ix + 0.5) * cell
            cy = -2.0 + (iy + 0.5) * cell
            parity = (ix + iy) % 2
            if parity == 0:
                bm_box(bm_w1, cell * 0.90, cell * 0.42, 0.046, cx, cy - cell * 0.22, 0.023, bevel_w=0.012)
                bm_box(bm_w1, cell * 0.90, cell * 0.42, 0.046, cx, cy + cell * 0.22, 0.023, bevel_w=0.012)
            else:
                bm_box(bm_w2, cell * 0.42, cell * 0.90, 0.046, cx - cell * 0.22, cy, 0.023, bevel_w=0.012)
                bm_box(bm_w2, cell * 0.42, cell * 0.90, 0.046, cx + cell * 0.22, cy, 0.023, bevel_w=0.012)
    high_objs.append(create_obj_from_bm("KevWarp", bm_w1, mat_kev_a, smooth=True))
    high_objs.append(create_obj_from_bm("KevWeft", bm_w2, mat_kev_b, smooth=True))
    bake_planar_atlas(high_objs, SUB_TEX_DIR, "sub_carbon", res=512, ao_samples=10, ao_floor=0.36)

    # --- B. Weathered Brushed Steel / Painted Military Armor Detail (`sub_titanium_*`, 512x512) ---
    reset_scene()
    mat_steel = make_cc0_architectural_material(
        "SubWeatheredSteel",
        base_hex="#8E96A0",
        dark_hex="#68707A",
        metallic=0.72,
        rough_min=0.38,
        rough_max=0.56,
        cc0_id="painted_metal_shutter",
        cc0_tile=(1.6, 1.6, 1.6),
        cc0_diff_strength=0.72,
        cc0_normal_strength=0.75,
        cc0_rough_strength=0.72,
        edge_wear_rgb=(0.86, 0.89, 0.92),
        edge_wear_strength=0.35,
        edge_wear_metallic=0.88,
        rain_streak_strength=0.08,
        bump_strength=0.14,
    )
    bm_st = bmesh.new()
    for ix in (-1.0, 1.0):
        for iy in (-1.0, 1.0):
            bm_box(bm_st, 1.97, 1.97, 0.06, ix, iy, 0.03, bevel_w=0.012)
            for ox in (-0.82, 0.82):
                for oy in (-0.82, 0.82):
                    bm_cyl(bm_st, 0.026, 0.072, ix + ox, iy + oy, 0.036, segs=6)
    st_objs = [create_obj_from_bm("SubSteelPanels", bm_st, mat_steel, smooth=True)]
    bake_planar_atlas(st_objs, SUB_TEX_DIR, "sub_titanium", res=512, ao_samples=8, ao_floor=0.45)

    # --- C. Stippled Matte Tactical Rubber Grip (`sub_rubber_dark_*`, 512x512) ---
    reset_scene()
    mat_rub = make_cc0_architectural_material(
        "SubStippledRubber",
        base_hex="#20242A",
        dark_hex="#13161A",
        metallic=0.04,
        rough_min=0.78,
        rough_max=0.92,
        cc0_id="rubber_tiles",
        cc0_tile=(2.8, 2.8, 2.8),
        cc0_diff_strength=0.70,
        cc0_normal_strength=0.85,
        cc0_rough_strength=0.75,
        edge_wear_strength=0.08,
        rain_streak_strength=0.0,
        bump_strength=0.22,
    )
    bm_rb = bmesh.new()
    bm_box(bm_rb, 4.1, 4.1, 0.06, 0.0, 0.0, 0.03)
    rb_objs = [create_obj_from_bm("SubRubber", bm_rb, mat_rub, smooth=False)]
    bake_planar_atlas(rb_objs, SUB_TEX_DIR, "sub_rubber_dark", res=512, ao_samples=6, ao_floor=0.55)
    print(f"Submesh PBR sets finished in {time.time() - t0:.1f}s")


def main():
    only = None
    if "--only" in sys.argv:
        only = sys.argv[sys.argv.index("--only") + 1]
    if only in (None, "bases", "concrete"):
        build_base_concrete()
    if only in (None, "bases", "deck"):
        build_base_deck()
    if only in (None, "bases", "trim"):
        build_trim_sheet()
    if only in (None, "submesh"):
        build_submesh_pbr_sets()
    print("=== build_trim_sheet.py (v19.3 STARCREST-155) COMPLETE ===")


if __name__ == "__main__":
    main()
