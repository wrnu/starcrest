import { ARMOR_CLASSES } from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { areActorsHostile, MODE_META, type CombatRulesContext } from './modes';
import { applyRadialImpulse, isColliderSolidForTeam, sampleSupportSurface } from './physics';
import { forEachNearbyCylinder } from './spatialGrid';
import type {
  ActiveForceFields,
  ActorState,
  ArmorClassId,
  GameModeId,
  MoveInput,
  ProjectileState,
  Team,
  Vec3,
  VehicleKind,
  VehicleWeaponKind,
  WeaponId,
  WorldColliders,
} from './types';
import {
  applyDamageToActor,
  computeInheritedVelocity,
  hasBlastLineOfSight,
  segmentSphereHit,
  type StructureDamageHooks,
  type WeaponEvent,
} from './weapons';

export const MAX_ACTIVE_VEHICLES = 8;
export const MAX_VEHICLES_PER_TEAM = 4;
export const VEHICLE_BOARD_RADIUS = 5.5;
export const VEHICLE_PAD_RADIUS = 4.8;
export const VEHICLE_PAD_CLEAR_RADIUS = 6.5;
export const VEHICLE_ABANDON_SEC = 45.0;
export const VEHICLE_CEILING_Y = 240.0;

export const VEHICLE_KIND_ORDER: readonly VehicleKind[] = ['scout', 'lpc', 'hpc'];

export interface VehicleConfig {
  kind: VehicleKind;
  name: string;
  shortName: string;
  maxSeats: number;
  allowedPilotArmor: readonly ArmorClassId[];
  maxHealth: number;
  maxEnergy: number;
  energyRegenPerSec: number;
  afterburnerDrainPerSec: number;
  afterburnerSpeedMult: number;
  maxSpeed: number;
  accel: number;
  hoverLift: number;
  drag: number;
  turnRate: number;
  radius: number;
  halfHeight: number;
  padCooldownSec: number;
  maxPerTeam: number;
  weaponCooldown: number;
  weaponSpeed: number;
  weaponDamage: number;
  weaponSplashMin: number;
  weaponSplashRadius: number;
  weaponGravity: number;
  weaponStructureMult: number;
  weaponKind: VehicleWeaponKind;
  seatOffsets: readonly Vec3[];
}

export interface VehicleState {
  id: number;
  kind: VehicleKind;
  team: Team;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  health: number;
  maxHealth: number;
  energy: number;
  maxEnergy: number;
  weaponCooldown: number;
  pilotId: string | null;
  passengerIds: (string | null)[];
  abandonTimer: number;
  active: boolean;
}

export interface VehiclePadRef {
  pos: Vec3;
  online: boolean;
  destroyed: boolean;
  health: number;
  spawnCooldown: number;
}

export type VehicleEvent =
  | { type: 'vehicle_spawn'; vehicleId: number; kind: VehicleKind; team: Team; pilotId: string; pos: Vec3 }
  | { type: 'vehicle_board'; vehicleId: number; kind: VehicleKind; actorId: string; seatIndex: number; hijacked?: boolean }
  | { type: 'vehicle_eject'; vehicleId: number; kind: VehicleKind; actorId: string; pos: Vec3 }
  | { type: 'vehicle_impact'; vehicleId: number; kind: VehicleKind; damage: number; impactSpeed: number; pos: Vec3 }
  | { type: 'vehicle_destroyed'; vehicleId: number; kind: VehicleKind; team: Team; attackerId: string | null; pos: Vec3 };

export const VEHICLE_CONFIGS: Record<VehicleKind, VehicleConfig> = {
  scout: {
    kind: 'scout',
    name: 'Shrike Scout',
    shortName: 'SCOUT',
    maxSeats: 1,
    allowedPilotArmor: ['light', 'medium'],
    maxHealth: 280,
    maxEnergy: 100,
    energyRegenPerSec: 18,
    afterburnerDrainPerSec: 28,
    afterburnerSpeedMult: 1.35,
    maxSpeed: 68,
    accel: 46,
    hoverLift: 32,
    drag: 0.72,
    turnRate: 3.1,
    radius: 2.3,
    halfHeight: 1.2,
    padCooldownSec: 12,
    maxPerTeam: 2,
    weaponCooldown: 0.18,
    weaponSpeed: 195,
    weaponDamage: 24,
    weaponSplashMin: 8,
    weaponSplashRadius: 2.5,
    weaponGravity: 0,
    weaponStructureMult: 0.9,
    weaponKind: 'scout_laser',
    seatOffsets: [{ x: 0, y: 0.35, z: -0.4 }],
  },
  lpc: {
    kind: 'lpc',
    name: 'Valkyrie LPC',
    shortName: 'LPC',
    maxSeats: 3,
    allowedPilotArmor: ['light', 'medium'],
    maxHealth: 460,
    maxEnergy: 100,
    energyRegenPerSec: 16,
    afterburnerDrainPerSec: 26,
    afterburnerSpeedMult: 1.3,
    maxSpeed: 56,
    accel: 34,
    hoverLift: 28,
    drag: 0.82,
    turnRate: 2.2,
    radius: 3.4,
    halfHeight: 1.5,
    padCooldownSec: 18,
    maxPerTeam: 2,
    weaponCooldown: 0.34,
    weaponSpeed: 130,
    weaponDamage: 36,
    weaponSplashMin: 12,
    weaponSplashRadius: 3.5,
    weaponGravity: 0,
    weaponStructureMult: 1.1,
    weaponKind: 'lpc_plasma',
    seatOffsets: [
      { x: 0, y: 0.35, z: -1.6 },
      { x: -1.75, y: -0.13, z: 0.55 },
      { x: 1.75, y: -0.13, z: 0.55 },
    ],
  },
  hpc: {
    kind: 'hpc',
    name: 'Goliath HPC',
    shortName: 'HPC',
    maxSeats: 5,
    allowedPilotArmor: ['light', 'medium', 'heavy'],
    maxHealth: 760,
    maxEnergy: 100,
    energyRegenPerSec: 14,
    afterburnerDrainPerSec: 24,
    afterburnerSpeedMult: 1.25,
    maxSpeed: 44,
    accel: 24,
    hoverLift: 25.5,
    drag: 0.92,
    turnRate: 1.5,
    radius: 4.5,
    halfHeight: 1.9,
    padCooldownSec: 25,
    maxPerTeam: 1,
    weaponCooldown: 1.15,
    weaponSpeed: 88,
    weaponDamage: 95,
    weaponSplashMin: 24,
    weaponSplashRadius: 9.0,
    weaponGravity: 19.6,
    weaponStructureMult: 1.4,
    weaponKind: 'hpc_mortar',
    seatOffsets: [
      { x: 0, y: 0.55, z: -2.4 },
      { x: -2.25, y: 0.07, z: -0.45 },
      { x: 2.25, y: 0.07, z: -0.45 },
      { x: -2.25, y: 0.07, z: 1.55 },
      { x: 2.25, y: 0.07, z: 1.55 },
    ],
  },
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

/**
 * Rotates a local offset (+X right, +Y up, -Z forward) into world space
 * using Three.js YXZ Euler convention (roll around Z, pitch around X, yaw around Y).
 */
export function rotateVehicleLocal(local: Vec3, yaw: number, pitch: number, roll: number): Vec3 {
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x1 = local.x * cr - local.y * sr;
  const y1 = local.x * sr + local.y * cr;
  const z1 = local.z;

  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const x2 = x1;
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    x: x2 * cy + z2 * sy,
    y: y2,
    z: -x2 * sy + z2 * cy,
  };
}

