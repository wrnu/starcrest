import { ARMOR_CLASSES, BELT_GRENADES, CTF, getActorMaxEnergy, PACKS, PHYSICS, WEAPONS } from './config';
import { applyRadialImpulse, getAltitudeAboveSupport } from './physics';
import { getSurfaceType } from './surface';
import { getHeight, getNormal } from './terrain';
import type {
  ActorState,
  BeltGrenadeKind,
  PackId,
  ProjectileState,
  SurfaceType,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';

export type WeaponEvent =
  | {
      type: 'fire';
      weapon: WeaponId;
      pos: Vec3;
      shooterId: string;
      vel?: Vec3;
      shooterPos?: Vec3;
      isBeltGrenade?: boolean;
    }
  | { type: 'bounce'; pos: Vec3; normal?: Vec3; surface?: SurfaceType }
  | {
      type: 'explode';
      weapon: WeaponId;
      pos: Vec3;
      radius: number;
      direct: boolean;
      normal?: Vec3;
      surface?: SurfaceType;
    }
  | {
      type: 'hit';
      attackerId: string;
      victimId: string;
      damage: number;
      weapon: WeaponId;
      direct: boolean;
      airshot: boolean;
      shooterPos?: Vec3;
      victimPos?: Vec3;
      hitDistance?: number;
      victimSpeed?: number;
      shieldAbsorbed?: boolean;
    }
  | {
      type: 'kill';
      attackerId: string;
      victimId: string;
      weapon: WeaponId;
      airshot: boolean;
      victimPos?: Vec3;
    }
  | {
      type: 'beam';
      weapon: 'laser';
      from: Vec3;
      to: Vec3;
      hitPos: Vec3 | null;
      team: Team;
      shooterId: string;
    }
  | {
      type: 'flag_concuss';
      attackerId: string;
      victimId: string;
      pos: Vec3;
    }
  | {
      type: 'pack_burst';
      actorId: string;
      pack: PackId;
      pos: Vec3;
      team: Team;
    }
  | {
      type: 'repair_beam';
      actorId: string;
      from: Vec3;
      to: Vec3;
      team: Team;
    };

export interface StructureHitResult {
  t: number;
  point: Vec3;
  normal: Vec3;
  targetKind: 'generator' | 'turret' | 'radar';
  team: Team;
  turretIndex?: number;
}

export interface StructureDamageHooks {
  onExplosion?: (
    pos: Vec3,
    radius: number,
    baseDamage: number,
    structureMult: number,
    attackerId: string,
    attackerTeam: Team
  ) => void;
  /** Pure segment-vs-structure intersection query (no HP mutation). */
  querySegmentHit?: (
    from: Vec3,
    to: Vec3,
    attackerTeam: Team
  ) => StructureHitResult | null;
  /** Applies direct-hit damage to a previously resolved structure hit. */
  applyStructureHit?: (
    hit: StructureHitResult,
    damage: number,
    attackerId: string
  ) => void;
  /** Legacy combined query+damage fallback when querySegmentHit/applyStructureHit are omitted. */
  onDirectHit?: (
    from: Vec3,
    to: Vec3,
    damage: number,
    attackerId: string,
    attackerTeam: Team
  ) => { t: number; point: Vec3 } | null;
  onRepairBeam?: (
    actor: ActorState,
    origin: Vec3,
    dir: Vec3,
    range: number,
    healAmount: number
  ) => Vec3 | null;
}

export interface RewoundActorPose {
  x: number;
  y: number;
  z: number;
  alive: boolean;
  grounded: boolean;
}

export interface BallisticLeadResult {
  aimPoint: Vec3;
  timeOfFlight: number;
  distance: number;
}

export interface MidairAccoladeInfo {
  label: string;
  tier: 'blue_plate' | 'air_mail' | 'midair' | 'sky_sniper';
  isBluePlateChime: boolean;
}

export function resolveScopeZoomForState(
  zoomLevel: 1 | 2.5 | 5,
  alive: boolean,
  terminalMenuOpen: boolean
): 1 | 2.5 | 5 {
  if (!alive || terminalMenuOpen) return 1;
  return zoomLevel;
}

/**
 * Pure zero-allocation predicate for optical scope actor rangefinder lock.
 * Scales angular lock cone inversely with magnification (`0.014 / zoomLevel` rad:
 * ~5.6 mils / 0.32° at 2.5x, ~2.8 mils / 0.16° at 5.0x) and pairs with a tight
 * ray-sphere fallback (default 1.35m) on the already-occluded optical center ray.
 */
export function isActorInScopeReticle(
  eye: Vec3,
  look: Vec3,
  actorCenter: Vec3,
  zoomLevel: 1 | 2.5 | 5,
  maxDist: number,
  sphereRadius = 1.35
): boolean {
  const dx = actorCenter.x - eye.x;
  const dy = actorCenter.y - eye.y;
  const dz = actorCenter.z - eye.z;
  const d = Math.hypot(dx, dy, dz);
  if (d < 2 || d >= maxDist) return false;
  const proj = dx * look.x + dy * look.y + dz * look.z;
  if (proj <= 0 || proj >= maxDist) return false;
  const effectiveZoom = zoomLevel > 1 ? zoomLevel : 1;
  const minDot = Math.cos(0.014 / effectiveZoom);
  if (proj / d >= minDot) return true;
  const perpSq = Math.max(0, d * d - proj * proj);
  return perpSq <= sphereRadius * sphereRadius;
}

export function classifyMidairAccolade(weapon: WeaponId): MidairAccoladeInfo {
  if (weapon === 'discus') {
    return { label: 'BLUE PLATE SPECIAL!', tier: 'blue_plate', isBluePlateChime: true };
  }
  if (weapon === 'mortar') {
    return { label: 'AIR MAIL!', tier: 'air_mail', isBluePlateChime: true };
  }
  if (weapon === 'laser') {
    return { label: 'SKY SNIPER!', tier: 'sky_sniper', isBluePlateChime: false };
  }
  return { label: 'MIDAIR!', tier: 'midair', isBluePlateChime: true };
}

/**
 * Pure quadratic relative-velocity ballistic intercept solver with optional gravity-arc
 * Newton refinement for grenade & mortar projectiles.
 */
export function solveBallisticIntercept(
  shooterPos: Vec3,
  shooterVel: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  projectileSpeed: number,
  gravity: number,
  inheritFactor: number,
  maxTimeSec = 3.5
): BallisticLeadResult | null {
  if (!Number.isFinite(projectileSpeed) || projectileSpeed <= 1) return null;
  const dx = targetPos.x - shooterPos.x;
  const dy = targetPos.y - shooterPos.y;
  const dz = targetPos.z - shooterPos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < 1e-4) return null;
  const distance = Math.sqrt(distSq);

  const vx = targetVel.x - shooterVel.x * inheritFactor;
  const vy = targetVel.y - shooterVel.y * inheritFactor;
  const vz = targetVel.z - shooterVel.z * inheritFactor;

  const s2 = projectileSpeed * projectileSpeed;
  const a = vx * vx + vy * vy + vz * vz - s2;
  const b = 2 * (dx * vx + dy * vy + dz * vz);
  const c = distSq;

  let t = -1;
  if (Math.abs(a) < 1e-6) {
    if (b < -1e-6) {
      t = -c / b;
    }
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    const t0 = (-b - sqrtD) / (2 * a);
    const t1 = (-b + sqrtD) / (2 * a);
    if (t0 >= 0.02 && t0 <= maxTimeSec && t1 >= 0.02 && t1 <= maxTimeSec) {
      t = Math.min(t0, t1);
    } else if (t0 >= 0.02 && t0 <= maxTimeSec) {
      t = t0;
    } else if (t1 >= 0.02 && t1 <= maxTimeSec) {
      t = t1;
    }
  }

  if (!Number.isFinite(t) || t < 0.02 || t > maxTimeSec) {
    return null;
  }

  // Gravity-arc refinement (2 damped Newton iterations on |D + V*t + 0.5*g*t^2*up|^2 - (s*t)^2 = 0)
  if (gravity > 1e-4) {
    for (let iter = 0; iter < 2; iter++) {
      const rx = dx + vx * t;
      const ry = dy + vy * t + 0.5 * gravity * t * t;
      const rz = dz + vz * t;
      const f = rx * rx + ry * ry + rz * rz - s2 * t * t;
      const df = 2 * (rx * vx + ry * (vy + gravity * t) + rz * vz - s2 * t);
      if (Math.abs(df) < 1e-5) break;
      const tNext = t - f / df;
      if (!Number.isFinite(tNext) || tNext < 0.02 || tNext > maxTimeSec) {
        return null;
      }
      t = tNext;
    }
    // Verify the refined trajectory is physically reachable within speed tolerance
    const rx = dx + vx * t;
    const ry = dy + vy * t + 0.5 * gravity * t * t;
    const rz = dz + vz * t;
    const reqDist = Math.hypot(rx, ry, rz);
    if (Math.abs(reqDist - projectileSpeed * t) > Math.max(2.5, projectileSpeed * 0.06)) {
      return null;
    }
  }

  const aimPoint: Vec3 = {
    x: shooterPos.x + dx + vx * t,
    y: shooterPos.y + dy + vy * t + 0.5 * gravity * t * t,
    z: shooterPos.z + dz + vz * t,
  };
  return { aimPoint, timeOfFlight: t, distance };
}

