"""
Starcrest v19.0 (STARCREST-150 / STARCREST-151) — Blender 5.3.1 Meshy Weapon Ingest & Studio Sheet Pipeline

Imports raw Meshy AI GLBs from assets_raw/meshy/weapon_<key>.glb, normalizes orientation (-Z forward, +Y up),
scales & aligns grip origin to Starcrest's viewmodel_arms / third-person WeaponMount envelope, attaches
required runtime sub-meshes & anchors (MuzzlePoint, SpinDisc, BarrelCluster + BarrelTipHeat + EjectPort, AmmoDrum),
exports clean GLBs to assets_raw/baked_glb/weapon_<key>.glb, and renders Cycles Metal studio + 1P contact sheets.

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/ingest_meshy_weapons.py -- \
    [--manifest scripts/meshy_weapons_manifest.json] \
    [--only discus,chaingun] \
    [--render-sheet /tmp/starcrest-v19-0-meshy-weapons-studio.jpg] \
    [--render-1p-sheet /tmp/starcrest-v19-0-meshy-weapons-1p.jpg] \
    [--render-only] [--samples 20]
"""

import argparse
import json
import math
import os
import subprocess
import sys
import time
import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_MESHY_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "meshy")
BAKED_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
TILE_DIR = "/tmp/starcrest_v19_0_weapon_tiles"
ARMS_DECODED_GLB = os.path.join(PROJECT_ROOT, "assets_raw", "tmp_viewmodel_arms_uncompressed.glb")

os.makedirs(BAKED_DIR, exist_ok=True)
os.makedirs(TILE_DIR, exist_ok=True)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", default="scripts/meshy_weapons_manifest.json")
    p.add_argument("--only", default="")
    p.add_argument("--render-sheet", default="")
    p.add_argument("--render-1p-sheet", default="")
    p.add_argument("--render-only", action="store_true")
    p.add_argument("--samples", type=int, default=20)
    return p.parse_args(argv)


def gltf_to_blender(v):
    """Convert glTF (+X right, +Y up, -Z forward) to Blender (+X right, +Y forward, +Z up)."""
    return Vector((v[0], -v[2], v[1]))


def blender_to_gltf(v):
    """Convert Blender (+X right, +Y forward, +Z up) to glTF (+X right, +Y up, -Z forward)."""
    return (v[0], v[2], -v[1])


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    return scene


def configure_cycles(scene, samples=20, width=840, height=520):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    if hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 4
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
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


def make_empty(name, loc=(0, 0, 0), parent=None):
    emp = bpy.data.objects.new(name, None)
    emp.location = loc
    bpy.context.scene.collection.objects.link(emp)
    if parent is not None:
        emp.parent = parent
    return emp


def ensure_uv_layer(mesh_obj):
    me = mesh_obj.data
    if not me.uv_layers:
        bm = bmesh.new()
        bm.from_mesh(me)
        uv_layer = bm.loops.layers.uv.new("UVMap")
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for loop in f.loops:
                co = loop.vert.co
                if az >= ax and az >= ay:
                    u, v = co.x * 2.5 + 0.5, co.y * 2.5 + 0.5
                elif ax >= ay:
                    u, v = co.y * 2.5 + 0.5, co.z * 2.5 + 0.5
                else:
                    u, v = co.x * 2.5 + 0.5, co.z * 2.5 + 0.5
                loop[uv_layer].uv = (u, v)
        bm.to_mesh(me)
        bm.free()
        me.update()


def count_mesh_tris(mesh_obj):
    me = mesh_obj.data
    return sum(max(0, len(p.vertices) - 2) for p in me.polygons)


def world_bbox(mesh_obj):
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    mw = mesh_obj.matrix_world
    for v in mesh_obj.data.vertices:
        p = mw @ v.co
        mn.x = min(mn.x, p.x)
        mn.y = min(mn.y, p.y)
        mn.z = min(mn.z, p.z)
        mx.x = max(mx.x, p.x)
        mx.y = max(mx.y, p.y)
        mx.z = max(mx.z, p.z)
    return mn, mx