export function getVehicleForward(v: Pick<VehicleState, 'yaw' | 'pitch' | 'roll'>): Vec3 {
  return rotateVehicleLocal({ x: 0, y: 0, z: -1 }, v.yaw, v.pitch, v.roll);
}

export function getVehicleRight(v: Pick<VehicleState, 'yaw' | 'pitch' | 'roll'>): Vec3 {
  return rotateVehicleLocal({ x: 1, y: 0, z: 0 }, v.yaw, v.pitch, v.roll);
}

export function getVehicleSeatWorldPos(v: VehicleState, seatIndex: number): Vec3 {
  const cfg = VEHICLE_CONFIGS[v.kind];
  const offset = cfg.seatOffsets[seatIndex] ?? cfg.seatOffsets[0];
  const worldOff = rotateVehicleLocal(offset, v.yaw, v.pitch, v.roll);
  return {
    x: v.pos.x + worldOff.x,
    y: v.pos.y + worldOff.y,
    z: v.pos.z + worldOff.z,
  };
}

export function isVehicleEmpty(v: VehicleState): boolean {
  if (v.pilotId !== null) return false;
  for (let i = 0; i < v.passengerIds.length; i++) {
    if (v.passengerIds[i] !== null) return false;
  }
  return true;
}

export function getVehicleOccupantIds(v: VehicleState): string[] {
  const ids: string[] = [];
  if (v.pilotId) ids.push(v.pilotId);
  for (let i = 0; i < v.passengerIds.length; i++) {
    const pid = v.passengerIds[i];
    if (pid) ids.push(pid);
  }
  return ids;
}

export function getVehicleById(vehicles: readonly VehicleState[], id: number | null | undefined): VehicleState | null {
  if (id === null || id === undefined || id < 0) return null;
  for (let i = 0; i < vehicles.length; i++) {
    if (vehicles[i].active && vehicles[i].id === id) return vehicles[i];
  }
  return null;
}

export function isPadClearOfVehicles(padPos: Vec3, vehicles: readonly VehicleState[]): boolean {
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!v.active) continue;
    const hd = Math.hypot(v.pos.x - padPos.x, v.pos.z - padPos.z);
    if (hd < VEHICLE_PAD_CLEAR_RADIUS && Math.abs(v.pos.y - padPos.y) < 7.0) {
      return false;
    }
  }
  return true;
}

export function isActorNearVehiclePad(actor: ActorState, padPos: Vec3): boolean {
  const hd = Math.hypot(actor.pos.x - padPos.x, actor.pos.z - padPos.z);
  return hd <= VEHICLE_PAD_RADIUS && Math.abs(actor.pos.y - padPos.y) <= 3.0;
}

export function canActorBoardVehicle(actor: ActorState, v: VehicleState): boolean {
  if (!actor.alive || !v.active) return false;
  if (actor.vehicleId != null) return false;
  const dist = Math.hypot(actor.pos.x - v.pos.x, actor.pos.y - v.pos.y, actor.pos.z - v.pos.z);
  if (dist > VEHICLE_BOARD_RADIUS + VEHICLE_CONFIGS[v.kind].radius * 0.4) return false;

  const empty = isVehicleEmpty(v);
  if (!empty && v.team !== actor.team) return false;

  const cfg = VEHICLE_CONFIGS[v.kind];
  if (v.pilotId === null && cfg.allowedPilotArmor.includes(actor.armorClass)) {
    return true;
  }
  for (let i = 0; i < v.passengerIds.length; i++) {
    if (v.passengerIds[i] === null) return true;
  }
  return false;
}

export function findNearestBoardableVehicle(
  actor: ActorState,
  vehicles: readonly VehicleState[]
): VehicleState | null {
  if (!actor.alive || actor.vehicleId != null) return null;
  let best: VehicleState | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!canActorBoardVehicle(actor, v)) continue;
    const d = Math.hypot(actor.pos.x - v.pos.x, actor.pos.y - v.pos.y, actor.pos.z - v.pos.z);
    if (d < bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return best;
}

