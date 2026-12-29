"""
Starcrest v16.1 (STARCREST-106..109) — High-Res Cycles Metal Studio Contact Sheet Renderer
Generates all 3 mandatory v16.1 studio sheets:
  --sheet bases    -> /tmp/starcrest-v16-1-bases-architecture-studio.jpg (4x3 = 12 panels)
  --sheet vehicles -> /tmp/starcrest-v16-1-vehicles-studio.jpg (3x3 = 9 panels incl. close-ups)
  --sheet troopers -> /tmp/starcrest-v16-1-troopers-weapons-studio.jpg (4x3 = 12 panels)
"""
import json
import math
import os
import subprocess
import sys
import time
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
OUT_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
TRIM_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "trim")
CONC_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "concrete")
SUB_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "hero_bakes", "submesh_pbr")
TILE_DIR = "/tmp/starcrest_v16_1_tiles"
os.makedirs(TILE_DIR, exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"


def configure_cycles(scene, samples=24):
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


def bind_pbr(mat, alb_p, nrm_p, orm_p, tint=None, uv_scale=1.0, normal_str=1.0, rough_override=None, metal_override=None):
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    links.new(coord.outputs["UV"], mapping.inputs["Vector"])

    if alb_p and os.path.exists(alb_p):
        t_alb = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(alb_p, check_existing=True)
        img.colorspace_settings.name = "sRGB"
        t_alb.image = img
        links.new(mapping.outputs["Vector"], t_alb.inputs["Vector"])
        if tint:
            mul = nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            mul.inputs["B"].default_value = (*tint, 1.0)
            links.new(t_alb.outputs["Color"], mul.inputs["A"])
            links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            links.new(t_alb.outputs["Color"], bsdf.inputs["Base Color"])
    elif tint:
        bsdf.inputs["Base Color"].default_value = (*tint, 1.0)

    if orm_p and os.path.exists(orm_p) and (rough_override is None or metal_override is None):
        t_orm = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(orm_p, check_existing=True)
        img.colorspace_settings.name = "Non-Color"
        t_orm.image = img
        links.new(mapping.outputs["Vector"], t_orm.inputs["Vector"])
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(t_orm.outputs["Color"], sep.inputs["Color"])
        if rough_override is None:
            links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        else:
            bsdf.inputs["Roughness"].default_value = rough_override
        if metal_override is None:
            links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        else:
            bsdf.inputs["Metallic"].default_value = metal_override
    else:
        if rough_override is not None:
            bsdf.inputs["Roughness"].default_value = rough_override
        if metal_override is not None:
            bsdf.inputs["Metallic"].default_value = metal_override

    if nrm_p and os.path.exists(nrm_p):
        t_nrm = nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(nrm_p, check_existing=True)
        img.colorspace_settings.name = "Non-Color"
        t_nrm.image = img
        links.new(mapping.outputs["Vector"], t_nrm.inputs["Vector"])
        nm = nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = normal_str
        links.new(t_nrm.outputs["Color"], nm.inputs["Color"])
        links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])


def tint_existing_material(mat, tint_rgb, rough_floor=None, metal_cap=None):
    if not mat.use_nodes:
        return
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return
    base_inp = bsdf.inputs["Base Color"]
    if base_inp.is_linked:
        src_sock = base_inp.links[0].from_socket
        mul = nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        mul.inputs["B"].default_value = (*tint_rgb, 1.0)
        links.new(src_sock, mul.inputs["A"])
        links.new(mul.outputs["Result"], base_inp)
    else:
        base_inp.default_value = (*tint_rgb, 1.0)
    if rough_floor is not None and not bsdf.inputs["Roughness"].is_linked:
        bsdf.inputs["Roughness"].default_value = max(bsdf.inputs["Roughness"].default_value, rough_floor)
    if metal_cap is not None and not bsdf.inputs["Metallic"].is_linked:
        bsdf.inputs["Metallic"].default_value = min(bsdf.inputs["Metallic"].default_value, metal_cap)