def sanitize_chassis_material(mat, target_name):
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
    # Disconnect Alpha so opaque Meshy chassis never exports alphaMode: BLEND
    if "Alpha" in bsdf.inputs:
        for link in list(bsdf.inputs["Alpha"].links):
            nt.links.remove(link)
        bsdf.inputs["Alpha"].default_value = 1.0
    # Ensure non-color textures keep linear colorspace
    for node in nt.nodes:
        if node.type == "TEX_IMAGE" and node.image:
            is_color = False
            for out_link in node.outputs["Color"].links:
                to_sock = out_link.to_socket.name if out_link.to_socket else ""
                if to_sock in ("Base Color", "Emission Color"):
                    is_color = True
            if is_color:
                try:
                    node.image.colorspace_settings.name = "sRGB"
                except Exception:
                    pass
            else:
                try:
                    node.image.colorspace_settings.name = "Non-Color"
                except Exception:
                    pass


def make_pbr_material(name, base_color=(0.25, 0.27, 0.30, 1.0), metallic=0.85, roughness=0.35, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        bsdf.inputs["Base Color"].default_value = base_color
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if emission is not None and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def create_mesh_from_bmesh(name, bm, mat, loc=(0, 0, 0), parent=None):
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, me)
    obj.location = loc
    bpy.context.scene.collection.objects.link(obj)
    ensure_uv_layer(obj)
    if parent is not None:
        obj.parent = parent
    return obj


def add_cylinder_bm(bm, radius, length, segs=18, center=(0, 0, 0), axis="Y", hollow_inner=None):
    """Add a solid or hollow cylinder oriented along axis ('X', 'Y', or 'Z')."""
    if axis == "Z":
        rot = Matrix.Identity(4)
    elif axis == "Y":
        rot = Matrix.Rotation(math.pi * 0.5, 4, "X")
    else:
        rot = Matrix.Rotation(math.pi * 0.5, 4, "Y")
    xf = Matrix.Translation(Vector(center)) @ rot

    if hollow_inner is None:
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segs,
            radius1=radius,
            radius2=radius,
            depth=length,
            matrix=xf,
        )
    else:
        half = length * 0.5
        rings = []
        for z_off in (-half, half):
            outer = []
            inner = []
            for i in range(segs):
                a = 2.0 * math.pi * i / segs
                ca, sa = math.cos(a), math.sin(a)
                outer.append(bm.verts.new(xf @ Vector((ca * radius, sa * radius, z_off))))
                inner.append(bm.verts.new(xf @ Vector((ca * hollow_inner, sa * hollow_inner, z_off))))
            rings.append((outer, inner))
        o0, i0 = rings[0]
        o1, i1 = rings[1]
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((o0[i], o0[j], o1[j], o1[i]))
            bm.faces.new((i0[j], i0[i], i1[i], i1[j]))
            bm.faces.new((o0[j], o0[i], i0[i], i0[j]))
            bm.faces.new((o1[i], o1[j], i1[j], i1[i]))


def build_discus_spin_disc(special, root):
    pos_b = gltf_to_blender(special["pos"])
    radius = float(special.get("radius", 0.068))
    thickness = float(special.get("thickness", 0.014))

    bm = bmesh.new()
    # Chamfered outer glowing plasma disc ring + dark energy core hub (all 1 primitive, DiscusPlasmaCyan)
    segs = 28
    # Outer glowing disc body
    add_cylinder_bm(bm, radius, thickness * 0.65, segs=segs, center=(0, 0, 0), axis="Z")
    # Chamfered upper/lower bevel rims
    for sgn in (-1.0, 1.0):
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segs,
            radius1=radius if sgn > 0 else radius * 0.72,
            radius2=radius * 0.72 if sgn > 0 else radius,
            depth=thickness * 0.35,
            matrix=Matrix.Translation((0, 0, sgn * thickness * 0.45)),
        )
    # 6 radial energy vanes for visible spin motion
    for k in range(6):
        ang = k * math.pi / 3.0
        rot = Matrix.Rotation(ang, 4, "Z")
        bmesh.ops.create_cube(
            bm,
            size=1.0,
            matrix=rot
            @ Matrix.Translation((radius * 0.52, 0, 0))
            @ Matrix.Diagonal((radius * 0.52, 0.010, thickness * 1.12, 1.0)),
        )
    mat_cyan = make_pbr_material(
        "DiscusPlasmaCyan",
        base_color=(0.18, 0.92, 1.0, 1.0),
        metallic=0.35,
        roughness=0.18,
        emission=(0.12, 0.92, 1.0),
        emission_strength=4.5,
    )
    return create_mesh_from_bmesh("SpinDisc", bm, mat_cyan, loc=pos_b, parent=root)


