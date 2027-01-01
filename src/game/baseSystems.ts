import {
  CTF,
  getActorMaxAmmo,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  PACKS,
  PHYSICS,
  REPAIR_KIT,
  WEAPON_ORDER,
} from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { areActorsHostile, MODE_META, type CombatRulesContext } from './modes';

import type {
  ActiveForceFields,
  ActorState,
  BeaconState,
  DeployableState,
  GameModeId,
  ProjectileState,
  Team,
  TurretKind,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';
import { VEHICLE_CONFIGS, type VehicleState } from './vehicles';
import {
  hasBlastLineOfSight,
  segmentSingleBoxHit,
  segmentSolidHit,
  solveBallisticIntercept,
  type StructureDamageHooks,
  type StructureHitResult,
  type WeaponEvent,
} from './weapons';

const ALL_TEAMS: readonly Team[] = ['crimson_talon', 'azure_spire'];

export const GENERATOR_MAX_HP = 500;
export const GENERATOR_ONLINE_THRESHOLD = 250;
export const GENERATOR_BACKUP_DELAY_SEC = 75.0;
export const GENERATOR_BACKUP_REPAIR_RATE = 25.0;

export const TURRET_MAX_HP = 220;
export const TURRET_RANGE = 115.0;
export const INDOOR_TURRET_RANGE = 36.0;
export const TURRET_TURN_RATE = 2.6;
export const TURRET_FIRE_COOLDOWN = 0.65;
export const TURRET_BOLT_SPEED = 95.0;
export const TURRET_BOLT_DAMAGE = 16;

export const RADAR_MAX_HP = 180;
export const RADAR_RANGE_ONLINE = 520;
export const RADAR_RANGE_OFFLINE = 220;
export const OUTPOST_RADAR_RANGE = 260;

export const TERMINAL_MAX_HP = 220;
export const TERMINAL_ONLINE_THRESHOLD = 110;
export const TERMINAL_HORIZ_RADIUS = 3.8;
export const TERMINAL_VERT_TOLERANCE = 2.5;

export const VEHICLE_PAD_MAX_HP = 260;
export const VEHICLE_PAD_ONLINE_THRESHOLD = 130;

export const OUTPOST_SWITCH_TOUCH_RADIUS = 3.2;
export const OUTPOST_SWITCH_INTERACT_RADIUS = 4.2;
export const OUTPOST_SWITCH_VERT_TOLERANCE = 2.6;
export const OUTPOST_FLIP_COOLDOWN_SEC = 4.0;
export const OUTPOST_CAPTURE_SCORE = 25;

export interface TurretArchetypeSpec {
  kind: TurretKind;
  label: string;
  range: number;
  cooldown: number;
  speed: number;
  gravity: number;
  bounces: number;
  restitution: number;
  armTimeSec?: number;
  bounceFriction?: number;
  rollingFriction?: number;
  directDamage: number;
  splashDamageMin: number;
  splashRadius: number;
  homingTurnRate: number;
  maxAge: number;
  visualWeapon: WeaponId;
}

export const TURRET_SPECS: Record<TurretKind, TurretArchetypeSpec> = {
  rocket: {
    kind: 'rocket',
    label: 'ROCKET TURRET',
    range: 135,
    cooldown: 1.55,
    speed: 82,
    gravity: 0,
    bounces: 0,
    restitution: 0,
    directDamage: 48,
    splashDamageMin: 14,
    splashRadius: 6.5,
    homingTurnRate: 1.45,
    maxAge: 2.6,
    visualWeapon: 'discus',
  },
  plasma: {
    kind: 'plasma',
    label: 'PLASMA TURRET',
    range: 105,
    cooldown: 0.58,
    speed: 105,
    gravity: 0,
    bounces: 0,
    restitution: 0,
    directDamage: 24,
    splashDamageMin: 8,
    splashRadius: 3.8,
    homingTurnRate: 0,
    maxAge: 1.65,
    visualWeapon: 'plasma',
  },
  blaster: {
    kind: 'blaster',
    label: 'INDOOR BLASTER',
    range: 36,
    cooldown: 0.42,
    speed: 135,
    gravity: 0,
    bounces: 2,
    restitution: 1.0,
    directDamage: 18,
    splashDamageMin: 0,
    splashRadius: 0,
    homingTurnRate: 0,
    maxAge: 1.4,
    visualWeapon: 'blaster',
  },
  mortar: {
    kind: 'mortar',
    label: 'OUTPOST MORTAR',
    range: 125,
    cooldown: 2.3,
    speed: 64,
    gravity: PHYSICS.GRAVITY,
    bounces: 16,
    restitution: 0.45,
    armTimeSec: 1.5,
    bounceFriction: 0.18,
    rollingFriction: 1.75,
    directDamage: 85,
    splashDamageMin: 22,
    splashRadius: 10.0,
    homingTurnRate: 0,
    maxAge: 7.5,
    visualWeapon: 'mortar',
  },
};

export interface GeneratorState {
  id: string;
  team: Team;
  pos: Vec3;
  health: number;
  maxHealth: number;
  online: boolean;
  backupTimer: number;
}

export const TURRET_ONLINE_THRESHOLD = TURRET_MAX_HP * 0.5;
export const RADAR_ONLINE_THRESHOLD = RADAR_MAX_HP * 0.5;

export interface TurretState {
  id: string;
  team: Team;
  index: number;
  turretKind: TurretKind;
  pos: Vec3;
  health: number;
  maxHealth: number;
  online: boolean;
  destroyed: boolean;
  yaw: number;
  pitch: number;
  cooldown: number;
  targetId: string | null;
  indoor?: boolean;
  range?: number;
}

export interface RadarState {
  id: string;
  team: Team;
  pos: Vec3;
  health: number;
  maxHealth: number;
  online: boolean;
  destroyed: boolean;
}

export interface InventoryTerminalState {
  id: string;
  team: Team | 'neutral';
  pos: Vec3;
  powered: boolean;
  health: number;
  maxHealth: number;
  destroyed: boolean;
}

export interface VehiclePadState {
  id: string;
  team: Team;
  pos: Vec3;
  health: number;
  maxHealth: number;
  online: boolean;
  destroyed: boolean;
  spawnCooldown: number;
}

export interface MidfieldOutpostState {
  owner: Team | null;
  switchPos: Vec3;
  flipCooldown: number;
  turret: TurretState;
  radarRadius: number;
  spawns: [Vec3, Vec3];
}

export interface TeamBaseSystems {
  team: Team;
  generator: GeneratorState;
  turrets: [TurretState, TurretState, TurretState];
  radar: RadarState;
  terminals: [InventoryTerminalState, InventoryTerminalState];
  vehiclePad: VehiclePadState;
}

export interface BaseSystemsState {
  teams: Record<Team, TeamBaseSystems>;
  midfieldTerminal: InventoryTerminalState;
  midfieldOutpost: MidfieldOutpostState;
}

export type BaseSystemEvent =
  | { type: 'generator_down'; team: Team; attackerId: string }
  | { type: 'generator_up'; team: Team; repairerId: string | null }
  | { type: 'turret_down'; team: Team; turretId: string; attackerId: string }
  | { type: 'turret_up'; team: Team; turretId: string; repairerId: string | null }
  | { type: 'radar_down'; team: Team; attackerId: string }
  | { type: 'radar_up'; team: Team; repairerId: string | null }
  | { type: 'terminal_down'; team: Team; terminalId: string; attackerId: string }
  | { type: 'terminal_up'; team: Team; terminalId: string; repairerId: string | null }
  | { type: 'vehicle_pad_down'; team: Team; attackerId: string }
  | { type: 'vehicle_pad_up'; team: Team; repairerId: string | null }
  | { type: 'outpost_captured'; team: Team; prevOwner: Team | null; actorId: string; actorName: string }
  | { type: 'terminal_resupply'; actorId: string; terminalId: string; hpRepaired: number; ammoRefilled: boolean };

function cloneVec(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

/**
 * Single source of truth for Sensor Jammer ECM stealth (STARCREST-087).
 * Cloaks the active wearer and allies within 18m from enemy Radar, Pulse Sensors,
 * distant IFF tags (>14m), and auto-turret lock-on (>12m, or >22m if carrying flag).
 * Countered by enemy Beacons within 18m (Beacons paint right through ECM!).
 */
export function isActorSensorJammed(
  target: ActorState,
  actors: readonly ActorState[],
  beacons?: readonly BeaconState[],
  viewerTeam?: Team
): boolean {
  if (!target.alive) return false;

  // Beacon counterplay: enemy Beacon within 18m breaks ECM stealth
  if (beacons && beacons.length > 0) {
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.active || b.health <= 0) continue;
      if (viewerTeam ? b.team !== viewerTeam : b.team === target.team) continue;
      const db = Math.hypot(
        target.pos.x - b.pos.x,
        target.pos.y - b.pos.y,
        target.pos.z - b.pos.z
      );
      if (db <= 18.0) {
        return false;
      }
    }
  }

  if (target.pack === 'sensor_jammer' && target.packActive) {
    return true;
  }

  const jamRadius = PACKS.sensor_jammer.jamRadius;
  const jamRadiusSq = jamRadius * jamRadius;
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.team !== target.team) continue;
    if (other.pack !== 'sensor_jammer' || !other.packActive) continue;
    const dx = target.pos.x - other.pos.x;
    const dy = target.pos.y - other.pos.y;
    const dz = target.pos.z - other.pos.z;
    if (dx * dx + dy * dy + dz * dz <= jamRadiusSq) {
      return true;
    }
  }
  return false;
}

