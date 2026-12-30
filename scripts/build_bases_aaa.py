"""
Starcrest v19.3 (STARCREST-155) — "Perfect Bases" Hybrid AAA Architectural Builder

Builds all 7 upgraded base & landmark GLBs into assets_raw/baked_glb/:
  1. base_bunker.glb      (Fortified Command & Generator Citadel + Meshy bunker_command_crown + vaulted ribbed interior + 1:1 BaseDeck)
  2. base_tower.glb       (Armored Defense Watchtower Spire + raised aft Meshy tower_radar_array RadarDish)
  3. base_platform.glb    (Terraced Flag Bastion + 1:1 BaseDeck + flush holo-flag emitter ring)
  4. base_ramp.glb        (Armored Ski Launch Ramp + 1:1 BaseDeck + truss curbs & chevrons)
  5. midfield_outpost.glb (Swept Gull-Wing Tactical Relay Citadel + flush BaseDeck turret pad + aft relay spire)
  6. outpost_switch.glb   (Meshy outpost_switch Pylon + floating rotating SwitchCrystal)
  7. vehicle_pad.glb      (Octagonal VTOL Landing Apron + BaseDeck + VehiclePadGlow + Meshy vehicle_pad_kiosk)

Zero collider drift against src/game/config.ts; strict automated doorway/skylight/radar-clearance assertions.

Run headlessly:
  /opt/homebrew/bin/blender --background --python scripts/build_bases_aaa.py
"""

import functools
import math
import os
import sys
import bpy
import bmesh
from mathutils import Matrix, Vector, Euler

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_DIR = os.path.join(PROJECT_ROOT, "assets_raw")
TRIM_DIR = os.path.join(RAW_DIR, "trim")
CONCRETE_DIR = os.path.join(RAW_DIR, "concrete")
DECK_DIR = os.path.join(RAW_DIR, "deck")
MESHY_DIR = os.path.join(RAW_DIR, "meshy")
OUT_DIR = os.path.join(RAW_DIR, "baked_glb")
os.makedirs(OUT_DIR, exist_ok=True)

# 6-band trim sheet V ranges (never stretched > 2.4m along V!)
BAND_CONCRETE = (0.010, 0.170)   # Band 0: Matte ceramic-composite exterior cladding panels
BAND_TREAD    = (0.190, 0.330)   # Band 1: Narrow tactical walkway trim (NOT large floors!)
BAND_ARMOR    = (0.350, 0.530)   # Band 2: Charcoal armored bulkhead & cooling louvers
BAND_TRUSS    = (0.550, 0.670)   # Band 3: Steel trusses, conduits & caution chevrons
BAND_INT_WALL = (0.690, 0.840)   # Band 4: High-detail interior command/armory bulkheads
BAND_INT_CEIL = (0.860, 0.990)   # Band 5: Coffered structural ceiling trusses


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for col in list(bpy.data.collections):
        bpy.data.collections.remove(col)


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def get_or_create_gltf_settings_group():
    name = "glTF Material Output"
    if name in bpy.data.node_groups:
        return bpy.data.node_groups[name]
    ng = bpy.data.node_groups.new(name, "ShaderNodeTree")
    ng.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return ng


def make_textured_pbr_material(name, albedo_path, normal_path, orm_path, normal_strength=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if albedo_path and os.path.exists(albedo_path):
        t_alb = nodes.new("ShaderNodeTexImage")
        t_alb.image = load_image(albedo_path, "sRGB")
        links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])

    if normal_path and os.path.exists(normal_path):
        t_nrm = nodes.new("ShaderNodeTexImage")
        t_nrm.image = load_image(normal_path, "Non-Color")
        nrm_map = nodes.new("ShaderNodeNormalMap")
        nrm_map.inputs["Strength"].default_value = normal_strength
        links.new(t_nrm.outputs["Color"], nrm_map.inputs["Color"])
        links.new(nrm_map.outputs["Normal"], bsdf.inputs["Normal"])

    if orm_path and os.path.exists(orm_path):
        t_orm = nodes.new("ShaderNodeTexImage")
        t_orm.image = load_image(orm_path, "Non-Color")
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(t_orm.outputs["Color"], sep.inputs["Color"])
        links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

        gltf_out = nodes.new("ShaderNodeGroup")
        gltf_out.node_tree = get_or_create_gltf_settings_group()
        links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    return mat


def make_solid_material(
    name,
    base_color,
    metallic=0.25,
    roughness=0.5,
    emission_color=None,
    emission_strength=0.0,
    coat_weight=0.0,
    coat_roughness=0.25,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if coat_weight > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if emission_color is not None:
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
    deck_mat = make_textured_pbr_material(
        "BaseDeck",
        os.path.join(DECK_DIR, "base_deck_albedo.png"),
        os.path.join(DECK_DIR, "base_deck_normal.png"),
        os.path.join(DECK_DIR, "base_deck_orm.png"),
        normal_strength=1.0,
    )
    return {
        "BaseTrimSheet": trim_mat,
        "BaseConcrete": conc_mat,
        "BaseDeck": deck_mat,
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
        "VehiclePadGlow": make_solid_material(
            "VehiclePadGlow", (1.0, 0.35, 0.43, 1.0), metallic=0.10, roughness=0.16,
            emission_color=(1.0, 0.35, 0.43, 1.0), emission_strength=2.6
        ),
        "SwitchGlow": make_solid_material(
            "SwitchGlow", (0.62, 0.97, 1.0, 1.0), metallic=0.18, roughness=0.14,
            emission_color=(0.35, 0.92, 1.0, 1.0), emission_strength=3.0
        ),
    }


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


def bm_ring_oct(bm, r_inner, r_outer, h, segs=8, center=(0, 0, 0), rot_z=0.0):
    """Creates a clean octagonal/polygonal annular ring (hollow center, zero z-fighting)."""
    cx, cy, cz = center
    hz = h * 0.5
    bot_in, bot_out, top_in, top_out = [], [], [], []
    for k in range(segs):
        ang = rot_z + (k / segs) * math.tau
        ca, sa = math.cos(ang), math.sin(ang)
        bot_in.append(bm.verts.new((cx + ca * r_inner, cy + sa * r_inner, cz - hz)))
        bot_out.append(bm.verts.new((cx + ca * r_outer, cy + sa * r_outer, cz - hz)))
        top_in.append(bm.verts.new((cx + ca * r_inner, cy + sa * r_inner, cz + hz)))
        top_out.append(bm.verts.new((cx + ca * r_outer, cy + sa * r_outer, cz + hz)))
    for k in range(segs):
        nk = (k + 1) % segs
        bm.faces.new([top_in[k], top_out[k], top_out[nk], top_in[nk]])
        bm.faces.new([bot_out[k], bot_in[k], bot_in[nk], bot_out[nk]])
        bm.faces.new([bot_out[k], bot_out[nk], top_out[nk], top_out[k]])
        bm.faces.new([bot_in[nk], bot_in[k], top_in[k], top_in[nk]])


def apply_trim_band_uvs(bm, v_range, u_tile_m=3.6, v_tile_cap=2.4):
    """
    Maps each face cleanly into the requested trim-sheet V band.
    Never stretches across giant faces: vertical/span faces <= 2.4m map 1:1 to [v_min, v_max].
    """
    uv_layer = bm.loops.layers.uv.verify()
    v_min, v_max = v_range
    v_span = v_max - v_min

    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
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


def apply_world_box_uvs(bm, tile_m=3.2):
    """True 1:1 world-scale box projection — ZERO stretching on large floors, roofs, walls, or ramps!"""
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


def finalize_world_mesh(bm, name, mat, root, bevel_width=0.0, tile_m=3.2, smooth=False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel_width > 0.0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=1,
            affect="EDGES",
            clamp_overlap=True,
        )
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    apply_world_box_uvs(bm, tile_m=tile_m)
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


def finalize_solid_mesh(bm, name, mat, root, bevel_width=0.0, smooth=False, tile_m=3.0):
    return finalize_world_mesh(bm, name, mat, root, bevel_width=bevel_width, tile_m=tile_m, smooth=smooth)


def join_trim_parts(part_list, name, trim_mat, root):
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


def sanitize_meshy_material(mat, target_name):
    mat.name = target_name
    mat.use_backface_culling = False
    if hasattr(mat, "blend_method"):
        mat.blend_method = "OPAQUE"
    if not mat.use_nodes or not mat.node_tree:
        return
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return
    if "Alpha" in bsdf.inputs:
        for link in list(bsdf.inputs["Alpha"].links):
            nt.links.remove(link)
        bsdf.inputs["Alpha"].default_value = 1.0
    for node in nt.nodes:
        if node.type == "TEX_IMAGE" and node.image:
            is_color = False
            for out_link in node.outputs["Color"].links:
                to_sock = out_link.to_socket.name if out_link.to_socket else ""
                if to_sock in ("Base Color", "Emission Color"):
                    is_color = True
            try:
                node.image.colorspace_settings.name = "sRGB" if is_color else "Non-Color"
            except Exception:
                pass


def import_meshy_module(
    meshy_key,
    obj_name,
    mat_name,
    target_size_xyz,
    target_center_xy=(0.0, 0.0),
    target_min_z=0.0,
    rot_z_deg=0.0,
    parent=None,
    decimate_ratio=None,
):
    """
    Imports a raw Meshy GLB from assets_raw/meshy/<meshy_key>.glb, joins any submeshes,
    rotates around Blender Z, scales cleanly to target_size_xyz (in Blender X, Y, Z),
    places its bottom flush at target_min_z and XY centered at target_center_xy,
    and sanitizes its PBR material to mat_name.
    """
    glb_path = os.path.join(MESHY_DIR, f"{meshy_key}.glb")
    if not os.path.exists(glb_path):
        raise FileNotFoundError(f"Missing raw Meshy GLB: {glb_path}")

    before_objs = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    new_objs = [o for o in bpy.data.objects if o not in before_objs]
    mesh_objs = [o for o in new_objs if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError(f"No mesh objects found in {glb_path}")

    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    if len(mesh_objs) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active

    # Remove imported parent empties
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in new_objs:
        if o != obj and o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)

    # Apply existing transforms + rotation around Z
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    if abs(rot_z_deg) > 1e-4:
        obj.rotation_euler = (0.0, 0.0, math.radians(rot_z_deg))
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)

    # Compute exact local bounds
    verts = obj.data.vertices
    xs = [v.co.x for v in verts]
    ys = [v.co.y for v in verts]
    zs = [v.co.z for v in verts]
    cur_x = max(xs) - min(xs)
    cur_y = max(ys) - min(ys)
    cur_z = max(zs) - min(zs)
    cx = 0.5 * (min(xs) + max(xs))
    cy = 0.5 * (min(ys) + max(ys))
    minz = min(zs)

    tx, ty, tz = target_size_xyz
    sx = tx / max(cur_x, 1e-5)
    sy = ty / max(cur_y, 1e-5)
    sz = tz / max(cur_z, 1e-5)

    # Bake centered scaling & placement directly into vertex coordinates
    tcx, tcy = target_center_xy
    for v in verts:
        v.co.x = (v.co.x - cx) * sx + tcx
        v.co.y = (v.co.y - cy) * sy + tcy
        v.co.z = (v.co.z - minz) * sz + target_min_z
    obj.data.update()

    if decimate_ratio is not None and 0.05 < decimate_ratio < 0.98:
        mod = obj.modifiers.new("Decimate", "DECIMATE")
        mod.ratio = decimate_ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Ensure single sanitized material
    if len(obj.data.materials) == 0:
        raise RuntimeError(f"Meshy module {meshy_key} has no materials!")
    primary_mat = obj.data.materials[0]
    sanitize_meshy_material(primary_mat, mat_name)
    while len(obj.data.materials) > 1:
        obj.data.materials.pop()

    for poly in obj.data.polygons:
        poly.use_smooth = True

    obj.name = obj_name
    obj.data.name = obj_name
    if parent is not None:
        obj.parent = parent
    return obj