def trim_chassis_front(chassis_obj, trim_front_z_gltf):
    """Trim chassis mesh polygons whose centroid lies forward of trim_front_z_gltf (i.e. Blender y > -trim_front_z_gltf)."""
    if trim_front_z_gltf is None:
        return
    y_cut = -float(trim_front_z_gltf)
    bm = bmesh.new()
    bm.from_mesh(chassis_obj.data)
    to_del = [f for f in bm.faces if f.calc_center_median().y > y_cut]
    if to_del:
        bmesh.ops.delete(bm, geom=to_del, context="FACES")
        # Clean loose verts/edges
        loose_v = [v for v in bm.verts if not v.link_faces]
        if loose_v:
            bmesh.ops.delete(bm, geom=loose_v, context="VERTS")
        bm.to_mesh(chassis_obj.data)
        chassis_obj.data.update()
    bm.free()


def build_chaingun_special(special, chassis_obj, root):
    trim_z = special.get("trimFrontZ")
    if trim_z is not None:
        trim_chassis_front(chassis_obj, trim_z)

    center_b = gltf_to_blender(special["barrelCenter"])
    barrel_len = float(special.get("barrelLength", 0.44))
    tip_len = float(special.get("barrelTipLength", 0.14))
    cluster_r = float(special.get("clusterRadius", 0.034))
    tube_r = float(special.get("tubeRadius", 0.011))

    # Main 6-barrel gatling cluster (pivots at center_b; local Y = glTF -Z)
    bm = bmesh.new()
    for k in range(6):
        ang = k * math.pi / 3.0
        ox = math.cos(ang) * cluster_r
        oz = math.sin(ang) * cluster_r
        add_cylinder_bm(bm, tube_r, barrel_len, segs=12, center=(ox, 0.0, oz), axis="Y", hollow_inner=tube_r * 0.56)
    # Central drive spindle
    add_cylinder_bm(bm, cluster_r * 0.36, barrel_len * 1.02, segs=12, center=(0, 0, 0), axis="Y")
    # 3 ventilated barrel clamp collars
    for frac in (-0.36, 0.04, 0.34):
        add_cylinder_bm(bm, cluster_r + tube_r + 0.006, 0.022, segs=20, center=(0, barrel_len * frac, 0), axis="Y")

    # Shared CC0 mechanical gunmetal material (zero extra texture KB in optimize_assets.mjs!)
    mat_barrels = make_pbr_material(
        "GunmetalBarrels",
        base_color=(0.24, 0.26, 0.29, 1.0),
        metallic=0.88,
        roughness=0.32,
    )
    cluster_obj = create_mesh_from_bmesh("BarrelCluster", bm, mat_barrels, loc=center_b, parent=root)

    # Dynamic overheat muzzle tips (parented to BarrelCluster so they spin together!)
    bm_tips = bmesh.new()
    tip_y = barrel_len * 0.5 - tip_len * 0.35
    for k in range(6):
        ang = k * math.pi / 3.0
        ox = math.cos(ang) * cluster_r
        oz = math.sin(ang) * cluster_r
        add_cylinder_bm(
            bm_tips,
            tube_r * 1.08,
            tip_len,
            segs=12,
            center=(ox, tip_y, oz),
            axis="Y",
            hollow_inner=tube_r * 0.55,
        )
    # Front perforated muzzle collar
    add_cylinder_bm(bm_tips, cluster_r + tube_r + 0.007, 0.020, segs=20, center=(0, barrel_len * 0.44, 0), axis="Y")

    mat_heat = make_pbr_material(
        "BarrelTipHeat",
        base_color=(0.24, 0.22, 0.20, 1.0),
        metallic=0.86,
        roughness=0.28,
        emission=(0.0, 0.0, 0.0),
        emission_strength=0.0,
    )
    create_mesh_from_bmesh("ChaingunBarrelTips", bm_tips, mat_heat, loc=(0, 0, 0), parent=cluster_obj)

    eject_b = gltf_to_blender(special.get("ejectPort", [0.072, 0.048, -0.08]))
    make_empty("EjectPort", eject_b, root)
    return cluster_obj