function createTeamSystems(team: Team, map: MapDefinition = DEFAULT_MAP): TeamBaseSystems {
  const cfg = map.bases[team];
  const defaultYaw = team === 'crimson_talon' ? 0 : Math.PI;
  return {
    team,
    generator: {
      id: `${team}_generator`,
      team,
      pos: cloneVec(cfg.generator),
      health: GENERATOR_MAX_HP,
      maxHealth: GENERATOR_MAX_HP,
      online: true,
      backupTimer: 0,
    },
    turrets: [
      {
        id: `${team}_turret_0`,
        team,
        index: 0,
        turretKind: 'rocket',
        pos: cloneVec(cfg.turrets[0]),
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: true,
        destroyed: false,
        yaw: defaultYaw,
        pitch: -0.05,
        cooldown: 0,
        targetId: null,
        range: TURRET_SPECS.rocket.range,
      },
      {
        id: `${team}_turret_1`,
        team,
        index: 1,
        turretKind: 'plasma',
        pos: cloneVec(cfg.turrets[1]),
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: true,
        destroyed: false,
        yaw: defaultYaw,
        pitch: -0.05,
        cooldown: 0,
        targetId: null,
        range: TURRET_SPECS.plasma.range,
      },
      {
        id: `${team}_turret_2`,
        team,
        index: 2,
        turretKind: 'blaster',
        pos: cloneVec(cfg.turrets[2]),
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: true,
        destroyed: false,
        yaw: defaultYaw === 0 ? Math.PI : 0,
        pitch: -0.22,
        cooldown: 0,
        targetId: null,
        indoor: true,
        range: TURRET_SPECS.blaster.range,
      },
    ],
    radar: {
      id: `${team}_radar`,
      team,
      pos: cloneVec(cfg.radarSensor),
      health: RADAR_MAX_HP,
      maxHealth: RADAR_MAX_HP,
      online: true,
      destroyed: false,
    },
    terminals: [
      {
        id: `${team}_terminal_0`,
        team,
        pos: cloneVec(cfg.inventoryStations[0]),
        powered: true,
        health: TERMINAL_MAX_HP,
        maxHealth: TERMINAL_MAX_HP,
        destroyed: false,
      },
      {
        id: `${team}_terminal_1`,
        team,
        pos: cloneVec(cfg.inventoryStations[1]),
        powered: true,
        health: TERMINAL_MAX_HP,
        maxHealth: TERMINAL_MAX_HP,
        destroyed: false,
      },
    ],
    vehiclePad: {
      id: `${team}_vehicle_pad`,
      team,
      pos: cloneVec(cfg.vehiclePad),
      health: VEHICLE_PAD_MAX_HP,
      maxHealth: VEHICLE_PAD_MAX_HP,
      online: true,
      destroyed: false,
      spawnCooldown: 0,
    },
  };
}

export function createBaseSystemsState(map: MapDefinition = DEFAULT_MAP): BaseSystemsState {
  const mid = map.midfieldStation;
  const turretPos: Vec3 = map.hasSkybridge
    ? { x: mid.x + 5.6, y: mid.y + 0.1, z: mid.z - 4.2 }
    : { x: mid.x, y: mid.y + 5.1, z: mid.z - 2.4 };
  const spawns: [Vec3, Vec3] = map.hasSkybridge
    ? [
        { x: -4.2, y: mid.y + 0.2, z: -12 },
        { x: 4.2, y: mid.y + 0.2, z: 12 },
      ]
    : [
        { x: -11, y: map.getHeight(-11, 8) + 0.2, z: 8 },
        { x: 11, y: map.getHeight(11, -8) + 0.2, z: -8 },
      ];

  return {
    teams: {
      crimson_talon: createTeamSystems('crimson_talon', map),
      azure_spire: createTeamSystems('azure_spire', map),
    },
    midfieldTerminal: {
      id: 'midfield_terminal',
      team: 'neutral',
      pos: cloneVec(mid),
      powered: true,
      health: TERMINAL_MAX_HP,
      maxHealth: TERMINAL_MAX_HP,
      destroyed: false,
    },
    midfieldOutpost: {
      owner: null,
      switchPos: { x: mid.x, y: mid.y + 1.1, z: mid.z + 3.4 },
      flipCooldown: 0,
      turret: {
        id: 'midfield_turret',
        team: 'crimson_talon',
        index: 3,
        turretKind: 'mortar',
        pos: turretPos,
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: false, // comes online when claimed by a team
        destroyed: false,
        yaw: 0,
        pitch: 0.25,
        cooldown: 0,
        targetId: null,
        range: TURRET_SPECS.mortar.range,
      },
      radarRadius: OUTPOST_RADAR_RANGE,
      spawns,
    },
  };
}

/**
 * Syncs midfield outpost ownership (used both on Control Switch flip and in C&H lockstep
 * with controlPoints[0]). Restores outpost turret to full HP when team ownership changes.
 */
export function syncOutpostOwner(
  state: BaseSystemsState,
  newOwner: Team | null,
  repairTurretOnFlip = true
): void {
  const out = state.midfieldOutpost;
  const changed = out.owner !== newOwner;
  out.owner = newOwner;
  state.midfieldTerminal.team = newOwner ?? 'neutral';
  if (newOwner) {
    out.turret.team = newOwner;
    if (changed && repairTurretOnFlip) {
      out.turret.health = out.turret.maxHealth;
      out.turret.destroyed = false;
      out.turret.targetId = null;
      out.turret.cooldown = 0.5;
    }
    out.turret.online = !out.turret.destroyed && out.turret.health > 0;
  } else {
    out.turret.online = false;
    out.turret.targetId = null;
  }
}

export function isActorNearMidfieldSwitch(
  state: BaseSystemsState,
  actor: ActorState,
  radius = OUTPOST_SWITCH_INTERACT_RADIUS
): boolean {
  if (!actor.alive || actor.vehicleId != null) return false;
  const sw = state.midfieldOutpost.switchPos;
  const hd = Math.hypot(actor.pos.x - sw.x, actor.pos.z - sw.z);
  return hd <= radius && Math.abs(actor.pos.y - (sw.y - 1.1)) <= OUTPOST_SWITCH_VERT_TOLERANCE;
}

export function tryFlipMidfieldSwitch(
  state: BaseSystemsState,
  actor: ActorState,
  mode: GameModeId,
  events: BaseSystemEvent[],
  interactRadius = OUTPOST_SWITCH_INTERACT_RADIUS
): boolean {
  if (!MODE_META[mode].usesBaseSystems) return false;
  if (mode === 'cnh') return false; // C&H controlPoints[0] is the single source of truth
  if (!actor.alive || actor.vehicleId != null) return false;
  const out = state.midfieldOutpost;
  if (out.owner === actor.team || out.flipCooldown > 0) return false;
  if (!isActorNearMidfieldSwitch(state, actor, interactRadius)) return false;

  const prevOwner = out.owner;
  out.flipCooldown = OUTPOST_FLIP_COOLDOWN_SEC;
  syncOutpostOwner(state, actor.team, true);
  actor.score = (actor.score ?? 0) + OUTPOST_CAPTURE_SCORE;
  events.push({
    type: 'outpost_captured',
    team: actor.team,
    prevOwner,
    actorId: actor.id,
    actorName: actor.name,
  });
  return true;
}

export function getActiveForceFields(
  state: BaseSystemsState,
  mode: CombatRulesContext['mode'] = 'ctf'
): ActiveForceFields {
  if (mode && !MODE_META[mode].usesBaseSystems) {
    return { crimson_talon: false, azure_spire: false };
  }
  return {
    crimson_talon: state.teams.crimson_talon.generator.online,
    azure_spire: state.teams.azure_spire.generator.online,
  };
}

export function syncBasePowerFlags(state: BaseSystemsState): void {
  const teamIds: Team[] = ['crimson_talon', 'azure_spire'];
  for (let t = 0; t < teamIds.length; t++) {
    const sys = state.teams[teamIds[t]];
    const genOnline = sys.generator.online && sys.generator.health > 0;
    sys.generator.online = genOnline;
    if (sys.radar.health <= 0) sys.radar.destroyed = true;
    sys.radar.online = genOnline && !sys.radar.destroyed && sys.radar.health > 0;
    for (let i = 0; i < sys.turrets.length; i++) {
      if (sys.turrets[i].health <= 0) sys.turrets[i].destroyed = true;
      sys.turrets[i].online = genOnline && !sys.turrets[i].destroyed && sys.turrets[i].health > 0;
    }
    for (let i = 0; i < sys.terminals.length; i++) {
      if (sys.terminals[i].health <= 0) sys.terminals[i].destroyed = true;
      sys.terminals[i].powered =
        genOnline && !sys.terminals[i].destroyed && sys.terminals[i].health > 0;
    }
    if (sys.vehiclePad.health <= 0) sys.vehiclePad.destroyed = true;
    sys.vehiclePad.online =
      genOnline && !sys.vehiclePad.destroyed && sys.vehiclePad.health > 0;
  }
  state.midfieldTerminal.powered = true;
  state.midfieldTerminal.destroyed = false;
  const out = state.midfieldOutpost;
  if (out.turret.health <= 0) out.turret.destroyed = true;
  out.turret.online = out.owner !== null && !out.turret.destroyed && out.turret.health > 0;
}

export function getTeamRadarRange(state: BaseSystemsState, team: Team): number {
  return state.teams[team].radar.online ? RADAR_RANGE_ONLINE : RADAR_RANGE_OFFLINE;
}

/**
 * Unified radar visibility helper checking Base Radar, Deployable Pulse Sensors,
 * Midfield Outpost Pulse Radar (260m), Beacons, AND Sensor Jammer ECM stealth.
 */
