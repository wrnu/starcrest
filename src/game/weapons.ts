import { ARMOR_CLASSES, BELT_GRENADES, CTF, getActorMaxEnergy, isEnergyOnlyWeapon, PACKS, PHYSICS, WEAPONS } from './config';
import { applyRadialImpulse, getAltitudeAboveSupport, isColliderSolidForTeam } from './physics';
import { forEachSegmentCylinder } from './spatialGrid';
import { getSurfaceType } from './surface';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { areActorsHostile, canDamageActor, type CombatRulesContext } from './modes';
import type {
  AABBCollider,
  ActiveForceFields,
  ActorState,
  BeaconState,
  BeltGrenadeKind,
  CylinderCollider,
  DeployableKind,
  PackId,
  PaintedTargetState,
  ProjectileFuseMode,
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
  | { type: 'bounce'; pos: Vec3; normal?: Vec3; surface?: SurfaceType; weapon?: WeaponId }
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
      mineDisc?: boolean;
    }
  | {
      type: 'kill';
      attackerId: string;
      victimId: string;
      weapon: WeaponId;
      airshot: boolean;
      victimPos?: Vec3;
      teamkill?: boolean;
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
    }
  | {
      type: 'crater';
      victimId: string;
      damage: number;
      impactSpeed: number;
      kind: 'ground' | 'wall';
      pos: Vec3;
      lethal: boolean;
    }
  | {
      type: 'repair_kit_use';
      actorId: string;
      pos: Vec3;
    }
  | {
      type: 'drop_pickup';
      actorId: string;
      weapon: WeaponId;
      ammoAdded: number;
      grenadesAdded: number;
      minesAdded: number;
      repairKitAdded: boolean;
      pos: Vec3;
    }
  | {
      type: 'elf_beam';
      shooterId: string;
      targetId: string;
      from: Vec3;
      to: Vec3;
      team: Team;
    }
  | {
      type: 'target_paint';
      shooterId: string;
      team: Team;
      from: Vec3;
      to: Vec3;
    }
  | {
      type: 'mine_throw';
      actorId: string;
      team: Team;
      pos: Vec3;
    }
  | {
      type: 'mine_arm';
      mineId: number;
      team: Team;
      pos: Vec3;
    }
  | {
      type: 'mine_explode';
      mineId: number;
      team: Team;
      pos: Vec3;
      radius: number;
      mineDisc: boolean;
      attackerId: string;
    }
  | {
      type: 'beacon_place';
      actorId: string;
      team: Team;
      pos: Vec3;
    }
  | {
      type: 'deploy_place';
      actorId: string;
      team: Team;
      kind: DeployableKind;
      pos: Vec3;
    }
  | {
      type: 'deploy_fail';
      actorId: string;
      reason: string;
    }
  | {
      type: 'deploy_destroyed';
      deployableId: string;
      team: Team;
      kind: DeployableKind;
      attackerId: string;
      pos: Vec3;
    };

export interface StructureHitResult {
  t: number;
  point: Vec3;
  normal: Vec3;
  targetKind: 'generator' | 'turret' | 'outpost_turret' | 'radar' | 'terminal' | 'vehicle_pad' | 'deployable' | 'beacon';
  team: Team;
  turretIndex?: number;
  terminalIndex?: number;
  deployableId?: string;
  beaconId?: number;
}

