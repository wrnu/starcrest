import {
  canActorSwapLoadout,
  createBaseSystemsState,
  createStructureDamageHooks,
  findActorTerminal,
  getActiveForceFields,
  stepBaseSystems,
  TURRET_BOLT_DAMAGE,
  TURRET_BOLT_SPEED,
  TURRET_FIRE_COOLDOWN,
  type BaseSystemEvent,
  type BaseSystemsState,
} from './baseSystems';
import { createSingleBot, computeBotInput, BOT_ROSTERS } from './bots';
import {
  applyArmorClassToActor,
  ARMOR_CLASSES,
  BASES,
  createBaseColliders,
  createDefaultAmmo,
  CTF,
  DEATH_DROPS,
  getActorMaxAmmo,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  isEnergyOnlyWeapon,
  MAP,
  PACKS,
  PHYSICS,
  REPAIR_KIT,
  sanitizeLoadoutWeapons,
  WEAPON_ORDER,
} from './config';
import {
  concussFlagForActor,
  createCtfState,
  dropFlagForActor,
  getEnemyTeam,
  passFlagForActor,
  stepCtf,
  type CtfEvent,
  type CtfState,
} from './ctf';
import {
  BEACON,
  checkMineShotDetonation,
  DEPLOYABLES,
  isActorTaggedByBeacon,
  packToDeployableKind,
  stepBeacons,
  stepDeployables,
  stepMines,
  tryDeployPack,
  tryPlaceBeacon,
  tryThrowMine,
} from './deployables';
import {
  computeCraterDamage,
  createPhysicsStepResult,
  getLookDirection,
  sampleSupportSurface,
  stepActorPhysics,
} from './physics';
import { getHeight } from './terrain';
import type {
  ActorState,
  ArmorClassId,
  BeaconState,
  BotRole,
  DeployableState,
  DroppedPackState,
  MineState,
  MoveInput,
  PackId,
  PaintedTargetState,
  PlayerCommand,
  ProjectileState,
  QuickCommKey,
  Team,
  TeamOrderKind,
  TeamOrderState,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';
import {
  stepActorPack,
  stepElfBeam,
  stepPaintedTargets,
  stepProjectiles,
  stepTargeterBeam,
  tryFireWeapon,
  tryThrowBeltGrenade,
  updateWeaponCooldowns,
  type RewoundActorPose,
  type WeaponEvent,
} from './weapons';

export interface MatchSimConfig {
  seed?: number;
  teamSize?: number; // default 5
  botBackfill?: boolean; // default true; false for Private "No Bots" duels
}

export const QUICK_COMMS: Record<QuickCommKey, { text: string; lineId: string }> = {
  S: { text: 'Scrap!', lineId: 'quick_comms_01' },
  C: { text: 'I have the flag—cover me!', lineId: 'quick_comms_02' },
  D: { text: 'Defend our flag!', lineId: 'quick_comms_03' },
  G: { text: 'Repair our generator!', lineId: 'quick_comms_07' },
  A: { text: 'Attack their base!', lineId: 'quick_comms_05' },
  F: { text: 'Flag is loose—grab it!', lineId: 'quick_comms_08' },
  T: { text: 'Thanks—owe you one!', lineId: 'quick_comms_04' },
  H: { text: 'Need cover, coming in hot!', lineId: 'quick_comms_06' },
  R: { text: 'Attack their generator!', lineId: 'quick_comms_05' },
  E: { text: 'Cover our flag carrier!', lineId: 'quick_comms_06' },
};

export const QUICK_COMM_KEYS: readonly QuickCommKey[] = [
  'S',
  'C',
  'D',
  'G',
  'A',
  'F',
  'T',
  'H',
  'R',
  'E',
];

export const QUICK_COMM_COOLDOWN_SEC = 2.0;
export const TEAM_ORDER_DURATION_SEC = 22.0;
export const MAX_SERVER_SPAWN_LEAD_SEC = 0.06;
export const POSE_HISTORY_CAPACITY = 24;
export const MAX_HITSCAN_REWIND_SEC = 0.20;
export const HITSCAN_INTERP_BUFFER_SEC = 0.05;

interface PoseHistorySlot {
  tick: number;
  timeSec: number;
  poses: Map<string, RewoundActorPose>;
}

export type SimEvent =
  | { id: number; tick: number; kind: 'weapon'; event: WeaponEvent }
  | { id: number; tick: number; kind: 'ctf'; event: CtfEvent }
  | { id: number; tick: number; kind: 'base'; event: BaseSystemEvent }
  | {
      id: number;
      tick: number;
      kind: 'comms';
      actorId: string;
      actorName: string;
      team: Team;
      role: BotRole | 'player';
      key: QuickCommKey;
      lineId: string;
      text: string;
      pos: Vec3;
    }
  | {
      id: number;
      tick: number;
      kind: 'team_order';
      team: Team;
      order: TeamOrderState | null;
      issuerName: string;
    }
  | {
      id: number;
      tick: number;
      kind: 'roster';
      action: 'join' | 'leave' | 'team_switch';
      actorId: string;
      actorName: string;
      team: Team;
    };

export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isValidWeapon(w: unknown): w is WeaponId {
  return (
    w === 'discus' ||
    w === 'chaingun' ||
    w === 'grenade' ||
    w === 'laser' ||
    w === 'mortar' ||
    w === 'plasma' ||
    w === 'elf' ||
    w === 'blaster' ||
    w === 'targeter'
  );
}

function createEmptyPaintedTarget(team: Team): PaintedTargetState {
  return {
    team,
    painterId: '',
    pos: { x: 0, y: 0, z: 0 },
    active: false,
    timer: 0,
  };
}

export class MatchSimulation {
  readonly colliders: WorldColliders;
  readonly config: Required<MatchSimConfig>;
  tick = 0;
  actors: ActorState[] = [];
  projectiles: ProjectileState[] = [];
  droppedPacks: DroppedPackState[] = [];
  mines: MineState[] = [];
  beacons: BeaconState[] = [];
  deployables: DeployableState[] = [];
  paintedTargets: Record<Team, PaintedTargetState> = {
    crimson_talon: createEmptyPaintedTarget('crimson_talon'),
    azure_spire: createEmptyPaintedTarget('azure_spire'),
  };
  teamOrders: Record<Team, TeamOrderState | null> = {
    crimson_talon: null,
    azure_spire: null,
  };
  ctf: CtfState;
  baseSystems: BaseSystemsState;

  private rng: () => number;
  private nextProjId = { value: 1 };
  private nextDropId = { value: 1 };
  private nextMineId = { value: 1 };
  private nextBeaconId = { value: 1 };
  private nextDeployId = { value: 1 };
  private nextEventId = 1;
  private spawnCounter = 0;
  private pendingEvents: SimEvent[] = [];
  private readonly lastCommTimeSec = new Map<string, number>();
  private readonly scratchPhysicsResult = createPhysicsStepResult();
  private readonly pilotedTurretScratch = new Set<string>();
  private readonly preStepHpByActor = new Map<string, number>();
  private readonly poseHistory: PoseHistorySlot[] = Array.from(
    { length: POSE_HISTORY_CAPACITY },
    () => ({ tick: 0, timeSec: 0, poses: new Map<string, RewoundActorPose>() })
  );
  private poseHistoryHead = 0;
  private poseHistoryCount = 0;
  private readonly scratchRewoundPoses = new Map<string, RewoundActorPose>();

  constructor(config: MatchSimConfig = {}) {
    this.colliders = createBaseColliders();
    this.config = {
      seed: config.seed ?? 1337,
      teamSize: Math.max(1, Math.min(8, Math.floor(config.teamSize ?? 5))),
      botBackfill: config.botBackfill ?? true,
    };
    this.rng = createRng(this.config.seed);
    this.ctf = createCtfState();
    this.baseSystems = createBaseSystemsState();
    this.reset(this.config.seed);
  }

  reset(seed?: number): void {
    const nextSeed = seed !== undefined ? seed : this.config.seed;
    this.config.seed = nextSeed;
    this.rng = createRng(nextSeed);
    this.tick = 0;
    this.nextProjId.value = 1;
    this.nextDropId.value = 1;
    this.nextMineId.value = 1;
    this.nextBeaconId.value = 1;
    this.nextDeployId.value = 1;
    this.spawnCounter = 0;
    this.projectiles = [];
    this.droppedPacks = [];
    this.mines = [];
    this.beacons = [];
    this.deployables = [];
    this.paintedTargets = {
      crimson_talon: createEmptyPaintedTarget('crimson_talon'),
      azure_spire: createEmptyPaintedTarget('azure_spire'),
    };
    this.teamOrders = {
      crimson_talon: null,
      azure_spire: null,
    };
    this.ctf = createCtfState();
    this.baseSystems = createBaseSystemsState();
    this.pendingEvents = [];
    this.lastCommTimeSec.clear();
    this.actors = [];

    if (this.config.botBackfill) {
      const existingIds = new Set<string>();
      const teams: Team[] = ['crimson_talon', 'azure_spire'];
      for (const team of teams) {
        for (let i = 0; i < this.config.teamSize; i++) {
          const bot = createSingleBot(team, i, existingIds);
          existingIds.add(bot.id);
          this.actors.push(bot);
        }
      }
    }

    this.poseHistoryHead = 0;
    this.poseHistoryCount = 0;
    for (let i = 0; i < POSE_HISTORY_CAPACITY; i++) {
      this.poseHistory[i].tick = 0;
      this.poseHistory[i].timeSec = 0;
      this.poseHistory[i].poses.clear();
    }
    this.recordPoseHistory();
  }

  private recordPoseHistory(): void {
    const slot = this.poseHistory[this.poseHistoryHead];
    slot.tick = this.tick;
    slot.timeSec = this.tick * PHYSICS.FIXED_DT;

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      let entry = slot.poses.get(a.id);
      if (!entry) {
        entry = { x: a.pos.x, y: a.pos.y, z: a.pos.z, alive: a.alive, grounded: a.grounded };
        slot.poses.set(a.id, entry);
      } else {
        entry.x = a.pos.x;
        entry.y = a.pos.y;
        entry.z = a.pos.z;
        entry.alive = a.alive;
        entry.grounded = a.grounded;
      }
    }
    if (slot.poses.size > this.actors.length) {
      for (const key of slot.poses.keys()) {
        if (!this.getActorById(key)) {
          slot.poses.delete(key);
        }
      }
    }

    this.poseHistoryHead = (this.poseHistoryHead + 1) % POSE_HISTORY_CAPACITY;
    if (this.poseHistoryCount < POSE_HISTORY_CAPACITY) {
      this.poseHistoryCount += 1;
    }
  }

  sampleRewoundPoses(rewindSec: number, out: Map<string, RewoundActorPose>): boolean {
    if (this.poseHistoryCount <= 0) return false;
    const clampedRewind = Number.isFinite(rewindSec)
      ? clamp(rewindSec, 0, MAX_HITSCAN_REWIND_SEC)
      : 0;
    const latestIdx = (this.poseHistoryHead - 1 + POSE_HISTORY_CAPACITY) % POSE_HISTORY_CAPACITY;
    const latest = this.poseHistory[latestIdx];
    const currentTime = Math.max(latest.timeSec, this.tick * PHYSICS.FIXED_DT);
    const targetTime = currentTime - clampedRewind;

    let s0 = latest;
    let s1 = latest;
    for (let stepBack = 1; stepBack < this.poseHistoryCount; stepBack++) {
      const idx = (latestIdx - stepBack + POSE_HISTORY_CAPACITY) % POSE_HISTORY_CAPACITY;
      const cand = this.poseHistory[idx];
      s0 = cand;
      if (cand.timeSec <= targetTime) {
        break;
      }
      s1 = cand;
    }

    const span = s1.timeSec - s0.timeSec;
    const alpha = span > 1e-6 ? clamp((targetTime - s0.timeSec) / span, 0, 1) : 1;

    for (const key of out.keys()) {
      if (!s1.poses.has(key) && !s0.poses.has(key)) {
        out.delete(key);
      }
    }

    const writePose = (
      id: string,
      x: number,
      y: number,
      z: number,
      alive: boolean,
      grounded: boolean
    ): void => {
      let dst = out.get(id);
      if (!dst) {
        dst = { x, y, z, alive, grounded };
        out.set(id, dst);
      } else {
        dst.x = x;
        dst.y = y;
        dst.z = z;
        dst.alive = alive;
        dst.grounded = grounded;
      }
    };

    for (const [id, p1] of s1.poses) {
      const p0 = s0.poses.get(id);
      if (p0 && p0.alive && p1.alive) {
        writePose(
          id,
          p0.x + (p1.x - p0.x) * alpha,
          p0.y + (p1.y - p0.y) * alpha,
          p0.z + (p1.z - p0.z) * alpha,
          true,
          alpha < 0.5 ? p0.grounded : p1.grounded
        );
      } else if (p0 && alpha < 0.5) {
        writePose(id, p0.x, p0.y, p0.z, p0.alive, p0.grounded);
      } else {
        writePose(id, p1.x, p1.y, p1.z, p1.alive, p1.grounded);
      }
    }
    return true;
  }

  resetForRematch(seed?: number): void {
    const humans = this.actors
      .filter((a) => a.controller === 'human')
      .map((a) => ({
        id: a.id,
        name: a.name,
        team: a.team,
        isPlayer: a.isPlayer,
        armorClass: a.armorClass,
        pack: a.pack,
        loadoutSlots: [...a.loadoutSlots],
      }));

    this.reset(seed);
    for (const h of humans) {
      const created = this.addHumanPlayer(h.id, h.name, h.team);
      created.isPlayer = h.isPlayer;
      applyArmorClassToActor(created, h.armorClass, h.pack, h.loadoutSlots);
    }
    this.pendingEvents = [];
  }

  private nextEventBase(): { id: number; tick: number } {
    return { id: this.nextEventId++, tick: this.tick };
  }

  private countTeamActors(team: Team, controller?: 'human' | 'bot'): number {
    let n = 0;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (a.team !== team) continue;
      if (controller && a.controller !== controller) continue;
      n++;
    }
    return n;
  }

  private chooseJoinTeam(preferredTeam?: Team): Team | null {
    const maxPerTeam = this.config.teamSize;
    if (preferredTeam) {
      if (this.countTeamActors(preferredTeam, 'human') < maxPerTeam) {
        return preferredTeam;
      }
      const other = getEnemyTeam(preferredTeam);
      if (this.countTeamActors(other, 'human') < maxPerTeam) {
        return other;
      }
      return null;
    }

    const ctHumans = this.countTeamActors('crimson_talon', 'human');
    const asHumans = this.countTeamActors('azure_spire', 'human');
    if (ctHumans >= maxPerTeam && asHumans >= maxPerTeam) return null;
    if (ctHumans < asHumans) return 'crimson_talon';
    if (asHumans < ctHumans) return 'azure_spire';

    const ctTotal = this.countTeamActors('crimson_talon');
    const asTotal = this.countTeamActors('azure_spire');
    if (asTotal < ctTotal) return 'azure_spire';
    return 'crimson_talon';
  }

  private createHumanActor(id: string, name: string, team: Team): ActorState {
    const spawns = BASES[team].spawns;
    const sp = spawns[this.spawnCounter++ % spawns.length];
    const gy = getHeight(sp.x, sp.z);
    const cls = ARMOR_CLASSES.medium;
    const maxEnergy = getActorMaxEnergy(cls.id, cls.defaultPack);
    return {
      id,
      name,
      team,
      controller: 'human',
      isPlayer: id === 'player',
      role: 'capper',
      armorClass: cls.id,
      pack: cls.defaultPack,
      packActive: false,
      packCooldown: 0,
      maxEnergy,
      beltGrenades: getActorMaxBeltGrenades(cls.id, cls.defaultPack),
      beltGrenadeCooldown: 0,
      repairKits: REPAIR_KIT.MAX_KITS,
      repairKitTimer: 0,
      mines: getActorMaxMines(cls.defaultPack),
      mineCooldown: 0,
      beacons: 3,
      beaconCooldown: 0,
      controlledTurretId: null,
      loadoutSlots: [...cls.defaultWeapons],
      pos: { x: sp.x, y: Math.max(sp.y, gy), z: sp.z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: team === 'crimson_talon' ? 0 : Math.PI,
      pitch: -0.05,
      grounded: true,
      skiing: false,
      jetting: false,
      jumpBufferTimer: 0,
      coyoteTimer: 0,
      skiPulseTimer: 0,
      skiChainTimer: 0,
      skiChain: 0,
      energy: maxEnergy,
      jetRechargeTimer: 0,
      health: cls.maxHealth,
      maxHealth: cls.maxHealth,
      alive: true,
      respawnTimer: 0,
      weapon: cls.defaultWeapons[0],
      weaponCooldown: 0,
      chaingunSpin: 0,
      ammo: createDefaultAmmo(cls.defaultPack),
      kills: 0,
      deaths: 0,
      caps: 0,
      outOfBounds: false,
      botTimer: 0,
      botWaypointIndex: 0,
    };
  }

  private removeOneBotFromTeam(team: Team): boolean {
    const enemyFlag = this.ctf.flags[getEnemyTeam(team)];
    let victimIdx = -1;
    for (let i = this.actors.length - 1; i >= 0; i--) {
      const a = this.actors[i];
      if (a.team !== team || a.controller !== 'bot') continue;
      if (enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === a.id) {
        if (victimIdx === -1) victimIdx = i;
        continue;
      }
      victimIdx = i;
      break;
    }
    if (victimIdx === -1) return false;

    const bot = this.actors[victimIdx];
    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(this.ctf, bot, dropEvents, this.colliders);
    for (let i = 0; i < dropEvents.length; i++) {
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: dropEvents[i],
      });
    }
    this.actors.splice(victimIdx, 1);
    return true;
  }

  private addReplacementBotToTeam(team: Team): ActorState {
    const existingIds = new Set(this.actors.map((a) => a.id));
    const existingNames = new Set(
      this.actors.filter((a) => a.team === team && a.controller === 'bot').map((a) => a.name)
    );
    const roster = BOT_ROSTERS[team];
    let slotIndex = 0;
    for (let i = 0; i < roster.length; i++) {
      if (!existingNames.has(roster[i].name)) {
        slotIndex = i;
        break;
      }
    }
    const bot = createSingleBot(team, slotIndex, existingIds);
    this.actors.push(bot);
    return bot;
  }

  addHumanPlayer(id: string, name: string, preferredTeam?: Team): ActorState {
    const existing = this.actors.find((a) => a.id === id);
    if (existing) return existing;

    const team = this.chooseJoinTeam(preferredTeam);
    if (!team) {
      throw new Error('Room is full');
    }

    if (this.config.botBackfill && this.countTeamActors(team) >= this.config.teamSize) {
      this.removeOneBotFromTeam(team);
    }

    const actor = this.createHumanActor(id, name, team);
    this.actors.unshift(actor);
    this.pendingEvents.push({
      ...this.nextEventBase(),
      kind: 'roster',
      action: 'join',
      actorId: actor.id,
      actorName: actor.name,
      team: actor.team,
    });
    return actor;
  }

  removeHumanPlayer(id: string): boolean {
    const idx = this.actors.findIndex((a) => a.id === id && a.controller === 'human');
    if (idx === -1) return false;
    const actor = this.actors[idx];
    actor.controlledTurretId = null;

    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(this.ctf, actor, dropEvents, this.colliders);
    for (let i = 0; i < dropEvents.length; i++) {
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: dropEvents[i],
      });
    }

    this.actors.splice(idx, 1);
    this.lastCommTimeSec.delete(id);

    if (this.config.botBackfill) {
      while (this.countTeamActors(actor.team) < this.config.teamSize) {
        this.addReplacementBotToTeam(actor.team);
      }
    }

    this.pendingEvents.push({
      ...this.nextEventBase(),
      kind: 'roster',
      action: 'leave',
      actorId: actor.id,
      actorName: actor.name,
      team: actor.team,
    });
    return true;
  }

  switchTeam(id: string, targetTeam: Team): { ok: boolean; reason?: string } {
    const actor = this.actors.find((a) => a.id === id && a.controller === 'human');
    if (!actor) return { ok: false, reason: 'Player not found' };
    if (actor.team === targetTeam) return { ok: false, reason: 'Already on that team' };

    const oldTeam = actor.team;
    const targetHumans = this.countTeamActors(targetTeam, 'human');
    const otherHumans = this.countTeamActors(oldTeam, 'human');

    if (targetHumans >= this.config.teamSize) {
      return { ok: false, reason: 'Target team is full' };
    }
    if (targetHumans >= otherHumans) {
      return { ok: false, reason: 'Teams would become unbalanced' };
    }

    actor.controlledTurretId = null;
    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(this.ctf, actor, dropEvents, this.colliders);
    for (let i = 0; i < dropEvents.length; i++) {
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: dropEvents[i],
      });
    }

    actor.team = targetTeam;

    if (this.config.botBackfill) {
      if (this.countTeamActors(targetTeam) > this.config.teamSize) {
        this.removeOneBotFromTeam(targetTeam);
      }
      while (this.countTeamActors(oldTeam) < this.config.teamSize) {
        this.addReplacementBotToTeam(oldTeam);
      }
    }

    this.respawnActor(actor);

    this.pendingEvents.push({
      ...this.nextEventBase(),
      kind: 'roster',
      action: 'team_switch',
      actorId: actor.id,
      actorName: actor.name,
      team: actor.team,
    });
    return { ok: true };
  }

  /**
   * Selects armor class, pack, and optional custom weapon slots when the actor is
   * dead/spawning OR standing at a powered friendly/midfield/remote Inventory Terminal.
   */
  selectLoadout(
    actorId: string,
    armorClass: ArmorClassId,
    pack?: PackId,
    weapons?: readonly WeaponId[]
  ): { ok: boolean; reason?: string } {
    const actor = this.getActorById(actorId);
    if (!actor) return { ok: false, reason: 'Player not found' };
    if (!canActorSwapLoadout(this.baseSystems, actor, this.deployables)) {
      const hit = findActorTerminal(this.baseSystems, actor, this.deployables);
      return {
        ok: false,
        reason:
          hit && !hit.powered
            ? 'Terminal offline — repair Base Generator.'
            : 'Must be at a powered Inventory Terminal (or respawning) to switch loadout.',
      };
    }
    applyArmorClassToActor(actor, armorClass, pack, weapons);
    return { ok: true };
  }

  /**
   * Issues a tactical squad order (from [V] Quick-Comms or [O] Command Circuit).
   */
  issueTeamOrder(
    actorId: string,
    kind: TeamOrderKind | null,
    waypoint?: Vec3 | null
  ): TeamOrderState | null {
    const actor = this.getActorById(actorId);
    if (!actor) return null;
    if (kind === null) {
      this.teamOrders[actor.team] = null;
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'team_order',
        team: actor.team,
        order: null,
        issuerName: actor.name,
      });
      return null;
    }

    const order: TeamOrderState = {
      kind,
      issuerId: actor.id,
      waypoint: waypoint
        ? {
            x: clamp(waypoint.x, -MAP.SOFT_BOUNDARY, MAP.SOFT_BOUNDARY),
            y: Number.isFinite(waypoint.y) ? waypoint.y : getHeight(waypoint.x, waypoint.z),
            z: clamp(waypoint.z, -MAP.SOFT_BOUNDARY, MAP.SOFT_BOUNDARY),
          }
        : null,
      expiresAtSec: this.tick * PHYSICS.FIXED_DT + TEAM_ORDER_DURATION_SEC,
    };
    this.teamOrders[actor.team] = order;
    this.pendingEvents.push({
      ...this.nextEventBase(),
      kind: 'team_order',
      team: actor.team,
      order: { ...order, waypoint: order.waypoint ? { ...order.waypoint } : null },
      issuerName: actor.name,
    });
    return order;
  }

  /**
   * Engages or disengages Command Circuit remote turret piloting for an allied online
   * Base Turret or Deployable Turret.
   */
  setTurretControl(actorId: string, turretId: string | null): boolean {
    const actor = this.getActorById(actorId);
    if (!actor) return false;
    if (turretId === null) {
      actor.controlledTurretId = null;
      return true;
    }
    if (!actor.alive) return false;

    const target = this.findControllableTurret(actor.team, turretId);
    if (!target || !target.online) return false;

    // Prevent two humans from piloting the same turret simultaneously
    for (let i = 0; i < this.actors.length; i++) {
      const other = this.actors[i];
      if (other.id !== actor.id && other.alive && other.controlledTurretId === turretId) {
        return false;
      }
    }

    actor.controlledTurretId = turretId;
    return true;
  }

  findControllableTurret(
    team: Team,
    turretId: string
  ): {
    kind: 'base' | 'deploy';
    id: string;
    label: string;
    pos: Vec3;
    yaw: number;
    pitch: number;
    online: boolean;
    cooldown: number;
    setAimAndCooldown: (yaw: number, pitch: number, nextCooldown?: number) => void;
    boltSpeed: number;
    boltDamage: number;
    fireCooldown: number;
    muzzleYOffset: number;
  } | null {
    const sys = this.baseSystems.teams[team];
    for (let i = 0; i < sys.turrets.length; i++) {
      const t = sys.turrets[i];
      if (t.id === turretId) {
        return {
          kind: 'base',
          id: t.id,
          label: t.indoor ? 'INDOOR TURRET' : `BASE TURRET ${i + 1}`,
          pos: t.pos,
          yaw: t.yaw,
          pitch: t.pitch,
          online: t.online && !t.destroyed && t.health > 0,
          cooldown: t.cooldown,
          setAimAndCooldown: (yaw, pitch, nextCd) => {
            t.yaw = yaw;
            t.pitch = pitch;
            if (nextCd !== undefined) t.cooldown = nextCd;
          },
          boltSpeed: TURRET_BOLT_SPEED,
          boltDamage: TURRET_BOLT_DAMAGE,
          fireCooldown: TURRET_FIRE_COOLDOWN,
          muzzleYOffset: t.indoor ? -0.45 : 1.85,
        };
      }
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (d.active && d.kind === 'turret' && d.team === team && d.id === turretId) {
        return {
          kind: 'deploy',
          id: d.id,
          label: `DEPLOY TURRET #${d.numId}`,
          pos: d.pos,
          yaw: d.yaw,
          pitch: d.pitch,
          online: d.online && d.health > 0,
          cooldown: d.cooldown,
          setAimAndCooldown: (yaw, pitch, nextCd) => {
            d.yaw = yaw;
            d.pitch = pitch;
            if (nextCd !== undefined) d.cooldown = nextCd;
          },
          boltSpeed: DEPLOYABLES.turret.boltSpeed,
          boltDamage: DEPLOYABLES.turret.boltDamage,
          fireCooldown: DEPLOYABLES.turret.fireCooldown,
          muzzleYOffset: 1.45,
        };
      }
    }
    return null;
  }

  /**
   * Spawns a scavengable death drop snapped to support surface (FIFO capped at 16).
   */
  spawnDeathDrop(victim: ActorState): DroppedPackState {
    if (this.droppedPacks.length >= DEATH_DROPS.MAX_ACTIVE) {
      this.droppedPacks.shift();
    }
    const clampedX = clamp(victim.pos.x, -MAP.HARD_BOUNDARY + 2, MAP.HARD_BOUNDARY - 2);
    const clampedZ = clamp(victim.pos.z, -MAP.HARD_BOUNDARY + 2, MAP.HARD_BOUNDARY - 2);
    const surf = sampleSupportSurface(clampedX, victim.pos.y + 1.0, clampedZ, this.colliders);
    let dropWeapon: WeaponId = victim.weapon;
    if (isEnergyOnlyWeapon(dropWeapon)) {
      dropWeapon = victim.loadoutSlots.find((w) => !isEnergyOnlyWeapon(w)) ?? 'discus';
    }
    const maxA = getActorMaxAmmo(dropWeapon, 'shield');
    const ammoAmount = Math.max(4, Math.min(maxA, Math.ceil(maxA * 0.35)));
    const drop: DroppedPackState = {
      id: this.nextDropId.value++,
      pos: { x: clampedX, y: surf.y + 0.12, z: clampedZ },
      weapon: dropWeapon,
      ammoAmount,
      grenades: 1,
      mines: 1,
      repairKit: victim.repairKits > 0,
      age: 0,
      maxAge: DEATH_DROPS.LIFETIME_SEC,
      active: true,
    };
    this.droppedPacks.push(drop);
    return drop;
  }

  private stepDroppedPacks(dt: number, events: WeaponEvent[]): void {
    if (this.droppedPacks.length === 0) return;
    for (let i = 0; i < this.droppedPacks.length; i++) {
      const drop = this.droppedPacks[i];
      if (!drop.active) continue;
      drop.age += dt;
      if (drop.age >= drop.maxAge) {
        drop.active = false;
        continue;
      }

      for (let a = 0; a < this.actors.length; a++) {
        const actor = this.actors[a];
        if (!actor.alive) continue;
        const d = Math.hypot(
          actor.pos.x - drop.pos.x,
          actor.pos.y - drop.pos.y,
          actor.pos.z - drop.pos.z
        );
        if (d > DEATH_DROPS.PICKUP_RADIUS) continue;

        let scavenged = false;
        let ammoAdded = 0;
        let scavWeapon = drop.weapon;
        const targetWeapon: WeaponId =
          actor.loadoutSlots.includes(drop.weapon) && !isEnergyOnlyWeapon(drop.weapon)
            ? drop.weapon
            : !isEnergyOnlyWeapon(actor.weapon)
              ? actor.weapon
              : (actor.loadoutSlots.find((w) => !isEnergyOnlyWeapon(w)) ?? drop.weapon);

        const maxAmmo = getActorMaxAmmo(targetWeapon, actor.pack);
        if (maxAmmo > 0 && actor.ammo[targetWeapon] < maxAmmo) {
          const add = Math.min(maxAmmo - actor.ammo[targetWeapon], drop.ammoAmount);
          actor.ammo[targetWeapon] += add;
          ammoAdded = add;
          scavWeapon = targetWeapon;
          scavenged = true;
        }

        const maxGren = getActorMaxBeltGrenades(actor.armorClass, actor.pack);
        let grenadesAdded = 0;
        if (drop.grenades > 0 && actor.beltGrenades < maxGren) {
          grenadesAdded = Math.min(maxGren - actor.beltGrenades, drop.grenades);
          actor.beltGrenades += grenadesAdded;
          scavenged = true;
        }

        const maxMines = getActorMaxMines(actor.pack);
        let minesAdded = 0;
        if (drop.mines > 0 && actor.mines < maxMines) {
          minesAdded = Math.min(maxMines - actor.mines, drop.mines);
          actor.mines += minesAdded;
          scavenged = true;
        }

        let repairKitAdded = false;
        if (drop.repairKit && actor.repairKits < REPAIR_KIT.MAX_KITS) {
          actor.repairKits = REPAIR_KIT.MAX_KITS;
          repairKitAdded = true;
          scavenged = true;
        }

        if (scavenged) {
          drop.active = false;
          events.push({
            type: 'drop_pickup',
            actorId: actor.id,
            weapon: scavWeapon,
            ammoAdded,
            grenadesAdded,
            minesAdded,
            repairKitAdded,
            pos: { ...drop.pos },
          });
          break;
        }
      }
    }

    let write = 0;
    for (let i = 0; i < this.droppedPacks.length; i++) {
      if (this.droppedPacks[i].active) {
        this.droppedPacks[write++] = this.droppedPacks[i];
      }
    }
    this.droppedPacks.length = write;
  }

  /**
   * Tactical Respawn / K-Out ([K]): drops any carried flag, spawns death drop, and initiates respawn.
   */
  kOutActor(actorId: string): boolean {
    const actor = this.getActorById(actorId);
    if (!actor || !actor.alive) return false;
    actor.controlledTurretId = null;
    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(this.ctf, actor, dropEvents, this.colliders);
    for (let i = 0; i < dropEvents.length; i++) {
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: dropEvents[i],
      });
    }
    this.spawnDeathDrop(actor);
    actor.alive = false;
    actor.health = 0;
    actor.packActive = false;
    actor.repairKitTimer = 0;
    actor.respawnTimer = 2.0;
    actor.deaths += 1;
    this.pendingEvents.push({
      ...this.nextEventBase(),
      kind: 'weapon',
      event: {
        type: 'kill',
        attackerId: actor.id,
        victimId: actor.id,
        weapon: actor.weapon,
        airshot: false,
        victimPos: { ...actor.pos },
      },
    });
    return true;
  }

  queueQuickComm(actorId: string, key: QuickCommKey): SimEvent | null {
    const entry = QUICK_COMMS[key];
    if (!entry) return null;
    const actor = this.actors.find((a) => a.id === actorId);
    if (!actor) return null;

    const nowSec = this.tick * PHYSICS.FIXED_DT;
    const prevSec = this.lastCommTimeSec.get(actorId);
    if (prevSec !== undefined && nowSec - prevSec < QUICK_COMM_COOLDOWN_SEC) {
      return null;
    }
    this.lastCommTimeSec.set(actorId, nowSec);

    const ev: SimEvent = {
      ...this.nextEventBase(),
      kind: 'comms',
      actorId: actor.id,
      actorName: actor.name,
      team: actor.team,
      role: actor.controller === 'human' ? 'player' : actor.role,
      key,
      lineId: entry.lineId,
      text: entry.text,
      pos: { x: actor.pos.x, y: actor.pos.y, z: actor.pos.z },
    };
    this.pendingEvents.push(ev);

    // Trigger responsive squad order from tactical quick-comms
    const orderByKey: Partial<Record<QuickCommKey, TeamOrderKind>> = {
      D: 'defend_flag',
      G: 'repair_gen',
      A: 'attack_base',
      R: 'attack_gen',
      F: 'retrieve_flag',
      C: 'escort_player',
      H: 'escort_player',
      E: 'escort_player',
    };
    const mapped = orderByKey[key];
    if (mapped) {
      this.issueTeamOrder(actor.id, mapped, null);
    }

    return ev;
  }

  respawnActor(actor: ActorState): void {
    const spawns = BASES[actor.team].spawns;
    const sp = spawns[this.spawnCounter++ % spawns.length];
    const gy = getHeight(sp.x, sp.z);
    const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
    actor.pos.x = sp.x;
    actor.pos.y = Math.max(sp.y, gy);
    actor.pos.z = sp.z;
    actor.vel.x = 0;
    actor.vel.y = 0;
    actor.vel.z = 0;
    actor.yaw = actor.team === 'crimson_talon' ? 0 : Math.PI;
    actor.pitch = 0;
    actor.grounded = true;
    actor.skiing = false;
    actor.jetting = false;
    actor.jumpBufferTimer = 0;
    actor.coyoteTimer = 0;
    actor.skiPulseTimer = 0;
    actor.skiChainTimer = 0;
    actor.skiChain = 0;
    actor.maxHealth = cls.maxHealth;
    actor.health = cls.maxHealth;
    actor.maxEnergy = getActorMaxEnergy(cls.id, actor.pack);
    actor.energy = actor.maxEnergy;
    actor.jetRechargeTimer = 0;
    actor.packActive = false;
    actor.packCooldown = 0;
    actor.beltGrenades = getActorMaxBeltGrenades(cls.id, actor.pack);
    actor.beltGrenadeCooldown = 0;
    actor.repairKits = REPAIR_KIT.MAX_KITS;
    actor.repairKitTimer = 0;
    actor.mines = getActorMaxMines(actor.pack);
    actor.mineCooldown = 0;
    actor.beacons = 3;
    actor.beaconCooldown = 0;
    actor.controlledTurretId = null;
    actor.loadoutSlots = sanitizeLoadoutWeapons(cls.id, actor.loadoutSlots);
    if (!actor.loadoutSlots.includes(actor.weapon)) {
      actor.weapon = actor.loadoutSlots[0];
    }
    actor.alive = true;
    actor.respawnTimer = 0;
    actor.weaponCooldown = 0;
    actor.chaingunSpin = 0;
    const fullAmmo = createDefaultAmmo(actor.pack);
    for (let i = 0; i < WEAPON_ORDER.length; i++) {
      actor.ammo[WEAPON_ORDER[i]] = fullAmmo[WEAPON_ORDER[i]];
    }
    actor.outOfBounds = false;
    actor.botWaypointIndex = 0;
  }

  getActorById(id: string): ActorState | undefined {
    for (let i = 0; i < this.actors.length; i++) {
      if (this.actors[i].id === id) return this.actors[i];
    }
    return undefined;
  }

  getHumanCount(): number {
    let n = 0;
    for (let i = 0; i < this.actors.length; i++) {
      if (this.actors[i].controller === 'human') n++;
    }
    return n;
  }

  drainPendingEvents(): SimEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  private sanitizeCommand(actor: ActorState, cmd: PlayerCommand | undefined): MoveInput {
    if (!cmd) {
      return {
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: actor.yaw,
        pitch: actor.pitch,
        fire: false,
      };
    }
    if (isValidWeapon(cmd.weapon) && actor.loadoutSlots.includes(cmd.weapon)) {
      actor.weapon = cmd.weapon;
    }
    const forward = Number.isFinite(cmd.forward) ? clamp(cmd.forward, -1, 1) : 0;
    const right = Number.isFinite(cmd.right) ? clamp(cmd.right, -1, 1) : 0;
    const yaw = Number.isFinite(cmd.yaw) ? cmd.yaw : actor.yaw;
    const pitch = Number.isFinite(cmd.pitch) ? clamp(cmd.pitch, -1.55, 1.55) : actor.pitch;
    return {
      forward,
      right,
      jumpPressed: Boolean(cmd.jumpPressed),
      jet: Boolean(cmd.jet),
      yaw,
      pitch,
      fire: Boolean(cmd.fire),
      packToggle: Boolean(cmd.packToggle),
      throwGrenade: Boolean(cmd.throwGrenade),
      passFlag: Boolean(cmd.passFlag),
      useRepairKit: Boolean(cmd.useRepairKit),
      dropMine: Boolean(cmd.dropMine),
      placeBeacon: Boolean(cmd.placeBeacon),
      deployPack: Boolean(cmd.deployPack),
    };
  }

  private applyCrateringIfNeeded(
    actor: ActorState,
    fireEvents: WeaponEvent[],
    actionCtfEvents: CtfEvent[]
  ): void {
    const res = this.scratchPhysicsResult;
    if (res.impactKind === 'none' || !actor.alive) return;
    const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
    const rawDamage = computeCraterDamage(res.impactSpeed, res.impactKind, cls.mass);
    if (rawDamage <= 0) return;

    let finalDamage = rawDamage;
    if (actor.pack === 'shield' && actor.packActive && actor.energy > 0) {
      const desiredAbsorb = finalDamage * PACKS.shield.absorbFraction;
      const maxAbsorbable = actor.energy / PACKS.shield.energyPerHpAbsorbed;
      const absorbed = Math.min(desiredAbsorb, maxAbsorbable);
      actor.energy = Math.max(0, actor.energy - absorbed * PACKS.shield.energyPerHpAbsorbed);
      finalDamage = Math.max(0, finalDamage - absorbed);
      if (actor.energy <= 0.05) {
        actor.packActive = false;
      }
    }

    actor.health = Math.max(0, actor.health - finalDamage);
    const lethal = actor.health <= 0;
    fireEvents.push({
      type: 'crater',
      victimId: actor.id,
      damage: finalDamage,
      impactSpeed: res.impactSpeed,
      kind: res.impactKind,
      pos: { x: res.impactX, y: res.impactY, z: res.impactZ },
      lethal,
    });

    if (lethal) {
      actor.alive = false;
      actor.packActive = false;
      actor.repairKitTimer = 0;
      actor.controlledTurretId = null;
      actor.respawnTimer = CTF.RESPAWN_DELAY_SEC;
      actor.deaths += 1;
      dropFlagForActor(this.ctf, actor, actionCtfEvents, this.colliders);
      this.spawnDeathDrop(actor);
    }
  }

  private stepActorRepairKit(actor: ActorState, usePressed: boolean, dt: number, events: WeaponEvent[]): void {
    if (!actor.alive) {
      actor.repairKitTimer = 0;
      return;
    }
    if (
      usePressed &&
      actor.repairKits > 0 &&
      actor.repairKitTimer <= 0 &&
      actor.health < actor.maxHealth - 0.01
    ) {
      actor.repairKits -= 1;
      actor.repairKitTimer = REPAIR_KIT.DURATION_SEC;
      events.push({
        type: 'repair_kit_use',
        actorId: actor.id,
        pos: { ...actor.pos },
      });
    }
    if (actor.repairKitTimer > 0) {
      const stepDt = Math.min(dt, actor.repairKitTimer);
      const healPerSec = (actor.maxHealth * REPAIR_KIT.HEAL_FRACTION) / REPAIR_KIT.DURATION_SEC;
      actor.health = Math.min(actor.maxHealth, actor.health + healPerSec * stepDt);
      actor.repairKitTimer = Math.max(0, actor.repairKitTimer - dt);
    }
  }

  step(
    dt: number,
    humanInputs: ReadonlyMap<string, PlayerCommand | readonly PlayerCommand[]>,
    leadSecByActor?: ReadonlyMap<string, number>,
    hitscanRewindSecByActor?: ReadonlyMap<string, number>
  ): SimEvent[] {
    this.tick += 1;
    const nowSec = this.tick * PHYSICS.FIXED_DT;
    const outEvents: SimEvent[] = this.drainPendingEvents();

    if (this.ctf.winner !== null) {
      return outEvents;
    }

    // Expire old team orders
    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    for (let t = 0; t < teams.length; t++) {
      const ord = this.teamOrders[teams[t]];
      if (ord && nowSec >= ord.expiresAtSec) {
        this.teamOrders[teams[t]] = null;
      }
    }

    const fireEvents: WeaponEvent[] = [];
    const leadEvents: WeaponEvent[] = [];
    const baseEvents: BaseSystemEvent[] = [];
    const actionCtfEvents: CtfEvent[] = [];
    const activeForceFields = getActiveForceFields(this.baseSystems);

    const structureHooks = createStructureDamageHooks(this.baseSystems, baseEvents, {
      colliders: this.colliders,
      deployables: this.deployables,
      beacons: this.beacons,
      weaponEvents: fireEvents,
      checkMineShot: (from, to, shooterId, shooterTeam, weapon, evs) =>
        checkMineShotDetonation(
          from,
          to,
          shooterId,
          shooterTeam,
          weapon,
          this.mines,
          this.actors,
          this.colliders,
          structureHooks,
          evs,
          getActiveForceFields(this.baseSystems)
        ),
      getBeaconDamageMult: (victim, attackerTeam) =>
        isActorTaggedByBeacon(victim, attackerTeam, this.beacons) ? BEACON.damageBonusMult : 1.0,
    });

    // Track currently piloted turrets & pre-step HP for burst-damage auto-exit
    this.pilotedTurretScratch.clear();
    this.preStepHpByActor.clear();
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive) {
        a.controlledTurretId = null;
        continue;
      }
      if (a.controlledTurretId) {
        const tur = this.findControllableTurret(a.team, a.controlledTurretId);
        if (!tur || !tur.online) {
          a.controlledTurretId = null;
        } else {
          this.pilotedTurretScratch.add(tur.id);
          this.preStepHpByActor.set(a.id, a.health);
        }
      }
    }

    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.alive) {
        actor.respawnTimer = Math.max(0, actor.respawnTimer - dt);
        if (actor.respawnTimer <= 0) {
          this.respawnActor(actor);
        }
        continue;
      }

      if (actor.controller === 'human') {
        const entry = humanInputs.get(actor.id);
        const cmds: readonly (PlayerCommand | undefined)[] = Array.isArray(entry)
          ? entry.length > 0
            ? entry
            : [undefined]
          : [entry as PlayerCommand | undefined];

        for (let c = 0; c < cmds.length; c++) {
          if (!actor.alive) break;
          const rawInput = this.sanitizeCommand(actor, cmds[c]);

          // Remote Turret Piloting: freeze trooper movement & steer/fire turret
          if (actor.controlledTurretId) {
            const tur = this.findControllableTurret(actor.team, actor.controlledTurretId);
            if (!tur || !tur.online) {
              actor.controlledTurretId = null;
            } else {
              const frozenInput: MoveInput = {
                forward: 0,
                right: 0,
                jumpPressed: false,
                jet: false,
                yaw: actor.yaw,
                pitch: actor.pitch,
                fire: false,
              };
              stepActorPhysics(
                actor,
                frozenInput,
                dt,
                this.colliders,
                this.scratchPhysicsResult,
                activeForceFields
              );
              this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
              updateWeaponCooldowns(actor, false, dt);
              this.stepActorRepairKit(actor, Boolean(rawInput.useRepairKit), dt, fireEvents);

              const tYaw = rawInput.yaw;
              const tPitch = clamp(rawInput.pitch, -0.85, 1.1);
              let nextCd: number | undefined;
              if (rawInput.fire && tur.cooldown <= 0) {
                const cosP = Math.cos(tPitch);
                const fx = -Math.sin(tYaw) * cosP;
                const fy = Math.sin(tPitch);
                const fz = -Math.cos(tYaw) * cosP;
                const muzzleOrigin: Vec3 = {
                  x: tur.pos.x,
                  y: tur.pos.y + tur.muzzleYOffset,
                  z: tur.pos.z,
                };
                const barrelLead = tur.muzzleYOffset < 0 ? 1.35 : 2.1;
                const spawnPos: Vec3 = {
                  x: muzzleOrigin.x + fx * barrelLead,
                  y: muzzleOrigin.y + fy * barrelLead,
                  z: muzzleOrigin.z + fz * barrelLead,
                };
                const vel: Vec3 = {
                  x: fx * tur.boltSpeed,
                  y: fy * tur.boltSpeed,
                  z: fz * tur.boltSpeed,
                };
                this.projectiles.push({
                  id: this.nextProjId.value++,
                  weapon: 'plasma',
                  fromTurret: true,
                  turretDamage: tur.boltDamage,
                  ownerId: actor.id,
                  team: actor.team,
                  pos: { ...spawnPos },
                  prevPos: { ...spawnPos },
                  vel,
                  age: 0,
                  maxAge: 1.45,
                  bouncesLeft: 0,
                  active: true,
                });
                nextCd = tur.fireCooldown;
                fireEvents.push({
                  type: 'fire',
                  weapon: 'plasma',
                  pos: spawnPos,
                  shooterId: actor.id,
                  vel,
                  shooterPos: muzzleOrigin,
                });
              }
              tur.setAimAndCooldown(tYaw, tPitch, nextCd);
              continue;
            }
          }

          stepActorPhysics(
            actor,
            rawInput,
            dt,
            this.colliders,
            this.scratchPhysicsResult,
            activeForceFields
          );
          this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
          if (!actor.alive) break;

          updateWeaponCooldowns(actor, rawInput.fire, dt);
          this.stepActorRepairKit(actor, Boolean(rawInput.useRepairKit), dt, fireEvents);

          const lookDir = getLookDirection(actor.yaw, actor.pitch);
          const isDeployPack = packToDeployableKind(actor.pack) !== null;
          if (isDeployPack && (rawInput.deployPack || rawInput.packToggle)) {
            tryDeployPack(
              actor,
              lookDir,
              this.deployables,
              this.colliders,
              this.baseSystems,
              this.nextDeployId,
              fireEvents
            );
          } else {
            stepActorPack(
              actor,
              Boolean(rawInput.packToggle),
              lookDir,
              this.actors,
              dt,
              fireEvents,
              structureHooks
            );
          }

          if (rawInput.passFlag) {
            passFlagForActor(
              this.ctf,
              actor,
              lookDir,
              actionCtfEvents,
              this.colliders,
              activeForceFields
            );
          }
          if (rawInput.throwGrenade) {
            tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
          }
          if (rawInput.dropMine) {
            tryThrowMine(actor, lookDir, this.mines, this.nextMineId, fireEvents);
          }
          if (rawInput.placeBeacon) {
            tryPlaceBeacon(actor, lookDir, this.beacons, this.colliders, this.nextBeaconId, fireEvents);
          }

          if (rawInput.fire) {
            if (actor.weapon === 'elf') {
              stepElfBeam(
                actor,
                true,
                lookDir,
                this.actors,
                this.colliders,
                dt,
                fireEvents,
                structureHooks,
                activeForceFields
              );
            } else if (actor.weapon === 'targeter') {
              stepTargeterBeam(
                actor,
                true,
                lookDir,
                this.actors,
                this.colliders,
                this.paintedTargets,
                fireEvents,
                structureHooks,
                activeForceFields
              );
            } else {
              let rewoundForShot: ReadonlyMap<string, RewoundActorPose> | undefined;
              if (actor.weapon === 'laser' && hitscanRewindSecByActor) {
                const rewindSec = hitscanRewindSecByActor.get(actor.id) ?? 0;
                if (rewindSec > 1e-4 && this.sampleRewoundPoses(rewindSec, this.scratchRewoundPoses)) {
                  rewoundForShot = this.scratchRewoundPoses;
                }
              }
              const proj = tryFireWeapon(
                actor,
                lookDir,
                this.projectiles,
                this.nextProjId,
                fireEvents,
                this.rng,
                this.actors,
                this.colliders,
                structureHooks,
                rewoundForShot,
                activeForceFields
              );

              if (proj) {
                const baseLead = leadSecByActor?.get(actor.id) ?? 0;
                const catchupLead = (cmds.length - 1 - c) * dt;
                const rawLead = baseLead + catchupLead;
                const leadSec = Number.isFinite(rawLead)
                  ? clamp(rawLead, 0, MAX_SERVER_SPAWN_LEAD_SEC)
                  : 0;
                if (leadSec > 1e-4) {
                  const single = [proj];
                  const evs = stepProjectiles(
                    single,
                    this.actors,
                    this.colliders,
                    leadSec,
                    structureHooks,
                    activeForceFields
                  );
                  for (let k = 0; k < evs.length; k++) {
                    leadEvents.push(evs[k]);
                  }
                  if (!proj.active) {
                    const pIdx = this.projectiles.indexOf(proj);
                    if (pIdx !== -1) this.projectiles.splice(pIdx, 1);
                  }
                }
              }
            }
          }
        }
      } else {
        const input = computeBotInput(
          actor,
          this.actors,
          this.ctf,
          dt,
          this.baseSystems,
          this.teamOrders[actor.team],
          this.deployables
        );
        stepActorPhysics(
          actor,
          input,
          dt,
          this.colliders,
          this.scratchPhysicsResult,
          activeForceFields
        );
        this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
        if (!actor.alive) continue;

        updateWeaponCooldowns(actor, input.fire, dt);
        this.stepActorRepairKit(actor, Boolean(input.useRepairKit), dt, fireEvents);

        const lookDir = getLookDirection(actor.yaw, actor.pitch);
        stepActorPack(actor, Boolean(input.packToggle), lookDir, this.actors, dt, fireEvents, structureHooks);

        if (input.passFlag) {
          passFlagForActor(
            this.ctf,
            actor,
            lookDir,
            actionCtfEvents,
            this.colliders,
            activeForceFields
          );
        }
        if (input.throwGrenade) {
          tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
        }
        if (input.dropMine) {
          tryThrowMine(actor, lookDir, this.mines, this.nextMineId, fireEvents);
        }

        if (input.fire) {
          if (actor.weapon === 'elf') {
            stepElfBeam(
              actor,
              true,
              lookDir,
              this.actors,
              this.colliders,
              dt,
              fireEvents,
              structureHooks,
              activeForceFields
            );
          } else if (actor.weapon === 'targeter') {
            stepTargeterBeam(
              actor,
              true,
              lookDir,
              this.actors,
              this.colliders,
              this.paintedTargets,
              fireEvents,
              structureHooks,
              activeForceFields
            );
          } else {
            tryFireWeapon(
              actor,
              lookDir,
              this.projectiles,
              this.nextProjId,
              fireEvents,
              this.rng,
              this.actors,
              this.colliders,
              structureHooks,
              undefined,
              activeForceFields
            );
          }
        }
      }
    }

    const stepBaseEvents = stepBaseSystems(
      this.baseSystems,
      this.actors,
      this.projectiles,
      this.nextProjId,
      this.colliders,
      dt,
      fireEvents,
      this.deployables,
      this.pilotedTurretScratch
    );
    for (let i = 0; i < stepBaseEvents.length; i++) {
      baseEvents.push(stepBaseEvents[i]);
    }

    stepDeployables(
      this.deployables,
      this.baseSystems,
      this.actors,
      this.projectiles,
      this.nextProjId,
      this.colliders,
      dt,
      fireEvents,
      this.pilotedTurretScratch
    );
    const postBaseFF = getActiveForceFields(this.baseSystems);
    stepMines(this.mines, this.actors, this.colliders, dt, structureHooks, fireEvents, postBaseFF);
    stepBeacons(this.beacons, dt);
    stepPaintedTargets(this.paintedTargets, dt);

    const projEvents = stepProjectiles(
      this.projectiles,
      this.actors,
      this.colliders,
      dt,
      structureHooks,
      postBaseFF
    );

    const allWeaponEvents: WeaponEvent[] = [...fireEvents, ...leadEvents, ...projEvents];
    const killDropEvents: CtfEvent[] = [...actionCtfEvents];

    for (let i = 0; i < allWeaponEvents.length; i++) {
      const ev = allWeaponEvents[i];
      if (ev.type === 'kill') {
        const attacker = this.getActorById(ev.attackerId);
        const victim = this.getActorById(ev.victimId);
        if (attacker && victim && attacker.id !== victim.id) {
          attacker.kills += 1;
        }
        if (victim) {
          victim.repairKitTimer = 0;
          victim.controlledTurretId = null;
          dropFlagForActor(this.ctf, victim, killDropEvents, this.colliders, postBaseFF);
          this.spawnDeathDrop(victim);
        }
      } else if (ev.type === 'flag_concuss') {
        const victim = this.getActorById(ev.victimId);
        if (victim) {
          concussFlagForActor(this.ctf, victim, killDropEvents, this.colliders, postBaseFF);
        }
      }
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'weapon',
        event: ev,
      });
    }

    // Step scavengable death drops after kills so new drops are visible cleanly
    const dropPickupEvents: WeaponEvent[] = [];
    this.stepDroppedPacks(dt, dropPickupEvents);
    for (let i = 0; i < dropPickupEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'weapon',
        event: dropPickupEvents[i],
      });
    }

    // Auto-disengage remote turret control if pilot died, took > 25 burst damage, or turret died/offline
    for (const [actorId, hpBefore] of this.preStepHpByActor) {
      const a = this.getActorById(actorId);
      if (!a || !a.controlledTurretId) continue;
      const tur = this.findControllableTurret(a.team, a.controlledTurretId);
      if (!a.alive || !tur || !tur.online || hpBefore - a.health > 25) {
        a.controlledTurretId = null;
      }
    }

    for (let i = 0; i < baseEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'base',
        event: baseEvents[i],
      });
    }

    for (let i = 0; i < killDropEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: killDropEvents[i],
      });
    }

    const ctfEvents = stepCtf(
      this.ctf,
      this.actors,
      dt,
      this.colliders,
      false,
      getActiveForceFields(this.baseSystems)
    );
    for (let i = 0; i < ctfEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: ctfEvents[i],
      });
    }

    this.recordPoseHistory();
    return outEvents;
  }
}
