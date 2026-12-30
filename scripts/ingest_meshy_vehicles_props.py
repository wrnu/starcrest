"""
Starcrest v19.1 (STARCREST-152) — Blender 5.3.1 Meshy Vehicles & Base Props Ingest + Studio Sheet Pipeline

Imports raw Meshy AI GLBs from assets_raw/meshy/<assetKey>.glb for:
  - 3 Vehicles: vehicle_shrike, vehicle_valkyrie, vehicle_goliath
  - 5 Hero Base Props: inventory_terminal, base_generator, base_turret, repair_pad, flag_pole

Normalizes orientation (-Z forward, +Y up), scales to Starcrest v18.1 collision & gameplay envelopes,
attaches conformal team/canopy/glow shells and exact runtime animation/mount nodes, exports clean
intermediate GLBs to assets_raw/baked_glb/<assetKey>.glb, and renders two Cycles Metal studio sheets:
  - starcrest-v19-1-meshy-vehicles-studio.jpg (dual-faction + cyan -Z nose arrow + thruster/nacelle audit)
  - starcrest-v19-1-meshy-props-studio.jpg (1.8m scale bar + turret +35 deg yaw + ceiling mount + flag cloth check)

Usage:
  /opt/homebrew/bin/blender --background --python scripts/ingest_meshy_vehicles_props.py -- \
    [--manifest scripts/meshy_vehicles_props_manifest.json] \
    [--only vehicle_shrike,base_turret] \
    [--skip-renders] [--renders-only] \
    [--vehicles-sheet /tmp/starcrest-v19-1-meshy-vehicles-studio.jpg] \
    [--props-sheet /tmp/starcrest-v19-1-meshy-props-studio.jpg] \
    [--samples 20]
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
import numpy as np
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_MESHY_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "meshy")
BAKED_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
TILE_DIR = "/tmp/starcrest_v19_1_tiles"

os.makedirs(BAKED_DIR, exist_ok=True)
os.makedirs(TILE_DIR, exist_ok=True)

TEAM_COLORS = {
    "crimson_talon": {
        "faction": (0.816, 0.149, 0.180, 1.0),
        "glow": (1.0, 0.34, 0.24),
        "armor": (0.78, 0.17, 0.20, 1.0),
        "accent": (0.84, 0.18, 0.22, 1.0),
        "cloth": (0.85, 0.14, 0.18, 1.0),
    },
    "azure_spire": {
        "faction": (0.106, 0.431, 0.839, 1.0),
        "glow": (0.24, 0.88, 1.0),
        "armor": (0.15, 0.48, 0.86, 1.0),
        "accent": (0.18, 0.54, 0.92, 1.0),
        "cloth": (0.12, 0.48, 0.92, 1.0),
    },
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", default="scripts/meshy_vehicles_props_manifest.json")
    p.add_argument("--only", default="")
    p.add_argument("--skip-renders", action="store_true")
    p.add_argument("--renders-only", action="store_true")
    p.add_argument("--vehicles-sheet", default="/tmp/starcrest-v19-1-meshy-vehicles-studio.jpg")
    p.add_argument("--props-sheet", default="/tmp/starcrest-v19-1-meshy-props-studio.jpg")
    p.add_argument("--samples", type=int, default=20)
    return p.parse_args(argv)


def gltf_to_blender(v):
    """glTF (+X right, +Y up, -Z forward) -> Blender (+X right, +Y forward, +Z up)."""
    return Vector((v[0], -v[2], v[1]))


def blender_to_gltf(v):
    """Blender (+X right, +Y forward, +Z up) -> glTF (+X right, +Y up, -Z forward)."""
    return (v[0], v[2], -v[1])


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    return scene


def configure_cycles(scene, samples=20, width=900, height=580):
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


def ensure_uv_layer(mesh_obj, uv_box=None):
    """Ensure TEXCOORD_0 exists. If uv_box=(u0,v0,u1,v1) is provided, pack box-projected UVs into that sub-rect."""
    me = mesh_obj.data
    if me.uv_layers and uv_box is None:
        return
    bm = bmesh.new()
    bm.from_mesh(me)
    uv_layer = bm.loops.layers.uv.active or bm.loops.layers.uv.new("UVMap")
    # Compute local bounds for stable [0,1] normalization
    xs = [v.co.x for v in bm.verts] or [0.0]
    ys = [v.co.y for v in bm.verts] or [0.0]
    zs = [v.co.z for v in bm.verts] or [0.0]
    mn = Vector((min(xs), min(ys), min(zs)))
    span = Vector((max(max(xs) - mn.x, 1e-4), max(max(ys) - mn.y, 1e-4), max(max(zs) - mn.z, 1e-4)))
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u = (co.x - mn.x) / span.x
                v = (co.y - mn.y) / span.y
            elif ax >= ay:
                u = (co.y - mn.y) / span.y
                v = (co.z - mn.z) / span.z
            else:
                u = (co.x - mn.x) / span.x
                v = (co.z - mn.z) / span.z
            if uv_box is not None:
                u0, v0, u1, v1 = uv_box
                u = u0 + max(0.0, min(1.0, u)) * (u1 - u0)
                v = v0 + max(0.0, min(1.0, v)) * (v1 - v0)
            loop[uv_layer].uv = (u, v)
    bm.to_mesh(me)
    bm.free()
    me.update()


def find_dark_metal_uv_patch(mat):
    """Sample the baked Meshy Base Color image to find a uniform dark neutral gunmetal UV sub-rect."""
    default_box = (0.04, 0.04, 0.07, 0.07)
    if not mat or not mat.use_nodes or not mat.node_tree:
        return default_box
    img = None
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image:
            for link in node.outputs["Color"].links:
                if link.to_socket and link.to_socket.name == "Base Color":
                    img = node.image
                    break
        if img:
            break
    if img is None:
        return default_box
    w, h = img.size[0], img.size[1]
    if w < 32 or h < 32:
        return default_box
    try:
        arr = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(arr)
        rgba = arr.reshape((h, w, 4))
    except Exception:
        return default_box

    # Scan a 24x24 grid of patches to pick the most uniform dark neutral metallic patch
    grid = 24
    pw = max(4, w // (grid * 2))
    ph = max(4, h // (grid * 2))
    best_score = 1e9
    best_uv = (0.5, 0.5)
    for gy in range(1, grid - 1):
        for gx in range(1, grid - 1):
            cy = int((gy + 0.5) * h / grid)
            cx = int((gx + 0.5) * w / grid)
            patch = rgba[max(0, cy - ph) : min(h, cy + ph), max(0, cx - pw) : min(w, cx + pw), :3]
            if patch.size == 0:
                continue
            mean = patch.mean(axis=(0, 1))
            lum = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2]
            sat = float(mean.max() - mean.min())
            std = float(patch.std())
            # Prefer dark neutral gunmetal (sRGB/linear ~0.10..0.28), low saturation, low variance
            score = abs(lum - 0.16) * 3.5 + sat * 5.0 + std * 4.0
            if lum < 0.04 or lum > 0.45:
                score += 5.0
            if score < best_score:
                best_score = score
                best_uv = (cx / w, cy / h)
    u, v = best_uv
    pad = 0.015
    return (max(0.01, u - pad), max(0.01, v - pad), min(0.99, u + pad), min(0.99, v + pad))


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


def make_pbr_material(
    name,
    base_color=(0.35, 0.38, 0.42, 1.0),
    metallic=0.75,
    roughness=0.35,
    emission=None,
    emission_strength=0.0,
    alpha=1.0,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        bsdf.inputs["Base Color"].default_value = base_color
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if "Alpha" in bsdf.inputs:
            bsdf.inputs["Alpha"].default_value = alpha
        if emission is not None:
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            if "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = emission_strength
    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND" if alpha < 0.99 else "OPAQUE"
    return mat


def make_canopy_material():
    mat = make_pbr_material(
        "VehicleCanopy",
        base_color=(0.035, 0.11, 0.18, 1.0),
        metallic=0.32,
        roughness=0.06,
        alpha=0.78,
    )
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.04
    return mat


def make_faction_material(name="ArmorFaction"):
    return make_pbr_material(
        name,
        base_color=(0.82, 0.84, 0.88, 1.0),
        metallic=0.58,
        roughness=0.36,
    )


def make_team_glow_material(name="TeamGlow"):
    return make_pbr_material(
        name,
        base_color=(0.24, 0.88, 1.0, 1.0),
        metallic=0.0,
        roughness=0.2,
        emission=(0.24, 0.88, 1.0),
        emission_strength=2.6,
    )


def create_mesh_from_bmesh(name, bm, mat, loc=(0, 0, 0), parent=None, uv_box=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = loc
    bpy.context.scene.collection.objects.link(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    ensure_uv_layer(obj, uv_box=uv_box)
    return obj


def bm_add_box(bm, size, center=(0, 0, 0), rot=(0, 0, 0), bevel=0.0):
    m = (
        Matrix.Translation(Vector(center))
        @ Euler(rot, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    )
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    verts = res["verts"]
    if bevel > 0.0:
        edges = list({e for v in verts for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    return verts


def bm_add_cyl(bm, r1, r2, depth, segs=16, center=(0, 0, 0), rot=(0, 0, 0), bevel=0.0):
    m = Matrix.Translation(Vector(center)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=r1,
        radius2=r2,
        depth=depth,
        matrix=m,
    )
    verts = res["verts"]
    if bevel > 0.0:
        # Bevel top & bottom cap rim edges
        cap_edges = [e for v in verts for e in v.link_edges if len(e.link_faces) == 2]
        cap_edges = list({e for e in cap_edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4})
        if cap_edges:
            bmesh.ops.bevel(bm, geom=cap_edges, offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    return verts


def bm_add_torus(bm, major_r, minor_r, maj_segs=28, min_segs=10, center=(0, 0, 0), rot=(0, 0, 0)):
    m = Matrix.Translation(Vector(center)) @ Euler(rot, "XYZ").to_matrix().to_4x4()
    rings = []
    for i in range(maj_segs):
        theta = (i / maj_segs) * math.tau
        ct, st = math.cos(theta), math.sin(theta)
        ring = []
        for j in range(min_segs):
            phi = (j / min_segs) * math.tau
            cp, sp = math.cos(phi), math.sin(phi)
            r = major_r + minor_r * cp
            p = m @ Vector((r * ct, r * st, minor_r * sp))
            ring.append(bm.verts.new(p))
        rings.append(ring)
    for i in range(maj_segs):
        r0 = rings[i]
        r1 = rings[(i + 1) % maj_segs]
        for j in range(min_segs):
            jn = (j + 1) % min_segs
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))


def add_conformal_shell_to_bm(bm, target_obj, grid_rays, offset_m=0.018, tuck_m=0.045, min_normal_dot=0.15):
    """
    Raycast a 2D grid of rays onto target_obj (must have applied world transform) and build a
    watertight, zero-gap, zero-z-fighting hard-surface shell lifted +offset_m above the hull
    and tucked -tuck_m cleanly into the hull.

    grid_rays: list of rows, each row is list of (origin_blender, dir_blender) tuples.
    """
    rows = len(grid_rays)
    cols = len(grid_rays[0]) if rows else 0
    if rows < 2 or cols < 2:
        return 0

    outer_grid = [[None] * cols for _ in range(rows)]
    inner_grid = [[None] * cols for _ in range(rows)]
    hit_flag = [[False] * cols for _ in range(rows)]

    for r in range(rows):
        for c in range(cols):
            orig, direction = grid_rays[r][c]
            d = direction.normalized()
            hit, loc, norm, _face_idx = target_obj.ray_cast(orig, d)
            if not hit:
                continue
            # Ensure normal points outward opposite to ray direction
            out_n = norm.normalized()
            if out_n.dot(-d) < min_normal_dot:
                continue
            # Blend slight ray-back direction so sharp micro-creases don't skew spikes
            lift_dir = (out_n * 0.72 + (-d) * 0.28).normalized()
            p_out = loc + lift_dir * offset_m
            p_in = loc - lift_dir * tuck_m
            outer_grid[r][c] = bm.verts.new(p_out)
            inner_grid[r][c] = bm.verts.new(p_in)
            hit_flag[r][c] = True

    quad_ok = [[False] * (cols - 1) for _ in range(rows - 1)]
    faces_added = 0
    for r in range(rows - 1):
        for c in range(cols - 1):
            if hit_flag[r][c] and hit_flag[r][c + 1] and hit_flag[r + 1][c + 1] and hit_flag[r + 1][c]:
                quad_ok[r][c] = True
                try:
                    bm.faces.new((outer_grid[r][c], outer_grid[r][c + 1], outer_grid[r + 1][c + 1], outer_grid[r + 1][c]))
                    bm.faces.new((inner_grid[r][c], inner_grid[r + 1][c], inner_grid[r + 1][c + 1], inner_grid[r][c + 1]))
                    faces_added += 2
                except ValueError:
                    pass

    # Stitch exposed perimeter edges between outer and inner shells so there is zero floating edge gap
    def add_wall(o0, o1, i1, i0):
        try:
            bm.faces.new((o0, o1, i1, i0))
        except ValueError:
            pass

    for r in range(rows - 1):
        for c in range(cols - 1):
            if not quad_ok[r][c]:
                continue
            # Top border (r == 0 or quad above missing)
            if r == 0 or not quad_ok[r - 1][c]:
                add_wall(outer_grid[r][c + 1], outer_grid[r][c], inner_grid[r][c], inner_grid[r][c + 1])
            # Bottom border
            if r == rows - 2 or not quad_ok[r + 1][c]:
                add_wall(outer_grid[r + 1][c], outer_grid[r + 1][c + 1], inner_grid[r + 1][c + 1], inner_grid[r + 1][c])
            # Left border
            if c == 0 or not quad_ok[r][c - 1]:
                add_wall(outer_grid[r][c], outer_grid[r + 1][c], inner_grid[r + 1][c], inner_grid[r][c])
            # Right border
            if c == cols - 2 or not quad_ok[r][c + 1]:
                add_wall(outer_grid[r + 1][c + 1], outer_grid[r][c + 1], inner_grid[r][c + 1], inner_grid[r + 1][c + 1])

    return faces_added


def make_top_rays(x0, x1, z_gltf0, z_gltf1, nx=8, nz=8, start_y_gltf=4.5, skew_z_by_x=0.0):
    """Build downward ray grid in Blender space over glTF X=[x0..x1], Z=[z_gltf0..z_gltf1]."""
    grid = []
    for iz in range(nz):
        tz = iz / max(1, nz - 1)
        gz_base = z_gltf0 + (z_gltf1 - z_gltf0) * tz
        row = []
        for ix in range(nx):
            tx = ix / max(1, nx - 1)
            gx = x0 + (x1 - x0) * tx
            gz = gz_base + abs(gx) * skew_z_by_x
            orig = gltf_to_blender((gx, start_y_gltf, gz))
            row.append((orig, Vector((0.0, 0.0, -1.0))))
        grid.append(row)
    return grid


def make_side_rays(side_sign, y_gltf0, y_gltf1, z_gltf0, z_gltf1, ny=5, nz=8, start_x_abs=5.0):
    """Build inward side ray grid from side_sign * start_x_abs toward center."""
    grid = []
    for iy in range(ny):
        ty = iy / max(1, ny - 1)
        gy = y_gltf0 + (y_gltf1 - y_gltf0) * ty
        row = []
        for iz in range(nz):
            tz = iz / max(1, nz - 1)
            gz = z_gltf0 + (z_gltf1 - z_gltf0) * tz
            orig = gltf_to_blender((side_sign * start_x_abs, gy, gz))
            row.append((orig, Vector((-side_sign, 0.0, 0.0))))
        grid.append(row)
    return grid


def make_front_rays(x0, x1, y_gltf0, y_gltf1, nx=6, ny=4, start_z_gltf=-4.0):
    """Build front-to-back ray grid (from glTF -Z toward +Z, i.e., Blender +Y toward -Y)."""
    grid = []
    for iy in range(ny):
        ty = iy / max(1, ny - 1)
        gy = y_gltf0 + (y_gltf1 - y_gltf0) * ty
        row = []
        for ix in range(nx):
            tx = ix / max(1, nx - 1)
            gx = x0 + (x1 - x0) * tx
            orig = gltf_to_blender((gx, gy, start_z_gltf))
            row.append((orig, Vector((0.0, -1.0, 0.0))))
        grid.append(row)
    return grid


def import_and_normalize_meshy(asset, mat_name):
    """Import raw Meshy GLB, join meshes, apply yawDeg, scale to targetBounds, return (mesh_obj, chassis_mat, raw_tris)."""
    asset_key = asset["assetKey"]
    raw_glb = os.path.join(RAW_MESHY_DIR, f"{asset_key}.glb")
    if not os.path.exists(raw_glb):
        raise FileNotFoundError(f"Missing raw Meshy GLB: {raw_glb}")

    bpy.ops.import_scene.gltf(filepath=raw_glb)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"No meshes in {raw_glb}")

    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.active_object
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in list(bpy.context.scene.objects):
        if o != obj:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    raw_tris = sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)

    # Rotate around Blender +Z by yawDeg
    yaw_deg = float(asset.get("yawDeg", 0.0))
    if abs(yaw_deg) > 1e-4:
        obj.data.transform(Matrix.Rotation(math.radians(yaw_deg), 4, "Z"))

    # Normalize to exact targetBounds (glTF X=Blender X, glTF Y=Blender Z, glTF Z=-Blender Y)
    tb = asset["targetBounds"]
    verts = obj.data.vertices
    mn = Vector((min(v.co.x for v in verts), min(v.co.y for v in verts), min(v.co.z for v in verts)))
    mx = Vector((max(v.co.x for v in verts), max(v.co.y for v in verts), max(v.co.z for v in verts)))
    sz = mx - mn
    cx = (mn.x + mx.x) * 0.5
    cy = (mn.y + mx.y) * 0.5
    sx = float(tb["x"]) / max(sz.x, 1e-5)
    sy = float(tb["z"]) / max(sz.y, 1e-5)
    szs = float(tb["y"]) / max(sz.z, 1e-5)
    min_y_gltf = float(tb.get("minY", 0.0))

    for v in verts:
        v.co.x = (v.co.x - cx) * sx
        v.co.y = (v.co.y - cy) * sy
        v.co.z = (v.co.z - mn.z) * szs + min_y_gltf

    # Optional smooth deck height remap so walk-in pads match v18.1 collider heights exactly
    if "deckRemapFrom" in asset and "deckRemapTo" in asset:
        z_from = float(asset["deckRemapFrom"])
        z_to = float(asset["deckRemapTo"])
        z_max = min_y_gltf + float(tb["y"])
        for v in verts:
            z = v.co.z
            if z <= z_from:
                v.co.z = min_y_gltf + (z - min_y_gltf) * (z_to - min_y_gltf) / max(z_from - min_y_gltf, 1e-5)
            else:
                t = (z - z_from) / max(z_max - z_from, 1e-5)
                v.co.z = z_to + t * (z_max - z_to)

    obj.data.update()
    ensure_uv_layer(obj)

    if not obj.data.materials:
        mat = make_pbr_material(mat_name)
        obj.data.materials.append(mat)
    else:
        mat = obj.data.materials[0]
        sanitize_chassis_material(mat, mat_name)
        if len(obj.data.materials) > 1:
            for poly in obj.data.polygons:
                poly.material_index = 0
            while len(obj.data.materials) > 1:
                obj.data.materials.pop()

    bpy.context.view_layer.update()
    return obj, mat, raw_tris


def export_baked_glb(asset_key, raw_tris):
    out_glb = os.path.join(BAKED_DIR, f"{asset_key}.glb")
    bpy.context.view_layer.update()

    final_tris = 0
    mn_all = Vector((1e9, 1e9, 1e9))
    mx_all = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            final_tris += sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
            mw = o.matrix_world
            for v in o.data.vertices:
                p = mw @ v.co
                mn_all.x = min(mn_all.x, p.x)
                mn_all.y = min(mn_all.y, p.y)
                mn_all.z = min(mn_all.z, p.z)
                mx_all.x = max(mx_all.x, p.x)
                mx_all.y = max(mx_all.y, p.y)
                mx_all.z = max(mx_all.z, p.z)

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

    gl_min = (mn_all.x, mn_all.z, -mx_all.y)
    gl_max = (mx_all.x, mx_all.z, -mn_all.y)
    print(
        f"[ingest] {asset_key:<20} tris={final_tris:>5} (raw={raw_tris:>5}) "
        f"X=[{gl_min[0]:.2f},{gl_max[0]:.2f}] Y=[{gl_min[1]:.2f},{gl_max[1]:.2f}] Z=[{gl_min[2]:.2f},{gl_max[2]:.2f}] "
        f"out={(os.path.getsize(out_glb)/1024):.1f} KB",
        flush=True,
    )
    return out_glb


# =============================================================================
# VEHICLE INGEST BUILDERS
# =============================================================================

def ingest_vehicle_shrike(asset):
    reset_scene()
    chassis, _mat, raw_tris = import_and_normalize_meshy(asset, "VehicleChassis_shrike")
    chassis.name = "ShrikeAirframe"
    chassis.data.name = "ShrikeAirframe"
    root = make_empty("VehicleShrikeRoot", (0, 0, 0))
    chassis.parent = root

    mat_canopy = make_canopy_material()
    mat_faction = make_faction_material("ArmorFaction")
    mat_glow = make_team_glow_material("TeamGlow")

    # Conformal polarized glass canopy dome over cockpit bay
    bm_can = bmesh.new()
    add_conformal_shell_to_bm(bm_can, chassis, make_top_rays(-0.40, 0.40, -1.48, 0.72, nx=9, nz=12), offset_m=0.022, tuck_m=0.05)
    create_mesh_from_bmesh("ShrikeCanopy", bm_can, mat_canopy, parent=root)

    # Conformal team faction armor livery: nose flash + swept delta wing bands + dorsal spine
    bm_fac = bmesh.new()
    add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(-0.34, 0.34, -2.55, -1.52, nx=7, nz=7), offset_m=0.020, tuck_m=0.045)
    add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(-0.28, 0.28, 0.85, 2.30, nx=6, nz=7), offset_m=0.020, tuck_m=0.045)
    for s in (-1, 1):
        x0, x1 = (1.05, 2.08) if s > 0 else (-2.08, -1.05)
        add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(x0, x1, 0.35, 1.02, nx=8, nz=6, skew_z_by_x=0.38), offset_m=0.018, tuck_m=0.045, min_normal_dot=0.45)
    create_mesh_from_bmesh("ShrikeFactionLivery", bm_fac, mat_faction, parent=root)

    # Sleek tactical intake/wing running strips + twin rear circular thruster glow halos
    bm_gl = bmesh.new()
    for s in (-1, 1):
        x0, x1 = (1.28, 2.12) if s > 0 else (-2.12, -1.28)
        add_conformal_shell_to_bm(bm_gl, chassis, make_top_rays(x0, x1, 0.18, 0.25, nx=7, nz=3, skew_z_by_x=0.38), offset_m=0.020, tuck_m=0.025, min_normal_dot=0.45)
        th_b = gltf_to_blender(asset["anchors"]["ThrusterR" if s > 0 else "ThrusterL"])
        bm_add_torus(bm_gl, 0.30, 0.032, maj_segs=20, min_segs=8, center=(th_b.x, th_b.y + 0.05, th_b.z), rot=(math.pi * 0.5, 0, 0))
    create_mesh_from_bmesh("ShrikeTeamGlow", bm_gl, mat_glow, parent=root)

    for k, pos in asset["anchors"].items():
        make_empty(k, gltf_to_blender(pos), parent=root)

    export_baked_glb("vehicle_shrike", raw_tris)


def ingest_vehicle_valkyrie(asset):
    reset_scene()
    chassis, mat_chassis, raw_tris = import_and_normalize_meshy(asset, "VehicleChassis_valkyrie")
    chassis.name = "ValkyrieAirframe"
    chassis.data.name = "ValkyrieAirframe"
    uv_metal = find_dark_metal_uv_patch(mat_chassis)
    root = make_empty("VehicleValkyrieRoot", (0, 0, 0))
    chassis.parent = root

    mat_canopy = make_canopy_material()
    mat_faction = make_faction_material("ArmorFaction")
    mat_glow = make_team_glow_material("TeamGlow")

    # Separate left & right outboard wingtip tilt-jet nacelles cleanly at |x| > nacelleSplitX
    split_x = float(asset.get("nacelleSplitX", 1.88))
    piv_r = asset.get("nacellePivot", [2.05, 1.12, 2.52])
    thr_local = asset.get("nacelleThrusterLocal", [0.0, -0.06, 0.78])

    bm_full = bmesh.new()
    bm_full.from_mesh(chassis.data)
    bm_full.faces.ensure_lookup_table()
    uv_src = bm_full.loops.layers.uv.active

    def extract_submesh(predicate, obj_name, pivot_b, parent_obj):
        bm_sub = bmesh.new()
        uv_dst = bm_sub.loops.layers.uv.new("UVMap")
        vmap = {}
        for f in bm_full.faces:
            c = f.calc_center_median()
            if not predicate(c):
                continue
            fverts = []
            for v in f.verts:
                if v.index not in vmap:
                    vmap[v.index] = bm_sub.verts.new(v.co - pivot_b)
                fverts.append(vmap[v.index])
            try:
                nf = bm_sub.faces.new(fverts)
                if uv_src is not None:
                    for lo_s, lo_d in zip(f.loops, nf.loops):
                        lo_d[uv_dst].uv = lo_s[uv_src].uv.copy()
            except ValueError:
                pass
        me = bpy.data.meshes.new(obj_name)
        bm_sub.to_mesh(me)
        bm_sub.free()
        o = bpy.data.objects.new(obj_name, me)
        o.location = (0, 0, 0) if parent_obj != root else pivot_b
        bpy.context.scene.collection.objects.link(o)
        o.data.materials.append(mat_chassis)
        o.parent = parent_obj
        return o

    # Update main fuselage to center only (|x| <= split_x) + add solid hinge trunnion sleeves
    bm_body = bmesh.new()
    uv_b = bm_body.loops.layers.uv.new("UVMap")
    vmap_b = {}
    for f in bm_full.faces:
        c = f.calc_center_median()
        if abs(c.x) > split_x:
            continue
        fverts = []
        for v in f.verts:
            if v.index not in vmap_b:
                vmap_b[v.index] = bm_body.verts.new(v.co)
            fverts.append(vmap_b[v.index])
        try:
            nf = bm_body.faces.new(fverts)
            if uv_src is not None:
                for lo_s, lo_d in zip(f.loops, nf.loops):
                    lo_d[uv_b].uv = lo_s[uv_src].uv.copy()
        except ValueError:
            pass
    # Cap both shoulder pivot joints with solid titanium gimbal shafts
    piv_b_r = gltf_to_blender(piv_r)
    for s in (-1, 1):
        res = bmesh.ops.create_cone(
            bm_body,
            cap_ends=True,
            cap_tris=False,
            segments=14,
            radius1=0.22,
            radius2=0.22,
            depth=0.44,
            matrix=Matrix.Translation((s * split_x, piv_b_r.y, piv_b_r.z)) @ Matrix.Rotation(math.pi * 0.5, 4, "Y"),
        )
        for v in res["verts"]:
            for l in v.link_loops:
                l[uv_b].uv = ((uv_metal[0] + uv_metal[2]) * 0.5, (uv_metal[1] + uv_metal[3]) * 0.5)
    bmesh.ops.triangulate(bm_body, faces=bm_body.faces)
    bm_body.to_mesh(chassis.data)
    bm_body.free()
    chassis.data.update()

    # Build articulated NacelleL and NacelleR empties with Meshy PBR pods + ArmorFaction cowls + ThrusterL/R
    for side_tag, s in (("L", -1), ("R", 1)):
        piv_gltf = (s * piv_r[0], piv_r[1], piv_r[2])
        piv_b = gltf_to_blender(piv_gltf)
        nac_root = make_empty(f"Nacelle{side_tag}", piv_b, parent=root)
        nac_mesh = extract_submesh(
            (lambda c, s=s: c.x > split_x) if s > 0 else (lambda c, s=s: c.x < -split_x),
            f"NacellePod{side_tag}",
            piv_b,
            nac_root,
        )
        bpy.context.view_layer.update()
        # Conformal top armored faction cowl hugging the tilting nacelle pod (in nacelle local coords)
        bm_cowl = bmesh.new()
        # Local nacelle bounds
        nverts = [v.co for v in nac_mesh.data.vertices]
        if nverts:
            nx0, nx1 = min(v.x for v in nverts) + 0.08, max(v.x for v in nverts) - 0.08
            ny0, ny1 = min(v.y for v in nverts) + 0.14, max(v.y for v in nverts) - 0.14
            nz_max = max(v.z for v in nverts) + 1.0
            grid = []
            for iy in range(6):
                y = ny0 + (ny1 - ny0) * iy / 5
                row = []
                for ix in range(5):
                    x = nx0 + (nx1 - nx0) * ix / 4
                    row.append((Vector((x, y, nz_max)), Vector((0.0, 0.0, -1.0))))
                grid.append(row)
            add_conformal_shell_to_bm(bm_cowl, nac_mesh, grid, offset_m=0.022, tuck_m=0.04)
        else:
            bm_add_box(bm_cowl, (0.55, 0.95, 0.16), (0, 0, 0.34), bevel=0.02)
        create_mesh_from_bmesh(f"NacelleCowl{side_tag}", bm_cowl, mat_faction, parent=nac_root)
        make_empty(f"Thruster{side_tag}", gltf_to_blender(thr_local), parent=nac_root)

    bm_full.free()
    bpy.context.view_layer.update()

    # Conformal faceted cockpit canopy glass (strictly on sloped upper windshield pane)
    bm_can = bmesh.new()
    add_conformal_shell_to_bm(bm_can, chassis, make_top_rays(-0.52, 0.52, -3.05, -1.88, nx=9, nz=8), offset_m=0.022, tuck_m=0.05, min_normal_dot=0.35)
    create_mesh_from_bmesh("ValkyrieCanopy", bm_can, mat_canopy, parent=root)

    # Conformal dorsal + side-bay ArmorFaction livery plates
    bm_fac = bmesh.new()
    add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(-0.54, 0.54, -1.30, 1.80, nx=8, nz=10), offset_m=0.020, tuck_m=0.05, min_normal_dot=0.45)
    for s in (-1, 1):
        add_conformal_shell_to_bm(bm_fac, chassis, make_side_rays(s, 0.20, 0.82, -1.20, 1.35, ny=5, nz=8), offset_m=0.020, tuck_m=0.05, min_normal_dot=0.45)
    create_mesh_from_bmesh("ValkyrieFactionLivery", bm_fac, mat_faction, parent=root)

    # Sleek slender side accent strips + central rear thruster glow halo
    bm_gl = bmesh.new()
    for s in (-1, 1):
        add_conformal_shell_to_bm(bm_gl, chassis, make_side_rays(s, 0.86, 0.92, -1.35, 0.95, ny=3, nz=7), offset_m=0.022, tuck_m=0.03, min_normal_dot=0.50)
    tc_b = gltf_to_blender(asset["anchors"]["ThrusterC"])
    bm_add_torus(bm_gl, 0.34, 0.036, maj_segs=20, min_segs=8, center=(tc_b.x, tc_b.y + 0.06, tc_b.z), rot=(math.pi * 0.5, 0, 0))
    create_mesh_from_bmesh("ValkyrieTeamGlow", bm_gl, mat_glow, parent=root)

    for k, pos in asset["anchors"].items():
        make_empty(k, gltf_to_blender(pos), parent=root)

    export_baked_glb("vehicle_valkyrie", raw_tris)


def ingest_vehicle_goliath(asset):
    reset_scene()
    chassis, mat_chassis, raw_tris = import_and_normalize_meshy(asset, "VehicleChassis_goliath")
    chassis.name = "GoliathAirframe"
    chassis.data.name = "GoliathAirframe"
    uv_metal = find_dark_metal_uv_patch(mat_chassis)
    root = make_empty("VehicleGoliathRoot", (0, 0, 0))
    chassis.parent = root

    mat_canopy = make_canopy_material()
    mat_faction = make_faction_material("ArmorFaction")
    mat_glow = make_team_glow_material("TeamGlow")

    # Articulated under-nose armored twin-cannon ChinTurret (barrels facing -Z = Blender +Y)
    ct_b = gltf_to_blender(asset.get("chinTurretPos", [0.0, -0.78, -3.95]))
    bm_ct = bmesh.new()
    # Upper mounting stanchion tucking cleanly into under-nose hull
    bm_add_cyl(bm_ct, 0.34, 0.42, 0.36, segs=12, center=(0, 0.0, 0.22), bevel=0.02)
    # Sloped armored gun pod turret housing
    bm_add_box(bm_ct, (0.76, 0.96, 0.42), (0, 0.05, 0.0), bevel=0.045)
    bm_add_box(bm_ct, (0.56, 0.42, 0.28), (0, 0.55, 0.0), bevel=0.03)
    # Twin heavy autocannon barrels + fluted muzzle brakes along +Y (glTF -Z)
    for s in (-1, 1):
        bm_add_cyl(bm_ct, 0.095, 0.085, 1.38, segs=12, center=(s * 0.20, 1.12, -0.02), rot=(math.pi * 0.5, 0, 0), bevel=0.01)
        bm_add_cyl(bm_ct, 0.128, 0.115, 0.24, segs=12, center=(s * 0.20, 1.78, -0.02), rot=(math.pi * 0.5, 0, 0), bevel=0.012)
        bm_add_box(bm_ct, (0.14, 0.44, 0.18), (s * 0.20, 0.68, -0.14), bevel=0.015)
    create_mesh_from_bmesh("ChinTurret", bm_ct, mat_chassis, loc=ct_b, parent=root, uv_box=uv_metal)

    # Conformal wide armored dreadnought bridge canopy fitted right across the raised bridge windows
    bm_can = bmesh.new()
    add_conformal_shell_to_bm(bm_can, chassis, make_front_rays(-0.74, 0.74, 1.44, 1.88, nx=9, ny=5, start_z_gltf=-4.2), offset_m=0.026, tuck_m=0.06, min_normal_dot=0.25)
    create_mesh_from_bmesh("GoliathCanopy", bm_can, mat_canopy, parent=root)

    # Conformal dreadnought ArmorFaction armor stripes (dorsal twin bands + wing sponsons + nose flash)
    bm_fac = bmesh.new()
    add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(-0.68, 0.68, -4.35, -3.25, nx=8, nz=6), offset_m=0.024, tuck_m=0.06, min_normal_dot=0.45)
    for s in (-1, 1):
        x0, x1 = (0.45, 1.26) if s > 0 else (-1.26, -0.45)
        add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(x0, x1, -1.45, 2.20, nx=7, nz=10), offset_m=0.024, tuck_m=0.06, min_normal_dot=0.45)
        wx0, wx1 = (2.15, 3.12) if s > 0 else (-3.12, -2.15)
        add_conformal_shell_to_bm(bm_fac, chassis, make_top_rays(wx0, wx1, 0.60, 2.40, nx=6, nz=7), offset_m=0.024, tuck_m=0.06, min_normal_dot=0.45)
    create_mesh_from_bmesh("GoliathFactionLivery", bm_fac, mat_faction, parent=root)

    # Sleek slender side tactical strips + 4 rear thruster halos
    bm_gl = bmesh.new()
    for s in (-1, 1):
        add_conformal_shell_to_bm(bm_gl, chassis, make_side_rays(s, 0.68, 0.76, -2.00, 1.35, ny=3, nz=8, start_x_abs=5.5), offset_m=0.024, tuck_m=0.04, min_normal_dot=0.50)
    for k in ("ThrusterL", "ThrusterR", "ThrusterBL", "ThrusterBR"):
        tb = gltf_to_blender(asset["anchors"][k])
        rad = 0.36 if k in ("ThrusterL", "ThrusterR") else 0.34
        bm_add_torus(bm_gl, rad, 0.038, maj_segs=20, min_segs=8, center=(tb.x, tb.y + 0.07, tb.z), rot=(math.pi * 0.5, 0, 0))
    create_mesh_from_bmesh("GoliathTeamGlow", bm_gl, mat_glow, parent=root)

    for k, pos in asset["anchors"].items():
        make_empty(k, gltf_to_blender(pos), parent=root)

    export_baked_glb("vehicle_goliath", raw_tris)


# =============================================================================
# HERO BASE PROP INGEST BUILDERS
# =============================================================================

def ingest_inventory_terminal(asset):
    """STRICT 2-MESH CONTRACT (world.ts:2648-2705): TerminalChassis + TerminalStatusGlowMesh ONLY."""
    reset_scene()
    chassis, _mat, raw_tris = import_and_normalize_meshy(asset, "HeroProp_Terminal")
    chassis.name = "TerminalChassis"
    chassis.data.name = "TerminalChassis"
    root = make_empty("InventoryTerminalRoot", (0, 0, 0))
    chassis.parent = root

    mat_glow = make_pbr_material(
        "TerminalStatusGlow",
        base_color=(0.16, 0.96, 0.64, 1.0),
        metallic=0.0,
        roughness=0.18,
        emission=(0.16, 0.96, 0.64),
        emission_strength=3.2,
    )

    # Single merged TerminalStatusGlowMesh (pad perimeter ring + holo screen + arch status bars)
    bm_g = bmesh.new()
    # Standing deck octagonal perimeter light ring sitting cleanly at Y = 0.255m
    bm_add_torus(bm_g, 1.56, 0.036, maj_segs=8, min_segs=8, center=(0.0, -0.05, 0.265), rot=(0, 0, math.pi / 8.0))
    # Holographic loadout console display floating cleanly in front of back bay (Blender +Y = glTF -Z)
    bm_add_box(bm_g, (1.42, 0.04, 0.88), (0.0, 1.24, 2.08), bevel=0.01)
    # Overhead gantry canopy status light bar
    bm_add_box(bm_g, (1.96, 0.16, 0.10), (0.0, 0.18, 3.62), bevel=0.012)
    # Twin inner arch pillar status beacon strips
    for s in (-1, 1):
        bm_add_box(bm_g, (0.09, 0.12, 2.25), (s * 1.48, -0.15, 1.80), bevel=0.012)
    create_mesh_from_bmesh("TerminalStatusGlowMesh", bm_g, mat_glow, parent=root)

    # Verify strict 2-mesh invariant
    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    assert len(mesh_objs) == 2, f"inventory_terminal must have strictly 2 meshes, found {len(mesh_objs)}"
    export_baked_glb("inventory_terminal", raw_tris)


def ingest_base_generator(asset):
    reset_scene()
    chassis, mat_chassis, raw_tris = import_and_normalize_meshy(asset, "HeroProp_Generator")
    chassis.name = "GeneratorChassis"
    chassis.data.name = "GeneratorChassis"
    uv_metal = find_dark_metal_uv_patch(mat_chassis)
    root = make_empty("BaseGeneratorRoot", (0, 0, 0))
    chassis.parent = root

    # 3 spinning tilted magnetic containment gimbal rings (ContainmentRings @ pivot Y = 2.75m)
    # Inner clear bay between central shaft (r<=0.85) and 4 outer buttresses (r>=1.45): rings at r=1.18..1.28 spin 360 cleanly!
    piv_y = 2.75
    bm_rings = bmesh.new()
    ring_specs = [
        (-0.78, 1.22, 0.24, 0.0),
        (0.0, 1.28, -0.20, 0.22),
        (0.78, 1.22, 0.20, -0.20),
    ]
    for dz, rad, rx, ry in ring_specs:
        bm_add_torus(bm_rings, rad, 0.082, maj_segs=20, min_segs=6, center=(0, 0, dz), rot=(rx, ry, 0))
        for k in range(4):
            ang = k * math.pi * 0.5
            p = Euler((rx, ry, 0), "XYZ").to_matrix() @ Vector((math.cos(ang) * rad, math.sin(ang) * rad, 0))
            bm_add_box(bm_rings, (0.20, 0.22, 0.22), (p.x, p.y, dz + p.z), rot=(rx, ry, ang), bevel=0.0)
    create_mesh_from_bmesh("ContainmentRings", bm_rings, mat_chassis, loc=(0, 0, piv_y), parent=root, uv_box=uv_metal)

    # Prominent glowing plasma core sleeve + 4 open-bay vertical plasma field emitters (GeneratorCoreGlow)
    mat_core = make_pbr_material(
        "GeneratorCoreGlow",
        base_color=(0.20, 0.94, 1.0, 1.0),
        metallic=0.0,
        roughness=0.14,
        emission=(0.20, 0.94, 1.0),
        emission_strength=3.8,
    )
    bm_core = bmesh.new()
    # Glowing plasma column wrapping cleanly outside the thin dark central core shaft (r=0.92)
    bm_add_cyl(bm_core, 0.90, 0.90, 2.85, segs=18, center=(0, 0, piv_y))
    # Bright horizontal containment core plasma rings
    for dz in (-1.05, 0.0, 1.05):
        bm_add_torus(bm_core, 0.95, 0.075, maj_segs=18, min_segs=6, center=(0, 0, piv_y + dz))
    # 4 vertical plasma emitter conduits aligned with the 4 open cardinal bay windows
    for k in range(4):
        ang = k * math.pi * 0.5
        bm_add_box(bm_core, (0.14, 0.14, 2.65), (math.cos(ang) * 1.18, math.sin(ang) * 1.18, piv_y), rot=(0, 0, ang), bevel=0.0)
    create_mesh_from_bmesh("GeneratorCore", bm_core, mat_core, parent=root)

    export_baked_glb("base_generator", raw_tris)


def ingest_base_turret(asset):
    """
    CRITICAL SPLIT-PEDESTAL CONTRACT (world.ts:2108-2220):
      Scene Root direct children:
        1. TurretPedestal (THREE.Mesh, NO children, Y=0.00..1.05) -> merged statically outdoors, stripped indoors!
        2. TurretYaw (Empty @ Y=1.05) -> contains TurretHead (Meshy), TurretBarrel, TurretTeamPlates (TeamArmor), SensorGlow (TurretSensorGlow)
    """
    reset_scene()
    head, mat_turret, raw_tris = import_and_normalize_meshy(asset, "HeroProp_Turret")
    uv_metal = find_dark_metal_uv_patch(mat_turret)
    yaw_y = float(asset.get("yawPivotY", 1.05))

    # Shift Meshy turret head vertices into TurretYaw local coordinates (pivot at (0,0,yaw_y))
    head.name = "TurretHead"
    head.data.name = "TurretHead"
    for v in head.data.vertices:
        v.co.z -= yaw_y
    head.data.update()

    # 1. Direct scene-root ground pedestal mesh (Y = 0.00..1.05, zero children!)
    bm_ped = bmesh.new()
    bm_add_cyl(bm_ped, 1.48, 1.32, 0.34, segs=8, center=(0, 0, 0.17), bevel=0.025)
    bm_add_cyl(bm_ped, 1.14, 1.06, 0.32, segs=12, center=(0, 0, 0.50), bevel=0.02)
    bm_add_cyl(bm_ped, 0.90, 0.84, 0.34, segs=16, center=(0, 0, 0.83), bevel=0.018)
    # Rotating race bearing ring at Y = 0.98..1.05 (clean 1 cm vertical gap below TurretHead bottom at 1.06)
    bm_add_cyl(bm_ped, 0.78, 0.78, 0.08, segs=20, center=(0, 0, 1.01), bevel=0.01)
    for k in range(4):
        ang = k * math.pi * 0.5 + math.pi * 0.25
        ca, sa = math.cos(ang), math.sin(ang)
        bm_add_box(bm_ped, (0.42, 0.62, 0.44), (ca * 1.22, sa * 1.22, 0.24), rot=(0, 0, ang), bevel=0.025)
        bm_add_cyl(bm_ped, 0.08, 0.08, 0.46, segs=8, center=(ca * 1.38, sa * 1.38, 0.25), bevel=0.01)
    create_mesh_from_bmesh("TurretPedestal", bm_ped, mat_turret, loc=(0, 0, 0), parent=None, uv_box=uv_metal)

    # 2. Direct scene-root TurretYaw rotating pivot at (0, 0, yaw_y)
    yaw_root = make_empty("TurretYaw", (0.0, 0.0, yaw_y), parent=None)
    head.parent = yaw_root
    head.location = (0, 0, 0)

    # Machined cannon mantlet barrel node (world.ts:2144 & 2472 attaches rocket/plasma/blaster/mortar barrels here!)
    # Local Y = +0.24 so world Y = 1.05 + 0.24 = 1.29m matching world.ts:2219 indoor ceiling clearance!
    barrel_local = asset.get("barrelLocal", [0.0, 0.24, -0.78])
    bm_bar = bmesh.new()
    bm_add_cyl(bm_bar, 0.22, 0.18, 0.48, segs=16, center=(0, 0.18, 0), rot=(math.pi * 0.5, 0, 0), bevel=0.014)
    bm_add_box(bm_bar, (0.44, 0.28, 0.26), (0, -0.05, 0), bevel=0.02)
    create_mesh_from_bmesh("TurretBarrel", bm_bar, mat_turret, loc=gltf_to_blender(barrel_local), parent=yaw_root, uv_box=uv_metal)

    # Crisp beveled TeamArmor upper shoulder plates seated cleanly above side vents (zero jagged vent crossing)
    mat_ta = make_pbr_material("TeamArmor", base_color=(0.82, 0.84, 0.88, 1.0), metallic=0.52, roughness=0.38)
    bm_ta = bmesh.new()
    for s in (-1, 1):
        grid = []
        for iz in range(4):
            lz = 0.64 + (0.90 - 0.64) * iz / 3
            row = []
            for iy in range(6):
                ly = -0.58 + (0.34 - (-0.58)) * iy / 5
                row.append((Vector((s * 2.5, ly, lz)), Vector((-s, 0.0, 0.0))))
            grid.append(row)
        add_conformal_shell_to_bm(bm_ta, head, grid, offset_m=0.018, tuck_m=0.05, min_normal_dot=0.45)
    create_mesh_from_bmesh("TurretTeamPlates", bm_ta, mat_ta, loc=(0, 0, 0), parent=yaw_root)

    # Glowing electro-optical lenses seated cleanly inside the recessed upper visor bay (local Z = 0.72..0.84)
    mat_glow = make_pbr_material(
        "TurretSensorGlow",
        base_color=(1.0, 0.36, 0.18, 1.0),
        metallic=0.0,
        roughness=0.14,
        emission=(1.0, 0.36, 0.18),
        emission_strength=3.6,
    )
    bm_sg = bmesh.new()
    # Dual glowing targeting optic lenses + center laser rangefinder tucked neatly inside recessed visor bay
    bm_add_cyl(bm_sg, 0.068, 0.068, 0.06, segs=16, center=(-0.105, 0.79, 0.785), rot=(math.pi * 0.5, 0, 0), bevel=0.008)
    bm_add_cyl(bm_sg, 0.055, 0.055, 0.06, segs=16, center=( 0.055, 0.79, 0.785), rot=(math.pi * 0.5, 0, 0), bevel=0.008)
    bm_add_box(bm_sg, (0.09, 0.05, 0.045), (0.175, 0.78, 0.785), bevel=0.006)
    create_mesh_from_bmesh("SensorGlow", bm_sg, mat_glow, loc=(0, 0, 0), parent=yaw_root)

    export_baked_glb("base_turret", raw_tris)


def ingest_repair_pad(asset):
    reset_scene()
    chassis, _mat, raw_tris = import_and_normalize_meshy(asset, "HeroProp_RepairPad")
    chassis.name = "RepairPadArchitecture"
    chassis.data.name = "RepairPadArchitecture"
    root = make_empty("RepairPadRoot", (0, 0, 0))
    chassis.parent = root

    mat_em = make_pbr_material(
        "RepairEmerald",
        base_color=(0.14, 0.96, 0.58, 1.0),
        metallic=0.0,
        roughness=0.18,
        emission=(0.14, 0.96, 0.58),
        emission_strength=3.4,
    )

    # EmitterRing pivot at glTF (0, 0.44, 0) -> Blender (0, 0, 0.44)
    emitter_ring = make_empty("EmitterRing", (0.0, 0.0, 0.44), parent=root)
    bm_er = bmesh.new()
    for k in range(8):
        ang = k * (math.tau / 8.0)
        bm_add_box(bm_er, (0.18, 0.95, 0.055), (math.cos(ang) * 1.72, math.sin(ang) * 1.72, 0.0), rot=(0, 0, ang), bevel=0.01)
    create_mesh_from_bmesh("RepairEmitterRing", bm_er, mat_em, parent=emitter_ring)

    # Recessed concentric emerald deck rings + 4 nanite emitter heads measured from pylon peaks
    bm_gl = bmesh.new()
    bm_add_torus(bm_gl, 1.24, 0.052, maj_segs=28, min_segs=8, center=(0, 0, 0.415))
    bm_add_torus(bm_gl, 2.38, 0.048, maj_segs=32, min_segs=8, center=(0, 0, 0.415))

    # Auto-measure all 4 corner pylon top tips so emerald emitter lenses seat right underneath them!
    verts = [v.co for v in chassis.data.vertices]
    max_z = max(v.z for v in verts)
    top_pts = [v for v in verts if v.z > max_z - 0.35]
    for qx in (-1, 1):
        for qy in (-1, 1):
            qp = [v for v in top_pts if v.x * qx > 0.2 and v.y * qy > 0.2]
            if qp:
                cx = sum(v.x for v in qp) / len(qp)
                cy = sum(v.y for v in qp) / len(qp)
                cz = min(v.z for v in qp) + 0.02
                # Inward slightly toward pad center
                d = Vector((-cx, -cy, 0)).normalized()
                bm_add_cyl(bm_gl, 0.22, 0.16, 0.18, segs=12, center=(cx + d.x * 0.16, cy + d.y * 0.16, cz - 0.08), bevel=0.02)
    create_mesh_from_bmesh("RepairPadGlow", bm_gl, mat_em, parent=root)

    export_baked_glb("repair_pad", raw_tris)


def ingest_flag_pole(asset):
    reset_scene()
    chassis, _mat, raw_tris = import_and_normalize_meshy(asset, "HeroProp_FlagPole")
    chassis.name = "FlagPoleMast"
    chassis.data.name = "FlagPoleMast"
    root = make_empty("FlagPoleRoot", (0, 0, 0))
    chassis.parent = root

    # Verify upper shaft clearance for dynamic cloth banner (world.ts:2717 @ Y=3.52m +/- 0.625m)
    upper_r = max((math.hypot(v.co.x, v.co.y) for v in chassis.data.vertices if v.co.z > 1.2), default=0.0)
    if upper_r > 0.14:
        # Gently tighten upper mast radial thickness to <= 0.11m while keeping base plinth untouched
        scale_r = 0.11 / upper_r
        for v in chassis.data.vertices:
            if v.co.z > 1.1:
                t = min(1.0, (v.co.z - 1.1) / 0.35)
                f = 1.0 + (scale_r - 1.0) * t
                v.co.x *= f
                v.co.y *= f
        chassis.data.update()

    # TeamAccent finial spearhead (Y = 4.44..4.68) + base plinth team collar
    mat_acc = make_pbr_material("TeamAccent", base_color=(0.86, 0.88, 0.92, 1.0), metallic=0.55, roughness=0.32)
    bm_fin = bmesh.new()
    bm_add_cyl(bm_fin, 0.11, 0.014, 0.30, segs=8, center=(0, 0, 4.53), bevel=0.008)
    bm_add_cyl(bm_fin, 0.22, 0.20, 0.075, segs=8, center=(0, 0, 0.56), bevel=0.01)
    create_mesh_from_bmesh("FlagPoleFinial", bm_fin, mat_acc, parent=root)

    # TeamBeacon glowing rings (base collar + top beacon ring cleanly above banner top 4.145m)
    mat_tb = make_pbr_material(
        "TeamBeacon",
        base_color=(0.95, 0.34, 0.38, 1.0),
        metallic=0.0,
        roughness=0.18,
        emission=(0.95, 0.34, 0.38),
        emission_strength=3.2,
    )
    bm_gl = bmesh.new()
    bm_add_torus(bm_gl, 0.30, 0.032, maj_segs=20, min_segs=8, center=(0, 0, 0.28))
    bm_add_cyl(bm_gl, 0.092, 0.092, 0.09, segs=12, center=(0, 0, 4.32), bevel=0.008)
    create_mesh_from_bmesh("FlagPoleGlow", bm_gl, mat_tb, parent=root)

    export_baked_glb("flag_pole", raw_tris)


INGEST_DISPATCH = {
    "vehicle_shrike": ingest_vehicle_shrike,
    "vehicle_valkyrie": ingest_vehicle_valkyrie,
    "vehicle_goliath": ingest_vehicle_goliath,
    "inventory_terminal": ingest_inventory_terminal,
    "base_generator": ingest_base_generator,
    "base_turret": ingest_base_turret,
    "repair_pad": ingest_repair_pad,
    "flag_pole": ingest_flag_pole,
}


# =============================================================================
# CYCLES METAL STUDIO VERIFICATION SHEETS
# =============================================================================

def setup_studio_env(scene, target=(0, 0, 0), radius=4.0):
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.055, 0.068, 0.092, 1.0)
    bg.inputs["Strength"].default_value = 0.95
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Matte dark studio cyclorama floor
    bpy.ops.mesh.primitive_plane_add(size=radius * 12.0, location=(target[0], target[1], -0.002))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    fmat = make_pbr_material("StudioFloorMat", base_color=(0.08, 0.095, 0.12, 1.0), metallic=0.1, roughness=0.72)
    floor.data.materials.append(fmat)

    def add_area(name, offset, energy, size, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy * (radius * radius * 0.22)
        ld.size = size * radius * 0.55
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = Vector(target) + Vector(offset) * radius
        lo.rotation_euler = (Vector(target) - lo.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    add_area("Key", (2.2, 2.0, 2.4), 260.0, 1.6, (1.0, 0.96, 0.92))
    add_area("Fill", (-2.4, 1.4, 1.4), 120.0, 2.4, (0.76, 0.88, 1.0))
    add_area("Rim", (-0.8, -2.5, 2.0), 190.0, 1.4, (0.64, 0.88, 1.0))
    return floor


def apply_team_tint_for_render(team):
    pal = TEAM_COLORS[team]
    for mat in bpy.data.materials:
        n = mat.name.lower()
        if not mat.use_nodes or not mat.node_tree:
            continue
        bsdf = next((nd for nd in mat.node_tree.nodes if nd.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        if "armorfaction" in n:
            bsdf.inputs["Base Color"].default_value = pal["faction"]
            bsdf.inputs["Metallic"].default_value = 0.55
            bsdf.inputs["Roughness"].default_value = 0.34
        elif "teamarmor" in n:
            bsdf.inputs["Base Color"].default_value = pal["armor"]
            bsdf.inputs["Metallic"].default_value = 0.52
            bsdf.inputs["Roughness"].default_value = 0.36
        elif "teamaccent" in n:
            bsdf.inputs["Base Color"].default_value = pal["accent"]
        elif "teamglow" in n or "teambeacon" in n:
            bsdf.inputs["Base Color"].default_value = (*pal["glow"], 1.0)
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (*pal["glow"], 1.0)
                bsdf.inputs["Emission Strength"].default_value = 3.2
        elif "vehiclecanopy" in n:
            bsdf.inputs["Base Color"].default_value = (0.04, 0.14, 0.24, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.05
            bsdf.inputs["Metallic"].default_value = 0.38
            if "Alpha" in bsdf.inputs:
                bsdf.inputs["Alpha"].default_value = 0.82


def add_forward_arrow(nose_y_blender, floor_z, length=1.35):
    """Cyan arrow pointing strictly along Blender +Y (= glTF -Z forward)."""
    bm = bmesh.new()
    bm_add_cyl(bm, 0.065, 0.065, length, segs=12, center=(0, nose_y_blender + length * 0.5 + 0.25, floor_z + 0.12), rot=(math.pi * 0.5, 0, 0))
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=14,
        radius1=0.22,
        radius2=0.0,
        depth=0.45,
        matrix=Matrix.Translation((0, nose_y_blender + length + 0.45, floor_z + 0.12)) @ Matrix.Rotation(-math.pi * 0.5, 4, "X"),
    )
    mat = make_pbr_material("CyanForwardArrow", base_color=(0.05, 0.95, 1.0, 1.0), metallic=0.0, roughness=0.2, emission=(0.05, 0.92, 1.0), emission_strength=3.4)
    return create_mesh_from_bmesh("StudioForwardArrow", bm, mat)


def add_thruster_plume_markers(team):
    """Attach visible glowing thruster cones on every Thruster* empty pointing along glTF +Z (Blender -Y)."""
    col = (1.0, 0.44, 0.22) if team == "crimson_talon" else (0.28, 0.90, 1.0)
    mat = make_pbr_material("StudioPlumeMat", base_color=(*col, 1.0), metallic=0.0, roughness=0.2, emission=col, emission_strength=3.5, alpha=0.85)
    bpy.context.view_layer.update()
    for obj in list(bpy.context.scene.objects):
        if obj.name.startswith("Thruster"):
            bm = bmesh.new()
            # Cone extending backward along local -Y (= glTF +Z)
            bmesh.ops.create_cone(
                bm,
                cap_ends=True,
                cap_tris=False,
                segments=14,
                radius1=0.24,
                radius2=0.04,
                depth=1.15,
                matrix=Matrix.Translation((0, -0.58, 0)) @ Matrix.Rotation(math.pi * 0.5, 4, "X"),
            )
            create_mesh_from_bmesh(f"Plume_{obj.name}", bm, mat, loc=(0, 0, 0), parent=obj)


def add_scale_bar_1p8m(loc_xy):
    """Bright gold/amber 1.8m trooper scale reference column."""
    bm = bmesh.new()
    bm_add_cyl(bm, 0.055, 0.055, 1.80, segs=12, center=(loc_xy[0], loc_xy[1], 0.90))
    bm_add_box(bm, (0.36, 0.08, 0.05), (loc_xy[0], loc_xy[1], 1.80))
    bm_add_box(bm, (0.36, 0.08, 0.05), (loc_xy[0], loc_xy[1], 0.025))
    mat = make_pbr_material("ScaleBar18m", base_color=(1.0, 0.80, 0.16, 1.0), metallic=0.0, roughness=0.25, emission=(1.0, 0.76, 0.12), emission_strength=2.2)
    return create_mesh_from_bmesh("ScaleBar_1_8m", bm, mat)


def compose_sheet(tiles, cols, rows, tile_w, tile_h, out_jpg, title):
    js = f"""
    import sharp from 'sharp';
    const tiles = {json.dumps(tiles)};
    const cols = {cols}, rows = {rows}, w = {tile_w}, h = {tile_h}, hdr = 44;
    const title = {json.dumps(title)};
    const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const comps = [];
    const titleSvg = Buffer.from(`<svg width="${{cols*w}}" height="${{hdr}}"><rect width="${{cols*w}}" height="${{hdr}}" fill="#0d121a"/><text x="18" y="30" font-family="Helvetica,Arial,sans-serif" font-size="22" font-weight="bold" fill="#e6f1ff">${{esc(title)}}</text></svg>`);
    comps.push({{ input: titleSvg, left: 0, top: 0 }});
    for (let i = 0; i < tiles.length; i++) {{
      const t = tiles[i];
      const col = i % cols, row = Math.floor(i / cols);
      const bar = Buffer.from(`<svg width="${{w}}" height="34"><rect width="${{w}}" height="34" fill="rgba(8,12,18,0.78)"/><text x="12" y="23" font-family="Helvetica,Arial,sans-serif" font-size="16" font-weight="bold" fill="#f0f6ff">${{esc(t.label)}}</text></svg>`);
      const buf = await sharp(t.path).resize(w, h).composite([{{ input: bar, left: 0, top: h - 34 }}]).toBuffer();
      comps.push({{ input: buf, left: col * w, top: hdr + row * h }});
    }}
    await sharp({{ create: {{ width: cols * w, height: hdr + rows * h, channels: 3, background: {{ r: 13, g: 18, b: 26 }} }} }})
      .composite(comps)
      .jpeg({{ quality: 90 }})
      .toFile({json.dumps(out_jpg)});
    console.log("WROTE " + {json.dumps(out_jpg)});
    """
    subprocess.run(["node", "--input-type=module", "-e", js], cwd=PROJECT_ROOT, check=True)


def render_vehicles_studio_sheet(out_jpg, samples=20):
    w, h = 880, 520
    specs = [
        ("vehicle_shrike", "crimson_talon", "front", "Shrike Interceptor | Crimson Talon — Front 3/4 (-Z Cyan Arrow)"),
        ("vehicle_shrike", "azure_spire", "rear", "Shrike Interceptor | Azure Spire — Rear 3/4 (Twin Nozzles)"),
        ("vehicle_valkyrie", "crimson_talon", "front", "Valkyrie VTOL LPC | Crimson Talon — Front 3/4 (Nacelles +20 deg Tilt)"),
        ("vehicle_valkyrie", "azure_spire", "rear", "Valkyrie VTOL LPC | Azure Spire — Rear 3/4 (Tilted ThrusterL/R + C)"),
        ("vehicle_goliath", "crimson_talon", "front", "Goliath Heavy HPC | Crimson Talon — Front 3/4 (ChinTurret + Canopy)"),
        ("vehicle_goliath", "azure_spire", "rear", "Goliath Heavy HPC | Azure Spire — Rear 3/4 (4x Thrusters)"),
    ]
    tiles = []
    for idx, (asset_key, team, angle, label) in enumerate(specs):
        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=w, height=h)
        glb = os.path.join(BAKED_DIR, f"{asset_key}.glb")
        bpy.ops.import_scene.gltf(filepath=glb)
        apply_team_tint_for_render(team)

        # Tilt Valkyrie nacelles +20 deg to visually prove clean mechanical pivot & plume alignment!
        if asset_key == "vehicle_valkyrie":
            for nname in ("NacelleL", "NacelleR"):
                nobj = bpy.data.objects.get(nname)
                if nobj:
                    nobj.rotation_euler.x = math.radians(20.0)

        add_thruster_plume_markers(team)
        bpy.context.view_layer.update()

        meshes = [o for o in scene.objects if o.type == "MESH"]
        pts = [o.matrix_world @ Vector(v) for o in meshes for v in o.bound_box]
        mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
        mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
        ctr = (mn + mx) * 0.5
        rad = max(mx.x - mn.x, mx.y - mn.y, mx.z - mn.z) * 0.54

        floor = setup_studio_env(scene, target=ctr, radius=rad)
        floor.location.z = mn.z - 0.35
        add_forward_arrow(mx.y - 0.2, mn.z - 0.25, length=max(1.1, rad * 0.35))

        cam_d = bpy.data.cameras.new("Cam")
        cam_d.lens = 42.0
        cam = bpy.data.objects.new("Cam", cam_d)
        scene.collection.objects.link(cam)
        scene.camera = cam

        if angle == "front":
            cam.location = ctr + Vector((rad * 1.92, rad * 2.15, rad * 0.96))
        else:
            cam.location = ctr + Vector((-rad * 1.85, -rad * 2.00, rad * 0.88))
        cam.rotation_euler = (ctr - cam.location).to_track_quat("-Z", "Y").to_euler()

        tile_path = os.path.join(TILE_DIR, f"veh_{idx}_{asset_key}_{team}_{angle}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": label})

    compose_sheet(tiles, 2, 3, w, h, out_jpg, "Starcrest v19.1 (STARCREST-152) — Meshy AI Vehicles Studio Visual Gate")


def render_props_studio_sheet(out_jpg, samples=20):
    w, h = 760, 560
    panels = [
        ("inventory_terminal", "crimson_talon", "normal", "inventory_terminal | Open Walk-In Bay + 1.8m Bar"),
        ("base_generator", "crimson_talon", "normal", "base_generator | Hollow Core + ContainmentRings + 1.8m Bar"),
        ("base_turret", "crimson_talon", "yaw35", "base_turret | Crimson Talon — TurretYaw +35 deg Clearance"),
        ("base_turret", "azure_spire", "ceiling", "base_turret | Azure Spire — Ceiling Mount (Pedestal Stripped)"),
        ("repair_pad", "azure_spire", "normal", "repair_pad | 4 Pylons + Emerald EmitterRing + 1.8m Bar"),
        ("flag_pole", "dual", "flag", "flag_pole | Crimson & Azure + Waving Cloth Banner Check"),
    ]
    tiles = []
    for idx, (asset_key, team, mode, label) in enumerate(panels):
        scene = reset_scene()
        configure_cycles(scene, samples=samples, width=w, height=h)
        glb = os.path.join(BAKED_DIR, f"{asset_key}.glb")

        if mode == "flag":
            # Side-by-side Crimson & Azure flag poles with simulated 2.2x1.25m cloth banner @ Y=3.52m
            for s_idx, (tname, xoff) in enumerate((("crimson_talon", -1.45), ("azure_spire", 1.15))):
                before = set(scene.objects)
                bpy.ops.import_scene.gltf(filepath=glb)
                added = [o for o in scene.objects if o not in before]
                for o in added:
                    if o.parent is None:
                        o.location.x += xoff
                # Tint only newly imported materials
                pal = TEAM_COLORS[tname]
                for o in added:
                    if o.type != "MESH":
                        continue
                    for slot in o.material_slots:
                        if not slot.material:
                            continue
                        slot.material = slot.material.copy()
                        nm = slot.material.name.lower()
                        bsdf = next((nd for nd in slot.material.node_tree.nodes if nd.type == "BSDF_PRINCIPLED"), None)
                        if not bsdf:
                            continue
                        if "teamaccent" in nm:
                            bsdf.inputs["Base Color"].default_value = pal["accent"]
                        elif "teambeacon" in nm:
                            bsdf.inputs["Base Color"].default_value = (*pal["glow"], 1.0)
                            bsdf.inputs["Emission Color"].default_value = (*pal["glow"], 1.0)
                            bsdf.inputs["Emission Strength"].default_value = 3.2
                # Add simulated waving cloth banner matching world.ts:2717 (2.2 x 1.25m centered at x+1.12, z=3.52)
                bm_cl = bmesh.new()
                nx, nz = 12, 6
                grid = []
                for iz in range(nz):
                    z = 3.52 - 0.625 + 1.25 * iz / (nz - 1)
                    row = []
                    for ix in range(nx):
                        u = ix / (nx - 1)
                        x = xoff + 0.04 + 2.18 * u
                        y = math.sin(u * 4.5 + s_idx) * 0.14 * u
                        row.append(bm_cl.verts.new((x, y, z)))
                    grid.append(row)
                for iz in range(nz - 1):
                    for ix in range(nx - 1):
                        bm_cl.faces.new((grid[iz][ix], grid[iz][ix + 1], grid[iz + 1][ix + 1], grid[iz + 1][ix]))
                cmat = make_pbr_material(f"Cloth_{tname}", base_color=pal["cloth"], metallic=0.08, roughness=0.55, emission=pal["cloth"][:3], emission_strength=0.45)
                create_mesh_from_bmesh(f"Banner_{tname}", bm_cl, cmat)
            add_scale_bar_1p8m((-2.45, 0.0))
        else:
            bpy.ops.import_scene.gltf(filepath=glb)
            apply_team_tint_for_render(team)
            if mode == "yaw35":
                yobj = bpy.data.objects.get("TurretYaw")
                if yobj:
                    yobj.rotation_euler.z = math.radians(35.0)
                add_scale_bar_1p8m((-1.95, 0.0))
            elif mode == "ceiling":
                # Simulate world.ts:2214 indoor ceiling strip: remove direct root Mesh != TurretYaw!
                yobj = bpy.data.objects.get("TurretYaw")
                for o in list(scene.objects):
                    if o.type == "MESH" and o.parent is None and o != yobj:
                        bpy.data.objects.remove(o, do_unlink=True)
                # Add simulated bunker ceiling stanchion overhead to show crisp ceiling mount
                bm_ceil = bmesh.new()
                bm_add_box(bm_ceil, (3.2, 3.2, 0.25), (0, 0, 2.52))
                bm_add_cyl(bm_ceil, 0.55, 0.45, 0.36, segs=12, center=(0, 0, 2.26))
                cmat = make_pbr_material("CeilingSlab", base_color=(0.18, 0.20, 0.24, 1.0), metallic=0.4, roughness=0.6)
                create_mesh_from_bmesh("BunkerCeilingStanchion", bm_ceil, cmat)
                if yobj:
                    yobj.rotation_euler.z = math.radians(-25.0)
            else:
                # Add 1.8m scale bar beside prop
                bx = -2.85 if asset_key == "inventory_terminal" else (-3.35 if asset_key == "base_generator" else -4.65)
                add_scale_bar_1p8m((bx, -0.5))

        bpy.context.view_layer.update()
        meshes = [o for o in scene.objects if o.type == "MESH"]
        pts = [o.matrix_world @ Vector(v) for o in meshes for v in o.bound_box]
        mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
        mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
        ctr = (mn + mx) * 0.5
        rad = max(mx.x - mn.x, mx.y - mn.y, mx.z - mn.z) * 0.56

        floor = setup_studio_env(scene, target=ctr, radius=rad)
        floor.location.z = 0.0 if mode != "ceiling" else -0.5

        cam_d = bpy.data.cameras.new("Cam")
        cam_d.lens = 40.0
        cam = bpy.data.objects.new("Cam", cam_d)
        scene.collection.objects.link(cam)
        scene.camera = cam

        if asset_key == "inventory_terminal":
            # Look directly into the open front walk-in bay (-Y Blender = glTF +Z)
            cam.location = ctr + Vector((rad * 1.15, -rad * 2.05, rad * 0.62))
        elif mode == "flag":
            cam.location = ctr + Vector((0.35, -rad * 2.45, rad * 0.32))
        elif mode == "ceiling":
            cam.location = ctr + Vector((rad * 1.45, rad * 1.75, -rad * 0.25))
        elif asset_key == "base_turret":
            # Front 3/4 view toward +Y (glTF -Z)
            cam.location = ctr + Vector((rad * 1.55, rad * 1.75, rad * 0.68))
        elif asset_key == "repair_pad":
            cam.location = ctr + Vector((rad * 1.60, -rad * 1.88, rad * 1.25))
        else:
            cam.location = ctr + Vector((rad * 1.90, -rad * 2.05, rad * 0.78))
        cam.rotation_euler = (ctr - cam.location).to_track_quat("-Z", "Y").to_euler()

        tile_path = os.path.join(TILE_DIR, f"prop_{idx}_{asset_key}_{mode}.png")
        scene.render.filepath = tile_path
        bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": label})

    compose_sheet(tiles, 3, 2, w, h, out_jpg, "Starcrest v19.1 (STARCREST-152) — Meshy AI Hero Base Props Studio Visual Gate")


def main():
    args = parse_args()
    t0 = time.time()
    manifest_path = os.path.join(PROJECT_ROOT, args.manifest)
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    only_set = {x.strip() for x in args.only.split(",") if x.strip()} if args.only else None
    assets = manifest["assets"]
    if only_set:
        assets = [a for a in assets if a["key"] in only_set or a["assetKey"] in only_set]

    if not args.renders_only:
        for asset in assets:
            fn = INGEST_DISPATCH[asset["assetKey"]]
            fn(asset)

    if not args.skip_renders:
        if args.vehicles_sheet:
            render_vehicles_studio_sheet(args.vehicles_sheet, samples=args.samples)
        if args.props_sheet:
            render_props_studio_sheet(args.props_sheet, samples=args.samples)

    print(f"[ingest_meshy_vehicles_props] DONE in {time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
