"""
Starcrest v2 — Procedural Blender 5.3.1 PBR Asset Pipeline (STARCREST-007)

Generates 11 beveled, smooth-shaded, UV-mapped, Principled-BSDF PBR .glb models
into public/models/ with verified dimensional parity against BASE_GEOMETRY.

Run headlessly:
  blender --background --python scripts/build_models.py
"""

import math
import os
import random
import bpy
import bmesh
from mathutils import Matrix, Vector, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
OUT_DIR = os.path.join(PROJECT_ROOT, "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Scene & Mesh Utilities
# ---------------------------------------------------------------------------

def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def make_material(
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


def get_palette():
    return {
        "TeamArmor": make_material(
            "TeamArmor", (0.76, 0.14, 0.19, 1.0), metallic=0.55, roughness=0.30, coat_weight=0.65, coat_roughness=0.14
        ),
        "TeamAccent": make_material(
            "TeamAccent", (0.95, 0.34, 0.40, 1.0), metallic=0.45, roughness=0.26, coat_weight=0.5,
            emission_color=(0.95, 0.34, 0.40, 1.0), emission_strength=0.25
        ),
        "VisorGlow": make_material(
            "VisorGlow", (0.12, 0.86, 1.0, 1.0), metallic=0.85, roughness=0.08, coat_weight=1.0, coat_roughness=0.04,
            emission_color=(0.28, 0.92, 1.0, 1.0), emission_strength=2.2
        ),
        "CarbonSuit": make_material(
            "CarbonSuit", (0.09, 0.11, 0.13, 1.0), metallic=0.18, roughness=0.62
        ),
        "BrushedTitanium": make_material(
            "BrushedTitanium", (0.64, 0.69, 0.74, 1.0), metallic=0.88, roughness=0.28, coat_weight=0.2
        ),
        "GunMetal": make_material(
            "GunMetal", (0.16, 0.19, 0.22, 1.0), metallic=0.84, roughness=0.34
        ),
        "TitaniumTrim": make_material(
            "TitaniumTrim", (0.58, 0.64, 0.70, 1.0), metallic=0.90, roughness=0.22
        ),
        "CopperCoil": make_material(
            "CopperCoil", (0.86, 0.46, 0.24, 1.0), metallic=0.95, roughness=0.22
        ),
        "PlasmaCyan": make_material(
            "PlasmaCyan", (0.18, 0.94, 1.0, 1.0), metallic=0.1, roughness=0.12,
            emission_color=(0.24, 0.95, 1.0, 1.0), emission_strength=3.2
        ),
        "HeatAmber": make_material(
            "HeatAmber", (1.0, 0.54, 0.12, 1.0), metallic=0.35, roughness=0.25,
            emission_color=(1.0, 0.56, 0.14, 1.0), emission_strength=2.5
        ),
        "OpticAmber": make_material(
            "OpticAmber", (1.0, 0.68, 0.18, 1.0), metallic=0.2, roughness=0.12,
            emission_color=(1.0, 0.70, 0.20, 1.0), emission_strength=2.6
        ),
        "BrassShell": make_material(
            "BrassShell", (0.84, 0.66, 0.24, 1.0), metallic=0.92, roughness=0.22
        ),
        "BaseConcrete": make_material(
            "BaseConcrete", (0.31, 0.35, 0.39, 1.0), metallic=0.06, roughness=0.84
        ),
        "BaseSteel": make_material(
            "BaseSteel", (0.17, 0.21, 0.25, 1.0), metallic=0.78, roughness=0.38
        ),
        "RampGrip": make_material(
            "RampGrip", (0.21, 0.24, 0.27, 1.0), metallic=0.35, roughness=0.62
        ),
        "TeamBeacon": make_material(
            "TeamBeacon", (0.95, 0.28, 0.36, 1.0), metallic=0.2, roughness=0.18,
            emission_color=(1.0, 0.32, 0.40, 1.0), emission_strength=2.6
        ),
        "WindowGlass": make_material(
            "WindowGlass", (0.06, 0.12, 0.18, 1.0), metallic=0.92, roughness=0.06, coat_weight=1.0, coat_roughness=0.03
        ),
        "RepairEmerald": make_material(
            "RepairEmerald", (0.16, 0.96, 0.56, 1.0), metallic=0.15, roughness=0.16,
            emission_color=(0.20, 1.0, 0.60, 1.0), emission_strength=2.8
        ),
        "PineBark": make_material(
            "PineBark", (0.18, 0.12, 0.08, 1.0), metallic=0.0, roughness=0.92
        ),
        "PineNeedles": make_material(
            "PineNeedles", (0.07, 0.20, 0.12, 1.0), metallic=0.0, roughness=0.82
        ),
        "AlpineSnow": make_material(
            "AlpineSnow", (0.88, 0.92, 0.97, 1.0), metallic=0.0, roughness=0.52, coat_weight=0.15, coat_roughness=0.35
        ),
        "AlpineRock": make_material(
            "AlpineRock", (0.30, 0.32, 0.35, 1.0), metallic=0.05, roughness=0.88
        ),
    }


def apply_box_uv(bm, scale=0.5):
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale, co.y * scale
            elif ax >= ay and ax >= az:
                u, v = co.y * scale, co.z * scale
            else:
                u, v = co.x * scale, co.z * scale
            loop[uv_layer].uv = (u, v)


def finalize_mesh(bm, name, mat, smooth=True, bevel_width=0.0, bevel_segments=2, split_angle_deg=38.0, uv_scale=0.5, parent=None, location=(0, 0, 0)):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel_width > 0.0 and len(bm.edges) > 0:
        sharp_edges = [
            e for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(32.0)
        ]
        if sharp_edges:
            bmesh.ops.bevel(
                bm,
                geom=sharp_edges,
                offset=bevel_width,
                segments=bevel_segments,
                profile=0.55,
                affect="EDGES",
                clamp_overlap=True,
            )
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    apply_box_uv(bm, scale=uv_scale)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    else:
        mesh.polygons.foreach_set("use_smooth", [False] * len(mesh.polygons))

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    obj.location = Vector(location)
    if parent is not None:
        obj.parent = parent

    if smooth and split_angle_deg is not None:
        mod = obj.modifiers.new("EdgeSplit", "EDGE_SPLIT")
        mod.split_angle = math.radians(split_angle_deg)
        mod.use_edge_angle = True
        mod.use_edge_sharp = False

    return obj


def make_empty(name, location=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(location)
    if parent is not None:
        obj.parent = parent
    return obj


def bm_box(bm, sx, sy, sz, center=(0, 0, 0), rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def bm_taper_box(bm, sx0, sy0, sx1, sy1, sz, center=(0, 0, 0), rot=(0, 0, 0)):
    """Create a tapered rectangular frustum from z=-sz/2 (sx0,sy0) to z=+sz/2 (sx1,sy1)."""
    hz = sz * 0.5
    pts = [
        (-sx0 * 0.5, -sy0 * 0.5, -hz),
        (sx0 * 0.5, -sy0 * 0.5, -hz),
        (sx0 * 0.5, sy0 * 0.5, -hz),
        (-sx0 * 0.5, sy0 * 0.5, -hz),
        (-sx1 * 0.5, -sy1 * 0.5, hz),
        (sx1 * 0.5, -sy1 * 0.5, hz),
        (sx1 * 0.5, sy1 * 0.5, hz),
        (-sx1 * 0.5, sy1 * 0.5, hz),
    ]
    mat = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    verts = [bm.verts.new(mat @ Vector(p)) for p in pts]
    faces = [
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (1, 2, 6, 5),
        (2, 3, 7, 6),
        (3, 0, 4, 7),
    ]
    for f in faces:
        bm.faces.new([verts[i] for i in f])


def bm_cyl(bm, r1, r2, depth, segs=16, center=(0, 0, 0), rot=(0, 0, 0)):
    m = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=m)


def bm_sphere(bm, radius, segs=16, rings=10, center=(0, 0, 0), scale=(1, 1, 1)):
    m = Matrix.Translation(center) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius, matrix=m)


def bm_lathe(bm, profile_rz, segs=16, center=(0, 0, 0), rot=(0, 0, 0), cap_bottom=True, cap_top=True):
    """Revolve list of (radius, z) pairs around Z axis."""
    mat = Matrix.Translation(center) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    rings = []
    for r, z in profile_rz:
        ring = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            v = bm.verts.new(mat @ Vector((math.cos(a) * r, math.sin(a) * r, z)))
            ring.append(v)
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if cap_bottom and profile_rz[0][0] > 1e-5:
        bm.faces.new(list(reversed(rings[0])))
    if cap_top and profile_rz[-1][0] > 1e-5:
        bm.faces.new(rings[-1])


def compute_scene_bounds_threejs():
    """Return min/max in Three.js glTF Y-up coordinates (x=Bx, y=Bz, z=-By) and total triangle count."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    min_v = [float("inf")] * 3
    max_v = [float("-inf")] * 3
    tris = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mesh.calc_loop_triangles()
        tris += len(mesh.loop_triangles)
        mw = eval_obj.matrix_world
        for v in mesh.vertices:
            w = mw @ v.co
            tx, ty, tz = w.x, w.z, -w.y
            if tx < min_v[0]: min_v[0] = tx
            if ty < min_v[1]: min_v[1] = ty
            if tz < min_v[2]: min_v[2] = tz
            if tx > max_v[0]: max_v[0] = tx
            if ty > max_v[1]: max_v[1] = ty
            if tz > max_v[2]: max_v[2] = tz
        eval_obj.to_mesh_clear()
    return min_v, max_v, tris


def export_glb(filename):
    bpy.context.view_layer.update()
    min_v, max_v, tris = compute_scene_bounds_threejs()
    filepath = os.path.join(OUT_DIR, filename)
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    size_kb = os.path.getsize(filepath) / 1024.0
    dims = [max_v[i] - min_v[i] for i in range(3)]
    print(
        f"[EXPORT] {filename:20s} | {size_kb:6.1f} KB | {tris:5d} tris | "
        f"X:[{min_v[0]:6.2f},{max_v[0]:6.2f}] ({dims[0]:5.2f}) "
        f"Y:[{min_v[1]:6.2f},{max_v[1]:6.2f}] ({dims[1]:5.2f}) "
        f"Z:[{min_v[2]:6.2f},{max_v[2]:6.2f}] ({dims[2]:5.2f})"
    )
    return min_v, max_v, tris, size_kb


# ---------------------------------------------------------------------------
# 1. trooper.glb — Articulated Alpine Ski-Jet Armored Trooper
#    Feet at z=0 (Three.js y=0), crown at z=2.0 (Three.js y=2.0), facing +Y (Three.js -Z)
# ---------------------------------------------------------------------------

def build_trooper():
    reset_scene()
    p = get_palette()

    root = make_empty("TrooperRoot", (0, 0, 0))
    torso = make_empty("Torso", (0, 0, 0.96), parent=root)
    head = make_empty("Head", (0, 0.02, 1.66), parent=root)
    left_leg = make_empty("LeftLeg", (-0.17, 0, 0.92), parent=root)
    right_leg = make_empty("RightLeg", (0.17, 0, 0.92), parent=root)
    left_arm = make_empty("LeftArm", (-0.37, 0, 1.50), parent=root)
    right_arm = make_empty("RightArm", (0.37, 0, 1.50), parent=root)
    jetpack = make_empty("Jetpack", (0, -0.24, 1.34), parent=root)
    nozzle_l = make_empty("NozzleL", (-0.14, -0.05, -0.25), parent=jetpack)
    nozzle_r = make_empty("NozzleR", (0.14, -0.05, -0.25), parent=jetpack)

    # --- Torso: carbon undersuit + contoured multi-plate chest cuirass + abdominal segments ---
    bm = bmesh.new()
    bm_taper_box(bm, 0.34, 0.22, 0.44, 0.26, 0.62, center=(0, 0, 0.32))
    bm_taper_box(bm, 0.36, 0.24, 0.34, 0.22, 0.16, center=(0, 0, 0.04))
    bm_cyl(bm, 0.095, 0.085, 0.14, segs=12, center=(0, 0.01, 0.66))
    finalize_mesh(bm, "TorsoSuit", p["CarbonSuit"], bevel_width=0.015, parent=torso)

    bm = bmesh.new()
    # Sculpted chest cuirass (forward +Y)
    bm_taper_box(bm, 0.36, 0.12, 0.50, 0.16, 0.34, center=(0, 0.12, 0.44), rot=(-0.10, 0, 0))
    # Back carapace
    bm_taper_box(bm, 0.36, 0.10, 0.46, 0.13, 0.34, center=(0, -0.10, 0.44), rot=(0.08, 0, 0))
    # Collar yoke & shoulder guard bridge
    bm_taper_box(bm, 0.54, 0.24, 0.42, 0.22, 0.10, center=(0, 0.0, 0.60))
    # Ribbed abdominal armor plates
    for k in range(3):
        bm_box(bm, 0.30 - k * 0.02, 0.10, 0.065, center=(0, 0.11, 0.24 - k * 0.075))
    # Pelvis armored codpiece & hip skirts
    bm_taper_box(bm, 0.20, 0.26, 0.38, 0.28, 0.16, center=(0, 0.02, 0.02))
    finalize_mesh(bm, "TorsoArmor", p["TeamArmor"], bevel_width=0.018, parent=torso)

    bm = bmesh.new()
    # Chest chevron accent + spine vent trim
    bm_box(bm, 0.26, 0.04, 0.06, center=(0, 0.19, 0.49), rot=(-0.10, 0, 0))
    bm_box(bm, 0.40, 0.28, 0.055, center=(0, 0.0, 0.12))
    finalize_mesh(bm, "TorsoAccent", p["TeamAccent"], bevel_width=0.008, parent=torso)

    bm = bmesh.new()
    # Titanium chest buckle & harness rings
    bm_box(bm, 0.12, 0.05, 0.07, center=(0, 0.16, 0.12))
    bm_cyl(bm, 0.045, 0.045, 0.06, segs=12, center=(-0.16, 0.15, 0.54), rot=(math.pi / 2, 0, 0))
    bm_cyl(bm, 0.045, 0.045, 0.06, segs=12, center=(0.16, 0.15, 0.54), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "TorsoTitanium", p["BrushedTitanium"], bevel_width=0.005, parent=torso)

    # --- Head: aerodynamic alpine visor helmet + brow crest + comms antenna ---
    bm = bmesh.new()
    bm_sphere(bm, 0.155, segs=18, rings=12, center=(0, -0.01, 0.18), scale=(0.94, 1.12, 1.05))
    # Chin guard & brow cowl
    bm_taper_box(bm, 0.18, 0.16, 0.24, 0.22, 0.10, center=(0, 0.08, 0.08), rot=(-0.18, 0, 0))
    bm_taper_box(bm, 0.25, 0.18, 0.16, 0.26, 0.07, center=(0, 0.05, 0.30), rot=(0.12, 0, 0))
    finalize_mesh(bm, "HelmetShell", p["TeamArmor"], bevel_width=0.01, parent=head)

    bm = bmesh.new()
    # Wrap-around curved glowing HUD visor facing +Y
    bm_sphere(bm, 0.138, segs=18, rings=10, center=(0, 0.055, 0.185), scale=(0.96, 0.96, 0.52))
    finalize_mesh(bm, "HelmetVisor", p["VisorGlow"], bevel_width=0.0, parent=head)

    bm = bmesh.new()
    # Brow vents, ear pods, and sleek side comms antenna
    bm_cyl(bm, 0.045, 0.038, 0.30, segs=12, center=(0, -0.01, 0.17), rot=(0, math.pi / 2, 0))
    bm_cyl(bm, 0.008, 0.004, 0.22, segs=8, center=(0.155, -0.03, 0.28), rot=(-0.15, 0.08, 0))
    bm_box(bm, 0.07, 0.18, 0.04, center=(0, 0.01, 0.33))
    finalize_mesh(bm, "HelmetHardware", p["BrushedTitanium"], bevel_width=0.004, parent=head)

    # --- Arms: layered pauldrons, carbon joints, forearm vambraces, gauntlets ---
    for side, arm_node, sgn in [("L", left_arm, -1.0), ("R", right_arm, 1.0)]:
        bm = bmesh.new()
        # Swept shoulder pauldron
        bm_taper_box(bm, 0.17, 0.21, 0.12, 0.17, 0.16, center=(sgn * 0.04, 0, 0.03), rot=(0, sgn * 0.28, 0))
        # Forearm vambrace armor
        bm_taper_box(bm, 0.105, 0.115, 0.125, 0.135, 0.24, center=(sgn * 0.02, 0.03, -0.37), rot=(-0.14, 0, 0))
        finalize_mesh(bm, f"ArmArmor{side}", p["TeamArmor"], bevel_width=0.012, parent=arm_node)

        bm = bmesh.new()
        # Pauldron accent ridge
        bm_box(bm, 0.04, 0.19, 0.05, center=(sgn * 0.10, 0, 0.06), rot=(0, sgn * 0.28, 0))
        finalize_mesh(bm, f"ArmAccent{side}", p["TeamAccent"], bevel_width=0.005, parent=arm_node)

        bm = bmesh.new()
        # Upper arm, elbow joint, gauntlet hand
        bm_cyl(bm, 0.062, 0.058, 0.26, segs=12, center=(sgn * 0.02, 0.0, -0.14))
        bm_sphere(bm, 0.065, segs=10, rings=8, center=(sgn * 0.02, 0.0, -0.26))
        bm_box(bm, 0.085, 0.10, 0.11, center=(sgn * 0.02, 0.05, -0.53))
        finalize_mesh(bm, f"ArmSuit{side}", p["CarbonSuit"], bevel_width=0.008, parent=arm_node)

    # --- Legs: armored thighs, articulated knees, contoured greaves, alpine ski-boot glide rails ---
    for side, leg_node, sgn in [("L", left_leg, -1.0), ("R", right_leg, 1.0)]:
        bm = bmesh.new()
        # Thigh undersuit & knee joint
        bm_cyl(bm, 0.088, 0.072, 0.42, segs=12, center=(0, 0, -0.22))
        bm_sphere(bm, 0.078, segs=12, rings=8, center=(0, 0.02, -0.44))
        bm_cyl(bm, 0.068, 0.058, 0.38, segs=12, center=(0, -0.01, -0.66))
        finalize_mesh(bm, f"LegSuit{side}", p["CarbonSuit"], bevel_width=0.008, parent=leg_node)

        bm = bmesh.new()
        # Thigh cuisse plate
        bm_taper_box(bm, 0.15, 0.17, 0.18, 0.20, 0.34, center=(sgn * 0.01, 0.01, -0.22))
        # Knee guard
        bm_taper_box(bm, 0.12, 0.10, 0.14, 0.12, 0.13, center=(0, 0.08, -0.44))
        # Sculpted shin greave
        bm_taper_box(bm, 0.15, 0.18, 0.13, 0.15, 0.35, center=(0, 0.02, -0.68))
        # Armored boot upper (sole rests cleanly at leg local z = -0.92 => world z = 0.0)
        bm_taper_box(bm, 0.15, 0.30, 0.13, 0.20, 0.11, center=(0, 0.06, -0.845))
        finalize_mesh(bm, f"LegArmor{side}", p["TeamArmor"], bevel_width=0.012, parent=leg_node)

        bm = bmesh.new()
        # Integrated titanium alpine ski-boot glide rails (bottom exactly at local z = -0.92 -> world z = 0.0!)
        bm_box(bm, 0.14, 0.38, 0.036, center=(0, 0.07, -0.902))
        # Upturned front ski tip nose
        bm_box(bm, 0.12, 0.10, 0.028, center=(0, 0.28, -0.88), rot=(0.45, 0, 0))
        # Twin side edge ski blades
        bm_box(bm, 0.018, 0.40, 0.034, center=(-0.072, 0.07, -0.903))
        bm_box(bm, 0.018, 0.40, 0.034, center=(0.072, 0.07, -0.903))
        finalize_mesh(bm, f"SkiBoot{side}", p["BrushedTitanium"], bevel_width=0.004, parent=leg_node)

    # --- Sculpted Twin-Turbine Vector Jetpack + Canted Nozzles ---
    bm = bmesh.new()
    bm_taper_box(bm, 0.38, 0.20, 0.46, 0.24, 0.50, center=(0, -0.02, 0.02))
    # Side cooling fins
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.06, 0.14, 0.03, 0.22, 0.34, center=(sgn * 0.24, -0.05, 0.08), rot=(0, sgn * 0.22, 0))
    finalize_mesh(bm, "JetpackChassis", p["CarbonSuit"], bevel_width=0.014, parent=jetpack)

    bm = bmesh.new()
    # Twin turbine cowlings + top air intakes
    for sgn in (-1.0, 1.0):
        bm_cyl(bm, 0.095, 0.11, 0.44, segs=16, center=(sgn * 0.14, -0.05, 0.02))
        bm_taper_box(bm, 0.14, 0.16, 0.16, 0.18, 0.12, center=(sgn * 0.14, -0.04, 0.28), rot=(0.18, 0, 0))
    finalize_mesh(bm, "JetpackCowls", p["TeamArmor"], bevel_width=0.01, parent=jetpack)

    bm = bmesh.new()
    # Energy core strip on jetpack spine
    bm_box(bm, 0.06, 0.04, 0.32, center=(0, -0.14, 0.04))
    finalize_mesh(bm, "JetpackCore", p["VisorGlow"], bevel_width=0.004, parent=jetpack)

    # Canted vector exhaust nozzles
    for side, noz_node, sgn in [("L", nozzle_l, -1.0), ("R", nozzle_r, 1.0)]:
        bm = bmesh.new()
        bm_lathe(
            bm,
            [(0.072, -0.14), (0.082, -0.06), (0.062, 0.0), (0.078, 0.05)],
            segs=16,
            rot=(0.14, sgn * 0.10, 0),
            cap_bottom=False,
            cap_top=True,
        )
        finalize_mesh(bm, f"NozzleBell{side}", p["BrushedTitanium"], bevel_width=0.0, parent=noz_node)

    min_v, max_v, _, _ = export_glb("trooper.glb")
    assert abs(min_v[1]) < 0.02, f"Trooper feet should be at y=0, got {min_v[1]}"
    assert 1.92 <= max_v[1] <= 2.08, f"Trooper height should be ~2.0m, got {max_v[1]}"


# ---------------------------------------------------------------------------
# 2. weapon_discus.glb — Hero Arc Discus Rail Launcher (pointing +Y -> Three.js -Z)
# ---------------------------------------------------------------------------

def build_weapon_discus():
    reset_scene()
    p = get_palette()
    root = make_empty("WeaponDiscusRoot", (0, 0, 0))
    spin_disc = make_empty("SpinDisc", (0, 0.34, 0.03), parent=root)

    # Main receiver chassis & vented shroud
    bm = bmesh.new()
    bm_taper_box(bm, 0.14, 0.36, 0.12, 0.32, 0.14, center=(0, 0.06, 0.0))
    bm_box(bm, 0.155, 0.22, 0.065, center=(0, 0.28, -0.045))
    # Ergonomic ribbed pistol grip
    bm_taper_box(bm, 0.055, 0.08, 0.065, 0.095, 0.15, center=(0, -0.04, -0.12), rot=(-0.28, 0, 0))
    # Rear stock buffer
    bm_taper_box(bm, 0.11, 0.14, 0.09, 0.12, 0.11, center=(0, -0.15, 0.01))
    finalize_mesh(bm, "DiscusChassis", p["GunMetal"], bevel_width=0.01, parent=root)

    # Twin chamfered electromagnetic accelerator rails (left & right of spinning plasma bay)
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_taper_box(bm, 0.034, 0.48, 0.026, 0.44, 0.072, center=(sgn * 0.086, 0.35, 0.035))
        # Muzzle accelerator prongs
        bm_box(bm, 0.026, 0.09, 0.032, center=(sgn * 0.086, 0.59, 0.055))
        bm_box(bm, 0.026, 0.09, 0.032, center=(sgn * 0.086, 0.59, 0.015))
    # Top sight rail bridge & holographic ring mount
    bm_box(bm, 0.05, 0.24, 0.025, center=(0, 0.08, 0.082))
    bm_cyl(bm, 0.036, 0.036, 0.045, segs=16, center=(0, 0.04, 0.115), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "DiscusRails", p["TitaniumTrim"], bevel_width=0.005, parent=root)

    # Copper induction coils flanking the rail channel
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        for k in range(5):
            bm_box(bm, 0.022, 0.036, 0.052, center=(sgn * 0.062, 0.18 + k * 0.078, 0.035))
    finalize_mesh(bm, "DiscusCoils", p["CopperCoil"], bevel_width=0.003, parent=root)

    # Glowing rail plasma vents + holographic sight reticle glow
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm, 0.010, 0.40, 0.014, center=(sgn * 0.068, 0.36, 0.035))
    bm_cyl(bm, 0.026, 0.026, 0.012, segs=16, center=(0, 0.04, 0.115), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "DiscusPlasmaVents", p["PlasmaCyan"], bevel_width=0.0, parent=root)

    # Spinning Arc Discus core inside central bay (rotates around local Z -> Three.js Y!)
    bm = bmesh.new()
    bm_lathe(
        bm,
        [(0.018, -0.012), (0.062, -0.012), (0.074, 0.0), (0.062, 0.012), (0.018, 0.012)],
        segs=24,
    )
    finalize_mesh(bm, "SpinDiscCore", p["PlasmaCyan"], bevel_width=0.0, parent=spin_disc)

    bm = bmesh.new()
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_box(bm, 0.014, 0.055, 0.018, center=(math.cos(ang) * 0.035, math.sin(ang) * 0.035, 0), rot=(0, 0, ang))
    finalize_mesh(bm, "SpinDiscHub", p["TitaniumTrim"], bevel_width=0.002, parent=spin_disc)

    export_glb("weapon_discus.glb")


# ---------------------------------------------------------------------------
# 3. weapon_chaingun.glb — Hero 6-Barrel Rotary Chaingun
# ---------------------------------------------------------------------------

def build_weapon_chaingun():
    reset_scene()
    p = get_palette()
    root = make_empty("WeaponChaingunRoot", (0, 0, 0))
    barrels = make_empty("BarrelCluster", (0, 0.24, 0.02), parent=root)

    # Motorized receiver housing + underslung ammo drum & feed chute
    bm = bmesh.new()
    bm_taper_box(bm, 0.17, 0.34, 0.15, 0.30, 0.16, center=(0, 0.04, 0.01))
    # Rear carry handle & grip
    bm_box(bm, 0.045, 0.22, 0.035, center=(0, 0.02, 0.135))
    bm_box(bm, 0.045, 0.035, 0.06, center=(0, -0.07, 0.10))
    bm_box(bm, 0.045, 0.035, 0.06, center=(0, 0.11, 0.10))
    # Underslung cylindrical ammo drum
    bm_cyl(bm, 0.088, 0.088, 0.16, segs=18, center=(0, 0.06, -0.11), rot=(0, math.pi / 2, 0))
    # Feed chute linking drum to receiver
    bm_box(bm, 0.06, 0.10, 0.08, center=(-0.06, 0.08, -0.04), rot=(0, 0.35, 0))
    finalize_mesh(bm, "ChaingunHousing", p["GunMetal"], bevel_width=0.009, parent=root)

    # Titanium shroud & motor collar
    bm = bmesh.new()
    bm_cyl(bm, 0.082, 0.078, 0.09, segs=18, center=(0, 0.22, 0.02), rot=(math.pi / 2, 0, 0))
    bm_cyl(bm, 0.068, 0.068, 0.18, segs=16, center=(0, 0.06, -0.11), rot=(0, math.pi / 2, 0))
    finalize_mesh(bm, "ChaingunTrim", p["TitaniumTrim"], bevel_width=0.004, parent=root)

    # Rotating 6-barrel cluster (rotates around local Y -> Three.js -Z!)
    bm = bmesh.new()
    ring_r = 0.042
    for k in range(6):
        ang = k * (math.pi * 2.0 / 6.0)
        bx = math.cos(ang) * ring_r
        bz = math.sin(ang) * ring_r
        bm_cyl(bm, 0.013, 0.012, 0.56, segs=10, center=(bx, 0.28, bz), rot=(math.pi / 2, 0, 0))
    # Central rotor shaft
    bm_cyl(bm, 0.018, 0.018, 0.52, segs=10, center=(0, 0.26, 0), rot=(math.pi / 2, 0, 0))
    # Perforated barrel clamp discs (3 stations along barrels)
    for y_pos in (0.14, 0.34, 0.50):
        bm_cyl(bm, 0.064, 0.064, 0.024, segs=18, center=(0, y_pos, 0), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "ChaingunBarrels", p["TitaniumTrim"], bevel_width=0.002, parent=barrels)

    # Glowing thermal coils on barrel clamps
    bm = bmesh.new()
    for y_pos in (0.34, 0.50):
        bm_cyl(bm, 0.067, 0.067, 0.012, segs=18, center=(0, y_pos, 0), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "ChaingunThermal", p["HeatAmber"], bevel_width=0.0, parent=barrels)

    export_glb("weapon_chaingun.glb")


# ---------------------------------------------------------------------------
# 4. weapon_grenade.glb — Hero Revolving Drum Grenade Launcher
# ---------------------------------------------------------------------------

def build_weapon_grenade():
    reset_scene()
    p = get_palette()
    root = make_empty("WeaponGrenadeRoot", (0, 0, 0))
    ammo_drum = make_empty("AmmoDrum", (0, 0.14, -0.01), parent=root)

    # Heavy receiver, foregrip, and stock
    bm = bmesh.new()
    bm_box(bm, 0.13, 0.20, 0.14, center=(0, -0.04, 0.01))
    bm_box(bm, 0.10, 0.32, 0.055, center=(0, 0.18, 0.085))
    bm_taper_box(bm, 0.055, 0.075, 0.062, 0.09, 0.15, center=(0, -0.08, -0.11), rot=(-0.24, 0, 0))
    # Angled foregrip
    bm_cyl(bm, 0.024, 0.022, 0.13, segs=12, center=(0, 0.34, -0.08), rot=(0.25, 0, 0))
    finalize_mesh(bm, "GrenadeBody", p["GunMetal"], bevel_width=0.008, parent=root)

    # Heavy rifled barrel shroud + muzzle brake + rangefinder housing
    bm = bmesh.new()
    bm_cyl(bm, 0.056, 0.052, 0.34, segs=18, center=(0, 0.38, 0.035), rot=(math.pi / 2, 0, 0))
    bm_cyl(bm, 0.064, 0.062, 0.06, segs=18, center=(0, 0.54, 0.035), rot=(math.pi / 2, 0, 0))
    bm_box(bm, 0.062, 0.13, 0.058, center=(0, 0.12, 0.135))
    finalize_mesh(bm, "GrenadeBarrel", p["TitaniumTrim"], bevel_width=0.004, parent=root)

    # Glowing amber holographic rangefinder optic
    bm = bmesh.new()
    bm_cyl(bm, 0.022, 0.022, 0.016, segs=14, center=(0, 0.185, 0.135), rot=(math.pi / 2, 0, 0))
    bm_cyl(bm, 0.022, 0.022, 0.016, segs=14, center=(0, 0.055, 0.135), rot=(math.pi / 2, 0, 0))
    bm_cyl(bm, 0.065, 0.065, 0.012, segs=18, center=(0, 0.54, 0.035), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "GrenadeOptic", p["OpticAmber"], bevel_width=0.0, parent=root)

    # 6-chamber revolving cylinder + seated brass shells
    bm = bmesh.new()
    bm_cyl(bm, 0.086, 0.086, 0.15, segs=18, center=(0, 0, 0), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "DrumCylinder", p["GunMetal"], bevel_width=0.005, parent=ammo_drum)

    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi * 2.0 / 6.0)
        bx = math.cos(ang) * 0.052
        bz = math.sin(ang) * 0.052
        bm_cyl(bm, 0.022, 0.022, 0.162, segs=12, center=(bx, 0, bz), rot=(math.pi / 2, 0, 0))
    finalize_mesh(bm, "DrumShells", p["BrassShell"], bevel_width=0.002, parent=ammo_drum)

    export_glb("weapon_grenade.glb")


# ---------------------------------------------------------------------------
# 5. base_platform.glb — Exact 12.0 x 4.4 x 12.0m Flag Bastion
# ---------------------------------------------------------------------------

def build_base_platform():
    reset_scene()
    p = get_palette()
    root = make_empty("BasePlatformRoot", (0, 0, 0))

    W, H, D = 12.0, 4.4, 12.0

    # Main chamfered reinforced concrete bastion core (fits strictly inside [-6, 6] x [-6, 6] x [0, 4.4])
    bm = bmesh.new()
    bm_taper_box(bm, W - 0.10, D - 0.10, W - 0.40, D - 0.40, H - 0.25, center=(0, 0, (H - 0.25) * 0.5))
    # Walkable top deck plate exactly reaching z = H (4.40m)
    bm_box(bm, W - 0.04, D - 0.04, 0.26, center=(0, 0, H - 0.13))
    finalize_mesh(bm, "PlatformConcrete", p["BaseConcrete"], bevel_width=0.08, bevel_segments=2, uv_scale=0.25, parent=root)

    # Heavy corner armored buttresses & ribbed side armor plates (exact outer span 12.0 x 12.0)
    bm = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm, 1.75, 1.75, 1.35, 1.35, H - 0.16, center=(sx * 5.125, sy * 5.125, (H - 0.16) * 0.5))
        # Structural vertical ribs along X and Y walls
        for k in (-2.5, 0.0, 2.5):
            bm_box(bm, 0.42, 0.35, H - 0.4, center=(k, sx * 5.72, (H - 0.4) * 0.5))
            bm_box(bm, 0.35, 0.42, H - 0.4, center=(sx * 5.72, k, (H - 0.4) * 0.5))
    # Recessed deck grating border
    bm_box(bm, 8.6, 8.6, 0.06, center=(0, 0, H - 0.03))
    finalize_mesh(bm, "PlatformSteel", p["BaseSteel"], bevel_width=0.05, uv_scale=0.35, parent=root)

    # Team-colored armor trim skirt + central octagonal flag pedestal base (top flush at z = 4.40)
    bm = bmesh.new()
    bm_box(bm, W - 0.08, D - 0.08, 0.42, center=(0, 0, H - 0.50))
    bm_cyl(bm, 2.05, 1.75, 0.18, segs=8, center=(0, 0, H - 0.09))
    finalize_mesh(bm, "PlatformTeamTrim", p["TeamArmor"], bevel_width=0.04, parent=root)

    # Illuminated HDR beacon edge strips & central holographic flag ring (flush at z = 4.40)
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        bm_box(bm, 7.2, 0.12, 0.14, center=(0, sgn * 5.94, H - 0.22))
        bm_box(bm, 0.12, 7.2, 0.14, center=(sgn * 5.94, 0, H - 0.22))
    bm_cyl(bm, 1.65, 1.65, 0.04, segs=24, center=(0, 0, H - 0.02))
    finalize_mesh(bm, "PlatformBeacons", p["TeamBeacon"], bevel_width=0.0, parent=root)

    min_v, max_v, _, _ = export_glb("base_platform.glb")
    assert abs((max_v[0] - min_v[0]) - 12.0) < 0.08, f"Platform width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) < 0.04 and abs(min_v[1]) < 0.04, f"Platform height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 12.0) < 0.08, f"Platform depth mismatch: {max_v[2]-min_v[2]}"


# ---------------------------------------------------------------------------
# 6. base_ramp.glb — Exact 7.5m wide x 11.0m long x 4.4m tall Ski Launch Ramp
#    Three.js: rises y=0 at z=-5.5 to y=4.4 at z=+5.5
#    Blender:  rises z=0 at y=+5.5 to z=4.4 at y=-5.5
# ---------------------------------------------------------------------------

def build_base_ramp():
    reset_scene()
    p = get_palette()
    root = make_empty("BaseRampRoot", (0, 0, 0))

    W, L, H = 7.5, 11.0, 4.4
    hw, hl = W * 0.5, L * 0.5  # 3.75, 5.5

    # Main solid sloped deck wedge (exact vertices so ramp top matches RampCollider to 0.00m!)
    bm = bmesh.new()
    # Profile in (y, z): (hl, 0) -> (-hl, H) -> (-hl, 0)
    # Build main deck body inset slightly inside side curb girders
    dw = hw - 0.45  # 3.30
    verts = [
        bm.verts.new((-dw, hl, 0.0)),
        bm.verts.new((dw, hl, 0.0)),
        bm.verts.new((dw, -hl, 0.0)),
        bm.verts.new((-dw, -hl, 0.0)),
        bm.verts.new((-dw, -hl, H)),
        bm.verts.new((dw, -hl, H)),
        bm.verts.new((dw, hl, 0.08)),
        bm.verts.new((-dw, hl, 0.08)),
    ]
    bm.faces.new([verts[0], verts[3], verts[2], verts[1]])  # bottom
    bm.faces.new([verts[7], verts[6], verts[5], verts[4]])  # sloped top ski deck
    bm.faces.new([verts[3], verts[4], verts[5], verts[2]])  # high back face (y=-5.5)
    bm.faces.new([verts[0], verts[1], verts[6], verts[7]])  # low front lip (y=+5.5)
    bm.faces.new([verts[0], verts[7], verts[4], verts[3]])  # left
    bm.faces.new([verts[1], verts[2], verts[5], verts[6]])  # right
    finalize_mesh(bm, "RampDeck", p["RampGrip"], bevel_width=0.0, uv_scale=0.35, parent=root)

    # Reinforced alloy side curb girders + structural underside ribs (span exactly [-3.75, +3.75])
    bm = bmesh.new()
    for sgn in (-1.0, 1.0):
        x0 = sgn * (hw - 0.45)
        x1 = sgn * hw
        if x0 > x1:
            x0, x1 = x1, x0
        v = [
            bm.verts.new((x0, hl, 0.0)),
            bm.verts.new((x1, hl, 0.0)),
            bm.verts.new((x1, -hl, 0.0)),
            bm.verts.new((x0, -hl, 0.0)),
            bm.verts.new((x0, -hl, H)),
            bm.verts.new((x1, -hl, H)),
            bm.verts.new((x1, hl, 0.16)),
            bm.verts.new((x0, hl, 0.16)),
        ]
        bm.faces.new([v[0], v[3], v[2], v[1]])
        bm.faces.new([v[7], v[6], v[5], v[4]])
        bm.faces.new([v[3], v[4], v[5], v[2]])
        bm.faces.new([v[0], v[1], v[6], v[7]])
        bm.faces.new([v[0], v[7], v[4], v[3]])
        bm.faces.new([v[1], v[2], v[5], v[6]])
    finalize_mesh(bm, "RampGirders", p["BaseSteel"], bevel_width=0.04, uv_scale=0.35, parent=root)

    # Illuminated chevron launch guide strips flush along the sloped ski surface
    bm = bmesh.new()
    slope_angle = math.atan2(H, L)
    for k in range(5):
        frac = 0.16 + k * 0.17
        y_pos = hl - frac * L
        z_pos = frac * H + 0.015
        for sgn in (-1.0, 1.0):
            bm_box(
                bm, 1.25, 0.24, 0.025,
                center=(sgn * 0.72, y_pos, z_pos),
                rot=(-slope_angle, 0.0, sgn * 0.32),
            )
    # Side curb beacon strip
    for sgn in (-1.0, 1.0):
        bm_box(
            bm, 0.08, math.hypot(L, H) - 0.6, 0.08,
            center=(sgn * (hw - 0.06), 0.0, H * 0.5),
            rot=(-slope_angle, 0, 0),
        )
    finalize_mesh(bm, "RampChevrons", p["TeamBeacon"], bevel_width=0.0, parent=root)

    min_v, max_v, _, _ = export_glb("base_ramp.glb")
    assert abs((max_v[0] - min_v[0]) - 7.5) < 0.08, f"Ramp width mismatch: {max_v[0]-min_v[0]}"
    assert abs(max_v[1] - 4.4) < 0.08 and abs(min_v[1]) < 0.04, f"Ramp height mismatch: {min_v[1]}..{max_v[1]}"
    assert abs((max_v[2] - min_v[2]) - 11.0) < 0.08, f"Ramp length mismatch: {max_v[2]-min_v[2]}"


# ---------------------------------------------------------------------------
# 7. base_tower.glb — Tapered Alpine Watchtower (5.5 x 14.0 x 5.5m shaft + Spire + RadarDish)
# ---------------------------------------------------------------------------

def build_base_tower():
    reset_scene()
    p = get_palette()
    root = make_empty("BaseTowerRoot", (0, 0, 0))
    radar = make_empty("RadarDish", (0, 0, 14.6), parent=root)

    S, H = 5.5, 14.0

    # Tapered reinforced concrete shaft (base 5.5 x 5.5 -> neck 4.4 x 4.4 -> roof deck 5.5 x 5.5 at z=14.0)
    bm = bmesh.new()
    bm_taper_box(bm, S - 0.12, S - 0.12, 4.45, 4.45, 11.4, center=(0, 0, 5.7))
    # Armored observation deck housing + roof slab flush at z=14.0
    bm_taper_box(bm, 4.6, 4.6, S - 0.08, S - 0.08, 2.6, center=(0, 0, 12.7))
    finalize_mesh(bm, "TowerConcrete", p["BaseConcrete"], bevel_width=0.08, uv_scale=0.22, parent=root)

    # Structural steel corner buttresses & cantilevered catwalk ribs (exact 5.5 x 5.5 outer bounds)
    bm = bmesh.new()
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            bm_taper_box(bm, 0.85, 0.85, 0.58, 0.58, 12.6, center=(sx * 2.32, sy * 2.32, 6.3))
    # Structural catwalk collar & roof parapet rim at z=14.0
    bm_box(bm, S, S, 0.42, center=(0, 0, 11.4))
    bm_box(bm, S, S, 0.34, center=(0, 0, 13.83))
    # Spire mast above roof deck
    bm_cyl(bm, 0.52, 0.18, 4.8, segs=12, center=(0, 0, 16.4))
    finalize_mesh(bm, "TowerSteel", p["BaseSteel"], bevel_width=0.04, uv_scale=0.3, parent=root)

    # Armored observation windows wrapping upper deck
    bm = bmesh.new()
    bm_box(bm, 4.85, 4.85, 1.05, center=(0, 0, 12.65))
    finalize_mesh(bm, "TowerWindows", p["WindowGlass"], bevel_width=0.02, parent=root)

    # Team-colored armor collar bands
    bm = bmesh.new()
    bm_box(bm, 5.2, 5.2, 0.55, center=(0, 0, 13.45))
    bm_box(bm, 4.95, 4.95, 0.45, center=(0, 0, 6.8))
    finalize_mesh(bm, "TowerTeamArmor", p["TeamArmor"], bevel_width=0.04, parent=root)

    # Vertical beacon light bars & spire tip beacon
    bm = bmesh.new()
    for sx in (-1.0, 1.0):
        bm_box(bm, 0.16, 0.16, 9.5, center=(sx * 2.55, sx * 2.55, 5.4))
        bm_box(bm, 0.16, 0.16, 9.5, center=(sx * 2.55, -sx * 2.55, 5.4))
    bm_sphere(bm, 0.38, segs=14, rings=10, center=(0, 0, 18.95))
    finalize_mesh(bm, "TowerBeacons", p["TeamBeacon"], bevel_width=0.0, parent=root)

    # Rotating RadarDish node mounted on roof collar (rotates around local Z -> Three.js Y)
    bm = bmesh.new()
    bm_box(bm, 0.35, 1.4, 0.22, center=(0, 0.85, 0.65))
    # Curved parabolic dish ribs
    bm_taper_box(bm, 2.3, 0.16, 1.9, 0.48, 1.25, center=(0, 1.55, 0.85), rot=(-0.22, 0, 0))
    bm_cyl(bm, 0.08, 0.05, 0.85, segs=10, center=(0, 1.95, 0.92), rot=(math.pi / 2 - 0.22, 0, 0))
    finalize_mesh(bm, "RadarDishMesh", p["BaseSteel"], bevel_width=0.03, parent=radar)

    bm = bmesh.new()
    bm_sphere(bm, 0.14, segs=10, rings=8, center=(0, 2.35, 1.02))
    finalize_mesh(bm, "RadarTip", p["TeamBeacon"], bevel_width=0.0, parent=radar)

    min_v, max_v, _, _ = export_glb("base_tower.glb")
    assert abs((max_v[0] - min_v[0]) - 5.5) < 0.15, f"Tower width mismatch: {max_v[0]-min_v[0]}"
    assert abs(min_v[1]) < 0.04 and max_v[1] >= 18.0, f"Tower height mismatch: {min_v[1]}..{max_v[1]}"


# ---------------------------------------------------------------------------
# 8. repair_pad.glb — Sculpted Hexagonal Nano-Repair Bay (pad deck y=0.35m, radius ~4.2m)
# ---------------------------------------------------------------------------

def build_repair_pad():
    reset_scene()
    p = get_palette()
    root = make_empty("RepairPadRoot", (0, 0, 0))
    emitter_ring = make_empty("EmitterRing", (0, 0, 0.42), parent=root)

    # Hexagonal armored base platform (deck at z=0.35m, outer radius 4.2m)
    bm = bmesh.new()
    bm_cyl(bm, 4.2, 3.85, 0.35, segs=6, center=(0, 0, 0.175))
    # 3 curved arching emitter pylons spaced 120° apart
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        # Base foot
        bm_taper_box(bm, 0.85, 1.10, 0.65, 0.85, 1.4, center=(ca * 3.55, sa * 3.55, 0.72), rot=(0, 0, ang + math.pi / 2))
        # Mid curved riser angling inward
        bm_taper_box(bm, 0.62, 0.72, 0.48, 0.56, 1.45, center=(ca * 3.25, sa * 3.25, 1.95), rot=(0.30, 0, ang + math.pi / 2))
        # Upper emitter boom curving toward center
        bm_taper_box(bm, 0.46, 0.52, 0.32, 0.38, 1.25, center=(ca * 2.65, sa * 2.65, 2.95), rot=(0.78, 0, ang + math.pi / 2))
    finalize_mesh(bm, "RepairPadBase", p["BaseSteel"], bevel_width=0.04, parent=root)

    # Titanium trim deck plates & pylon collars
    bm = bmesh.new()
    bm_cyl(bm, 3.35, 3.25, 0.08, segs=18, center=(0, 0, 0.35))
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        bm_box(bm, 0.56, 0.30, 0.28, center=(ca * 2.25, sa * 2.25, 3.32), rot=(0, 0, ang + math.pi / 2))
    finalize_mesh(bm, "RepairPadTrim", p["TitaniumTrim"], bevel_width=0.02, parent=root)

    # Glowing emerald field pad & pylon tip emitters
    bm = bmesh.new()
    bm_cyl(bm, 2.65, 2.65, 0.04, segs=24, center=(0, 0, 0.37))
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        ca, sa = math.cos(ang), math.sin(ang)
        bm_sphere(bm, 0.22, segs=12, rings=8, center=(ca * 2.10, sa * 2.10, 3.32))
    finalize_mesh(bm, "RepairPadGlow", p["RepairEmerald"], bevel_width=0.0, parent=root)

    # Rotating holographic EmitterRing hovering just above deck
    bm = bmesh.new()
    for k in range(6):
        ang = k * (math.pi * 2.0 / 6.0)
        bm_box(bm, 0.20, 1.25, 0.06, center=(math.cos(ang) * 2.85, math.sin(ang) * 2.85, 0), rot=(0, 0, ang))
    finalize_mesh(bm, "RepairEmitterRing", p["RepairEmerald"], bevel_width=0.0, parent=emitter_ring)

    export_glb("repair_pad.glb")


# ---------------------------------------------------------------------------
# 9. flag_pole.glb — Machined Titanium Flag Lance (y=0..4.4m)
# ---------------------------------------------------------------------------

def build_flag_pole():
    reset_scene()
    p = get_palette()
    root = make_empty("FlagPoleRoot", (0, 0, 0))

    bm = bmesh.new()
    # Weighted stepped base collar + tapered titanium shaft + mounting rings
    bm_lathe(
        bm,
        [
            (0.32, 0.0),
            (0.28, 0.14),
            (0.16, 0.24),
            (0.11, 0.42),
            (0.075, 0.50),
            (0.065, 3.95),
            (0.12, 4.02),
            (0.085, 4.14),
        ],
        segs=16,
    )
    # Cloth mount rings at z=3.0 and z=4.0
    bm_cyl(bm, 0.11, 0.11, 0.08, segs=14, center=(0, 0, 2.98))
    bm_cyl(bm, 0.11, 0.11, 0.08, segs=14, center=(0, 0, 4.00))
    # Finial cradle prongs
    for k in range(3):
        ang = k * (math.pi * 2.0 / 3.0)
        bm_box(bm, 0.035, 0.06, 0.28, center=(math.cos(ang) * 0.12, math.sin(ang) * 0.12, 4.24), rot=(0, 0, ang))
    finalize_mesh(bm, "FlagLance", p["BrushedTitanium"], bevel_width=0.0, parent=root)

    # Glowing finial energy emitter orb (top at z = 4.44m)
    bm = bmesh.new()
    bm_sphere(bm, 0.21, segs=16, rings=12, center=(0, 0, 4.26))
    finalize_mesh(bm, "FlagOrb", p["TeamBeacon"], bevel_width=0.0, parent=root)

    export_glb("flag_pole.glb")


# ---------------------------------------------------------------------------
# 10. alpine_pine.glb — Snow-Laden Alpine Conifer (< 1,800 tris, height ~11m)
# ---------------------------------------------------------------------------

def build_alpine_pine():
    reset_scene()
    p = get_palette()
    rng = random.Random(4207)
    root = make_empty("AlpinePineRoot", (0, 0, 0))

    # Tapered bark trunk with flared roots (z = 0..10.2m)
    bm = bmesh.new()
    bm_lathe(
        bm,
        [(0.46, 0.0), (0.34, 0.8), (0.28, 2.6), (0.21, 5.4), (0.12, 8.2), (0.04, 10.4)],
        segs=9,
    )
    finalize_mesh(bm, "PineTrunk", p["PineBark"], smooth=True, split_angle_deg=55.0, uv_scale=0.6, parent=root)

    # 5 layered drooping evergreen bough tiers + snow-cap top shells
    tiers = [
        (2.4, 3.15, 2.65, 11),
        (4.1, 2.65, 2.45, 10),
        (5.8, 2.15, 2.20, 10),
        (7.4, 1.55, 1.95, 9),
        (8.9, 1.00, 1.75, 8),
    ]

    bm_needles = bmesh.new()
    bm_snow = bmesh.new()

    for tier_idx, (z_base, r_outer, height, segs) in enumerate(tiers):
        z_top = z_base + height
        phase = tier_idx * 0.65

        # Build organic scalloped bough skirt for needles
        rim_verts = []
        mid_verts = []
        top_vert = bm_needles.verts.new((0.0, 0.0, z_top))
        bot_center = bm_needles.verts.new((0.0, 0.0, z_base + 0.35))

        snow_rim = []
        snow_top = bm_snow.verts.new((0.0, 0.0, z_top + 0.06))

        for s in range(segs):
            a = 2.0 * math.pi * s / segs + phase
            scallop = 0.82 + 0.24 * ((s % 2) * 2 - 1) * 0.5 + rng.uniform(-0.08, 0.08)
            r = r_outer * scallop
            droop = z_base - 0.35 * scallop + rng.uniform(-0.12, 0.12)
            vx, vy = math.cos(a) * r, math.sin(a) * r
            rim_verts.append(bm_needles.verts.new((vx, vy, droop)))

            rm = r * 0.56
            zm = z_base + height * 0.48 + rng.uniform(-0.08, 0.08)
            mid_verts.append(bm_needles.verts.new((math.cos(a) * rm, math.sin(a) * rm, zm)))

            # Snow blanket rests on upper 68% of each bough tier
            rs = r * 0.86
            zs = droop + height * 0.18 + 0.10
            snow_rim.append(bm_snow.verts.new((math.cos(a) * rs, math.sin(a) * rs, zs)))

        for s in range(segs):
            sn = (s + 1) % segs
            bm_needles.faces.new([mid_verts[s], mid_verts[sn], top_vert])
            bm_needles.faces.new([rim_verts[s], rim_verts[sn], mid_verts[sn], mid_verts[s]])
            bm_needles.faces.new([rim_verts[sn], rim_verts[s], bot_center])
            bm_snow.faces.new([snow_rim[s], snow_rim[sn], snow_top])

    # Crisp crown apex tip
    bm_cyl(bm_needles, 0.32, 0.02, 1.35, segs=7, center=(0, 0, 10.55))
    bm_cyl(bm_snow, 0.26, 0.02, 0.95, segs=7, center=(0, 0, 10.80))

    finalize_mesh(bm_needles, "PineBoughs", p["PineNeedles"], smooth=True, split_angle_deg=50.0, uv_scale=0.4, parent=root)
    finalize_mesh(bm_snow, "PineSnowCaps", p["AlpineSnow"], smooth=True, split_angle_deg=50.0, uv_scale=0.4, parent=root)

    min_v, max_v, tris, _ = export_glb("alpine_pine.glb")
    assert tris < 1800, f"alpine_pine tris too high: {tris}"
    assert 9.8 <= max_v[1] <= 12.2, f"alpine_pine height unexpected: {max_v[1]}"


# ---------------------------------------------------------------------------
# 11. alpine_rock.glb — Weathered Granite Boulder Outcrop + Snow Cap (< 600 tris)
# ---------------------------------------------------------------------------

def build_alpine_rock():
    reset_scene()
    p = get_palette()
    rng = random.Random(9137)
    root = make_empty("AlpineRockRoot", (0, 0, 0))

    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=2.15)
    for v in bm.verts:
        # Anisotropic granite outcrop silhouette with flat faceted cleavage planes
        x, y, z = v.co.x, v.co.y, v.co.z
        strata = 0.18 * math.sin(z * 2.4 + x * 0.7) + 0.14 * math.cos(y * 1.9 - x * 1.3)
        crag = rng.uniform(-0.14, 0.14)
        v.co.x = x * (1.08 + strata * 0.5 + crag)
        v.co.y = y * (0.96 - strata * 0.4 + crag)
        v.co.z = z * (0.68 + 0.2 * strata)
        if v.co.z < -0.55:
            v.co.z = -0.55 + (v.co.z + 0.55) * 0.25
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # Duplicate upward-facing polygons slightly raised as a snow dusting cap
    bm_snow = bmesh.new()
    for f in bm.faces:
        if f.normal.z > 0.52 and f.calc_center_median().z > 0.15:
            new_verts = []
            for v in f.verts:
                nv = bm_snow.verts.new(v.co + Vector((0, 0, 0.055)) + f.normal * 0.02)
                new_verts.append(nv)
            bm_snow.faces.new(new_verts)
    bmesh.ops.remove_doubles(bm_snow, verts=bm_snow.verts, dist=0.02)

    finalize_mesh(bm, "GraniteBoulder", p["AlpineRock"], smooth=True, split_angle_deg=34.0, uv_scale=0.4, parent=root)
    finalize_mesh(bm_snow, "BoulderSnow", p["AlpineSnow"], smooth=True, split_angle_deg=45.0, uv_scale=0.4, parent=root)

    min_v, max_v, tris, _ = export_glb("alpine_rock.glb")
    assert tris < 600, f"alpine_rock tris too high: {tris}"


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

def main():
    print("=" * 96)
    print("Starcrest v2 — Building 11 PBR .glb Assets with Blender", bpy.app.version_string)
    print("=" * 96)

    builders = [
        build_trooper,
        build_weapon_discus,
        build_weapon_chaingun,
        build_weapon_grenade,
        build_base_platform,
        build_base_ramp,
        build_base_tower,
        build_repair_pad,
        build_flag_pole,
        build_alpine_pine,
        build_alpine_rock,
    ]

    for fn in builders:
        fn()

    total_bytes = sum(
        os.path.getsize(os.path.join(OUT_DIR, f))
        for f in os.listdir(OUT_DIR)
        if f.endswith(".glb")
    )
    print("=" * 96)
    print(f"TOTAL: 11 .glb assets | {total_bytes / 1024.0:.1f} KB ({total_bytes / (1024.0 * 1024.0):.2f} MB)")
    print("=" * 96)
    assert total_bytes < 4 * 1024 * 1024, f"Total GLB size exceeded 4 MB budget: {total_bytes}"


if __name__ == "__main__":
    main()