export function trySpawnVehicle(opts: {
  actor: ActorState;
  kind: VehicleKind;
  pad: VehiclePadRef;
  vehicles: VehicleState[];
  nextVehicleId: { value: number };
  mode: GameModeId;
  events: VehicleEvent[];
}): { ok: true; vehicle: VehicleState } | { ok: false; reason: string } {
  const { actor, kind, pad, vehicles, nextVehicleId, mode, events } = opts;
  if (!MODE_META[mode].usesBaseSystems) {
    return { ok: false, reason: 'Vehicles are disabled in this game mode.' };
  }
  if (!actor.alive) {
    return { ok: false, reason: 'Must be alive to spawn a vehicle.' };
  }
  if (actor.vehicleId != null) {
    return { ok: false, reason: 'Exit your current vehicle first.' };
  }
  if (!isActorNearVehiclePad(actor, pad.pos)) {
    return { ok: false, reason: 'Move onto your Base Vehicle Pad.' };
  }
  if (!pad.online || pad.destroyed || pad.health <= 0) {
    return { ok: false, reason: 'Vehicle Pad offline — repair Base Generator or Pad.' };
  }
  if (pad.spawnCooldown > 0) {
    return { ok: false, reason: `Vehicle Pad recharging (${Math.ceil(pad.spawnCooldown)}s).` };
  }

  const cfg = VEHICLE_CONFIGS[kind];
  if (!cfg.allowedPilotArmor.includes(actor.armorClass)) {
    return {
      ok: false,
      reason: `${ARMOR_CLASSES[actor.armorClass].name} armor cannot pilot ${cfg.name}.`,
    };
  }
  if (!isPadClearOfVehicles(pad.pos, vehicles)) {
    return { ok: false, reason: 'Clear the Vehicle Pad before spawning.' };
  }

  // Count active vehicles globally, per-team, and per-kind
  let totalActive = 0;
  let teamCount = 0;
  let kindCount = 0;
  let oldestAbandonedKind: VehicleState | null = null;
  let oldestAbandonedTeam: VehicleState | null = null;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!v.active) continue;
    totalActive++;
    if (v.team === actor.team) {
      teamCount++;
      if (isVehicleEmpty(v) && v.abandonTimer > 5.0) {
        if (!oldestAbandonedTeam || v.abandonTimer > oldestAbandonedTeam.abandonTimer) {
          oldestAbandonedTeam = v;
        }
      }
      if (v.kind === kind) {
        kindCount++;
        if (isVehicleEmpty(v) && v.abandonTimer > 5.0) {
          if (!oldestAbandonedKind || v.abandonTimer > oldestAbandonedKind.abandonTimer) {
            oldestAbandonedKind = v;
          }
        }
      }
    }
  }

  if (kindCount >= cfg.maxPerTeam) {
    if (oldestAbandonedKind) {
      oldestAbandonedKind.active = false;
      kindCount--;
      teamCount--;
      totalActive--;
    } else {
      return { ok: false, reason: `Team limit reached for ${cfg.name} (${cfg.maxPerTeam}/${cfg.maxPerTeam}).` };
    }
  }

  if (teamCount >= MAX_VEHICLES_PER_TEAM) {
    if (oldestAbandonedTeam) {
      oldestAbandonedTeam.active = false;
      teamCount--;
      totalActive--;
    } else {
      return { ok: false, reason: `Team vehicle limit reached (${MAX_VEHICLES_PER_TEAM}/${MAX_VEHICLES_PER_TEAM}).` };
    }
  }

  if (totalActive >= MAX_ACTIVE_VEHICLES) {
    let oldestAny: VehicleState | null = null;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.active || !isVehicleEmpty(v)) continue;
      if (!oldestAny || v.abandonTimer > oldestAny.abandonTimer) oldestAny = v;
    }
    if (oldestAny) {
      oldestAny.active = false;
    } else {
      return { ok: false, reason: 'Arena vehicle limit reached.' };
    }
  }

  const spawnYaw = actor.team === 'crimson_talon' ? 0 : Math.PI;
  const vehicle: VehicleState = {
    id: nextVehicleId.value++,
    kind,
    team: actor.team,
    pos: { x: pad.pos.x, y: pad.pos.y + cfg.halfHeight + 0.6, z: pad.pos.z },
    vel: { x: 0, y: 0, z: 0 },
    yaw: spawnYaw,
    pitch: 0,
    roll: 0,
    health: cfg.maxHealth,
    maxHealth: cfg.maxHealth,
    energy: cfg.maxEnergy,
    maxEnergy: cfg.maxEnergy,
    weaponCooldown: 0,
    pilotId: actor.id,
    passengerIds: Array.from({ length: Math.max(0, cfg.maxSeats - 1) }, () => null),
    abandonTimer: 0,
    active: true,
  };

  vehicles.push(vehicle);
  pad.spawnCooldown = cfg.padCooldownSec;

  actor.vehicleId = vehicle.id;
  actor.vehicleSeat = 0;
  actor.packActive = false;
  actor.controlledTurretId = null;
  actor.grounded = false;
  actor.skiing = false;
  actor.jetting = false;
  actor.yaw = spawnYaw;
  actor.pitch = 0;
  const seatPos = getVehicleSeatWorldPos(vehicle, 0);
  actor.pos.x = seatPos.x;
  actor.pos.y = seatPos.y;
  actor.pos.z = seatPos.z;
  actor.vel.x = 0;
  actor.vel.y = 0;
  actor.vel.z = 0;

  events.push({
    type: 'vehicle_spawn',
    vehicleId: vehicle.id,
    kind,
    team: vehicle.team,
    pilotId: actor.id,
    pos: { ...vehicle.pos },
  });

  return { ok: true, vehicle };
}

