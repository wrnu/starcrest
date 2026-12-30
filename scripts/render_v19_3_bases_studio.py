"""
Starcrest v19.3 (STARCREST-155) — Dual Pre-Commit Cycles Metal Studio Visual Gate Renderer

Renders:
  1. /tmp/v19_3_studio/starcrest-v19-3-bases-exterior-studio.jpg (6-panel 2560x1700)
  2. /tmp/v19_3_studio/starcrest-v19-3-bases-interior-studio.jpg (4-panel 2560x1500)

Uses our real v19.3 baked_glb assets, Mistfall Alpine 1K HDRI, and exact runtime TEAM_PALETTE recoloring.
"""

import functools
import math
import os
import sys
import bpy
from mathutils import Vector, Euler

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
BAKED_DIR = os.path.join(PROJECT_ROOT, "assets_raw", "baked_glb")
HDRI_PATH = os.path.join(PROJECT_ROOT, "public", "env", "mistfall_alpine_1k.hdr")
OUT_DIR = "/tmp/v19_3_studio"
os.makedirs(OUT_DIR, exist_ok=True)


def srgb_hex_to_lin(hex_int):
    r = ((hex_int >> 16) & 255) / 255.0
    g = ((hex_int >> 8) & 255) / 255.0
    b = (hex_int & 255) / 255.0
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b))


TEAM_COLORS = {
    "crimson_talon": {
        "teamarmor": srgb_hex_to_lin(0x9E342C),
        "teamaccent": srgb_hex_to_lin(0xD94B3B),
        "teambeacon": srgb_hex_to_lin(0xFF623C),
        "vehiclepadglow": srgb_hex_to_lin(0xFF5A6E),
    },
    "azure_spire": {
        "teamarmor": srgb_hex_to_lin(0x3B72B8),
        "teamaccent": srgb_hex_to_lin(0x3B8ED4),
        "teambeacon": srgb_hex_to_lin(0x4EF0D0),
        "vehiclepadglow": srgb_hex_to_lin(0x4AD4FF),
    },
}


def setup_scene(samples=14, res_x=840, res_y=820, use_hdri=True, bg_strength=1.15):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = True
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.04
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 2
    scene.cycles.diffuse_bounces = 1
    scene.cycles.glossy_bounces = 1
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 92
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.15

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = bg_strength
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    if use_hdri and os.path.exists(HDRI_PATH):
        env = nt.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(HDRI_PATH, check_existing=True)
        nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Color"].default_value = (0.09, 0.12, 0.16, 1.0)

    # Crisp Alpine Sun key light
    sun_d = bpy.data.lights.new("SunKey", type="SUN")
    sun_d.energy = 3.2
    sun_d.angle = math.radians(1.8)
    sun_d.color = (1.0, 0.96, 0.90)
    sun = bpy.data.objects.new("SunKey", sun_d)
    sun.rotation_euler = (math.radians(48), math.radians(14), math.radians(-38))
    bpy.context.collection.objects.link(sun)

    cam_d = bpy.data.cameras.new("Cam")
    cam_d.clip_start = 0.1
    cam_d.clip_end = 500.0
    cam = bpy.data.objects.new("Cam", cam_d)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    return scene, cam


def add_ground_apron(size=180.0, z=-0.01):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, z))
    pl = bpy.context.active_object
    m = bpy.data.materials.new("AlpineGround")
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.28, 0.31, 0.35, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.88
    bsdf.inputs["Metallic"].default_value = 0.02
    pl.data.materials.append(m)


