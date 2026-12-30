import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MAP, type MapDefinition } from '../maps';
import {
  bindTrooperRig,
  CLASS_ANIM_PROFILE,
  createTrooperAnimState,
  DEATH_COLLAPSE_DURATION,
  triggerTrooperHitFlinch,
  triggerTrooperRecoil,
  updateTrooperAnimation,
} from '../trooperAnim';
import { MAX_NEARBY_BOT_LOD0, TROOPER_LOD1_DIST_SQ } from '../world';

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

  it('aligns the left support hand onto the weapon foregrip in idle/run and keeps the barrel level in ski tuck', () => {
    // Build rig with exact canonical glTF bone offsets from build_trooper.py BONE_SPECS
    const root = new THREE.Group();
    const mkPos = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
      const g = new THREE.Group();
      g.name = name;
      g.position.set(x, y, z);
      parent.add(g);
      return g;
    };
    const hips = mkPos('Hips', root, 0, 0.990, 0);
    const spine = mkPos('Spine', hips, 0, 0.130, 0);
    const chest = mkPos('Chest', spine, 0, 0.210, 0);
    const shL = mkPos('ShoulderL', chest, -0.215, 0.200, 0.010);
    const elL = mkPos('ElbowL', shL, -0.035, -0.280, 0.010);
    const palmL = mkPos('PalmL', elL, -0.015, -0.290, -0.035);
    const shR = mkPos('ShoulderR', chest, 0.215, 0.200, 0.010);
    const elR = mkPos('ElbowR', shR, 0.035, -0.280, 0.010);
    const wmBone = mkPos('WeaponMount', elR, 0.015, -0.290, -0.035);

    const weaponGroup = new THREE.Group();
    weaponGroup.position.set(0.0, 0.085, -0.05);
    weaponGroup.scale.setScalar(0.88);
    wmBone.add(weaponGroup);
    const foregrip = mkPos('Foregrip', weaponGroup, 0.0, -0.055, -0.26);

    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(1, rig.hipsRestY);

    // Settle into Idle tactical hold
    for (let i = 0; i < 60; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    root.updateMatrixWorld(true);
    const pL = new THREE.Vector3();
    const pF = new THREE.Vector3();
    palmL.getWorldPosition(pL);
    foregrip.getWorldPosition(pF);
    expect(pL.distanceTo(pF)).toBeLessThan(0.08);

    // Settle into deep forward-leaning ski tuck with pitch=0: weapon barrel must stay level!
    for (let i = 0; i < 60; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: true, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: -26 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    root.updateMatrixWorld(true);
    const barrelDir = new THREE.Vector3(0, 0, -1).applyQuaternion(
      weaponGroup.getWorldQuaternion(new THREE.Quaternion())
    );
    expect(Math.abs(barrelDir.y)).toBeLessThan(0.08);
    expect(barrelDir.z).toBeLessThan(-0.95);
  });
});