def apply_runtime_materials(team="crimson"):
    is_red = (team == "crimson")
    team_armor_rgb = (0.58, 0.12, 0.14) if is_red else (0.11, 0.28, 0.56)
    team_glow_rgb = (1.0, 0.32, 0.14) if is_red else (0.18, 0.72, 1.0)
    trooper_primary = (0.86, 0.88, 0.90) if is_red else (0.76, 0.80, 0.86)
    trooper_faction = (0.72, 0.15, 0.16) if is_red else (0.14, 0.36, 0.72)

    for m in bpy.data.materials:
        ln = m.name.lower()
        if "basetrimsheet" in ln:
            bind_pbr(
                m,
                os.path.join(TRIM_DIR, "trim_albedo.png"),
                os.path.join(TRIM_DIR, "trim_normal.png"),
                os.path.join(TRIM_DIR, "trim_orm.png"),
            )
        elif "baseconcrete" in ln:
            bind_pbr(
                m,
                os.path.join(CONC_DIR, "base_concrete_albedo.png"),
                os.path.join(CONC_DIR, "base_concrete_normal.png"),
                os.path.join(CONC_DIR, "base_concrete_orm.png"),
            )
        elif "darkstructuralsteel" in ln or "armortrim" in ln or "brushedtitanium" in ln:
            bind_pbr(
                m,
                os.path.join(SUB_DIR, "sub_titanium_albedo.png"),
                os.path.join(SUB_DIR, "sub_titanium_normal.png"),
                os.path.join(SUB_DIR, "sub_titanium_orm.png"),
                tint=(0.30, 0.34, 0.40) if "dark" in ln else (0.55, 0.60, 0.66),
                uv_scale=2.0,
                normal_str=0.85,
            )
        elif "carbonundersuit" in ln or "darkundersuit" in ln:
            bind_pbr(
                m,
                os.path.join(SUB_DIR, "sub_carbon_albedo.png"),
                os.path.join(SUB_DIR, "sub_carbon_normal.png"),
                os.path.join(SUB_DIR, "sub_carbon_orm.png"),
                tint=(0.22, 0.25, 0.30),
                uv_scale=4.5,
                normal_str=1.15,
                rough_override=0.76,
                metal_override=0.08,
            )
        elif "teamarmor" in ln or "teamaccent" in ln:
            bind_pbr(
                m,
                os.path.join(SUB_DIR, "sub_titanium_albedo.png"),
                os.path.join(SUB_DIR, "sub_titanium_normal.png"),
                os.path.join(SUB_DIR, "sub_titanium_orm.png"),
                tint=team_armor_rgb,
                uv_scale=2.5,
                normal_str=0.80,
                rough_override=0.52,
                metal_override=0.22,
            )
        elif "armorfaction" in ln:
            tint_existing_material(m, trooper_faction)
        elif "armorprimary" in ln:
            tint_existing_material(m, trooper_primary)
        elif "teambeacon" in ln or "teamglow" in ln or "commsglow" in ln:
            if m.use_nodes:
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = (*team_glow_rgb, 1.0)
                    bsdf.inputs["Emission Color"].default_value = (*team_glow_rgb, 1.0)
                    bsdf.inputs["Emission Strength"].default_value = 3.2
        elif "visorglow" in ln:
            if m.use_nodes:
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    v_col = (1.0, 0.56, 0.14) if is_red else (0.20, 0.78, 1.0)
                    bsdf.inputs["Base Color"].default_value = (0.06, 0.08, 0.11, 1.0)
                    bsdf.inputs["Metallic"].default_value = 0.94
                    bsdf.inputs["Roughness"].default_value = 0.06
                    if "Coat Weight" in bsdf.inputs:
                        bsdf.inputs["Coat Weight"].default_value = 1.0
                    bsdf.inputs["Emission Color"].default_value = (*v_col, 1.0)
                    bsdf.inputs["Emission Strength"].default_value = 0.75
        elif "vehiclecanopy" in ln:
            if m.use_nodes:
                bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = (0.04, 0.07, 0.11, 1.0)
                    bsdf.inputs["Metallic"].default_value = 0.25
                    bsdf.inputs["Roughness"].default_value = 0.05
                    if "Coat Weight" in bsdf.inputs:
                        bsdf.inputs["Coat Weight"].default_value = 1.0


