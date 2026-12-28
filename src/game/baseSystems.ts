import {
  CTF,
  getActorMaxAmmo,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  REPAIR_KIT,
  WEAPON_ORDER,
} from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { MODE_META, type CombatRulesContext } from './modes';
import { isColliderSolidForTeam } from './physics';
import type {
  ActiveForceFields,
  ActorState,
  BeaconState,
  DeployableState,
  GameModeId,
  ProjectileState,
  Team,
  Vec3,
  WorldColliders,
} from './types';
import { segmentBoxHit, type StructureDamageHooks, type StructureHitResult, type WeaponEvent } from './weapons';

const ALL_TEAMS: readonly Team[] = ['crimson_talon', 'azure_spire'];

export const GENERATOR_MAX_HP = 500;
export const GENERATOR_ONLINE_THRESHOLD = 250;
export const GENERATOR_BACKUP_DELAY_SEC = 75.0;
export const GENERATOR_BACKUP_REPAIR_RATE = 25.0;

export const TURRET_MAX_HP = 220;
export const TURRET_RANGE = 115.0;
export const INDOOR_TURRET_RANGE = 34.0;
export const TURRET_TURN_RATE = 2.6;
export const TURRET_FIRE_COOLDOWN = 0.65;
export const TURRET_BOLT_SPEED = 95.0;
export const TURRET_BOLT_DAMAGE = 16;

export const RADAR_MAX_HP = 180;
export const RADAR_RANGE_ONLINE = 520;
export const RADAR_RANGE_OFFLINE = 220;

export const TERMINAL_MAX_HP = 220;
export const TERMINAL_ONLINE_THRESHOLD = 110;
export const TERMINAL_HORIZ_RADIUS = 3.8;
export const TERMINAL_VERT_TOLERANCE = 2.5;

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

export interface TeamBaseSystems {
  team: Team;
  generator: GeneratorState;
  turrets: [TurretState, TurretState, TurretState];
  radar: RadarState;
  terminals: [InventoryTerminalState, InventoryTerminalState];
}

export interface BaseSystemsState {
  teams: Record<Team, TeamBaseSystems>;
  midfieldTerminal: InventoryTerminalState;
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
        pos: cloneVec(cfg.turrets[0]),
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: true,
        destroyed: false,
        yaw: defaultYaw,
        pitch: -0.05,
        cooldown: 0,
        targetId: null,
      },
      {
        id: `${team}_turret_1`,
        team,
        index: 1,
        pos: cloneVec(cfg.turrets[1]),
        health: TURRET_MAX_HP,
        maxHealth: TURRET_MAX_HP,
        online: true,
        destroyed: false,
        yaw: defaultYaw,
        pitch: -0.05,
        cooldown: 0,
        targetId: null,
      },
      {
        id: `${team}_turret_2`,
        team,
        index: 2,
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
        range: INDOOR_TURRET_RANGE,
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
  };
}

export function createBaseSystemsState(map: MapDefinition = DEFAULT_MAP): BaseSystemsState {
  return {
    teams: {
      crimson_talon: createTeamSystems('crimson_talon', map),
      azure_spire: createTeamSystems('azure_spire', map),
    },
    midfieldTerminal: {
      id: 'midfield_terminal',
      team: 'neutral',
      pos: cloneVec(map.midfieldStation),
      powered: true,
      health: TERMINAL_MAX_HP,
      maxHealth: TERMINAL_MAX_HP,
      destroyed: false,
    },
  };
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
  }
  state.midfieldTerminal.powered = true;
  state.midfieldTerminal.destroyed = false;
}

export function getTeamRadarRange(state: BaseSystemsState, team: Team): number {
  return state.teams[team].radar.online ? RADAR_RANGE_ONLINE : RADAR_RANGE_OFFLINE;
}

