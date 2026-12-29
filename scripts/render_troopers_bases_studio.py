"""
Starcrest v16 (STARCREST-105) — Studio Contact Sheet Renderer for Troopers, Upgraded Base Architecture & Stratified Rocks
Outputs: /tmp/starcrest-v16-troopers-bases-studio.jpg (4x3 = 12 high-res Cycles Metal panels)
"""
import json
import os
import subprocess
import time
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
TRIM_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "trim")
ROCK_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "rock")
TROOPER_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes", "v16_trooper_panels")
TILE_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "base_studio_tiles")
os.makedirs(TILE_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"


def configure_cycles(scene, samples=28):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    if hasattr(scene.cycles, "denoiser"):
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 3
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.refresh_devices()
        has_gpu = any((setattr(d, "use", d.type == "METAL") or d.type == "METAL") for d in prefs.devices)
        scene.cycles.device = "GPU" if has_gpu else "CPU"
    except Exception:
        scene.cycles.device = "CPU"


def bind_pbr(mat, alb_p, nrm_p, orm_p, tint=None):
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if os.path.exists(alb_p):
        t_alb = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(alb_p, check_existing=True)
        img.colorspace_settings.name = "sRGB"
        t_alb.image = img
        if tint:
            mul = nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            mul.inputs["B"].default_value = (*tint, 1.0)
            links.new(t_alb.outputs["Color"], mul.inputs["A"])
            links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])
    if os.path.exists(orm_p):
        t_orm = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(orm_p, check_existing=True)
        img.colorspace_settings.name = "Non-Color"
        t_orm.image = img
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(t_orm.outputs["Color"], sep.inputs["Color"])
        links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    if os.path.exists(nrm_p):
        t_nrm = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(nrm_p, check_existing=True)
        img.colorspace_settings.name = "Non-Color"
        t_nrm.image = img
        nm = nodes.new("ShaderNodeNormalMap")
        links.new(t_nrm.outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])


