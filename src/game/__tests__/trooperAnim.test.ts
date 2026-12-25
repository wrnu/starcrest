import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  bindTrooperRig,
  createTrooperAnimState,
  DEATH_COLLAPSE_DURATION,
  triggerTrooperHitFlinch,
  triggerTrooperRecoil,
  updateTrooperAnimation,
} from '../trooperAnim';

function buildMockTrooperRoot(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'TrooperRoot';

  const mk = (name: string, parent: THREE.Object3D, y = 0): THREE.Group => {
    const g = new THREE.Group();
    g.name = name;
    g.position.y = y;
    parent.add(g);
    return g;
  };

  const hips = mk('Hips', root, 0.96);
  const spine = mk('Spine', hips, 0.14);
  const chest = mk('Chest', spine, 0.24);
  const neck = mk('Neck', chest, 0.30);
  const head = mk('Head', neck, 0.09);

  const visorMat = new THREE.MeshStandardMaterial({ name: 'VisorGlow', emissiveIntensity: 2.2 });
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), visorMat);
  visor.name = 'HelmetVisor';
  head.add(visor);

  const commsMat = new THREE.MeshStandardMaterial({ name: 'CommsGlow', emissiveIntensity: 1.6 });
  const comms = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), commsMat);
  comms.name = 'CommsBeacon';
  head.add(comms);

  const jetpack = mk('Jetpack', chest, 0.08);
  mk('WingL', jetpack);
  mk('WingR', jetpack);
  mk('NozzleL', jetpack);
  mk('NozzleR', jetpack);

  const shL = mk('ShoulderL', chest);
  mk('ElbowL', shL);
  const shR = mk('ShoulderR', chest);
  const elR = mk('ElbowR', shR);
  mk('WeaponMount', elR);

  const hipL = mk('HipL', hips);
  const kneeL = mk('KneeL', hipL);
  mk('AnkleL', kneeL);

  const hipR = mk('HipR', hips);
  const kneeR = mk('KneeR', hipR);
  mk('AnkleR', kneeR);

  return root;
}

describe('Hard-surface 19-node trooper procedural animation engine (STARCREST-026)', () => {
  it('damps locomotion transitions smoothly without abrupt pose snaps and bends knees/ankles during ski carve', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(1, rig.hipsRestY);

    // Start in idle
    for (let i = 0; i < 20; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    const idleHipL = rig.hipL!.rotation.x;

    // Single frame transition to high-speed ski carve must be smoothly damped (no giant snap!)
    updateTrooperAnimation(rig, state, {
      alive: true, grounded: true, skiing: true, jetting: false,
      pos: { x: 0, y: 0, z: 0 }, vel: { x: 10, y: 0, z: -28 }, yaw: 0, pitch: 0,
    }, 1 / 60);
    expect(Math.abs(rig.hipL!.rotation.x - idleHipL)).toBeLessThan(0.18);

    // After 0.6s of skiing, trooper settles into deep athletic ski carve tuck
    for (let i = 0; i < 40; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: true, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 10, y: 0, z: -28 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    expect(rig.hipL!.rotation.x).toBeGreaterThan(0.32);
    expect(rig.kneeL!.rotation.x).toBeLessThan(-0.75);
    expect(rig.ankleL!.rotation.x).toBeGreaterThan(0.22);
    expect(Math.abs(rig.hips!.rotation.z)).toBeGreaterThan(0.10);
  });

  it('triggers spring-damped landing compression, recoil kick, hit-flinch, and speaking visor pulse', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(2, rig.hipsRestY);

    // Falling airborne frame
    updateTrooperAnimation(rig, state, {
      alive: true, grounded: false, skiing: false, jetting: false,
      pos: { x: 0, y: 4, z: 0 }, vel: { x: 0, y: -15, z: 0 }, yaw: 0, pitch: 0.3,
    }, 1 / 60);

    // Touchdown triggers landing squat compression
    updateTrooperAnimation(rig, state, {
      alive: true, grounded: true, skiing: false, jetting: false,
      pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0.3, voicePulse: 0.9,
    }, 1 / 60);
    expect(state.landingCompression).toBeGreaterThan(0.5);

    triggerTrooperRecoil(state, 0.9);
    triggerTrooperHitFlinch(state, 1, 0, 0.8);
    expect(state.recoilImpulse).toBeGreaterThan(0.8);
    expect(state.hitFlinch).toBeGreaterThan(0.7);

    for (let i = 0; i < 15; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0.35, voicePulse: 0.95,
      }, 1 / 60);
    }
    // Speaking visor & comms beacon boost emissive intensity cleanly
    expect(rig.visorMat!.emissiveIntensity).toBeGreaterThan(3.5);
    expect(rig.commsMat!.emissiveIntensity).toBeGreaterThan(3.5);
    // Jetpack wings flare during jetpack flight
    for (let i = 0; i < 30; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: false, skiing: false, jetting: true,
        pos: { x: 0, y: 10, z: 0 }, vel: { x: 0, y: 6, z: -14 }, yaw: 0, pitch: 0.2,
      }, 1 / 60);
    }
    expect(Math.abs(rig.wingL!.rotation.y)).toBeGreaterThan(0.28);
  });

  it('plays a 1.35s cinematic death collapse before hiding the trooper', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(3, rig.hipsRestY);

    // Alive initially
    expect(updateTrooperAnimation(rig, state, {
      alive: true, grounded: true, skiing: false, jetting: false,
      pos: { x: 5, y: 2, z: 5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0.5, pitch: 0,
    }, 1 / 60)).toBe(true);

    // Killed: stays visible and collapses downward toward ground level
    let visible = true;
    for (let i = 0; i < 40; i++) {
      visible = updateTrooperAnimation(rig, state, {
        alive: false, grounded: true, skiing: false, jetting: false,
        pos: { x: 5, y: 2, z: 5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0.5, pitch: 0,
      }, 0.02);
    }
    expect(visible).toBe(true);
    expect(rig.hips!.position.y).toBeLessThan(0.55);
    expect(rig.visorMat!.emissiveIntensity).toBeLessThan(0.6);

    // After DEATH_COLLAPSE_DURATION, returns false cleanly
    for (let i = 0; i < 40; i++) {
      visible = updateTrooperAnimation(rig, state, {
        alive: false, grounded: true, skiing: false, jetting: false,
        pos: { x: 5, y: 2, z: 5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0.5, pitch: 0,
      }, DEATH_COLLAPSE_DURATION / 20);
    }
    expect(visible).toBe(false);
  });
});