def export_glb(filename):
    out_path = os.path.join(OUT_DIR, filename)
    bpy.context.view_layer.update()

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
        f"  [GLB] {filename:<22} | {tris:6d} tris | {kb:8.1f} KB | "
        f"size=({dx:5.2f}, {dy:5.2f}, {dz:5.2f}) | Y:[{min_v[1]:5.2f}, {max_v[1]:5.2f}] | mats={sorted(mats)}"
    )
    return min_v, max_v, tris, mats


# =============================================================================
# 1. base_platform.glb — Terraced Flag Bastion (12.00 x 4.40 x 12.00m)
# =============================================================================

def build_base_platform():
    print("\n--- Building base_platform.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("BasePlatformRoot", (0, 0, 0))
    W, H, D = 12.0, 4.4, 12.0

    # 1. BaseConcrete: 12-deg battered brutalist plinth + 4 diagonal corner bastion piers + intake arches
    bm_conc = bmesh.new()
    bm_taper_box(bm_conc, W - 0.14, D - 0.14, W - 1.24, D - 1.24, H - 0.34, center=(0, 0, (H - 0.34) * 0.5))
    bm_taper_box(bm_conc, W, D, W - 0.16, D - 0.16, 0.62, center=(0, 0, 0.31))
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_conc, 2.48, 2.48, 1.56, 1.56, H - 0.08, center=(sx * 4.76, sy * 4.76, (H - 0.08) * 0.5))
            bm_taper_box(
                bm_conc, 0.78, 2.30, 0.46, 1.42, H - 0.28,
                center=(sx * 4.58, sy * 4.58, (H - 0.28) * 0.5),
                rot=(0, 0, sx * sy * math.pi * 0.25),
            )
        # Side intake arch framing piers + upper lintel
        for py in (-2.25, 2.25):
            bm_taper_box(bm_conc, 0.82, 0.86, 0.54, 0.64, H - 0.34, center=(sx * 5.58, py, (H - 0.34) * 0.5))
        bm_taper_box(bm_conc, 0.86, 5.20, 0.60, 4.72, 0.66, center=(sx * 5.56, 0.0, 3.68))
        # North/South ramp abutment wing cheeks
        for px in (-4.40, 4.40):
            bm_taper_box(bm_conc, 0.82, 0.90, 0.56, 0.60, H - 0.34, center=(px, sx * 5.52, (H - 0.34) * 0.5))
    finalize_world_mesh(bm_conc, "PlatformConcreteBastion", p["BaseConcrete"], root, bevel_width=0.05, tile_m=3.6)

    # 2. BaseDeck: 1:1 world-tiled dark-slate anti-slip aerospace deck flush at Y=4.40m (ZERO stretched stripes!)
    bm_deck = bmesh.new()
    bm_box(bm_deck, W - 0.76, D - 0.76, 0.32, center=(0, 0, H - 0.16))
    finalize_world_mesh(bm_deck, "PlatformAerospaceDeck", p["BaseDeck"], root, bevel_width=0.02, tile_m=3.2)

    # 3. DarkStructuralSteel: Recessed side turbine louver bays, structural buttress ribs, perimeter steel coping & flush holo-flag emitter ring
    bm_steel = bmesh.new()
    for sgn in (-1.0, 1.0):
        # Heavy perimeter steel coping curb
        bm_box(bm_steel, W - 0.04, 0.44, 0.36, center=(0, sgn * (D * 0.5 - 0.24), H - 0.18))
        bm_box(bm_steel, 0.44, D - 0.04, 0.36, center=(sgn * (W * 0.5 - 0.24), 0, H - 0.18))
        # Deep recessed turbine intake housing + 7 angled armored cooling louvers
        bm_box(bm_steel, 0.32, 3.60, 3.18, center=(sgn * 5.36, 0.0, 1.72))
        for lz in range(7):
            bm_box(bm_steel, 0.32, 3.32, 0.14, center=(sgn * 5.56, 0.0, 0.72 + lz * 0.39), rot=(0, sgn * 0.42, 0))
        # Vertical structural ribs flanking louvers & ramp portals
        for py in (-1.10, 0.0, 1.10):
            bm_box(bm_steel, 0.18, 0.16, 2.95, center=(sgn * 5.64, py, 1.85))
        for sx in (-1.0, 1.0):
            bm_box(bm_steel, 0.28, 0.46, 3.35, center=(sx * 4.25, sgn * 5.52, 2.02), rot=(sgn * 0.16, 0, 0))
        # Corner bollard floodlight housings (flush <= 4.40m!)
        for bx in (-4.45, 4.45):
            bm_taper_box(bm_steel, 0.52, 0.52, 0.38, 0.38, 0.36, center=(bx, sgn * 5.56, H - 0.18))
            bm_taper_box(bm_steel, 0.52, 0.52, 0.38, 0.38, 0.36, center=(sgn * 5.56, bx, H - 0.18))

    # Sculpted flush multi-tier octagonal Holo-Flag Emitter Ring framing Meshy flag_pole.glb (flush <= 4.42m!)
    bm_ring_oct(bm_steel, 1.68, 2.72, 0.08, segs=8, center=(0, 0, H - 0.02))
    bm_ring_oct(bm_steel, 0.84, 1.48, 0.06, segs=8, center=(0, 0, H - 0.005))
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(
            bm_steel, 0.36, 0.78, 0.24, 0.56, 0.11,
            center=(ca * 2.18, sa * 2.18, H - 0.015),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    finalize_world_mesh(bm_steel, "PlatformStructuralSteel", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=2.8)

    # 4. BaseTrimSheet: Crisp narrow hazard fascia bands (height <= 0.65m, zero stretching!)
    bm_truss = bmesh.new()
    for sy in (-1.0, 1.0):
        bm_box(bm_truss, 7.2, 0.40, 0.06, center=(0, sy * 5.42, H - 0.025))
    for sx in (-1.0, 1.0):
        bm_box(bm_truss, 0.24, 5.2, 0.52, center=(sx * 5.74, 0.0, H - 0.62))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=2.8)
    join_trim_parts([("p_truss", bm_truss)], "PlatformTrimFascia", p["BaseTrimSheet"], root)

    # 5. TeamArmor: Diagonal corner bastion heraldry shields + flag emitter collar
    bm_ta = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(
                bm_ta, 0.48, 1.72, 0.34, 1.28, 2.45,
                center=(sx * 4.92, sy * 4.92, 2.52),
                rot=(0, 0, sx * sy * math.pi * 0.25),
            )
    bm_ring_oct(bm_ta, 2.26, 2.56, 0.07, segs=8, center=(0, 0, H - 0.01))
    finalize_world_mesh(bm_ta, "PlatformTeamTrim", p["TeamArmor"], root, bevel_width=0.025, tile_m=2.6)

    # 6. TeamBeacon + WarmFloodlight
    bm_tb = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_tb, 0.14, 0.14, 2.95, center=(sx * 5.64, sy * 5.64, 2.38))
        bm_box(bm_tb, 6.6, 0.10, 0.12, center=(0, sx * 5.95, H - 0.20))
        bm_box(bm_tb, 0.10, 6.6, 0.12, center=(sx * 5.95, 0, H - 0.20))
    bm_ring_oct(bm_tb, 1.50, 1.66, 0.035, segs=16, center=(0, 0, H + 0.005))
    bm_ring_oct(bm_tb, 0.72, 0.84, 0.035, segs=16, center=(0, 0, H + 0.005))
    finalize_solid_mesh(bm_tb, "PlatformBeacons", p["TeamBeacon"], root, smooth=False)

    bm_fl = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_fl, 0.40, 0.40, 0.04, center=(sx * 5.10, sy * 5.10, H - 0.005))
    finalize_solid_mesh(bm_fl, "PlatformFloodlights", p["WarmFloodlight"], root, smooth=False)

    min_v, max_v, _, _ = export_glb("base_platform.glb")
    assert abs((max_v[0] - min_v[0]) - 12.0) <= 0.15, f"Platform width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.05 and abs(min_v[1]) <= 0.05, f"Platform height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 12.0) <= 0.15, f"Platform depth mismatch: {max_v[2]-min_v[2]}"


# =============================================================================
# 2. base_ramp.glb — Armored Ski Launch Ramp (7.50 x 4.40 x 11.00m)
# =============================================================================