export function isEnemyVisibleOnRadar(
  enemy: ActorState,
  viewerPos: Vec3,
  viewerTeam: Team,
  state: BaseSystemsState,
  actors: readonly ActorState[],
  deployables: readonly DeployableState[],
  beacons: readonly BeaconState[]
): boolean {
  if (!enemy.alive) return false;
  if (isActorSensorJammed(enemy, actors, beacons, viewerTeam)) {
    return false;
  }

  const teamRange = getTeamRadarRange(state, viewerTeam);
  if (Math.hypot(enemy.pos.x - viewerPos.x, enemy.pos.z - viewerPos.z) <= teamRange) {
    return true;
  }

  // Owned Midfield Outpost 260m Pulse Radar
  if (state.midfieldOutpost.owner === viewerTeam) {
    const mid = state.midfieldTerminal.pos;
    if (
      Math.hypot(enemy.pos.x - mid.x, enemy.pos.z - mid.z) <= state.midfieldOutpost.radarRadius
    ) {
      return true;
    }
  }

  // Allied Deployable Pulse Sensors (140m)
  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active || !d.online || d.kind !== 'sensor' || d.team !== viewerTeam) continue;
    if (Math.hypot(enemy.pos.x - d.pos.x, enemy.pos.z - d.pos.z) <= 140) {
      return true;
    }
  }

  // Allied Beacons (18m)
  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i];
    if (!b.active || b.health <= 0 || b.team !== viewerTeam) continue;
    if (
      Math.hypot(enemy.pos.x - b.pos.x, enemy.pos.y - b.pos.y, enemy.pos.z - b.pos.z) <= 18
    ) {
      return true;
    }
  }

  return false;
}

export function findActorTerminal(
  state: BaseSystemsState,
  actor: ActorState,
  deployables?: readonly DeployableState[],
  allowAnyTeamTerminals = false
): { terminal: InventoryTerminalState; powered: boolean } | null {
  if (actor.vehicleId != null) return null;
  const checkTeams: Team[] = allowAnyTeamTerminals
    ? ['crimson_talon', 'azure_spire']
    : [actor.team];
  for (let t = 0; t < checkTeams.length; t++) {
    const teamTerms = state.teams[checkTeams[t]].terminals;
    for (let i = 0; i < teamTerms.length; i++) {
      const term = teamTerms[i];
      const hDist = Math.hypot(actor.pos.x - term.pos.x, actor.pos.z - term.pos.z);
      if (hDist <= TERMINAL_HORIZ_RADIUS && Math.abs(actor.pos.y - term.pos.y) <= TERMINAL_VERT_TOLERANCE) {
        return { terminal: term, powered: allowAnyTeamTerminals ? true : term.powered };
      }
    }
  }
  const mid = state.midfieldTerminal;
  if (
    (allowAnyTeamTerminals || mid.team === 'neutral' || mid.team === actor.team) &&
    Math.hypot(actor.pos.x - mid.pos.x, actor.pos.z - mid.pos.z) <= TERMINAL_HORIZ_RADIUS &&
    Math.abs(actor.pos.y - mid.pos.y) <= TERMINAL_VERT_TOLERANCE
  ) {
    return { terminal: mid, powered: mid.powered };
  }
  if (deployables) {
    const genOnline = state.teams[actor.team].generator.online;
    for (let i = 0; i < deployables.length; i++) {
      const d = deployables[i];
      if (!d.active || d.health <= 0 || d.kind !== 'inv' || d.team !== actor.team) continue;
      const hDist = Math.hypot(actor.pos.x - d.pos.x, actor.pos.z - d.pos.z);
      if (hDist <= TERMINAL_HORIZ_RADIUS && Math.abs(actor.pos.y - d.pos.y) <= TERMINAL_VERT_TOLERANCE) {
        const powered = genOnline;
        d.powered = powered;
        d.online = powered && d.health > 0;
        return {
          terminal: {
            id: d.id,
            team: d.team,
            pos: d.pos,
            powered,
            health: d.health,
            maxHealth: d.maxHealth,
            destroyed: d.health <= 0,
          },
          powered,
        };
      }
    }
  }
  return null;
}

export function canActorSwapLoadout(
  state: BaseSystemsState,
  actor: ActorState,
  deployables?: readonly DeployableState[],
  allowAnyTeamTerminals = false
): boolean {
  if (!actor.alive) return true;
  if (actor.vehicleId != null) return false;
  const hit = findActorTerminal(state, actor, deployables, allowAnyTeamTerminals);
  return hit !== null && hit.powered;
}

export function damageGenerator(
  state: BaseSystemsState,
  team: Team,
  damage: number,
  attackerId: string,
  events: BaseSystemEvent[]
): boolean {
  if (damage <= 0) return false;
  const gen = state.teams[team].generator;
  if (gen.health <= 0) return false;
  const wasOnline = gen.online;
  gen.health = Math.max(0, gen.health - damage);
  if (gen.health <= 0) {
    gen.online = false;
    gen.backupTimer = GENERATOR_BACKUP_DELAY_SEC;
    syncBasePowerFlags(state);
    if (wasOnline) {
      events.push({ type: 'generator_down', team, attackerId });
    }
  }
  return true;
}

export function damageTurret(
  _state: BaseSystemsState,
  turret: TurretState,
  damage: number,
  attackerId: string,
  events: BaseSystemEvent[]
): boolean {
  if (damage <= 0 || turret.health <= 0) return false;
  const wasDestroyed = turret.destroyed;
  turret.health = Math.max(0, turret.health - damage);
  if (turret.health <= 0) {
    turret.destroyed = true;
    turret.online = false;
    turret.targetId = null;
    if (!wasDestroyed) {
      events.push({ type: 'turret_down', team: turret.team, turretId: turret.id, attackerId });
    }
  }
  return true;
}

export function damageRadar(
  state: BaseSystemsState,
  team: Team,
  damage: number,
  attackerId: string,
  events: BaseSystemEvent[]
): boolean {
  if (damage <= 0) return false;
  const rad = state.teams[team].radar;
  if (rad.health <= 0) return false;
  const wasDestroyed = rad.destroyed;
  rad.health = Math.max(0, rad.health - damage);
  if (rad.health <= 0) {
    rad.destroyed = true;
    rad.online = false;
    if (!wasDestroyed) {
      events.push({ type: 'radar_down', team, attackerId });
    }
  }
  return true;
}

export function damageVehiclePad(
  state: BaseSystemsState,
  team: Team,
  damage: number,
  attackerId: string,
  events: BaseSystemEvent[]
): boolean {
  if (damage <= 0) return false;
  const pad = state.teams[team].vehiclePad;
  if (pad.health <= 0) return false;
  const wasDestroyed = pad.destroyed;
  pad.health = Math.max(0, pad.health - damage);
  if (pad.health <= 0) {
    pad.destroyed = true;
    pad.online = false;
    if (!wasDestroyed) {
      events.push({ type: 'vehicle_pad_down', team, attackerId });
    }
  }
  return true;
}

export function repairTurret(
  state: BaseSystemsState,
  turret: TurretState,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (amount <= 0 || turret.health >= turret.maxHealth) return false;
  const isOutpost = turret.id === 'midfield_turret';
  const powered = isOutpost
    ? state.midfieldOutpost.owner === turret.team
    : state.teams[turret.team].generator.online;
  const wasDestroyed = turret.destroyed;
  turret.health = Math.min(turret.maxHealth, turret.health + amount);
  if (wasDestroyed && turret.health >= TURRET_ONLINE_THRESHOLD) {
    turret.destroyed = false;
    turret.online = powered;
    events.push({ type: 'turret_up', team: turret.team, turretId: turret.id, repairerId });
  }
  return true;
}

export function repairRadar(
  state: BaseSystemsState,
  team: Team,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (amount <= 0) return false;
  const sys = state.teams[team];
  const rad = sys.radar;
  if (rad.health >= rad.maxHealth) return false;
  const wasDestroyed = rad.destroyed;
  rad.health = Math.min(rad.maxHealth, rad.health + amount);
  if (wasDestroyed && rad.health >= RADAR_ONLINE_THRESHOLD) {
    rad.destroyed = false;
    rad.online = sys.generator.online;
    events.push({ type: 'radar_up', team, repairerId });
  }
  return true;
}

export function repairVehiclePad(
  state: BaseSystemsState,
  team: Team,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (amount <= 0) return false;
  const sys = state.teams[team];
  const pad = sys.vehiclePad;
  if (pad.health >= pad.maxHealth) return false;
  const wasDestroyed = pad.destroyed;
  pad.health = Math.min(pad.maxHealth, pad.health + amount);
  if (wasDestroyed && pad.health >= VEHICLE_PAD_ONLINE_THRESHOLD) {
    pad.destroyed = false;
    pad.online = sys.generator.online;
    events.push({ type: 'vehicle_pad_up', team, repairerId });
  }
  return true;
}

export function damageTerminal(
  _state: BaseSystemsState,
  terminal: InventoryTerminalState,
  damage: number,
  attackerId: string,
  events: BaseSystemEvent[]
): boolean {
  if (terminal.team === 'neutral' || damage <= 0 || terminal.health <= 0) return false;
  const wasDestroyed = terminal.destroyed;
  terminal.health = Math.max(0, terminal.health - damage);
  if (terminal.health <= 0) {
    terminal.destroyed = true;
    terminal.powered = false;
    if (!wasDestroyed) {
      events.push({
        type: 'terminal_down',
        team: terminal.team,
        terminalId: terminal.id,
        attackerId,
      });
    }
  }
  return true;
}

export function repairTerminal(
  state: BaseSystemsState,
  terminal: InventoryTerminalState,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (terminal.team === 'neutral' || amount <= 0 || terminal.health >= terminal.maxHealth) {
    return false;
  }
  const sys = state.teams[terminal.team];
  const wasDestroyed = terminal.destroyed;
  terminal.health = Math.min(terminal.maxHealth, terminal.health + amount);
  if (wasDestroyed && terminal.health >= TERMINAL_ONLINE_THRESHOLD) {
    terminal.destroyed = false;
    terminal.powered = sys.generator.online;
    events.push({
      type: 'terminal_up',
      team: terminal.team,
      terminalId: terminal.id,
      repairerId,
    });
  }
  return true;
}