def build_grenade_drum(special, root):
    pos_b = gltf_to_blender(special["pos"])
    radius = float(special.get("radius", 0.056))
    length = float(special.get("length", 0.125))

    bm = bmesh.new()
    # Central axle + 6 fluted cylindrical grenade chambers around local Y (glTF Z)
    add_cylinder_bm(bm, radius * 0.58, length * 1.04, segs=18, center=(0, 0, 0), axis="Y")
    chamber_r = radius * 0.34
    orbit_r = radius * 0.66
    for k in range(6):
        ang = k * math.pi / 3.0
        ox = math.cos(ang) * orbit_r
        oz = math.sin(ang) * orbit_r
        add_cylinder_bm(bm, chamber_r, length * 0.96, segs=12, center=(ox, 0, oz), axis="Y")
    # Front/rear indexing endplates
    for sgn in (-0.46, 0.46):
        add_cylinder_bm(bm, radius * 0.96, length * 0.08, segs=18, center=(0, length * sgn, 0), axis="Y")

    mat_drum = make_pbr_material(
        "GunmetalDrum",
        base_color=(0.14, 0.16, 0.18, 1.0),
        metallic=0.84,
        roughness=0.34,
    )
    return create_mesh_from_bmesh("AmmoDrum", bm, mat_drum, loc=pos_b, parent=root)