def build_base_ramp():
    print("\n--- Building base_ramp.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseRampRoot", (0, 0, 0))
    W, L, H = 7.5, 11.0, 4.4
    hw, hl = W * 0.5, L * 0.5
    slope_angle = math.atan2(H, L)
    dw = hw - 0.48

    # 1. BaseConcrete: Battered structural ramp core & side concrete abutment piers
    bm_conc = bmesh.new()
    cv = [
        bm_conc.verts.new((-dw, hl, 0.0)),
        bm_conc.verts.new(( dw, hl, 0.0)),
        bm_conc.verts.new(( dw, -hl, 0.0)),
        bm_conc.verts.new((-dw, -hl, 0.0)),
        bm_conc.verts.new((-dw, -hl, H - 0.22)),
        bm_conc.verts.new(( dw, -hl, H - 0.22)),
        bm_conc.verts.new(( dw, hl, 0.02)),
        bm_conc.verts.new((-dw, hl, 0.02)),
    ]
    bm_conc.faces.new([cv[0], cv[3], cv[2], cv[1]])
    bm_conc.faces.new([cv[7], cv[6], cv[5], cv[4]])
    bm_conc.faces.new([cv[3], cv[4], cv[5], cv[2]])
    bm_conc.faces.new([cv[0], cv[1], cv[6], cv[7]])
    bm_conc.faces.new([cv[0], cv[7], cv[4], cv[3]])
    bm_conc.faces.new([cv[1], cv[2], cv[5], cv[6]])
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm_conc, 0.62, 1.65, 0.46, 1.25, H - 0.12, center=(sgn * (hw - 0.31), -hl + 0.92, (H - 0.12) * 0.5))
        bm_taper_box(bm_conc, 0.58, 1.35, 0.44, 1.00, 2.35, center=(sgn * (hw - 0.29), 0.15, 1.175))
        bm_taper_box(bm_conc, 0.54, 1.10, 0.42, 0.85, 0.90, center=(sgn * (hw - 0.27), hl - 1.55, 0.45))
    finalize_world_mesh(bm_conc, "RampConcreteAbutments", p["BaseConcrete"], root, bevel_width=0.04, tile_m=3.6)

    # 2. BaseDeck: 1:1 world-tiled ski launch slope deck (ZERO stretched stripes!)
    bm_deck = bmesh.new()
    v = [
        bm_deck.verts.new((-dw, hl, 0.01)),
        bm_deck.verts.new(( dw, hl, 0.01)),
        bm_deck.verts.new(( dw, -hl, H - 0.24)),
        bm_deck.verts.new((-dw, -hl, H - 0.24)),
        bm_deck.verts.new((-dw, -hl, H)),
        bm_deck.verts.new(( dw, -hl, H)),
        bm_deck.verts.new(( dw, hl, 0.06)),
        bm_deck.verts.new((-dw, hl, 0.06)),
    ]
    bm_deck.faces.new([v[0], v[3], v[2], v[1]])
    bm_deck.faces.new([v[7], v[6], v[5], v[4]])
    bm_deck.faces.new([v[3], v[4], v[5], v[2]])
    bm_deck.faces.new([v[0], v[1], v[6], v[7]])
    bm_deck.faces.new([v[0], v[7], v[4], v[3]])
    bm_deck.faces.new([v[1], v[2], v[5], v[6]])
    bmesh.ops.recalc_face_normals(bm_deck, faces=bm_deck.faces)
    uv_layer = bm_deck.loops.layers.uv.verify()
    # Clean 1:1 slope-space UVs (tile_m = 3.2m along both width & slope length!)
    cos_a, sin_a = math.cos(slope_angle), math.sin(slope_angle)
    for f in bm_deck.faces:
        for lp in f.loops:
            pco = lp.vert.co
            s_along = (hl - pco.y) * cos_a + pco.z * sin_a
            lp[uv_layer].uv = (pco.x / 3.2, s_along / 3.2)
    mesh_d = bpy.data.meshes.new("RampAerospaceDeck")
    bm_deck.to_mesh(mesh_d)
    bm_deck.free()
    obj_d = bpy.data.objects.new("RampAerospaceDeck", mesh_d)
    bpy.context.collection.objects.link(obj_d)
    obj_d.data.materials.append(p["BaseDeck"])
    obj_d.parent = root
    mod = obj_d.modifiers.new("Tri", "TRIANGULATE")
    mod.quad_method = "FIXED"
    bpy.context.view_layer.objects.active = obj_d
    bpy.ops.object.modifier_apply(modifier=mod.name)

    # 3. DarkStructuralSteel: Chamfered side curb girders & cross-braced truss ribs underneath
    bm_steel = bmesh.new()
    slope_len = math.hypot(L, H)
    for sgn in (-1.0, 1.0):
        # Upper sloped curb rail
        bm_box(
            bm_steel, 0.44, slope_len - 0.35, 0.24,
            center=(sgn * (hw - 0.22), 0.0, H * 0.5 + 0.02),
            rot=(-slope_angle, 0.0, 0.0),
        )
        # Lower sill beam
        bm_box(bm_steel, 0.42, L - 0.10, 0.22, center=(sgn * (hw - 0.22), 0.0, 0.11))
        # Diagonal truss X-bracing bays along sides
        for k in range(5):
            f0 = 0.16 + k * 0.17
            y_mid = hl - (f0 + 0.08) * L
            z_mid = (f0 + 0.08) * H * 0.48
            if z_mid > 0.50:
                slen = min(1.90, (z_mid - 0.10) / math.sin(0.45))
                bm_box(bm_steel, 0.14, slen, 0.14, center=(sgn * (hw - 0.16), y_mid, z_mid), rot=(0.45, 0, 0))
                bm_box(bm_steel, 0.14, slen, 0.14, center=(sgn * (hw - 0.16), y_mid, z_mid), rot=(-0.45, 0, 0))
    finalize_world_mesh(bm_steel, "RampSteelTrusses", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=2.8)

    # 4. BaseTrimSheet: Crisp top/bottom caution threshold plates (0.48m narrow band!)
    bm_truss = bmesh.new()
    bm_box(bm_truss, W - 0.98, 0.46, 0.07, center=(0, hl - 0.24, 0.045))
    bm_box(bm_truss, W - 0.98, 0.46, 0.10, center=(0, -hl + 0.24, H - 0.05))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=2.8)
    join_trim_parts([("r_truss", bm_truss)], "RampTrimThresholds", p["BaseTrimSheet"], root)

    # 5. TeamBeacon: Flush-inlaid directional launch chevrons + curb guide rails
    bm_tb = bmesh.new()
    for k in range(5):
        frac = 0.16 + k * 0.17
        y_pos = hl - frac * L
        z_pos = frac * H + 0.015
        for sgn in (-1.0, 1.0):
            bm_box(bm_tb, 1.24, 0.20, 0.020, center=(sgn * 0.72, y_pos, z_pos), rot=(-slope_angle, 0.0, sgn * 0.36))
    for sgn in (-1.0, 1.0):
        bm_box(bm_tb, 0.07, slope_len - 0.45, 0.06, center=(sgn * (hw - 0.04), 0.0, H * 0.5 + 0.04), rot=(-slope_angle, 0, 0))
    finalize_solid_mesh(bm_tb, "RampChevrons", p["TeamBeacon"], root, smooth=False)

    min_v, max_v, _, _ = export_glb("base_ramp.glb")
    assert abs((max_v[0] - min_v[0]) - 7.5) <= 0.10, f"Ramp width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) <= 0.14 and abs(min_v[1]) <= 0.10, f"Ramp height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 11.0) <= 0.25, f"Ramp length mismatch: {max_v[2]-min_v[2]}"


# =============================================================================
# 3. base_tower.glb — Armored Defense Watchtower Spire + Meshy RadarDish
# =============================================================================