export function tryBoardVehicle(
  actor: ActorState,
  vehicle: VehicleState,
  events: VehicleEvent[]
): { ok: true; seatIndex: number } | { ok: false; reason: string } {
  if (!actor.alive || !vehicle.active) {
    return { ok: false, reason: 'Cannot board right now.' };
  }
  if (actor.vehicleId != null) {
    return { ok: false, reason: 'Already in a vehicle.' };
  }
  const cfg = VEHICLE_CONFIGS[vehicle.kind];
  const dist = Math.hypot(
    actor.pos.x - vehicle.pos.x,
    actor.pos.y - vehicle.pos.y,
    actor.pos.z - vehicle.pos.z
  );
  if (dist > VEHICLE_BOARD_RADIUS + cfg.radius * 0.4) {
    return { ok: false, reason: 'Too far from vehicle.' };
  }

  const wasEmpty = isVehicleEmpty(vehicle);
  if (!wasEmpty && vehicle.team !== actor.team) {
    return { ok: false, reason: 'Vehicle is occupied by enemy troops.' };
  }

  let seatIndex = -1;
  if (vehicle.pilotId === null && cfg.allowedPilotArmor.includes(actor.armorClass)) {
    vehicle.pilotId = actor.id;
    seatIndex = 0;
  } else {
    for (let i = 0; i < vehicle.passengerIds.length; i++) {
      if (vehicle.passengerIds[i] === null) {
        vehicle.passengerIds[i] = actor.id;
        seatIndex = i + 1;
        break;
      }
    }
  }

  if (seatIndex === -1) {
    if (vehicle.pilotId === null && !cfg.allowedPilotArmor.includes(actor.armorClass)) {
      return {
        ok: false,
        reason: `${ARMOR_CLASSES[actor.armorClass].name} armor cannot pilot ${cfg.name}.`,
      };
    }
    return { ok: false, reason: 'No open seats available.' };
  }

  let hijacked = false;
  if (wasEmpty && vehicle.team !== actor.team) {
    vehicle.team = actor.team;
    hijacked = true;
  }
  vehicle.abandonTimer = 0;

  actor.vehicleId = vehicle.id;
  actor.vehicleSeat = seatIndex;
  if (seatIndex === 0) actor.packActive = false;
  actor.controlledTurretId = null;
  actor.grounded = false;
  actor.skiing = false;
  actor.jetting = false;

  const seatPos = getVehicleSeatWorldPos(vehicle, seatIndex);
  actor.pos.x = seatPos.x;
  actor.pos.y = seatPos.y;
  actor.pos.z = seatPos.z;
  actor.vel.x = vehicle.vel.x;
  actor.vel.y = vehicle.vel.y;
  actor.vel.z = vehicle.vel.z;

  events.push({
    type: 'vehicle_board',
    vehicleId: vehicle.id,
    kind: vehicle.kind,
    actorId: actor.id,
    seatIndex,
    hijacked: hijacked || undefined,
  });

  return { ok: true, seatIndex };
}

export function ejectActorFromVehicle(
  actor: ActorState,
  vehicles: readonly VehicleState[],
  events: VehicleEvent[],
  extraUpPop = 6.5
): boolean {
  if (actor.vehicleId == null) return false;
  const v = getVehicleById(vehicles, actor.vehicleId);
  const seatIdx = Math.max(0, actor.vehicleSeat ?? 0);

  if (v) {
    if (v.pilotId === actor.id) {
      v.pilotId = null;
    }
    for (let i = 0; i < v.passengerIds.length; i++) {
      if (v.passengerIds[i] === actor.id) {
        v.passengerIds[i] = null;
      }
    }
    const cfg = VEHICLE_CONFIGS[v.kind];
    const seatPos = getVehicleSeatWorldPos(v, seatIdx);
    const sideSign = seatIdx === 0 ? 0 : seatIdx % 2 === 1 ? -1 : 1;
    const right = getVehicleRight(v);
    actor.pos.x = seatPos.x + right.x * sideSign * 1.1;
    actor.pos.y = seatPos.y + cfg.halfHeight * 0.65 + 1.1;
    actor.pos.z = seatPos.z + right.z * sideSign * 1.1;
    actor.vel.x = v.vel.x;
    actor.vel.y = Math.max(v.vel.y + extraUpPop, extraUpPop + 1.5);
    actor.vel.z = v.vel.z;

    events.push({
      type: 'vehicle_eject',
      vehicleId: v.id,
      kind: v.kind,
      actorId: actor.id,
      pos: { ...actor.pos },
    });
  }

  actor.vehicleId = null;
  actor.vehicleSeat = -1;
  actor.grounded = false;
  return true;
}

/**
 * Pure deterministic vehicle flight physics shared identically by MatchSimulation
 * (Solo & Server) and ClientPredictor (MP pilot prediction).
 */
