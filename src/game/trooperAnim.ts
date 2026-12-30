import * as THREE from 'three';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { sampleSupportSurface } from './physics';
import { forEachNearbyCylinder } from './spatialGrid';
import { getSurfaceType } from './surface';
import type { ArmorClassId, Vec3, WorldColliders } from './types';

export const DEATH_COLLAPSE_DURATION = 1.35;

// Module-level zero-allocation scratch math for root-space weapon alignment
const _qChain = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const _eTarget = new THREE.Euler(0, 0, 0, 'YXZ');

export interface ArmorClassAnimProfile {
  strideRateMult: number;
  strideAmpMult: number;
  bankMult: number;
  jointRateMult: number;
  landSquatMult: number;
  torsoSwayMult: number;
  bounceMult: number;
}

export const CLASS_ANIM_PROFILE: Record<ArmorClassId, ArmorClassAnimProfile> = {
  light: {
    strideRateMult: 1.12,
    strideAmpMult: 1.06,
    bankMult: 1.15,
    jointRateMult: 1.14,
    landSquatMult: 0.84,
    torsoSwayMult: 0.90,
    bounceMult: 1.10,
  },
  medium: {
    strideRateMult: 1.0,
    strideAmpMult: 1.0,
    bankMult: 1.0,
    jointRateMult: 1.0,
    landSquatMult: 1.0,
    torsoSwayMult: 1.0,
    bounceMult: 1.0,
  },
  heavy: {
    strideRateMult: 0.84,
    strideAmpMult: 0.88,
    bankMult: 0.82,
    jointRateMult: 0.78,
    landSquatMult: 1.32,
    torsoSwayMult: 1.24,
    bounceMult: 0.80,
  },
};

export interface TrooperRigNodes {
  hips: THREE.Object3D | null;
  spine: THREE.Object3D | null;
  chest: THREE.Object3D | null;
  neck: THREE.Object3D | null;
  head: THREE.Object3D | null;
  helmetVisor: THREE.Object3D | null;
  commsBeacon: THREE.Object3D | null;
  jetpack: THREE.Object3D | null;
  wingL: THREE.Object3D | null;
  wingR: THREE.Object3D | null;
  nozzleL: THREE.Object3D | null;
  nozzleR: THREE.Object3D | null;
  shoulderL: THREE.Object3D | null;
  elbowL: THREE.Object3D | null;
  shoulderR: THREE.Object3D | null;
  elbowR: THREE.Object3D | null;
  weaponMount: THREE.Object3D | null;
  hipL: THREE.Object3D | null;
  kneeL: THREE.Object3D | null;
  ankleL: THREE.Object3D | null;
  hipR: THREE.Object3D | null;
  kneeR: THREE.Object3D | null;
  ankleR: THREE.Object3D | null;
  hipsRestY: number;
  visorMat: THREE.MeshStandardMaterial | null;
  commsMat: THREE.MeshStandardMaterial | null;
}

export interface TrooperAnimState {
  // Smoothly damped locomotion blend weights (sum to ~1)
  wIdle: number;
  wRun: number;
  wSki: number;
  wJet: number;
  wAir: number;

  // Continuous kinematic phases & damped orientation
  stridePhase: number;
  breathPhase: number;
  bankAngle: number;
  pitchLean: number;
  aimPitch: number;
  headScanYaw: number;
  headScanTimer: number;
  headScanTarget: number;

  // v19.3b directional locomotion, yaw-rate inertia, terrain slope & 3-phase air/jet tracking
  prevYaw: number;
  yawInitialized: boolean;
  yawRate: number;
  turnStepPhase: number;
  turnStepWeight: number;
  slopePitch: number;
  slopeRoll: number;
  velYFiltered: number;
  accelY: number;
  strafeRatio: number;
  backpedalWeight: number;
  skiSpeedNorm: number;
  jetFwdNorm: number;
  airPhase: number;

  // Dynamic impulse layers
  landingCompression: number;
  landingVel: number;
  recoilImpulse: number;
  hitFlinch: number;
  hitDirX: number;
  hitDirZ: number;
  celebrateTimer: number;
  voicePulse: number;

  // Edge detection & momentum-preserving ragdoll / death tumble
  wasGrounded: boolean;
  lastVelY: number;
  wasAlive: boolean;
  deathTimer: number;
  deathDuration: number;
  deathDirYaw: number;
  deathPos: Vec3;
  deathVel: Vec3;
  deathRot: Vec3;
  deathAngVel: Vec3;
  deathBounces: number;
  deathSettled: boolean;
  lastDeathBounceSpeed: number;

  // Smoothed joint angles (prevents any snap on state transitions)
  hipsY: number;
  hipsPitch: number;
  hipsYaw: number;
  hipsRoll: number;
  spinePitch: number;
  spineYaw: number;
  chestPitch: number;
  chestYaw: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  wingSpread: number;
  shLPitch: number;
  shLRoll: number;
  shLYaw: number;
  elLPitch: number;
  shRPitch: number;
  shRYaw: number;
  shRRoll: number;
  elRPitch: number;
  wmPitch: number;
  wmYaw: number;
  hipLPitch: number;
  hipLRoll: number;
  kneeLPitch: number;
  ankleLPitch: number;
  hipRPitch: number;
  hipRRoll: number;
  kneeRPitch: number;
  ankleRPitch: number;
}

export interface TrooperAnimInput {
  alive: boolean;
  grounded: boolean;
  skiing: boolean;
  jetting: boolean;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  voicePulse?: number;
  ridingVehicle?: boolean;
  armorClass?: ArmorClassId;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  const t = 1 - Math.exp(-lambda * dt);
  return current + (target - current) * t;
}

function wrapAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  const twoPi = Math.PI * 2;
  return ((((a + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

export function bindTrooperRig(root: THREE.Object3D): TrooperRigNodes {
  const hips = root.getObjectByName('Hips') ?? root.getObjectByName('Torso') ?? null;
  let visorMat: THREE.MeshStandardMaterial | null = null;
  let commsMat: THREE.MeshStandardMaterial | null = null;

  // Clone per-actor emissive visor & comms materials so speaking pulses affect ONLY this trooper
  const cloneSpecialMat = (mat: THREE.Material): THREE.Material => {
    if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
    const lower = (mat.name || '').toLowerCase();
    if (lower.includes('visorglow')) {
      if (!visorMat) visorMat = mat.clone();
      return visorMat;
    }
    if (lower.includes('commsglow')) {
      if (!commsMat) commsMat = mat.clone();
      return commsMat;
    }
    return mat;
  };
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(cloneSpecialMat);
    } else if (obj.material) {
      obj.material = cloneSpecialMat(obj.material);
    }
  });

  return {
    hips,
    spine: root.getObjectByName('Spine') ?? null,
    chest: root.getObjectByName('Chest') ?? null,
    neck: root.getObjectByName('Neck') ?? null,
    head: root.getObjectByName('Head') ?? null,
    helmetVisor: root.getObjectByName('HelmetVisor') ?? null,
    commsBeacon: root.getObjectByName('CommsBeacon') ?? null,
    jetpack: root.getObjectByName('Jetpack') ?? null,
    wingL: root.getObjectByName('WingL') ?? null,
    wingR: root.getObjectByName('WingR') ?? null,
    nozzleL: root.getObjectByName('NozzleL') ?? null,
    nozzleR: root.getObjectByName('NozzleR') ?? null,
    shoulderL: root.getObjectByName('ShoulderL') ?? root.getObjectByName('LeftArm') ?? null,
    elbowL: root.getObjectByName('ElbowL') ?? null,
    shoulderR: root.getObjectByName('ShoulderR') ?? root.getObjectByName('RightArm') ?? null,
    elbowR: root.getObjectByName('ElbowR') ?? null,
    weaponMount: root.getObjectByName('WeaponMount') ?? null,
    hipL: root.getObjectByName('HipL') ?? root.getObjectByName('LeftLeg') ?? null,
    kneeL: root.getObjectByName('KneeL') ?? null,
    ankleL: root.getObjectByName('AnkleL') ?? null,
    hipR: root.getObjectByName('HipR') ?? root.getObjectByName('RightLeg') ?? null,
    kneeR: root.getObjectByName('KneeR') ?? null,
    ankleR: root.getObjectByName('AnkleR') ?? null,
    hipsRestY: hips ? hips.position.y : 0.96,
    visorMat,
    commsMat,
  };
}

export function createTrooperAnimState(seed = 0, hipsRestY = 0.96): TrooperAnimState {
  return {
    wIdle: 1,
    wRun: 0,
    wSki: 0,
    wJet: 0,
    wAir: 0,
    stridePhase: seed * 1.37,
    breathPhase: seed * 2.13,
    bankAngle: 0,
    pitchLean: 0,
    aimPitch: 0,
    headScanYaw: 0,
    headScanTimer: 1.2 + (seed % 3) * 0.7,
    headScanTarget: 0,
    prevYaw: 0,
    yawInitialized: false,
    yawRate: 0,
    turnStepPhase: 0,
    turnStepWeight: 0,
    slopePitch: 0,
    slopeRoll: 0,
    velYFiltered: 0,
    accelY: 0,
    strafeRatio: 0,
    backpedalWeight: 0,
    skiSpeedNorm: 0,
    jetFwdNorm: 0,
    airPhase: 0,
    landingCompression: 0,
    landingVel: 0,
    recoilImpulse: 0,
    hitFlinch: 0,
    hitDirX: 0,
    hitDirZ: 1,
    celebrateTimer: 0,
    voicePulse: 0,
    wasGrounded: true,
    lastVelY: 0,
    wasAlive: true,
    deathTimer: 0,
    deathDuration: DEATH_COLLAPSE_DURATION,
    deathDirYaw: 0,
    deathPos: { x: 0, y: 0, z: 0 },
    deathVel: { x: 0, y: 0, z: 0 },
    deathRot: { x: 0, y: 0, z: 0 },
    deathAngVel: { x: 0, y: 0, z: 0 },
    deathBounces: 0,
    deathSettled: false,
    lastDeathBounceSpeed: 0,
    hipsY: hipsRestY,
    hipsPitch: 0,
    hipsYaw: 0,
    hipsRoll: 0,
    spinePitch: -0.05,
    spineYaw: 0,
    chestPitch: -0.04,
    chestYaw: 0,
    headPitch: 0,
    headYaw: 0,
    headRoll: 0,
    wingSpread: 0,
    shLPitch: 0.70,
    shLRoll: -0.35,
    shLYaw: -0.58,
    elLPitch: 0.73,
    shRPitch: 0.24,
    shRYaw: 0.56,
    shRRoll: -0.06,
    elRPitch: 1.32,
    wmPitch: 0,
    wmYaw: 0.36,
    hipLPitch: 0.10,
    hipLRoll: -0.05,
    kneeLPitch: -0.18,
    ankleLPitch: 0.08,
    hipRPitch: -0.08,
    hipRRoll: 0.05,
    kneeRPitch: -0.14,
    ankleRPitch: 0.06,
  };
}

export function triggerTrooperRecoil(state: TrooperAnimState, strength = 0.85): void {
  state.recoilImpulse = clamp(Math.max(state.recoilImpulse, strength), 0, 1);
}

export function triggerTrooperHitFlinch(
  state: TrooperAnimState,
  dirX: number,
  dirZ: number,
  strength = 0.85
): void {
  const len = Math.hypot(dirX, dirZ);
  if (len > 1e-4) {
    state.hitDirX = dirX / len;
    state.hitDirZ = dirZ / len;
  }
  state.hitFlinch = clamp(Math.max(state.hitFlinch, strength), 0, 1);
}

export function triggerTrooperCelebrate(state: TrooperAnimState): void {
  state.celebrateTimer = 1.4;
}

/**
 * Updates damped multi-layer kinematic pose synthesis for one articulated 19-node exo-trooper.
 * Returns `true` if the trooper should remain visible (alive OR still playing cinematic death collapse).
 */

export interface DeathTumbleStepResult {
  bounced: boolean;
  impactSpeed: number;
  pos: Vec3;
}

/**
 * Pure deterministic momentum-preserving ragdoll / death tumble physics (STARCREST-089).
 * Carries high-speed ski/jet/blast velocity into terrain/collider bounces, downhill slope
 * skidding, and angular cartwheeling, while keeping stationary deaths as a clean collapse.
 */
export function stepDeathTumble(
  state: TrooperAnimState,
  dtRaw: number,
  map: MapDefinition = DEFAULT_MAP,
  colliders?: WorldColliders
): DeathTumbleStepResult {
  const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.08);
  state.lastDeathBounceSpeed = 0;
  if (dt <= 0) {
    return { bounced: false, impactSpeed: 0, pos: { ...state.deathPos } };
  }

  // Sanitize any non-finite inputs
  if (!Number.isFinite(state.deathPos.x)) state.deathPos.x = 0;
  if (!Number.isFinite(state.deathPos.y)) state.deathPos.y = map.getHeight(0, 0) + 0.3;
  if (!Number.isFinite(state.deathPos.z)) state.deathPos.z = 0;
  if (!Number.isFinite(state.deathVel.x)) state.deathVel.x = 0;
  if (!Number.isFinite(state.deathVel.y)) state.deathVel.y = 0;
  if (!Number.isFinite(state.deathVel.z)) state.deathVel.z = 0;

  let bounced = false;
  let impactSpeed = 0;

  if (!state.deathSettled) {
    const airDrag = Math.exp(-0.12 * dt);
    state.deathVel.x *= airDrag;
    state.deathVel.z *= airDrag;
    state.deathVel.y -= 19.6 * dt;

    state.deathPos.x += state.deathVel.x * dt;
    state.deathPos.y += state.deathVel.y * dt;
    state.deathPos.z += state.deathVel.z * dt;

    state.deathRot.x += state.deathAngVel.x * dt;
    state.deathRot.y += state.deathAngVel.y * dt;
    state.deathRot.z += state.deathAngVel.z * dt;

    // Horizontal wall/box pushout against solid structure colliders (excluding team gates)
    if (colliders) {
      const r = 0.55;
      for (let i = 0; i < colliders.boxes.length; i++) {
        const box = colliders.boxes[i];
        if (box.teamGate) continue;
        if (
          state.deathPos.x + r > box.minX &&
          state.deathPos.x - r < box.maxX &&
          state.deathPos.y + 0.9 > box.minY &&
          state.deathPos.y < box.maxY &&
          state.deathPos.z + r > box.minZ &&
          state.deathPos.z - r < box.maxZ
        ) {
          const penL = state.deathPos.x + r - box.minX;
          const penR = box.maxX - (state.deathPos.x - r);
          const penF = state.deathPos.z + r - box.minZ;
          const penB = box.maxZ - (state.deathPos.z - r);
          const penT = box.maxY - state.deathPos.y;
          const minPen = Math.min(penL, penR, penF, penB, penT);
          if (minPen === penT) {
            state.deathPos.y = box.maxY + 0.05;
            if (state.deathVel.y < -2.2) {
              impactSpeed = Math.max(impactSpeed, -state.deathVel.y);
              state.deathVel.y = -state.deathVel.y * 0.42;
              bounced = true;
            } else if (state.deathVel.y < 0) {
              state.deathVel.y = 0;
            }
          } else if (minPen === penL) {
            state.deathPos.x = box.minX - r - 0.02;
            if (state.deathVel.x > 0) {
              impactSpeed = Math.max(impactSpeed, state.deathVel.x);
              state.deathVel.x *= -0.45;
              bounced = true;
            }
          } else if (minPen === penR) {
            state.deathPos.x = box.maxX + r + 0.02;
            if (state.deathVel.x < 0) {
              impactSpeed = Math.max(impactSpeed, -state.deathVel.x);
              state.deathVel.x *= -0.45;
              bounced = true;
            }
          } else if (minPen === penF) {
            state.deathPos.z = box.minZ - r - 0.02;
            if (state.deathVel.z > 0) {
              impactSpeed = Math.max(impactSpeed, state.deathVel.z);
              state.deathVel.z *= -0.45;
              bounced = true;
            }
          } else {
            state.deathPos.z = box.maxZ + r + 0.02;
            if (state.deathVel.z < 0) {
              impactSpeed = Math.max(impactSpeed, -state.deathVel.z);
              state.deathVel.z *= -0.45;
              bounced = true;
            }
          }
        }
      }

      // Solid cylinder pushout for tumbling ragdoll against rocks, tree trunks & beacons
      forEachNearbyCylinder(colliders, state.deathPos.x, state.deathPos.z, r, (c) => {
        if (state.deathPos.y + 0.9 <= c.minY || state.deathPos.y >= c.maxY) return;
        const dx = state.deathPos.x - c.x;
        const dz = state.deathPos.z - c.z;
        const sumR = c.radius + r;
        const distSq = dx * dx + dz * dz;
        if (distSq >= sumR * sumR) return;
        if (state.deathPos.y >= c.maxY - 0.35 && state.deathVel.y <= 0) {
          state.deathPos.y = c.maxY + 0.05;
          if (state.deathVel.y < -2.2) {
            impactSpeed = Math.max(impactSpeed, -state.deathVel.y);
            state.deathVel.y = -state.deathVel.y * 0.42;
            bounced = true;
          } else {
            state.deathVel.y = 0;
          }
        } else {
          const dist = Math.sqrt(distSq);
          const nx = dist > 1e-5 ? dx / dist : 1;
          const nz = dist > 1e-5 ? dz / dist : 0;
          state.deathPos.x = c.x + nx * (sumR + 0.02);
          state.deathPos.z = c.z + nz * (sumR + 0.02);
          const vn = -(state.deathVel.x * nx + state.deathVel.z * nz);
          if (vn > 0) {
            impactSpeed = Math.max(impactSpeed, vn);
            state.deathVel.x += 1.45 * vn * nx;
            state.deathVel.z += 1.45 * vn * nz;
            bounced = true;
          }
        }
      });
    }

    // Hard map boundary clamp
    const bound = map.hardBoundary - 1.0;
    if (Math.abs(state.deathPos.x) > bound) {
      state.deathPos.x = Math.sign(state.deathPos.x) * bound;
      state.deathVel.x *= -0.35;
    }
    if (Math.abs(state.deathPos.z) > bound) {
      state.deathPos.z = Math.sign(state.deathPos.z) * bound;
      state.deathVel.z *= -0.35;
    }

    // Terrain & support surface contact, bounce, and downhill slope skid
    const support = colliders
      ? sampleSupportSurface(
          state.deathPos.x,
          state.deathPos.y + 0.45,
          state.deathPos.z,
          colliders,
          null,
          undefined,
          map
        )
      : {
          y: map.getHeight(state.deathPos.x, state.deathPos.z),
          normal: map.getNormal(state.deathPos.x, state.deathPos.z),
        };
    const n = support.normal;
    const minY = support.y + 0.28;
    if (state.deathPos.y <= minY) {
      state.deathPos.y = minY;
      const vn = state.deathVel.x * n.x + state.deathVel.y * n.y + state.deathVel.z * n.z;
      const surface = colliders
        ? getSurfaceType(state.deathPos, colliders, map)
        : map.getSurfaceType(state.deathPos.x, state.deathPos.z, state.deathPos.y);
      const restitution = surface === 'rock' || surface === 'metal' ? 0.46 : 0.36;

      if (vn < -2.2) {
        const imp = -vn;
        impactSpeed = Math.max(impactSpeed, imp);
        bounced = true;
        state.deathBounces += 1;

        // Reflect normal velocity and apply tangential skid friction (0.58)
        const vtx = state.deathVel.x - vn * n.x;
        const vty = state.deathVel.y - vn * n.y;
        const vtz = state.deathVel.z - vn * n.z;
        const bounceN = imp * restitution;
        state.deathVel.x = vtx * 0.58 + n.x * bounceN;
        state.deathVel.y = vty * 0.58 + n.y * bounceN;
        state.deathVel.z = vtz * 0.58 + n.z * bounceN;

        state.deathAngVel.x *= 0.65;
        state.deathAngVel.y *= 0.65;
        state.deathAngVel.z *= 0.65;
      } else {
        // Project onto surface plane & apply downhill slope sliding or settle friction
        if (vn < 0) {
          state.deathVel.x -= vn * n.x;
          state.deathVel.y -= vn * n.y;
          state.deathVel.z -= vn * n.z;
        }
        const speed = Math.hypot(state.deathVel.x, state.deathVel.y, state.deathVel.z);
        const steepSlope = n.y < 0.92;
        if (steepSlope && speed > 1.5) {
          // Downhill gravity component along slope + low ski-ragdoll friction (0.22)
          const gDotN = -19.6 * n.y;
          state.deathVel.x += (0 - gDotN * n.x) * dt;
          state.deathVel.y += (-19.6 - gDotN * n.y) * dt;
          state.deathVel.z += (0 - gDotN * n.z) * dt;
          const skidDamp = Math.exp(-0.22 * dt * 4.0);
          state.deathVel.x *= skidDamp;
          state.deathVel.y *= skidDamp;
          state.deathVel.z *= skidDamp;
          state.deathAngVel.x *= Math.exp(-2.8 * dt);
          state.deathAngVel.y *= Math.exp(-2.8 * dt);
          state.deathAngVel.z *= Math.exp(-2.8 * dt);
        } else {
          const groundFriction = Math.exp(-5.5 * dt);
          state.deathVel.x *= groundFriction;
          state.deathVel.y *= groundFriction;
          state.deathVel.z *= groundFriction;
          state.deathAngVel.x *= Math.exp(-6.5 * dt);
          state.deathAngVel.y *= Math.exp(-6.5 * dt);
          state.deathAngVel.z *= Math.exp(-6.5 * dt);
          if (speed < 0.45 && n.y >= 0.92) {
            state.deathVel.x = 0;
            state.deathVel.y = 0;
            state.deathVel.z = 0;
            state.deathAngVel.x = 0;
            state.deathAngVel.y = 0;
            state.deathAngVel.z = 0;
            state.deathSettled = true;
          }
        }
      }
    }
  }

  state.lastDeathBounceSpeed = bounced ? impactSpeed : 0;
  return { bounced, impactSpeed, pos: { ...state.deathPos } };
}