def tint_team(objs, team):
    pal = TEAM_COLORS[team]
    seen = set()
    for o in objs:
        if o.type != "MESH":
            continue
        for i, m in enumerate(o.data.materials):
            if not m:
                continue
            mn = m.name.lower()
            is_team = any(k in mn for k in ("teamarmor", "teamaccent", "teambeacon", "vehiclepadglow"))
            if not is_team:
                continue
            if (m.name, team) not in seen:
                mc = m.copy()
                mc.name = f"{m.name}_{team}"
                o.data.materials[i] = mc
                seen.add((m.name, team))
                bsdf = next((n for n in mc.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    if "teamarmor" in mn:
                        bsdf.inputs["Base Color"].default_value = (*pal["teamarmor"], 1.0)
                    elif "teamaccent" in mn:
                        bsdf.inputs["Base Color"].default_value = (*pal["teamaccent"], 1.0)
                    elif "teambeacon" in mn:
                        bsdf.inputs["Base Color"].default_value = (*pal["teambeacon"], 1.0)
                        bsdf.inputs["Emission Color"].default_value = (*pal["teambeacon"], 1.0)
                        bsdf.inputs["Emission Strength"].default_value = 3.2
                    elif "vehiclepadglow" in mn:
                        bsdf.inputs["Base Color"].default_value = (*pal["vehiclepadglow"], 1.0)
                        bsdf.inputs["Emission Color"].default_value = (*pal["vehiclepadglow"], 1.0)
                        bsdf.inputs["Emission Strength"].default_value = 3.0
            else:
                o.data.materials[i] = bpy.data.materials[f"{m.name}_{team}"]


def place_glb(filename, loc=(0, 0, 0), rot_z_deg=0.0, team=None, scale=1.0):
    fp = os.path.join(BAKED_DIR, filename)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=fp)
    new_objs = [o for o in bpy.data.objects if o not in before]
    wrapper = bpy.data.objects.new(f"Wrap_{filename}", None)
    bpy.context.collection.objects.link(wrapper)
    for o in new_objs:
        if o.parent is None:
            o.parent = wrapper
    wrapper.location = loc
    wrapper.rotation_euler = (0, 0, math.radians(rot_z_deg))
    wrapper.scale = (scale, scale, scale)
    # Deduplicate shared heavy texture materials across base structures for instant Metal GPU compilation
    for o in new_objs:
        if o.type != "MESH":
            continue
        for idx, m in enumerate(o.data.materials):
            if not m:
                continue
            base_name = m.name.split(".")[0]
            if base_name in ("BaseConcrete", "BaseDeck", "BaseTrimSheet", "DarkStructuralSteel", "WindowGlass", "CommandGlow", "InteriorLight", "WarmFloodlight"):
                canon = bpy.data.materials.get(base_name)
                if canon and canon != m:
                    o.data.materials[idx] = canon
    if team:
        tint_team(new_objs, team)
    return wrapper, new_objs


def aim_camera(cam, loc, target, lens=32.0):
    cam.data.lens = lens
    cam.location = Vector(loc)
    direction = Vector(target) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def build_full_base_scene(team):
    """Places a complete Starcrest base complex in Blender Z-up (matching world.ts glTF X, Y, Z -> Blender X, -Z, Y)."""
    # Note: In world.ts for crimson_talon (rotY=0):
    #   Flag platform: (0, 0, 0)
    #   North/South ramps: glTF z = ±11.5 -> Blender y = ∓11.5
    #   Towers: x = ±16, glTF z = 0 -> Blender y = 0; Watchtower turrets at (±16, 0, 14.0)
    #   Bunker: centered at glTF z = +32 -> Blender y = -32 (front faces +Y!)
    #   Generator: glTF (0, 0, +36) -> Blender (0, -36, 0)
    #   Inventory terminals: glTF (±13.2, 0, +32) -> Blender (±13.2, -32, 0)
    #   Vehicle pad: glTF (+24, 0, -14) -> Blender (+24, +14, 0)
    #   Repair pad: glTF (-24, 0, -14) -> Blender (-24, +14, 0)
    add_ground_apron()
    place_glb("base_platform.glb", (0, 0, 0), 0, team)
    place_glb("flag_pole.glb", (0, 0, 4.40), 0, team)
    place_glb("base_ramp.glb", (0, 11.5, 0), 0, team)
    place_glb("base_ramp.glb", (0, -11.5, 0), 180, team)
    place_glb("base_tower.glb", (-16, 0, 0), 0, team)
    place_glb("base_tower.glb", ( 16, 0, 0), 0, team)
    place_glb("base_turret.glb", (-16, 0, 14.0), 0, team)
    place_glb("base_turret.glb", ( 16, 0, 14.0), 0, team)
    place_glb("base_bunker.glb", (0, -32, 0), 0, team)
    place_glb("base_generator.glb", (0, -36, 0), 0, team)
    place_glb("inventory_terminal.glb", (-13.2, -32, 0), 90, team)
    place_glb("inventory_terminal.glb", ( 13.2, -32, 0), -90, team)
    place_glb("vehicle_pad.glb", (24, 14, 0), 0, team)
    place_glb("repair_pad.glb", (-24, 14, 0), 0, team)


def render_exterior_panels():
    # Panel 1: Crimson Talon Full Base Complex 3/4 Aerial Overview
    scene, cam = setup_scene(samples=14, res_x=840, res_y=820)
    build_full_base_scene("crimson_talon")
    aim_camera(cam, (42, 42, 30), (0, -12, 5.5), lens=28)
    scene.render.filepath = f"{OUT_DIR}/ext_p1_crimson_overview.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p1")

    # Panel 3: Bunker Exterior Front Hero 3/4 + Rear Command Bridge Crown close-up (reuse Crimson scene!)
    aim_camera(cam, (23, 0, 13.5), (0, -32, 5.8), lens=32)
    scene.render.filepath = f"{OUT_DIR}/ext_p3_bunker_crown.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p3")

    # Panel 4: Watchtower + Meshy Base Turret + Raised Meshy RadarDish close-up (zero clipping!)
    aim_camera(cam, (25.5, 9.5, 16.5), (16, -0.4, 14.8), lens=38)
    scene.render.filepath = f"{OUT_DIR}/ext_p4_tower_turret_radar.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p4")

    # Panel 5: Flag Bastion Platform + Ski Ramp + Flag Pole + Vehicle Pad (with Meshy Kiosk)
    aim_camera(cam, (16, 26.5, 10.5), (9.5, 6.0, 2.2), lens=26)
    scene.render.filepath = f"{OUT_DIR}/ext_p5_platform_ramp_vpad.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p5")

    # Panel 2: Azure Spire Full Base Complex 3/4 Aerial Overview (verifying dual-team recoloring!)
    scene, cam = setup_scene(samples=14, res_x=840, res_y=820)
    build_full_base_scene("azure_spire")
    aim_camera(cam, (-42, 42, 30), (0, -12, 5.5), lens=28)
    scene.render.filepath = f"{OUT_DIR}/ext_p2_azure_overview.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p2")

    # Panel 6: Midfield Outpost + Meshy Outpost Switch + Inventory Terminal + Heavy Mortar Turret
    scene, cam = setup_scene(samples=14, res_x=840, res_y=820)
    add_ground_apron()
    place_glb("midfield_outpost.glb", (0, 0, 0), 0, "azure_spire")
    place_glb("inventory_terminal.glb", (0, 0, 0), 0, "azure_spire")
    place_glb("outpost_switch.glb", (0, -3.4, 0), 0)
    place_glb("base_turret.glb", (0, 2.4, 5.10), 0, "crimson_talon")
    aim_camera(cam, (8.8, -9.8, 5.4), (0, -0.5, 2.8), lens=32)
    scene.render.filepath = f"{OUT_DIR}/ext_p6_midfield_outpost.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE ext_p6")