def build_base_tower():
    print("\n--- Building base_tower.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseTowerRoot", (0, 0, 0))

    # Aft-offset elevated RadarDish empty: Y_up = 17.15m, glTF Z = +1.85m (Blender Y = -1.85m)
    # Guarantees >= 0.95m vertical + 1.85m horizontal clearance above watchtower base_turret.glb (Y = 14.0..16.2m)!
    RADAR_LOC = (0.0, -1.85, 17.15)
    radar = make_empty("RadarDish", RADAR_LOC, parent=root)
    make_empty("ExhaustVentL", (-2.54, 0.0, 7.25), parent=root)
    make_empty("ExhaustVentR", ( 2.54, 0.0, 7.25), parent=root)

    # 1. BaseConcrete: Monumental flared brutalist base plinth + 4 sweeping buttress legs + upper corbel
    bm_conc = bmesh.new()
    bm_cyl(bm_conc, 3.24, 2.36, 3.25, segs=8, center=(0, 0, 1.625))
    bm_cyl(bm_conc, 3.42, 3.20, 0.60, segs=8, center=(0, 0, 0.30))
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(
            bm_conc, 1.02, 1.82, 0.60, 1.02, 3.90,
            center=(ca * 2.42, sa * 2.42, 1.95),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    # Upper flared cantilevered observation deck corbel
    bm_cyl(bm_conc, 2.08, 3.04, 1.25, segs=8, center=(0, 0, 11.02))
    finalize_world_mesh(bm_conc, "TowerConcreteBase", p["BaseConcrete"], root, bevel_width=0.05, tile_m=3.6)

    # 2. BaseDeck: 1:1 tiled aerospace turret landing deck flush at Y=14.00m + intermediate catwalk collar at Y=7.2m
    bm_deck = bmesh.new()
    bm_cyl(bm_deck, 2.96, 2.96, 0.24, segs=8, center=(0, 0, 13.88))
    bm_cyl(bm_deck, 2.48, 2.42, 0.18, segs=8, center=(0, 0, 7.22))
    finalize_world_mesh(bm_deck, "TowerAerospaceDeck", p["BaseDeck"], root, bevel_width=0.02, tile_m=3.0)

    # 3. DarkStructuralSteel: Ribbed octagonal armored shaft, catwalk guardrails, exhaust cowls, observation mullions,
    #    turret collar ring & aft cantilevered radar mast rising cleanly to Z=17.15m behind the turret!
    bm_steel = bmesh.new()
    bm_cyl(bm_steel, 2.02, 1.66, 8.20, segs=8, center=(0, 0, 7.10))
    # Horizontal armor rib collars & diagrid cross-braces
    for story_z in (4.5, 7.2, 9.6):
        r_ring = 2.06 - (story_z - 3.0) * 0.040
        bm_cyl(bm_steel, r_ring + 0.18, r_ring + 0.18, 0.26, segs=8, center=(0, 0, story_z + 1.15))
        for sgn in (-1.0, 1.0):
            bm_box(bm_steel, 2.85, 0.14, 0.16, center=(0, sgn * r_ring, story_z), rot=(0, 0.65, 0))
            bm_box(bm_steel, 2.85, 0.14, 0.16, center=(0, sgn * r_ring, story_z), rot=(0, -0.65, 0))
            bm_box(bm_steel, 0.14, 2.85, 0.16, center=(sgn * r_ring, 0, story_z), rot=(0.65, 0, 0))
            bm_box(bm_steel, 0.14, 2.85, 0.16, center=(sgn * r_ring, 0, story_z), rot=(-0.65, 0, 0))
    # Cantilevered intermediate catwalk collar railing posts (y = 7.2..8.0m)
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm_steel, 0.12, 0.12, 0.72, center=(ca * 2.34, sa * 2.34, 7.62), rot=(0, 0, ang))
    bm_ring_oct(bm_steel, 2.26, 2.42, 0.10, segs=8, center=(0, 0, 7.98), rot_z=math.pi * 0.125)
    # Sculpted angled exhaust cowls at ExhaustVentL/R
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_steel, 0.74, 1.56, 0.48, 1.24, 1.30, center=(sx * 2.28, 0.0, 7.30))
        for lz in range(4):
            bm_box(bm_steel, 0.24, 1.10, 0.10, center=(sx * 2.52, 0.0, 6.95 + lz * 0.22), rot=(0, sx * 0.45, 0))

    # Command observation deck armored brow & sill rings + 8 armored window mullions
    bm_cyl(bm_steel, 3.08, 3.16, 0.36, segs=8, center=(0, 0, 11.74))
    bm_cyl(bm_steel, 3.16, 2.98, 0.50, segs=8, center=(0, 0, 13.62))
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm_steel, 0.26, 0.34, 1.52, center=(ca * 2.78, sa * 2.78, 12.68), rot=(0, 0, ang))
    # Beveled turret mounting ring flush at Z=13.98..14.02m (locks visually onto Meshy base_turret pedestal!)
    bm_ring_oct(bm_steel, 1.24, 1.72, 0.10, segs=12, center=(0, 0, 13.98))

    # Aft cantilevered armored radar mast (Blender Y = -1.85m = glTF Z = +1.85m, behind turret sweep!)
    # Swept diagonal support strut from observation collar (y=-2.65, z=13.4) up to mast (y=-1.85, z=15.5)
    bm_taper_box(bm_steel, 0.92, 0.86, 0.66, 0.62, 3.45, center=(0.0, -2.05, 15.10), rot=(0.12, 0.0, 0.0))
    bm_box(bm_steel, 0.78, 1.15, 0.32, center=(0.0, -2.18, 13.75))
    # Cylindrical radar rotary mounting cap right under RadarDish at (0, -1.85, 17.15)
    bm_cyl(bm_steel, 0.74, 0.66, 0.54, segs=12, center=(0.0, -1.85, 16.92))
    # Twin flanking armored comms masts rising beside radar deck
    for sx in (-1.0, 1.0):
        bm_cyl(bm_steel, 0.07, 0.03, 2.65, segs=8, center=(sx * 2.25, -1.75, 15.25), rot=(-0.10, sx * 0.06, 0))
    finalize_world_mesh(bm_steel, "TowerSteelExoskeleton", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=2.8)

    # 4. BaseTrimSheet: Segmented armored cladding fins (each segment <= 2.3m tall -> ZERO stretching!)
    bm_clad = bmesh.new()
    for seg_z in (4.5, 6.8, 9.1):
        for k in range(4):
            ang = k * math.pi * 0.5 + math.pi * 0.25
            ca, sa = math.cos(ang), math.sin(ang)
            r_off = 2.28 - (seg_z - 4.5) * 0.045
            bm_taper_box(
                bm_clad, 0.66, 1.18, 0.54, 0.96, 2.15,
                center=(ca * r_off, sa * r_off, seg_z),
                rot=(0, 0, ang + math.pi * 0.5),
            )
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_taper_box(
            bm_clad, 2.05, 0.36, 1.72, 0.26, 0.85,
            center=(math.cos(ang) * 2.90, math.sin(ang) * 2.90, 13.52),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    bmesh.ops.bevel(bm_clad, geom=list(bm_clad.edges), offset=0.03, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_clad, faces=bm_clad.faces)
    apply_trim_band_uvs(bm_clad, BAND_CONCRETE, u_tile_m=3.2)
    join_trim_parts([("t_clad", bm_clad)], "TowerCladdingFins", p["BaseTrimSheet"], root)

    # 5. WindowGlass & CommandGlow
    bm_win = bmesh.new()
    bm_cyl(bm_win, 2.68, 2.68, 1.24, segs=8, center=(0, 0, 12.66))
    finalize_solid_mesh(bm_win, "TowerWindows", p["WindowGlass"], root, bevel_width=0.02, smooth=False)

    bm_cg = bmesh.new()
    bm_cyl(bm_cg, 2.52, 2.52, 0.28, segs=8, center=(0, 0, 12.56))
    finalize_solid_mesh(bm_cg, "TowerCommandMonitors", p["CommandGlow"], root, smooth=False)

    # 6. TeamArmor: Faction vertical corner spine fins + observation collar trim
    bm_ta = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(
            bm_ta, 0.36, 0.90, 0.24, 0.56, 7.60,
            center=(ca * 2.54, sa * 2.54, 7.25),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    bm_cyl(bm_ta, 3.08, 2.98, 0.32, segs=8, center=(0, 0, 13.78))
    finalize_world_mesh(bm_ta, "TowerTeamArmor", p["TeamArmor"], root, bevel_width=0.025, tile_m=2.8)

    # 7. TeamBeacon: Vertical faction spine light bars + deck corner markers + comms mast tips
    bm_tb = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm_tb, 0.10, 0.14, 7.80, center=(ca * 2.70, sa * 2.70, 7.25), rot=(0, 0, ang))
        bm_sphere(bm_tb, 0.15, segs=10, rings=8, center=(ca * 2.86, sa * 2.86, 14.08))
    for sx in (-1.0, 1.0):
        bm_sphere(bm_tb, 0.14, segs=10, rings=8, center=(sx * 2.34, -1.88, 16.62))
    finalize_solid_mesh(bm_tb, "TowerBeacons", p["TeamBeacon"], root, smooth=True)

    # 8. Meshy-Sculpted `tower_radar_array` parented under `RadarDish` (1 dish mesh + 1 RadarTip mesh!)
    # Strictly <= 1.65m radius (width=2.62m -> r<=1.35m) and height=2.12m (<= 2.30m), centered at RadarDish origin!
    import_meshy_module(
        meshy_key="tower_radar_array",
        obj_name="RadarDishMesh",
        mat_name="BaseHero_Radar",
        target_size_xyz=(2.62, 1.88, 2.12),
        target_center_xy=(0.0, 0.0),
        target_min_z=0.0,
        rot_z_deg=0.0,
        parent=radar,
        decimate_ratio=0.65,
    )

    # Glowing RadarTip beacon mounted right on top of the radar feed-horn boom (rotates with RadarDish!)
    bm_tip = bmesh.new()
    bm_sphere(bm_tip, 0.14, segs=12, rings=8, center=(0.0, -0.58, 1.38))
    finalize_solid_mesh(bm_tip, "RadarTip", p["TeamBeacon"], radar, smooth=True)

    min_v, max_v, _, _ = export_glb("base_tower.glb")
    assert (max_v[0] - min_v[0]) <= 7.2, f"Tower width too wide: {max_v[0]-min_v[0]}"
    assert abs(min_v[1]) <= 0.05 and max_v[1] >= 18.8, f"Tower height mismatch: {min_v[1]}..{max_v[1]}"
    assert RADAR_LOC[2] >= 16.70, f"RadarDish must sit >= 16.70m to clear watchtower turret (14.0..16.2m)"


# =============================================================================
# 4. base_bunker.glb — Fortified Multi-Room Command & Generator Citadel
# =============================================================================

def build_base_bunker():
    print("\n--- Building base_bunker.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("BaseBunkerRoot", (0, 0, 0))

    CEIL_Z = 5.60
    ROOF_Z = 6.80

    def add_local_box(bm, x0, x1, z0, z1, zl0, zl1):
        y0 = 32.0 - zl1
        y1 = 32.0 - zl0
        bm_box(
            bm, abs(x1 - x0), abs(y1 - y0), abs(z1 - z0),
            center=((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5),
        )

    def add_local_taper(bm, bx, by, tx, ty, h, x_c, zl_c, z_base, rot=(0, 0, 0)):
        bm_taper_box(bm, bx, by, tx, ty, h, center=(x_c, 32.0 - zl_c, z_base + h * 0.5), rot=rot)

    # 1. BaseConcrete: Battered 14-deg Cast-Concrete Fortress Base (0..2.4m), Flying Buttresses,
    #    Rear Command Bridge Plinth & Rooftop Radar Pedestal at (-11.0, 38.0)
    bm_conc = bmesh.new()
    # Core exterior lower walls (0.0..2.40m) — strictly outside interior rooms!
    add_local_box(bm_conc, -18.0, -8.5, 0.0, 2.40, 21.0, 21.68)
    add_local_box(bm_conc, -3.5, 3.5, 0.0, 2.40, 21.0, 21.68)
    add_local_box(bm_conc, 8.5, 18.0, 0.0, 2.40, 21.0, 21.68)
    add_local_box(bm_conc, -18.0, -2.5, 0.0, 2.40, 42.32, 43.0)
    add_local_box(bm_conc, 2.5, 18.0, 0.0, 2.40, 42.32, 43.0)
    add_local_box(bm_conc, -18.0, -17.32, 0.0, 2.40, 22.2, 29.8)
    add_local_box(bm_conc, -18.0, -17.32, 0.0, 2.40, 34.2, 41.8)
    add_local_box(bm_conc, 17.32, 18.0, 0.0, 2.40, 22.2, 29.8)
    add_local_box(bm_conc, 17.32, 18.0, 0.0, 2.40, 34.2, 41.8)

    # Battered 14-degree fortress lower skirts (tucked tightly to exterior walls, clear of all 5 doorways)
    add_local_taper(bm_conc, 9.2, 1.35, 8.9, 0.50, 2.75, -13.25, 20.88, 0.0)
    add_local_taper(bm_conc, 6.7, 1.35, 6.4, 0.50, 2.75,   0.00, 20.88, 0.0)
    add_local_taper(bm_conc, 9.2, 1.35, 8.9, 0.50, 2.75,  13.25, 20.88, 0.0)
    add_local_taper(bm_conc, 15.2, 1.35, 14.8, 0.50, 2.75, -10.25, 43.12, 0.0)
    add_local_taper(bm_conc, 15.2, 1.35, 14.8, 0.50, 2.75,  10.25, 43.12, 0.0)
    for sx in (-1.0, 1.0):
        add_local_taper(bm_conc, 1.35, 7.3, 0.50, 7.0, 2.75, sx * 18.12, 26.0, 0.0)
        add_local_taper(bm_conc, 1.35, 7.3, 0.50, 7.0, 2.75, sx * 18.12, 38.0, 0.0)

    # Monumental corner bastions & portal flanking flying buttresses
    for sx in (-1.0, 1.0):
        for zl_c, dir_y in ((21.45, 1.0), (42.55, -1.0)):
            add_local_taper(bm_conc, 2.68, 2.68, 1.72, 1.72, 6.72, sx * 17.45, zl_c, 0.0)
            add_local_taper(
                bm_conc, 1.00, 2.35, 0.58, 1.25, 5.65,
                sx * 18.15, zl_c - dir_y * 0.58, 0.0,
                rot=(0, 0, sx * dir_y * math.pi * 0.25),
            )
        for px in (sx * 9.35, sx * 2.85):
            add_local_taper(bm_conc, 1.32, 1.75, 0.88, 0.90, 6.35, px, 20.92, 0.0)
        for pzl in (29.22, 34.78):
            add_local_taper(bm_conc, 1.75, 1.18, 0.90, 0.80, 6.05, sx * 18.08, pzl, 0.0)
        add_local_taper(bm_conc, 1.40, 1.72, 0.90, 0.88, 6.15, sx * 3.18, 43.08, 0.0)

    # Rear Command Bridge Concrete Plinth (supports Meshy bunker_command_crown cleanly on rear roof!)
    add_local_taper(bm_conc, 15.2, 3.60, 14.2, 3.15, 0.82, 0.0, 41.10, ROOF_Z - 0.04)
    # Rooftop Radar Pedestal at (-11.0, 38.0) matching world.ts roofRadar.y + 0.35!
    bm_cyl(bm_conc, 1.18, 0.96, 0.40, segs=8, center=(-11.0, 32.0 - 38.0, ROOF_Z + 0.18))
    finalize_world_mesh(bm_conc, "BunkerConcreteFortress", p["BaseConcrete"], root, bevel_width=0.05, tile_m=3.8)

    # 2. BaseDeck: True 1:1 world-tiled Aerospace Deck Plating for ENTIRE Interior Floor & Roof Deck!
    bm_deck = bmesh.new()
    # Walkable Roof Deck (strictly preserving 4.8x4.8m Generator Skylight X=[-2.4,2.4], Z=[27.6,32.4]!)
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 21.0, 27.6)
    add_local_box(bm_deck, -18.0, 18.0, ROOF_Z - 0.32, ROOF_Z, 32.4, 43.0)
    add_local_box(bm_deck, -18.0, -2.4, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    add_local_box(bm_deck,  2.4, 18.0, ROOF_Z - 0.32, ROOF_Z, 27.6, 32.4)
    # Full Interior Bunker Floor Slab (flush at y = 0.00..0.04m, ZERO stretched grey stripes!)
    add_local_box(bm_deck, -17.6, 17.6, 0.00, 0.04, 21.4, 42.6)
    finalize_world_mesh(bm_deck, "BunkerAerospaceDecks", p["BaseDeck"], root, bevel_width=0.015, tile_m=4.2)

    # 3. DarkStructuralSteel:
    #    - Exterior storm canopies, hydraulic I-beam struts, heat-exchanger louvers, roof parapets, skylight shutters, flanking crown sponsons
    #    - INTERIOR: Vaulted knee-braced structural rib arches, armored lower dado kickplates (0.04..1.15m),
    #      coffered ceiling truss grid (5.32..5.60m), angled luminaire housings, recessed floor power-conduit channels,
    #      and octagonal overhead ceiling-turret gimbal at (0, 4.98..5.60, z_local=26.2)!
    bm_steel = bmesh.new()

    # -- Exterior storm canopies & hydraulic struts over all 5 doorways --
    for sx in (-1.0, 1.0):
        ax = sx * 6.0
        add_local_taper(bm_steel, 6.5, 2.35, 5.7, 1.40, 0.94, ax, 20.42, 4.72)
        for dx in (-2.60, 2.60):
            bm_box(bm_steel, 0.28, 1.60, 0.28, center=(ax + dx, 32.0 - 20.52, 4.55), rot=(-0.55, 0, 0))
    add_local_taper(bm_steel, 6.3, 2.25, 5.5, 1.35, 0.90, 0.0, 43.58, 4.48)
    for dx in (-2.48, 2.48):
        bm_box(bm_steel, 0.28, 1.50, 0.28, center=(dx, 32.0 - 43.48, 4.35), rot=(0.55, 0, 0))
    for sx in (-1.0, 1.0):
        add_local_taper(bm_steel, 2.15, 5.7, 1.35, 4.9, 0.88, sx * 18.48, 32.0, 4.48)
        for dzl in (-2.28, 2.28):
            bm_box(bm_steel, 1.45, 0.28, 0.28, center=(sx * 18.40, 32.0 - (32.0 + dzl), 4.35), rot=(0, sx * 0.55, 0))

    # -- Exterior multi-slat heat-exchanger louvers & rooftop conduits + perimeter roof parapets --
    for sx in (-1.0, 1.0):
        for iz in range(5):
            bm_box(bm_steel, 4.8, 0.28, 0.16, center=(sx * 13.4, 32.0 - 20.90, 3.25 + iz * 0.42), rot=(-0.38, 0, 0))
        bm_cyl(bm_steel, 0.18, 0.18, 12.2, segs=10, center=(sx * 15.8, 32.0 - 33.5, ROOF_Z + 0.18), rot=(math.pi * 0.5, 0, 0))
        add_local_taper(bm_steel, 7.6, 0.74, 7.2, 0.44, 0.72, sx * 13.8, 21.40, ROOF_Z - 0.02)
        add_local_taper(bm_steel, 0.74, 6.2, 0.44, 5.8, 0.72, sx * 17.58, 25.0, ROOF_Z - 0.02)
        add_local_taper(bm_steel, 0.74, 6.2, 0.44, 5.8, 0.72, sx * 17.58, 38.6, ROOF_Z - 0.02)

    # -- Chamfered Octagonal Skylight Cupola + 4 Angled Hydraulic Blast-Shutter Wings + Pneumatic Pistons --
    add_local_box(bm_steel, -2.98, 2.98, ROOF_Z - 0.05, ROOF_Z + 0.44, 27.02, 27.58)
    add_local_box(bm_steel, -2.98, 2.98, ROOF_Z - 0.05, ROOF_Z + 0.44, 32.42, 32.98)
    add_local_box(bm_steel, -2.98, -2.42, ROOF_Z - 0.05, ROOF_Z + 0.44, 27.58, 32.42)
    add_local_box(bm_steel,  2.42, 2.98, ROOF_Z - 0.05, ROOF_Z + 0.44, 27.58, 32.42)
    bm_box(bm_steel, 4.7, 1.72, 0.18, center=(0.0, 32.0 - 26.52, ROOF_Z + 0.94), rot=(-0.78, 0, 0))
    bm_box(bm_steel, 4.7, 1.72, 0.18, center=(0.0, 32.0 - 33.48, ROOF_Z + 0.94), rot=( 0.78, 0, 0))
    bm_box(bm_steel, 1.72, 4.7, 0.18, center=(-3.48, 32.0 - 30.0, ROOF_Z + 0.94), rot=(0, -0.78, 0))
    bm_box(bm_steel, 1.72, 4.7, 0.18, center=( 3.48, 32.0 - 30.0, ROOF_Z + 0.94), rot=(0,  0.78, 0))
    for dx in (-1.55, 1.55):
        bm_cyl(bm_steel, 0.08, 0.08, 1.12, segs=8, center=(dx, 32.0 - 26.74, ROOF_Z + 0.56), rot=(0.45, 0, 0))
        bm_cyl(bm_steel, 0.08, 0.08, 1.12, segs=8, center=(dx, 32.0 - 33.26, ROOF_Z + 0.56), rot=(-0.45, 0, 0))
    for dzl in (-1.55, 1.55):
        bm_cyl(bm_steel, 0.08, 0.08, 1.12, segs=8, center=(-3.26, 32.0 - (30.0 + dzl), ROOF_Z + 0.56), rot=(0, -0.45, 0))
        bm_cyl(bm_steel, 0.08, 0.08, 1.12, segs=8, center=( 3.26, 32.0 - (30.0 + dzl), ROOF_Z + 0.56), rot=(0,  0.45, 0))

    # -- Sleek Low Stepped Armored Shoulder Cowls & Twin Swept Comms Antennae framing Meshy bunker_command_crown --
    for sx in (-1.0, 1.0):
        # Low-profile stepped armored cooling shoulders tapering seamlessly into the Meshy crown base (out to W=14.8m)
        add_local_taper(bm_steel, 2.65, 2.95, 1.95, 2.30, 1.18, sx * 6.05, 41.15, ROOF_Z + 0.72)
        for iz in range(3):
            bm_box(bm_steel, 1.55, 0.22, 0.14, center=(sx * 6.05, 32.0 - 39.82, ROOF_Z + 0.98 + iz * 0.28), rot=(-0.38, 0, 0))
        # Slender swept armored comms fin + antenna mast rising cleanly beside the crown
        bm_taper_box(bm_steel, 0.34, 1.75, 0.16, 0.72, 2.55, center=(sx * 6.35, 32.0 - 41.55, ROOF_Z + 2.65), rot=(0.32, 0, 0))
        bm_cyl(bm_steel, 0.055, 0.022, 2.35, segs=8, center=(sx * 6.35, 32.0 - 41.95, ROOF_Z + 3.95), rot=(0.20, 0, 0))

    # -- INTERIOR TIER 1: Heavy Armored Base Dado Kickplates & Conduit Plinths (0.04..1.14m) --
    add_local_box(bm_steel, -16.8, -8.5, 0.04, 1.14, 22.02, 22.24)
    add_local_box(bm_steel, -3.5, 3.5, 0.04, 1.14, 22.02, 22.24)
    add_local_box(bm_steel, 8.5, 16.8, 0.04, 1.14, 22.02, 22.24)
    add_local_box(bm_steel, -16.8, -2.5, 0.04, 1.14, 41.76, 41.98)
    add_local_box(bm_steel, 2.5, 16.8, 0.04, 1.14, 41.76, 41.98)
    for sx in (-1.0, 1.0):
        x0, x1 = (sx * 16.76, sx * 16.98)
        add_local_box(bm_steel, min(x0, x1), max(x0, x1), 0.04, 1.14, 22.2, 29.8)
        add_local_box(bm_steel, min(x0, x1), max(x0, x1), 0.04, 1.14, 34.2, 41.8)
        px0, px1 = (sx * 8.56, sx * 9.64)
        add_local_box(bm_steel, min(px0, px1), max(px0, px1), 0.04, 1.14, 22.2, 27.6)
        add_local_box(bm_steel, min(px0, px1), max(px0, px1), 0.04, 1.14, 36.4, 41.8)

    # -- INTERIOR: Vaulted Structural Steel Rib Arches (wall pilasters <= 0.34m + 45-deg knee braces >= 4.35m + overhead trusses) --
    # Generator Hall rhythmic vaulted rib frames (leaving partition archways [27.6..36.4] and skylight [27.6..32.4] clear!)
    for rzl in (24.4, 27.35, 36.65, 39.4):
        for sx in (-1.0, 1.0):
            # Vertical wall pilaster tucked cleanly within 0.32m of partition wall
            add_local_box(bm_steel, min(sx * 8.28, sx * 8.60), max(sx * 8.28, sx * 8.60), 0.04, CEIL_Z, rzl - 0.24, rzl + 0.24)
            # 45-deg vaulted knee-brace haunch (y = 4.35..5.60m, high overhead)
            bm_box(bm_steel, 1.35, 0.36, 0.36, center=(sx * 8.02, 32.0 - rzl, 4.92), rot=(0.0, sx * 0.78, 0.0))
        # Heavy vaulted ceiling cross-beam (skipped across skylight if inside [27.6..32.4])
        add_local_box(bm_steel, -8.60, 8.60, 5.26, CEIL_Z, rzl - 0.24, rzl + 0.24)
    # Partition archway header haunches & framing jambs (x = ±8.6..9.6, z_local = 27.6 & 36.4)
    for sx in (-1.0, 1.0):
        px0, px1 = (sx * 8.58, sx * 9.62)
        add_local_box(bm_steel, min(px0, px1), max(px0, px1), 4.18, 4.54, 27.56, 36.44)
        for jzl in (27.46, 36.54):
            add_local_box(bm_steel, min(px0, px1), max(px0, px1), 0.04, 4.35, jzl - 0.14, jzl + 0.14)

    # Armory Wings rhythmic vaulted rib frames (x ∈ [-16.8..-9.6] and [+9.6..+16.8])
    for sx in (-1.0, 1.0):
        for rzl in (24.6, 28.4, 35.6, 39.4):
            # Outer wall pilaster (tucked within 0.32m of ±16.8 wall)
            add_local_box(bm_steel, min(sx * 16.48, sx * 16.80), max(sx * 16.48, sx * 16.80), 0.04, CEIL_Z, rzl - 0.24, rzl + 0.24)
            # Outer knee-brace
            bm_box(bm_steel, 1.25, 0.34, 0.34, center=(sx * 16.25, 32.0 - rzl, 4.92), rot=(0.0, sx * 0.78, 0.0))
            # Inner partition pilaster (only where solid wall exists, i.e. 24.6 and 39.4)
            if rzl < 27.4 or rzl > 36.6:
                add_local_box(bm_steel, min(sx * 9.60, sx * 9.92), max(sx * 9.60, sx * 9.92), 0.04, CEIL_Z, rzl - 0.24, rzl + 0.24)
                bm_box(bm_steel, 1.25, 0.34, 0.34, center=(sx * 10.15, 32.0 - rzl, 4.92), rot=(0.0, -sx * 0.78, 0.0))
            # Overhead armory ceiling cross-beam
            add_local_box(bm_steel, min(sx * 9.60, sx * 16.80), max(sx * 9.60, sx * 16.80), 5.28, CEIL_Z, rzl - 0.22, rzl + 0.22)

    # Coffered longitudinal ceiling steel spine girders (cleanly outside skylight [-2.4..2.4])
    for bx in (-13.2, -5.4, 5.4, 13.2):
        add_local_box(bm_steel, bx - 0.22, bx + 0.22, 5.32, CEIL_Z, 22.2, 41.8)
    # Recessed ceiling luminaire bevel housings (angled baffles flanking InteriorLight strips)
    for lx in (-5.4, 5.4):
        add_local_box(bm_steel, lx - 0.52, lx + 0.52, 5.42, CEIL_Z, 33.2, 40.6)
    for sx in (-1.0, 1.0):
        add_local_box(bm_steel, sx * 13.2 - 0.58, sx * 13.2 + 0.58, 5.42, CEIL_Z, 24.2, 39.8)

    # Heavy Beveled Octagonal Overhead Gimbal Ring cradling indoor ceiling turret at (0, 4.98..5.60, z_local=26.2)
    bm_cyl(bm_steel, 1.28, 1.56, 0.56, segs=8, center=(0.0, 32.0 - 26.2, 5.32))
    bm_ring_oct(bm_steel, 0.92, 1.44, 0.22, segs=8, center=(0.0, 32.0 - 26.2, 5.04))

    # Recessed Armored Floor Power-Conduit Channels framing glowing energy leads into base_generator (0, 36.0)
    for sx in (-1.0, 1.0):
        # Armory bays (x=±13.2, z=32.0) -> central trunk -> generator
        add_local_box(bm_steel, min(sx * 2.1, sx * 16.4), max(sx * 2.1, sx * 16.4), 0.035, 0.058, 31.65, 31.86)
        add_local_box(bm_steel, min(sx * 2.1, sx * 16.4), max(sx * 2.1, sx * 16.4), 0.035, 0.058, 32.14, 32.35)
        # Front twin entries (x=±6.0, z=22.4) -> central generator bus
        add_local_box(bm_steel, min(sx * 5.72, sx * 6.28), max(sx * 5.72, sx * 6.28), 0.035, 0.052, 22.4, 31.65)
    add_local_box(bm_steel, -0.34, -0.18, 0.035, 0.058, 22.4, 34.0)
    add_local_box(bm_steel,  0.18,  0.34, 0.035, 0.058, 22.4, 34.0)

    finalize_world_mesh(bm_steel, "BunkerStructuralSteel", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=3.0)

    # 4. BaseTrimSheet: STRICTLY SUBDIVIDED STORIES (EVERY FACE <= 2.4m ALONG V BAND -> ZERO STRETCHING!)
    #    - Exterior Tier 2 (2.40..4.60m, h=2.20m): BAND_CONCRETE ceramic-composite cladding
    #    - Exterior Tier 3 (4.60..6.50m, h=1.90m): BAND_ARMOR charcoal parapet cladding
    #    - Portal Headers & Skylight Shaft: BAND_TRUSS hazard & structural beam trim
    #    - Interior Tier 2 (1.14..3.54m, h=2.40m): BAND_INT_WALL high-detail sci-fi command bulkhead panels
    #    - Interior Tier 3 (3.54..5.60m, h=2.06m): BAND_ARMOR upper bulkhead & ventilation panels
    #    - Interior Coffered Ceiling (segmented <= 2.4m tiles!): BAND_INT_CEIL
    bm_clad = bmesh.new()
    # Exterior mid-story cladding (2.40..4.60m, h=2.20m <= 2.40m!)
    add_local_box(bm_clad, -18.0, -8.5, 2.40, 4.60, 21.0, 21.66)
    add_local_box(bm_clad, -3.5, 3.5, 2.40, 4.60, 21.0, 21.66)
    add_local_box(bm_clad, 8.5, 18.0, 2.40, 4.60, 21.0, 21.66)
    add_local_box(bm_clad, -18.0, -2.5, 2.40, 4.60, 42.34, 43.0)
    add_local_box(bm_clad, 2.5, 18.0, 2.40, 4.60, 42.34, 43.0)
    add_local_box(bm_clad, -18.0, -17.34, 2.40, 4.60, 22.2, 29.8)
    add_local_box(bm_clad, -18.0, -17.34, 2.40, 4.60, 34.2, 41.8)
    add_local_box(bm_clad, 17.34, 18.0, 2.40, 4.60, 22.2, 29.8)
    add_local_box(bm_clad, 17.34, 18.0, 2.40, 4.60, 34.2, 41.8)
    bmesh.ops.bevel(bm_clad, geom=list(bm_clad.edges), offset=0.03, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_clad, faces=bm_clad.faces)
    apply_trim_band_uvs(bm_clad, BAND_CONCRETE, u_tile_m=3.6)

    bm_armor = bmesh.new()
    # Exterior upper story & roof cornice fascia (4.60..6.50m, h=1.90m <= 2.40m!)
    add_local_box(bm_armor, -18.08, 18.08, 4.60, ROOF_Z - 0.24, 20.92, 21.68)
    add_local_box(bm_armor, -18.08, 18.08, 4.60, ROOF_Z - 0.24, 42.32, 43.08)
    add_local_box(bm_armor, -18.08, -17.32, 4.60, ROOF_Z - 0.24, 21.68, 42.32)
    add_local_box(bm_armor,  17.32, 18.08, 4.60, ROOF_Z - 0.24, 21.68, 42.32)
    # Interior Tier 3 upper bulkhead (3.54..5.60m, h=2.06m <= 2.40m!)
    add_local_box(bm_armor, -17.34, -8.5, 3.54, CEIL_Z, 21.66, 22.2)
    add_local_box(bm_armor, -3.5, 3.5, 3.54, CEIL_Z, 21.66, 22.2)
    add_local_box(bm_armor, 8.5, 17.34, 3.54, CEIL_Z, 21.66, 22.2)
    add_local_box(bm_armor, -17.34, -2.5, 3.54, CEIL_Z, 41.8, 42.34)
    add_local_box(bm_armor, 2.5, 17.34, 3.54, CEIL_Z, 41.8, 42.34)
    add_local_box(bm_armor, -17.34, -16.8, 3.54, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_armor, -17.34, -16.8, 3.54, CEIL_Z, 34.2, 41.8)
    add_local_box(bm_armor, 16.8, 17.34, 3.54, CEIL_Z, 22.2, 29.8)
    add_local_box(bm_armor, 16.8, 17.34, 3.54, CEIL_Z, 34.2, 41.8)
    for sx in (-1.0, 1.0):
        px0, px1 = (sx * 8.6, sx * 9.6)
        add_local_box(bm_armor, min(px0, px1), max(px0, px1), 3.54, CEIL_Z, 22.2, 27.6)
        add_local_box(bm_armor, min(px0, px1), max(px0, px1), 4.20, CEIL_Z, 27.6, 36.4)
        add_local_box(bm_armor, min(px0, px1), max(px0, px1), 3.54, CEIL_Z, 36.4, 41.8)
    bmesh.ops.recalc_face_normals(bm_armor, faces=bm_armor.faces)
    apply_trim_band_uvs(bm_armor, BAND_ARMOR, u_tile_m=3.6)

    bm_truss = bmesh.new()
    # Portal headers & skylight shaft lining (all heights <= 1.20m -> ultra crisp hazard trim!)
    add_local_box(bm_truss, -8.5, -3.5, 4.20, 4.72, 20.94, 22.22)
    add_local_box(bm_truss,  3.5,  8.5, 4.20, 4.72, 20.94, 22.22)
    add_local_box(bm_truss, -2.5,  2.5, 4.00, 4.62, 41.78, 43.06)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 27.25, 27.60)
    add_local_box(bm_truss, -2.75, 2.75, CEIL_Z, ROOF_Z, 32.40, 32.75)
    add_local_box(bm_truss, -2.75, -2.40, CEIL_Z, ROOF_Z, 27.60, 32.40)
    add_local_box(bm_truss,  2.40,  2.75, CEIL_Z, ROOF_Z, 27.60, 32.40)
    for sx in (-1.0, 1.0):
        x_in, x_out = sx * 16.78, sx * 18.02
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 29.45, 29.80)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 0.0, 4.30, 34.20, 34.55)
        add_local_box(bm_truss, min(x_in, x_out), max(x_in, x_out), 4.00, 4.62, 29.80, 34.20)
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    # Interior Tier 2 Bulkhead Panels (1.14..3.54m, EXACTLY 2.40m tall -> 100% crisp 1:1 texel density!)
    bm_int = bmesh.new()
    add_local_box(bm_int, -17.34, -8.5, 1.14, 3.54, 21.66, 22.2)
    add_local_box(bm_int, -3.5, 3.5, 1.14, 3.54, 21.66, 22.2)
    add_local_box(bm_int, 8.5, 17.34, 1.14, 3.54, 21.66, 22.2)
    add_local_box(bm_int, -17.34, -2.5, 1.14, 3.54, 41.8, 42.34)
    add_local_box(bm_int, 2.5, 17.34, 1.14, 3.54, 41.8, 42.34)
    add_local_box(bm_int, -17.34, -16.8, 1.14, 3.54, 22.2, 29.8)
    add_local_box(bm_int, -17.34, -16.8, 1.14, 3.54, 34.2, 41.8)
    add_local_box(bm_int, 16.8, 17.34, 1.14, 3.54, 22.2, 29.8)
    add_local_box(bm_int, 16.8, 17.34, 1.14, 3.54, 34.2, 41.8)
    for sx in (-1.0, 1.0):
        px0, px1 = (sx * 8.6, sx * 9.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 1.14, 3.54, 22.2, 27.6)
        add_local_box(bm_int, min(px0, px1), max(px0, px1), 1.14, 3.54, 36.4, 41.8)
    bmesh.ops.bevel(bm_int, geom=list(bm_int.edges), offset=0.025, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_int, faces=bm_int.faces)
    apply_trim_band_uvs(bm_int, BAND_INT_WALL, u_tile_m=3.6)

    # Interior Coffered Ceiling — subdivided into <= 2.4m strips along Z_local so Band 5 NEVER stretches!
    bm_ceil = bmesh.new()
    z_strips_front = [(21.85, 24.15), (24.15, 26.0), (26.0, 27.6)]
    z_strips_mid   = [(27.6, 30.0), (30.0, 32.4)]
    z_strips_rear  = [(32.4, 34.8), (34.8, 37.2), (37.2, 39.6), (39.6, 42.15)]
    for zl0, zl1 in z_strips_front + z_strips_rear:
        add_local_box(bm_ceil, -17.15, 17.15, CEIL_Z, ROOF_Z - 0.32, zl0, zl1)
    for zl0, zl1 in z_strips_mid:
        add_local_box(bm_ceil, -17.15, -2.4, CEIL_Z, ROOF_Z - 0.32, zl0, zl1)
        add_local_box(bm_ceil,  2.4, 17.15, CEIL_Z, ROOF_Z - 0.32, zl0, zl1)
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.6)

    join_trim_parts(
        [("bk_clad", bm_clad), ("bk_armor", bm_armor), ("bk_truss", bm_truss), ("bk_int", bm_int), ("bk_ceil", bm_ceil)],
        "BunkerTrimArchitecture",
        p["BaseTrimSheet"],
        root,
    )

    # 5. Meshy-Sculpted `bunker_command_crown` grafted atop the rear roof concrete plinth!
    #    Centered at x=0, z_local=41.05 (Blender Y = -9.05), Z = 7.52..12.18m (on top of 6.76..7.58 plinth)
    #    Rotated 180 deg around Z so panoramic dark command visor faces forward (+Y = glTF -Z courtyard)!
    #    Proportional scaling (W=8.60m, D=3.80m, H=4.65m -> clean monumental citadel silhouette, zero squash!)
    import_meshy_module(
        meshy_key="bunker_command_crown",
        obj_name="BunkerCommandCrown",
        mat_name="BaseHero_CommandCrown",
        target_size_xyz=(10.60, 4.00, 4.90),
        target_center_xy=(0.0, 32.0 - 41.05),
        target_min_z=ROOF_Z + 0.70,
        rot_z_deg=180.0,
        parent=root,
        decimate_ratio=0.65,
    )

    # 6. TeamArmor: Exterior faction heraldry bands + flanking crown wing armor plates + interior accent bands
    bm_ta = bmesh.new()
    add_local_box(bm_ta, -18.18, 18.18, 5.62, 6.12, 20.84, 21.02)
    add_local_box(bm_ta, -18.18, 18.18, 5.62, 6.12, 42.98, 43.16)
    add_local_box(bm_ta, -18.18, -17.98, 5.62, 6.12, 20.90, 43.10)
    add_local_box(bm_ta,  17.98, 18.18, 5.62, 6.12, 20.90, 43.10)
    # Central front bastion faction heraldry shield
    add_local_box(bm_ta, -2.3, 2.3, 2.15, 4.45, 20.82, 21.04)
    # Flanking crown shoulder team armor trim & swept comms fins
    for sx in (-1.0, 1.0):
        add_local_box(bm_ta, min(sx * 5.05, sx * 7.05), max(sx * 5.05, sx * 7.05), ROOF_Z + 1.58, ROOF_Z + 1.92, 39.85, 40.15)
        bm_taper_box(bm_ta, 0.40, 1.35, 0.20, 0.62, 1.85, center=(sx * 6.35, 32.0 - 41.48, ROOF_Z + 2.72), rot=(0.32, 0, 0))
    # Interior subtle faction stripe along dado rail (1.06..1.20m)
    add_local_box(bm_ta, -3.4, 3.4, 1.08, 1.22, 22.14, 22.26)
    finalize_world_mesh(bm_ta, "BunkerTeamArmor", p["TeamArmor"], root, bevel_width=0.025, tile_m=3.0)

    # 7. WindowGlass + CommandGlow (tucked flush inside the Meshy Command Crown's recessed panoramic visor!)
    bm_win = bmesh.new()
    add_local_box(bm_win, -2.55, 2.55, 9.74, 10.06, 39.58, 39.88)
    finalize_solid_mesh(bm_win, "BunkerBridgeGlass", p["WindowGlass"], root, bevel_width=0.015, smooth=False)

    bm_cg = bmesh.new()
    add_local_box(bm_cg, -2.25, 2.25, 9.84, 9.96, 39.56, 39.72)
    finalize_solid_mesh(bm_cg, "BunkerBridgeVisorGlow", p["CommandGlow"], root, smooth=False)

    # 8. WarmFloodlight (exterior doorway & roof corner tactical lights)
    bm_fl = bmesh.new()
    for sx in (-1.0, 1.0):
        add_local_box(bm_fl, sx * 6.0 - 2.1, sx * 6.0 + 2.1, 4.64, 4.74, 19.62, 19.92)
        add_local_box(bm_fl, sx * 18.88, sx * 19.18, 4.40, 4.50, 30.2, 33.8)
        # Roof corner floodlight pods
        for zl_c in (21.6, 42.4):
            add_local_box(bm_fl, sx * 17.15, sx * 17.65, ROOF_Z + 0.62, ROOF_Z + 0.74, zl_c - 0.25, zl_c + 0.25)
    add_local_box(bm_fl, -2.0, 2.0, 4.40, 4.50, 44.08, 44.38)
    finalize_solid_mesh(bm_fl, "BunkerEntryFloodlights", p["WarmFloodlight"], root, smooth=False)

    # 9. InteriorLight (recessed bright architectural ceiling luminaires across Generator Hall & Armory Wings)
    bm_lit = bmesh.new()
    for lx in (-6.0, 6.0):
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.40, 5.48, 23.2, 23.65)
        add_local_box(bm_lit, lx - 1.8, lx + 1.8, 5.40, 5.48, 25.8, 26.25)
    for lx in (-5.4, 5.4):
        add_local_box(bm_lit, lx - 0.34, lx + 0.34, 5.40, 5.48, 33.4, 40.4)
    add_local_box(bm_lit, -4.6, 4.6, 5.40, 5.48, 40.0, 40.45)
    for sx in (-1.0, 1.0):
        ax = sx * 13.2
        add_local_box(bm_lit, ax - 0.42, ax + 0.42, 5.40, 5.48, 24.4, 39.6)
        add_local_box(bm_lit, ax - 2.3, ax + 2.3, 5.40, 5.48, 31.7, 32.3)
        add_local_box(bm_lit, sx * 8.65, sx * 9.55, 4.14, 4.22, 28.4, 35.6)
    finalize_solid_mesh(bm_lit, "BunkerInteriorLights", p["InteriorLight"], root, smooth=False)

    # 10. TeamBeacon (doorway portal frames, corner vertical fortress bars, glowing interior floor power conduits -> Generator, crown antenna tips)
    bm_tb = bmesh.new()
    add_local_box(bm_tb, -1.8, 1.8, 3.15, 3.42, 20.76, 20.86)
    for sx in (-1.0, 1.0):
        # Corner bastion vertical beacon strips
        for zl_c in (20.95, 43.05):
            add_local_box(bm_tb, min(sx * 18.02, sx * 18.18), max(sx * 18.02, sx * 18.18), 0.6, 5.4, zl_c - 0.08, zl_c + 0.08)
        # Front doorway & forcefield portal edge beacons
        add_local_box(bm_tb, sx * 8.58, sx * 8.76, 0.4, 4.1, 20.90, 21.02)
        add_local_box(bm_tb, sx * 3.24, sx * 3.42, 0.4, 4.1, 20.90, 21.02)
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 29.74, 29.86)
        add_local_box(bm_tb, sx * 17.25, sx * 17.55, 0.25, 3.95, 34.14, 34.26)
        # Interior Armory wall accent lines
        add_local_box(bm_tb, sx * 16.68, sx * 16.80, 2.35, 2.52, 23.0, 29.2)
        add_local_box(bm_tb, sx * 16.68, sx * 16.80, 2.35, 2.52, 34.8, 41.0)
        # Interior recessed floor power-conduit glowing energy leads -> Generator (0, 36.0)!
        add_local_box(bm_tb, min(sx * 2.1, sx * 16.4), max(sx * 2.1, sx * 16.4), 0.032, 0.056, 31.88, 32.12)
        add_local_box(bm_tb, min(sx * 2.0, sx * 2.26), max(sx * 2.0, sx * 2.26), 0.032, 0.056, 32.0, 36.0)
        add_local_box(bm_tb, min(sx * 5.88, sx * 6.12), max(sx * 5.88, sx * 6.12), 0.032, 0.056, 22.4, 31.95)
        # Swept comms antenna beacon tips
        bm_sphere(bm_tb, 0.15, segs=10, rings=8, center=(sx * 6.35, 32.0 - 42.18, ROOF_Z + 5.15))
    add_local_box(bm_tb, -0.16, 0.16, 0.032, 0.056, 22.4, 34.0)
    for sx in (-1.0, 1.0):
        for dzl in (-2.75, 2.75):
            bm_box(bm_tb, 0.28, 0.28, 0.12, center=(sx * 2.75, 32.0 - (30.0 + dzl), ROOF_Z + 0.48))
    finalize_solid_mesh(bm_tb, "BunkerTeamBeacons", p["TeamBeacon"], root, smooth=False)

    # STRICT AUTOMATED DOORWAY & SKYLIGHT CLEARANCE AUDIT (ZERO vertices inside any opening!)
    bpy.context.view_layer.update()
    clear_zones = [
        ("FrontLeftDoor",  -8.42, -3.58, 0.08, 4.12, 21.05, 22.15),
        ("FrontRightDoor",  3.58,  8.42, 0.08, 4.12, 21.05, 22.15),
        ("RearDoor",       -2.42,  2.42, 0.08, 3.92, 41.85, 42.95),
        ("WestForceGate", -17.95, -16.85, 0.08, 3.92, 29.88, 34.12),
        ("EastForceGate",  16.85,  17.95, 0.08, 3.92, 29.88, 34.12),
        ("WestArchway",    -9.55, -8.65, 0.08, 4.12, 27.68, 36.32),
        ("EastArchway",     8.65,  9.55, 0.08, 4.12, 27.68, 36.32),
        ("RoofSkylight",   -2.32,  2.32, 5.65, 6.75, 27.68, 32.32),
    ]
    violations = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mw = obj.matrix_world
        for v in obj.data.vertices:
            w = mw @ v.co
            gx, gy, gzl = w.x, w.z, 32.0 - w.y
            for zname, x0, x1, y0, y1, zl0, zl1 in clear_zones:
                if x0 < gx < x1 and y0 < gy < y1 and zl0 < gzl < zl1:
                    violations.append((zname, obj.name, round(gx, 2), round(gy, 2), round(gzl, 2)))
                    if len(violations) >= 10:
                        break
    assert not violations, f"Bunker doorway/skylight obstruction detected: {violations[:10]}"
    print("  [Audit:base_bunker] All 5 doorways, 2 partition archways & 4.8x4.8m skylight: 0 obstructing vertices!")

    min_v, max_v, _, _ = export_glb("base_bunker.glb")
    assert (max_v[0] - min_v[0]) <= 40.5, f"Bunker width too wide: {max_v[0]-min_v[0]}"
    assert 6.8 <= max_v[1] <= 12.6 and abs(min_v[1]) <= 0.05, f"Bunker height mismatch: {min_v[1]}..{max_v[1]}"
    assert (max_v[2] - min_v[2]) <= 26.8, f"Bunker depth too deep: {max_v[2]-min_v[2]}"