export function repairGenerator(
  state: BaseSystemsState,
  team: Team,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (amount <= 0) return false;
  const gen = state.teams[team].generator;
  if (gen.health >= gen.maxHealth) return false;
  const wasOnline = gen.online;
  gen.health = Math.min(gen.maxHealth, gen.health + amount);
  if (!wasOnline && gen.health >= GENERATOR_ONLINE_THRESHOLD) {
    gen.online = true;
    gen.backupTimer = 0;
    syncBasePowerFlags(state);
    events.push({ type: 'generator_up', team, repairerId });
  }
  return true;
}

/**
 * Single source of truth for firing any of the 4 distinct Turret Archetypes
 * (used by both auto-turret AI and [O] Command Circuit remote piloting).
 */
export function fireTurretProjectile(opts: {
  turret: TurretState;
  muzzleOrigin: Vec3;
  aimDir: Vec3;
  ownerId: string;
  team: Team;
  projectiles: ProjectileState[];
  nextProjId: { value: number };
  weaponEvents: WeaponEvent[];
  homingTargetId?: string | null;
  homingTargetVehicleId?: number | null;
}): ProjectileState {
  const {
    turret,
    muzzleOrigin,
    aimDir,
    ownerId,
    team,
    projectiles,
    nextProjId,
    weaponEvents,
    homingTargetId,
    homingTargetVehicleId,
  } = opts;
  const spec = TURRET_SPECS[turret.turretKind ?? 'plasma'];
  const norm = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const fx = aimDir.x / norm;
  const fy = aimDir.y / norm;
  const fz = aimDir.z / norm;
  const barrelLead = turret.indoor ? 1.35 : 2.1;
  const spawnPos: Vec3 = {
    x: muzzleOrigin.x + fx * barrelLead,
    y: muzzleOrigin.y + fy * barrelLead,
    z: muzzleOrigin.z + fz * barrelLead,
  };
  const vel: Vec3 = {
    x: fx * spec.speed,
    y: fy * spec.speed,
    z: fz * spec.speed,
  };

  const proj: ProjectileState = {
    id: nextProjId.value++,
    weapon: spec.visualWeapon,
    fromTurret: true,
    sourceStructureId: turret.id,
    turretKind: spec.kind,
    turretDamage: spec.directDamage,
    turretSplashMin: spec.splashDamageMin,
    turretSplashRadius: spec.splashRadius,
    turretGravity: spec.gravity,
    turretRestitution: spec.restitution,
    turretArmTimeSec: spec.armTimeSec,
    turretBounceFriction: spec.bounceFriction,
    turretRollingFriction: spec.rollingFriction,
    homingTargetId: spec.homingTurnRate > 0 ? (homingTargetId ?? null) : null,
    homingTargetVehicleId: spec.homingTurnRate > 0 ? (homingTargetVehicleId ?? null) : null,
    homingTurnRate: spec.homingTurnRate > 0 ? spec.homingTurnRate : undefined,
    ownerId,
    team,
    pos: { ...spawnPos },
    prevPos: { ...spawnPos },
    vel,
    age: 0,
    maxAge: spec.maxAge,
    bouncesLeft: spec.bounces,
    active: true,
    originPos: { ...muzzleOrigin },
  };
  projectiles.push(proj);
  turret.cooldown = spec.cooldown;
  weaponEvents.push({
    type: 'fire',
    weapon: spec.visualWeapon,
    pos: spawnPos,
    shooterId: ownerId,
    vel,
    shooterPos: muzzleOrigin,
  });
  return proj;
}

function hasLineOfSight(
  from: Vec3,
  to: Vec3,
  colliders: WorldColliders,
  team?: Team,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  ignoreStructureId?: string
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1.0) return true;

  if (segmentSolidHit(from, to, colliders, team, activeForceFields, ignoreStructureId) !== null) {
    return false;
  }
  const steps = Math.max(4, Math.min(18, Math.ceil(dist / 2.2)));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    if (y <= map.getHeight(x, z) + 0.25) return false;
  }
  return true;
}

export interface TacticalHooksExtra {
  colliders?: WorldColliders;
  map?: MapDefinition;
  deployables?: DeployableState[];
  beacons?: BeaconState[];
  vehicles?: VehicleState[];
  weaponEvents?: WeaponEvent[];
  checkMineShot?: StructureDamageHooks['checkMineShot'];
  getBeaconDamageMult?: StructureDamageHooks['getBeaconDamageMult'];
  queryVehicleHit?: StructureDamageHooks['queryVehicleHit'];
  applyVehicleHit?: StructureDamageHooks['applyVehicleHit'];
  onVehicleExplosion?: StructureDamageHooks['onVehicleExplosion'];
  onVehicleRepairBeam?: StructureDamageHooks['onVehicleRepairBeam'];
  onVehicleElfDrain?: StructureDamageHooks['onVehicleElfDrain'];
  getVehicleTargetPos?: StructureDamageHooks['getVehicleTargetPos'];
  mode?: GameModeId;
}

