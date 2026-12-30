"""
Starcrest v19.3b (STARCREST-159) — 3P Trooper Locomotion Pose Contact Sheet Renderer

Reads exact live joint rotations exported from `src/game/trooperAnim.ts` (`--poses-json`)
and renders a 9-panel (3x3) Cycles Metal studio sheet across all new locomotion states:
  1. Forward Sprint (11 m/s)
  2. Tactical Backpedal (-6.5 m/s)
  3. Lateral Right Strafe (+8.5 m/s) — pelvis twist + aim-locked torso counter-rotation
  4. High-Speed Alpine Ski Carve (40 m/s downhill bank)
  5. Airborne Launch (vel.y = +12 m/s)
  6. Airborne Fast-Fall Brace (vel.y = -14 m/s)
  7. Jetpack Vertical Hover (fwd = 0 m/s)
  8. Jetpack Forward Burn (fwd = 28 m/s)
  9. Light vs Heavy Landing Squat (Side-by-Side Armor Weight Profile)
"""

import argparse
import functools
import json
import math
import os
import sys
import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

print = functools.partial(print, flush=True)

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import ingest_meshy_troopers as imt

OUT_DIR = "/tmp/v19_3b_studio"
os.makedirs(OUT_DIR, exist_ok=True)


def apply_live_state_to_armature(arm_obj, st, attach_weapon=True, add_plumes=False):
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((0.0, 0.0, 0.0), "XYZ")
        pb.location = Vector((0.0, 0.0, 0.0))

    hips_dy = st["hipsY"] - st["hipsRestY"]
    imt.set_pb_rot(arm_obj, "Hips", rx=st["hipsPitch"], ry=st["hipsYaw"], rz=st["hipsRoll"], loc=(0.0, hips_dy, 0.0))
    imt.set_pb_rot(arm_obj, "Spine", rx=st["spinePitch"], ry=st["spineYaw"])
    imt.set_pb_rot(arm_obj, "Chest", rx=st["chestPitch"], ry=st["chestYaw"])
    imt.set_pb_rot(arm_obj, "Head", rx=st["headPitch"], ry=st["headYaw"], rz=st["headRoll"])
    ws = st["wingSpread"]
    imt.set_pb_rot(arm_obj, "WingL", ry=-ws, rz=ws * 0.55)
    imt.set_pb_rot(arm_obj, "WingR", ry=ws, rz=-ws * 0.55)
    imt.set_pb_rot(arm_obj, "ShoulderL", rx=st["shLPitch"], ry=st["shLYaw"], rz=st["shLRoll"], order="YXZ")
    imt.set_pb_rot(arm_obj, "ElbowL", rx=st["elLPitch"])
    imt.set_pb_rot(arm_obj, "ShoulderR", rx=st["shRPitch"], ry=st["shRYaw"], rz=st["shRRoll"], order="YXZ")
    imt.set_pb_rot(arm_obj, "ElbowR", rx=st["elRPitch"])
    imt.set_pb_rot(arm_obj, "HipL", rx=st["hipLPitch"], rz=st["hipLRoll"])
    imt.set_pb_rot(arm_obj, "KneeL", rx=st["kneeLPitch"])
    imt.set_pb_rot(arm_obj, "AnkleL", rx=st["ankleLPitch"])
    imt.set_pb_rot(arm_obj, "HipR", rx=st["hipRPitch"], rz=st["hipRRoll"])
    imt.set_pb_rot(arm_obj, "KneeR", rx=st["kneeRPitch"])
    imt.set_pb_rot(arm_obj, "AnkleR", rx=st["ankleRPitch"])

    wm_pb = arm_obj.pose.bones.get("WeaponMount")
    if wm_pb is not None:
        q_chain = Quaternion()
        for bname in ("Hips", "Spine", "Chest", "ShoulderR", "ElbowR"):
            pb = arm_obj.pose.bones.get(bname)
            if pb:
                q_chain = q_chain @ pb.rotation_euler.to_quaternion()
        q_target = Euler((st["wmPitch"], st["wmYaw"], 0.0), "YXZ").to_quaternion()
        wm_pb.rotation_mode = "QUATERNION"
        wm_pb.rotation_quaternion = q_chain.inverted() @ q_target

    bpy.context.view_layer.update()

    if attach_weapon and wm_pb is not None:
        w_glb = os.path.join(imt.BAKED_DIR, "weapon_discus.glb")
        if os.path.exists(w_glb):
            before = set(bpy.context.scene.objects)
            bpy.ops.import_scene.gltf(filepath=w_glb)
            roots = [o for o in bpy.context.scene.objects if o not in before and o.parent is None]
            holder = bpy.data.objects.new("WeaponHolder", None)
            bpy.context.scene.collection.objects.link(holder)
            bone_world = arm_obj.matrix_world @ wm_pb.matrix
            gltf_offset = Matrix.Translation(Vector((0.0, 0.085, -0.05)))
            rx_m90 = Matrix.Rotation(-math.pi * 0.5, 4, "X")
            holder.matrix_world = bone_world @ gltf_offset @ rx_m90 @ Matrix.Diagonal((0.88, 0.88, 0.88, 1.0))
            for r in roots:
                r.parent = holder

    if add_plumes:
        import bmesh
        pmat = bpy.data.materials.new("CyanNozzleMarker")
        pmat.use_nodes = True
        bsdf = next(n for n in pmat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Base Color"].default_value = (0.15, 0.92, 1.0, 1.0)
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (0.15, 0.92, 1.0, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 4.6
        for nname in ("NozzleL", "NozzleR"):
            npb = arm_obj.pose.bones.get(nname)
            if not npb:
                continue
            bm = bmesh.new()
            bmesh.ops.create_cone(
                bm, cap_ends=True, cap_tris=False, segments=12, radius1=0.052, radius2=0.008, depth=0.48,
                matrix=Matrix.Translation((0.0, -0.32, 0.0)) @ Matrix.Rotation(-math.pi * 0.5, 4, "X"),
            )
            me = bpy.data.meshes.new(f"Plume_{nname}")
            bm.to_mesh(me)
            bm.free()
            po = bpy.data.objects.new(f"Plume_{nname}", me)
            po.data.materials.append(pmat)
            bpy.context.scene.collection.objects.link(po)
            po.matrix_world = arm_obj.matrix_world @ npb.matrix


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--poses-json", required=True)
    parser.add_argument("--out", default=os.path.join(OUT_DIR, "starcrest-v19-3b-anim-poses.jpg"))
    parser.add_argument("--samples", type=int, default=16)
    args = parser.parse_args(argv)

    with open(args.poses_json, "r", encoding="utf-8") as f:
        poses = json.load(f)

    w, h = 760, 620
    tiles = []

    single_panels = [
        ("sprint", "medium", "crimson_talon", True, False, (2.15, 3.10, 1.28), (0.0, 0.0, 1.02)),
        ("backpedal", "medium", "azure_spire", True, False, (2.25, 3.05, 1.26), (0.0, 0.0, 1.00)),
        ("strafe_right", "medium", "crimson_talon", True, False, (-1.45, 3.55, 1.30), (0.0, 0.0, 1.04)),
        ("ski_carve", "light", "azure_spire", True, True, (-1.95, 3.10, 1.12), (0.0, -0.04, 0.86)),
        ("air_launch", "light", "crimson_talon", True, False, (2.40, 2.95, 1.38), (0.0, 0.0, 1.08)),
        ("air_fall", "medium", "azure_spire", True, False, (2.30, 3.10, 1.32), (0.0, 0.0, 1.02)),
        ("jet_hover", "medium", "crimson_talon", True, True, (2.20, 3.25, 1.45), (0.0, -0.04, 1.10)),
        ("jet_forward", "light", "azure_spire", True, True, (2.45, 2.65, 1.38), (0.0, -0.06, 1.06)),
    ]

    for idx, (key, cls, team, weapon, plumes, cam_loc, cam_tgt) in enumerate(single_panels):
        st = poses[key]
        tile_path = os.path.join(OUT_DIR, f"tile_{idx}_{key}.png")
        if os.path.exists(tile_path):
            tiles.append({"path": tile_path, "label": st["label"]})
            continue
        scene = imt.reset_scene()
        imt.configure_cycles(scene, samples=args.samples, width=w, height=h)
        bpy.ops.import_scene.gltf(filepath=os.path.join(imt.BAKED_DIR, f"trooper_{cls}.glb"))
        imt.apply_runtime_team_tint_blender(team)
        arm = next((o for o in scene.objects if o.type == "ARMATURE"), None)
        if arm:
            apply_live_state_to_armature(arm, st, attach_weapon=weapon, add_plumes=plumes)
        cam = imt.setup_trooper_studio(scene, dark_mode=True, show_grid=True)
        cam.data.lens = 56.0
        cam.location = Vector(cam_loc)
        cam.rotation_euler = (Vector(cam_tgt) - cam.location).to_track_quat("-Z", "Y").to_euler()
        tile_path = os.path.join(OUT_DIR, f"tile_{idx}_{key}.png")
        if not os.path.exists(tile_path):
            scene.render.filepath = tile_path
            bpy.ops.render.render(write_still=True)
        tiles.append({"path": tile_path, "label": st["label"]})

    # Panel 9: Side-by-side Light vs Heavy landing squat weight comparison
    scene = imt.reset_scene()
    imt.configure_cycles(scene, samples=args.samples, width=w, height=h)
    for cls, team, x_off, pkey in (
        ("light", "azure_spire", -0.82, "land_light"),
        ("heavy", "crimson_talon", 0.82, "land_heavy"),
    ):
        before = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=os.path.join(imt.BAKED_DIR, f"trooper_{cls}.glb"))
        new_objs = [o for o in scene.objects if o not in before]
        imt.apply_runtime_team_tint_blender(team)
        # Freeze material names on this trooper so the next import's tint pass won't recolor it
        for obj in new_objs:
            if obj.parent is None:
                obj.location.x += x_off
            if obj.type == "MESH" and obj.data.materials:
                for m_i, mat in enumerate(obj.data.materials):
                    if mat:
                        mat.name = f"Locked_{cls}_{m_i}"
        arm = next((o for o in new_objs if o.type == "ARMATURE"), None)
        if arm:
            bpy.context.view_layer.update()
            apply_live_state_to_armature(arm, poses[pkey], attach_weapon=True, add_plumes=False)

    cam = imt.setup_trooper_studio(scene, dark_mode=True, show_grid=True)
    cam.data.lens = 54.0
    cam.location = Vector((0.35, 4.35, 1.25))
    cam.rotation_euler = (Vector((0.0, 0.0, 0.92)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    tile9 = os.path.join(OUT_DIR, "tile_8_light_vs_heavy_land.png")
    scene.render.filepath = tile9
    bpy.ops.render.render(write_still=True)
    tiles.append({"path": tile9, "label": poses["land_compare_label"]})

    imt.compose_sheet(
        tiles,
        3,
        3,
        w,
        h,
        args.out,
        "Starcrest v19.3b (STARCREST-159) — Live trooperAnim.ts 3P Locomotion Pose Contact Sheet",
    )


if __name__ == "__main__":
    main()