export function updateTrooperAnimation(
  rig: TrooperRigNodes,
  state: TrooperAnimState,
  input: TrooperAnimInput,
  dtRaw: number,
  map: MapDefinition = DEFAULT_MAP,
  colliders?: WorldColliders
): boolean {
  const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.08);
  const restY = rig.hipsRestY;

  // Handle alive -> dead transition (momentum-preserving ragdoll / death tumble!)
  if (state.wasAlive && !input.alive) {
    state.wasAlive = false;
    state.deathTimer = 0.001;
    state.deathDirYaw = input.yaw;
    state.deathPos.x = input.pos.x;
    state.deathPos.y = input.pos.y;
    state.deathPos.z = input.pos.z;
    const speed = Math.hypot(input.vel.x, input.vel.y, input.vel.z);
    state.deathVel.x = Number.isFinite(input.vel.x) ? input.vel.x : 0;
    state.deathVel.y = (Number.isFinite(input.vel.y) ? input.vel.y : 0) + (speed > 12 ? 2.4 : 0.6);
    state.deathVel.z = Number.isFinite(input.vel.z) ? input.vel.z : 0;
    state.deathDuration = clamp(DEATH_COLLAPSE_DURATION + speed * 0.032, DEATH_COLLAPSE_DURATION, 3.2);
    state.deathRot.x = 0;
    state.deathRot.y = 0;
    state.deathRot.z = 0;
    state.deathBounces = 0;
    state.deathSettled = false;
    state.lastDeathBounceSpeed = 0;
    if (speed >= 5.0) {
      const spinScale = clamp((speed - 4.0) / 56.0, 0.15, 1.35);
      const dirSign = Math.sin(input.yaw * 1.7) >= 0 ? 1 : -1;
      state.deathAngVel.x = 5.5 * spinScale;
      state.deathAngVel.y = 2.1 * spinScale * dirSign;
      state.deathAngVel.z = 3.2 * spinScale * -dirSign;
    } else {
      state.deathAngVel.x = 0;
      state.deathAngVel.y = 0;
      state.deathAngVel.z = 0;
    }
    state.voicePulse = 0;
  } else if (!state.wasAlive && input.alive) {
    // Respawn: reset cleanly to athletic ready pose
    state.wasAlive = true;
    state.deathTimer = 0;
    state.deathDuration = DEATH_COLLAPSE_DURATION;
    state.deathBounces = 0;
    state.deathSettled = false;
    state.lastDeathBounceSpeed = 0;
    state.landingCompression = 0;
    state.landingVel = 0;
    state.hitFlinch = 0;
    state.recoilImpulse = 0;
    state.hipsY = restY;
    state.hipsPitch = 0;
    state.hipsYaw = 0;
    state.hipsRoll = 0;
    state.yawInitialized = false;
    state.yawRate = 0;
    state.turnStepPhase = 0;
    state.turnStepWeight = 0;
    state.slopePitch = 0;
    state.slopeRoll = 0;
    state.velYFiltered = 0;
    state.accelY = 0;
    state.strafeRatio = 0;
    state.backpedalWeight = 0;
    state.skiSpeedNorm = 0;
    state.jetFwdNorm = 0;
    state.airPhase = 0;
  }

  // Momentum-Preserving Death Tumble (1.35s stationary -> up to 3.2s high-speed ragdoll)
  if (!input.alive) {
    const dur = Math.max(DEATH_COLLAPSE_DURATION, state.deathDuration);
    if (state.deathTimer <= 0 || state.deathTimer >= dur) {
      return false;
    }
    state.deathTimer = Math.min(dur, state.deathTimer + dt);
    const p = clamp(state.deathTimer / dur, 0, 1);
    const tumble = stepDeathTumble(state, dt, map, colliders);
    const curSpeed = Math.hypot(state.deathVel.x, state.deathVel.y, state.deathVel.z);
    const angSpeed = Math.hypot(state.deathAngVel.x, state.deathAngVel.y, state.deathAngVel.z);
    const isHighSpeedTumble = state.deathDuration > DEATH_COLLAPSE_DURATION + 0.16;

    if (isHighSpeedTumble) {
      const flailAmp = clamp((curSpeed / 38.0) + (angSpeed / 8.0), 0, 1.2);
      const bounceJolt = tumble.bounced ? clamp(tumble.impactSpeed / 16.0, 0.25, 1.0) : 0;
      const tPh = state.deathTimer * (5.5 + flailAmp * 4.5);
      const settleBlend = state.deathSettled ? clamp((p - 0.55) / 0.45, 0, 1) : 0;

      const targetHipsY = state.deathSettled ? 0.24 : 0.44 + Math.abs(Math.sin(state.deathRot.x)) * 0.22;
      state.hipsY = damp(state.hipsY, targetHipsY, 12, dt);
      state.hipsPitch = state.deathRot.x * (1 - settleBlend) + 1.48 * settleBlend;
      state.hipsYaw = state.deathRot.y * (1 - settleBlend) + 0.35 * settleBlend;
      state.hipsRoll = state.deathRot.z * (1 - settleBlend) + 0.32 * settleBlend;

      state.spinePitch = Math.sin(tPh) * 0.34 * flailAmp + bounceJolt * 0.35;
      state.chestPitch = Math.cos(tPh * 1.15) * 0.28 * flailAmp;
      state.headPitch = -0.3 + Math.sin(tPh * 1.4) * 0.42 * flailAmp;
      state.headRoll = Math.cos(tPh * 1.2) * 0.48 * flailAmp + 0.28 * settleBlend;
      state.hipLPitch = Math.sin(tPh) * 0.82 * flailAmp - 0.18 * settleBlend;
      state.kneeLPitch = -0.45 - Math.abs(Math.cos(tPh)) * 0.95 * flailAmp;
      state.hipRPitch = Math.sin(tPh + 2.3) * 0.82 * flailAmp + 0.14 * settleBlend;
      state.kneeRPitch = -0.40 - Math.abs(Math.sin(tPh + 1.1)) * 0.92 * flailAmp;
      state.shLPitch = -0.35 + Math.cos(tPh * 1.1) * 1.15 * flailAmp;
      state.shLRoll = -0.78 - Math.sin(tPh) * 0.52 * flailAmp;
      state.elLPitch = 0.45 + Math.abs(Math.sin(tPh * 1.3)) * 0.65 * flailAmp;
      state.shRPitch = -0.25 + Math.sin(tPh * 1.2 + 1.4) * 1.12 * flailAmp;
      state.shRRoll = 0.72 + Math.cos(tPh) * 0.52 * flailAmp;
      state.elRPitch = 0.45 + Math.abs(Math.cos(tPh * 1.25)) * 0.65 * flailAmp;
      state.wingSpread = damp(state.wingSpread, 0, 8, dt);
    } else {
      // Stationary / low-speed collapse (< 5 m/s)
      const buckle = Math.sin(clamp(p / 0.35, 0, 1) * Math.PI * 0.5);
      const fall = clamp((p - 0.16) / 0.72, 0, 1);
      const fallEase = fall * fall * (3 - 2 * fall);

      state.hipsY = restY - buckle * 0.16 - fallEase * (restY - 0.22);
      state.hipsPitch = -buckle * 0.22 + fallEase * 1.42;
      state.hipsRoll = fallEase * 0.42;
      state.hipsYaw = fallEase * 0.35;
      state.spinePitch = buckle * 0.28 - fallEase * 0.15;
      state.chestPitch = buckle * 0.22;
      state.headPitch = -0.35 * fallEase;
      state.headRoll = 0.38 * fallEase;
      state.hipLPitch = 0.45 * buckle - 0.25 * fallEase;
      state.kneeLPitch = -0.95 * buckle + 0.55 * fallEase;
      state.hipRPitch = 0.25 * buckle + 0.15 * fallEase;
      state.kneeRPitch = -0.75 * buckle + 0.40 * fallEase;
      state.shLPitch = 0.30 - 0.65 * fallEase;
      state.shLRoll = -0.25 - 0.68 * fallEase;
      state.shRPitch = 0.45 - 0.55 * fallEase;
      state.shRRoll = 0.15 + 0.62 * fallEase;
      state.wingSpread = damp(state.wingSpread, 0, 8, dt);
    }

    applyRigTransforms(rig, state, 0, true, p);
    return state.deathTimer < dur;
  }

  // --- ALIVE MULTI-LAYER PROCEDURAL ANIMATION (v19.3b STARCREST-159) ---
  const profile =
    CLASS_ANIM_PROFILE[input.armorClass ?? 'medium'] ?? CLASS_ANIM_PROFILE.medium;
  const posX = Number.isFinite(input.pos.x) ? input.pos.x : 0;
  const posZ = Number.isFinite(input.pos.z) ? input.pos.z : 0;
  const vx = Number.isFinite(input.vel.x) ? input.vel.x : 0;
  const vy = Number.isFinite(input.vel.y) ? input.vel.y : 0;
  const vz = Number.isFinite(input.vel.z) ? input.vel.z : 0;
  const yaw = wrapAngle(input.yaw);
  const pitch = Number.isFinite(input.pitch) ? input.pitch : 0;

  const horizSpeed = Math.hypot(vx, vz);
  const fwdX = -Math.sin(yaw);
  const fwdZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const fwdSpeed = vx * fwdX + vz * fwdZ;
  const lateralSpeed = vx * rightX + vz * rightZ;

  // Yaw-rate inertia (shortest-arc, guarded on first frame after spawn/respawn)
  if (!state.yawInitialized) {
    state.prevYaw = yaw;
    state.yawInitialized = true;
    state.yawRate = 0;
  } else if (dt > 0) {
    const dYaw = wrapAngle(yaw - state.prevYaw);
    state.prevYaw = yaw;
    const rawYawRate = clamp(dYaw / Math.max(dt, 0.004), -8.0, 8.0);
    state.yawRate = damp(state.yawRate, rawYawRate, 10.0, dt);
  }

  // Vertical acceleration tracking for alpine ski G-force compression
  if (dt > 0) {
    const prevVelY = state.velYFiltered;
    state.velYFiltered = damp(state.velYFiltered, vy, 12.0, dt);
    const rawAccelY = clamp((state.velYFiltered - prevVelY) / Math.max(dt, 0.004), -45.0, 45.0);
    state.accelY = damp(state.accelY, rawAccelY, 8.0, dt);
  }

  // Touchdown detection -> spring-damped landing squat impulse
  if (!input.ridingVehicle && !state.wasGrounded && input.grounded && state.lastVelY < -4.0) {
    const impact = clamp(Math.abs(state.lastVelY) / 18.0, 0.25, 1.0);
    state.landingCompression = Math.max(state.landingCompression, impact);
    state.landingVel = 0;
  }
  state.wasGrounded = input.grounded;
  state.lastVelY = vy;

  // Critically-damped spring rebound for landing squat
  if (state.landingCompression > 0.001 || Math.abs(state.landingVel) > 0.001) {
    const springK = 54.0;
    const damping = 11.5;
    const accel = -springK * state.landingCompression - damping * state.landingVel;
    state.landingVel += accel * dt;
    state.landingCompression = clamp(state.landingCompression + state.landingVel * dt, -0.12, 1.0);
    if (Math.abs(state.landingCompression) < 0.002 && Math.abs(state.landingVel) < 0.01) {
      state.landingCompression = 0;
      state.landingVel = 0;
    }
  }

  // Decay impulse layers smoothly
  state.recoilImpulse = Math.max(0, state.recoilImpulse - dt * 6.8);
  state.hitFlinch = Math.max(0, state.hitFlinch - dt * 4.2);
  state.celebrateTimer = Math.max(0, state.celebrateTimer - dt);
  state.voicePulse = damp(state.voicePulse, clamp(input.voicePulse ?? 0, 0, 1), 16, dt);

  // Target locomotion state weights (exclusive targets, smoothly blended!)
  let tIdle = 0;
  let tRun = 0;
  let tSki = 0;
  let tJet = 0;
  let tAir = 0;
  if (input.ridingVehicle) {
    // Braced combat crouch on LPC/HPC side skids & gunwales (feet planted, knees bent)
    tSki = 0.65;
    tIdle = 0.35;
  } else if (input.jetting) {
    tJet = 1;
  } else if (input.skiing && horizSpeed > 5.0) {
    tSki = 1;
  } else if (!input.grounded) {
    tAir = 1;
  } else if (horizSpeed > 0.8) {
    tRun = clamp((horizSpeed - 0.8) / 4.5, 0, 1);
    tIdle = 1 - tRun;
  } else {
    tIdle = 1;
  }

  const blendSpeed = 10.5;
  state.wIdle = damp(state.wIdle, tIdle, blendSpeed, dt);
  state.wRun = damp(state.wRun, tRun, blendSpeed, dt);
  state.wSki = damp(state.wSki, tSki, blendSpeed, dt);
  state.wJet = damp(state.wJet, tJet, blendSpeed, dt);
  state.wAir = damp(state.wAir, tAir, blendSpeed, dt);
  const wSum = Math.max(0.0001, state.wIdle + state.wRun + state.wSki + state.wJet + state.wAir);
  const wI = state.wIdle / wSum;
  const wR = state.wRun / wSum;
  const wS = state.wSki / wSum;
  const wJ = state.wJet / wSum;
  const wA = state.wAir / wSum;

  // Advance continuous phases (zero stride drift when idle; reverses cleanly on backpedal!)
  state.breathPhase += dt * 2.15;
  const speedNorm = clamp((horizSpeed - 0.35) / 8.5, 0.16, 1.0);
  const strideRate = clamp(horizSpeed * 0.92, 4.2, 13.5) * profile.strideRateMult;
  const strideDir = fwdSpeed < -0.55 ? -1 : 1;
  state.stridePhase += dt * strideRate * wR * strideDir;

  // Backpedal & lateral strafe continuous weights
  const tgtBackpedal =
    wR > 0.05 && fwdSpeed < -0.5 ? clamp((-fwdSpeed - 0.5) / 3.5, 0, 1) : 0;
  state.backpedalWeight = damp(state.backpedalWeight, tgtBackpedal, 10.0, dt);

  const tgtStrafeRatio =
    horizSpeed > 0.5 ? clamp(lateralSpeed / (horizSpeed + 0.25), -1, 1) : 0;
  state.strafeRatio = damp(state.strafeRatio, tgtStrafeRatio * wR, 10.0, dt);

  // Stationary turn-in-place foot shuffle
  const wantTurnStep =
    !input.ridingVehicle && wI > 0.55 && Math.abs(state.yawRate) > 1.1 ? 1 : 0;
  state.turnStepWeight = damp(state.turnStepWeight, wantTurnStep, 11.0, dt);
  if (state.turnStepWeight > 0.01) {
    const turnDir = state.yawRate >= 0 ? 1 : -1;
    state.turnStepPhase +=
      dt * clamp(Math.abs(state.yawRate) * 2.8, 3.5, 9.0) * turnDir;
  }

  // Terrain-slope alignment while skiing (fast analytic zero-alloc normal lookup)
  if (wS > 0.02 && !input.ridingVehicle) {
    const n = map.getNormal(posX, posZ);
    const nFwd = n.x * fwdX + n.z * fwdZ;
    const nRight = n.x * rightX + n.z * rightZ;
    const tgtSlopePitch = clamp(-Math.asin(clamp(nFwd, -0.7, 0.7)) * 0.75, -0.34, 0.34);
    const tgtSlopeRoll = clamp(-Math.asin(clamp(nRight, -0.7, 0.7)) * 0.75, -0.34, 0.34);
    state.slopePitch = damp(state.slopePitch, tgtSlopePitch, 9.0, dt);
    state.slopeRoll = damp(state.slopeRoll, tgtSlopeRoll, 9.0, dt);
  } else {
    state.slopePitch = damp(state.slopePitch, 0, 8.0, dt);
    state.slopeRoll = damp(state.slopeRoll, 0, 8.0, dt);
  }

  // Speed-driven ski tuck, 3-phase airborne tracking, and hover vs forward-burn jet tracking
  const tgtSkiSpeed = input.ridingVehicle ? 0.2 : clamp((horizSpeed - 6.0) / 38.0, 0, 1);
  state.skiSpeedNorm = damp(state.skiSpeedNorm, tgtSkiSpeed, 6.5, dt);
  state.airPhase = damp(state.airPhase, clamp(vy / 9.0, -1, 1), 9.0, dt);
  state.jetFwdNorm = damp(state.jetFwdNorm, clamp(fwdSpeed / 22.0, -0.35, 1.0), 7.5, dt);

  // Periodic tactical helmet scanning when idle
  state.headScanTimer -= dt;
  if (state.headScanTimer <= 0) {
    state.headScanTimer = 1.6 + Math.abs(Math.sin(state.breathPhase * 3.1)) * 2.2;
    state.headScanTarget = Math.sin(state.breathPhase * 1.7) * 0.34;
  }
  state.headScanYaw = damp(state.headScanYaw, state.headScanTarget * wI, 3.8, dt);

  // Smooth alpine carve banking & pitch lean
  const targetBank =
    (wS * clamp(-lateralSpeed * 0.017, -0.38, 0.38) +
      wJ * clamp(-lateralSpeed * 0.014, -0.30, 0.30) +
      wR * clamp(-lateralSpeed * 0.008, -0.12, 0.12)) *
    profile.bankMult;
  state.bankAngle = damp(state.bankAngle, targetBank, 9.0, dt);

  const speedLean = clamp(fwdSpeed / 28.0, -0.25, 0.42);
  state.pitchLean = damp(state.pitchLean, speedLean, 8.0, dt);
  state.aimPitch = damp(state.aimPitch, clamp(pitch, -0.95, 0.95), 14.0, dt);

  // --- SYNTHESIZE BLENDED TARGET ANGLES ---
  const breath = Math.sin(state.breathPhase);
  const ph = state.stridePhase;
  const sL = Math.sin(ph);
  const sR = Math.sin(ph + Math.PI);

  // Directional run / backpedal / strafe leg kinematics (speed-scaled, armor-class weighted)
  const ampScale = speedNorm * profile.strideAmpMult * (1 - state.backpedalWeight * 0.22);
  const kneePhaseShift = 0.65 * (1 - 2 * state.backpedalWeight);
  const runKneeL =
    -Math.max(0, Math.sin(ph - kneePhaseShift)) * (1.15 * ampScale) -
    0.14 -
    state.backpedalWeight * 0.12;
  const runKneeR =
    -Math.max(0, Math.sin(ph + Math.PI - kneePhaseShift)) * (1.15 * ampScale) -
    0.14 -
    state.backpedalWeight * 0.12;
  const runHipL = sL * 0.62 * ampScale + 0.08 + state.backpedalWeight * 0.08;
  const runHipR = sR * 0.62 * ampScale + 0.08 + state.backpedalWeight * 0.08;
  const runAnkleL = -runKneeL * 0.42 - sL * 0.18 * ampScale;
  const runAnkleR = -runKneeR * 0.42 - sR * 0.18 * ampScale;
  const runBounce = Math.abs(Math.cos(ph)) * 0.055 * ampScale * profile.bounceMult;

  // Strafe pelvis twist toward travel direction + upper-body counter-rotation to keep aim locked
  const pelvisTravelYaw =
    wR *
    clamp(
      Math.atan2(lateralSpeed, Math.abs(fwdSpeed) + 1.8) * (fwdSpeed < -0.5 ? -0.65 : 0.75),
      -0.42,
      0.42
    );
  const strafeAbduct = state.strafeRatio * Math.cos(ph) * 0.16;
  const runPelvisSway = Math.cos(ph) * 0.032 * ampScale * profile.torsoSwayMult;

  // Stationary turn-in-place alternating boot shuffle
  const turnLiftL = Math.max(0, Math.sin(state.turnStepPhase)) * state.turnStepWeight;
  const turnLiftR = Math.max(0, Math.sin(state.turnStepPhase + Math.PI)) * state.turnStepWeight;
  const turnHipsYaw = Math.sin(state.turnStepPhase) * 0.07 * state.turnStepWeight;
  const turnHipsBounce = Math.abs(Math.sin(state.turnStepPhase)) * 0.016 * state.turnStepWeight;

  // Yaw-rate upper-body anticipation & follow-through
  const yawHeadAnticipation = clamp(state.yawRate * 0.055, -0.22, 0.22);
  const yawSpineLag = clamp(-state.yawRate * 0.032, -0.14, 0.14);
  const yawShoulderBank = clamp(-state.yawRate * 0.02, -0.10, 0.10);

  // Tribes alpine carving ski kinematics (slope-matched, speed-tucked, G-force compressed)
  const skiGComp = input.ridingVehicle ? 0 : clamp(-state.accelY * 0.012, -0.10, 0.16);
  const carveStagger = clamp(state.bankAngle * 0.85, -0.32, 0.32);
  const skiHipsDrop = -0.14 - state.skiSpeedNorm * 0.13 - skiGComp * 0.35;
  const skiHipsPitch = -0.18 - state.skiSpeedNorm * 0.16 + state.slopePitch * 0.65;
  const skiSpinePitch = -0.20 - state.skiSpeedNorm * 0.18 + state.slopePitch * 0.35;
  const skiChestPitch = -0.14 - state.skiSpeedNorm * 0.12;
  const skiHipL = 0.50 + state.skiSpeedNorm * 0.20 + carveStagger + skiGComp * 0.45;
  const skiHipR = 0.40 + state.skiSpeedNorm * 0.20 - carveStagger + skiGComp * 0.45;
  const skiKneeL =
    -0.92 - state.skiSpeedNorm * 0.26 - Math.max(0, carveStagger) * 0.25 - skiGComp * 0.85;
  const skiKneeR =
    -0.84 - state.skiSpeedNorm * 0.26 - Math.max(0, -carveStagger) * 0.25 - skiGComp * 0.85;
  const skiAnkleL = 0.40 + state.skiSpeedNorm * 0.14 + skiGComp * 0.35;
  const skiAnkleR = 0.36 + state.skiSpeedNorm * 0.14 + skiGComp * 0.35;

  // 3-phase airborne kinematics (launch -> apex -> fast-fall landing brace)
  const launchW = Math.max(0, state.airPhase);
  const fallW = Math.max(0, -state.airPhase);
  const apexW = 1 - Math.abs(state.airPhase);
  const airHipsPitch = launchW * -0.04 + apexW * -0.10 + fallW * -0.16;
  const airHipL = launchW * 0.58 + apexW * 0.34 + fallW * 0.26;
  const airKneeL = launchW * -1.05 + apexW * -0.72 + fallW * -0.52;
  const airAnkleL = launchW * -0.15 + apexW * -0.10 + fallW * 0.18;
  const airHipR = launchW * -0.28 + apexW * -0.12 + fallW * 0.14;
  const airKneeR = launchW * -0.25 + apexW * -0.36 + fallW * -0.44;
  const airAnkleR = launchW * -0.32 + apexW * -0.18 + fallW * 0.18;

  // Hover vs forward-burn jetpack flight kinematics
  const fwdBurn = Math.max(0, state.jetFwdNorm);
  const hoverAmt = 1 - Math.min(1, Math.abs(state.jetFwdNorm) / 0.45);
  const hoverLegOsc = Math.sin(state.breathPhase * 2.4) * 0.10 * hoverAmt;
  const jetHipsPitch = -0.10 - 0.34 * fwdBurn - Math.min(0, state.jetFwdNorm) * 0.22;
  const jetSpinePitch = -0.06 - 0.18 * fwdBurn;
  const jetHipL = 0.24 * (1 - fwdBurn) - 0.22 * fwdBurn + hoverLegOsc;
  const jetHipR = -0.08 * (1 - fwdBurn) - 0.46 * fwdBurn - hoverLegOsc;
  const jetKneeL = -0.52 * (1 - fwdBurn) - 0.58 * fwdBurn;
  const jetKneeR = -0.36 * (1 - fwdBurn) - 0.28 * fwdBurn;
  const jetAnkleL = -0.22 * (1 - fwdBurn) - 0.42 * fwdBurn;
  const jetAnkleR = -0.24 * (1 - fwdBurn) - 0.46 * fwdBurn;

  // Landing impact squat delta (scaled by armor class weight profile)
  const landComp = Math.max(0, state.landingCompression) * profile.landSquatMult;
  const landDrop = landComp * 0.24;
  const landHip = landComp * 0.48;
  const landKnee = -landComp * 0.92;
  const landAnkle = landComp * 0.40;

  // Hips height & orientation
  const tgtHipsY =
    restY +
    wI * (breath * 0.012 - 0.02 + turnHipsBounce) +
    wR * (runBounce - 0.04) +
    wS * skiHipsDrop +
    wJ * (0.04 + 0.02 * hoverAmt) +
    wA * (-0.04 - fallW * 0.05) -
    landDrop;

  const runLeanPitch =
    -0.08 - Math.max(-0.04, state.pitchLean * 0.16) - state.backpedalWeight * 0.06;
  const tgtHipsPitch =
    wI * -0.03 +
    wR * runLeanPitch +
    wS * skiHipsPitch +
    wJ * jetHipsPitch +
    wA * airHipsPitch -
    landHip * 0.18;

  // Three.js +Y turns left / -Y turns right: negate pelvisTravelYaw so right strafe twists pelvis right
  const tgtHipsYaw =
    wI * (-0.14 + turnHipsYaw) +
    wR * (-0.08 + sL * 0.10 * ampScale * profile.torsoSwayMult) -
    pelvisTravelYaw +
    wS * clamp(-state.bankAngle * 0.45, -0.22, 0.22);

  // Spine & Chest (distribute aim pitch + counter-rotate against strafe & pelvis stride + recoil + flinch)
  const flinchPitch = state.hitFlinch * 0.36;
  const flinchRoll = state.hitFlinch * state.hitDirX * 0.28;
  const recoilKick = state.recoilImpulse * 0.14;

  const tgtSpinePitch =
    wI * (-0.03 + breath * 0.025) +
    wR * (-0.10 - state.backpedalWeight * 0.05) +
    wS * skiSpinePitch +
    wJ * jetSpinePitch +
    wA * (-0.06 - fallW * 0.06) +
    state.aimPitch * 0.28 +
    flinchPitch +
    recoilKick * 0.45;

  const tgtSpineYaw =
    wI * -0.10 +
    wR * (-0.08 - sL * 0.10 * ampScale * profile.torsoSwayMult) +
    pelvisTravelYaw * 0.45 +
    yawSpineLag;

  const tgtChestPitch =
    wI * (-0.02 + breath * 0.03) +
    wR * -0.06 +
    wS * skiChestPitch +
    wJ * (-0.06 - 0.08 * fwdBurn) +
    wA * (-0.02 - fallW * 0.04) +
    state.aimPitch * 0.38 +
    flinchPitch * 0.65 +
    recoilKick * 0.55;

  const tgtChestYaw =
    wI * -0.10 +
    wR * (-0.08 - sL * 0.08 * ampScale * profile.torsoSwayMult) +
    pelvisTravelYaw * 0.45 +
    yawSpineLag * 0.6;

  // Head tracks aim elevation + counter-rotates bladed stance & strafe + yaw anticipation + idle scan + speech tilt
  const voiceTilt = state.voicePulse * Math.sin(state.breathPhase * 7.5) * 0.09;
  const tgtHeadPitch = clamp(
    state.aimPitch * 0.40 - tgtSpinePitch * 0.22 + state.voicePulse * 0.05,
    -0.52,
    0.52
  );
  const tgtHeadYaw =
    state.headScanYaw +
    wI * 0.30 +
    wR * 0.20 +
    pelvisTravelYaw * 0.10 +
    yawHeadAnticipation;
  const tgtHeadRoll = voiceTilt - (state.bankAngle + state.slopeRoll * 0.45) * 0.35;

  // Jetpack articulated aero wings flare dramatically during jetpack flight (with thrust vibration) & ski boosts
  const jetWingVib = Math.sin(state.breathPhase * 14.0) * 0.03;
  const tgtWingSpread =
    wJ * (0.42 + 0.10 * fwdBurn + jetWingVib) +
    wS * (0.20 + 0.12 * state.skiSpeedNorm) +
    wA * (0.14 + 0.06 * fallW);

  // Legs: athletic stance + turn-in-place shuffle (idle), directional stride (run), carved ski tuck, hover/burn jet, 3-phase air
  const tgtHipLPitch =
    wI * (0.14 + turnLiftL * 0.16) +
    wR * runHipL +
    wS * skiHipL +
    wJ * jetHipL +
    wA * airHipL +
    landHip;
  const tgtKneeLPitch =
    wI * (-0.24 - turnLiftL * 0.26) +
    wR * runKneeL +
    wS * skiKneeL +
    wJ * jetKneeL +
    wA * airKneeL +
    landKnee;
  const tgtAnkleLPitch =
    wI * (0.10 + turnLiftL * 0.10) +
    wR * runAnkleL +
    wS * skiAnkleL +
    wJ * jetAnkleL +
    wA * airAnkleL +
    landAnkle;

  const tgtHipRPitch =
    wI * (-0.10 + turnLiftR * 0.16) +
    wR * runHipR +
    wS * skiHipR +
    wJ * jetHipR +
    wA * airHipR +
    landHip;
  const tgtKneeRPitch =
    wI * (-0.18 - turnLiftR * 0.26) +
    wR * runKneeR +
    wS * skiKneeR +
    wJ * jetKneeR +
    wA * airKneeR +
    landKnee;
  const tgtAnkleRPitch =
    wI * (0.08 + turnLiftR * 0.10) +
    wR * runAnkleR +
    wS * skiAnkleR +
    wJ * jetAnkleR +
    wA * airAnkleR +
    landAnkle;

  const tgtHipLRoll =
    wI * -0.06 +
    wR * (-0.04 + strafeAbduct) +
    wS * (-0.12 - state.skiSpeedNorm * 0.04) +
    wJ * -0.08 +
    wA * (-0.05 - fallW * 0.06);
  const tgtHipRRoll =
    wI * 0.06 +
    wR * (0.04 - strafeAbduct) +
    wS * (0.12 + state.skiSpeedNorm * 0.04) +
    wJ * 0.08 +
    wA * (0.05 + fallW * 0.06);

  // Arms: mathematically solved two-handed tactical rifle hold (idle/run), stride-synced rifle carry rhythm,
  // streamlined aero balance arm (ski/jet), fall-brace flare (air), celebrate fist-pump!
  const celeb =
    state.celebrateTimer > 0
      ? Math.sin(clamp(state.celebrateTimer / 1.4, 0, 1) * Math.PI)
      : 0;
  const aimArmPitch = clamp(state.aimPitch * 0.48, -0.50, 0.50);
  const runArmRhythm = sL * 0.045 * ampScale;
  const tgtShLPitch =
    wI * (0.70 + breath * 0.02 + aimArmPitch * 0.65) +
    wR * (0.86 + runArmRhythm + aimArmPitch * 0.65) +
    wS * (-0.28 - state.skiSpeedNorm * 0.14) +
    wJ * (-0.24 - 0.18 * fwdBurn) +
    wA * (0.20 - fallW * 0.16) +
    celeb * 1.95;
  const tgtShLRoll =
    wI * -0.35 +
    wR * -0.35 +
    wS * (-0.44 + state.skiSpeedNorm * 0.10) +
    wJ * (-0.50 + 0.10 * fwdBurn) +
    wA * (-0.32 - fallW * 0.18) +
    yawShoulderBank -
    celeb * 0.35;
  const tgtShLYaw =
    wI * -0.58 +
    wR * -0.58 +
    wS * -0.14 +
    wJ * -0.12 +
    wA * -0.16;
  const tgtElLPitch =
    wI * 0.73 +
    wR * 0.73 +
    wS * (0.42 + state.skiSpeedNorm * 0.12) +
    wJ * 0.36 +
    wA * (0.52 - fallW * 0.10) +
    celeb * 0.45;

  const tgtShRPitch =
    wI * (0.24 + breath * 0.015) +
    wR * (0.36 - runArmRhythm) +
    wS * (0.68 - state.skiSpeedNorm * 0.08) +
    wJ * (0.54 - 0.10 * fwdBurn) +
    wA * (0.48 - fallW * 0.08) +
    aimArmPitch +
    state.recoilImpulse * 0.18;
  const tgtShRYaw =
    wI * 0.56 +
    wR * 0.54 +
    wS * 0.16 +
    wJ * 0.18 +
    wA * 0.24;
  const tgtShRRoll =
    -0.06 + wA * (fallW * 0.14) + yawShoulderBank + flinchRoll * 0.45;
  const tgtElRPitch =
    wI * 1.32 +
    wR * 1.30 +
    wS * 1.08 +
    wJ * 1.12 +
    wA * 1.16 +
    state.recoilImpulse * 0.22;

  // Root-space weapon barrel aim orientation (compensates torso pitch/yaw/slope so barrel stays dead-level!)
  const tgtWmPitch = clamp(state.aimPitch * 0.85, -0.75, 0.75) + state.recoilImpulse * 0.14;
  const tgtWmYaw = wI * 0.36 + wR * 0.36 + (wS + wJ + wA) * 0.08;

  // Critically-damped interpolation of every joint (armor-class weighted response, zero snaps!)
  const jRate = 13.5 * profile.jointRateMult;
  const tgtHipsRoll =
    state.bankAngle + state.slopeRoll * 0.65 * wS + wR * runPelvisSway + flinchRoll;
  state.hipsY = damp(state.hipsY, tgtHipsY, jRate, dt);
  state.hipsPitch = damp(state.hipsPitch, tgtHipsPitch, jRate, dt);
  state.hipsYaw = damp(state.hipsYaw, tgtHipsYaw, jRate, dt);
  state.hipsRoll = damp(state.hipsRoll, tgtHipsRoll, jRate, dt);
  state.spinePitch = damp(state.spinePitch, tgtSpinePitch, jRate, dt);
  state.spineYaw = damp(state.spineYaw, tgtSpineYaw, jRate, dt);
  state.chestPitch = damp(state.chestPitch, tgtChestPitch, jRate, dt);
  state.chestYaw = damp(state.chestYaw, tgtChestYaw, jRate, dt);
  state.headPitch = damp(state.headPitch, tgtHeadPitch, 15.0 * profile.jointRateMult, dt);
  state.headYaw = damp(state.headYaw, tgtHeadYaw, 11.0 * profile.jointRateMult, dt);
  state.headRoll = damp(state.headRoll, tgtHeadRoll, 11.0 * profile.jointRateMult, dt);
  state.wingSpread = damp(state.wingSpread, tgtWingSpread, 11.0, dt);

  state.shLPitch = damp(state.shLPitch, tgtShLPitch, jRate, dt);
  state.shLRoll = damp(state.shLRoll, tgtShLRoll, jRate, dt);
  state.shLYaw = damp(state.shLYaw, tgtShLYaw, jRate, dt);
  state.elLPitch = damp(state.elLPitch, tgtElLPitch, jRate, dt);
  state.shRPitch = damp(state.shRPitch, tgtShRPitch, 16.0 * profile.jointRateMult, dt);
  state.shRYaw = damp(state.shRYaw, tgtShRYaw, 14.0 * profile.jointRateMult, dt);
  state.shRRoll = damp(state.shRRoll, tgtShRRoll, 14.0 * profile.jointRateMult, dt);
  state.elRPitch = damp(state.elRPitch, tgtElRPitch, 16.0 * profile.jointRateMult, dt);
  state.wmPitch = damp(state.wmPitch, tgtWmPitch, 18.0, dt);
  state.wmYaw = damp(state.wmYaw, tgtWmYaw, 14.0, dt);

  state.hipLPitch = damp(state.hipLPitch, tgtHipLPitch, jRate, dt);
  state.hipLRoll = damp(state.hipLRoll, tgtHipLRoll, jRate, dt);
  state.kneeLPitch = damp(state.kneeLPitch, tgtKneeLPitch, jRate, dt);
  state.ankleLPitch = damp(state.ankleLPitch, tgtAnkleLPitch, jRate, dt);

  state.hipRPitch = damp(state.hipRPitch, tgtHipRPitch, jRate, dt);
  state.hipRRoll = damp(state.hipRRoll, tgtHipRRoll, jRate, dt);
  state.kneeRPitch = damp(state.kneeRPitch, tgtKneeRPitch, jRate, dt);
  state.ankleRPitch = damp(state.ankleRPitch, tgtAnkleRPitch, jRate, dt);

  applyRigTransforms(rig, state, state.voicePulse, false, 0);
  return true;
}