export function createStructureDamageHooks(
  state: BaseSystemsState,
  baseEvents: BaseSystemEvent[],
  extra?: TacticalHooksExtra
): StructureDamageHooks {
  const usesBase = extra?.mode ? MODE_META[extra.mode].usesBaseSystems : true;
  return {
    onExplosion: (pos, radius, baseDamage, structureMult, attackerId, attackerTeam, impactNormal) => {
      const colliders = extra?.colliders;
      const blastMap = extra?.map ?? DEFAULT_MAP;
      const activeFF = colliders ? getActiveForceFields(state, extra?.mode) : undefined;
      const hasClearBlastLos = (
        targetX: number,
        targetY: number,
        targetZ: number,
        ignoreStructureId?: string
      ): boolean => {
        if (!colliders) return true;
        return hasBlastLineOfSight(
          pos,
          impactNormal,
          [{ x: targetX, y: targetY, z: targetZ }],
          colliders,
          blastMap,
          activeFF,
          attackerTeam,
          ignoreStructureId
        );
      };

      const teamIds: Team[] = usesBase ? ['crimson_talon', 'azure_spire'] : [];
      for (let t = 0; t < teamIds.length; t++) {
        const team = teamIds[t];
        if (team === attackerTeam) continue;
        const sys = state.teams[team];

        // Generator
        const genCenterY = sys.generator.pos.y + 2.2;
        const gDist = Math.hypot(
          pos.x - sys.generator.pos.x,
          pos.y - genCenterY,
          pos.z - sys.generator.pos.z
        );
        if (gDist < radius + 2.6 && hasClearBlastLos(sys.generator.pos.x, genCenterY, sys.generator.pos.z, sys.generator.id)) {
          const falloff = Math.max(0.25, 1 - Math.max(0, gDist - 2.6) / Math.max(1, radius));
          damageGenerator(state, team, baseDamage * structureMult * falloff, attackerId, baseEvents);
        }

        // Turrets (watchtower + indoor Gen-room turret)
        for (let i = 0; i < sys.turrets.length; i++) {
          const tur = sys.turrets[i];
          const turCenterY = tur.indoor ? tur.pos.y - 0.35 : tur.pos.y + 1.0;
          const tDist = Math.hypot(
            pos.x - tur.pos.x,
            pos.y - turCenterY,
            pos.z - tur.pos.z
          );
          if (tDist < radius + 1.9 && hasClearBlastLos(tur.pos.x, turCenterY, tur.pos.z, tur.id)) {
            const falloff = Math.max(0.25, 1 - Math.max(0, tDist - 1.9) / Math.max(1, radius));
            damageTurret(state, tur, baseDamage * structureMult * falloff, attackerId, baseEvents);
          }
        }

        // Radar
        const rDist = Math.hypot(
          pos.x - sys.radar.pos.x,
          pos.y - (sys.radar.pos.y + 1.6),
          pos.z - sys.radar.pos.z
        );
        if (rDist < radius + 1.9 && hasClearBlastLos(sys.radar.pos.x, sys.radar.pos.y + 1.6, sys.radar.pos.z, sys.radar.id)) {
          const falloff = Math.max(0.25, 1 - Math.max(0, rDist - 1.9) / Math.max(1, radius));
          damageRadar(state, team, baseDamage * structureMult * falloff, attackerId, baseEvents);
        }

        // Destructible Indoor Inventory Terminals
        for (let i = 0; i < sys.terminals.length; i++) {
          const term = sys.terminals[i];
          const termDist = Math.hypot(
            pos.x - term.pos.x,
            pos.y - (term.pos.y + 1.1),
            pos.z - term.pos.z
          );
          if (termDist < radius + 1.6 && hasClearBlastLos(term.pos.x, term.pos.y + 1.1, term.pos.z, term.id)) {
            const falloff = Math.max(0.25, 1 - Math.max(0, termDist - 1.6) / Math.max(1, radius));
            damageTerminal(state, term, baseDamage * structureMult * falloff, attackerId, baseEvents);
          }
        }

        // Destructible Base Vehicle Pad
        const pad = sys.vehiclePad;
        const pDist = Math.hypot(
          pos.x - pad.pos.x,
          pos.y - (pad.pos.y + 0.8),
          pos.z - pad.pos.z
        );
        if (pDist < radius + 3.2 && hasClearBlastLos(pad.pos.x, pad.pos.y + 0.8, pad.pos.z)) {
          const falloff = Math.max(0.25, 1 - Math.max(0, pDist - 3.2) / Math.max(1, radius));
          damageVehiclePad(state, team, baseDamage * structureMult * falloff, attackerId, baseEvents);
        }
      }

      // Owned Midfield Outpost Mortar Turret
      if (usesBase && state.midfieldOutpost.owner && state.midfieldOutpost.owner !== attackerTeam) {
        const outTur = state.midfieldOutpost.turret;
        if (outTur.health > 0) {
          const oDist = Math.hypot(
            pos.x - outTur.pos.x,
            pos.y - (outTur.pos.y + 1.0),
            pos.z - outTur.pos.z
          );
          if (oDist < radius + 1.9 && hasClearBlastLos(outTur.pos.x, outTur.pos.y + 1.0, outTur.pos.z, outTur.id)) {
            const falloff = Math.max(0.25, 1 - Math.max(0, oDist - 1.9) / Math.max(1, radius));
            damageTurret(state, outTur, baseDamage * structureMult * falloff, attackerId, baseEvents);
          }
        }
      }

      if (extra?.deployables) {
        for (let i = 0; i < extra.deployables.length; i++) {
          const dep = extra.deployables[i];
          if (!dep.active || dep.health <= 0 || dep.team === attackerTeam) continue;
          const dDist = Math.hypot(pos.x - dep.pos.x, pos.y - (dep.pos.y + 0.9), pos.z - dep.pos.z);
          if (dDist < radius + 1.4 && hasClearBlastLos(dep.pos.x, dep.pos.y + 0.9, dep.pos.z, dep.id)) {
            const falloff = Math.max(0.25, 1 - Math.max(0, dDist - 1.4) / Math.max(1, radius));
            dep.health = Math.max(0, dep.health - baseDamage * structureMult * falloff);
            if (dep.health <= 0) {
              dep.active = false;
              dep.online = false;
              extra.weaponEvents?.push({
                type: 'deploy_destroyed',
                deployableId: dep.id,
                team: dep.team,
                kind: dep.kind,
                attackerId,
                pos: { ...dep.pos },
              });
            }
          }
        }
      }
      if (extra?.beacons) {
        for (let i = 0; i < extra.beacons.length; i++) {
          const b = extra.beacons[i];
          if (!b.active || b.health <= 0 || b.team === attackerTeam) continue;
          const bDist = Math.hypot(pos.x - b.pos.x, pos.y - (b.pos.y + 0.5), pos.z - b.pos.z);
          if (bDist < radius + 0.9) {
            const falloff = Math.max(0.3, 1 - Math.max(0, bDist - 0.9) / Math.max(1, radius));
            b.health = Math.max(0, b.health - baseDamage * structureMult * falloff);
            if (b.health <= 0) b.active = false;
          }
        }
      }
    },

    querySegmentHit: (from, to, attackerTeam) => {
      const abx = to.x - from.x;
      const aby = to.y - from.y;
      const abz = to.z - from.z;
      const abLenSq = abx * abx + aby * aby + abz * abz;
      if (abLenSq < 1e-8) return null;

      const hitSphere = (
        cx: number,
        cy: number,
        cz: number,
        rad: number
      ): { t: number; point: Vec3; normal: Vec3 } | null => {
        const ox = from.x - cx;
        const oy = from.y - cy;
        const oz = from.z - cz;
        const b = 2 * (ox * abx + oy * aby + oz * abz);
        const c = ox * ox + oy * oy + oz * oz - rad * rad;
        let t: number;
        if (c <= 0) {
          t = 0;
        } else {
          const disc = b * b - 4 * abLenSq * c;
          if (disc < 0) return null;
          const sqrtD = Math.sqrt(disc);
          const t0 = (-b - sqrtD) / (2 * abLenSq);
          const t1 = (-b + sqrtD) / (2 * abLenSq);
          if (t0 >= 0 && t0 <= 1) t = t0;
          else if (t1 >= 0 && t1 <= 1) t = t1;
          else return null;
        }
        const px = from.x + abx * t;
        const py = from.y + aby * t;
        const pz = from.z + abz * t;
        const nx = px - cx;
        const ny = py - cy;
        const nz = pz - cz;
        const nLen = Math.hypot(nx, ny, nz);
        const normal: Vec3 =
          nLen > 1e-5 ? { x: nx / nLen, y: ny / nLen, z: nz / nLen } : { x: 0, y: 1, z: 0 };
        return { t, point: { x: px, y: py, z: pz }, normal };
      };

      const hitStructureBoxes = (
        structureId: string
      ): { t: number; point: Vec3; normal: Vec3 } | null => {
        const boxes = extra?.colliders?.boxes;
        if (!boxes) return null;
        let bestBoxHit: { t: number; point: Vec3; normal: Vec3 } | null = null;
        for (let bi = 0; bi < boxes.length; bi++) {
          const bx = boxes[bi];
          if (bx.structureId !== structureId) continue;
          const h = segmentSingleBoxHit(from, to, bx);
          if (h && (!bestBoxHit || h.t < bestBoxHit.t)) {
            bestBoxHit = h;
          }
        }
        return bestBoxHit;
      };

      let best: StructureHitResult | null = null;
      const teamIds: Team[] = usesBase ? ['crimson_talon', 'azure_spire'] : [];
      for (let t = 0; t < teamIds.length; t++) {
        const team = teamIds[t];
        if (team === attackerTeam) continue;
        const sys = state.teams[team];

        if (sys.generator.health > 0) {
          const sHit = hitSphere(sys.generator.pos.x, sys.generator.pos.y + 2.2, sys.generator.pos.z, 2.5);
          const bHit = hitStructureBoxes(sys.generator.id);
          const gHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (gHit && (!best || gHit.t < best.t)) {
            best = { ...gHit, targetKind: 'generator', team };
          }
        }
        for (let i = 0; i < sys.turrets.length; i++) {
          const tur = sys.turrets[i];
          if (tur.health <= 0) continue;
          const turCenterY = tur.indoor ? tur.pos.y - 0.35 : tur.pos.y + 1.0;
          const sHit = hitSphere(tur.pos.x, turCenterY, tur.pos.z, 1.8);
          const bHit = hitStructureBoxes(tur.id);
          const tHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (tHit && (!best || tHit.t < best.t)) {
            best = { ...tHit, targetKind: 'turret', team, turretIndex: i };
          }
        }
        if (sys.radar.health > 0) {
          const sHit = hitSphere(sys.radar.pos.x, sys.radar.pos.y + 1.6, sys.radar.pos.z, 1.8);
          const bHit = hitStructureBoxes(sys.radar.id);
          const rHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (rHit && (!best || rHit.t < best.t)) {
            best = { ...rHit, targetKind: 'radar', team };
          }
        }
        for (let i = 0; i < sys.terminals.length; i++) {
          const term = sys.terminals[i];
          if (term.health <= 0) continue;
          const sHit = hitSphere(term.pos.x, term.pos.y + 1.1, term.pos.z, 1.5);
          const bHit = hitStructureBoxes(term.id);
          const termHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (termHit && (!best || termHit.t < best.t)) {
            best = { ...termHit, targetKind: 'terminal', team, terminalIndex: i };
          }
        }
        if (sys.vehiclePad.health > 0) {
          const padHit = hitSphere(sys.vehiclePad.pos.x, sys.vehiclePad.pos.y + 0.8, sys.vehiclePad.pos.z, 2.4);
          if (padHit && (!best || padHit.t < best.t)) {
            best = { ...padHit, targetKind: 'vehicle_pad', team };
          }
        }
      }

      if (usesBase && state.midfieldOutpost.owner && state.midfieldOutpost.owner !== attackerTeam) {
        const outTur = state.midfieldOutpost.turret;
        if (outTur.health > 0) {
          const sHit = hitSphere(outTur.pos.x, outTur.pos.y + 1.0, outTur.pos.z, 1.8);
          const bHit = hitStructureBoxes(outTur.id);
          const oHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (oHit && (!best || oHit.t < best.t)) {
            best = { ...oHit, targetKind: 'outpost_turret', team: state.midfieldOutpost.owner };
          }
        }
      }

      if (extra?.deployables) {
        for (let i = 0; i < extra.deployables.length; i++) {
          const dep = extra.deployables[i];
          if (!dep.active || dep.health <= 0 || dep.team === attackerTeam) continue;
          const sHit = hitSphere(dep.pos.x, dep.pos.y + 0.9, dep.pos.z, 1.25);
          const bHit =
            dep.kind === 'inv' || dep.kind === 'turret' || dep.kind === 'sensor'
              ? hitStructureBoxes(dep.id)
              : null;
          const dHit = sHit && bHit ? (bHit.t < sHit.t ? bHit : sHit) : (bHit ?? sHit);
          if (dHit && (!best || dHit.t < best.t)) {
            best = { ...dHit, targetKind: 'deployable', team: dep.team, deployableId: dep.id };
          }
        }
      }
      if (extra?.beacons) {
        for (let i = 0; i < extra.beacons.length; i++) {
          const b = extra.beacons[i];
          if (!b.active || b.health <= 0 || b.team === attackerTeam) continue;
          const bHit = hitSphere(b.pos.x, b.pos.y + 0.45, b.pos.z, 0.75);
          if (bHit && (!best || bHit.t < best.t)) {
            best = { ...bHit, targetKind: 'beacon', team: b.team, beaconId: b.id };
          }
        }
      }
      return best;
    },

    applyStructureHit: (hit, damage, attackerId) => {
      if (!usesBase && hit.targetKind !== 'deployable' && hit.targetKind !== 'beacon') {
        return;
      }
      if (hit.targetKind === 'generator') {
        damageGenerator(state, hit.team, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'turret' && hit.turretIndex !== undefined) {
        const tur = state.teams[hit.team].turrets[hit.turretIndex];
        if (tur) damageTurret(state, tur, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'outpost_turret') {
        damageTurret(state, state.midfieldOutpost.turret, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'radar') {
        damageRadar(state, hit.team, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'terminal' && hit.terminalIndex !== undefined) {
        const term = state.teams[hit.team].terminals[hit.terminalIndex];
        if (term) damageTerminal(state, term, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'vehicle_pad') {
        damageVehiclePad(state, hit.team, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'deployable' && hit.deployableId && extra?.deployables) {
        const dep = extra.deployables.find((d) => d.id === hit.deployableId && d.active);
        if (dep && dep.health > 0) {
          dep.health = Math.max(0, dep.health - damage);
          if (dep.health <= 0) {
            dep.active = false;
            dep.online = false;
            extra.weaponEvents?.push({
              type: 'deploy_destroyed',
              deployableId: dep.id,
              team: dep.team,
              kind: dep.kind,
              attackerId,
              pos: { ...dep.pos },
            });
          }
        }
      } else if (hit.targetKind === 'beacon' && hit.beaconId !== undefined && extra?.beacons) {
        const b = extra.beacons.find((item) => item.id === hit.beaconId && item.active);
        if (b && b.health > 0) {
          b.health = Math.max(0, b.health - damage);
          if (b.health <= 0) b.active = false;
        }
      }
    },

    onRepairBeam: (actor, origin, dir, range, healAmount) => {
      // Passengers can repair the dropship they are riding in mid-flight!
      if (extra?.onVehicleRepairBeam) {
        const vHit = extra.onVehicleRepairBeam(actor, origin, dir, range, healAmount);
        if (vHit) return vHit;
      }

      const sys = state.teams[actor.team];
      const lNorm = Math.hypot(dir.x, dir.y, dir.z) || 1;
      const lx = dir.x / lNorm;
      const ly = dir.y / lNorm;
      const lz = dir.z / lNorm;

      const checkTarget = (pos: Vec3, yOff: number): boolean => {
        const dx = pos.x - origin.x;
        const dy = pos.y + yOff - origin.y;
        const dz = pos.z - origin.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > range || d < 0.1) return false;
        const dot = (dx * lx + dy * ly + dz * lz) / d;
        return dot >= 0.55;
      };

      // Priority 1: Generator
      if (sys.generator.health < sys.generator.maxHealth && checkTarget(sys.generator.pos, 2.2)) {
        repairGenerator(state, actor.team, healAmount, actor.id, baseEvents);
        return { x: sys.generator.pos.x, y: sys.generator.pos.y + 2.2, z: sys.generator.pos.z };
      }

      // Priority 2: Turrets (base + owned midfield outpost turret)
      for (let i = 0; i < sys.turrets.length; i++) {
        const tur = sys.turrets[i];
        const yOff = tur.indoor ? -0.35 : 1.0;
        if (tur.health < tur.maxHealth && checkTarget(tur.pos, yOff)) {
          repairTurret(state, tur, healAmount, actor.id, baseEvents);
          return { x: tur.pos.x, y: tur.pos.y + yOff, z: tur.pos.z };
        }
      }
      if (
        state.midfieldOutpost.owner === actor.team &&
        state.midfieldOutpost.turret.health < state.midfieldOutpost.turret.maxHealth &&
        checkTarget(state.midfieldOutpost.turret.pos, 1.0)
      ) {
        repairTurret(state, state.midfieldOutpost.turret, healAmount, actor.id, baseEvents);
        return {
          x: state.midfieldOutpost.turret.pos.x,
          y: state.midfieldOutpost.turret.pos.y + 1.0,
          z: state.midfieldOutpost.turret.pos.z,
        };
      }

      // Priority 3: Radar
      if (sys.radar.health < sys.radar.maxHealth && checkTarget(sys.radar.pos, 1.6)) {
        repairRadar(state, actor.team, healAmount, actor.id, baseEvents);
        return { x: sys.radar.pos.x, y: sys.radar.pos.y + 1.6, z: sys.radar.pos.z };
      }

      // Priority 3b: Indoor Inventory Terminals
      for (let i = 0; i < sys.terminals.length; i++) {
        const term = sys.terminals[i];
        if (term.health < term.maxHealth && checkTarget(term.pos, 1.1)) {
          repairTerminal(state, term, healAmount, actor.id, baseEvents);
          return { x: term.pos.x, y: term.pos.y + 1.1, z: term.pos.z };
        }
      }

      // Priority 3c: Base Vehicle Pad
      if (sys.vehiclePad.health < sys.vehiclePad.maxHealth && checkTarget(sys.vehiclePad.pos, 0.8)) {
        repairVehiclePad(state, actor.team, healAmount, actor.id, baseEvents);
        return { x: sys.vehiclePad.pos.x, y: sys.vehiclePad.pos.y + 0.8, z: sys.vehiclePad.pos.z };
      }

      // Priority 4: Allied Deployables
      if (extra?.deployables) {
        for (let i = 0; i < extra.deployables.length; i++) {
          const dep = extra.deployables[i];
          if (!dep.active || dep.team !== actor.team || dep.health >= dep.maxHealth) continue;
          if (checkTarget(dep.pos, 0.9)) {
            dep.health = Math.min(dep.maxHealth, dep.health + healAmount);
            return { x: dep.pos.x, y: dep.pos.y + 0.9, z: dep.pos.z };
          }
        }
      }

      return null;
    },
    checkMineShot: extra?.checkMineShot,
    getBeaconDamageMult: extra?.getBeaconDamageMult,
    queryVehicleHit: extra?.queryVehicleHit,
    applyVehicleHit: extra?.applyVehicleHit,
    onVehicleExplosion: extra?.onVehicleExplosion,
    onVehicleElfDrain: extra?.onVehicleElfDrain,
    getVehicleTargetPos: extra?.getVehicleTargetPos,
    beacons: extra?.beacons,
  };
}

function stepSingleAutoTurret(
  tur: TurretState,
  team: Team,
  actors: ActorState[],
  projectiles: ProjectileState[],
  nextProjId: { value: number },
  colliders: WorldColliders,
  dt: number,
  weaponEvents: WeaponEvent[],
  activeFF: ActiveForceFields,
  map: MapDefinition,
  pilotedTurretIds?: ReadonlySet<string>,
  beacons?: readonly BeaconState[],
  vehicles?: readonly VehicleState[],
  flagCarrierIds?: ReadonlySet<string>,
  rules?: CombatRulesContext
): void {
  if (tur.cooldown > 0) tur.cooldown = Math.max(0, tur.cooldown - dt);
  if (!tur.online) {
    tur.targetId = null;
    return;
  }
  if (pilotedTurretIds && pilotedTurretIds.has(tur.id)) {
    return;
  }

  const spec = TURRET_SPECS[tur.turretKind ?? 'plasma'];
  const muzzleOrigin: Vec3 = {
    x: tur.pos.x,
    y: tur.pos.y + (tur.indoor ? -0.45 : 1.35),
    z: tur.pos.z,
  };
  const turretRange = tur.range ?? spec.range;

  let bestTargetPos: Vec3 | null = null;
  let bestTargetVel: Vec3 = { x: 0, y: 0, z: 0 };
  let bestTargetActorId: string | null = null;
  let bestTargetVehicleId: number | null = null;
  let bestPriorityScore = Infinity;

  // Rocket turrets also prioritize occupied enemy vehicles!
  if (spec.kind === 'rocket' && vehicles && vehicles.length > 0) {
    for (let vIdx = 0; vIdx < vehicles.length; vIdx++) {
      const v = vehicles[vIdx];
      if (!v.active || v.team === team) continue;
      if (!v.pilotId && v.passengerIds.every((p) => p === null)) continue;
      const dist = Math.hypot(
        v.pos.x - muzzleOrigin.x,
        v.pos.y - muzzleOrigin.y,
        v.pos.z - muzzleOrigin.z
      );
      if (dist >= turretRange) continue;
      if (!hasLineOfSight(muzzleOrigin, v.pos, colliders, team, activeFF, map, tur.id)) continue;
      // Priority boost against enemy aircraft
      const score = dist * 0.65;
      if (score < bestPriorityScore) {
        bestPriorityScore = score;
        bestTargetPos = { ...v.pos };
        bestTargetVel = { ...v.vel };
        bestTargetActorId = null;
        bestTargetVehicleId = v.id;
      }
    }
  }

  // Evaluate enemy actors with Sensor Jammer ECM detection cap
  for (let a = 0; a < actors.length; a++) {
    const enemy = actors[a];
    if (!enemy.alive) continue;
    if (!areActorsHostile({ id: tur.id, team }, enemy, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null)) {
      continue;
    }
    const targetPos: Vec3 = { x: enemy.pos.x, y: enemy.pos.y + 1.1, z: enemy.pos.z };
    const dist = Math.hypot(
      targetPos.x - muzzleOrigin.x,
      targetPos.y - muzzleOrigin.y,
      targetPos.z - muzzleOrigin.z
    );
    if (dist >= turretRange) continue;

    // Sensor Jammer stealth: cap effective turret lock range to 12m (or 22m if carrying flag)
    if (isActorSensorJammed(enemy, actors, beacons, team)) {
      const carryingFlag = flagCarrierIds?.has(enemy.id) ?? false;
      const maxJammedRange = carryingFlag
        ? PACKS.sensor_jammer.jammedFlagTurretDetectRange
        : PACKS.sensor_jammer.jammedTurretDetectRange;
      if (dist > maxJammedRange) continue;
    }

    if (!hasLineOfSight(muzzleOrigin, targetPos, colliders, team, activeFF, map, tur.id)) continue;

    // Rocket turret prefers airborne targets
    const airborneBonus = spec.kind === 'rocket' && !enemy.grounded ? 0.78 : 1.0;
    const score = dist * airborneBonus;
    if (score < bestPriorityScore) {
      bestPriorityScore = score;
      bestTargetPos = targetPos;
      bestTargetVel = enemy.vel;
      bestTargetActorId = enemy.id;
      bestTargetVehicleId = null;
    }
  }

  if (!bestTargetPos) {
    tur.targetId = null;
    return;
  }

  tur.targetId = bestTargetActorId ?? (bestTargetVehicleId !== null ? `veh_${bestTargetVehicleId}` : null);

  let desiredYaw: number;
  let desiredPitch: number;

  if (spec.kind === 'mortar') {
    const lead = solveBallisticIntercept(
      muzzleOrigin,
      { x: 0, y: 0, z: 0 },
      bestTargetPos,
      bestTargetVel,
      spec.speed,
      spec.gravity,
      0,
      3.5
    );
    const aimPt = lead ? lead.aimPoint : bestTargetPos;
    const dx = aimPt.x - muzzleOrigin.x;
    const dy = aimPt.y - muzzleOrigin.y;
    const dz = aimPt.z - muzzleOrigin.z;
    const horiz = Math.hypot(dx, dz) || 0.001;
    desiredYaw = Math.atan2(-dx, -dz);
    desiredPitch = Math.max(-0.55, Math.min(1.15, Math.atan2(dy, horiz)));
  } else {
    const dist = Math.hypot(
      bestTargetPos.x - muzzleOrigin.x,
      bestTargetPos.y - muzzleOrigin.y,
      bestTargetPos.z - muzzleOrigin.z
    );
    const tFlight = Math.min(1.3, dist / Math.max(1, spec.speed));
    const leadX = bestTargetPos.x + bestTargetVel.x * tFlight * 0.65;
    const leadY = bestTargetPos.y + bestTargetVel.y * tFlight * 0.55;
    const leadZ = bestTargetPos.z + bestTargetVel.z * tFlight * 0.65;
    const dx = leadX - muzzleOrigin.x;
    const dy = leadY - muzzleOrigin.y;
    const dz = leadZ - muzzleOrigin.z;
    const horiz = Math.hypot(dx, dz) || 0.001;
    desiredYaw = Math.atan2(-dx, -dz);
    desiredPitch = Math.max(-0.85, Math.min(0.95, Math.atan2(dy, horiz)));
  }

  const yawDiff = wrapAngle(desiredYaw - tur.yaw);
  const maxTurn = TURRET_TURN_RATE * dt;
  tur.yaw = wrapAngle(tur.yaw + Math.max(-maxTurn, Math.min(maxTurn, yawDiff)));
  const pitchDiff = desiredPitch - tur.pitch;
  tur.pitch += Math.max(-maxTurn, Math.min(maxTurn, pitchDiff));

  if (tur.cooldown <= 0 && Math.abs(yawDiff) < 0.24 && Math.abs(pitchDiff) < 0.24) {
    const cosP = Math.cos(tur.pitch);
    const aimDir: Vec3 = {
      x: -Math.sin(tur.yaw) * cosP,
      y: Math.sin(tur.pitch),
      z: -Math.cos(tur.yaw) * cosP,
    };
    fireTurretProjectile({
      turret: tur,
      muzzleOrigin,
      aimDir,
      ownerId: tur.id,
      team,
      projectiles,
      nextProjId,
      weaponEvents,
      homingTargetId: bestTargetActorId,
      homingTargetVehicleId: bestTargetVehicleId,
    });
  }
}

/**
 * Steps base generators (anti-deadlock emergency backup), Vehicle Pad cooldowns,
 * Midfield Outpost Control Switch & Mortar Turret, articulated 4-archetype auto-turrets,
 * radar power state, and Inventory Terminal repair/refill.
 */
export function stepBaseSystems(
  state: BaseSystemsState,
  actors: ActorState[],
  projectiles: ProjectileState[],
  nextProjId: { value: number },
  colliders: WorldColliders,
  dt: number,
  weaponEvents: WeaponEvent[],
  deployables?: readonly DeployableState[],
  pilotedTurretIds?: ReadonlySet<string>,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext,
  beacons?: readonly BeaconState[],
  vehicles?: readonly VehicleState[],
  flagCarrierIds?: ReadonlySet<string>
): BaseSystemEvent[] {
  const baseEvents: BaseSystemEvent[] = [];
  const teamIds: Team[] = ['crimson_talon', 'azure_spire'];

  // 1. Step generators + vehicle pad cooldowns + sync power flags
  for (let t = 0; t < teamIds.length; t++) {
    const team = teamIds[t];
    const sys = state.teams[team];
    const gen = sys.generator;
    if (!gen.online) {
      if (gen.backupTimer > 0) {
        gen.backupTimer = Math.max(0, gen.backupTimer - dt);
      } else {
        repairGenerator(state, team, GENERATOR_BACKUP_REPAIR_RATE * dt, null, baseEvents);
      }
    }
    if (sys.vehiclePad.spawnCooldown > 0) {
      sys.vehiclePad.spawnCooldown = Math.max(0, sys.vehiclePad.spawnCooldown - dt);
    }
  }
  if (state.midfieldOutpost.flipCooldown > 0) {
    state.midfieldOutpost.flipCooldown = Math.max(0, state.midfieldOutpost.flipCooldown - dt);
  }
  syncBasePowerFlags(state);

  // 2. Step Midfield Outpost Touch-Capture in CTF & D&D (C&H syncs via controlPoints[0])
  const mode = rules?.mode ?? 'ctf';
  if (MODE_META[mode].usesBaseSystems && mode !== 'cnh' && state.midfieldOutpost.flipCooldown <= 0) {
    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i];
      if (!actor.alive || actor.vehicleId != null) continue;
      if (state.midfieldOutpost.owner === actor.team) continue;
      if (tryFlipMidfieldSwitch(state, actor, mode, baseEvents, OUTPOST_SWITCH_TOUCH_RADIUS)) {
        break;
      }
    }
  }

  // 3. Step Inventory Terminals & Powered Remote Inv Stations
  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    actor.atTerminal = false;
    actor.atTerminalPowered = false;
    if (!actor.alive || actor.vehicleId != null) continue;

    const ffaMode = Boolean(rules?.mode && !MODE_META[rules.mode].usesBaseSystems);
    const hit = findActorTerminal(state, actor, deployables, ffaMode);
    if (!hit) continue;

    actor.atTerminal = true;
    actor.atTerminalPowered = hit.powered;
    if (!hit.powered) continue;

    const prevHp = actor.health;
    actor.health = Math.min(actor.maxHealth, actor.health + CTF.TERMINAL_HEAL_PER_SEC * dt);
    const maxEn =
      actor.maxEnergy > 0
        ? actor.maxEnergy
        : getActorMaxEnergy(actor.armorClass ?? 'medium', actor.pack ?? 'shield');
    actor.energy = Math.min(maxEn, actor.energy + CTF.TERMINAL_ENERGY_PER_SEC * dt);

    let ammoRefilled = false;
    for (let w = 0; w < WEAPON_ORDER.length; w++) {
      const wid = WEAPON_ORDER[w];
      const maxA = getActorMaxAmmo(wid, actor.pack);
      if (maxA > 0 && actor.ammo[wid] < maxA) {
        actor.ammo[wid] = maxA;
        ammoRefilled = true;
      }
    }
    const maxGrenades = getActorMaxBeltGrenades(actor.armorClass ?? 'medium', actor.pack);
    if (actor.beltGrenades < maxGrenades) {
      actor.beltGrenades = maxGrenades;
      ammoRefilled = true;
    }
    const maxMines = getActorMaxMines(actor.pack);
    if (actor.mines < maxMines) {
      actor.mines = maxMines;
      ammoRefilled = true;
    }
    if (actor.beacons < 3) {
      actor.beacons = 3;
      ammoRefilled = true;
    }
    if (actor.repairKits < REPAIR_KIT.MAX_KITS) {
      actor.repairKits = REPAIR_KIT.MAX_KITS;
      ammoRefilled = true;
    }

    const hpDelta = actor.health - prevHp;
    if (ammoRefilled) {
      baseEvents.push({
        type: 'terminal_resupply',
        actorId: actor.id,
        terminalId: hit.terminal.id,
        hpRepaired: hpDelta,
        ammoRefilled: true,
      });
    }
  }

  // 3b. Step Generator-Powered Outdoor Nanite Repair Pads (STARCREST-154 / STARCREST-163)
  // Repairs friendly troopers, parked/hovering vehicles, AND seated pilots/passengers ONLY while Base Generator is online!
  if (MODE_META[mode].usesBaseSystems) {
    const troopRadiusSq = REPAIR_PAD_TROOPER_RADIUS * REPAIR_PAD_TROOPER_RADIUS;
    const vehRadiusSq = REPAIR_PAD_VEHICLE_RADIUS * REPAIR_PAD_VEHICLE_RADIUS;
    for (let t = 0; t < teamIds.length; t++) {
      const team = teamIds[t];
      if (!state.teams[team].generator.online) continue;
      const pad = map.bases[team].repairPad;
      for (let i = 0; i < actors.length; i++) {
        const actor = actors[i];
        if (!actor.alive || actor.team !== team || actor.vehicleId != null) continue;
        const dx = actor.pos.x - pad.x;
        const dz = actor.pos.z - pad.z;
        if (dx * dx + dz * dz <= troopRadiusSq && Math.abs(actor.pos.y - pad.y) <= REPAIR_PAD_TROOPER_DY) {
          if (actor.health < actor.maxHealth) {
            actor.health = Math.min(actor.maxHealth, actor.health + CTF.REPAIR_HP_PER_SEC * dt);
          }
          const maxEn =
            actor.maxEnergy > 0
              ? actor.maxEnergy
              : getActorMaxEnergy(actor.armorClass ?? 'medium', actor.pack ?? 'shield');
          if (actor.energy < maxEn) {
            actor.energy = Math.min(maxEn, actor.energy + REPAIR_PAD_ENERGY_PER_SEC * dt);
          }
        }
      }
      if (vehicles) {
        for (let vIdx = 0; vIdx < vehicles.length; vIdx++) {
          const v = vehicles[vIdx];
          if (!v.active || v.health <= 0 || v.team !== team) continue;
          const dx = v.pos.x - pad.x;
          const dz = v.pos.z - pad.z;
          if (dx * dx + dz * dz <= vehRadiusSq && Math.abs(v.pos.y - pad.y) <= REPAIR_PAD_VEHICLE_DY) {
            if (v.health < v.maxHealth) {
              v.health = Math.min(v.maxHealth, v.health + REPAIR_PAD_VEHICLE_HP_PER_SEC * dt);
            }
            // Also heal friendly seated pilot & passengers inside the vehicle on the powered pad
            const occupantIds: Array<string | null> = [v.pilotId, ...v.passengerIds];
            for (let o = 0; o < occupantIds.length; o++) {
              const occId = occupantIds[o];
              if (!occId) continue;
              for (let aIdx = 0; aIdx < actors.length; aIdx++) {
                const occ = actors[aIdx];
                if (occ.id !== occId) continue;
                if (occ.alive && occ.team === team) {
                  if (occ.health < occ.maxHealth) {
                    occ.health = Math.min(occ.maxHealth, occ.health + CTF.REPAIR_HP_PER_SEC * dt);
                  }
                  const maxEn =
                    occ.maxEnergy > 0
                      ? occ.maxEnergy
                      : getActorMaxEnergy(occ.armorClass ?? 'medium', occ.pack ?? 'shield');
                  if (occ.energy < maxEn) {
                    occ.energy = Math.min(maxEn, occ.energy + REPAIR_PAD_ENERGY_PER_SEC * dt);
                  }
                }
                break;
              }
            }
          }
        }
      }
    }
  }

  // 4. Step Base Auto-Defense Turrets + Midfield Outpost Heavy Mortar Turret
  if (rules?.mode && !MODE_META[rules.mode].usesBaseSystems) {
    return baseEvents;
  }
  const activeFF = getActiveForceFields(state, rules?.mode);
  for (let t = 0; t < teamIds.length; t++) {
    const team = teamIds[t];
    const sys = state.teams[team];
    for (let i = 0; i < sys.turrets.length; i++) {
      stepSingleAutoTurret(
        sys.turrets[i],
        team,
        actors,
        projectiles,
        nextProjId,
        colliders,
        dt,
        weaponEvents,
        activeFF,
        map,
        pilotedTurretIds,
        beacons,
        vehicles,
        flagCarrierIds,
        rules
      );
    }
  }

  if (state.midfieldOutpost.owner !== null) {
    stepSingleAutoTurret(
      state.midfieldOutpost.turret,
      state.midfieldOutpost.owner,
      actors,
      projectiles,
      nextProjId,
      colliders,
      dt,
      weaponEvents,
      activeFF,
      map,
      pilotedTurretIds,
      beacons,
      vehicles,
      flagCarrierIds,
      rules
    );
  }

  return baseEvents;
}

export interface ScopeStructureHit {
  t: number;
  distance: number;
  point: Vec3;
  targetKind: 'generator' | 'turret' | 'radar' | 'terminal';
  team: Team;
  healthPct: number;
}

export function raycastAllBaseStructures(
  state: BaseSystemsState,
  from: Vec3,
  to: Vec3,
  out?: ScopeStructureHit
): ScopeStructureHit | null {
  const abx = to.x - from.x;
  const aby = to.y - from.y;
  const abz = to.z - from.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (abLenSq < 1e-8) return null;
  const segLen = Math.sqrt(abLenSq);

  let bestT = Infinity;
  let bestKind: 'generator' | 'turret' | 'radar' | 'terminal' = 'generator';
  let bestTeam: Team = 'crimson_talon';
  let bestHpPct = 0;

  const testSphere = (
    cx: number,
    cy: number,
    cz: number,
    rad: number,
    kind: 'generator' | 'turret' | 'radar' | 'terminal',
    team: Team,
    hp: number,
    maxHp: number
  ): void => {
    const ox = from.x - cx;
    const oy = from.y - cy;
    const oz = from.z - cz;
    const b = 2 * (ox * abx + oy * aby + oz * abz);
    const c = ox * ox + oy * oy + oz * oz - rad * rad;
    let t: number;
    if (c <= 0) {
      t = 0;
    } else {
      const disc = b * b - 4 * abLenSq * c;
      if (disc < 0) return;
      const sqrtD = Math.sqrt(disc);
      const t0 = (-b - sqrtD) / (2 * abLenSq);
      const t1 = (-b + sqrtD) / (2 * abLenSq);
      if (t0 >= 0 && t0 <= 1) t = t0;
      else if (t1 >= 0 && t1 <= 1) t = t1;
      else return;
    }
    if (t < bestT) {
      bestT = t;
      bestKind = kind;
      bestTeam = team;
      bestHpPct = Math.round(Math.max(0, Math.min(100, (hp / Math.max(1, maxHp)) * 100)));
    }
  };

  for (let tIdx = 0; tIdx < ALL_TEAMS.length; tIdx++) {
    const team = ALL_TEAMS[tIdx];
    const sys = state.teams[team];
    testSphere(
      sys.generator.pos.x,
      sys.generator.pos.y + 2.2,
      sys.generator.pos.z,
      2.5,
      'generator',
      team,
      sys.generator.health,
      sys.generator.maxHealth
    );
    for (let i = 0; i < sys.turrets.length; i++) {
      const tur = sys.turrets[i];
      testSphere(
        tur.pos.x,
        tur.indoor ? tur.pos.y - 0.35 : tur.pos.y + 1.0,
        tur.pos.z,
        1.8,
        'turret',
        team,
        tur.health,
        tur.maxHealth
      );
    }
    testSphere(
      sys.radar.pos.x,
      sys.radar.pos.y + 1.6,
      sys.radar.pos.z,
      1.8,
      'radar',
      team,
      sys.radar.health,
      sys.radar.maxHealth
    );
    for (let i = 0; i < sys.terminals.length; i++) {
      const term = sys.terminals[i];
      testSphere(
        term.pos.x,
        term.pos.y + 1.1,
        term.pos.z,
        1.5,
        'terminal',
        team,
        term.health,
        term.maxHealth
      );
    }
  }
  if (state.midfieldOutpost.owner) {
    const outTur = state.midfieldOutpost.turret;
    testSphere(
      outTur.pos.x,
      outTur.pos.y + 1.0,
      outTur.pos.z,
      1.8,
      'turret',
      state.midfieldOutpost.owner,
      outTur.health,
      outTur.maxHealth
    );
  }

  if (bestT > 1) return null;
  const px = from.x + abx * bestT;
  const py = from.y + aby * bestT;
  const pz = from.z + abz * bestT;
  if (out) {
    out.t = bestT;
    out.distance = segLen * bestT;
    out.point.x = px;
    out.point.y = py;
    out.point.z = pz;
    out.targetKind = bestKind;
    out.team = bestTeam;
    out.healthPct = bestHpPct;
    return out;
  }
  return {
    t: bestT,
    distance: segLen * bestT,
    point: { x: px, y: py, z: pz },
    targetKind: bestKind,
    team: bestTeam,
    healthPct: bestHpPct,
  };
}

export const REPAIR_PAD_TROOPER_RADIUS = CTF.REPAIR_PAD_RADIUS;
export const REPAIR_PAD_TROOPER_DY = 3.0;
export const REPAIR_PAD_VEHICLE_RADIUS = 5.5;
export const REPAIR_PAD_VEHICLE_DY = 4.5;
export const REPAIR_PAD_VEHICLE_HP_PER_SEC = 32;
export const REPAIR_PAD_ENERGY_PER_SEC = 24;
export const REPAIR_PAD_PROMPT_RADIUS_FOOT = 6.2;
export const REPAIR_PAD_PROMPT_RADIUS_VEHICLE = 7.5;

export interface RepairPadProximityState {
  visible: boolean;
  online: boolean;
  repairing: boolean;
  target: 'trooper' | 'vehicle';
  vehicleName?: string;
}

export function getLocalRepairPadState(
  actor: ActorState,
  map: MapDefinition,
  baseSystems: BaseSystemsState,
  mode: GameModeId,
  vehicles: readonly VehicleState[]
): RepairPadProximityState | null {
  if (!MODE_META[mode].usesBaseSystems || !actor.alive) return null;
  const pad = map.bases[actor.team].repairPad;
  const online = baseSystems.teams[actor.team].generator.online;
  const actorMaxEn =
    actor.maxEnergy > 0
      ? actor.maxEnergy
      : getActorMaxEnergy(actor.armorClass ?? 'medium', actor.pack ?? 'shield');

  if (actor.vehicleId != null) {
    let veh: VehicleState | undefined;
    for (let i = 0; i < vehicles.length; i++) {
      if (vehicles[i].id === actor.vehicleId && vehicles[i].active) {
        veh = vehicles[i];
        break;
      }
    }
    if (!veh || veh.team !== actor.team || veh.health <= 0) return null;
    const dx = veh.pos.x - pad.x;
    const dz = veh.pos.z - pad.z;
    const distSq = dx * dx + dz * dz;
    const dy = Math.abs(veh.pos.y - pad.y);
    if (distSq > REPAIR_PAD_PROMPT_RADIUS_VEHICLE * REPAIR_PAD_PROMPT_RADIUS_VEHICLE || dy > 5.5) {
      return null;
    }
    const inRepairRange =
      distSq <= REPAIR_PAD_VEHICLE_RADIUS * REPAIR_PAD_VEHICLE_RADIUS && dy <= REPAIR_PAD_VEHICLE_DY;
    const needsRepair =
      veh.health < veh.maxHealth - 0.01 ||
      actor.health < actor.maxHealth - 0.01 ||
      actor.energy < actorMaxEn - 0.01;
    return {
      visible: true,
      online,
      repairing: online && inRepairRange && needsRepair,
      target: 'vehicle',
      vehicleName: VEHICLE_CONFIGS[veh.kind].name.toUpperCase(),
    };
  }

  const dx = actor.pos.x - pad.x;
  const dz = actor.pos.z - pad.z;
  const distSq = dx * dx + dz * dz;
  const dy = Math.abs(actor.pos.y - pad.y);
  if (distSq > REPAIR_PAD_PROMPT_RADIUS_FOOT * REPAIR_PAD_PROMPT_RADIUS_FOOT || dy > 3.5) {
    return null;
  }
  const inRepairRange =
    distSq <= REPAIR_PAD_TROOPER_RADIUS * REPAIR_PAD_TROOPER_RADIUS && dy <= REPAIR_PAD_TROOPER_DY;
  const needsRepair =
    actor.health < actor.maxHealth - 0.01 || actor.energy < actorMaxEn - 0.01;
  return {
    visible: true,
    online,
    repairing: online && inRepairRange && needsRepair,
    target: 'trooper',
  };
}