export function stepVehiclePhysics(
  v: VehicleState,
  pilotInput: MoveInput | null,
  dt: number,
  map: MapDefinition = DEFAULT_MAP,
  colliders?: WorldColliders,
  activeForceFields?: ActiveForceFields,
  events?: VehicleEvent[]
): { impacted: boolean; impactSpeed: number; collisionDamage: number } {
  const cfg = VEHICLE_CONFIGS[v.kind];
  if (v.weaponCooldown > 0) {
    v.weaponCooldown = Math.max(0, v.weaponCooldown - dt);
  }

  let afterburning = false;
  if (pilotInput && v.pilotId !== null) {
    // Smooth yaw and pitch tracking toward pilot's aim
    const yawDiff = wrapAngle(pilotInput.yaw - v.yaw);
    const maxTurn = cfg.turnRate * dt;
    const appliedYaw = clamp(yawDiff, -maxTurn, maxTurn);
    v.yaw = wrapAngle(v.yaw + appliedYaw);

    const targetPitch = clamp(pilotInput.pitch, -0.65, 0.65);
    const pitchDiff = targetPitch - v.pitch;
    v.pitch += clamp(pitchDiff, -maxTurn * 0.9, maxTurn * 0.9);

    const boosting = Boolean(pilotInput.jet) && v.energy > 2;
    if (boosting) {
      afterburning = true;
      v.energy = Math.max(0, v.energy - cfg.afterburnerDrainPerSec * dt);
    } else {
      v.energy = Math.min(v.maxEnergy, v.energy + cfg.energyRegenPerSec * dt);
    }

    const fwd = getVehicleForward({ yaw: v.yaw, pitch: v.pitch, roll: 0 });
    const right = getVehicleRight({ yaw: v.yaw, pitch: 0, roll: 0 });
    const boostMult = afterburning ? cfg.afterburnerSpeedMult : 1.0;

    // Forward/back + lateral strafe + hover climb/descend
    const fwdThrottle = clamp(pilotInput.forward, -1, 1);
    const strafeThrottle = clamp(pilotInput.right, -1, 1);
    const climbAccel = pilotInput.jumpPressed ? cfg.hoverLift : 0;

    // When afterburning, automatically add strong forward thrust even if W isn't held
    const effFwd = afterburning ? Math.max(fwdThrottle, 0.85) : fwdThrottle;

    v.vel.x += (fwd.x * effFwd * cfg.accel * boostMult + right.x * strafeThrottle * cfg.accel * 0.68) * dt;
    v.vel.y += (fwd.y * effFwd * cfg.accel * boostMult + climbAccel) * dt;
    v.vel.z += (fwd.z * effFwd * cfg.accel * boostMult + right.z * strafeThrottle * cfg.accel * 0.68) * dt;

    // Gentle hover anti-gravity when pilot is seated (slight sink when completely idle)
    const idleGravity = pilotInput.jumpPressed || Math.abs(effFwd) > 0.15 ? 0 : -2.6;
    v.vel.y += idleGravity * dt;

    // Bank angle tracks strafe + yaw turn rate for aerospace feel
    const targetRoll = clamp(-strafeThrottle * 0.34 - (appliedYaw / Math.max(1e-4, dt)) * 0.14, -0.52, 0.52);
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 7.5);

    // Aerodynamic drag + speed envelope clamp
    const dragFactor = Math.exp(-cfg.drag * dt);
    v.vel.x *= dragFactor;
    v.vel.y *= Math.exp(-cfg.drag * 1.25 * dt);
    v.vel.z *= dragFactor;

    const maxSpd = cfg.maxSpeed * boostMult;
    const speed = Math.hypot(v.vel.x, v.vel.y, v.vel.z);
    if (speed > maxSpd) {
      const scale = maxSpd / speed;
      v.vel.x *= scale;
      v.vel.y *= scale;
      v.vel.z *= scale;
    }
  } else {
    // Unpiloted: auto-level & descend gently to hover cushion
    v.energy = Math.min(v.maxEnergy, v.energy + cfg.energyRegenPerSec * 0.5 * dt);
    v.pitch += (0 - v.pitch) * Math.min(1, dt * 3.5);
    v.roll += (0 - v.roll) * Math.min(1, dt * 4.5);
    v.vel.y -= 6.5 * dt;
    const damp = Math.exp(-1.35 * dt);
    v.vel.x *= damp;
    v.vel.z *= damp;
    v.vel.y = Math.max(-16, v.vel.y);
  }

  // Integrate position
  const nextX = v.pos.x + v.vel.x * dt;
  const nextY = v.pos.y + v.vel.y * dt;
  const nextZ = v.pos.z + v.vel.z * dt;

  v.pos.x = nextX;
  v.pos.y = nextY;
  v.pos.z = nextZ;

  let impacted = false;
  let impactSpeed = 0;

  // Box collider pushout (bunkers, towers, Skybridge piers/deck, force fields)
  if (colliders) {
    const r = cfg.radius * 0.78;
    const hh = cfg.halfHeight;
    for (let i = 0; i < colliders.boxes.length; i++) {
      const box = colliders.boxes[i];
      if (!isColliderSolidForTeam(box, v.team, activeForceFields)) continue;
      if (
        v.pos.x + r > box.minX &&
        v.pos.x - r < box.maxX &&
        v.pos.y + hh > box.minY &&
        v.pos.y - hh < box.maxY &&
        v.pos.z + r > box.minZ &&
        v.pos.z - r < box.maxZ
      ) {
        const penLeft = v.pos.x + r - box.minX;
        const penRight = box.maxX - (v.pos.x - r);
        const penBot = v.pos.y + hh - box.minY;
        const penTop = box.maxY - (v.pos.y - hh);
        const penFront = v.pos.z + r - box.minZ;
        const penBack = box.maxZ - (v.pos.z - r);
        const minPen = Math.min(penLeft, penRight, penBot, penTop, penFront, penBack);

        if (minPen === penTop) {
          const vn = -v.vel.y;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.y = box.maxY + hh + 0.05;
          if (v.vel.y < 0) v.vel.y = Math.abs(v.vel.y) > 12 ? -v.vel.y * 0.25 : 0;
        } else if (minPen === penBot) {
          const vn = v.vel.y;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.y = box.minY - hh - 0.05;
          if (v.vel.y > 0) v.vel.y *= -0.3;
        } else if (minPen === penLeft) {
          const vn = v.vel.x;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.x = box.minX - r - 0.05;
          if (v.vel.x > 0) v.vel.x *= -0.35;
        } else if (minPen === penRight) {
          const vn = -v.vel.x;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.x = box.maxX + r + 0.05;
          if (v.vel.x < 0) v.vel.x *= -0.35;
        } else if (minPen === penFront) {
          const vn = v.vel.z;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.z = box.minZ - r - 0.05;
          if (v.vel.z > 0) v.vel.z *= -0.35;
        } else {
          const vn = -v.vel.z;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.z = box.maxZ + r + 0.05;
          if (v.vel.z < 0) v.vel.z *= -0.35;
        }
        impacted = true;
      }
    }

    // Sloped ramp & elevated steel arch/truss beam pushout (STARCREST-171)
    for (let i = 0; i < colliders.ramps.length; i++) {
      const ramp = colliders.ramps[i];
      if (
        v.pos.x + r <= ramp.minX ||
        v.pos.x - r >= ramp.maxX ||
        v.pos.z + r <= ramp.minZ ||
        v.pos.z - r >= ramp.maxZ
      ) {
        continue;
      }
      const cx = Math.max(ramp.minX, Math.min(ramp.maxX, v.pos.x));
      const cz = Math.max(ramp.minZ, Math.min(ramp.maxZ, v.pos.z));
      const t =
        ramp.axis === 'z'
          ? Math.max(0, Math.min(1, (cz - ramp.minZ) / Math.max(0.001, ramp.maxZ - ramp.minZ)))
          : Math.max(0, Math.min(1, (cx - ramp.minX) / Math.max(0.001, ramp.maxX - ramp.minX)));
      const rampTopY = ramp.yStart + (ramp.yEnd - ramp.yStart) * t;
      const rampBotY =
        ramp.thickness !== undefined && ramp.thickness > 0
          ? rampTopY - ramp.thickness
          : Math.min(ramp.yStart, ramp.yEnd);

      if (v.pos.y + hh > rampBotY && v.pos.y - hh < rampTopY) {
        const penLeft = v.pos.x + r - ramp.minX;
        const penRight = ramp.maxX - (v.pos.x - r);
        const penBot = v.pos.y + hh - rampBotY;
        const penTop = rampTopY - (v.pos.y - hh);
        const penFront = v.pos.z + r - ramp.minZ;
        const penBack = ramp.maxZ - (v.pos.z - r);
        const minPen = Math.min(penLeft, penRight, penBot, penTop, penFront, penBack);

        if (minPen === penTop) {
          const vn = -v.vel.y;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.y = rampTopY + hh + 0.05;
          if (v.vel.y < 0) v.vel.y = Math.abs(v.vel.y) > 12 ? -v.vel.y * 0.25 : 0;
        } else if (minPen === penBot) {
          const vn = v.vel.y;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.y = rampBotY - hh - 0.05;
          if (v.vel.y > 0) v.vel.y *= -0.3;
        } else if (minPen === penLeft) {
          const vn = v.vel.x;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.x = ramp.minX - r - 0.05;
          if (v.vel.x > 0) v.vel.x *= -0.35;
        } else if (minPen === penRight) {
          const vn = -v.vel.x;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.x = ramp.maxX + r + 0.05;
          if (v.vel.x < 0) v.vel.x *= -0.35;
        } else if (minPen === penFront) {
          const vn = v.vel.z;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.z = ramp.minZ - r - 0.05;
          if (v.vel.z > 0) v.vel.z *= -0.35;
        } else {
          const vn = -v.vel.z;
          if (vn > impactSpeed) impactSpeed = vn;
          v.pos.z = ramp.maxZ + r + 0.05;
          if (v.vel.z < 0) v.vel.z *= -0.35;
        }
        impacted = true;
      }
    }

    // Solid cylinder pushout (rocks, boulders, spires, mesas, pine trunks/canopies, beacons)
    if (colliders.cylinders && colliders.cylinders.length > 0) {
      for (let pass = 0; pass < 2; pass++) {
        let cylPushed = false;
        forEachNearbyCylinder(colliders, v.pos.x, v.pos.z, r, (c) => {
          if (v.pos.y + hh <= c.minY || v.pos.y - hh >= c.maxY) return;
          const dx = v.pos.x - c.x;
          const dz = v.pos.z - c.z;
          const sumR = c.radius + r;
          const distSq = dx * dx + dz * dz;
          if (distSq >= sumR * sumR) return;

          if (v.pos.y - hh >= c.maxY - 0.65 && v.vel.y <= 0) {
            const vn = -v.vel.y;
            if (vn > impactSpeed) impactSpeed = vn;
            v.pos.y = c.maxY + hh + 0.05;
            v.vel.y = Math.abs(v.vel.y) > 12 ? -v.vel.y * 0.25 : 0;
          } else if (v.pos.y + hh <= c.minY + 0.65 && v.vel.y >= 0) {
            const vn = v.vel.y;
            if (vn > impactSpeed) impactSpeed = vn;
            v.pos.y = c.minY - hh - 0.05;
            v.vel.y *= -0.3;
          } else {
            const dist = Math.sqrt(distSq);
            const nx = dist > 1e-5 ? dx / dist : 1;
            const nz = dist > 1e-5 ? dz / dist : 0;
            v.pos.x = c.x + nx * (sumR + 0.05);
            v.pos.z = c.z + nz * (sumR + 0.05);
            const vn = -(v.vel.x * nx + v.vel.z * nz);
            if (vn > 0) {
              if (vn > impactSpeed) impactSpeed = vn;
              v.vel.x += 1.35 * vn * nx;
              v.vel.z += 1.35 * vn * nz;
            }
          }
          impacted = true;
          cylPushed = true;
        });
        if (!cylPushed) break;
      }
    }
  }

  // Terrain & support surface hover cushion
  const support = colliders
    ? sampleSupportSurface(v.pos.x, v.pos.y, v.pos.z, colliders, v.team, activeForceFields, map)
    : { y: map.getHeight(v.pos.x, v.pos.z), normal: map.getNormal(v.pos.x, v.pos.z) };
  const minCenterY = support.y + cfg.halfHeight + 0.35;
  if (v.pos.y < minCenterY) {
    const vn = -(v.vel.x * support.normal.x + v.vel.y * support.normal.y + v.vel.z * support.normal.z);
    if (vn > impactSpeed) impactSpeed = vn;
    v.pos.y = minCenterY;
    if (v.vel.y < 0) {
      v.vel.y = Math.abs(v.vel.y) > 14 ? -v.vel.y * 0.25 : 0;
    }
    impacted = true;
  }

  // Soft boundary & ceiling clamps
  const bound = map.softBoundary;
  if (v.pos.x < -bound) {
    v.pos.x = -bound;
    if (v.vel.x < 0) v.vel.x *= -0.3;
  } else if (v.pos.x > bound) {
    v.pos.x = bound;
    if (v.vel.x > 0) v.vel.x *= -0.3;
  }
  if (v.pos.z < -bound) {
    v.pos.z = -bound;
    if (v.vel.z < 0) v.vel.z *= -0.3;
  } else if (v.pos.z > bound) {
    v.pos.z = bound;
    if (v.vel.z > 0) v.vel.z *= -0.3;
  }
  if (v.pos.y > VEHICLE_CEILING_Y) {
    v.pos.y = VEHICLE_CEILING_Y;
    if (v.vel.y > 0) v.vel.y = 0;
  }

  // High-speed crash damage (> 32 m/s impact)
  let collisionDamage = 0;
  if (impacted && impactSpeed > 32) {
    collisionDamage = Math.round((impactSpeed - 32) * 3.2);
    if (collisionDamage > 0) {
      v.health = Math.max(0, v.health - collisionDamage);
      events?.push({
        type: 'vehicle_impact',
        vehicleId: v.id,
        kind: v.kind,
        damage: collisionDamage,
        impactSpeed,
        pos: { ...v.pos },
      });
    }
  }

  // Abandonment timer when completely empty
  if (isVehicleEmpty(v)) {
    v.abandonTimer += dt;
  } else {
    v.abandonTimer = 0;
  }

  return { impacted, impactSpeed, collisionDamage };
}