export interface StructureDamageHooks {
  onExplosion?: (
    pos: Vec3,
    radius: number,
    baseDamage: number,
    structureMult: number,
    attackerId: string,
    attackerTeam: Team,
    impactNormal?: Vec3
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
  checkMineShot?: (
    from: Vec3,
    to: Vec3,
    shooterId: string,
    shooterTeam: Team,
    weapon: WeaponId,
    events: WeaponEvent[]
  ) => { t: number; point: Vec3 } | null;
  getBeaconDamageMult?: (victim: ActorState, attackerTeam: Team) => number;
  queryVehicleHit?: (
    from: Vec3,
    to: Vec3,
    attackerTeam: Team,
    ignoreVehicleId?: number | null
  ) => { vehicleId: number; t: number; point: Vec3 } | null;
  applyVehicleHit?: (
    vehicleId: number,
    damage: number,
    attackerId: string,
    attackerTeam: Team
  ) => void;
  onVehicleExplosion?: (
    pos: Vec3,
    radius: number,
    baseDamage: number,
    attackerId: string,
    attackerTeam: Team,
    impactNormal?: Vec3,
    excludeVehicleId?: number | null
  ) => void;
  onVehicleRepairBeam?: (
    actor: ActorState,
    origin: Vec3,
    dir: Vec3,
    range: number,
    healAmount: number
  ) => Vec3 | null;
  onVehicleElfDrain?: (
    actor: ActorState,
    origin: Vec3,
    dir: Vec3,
    range: number,
    dt: number
  ) => { vehicleId: number; point: Vec3 } | null;
  getVehicleTargetPos?: (vehicleId: number) => Vec3 | null;
  beacons?: readonly BeaconState[];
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
  terminalMenuOpen: boolean,
  commandCircuitOpen = false,
  pilotingTurret = false
): 1 | 2.5 | 5 {
  if (!alive || terminalMenuOpen || commandCircuitOpen || pilotingTurret) return 1;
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

export interface MortarBallisticSolution {
  pitchRad: number;
  yawRad: number;
  aimPoint: Vec3;
  timeOfFlight: number;
  inRange: boolean;
}

/**
 * Pure quadratic projectile-motion solver for Fusion Mortar firing at a painted target.
 * Selects the lower direct-arc solution if terrain-clear, otherwise falls back to the high arc.
 */
export function computeMortarBallisticAim(
  origin: Vec3,
  target: Vec3,
  speed: number,
  gravity: number,
  maxRange = 280,
  map: MapDefinition = DEFAULT_MAP
): MortarBallisticSolution | null {
  if (!Number.isFinite(speed) || speed <= 1 || !Number.isFinite(gravity) || gravity <= 0.1) {
    return null;
  }
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const horizDist = Math.hypot(dx, dz);
  if (horizDist < 1.0) return null;

  const yawRad = Math.atan2(-dx, -dz);
  const v2 = speed * speed;
  const k = (gravity * horizDist * horizDist) / (2 * v2);
  const disc = horizDist * horizDist - 4 * k * (dy + k);

  if (horizDist > maxRange || disc < 0) {
    const fallbackPitch = Math.PI * 0.25;
    const cosP = Math.cos(fallbackPitch);
    return {
      pitchRad: fallbackPitch,
      yawRad,
      aimPoint: {
        x: origin.x - Math.sin(yawRad) * cosP * Math.min(horizDist, maxRange),
        y: origin.y + Math.sin(fallbackPitch) * Math.min(horizDist, maxRange),
        z: origin.z - Math.cos(yawRad) * cosP * Math.min(horizDist, maxRange),
      },
      timeOfFlight: horizDist / Math.max(1, speed * cosP),
      inRange: false,
    };
  }

  const sqrtD = Math.sqrt(disc);
  const uLow = (horizDist - sqrtD) / (2 * k);
  const uHigh = (horizDist + sqrtD) / (2 * k);

  const pitchLow = Math.atan(uLow);
  const pitchHigh = Math.atan(uHigh);

  const clearsTerrain = (pitch: number): boolean => {
    const cosP = Math.cos(pitch);
    if (cosP < 0.08) return false;
    const tof = horizDist / (speed * cosP);
    const vx = (-Math.sin(yawRad) * cosP) * speed;
    const vy = Math.sin(pitch) * speed;
    const vz = (-Math.cos(yawRad) * cosP) * speed;
    for (let i = 1; i <= 5; i++) {
      const t = (tof * i) / 6;
      const sx = origin.x + vx * t;
      const sy = origin.y + vy * t - 0.5 * gravity * t * t;
      const sz = origin.z + vz * t;
      if (sy <= map.getHeight(sx, sz) + 0.4) return false;
    }
    return true;
  };

  let chosenPitch = pitchLow;
  if (!clearsTerrain(pitchLow) && clearsTerrain(pitchHigh)) {
    chosenPitch = pitchHigh;
  }
  chosenPitch = Math.max(-1.35, Math.min(1.42, chosenPitch));

  const cosP = Math.cos(chosenPitch);
  const timeOfFlight = horizDist / Math.max(1, speed * cosP);
  const aimDist = Math.min(horizDist, 120);
  const aimPoint: Vec3 = {
    x: origin.x - Math.sin(yawRad) * cosP * aimDist,
    y: origin.y + Math.sin(chosenPitch) * aimDist,
    z: origin.z - Math.cos(yawRad) * cosP * aimDist,
  };

  return {
    pitchRad: chosenPitch,
    yawRad,
    aimPoint,
    timeOfFlight,
    inRange: true,
  };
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

interface BoxCluster {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  boxes: WorldColliders['boxes'];
}

const boxClusterCache = new WeakMap<
  WorldColliders,
  { len: number; version: number; clusters: BoxCluster[] }
>();

function getBoxClusters(colliders: WorldColliders): BoxCluster[] {
  const len = colliders.boxes.length;
  const version = colliders.version ?? 0;
  const cached = boxClusterCache.get(colliders);
  if (cached && cached.len === len && cached.version === version) return cached.clusters;
  const north: WorldColliders['boxes'] = [];
  const mid: WorldColliders['boxes'] = [];
  const south: WorldColliders['boxes'] = [];
  for (let i = 0; i < len; i++) {
    const b = colliders.boxes[i];
    const cz = (b.minZ + b.maxZ) * 0.5;
    if (cz < -120) north.push(b);
    else if (cz > 120) south.push(b);
    else mid.push(b);
  }
  const clusters: BoxCluster[] = [];
  for (const list of [north, mid, south]) {
    if (list.length === 0) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
      if (b.minZ < minZ) minZ = b.minZ;
      if (b.maxZ > maxZ) maxZ = b.maxZ;
    }
    clusters.push({ minX, maxX, minY, maxY, minZ, maxZ, boxes: list });
  }
  boxClusterCache.set(colliders, { len, version, clusters });
  return clusters;
}

export function segmentSingleBoxHit(
  a: Vec3,
  b: Vec3,
  box: AABBCollider
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  let tmin = 0;
  let tmax = 1;
  let nx = 0;
  let ny = 1;
  let nz = 0;

  if (Math.abs(dx) < 1e-7) {
    if (a.x < box.minX || a.x > box.maxX) return null;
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
    if (tmin > tmax) return null;
  }

  if (Math.abs(dy) < 1e-7) {
    if (a.y < box.minY || a.y > box.maxY) return null;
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
    if (tmin > tmax) return null;
  }

  if (Math.abs(dz) < 1e-7) {
    if (a.z < box.minZ || a.z > box.maxZ) return null;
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
    if (tmin > tmax) return null;
  }

  if (tmin < 0 || tmin > 1) return null;
  return {
    t: tmin,
    point: {
      x: a.x + dx * tmin,
      y: a.y + dy * tmin,
      z: a.z + dz * tmin,
    },
    normal: { x: nx, y: ny, z: nz },
  };
}

export function segmentBoxHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders,
  actorTeam?: Team | null,
  activeForceFields?: ActiveForceFields,
  ignoreStructureId?: string
): WorldHit | null {
  const boxesLen = colliders.boxes.length;
  if (boxesLen === 0) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const segMinX = a.x < b.x ? a.x : b.x;
  const segMaxX = a.x > b.x ? a.x : b.x;
  const segMinY = a.y < b.y ? a.y : b.y;
  const segMaxY = a.y > b.y ? a.y : b.y;
  const segMinZ = a.z < b.z ? a.z : b.z;
  const segMaxZ = a.z > b.z ? a.z : b.z;

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  const clusters = boxesLen > 12 ? getBoxClusters(colliders) : null;
  const clusterCount = clusters ? clusters.length : 1;
  for (let c = 0; c < clusterCount; c++) {
    let list: WorldColliders['boxes'];
    if (clusters) {
      const cl = clusters[c];
      if (
        segMaxX < cl.minX || segMinX > cl.maxX ||
        segMaxY < cl.minY || segMinY > cl.maxY ||
        segMaxZ < cl.minZ || segMinZ > cl.maxZ
      ) {
        continue;
      }
      list = cl.boxes;
    } else {
      list = colliders.boxes;
    }
    for (let i = 0; i < list.length; i++) {
      const box = list[i];
      if (
        segMaxX < box.minX || segMinX > box.maxX ||
        segMaxY < box.minY || segMinY > box.maxY ||
        segMaxZ < box.minZ || segMinZ > box.maxZ
      ) {
        continue;
      }
      if (ignoreStructureId && box.structureId === ignoreStructureId) continue;
      if (!isColliderSolidForTeam(box, actorTeam, activeForceFields)) continue;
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

    // Sloped top plane equation: f(t) = (a.y + dy*t) - rampY(axis) = f0 + df*t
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

    if (r.thickness !== undefined && r.thickness > 0) {
      // Elevated/hollow sloped beam: parallel slab -thickness <= f(t) <= 0
      if (Math.abs(df) < 1e-7) {
        if (f0 > 0 || f0 < -r.thickness) continue;
      } else {
        const invLen = 1 / Math.hypot(snx, 1, snz);
        const topNx = snx * invLen;
        const topNy = invLen;
        const topNz = snz * invLen;
        const tTop = -f0 / df;
        const tBot = (-r.thickness - f0) / df;
        if (df < 0) {
          // Entering through top plane, exiting through parallel bottom plane
          if (tTop > tmin) {
            tmin = tTop;
            nx = topNx;
            ny = topNy;
            nz = topNz;
          }
          if (tBot < tmax) tmax = tBot;
        } else {
          // Entering through parallel bottom plane, exiting through top plane
          if (tBot > tmin) {
            tmin = tBot;
            nx = -topNx;
            ny = -topNy;
            nz = -topNz;
          }
          if (tTop < tmax) tmax = tTop;
        }
        if (tmin > tmax) continue;
      }
    } else {
      // Solid ground-anchored wedge: y >= min(yStart, yEnd) and f(t) <= 0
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

/**
 * Analytical swept segment vs finite vertical cylinder intersection.
 * Handles origin-inside (t = 0), curved radial side wall, and flat top/bottom caps
 * with zero NaNs for vertical, horizontal, or tangent segments.
 */
export function segmentSingleCylinderHit(
  a: Vec3,
  b: Vec3,
  cyl: CylinderCollider
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const ox = a.x - cyl.x;
  const oz = a.z - cyl.z;
  const r = cyl.radius;
  if (r <= 0) return null;
  const rSq = r * r;

  // Origin starts inside finite cylinder: immediately report hit at t = 0 so shots never tunnel through
  const origDistSq = ox * ox + oz * oz;
  if (origDistSq <= rSq && a.y >= cyl.minY && a.y <= cyl.maxY) {
    const dTop = cyl.maxY - a.y;
    const dBot = a.y - cyl.minY;
    const origDist = Math.sqrt(origDistSq);
    const dSide = r - origDist;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    if (dTop <= dBot && dTop <= dSide) {
      ny = 1;
    } else if (dBot <= dSide) {
      ny = -1;
    } else if (origDist > 1e-6) {
      nx = ox / origDist;
      nz = oz / origDist;
    } else {
      const hLen = Math.hypot(dx, dz);
      if (hLen > 1e-6) {
        nx = -dx / hLen;
        nz = -dz / hLen;
      } else {
        nx = 1;
      }
    }
    return {
      t: 0,
      point: { x: a.x, y: a.y, z: a.z },
      normal: { x: nx, y: ny, z: nz },
    };
  }

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  // 1. Curved side wall: (ox + t*dx)^2 + (oz + t*dz)^2 = r^2
  const qa = dx * dx + dz * dz;
  if (qa > 1e-10) {
    const qb = 2 * (ox * dx + oz * dz);
    const qc = origDistSq - rSq;
    const disc = qb * qb - 4 * qa * qc;
    if (disc >= 0) {
      const tSide = (-qb - Math.sqrt(disc)) / (2 * qa);
      if (tSide >= 0 && tSide <= 1 && tSide < bestT) {
        const hy = a.y + dy * tSide;
        if (hy >= cyl.minY && hy <= cyl.maxY) {
          const px = a.x + dx * tSide;
          const pz = a.z + dz * tSide;
          const rx = px - cyl.x;
          const rz = pz - cyl.z;
          const invR = 1 / Math.max(1e-6, Math.hypot(rx, rz));
          bestT = tSide;
          bestNx = rx * invR;
          bestNy = 0;
          bestNz = rz * invR;
        }
      }
    }
  }

  // 2. Top cap (y = cyl.maxY, downward entry)
  if (dy < -1e-7) {
    const tTop = (cyl.maxY - a.y) / dy;
    if (tTop >= 0 && tTop <= 1 && tTop < bestT) {
      const px = a.x + dx * tTop;
      const pz = a.z + dz * tTop;
      const rx = px - cyl.x;
      const rz = pz - cyl.z;
      if (rx * rx + rz * rz <= rSq) {
        bestT = tTop;
        bestNx = 0;
        bestNy = 1;
        bestNz = 0;
      }
    }
  }

  // 3. Bottom cap (y = cyl.minY, upward entry)
  if (dy > 1e-7) {
    const tBot = (cyl.minY - a.y) / dy;
    if (tBot >= 0 && tBot <= 1 && tBot < bestT) {
      const px = a.x + dx * tBot;
      const pz = a.z + dz * tBot;
      const rx = px - cyl.x;
      const rz = pz - cyl.z;
      if (rx * rx + rz * rz <= rSq) {
        bestT = tBot;
        bestNx = 0;
        bestNy = -1;
        bestNz = 0;
      }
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

/**
 * Spatial-grid-accelerated segment vs all world CylinderColliders (rocks, trees, beacons).
 */
export function segmentCylinderHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): WorldHit | null {
  if (!colliders.cylinders || colliders.cylinders.length === 0) return null;
  const segMinY = a.y < b.y ? a.y : b.y;
  const segMaxY = a.y > b.y ? a.y : b.y;
  let bestHit: WorldHit | null = null;
  forEachSegmentCylinder(colliders, a.x, a.z, b.x, b.z, (c) => {
    if (segMaxY < c.minY || segMinY > c.maxY) return;
    const hit = segmentSingleCylinderHit(a, b, c);
    if (hit && (!bestHit || hit.t < bestHit.t)) {
      bestHit = hit;
    }
  });
  return bestHit;
}

/**
 * Unified solid world obstacle intersection across AABB boxes, ramps, and cylinders.
 */
export function segmentSolidHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders,
  actorTeam?: Team | null,
  activeForceFields?: ActiveForceFields,
  ignoreStructureId?: string
): WorldHit | null {
  let best: WorldHit | null = segmentBoxHit(
    a,
    b,
    colliders,
    actorTeam,
    activeForceFields,
    ignoreStructureId
  );
  const rampHit = segmentRampHit(a, b, colliders);
  if (rampHit && (!best || rampHit.t < best.t)) {
    best = rampHit;
  }
  const cylHit = segmentCylinderHit(a, b, colliders);
  if (cylHit && (!best || cylHit.t < best.t)) {
    best = cylHit;
  }
  return best;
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
  if (actor.mineCooldown > 0) {
    actor.mineCooldown = Math.max(0, actor.mineCooldown - dt);
  }
  if (actor.beaconCooldown > 0) {
    actor.beaconCooldown = Math.max(0, actor.beaconCooldown - dt);
  }
  if (actor.weapon === 'chaingun' && firing && actor.alive && actor.ammo.chaingun > 0) {
    actor.chaingunSpin = Math.min(WEAPONS.chaingun.spinUp, actor.chaingunSpin + dt);
  } else {
    actor.chaingunSpin = Math.max(0, actor.chaingunSpin - dt * 1.5);
    if ((actor.chaingunBloom ?? 0) > 0) {
      actor.chaingunBloom = Math.max(0, (actor.chaingunBloom ?? 0) - dt * 1.8);
    }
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

  if (actor.pack === 'energy') {
    // 1998 T1 Energy Pack is purely passive (+55% regen, +15 max EN, powers Rail Laser); [Q] is a no-op
    actor.packActive = false;
    actor.packCooldown = 0;
    return;
  }

  if (packToggle) {
    if (actor.pack === 'shield') {
      actor.packActive = !actor.packActive && actor.energy > 1;
    } else if (actor.pack === 'repair') {
      actor.packActive = !actor.packActive && actor.energy > PACKS.repair.minEnergyToActivate;
    } else if (actor.pack === 'sensor_jammer') {
      actor.packActive = !actor.packActive && actor.energy > PACKS.sensor_jammer.minEnergyToActivate;
      events.push({
        type: 'pack_burst',
        actorId: actor.id,
        pack: 'sensor_jammer',
        pos: { ...actor.pos },
        team: actor.team,
      });
    }
  }

  if (actor.pack === 'shield' && actor.packActive) {
    actor.energy = Math.max(0, actor.energy - PACKS.shield.passiveDrainPerSec * dt);
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, 0.12);
    if (actor.energy <= 0.05) {
      actor.packActive = false;
    }
  } else if (actor.pack === 'sensor_jammer' && actor.packActive) {
    actor.energy = Math.max(0, actor.energy - PACKS.sensor_jammer.drainPerSec * dt);
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, 0.12);
    if (actor.energy <= 0.1) {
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

export function raycastTerrain(
  from: Vec3,
  dir: Vec3,
  maxDist: number,
  map: MapDefinition = DEFAULT_MAP
): { dist: number; point: Vec3; normal: Vec3 } | null {
  const step = 4.0;
  let prevD = 0;
  let prevClear = from.y - map.getHeight(from.x, from.z);
  for (let d = step; d <= maxDist; d += step) {
    const x = from.x + dir.x * d;
    const y = from.y + dir.y * d;
    const z = from.z + dir.z * d;
    const clear = y - map.getHeight(x, z);
    if (clear <= 0) {
      const frac = prevClear <= 0 ? 0 : prevClear / Math.max(1e-6, prevClear - clear);
      const hitD = prevD + (d - prevD) * Math.max(0, Math.min(1, frac));
      const hx = from.x + dir.x * hitD;
      const hz = from.z + dir.z * hitD;
      const hy = map.getHeight(hx, hz) + 0.05;
      return { dist: hitD, point: { x: hx, y: hy, z: hz }, normal: map.getNormal(hx, hz) };
    }
    prevD = d;
    prevClear = clear;
  }
  return null;
}

/**
 * Single-source line-of-sight check across box colliders (with team force-field gating),
 * ramps, and terrain elevation. Used for explosion wall occlusion and bot combat LOS.
 */
export function hasLineOfSightSegment(
  from: Vec3,
  to: Vec3,
  colliders: WorldColliders,
  map: MapDefinition = DEFAULT_MAP,
  team?: Team | null,
  activeForceFields?: ActiveForceFields,
  ignoreStructureId?: string
): boolean {
  if (segmentSolidHit(from, to, colliders, team, activeForceFields, ignoreStructureId) !== null) return false;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist > 0.4) {
    const inv = 1 / dist;
    if (raycastTerrain(from, { x: dx * inv, y: dy * inv, z: dz * inv }, dist - 0.15, map) !== null) {
      return false;
    }
  }
  return true;
}

/**
 * Single-source explosion/splash wall & terrain occlusion check.
 * Nudges blast origin +0.16m along impactNormal so blasts on the air side of a floor or
 * wall preserve self disc-jumping while blocking damage & knockback through solid walls/roofs.
 */
export function hasBlastLineOfSight(
  blastPos: Vec3,
  impactNormal: Vec3 | undefined,
  targetPoints: readonly Vec3[],
  colliders: WorldColliders,
  map: MapDefinition = DEFAULT_MAP,
  activeForceFields?: ActiveForceFields,
  blastTeam?: Team | null,
  ignoreStructureId?: string
): boolean {
  let nx = impactNormal?.x ?? 0;
  let ny = impactNormal?.y ?? 1;
  let nz = impactNormal?.z ?? 0;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-4) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = 0;
    ny = 1;
    nz = 0;
  }
  const origin: Vec3 = {
    x: blastPos.x + nx * 0.16,
    y: blastPos.y + ny * 0.16,
    z: blastPos.z + nz * 0.16,
  };
  for (let i = 0; i < targetPoints.length; i++) {
    const pt = targetPoints[i];
    const dist = Math.hypot(pt.x - origin.x, pt.y - origin.y, pt.z - origin.z);
    if (dist < 0.35) return true;
    if (hasLineOfSightSegment(origin, pt, colliders, map, blastTeam, activeForceFields, ignoreStructureId)) {
      return true;
    }
  }
  return false;
}

function hasBeamLineOfSight(
  from: Vec3,
  to: Vec3,
  colliders?: WorldColliders,
  actorTeam?: Team | null,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.5) return true;
  if (colliders && segmentSolidHit(from, to, colliders, actorTeam, activeForceFields)) return false;
  const steps = Math.max(2, Math.min(10, Math.ceil(dist / 4)));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    if (y <= map.getHeight(x, z) + 0.15) return false;
  }
  return true;
}

/**
 * Steps the continuous ELF Projector lightning beam: drains shooter energy (4/s),
 * strips enemy energy (32/s) and Shield Pack, deals 14/s HP (bypassing shield absorb),
 * and applies grounding tug toward the shooter.
 */
export function stepElfBeam(
  actor: ActorState,
  firing: boolean,
  aimDir: Vec3,
  actors: ActorState[],
  colliders: WorldColliders | undefined,
  dt: number,
  events: WeaponEvent[],
  structureHooks?: StructureDamageHooks,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext
): boolean {
  if (!actor.alive || actor.weapon !== 'elf' || !firing || dt <= 0) return false;
  const cfg = WEAPONS.elf;
  const minEn = cfg.minEnergy ?? 2;
  if (actor.energy <= minEn) return false;

  actor.energy = Math.max(0, actor.energy - (cfg.energyCost ?? 4) * dt);
  actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);

  const normL = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const lx = aimDir.x / normL;
  const ly = aimDir.y / normL;
  const lz = aimDir.z / normL;
  const muzzlePos: Vec3 = {
    x: actor.pos.x + lx * 0.9,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16 + ly * 0.9,
    z: actor.pos.z + lz * 0.9,
  };
  const maxRange = cfg.maxRange ?? 28;
  const minDot = Math.cos((14 * Math.PI) / 180);

  let bestTarget: ActorState | null = null;
  let bestDist = maxRange;
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.id === actor.id) continue;
    if (!canDamageActor(actor, other, rules?.mode, rules?.rabbitCarrierId ?? null, rules?.friendlyFire ?? false)) continue;
    const cx = other.pos.x;
    const cy = other.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55;
    const cz = other.pos.z;
    const dx = cx - muzzlePos.x;
    const dy = cy - muzzlePos.y;
    const dz = cz - muzzlePos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > bestDist || dist < 0.2) continue;
    const dot = (dx * lx + dy * ly + dz * lz) / dist;
    if (dot < minDot) continue;
    if (!hasBeamLineOfSight(muzzlePos, { x: cx, y: cy, z: cz }, colliders, actor.team, activeForceFields, map)) continue;
    bestDist = dist;
    bestTarget = other;
  }

  if (bestTarget) {
    const drain = (cfg.targetEnergyDrainPerSec ?? 32) * dt;
    bestTarget.energy = Math.max(0, bestTarget.energy - drain);
    bestTarget.jetRechargeTimer = Math.max(bestTarget.jetRechargeTimer, 0.25);
    if (bestTarget.energy <= 0.05 && bestTarget.pack === 'shield') {
      bestTarget.packActive = false;
    }

    const dmgMult = structureHooks?.getBeaconDamageMult?.(bestTarget, actor.team) ?? 1.0;
    applyDamageToActor(
      bestTarget,
      actor.id,
      actor.team,
      'elf',
      cfg.directDamage * dt * dmgMult,
      true,
      false,
      events,
      muzzlePos,
      actor.pos,
      true,
      false,
      rules
    );

    // Gentle grounding tug toward shooter with downward bias
    const tug = (cfg.tugAccel ?? 9.0) * dt;
    const tx = actor.pos.x - bestTarget.pos.x;
    const ty = actor.pos.y - bestTarget.pos.y;
    const tz = actor.pos.z - bestTarget.pos.z;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    bestTarget.vel.x += (tx / tLen) * tug * 0.7;
    bestTarget.vel.y += Math.min(-0.35, (ty / tLen) - 0.35) * tug;
    bestTarget.vel.z += (tz / tLen) * tug * 0.7;

    if (actor.weaponCooldown <= 0) {
      actor.weaponCooldown = cfg.cooldown;
      events.push({
        type: 'elf_beam',
        shooterId: actor.id,
        targetId: bestTarget.id,
        from: muzzlePos,
        to: { x: bestTarget.pos.x, y: bestTarget.pos.y + 1.1, z: bestTarget.pos.z },
        team: actor.team,
      });
    }
    return true;
  }

  // Check enemy vehicles within ELF range (drains vehicle energy & slows velocity)
  if (structureHooks?.onVehicleElfDrain) {
    const vehHit = structureHooks.onVehicleElfDrain(actor, muzzlePos, { x: lx, y: ly, z: lz }, maxRange, dt);
    if (vehHit) {
      if (actor.weaponCooldown <= 0) {
        actor.weaponCooldown = cfg.cooldown;
        events.push({
          type: 'elf_beam',
          shooterId: actor.id,
          targetId: `veh_${vehHit.vehicleId}`,
          from: muzzlePos,
          to: vehHit.point,
          team: actor.team,
        });
      }
      return true;
    }
  }

  // Fallback: damage enemy structures within ELF range (clipped against world walls/ramps/terrain)
  const rawEndPos: Vec3 = {
    x: muzzlePos.x + lx * maxRange,
    y: muzzlePos.y + ly * maxRange,
    z: muzzlePos.z + lz * maxRange,
  };
  let bestObsT = 1.0;
  if (colliders) {
    const sObs = segmentSolidHit(muzzlePos, rawEndPos, colliders, actor.team, activeForceFields);
    if (sObs && sObs.t < bestObsT) bestObsT = sObs.t;
  }
  const tHit = raycastTerrain(muzzlePos, { x: lx, y: ly, z: lz }, maxRange * bestObsT, map);
  if (tHit && tHit.dist / maxRange < bestObsT) {
    bestObsT = tHit.dist / maxRange;
  }
  if (structureHooks?.querySegmentHit && structureHooks.applyStructureHit) {
    const sHit = structureHooks.querySegmentHit(muzzlePos, rawEndPos, actor.team);
    if (sHit && sHit.t <= bestObsT + 1e-4) {
      structureHooks.applyStructureHit(sHit, cfg.directDamage * (cfg.structureDamageMult ?? 0.35) * dt, actor.id);
      if (actor.weaponCooldown <= 0) {
        actor.weaponCooldown = cfg.cooldown;
        events.push({
          type: 'elf_beam',
          shooterId: actor.id,
          targetId: sHit.deployableId ?? sHit.targetKind,
          from: muzzlePos,
          to: sHit.point,
          team: actor.team,
        });
      }
      return true;
    }
  }

  if (actor.weaponCooldown <= 0) {
    actor.weaponCooldown = cfg.cooldown;
    events.push({
      type: 'elf_beam',
      shooterId: actor.id,
      targetId: '',
      from: muzzlePos,
      to: { x: muzzlePos.x + lx * 8, y: muzzlePos.y + ly * 8, z: muzzlePos.z + lz * 8 },
      team: actor.team,
    });
  }
  return true;
}