export function computeInheritedVelocity(
  dir: Vec3,
  muzzleSpeed: number,
  shooterVel: Vec3,
  inheritance = 0.5
): Vec3 {
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const nx = dir.x / len;
  const ny = dir.y / len;
  const nz = dir.z / len;
  return {
    x: nx * muzzleSpeed + shooterVel.x * inheritance,
    y: ny * muzzleSpeed + shooterVel.y * inheritance,
    z: nz * muzzleSpeed + shooterVel.z * inheritance,
  };
}

export function segmentSphereHit(
  a: Vec3,
  b: Vec3,
  center: Vec3,
  radius: number
): { hit: boolean; t: number; point: Vec3 } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;

  let t = 0;
  if (abLenSq > 1e-8) {
    t = ((center.x - a.x) * abx + (center.y - a.y) * aby + (center.z - a.z) * abz) / abLenSq;
    t = Math.max(0, Math.min(1, t));
  }

  const px = a.x + abx * t;
  const py = a.y + aby * t;
  const pz = a.z + abz * t;
  const dx = px - center.x;
  const dy = py - center.y;
  const dz = pz - center.z;
  const hit = dx * dx + dy * dy + dz * dz <= radius * radius;
  return { hit, t, point: { x: px, y: py, z: pz } };
}

interface WorldHit {
  t: number;
  point: Vec3;
  normal: Vec3;
}