export function tryFireVehicleWeapon(
  v: VehicleState,
  pilot: ActorState,
  projectiles: ProjectileState[],
  nextProjId: { value: number },
  weaponEvents: WeaponEvent[]
): ProjectileState | null {
  if (!v.active || !pilot.alive || v.pilotId !== pilot.id) return null;
  if (v.weaponCooldown > 0) return null;
  const cfg = VEHICLE_CONFIGS[v.kind];
  const fwd = getVehicleForward(v);
  const muzzleOffset = cfg.radius + 1.1;
  const spawnPos: Vec3 = {
    x: v.pos.x + fwd.x * muzzleOffset,
    y: v.pos.y + fwd.y * muzzleOffset - 0.15,
    z: v.pos.z + fwd.z * muzzleOffset,
  };
  const vel = computeInheritedVelocity(fwd, cfg.weaponSpeed, v.vel, 0.5);
  const visualWeapon: WeaponId =
    cfg.weaponKind === 'scout_laser'
      ? 'blaster'
      : cfg.weaponKind === 'lpc_plasma'
        ? 'plasma'
        : 'mortar';

  const proj: ProjectileState = {
    id: nextProjId.value++,
    weapon: visualWeapon,
    ownerId: pilot.id,
    team: v.team,
    pos: { ...spawnPos },
    prevPos: { ...spawnPos },
    vel,
    age: 0,
    maxAge: cfg.weaponKind === 'hpc_mortar' ? 3.5 : 2.6,
    bouncesLeft: cfg.weaponKind === 'hpc_mortar' ? 1 : 0,
    active: true,
    fromVehicle: true,
    vehicleKind: v.kind,
    vehicleWeaponKind: cfg.weaponKind,
    vehicleDamage: cfg.weaponDamage,
    vehicleSplashMin: cfg.weaponSplashMin,
    vehicleSplashRadius: cfg.weaponSplashRadius,
    vehicleGravity: cfg.weaponGravity,
    vehicleStructureMult: cfg.weaponStructureMult,
    originPos: { ...v.pos },
  };
  projectiles.push(proj);
  v.weaponCooldown = cfg.weaponCooldown;
  weaponEvents.push({
    type: 'fire',
    weapon: visualWeapon,
    pos: spawnPos,
    shooterId: pilot.id,
    vel: { ...vel },
    shooterPos: { ...v.pos },
  });
  return proj;
}

