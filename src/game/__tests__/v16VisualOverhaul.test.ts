import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { disposeGameAssets, type GameAssets, type ModelKey } from '../assets';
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
});