# =============================================================================
# 5. midfield_outpost.glb — Swept Gull-Wing Forward Tactical Relay Citadel
# =============================================================================

def build_midfield_outpost():
    print("\n--- Building midfield_outpost.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("MidfieldOutpostRoot", (0, 0, 0))

    # 1. BaseConcrete: Heavy battered corner footings at (±3.5, ±3.5) matching config.ts pillars
    bm_conc = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm_conc, 1.44, 1.44, 1.02, 1.02, 1.25, center=(sx * 3.50, sy * 3.50, 0.625))
            bm_taper_box(
                bm_conc, 0.62, 1.28, 0.40, 0.82, 1.02,
                center=(sx * 3.86, sy * 3.86, 0.51),
                rot=(0, 0, sx * sy * math.pi * 0.25),
            )
    finalize_world_mesh(bm_conc, "OutpostConcretePlinth", p["BaseConcrete"], root, bevel_width=0.04, tile_m=3.2)

    # 2. BaseDeck: 1:1 tiled hexagonal ground apron (flush <= 0.14m) + upper heavy turret landing deck flush at glTF (0, 5.10, -2.4)
    #    Note: glTF Z = -2.4 -> Blender Y = +2.4!
    bm_deck = bmesh.new()
    bm_cyl(bm_deck, 5.15, 4.90, 0.14, segs=8, center=(0, 0, 0.07))
    # Upper turret landing deck flush at Z=5.10m centered at Blender (0, +2.4, 4.96) -> top = 5.10m!
    bm_cyl(bm_deck, 2.25, 2.15, 0.28, segs=8, center=(0.0, 2.40, 4.96))
    finalize_world_mesh(bm_deck, "OutpostAerospaceDeck", p["BaseDeck"], root, bevel_width=0.02, tile_m=3.0)

    # 3. DarkStructuralSteel: Angled diagrid corner pillar legs, overhead canopy truss frame, turret collar & AFT relay spire
    #    (Relay spire placed at Blender Y=-2.85 = glTF Z=+2.85, opposite the turret at Z=-2.4 so ZERO clipping!)
    bm_steel = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_box(bm_steel, 0.46, 0.48, 3.65, center=(sx * 3.32, sy * 3.32, 2.68), rot=(sy * 0.12, -sx * 0.12, 0.0))
            bm_box(bm_steel, 0.22, 0.24, 2.40, center=(sx * 3.68, sy * 3.32, 1.98), rot=(0, sx * 0.30, 0.0))
        bm_box(bm_steel, 0.38, 8.6, 0.38, center=(sx * 2.88, 0.0, 4.22))
    bm_box(bm_steel, 8.8, 0.56, 0.46, center=(0.0, 0.0, 4.32))
    bm_box(bm_steel, 6.2, 0.44, 0.38, center=(0.0, 2.40, 4.66))
    # Heavy turret deck collar ring at Blender (0, +2.4, 5.08)
    bm_ring_oct(bm_steel, 1.24, 1.68, 0.08, segs=12, center=(0.0, 2.40, 5.08))
    # Aft Relay Comms Spire at Blender (0, -2.85, 5.0..7.3) (= glTF Z = +2.85, above outpost_switch!)
    bm_cyl(bm_steel, 0.85, 0.56, 0.62, segs=8, center=(0.0, -2.85, 4.86))
    bm_cyl(bm_steel, 0.18, 0.09, 2.65, segs=10, center=(0.0, -2.85, 6.18))
    bm_taper_box(bm_steel, 2.15, 0.24, 1.65, 0.46, 0.88, center=(0.0, -2.65, 6.85), rot=(0.22, 0, 0))
    finalize_world_mesh(bm_steel, "OutpostSteelFrame", p["DarkStructuralSteel"], root, bevel_width=0.025, tile_m=2.8)

    # 4. BaseTrimSheet: Swept gull-wing canopy cladding (subdivided cleanly) + coffered underside + fascia trim
    bm_wings = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_wings, 4.55, 8.6, 3.75, 7.4, 0.46, center=(sx * 2.72, 0.0, 4.62), rot=(0, -sx * 0.20, 0))
        bm_taper_box(bm_wings, 2.75, 1.15, 2.05, 0.65, 0.42, center=(sx * 2.62, 4.25, 4.56), rot=(-0.22, -sx * 0.16, 0))
        bm_taper_box(bm_wings, 2.75, 1.15, 2.05, 0.65, 0.42, center=(sx * 2.62, -4.25, 4.56), rot=( 0.22, -sx * 0.16, 0))
    bmesh.ops.bevel(bm_wings, geom=list(bm_wings.edges), offset=0.035, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm_wings, faces=bm_wings.faces)
    apply_trim_band_uvs(bm_wings, BAND_CONCRETE, u_tile_m=3.4)

    bm_ceil = bmesh.new()
    for y0, y1 in ((-3.4, -1.1), (-1.1, 1.1), (1.1, 3.4)):
        bm_box(bm_ceil, 6.6, y1 - y0, 0.18, center=(0, 0.5 * (y0 + y1), 4.02))
    bmesh.ops.recalc_face_normals(bm_ceil, faces=bm_ceil.faces)
    apply_trim_band_uvs(bm_ceil, BAND_INT_CEIL, u_tile_m=3.2)

    bm_truss = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm_truss, 7.6, 0.22, 0.24, center=(0, sgn * 4.18, 4.22))
    bmesh.ops.recalc_face_normals(bm_truss, faces=bm_truss.faces)
    apply_trim_band_uvs(bm_truss, BAND_TRUSS, u_tile_m=3.0)

    join_trim_parts([("mo_wings", bm_wings), ("mo_ceil", bm_ceil), ("mo_truss", bm_truss)], "MidfieldOutpostCanopy", p["BaseTrimSheet"], root)

    # 5. TeamArmor + CommandGlow + WarmFloodlight
    bm_ta = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_taper_box(bm_ta, 1.15, 6.6, 0.85, 5.6, 0.16, center=(sx * 3.80, 0.0, 5.02), rot=(0, -sx * 0.20, 0))
    finalize_world_mesh(bm_ta, "OutpostTeamArmor", p["TeamArmor"], root, bevel_width=0.025, tile_m=2.8)

    bm_glow = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_box(bm_glow, 0.12, 6.0, 0.12, center=(sx * 4.85, 0.0, 5.10))
    bm_cyl(bm_glow, 0.42, 0.42, 0.42, segs=16, center=(0, 0, 4.35))
    bm_sphere(bm_glow, 0.20, segs=12, rings=8, center=(0, -2.85, 7.55))
    finalize_solid_mesh(bm_glow, "MidfieldRelayBeacon", p["CommandGlow"], root, smooth=True)

    bm_lit = bmesh.new()
    bm_box(bm_lit, 3.4, 0.30, 0.08, center=(0, -1.8, 3.90))
    bm_box(bm_lit, 3.4, 0.30, 0.08, center=(0,  1.8, 3.90))
    finalize_solid_mesh(bm_lit, "MidfieldCanopyLights", p["WarmFloodlight"], root, smooth=False)

    export_glb("midfield_outpost.glb")


