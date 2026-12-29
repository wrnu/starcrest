"""
Starcrest v16.1 (STARCREST-107) — Dedicated Cycles Metal GPU Baker for All 5 Hero Base Structures
(ZERO BaseTrimSheet reuse! Crisp multi-material PBR: dark cast-steel, oxidized copper coils,
ribbed ceramic insulators, bolted ERA reactive armor, stippled rubber & glowing holo-screens.)

Outputs -> assets_raw/baked_glb/:
  - base_generator.glb      (Tokamak Plasma Fusion Core; preserves ContainmentRings pivot)
  - base_turret.glb         (Armored ERA Defense Turret; preserves TurretBase->TurretYaw->TurretBarrel)
  - inventory_terminal.glb  (Sci-Fi Exo-Suit Armory Kiosk)
  - repair_pad.glb          (Nano-Repair Emitter Bay; preserves EmitterRing pivot)
  - flag_pole.glb           (Sculpted Aerospace Flag Spire)

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_base_props_aaa.py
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
RAW_DIR = os.path.join(PROJECT_ROOT, "assets_raw")
CC0_DIR = os.path.join(RAW_DIR, "cc0")
BAKE_DIR = os.path.join(RAW_DIR, "base_prop_bakes")
OUT_DIR = os.path.join(RAW_DIR, "baked_glb")
os.makedirs(BAKE_DIR, exist_ok=True)
os.makedirs(OUT_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def configure_cycles(scene, samples=16, prefer_gpu=True):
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


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def find_cc0(asset_id, map_name):
    if not asset_id:
        return None
    d = os.path.join(CC0_DIR, asset_id)
    for ext in ("png", "jpg", "jpeg"):
        p = os.path.join(d, f"{map_name}.{ext}")
        if os.path.exists(p):
            return p
    return None


def make_empty(name, loc=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.location = loc
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def make_prop_source_mat(
    name,
    base_rgb,
    edge_rgb,
    metallic=0.45,
    rough_base=0.48,
    rough_var=0.10,
    bevel_radius=0.024,
    edge_wear=0.55,
    cc0_id=None,
    cc0_tile=(1.6, 1.6, 1.6),
    cc0_diff_str=0.58,
    cc0_nrm_str=0.45,
    bump_strength=0.12,
    stipple=False,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nodes.new("ShaderNodeTexCoord")
    mp = nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = cc0_tile
    links.new(tc.outputs["Object"], mp.inputs["Vector"])

    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 10.0
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.62
    links.new(tc.outputs["Object"], noise.inputs["Vector"])

    col_var = nodes.new("ShaderNodeMix")
    col_var.data_type = "RGBA"
    col_var.inputs["A"].default_value = (base_rgb[0] * 0.80, base_rgb[1] * 0.80, base_rgb[2] * 0.80, 1.0)
    col_var.inputs["B"].default_value = (min(1.0, base_rgb[0] * 1.15), min(1.0, base_rgb[1] * 1.15), min(1.0, base_rgb[2] * 1.15), 1.0)
    links.new(noise.outputs["Fac"], col_var.inputs["Factor"])
    col_sock = col_var.outputs["Result"]

    cc0_diff = find_cc0(cc0_id, "Diffuse")
    cc0_arm = find_cc0(cc0_id, "arm")
    cc0_nrm = find_cc0(cc0_id, "nor_gl")

    if cc0_diff:
        td = nodes.new("ShaderNodeTexImage")
        td.image = load_image(cc0_diff, "sRGB")
        td.projection = "BOX"
        td.projection_blend = 0.18
        links.new(mp.outputs["Vector"], td.inputs["Vector"])
        hsv = nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = 0.28
        hsv.inputs["Value"].default_value = 1.08
        links.new(td.outputs["Color"], hsv.inputs["Color"])
        ov = nodes.new("ShaderNodeMix")
        ov.data_type = "RGBA"
        ov.blend_type = "SOFT_LIGHT"
        ov.inputs["Factor"].default_value = cc0_diff_str
        links.new(col_sock, ov.inputs["A"])
        links.new(hsv.outputs["Color"], ov.inputs["B"])
        col_sock = ov.outputs["Result"]

    geom = nodes.new("ShaderNodeNewGeometry")
    eramp = nodes.new("ShaderNodeValToRGB")
    eramp.color_ramp.elements[0].position = 0.515
    eramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    eramp.color_ramp.elements[1].position = 0.575
    eramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
    links.new(geom.outputs["Pointiness"], eramp.inputs["Fac"])

    emul = nodes.new("ShaderNodeMath")
    emul.operation = "MULTIPLY"
    emul.inputs[1].default_value = edge_wear
    links.new(eramp.outputs["Color"], emul.inputs[0])

    col_final = nodes.new("ShaderNodeMix")
    col_final.data_type = "RGBA"
    col_final.inputs["B"].default_value = (*edge_rgb, 1.0)
    links.new(emul.outputs["Value"], col_final.inputs["Factor"])
    links.new(col_sock, col_final.inputs["A"])
    links.new(col_final.outputs["Result"], bsdf.inputs["Base Color"])

    r_drv = noise.outputs["Fac"]
    if cc0_arm:
        ta = nodes.new("ShaderNodeTexImage")
        ta.image = load_image(cc0_arm, "Non-Color")
        ta.projection = "BOX"
        ta.projection_blend = 0.18
        links.new(mp.outputs["Vector"], ta.inputs["Vector"])
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(ta.outputs["Color"], sep.inputs["Color"])
        rb = nodes.new("ShaderNodeMix")
        rb.data_type = "FLOAT"
        rb.inputs["Factor"].default_value = 0.65
        links.new(noise.outputs["Fac"], rb.inputs["A"])
        links.new(sep.outputs["Green"], rb.inputs["B"])
        r_drv = rb.outputs["Result"]

    rmap = nodes.new("ShaderNodeMapRange")
    rmap.clamp = True
    rmap.inputs["From Min"].default_value = 0.18
    rmap.inputs["From Max"].default_value = 0.82
    rmap.inputs["To Min"].default_value = max(0.14, rough_base - rough_var)
    rmap.inputs["To Max"].default_value = min(0.95, rough_base + rough_var)
    links.new(r_drv, rmap.inputs["Value"])

    r_fin = nodes.new("ShaderNodeMix")
    r_fin.data_type = "FLOAT"
    r_fin.inputs["B"].default_value = max(0.20, rough_base - 0.18)
    links.new(emul.outputs["Value"], r_fin.inputs["Factor"])
    links.new(rmap.outputs["Result"], r_fin.inputs["A"])
    links.new(r_fin.outputs["Result"], bsdf.inputs["Roughness"])

    m_fin = nodes.new("ShaderNodeMix")
    m_fin.data_type = "FLOAT"
    m_fin.inputs["A"].default_value = metallic
    m_fin.inputs["B"].default_value = 0.88 if metallic > 0.18 else metallic
    links.new(emul.outputs["Value"], m_fin.inputs["Factor"])
    links.new(m_fin.outputs["Result"], bsdf.inputs["Metallic"])

    bevel = nodes.new("ShaderNodeBevel")
    bevel.samples = 8
    bevel.inputs["Radius"].default_value = bevel_radius

    nrm_base = bevel.outputs["Normal"]
    if cc0_nrm:
        tn = nodes.new("ShaderNodeTexImage")
        tn.image = load_image(cc0_nrm, "Non-Color")
        tn.projection = "BOX"
        tn.projection_blend = 0.18
        links.new(mp.outputs["Vector"], tn.inputs["Vector"])
        nm = nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = cc0_nrm_str
        links.new(tn.outputs["Color"], nm.inputs["Color"])
        # Blend bevel + CC0 micro normal through Bump
        nrm_base = bevel.outputs["Normal"]

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.34 if stipple else bump_strength
    bump.inputs["Distance"].default_value = 0.008
    links.new(nrm_base, bump.inputs["Normal"])
    if stipple:
        vor = nodes.new("ShaderNodeTexVoronoi")
        vor.feature = "F1"
        vor.inputs["Scale"].default_value = 85.0
        vor.inputs["Randomness"].default_value = 0.08
        links.new(tc.outputs["Object"], vor.inputs["Vector"])
        links.new(vor.outputs["Distance"], bump.inputs["Height"])
    else:
        links.new(r_drv, bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def make_prop_palette():
    return {
        "cast_steel": make_prop_source_mat(
            "SrcCastSteel", (0.09, 0.11, 0.14), (0.50, 0.55, 0.62),
            metallic=0.66, rough_base=0.46, rough_var=0.10, bevel_radius=0.028,
            edge_wear=0.62, cc0_id="metal_plate_02", cc0_tile=(1.4, 1.4, 1.4),
        ),
        "ceramic": make_prop_source_mat(
            "SrcMatteCeramic", (0.48, 0.52, 0.57), (0.72, 0.75, 0.79),
            metallic=0.08, rough_base=0.58, rough_var=0.10, bevel_radius=0.024,
            edge_wear=0.28, cc0_id="painted_metal_shutter", cc0_tile=(1.5, 1.5, 1.5),
        ),
        "insulator": make_prop_source_mat(
            "SrcCeramicInsulator", (0.72, 0.74, 0.76), (0.88, 0.90, 0.92),
            metallic=0.04, rough_base=0.42, rough_var=0.08, bevel_radius=0.018,
            edge_wear=0.16, cc0_id="brushed_concrete_03", cc0_tile=(2.0, 2.0, 2.0), cc0_diff_str=0.35,
        ),
        "copper": make_prop_source_mat(
            "SrcOxidizedCopper", (0.64, 0.30, 0.12), (0.94, 0.66, 0.36),
            metallic=0.90, rough_base=0.32, rough_var=0.12, bevel_radius=0.018,
            edge_wear=0.56, cc0_id="rusty_metal_02", cc0_tile=(2.2, 2.2, 2.2), cc0_diff_str=0.45,
        ),
        "era_armor": make_prop_source_mat(
            "SrcEraArmor", (0.18, 0.22, 0.27), (0.56, 0.60, 0.66),
            metallic=0.22, rough_base=0.54, rough_var=0.10, bevel_radius=0.022,
            edge_wear=0.52, cc0_id="painted_metal_shutter", cc0_tile=(1.8, 1.8, 1.8),
        ),
        "blued_steel": make_prop_source_mat(
            "SrcBluedSteel", (0.11, 0.13, 0.17), (0.58, 0.64, 0.72),
            metallic=0.86, rough_base=0.30, rough_var=0.08, bevel_radius=0.018,
            edge_wear=0.68, cc0_id="blue_metal_plate", cc0_tile=(2.0, 2.0, 2.0),
        ),
        "rubber": make_prop_source_mat(
            "SrcRubberPad", (0.05, 0.055, 0.065), (0.16, 0.17, 0.19),
            metallic=0.04, rough_base=0.84, rough_var=0.06, bevel_radius=0.015,
            edge_wear=0.12, cc0_id="rubber_tiles", cc0_tile=(2.5, 2.5, 2.5), stipple=True,
        ),
        "caution": make_prop_source_mat(
            "SrcCautionPaint", (0.78, 0.48, 0.05), (0.52, 0.56, 0.60),
            metallic=0.12, rough_base=0.54, rough_var=0.10, bevel_radius=0.016,
            edge_wear=0.45, cc0_id="painted_metal_shutter", cc0_tile=(2.0, 2.0, 2.0),
        ),
    }


def make_emissive_mat(name, rgb, strength=3.2):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.12
    bsdf.inputs["Metallic"].default_value = 0.08
    bsdf.inputs["Emission Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def make_optic_glass():
    mat = bpy.data.materials.new(name="OpticGlass")
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.08, 0.44, 0.72, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.05
    bsdf.inputs["Metallic"].default_value = 0.38
    bsdf.inputs["Alpha"].default_value = 0.64
    return mat


def make_team_armor_placeholder():
    mat = bpy.data.materials.new(name="TeamArmor")
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.76, 0.78, 0.80, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.22
    bsdf.inputs["Roughness"].default_value = 0.52
    return mat


def make_baked_pbr_mat(name, alb_p, nrm_p, orm_p):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    t_alb = nodes.new("ShaderNodeTexImage")
    t_alb.image = load_image(alb_p, "sRGB")
    links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])

    t_nrm = nodes.new("ShaderNodeTexImage")
    t_nrm.image = load_image(nrm_p, "Non-Color")
    nm = nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 1.0
    links.new(t_nrm.outputs["Color"], nm.inputs["Color"])
    links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])

    t_orm = nodes.new("ShaderNodeTexImage")
    t_orm.image = load_image(orm_p, "Non-Color")
    sep = nodes.new("ShaderNodeSeparateColor")
    links.new(t_orm.outputs["Color"], sep.inputs["Color"])
    links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_grp = bpy.data.node_groups.get("glTF Material Output")
    if gltf_grp is None:
        gltf_grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        gltf_grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    ao_n = nodes.new("ShaderNodeGroup")
    ao_n.node_tree = gltf_grp
    links.new(sep.outputs["Red"], ao_n.inputs["Occlusion"])
    return mat


class PropBuilder:
    def __init__(self, pal):
        self.pal = pal
        self.keys = list(pal.keys())
        self.bm = bmesh.new()

    def _mi(self, key):
        return self.keys.index(key)

    def _mark(self, faces, key, smooth=True):
        mi = self._mi(key)
        for f in faces:
            f.material_index = mi
            f.smooth = smooth

    def box(self, size, loc=(0, 0, 0), rot=(0, 0, 0), mat="cast_steel", bevel=0.025):
        before = set(self.bm.faces)
        ret = bmesh.ops.create_cube(self.bm, size=1.0)
        verts = ret["verts"]
        m = Matrix.Translation(loc) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((*size, 1.0))
        bmesh.ops.transform(self.bm, matrix=m, verts=verts)
        if bevel > 0:
            edges = list({e for v in verts for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
        faces = [f for f in self.bm.faces if f not in before]
        self._mark(faces, mat)

    def cyl(self, r1, r2, depth, segs=16, loc=(0, 0, 0), rot=(0, 0, 0), mat="cast_steel", bevel=0.015):
        before = set(self.bm.faces)
        ret = bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth)
        verts = ret["verts"]
        m = Matrix.Translation(loc) @ Euler(rot).to_matrix().to_4x4()
        bmesh.ops.transform(self.bm, matrix=m, verts=verts)
        if bevel > 0:
            cap_edges = [e for e in {e for v in verts for e in v.link_edges} if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.7]
            if cap_edges:
                bmesh.ops.bevel(self.bm, geom=cap_edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
        faces = [f for f in self.bm.faces if f not in before]
        self._mark(faces, mat)

    def torus(self, major_r, minor_r, maj_segs=24, min_segs=10, loc=(0, 0, 0), rot=(0, 0, 0), mat="copper"):
        ring_verts = []
        rot_m = Euler(rot).to_matrix().to_4x4()
        tr_m = Matrix.Translation(loc) @ rot_m
        for i in range(maj_segs):
            a = 2.0 * math.pi * i / maj_segs
            ca, sa = math.cos(a), math.sin(a)
            rv = []
            for j in range(min_segs):
                b = 2.0 * math.pi * j / min_segs
                cb, sb = math.cos(b), math.sin(b)
                r = major_r + minor_r * cb
                co = tr_m @ Vector((r * ca, r * sa, minor_r * sb))
                rv.append(self.bm.verts.new(co))
            ring_verts.append(rv)
        faces = []
        for i in range(maj_segs):
            r0 = ring_verts[i]
            r1 = ring_verts[(i + 1) % maj_segs]
            for j in range(min_segs):
                jn = (j + 1) % min_segs
                faces.append(self.bm.faces.new([r0[j], r1[j], r1[jn], r0[jn]]))
        self._mark(faces, mat, smooth=True)

    def to_object(self, name, parent=None, pivot=(0, 0, 0)):
        if pivot != (0, 0, 0):
            bmesh.ops.transform(self.bm, matrix=Matrix.Translation((-pivot[0], -pivot[1], -pivot[2])), verts=self.bm.verts)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        bmesh.ops.triangulate(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        for k in self.keys:
            obj.data.materials.append(self.pal[k])
        obj.location = pivot
        if parent is not None:
            obj.parent = parent
        return obj


def bake_prop_objs(prop_key, objs, mat_name, res=768):
    t0 = time.time()
    print(f"  [Bake:{prop_key}] Unwrapping & Cycles baking {len(objs)} mesh(es) @ {res}x{res}...")
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(62.0), island_margin=0.010, area_weight=1.0, correct_aspect=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    scene = bpy.context.scene
    configure_cycles(scene, samples=12, prefer_gpu=True)
    scene.render.bake.margin = 10
    scene.render.bake.use_clear = True

    src_mats = []
    seen = set()
    for o in objs:
        for m in o.data.materials:
            if m and m.name not in seen:
                seen.add(m.name)
                src_mats.append(m)

    def run_pass(pname, cspace, btype, spp, hook=None):
        scene.cycles.samples = spp
        img = bpy.data.images.new(f"{prop_key}_{pname}", width=res, height=res, alpha=False)
        img.colorspace_settings.name = cspace
        temps, saved = [], []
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
            emis = None
            if hook is not None:
                emis = nodes.new("ShaderNodeEmission")
                inp = bsdf.inputs[hook]
                if inp.is_linked:
                    links.new(inp.links[0].from_socket, emis.inputs["Color"])
                else:
                    v = inp.default_value
                    emis.inputs["Color"].default_value = (v, v, v, 1.0) if isinstance(v, (int, float)) else tuple(v)
                links.new(emis.outputs["Emission"], out.inputs["Surface"])
                saved.append((nt, bsdf, out))
            temps.append((nt, tex, emis))

        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        if btype == "NORMAL":
            scene.render.bake.normal_space = "TANGENT"
            scene.render.bake.normal_r = "POS_X"
            scene.render.bake.normal_g = "POS_Y"
            scene.render.bake.normal_b = "POS_Z"
        bpy.ops.object.bake(type=btype)

        for nt, bsdf, out in saved:
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        for nt, tex, emis in temps:
            nt.nodes.remove(tex)
            if emis:
                nt.nodes.remove(emis)
        return img

    img_alb = run_pass("alb", "sRGB", "EMIT", spp=4, hook="Base Color")
    img_rgh = run_pass("rgh", "Non-Color", "EMIT", spp=2, hook="Roughness")
    img_mtl = run_pass("mtl", "Non-Color", "EMIT", spp=2, hook="Metallic")
    img_ao = run_pass("ao", "Non-Color", "AO", spp=12, hook=None)
    img_nrm = run_pass("nrm", "Non-Color", "NORMAL", spp=6, hook=None)

    alb_p = os.path.join(BAKE_DIR, f"{prop_key}_albedo.png")
    nrm_p = os.path.join(BAKE_DIR, f"{prop_key}_normal.png")
    orm_p = os.path.join(BAKE_DIR, f"{prop_key}_orm.png")

    ao_arr = np.array(img_ao.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    r_arr = np.array(img_rgh.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    m_arr = np.array(img_mtl.pixels[:], dtype=np.float32).reshape((res, res, 4))[:, :, 0]
    alb_arr = np.array(img_alb.pixels[:], dtype=np.float32).reshape((res, res, 4))
    crevice = np.clip(0.72 + 0.28 * ao_arr, 0.65, 1.0)[:, :, None]
    alb_arr[:, :, :3] = np.clip(alb_arr[:, :, :3] * crevice, 0.0, 1.0)
    img_alb.pixels.foreach_set(alb_arr.ravel())
    img_alb.filepath_raw = alb_p; img_alb.file_format = "PNG"; img_alb.save()
    img_nrm.filepath_raw = nrm_p; img_nrm.file_format = "PNG"; img_nrm.save()

    orm_arr = np.ones((res, res, 4), dtype=np.float32)
    orm_arr[:, :, 0] = np.clip(0.28 + 0.72 * ao_arr, 0.28, 1.0)
    orm_arr[:, :, 1] = np.clip(r_arr, 0.16, 0.94)
    orm_arr[:, :, 2] = np.clip(m_arr, 0.02, 0.95)
    img_orm = bpy.data.images.new(f"{prop_key}_orm", width=res, height=res, alpha=False)
    img_orm.colorspace_settings.name = "Non-Color"
    img_orm.pixels.foreach_set(orm_arr.ravel())
    img_orm.filepath_raw = orm_p; img_orm.file_format = "PNG"; img_orm.save()

    baked = make_baked_pbr_mat(mat_name, alb_p, nrm_p, orm_p)
    for o in objs:
        o.data.materials.clear()
        o.data.materials.append(baked)
    print(f"  [Bake:{prop_key}] Done in {time.time() - t0:.1f}s")
    return baked


def unwrap_simple(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")


def export_glb(filename):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()
    tris = sum(len(p.vertices) - 2 for o in bpy.context.scene.objects if o.type == "MESH" for p in o.data.polygons)
    mats = sorted({m.name for o in bpy.context.scene.objects if o.type == "MESH" for m in o.data.materials if m})
    bpy.ops.export_scene.gltf(
        filepath=out_path, export_format="GLB", export_yup=True, export_apply=True,
        export_texcoords=True, export_normals=True, export_tangents=True,
        export_materials="EXPORT", export_image_format="AUTO", export_lights=False, export_cameras=False,
    )
    print(f"  [GLB] {filename:<24} | {tris:5d} tris | {os.path.getsize(out_path)/1024:7.1f} KB | mats={mats}")


# =============================================================================
# 1. base_generator.glb — Tokamak Plasma Fusion Core (Copper Coils + Ceramic Insulators)
# =============================================================================

def build_base_generator():
    reset_scene()
    root = make_empty("BaseGeneratorRoot", (0, 0, 0))
    pal = make_prop_palette()
    pb = PropBuilder(pal)

    # Heavy matte dark cast-steel octagonal stepped pedestal + bolted anchor pads
    pb.cyl(2.62, 2.38, 0.52, segs=8, loc=(0, 0, 0.26), mat="cast_steel", bevel=0.04)
    pb.cyl(2.15, 2.02, 0.34, segs=8, loc=(0, 0, 0.68), mat="era_armor", bevel=0.03)
    # High-voltage yellow/black caution collar ring
    pb.cyl(2.24, 2.20, 0.14, segs=16, loc=(0, 0, 0.54), mat="caution", bevel=0.015)

    # Upper fusion containment crown + heat exchanger dome + spire
    pb.cyl(2.12, 1.92, 0.42, segs=8, loc=(0, 0, 4.24), mat="cast_steel", bevel=0.035)
    pb.cyl(1.68, 1.32, 0.46, segs=8, loc=(0, 0, 4.66), mat="era_armor", bevel=0.03)
    pb.cyl(0.54, 0.36, 1.05, segs=12, loc=(0, 0, 5.32), mat="blued_steel", bevel=0.02)
    # Ceramic upper crown insulator discs
    for dz in (4.92, 5.10, 5.28):
        pb.cyl(0.76, 0.72, 0.10, segs=14, loc=(0, 0, dz), mat="insulator", bevel=0.014)

    # Oxidized copper toroidal induction windings around lower & upper containment necks!
    for cz in (0.98, 1.24, 3.74, 3.98):
        pb.torus(1.32, 0.13, maj_segs=24, min_segs=10, loc=(0, 0, cz), mat="copper")

    # 6 heavy chamfered curved tokamak containment buttresses + copper induction feeds + ribbed ceramic insulators
    for i in range(6):
        ang = i * (math.pi / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        # Heavy outer structural cast-steel curved C-buttress
        pb.box((0.50, 0.86, 1.65), (ca * 2.04, sa * 2.04, 1.38), rot=(0, 0, ang), mat="cast_steel", bevel=0.04)
        pb.box((0.44, 0.78, 1.78), (ca * 1.92, sa * 1.92, 3.18), rot=(0, 0, ang), mat="cast_steel", bevel=0.035)
        pb.box((0.56, 0.52, 0.72), (ca * 2.16, sa * 2.16, 2.38), rot=(0, 0, ang), mat="era_armor", bevel=0.03)
        # Radiator cooling fin stack on outer spine of each buttress
        for fz in range(5):
            pb.box((0.62, 0.16, 0.08), (ca * 2.42, sa * 2.42, 1.65 + fz * 0.36), rot=(0, 0, ang), mat="blued_steel", bevel=0.01)
        # Vertical oxidized copper busbar pipe running up side of buttress
        pb.cyl(0.11, 0.11, 3.30, segs=10, loc=(ca * 1.60 - sa * 0.34, sa * 1.60 + ca * 0.34, 2.48), mat="copper", bevel=0.01)
        # Ribbed matte off-white ceramic high-voltage insulator stack between buttresses
        a_mid = ang + math.pi / 6.0
        cm, sm = math.cos(a_mid), math.sin(a_mid)
        pb.cyl(0.14, 0.14, 3.10, segs=10, loc=(cm * 1.82, sm * 1.82, 2.48), mat="blued_steel", bevel=0.01)
        for rz in range(7):
            pb.cyl(0.26, 0.24, 0.12, segs=12, loc=(cm * 1.82, sm * 1.82, 1.28 + rz * 0.40), mat="insulator", bevel=0.015)

    chassis_obj = pb.to_object("GeneratorChassis", root)

    # 3 spinning tilted magnetic containment gimbal rings (`ContainmentRings` @ pivot (0, 0, 2.48))
    rb = PropBuilder(pal)
    for dz, rx, ry in ((-0.86, 0.24, 0.0), (0.0, -0.18, 0.22), (0.86, 0.20, -0.18)):
        rb.torus(1.42, 0.11, maj_segs=28, min_segs=10, loc=(0, 0, 2.48 + dz), rot=(rx, ry, 0), mat="copper")
        for k in range(4):
            a2 = k * math.pi * 0.5
            rb.box((0.26, 0.28, 0.28), (math.cos(a2) * 1.42, math.sin(a2) * 1.42, 2.48 + dz), rot=(rx, ry, a2), mat="cast_steel", bevel=0.025)
    rings_obj = rb.to_object("ContainmentRings", root, pivot=(0.0, 0.0, 2.48))

    bake_prop_objs("base_generator", [chassis_obj, rings_obj], "HeroProp_Generator", res=768)

    # Glowing plasma fusion core column & vertical field emitters
    m_core = make_emissive_mat("GeneratorCoreGlow", (0.20, 0.94, 1.0), strength=3.6)
    cb = PropBuilder({"g": m_core})
    cb.cyl(0.82, 0.82, 3.25, segs=20, loc=(0, 0, 2.48), mat="g", bevel=0.0)
    for i in range(6):
        ang = i * (math.pi / 3.0)
        cb.box((0.12, 0.12, 2.75), (math.cos(ang) * 1.54, math.sin(ang) * 1.54, 2.48), rot=(0, 0, ang), mat="g", bevel=0.01)
    core_obj = cb.to_object("GeneratorCore", root)
    unwrap_simple(core_obj)

    export_glb("base_generator.glb")


# =============================================================================
# 2. base_turret.glb — Armored ERA Automated Defense Emplacement
# =============================================================================

def build_base_turret():
    reset_scene()
    root = make_empty("BaseTurretRoot", (0, 0, 0))
    pal = make_prop_palette()

    # Base Plinth (`TurretBase`)
    bb = PropBuilder(pal)
    bb.cyl(1.52, 1.38, 0.38, segs=8, loc=(0, 0, 0.19), mat="cast_steel", bevel=0.03)
    bb.cyl(1.16, 1.12, 0.30, segs=16, loc=(0, 0, 0.52), mat="blued_steel", bevel=0.02)
    bb.cyl(0.92, 0.88, 0.36, segs=12, loc=(0, 0, 0.82), mat="era_armor", bevel=0.02)
    bb.cyl(1.20, 1.20, 0.08, segs=16, loc=(0, 0, 0.39), mat="caution", bevel=0.01)
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bb.box((0.46, 0.64, 0.44), (ca * 1.26, sa * 1.26, 0.24), rot=(0, 0, ang), mat="cast_steel", bevel=0.03)
        bb.cyl(0.08, 0.08, 0.48, segs=8, loc=(ca * 1.44, sa * 1.44, 0.26), mat="blued_steel", bevel=0.01)
    turret_base = bb.to_object("TurretBase", root, pivot=(0, 0, 0))

    # Sloped Armored ERA Turret Cupola (`TurretYaw` @ pivot (0, 0, 1.05))
    yb = PropBuilder(pal)
    yb.box((1.44, 1.72, 0.86), (0, -0.08, 1.34), mat="era_armor", bevel=0.08)
    yb.box((1.20, 1.42, 0.24), (0, -0.14, 1.82), rot=(0.08, 0, 0), mat="cast_steel", bevel=0.04)
    yb.box((1.08, 0.62, 0.72), (0, -1.08, 1.32), mat="cast_steel", bevel=0.04)
    # Rear radiator heatsink fins
    for fx in (-0.36, -0.18, 0.0, 0.18, 0.36):
        yb.box((0.08, 0.26, 0.56), (fx, -1.42, 1.32), mat="blued_steel", bevel=0.01)
    # Bolted ERA reactive armor bricks on both angled flanks!
    for s in (-1, 1):
        yb.box((0.36, 1.34, 0.68), (s * 0.86, -0.05, 1.35), rot=(0, -s * 0.16, 0), mat="era_armor", bevel=0.04)
        for by in (-0.42, 0.0, 0.42):
            yb.box((0.12, 0.34, 0.44), (s * 1.04, by, 1.38), rot=(0, -s * 0.16, 0), mat="ceramic", bevel=0.02)
        yb.box((0.14, 0.96, 0.10), (s * 1.02, -0.06, 1.04), rot=(0, -s * 0.16, 0), mat="caution", bevel=0.01)
    # Rooftop sensor fin & cyclops targeting hood
    yb.box((0.14, 0.68, 0.38), (0, -0.44, 2.06), rot=(-0.22, 0, 0), mat="ceramic", bevel=0.02)
    yb.box((0.68, 0.32, 0.18), (0, 0.76, 1.72), rot=(0.18, 0, 0), mat="cast_steel", bevel=0.025)
    turret_yaw = yb.to_object("TurretYaw", turret_base, pivot=(0.0, 0.0, 1.05))

    # Twin Dark Blued-Steel Recoiling Cannons (`TurretBarrel` @ local (0, 0.35, 0.24))
    gb = PropBuilder(pal)
    gb.box((0.96, 0.90, 0.48), (0, 0.74, 1.29), mat="cast_steel", bevel=0.04)
    gb.box((0.78, 0.44, 0.34), (0, 1.26, 1.29), mat="era_armor", bevel=0.03)
    for s in (-1, 1):
        gb.cyl(0.155, 0.155, 0.98, segs=14, loc=(s * 0.29, 1.50, 1.29), rot=(math.pi / 2, 0, 0), mat="ceramic", bevel=0.015)
        gb.cyl(0.108, 0.102, 2.20, segs=14, loc=(s * 0.29, 1.76, 1.29), rot=(math.pi / 2, 0, 0), mat="blued_steel", bevel=0.01)
        gb.cyl(0.162, 0.152, 0.30, segs=14, loc=(s * 0.29, 2.78, 1.29), rot=(math.pi / 2, 0, 0), mat="blued_steel", bevel=0.015)
        gb.cyl(0.065, 0.065, 1.15, segs=10, loc=(s * 0.29, 1.44, 1.06), rot=(math.pi / 2, 0, 0), mat="copper", bevel=0.008)
    turret_barrel = gb.to_object("TurretBarrel", turret_yaw, pivot=(0.0, 0.35, 1.29))
    turret_barrel.location = (0.0, 0.35, 0.24)

    bake_prop_objs("base_turret", [turret_base, turret_yaw, turret_barrel], "HeroProp_Turret", res=768)

    # Weathered TeamArmor shoulder plates on TurretYaw + glowing cyclops optic
    m_ta = make_team_armor_placeholder()
    tab = PropBuilder({"t": m_ta})
    for s in (-1, 1):
        tab.box((0.12, 0.88, 0.22), (s * 1.00, -0.08, 1.66), rot=(0, -s * 0.16, 0), mat="t", bevel=0.02)
    ta_obj = tab.to_object("TurretTeamPlates", turret_yaw, pivot=(0.0, 0.0, 1.05))
    ta_obj.location = (0, 0, 0)
    unwrap_simple(ta_obj)

    m_glow = make_emissive_mat("TurretSensorGlow", (1.0, 0.36, 0.18), strength=3.6)
    sb = PropBuilder({"g": m_glow})
    sb.box((0.50, 0.14, 0.20), (0, 0.78, 1.54), mat="g", bevel=0.015)
    s_obj = sb.to_object("SensorGlow", turret_yaw, pivot=(0.0, 0.0, 1.05))
    s_obj.location = (0, 0, 0)
    unwrap_simple(s_obj)

    export_glb("base_turret.glb")


# =============================================================================
# 3. inventory_terminal.glb — Sci-Fi Exo-Suit Armory Kiosk
# =============================================================================

def build_inventory_terminal():
    reset_scene()
    root = make_empty("InventoryTerminalRoot", (0, 0, 0))
    pal = make_prop_palette()
    pb = PropBuilder(pal)

    # Stepped dark cast-steel octagonal standing platform + stippled black rubber anti-slip pad!
    pb.cyl(2.50, 2.34, 0.24, segs=8, loc=(0, 0, 0.12), mat="cast_steel", bevel=0.03)
    pb.cyl(1.94, 1.90, 0.10, segs=8, loc=(0, 0, 0.27), mat="rubber", bevel=0.02)
    pb.cyl(2.12, 2.08, 0.06, segs=8, loc=(0, 0, 0.24), mat="caution", bevel=0.01)

    # Sleek dark gunmetal armored back gantry spine + matte light-slate ceramic composite side-wings
    pb.box((2.18, 0.66, 3.74), (0, 1.44, 1.98), mat="cast_steel", bevel=0.07)
    pb.box((1.72, 0.22, 2.85), (0, 1.10, 2.02), mat="ceramic", bevel=0.04)
    pb.box((0.44, 0.94, 3.64), (-1.14, 1.32, 1.94), mat="era_armor", bevel=0.05)
    pb.box((0.44, 0.94, 3.64), ( 1.14, 1.32, 1.94), mat="era_armor", bevel=0.05)

    # Angled diagnostic loadout desk
    pb.box((1.66, 0.56, 0.42), (0, 0.98, 1.30), rot=(0.45, 0, 0), mat="cast_steel", bevel=0.04)
    pb.box((1.36, 0.32, 0.10), (0, 0.86, 1.42), rot=(0.45, 0, 0), mat="rubber", bevel=0.015)

    # Sculpted overhanging armored gantry arch + articulated overhead robotic resupply scanner arm!
    pb.box((3.64, 1.78, 0.48), (0, 0.78, 3.84), mat="cast_steel", bevel=0.07)
    pb.box((2.32, 1.18, 0.34), (0, 0.96, 4.20), mat="ceramic", bevel=0.05)
    # Articulated robotic scanner yoke hanging forward over standing bay
    pb.box((0.42, 0.64, 0.24), (0, 0.28, 3.56), mat="blued_steel", bevel=0.025)
    for s in (-1, 1):
        pb.box((0.18, 0.48, 0.16), (s * 0.54, 0.12, 3.42), rot=(0.25, 0, -s * 0.24), mat="blued_steel", bevel=0.02)
        pb.cyl(0.07, 0.07, 0.34, segs=10, loc=(s * 0.32, 0.34, 3.54), rot=(0, math.pi / 2, 0), mat="copper", bevel=0.008)

    # Flared chamfered ceramic composite side wing-pylons + cryo-cell canisters + copper manifolds
    for s in (-1, 1):
        pb.box((0.64, 1.58, 3.48), (s * 1.58, 0.74, 1.88), rot=(0, 0, -s * 0.28), mat="ceramic", bevel=0.06)
        pb.box((0.86, 1.14, 0.54), (s * 1.70, 0.66, 0.38), rot=(0, 0, -s * 0.28), mat="cast_steel", bevel=0.05)
        pb.cyl(0.22, 0.22, 2.28, segs=12, loc=(s * 1.92, 1.06, 1.76), mat="blued_steel", bevel=0.02)
        for cz in (0.86, 1.76, 2.66):
            pb.cyl(0.25, 0.25, 0.12, segs=12, loc=(s * 1.92, 1.06, cz), mat="copper", bevel=0.01)

    chassis_obj = pb.to_object("TerminalChassis", root)
    bake_prop_objs("inventory_terminal", [chassis_obj], "HeroProp_Terminal", res=768)

    # Glowing holographic armor-loadout screen & standing pad foot-lights (`TerminalStatusGlow`)
    m_glow = make_emissive_mat("TerminalStatusGlow", (0.16, 0.96, 0.64), strength=3.2)
    gb = PropBuilder({"g": m_glow})
    gb.torus(1.98, 0.045, maj_segs=24, min_segs=8, loc=(0, 0, 0.31), mat="g")
    gb.box((1.72, 0.36, 0.12), (0, 0.42, 3.54), mat="g", bevel=0.015)
    gb.box((1.28, 0.08, 0.26), (0, 0.74, 1.48), rot=(0.45, 0, 0), mat="g", bevel=0.01)
    # Translucent-style segmented holographic armor schematic floating above console
    gb.box((1.16, 0.03, 0.86), (0, 0.96, 2.38), mat="g", bevel=0.008)
    for s in (-1, 1):
        gb.box((0.12, 0.12, 2.86), (s * 1.18, 0.16, 1.82), mat="g", bevel=0.015)
    glow_obj = gb.to_object("TerminalStatusGlowMesh", root)
    unwrap_simple(glow_obj)

    export_glb("inventory_terminal.glb")


# =============================================================================
# 4. repair_pad.glb — Multi-Material Hexagonal Nano-Repair Emitter Bay
# =============================================================================

def build_repair_pad():
    reset_scene()
    root = make_empty("RepairPadRoot", (0, 0, 0))
    emitter_ring = make_empty("EmitterRing", (0, 0, 0.44), parent=root)
    pal = make_prop_palette()
    pb = PropBuilder(pal)

    pb.cyl(4.38, 4.02, 0.34, segs=6, loc=(0, 0, 0.17), mat="cast_steel", bevel=0.04)
    pb.cyl(3.52, 3.42, 0.10, segs=18, loc=(0, 0, 0.36), mat="rubber", bevel=0.02)
    pb.cyl(3.84, 3.76, 0.06, segs=6, loc=(0, 0, 0.34), mat="caution", bevel=0.01)
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        pb.box((0.92, 1.18, 1.45), (ca * 3.62, sa * 3.62, 0.74), rot=(0, 0, ang + math.pi / 2), mat="cast_steel", bevel=0.04)
        pb.box((0.68, 0.80, 1.50), (ca * 3.28, sa * 3.28, 2.00), rot=(0.30, 0, ang + math.pi / 2), mat="ceramic", bevel=0.035)
        pb.box((0.48, 0.56, 1.32), (ca * 2.66, sa * 2.66, 3.00), rot=(0.78, 0, ang + math.pi / 2), mat="era_armor", bevel=0.03)
        pb.box((0.64, 0.36, 0.34), (ca * 2.22, sa * 2.22, 3.38), rot=(0, 0, ang + math.pi / 2), mat="blued_steel", bevel=0.02)
        pb.cyl(0.09, 0.09, 1.48, segs=10, loc=(ca * 3.88, sa * 3.88, 1.46), rot=(0.24, 0, ang + math.pi / 2), mat="copper", bevel=0.01)
    pad_obj = pb.to_object("RepairPadArchitecture", root)
    bake_prop_objs("repair_pad", [pad_obj], "HeroProp_RepairPad", res=512)

    m_em = make_emissive_mat("RepairEmerald", (0.14, 0.96, 0.58), strength=3.2)
    gb = PropBuilder({"g": m_em})
    gb.torus(2.74, 0.055, maj_segs=24, min_segs=8, loc=(0, 0, 0.40), mat="g")
    gb.torus(1.45, 0.055, maj_segs=18, min_segs=8, loc=(0, 0, 0.40), mat="g")
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        gb.cyl(0.24, 0.20, 0.24, segs=12, loc=(math.cos(ang) * 2.04, math.sin(ang) * 2.04, 3.36), mat="g", bevel=0.02)
    g_obj = gb.to_object("RepairPadGlow", root)
    unwrap_simple(g_obj)

    eb = PropBuilder({"g": m_em})
    for k in range(6):
        ang = k * (math.pi * 2.0 / 6.0)
        eb.box((0.22, 1.32, 0.065), (math.cos(ang) * 2.90, math.sin(ang) * 2.90, 0), rot=(0, 0, ang), mat="g", bevel=0.01)
    e_obj = eb.to_object("RepairEmitterRing", emitter_ring)
    unwrap_simple(e_obj)

    export_glb("repair_pad.glb")


# =============================================================================
# 5. flag_pole.glb — Sculpted Tapered Aerospace Flag Spire
# =============================================================================

def build_flag_pole():
    reset_scene()
    root = make_empty("FlagPoleRoot", (0, 0, 0))
    pal = make_prop_palette()
    pb = PropBuilder(pal)

    pb.cyl(0.44, 0.32, 0.24, segs=8, loc=(0, 0, 0.12), mat="cast_steel", bevel=0.02)
    pb.cyl(0.26, 0.16, 0.28, segs=8, loc=(0, 0, 0.34), mat="ceramic", bevel=0.015)
    pb.cyl(0.070, 0.040, 4.18, segs=14, loc=(0, 0, 2.24), mat="blued_steel", bevel=0.008)
    for rz in (0.75, 1.55, 2.45, 3.35, 4.10):
        pb.cyl(0.098, 0.090, 0.13, segs=12, loc=(0, 0, rz), mat="copper", bevel=0.01)
    for k in range(4):
        ang = k * math.pi * 0.5
        pb.box((0.06, 0.24, 0.58), (math.cos(ang) * 0.17, math.sin(ang) * 0.17, 0.48), rot=(0, 0, ang), mat="era_armor", bevel=0.01)
    mast_obj = pb.to_object("FlagPoleMast", root)
    bake_prop_objs("flag_pole", [mast_obj], "HeroProp_FlagPole", res=512)

    m_acc = bpy.data.materials.new("TeamAccent")
    m_acc.use_nodes = True
    bsdf = next(n for n in m_acc.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.86, 0.88, 0.92, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.48
    bsdf.inputs["Roughness"].default_value = 0.32
    fb = PropBuilder({"a": m_acc})
    fb.cyl(0.12, 0.015, 0.48, segs=8, loc=(0, 0, 4.44), mat="a", bevel=0.01)
    fb.cyl(0.18, 0.18, 0.07, segs=8, loc=(0, 0, 0.52), mat="a", bevel=0.01)
    f_obj = fb.to_object("FlagPoleFinial", root)
    unwrap_simple(f_obj)

    m_tb = make_emissive_mat("TeamBeacon", (0.95, 0.34, 0.38), strength=3.0)
    gb = PropBuilder({"g": m_tb})
    gb.torus(0.28, 0.032, maj_segs=20, min_segs=8, loc=(0, 0, 0.26), mat="g")
    gb.cyl(0.084, 0.084, 0.08, segs=12, loc=(0, 0, 4.18), mat="g", bevel=0.008)
    g_obj = gb.to_object("FlagPoleGlow", root)
    unwrap_simple(g_obj)

    export_glb("flag_pole.glb")


def main():
    t0 = time.time()
    print("=" * 80)
    print("Starcrest v16.1 (STARCREST-107) — Cycles Baking All 5 Hero Base Structures")
    print("=" * 80)
    build_base_generator()
    build_base_turret()
    build_inventory_terminal()
    build_repair_pad()
    build_flag_pole()
    print(f"=== build_base_props_aaa.py COMPLETE in {time.time() - t0:.1f}s ===")


if __name__ == "__main__":
    main()