/**
 * Steps the zero-ammo Targeting Laser: paints a team target up to 420m for 1.5s hold.
 */
export function stepTargeterBeam(
  actor: ActorState,
  firing: boolean,
  aimDir: Vec3,
  actors: ActorState[],
  colliders: WorldColliders | undefined,
  paintedTargets: Record<Team, PaintedTargetState>,
  events: WeaponEvent[],
  structureHooks?: StructureDamageHooks,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext
): boolean {
  if (!actor.alive || actor.weapon !== 'targeter' || !firing) return false;
  const cfg = WEAPONS.targeter;
  const maxRange = cfg.maxRange ?? 420;
  const normL = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const dir: Vec3 = { x: aimDir.x / normL, y: aimDir.y / normL, z: aimDir.z / normL };
  const muzzlePos: Vec3 = {
    x: actor.pos.x + dir.x * 0.9,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14 + dir.y * 0.9,
    z: actor.pos.z + dir.z * 0.9,
  };
  const endPos: Vec3 = {
    x: muzzlePos.x + dir.x * maxRange,
    y: muzzlePos.y + dir.y * maxRange,
    z: muzzlePos.z + dir.z * maxRange,
  };

  let bestT = 1.0;
  let bestHitPos: Vec3 | null = null;
  if (colliders) {
    const sObs = segmentSolidHit(muzzlePos, endPos, colliders, actor.team, activeForceFields);
    if (sObs && sObs.t < bestT) {
      bestT = sObs.t;
      bestHitPos = sObs.point;
    }
  }
  const tHit = raycastTerrain(muzzlePos, dir, maxRange * bestT, map);
  if (tHit) {
    const tt = tHit.dist / maxRange;
    if (tt < bestT) {
      bestT = tt;
      bestHitPos = tHit.point;
    }
  }
  if (structureHooks?.querySegmentHit) {
    const sHit = structureHooks.querySegmentHit(muzzlePos, endPos, actor.team);
    if (sHit && sHit.t <= bestT + 1e-4) {
      bestT = sHit.t;
      bestHitPos = sHit.point;
    }
  }
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.id === actor.id) continue;
    if (!areActorsHostile(actor, other, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null)) continue;
    const hit = segmentSphereHit(
      muzzlePos,
      endPos,
      { x: other.pos.x, y: other.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: other.pos.z },
      1.1
    );
    if (hit.hit && hit.t < bestT) {
      bestT = hit.t;
      bestHitPos = hit.point;
    }
  }

  if (bestHitPos) {
    const slot = paintedTargets[actor.team];
    slot.painterId = actor.id;
    slot.pos.x = bestHitPos.x;
    slot.pos.y = bestHitPos.y;
    slot.pos.z = bestHitPos.z;
    slot.active = true;
    slot.timer = 1.5;
  }

  if (actor.weaponCooldown <= 0) {
    actor.weaponCooldown = cfg.cooldown;
    events.push({
      type: 'target_paint',
      shooterId: actor.id,
      team: actor.team,
      from: muzzlePos,
      to: bestHitPos ?? endPos,
    });
  }
  return true;
}