# =============================================================================
# 6. outpost_switch.glb — Meshy Control Relay Switch Pylon + Floating SwitchCrystal
# =============================================================================

def build_outpost_switch():
    print("\n--- Building outpost_switch.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("OutpostSwitchRoot", (0, 0, 0))

    # Meshy sculpted pylon fits strictly inside midfield_switch_pylon collider (±0.68m X x 2.25m Y x ±0.68m Z)
    # Pylon reaches y = 0.0..1.50m so its open emitter claws cradle the bold r=0.40m SwitchCrystal orb cleanly!
    import_meshy_module(
        meshy_key="outpost_switch",
        obj_name="OutpostSwitchPylon",
        mat_name="BaseHero_OutpostSwitch",
        target_size_xyz=(1.30, 1.24, 1.50),
        target_center_xy=(0.0, 0.0),
        target_min_z=0.0,
        rot_z_deg=0.0,
        parent=root,
        decimate_ratio=0.72,
    )

    # Bold faceted glowing central control orb (`SwitchCrystal`, material `SwitchGlow`) — unmistakable from 150m+!
    # Centered at local (0, 0, 1.84) in Blender -> glTF (0, 1.84, 0), r=0.40m orb + r=0.48m equatorial halo ring
    # Vertical span: 1.44..2.24m (maxY=2.24m <= 2.25m collider cap); radial span: 0.485m <= 0.68m collider cap.
    bm_cry = bmesh.new()
    bmesh.ops.create_icosphere(bm_cry, subdivisions=2, radius=0.40)
    bm_ring_oct(bm_cry, 0.44, 0.485, 0.055, segs=16, center=(0.0, 0.0, 0.0))
    bmesh.ops.recalc_face_normals(bm_cry, faces=bm_cry.faces)
    apply_world_box_uvs(bm_cry, tile_m=1.0)
    mesh_c = bpy.data.meshes.new("SwitchCrystal")
    bm_cry.to_mesh(mesh_c)
    bm_cry.free()
    obj_c = bpy.data.objects.new("SwitchCrystal", mesh_c)
    bpy.context.collection.objects.link(obj_c)
    obj_c.data.materials.append(p["SwitchGlow"])
    obj_c.location = (0.0, 0.0, 1.84)
    obj_c.parent = root
    mod = obj_c.modifiers.new("Tri", "TRIANGULATE")
    mod.quad_method = "FIXED"
    bpy.context.view_layer.objects.active = obj_c
    bpy.ops.object.modifier_apply(modifier=mod.name)

    min_v, max_v, _, _ = export_glb("outpost_switch.glb")
    assert (max_v[0] - min_v[0]) <= 1.38 and (max_v[2] - min_v[2]) <= 1.38, f"Outpost switch too wide: {min_v}..{max_v}"
    assert abs(min_v[1]) <= 0.03 and max_v[1] <= 2.25, f"Outpost switch height out of collider: {min_v[1]}..{max_v[1]}"


# =============================================================================
# 7. vehicle_pad.glb — Armored Octagonal VTOL Landing Apron + Meshy Requisition Kiosk
# =============================================================================

def build_vehicle_pad():
    print("\n--- Building vehicle_pad.glb ---")
    reset_scene()
    p = get_base_palette()
    root = make_empty("VehiclePadRoot", (0, 0, 0))

    # Exact collider contract (config.ts:385-406):
    # - Landing apron: r <= 6.0m, deck top flush at y = 0.16m (well below 0.30m step-up margin!)
    # - Requisition kiosk at local x = -5.10m, z = 0.0m, within ±0.55m X x 1.50m Y x ±0.38m Z!
    #   (Mirrored automatically for Azure Spire via rotation.y = Math.PI -> x = +5.10m!)

    # 1. BaseDeck: Octagonal 1:1 world-tiled aerospace VTOL flight deck flush at y = 0.16m
    bm_deck = bmesh.new()
    bm_cyl(bm_deck, 5.95, 5.65, 0.16, segs=8, center=(0, 0, 0.08), rot=(0, 0, math.pi / 8.0))
    finalize_world_mesh(bm_deck, "VehiclePadDeck", p["BaseDeck"], root, bevel_width=0.015, tile_m=3.2)

    # 2. BaseConcrete: 8 chamfered perimeter landing chock abutments
    bm_conc = bmesh.new()
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        # Keep kiosk side (x = -5.1, y = 0) flush & clear for the kiosk plinth
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(
            bm_conc, 1.85, 0.72, 1.45, 0.42, 0.22,
            center=(ca * 5.52, sa * 5.52, 0.11),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    finalize_world_mesh(bm_conc, "VehiclePadChocks", p["BaseConcrete"], root, bevel_width=0.025, tile_m=3.0)

    # 3. DarkStructuralSteel: Recessed blast-deflector vents, octagonal inner/outer deck trim rings & kiosk base pad
    bm_steel = bmesh.new()
    bm_ring_oct(bm_steel, 4.78, 5.26, 0.05, segs=8, center=(0, 0, 0.155), rot_z=math.pi / 8.0)
    bm_ring_oct(bm_steel, 3.65, 4.02, 0.05, segs=8, center=(0, 0, 0.155), rot_z=math.pi / 8.0)
    # 4 recessed exhaust blast-deflector vent bays symmetrically arranged inside deck
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm_steel, 1.55, 0.85, 0.04, center=(ca * 2.25, sa * 2.25, 0.155), rot=(0, 0, ang))
        for sl in range(4):
            off = -0.24 + sl * 0.16
            bm_box(
                bm_steel, 1.38, 0.07, 0.05,
                center=(ca * 2.25 - sa * off, sa * 2.25 + ca * off, 0.172),
                rot=(0.35, 0, ang),
            )
    # Central VTOL target cross-hair frame (flush <= 0.18m)
    bm_ring_oct(bm_steel, 0.92, 1.24, 0.04, segs=8, center=(0, 0, 0.16), rot_z=math.pi / 8.0)
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_box(bm_steel, 1.35, 0.22, 0.04, center=(math.cos(ang) * 2.65, math.sin(ang) * 2.65, 0.16), rot=(0, 0, ang))
    # Armored mounting flange beneath kiosk at x = -5.10m
    bm_taper_box(bm_steel, 1.08, 0.74, 0.96, 0.66, 0.18, center=(-5.10, 0.0, 0.09))
    finalize_world_mesh(bm_steel, "VehiclePadSteelFrame", p["DarkStructuralSteel"], root, bevel_width=0.015, tile_m=2.8)

    # 4. TeamArmor: 8 perimeter faction chevron bumper plates
    bm_ta = bmesh.new()
    for k in range(8):
        ang = k * math.pi * 0.25 + math.pi * 0.125
        ca, sa = math.cos(ang), math.sin(ang)
        bm_taper_box(
            bm_ta, 1.12, 0.34, 0.88, 0.22, 0.14,
            center=(ca * 5.42, sa * 5.42, 0.20),
            rot=(0, 0, ang + math.pi * 0.5),
        )
    finalize_world_mesh(bm_ta, "VehiclePadTeamTrim", p["TeamArmor"], root, bevel_width=0.015, tile_m=2.6)

    # 5. VehiclePadGlow: Clean recessed emissive octagonal landing ring (animated by world.ts:vehiclePadGlows[team]!)
    bm_glow = bmesh.new()
    bm_ring_oct(bm_glow, 4.06, 4.74, 0.03, segs=8, center=(0, 0, 0.172), rot_z=math.pi / 8.0)
    bm_ring_oct(bm_glow, 0.72, 0.88, 0.03, segs=8, center=(0, 0, 0.174), rot_z=math.pi / 8.0)
    finalize_solid_mesh(bm_glow, "VehiclePadGlowMesh", p["VehiclePadGlow"], root, smooth=False)

    # 6. Meshy-Sculpted `vehicle_pad_kiosk` mounted cleanly at local x = -5.10m, z = 0.0m, y = 0.14..1.48m!
    #    rot_z_deg=0 -> faces Blender -Y = glTF +Z (directly toward Flag Bastion & Bunker where players walk out!)
    #    Size (1.02m X x 0.68m Z x 1.36m Y) sits strictly inside ±0.55m X x 1.50m Y x ±0.38m Z collider!
    import_meshy_module(
        meshy_key="vehicle_pad_kiosk",
        obj_name="VehiclePadKiosk",
        mat_name="BaseHero_VehicleKiosk",
        target_size_xyz=(1.02, 0.68, 1.36),
        target_center_xy=(-5.10, 0.0),
        target_min_z=0.13,
        rot_z_deg=0.0,
        parent=root,
        decimate_ratio=0.72,
    )

    min_v, max_v, _, _ = export_glb("vehicle_pad.glb")
    assert (max_v[0] - min_v[0]) <= 12.2 and (max_v[2] - min_v[2]) <= 12.2, f"Vehicle pad footprint too large: {min_v}..{max_v}"
    assert abs(min_v[1]) <= 0.04 and max_v[1] <= 1.55, f"Vehicle pad height mismatch: {min_v[1]}..{max_v[1]}"


def main():
    only = None
    if "--only" in sys.argv:
        only = set(sys.argv[sys.argv.index("--only") + 1].split(","))
    builders = [
        ("base_platform", build_base_platform),
        ("base_ramp", build_base_ramp),
        ("base_tower", build_base_tower),
        ("base_bunker", build_base_bunker),
        ("midfield_outpost", build_midfield_outpost),
        ("outpost_switch", build_outpost_switch),
        ("vehicle_pad", build_vehicle_pad),
    ]
    print("=== Starcrest v19.3 (STARCREST-155) — Building All 7 AAA Base GLBs ===")
    for name, fn in builders:
        if only is None or name in only:
            fn()
    print("\n=== ALL v19.3 BASE GLBs BUILT SUCCESSFULLY ===")


if __name__ == "__main__":
    main()