export function destroyVehicle(
  v: VehicleState,
  vehicles: readonly VehicleState[],
  actors: ActorState[],
  attackerId: string | null,
  attackerTeam: Team | null,
  vehicleEvents: VehicleEvent[],
  weaponEvents: WeaponEvent[],
  structureHooks?: StructureDamageHooks,
  rules?: CombatRulesContext,
  colliders?: WorldColliders,
  map: MapDefinition = DEFAULT_MAP,
  activeForceFields?: ActiveForceFields
): void {
  if (!v.active) return;
  v.active = false;
  v.health = 0;

  const blastPos: Vec3 = { ...v.pos };
  const occupantIds = getVehicleOccupantIds(v);
  const occupantSet = new Set(occupantIds);

  // Eject all occupants first with 12 m/s upward pop + 45 non-stacking blast damage
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i];
    if (a.vehicleId === v.id || occupantSet.has(a.id)) {
      const seatIdx = Math.max(0, a.vehicleSeat ?? 0);
      const seatPos = getVehicleSeatWorldPos(v, seatIdx);
      const sideSign = seatIdx === 0 ? 0 : seatIdx % 2 === 1 ? -1 : 1;
      const right = getVehicleRight(v);
      a.pos.x = seatPos.x + right.x * sideSign * 1.4;
      a.pos.y = seatPos.y + VEHICLE_CONFIGS[v.kind].halfHeight + 1.2;
      a.pos.z = seatPos.z + right.z * sideSign * 1.4;
      a.vel.x = v.vel.x + right.x * sideSign * 4.5;
      a.vel.y = Math.max(v.vel.y + 12.0, 12.0);
      a.vel.z = v.vel.z + right.z * sideSign * 4.5;
      a.vehicleId = null;
      a.vehicleSeat = -1;
      a.grounded = false;

      if (a.alive) {
        const effAttackerId = attackerId ?? a.id;
        const effAttackerTeam = attackerTeam ?? (v.team === 'crimson_talon' ? 'azure_spire' : 'crimson_talon');
        applyDamageToActor(
          a,
          effAttackerId,
          effAttackerTeam,
          'mortar',
          45,
          false,
          false,
          weaponEvents,
          blastPos,
          blastPos,
          false,
          false,
          rules
        );
      }
    }
  }
  v.pilotId = null;
  for (let i = 0; i < v.passengerIds.length; i++) {
    v.passengerIds[i] = null;
  }

  // Radial 75 splash (11m) to nearby non-occupant enemies (occluded by walls/roofs/terrain)
  const effTeam = attackerTeam ?? v.team;
  const effAttacker = attackerId ?? `vehicle_${v.id}`;
  const upNormal: Vec3 = { x: 0, y: 1, z: 0 };
  for (let i = 0; i < actors.length; i++) {
    const target = actors[i];
    if (!target.alive || occupantSet.has(target.id)) continue;
    if (attackerTeam && !areActorsHostile({ id: effAttacker, team: effTeam }, target, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null)) {
      continue;
    }
    const quickDist = Math.hypot(
      target.pos.x - blastPos.x,
      (target.pos.y + 0.9) - blastPos.y,
      target.pos.z - blastPos.z
    );
    if (quickDist >= 11.5) continue;
    if (
      colliders &&
      !hasBlastLineOfSight(
        blastPos,
        upNormal,
        [
          { x: target.pos.x, y: target.pos.y + 1.05, z: target.pos.z },
          { x: target.pos.x, y: target.pos.y + 1.65, z: target.pos.z },
        ],
        colliders,
        map,
        activeForceFields,
        effTeam
      )
    ) {
      continue;
    }
    const impScale = (ARMOR_CLASSES[target.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).impulseScale;
    const falloff = applyRadialImpulse(target.pos, target.vel, blastPos, 11.0, 26, impScale);
    if (falloff > 0) {
      applyDamageToActor(
        target,
        effAttacker,
        effTeam,
        'mortar',
        75 * (0.3 + 0.7 * falloff),
        false,
        false,
        weaponEvents,
        blastPos,
        blastPos,
        false,
        false,
        rules
      );
    }
  }

  structureHooks?.onExplosion?.(blastPos, 11.0, 75, 1.0, effAttacker, effTeam, upNormal);

  vehicleEvents.push({
    type: 'vehicle_destroyed',
    vehicleId: v.id,
    kind: v.kind,
    team: v.team,
    attackerId,
    pos: blastPos,
  });
  weaponEvents.push({
    type: 'explode',
    weapon: 'mortar',
    pos: blastPos,
    radius: 11.0,
    direct: true,
    normal: { x: 0, y: 1, z: 0 },
  });

  // Reference parameter to keep signature consistent for callers
  void vehicles;
}