def render_model_tile(glb_name, out_png, cam_dir=(1.0, -1.05, 0.58), dist_mult=1.22, rock_tint=None, tile_w=640, tile_h=480):
    reset_scene()
    scene = bpy.context.scene
    configure_cycles(scene, samples=28)
    scene.render.resolution_x = tile_w
    scene.render.resolution_y = tile_h
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Punchy"
    scene.view_settings.exposure = 0.35

    world = bpy.data.worlds.new("Studio")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.04, 0.055, 0.08, 1.0)
    bg.inputs["Strength"].default_value = 0.95

    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT_DIR, glb_name))

    # Bind crisp brutalist trim sheet / rock atlas & faction team accents
    for m in bpy.data.materials:
        ln = m.name.lower()
        if "basetrimsheet" in ln:
            bind_pbr(
                m,
                os.path.join(TRIM_DIR, "trim_albedo.png"),
                os.path.join(TRIM_DIR, "trim_normal.png"),
                os.path.join(TRIM_DIR, "trim_orm.png"),
            )
        elif "alpinerockshared" in ln:
            bind_pbr(
                m,
                os.path.join(ROCK_DIR, "rock_shared_albedo.png"),
                os.path.join(ROCK_DIR, "rock_shared_normal.png"),
                os.path.join(ROCK_DIR, "rock_shared_orm.png"),
                tint=rock_tint,
            )
        elif "teamarmor" in ln or "teamaccent" in ln:
            if m.use_nodes:
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = (0.76, 0.16, 0.18, 1.0)
                    bsdf.inputs["Metallic"].default_value = 0.55
                    bsdf.inputs["Roughness"].default_value = 0.34
        elif "teambeacon" in ln or "teamglow" in ln:
            if m.use_nodes:
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    bsdf.inputs["Emission Color"].default_value = (1.0, 0.34, 0.18, 1.0)
                    bsdf.inputs["Emission Strength"].default_value = 3.2

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            min_v.x = min(min_v.x, w.x); min_v.y = min(min_v.y, w.y); min_v.z = min(min_v.z, w.z)
            max_v.x = max(max_v.x, w.x); max_v.y = max(max_v.y, w.y); max_v.z = max(max_v.z, w.z)
    center = (min_v + max_v) * 0.5
    extent = max((max_v - min_v).length, 2.0)

    bpy.ops.mesh.primitive_plane_add(size=extent * 6.0, location=(center.x, center.y, min_v.z - 0.02))
    fl = bpy.context.active_object
    fm = bpy.data.materials.new("Floor")
    fm.use_nodes = True
    fbsdf = next(n for n in fm.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    fbsdf.inputs["Base Color"].default_value = (0.045, 0.055, 0.072, 1.0)
    fbsdf.inputs["Roughness"].default_value = 0.38
    fl.data.materials.append(fm)

    def add_area(name, loc, target, energy, size, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy; ld.size = size; ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(lo)

    s_e = extent * extent * 45.0
    add_area("Key", center + Vector((1.2, -1.0, 1.4)) * extent, center, s_e * 2.2, extent * 0.8, (1.0, 0.96, 0.90))
    add_area("Rim", center + Vector((-1.3, 1.1, 0.9)) * extent, center, s_e * 1.4, extent * 0.7, (0.48, 0.78, 1.0))
    add_area("Fill", center + Vector((-0.8, -1.2, 0.4)) * extent, center, s_e * 0.65, extent * 0.9, (0.84, 0.90, 1.0))

    cam_d = bpy.data.cameras.new("Cam")
    cam_d.lens = 42.0
    cam_o = bpy.data.objects.new("Cam", cam_d)
    bpy.context.collection.objects.link(cam_o)
    scene.camera = cam_o
    dvec = Vector(cam_dir).normalized()
    cam_pos = center + dvec * (extent * dist_mult)
    cam_o.location = cam_pos
    cam_o.rotation_euler = (center - cam_pos).to_track_quat("-Z", "Y").to_euler()

    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)


t0 = time.time()
specs = [
    ("base_bunker.glb",        "05. BRUTALIST BASE BUNKER",         (1.0, -1.15, 0.56), 1.08, None),
    ("base_platform.glb",      "06. FLAG BASTION PLATFORM",         (1.0, -1.05, 0.62), 1.12, None),
    ("base_tower.glb",         "07. EXOSKELETON WATCHTOWER",        (1.0, -1.05, 0.42), 1.12, None),
    ("base_generator.glb",     "08. PLASMA FUSION GENERATOR",       (1.0, -1.05, 0.48), 1.18, None),
    ("base_turret.glb",        "09. FACETED DEFENSE TURRET",        (0.95, 1.10, 0.48), 1.18, None),
    ("inventory_terminal.glb", "10. ARMORY RESUPPLY TERMINAL",      (0.85, -1.15, 0.46), 1.18, None),
    ("alpine_rock_0.glb",      "11. STRATIFIED BASALT SPIRE",       (1.0, -1.0, 0.45),  1.15, (0.76, 0.80, 0.94)),
    ("alpine_rock_1.glb",      "12. SUNSCORCH SANDSTONE MESA",      (1.0, -1.0, 0.48),  1.12, (1.42, 0.68, 0.36)),
]

tiles = [
    {"path": os.path.join(TROOPER_DIR, "light_crimson.png"),  "label": "01. LIGHT: STRIDER (CRIMSON)"},
    {"path": os.path.join(TROOPER_DIR, "medium_crimson.png"), "label": "02. MEDIUM: VANGUARD (CRIMSON)"},
    {"path": os.path.join(TROOPER_DIR, "heavy_crimson.png"),  "label": "03. HEAVY: JUGGERNAUT (CRIMSON)"},
    {"path": os.path.join(TROOPER_DIR, "heavy_azure.png"),    "label": "04. HEAVY: JUGGERNAUT (AZURE)"},
]

for idx, (glb, label, cdir, dm, rtint) in enumerate(specs):
    out_p = os.path.join(TILE_DIR, f"base_{idx:02d}.png")
    render_model_tile(glb, out_p, cam_dir=cdir, dist_mult=dm, rock_tint=rtint)
    tiles.append({"path": out_p, "label": label})

manifest = os.path.join(TILE_DIR, "troopers_bases_manifest.json")
out_jpg = "/tmp/starcrest-v16-troopers-bases-studio.jpg"
with open(manifest, "w") as f:
    json.dump({
        "title": "STARCREST v16 (STARCREST-102/103/104) — AAA EXO-TROOPERS, BRUTALIST BASES & STRATIFIED MONOLITHS",
        "subtitle": "Faceted Polarized Visors & Quad-Nozzle Heavy | Clean Brutalist Trim Sheet & Hero Base Systems | Stratified Biome Cliff Crags",
        "cols": 4, "rows": 3, "tileW": 640, "tileH": 480,
        "tiles": tiles, "outPath": out_jpg,
    }, f, indent=2)

node_bin = "/Users/warren/.local/bin/node" if os.path.exists("/Users/warren/.local/bin/node") else "node"
subprocess.run([node_bin, os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest], check=True)
print(f"Troopers & Bases studio sheet finished in {time.time() - t0:.1f}s")