def ingest_single_weapon(asset):
    key = asset["key"]
    asset_key = asset["assetKey"]
    raw_glb = os.path.join(RAW_MESHY_DIR, f"{asset_key}.glb")
    out_glb = os.path.join(BAKED_DIR, f"{asset_key}.glb")

    if not os.path.exists(raw_glb):
        raise FileNotFoundError(f"Missing raw Meshy GLB: {raw_glb}")

    reset_scene()
    bpy.ops.import_scene.gltf(filepath=raw_glb)

    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError(f"No mesh objects found in {raw_glb}")

    # Bake world transforms directly into mesh vertices and clear parents
    for o in mesh_objs:
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
        o.data.transform(mw)
        o.data.update()

    # Delete non-mesh imported empties/lights/cameras
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            bpy.data.objects.remove(o, do_unlink=True)

    # Join all imported meshes into a single weapon chassis object
    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    if len(mesh_objs) > 1:
        bpy.ops.object.join()
    chassis = bpy.context.view_layer.objects.active
    chassis.name = asset["chassisNode"]

    # Ensure clean material name WeaponChassis_<key>
    if len(chassis.data.materials) == 0:
        chassis.data.materials.append(make_pbr_material(asset["materialName"]))
    else:
        sanitize_chassis_material(chassis.data.materials[0], asset["materialName"])
        # Keep primitive count minimal (<= 2 chassis slots max)
        for idx in range(1, len(chassis.data.materials)):
            if chassis.data.materials[idx]:
                sanitize_chassis_material(chassis.data.materials[idx], f"{asset['materialName']}_sub{idx}")

    ensure_uv_layer(chassis)

    # Optional decimation if raw Meshy mesh exceeds target ceiling
    raw_tris = count_mesh_tris(chassis)
    max_tris = int(asset.get("maxTris", 8500))
    if raw_tris > max_tris:
        dec = chassis.modifiers.new(name="BudgetDecimate", type="DECIMATE")
        dec.ratio = max(0.35, min(0.95, (max_tris - 500) / float(raw_tris)))
        bpy.context.view_layer.objects.active = chassis
        bpy.ops.object.modifier_apply(modifier=dec.name)

    # Step 1: Auto-align longest horizontal axis to Blender Y (glTF -Z)
    mn, mx = world_bbox(chassis)
    sz = mx - mn
    auto_yaw = 0.0
    if sz.x > sz.y * 1.15:
        auto_yaw = math.pi * 0.5

    yaw_rad = auto_yaw + math.radians(float(asset.get("yawDeg", 0.0)))
    pitch_rad = math.radians(float(asset.get("pitchDeg", 0.0)))
    roll_rad = math.radians(float(asset.get("rollDeg", 0.0)))
    rot_m = Euler((pitch_rad, roll_rad, yaw_rad), "XYZ").to_matrix().to_4x4()
    chassis.data.transform(rot_m)
    chassis.data.update()

    # Step 2: Uniform scale to target bounding envelope
    mn, mx = world_bbox(chassis)
    sz = mx - mn
    target_len_y = float(asset["targetLengthZ"])
    max_w_x = float(asset.get("maxWidthX", 0.25)) * 1.25
    max_h_z = float(asset.get("maxHeightY", 0.38)) * 1.25
    scale = target_len_y / max(sz.y, 1e-4)
    if sz.x * scale > max_w_x:
        scale = min(scale, max_w_x / max(sz.x, 1e-4))
    if sz.z * scale > max_h_z:
        scale = min(scale, max_h_z / max(sz.z, 1e-4))
    scale *= float(asset.get("scaleOverride", 1.0))

    chassis.data.transform(Matrix.Scale(scale, 4))
    chassis.data.update()

    # Step 3: Translate to grip-aligned target bounds
    mn, mx = world_bbox(chassis)
    center = (mn + mx) * 0.5 + Vector((0.0, 0.04, 0.0))
    target_mid_y = ((-float(asset["targetMinZ"])) + (-float(asset["targetMaxZ"]))) * 0.5
    target_mid_z = float(asset.get("targetCenterY", 0.0))
    pos_off_gltf = asset.get("posOffset", [0.0, 0.0, 0.0])
    pos_off_b = gltf_to_blender(pos_off_gltf)

    shift = Vector((-center.x + pos_off_b.x, target_mid_y - center.y + pos_off_b.y, target_mid_z - center.z + pos_off_b.z))
    chassis.data.transform(Matrix.Translation(shift))
    chassis.data.update()

    # Step 4: Build hierarchy under root empty
    root = make_empty(asset["rootNode"], (0, 0, 0))
    chassis.parent = root

    # Step 5: Interactive sub-meshes
    special = asset.get("special")
    extra_objs = []
    if special:
        stype = special.get("type")
        if stype == "spinDisc":
            extra_objs.append(build_discus_spin_disc(special, root))
        elif stype == "chaingun":
            extra_objs.append(build_chaingun_special(special, chassis, root))
        elif stype == "ammoDrum":
            extra_objs.append(build_grenade_drum(special, root))

    bpy.context.view_layer.update()

    # Step 6: Compute MuzzlePoint from actual frontmost geometry (or manifest override)
    if asset.get("muzzleOffset"):
        muzzle_b = gltf_to_blender(asset["muzzleOffset"])
    else:
        all_meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
        max_y = -1e9
        for o in all_meshes:
            _, omx = world_bbox(o)
            max_y = max(max_y, omx.y)
        front_pts = []
        for o in all_meshes:
            mw = o.matrix_world
            for v in o.data.vertices:
                p = mw @ v.co
                if p.y >= max_y - 0.035:
                    front_pts.append(p)
        if front_pts:
            cx = sum(p.x for p in front_pts) / len(front_pts)
            cz = sum(p.z for p in front_pts) / len(front_pts)
            cx = max(-0.035, min(0.035, cx))
            muzzle_b = Vector((cx, max_y + 0.012, cz))
        else:
            muzzle_b = gltf_to_blender(asset["muzzleFallback"])

    make_empty("MuzzlePoint", muzzle_b, root)

    # Final stats & export
    final_tris = sum(count_mesh_tris(o) for o in bpy.context.scene.objects if o.type == "MESH")
    mn_all = Vector((1e9, 1e9, 1e9))
    mx_all = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            omn, omx = world_bbox(o)
            mn_all = Vector((min(mn_all.x, omn.x), min(mn_all.y, omn.y), min(mn_all.z, omn.z)))
            mx_all = Vector((max(mx_all.x, omx.x), max(mx_all.y, omx.y), max(mx_all.z, omx.z)))

    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )

    gl_min = blender_to_gltf(Vector((mn_all.x, mx_all.y, mn_all.z)))
    gl_max = blender_to_gltf(Vector((mx_all.x, mn_all.y, mx_all.z)))
    gl_muzzle = blender_to_gltf(muzzle_b)
    print(
        f"[ingest] {asset_key:<16} tris={final_tris:>5} (raw={raw_tris:>5}) "
        f"glTF_Z=[{gl_min[2]:.3f}..{gl_max[2]:.3f}] glTF_Y=[{gl_min[1]:.3f}..{gl_max[1]:.3f}] "
        f"muzzle=({gl_muzzle[0]:.3f},{gl_muzzle[1]:.3f},{gl_muzzle[2]:.3f}) "
        f"out={(os.path.getsize(out_glb)/1024):.1f} KB"
    )
    return {
        "assetKey": asset_key,
        "tris": final_tris,
        "muzzleGltf": gl_muzzle,
    }