def render_tile(
    glb_files,
    out_png,
    cam_dir=(1.0, -1.1, 0.52),
    dist_mult=1.18,
    focus_offset=(0.0, 0.0, 0.0),
    team="crimson",
    tile_w=640,
    tile_h=480,
    samples=24,
    lens=45.0,
    exposure=0.32,
    extra_transforms=None,
):
    reset_scene()
    scene = bpy.context.scene
    configure_cycles(scene, samples=samples)
    scene.render.resolution_x = tile_w
    scene.render.resolution_y = tile_h
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Punchy"
    scene.view_settings.exposure = exposure

    world = bpy.data.worlds.new("Studio")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.032, 0.044, 0.064, 1.0)
    bg.inputs["Strength"].default_value = 0.85

    if isinstance(glb_files, str):
        glb_files = [glb_files]

    for idx, g in enumerate(glb_files):
        before = set(bpy.context.scene.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(OUT_DIR, g))
        added = [o for o in bpy.context.scene.objects if o not in before]
        if extra_transforms and idx in extra_transforms:
            loc, rot_deg = extra_transforms[idx]
            roots = [o for o in added if o.parent is None]
            for r in roots:
                r.location = Vector(loc)
                r.rotation_euler = tuple(math.radians(a) for a in rot_deg)

    apply_runtime_materials(team=team)

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            continue
        eo = o.evaluated_get(depsgraph)
        me = eo.to_mesh()
        for v in me.vertices:
            w = eo.matrix_world @ v.co
            min_v.x = min(min_v.x, w.x); min_v.y = min(min_v.y, w.y); min_v.z = min(min_v.z, w.z)
            max_v.x = max(max_v.x, w.x); max_v.y = max(max_v.y, w.y); max_v.z = max(max_v.z, w.z)
        eo.to_mesh_clear()
    size = max_v - min_v
    center = (min_v + max_v) * 0.5 + Vector((size.x * focus_offset[0], size.y * focus_offset[1], size.z * focus_offset[2]))
    extent = max(size.length, 0.4)

    # Subtle reflective studio floor
    bpy.ops.mesh.primitive_plane_add(size=extent * 8.0, location=(center.x, center.y, min_v.z - 0.005))
    fl = bpy.context.active_object
    fm = bpy.data.materials.new("StudioFloor")
    fm.use_nodes = True
    fbsdf = next(n for n in fm.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    fbsdf.inputs["Base Color"].default_value = (0.038, 0.048, 0.064, 1.0)
    fbsdf.inputs["Roughness"].default_value = 0.42
    fl.data.materials.append(fm)

    def add_area(name, loc, target, energy, lsize, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy; ld.size = lsize; ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(lo)

    s_e = extent * extent * 42.0
    # Place key light on the same front hemisphere as the camera so front 3/4 views are richly sculpted
    cam_sign_y = 1.0 if cam_dir[1] >= 0 else -1.0
    add_area("Key",  center + Vector((1.15, cam_sign_y * 1.05, 1.25)) * extent, center, s_e * 2.3, extent * 0.75, (1.0, 0.96, 0.90))
    add_area("Rim",  center + Vector((-1.25, -cam_sign_y * 1.15, 0.85)) * extent, center, s_e * 1.6, extent * 0.65, (0.48, 0.78, 1.0))
    add_area("Fill", center + Vector((-0.85, cam_sign_y * 1.10, 0.35)) * extent, center, s_e * 0.75, extent * 0.90, (0.85, 0.91, 1.0))

    cam_d = bpy.data.cameras.new("Cam")
    cam_d.lens = lens
    cam_o = bpy.data.objects.new("Cam", cam_d)
    bpy.context.collection.objects.link(cam_o)
    scene.camera = cam_o
    dvec = Vector(cam_dir).normalized()
    cam_pos = center + dvec * (extent * dist_mult)
    cam_o.location = cam_pos
    cam_o.rotation_euler = (center - cam_pos).to_track_quat("-Z", "Y").to_euler()

    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)


def compose(manifest_path, payload):
    with open(manifest_path, "w") as f:
        json.dump(payload, f, indent=2)
    node_bin = "/Users/warren/.local/bin/node" if os.path.exists("/Users/warren/.local/bin/node") else "node"
    subprocess.run([node_bin, os.path.join(SCRIPT_DIR, "compose_studio_sheet.mjs"), manifest_path], check=True)


def render_bases_sheet():
    specs = [
        ("base_bunker.glb",        "01. COMMAND CITADEL BUNKER (FRONT 3/4)",      (1.05, -1.20, 0.48), 1.16, (0, 0, 0.02), "crimson"),
        ("base_bunker.glb",        "02. CITADEL REAR BRIDGE & COMMS SPIRES",      (-1.05, 1.15, 0.52), 1.12, (0, 0.08, 0.06), "azure"),
        ("base_platform.glb",      "03. TERRACED FLAG BASTION PLATFORM",          (1.00, -1.00, 0.62), 1.12, (0, 0, 0.02), "crimson"),
        ("base_tower.glb",         "04. TAPERED DEFENSE SPIRE WATCHTOWER",        (1.05, -1.00, 0.32), 1.32, (0, 0, 0.02), "azure"),
        ("base_ramp.glb",          "05. CONCRETE & STEEL SKI LAUNCH RAMP",        (1.10, -0.95, 0.48), 1.18, (0, 0, 0),    "crimson"),
        ("midfield_outpost.glb",   "06. FORWARD RELAY MIDFIELD OUTPOST",          (1.00, -1.05, 0.46), 1.14, (0, 0, 0),    "azure"),
        ("base_generator.glb",     "07. TOKAMAK FUSION GENERATOR (CYCLES PBR)",   (0.95, -1.05, 0.38), 1.24, (0, 0, 0.02), "crimson"),
        ("base_turret.glb",        "08. AUTOMATED DEFENSE TURRET (CYCLES PBR)",   (0.95, 1.10, 0.46),  1.14, (0, 0, 0),    "crimson"),
        ("inventory_terminal.glb", "09. EXO-SUIT ARMORY KIOSK (CYCLES PBR)",      (0.82, -1.18, 0.32), 1.24, (0, 0, 0),    "azure"),
        ("repair_pad.glb",         "10. REPAIR EMITTER PAD (CYCLES PBR)",         (0.95, -1.00, 0.66), 1.14, (0, 0, 0),    "azure"),
        ("flag_pole.glb",          "11. HOLO-FLAG SPIRE (CYCLES PBR)",            (0.95, -1.05, 0.25), 1.38, (0, 0, 0),    "crimson"),
        ("base_bunker.glb",        "12. SKYLIGHT CUPOLA & BUTTRESS CLOSE-UP",     (0.80, -0.85, 0.72), 0.56, (0, -0.05, 0.22), "crimson"),
    ]
    tiles = []
    for i, (glb, label, cdir, dm, foff, team) in enumerate(specs):
        p = os.path.join(TILE_DIR, f"v161_base_{i:02d}.png")
        render_tile(glb, p, cam_dir=cdir, dist_mult=dm, focus_offset=foff, team=team, tile_w=640, tile_h=480, samples=22)
        tiles.append({"path": p, "label": label})
    compose(os.path.join(TILE_DIR, "bases_v161.json"), {
        "title": "STARCREST v16.1 (STARCREST-106/107) — AAA BRUTALIST BASE ARCHITECTURE & CYCLES HERO EQUIPMENT",
        "subtitle": "Cast Concrete Plinths & Buttresses | Matte Military Trim Sheet (Zero Chrome Foil) | Dedicated Cycles PBR Generator, Turret & Armory Kiosk",
        "cols": 4, "rows": 3, "tileW": 640, "tileH": 480,
        "tiles": tiles, "outPath": "/tmp/starcrest-v16-1-bases-architecture-studio.jpg",
    })


def render_vehicles_sheet():
    specs = [
        ("vehicle_shrike.glb",   "01. SHRIKE INTERCEPTOR (CRIMSON TALON)",     (0.92, 0.98, 0.42), 0.96, (0, 0, 0),     "crimson", 48.0),
        ("vehicle_valkyrie.glb", "02. VALKYRIE LPC DROPSHIP (CRIMSON TALON)",  (0.92, 0.98, 0.44), 0.98, (0, 0, 0),     "crimson", 48.0),
        ("vehicle_goliath.glb",  "03. GOLIATH HPC GUNSHIP (CRIMSON TALON)",    (0.92, 0.98, 0.44), 0.98, (0, 0, 0),     "crimson", 48.0),
        ("vehicle_shrike.glb",   "04. SHRIKE INTERCEPTOR (AZURE SPIRE)",       (-0.92, 0.98, 0.42), 0.96, (0, 0, 0),    "azure",   48.0),
        ("vehicle_valkyrie.glb", "05. VALKYRIE LPC DROPSHIP (AZURE SPIRE)",    (-0.92, 0.98, 0.44), 0.98, (0, 0, 0),    "azure",   48.0),
        ("vehicle_goliath.glb",  "06. GOLIATH HPC GUNSHIP (AZURE SPIRE)",      (-0.92, 0.98, 0.44), 0.98, (0, 0, 0),    "azure",   48.0),
        ("vehicle_shrike.glb",   "07. SHRIKE CANOPY FRAME & INTAKE CLOSE-UP",  (0.75, 0.85, 0.46), 0.48, (0, 0.14, 0.08), "crimson", 58.0),
        ("vehicle_valkyrie.glb", "08. VALKYRIE VTOL NACELLE & SKID CLOSE-UP",  (0.95, 0.60, 0.34), 0.52, (0.14, 0.04, 0.0), "azure", 58.0),
        ("vehicle_goliath.glb",  "09. GOLIATH CHIN TURRET & HULL CLOSE-UP",    (0.70, 1.00, 0.30), 0.50, (0, 0.16, -0.02), "crimson", 58.0),
    ]
    tiles = []
    for i, (glb, label, cdir, dm, foff, team, lens) in enumerate(specs):
        p = os.path.join(TILE_DIR, f"v161_veh_{i:02d}.png")
        render_tile(glb, p, cam_dir=cdir, dist_mult=dm, focus_offset=foff, team=team, tile_w=720, tile_h=480, samples=24, lens=lens)
        tiles.append({"path": p, "label": label})
    compose(os.path.join(TILE_DIR, "vehicles_v161.json"), {
        "title": "STARCREST v16.1 (STARCREST-108) — AAA MILITARY AEROSPACE VEHICLES & 1K PBR DETAIL CLOSE-UPS",
        "subtitle": "Matte-Satin Composite Hulls | 1024x1024 UASTC Panel Seams, Rivets & Exhaust Soot | 3D Framed Clearcoat Canopies & Squadron Decals",
        "cols": 3, "rows": 3, "tileW": 720, "tileH": 480,
        "tiles": tiles, "outPath": "/tmp/starcrest-v16-1-vehicles-studio.jpg",
    })


def render_troopers_weapons_sheet():
    specs = [
        ("trooper_light.glb",    "01. LIGHT: STRIDER (CRIMSON)",              (0.55, 1.05, 0.16),  1.42, (0, 0, 0.02), "crimson", 50.0, None),
        ("trooper_medium.glb",   "02. MEDIUM: VANGUARD (CRIMSON)",            (0.55, 1.05, 0.16),  1.42, (0, 0, 0.02), "crimson", 50.0, None),
        ("trooper_heavy.glb",    "03. HEAVY: JUGGERNAUT (AZURE)",             (-0.55, 1.05, 0.16), 1.44, (0, 0, 0.02), "azure",   50.0, None),
        ("trooper_medium.glb",   "04. HELMET VISOR, ARMOR & KEVLAR CLOSE-UP", (0.38, 1.05, 0.12),  0.66, (0, 0, 0.24), "crimson", 60.0, None),
        (["weapon_discus.glb", "viewmodel_arms.glb"], "05. ARC DISCUS + KEVLAR/ARMOR GAUNTLETS", (1.15, -0.75, 0.42), 1.18, (0, 0, 0), "crimson", 46.0, None),
        ("weapon_chaingun.glb",  "06. ROTARY CHAINGUN (BLUED STEEL)",         (1.25, -0.42, 0.26), 1.14, (0, 0, 0),    "crimson", 46.0, None),
        ("weapon_grenade.glb",   "07. GRENADE LAUNCHER (DRUM & CERAKOTE)",    (1.25, -0.42, 0.26), 1.14, (0, 0, 0),    "crimson", 46.0, None),
        ("weapon_laser.glb",     "08. LASER SNIPER RIFLE (ANODIZED RAIL)",    (1.25, -0.40, 0.26), 1.14, (0, 0, 0),    "azure",   46.0, None),
        ("weapon_mortar.glb",    "09. FUSION MORTAR (HEAVY ORDNANCE)",        (1.25, -0.42, 0.26), 1.14, (0, 0, 0),    "crimson", 46.0, None),
        ("weapon_plasma.glb",    "10. PLASMA RIFLE (COPPER ACCELERATOR)",     (1.25, -0.42, 0.26), 1.14, (0, 0, 0),    "crimson", 46.0, None),
        ("weapon_elf.glb",       "11. ELF BEAM PROJECTOR (COIL ARRAY)",       (1.25, -0.42, 0.26), 1.14, (0, 0, 0),    "azure",   46.0, None),
        (["weapon_blaster.glb", "weapon_targeter.glb"], "12. ENERGY BLASTER & TARGETING LASER", (1.20, -0.42, 0.28), 1.16, (0, 0, 0), "azure", 46.0, {0: ((0, 0, 0.14), (0, 0, 0)), 1: ((0, 0, -0.14), (0, 0, 0))}),
    ]
    tiles = []
    for i, (glb, label, cdir, dm, foff, team, lens, xform) in enumerate(specs):
        p = os.path.join(TILE_DIR, f"v161_tw_{i:02d}.png")
        render_tile(glb, p, cam_dir=cdir, dist_mult=dm, focus_offset=foff, team=team, tile_w=640, tile_h=480, samples=24, lens=lens, extra_transforms=xform)
        tiles.append({"path": p, "label": label})
    compose(os.path.join(TILE_DIR, "troopers_weapons_v161.json"), {
        "title": "STARCREST v16.1 (STARCREST-109) — AAA EXO-TROOPERS, KEVLAR UNDERSUITS & DARK-TACTICAL 1P ARSENAL",
        "subtitle": "1024x1024 Matte Ceramic Armor + Bare-Titanium Edge Wear + Ballistic Kevlar Weave | Cerakote/Blued-Steel/Copper 9-Weapon Arsenal & Bolted Gauntlets",
        "cols": 4, "rows": 3, "tileW": 640, "tileH": 480,
        "tiles": tiles, "outPath": "/tmp/starcrest-v16-1-troopers-weapons-studio.jpg",
    })


if __name__ == "__main__":
    t0 = time.time()
    sheet = "all"
    if "--sheet" in sys.argv:
        idx = sys.argv.index("--sheet")
        if idx + 1 < len(sys.argv):
            sheet = sys.argv[idx + 1]
    if sheet in ("all", "bases"):
        render_bases_sheet()
    if sheet in ("all", "vehicles"):
        render_vehicles_sheet()
    if sheet in ("all", "troopers"):
        render_troopers_weapons_sheet()
    print(f"=== Studio sheet ({sheet}) rendered in {time.time() - t0:.1f}s ===")