describe('STARCREST-159 Trooper Movement Animations Overhaul & 72m Animated LOD0 Budget', () => {
  it('raises animated LOD0 budget to 72m and 6 concurrent bots (5 in 3P)', () => {
    expect(TROOPER_LOD1_DIST_SQ).toBe(72 * 72);
    expect(MAX_NEARBY_BOT_LOD0).toBe(6);
  });

  it('reverses stridePhase when backpedaling, keeps torso balanced, and stops stride drift when idle', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(0, rig.hipsRestY);

    // Idle must produce ZERO stridePhase drift
    const idleStartPhase = state.stridePhase;
    for (let i = 0; i < 45; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    expect(state.stridePhase).toBeCloseTo(idleStartPhase, 6);

    // Forward run (yaw=0 -> fwd=(0,0,-1)) advances stridePhase positively
    for (let i = 0; i < 30; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: -9 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    const afterFwdPhase = state.stridePhase;
    expect(afterFwdPhase).toBeGreaterThan(idleStartPhase + 1.0);

    // Backpedal (vel.z = +6.5 -> fwdSpeed = -6.5) reverses stridePhase & keeps torso leaned slightly forward (not falling backward)
    for (let i = 0; i < 40; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 6.5 }, yaw: 0, pitch: 0,
      }, 1 / 60);
    }
    expect(state.stridePhase).toBeLessThan(afterFwdPhase - 0.5);
    expect(state.backpedalWeight).toBeGreaterThan(0.75);
    expect(rig.hips!.rotation.x).toBeLessThan(0);
    expect(rig.spine!.rotation.x).toBeLessThan(0);
  });

  it('twists pelvis toward travel direction on lateral strafe while upper body counter-rotates to preserve aim', () => {
    const runStrafe = (latVelX: number) => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      for (let i = 0; i < 45; i++) {
        updateTrooperAnimation(rig, state, {
          alive: true, grounded: true, skiing: false, jetting: false,
          pos: { x: 0, y: 0, z: 0 }, vel: { x: latVelX, y: 0, z: -1.5 }, yaw: 0, pitch: 0,
        }, 1 / 60);
      }
      return {
        hipsYaw: rig.hips!.rotation.y,
        upperYaw: rig.spine!.rotation.y + rig.chest!.rotation.y,
        netTorsoYaw: rig.hips!.rotation.y + rig.spine!.rotation.y + rig.chest!.rotation.y,
      };
    };

    const rightStrafe = runStrafe(8.0);
    const leftStrafe = runStrafe(-8.0);

    // Three.js: turning right = more negative Y; turning left = more positive Y
    expect(rightStrafe.hipsYaw).toBeLessThan(leftStrafe.hipsYaw - 0.35);
    // Upper body counter-rotates in opposite direction to hold weapon aim forward
    expect(rightStrafe.upperYaw).toBeGreaterThan(leftStrafe.upperYaw + 0.30);
    // Net chest world yaw remains tightly aligned between left & right strafe
    expect(Math.abs(rightStrafe.netTorsoYaw - leftStrafe.netTorsoYaw)).toBeLessThan(0.18);
  });

  it('triggers stationary turn-in-place foot-pivot without snapping on the first frame', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(0, rig.hipsRestY);

    // First frame at large initial yaw = 2.4 rad must NOT cause a 1-frame yawRate spike
    updateTrooperAnimation(rig, state, {
      alive: true, grounded: true, skiing: false, jetting: false,
      pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 2.4, pitch: 0,
    }, 1 / 60);
    expect(state.yawRate).toBe(0);
    expect(state.turnStepWeight).toBeLessThan(0.05);

    // Sustained stationary turning at 3.2 rad/s engages turnStepWeight & pivots boots
    let yaw = 2.4;
    let maxKneeLiftDiff = 0;
    for (let i = 0; i < 45; i++) {
      yaw += 3.2 / 60;
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: true, skiing: false, jetting: false,
        pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw, pitch: 0,
      }, 1 / 60);
      maxKneeLiftDiff = Math.max(
        maxKneeLiftDiff,
        Math.abs(rig.kneeL!.rotation.x - rig.kneeR!.rotation.x)
      );
    }
    expect(state.turnStepWeight).toBeGreaterThan(0.6);
    expect(Math.abs(state.turnStepPhase)).toBeGreaterThan(1.0);
    expect(maxKneeLiftDiff).toBeGreaterThan(0.12);
  });

  it('produces distinct airborne launch (vel.y=+12) vs fast-fall landing brace (vel.y=-14) leg poses', () => {
    const simAir = (vy: number) => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      for (let i = 0; i < 45; i++) {
        updateTrooperAnimation(rig, state, {
          alive: true, grounded: false, skiing: false, jetting: false,
          pos: { x: 0, y: 12, z: 0 }, vel: { x: 0, y: vy, z: -10 }, yaw: 0, pitch: 0,
        }, 1 / 60);
      }
      return {
        airPhase: state.airPhase,
        hipL: rig.hipL!.rotation.x,
        kneeL: rig.kneeL!.rotation.x,
        hipR: rig.hipR!.rotation.x,
        ankleR: rig.ankleR!.rotation.x,
      };
    };

    const launch = simAir(12);
    const fall = simAir(-14);

    expect(launch.airPhase).toBeGreaterThan(0.8);
    expect(fall.airPhase).toBeLessThan(-0.8);
    // Launch drives lead knee up high & trails rear leg; fall braces both legs down for touchdown
    expect(launch.hipL).toBeGreaterThan(fall.hipL + 0.2);
    expect(launch.kneeL).toBeLessThan(fall.kneeL - 0.3);
    expect(fall.hipR).toBeGreaterThan(launch.hipR + 0.25);
    expect(fall.ankleR).toBeGreaterThan(launch.ankleR + 0.3);
  });

  it('leans significantly further forward and sweeps legs aft during forward jet burn vs vertical hover', () => {
    const simJet = (fwdVel: number) => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      for (let i = 0; i < 50; i++) {
        updateTrooperAnimation(rig, state, {
          alive: true, grounded: false, skiing: false, jetting: true,
          pos: { x: 0, y: 16, z: 0 }, vel: { x: 0, y: 4, z: -fwdVel }, yaw: 0, pitch: 0,
        }, 1 / 60);
      }
      return {
        hipsPitch: rig.hips!.rotation.x,
        spinePitch: rig.spine!.rotation.x,
        hipL: rig.hipL!.rotation.x,
        hipR: rig.hipR!.rotation.x,
        wingSpread: state.wingSpread,
      };
    };

    const hover = simJet(0);
    const burn = simJet(28);

    // Forward jet burn leans much further forward (more negative X rotation) & sweeps legs aft
    expect(burn.hipsPitch).toBeLessThan(hover.hipsPitch - 0.22);
    expect(burn.spinePitch).toBeLessThan(hover.spinePitch - 0.10);
    expect(burn.hipL).toBeLessThan(hover.hipL - 0.25);
    expect(burn.hipR).toBeLessThan(hover.hipR - 0.20);
    expect(burn.wingSpread).toBeGreaterThan(0.45);
  });

  it('tucks deeper at 40 m/s skiing than 8 m/s and aligns pitch/roll to terrain slope normal', () => {
    const makeSlopeMap = (nx: number, ny: number, nz: number): MapDefinition => ({
      ...DEFAULT_MAP,
      getNormal: () => ({ x: nx, y: ny, z: nz }),
    });

    const simSki = (speed: number, map: MapDefinition) => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      for (let i = 0; i < 60; i++) {
        updateTrooperAnimation(
          rig,
          state,
          {
            alive: true, grounded: true, skiing: true, jetting: false,
            pos: { x: 0, y: 5, z: 0 }, vel: { x: 0, y: 0, z: -speed }, yaw: 0, pitch: 0,
          },
          1 / 60,
          map
        );
      }
      return {
        hipsY: rig.hips!.position.y,
        hipsPitch: rig.hips!.rotation.x,
        hipsRoll: rig.hips!.rotation.z,
        kneeL: rig.kneeL!.rotation.x,
        slopePitch: state.slopePitch,
      };
    };

    const flat = makeSlopeMap(0, 1, 0);
    const slowSki = simSki(8, flat);
    const fastSki = simSki(40, flat);

    // 40 m/s ski drops hips lower, leans torso deeper, and bends knees tighter than 8 m/s
    expect(fastSki.hipsY).toBeLessThan(slowSki.hipsY - 0.08);
    expect(fastSki.hipsPitch).toBeLessThan(slowSki.hipsPitch - 0.09);
    expect(fastSki.kneeL).toBeLessThan(slowSki.kneeL - 0.14);

    // Downhill slope (normal tilted toward -Z forward) pitches trooper nose-down vs uphill (+Z normal)
    const downhill = simSki(25, makeSlopeMap(0, 0.90, -0.43));
    const uphill = simSki(25, makeSlopeMap(0, 0.90, 0.43));
    expect(downhill.slopePitch).toBeLessThan(-0.15);
    expect(uphill.slopePitch).toBeGreaterThan(0.15);
    expect(downhill.hipsPitch).toBeLessThan(uphill.hipsPitch - 0.25);
  });

  it('differentiates armor class weight cadence (faster stride & shallower landing squat for light vs heavy)', () => {
    expect(CLASS_ANIM_PROFILE.light.strideRateMult).toBeGreaterThan(CLASS_ANIM_PROFILE.heavy.strideRateMult);
    expect(CLASS_ANIM_PROFILE.heavy.landSquatMult).toBeGreaterThan(CLASS_ANIM_PROFILE.light.landSquatMult);

    const simRun = (cls: 'light' | 'heavy') => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      for (let i = 0; i < 60; i++) {
        updateTrooperAnimation(rig, state, {
          alive: true, grounded: true, skiing: false, jetting: false,
          pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: -10 }, yaw: 0, pitch: 0,
          armorClass: cls,
        }, 1 / 60);
      }
      return state.stridePhase;
    };
    expect(simRun('light')).toBeGreaterThan(simRun('heavy') + 1.5);

    const simLanding = (cls: 'light' | 'heavy') => {
      const root = buildMockTrooperRoot();
      const rig = bindTrooperRig(root);
      const state = createTrooperAnimState(0, rig.hipsRestY);
      // Fall fast then touch down
      updateTrooperAnimation(rig, state, {
        alive: true, grounded: false, skiing: false, jetting: false,
        pos: { x: 0, y: 6, z: 0 }, vel: { x: 0, y: -16, z: 0 }, yaw: 0, pitch: 0,
        armorClass: cls,
      }, 1 / 60);
      let minHipsY = Infinity;
      for (let i = 0; i < 20; i++) {
        updateTrooperAnimation(rig, state, {
          alive: true, grounded: true, skiing: false, jetting: false,
          pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0,
          armorClass: cls,
        }, 1 / 60);
        minHipsY = Math.min(minHipsY, rig.hips!.position.y);
      }
      return minHipsY;
    };
    // Heavy armor absorbs touchdown with a noticeably deeper squat than Light armor
    expect(simLanding('heavy')).toBeLessThan(simLanding('light') - 0.04);
  });

  it('produces strictly finite joint angles across all states and extreme edge inputs (dt=0, yaw=±100)', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(0, rig.hipsRestY);
    const cases = [
      { dt: 0, yaw: 100, pitch: 0.2, grounded: true, skiing: false, jetting: false, vel: { x: 0, y: 0, z: 0 } },
      { dt: 0, yaw: -100, pitch: -0.5, grounded: false, skiing: false, jetting: true, vel: { x: 20, y: 15, z: -30 } },
      { dt: 1 / 60, yaw: -100, pitch: 0.9, grounded: true, skiing: true, jetting: false, vel: { x: -12, y: -8, z: 45 } },
      { dt: 1 / 60, yaw: 100, pitch: -0.9, grounded: false, skiing: false, jetting: false, vel: { x: 5, y: -25, z: 12 } },
      { dt: Number.NaN, yaw: Number.NaN, pitch: Number.NaN, grounded: true, skiing: false, jetting: false, vel: { x: Number.NaN, y: 0, z: 0 } },
    ];
    for (const c of cases) {
      updateTrooperAnimation(rig, state, {
        alive: true,
        grounded: c.grounded,
        skiing: c.skiing,
        jetting: c.jetting,
        pos: { x: 10, y: 5, z: -10 },
        vel: c.vel,
        yaw: c.yaw,
        pitch: c.pitch,
        armorClass: 'heavy',
      }, c.dt);
      const vals = [
        state.hipsY, state.hipsPitch, state.hipsYaw, state.hipsRoll,
        state.spinePitch, state.spineYaw, state.chestPitch, state.chestYaw,
        state.headPitch, state.headYaw, state.headRoll, state.wingSpread,
        state.hipLPitch, state.hipLRoll, state.kneeLPitch, state.ankleLPitch,
        state.hipRPitch, state.hipRRoll, state.kneeRPitch, state.ankleRPitch,
        state.yawRate, state.turnStepWeight, state.slopePitch, state.slopeRoll,
        state.airPhase, state.jetFwdNorm, state.skiSpeedNorm,
      ];
      for (const v of vals) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('tilts distant LOD1 troopers forward (+Y toward -Z) when pitchLean is positive', () => {
    const root = buildMockTrooperRoot();
    const rig = bindTrooperRig(root);
    const state = createTrooperAnimState(0, rig.hipsRestY);
    for (let i = 0; i < 30; i++) {
      updateTrooperAnimation(rig, state, {
        alive: true,
        grounded: true,
        skiing: false,
        jetting: false,
        pos: { x: 0, y: 0, z: -i * 0.35 },
        vel: { x: 0, y: 0, z: -22 },
        yaw: 0,
        pitch: 0,
        armorClass: 'light',
      }, 1 / 60);
    }
    expect(state.pitchLean).toBeGreaterThan(0.15);

    const xAxis = new THREE.Vector3(1, 0, 0);
    const lod1PitchQuat = new THREE.Quaternion().setFromAxisAngle(xAxis, -state.pitchLean * 0.45);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(lod1PitchQuat);
    // In Three.js (-Z forward), forward lean tilts +Y toward -Z
    expect(up.z).toBeLessThan(-0.05);
  });
});
