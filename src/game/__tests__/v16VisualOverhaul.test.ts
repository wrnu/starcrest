import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createFallbackModel, disposeGameAssets, type GameAssets, type ModelKey } from '../assets';
import { TacticalObjectsRenderer } from '../tacticalVisuals';
import { DEFAULT_KEYBINDS, KEYBIND_ORDER, rebindAction } from '../keybinds';
import { MAPS } from '../maps';
import { VEHICLE_CONFIGS } from '../vehicles';
import { getCrosshairPreset } from '../../ui/hud';
import { GameWorld } from '../world';
import type { MapBiome, WeaponId } from '../types';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

function walkBytes(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += walkBytes(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

describe('Starcrest v16 AAA Visual Overhaul & Polish (STARCREST-100..104)', () => {
  it('ships all 9 AAA weapons, anatomical gauntlets, 3 sculpted vehicle GLBs, and 3 per-biome 1K HDRIs within <= 45 MiB budget', () => {
    const requiredModels = [
      'weapon_discus.glb',
      'weapon_chaingun.glb',
      'weapon_grenade.glb',
      'weapon_laser.glb',
      'weapon_mortar.glb',
      'weapon_plasma.glb',
      'weapon_elf.glb',
      'weapon_blaster.glb',
      'weapon_targeter.glb',
      'viewmodel_arms.glb',
      'vehicle_shrike.glb',
      'vehicle_valkyrie.glb',
      'vehicle_goliath.glb',
      'trooper_light.glb',
      'trooper_medium.glb',
      'trooper_heavy.glb',
      'base_bunker.glb',
      'base_generator.glb',
      'base_turret.glb',
      'inventory_terminal.glb',
      'deployable_turret.glb',
      'deployable_inv.glb',
      'deployable_sensor.glb',
      'deployable_crate.glb',
      'tactical_mine.glb',
      'tactical_beacon.glb',
    ];
    for (const file of requiredModels) {
      const p = path.join(PUBLIC_DIR, 'models', file);
      expect(fs.existsSync(p), `Missing model ${file}`).toBe(true);
      expect(fs.statSync(p).size).toBeGreaterThan(20_000);
    }

    const requiredHdrs = [
      'mistfall_alpine_1k.hdr',
      'skybridge_twilight_1k.hdr',
      'sunscorch_desert_1k.hdr',
    ];
    for (const hdr of requiredHdrs) {
      const p = path.join(PUBLIC_DIR, 'env', hdr);
      expect(fs.existsSync(p), `Missing biome HDRI ${hdr}`).toBe(true);
      expect(fs.statSync(p).size).toBeGreaterThan(500_000);
    }
    expect(fs.existsSync(path.join(PUBLIC_DIR, 'env', 'alps_field_2k.hdr'))).toBe(false);

    // Base trim sheet combined budget <= 4.0 MiB
    const trimBytes =
      fs.statSync(path.join(PUBLIC_DIR, 'textures', 'base_trim_albedo.ktx2')).size +
      fs.statSync(path.join(PUBLIC_DIR, 'textures', 'base_trim_normal.ktx2')).size +
      fs.statSync(path.join(PUBLIC_DIR, 'textures', 'base_trim_orm.ktx2')).size;
    expect(trimBytes).toBeLessThanOrEqual(4.0 * 1024 * 1024);

    for (const cFile of ['base_concrete_albedo.ktx2', 'base_concrete_normal.ktx2', 'base_concrete_orm.ktx2']) {
      const cp = path.join(PUBLIC_DIR, 'textures', cFile);
      expect(fs.existsSync(cp), `Missing ${cFile}`).toBe(true);
      expect(fs.statSync(cp).size).toBeGreaterThan(20_000);
    }

    // Grand public/ budget <= 45.0 MiB
    const publicBytes = walkBytes(PUBLIC_DIR);
    expect(publicBytes).toBeLessThanOrEqual(45.0 * 1024 * 1024);
  });

  it('provides distinct per-weapon tactical crosshair presets across all 9 weapons', () => {
    const weapons: WeaponId[] = [
      'discus',
      'chaingun',
      'grenade',
      'laser',
      'mortar',
      'plasma',
      'elf',
      'blaster',
      'targeter',
    ];
    const styles = new Set(weapons.map((w) => getCrosshairPreset(w).style));
    expect(styles.size).toBe(9);
  });

  it('binds [I] to weaponInspect and supports conflict-swapping rebinds cleanly', () => {
    expect(DEFAULT_KEYBINDS.weaponInspect).toBe('KeyI');
    expect(KEYBIND_ORDER).toContain('weaponInspect');
    const swapped = rebindAction(DEFAULT_KEYBINDS, 'weaponInspect', 'KeyC');
    expect(swapped.weaponInspect).toBe('KeyC');
    expect(swapped.cameraToggle).toBe('KeyI');
  });

  it('disposes all 3 per-biome HDRIs cleanly without double-disposal', () => {
    const mkTex = () => {
      const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
      vi.spyOn(t, 'dispose');
      return t;
    };
    const alpine = mkTex();
    const canyon = mkTex();
    const mesa = mkTex();
    const emptyModels = {} as Record<ModelKey, THREE.Group>;
    const assets: GameAssets = {
      models: emptyModels,
      envHdr: alpine,
      envHdrByBiome: { alpine, canyon, mesa, caldera: null } as Record<MapBiome, THREE.DataTexture | null>,
      terrainTextures: { albedo: null, normal: null, orh: null },
      sharedTextures: {
        baseTrim: { albedo: null, normal: null, orm: null },
        baseConcrete: { albedo: null, normal: null, orm: null },
        baseDeck: { albedo: null, normal: null, orm: null },
        rockShared: { albedo: null, normal: null, orm: null },
        pineBough: { albedo: null, normal: null, orm: null },
        pineBark: { albedo: null, normal: null, orm: null },
        mechSteel: { albedo: null, normal: null, orm: null },
        mechRubber: { albedo: null, normal: null, orm: null },
        mechCarbon: { albedo: null, normal: null, orm: null },
      },
      ktx2Loaded: true,
      hdrLoaded: true,
      ktx2Loader: { dispose: vi.fn() } as unknown as GameAssets['ktx2Loader'],
    };

    disposeGameAssets(assets);
    expect(alpine.dispose).toHaveBeenCalledTimes(1);
    expect(canyon.dispose).toHaveBeenCalledTimes(1);
    expect(mesa.dispose).toHaveBeenCalledTimes(1);
  });

  it('preserves exact vehicle seat geometry & all 4 map collider invariants', () => {
    expect(VEHICLE_CONFIGS.scout.seatOffsets).toHaveLength(1);
    expect(VEHICLE_CONFIGS.lpc.seatOffsets).toHaveLength(3);
    expect(VEHICLE_CONFIGS.hpc.seatOffsets).toHaveLength(5);
    expect(Object.values(MAPS)).toHaveLength(4);
    for (const m of Object.values(MAPS)) {
      const cols = m.createColliders();
      expect(cols.boxes.length).toBeGreaterThan(10);
      expect(cols.ramps.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('cancels [I] weapon inspect behaviorally on recoil and explicit cancel (P1-REV-V16-1 / P2-REV-V16-5)', () => {
    const fakeWorld = Object.create(GameWorld.prototype) as GameWorld;
    const rawWorld = fakeWorld as unknown as Record<string, unknown>;
    rawWorld.vmInspectTimer = 0;
    rawWorld.vmInspectDuration = 1.65;
    rawWorld.recoilKick = 0;
    rawWorld.discSpinBoost = 0;

    fakeWorld.triggerWeaponInspect();
    expect(fakeWorld.isInspectingWeapon()).toBe(true);

    // Firing/recoil immediately clears weapon inspect
    fakeWorld.triggerWeaponRecoil(0.2, 'discus');
    expect(fakeWorld.isInspectingWeapon()).toBe(false);

    // Explicit cancel clears weapon inspect
    fakeWorld.triggerWeaponInspect();
    expect(fakeWorld.isInspectingWeapon()).toBe(true);
    fakeWorld.cancelWeaponInspect();
    expect(fakeWorld.isInspectingWeapon()).toBe(false);
  });

  it('updates Lobby orbit camera cleanly & snaps FOV back to baseFov across all 4 maps (P1-REV-V16-2 / P2-REV-V16-4 / P2-REV-V16-5)', () => {
    const cam = new THREE.PerspectiveCamera(22.5, 16 / 9, 0.12, 3600);
    const updateProjSpy = vi.spyOn(cam, 'updateProjectionMatrix');
    const renderSpy = vi.fn();
    const vmRoot = { visible: true };
    const vmPass = { enabled: true };
    const fakeWorld = Object.create(GameWorld.prototype) as GameWorld;
    const rawWorld = fakeWorld as unknown as Record<string, unknown>;
    rawWorld.showcaseCameraActive = false;
    rawWorld.camera = cam;
    rawWorld.baseFov = 90;
    rawWorld.viewmodelRoot = vmRoot;
    rawWorld.viewmodelRenderPass = vmPass;
    rawWorld.render = renderSpy;

    for (const map of Object.values(MAPS)) {
      rawWorld.currentMap = map;
      cam.fov = 22.5; // simulate returning from 4x optic zoom
      fakeWorld.updateLobbyOrbitCamera(1.5);
      expect(cam.fov).toBe(90);
      expect(vmRoot.visible).toBe(false);
      expect(vmPass.enabled).toBe(false);
      expect(Number.isFinite(cam.position.x)).toBe(true);
      expect(Number.isFinite(cam.position.y)).toBe(true);
      expect(Number.isFinite(cam.position.z)).toBe(true);
    }
    expect(updateProjSpy).toHaveBeenCalledTimes(4);
    expect(renderSpy).toHaveBeenCalledTimes(4);
  });

  it('keeps Skybridge shadow-casting off for arched steel ribs & uses instanced thrusters (P1-V16-1 / P1-REV-V16-3)', () => {
    const worldSrc = fs.readFileSync(path.join(ROOT, 'src', 'game', 'world.ts'), 'utf8');
    expect(worldSrc).toContain('SkybridgeSteelArches');
    expect(worldSrc).toContain('steelMesh.castShadow = false');
    expect(worldSrc).toContain('new THREE.InstancedMesh(thrusterGeo, thrusterMat, thrusterAnchors.length)');
  });

  it('renders TacticalObjectsRenderer via GLB layers and fallback geometry with quantized turret pivot, 0-visible empty pools, and safe dispose() (STARCREST-156)', () => {
    const emptyPainted = {
      crimson_talon: { team: 'crimson_talon' as const, painterId: '', pos: { x: 0, y: 0, z: 0 }, active: false, timer: 0 },
      azure_spire: { team: 'azure_spire' as const, painterId: '', pos: { x: 0, y: 0, z: 0 }, active: false, timer: 0 },
    };

    const getInstanced = (scene: THREE.Scene): THREE.InstancedMesh[] => {
      const list: THREE.InstancedMesh[] = [];
      scene.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) list.push(o);
      });
      return list;
    };

    // Build mock GLB models with a shared KTX2-like DataTexture (must NOT be disposed by TacticalObjectsRenderer!)
    // and a simulated KHR_mesh_quantization T/S on DeployTurretHead to verify post-quantize local pivot preservation!
    const sharedTex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const sharedTexDispose = vi.spyOn(sharedTex, 'dispose');

    const mkTurretGlb = (): THREE.Group => {
      const root = new THREE.Group();
      const chassisMat = new THREE.MeshStandardMaterial({ name: 'TacticalChassis', map: sharedTex });
      const accentMat = new THREE.MeshStandardMaterial({ name: 'TacticalAccent', map: sharedTex });

      const base = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), chassisMat);
      base.name = 'DeployTurretBase';
      base.position.set(0, 0.59, 0);
      base.scale.set(0.59, 0.59, 0.59);

      // Quantized head mesh in [-1, 1] with T=(0, 0.23, -0.395), S=0.845 -> post-quantize Z in [-1.24, +0.45]
      const head = new THREE.Mesh(new THREE.BoxGeometry(1, 0.76, 2), accentMat);
      head.name = 'DeployTurretHead';
      head.position.set(0, 0.23, -0.395);
      head.scale.set(0.845, 0.845, 0.845);

      root.add(base, head);
      return root;
    };

    const mockModels: Partial<Record<ModelKey, THREE.Group>> = {
      deployable_turret: mkTurretGlb(),
      deployable_inv: createFallbackModel('deployable_inv'),
      deployable_sensor: createFallbackModel('deployable_sensor'),
      deployable_crate: createFallbackModel('deployable_crate'),
      tactical_mine: createFallbackModel('tactical_mine'),
      tactical_beacon: createFallbackModel('tactical_beacon'),
    };

    const glbScene = new THREE.Scene();
    const glbRenderer = new TacticalObjectsRenderer(glbScene, undefined, mockModels);
    const glbMeshes = getInstanced(glbScene);
    expect(glbMeshes.length).toBeGreaterThanOrEqual(10);

    // 1. Verify post-quantize DeployTurretHead bounds preserved (-Z barrel tip <= -1.15)
    const headInst = glbMeshes.find((m) => {
      m.geometry.computeBoundingBox();
      const bb = m.geometry.boundingBox;
      return bb != null && bb.min.z <= -1.15 && bb.max.z <= 0.60;
    });
    expect(headInst, 'Quantized DeployTurretHead transform must be preserved in instanced geometry').toBeDefined();

    // 2. Empty pools -> 0 visible InstancedMeshes (0 draw calls)
    glbRenderer.sync([], [], [], [], emptyPainted, 0.016);
    for (const m of glbMeshes) {
      expect(m.visible).toBe(false);
      expect(m.count).toBe(0);
    }

    // 3. Populated pools -> visible with exact instance counts
    glbRenderer.sync(
      [{ id: 1, ownerId: 'p1', team: 'crimson_talon', pos: { x: 1, y: 0, z: 2 }, vel: { x: 0, y: 0, z: 0 }, grounded: true, armed: true, age: 1, maxAge: 180, active: true }],
      [{ id: 2, ownerId: 'p1', team: 'azure_spire', pos: { x: 3, y: 0, z: 4 }, normal: { x: 0, y: 1, z: 0 }, health: 80, maxHealth: 80, age: 1, maxAge: 240, active: true }],
      [
        { id: 't1', numId: 1, kind: 'turret', ownerId: 'p1', team: 'crimson_talon', pos: { x: 5, y: 0, z: 6 }, yaw: 0.5, pitch: 0.1, health: 220, maxHealth: 220, online: true, powered: true, cooldown: 0, usesLeft: 0, targetId: null, active: true },
        { id: 't2', numId: 2, kind: 'turret', ownerId: 'p1', team: 'azure_spire', pos: { x: 7, y: 0, z: 8 }, yaw: 0, pitch: 0, health: 220, maxHealth: 220, online: false, powered: false, cooldown: 0, usesLeft: 0, targetId: null, active: true },
        { id: 'inv1', numId: 3, kind: 'inv', ownerId: 'p1', team: 'crimson_talon', pos: { x: 9, y: 0, z: 10 }, yaw: 0, pitch: 0, health: 300, maxHealth: 300, online: true, powered: true, cooldown: 0, usesLeft: 0, targetId: null, active: true },
        { id: 's1', numId: 4, kind: 'sensor', ownerId: 'p1', team: 'azure_spire', pos: { x: 11, y: 0, z: 12 }, yaw: 0, pitch: 0, health: 160, maxHealth: 160, online: true, powered: true, cooldown: 0, usesLeft: 0, targetId: null, active: true },
        { id: 'c1', numId: 5, kind: 'ammo_crate', ownerId: 'p1', team: 'crimson_talon', pos: { x: 13, y: 0, z: 14 }, yaw: 0, pitch: 0, health: 100, maxHealth: 100, online: true, powered: true, cooldown: 0, usesLeft: 4, targetId: null, active: true },
      ],
      [{ id: 9, pos: { x: 15, y: 0.5, z: 16 }, weapon: 'discus', ammoAmount: 6, grenades: 1, mines: 1, repairKit: true, age: 1, maxAge: 30, active: true }],
      {
        crimson_talon: { team: 'crimson_talon', painterId: 'p1', pos: { x: 20, y: 0, z: 20 }, active: true, timer: 4 },
        azure_spire: emptyPainted.azure_spire,
      },
      0.016
    );
    expect(glbMeshes.every((m) => m.visible && m.count > 0)).toBe(true);
    expect(headInst!.count).toBe(2);

    // 4. Clearing pools hides everything again
    glbRenderer.sync([], [], [], [], emptyPainted, 0.016);
    for (const m of glbMeshes) {
      expect(m.visible).toBe(false);
      expect(m.count).toBe(0);
    }

    // 5. dispose() detaches group and NEVER disposes shared textures owned by GameAssets
    glbRenderer.dispose();
    expect(glbRenderer.group.parent).toBeNull();
    expect(sharedTexDispose).not.toHaveBeenCalled();

    // 6. Fallback procedural path (no models passed) works cleanly with 0-visible empty pools & safe dispose()
    const fbScene = new THREE.Scene();
    const fbRenderer = new TacticalObjectsRenderer(fbScene);
    const fbMeshes = getInstanced(fbScene);
    expect(fbMeshes.length).toBeGreaterThanOrEqual(8);
    fbRenderer.sync([], [], [], [], emptyPainted, 0.016);
    for (const m of fbMeshes) {
      expect(m.visible).toBe(false);
      expect(m.count).toBe(0);
    }
    fbRenderer.sync(
      [],
      [],
      [{ id: 't1', numId: 1, kind: 'turret', ownerId: 'p1', team: 'crimson_talon', pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, health: 220, maxHealth: 220, online: true, powered: true, cooldown: 0, usesLeft: 0, targetId: null, active: true }],
      [],
      emptyPainted,
      0.016
    );
    expect(fbMeshes.filter((m) => m.visible).length).toBe(2);
    fbRenderer.dispose();
    expect(fbRenderer.group.parent).toBeNull();
  });
});