export function stepPaintedTargets(paintedTargets: Record<Team, PaintedTargetState>, dt: number): void {
  const teams: Team[] = ['crimson_talon', 'azure_spire'];
  for (let i = 0; i < teams.length; i++) {
    const pt = paintedTargets[teams[i]];
    if (!pt.active) continue;
    pt.timer = Math.max(0, pt.timer - dt);
    if (pt.timer <= 0) {
      pt.active = false;
    }
  }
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
  rewoundPoses?: ReadonlyMap<string, RewoundActorPose>,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext
): ProjectileState | null {
  if (!actor.alive) return null;
  const cfg = WEAPONS[actor.weapon];
  if (cfg.isContinuousBeam || cfg.isTargeter) return null;
  if (actor.weaponCooldown > 0) return null;
  if (cfg.requiresPack && actor.pack !== cfg.requiresPack) return null;
  const energyOnly = isEnergyOnlyWeapon(actor.weapon);
  if (!energyOnly && actor.ammo[actor.weapon] <= 0) return null;
  if (energyOnly) {
    const minEn = cfg.minEnergy ?? cfg.energyCost ?? 6;
    if (actor.energy < minEn) return null;
  }
  if (cfg.spinUp > 0 && actor.chaingunSpin < cfg.spinUp) return null;

  // Hitscan Rail Laser (1998 T1): requires Energy Pack, drains 100% of remaining energy, scales damage linearly with usedEnergy / maxEnergy
  if (cfg.isHitscan) {
    const minEn = cfg.minEnergy ?? 12;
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

    const fullEn =
      actor.maxEnergy > 0
        ? actor.maxEnergy
        : getActorMaxEnergy(actor.armorClass ?? 'light', actor.pack ?? 'energy');
    let usedEnergy: number;
    let energyScale: number;
    if (cfg.drainsAllEnergy) {
      usedEnergy = actor.energy;
      energyScale = Math.min(1.0, usedEnergy / Math.max(1, fullEn));
      actor.energy = 0;
    } else {
      const capEn = cfg.energyCost ?? 26;
      usedEnergy = Math.min(actor.energy, capEn);
      energyScale = usedEnergy >= capEn ? 1.0 : usedEnergy / Math.max(1, capEn);
      actor.energy = Math.max(0, actor.energy - usedEnergy);
    }
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);
    if (!energyOnly) {
      actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
    }
    actor.weaponCooldown = cfg.cooldown;

    events.push({
      type: 'fire',
      weapon: actor.weapon,
      pos: muzzlePos,
      shooterId: actor.id,
      shooterPos: { ...actor.pos },
    });

    // World obstruction check (boxes, ramps, cylinders, terrain)
    let bestT = 1.0;
    let bestHitPos: Vec3 | null = null;
    if (colliders) {
      const solidHit = segmentSolidHit(muzzlePos, endPos, colliders, actor.team, activeForceFields);
      if (solidHit && solidHit.t < bestT) {
        bestT = solidHit.t;
        bestHitPos = solidHit.point;
      }
    }
    const terHit = raycastTerrain(muzzlePos, dir, maxRange * bestT, map);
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
      if (sHit && sHit.t <= bestT + 1e-4) {
        bestT = sHit.t;
        bestHitPos = sHit.point;
        hitStructure = sHit;
      }
    }

    // Check enemy vehicles along the beam
    let hitVehicleId: number | null = null;
    if (structureHooks?.queryVehicleHit) {
      const vHit = structureHooks.queryVehicleHit(muzzlePos, endPos, actor.team, actor.vehicleId);
      if (vHit && vHit.t < bestT) {
        bestT = vHit.t;
        bestHitPos = vHit.point;
        hitVehicleId = vHit.vehicleId;
        hitStructure = null;
      }
    }

    // Check enemy actors along the beam (supports authoritative server hitscan lag rewind)
    let hitVictim: ActorState | null = null;
    let hitVictimPose: RewoundActorPose | null = null;
    for (let i = 0; i < actors.length; i++) {
      const other = actors[i];
      if (!other.alive || other.id === actor.id) continue;
      if (!canDamageActor(actor, other, rules?.mode, rules?.rabbitCarrierId ?? null, rules?.friendlyFire ?? false)) continue;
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
        hitVehicleId = null;
      }
    }

    const clippedEnd: Vec3 = bestHitPos ?? {
      x: muzzlePos.x + dir.x * maxRange * bestT,
      y: muzzlePos.y + dir.y * maxRange * bestT,
      z: muzzlePos.z + dir.z * maxRange * bestT,
    };

    const mineHit = structureHooks?.checkMineShot?.(muzzlePos, clippedEnd, actor.id, actor.team, 'laser', events) ?? null;
    if (mineHit) {
      bestHitPos = mineHit.point;
      hitVictim = null;
      hitStructure = null;
      hitVehicleId = null;
    }

    if (hitVictim) {
      const evalPose = hitVictimPose ?? {
        x: hitVictim.pos.x,
        y: hitVictim.pos.y,
        z: hitVictim.pos.z,
        alive: hitVictim.alive,
        grounded: hitVictim.grounded,
      };
      const alt = getAltitudeAboveSupport(evalPose, colliders, hitVictim.team, activeForceFields, map);
      const isHostile = areActorsHostile(
        actor,
        hitVictim,
        rules?.mode ?? 'ctf',
        rules?.rabbitCarrierId ?? null
      );
      const airshot = isHostile && !evalPose.grounded && alt > CTF.AIRSHOT_MIN_ALTITUDE;
      const baseDmg = airshot && cfg.airshotDamage ? cfg.airshotDamage : cfg.directDamage;
      const beaconMult = structureHooks?.getBeaconDamageMult?.(hitVictim, actor.team) ?? 1.0;
      applyDamageToActor(
        hitVictim,
        actor.id,
        actor.team,
        'laser',
        baseDmg * energyScale * beaconMult,
        true,
        airshot,
        events,
        actor.pos,
        actor.pos,
        false,
        false,
        rules
      );
      if (cfg.knockback > 0) {
        const impScale = (ARMOR_CLASSES[hitVictim.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).impulseScale;
        hitVictim.vel.x += dir.x * cfg.knockback * impScale;
        hitVictim.vel.y += Math.max(0.8, dir.y * cfg.knockback * impScale);
        hitVictim.vel.z += dir.z * cfg.knockback * impScale;
      }
    } else if (hitVehicleId !== null && structureHooks?.applyVehicleHit) {
      structureHooks.applyVehicleHit(hitVehicleId, cfg.directDamage * energyScale, actor.id, actor.team);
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

  // Apply weapon spread (with progressive full-auto bloom for Chaingun)
  let dx = aimDir.x;
  let dy = aimDir.y;
  let dz = aimDir.z;
  const bloom = actor.weapon === 'chaingun' ? (actor.chaingunBloom ?? 0) : 0;
  const effectiveSpread =
    cfg.spreadMaxRad !== undefined && cfg.spreadMaxRad > cfg.spreadRad
      ? cfg.spreadRad + (cfg.spreadMaxRad - cfg.spreadRad) * bloom
      : cfg.spreadRad;
  if (effectiveSpread > 0) {
    dx += (rng() - 0.5) * 2 * effectiveSpread;
    dy += (rng() - 0.5) * 2 * effectiveSpread;
    dz += (rng() - 0.5) * 2 * effectiveSpread;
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
  if (energyOnly) {
    actor.energy = Math.max(0, actor.energy - (cfg.energyCost ?? 6));
    actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);
  } else {
    actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
  }
  if (actor.weapon === 'chaingun') {
    actor.chaingunBloom = Math.min(1, (actor.chaingunBloom ?? 0) + 0.1);
  }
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

export function applyDamageToActor(
  victim: ActorState,
  attackerId: string,
  attackerTeam: Team,
  weapon: WeaponId,
  damage: number,
  direct: boolean,
  airshot: boolean,
  events: WeaponEvent[],
  sourcePos?: Vec3,
  distanceOriginPos?: Vec3,
  bypassShield = false,
  mineDisc = false,
  rules?: CombatRulesContext
): void {
  if (!victim.alive || damage <= 0) return;

  const isSelf = victim.id === attackerId;
  const mode = rules?.mode ?? 'ctf';
  const rabbitId = rules?.rabbitCarrierId ?? null;
  const friendlyFire = rules?.friendlyFire ?? false;
  if (!canDamageActor({ id: attackerId, team: attackerTeam }, victim, mode, rabbitId, friendlyFire)) {
    return;
  }
  const isHostile = !isSelf && areActorsHostile({ id: attackerId, team: attackerTeam }, victim, mode, rabbitId);
  const isTeamkill = !isSelf && !isHostile;

  let finalDamage = damage;
  let shieldAbsorbed = false;
  const effectiveBypass = bypassShield || (!mineDisc && Boolean(WEAPONS[weapon]?.bypassesShield));
  if (!effectiveBypass && !isSelf && victim.pack === 'shield' && victim.packActive && victim.energy > 0) {
    const isHeavyExplosive = weapon === 'mortar' || weapon === 'grenade' || mineDisc;
    const energyPerHp = isHeavyExplosive
      ? PACKS.shield.heavyExplosiveEnergyPerHp
      : PACKS.shield.energyPerHpAbsorbed;
    const desiredAbsorb = finalDamage * PACKS.shield.absorbFraction;
    const maxAbsorbable = victim.energy / energyPerHp;
    const absorbed = Math.min(desiredAbsorb, maxAbsorbable);
    if (absorbed > 0.01) {
      shieldAbsorbed = true;
    }
    victim.energy = Math.max(0, victim.energy - absorbed * energyPerHp);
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

  if (!isSelf && finalDamage > 0) {
    victim.lastAttackerId = attackerId;
    victim.lastAttackerWeapon = weapon;
    victim.lastAttackerDistM = hitDistance !== undefined ? Math.round(hitDistance) : 0;
  }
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
    mineDisc: mineDisc || undefined,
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
      airshot: isTeamkill ? false : airshot,
      victimPos: { ...victim.pos },
      ...(isTeamkill ? { teamkill: true } : {}),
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
  directStructureHit: StructureHitResult | null = null,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext,
  directVehicleId: number | null = null,
  activeForceFields?: ActiveForceFields
): void {
  proj.active = false;
  const baseCfg = WEAPONS[proj.weapon];
  const beltCfg = proj.beltKind ? BELT_GRENADES[proj.beltKind] : null;
  const cfg: { directDamage: number; splashDamageMin: number; splashRadius: number; knockback: number; selfDamageCap: number; structureDamageMult?: number } = proj.fromTurret
    ? {
        ...baseCfg,
        directDamage: proj.turretDamage ?? 16,
        splashDamageMin: proj.turretSplashMin ?? (proj.turretKind === 'blaster' ? 0 : 6),
        splashRadius: proj.turretSplashRadius ?? (proj.turretKind === 'blaster' ? 0 : 2.5),
        knockback:
          proj.turretKind === 'mortar'
            ? 24
            : proj.turretKind === 'rocket'
              ? 16
              : proj.turretKind === 'blaster'
                ? 3
                : 5,
        selfDamageCap: 0,
        structureDamageMult: proj.turretKind === 'mortar' ? 0.65 : 0,
      }
    : proj.fromVehicle
      ? {
          ...baseCfg,
          directDamage: proj.vehicleDamage ?? baseCfg.directDamage,
          splashDamageMin: proj.vehicleSplashMin ?? baseCfg.splashDamageMin,
          splashRadius: proj.vehicleSplashRadius ?? baseCfg.splashRadius,
          knockback: proj.vehicleKind === 'hpc' ? 24 : 10,
          selfDamageCap: 16,
          structureDamageMult: proj.vehicleStructureMult ?? 1.0,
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
  const surface = getSurfaceType(impactPos, colliders, map);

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
    const isEnemy = !isSelf && areActorsHostile({ id: proj.ownerId, team: proj.team }, directVictim, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null);
    const altitude = getAltitudeAboveSupport(directVictim.pos, colliders, directVictim.team, undefined, map);
    const airshot =
      (proj.weapon === 'discus' ||
        proj.weapon === 'plasma' ||
        proj.weapon === 'mortar' ||
        proj.weapon === 'grenade') &&
      isEnemy &&
      !directVictim.grounded &&
      altitude > CTF.AIRSHOT_MIN_ALTITUDE;

    const shooterActor = actors.find((a) => a.id === proj.ownerId);
    const beaconMult = !isSelf ? (structureHooks?.getBeaconDamageMult?.(directVictim, proj.team) ?? 1.0) : 1.0;
    const dmg = isSelf ? Math.min(cfg.directDamage, cfg.selfDamageCap) : cfg.directDamage * beaconMult;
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
      proj.originPos ?? shooterActor?.pos ?? proj.prevPos,
      false,
      false,
      rules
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
      const isEnemy = !isSelf && areActorsHostile({ id: proj.ownerId, team: proj.team }, target, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null);
      if (!canDamageActor({ id: proj.ownerId, team: proj.team }, target, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null, rules?.friendlyFire ?? false)) continue;

      const quickDist = Math.hypot(
        target.pos.x - impactPos.x,
        (target.pos.y + 0.9) - impactPos.y,
        target.pos.z - impactPos.z
      );
      if (quickDist >= cfg.splashRadius + 0.5) continue;

      const torsoPt: Vec3 = { x: target.pos.x, y: target.pos.y + 1.05, z: target.pos.z };
      const headPt: Vec3 = { x: target.pos.x, y: target.pos.y + 1.65, z: target.pos.z };
      if (!hasBlastLineOfSight(impactPos, impactNormal, [torsoPt, headPt], colliders, map, activeForceFields, proj.team)) {
        continue;
      }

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
        const beaconMult = !isSelf ? (structureHooks?.getBeaconDamageMult?.(target, proj.team) ?? 1.0) : 1.0;
        const dmg = isSelf ? Math.min(rawSplash, cfg.selfDamageCap) : rawSplash * beaconMult;
        applyDamageToActor(
          target,
          proj.ownerId,
          proj.team,
          proj.weapon,
          dmg,
          false,
          false,
          events,
          impactPos,
          undefined,
          false,
          false,
          rules
        );
      }
    }
  }

  if (directVehicleId !== null && structureHooks?.applyVehicleHit) {
    structureHooks.applyVehicleHit(directVehicleId, cfg.directDamage, proj.ownerId, proj.team);
  }
  if (cfg.splashRadius > 0 && structureHooks?.onVehicleExplosion) {
    structureHooks.onVehicleExplosion(impactPos, cfg.splashRadius, cfg.directDamage, proj.ownerId, proj.team, impactNormal, directVehicleId);
  }

  const structMult = cfg.structureDamageMult ?? 1.0;
  if ((!proj.fromTurret || proj.turretKind === 'mortar') && structMult > 0) {
    if (cfg.splashRadius > 0) {
      if (structureHooks?.onExplosion) {
        structureHooks.onExplosion(
          impactPos,
          cfg.splashRadius,
          cfg.directDamage,
          structMult,
          proj.ownerId,
          proj.team,
          impactNormal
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


function isActorJammedForHoming(
  target: ActorState,
  actors: readonly ActorState[],
  beacons?: readonly BeaconState[],
  attackerTeam?: Team
): boolean {
  if (!target.alive) return false;
  if (beacons && beacons.length > 0) {
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.active || b.health <= 0) continue;
      if (attackerTeam ? b.team !== attackerTeam : b.team === target.team) continue;
      if (Math.hypot(target.pos.x - b.pos.x, target.pos.y - b.pos.y, target.pos.z - b.pos.z) <= 18.0) {
        return false;
      }
    }
  }
  if (target.pack === 'sensor_jammer' && target.packActive) return true;
  const rSq = PACKS.sensor_jammer.jamRadius * PACKS.sensor_jammer.jamRadius;
  for (let i = 0; i < actors.length; i++) {
    const o = actors[i];
    if (!o.alive || o.team !== target.team || o.pack !== 'sensor_jammer' || !o.packActive) continue;
    const dx = target.pos.x - o.pos.x;
    const dy = target.pos.y - o.pos.y;
    const dz = target.pos.z - o.pos.z;
    if (dx * dx + dy * dy + dz * dz <= rSq) return true;
  }
  return false;
}

const BOUNCE_SETTLE_VN_THRESHOLD = 3.8; // m/s normal impact speed below which floor/ramp/terrain settles into rolling
const BOUNCE_EVENT_MIN_INTERVAL = 0.07; // seconds between bounce SFX/spark events
const ROLL_STOP_SPEED = 0.15;           // m/s flat-ground stop snap
const ROLL_SUPPORT_PROBE_DIST = 0.06;   // m downward probe to stay glued on floors/ramps/terrain & detect ledge drop-offs

export function stepProjectiles(
  projectiles: ProjectileState[],
  actors: ActorState[],
  colliders: WorldColliders,
  dt: number,
  structureHooks?: StructureDamageHooks,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext
): WeaponEvent[] {
  const events: WeaponEvent[] = [];

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    if (!p.active) continue;

    const cfg = WEAPONS[p.weapon];
    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;

    // Gentle Rocket Turret Homing (up to 2.2s, broken immediately by Sensor Jammer)
    if (p.turretKind === 'rocket' && p.age <= 2.2 && (p.homingTargetId || p.homingTargetVehicleId != null)) {
      let targetPos: Vec3 | null = null;
      if (p.homingTargetVehicleId != null && structureHooks?.getVehicleTargetPos) {
        targetPos = structureHooks.getVehicleTargetPos(p.homingTargetVehicleId);
      } else if (p.homingTargetId) {
        for (let a = 0; a < actors.length; a++) {
          const cand = actors[a];
          if (cand.id !== p.homingTargetId) continue;
          if (cand.alive && !isActorJammedForHoming(cand, actors, structureHooks?.beacons, p.team)) {
            targetPos = { x: cand.pos.x, y: cand.pos.y + 1.1, z: cand.pos.z };
          } else {
            p.homingTargetId = null;
          }
          break;
        }
      }
      if (targetPos) {
        const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        if (speed > 1e-3) {
          const curX = p.vel.x / speed;
          const curY = p.vel.y / speed;
          const curZ = p.vel.z / speed;
          const tx = targetPos.x - p.pos.x;
          const ty = targetPos.y - p.pos.y;
          const tz = targetPos.z - p.pos.z;
          const tLen = Math.hypot(tx, ty, tz);
          if (tLen > 0.5) {
            const desX = tx / tLen;
            const desY = ty / tLen;
            const desZ = tz / tLen;
            const dot = Math.max(-1, Math.min(1, curX * desX + curY * desY + curZ * desZ));
            const ang = Math.acos(dot);
            const maxTurn = (p.homingTurnRate ?? 1.45) * dt;
            if (ang > 1e-4) {
              const frac = Math.min(1, maxTurn / ang);
              const nx = curX + (desX - curX) * frac;
              const ny = curY + (desY - curY) * frac;
              const nz = curZ + (desZ - curZ) * frac;
              const nLen = Math.hypot(nx, ny, nz) || 1;
              p.vel.x = (nx / nLen) * speed;
              p.vel.y = (ny / nLen) * speed;
              p.vel.z = (nz / nLen) * speed;
            }
          }
        }
      }
    }

    const beltCfg = p.beltKind ? BELT_GRENADES[p.beltKind] : null;
    const fuseMode: ProjectileFuseMode = beltCfg
      ? (beltCfg.fuseMode ?? 'timed_fuse')
      : p.fromTurret && p.turretKind === 'mortar'
        ? 'arm_then_impact'
        : p.fromTurret || p.fromVehicle
          ? 'impact'
          : (cfg.fuseMode ?? 'impact');
    const armTimeSec = p.turretArmTimeSec ?? cfg.armTimeSec ?? 0;
    const postBounceFuseSec = cfg.postBounceFuseSec ?? 0;
    const rest = p.turretRestitution ?? (beltCfg ? beltCfg.restitution : cfg.restitution);
    const bounceFriction =
      p.turretBounceFriction ?? (beltCfg ? (beltCfg.bounceFriction ?? 0) : (cfg.bounceFriction ?? 0));
    const rollingFriction =
      p.turretRollingFriction ?? (beltCfg ? (beltCfg.rollingFriction ?? 0) : (cfg.rollingFriction ?? 0));
    const projGravity = p.vehicleGravity ?? p.turretGravity ?? (beltCfg ? beltCfg.gravity : cfg.gravity);

    p.vel.y -= projGravity * dt;
    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    p.pos.z += p.vel.z * dt;
    p.age += dt;

    // 1. Find earliest world impact across solid boxes, ramps, cylinders, and terrain
    let bestWorldHit: WorldHit | null = segmentSolidHit(
      p.prevPos,
      p.pos,
      colliders,
      p.team,
      activeForceFields,
      p.age < 0.25 ? p.sourceStructureId : undefined
    );

    let bestStructureHit: StructureHitResult | null = null;
    if (structureHooks?.querySegmentHit && !p.fromTurret) {
      const sHit = structureHooks.querySegmentHit(p.prevPos, p.pos, p.team);
      if (sHit && (!bestWorldHit || sHit.t <= bestWorldHit.t + 1e-4)) {
        bestWorldHit = { t: sHit.t, point: sHit.point, normal: sHit.normal };
        bestStructureHit = sHit;
      }
    }
    const groundY = map.getHeight(p.pos.x, p.pos.z);
    if (p.pos.y <= groundY) {
      const prevGroundY = map.getHeight(p.prevPos.x, p.prevPos.z);
      const prevClear = p.prevPos.y - prevGroundY;
      const currClear = p.pos.y - groundY;
      const terrainT =
        prevClear <= 0
          ? 0
          : Math.max(0, Math.min(1, prevClear / Math.max(1e-6, prevClear - currClear)));
      if (!bestWorldHit || terrainT < bestWorldHit.t) {
        const hx = p.prevPos.x + (p.pos.x - p.prevPos.x) * terrainT;
        const hz = p.prevPos.z + (p.pos.z - p.prevPos.z) * terrainT;
        const hy = map.getHeight(hx, hz) + 0.01;
        bestWorldHit = {
          t: terrainT,
          point: { x: hx, y: hy, z: hz },
          normal: map.getNormal(hx, hz),
        };
        bestStructureHit = null;
      }
    }

    // Continuous rolling support probe across terrain & static colliders (keeps settled shells
    // smoothly glued on floors/ramps/decks and cleanly clears rolling when dropping off a ledge)
    if (p.rolling && !bestWorldHit) {
      const probeTop: Vec3 = { x: p.pos.x, y: p.pos.y + 0.01, z: p.pos.z };
      const probeBot: Vec3 = { x: p.pos.x, y: p.pos.y - ROLL_SUPPORT_PROBE_DIST, z: p.pos.z };
      let supportHit: WorldHit | null = segmentSolidHit(
        probeTop,
        probeBot,
        colliders,
        p.team,
        activeForceFields,
        p.age < 0.25 ? p.sourceStructureId : undefined
      );
      let supportStructureHit: StructureHitResult | null = null;
      if (structureHooks?.querySegmentHit && !p.fromTurret) {
        const sHit = structureHooks.querySegmentHit(probeTop, probeBot, p.team);
        if (sHit && (!supportHit || sHit.t <= supportHit.t + 1e-4)) {
          supportHit = { t: sHit.t, point: sHit.point, normal: sHit.normal };
          supportStructureHit = sHit;
        }
      }
      if (p.pos.y <= groundY + ROLL_SUPPORT_PROBE_DIST) {
        const terT = Math.max(
          0,
          Math.min(1, (probeTop.y - groundY) / Math.max(1e-6, probeTop.y - probeBot.y))
        );
        if (!supportHit || terT < supportHit.t) {
          supportHit = {
            t: terT,
            point: { x: p.pos.x, y: groundY + 0.01, z: p.pos.z },
            normal: map.getNormal(p.pos.x, p.pos.z),
          };
          supportStructureHit = null;
        }
      }
      if (supportHit && supportHit.normal.y > 0.35) {
        const supportVn =
          p.vel.x * supportHit.normal.x +
          p.vel.y * supportHit.normal.y +
          p.vel.z * supportHit.normal.z;
        if (supportVn < BOUNCE_SETTLE_VN_THRESHOLD) {
          bestWorldHit = { t: 1, point: supportHit.point, normal: supportHit.normal };
          bestStructureHit = supportStructureHit;
        } else {
          p.rolling = false;
        }
      } else {
        p.rolling = false;
      }
    }

    // 2. Swept segment-vs-sphere check against actors
    let bestVictim: ActorState | null = null;
    let bestActorT = Infinity;
    let bestHitPoint: Vec3 | null = null;

    for (let j = 0; j < actors.length; j++) {
      const actor = actors[j];
      if (!actor.alive) continue;
      const selfSafeAge = p.weapon === 'blaster' ? 0.12 : 0.1;
      if (actor.id === p.ownerId && p.age < selfSafeAge) continue;
      if (actor.id !== p.ownerId && !canDamageActor({ id: p.ownerId, team: p.team }, actor, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null, rules?.friendlyFire ?? false)) continue;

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

    // 2a. Check swept segment-vs-vehicle hitbox
    let bestVehicleId: number | null = null;
    let bestVehicleT = Infinity;
    let bestVehiclePoint: Vec3 | null = null;
    if (structureHooks?.queryVehicleHit) {
      const shooter = actors.find((a) => a.id === p.ownerId);
      const ignoreVid = p.age < 0.25 ? (shooter?.vehicleId ?? null) : null;
      const vHit = structureHooks.queryVehicleHit(p.prevPos, p.pos, p.team, ignoreVid);
      if (vHit) {
        bestVehicleId = vHit.vehicleId;
        bestVehicleT = vHit.t;
        bestVehiclePoint = vHit.point;
      }
    }

    // 2b. Check Mine-Discing (shooting airborne or grounded mines with projectiles),
    // clipped to earliest wall/ramp/structure/terrain/actor impact to prevent wallbangs & double explosions.
    if (!p.fromTurret && structureHooks?.checkMineShot) {
      const clipT = Math.min(bestWorldHit ? bestWorldHit.t : 1, bestVictim ? bestActorT : 1);
      const mineEnd: Vec3 =
        clipT < 1
          ? {
              x: p.prevPos.x + (p.pos.x - p.prevPos.x) * clipT,
              y: p.prevPos.y + (p.pos.y - p.prevPos.y) * clipT,
              z: p.prevPos.z + (p.pos.z - p.prevPos.z) * clipT,
            }
          : p.pos;
      const mHit = structureHooks.checkMineShot(p.prevPos, mineEnd, p.ownerId, p.team, p.weapon, events);
      if (mHit) {
        p.active = false;
        continue;
      }
    }

    // 3. Resolve whichever impact occurred first along the swept segment
    if (
      bestVehicleId !== null &&
      bestVehiclePoint &&
      (!bestWorldHit || bestVehicleT <= bestWorldHit.t) &&
      (!bestVictim || bestVehicleT <= bestActorT)
    ) {
      detonateProjectile(p, bestVehiclePoint, null, actors, colliders, events, { x: 0, y: 1, z: 0 }, structureHooks, null, map, rules, bestVehicleId, activeForceFields);
      continue;
    }
    if (bestVictim && bestHitPoint && (!bestWorldHit || bestActorT <= bestWorldHit.t)) {
      detonateProjectile(p, bestHitPoint, bestVictim, actors, colliders, events, { x: 0, y: 1, z: 0 }, structureHooks, null, map, rules, null, activeForceFields);
      continue;
    }

    if (bestWorldHit) {
      let canBounce = false;
      if (!(p.weapon === 'blaster' && bestStructureHit) && p.bouncesLeft > 0) {
        if (fuseMode === 'impact') {
          canBounce = true;
        } else if (fuseMode === 'bounce_fuse') {
          canBounce =
            p.age < p.maxAge &&
            (p.firstBounceAge === undefined || p.age - p.firstBounceAge < postBounceFuseSec);
        } else if (fuseMode === 'timed_fuse') {
          canBounce = p.age < p.maxAge;
        } else if (fuseMode === 'arm_then_impact') {
          canBounce = p.age < armTimeSec;
        }
      }

      if (!canBounce) {
        detonateProjectile(
          p,
          bestWorldHit.point,
          null,
          actors,
          colliders,
          events,
          bestWorldHit.normal,
          structureHooks,
          bestStructureHit,
          map,
          rules,
          null,
          activeForceFields
        );
        continue;
      }

      if (p.firstBounceAge === undefined) {
        p.firstBounceAge = p.age;
      }
      const n = bestWorldHit.normal;
      const vn = p.vel.x * n.x + p.vel.y * n.y + p.vel.z * n.z;

      if (fuseMode !== 'impact' && n.y > 0.35 && Math.abs(vn) < BOUNCE_SETTLE_VN_THRESHOLD) {
        // Case A — Settled rolling along walkable terrain/floor/ramp
        let tx = p.vel.x - vn * n.x;
        let ty = p.vel.y - vn * n.y;
        let tz = p.vel.z - vn * n.z;
        const rollDrag = rollingFriction > 0 ? Math.exp(-rollingFriction * dt) : 1;
        tx *= rollDrag;
        ty *= rollDrag;
        tz *= rollDrag;
        if (n.y > 0.99 && Math.hypot(tx, ty, tz) < ROLL_STOP_SPEED) {
          tx = 0;
          ty = 0;
          tz = 0;
        }
        p.vel.x = tx;
        p.vel.y = ty;
        p.vel.z = tz;
        p.pos.x = bestWorldHit.point.x;
        p.pos.y = bestWorldHit.point.y + 0.02;
        p.pos.z = bestWorldHit.point.z;
        p.rolling = true;
      } else {
        // Case B — Hard anisotropic bounce (walls, ceilings, Blaster, or |vn| >= settle threshold)
        p.bouncesLeft = Math.max(0, p.bouncesLeft - 1);
        const tx = p.vel.x - vn * n.x;
        const ty = p.vel.y - vn * n.y;
        const tz = p.vel.z - vn * n.z;
        const tangKeep = Math.max(0, 1 - bounceFriction);
        const refNormal = vn < 0 ? -vn * rest : vn;
        p.vel.x = tx * tangKeep + refNormal * n.x;
        p.vel.y = ty * tangKeep + refNormal * n.y;
        p.vel.z = tz * tangKeep + refNormal * n.z;
        const nudge = fuseMode === 'impact' ? 0.12 : 0.04;
        p.pos.x = bestWorldHit.point.x + n.x * nudge;
        p.pos.y = bestWorldHit.point.y + n.y * nudge;
        p.pos.z = bestWorldHit.point.z + n.z * nudge;
        p.rolling = false;
        if (
          fuseMode === 'impact' ||
          p.lastBounceEventAge === undefined ||
          p.age - p.lastBounceEventAge >= BOUNCE_EVENT_MIN_INTERVAL
        ) {
          p.lastBounceEventAge = p.age;
          events.push({
            type: 'bounce',
            pos: { ...p.pos },
            normal: { ...n },
            surface: getSurfaceType(bestWorldHit.point, colliders, map),
            weapon: p.weapon,
          });
        }
      }
    }

    // 4. Fuse / arming / max age expiry (evaluated every tick, including after bounce/roll)
    let shouldDetonateOnFuse = false;
    let expireSilently = false;
    if (fuseMode === 'bounce_fuse') {
      if (
        (p.firstBounceAge !== undefined && p.age - p.firstBounceAge >= postBounceFuseSec) ||
        p.age >= p.maxAge
      ) {
        shouldDetonateOnFuse = true;
      }
    } else if (fuseMode === 'arm_then_impact') {
      if ((p.rolling && p.age >= armTimeSec) || p.age >= p.maxAge) {
        shouldDetonateOnFuse = true;
      }
    } else if (fuseMode === 'timed_fuse') {
      if (p.age >= p.maxAge) {
        shouldDetonateOnFuse = true;
      }
    } else if (p.age >= p.maxAge) {
      const effSplash = p.vehicleSplashRadius ?? p.turretSplashRadius ?? cfg.splashRadius;
      if (effSplash > 0) {
        shouldDetonateOnFuse = true;
      } else {
        expireSilently = true;
      }
    }

    if (shouldDetonateOnFuse) {
      detonateProjectile(
        p,
        p.pos,
        null,
        actors,
        colliders,
        events,
        bestWorldHit ? bestWorldHit.normal : { x: 0, y: 1, z: 0 },
        structureHooks,
        bestStructureHit,
        map,
        rules,
        null,
        activeForceFields
      );
    } else if (expireSilently) {
      p.active = false;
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


/**
 * Detects incoming homing rocket / turret missile lock-on threats against the local player
 * or their occupied dropship. Works identically in Solo (exact homingTargetId / homingTargetVehicleId)
 * and Multiplayer (spatial convergence fallback on fast enemy rockets within 120m & 25° cone).
 */
export function detectMissileLockWarning(
  projectiles: readonly ProjectileState[],
  localPlayerId: string,
  localTeam: Team,
  localPos: Vec3,
  localVehicleId: number | null = null,
  localVehiclePos: Vec3 | null = null
): boolean {
  const targetX = localVehiclePos ? localVehiclePos.x : localPos.x;
  const targetY = localVehiclePos ? localVehiclePos.y : localPos.y + 1.0;
  const targetZ = localVehiclePos ? localVehiclePos.z : localPos.z;

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    if (!p.active || p.team === localTeam) continue;

    // 1. Exact homing target lock (authoritative / solo)
    if (p.homingTargetId === localPlayerId) {
      return true;
    }
    if (localVehicleId != null && p.homingTargetVehicleId === localVehicleId) {
      return true;
    }

    // 2. Spatial convergence fallback (MP snapshot homing rockets; Protocol v5 transmits turretKind === 'rocket')
    if (p.turretKind !== 'rocket') continue;

    const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
    if (speed <= 30) continue;

    const dx = targetX - p.pos.x;
    const dy = targetY - p.pos.y;
    const dz = targetZ - p.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1.5 || dist > 120) continue;

    const dot = (p.vel.x * dx + p.vel.y * dy + p.vel.z * dz) / (speed * dist);
    if (dot > 0.906) {
      return true;
    }
  }
  return false;
}

/**
 * Pure check for crossing a friendly teamGate force-field plane along its thin horizontal axis.
 * Base armory force fields (bunker_forcefield_w/e) are thin in X and wide in Z; other gates may be thin in Z.
 */
export function didCrossTeamForceField(
  prev: Vec3,
  curr: Vec3,
  boxes: readonly WorldColliders['boxes'][number][],
  team: Team
): boolean {
  const midX = (prev.x + curr.x) * 0.5;
  const midY = (prev.y + curr.y) * 0.5 + 0.9;
  const midZ = (prev.z + curr.z) * 0.5;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.teamGate !== team) continue;
    if (midY < b.minY - 0.35 || midY > b.maxY + 0.35) continue;
    const thinX = b.maxX - b.minX < b.maxZ - b.minZ;
    if (thinX) {
      const ffX = (b.minX + b.maxX) * 0.5;
      const crossedX = (prev.x - ffX) * (curr.x - ffX) <= 0 && Math.abs(curr.x - prev.x) > 1e-4;
      if (crossedX && midZ >= b.minZ - 0.35 && midZ <= b.maxZ + 0.35) {
        return true;
      }
    } else {
      const ffZ = (b.minZ + b.maxZ) * 0.5;
      const crossedZ = (prev.z - ffZ) * (curr.z - ffZ) <= 0 && Math.abs(curr.z - prev.z) > 1e-4;
      if (crossedZ && midX >= b.minX - 0.35 && midX <= b.maxX + 0.35) {
        return true;
      }
    }
  }
  return false;
}