def setup_studio_world(scene, bg_rgb=(0.045, 0.055, 0.072)):
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (*bg_rgb, 1.0)
    bg.inputs["Strength"].default_value = 0.85
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # 3-point hero aerospace lighting
    def add_area(name, loc, target, energy, size, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy
        ld.size = size
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        direction = Vector(target) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    add_area("KeyLight", (1.4, 1.1, 1.3), (0, 0.15, 0), 160.0, 1.2, (1.0, 0.97, 0.93))
    add_area("FillLight", (-1.5, 0.6, 0.6), (0, 0.15, 0), 75.0, 1.8, (0.76, 0.88, 1.0))
    add_area("RimLight", (-0.6, -1.5, 1.0), (0, 0.15, 0), 130.0, 0.9, (0.62, 0.90, 1.0))


def add_muzzle_arrow_marker(muzzle_pos_b, scene):
    """Add a bright cyan -Z forward indicator arrow at MuzzlePoint for visual orientation verification."""
    bm = bmesh.new()
    # Shaft along +Y (glTF -Z forward)
    add_cylinder_bm(bm, 0.0045, 0.085, segs=10, center=(0, 0.045, 0), axis="Y")
    # Cone tip pointing +Y
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=12,
        radius1=0.015,
        radius2=0.0,
        depth=0.036,
        matrix=Matrix.Translation((0, 0.105, 0)) @ Matrix.Rotation(-math.pi * 0.5, 4, "X"),
    )
    mat = make_pbr_material(
        "MuzzleArrowIndicator",
        base_color=(0.1, 0.95, 1.0, 1.0),
        metallic=0.0,
        roughness=0.2,
        emission=(0.0, 0.82, 1.0),
        emission_strength=2.6,
    )
    obj = create_mesh_from_bmesh("StudioMuzzleArrow", bm, mat, loc=muzzle_pos_b)
    return obj


def render_studio_sheet(assets, out_path, samples=20):
    tiles = []
    for asset in assets:
        asset_key = asset["assetKey"]
        glb_path = os.path.join(BAKED_DIR, f"{asset_key}.glb")
        if not os.path.exists(glb_path):
            continue
        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=840, height=520)
        setup_studio_world(scene)

        bpy.ops.import_scene.gltf(filepath=glb_path)

        # Compute bounds & find MuzzlePoint
        mn = Vector((1e9, 1e9, 1e9))
        mx = Vector((-1e9, -1e9, -1e9))
        muzzle_loc = None
        for o in scene.objects:
            if o.name == "MuzzlePoint":
                muzzle_loc = o.matrix_world.translation.copy()
            elif o.type == "MESH":
                omn, omx = world_bbox(o)
                mn = Vector((min(mn.x, omn.x), min(mn.y, omn.y), min(mn.z, omn.z)))
                mx = Vector((max(mx.x, omx.x), max(mx.y, omx.y), max(mx.z, omx.z)))

        if muzzle_loc is not None:
            add_muzzle_arrow_marker(muzzle_loc, scene)

        # Matte dark studio pedestal floor slightly below weapon
        bm_f = bmesh.new()
        bmesh.ops.create_grid(bm_f, x_segments=1, y_segments=1, size=2.5, matrix=Matrix.Translation((0, 0, mn.z - 0.04)))
        mat_f = make_pbr_material("StudioFloor", base_color=(0.06, 0.075, 0.095, 1.0), metallic=0.1, roughness=0.72)
        create_mesh_from_bmesh("StudioFloor", bm_f, mat_f)

        center = (mn + mx) * 0.5 + Vector((0.0, 0.04, 0.0))
        span = max((mx - mn).length, 0.55)

        # Hero 3/4 view from right-front (+X, +Y, +Z) so muzzle points cleanly toward the right-foreground!
        cam_data = bpy.data.cameras.new("StudioCam")
        cam_data.lens = 48.0
        cam_obj = bpy.data.objects.new("StudioCam", cam_data)
        cam_loc = center + Vector((span * 1.50, span * 0.44, span * 0.35))
        cam_obj.location = cam_loc
        cam_obj.rotation_euler = (center - cam_loc).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        tile_png = os.path.join(TILE_DIR, f"studio_{asset['key']}.png")
        scene.render.filepath = tile_png
        bpy.ops.render.render(write_still=True)

        tris = sum(count_mesh_tris(o) for o in scene.objects if o.type == "MESH" and o.name not in ("StudioFloor", "StudioMuzzleArrow"))
        tiles.append({
            "path": tile_png,
            "label": f"{asset['label']}  |  {tris:,} tris  |  cyan arrow = -Z muzzle",
        })

    manifest_tmp = os.path.join(TILE_DIR, "studio_manifest.json")
    with open(manifest_tmp, "w", encoding="utf-8") as f:
        json.dump(
            {
                "title": "STARCREST v19.0 — MESHY AI HERO WEAPONS STUDIO & ORIENTATION SHEET",
                "subtitle": "9 Meshy 7.5 + Meshy 7 PBR Weapons (Delighted 2K -> KTX2/Meshopt) | Cycles Metal Studio | Cyan Arrow = -Z Muzzle Forward",
                "cols": 3,
                "rows": 3,
                "tileW": 840,
                "tileH": 520,
                "tiles": tiles,
                "outPath": out_path,
            },
            f,
            indent=2,
        )
    subprocess.run(["node", os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest_tmp], check=True)