def render_interior_panels():
    # Setup Bunker Interior scene with realistic architectural fill lights matching interior luminaires
    scene, cam = setup_scene(samples=18, res_x=1260, res_y=720, use_hdri=True, bg_strength=0.9)
    add_ground_apron()
    place_glb("base_bunker.glb", (0, -32, 0), 0, "crimson_talon")
    place_glb("base_generator.glb", (0, -36, 0), 0, "crimson_talon")
    place_glb("inventory_terminal.glb", (-13.2, -32, 0), 90, "crimson_talon")
    place_glb("inventory_terminal.glb", ( 13.2, -32, 0), -90, "crimson_talon")
    # Indoor ceiling turret suspended from gimbal at (0, -26.2, 4.35 - 1.55)
    wrap_it, objs_it = place_glb("base_turret.glb", (0, -26.2, 4.35 - 1.55), 0, "crimson_talon")
    for o in objs_it:
        if "pedestal" in o.name.lower():
            o.hide_render = True

    # Add soft architectural ceiling area lights matching BunkerInteriorLights strips
    for lx, ly, en in (
        (0, -25.0, 260), (0, -31.5, 320), (0, -39.0, 260),
        (-5.4, -36.5, 220), (5.4, -36.5, 220),
        (-13.2, -28.0, 240), (-13.2, -36.0, 240),
        ( 13.2, -28.0, 240), ( 13.2, -36.0, 240),
    ):
        ld = bpy.data.lights.new(f"IntLight_{lx}_{ly}", type="AREA")
        ld.energy = en
        ld.size = 2.6
        ld.color = (0.92, 0.96, 1.0)
        lo = bpy.data.objects.new(ld.name, ld)
        lo.location = (lx, ly, 5.15)
        bpy.context.collection.objects.link(lo)

    # Panel 1: Generator Hall interior looking toward base_generator.glb
    aim_camera(cam, (4.8, -24.2, 2.35), (0.0, -36.2, 2.45), lens=22)
    scene.render.filepath = f"{OUT_DIR}/int_p1_generator_hall.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE int_p1")

    # Panel 2: West Armory Bay interior looking toward inventory_terminal.glb + Forcefield Gate frame
    aim_camera(cam, (-10.6, -24.4, 2.25), (-14.2, -33.0, 2.05), lens=22)
    scene.render.filepath = f"{OUT_DIR}/int_p2_armory_bay.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE int_p2")

    # Panel 3: Indoor Ceiling Turret Gimbal + front twin entry archways interior view
    aim_camera(cam, (-5.4, -32.8, 2.25), (1.0, -24.0, 3.20), lens=22)
    scene.render.filepath = f"{OUT_DIR}/int_p3_ceiling_turret_entries.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE int_p3")

    # Panel 4: Side-by-side close-up of all 4 ingested Meshy Hero Base Modules!
    scene, cam = setup_scene(samples=14, res_x=1260, res_y=720, use_hdri=True, bg_strength=1.2)
    add_ground_apron(size=60.0)
    # Import the 4 raw-to-ingested Meshy modules cleanly normalized side by side
    for idx, (fname, x_pos, target_h, rot_z) in enumerate([
        ("bunker_command_crown.glb", -4.2, 2.2, 0.0),
        ("tower_radar_array.glb",    -1.4, 2.1, 0.0),
        ("vehicle_pad_kiosk.glb",     1.4, 2.0, 0.0),
        ("outpost_switch.glb",        4.0, 2.1, 0.0),
    ]):
        fp = os.path.join(PROJECT_ROOT, "assets_raw", "meshy", fname)
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=fp)
        new_objs = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
        # Normalize height to target_h and place flush on ground
        bpy.context.view_layer.update()
        zs = [ (o.matrix_world @ v.co).z for o in new_objs for v in o.data.vertices ]
        h_cur = max(zs) - min(zs)
        sc = target_h / max(h_cur, 1e-4)
        min_z = min(zs)
        wrap = bpy.data.objects.new(f"Hero_{idx}", None)
        bpy.context.collection.objects.link(wrap)
        for o in new_objs:
            if o.parent is None:
                o.parent = wrap
        wrap.scale = (sc, sc, sc)
        wrap.location = (x_pos, 0.0, -min_z * sc)
        wrap.rotation_euler = (0, 0, math.radians(rot_z))
    aim_camera(cam, (0.0, -8.8, 2.4), (0.0, 0.0, 1.05), lens=34)
    scene.render.filepath = f"{OUT_DIR}/int_p4_hero_modules.jpg"
    bpy.ops.render.render(write_still=True)
    print("DONE int_p4")


def main():
    mode = None
    if "--mode" in sys.argv:
        mode = sys.argv[sys.argv.index("--mode") + 1]
    if mode in (None, "exterior"):
        render_exterior_panels()
    if mode in (None, "interior"):
        render_interior_panels()
    print(f"=== v19.3 STUDIO RENDER ({mode or 'all'}) COMPLETE ===")


if __name__ == "__main__":
    main()