export function damageVehicle(
  v: VehicleState,
  damage: number,
  attackerId: string | null,
  attackerTeam: Team | null,
  vehicles: readonly VehicleState[],
  actors: ActorState[],
  vehicleEvents: VehicleEvent[],
  weaponEvents: WeaponEvent[],
  structureHooks?: StructureDamageHooks,
  rules?: CombatRulesContext,
  colliders?: WorldColliders,
  map: MapDefinition = DEFAULT_MAP,
  activeForceFields?: ActiveForceFields
): boolean {
  if (!v.active || damage <= 0 || v.health <= 0) return false;
  if (attackerTeam && attackerTeam === v.team && !isVehicleEmpty(v) && !(rules?.friendlyFire)) {
    return false;
  }
  v.health = Math.max(0, v.health - damage);
  if (v.health <= 0) {
    destroyVehicle(v, vehicles, actors, attackerId, attackerTeam, vehicleEvents, weaponEvents, structureHooks, rules, colliders, map, activeForceFields);
  }
  return true;
}

export function repairVehicle(v: VehicleState, amount: number): boolean {
  if (!v.active || amount <= 0 || v.health >= v.maxHealth) return false;
  v.health = Math.min(v.maxHealth, v.health + amount);
  return true;
}

export function queryVehicleSegmentHit(
  from: Vec3,
  to: Vec3,
  vehicles: readonly VehicleState[],
  attackerTeam: Team,
  ignoreVehicleId?: number | null,
  friendlyFire = false
): { vehicle: VehicleState; t: number; point: Vec3 } | null {
  let best: { vehicle: VehicleState; t: number; point: Vec3 } | null = null;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!v.active || v.health <= 0) continue;
    if (ignoreVehicleId != null && v.id === ignoreVehicleId) continue;
    if (!friendlyFire && v.team === attackerTeam && !isVehicleEmpty(v)) continue;
    const cfg = VEHICLE_CONFIGS[v.kind];
    const hit = segmentSphereHit(from, to, v.pos, cfg.radius);
    if (hit.hit && (!best || hit.t < best.t)) {
      best = { vehicle: v, t: hit.t, point: hit.point };
    }
  }
  return best;
}

export function syncSeatedActorsToVehicles(
  vehicles: readonly VehicleState[],
  actors: ActorState[]
): void {
  const actorById = new Map<string, ActorState>();
  for (let i = 0; i < actors.length; i++) {
    actorById.set(actors[i].id, actors[i]);
  }
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!v.active) continue;

    if (v.pilotId) {
      const pilot = actorById.get(v.pilotId);
      if (!pilot || !pilot.alive || pilot.vehicleId !== v.id) {
        v.pilotId = null;
      } else {
        const seatPos = getVehicleSeatWorldPos(v, 0);
        pilot.pos.x = seatPos.x;
        pilot.pos.y = seatPos.y;
        pilot.pos.z = seatPos.z;
        pilot.vel.x = v.vel.x;
        pilot.vel.y = v.vel.y;
        pilot.vel.z = v.vel.z;
        pilot.grounded = false;
        pilot.skiing = false;
        pilot.jetting = false;
      }
    }

    for (let s = 0; s < v.passengerIds.length; s++) {
      const pid = v.passengerIds[s];
      if (!pid) continue;
      const pax = actorById.get(pid);
      if (!pax || !pax.alive || pax.vehicleId !== v.id) {
        v.passengerIds[s] = null;
      } else {
        const seatPos = getVehicleSeatWorldPos(v, s + 1);
        pax.pos.x = seatPos.x;
        pax.pos.y = seatPos.y;
        pax.pos.z = seatPos.z;
        pax.vel.x = v.vel.x;
        pax.vel.y = v.vel.y;
        pax.vel.z = v.vel.z;
        pax.grounded = false;
        pax.skiing = false;
        pax.jetting = false;
      }
    }
  }
}

export function compactInactiveVehicles(vehicles: VehicleState[]): void {
  let write = 0;
  for (let i = 0; i < vehicles.length; i++) {
    if (vehicles[i].active) {
      vehicles[write++] = vehicles[i];
    }
  }
  vehicles.length = write;
}