def ensure_decoded_viewmodel_arms():
    """Decode public/models/viewmodel_arms.glb (Meshopt/KTX2) into a plain uncompressed GLB for Blender 1P preview."""
    if os.path.exists(ARMS_DECODED_GLB) and os.path.getsize(ARMS_DECODED_GLB) > 10_000:
        return ARMS_DECODED_GLB
    js = r"""
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.decoder': MeshoptDecoder});
const doc = await io.read('public/models/viewmodel_arms.glb');
for (const mat of doc.getRoot().listMaterials()) {
  mat.setBaseColorTexture(null);
  mat.setNormalTexture(null);
  mat.setMetallicRoughnessTexture(null);
  mat.setOcclusionTexture(null);
  mat.setEmissiveTexture(null);
}
for (const ext of doc.getRoot().listExtensionsUsed()) {
  ext.dispose();
}
await io.write('assets_raw/tmp_viewmodel_arms_uncompressed.glb', doc);
"""
    subprocess.run(["node", "--input-type=module", "-e", js], cwd=PROJECT_ROOT, check=True)
    return ARMS_DECODED_GLB


def style_viewmodel_arms_materials(arm_objs):
    """Apply Crimson Talon PBR armor colors to decoded viewmodel_arms meshes for accurate 1P studio preview."""
    palette = {
        "ArmorPrimary": ((0.20, 0.22, 0.25, 1.0), 0.72, 0.36, None, 0.0),
        "ArmorFaction": ((0.64, 0.13, 0.11, 1.0), 0.55, 0.34, None, 0.0),
        "ArmorTrim": ((0.38, 0.42, 0.46, 1.0), 0.85, 0.28, None, 0.0),
        "CarbonUndersuit": ((0.08, 0.09, 0.11, 1.0), 0.12, 0.72, None, 0.0),
        "VisorGlow": ((0.98, 0.38, 0.16, 1.0), 0.1, 0.2, (0.98, 0.38, 0.16), 3.0),
    }
    for o in arm_objs:
        if o.type != "MESH":
            continue
        for mat in o.data.materials:
            if not mat:
                continue
            for key, (col, met, rough, em, ems) in palette.items():
                if mat.name.startswith(key):
                    mat.use_nodes = True
                    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                    if bsdf:
                        bsdf.inputs["Base Color"].default_value = col
                        bsdf.inputs["Metallic"].default_value = met
                        bsdf.inputs["Roughness"].default_value = rough
                        if em and "Emission Color" in bsdf.inputs:
                            bsdf.inputs["Emission Color"].default_value = (*em, 1.0)
                            bsdf.inputs["Emission Strength"].default_value = ems