function applyRigTransforms(
  rig: TrooperRigNodes,
  s: TrooperAnimState,
  voicePulse: number,
  dying: boolean,
  deathProgress: number
): void {
  if (rig.hips) {
    rig.hips.position.y = s.hipsY;
    rig.hips.rotation.set(s.hipsPitch, s.hipsYaw, s.hipsRoll);
  }
  if (rig.spine) rig.spine.rotation.set(s.spinePitch, s.spineYaw, 0);
  if (rig.chest) rig.chest.rotation.set(s.chestPitch, s.chestYaw, 0);
  if (rig.head) rig.head.rotation.set(s.headPitch, s.headYaw, s.headRoll);

  if (rig.wingL) rig.wingL.rotation.set(0, -s.wingSpread, s.wingSpread * 0.55);
  if (rig.wingR) rig.wingR.rotation.set(0, s.wingSpread, -s.wingSpread * 0.55);

  if (rig.shoulderL) {
    rig.shoulderL.rotation.order = 'YXZ';
    rig.shoulderL.rotation.set(s.shLPitch, s.shLYaw, s.shLRoll);
  }
  if (rig.elbowL) rig.elbowL.rotation.set(s.elLPitch, 0, 0);
  if (rig.shoulderR) {
    rig.shoulderR.rotation.order = 'YXZ';
    rig.shoulderR.rotation.set(s.shRPitch, s.shRYaw, s.shRRoll);
  }
  if (rig.elbowR) rig.elbowR.rotation.set(s.elRPitch, 0, 0);

  if (rig.weaponMount) {
    if (dying) {
      rig.weaponMount.rotation.set(-1.15, 0, 0);
    } else {
      // Compose local chain (Hips -> Spine -> Chest -> ShoulderR -> ElbowR) with zero heap allocations
      _qChain.identity();
      if (rig.hips) _qChain.multiply(rig.hips.quaternion);
      if (rig.spine) _qChain.multiply(rig.spine.quaternion);
      if (rig.chest) _qChain.multiply(rig.chest.quaternion);
      if (rig.shoulderR) _qChain.multiply(rig.shoulderR.quaternion);
      if (rig.elbowR) _qChain.multiply(rig.elbowR.quaternion);
      _eTarget.set(s.wmPitch, s.wmYaw, 0, 'YXZ');
      _qTarget.setFromEuler(_eTarget);
      rig.weaponMount.quaternion.copy(_qChain).invert().multiply(_qTarget);
    }
  }

  if (rig.hipL) rig.hipL.rotation.set(s.hipLPitch, 0, s.hipLRoll);
  if (rig.kneeL) rig.kneeL.rotation.set(s.kneeLPitch, 0, 0);
  if (rig.ankleL) rig.ankleL.rotation.set(s.ankleLPitch, 0, 0);

  if (rig.hipR) rig.hipR.rotation.set(s.hipRPitch, 0, s.hipRRoll);
  if (rig.kneeR) rig.kneeR.rotation.set(s.kneeRPitch, 0, 0);
  if (rig.ankleR) rig.ankleR.rotation.set(s.ankleRPitch, 0, 0);

  // Real-time speaking HUD visor & ear comms beacon pulse (or flicker off during death)
  if (rig.visorMat) {
    if (dying) {
      const flick = deathProgress < 0.45 ? (Math.sin(deathProgress * 65) > 0 ? 1.4 : 0.25) : 0.08;
      rig.visorMat.emissiveIntensity = flick * (1 - deathProgress * 0.85);
    } else {
      rig.visorMat.emissiveIntensity = 2.2 + voicePulse * 2.4;
    }
  }
  if (rig.commsMat) {
    if (dying) {
      rig.commsMat.emissiveIntensity = 0.05;
    } else {
      rig.commsMat.emissiveIntensity = 1.4 + voicePulse * 3.6;
    }
  }
}