export function segmentBoxHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  for (let i = 0; i < colliders.boxes.length; i++) {
    const box = colliders.boxes[i];
    let tmin = 0;
    let tmax = 1;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    // X slab
    if (Math.abs(dx) < 1e-7) {
      if (a.x < box.minX || a.x > box.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (box.minX - a.x) * inv;
      let t2 = (box.maxX - a.x) * inv;
      let enx = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enx = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = enx;
        ny = 0;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Y slab
    if (Math.abs(dy) < 1e-7) {
      if (a.y < box.minY || a.y > box.maxY) continue;
    } else {
      const inv = 1 / dy;
      let t1 = (box.minY - a.y) * inv;
      let t2 = (box.maxY - a.y) * inv;
      let eny = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        eny = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = eny;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Z slab
    if (Math.abs(dz) < 1e-7) {
      if (a.z < box.minZ || a.z > box.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (box.minZ - a.z) * inv;
      let t2 = (box.maxZ - a.z) * inv;
      let enz = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enz = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = 0;
        nz = enz;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    if (tmin >= 0 && tmin <= 1 && tmin < bestT) {
      bestT = tmin;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
    }
  }

  if (bestT > 1) return null;
  return {
    t: bestT,
    point: {
      x: a.x + dx * bestT,
      y: a.y + dy * bestT,
      z: a.z + dz * bestT,
    },
    normal: { x: bestNx, y: bestNy, z: bestNz },
  };
}

export function segmentRampHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    let tmin = 0;
    let tmax = 1;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    // X slab
    if (Math.abs(dx) < 1e-7) {
      if (a.x < r.minX || a.x > r.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (r.minX - a.x) * inv;
      let t2 = (r.maxX - a.x) * inv;
      let enx = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enx = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = enx;
        ny = 0;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Z slab
    if (Math.abs(dz) < 1e-7) {
      if (a.z < r.minZ || a.z > r.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (r.minZ - a.z) * inv;
      let t2 = (r.maxZ - a.z) * inv;
      let enz = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enz = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = 0;
        nz = enz;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Bottom Y half-space (y >= minY)
    const minY = Math.min(r.yStart, r.yEnd);
    if (Math.abs(dy) < 1e-7) {
      if (a.y < minY) continue;
    } else {
      const tBot = (minY - a.y) / dy;
      if (dy > 0) {
        if (tBot > tmin) {
          tmin = tBot;
          nx = 0;
          ny = -1;
          nz = 0;
        }
      } else {
        if (tBot < tmax) tmax = tBot;
      }
      if (tmin > tmax) continue;
    }

    // Sloped top plane half-space: y - rampY(axis) <= 0
    let slope: number;
    let f0: number;
    let df: number;
    let snx = 0;
    let snz = 0;
    if (r.axis === 'z') {
      slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxZ - r.minZ);
      f0 = a.y - (r.yStart + slope * (a.z - r.minZ));
      df = dy - slope * dz;
      snz = -slope;
    } else {
      slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxX - r.minX);
      f0 = a.y - (r.yStart + slope * (a.x - r.minX));
      df = dy - slope * dx;
      snx = -slope;
    }

    if (Math.abs(df) < 1e-7) {
      if (f0 > 0) continue;
    } else {
      const tPlane = -f0 / df;
      if (df < 0) {
        if (tPlane > tmin) {
          tmin = tPlane;
          const invLen = 1 / Math.hypot(snx, 1, snz);
          nx = snx * invLen;
          ny = invLen;
          nz = snz * invLen;
        }
      } else {
        if (tPlane < tmax) tmax = tPlane;
      }
      if (tmin > tmax) continue;
    }

    if (tmin >= 0 && tmin <= 1 && tmin < bestT) {
      bestT = tmin;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
    }
  }

  if (bestT > 1) return null;
  return {
    t: bestT,
    point: {
      x: a.x + dx * bestT,
      y: a.y + dy * bestT,
      z: a.z + dz * bestT,
    },
    normal: { x: bestNx, y: bestNy, z: bestNz },
  };
}

export function updateWeaponCooldowns(
  actor: ActorState,
  firing: boolean,
  dt: number
): void {
  if (actor.weaponCooldown > 0) {
    actor.weaponCooldown = Math.max(0, actor.weaponCooldown - dt);
  }
  if (actor.beltGrenadeCooldown > 0) {
    actor.beltGrenadeCooldown = Math.max(0, actor.beltGrenadeCooldown - dt);
  }
  if (actor.packCooldown > 0) {
    actor.packCooldown = Math.max(0, actor.packCooldown - dt);
  }
  if (actor.weapon === 'chaingun' && firing && actor.alive && actor.ammo.chaingun > 0) {
    actor.chaingunSpin = Math.min(WEAPONS.chaingun.spinUp, actor.chaingunSpin + dt);
  } else {
    actor.chaingunSpin = Math.max(0, actor.chaingunSpin - dt * 1.5);
  }
}

export function stepActorPack(
  actor: ActorState,
  packToggle: boolean,
  lookDir: Vec3,
  actors: ActorState[],
  dt: number,
  events: WeaponEvent[],
  structureHooks?: StructureDamageHooks
): void {
  if (!actor.alive) {
    actor.packActive = false;
    return;
  }

  const maxEnergy =
    actor.maxEnergy > 0
      ? actor.maxEnergy
      : getActorMaxEnergy(actor.armorClass ?? 'medium', actor.pack ?? 'shield');

  if (packToggle) {
    if (actor.pack === 'energy') {
      if (actor.packCooldown <= 0) {
        actor.energy = Math.min(maxEnergy, actor.energy + PACKS.energy.burstEnergy);
        actor.packCooldown = PACKS.energy.cooldownSec;
        actor.packActive = true;
        events.push({
          type: 'pack_burst',
          actorId: actor.id,
          pack: 'energy',
          pos: { ...actor.pos },
          team: actor.team,
        });
      }
    } else if (actor.pack === 'shield') {
      actor.packActive = !actor.packActive && actor.energy > 1;
    } else if (actor.pack === 'repair') {
      actor.packActive = !actor.packActive && actor.energy > PACKS.repair.minEnergyToActivate;
    }
  }

  if (actor.pack === 'energy') {
    if (actor.packActive && actor.packCooldown <= PACKS.energy.cooldownSec - PACKS.energy.burstDurationSec) {
      actor.packActive = false;
    }
  } else if (actor.pack === 'shield' && actor.packActive) {
    actor.energy = Math.max(0, actor.energy - PACKS.shield.passiveDrainPerSec * dt);
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, 0.12);
    if (actor.energy <= 0.05) {
      actor.packActive = false;
    }
  } else if (actor.pack === 'repair' && actor.packActive) {
    if (actor.energy <= 0.2) {
      actor.packActive = false;
      return;
    }
    actor.energy = Math.max(0, actor.energy - PACKS.repair.drainPerSec * dt);
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, 0.15);

    // Self nano-repair
    if (actor.health < actor.maxHealth) {
      actor.health = Math.min(actor.maxHealth, actor.health + PACKS.repair.selfHealPerSec * dt);
    }

    const origin: Vec3 = {
      x: actor.pos.x,
      y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.15,
      z: actor.pos.z,
    };
    const range = PACKS.repair.beamRange;
    const healAmt = PACKS.repair.targetHealPerSec * dt;

    // 1. Check friendly base structures first via hook
    let beamTarget = structureHooks?.onRepairBeam?.(actor, origin, lookDir, range, healAmt) ?? null;

    // 2. Otherwise check wounded teammates in 16m forward cone
    if (!beamTarget) {
      let bestAlly: ActorState | null = null;
      let bestDist: number = range;
      const lNorm = Math.hypot(lookDir.x, lookDir.y, lookDir.z) || 1;
      const lx = lookDir.x / lNorm;
      const ly = lookDir.y / lNorm;
      const lz = lookDir.z / lNorm;

      for (let i = 0; i < actors.length; i++) {
        const other = actors[i];
        if (!other.alive || other.id === actor.id || other.team !== actor.team) continue;
        if (other.health >= other.maxHealth - 0.01) continue;
        const tx = other.pos.x - origin.x;
        const ty = other.pos.y + 1.0 - origin.y;
        const tz = other.pos.z - origin.z;
        const dist = Math.hypot(tx, ty, tz);
        if (dist > bestDist || dist < 0.1) continue;
        const dot = (tx * lx + ty * ly + tz * lz) / dist;
        if (dot >= 0.72) {
          bestDist = dist;
          bestAlly = other;
        }
      }
      if (bestAlly) {
        bestAlly.health = Math.min(bestAlly.maxHealth, bestAlly.health + healAmt);
        beamTarget = { x: bestAlly.pos.x, y: bestAlly.pos.y + 1.1, z: bestAlly.pos.z };
      }
    }

    if (beamTarget) {
      events.push({
        type: 'repair_beam',
        actorId: actor.id,
        from: origin,
        to: beamTarget,
        team: actor.team,
      });
    }
  }
}

export function raycastTerrain(from: Vec3, dir: Vec3, maxDist: number): { dist: number; point: Vec3; normal: Vec3 } | null {
  const step = 4.0;
  let prevD = 0;
  let prevClear = from.y - getHeight(from.x, from.z);
  for (let d = step; d <= maxDist; d += step) {
    const x = from.x + dir.x * d;
    const y = from.y + dir.y * d;
    const z = from.z + dir.z * d;
    const clear = y - getHeight(x, z);
    if (clear <= 0) {
      const frac = prevClear <= 0 ? 0 : prevClear / Math.max(1e-6, prevClear - clear);
      const hitD = prevD + (d - prevD) * Math.max(0, Math.min(1, frac));
      const hx = from.x + dir.x * hitD;
      const hz = from.z + dir.z * hitD;
      const hy = getHeight(hx, hz) + 0.05;
      return { dist: hitD, point: { x: hx, y: hy, z: hz }, normal: getNormal(hx, hz) };
    }
    prevD = d;
    prevClear = clear;
  }
  return null;
}

export function tryFireWeapon(
  actor: ActorState,
  aimDir: Vec3,
  projectiles: ProjectileState[],
  nextId: { value: number },
  events: WeaponEvent[],
  rng: () => number = Math.random,
  actors: ActorState[] = [],
  colliders?: WorldColliders,
  structureHooks?: StructureDamageHooks,
  rewoundPoses?: ReadonlyMap<string, RewoundActorPose>
): ProjectileState | null {
  if (!actor.alive) return null;
  const cfg = WEAPONS[actor.weapon];
  if (actor.weaponCooldown > 0) return null;
  if (actor.ammo[actor.weapon] <= 0) return null;
  if (cfg.spinUp > 0 && actor.chaingunSpin < cfg.spinUp) return null;

  // Hitscan Rail Laser: consumes jet energy (12 min, linear damage scale up to 26 full)
  if (cfg.isHitscan) {
    const minEn = cfg.minEnergy ?? 12;
    const fullEn = cfg.energyCost ?? 26;
    if (actor.energy < minEn) return null;

    const normL = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
    const dir: Vec3 = { x: aimDir.x / normL, y: aimDir.y / normL, z: aimDir.z / normL };
    const muzzlePos: Vec3 = {
      x: actor.pos.x + dir.x * 1.0,
      y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14 + dir.y * 1.0,
      z: actor.pos.z + dir.z * 1.0,
    };
    const maxRange = cfg.maxRange ?? 520;
    const endPos: Vec3 = {
      x: muzzlePos.x + dir.x * maxRange,
      y: muzzlePos.y + dir.y * maxRange,
      z: muzzlePos.z + dir.z * maxRange,
    };

    const usedEnergy = Math.min(actor.energy, fullEn);
    const energyScale = usedEnergy >= fullEn ? 1.0 : usedEnergy / fullEn;
    actor.energy = Math.max(0, actor.energy - usedEnergy);
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);
    actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
    actor.weaponCooldown = cfg.cooldown;

    events.push({
      type: 'fire',
      weapon: actor.weapon,
      pos: muzzlePos,
      shooterId: actor.id,
      shooterPos: { ...actor.pos },
    });

    // World obstruction check (boxes, ramps, terrain)
    let bestT = 1.0;
    let bestHitPos: Vec3 | null = null;
    if (colliders) {
      const boxHit = segmentBoxHit(muzzlePos, endPos, colliders);
      if (boxHit && boxHit.t < bestT) {
        bestT = boxHit.t;
        bestHitPos = boxHit.point;
      }
      const rampHit = segmentRampHit(muzzlePos, endPos, colliders);
      if (rampHit && rampHit.t < bestT) {
        bestT = rampHit.t;
        bestHitPos = rampHit.point;
      }
    }
    const terHit = raycastTerrain(muzzlePos, dir, maxRange * bestT);
    if (terHit) {
      const tTer = terHit.dist / maxRange;
      if (tTer < bestT) {
        bestT = tTer;
        bestHitPos = terHit.point;
      }
    }

    // Pure structure intersection check before actor resolution
    let hitStructure: StructureHitResult | null = null;
    if (structureHooks?.querySegmentHit) {
      const sHit = structureHooks.querySegmentHit(muzzlePos, endPos, actor.team);
      if (sHit && sHit.t < bestT) {
        bestT = sHit.t;
        bestHitPos = sHit.point;
        hitStructure = sHit;
      }
    }

    // Check enemy actors along the beam (supports authoritative server hitscan lag rewind)
    let hitVictim: ActorState | null = null;
    let hitVictimPose: RewoundActorPose | null = null;
    for (let i = 0; i < actors.length; i++) {
      const other = actors[i];
      if (!other.alive || other.id === actor.id || other.team === actor.team) continue;
      const rewound = rewoundPoses?.get(other.id);
      const useRewound = Boolean(rewound && rewound.alive);
      const px = useRewound ? rewound!.x : other.pos.x;
      const py = useRewound ? rewound!.y : other.pos.y;
      const pz = useRewound ? rewound!.z : other.pos.z;
      const center: Vec3 = {
        x: px,
        y: py + PHYSICS.PLAYER_HEIGHT * 0.55,
        z: pz,
      };
      const hit = segmentSphereHit(muzzlePos, endPos, center, cfg.hitRadius);
      if (hit.hit && hit.t < bestT) {
        bestT = hit.t;
        bestHitPos = hit.point;
        hitVictim = other;
        hitVictimPose = useRewound
          ? rewound!
          : { x: other.pos.x, y: other.pos.y, z: other.pos.z, alive: other.alive, grounded: other.grounded };
        hitStructure = null;
      }
    }

    const clippedEnd: Vec3 = bestHitPos ?? {
      x: muzzlePos.x + dir.x * maxRange * bestT,
      y: muzzlePos.y + dir.y * maxRange * bestT,
      z: muzzlePos.z + dir.z * maxRange * bestT,
    };

    if (hitVictim) {
      const evalPose = hitVictimPose ?? {
        x: hitVictim.pos.x,
        y: hitVictim.pos.y,
        z: hitVictim.pos.z,
        alive: hitVictim.alive,
        grounded: hitVictim.grounded,
      };
      const alt = getAltitudeAboveSupport(evalPose, colliders);
      const airshot = !evalPose.grounded && alt > CTF.AIRSHOT_MIN_ALTITUDE;
      const baseDmg = airshot && cfg.airshotDamage ? cfg.airshotDamage : cfg.directDamage;
      applyDamageToActor(
        hitVictim,
        actor.id,
        actor.team,
        'laser',
        baseDmg * energyScale,
        true,
        airshot,
        events,
        actor.pos,
        actor.pos
      );
    } else if (hitStructure && structureHooks?.applyStructureHit) {
      structureHooks.applyStructureHit(
        hitStructure,
        cfg.directDamage * energyScale * (cfg.structureDamageMult ?? 1),
        actor.id
      );
    } else if (!structureHooks?.querySegmentHit && structureHooks?.onDirectHit) {
      const sHit = structureHooks.onDirectHit(
        muzzlePos,
        clippedEnd,
        cfg.directDamage * energyScale * (cfg.structureDamageMult ?? 1),
        actor.id,
        actor.team
      );
      if (sHit) {
        bestHitPos = sHit.point;
      }
    }

    events.push({
      type: 'beam',
      weapon: 'laser',
      from: muzzlePos,
      to: bestHitPos ?? clippedEnd,
      hitPos: bestHitPos,
      team: actor.team,
      shooterId: actor.id,
    });
    return null;
  }

  // Apply weapon spread
  let dx = aimDir.x;
  let dy = aimDir.y;
  let dz = aimDir.z;
  if (cfg.spreadRad > 0) {
    dx += (rng() - 0.5) * 2 * cfg.spreadRad;
    dy += (rng() - 0.5) * 2 * cfg.spreadRad;
    dz += (rng() - 0.5) * 2 * cfg.spreadRad;
  }
  const norm = Math.hypot(dx, dy, dz) || 1;
  const dir: Vec3 = { x: dx / norm, y: dy / norm, z: dz / norm };

  const muzzlePos: Vec3 = {
    x: actor.pos.x + dir.x * 1.05,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16 + dir.y * 1.05,
    z: actor.pos.z + dir.z * 1.05,
  };

  const vel = computeInheritedVelocity(dir, cfg.muzzleSpeed, actor.vel, cfg.inheritance);

  const proj: ProjectileState = {
    id: nextId.value++,
    weapon: actor.weapon,
    ownerId: actor.id,
    team: actor.team,
    pos: { ...muzzlePos },
    prevPos: { ...muzzlePos },
    vel,
    age: 0,
    maxAge: cfg.maxAge,
    bouncesLeft: cfg.bounces,
    active: true,
    originPos: { ...actor.pos },
  };

  projectiles.push(proj);
  actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
  actor.weaponCooldown = cfg.cooldown;
  events.push({ type: 'fire', weapon: actor.weapon, pos: muzzlePos, shooterId: actor.id, vel: { ...vel }, shooterPos: { ...actor.pos } });
  return proj;
}

export function tryThrowBeltGrenade(
  actor: ActorState,
  aimDir: Vec3,
  projectiles: ProjectileState[],
  nextId: { value: number },
  events: WeaponEvent[]
): ProjectileState | null {
  if (!actor.alive) return null;
  if (actor.beltGrenades <= 0 || actor.beltGrenadeCooldown > 0) return null;
  const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
  const kind: BeltGrenadeKind = cls.beltGrenade;
  const cfg = BELT_GRENADES[kind];

  const norm = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const dir: Vec3 = { x: aimDir.x / norm, y: aimDir.y / norm, z: aimDir.z / norm };
  const muzzlePos: Vec3 = {
    x: actor.pos.x + dir.x * 0.9,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.12 + dir.y * 0.9,
    z: actor.pos.z + dir.z * 0.9,
  };
  const vel = computeInheritedVelocity(dir, cfg.throwSpeed, actor.vel, cfg.inheritance);
  vel.y += 4.2;

  const proj: ProjectileState = {
    id: nextId.value++,
    weapon: 'grenade',
    beltKind: kind,
    ownerId: actor.id,
    team: actor.team,
    pos: { ...muzzlePos },
    prevPos: { ...muzzlePos },
    vel,
    age: 0,
    maxAge: cfg.fuseSec,
    bouncesLeft: cfg.bounces,
    active: true,
    originPos: { ...actor.pos },
  };
  projectiles.push(proj);
  actor.beltGrenades = Math.max(0, actor.beltGrenades - 1);
  actor.beltGrenadeCooldown = cfg.cooldownSec;
  events.push({
    type: 'fire',
    weapon: 'grenade',
    pos: muzzlePos,
    shooterId: actor.id,
    vel: { ...vel },
    shooterPos: { ...actor.pos },
    isBeltGrenade: true,
  });
  return proj;
}

function applyDamageToActor(
  victim: ActorState,
  attackerId: string,
  attackerTeam: Team,
  weapon: WeaponId,
  damage: number,
  direct: boolean,
  airshot: boolean,
  events: WeaponEvent[],
  sourcePos?: Vec3,
  distanceOriginPos?: Vec3
): void {
  if (!victim.alive || damage <= 0) return;

  // Prevent friendly fire on teammates (self-damage is allowed & capped for disc-boosting)
  const isSelf = victim.id === attackerId;
  if (!isSelf && victim.team === attackerTeam) return;

  let finalDamage = damage;
  let shieldAbsorbed = false;
  if (!isSelf && victim.pack === 'shield' && victim.packActive && victim.energy > 0) {
    const desiredAbsorb = finalDamage * PACKS.shield.absorbFraction;
    const maxAbsorbable = victim.energy / PACKS.shield.energyPerHpAbsorbed;
    const absorbed = Math.min(desiredAbsorb, maxAbsorbable);
    if (absorbed > 0.01) {
      shieldAbsorbed = true;
    }
    victim.energy = Math.max(0, victim.energy - absorbed * PACKS.shield.energyPerHpAbsorbed);
    finalDamage = Math.max(0, finalDamage - absorbed);
    if (victim.energy <= 0.05) {
      victim.packActive = false;
    }
  }
  const refOrigin = distanceOriginPos ?? sourcePos;
  const hitDistance = refOrigin
    ? Math.hypot(victim.pos.x - refOrigin.x, victim.pos.y - refOrigin.y, victim.pos.z - refOrigin.z)
    : undefined;
  const victimSpeed = Math.hypot(victim.vel.x, victim.vel.y, victim.vel.z);

  victim.health = Math.max(0, victim.health - finalDamage);
  events.push({
    type: 'hit',
    attackerId,
    victimId: victim.id,
    damage: finalDamage,
    weapon,
    direct,
    airshot,
    shooterPos: sourcePos ? { ...sourcePos } : undefined,
    victimPos: { ...victim.pos },
    hitDistance,
    victimSpeed,
    shieldAbsorbed: shieldAbsorbed || undefined,
  });

  if (victim.health <= 0) {
    victim.alive = false;
    victim.respawnTimer = CTF.RESPAWN_DELAY_SEC;
    victim.deaths += 1;
    events.push({
      type: 'kill',
      attackerId,
      victimId: victim.id,
      weapon,
      airshot,
      victimPos: { ...victim.pos },
    });
  }
}

function detonateProjectile(
  proj: ProjectileState,
  impactPos: Vec3,
  directVictim: ActorState | null,
  actors: ActorState[],
  colliders: WorldColliders,
  events: WeaponEvent[],
  impactNormal: Vec3 = { x: 0, y: 1, z: 0 },
  structureHooks?: StructureDamageHooks,
  directStructureHit: StructureHitResult | null = null
): void {
  proj.active = false;
  const baseCfg = WEAPONS[proj.weapon];
  const beltCfg = proj.beltKind ? BELT_GRENADES[proj.beltKind] : null;
  const cfg: { directDamage: number; splashDamageMin: number; splashRadius: number; knockback: number; selfDamageCap: number; structureDamageMult?: number } = proj.fromTurret
    ? {
        ...baseCfg,
        directDamage: 16,
        splashDamageMin: 6,
        splashRadius: 2.5,
        knockback: 4,
        selfDamageCap: 0,
        structureDamageMult: 0,
      }
    : beltCfg
      ? {
          ...baseCfg,
          directDamage: beltCfg.directDamage,
          splashDamageMin: beltCfg.splashDamageMin,
          splashRadius: beltCfg.splashRadius,
          knockback: beltCfg.knockback,
          selfDamageCap: beltCfg.selfDamageCap,
          structureDamageMult: beltCfg.structureDamageMult,
        }
      : baseCfg;
  const concussEnemyFlag = beltCfg ? beltCfg.concussEnemyFlag : false;
  const surface = getSurfaceType(impactPos, colliders);

  events.push({
    type: 'explode',
    weapon: proj.weapon,
    pos: { ...impactPos },
    radius: cfg.splashRadius,
    direct: directVictim !== null,
    normal: { ...impactNormal },
    surface,
  });

  if (directVictim && directVictim.alive) {
    const isSelf = directVictim.id === proj.ownerId;
    const isEnemy = directVictim.team !== proj.team;
    const altitude = getAltitudeAboveSupport(directVictim.pos, colliders);
    const airshot =
      (proj.weapon === 'discus' ||
        proj.weapon === 'plasma' ||
        proj.weapon === 'mortar' ||
        proj.weapon === 'grenade') &&
      isEnemy &&
      !directVictim.grounded &&
      altitude > CTF.AIRSHOT_MIN_ALTITUDE;

    const shooterActor = actors.find((a) => a.id === proj.ownerId);
    const dmg = isSelf ? Math.min(cfg.directDamage, cfg.selfDamageCap) : cfg.directDamage;
    applyDamageToActor(
      directVictim,
      proj.ownerId,
      proj.team,
      proj.weapon,
      dmg,
      true,
      airshot,
      events,
      proj.prevPos,
      proj.originPos ?? shooterActor?.pos ?? proj.prevPos
    );

    if (cfg.knockback > 0 && (isSelf || isEnemy)) {
      const impScale = (ARMOR_CLASSES[directVictim.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).impulseScale;
      const inv = 1 / (Math.hypot(proj.vel.x, proj.vel.y, proj.vel.z) || 1);
      directVictim.vel.x += proj.vel.x * inv * cfg.knockback * impScale * 0.65;
      directVictim.vel.y += Math.max(4, proj.vel.y * inv * cfg.knockback * impScale * 0.4 + 4.5);
      directVictim.vel.z += proj.vel.z * inv * cfg.knockback * impScale * 0.65;
    }
    if (concussEnemyFlag && isEnemy && !isSelf) {
      events.push({
        type: 'flag_concuss',
        attackerId: proj.ownerId,
        victimId: directVictim.id,
        pos: { ...directVictim.pos },
      });
    }
  }

  // Splash damage & radial knockback (enables Arc Discus / Grenade disc-boosting)
  if (cfg.splashRadius > 0) {
    for (let i = 0; i < actors.length; i++) {
      const target = actors[i];
      if (!target.alive) continue;
      if (directVictim && target.id === directVictim.id) continue;

      const isSelf = target.id === proj.ownerId;
      const isEnemy = target.team !== proj.team;
      if (!isSelf && !isEnemy) continue;

      const impScale = (ARMOR_CLASSES[target.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).impulseScale;
      const falloff = applyRadialImpulse(
        target.pos,
        target.vel,
        impactPos,
        cfg.splashRadius,
        cfg.knockback,
        impScale
      );

      if (falloff > 0) {
        if (concussEnemyFlag && isEnemy && !isSelf) {
          events.push({
            type: 'flag_concuss',
            attackerId: proj.ownerId,
            victimId: target.id,
            pos: { ...target.pos },
          });
        }
        const rawSplash =
          cfg.splashDamageMin + (cfg.directDamage * 0.85 - cfg.splashDamageMin) * falloff;
        const dmg = isSelf ? Math.min(rawSplash, cfg.selfDamageCap) : rawSplash;
        applyDamageToActor(
          target,
          proj.ownerId,
          proj.team,
          proj.weapon,
          dmg,
          false,
          false,
          events,
          impactPos
        );
      }
    }
  }

  const structMult = cfg.structureDamageMult ?? 1.0;
  if (!proj.fromTurret && structMult > 0) {
    if (cfg.splashRadius > 0) {
      if (structureHooks?.onExplosion) {
        structureHooks.onExplosion(
          impactPos,
          cfg.splashRadius,
          cfg.directDamage,
          structMult,
          proj.ownerId,
          proj.team
        );
      }
    } else if (directStructureHit && structureHooks?.applyStructureHit) {
      structureHooks.applyStructureHit(
        directStructureHit,
        cfg.directDamage * structMult,
        proj.ownerId
      );
    }
  }
}

export function stepProjectiles(
  projectiles: ProjectileState[],
  actors: ActorState[],
  colliders: WorldColliders,
  dt: number,
  structureHooks?: StructureDamageHooks
): WeaponEvent[] {
  const events: WeaponEvent[] = [];

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    if (!p.active) continue;

    const cfg = WEAPONS[p.weapon];
    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;

    p.vel.y -= cfg.gravity * dt;
    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    p.pos.z += p.vel.z * dt;
    p.age += dt;

    // 1. Find earliest world impact across solid boxes, base ramps, and terrain
    let bestWorldHit: WorldHit | null = segmentBoxHit(p.prevPos, p.pos, colliders);

    const rampHit = segmentRampHit(p.prevPos, p.pos, colliders);
    if (rampHit && (!bestWorldHit || rampHit.t < bestWorldHit.t)) {
      bestWorldHit = rampHit;
    }

    let bestStructureHit: StructureHitResult | null = null;
    if (structureHooks?.querySegmentHit && !p.fromTurret) {
      const sHit = structureHooks.querySegmentHit(p.prevPos, p.pos, p.team);
      if (sHit && (!bestWorldHit || sHit.t < bestWorldHit.t)) {
        bestWorldHit = { t: sHit.t, point: sHit.point, normal: sHit.normal };
        bestStructureHit = sHit;
      }
    }
    const groundY = getHeight(p.pos.x, p.pos.z);
    if (p.pos.y <= groundY) {
      const prevGroundY = getHeight(p.prevPos.x, p.prevPos.z);
      const prevClear = p.prevPos.y - prevGroundY;
      const currClear = p.pos.y - groundY;
      const terrainT =
        prevClear <= 0
          ? 0
          : Math.max(0, Math.min(1, prevClear / Math.max(1e-6, prevClear - currClear)));
      if (!bestWorldHit || terrainT < bestWorldHit.t) {
        const hx = p.prevPos.x + (p.pos.x - p.prevPos.x) * terrainT;
        const hz = p.prevPos.z + (p.pos.z - p.prevPos.z) * terrainT;
        const hy = getHeight(hx, hz) + 0.05;
        bestWorldHit = {
          t: terrainT,
          point: { x: hx, y: hy, z: hz },
          normal: getNormal(hx, hz),
        };
        bestStructureHit = null;
      }
    }

    // 2. Swept segment-vs-sphere check against actors
    let bestVictim: ActorState | null = null;
    let bestActorT = Infinity;
    let bestHitPoint: Vec3 | null = null;

    for (let j = 0; j < actors.length; j++) {
      const actor = actors[j];
      if (!actor.alive) continue;
      if (actor.id === p.ownerId && p.age < 0.1) continue;
      if (actor.id !== p.ownerId && actor.team === p.team) continue;

      const center: Vec3 = {
        x: actor.pos.x,
        y: actor.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55,
        z: actor.pos.z,
      };
      const res = segmentSphereHit(p.prevPos, p.pos, center, cfg.hitRadius);
      if (res.hit && res.t < bestActorT) {
        bestActorT = res.t;
        bestVictim = actor;
        bestHitPoint = res.point;
      }
    }

    // 3. Resolve whichever impact occurred first along the swept segment
    if (bestVictim && bestHitPoint && (!bestWorldHit || bestActorT <= bestWorldHit.t)) {
      detonateProjectile(p, bestHitPoint, bestVictim, actors, colliders, events, { x: 0, y: 1, z: 0 }, structureHooks, null);
      continue;
    }

    if (bestWorldHit) {
      if (p.bouncesLeft > 0) {
        p.bouncesLeft -= 1;
        const n = bestWorldHit.normal;
        const vn = p.vel.x * n.x + p.vel.y * n.y + p.vel.z * n.z;
        const rest = p.beltKind ? BELT_GRENADES[p.beltKind].restitution : cfg.restitution;
        p.vel.x = (p.vel.x - 2 * vn * n.x) * rest;
        p.vel.y = (p.vel.y - 2 * vn * n.y) * rest;
        p.vel.z = (p.vel.z - 2 * vn * n.z) * rest;
        p.pos.x = bestWorldHit.point.x + n.x * 0.15;
        p.pos.y = bestWorldHit.point.y + n.y * 0.15;
        p.pos.z = bestWorldHit.point.z + n.z * 0.15;
        events.push({ type: 'bounce', pos: { ...p.pos }, normal: { ...n }, surface: getSurfaceType(bestWorldHit.point, colliders) });
        continue;
      }
      detonateProjectile(p, bestWorldHit.point, null, actors, colliders, events, bestWorldHit.normal, structureHooks, bestStructureHit);
      continue;
    }

    // 4. Fuse / max age expiry
    if (p.age >= p.maxAge) {
      if (cfg.splashRadius > 0) {
        detonateProjectile(p, p.pos, null, actors, colliders, events, { x: 0, y: 1, z: 0 }, structureHooks);
      } else {
        p.active = false;
      }
    }
  }

  // Compact active projectiles in place
  let write = 0;
  for (let i = 0; i < projectiles.length; i++) {
    if (projectiles[i].active) {
      projectiles[write++] = projectiles[i];
    }
  }
  projectiles.length = write;

  return events;
}