export function findActorTerminal(
  state: BaseSystemsState,
  actor: ActorState,
  deployables?: readonly DeployableState[],
  allowAnyTeamTerminals = false
): { terminal: InventoryTerminalState; powered: boolean } | null {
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

export function repairTurret(
  state: BaseSystemsState,
  turret: TurretState,
  amount: number,
  repairerId: string | null,
  events: BaseSystemEvent[]
): boolean {
  if (amount <= 0 || turret.health >= turret.maxHealth) return false;
  const sys = state.teams[turret.team];
  const wasDestroyed = turret.destroyed;
  turret.health = Math.min(turret.maxHealth, turret.health + amount);
  if (wasDestroyed && turret.health >= TURRET_ONLINE_THRESHOLD) {
    turret.destroyed = false;
    turret.online = sys.generator.online;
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

function hasLineOfSight(
  from: Vec3,
  to: Vec3,
  colliders: WorldColliders,
  team?: Team,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1.0) return true;

  const steps = Math.max(4, Math.min(18, Math.ceil(dist / 2.2)));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    if (y <= map.getHeight(x, z) + 0.25) return false;
    for (let b = 0; b < colliders.boxes.length; b++) {
      const box = colliders.boxes[b];
      if (!isColliderSolidForTeam(box, team, activeForceFields)) continue;
      if (
        x >= box.minX &&
        x <= box.maxX &&
        y >= box.minY &&
        y <= box.maxY &&
        z >= box.minZ &&
        z <= box.maxZ
      ) {
        return false;
      }
    }
  }
  return true;
}

export interface TacticalHooksExtra {
  colliders?: WorldColliders;
  deployables?: DeployableState[];
  beacons?: BeaconState[];
  weaponEvents?: WeaponEvent[];
  checkMineShot?: StructureDamageHooks['checkMineShot'];
  getBeaconDamageMult?: StructureDamageHooks['getBeaconDamageMult'];
  mode?: GameModeId;
}

export function createStructureDamageHooks(
  state: BaseSystemsState,
  baseEvents: BaseSystemEvent[],
  extra?: TacticalHooksExtra
): StructureDamageHooks {
  const usesBase = extra?.mode ? MODE_META[extra.mode].usesBaseSystems : true;
  return {
    onExplosion: (pos, radius, baseDamage, structureMult, attackerId, attackerTeam) => {
      const colliders = extra?.colliders;
      const activeFF = colliders ? getActiveForceFields(state, extra?.mode) : undefined;
      const hasClearBlastLos = (targetX: number, targetY: number, targetZ: number): boolean => {
        if (!colliders) return true;
        const dx = targetX - pos.x;
        const dy = targetY - pos.y;
        const dz = targetZ - pos.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 0.12) return true;
        const inv = 0.08 / dist;
        const nudgedFrom: Vec3 = {
          x: pos.x + dx * inv,
          y: pos.y + dy * inv,
          z: pos.z + dz * inv,
        };
        return (
          segmentBoxHit(
            nudgedFrom,
            { x: targetX, y: targetY, z: targetZ },
            colliders,
            attackerTeam,
            activeFF
          ) === null
        );
      };

      const teamIds: Team[] = usesBase ? ['crimson_talon', 'azure_spire'] : [];
      for (let t = 0; t < teamIds.length; t++) {
        const team = teamIds[t];
        if (team === attackerTeam) continue; // No friendly fire on own base structures
        const sys = state.teams[team];

        // Generator
        const genCenterY = sys.generator.pos.y + 2.2;
        const gDist = Math.hypot(
          pos.x - sys.generator.pos.x,
          pos.y - genCenterY,
          pos.z - sys.generator.pos.z
        );
        if (gDist < radius + 2.6 && hasClearBlastLos(sys.generator.pos.x, genCenterY, sys.generator.pos.z)) {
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
          if (tDist < radius + 1.9 && hasClearBlastLos(tur.pos.x, turCenterY, tur.pos.z)) {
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
        if (rDist < radius + 1.9 && hasClearBlastLos(sys.radar.pos.x, sys.radar.pos.y + 1.6, sys.radar.pos.z)) {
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
          if (termDist < radius + 1.6 && hasClearBlastLos(term.pos.x, term.pos.y + 1.1, term.pos.z)) {
            const falloff = Math.max(0.25, 1 - Math.max(0, termDist - 1.6) / Math.max(1, radius));
            damageTerminal(state, term, baseDamage * structureMult * falloff, attackerId, baseEvents);
          }
        }
      }
      if (extra?.deployables) {
        for (let i = 0; i < extra.deployables.length; i++) {
          const dep = extra.deployables[i];
          if (!dep.active || dep.health <= 0 || dep.team === attackerTeam) continue;
          const dDist = Math.hypot(pos.x - dep.pos.x, pos.y - (dep.pos.y + 0.9), pos.z - dep.pos.z);
          if (dDist < radius + 1.4 && hasClearBlastLos(dep.pos.x, dep.pos.y + 0.9, dep.pos.z)) {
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

      let best: StructureHitResult | null = null;
      const teamIds: Team[] = usesBase ? ['crimson_talon', 'azure_spire'] : [];
      for (let t = 0; t < teamIds.length; t++) {
        const team = teamIds[t];
        if (team === attackerTeam) continue;
        const sys = state.teams[team];

        if (sys.generator.health > 0) {
          const gHit = hitSphere(sys.generator.pos.x, sys.generator.pos.y + 2.2, sys.generator.pos.z, 2.5);
          if (gHit && (!best || gHit.t < best.t)) {
            best = { ...gHit, targetKind: 'generator', team };
          }
        }
        for (let i = 0; i < sys.turrets.length; i++) {
          const tur = sys.turrets[i];
          if (tur.health <= 0) continue;
          const turCenterY = tur.indoor ? tur.pos.y - 0.35 : tur.pos.y + 1.0;
          const tHit = hitSphere(tur.pos.x, turCenterY, tur.pos.z, 1.8);
          if (tHit && (!best || tHit.t < best.t)) {
            best = { ...tHit, targetKind: 'turret', team, turretIndex: i };
          }
        }
        if (sys.radar.health > 0) {
          const rHit = hitSphere(sys.radar.pos.x, sys.radar.pos.y + 1.6, sys.radar.pos.z, 1.8);
          if (rHit && (!best || rHit.t < best.t)) {
            best = { ...rHit, targetKind: 'radar', team };
          }
        }
        for (let i = 0; i < sys.terminals.length; i++) {
          const term = sys.terminals[i];
          if (term.health <= 0) continue;
          const termHit = hitSphere(term.pos.x, term.pos.y + 1.1, term.pos.z, 1.5);
          if (termHit && (!best || termHit.t < best.t)) {
            best = { ...termHit, targetKind: 'terminal', team, terminalIndex: i };
          }
        }
      }
      if (extra?.deployables) {
        for (let i = 0; i < extra.deployables.length; i++) {
          const dep = extra.deployables[i];
          if (!dep.active || dep.health <= 0 || dep.team === attackerTeam) continue;
          const dHit = hitSphere(dep.pos.x, dep.pos.y + 0.9, dep.pos.z, 1.25);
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
      } else if (hit.targetKind === 'radar') {
        damageRadar(state, hit.team, damage, attackerId, baseEvents);
      } else if (hit.targetKind === 'terminal' && hit.terminalIndex !== undefined) {
        const term = state.teams[hit.team].terminals[hit.terminalIndex];
        if (term) damageTerminal(state, term, damage, attackerId, baseEvents);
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

      // Priority 2: Turrets
      for (let i = 0; i < sys.turrets.length; i++) {
        const tur = sys.turrets[i];
        const yOff = tur.indoor ? -0.35 : 1.0;
        if (tur.health < tur.maxHealth && checkTarget(tur.pos, yOff)) {
          repairTurret(state, tur, healAmount, actor.id, baseEvents);
          return { x: tur.pos.x, y: tur.pos.y + yOff, z: tur.pos.z };
        }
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
  };
}

/**
 * Steps base generators (anti-deadlock emergency backup), articulated watchtower
 * auto-turrets, radar power state, and Inventory Terminal repair/refill.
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
  rules?: CombatRulesContext
): BaseSystemEvent[] {
  const baseEvents: BaseSystemEvent[] = [];
  const teamIds: Team[] = ['crimson_talon', 'azure_spire'];

  // 1. Step generators (emergency backup anti-deadlock) + sync power flags
  for (let t = 0; t < teamIds.length; t++) {
    const team = teamIds[t];
    const gen = state.teams[team].generator;
    if (!gen.online) {
      if (gen.backupTimer > 0) {
        gen.backupTimer = Math.max(0, gen.backupTimer - dt);
      } else {
        repairGenerator(state, team, GENERATOR_BACKUP_REPAIR_RATE * dt, null, baseEvents);
      }
    }
  }
  syncBasePowerFlags(state);

  // 2. Step Inventory Terminals & Powered Remote Inv Stations (repair + ammo/grenade/mine/beacon/kit refill)
  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    actor.atTerminal = false;
    actor.atTerminalPowered = false;
    if (!actor.alive) continue;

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

  // 3. Step Watchtower & Indoor Gen-Room Auto-Defense Turrets
  if (rules?.mode && !MODE_META[rules.mode].usesBaseSystems) {
    return baseEvents;
  }
  const activeFF = getActiveForceFields(state, rules?.mode);
  for (let t = 0; t < teamIds.length; t++) {
    const team = teamIds[t];
    const sys = state.teams[team];
    for (let i = 0; i < sys.turrets.length; i++) {
      const tur = sys.turrets[i];
      if (tur.cooldown > 0) tur.cooldown = Math.max(0, tur.cooldown - dt);
      if (!tur.online) {
        tur.targetId = null;
        continue;
      }
      if (pilotedTurretIds && pilotedTurretIds.has(tur.id)) {
        continue;
      }

      const muzzleOrigin: Vec3 = {
        x: tur.pos.x,
        y: tur.pos.y + (tur.indoor ? -0.45 : 1.35),
        z: tur.pos.z,
      };
      const turretRange = tur.range ?? (tur.indoor ? INDOOR_TURRET_RANGE : TURRET_RANGE);

      // Pick closest visible alive enemy within range
      let bestTarget: ActorState | null = null;
      let bestDist = turretRange;
      for (let a = 0; a < actors.length; a++) {
        const enemy = actors[a];
        if (!enemy.alive || enemy.team === team) continue;
        const targetPos: Vec3 = { x: enemy.pos.x, y: enemy.pos.y + 1.1, z: enemy.pos.z };
        const dist = Math.hypot(
          targetPos.x - muzzleOrigin.x,
          targetPos.y - muzzleOrigin.y,
          targetPos.z - muzzleOrigin.z
        );
        if (dist >= bestDist) continue;
        if (!hasLineOfSight(muzzleOrigin, targetPos, colliders, team, activeFF, map)) continue;
        bestDist = dist;
        bestTarget = enemy;
      }

      if (!bestTarget) {
        tur.targetId = null;
        continue;
      }

      tur.targetId = bestTarget.id;
      const tFlight = Math.min(1.2, bestDist / TURRET_BOLT_SPEED);
      const leadX = bestTarget.pos.x + bestTarget.vel.x * tFlight * 0.65;
      const leadY = bestTarget.pos.y + 1.1 + bestTarget.vel.y * tFlight * 0.55;
      const leadZ = bestTarget.pos.z + bestTarget.vel.z * tFlight * 0.65;

      const dx = leadX - muzzleOrigin.x;
      const dy = leadY - muzzleOrigin.y;
      const dz = leadZ - muzzleOrigin.z;
      const horiz = Math.hypot(dx, dz) || 0.001;

      const desiredYaw = Math.atan2(-dx, -dz);
      const desiredPitch = Math.max(-0.85, Math.min(0.85, Math.atan2(dy, horiz)));

      const yawDiff = wrapAngle(desiredYaw - tur.yaw);
      const maxTurn = TURRET_TURN_RATE * dt;
      tur.yaw = wrapAngle(tur.yaw + Math.max(-maxTurn, Math.min(maxTurn, yawDiff)));
      const pitchDiff = desiredPitch - tur.pitch;
      tur.pitch += Math.max(-maxTurn, Math.min(maxTurn, pitchDiff));

      if (tur.cooldown <= 0 && Math.abs(yawDiff) < 0.22 && Math.abs(pitchDiff) < 0.22) {
        const cosP = Math.cos(tur.pitch);
        const fx = -Math.sin(tur.yaw) * cosP;
        const fy = Math.sin(tur.pitch);
        const fz = -Math.cos(tur.yaw) * cosP;
        const barrelLead = tur.indoor ? 1.35 : 2.1;
        const spawnPos: Vec3 = {
          x: muzzleOrigin.x + fx * barrelLead,
          y: muzzleOrigin.y + fy * barrelLead,
          z: muzzleOrigin.z + fz * barrelLead,
        };
        const vel: Vec3 = {
          x: fx * TURRET_BOLT_SPEED,
          y: fy * TURRET_BOLT_SPEED,
          z: fz * TURRET_BOLT_SPEED,
        };
        projectiles.push({
          id: nextProjId.value++,
          weapon: 'plasma',
          fromTurret: true,
          ownerId: tur.id,
          team,
          pos: { ...spawnPos },
          prevPos: { ...spawnPos },
          vel,
          age: 0,
          maxAge: 1.45,
          bouncesLeft: 0,
          active: true,
        });
        tur.cooldown = TURRET_FIRE_COOLDOWN;
        weaponEvents.push({
          type: 'fire',
          weapon: 'plasma',
          pos: spawnPos,
          shooterId: tur.id,
          vel,
          shooterPos: muzzleOrigin,
        });
      }
    }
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

/**
 * Pure segment raycast against BOTH teams' base structures (generators, turrets, radar sensors)
 * for tactical optical scope rangefinding. Writes into an optional caller-owned output object
 * to avoid per-frame allocations.
 */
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