def render_1p_sheet(assets, out_path, samples=20):
    arms_glb = ensure_decoded_viewmodel_arms()
    tiles = []
    for asset in assets:
        asset_key = asset["assetKey"]
        glb_path = os.path.join(BAKED_DIR, f"{asset_key}.glb")
        if not os.path.exists(glb_path):
            continue

        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=840, height=520)
        setup_studio_world(scene, bg_rgb=(0.075, 0.105, 0.145))

        # Exact world.ts viewmodelRoot position: glTF (0.24, -0.22, -0.48) -> Blender (0.24, 0.48, -0.22)
        vm_root = make_empty("ViewmodelRoot", gltf_to_blender((0.24, -0.22, -0.48)))

        # Import viewmodel_arms and mount under vm_root with scale 0.82
        before = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=arms_glb)
        arm_objs = [o for o in scene.objects if o not in before]
        arm_holder = make_empty("ArmsHolder", (0, 0, 0), parent=vm_root)
        arm_holder.scale = (0.82, 0.82, 0.82)
        for o in arm_objs:
            if o.parent is None:
                o.parent = arm_holder
        style_viewmodel_arms_materials(arm_objs)

        # Import weapon and mount under vm_root with exact world.ts per-weapon scale & offset
        before_w = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=glb_path)
        w_objs = [o for o in scene.objects if o not in before_w]
        w_pos_b = gltf_to_blender(asset.get("viewmodelPos", [0.0, 0.0, 0.0]))
        w_scale_g = asset.get("viewmodelScale", [0.78, 0.78, 0.78])
        # glTF scale (sx, sy, sz) -> Blender scale (sx, sz, sy)
        w_holder = make_empty("WeaponHolder", w_pos_b, parent=vm_root)
        w_holder.scale = (w_scale_g[0], w_scale_g[2], w_scale_g[1])
        for o in w_objs:
            if o.parent is None:
                o.parent = w_holder

        # Exact world.ts 62-degree vertical FOV camera at (0, 0, 0) looking down +Y (glTF -Z)
        cam_data = bpy.data.cameras.new("ViewmodelCam")
        cam_data.lens_unit = "FOV"
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(62.0)
        cam_data.clip_start = 0.04
        cam_obj = bpy.data.objects.new("ViewmodelCam", cam_data)
        cam_obj.location = (0, 0, 0)
        cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)  # +Y forward, +Z up
        scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        tile_png = os.path.join(TILE_DIR, f"fp_{asset['key']}.png")
        scene.render.filepath = tile_png
        bpy.ops.render.render(write_still=True)

        tiles.append({
            "path": tile_png,
            "label": f"1P 62° FOV — {asset['label']}  (scale {w_scale_g[0]:.2f})",
        })

    manifest_tmp = os.path.join(TILE_DIR, "fp_manifest.json")
    with open(manifest_tmp, "w", encoding="utf-8") as f:
        json.dump(
            {
                "title": "STARCREST v19.0 — 1P VIEWMODEL & GAUNTLET ALIGNMENT SHEET (62° FOV)",
                "subtitle": "Exact world.ts Viewmodel Camera Pose (0.24, -0.22, -0.48) + Crimson Talon viewmodel_arms.glb Grip Check",
                "cols": 3,
                "rows": 3,
                "tileW": 840,
                "tileH": 520,
                "tiles": tiles,
                "outPath": out_path,
            },
            f,
            indent=2,
        )
    subprocess.run(["node", os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest_tmp], check=True)


def main():
    t0 = time.time()
    args = parse_args()
    manifest_path = args.manifest if os.path.isabs(args.manifest) else os.path.join(PROJECT_ROOT, args.manifest)
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    only_set = {x.strip() for x in args.only.split(",") if x.strip()} if args.only else None
    selected = [a for a in manifest["assets"] if not only_set or a["key"] in only_set or a["assetKey"] in only_set]

    if not args.render_only:
        print(f"=== Starcrest v19.0 Blender Ingest ({len(selected)} weapons) ===")
        for asset in selected:
            ingest_single_weapon(asset)

    if args.render_sheet:
        render_studio_sheet(selected, args.render_sheet, samples=args.samples)
    if args.render_1p_sheet:
        render_1p_sheet(selected, args.render_1p_sheet, samples=args.samples)

    print(f"[ingest_meshy_weapons] Finished in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
