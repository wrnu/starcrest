import {
  canActorSwapLoadout,
  createBaseSystemsState,
  createStructureDamageHooks,
  findActorTerminal,
  fireTurretProjectile,
  getActiveForceFields,
  stepBaseSystems,
  syncOutpostOwner,
  tryFlipMidfieldSwitch,
  TURRET_SPECS,
  type BaseSystemEvent,
  type BaseSystemsState,
  type TurretState,
} from './baseSystems';
import {
  compactInactiveVehicles,
  damageVehicle,
  destroyVehicle,
  ejectActorFromVehicle,
  findNearestBoardableVehicle,
  getVehicleById,
  isVehicleEmpty,
  queryVehicleSegmentHit,
  repairVehicle,
  stepVehiclePhysics,
  syncSeatedActorsToVehicles,
  tryBoardVehicle,
  tryFireVehicleWeapon,
  trySpawnVehicle,
  VEHICLE_ABANDON_SEC,
  VEHICLE_CONFIGS,
  type VehicleEvent,
  type VehicleState,
} from './vehicles';
import { createSingleBot, computeBotInput, BOT_ROSTERS } from './bots';
import {
  applyArmorClassToActor,
  ARMOR_CLASSES,
  createDefaultAmmo,
  CTF,
  OVERTIME_MAX_SEC,
  DEATH_DROPS,
  getActorMaxAmmo,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  isEnergyOnlyWeapon,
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
  returnFlagToBase,
  stepCtf,
  stepDroppedFlagPhysics,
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
  syncDeployableColliders,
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
import { getMapDefinition, type MapDefinition } from './maps';
import {
  buildMatchSummary,
  computeTimeTrialMedal,
  createModeRuntimeState,
  DND_SCORING,
  MODE_META,
  RABBIT_SCORING,
  getBotDifficultyTuning,
  getModeDefaults,
  sanitizeMatchSettings,
  type CombatRulesContext,
  type ModeEvent,
} from './modes';
import type {
  ActorState,
  ArmorClassId,
  BeaconState,
  BotDifficulty,
  BotRole,
  DeployableState,
  DroppedPackState,
  GameModeId,
  MapId,
  MatchSettings,
  MatchSummaryPayload,
  MineState,
  ModeRuntimeState,
  MoveInput,
  PackId,
  PaintedTargetState,
  PlayerCommand,
  ProjectileState,
  QuickCommKey,
  Team,
  TeamOrderKind,
  TeamOrderState,
  TurretKind,
  Vec3,
  VehicleKind,
  WeaponId,
  WorldColliders,
  VoicePersona,
} from './types';
import { sanitizeVoicePersona } from './types';
import {
  stepActorPack,
  stepElfBeam,
  hasBlastLineOfSight,
  hasLineOfSightSegment,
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
  mapId?: MapId;
  mode?: GameModeId;
  botDifficulty?: BotDifficulty;
  scoreLimit?: number;
  timeLimitSec?: number;
  friendlyFire?: boolean;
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
  | { id: number; tick: number; kind: 'vehicle'; event: VehicleEvent }
  | { id: number; tick: number; kind: 'mode'; event: ModeEvent }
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
  map: MapDefinition;
  settings: MatchSettings;
  colliders: WorldColliders;
  private staticColliderBoxCount = 0;
  readonly config: {
    seed: number;
    teamSize: number;
    botBackfill: boolean;
    mapId: MapId;
    mode: GameModeId;
    botDifficulty: BotDifficulty;
    scoreLimit: number;
    timeLimitSec: number;
    friendlyFire: boolean;
  };
  tick = 0;
  modeState: ModeRuntimeState;
  actors: ActorState[] = [];
  vehicles: VehicleState[] = [];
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
  private nextVehicleId = { value: 1 };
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
    this.settings = sanitizeMatchSettings({
      mapId: config.mapId,
      mode: config.mode,
      teamSize: config.teamSize,
      botDifficulty: config.botDifficulty,
      scoreLimit: config.scoreLimit,
      timeLimitSec: config.timeLimitSec,
      friendlyFire: config.friendlyFire,
    });
    this.map = getMapDefinition(this.settings.mapId);
    this.colliders = this.map.createColliders();
    this.staticColliderBoxCount = this.colliders.boxes.length;
    const allowBots = MODE_META[this.settings.mode].allowsBots;
    this.config = {
      seed: config.seed ?? 1337,
      teamSize: this.settings.teamSize,
      botBackfill: allowBots ? (config.botBackfill ?? true) : false,
      mapId: this.settings.mapId,
      mode: this.settings.mode,
      botDifficulty: this.settings.botDifficulty,
      scoreLimit: this.settings.scoreLimit,
      timeLimitSec: this.settings.timeLimitSec,
      friendlyFire: this.settings.friendlyFire,
    };
    this.rng = createRng(this.config.seed);
    this.ctf = createCtfState(this.map, this.settings.timeLimitSec);
    this.baseSystems = createBaseSystemsState(this.map);
    this.modeState = createModeRuntimeState(this.settings.mode, this.map);
    this.reset(this.config.seed);
  }

  getCombatRules(): CombatRulesContext {
    return {
      mode: this.settings.mode,
      rabbitCarrierId: this.modeState.rabbitCarrierId,
      friendlyFire: this.settings.friendlyFire,
    };
  }

  getMatchSummary(personalBestSec?: number | null): MatchSummaryPayload {
    return buildMatchSummary({
      map: this.map,
      mode: this.settings.mode,
      actors: this.actors,
      score: this.ctf.score,
      winnerTeam: this.ctf.winner,
      winnerActorId: this.modeState.winnerActorId,
      winnerActorName: this.modeState.winnerActorName,
      durationSec: this.tick * PHYSICS.FIXED_DT,
      timeTrial: this.modeState.timeTrial,
      personalBestSec,
    });
  }

  private initModeFlags(): void {
    if (this.settings.mode === 'rabbit') {
      const mid = this.map.midfieldStation;
      const rf = this.ctf.flags.crimson_talon;
      rf.basePos = { x: mid.x, y: mid.y + 0.2, z: mid.z };
      returnFlagToBase(rf);
    }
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
    this.nextVehicleId.value = 1;
    this.spawnCounter = 0;
    this.vehicles = [];
    this.projectiles = [];
    this.droppedPacks = [];
    this.mines = [];
    this.beacons = [];
    this.deployables = [];
    syncDeployableColliders(this.colliders, this.staticColliderBoxCount, this.deployables);
    this.paintedTargets = {
      crimson_talon: createEmptyPaintedTarget('crimson_talon'),
      azure_spire: createEmptyPaintedTarget('azure_spire'),
    };
    this.teamOrders = {
      crimson_talon: null,
      azure_spire: null,
    };
    this.ctf = createCtfState(this.map, this.settings.timeLimitSec);
    this.baseSystems = createBaseSystemsState(this.map);
    this.modeState = createModeRuntimeState(this.settings.mode, this.map);
    this.initModeFlags();
    this.pendingEvents = [];
    this.lastCommTimeSec.clear();
    this.actors = [];

    if (this.config.botBackfill) {
      const existingIds = new Set<string>();
      const teams: Team[] = ['crimson_talon', 'azure_spire'];
      for (const team of teams) {
        for (let i = 0; i < this.config.teamSize; i++) {
          const bot = createSingleBot(team, i, existingIds, 0, this.map);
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

  resetForRematch(seed?: number, nextSettings?: Partial<MatchSettings>, nextBotBackfill?: boolean): void {
    const humans = this.actors
      .filter((a) => a.controller === 'human')
      .map((a) => ({
        id: a.id,
        name: a.name,
        team: a.team,
        isPlayer: a.isPlayer,
        voicePersona: a.voicePersona,
        armorClass: a.armorClass,
        pack: a.pack,
        loadoutSlots: [...a.loadoutSlots],
      }));

    if (nextSettings) {
      const modeChanged = nextSettings.mode !== undefined && nextSettings.mode !== this.settings.mode;
      const modeDefaults = modeChanged && nextSettings.mode ? getModeDefaults(nextSettings.mode) : undefined;
      const merged = sanitizeMatchSettings({
        ...this.settings,
        ...(modeDefaults ?? {}),
        ...nextSettings,
      });
      this.settings = merged;
      this.config.teamSize = merged.teamSize;
      this.config.mapId = merged.mapId;
      this.config.mode = merged.mode;
      this.config.botDifficulty = merged.botDifficulty;
      this.config.scoreLimit = merged.scoreLimit;
      this.config.timeLimitSec = merged.timeLimitSec;
      this.config.friendlyFire = merged.friendlyFire;
      if (typeof nextBotBackfill === 'boolean') {
        this.config.botBackfill = merged.mode === 'time_trial' ? false : nextBotBackfill;
      }
      this.map = getMapDefinition(merged.mapId);
      this.colliders = this.map.createColliders();
      this.staticColliderBoxCount = this.colliders.boxes.length;
    }

    if (!nextSettings && typeof nextBotBackfill === 'boolean') {
      this.config.botBackfill = this.settings.mode === 'time_trial' ? false : nextBotBackfill;
    }
    this.reset(seed);
    for (const h of humans) {
      const created = this.addHumanPlayer(h.id, h.name, h.team);
      created.isPlayer = h.isPlayer;
      if (h.voicePersona) created.voicePersona = h.voicePersona;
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

  private pickSpawnPoint(team: Team, excludeActorId?: string): { pos: Vec3; yaw: number } {
    if (this.settings.mode === 'time_trial') {
      const st = this.map.timeTrialStart;
      return { pos: { ...st.pos }, yaw: st.yaw };
    }
    if (this.settings.mode === 'dm') {
      const pool: Vec3[] = [
        ...this.map.bases.crimson_talon.spawns,
        ...this.map.bases.azure_spire.spawns,
        { x: this.map.midfieldStation.x + 18, y: this.map.midfieldStation.y + 0.2, z: this.map.midfieldStation.z },
        { x: this.map.midfieldStation.x - 18, y: this.map.midfieldStation.y + 0.2, z: this.map.midfieldStation.z },
      ];
      let bestSp = pool[this.spawnCounter++ % pool.length];
      let bestMinDist = -1;
      for (let i = 0; i < pool.length; i++) {
        const sp = pool[i];
        let minD = Infinity;
        for (let a = 0; a < this.actors.length; a++) {
          const other = this.actors[a];
          if (!other.alive || other.id === excludeActorId) continue;
          const d = Math.hypot(other.pos.x - sp.x, other.pos.z - sp.z);
          if (d < minD) minD = d;
        }
        if (minD > bestMinDist) {
          bestMinDist = minD;
          bestSp = sp;
        }
      }
      const gy = this.map.getHeight(bestSp.x, bestSp.z);
      const yaw = Math.atan2(bestSp.x, bestSp.z);
      return { pos: { x: bestSp.x, y: Math.max(bestSp.y, gy), z: bestSp.z }, yaw };
    }
    if (
      MODE_META[this.settings.mode].usesBaseSystems &&
      this.baseSystems.midfieldOutpost.owner === team
    ) {
      const outSpawns = this.baseSystems.midfieldOutpost.spawns;
      let contested = false;
      for (let i = 0; i < this.actors.length; i++) {
        const other = this.actors[i];
        if (!other.alive || other.team === team || other.id === excludeActorId) continue;
        const d0 = Math.hypot(other.pos.x - outSpawns[0].x, other.pos.z - outSpawns[0].z);
        const d1 = Math.hypot(other.pos.x - outSpawns[1].x, other.pos.z - outSpawns[1].z);
        if (Math.min(d0, d1) < 20) {
          contested = true;
          break;
        }
      }
      if (!contested) {
        const sp = outSpawns[this.spawnCounter++ % outSpawns.length];
        const gy = this.map.getHeight(sp.x, sp.z);
        return {
          pos: { x: sp.x, y: Math.max(sp.y, gy), z: sp.z },
          yaw: team === 'crimson_talon' ? 0 : Math.PI,
        };
      }
    }
    const spawns = this.map.bases[team].spawns;
    const sp = spawns[this.spawnCounter++ % spawns.length];
    const gy = this.map.getHeight(sp.x, sp.z);
    return {
      pos: { x: sp.x, y: Math.max(sp.y, gy), z: sp.z },
      yaw: team === 'crimson_talon' ? 0 : Math.PI,
    };
  }

  private createHumanActor(id: string, name: string, team: Team): ActorState {
    const spInfo = this.pickSpawnPoint(team, id);
    const cls = this.settings.mode === 'time_trial' ? ARMOR_CLASSES.light : ARMOR_CLASSES.medium;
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
      vehicleId: null,
      vehicleSeat: -1,
      loadoutSlots: [...cls.defaultWeapons],
      pos: spInfo.pos,
      vel: { x: 0, y: 0, z: 0 },
      yaw: spInfo.yaw,
      pitch: -0.05,
      grounded: true,
      skiing: false,
      jetting: false,
      jumpBufferTimer: 0,
      coyoteTimer: 0,
      skiPulseTimer: 0,
      skiChainTimer: 0,
      skiChain: 0,
      groundContactTimer: PHYSICS.GROUND_TRACTION_RAMP_SEC,
      energy: maxEnergy,
      jetRechargeTimer: 0,
      health: cls.maxHealth,
      maxHealth: cls.maxHealth,
      alive: true,
      respawnTimer: 0,
      weapon: cls.defaultWeapons[0],
      weaponCooldown: 0,
      chaingunSpin: 0,
      chaingunBloom: 0,
      ammo: createDefaultAmmo(cls.defaultPack),
      kills: 0,
      deaths: 0,
      caps: 0,
      outOfBounds: false,
      botTimer: 0,
      botWaypointIndex: 0,
      score: 0,
      flagCaps: 0,
      flagReturns: 0,
      bluePlates: 0,
      midairHits: 0,
      genKills: 0,
      topSpeedMs: 0,
      lastAttackerId: null,
      lastAttackerWeapon: null,
      lastAttackerDistM: 0,
    };
  }

  private dropAnyCarriedFlag(
    actor: ActorState,
    ctfEvents: CtfEvent[],
    activeFF?: { crimson_talon: boolean; azure_spire: boolean },
    lookDir?: Vec3
  ): boolean {
    if (this.settings.mode === 'rabbit') {
      const rf = this.ctf.flags.crimson_talon;
      if (rf.status === 'CARRIED' && rf.carrierId === actor.id) {
        rf.status = 'DROPPED';
        rf.carrierId = null;
        rf.dropTimer = RABBIT_SCORING.DROP_RETURN_SEC;
        this.modeState.rabbitCarrierId = null;
        if (lookDir) {
          const norm = Math.hypot(lookDir.x, lookDir.y, lookDir.z) || 1;
          const lx = lookDir.x / norm;
          const ly = lookDir.y / norm;
          const lz = lookDir.z / norm;
          rf.pickupLockoutId = actor.id;
          rf.pickupLockoutTimer = 0.6;
          rf.pos.x = actor.pos.x + lx * 1.1;
          rf.pos.y = actor.pos.y + 1.5;
          rf.pos.z = actor.pos.z + lz * 1.1;
          rf.vel.x = lx * 24 + actor.vel.x * 0.85;
          rf.vel.y = Math.max(4.5, ly * 24 + actor.vel.y * 0.85 + 3.0);
          rf.vel.z = lz * 24 + actor.vel.z * 0.85;
        } else {
          rf.pos.x = actor.pos.x;
          rf.pos.y = actor.pos.y + 1.2;
          rf.pos.z = actor.pos.z;
          rf.vel.x = actor.vel.x * 0.45;
          rf.vel.y = Math.max(4.5, actor.vel.y * 0.35 + 4.0);
          rf.vel.z = actor.vel.z * 0.45;
        }
        this.pendingEvents.push({
          ...this.nextEventBase(),
          kind: 'mode',
          event: { type: 'rabbit_drop', actorId: actor.id, actorName: actor.name, passed: Boolean(lookDir) },
        });
        return true;
      }
      return false;
    }
    if (this.settings.mode !== 'ctf') return false;
    if (lookDir) {
      return passFlagForActor(this.ctf, actor, lookDir, ctfEvents, this.colliders, activeFF, this.map);
    }
    dropFlagForActor(this.ctf, actor, ctfEvents, this.colliders, activeFF, this.map);
    return true;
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
    if (bot.vehicleId != null) {
      const vehEvs: VehicleEvent[] = [];
      ejectActorFromVehicle(bot, this.vehicles, vehEvs);
    }
    const dropEvents: CtfEvent[] = [];
    this.dropAnyCarriedFlag(bot, dropEvents, getActiveForceFields(this.baseSystems, this.settings.mode));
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
    const bot = createSingleBot(team, slotIndex, existingIds, 0, this.map);
    this.actors.push(bot);
    return bot;
  }

  setActorVoicePersona(actorId: string, persona: VoicePersona): boolean {
    const actor = this.actors.find((a) => a.id === actorId);
    if (!actor) return false;
    actor.voicePersona = sanitizeVoicePersona(persona);
    return true;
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
    if (actor.vehicleId != null) {
      const vehEvs: VehicleEvent[] = [];
      ejectActorFromVehicle(actor, this.vehicles, vehEvs);
      for (let i = 0; i < vehEvs.length; i++) {
        this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
      }
    }

    const dropEvents: CtfEvent[] = [];
    this.dropAnyCarriedFlag(actor, dropEvents, getActiveForceFields(this.baseSystems, this.settings.mode));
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
    if (actor.vehicleId != null) {
      const vehEvs: VehicleEvent[] = [];
      ejectActorFromVehicle(actor, this.vehicles, vehEvs);
      for (let i = 0; i < vehEvs.length; i++) {
        this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
      }
    }
    const dropEvents: CtfEvent[] = [];
    this.dropAnyCarriedFlag(actor, dropEvents, getActiveForceFields(this.baseSystems, this.settings.mode));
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
    const ffaMode = !MODE_META[this.settings.mode].usesBaseSystems;
    if (!canActorSwapLoadout(this.baseSystems, actor, this.deployables, ffaMode)) {
      const hit = findActorTerminal(this.baseSystems, actor, this.deployables, ffaMode);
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
            x: clamp(waypoint.x, -this.map.softBoundary, this.map.softBoundary),
            y: Number.isFinite(waypoint.y) ? waypoint.y : this.map.getHeight(waypoint.x, waypoint.z),
            z: clamp(waypoint.z, -this.map.softBoundary, this.map.softBoundary),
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
    if (!actor.alive || actor.vehicleId != null) return false;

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


  spawnVehicle(
    actorId: string,
    kind: VehicleKind
  ): { ok: boolean; reason?: string; vehicle?: VehicleState } {
    const actor = this.getActorById(actorId);
    if (!actor) return { ok: false, reason: 'Player not found' };
    const pad = this.baseSystems.teams[actor.team].vehiclePad;
    const vehEvs: VehicleEvent[] = [];
    const res = trySpawnVehicle({
      actor,
      kind,
      pad,
      vehicles: this.vehicles,
      nextVehicleId: this.nextVehicleId,
      mode: this.settings.mode,
      events: vehEvs,
    });
    for (let i = 0; i < vehEvs.length; i++) {
      this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
    }
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, vehicle: res.vehicle };
  }

  interactVehicle(
    actorId: string
  ): { ok: boolean; action?: 'board' | 'eject'; reason?: string } {
    const actor = this.getActorById(actorId);
    if (!actor || !actor.alive) return { ok: false, reason: 'Must be alive.' };
    const vehEvs: VehicleEvent[] = [];
    if (actor.vehicleId != null) {
      const ejected = ejectActorFromVehicle(actor, this.vehicles, vehEvs);
      for (let i = 0; i < vehEvs.length; i++) {
        this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
      }
      return ejected ? { ok: true, action: 'eject' } : { ok: false, reason: 'Not seated.' };
    }
    if (!MODE_META[this.settings.mode].usesBaseSystems) {
      return { ok: false, reason: 'Vehicles disabled in this mode.' };
    }
    const nearest = findNearestBoardableVehicle(actor, this.vehicles);
    if (!nearest) return { ok: false, reason: 'No boardable vehicle in range.' };
    const res = tryBoardVehicle(actor, nearest, vehEvs);
    for (let i = 0; i < vehEvs.length; i++) {
      this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
    }
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, action: 'board' };
  }

  interactOutpost(actorId: string): boolean {
    const actor = this.getActorById(actorId);
    if (!actor || !actor.alive) return false;
    const baseEvs: BaseSystemEvent[] = [];
    const flipped = tryFlipMidfieldSwitch(this.baseSystems, actor, this.settings.mode, baseEvs);
    for (let i = 0; i < baseEvs.length; i++) {
      this.pendingEvents.push({ ...this.nextEventBase(), kind: 'base', event: baseEvs[i] });
    }
    return flipped;
  }

  findControllableTurret(
    team: Team,
    turretId: string
  ): {
    kind: 'base' | 'deploy' | 'outpost';
    turretKind?: TurretKind;
    turretRef?: TurretState;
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
    if (MODE_META[this.settings.mode].usesBaseSystems) {
      const sys = this.baseSystems.teams[team];
      for (let i = 0; i < sys.turrets.length; i++) {
        const t = sys.turrets[i];
        if (t.id === turretId) {
          const spec = TURRET_SPECS[t.turretKind ?? 'plasma'];
          const prefix = i === 0 ? 'WEST ' : i === 1 ? 'EAST ' : '';
          return {
            kind: 'base',
            turretKind: t.turretKind,
            turretRef: t,
            id: t.id,
            label: `${prefix}${spec.label}`,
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
            boltSpeed: spec.speed,
            boltDamage: spec.directDamage,
            fireCooldown: spec.cooldown,
            muzzleYOffset: t.indoor ? -0.45 : 1.85,
          };
        }
      }
      const out = this.baseSystems.midfieldOutpost;
      if (out.owner === team && out.turret.id === turretId) {
        const t = out.turret;
        const spec = TURRET_SPECS[t.turretKind ?? 'mortar'];
        return {
          kind: 'outpost',
          turretKind: t.turretKind,
          turretRef: t,
          id: t.id,
          label: spec.label,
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
          boltSpeed: spec.speed,
          boltDamage: spec.directDamage,
          fireCooldown: spec.cooldown,
          muzzleYOffset: 1.85,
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
    const clampedX = clamp(victim.pos.x, -this.map.hardBoundary + 2, this.map.hardBoundary - 2);
    const clampedZ = clamp(victim.pos.z, -this.map.hardBoundary + 2, this.map.hardBoundary - 2);
    const surf = sampleSupportSurface(clampedX, victim.pos.y + 1.0, clampedZ, this.colliders, null, undefined, this.map);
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
  restartTimeTrial(actor?: ActorState): void {
    const tt = this.modeState.timeTrial;
    tt.active = true;
    tt.started = false;
    tt.finished = false;
    tt.nextGateIndex = 0;
    tt.totalGates = this.map.skiGates.length;
    tt.elapsedSec = 0;
    tt.splitTimes = [];
    tt.peakSpeedMs = 0;
    tt.speedSumMs = 0;
    tt.speedSamples = 0;
    tt.medal = 'none';
    this.ctf.winner = null;
    this.ctf.overtime = false;
    this.modeState.winnerActorId = null;
    this.modeState.winnerActorName = null;
    const target = actor ?? this.actors.find((a) => a.controller === 'human') ?? this.actors[0];
    if (target) {
      this.respawnActor(target);
    }
  }

  kOutActor(actorId: string): boolean {
    const actor = this.getActorById(actorId);
    if (!actor) return false;
    if (this.settings.mode === 'time_trial') {
      this.restartTimeTrial(actor);
      return true;
    }
    if (!actor.alive) return false;
    actor.controlledTurretId = null;
    if (actor.vehicleId != null) {
      const vehEvs: VehicleEvent[] = [];
      ejectActorFromVehicle(actor, this.vehicles, vehEvs);
      for (let i = 0; i < vehEvs.length; i++) {
        this.pendingEvents.push({ ...this.nextEventBase(), kind: 'vehicle', event: vehEvs[i] });
      }
    }
    const dropEvents: CtfEvent[] = [];
    this.dropAnyCarriedFlag(actor, dropEvents, getActiveForceFields(this.baseSystems, this.settings.mode));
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
    const spInfo = this.pickSpawnPoint(actor.team, actor.id);
    const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
    actor.pos.x = spInfo.pos.x;
    actor.pos.y = spInfo.pos.y;
    actor.pos.z = spInfo.pos.z;
    actor.vel.x = 0;
    actor.vel.y = 0;
    actor.vel.z = 0;
    actor.yaw = spInfo.yaw;
    actor.pitch = 0;
    actor.grounded = true;
    actor.skiing = false;
    actor.jetting = false;
    actor.jumpBufferTimer = 0;
    actor.coyoteTimer = 0;
    actor.skiPulseTimer = 0;
    actor.skiChainTimer = 0;
    actor.skiChain = 0;
    actor.groundContactTimer = PHYSICS.GROUND_TRACTION_RAMP_SEC;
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
    actor.vehicleId = null;
    actor.vehicleSeat = -1;
    actor.loadoutSlots = sanitizeLoadoutWeapons(cls.id, actor.loadoutSlots, actor.pack);
    if (!actor.loadoutSlots.includes(actor.weapon)) {
      actor.weapon = actor.loadoutSlots[0];
    }
    actor.alive = true;
    actor.respawnTimer = 0;
    actor.weaponCooldown = 0;
    actor.chaingunSpin = 0;
    actor.chaingunBloom = 0;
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

    // 1998 T1: impact/landing crater damage always bypasses Shield Pack
    const finalDamage = rawDamage;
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
      this.dropAnyCarriedFlag(actor, actionCtfEvents, getActiveForceFields(this.baseSystems, this.settings.mode));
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
    const vehicleEvents: VehicleEvent[] = [];
    const actionCtfEvents: CtfEvent[] = [];
    const activeForceFields = getActiveForceFields(this.baseSystems, this.settings.mode);
    const combatRules = this.getCombatRules();
    const pilotInputsByVehicle = new Map<number, MoveInput>();

    const structureHooks = createStructureDamageHooks(this.baseSystems, baseEvents, {
      vehicles: this.vehicles,
      queryVehicleHit: (from, to, attackerTeam, ignoreVehicleId) => {
        const h = queryVehicleSegmentHit(from, to, this.vehicles, attackerTeam, ignoreVehicleId, this.settings.friendlyFire);
        return h ? { vehicleId: h.vehicle.id, t: h.t, point: h.point } : null;
      },
      applyVehicleHit: (vehicleId, damage, attackerId, attackerTeam) => {
        const v = getVehicleById(this.vehicles, vehicleId);
        if (v) {
          damageVehicle(v, damage, attackerId, attackerTeam, this.vehicles, this.actors, vehicleEvents, fireEvents, structureHooks, combatRules, this.colliders, this.map, activeForceFields);
        }
      },
      onVehicleExplosion: (pos, radius, baseDamage, attackerId, attackerTeam, impactNormal, excludeVehicleId) => {
        for (let vi = 0; vi < this.vehicles.length; vi++) {
          const v = this.vehicles[vi];
          if (!v.active || v.health <= 0) continue;
          if (excludeVehicleId != null && v.id === excludeVehicleId) continue;
          const cfg = VEHICLE_CONFIGS[v.kind];
          const dist = Math.hypot(pos.x - v.pos.x, pos.y - v.pos.y, pos.z - v.pos.z);
          if (
            dist < radius + cfg.radius &&
            hasBlastLineOfSight(
              pos,
              impactNormal,
              [v.pos, { x: v.pos.x, y: v.pos.y + 0.9, z: v.pos.z }],
              this.colliders,
              this.map,
              activeForceFields,
              attackerTeam
            )
          ) {
            const falloff = Math.max(0.25, 1 - Math.max(0, dist - cfg.radius) / Math.max(1, radius));
            damageVehicle(v, baseDamage * falloff, attackerId, attackerTeam, this.vehicles, this.actors, vehicleEvents, fireEvents, structureHooks, combatRules, this.colliders, this.map, activeForceFields);
          }
        }
      },
      onVehicleRepairBeam: (actor, origin, dir, range, healAmount) => {
        // First check vehicle the actor is riding in (passengers repair mid-flight!)
        if (actor.vehicleId != null) {
          const riding = getVehicleById(this.vehicles, actor.vehicleId);
          if (riding && riding.active && riding.team === actor.team && riding.health < riding.maxHealth) {
            repairVehicle(riding, healAmount);
            return { ...riding.pos };
          }
        }
        const lNorm = Math.hypot(dir.x, dir.y, dir.z) || 1;
        const lx = dir.x / lNorm;
        const ly = dir.y / lNorm;
        const lz = dir.z / lNorm;
        for (let vi = 0; vi < this.vehicles.length; vi++) {
          const v = this.vehicles[vi];
          if (!v.active || v.team !== actor.team || v.health >= v.maxHealth) continue;
          const dx = v.pos.x - origin.x;
          const dy = v.pos.y - origin.y;
          const dz = v.pos.z - origin.z;
          const d = Math.hypot(dx, dy, dz);
          if (d > range + VEHICLE_CONFIGS[v.kind].radius || d < 0.1) continue;
          if ((dx * lx + dy * ly + dz * lz) / d >= 0.5) {
            repairVehicle(v, healAmount);
            return { ...v.pos };
          }
        }
        return null;
      },
      onVehicleElfDrain: (actor, origin, dir, range, stepDt) => {
        const lNorm = Math.hypot(dir.x, dir.y, dir.z) || 1;
        const lx = dir.x / lNorm;
        const ly = dir.y / lNorm;
        const lz = dir.z / lNorm;
        for (let vi = 0; vi < this.vehicles.length; vi++) {
          const v = this.vehicles[vi];
          if (!v.active || v.team === actor.team) continue;
          const dx = v.pos.x - origin.x;
          const dy = v.pos.y - origin.y;
          const dz = v.pos.z - origin.z;
          const d = Math.hypot(dx, dy, dz);
          if (d > range + VEHICLE_CONFIGS[v.kind].radius || d < 0.2) continue;
          if ((dx * lx + dy * ly + dz * lz) / d >= 0.85) {
            if (!hasLineOfSightSegment(origin, v.pos, this.colliders, this.map, actor.team, activeForceFields)) continue;
            v.energy = Math.max(0, v.energy - 38 * stepDt);
            const slow = Math.exp(-1.8 * stepDt);
            v.vel.x *= slow;
            v.vel.y *= slow;
            v.vel.z *= slow;
            damageVehicle(v, 10 * stepDt, actor.id, actor.team, this.vehicles, this.actors, vehicleEvents, fireEvents, structureHooks, combatRules, this.colliders, this.map, activeForceFields);
            return { vehicleId: v.id, point: { ...v.pos } };
          }
        }
        return null;
      },
      getVehicleTargetPos: (vehicleId) => {
        const v = getVehicleById(this.vehicles, vehicleId);
        return v && v.active ? { ...v.pos } : null;
      },
      colliders: this.colliders,
      map: this.map,
      deployables: this.deployables,
      beacons: this.beacons,
      weaponEvents: fireEvents,
      mode: this.settings.mode,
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
          getActiveForceFields(this.baseSystems, this.settings.mode),
          combatRules,
          this.map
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
                activeForceFields,
                this.map
              );
              this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
              updateWeaponCooldowns(actor, false, dt);
              this.stepActorRepairKit(actor, Boolean(rawInput.useRepairKit), dt, fireEvents);

              const tYaw = rawInput.yaw;
              const tPitch = clamp(rawInput.pitch, -0.85, 1.1);
              let nextCd: number | undefined;
              if (rawInput.fire && tur.cooldown <= 0) {
                const cosP = Math.cos(tPitch);
                const aimDir: Vec3 = {
                  x: -Math.sin(tYaw) * cosP,
                  y: Math.sin(tPitch),
                  z: -Math.cos(tYaw) * cosP,
                };
                const muzzleOrigin: Vec3 = {
                  x: tur.pos.x,
                  y: tur.pos.y + tur.muzzleYOffset,
                  z: tur.pos.z,
                };
                if (tur.turretRef) {
                  // Shared single source of truth for all 4 turret archetypes
                  let homingActorId: string | null = null;
                  let homingVehicleId: number | null = null;
                  if (tur.turretRef.turretKind === 'rocket') {
                    let bestDot = 0.92;
                    for (let ai = 0; ai < this.actors.length; ai++) {
                      const cand = this.actors[ai];
                      if (!cand.alive || cand.team === actor.team) continue;
                      const dx = cand.pos.x - muzzleOrigin.x;
                      const dy = cand.pos.y + 1.1 - muzzleOrigin.y;
                      const dz = cand.pos.z - muzzleOrigin.z;
                      const d = Math.hypot(dx, dy, dz);
                      if (d > 140 || d < 1) continue;
                      const dot = (dx * aimDir.x + dy * aimDir.y + dz * aimDir.z) / d;
                      if (dot > bestDot) { bestDot = dot; homingActorId = cand.id; homingVehicleId = null; }
                    }
                    for (let vi = 0; vi < this.vehicles.length; vi++) {
                      const cand = this.vehicles[vi];
                      if (!cand.active || cand.team === actor.team) continue;
                      const dx = cand.pos.x - muzzleOrigin.x;
                      const dy = cand.pos.y - muzzleOrigin.y;
                      const dz = cand.pos.z - muzzleOrigin.z;
                      const d = Math.hypot(dx, dy, dz);
                      if (d > 140 || d < 1) continue;
                      const dot = (dx * aimDir.x + dy * aimDir.y + dz * aimDir.z) / d;
                      if (dot > bestDot) { bestDot = dot; homingVehicleId = cand.id; homingActorId = null; }
                    }
                  }
                  fireTurretProjectile({
                    turret: tur.turretRef,
                    muzzleOrigin,
                    aimDir,
                    ownerId: actor.id,
                    team: actor.team,
                    projectiles: this.projectiles,
                    nextProjId: this.nextProjId,
                    weaponEvents: fireEvents,
                    homingTargetId: homingActorId,
                    homingTargetVehicleId: homingVehicleId,
                  });
                  nextCd = tur.turretRef.cooldown;
                } else {
                  const barrelLead = 1.4;
                  const spawnPos: Vec3 = {
                    x: muzzleOrigin.x + aimDir.x * barrelLead,
                    y: muzzleOrigin.y + aimDir.y * barrelLead,
                    z: muzzleOrigin.z + aimDir.z * barrelLead,
                  };
                  const vel: Vec3 = {
                    x: aimDir.x * tur.boltSpeed,
                    y: aimDir.y * tur.boltSpeed,
                    z: aimDir.z * tur.boltSpeed,
                  };
                  this.projectiles.push({
                    id: this.nextProjId.value++,
                    weapon: 'plasma',
                    fromTurret: true,
                    sourceStructureId: tur.id,
                    turretKind: 'plasma',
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
              }
              tur.setAimAndCooldown(tYaw, tPitch, nextCd);
              continue;
            }
          }

          // Seated in vehicle: pilot drives & fires nose weapon; passenger fires own weapons/packs!
          if (actor.vehicleId != null) {
            const v = getVehicleById(this.vehicles, actor.vehicleId);
            if (!v || !v.active) {
              actor.vehicleId = null;
              actor.vehicleSeat = -1;
            } else if (actor.vehicleSeat === 0 && v.pilotId === actor.id) {
              // Pilots sit inside the enclosed armored cockpit; disable personal pack toggle/drain exploit
              actor.packActive = false;
              actor.yaw = rawInput.yaw;
              actor.pitch = rawInput.pitch;
              pilotInputsByVehicle.set(v.id, rawInput);
              updateWeaponCooldowns(actor, false, dt);
              this.stepActorRepairKit(actor, Boolean(rawInput.useRepairKit), dt, fireEvents);
              if (rawInput.passFlag) {
                this.dropAnyCarriedFlag(actor, actionCtfEvents, activeForceFields, getLookDirection(actor.yaw, actor.pitch));
              }
              if (rawInput.fire) {
                tryFireVehicleWeapon(v, actor, this.projectiles, this.nextProjId, fireEvents);
              }
              continue;
            } else {
              // Passenger: free aim + handheld weapons + packs + repair dropship mid-flight
              actor.yaw = rawInput.yaw;
              actor.pitch = rawInput.pitch;
              actor.grounded = false;
              actor.skiing = false;
              actor.jetting = false;
            }
          }

          if (actor.vehicleId == null) {
            stepActorPhysics(
              actor,
              rawInput,
              dt,
              this.colliders,
              this.scratchPhysicsResult,
              activeForceFields,
              this.map
            );
            this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
            if (!actor.alive) break;
          }

          updateWeaponCooldowns(actor, rawInput.fire, dt);
          this.stepActorRepairKit(actor, Boolean(rawInput.useRepairKit), dt, fireEvents);

          const lookDir = getLookDirection(actor.yaw, actor.pitch);
          const isDeployPack = packToDeployableKind(actor.pack) !== null;
          if (isDeployPack && (rawInput.deployPack || rawInput.packToggle)) {
            if (
              tryDeployPack(
                actor,
                lookDir,
                this.deployables,
                this.colliders,
                this.baseSystems,
                this.nextDeployId,
                fireEvents,
                this.map
              )
            ) {
              syncDeployableColliders(this.colliders, this.staticColliderBoxCount, this.deployables);
            }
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
            this.dropAnyCarriedFlag(actor, actionCtfEvents, activeForceFields, lookDir);
          }
          if (rawInput.throwGrenade) {
            tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
          }
          if (rawInput.dropMine) {
            tryThrowMine(actor, lookDir, this.mines, this.nextMineId, fireEvents);
          }
          if (rawInput.placeBeacon) {
            tryPlaceBeacon(actor, lookDir, this.beacons, this.colliders, this.nextBeaconId, fireEvents, this.map);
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
                activeForceFields,
                this.map,
                combatRules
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
                activeForceFields,
                this.map,
                combatRules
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
                activeForceFields,
                this.map,
                combatRules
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
                    activeForceFields,
                    this.map,
                    combatRules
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
        // Bot passenger auto-boarding & bailout over enemy base (STARCREST-085)
        if (
          MODE_META[this.settings.mode].usesBaseSystems &&
          actor.vehicleId == null &&
          (actor.role === 'raider' || actor.role === 'capper')
        ) {
          for (let vi = 0; vi < this.vehicles.length; vi++) {
            const v = this.vehicles[vi];
            if (!v.active || v.team !== actor.team || v.kind === 'scout' || !v.pilotId) continue;
            const pilot = this.getActorById(v.pilotId);
            if (!pilot || pilot.controller !== 'human') continue;
            if (!v.passengerIds.some((p) => p === null)) continue;
            const vSpeed = Math.hypot(v.vel.x, v.vel.y, v.vel.z);
            const vAlt = v.pos.y - this.map.getHeight(v.pos.x, v.pos.z);
            const distToV = Math.hypot(actor.pos.x - v.pos.x, actor.pos.y - v.pos.y, actor.pos.z - v.pos.z);
            if (vSpeed < 14 && vAlt < 6.0 && distToV <= 14.0) {
              // Board if within board radius; else steer toward dropship
              if (distToV <= 6.2) {
                tryBoardVehicle(actor, v, vehicleEvents);
                break;
              }
            }
          }
        } else if (actor.vehicleId != null) {
          const v = getVehicleById(this.vehicles, actor.vehicleId);
          if (!v || !v.active) {
            actor.vehicleId = null;
            actor.vehicleSeat = -1;
          } else {
            const enemyBase = this.map.bases[getEnemyTeam(actor.team)].flagStand;
            const distToEnemyBase = Math.hypot(v.pos.x - enemyBase.x, v.pos.z - enemyBase.z);
            if (distToEnemyBase <= 95 || v.pilotId === null) {
              ejectActorFromVehicle(actor, this.vehicles, vehicleEvents);
            }
          }
        }

        const input = computeBotInput(
          actor,
          this.actors,
          this.ctf,
          dt,
          this.baseSystems,
          this.teamOrders[actor.team],
          this.deployables,
          this.map,
          {
            modeState: this.modeState,
            difficulty: this.settings.botDifficulty,
            colliders: this.colliders,
            activeForceFields,
          },
          this.vehicles
        );
        if (actor.vehicleId == null) {
          stepActorPhysics(
            actor,
            input,
            dt,
            this.colliders,
            this.scratchPhysicsResult,
            activeForceFields,
            this.map
          );
          this.applyCrateringIfNeeded(actor, fireEvents, actionCtfEvents);
          if (!actor.alive) continue;
        } else {
          actor.yaw = input.yaw;
          actor.pitch = input.pitch;
          actor.grounded = false;
          actor.skiing = false;
          actor.jetting = false;
        }

        updateWeaponCooldowns(actor, input.fire, dt);
        this.stepActorRepairKit(actor, Boolean(input.useRepairKit), dt, fireEvents);

        const lookDir = getLookDirection(actor.yaw, actor.pitch);
        stepActorPack(actor, Boolean(input.packToggle), lookDir, this.actors, dt, fireEvents, structureHooks);

        if (input.passFlag) {
          this.dropAnyCarriedFlag(actor, actionCtfEvents, activeForceFields, lookDir);
        }
        if (input.throwGrenade) {
          tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
        }
        if (input.dropMine) {
          tryThrowMine(actor, lookDir, this.mines, this.nextMineId, fireEvents);
        }

        if (input.fire) {
          const botFireCooldownMult = getBotDifficultyTuning(
            this.settings.botDifficulty
          ).fireCooldownMult;
          if (actor.weapon === 'elf') {
            const prevCooldown = actor.weaponCooldown;
            const elfActive = stepElfBeam(
              actor,
              true,
              lookDir,
              this.actors,
              this.colliders,
              dt,
              fireEvents,
              structureHooks,
              activeForceFields,
              this.map,
              combatRules
            );
            if (elfActive && prevCooldown <= 0 && actor.weaponCooldown > 0) {
              actor.weaponCooldown *= botFireCooldownMult;
            }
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
              activeForceFields,
              this.map,
              combatRules
            );
          } else {
            const fired = tryFireWeapon(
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
              activeForceFields,
              this.map,
              combatRules
            );
            if (fired && actor.weaponCooldown > 0) {
              actor.weaponCooldown *= botFireCooldownMult;
            }
          }
        }
      }
    }

    // Step active aerial vehicles & synchronize occupant seat positions
    if (this.vehicles.length > 0) {
      for (let vi = 0; vi < this.vehicles.length; vi++) {
        const v = this.vehicles[vi];
        if (!v.active) continue;
        const pInput = pilotInputsByVehicle.get(v.id) ?? null;
        stepVehiclePhysics(v, pInput, dt, this.map, this.colliders, activeForceFields, vehicleEvents);
        if (v.health <= 0 && v.active) {
          destroyVehicle(v, this.vehicles, this.actors, v.pilotId, null, vehicleEvents, fireEvents, structureHooks, combatRules, this.colliders, this.map, activeForceFields);
        } else if (v.active && isVehicleEmpty(v) && v.abandonTimer >= VEHICLE_ABANDON_SEC) {
          v.active = false;
        }
      }
      syncSeatedActorsToVehicles(this.vehicles, this.actors);
      compactInactiveVehicles(this.vehicles);
    }

    // Update per-actor top speed telemetry
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive) continue;
      const spd = Math.hypot(a.vel.x, a.vel.z);
      if (spd > (a.topSpeedMs ?? 0)) {
        a.topSpeedMs = spd;
      }
    }

    const flagCarrierIds = new Set<string>();
    if (this.ctf.flags.crimson_talon.status === 'CARRIED' && this.ctf.flags.crimson_talon.carrierId) {
      flagCarrierIds.add(this.ctf.flags.crimson_talon.carrierId);
    }
    if (this.ctf.flags.azure_spire.status === 'CARRIED' && this.ctf.flags.azure_spire.carrierId) {
      flagCarrierIds.add(this.ctf.flags.azure_spire.carrierId);
    }
    if (this.modeState.rabbitCarrierId) {
      flagCarrierIds.add(this.modeState.rabbitCarrierId);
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
      this.pilotedTurretScratch,
      this.map,
      combatRules,
      this.beacons,
      this.vehicles,
      flagCarrierIds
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
      this.pilotedTurretScratch,
      this.map,
      combatRules,
      this.beacons,
      flagCarrierIds
    );
    syncDeployableColliders(this.colliders, this.staticColliderBoxCount, this.deployables);
    const postBaseFF = getActiveForceFields(this.baseSystems, this.settings.mode);
    stepMines(this.mines, this.actors, this.colliders, dt, structureHooks, fireEvents, postBaseFF, this.map, combatRules);
    stepBeacons(this.beacons, dt);
    stepPaintedTargets(this.paintedTargets, dt);

    const projEvents = stepProjectiles(
      this.projectiles,
      this.actors,
      this.colliders,
      dt,
      structureHooks,
      postBaseFF,
      this.map,
      combatRules
    );
    syncDeployableColliders(this.colliders, this.staticColliderBoxCount, this.deployables);

    const allWeaponEvents: WeaponEvent[] = [...fireEvents, ...leadEvents, ...projEvents];
    const killDropEvents: CtfEvent[] = [...actionCtfEvents];

    for (let i = 0; i < allWeaponEvents.length; i++) {
      const ev = allWeaponEvents[i];
      if (ev.type === 'hit') {
        if (ev.airshot && ev.attackerId !== ev.victimId) {
          const attacker = this.getActorById(ev.attackerId);
          if (attacker) {
            attacker.midairHits = (attacker.midairHits ?? 0) + 1;
            if (ev.weapon === 'discus') {
              attacker.bluePlates = (attacker.bluePlates ?? 0) + 1;
              if (this.settings.mode !== 'dm' && this.settings.mode !== 'rabbit') {
                attacker.score = (attacker.score ?? 0) + 20;
              }
            }
          }
        }
      } else if (ev.type === 'kill') {
        const attacker = this.getActorById(ev.attackerId);
        const victim = this.getActorById(ev.victimId);
        const killedRabbit = Boolean(
          this.settings.mode === 'rabbit' &&
            victim &&
            this.modeState.rabbitCarrierId === victim.id
        );
        if (attacker && victim && attacker.id !== victim.id) {
          if (ev.teamkill) {
            attacker.kills = Math.max(0, attacker.kills - 1);
            attacker.score = Math.max(0, (attacker.score ?? 0) - 10);
          } else {
            attacker.kills += 1;
            if (this.settings.mode === 'dm') {
              attacker.score = attacker.kills;
            } else if (this.settings.mode === 'rabbit') {
              if (killedRabbit) {
                attacker.score = (attacker.score ?? 0) + RABBIT_SCORING.KILL_RABBIT_BONUS;
              }
            } else {
              attacker.score = (attacker.score ?? 0) + 10;
            }
          }
        }
        if (victim) {
          victim.repairKitTimer = 0;
          victim.controlledTurretId = null;
          if (victim.vehicleId != null) {
            ejectActorFromVehicle(victim, this.vehicles, vehicleEvents, 4.0);
          }
          this.dropAnyCarriedFlag(victim, killDropEvents, postBaseFF);
          this.spawnDeathDrop(victim);
        }
      } else if (ev.type === 'flag_concuss') {
        const victim = this.getActorById(ev.victimId);
        if (victim) {
          if (this.settings.mode === 'rabbit') {
            if (this.modeState.rabbitCarrierId === victim.id) {
              const dropped = this.dropAnyCarriedFlag(victim, killDropEvents, postBaseFF);
              if (dropped) {
                const rf = this.ctf.flags.crimson_talon;
                rf.pickupLockoutId = victim.id;
                rf.pickupLockoutTimer = 1.2;
              }
            }
          } else {
            concussFlagForActor(this.ctf, victim, killDropEvents, this.colliders, postBaseFF, this.map);
          }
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

    for (let i = 0; i < vehicleEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'vehicle',
        event: vehicleEvents[i],
      });
    }

    for (let i = 0; i < baseEvents.length; i++) {
      const bev = baseEvents[i];
      if (
        bev.type === 'generator_down' ||
        bev.type === 'radar_down' ||
        bev.type === 'turret_down' ||
        bev.type === 'terminal_down'
      ) {
        const attacker = bev.attackerId ? this.getActorById(bev.attackerId) : undefined;
        if (attacker && attacker.team !== bev.team) {
          attacker.genKills = (attacker.genKills ?? 0) + 1;
          const pts =
            bev.type === 'generator_down'
              ? DND_SCORING.GENERATOR
              : bev.type === 'radar_down'
                ? DND_SCORING.RADAR
                : bev.type === 'turret_down'
                  ? DND_SCORING.TURRET
                  : DND_SCORING.TERMINAL;
          if (this.settings.mode !== 'dm' && this.settings.mode !== 'rabbit') {
            attacker.score = (attacker.score ?? 0) + pts;
          }
        }
        if (this.settings.mode === 'dnd') {
          const structKey =
            bev.type === 'generator_down'
              ? `${bev.team}_gen`
              : bev.type === 'radar_down'
                ? `${bev.team}_radar`
                : bev.type === 'turret_down'
                  ? bev.turretId
                  : bev.terminalId;
          const cd = this.modeState.dndStructureCooldowns[structKey] ?? 0;
          if (cd <= 0 && this.ctf.winner === null) {
            const scoringTeam = getEnemyTeam(bev.team);
            const pts =
              bev.type === 'generator_down'
                ? DND_SCORING.GENERATOR
                : bev.type === 'radar_down'
                  ? DND_SCORING.RADAR
                  : bev.type === 'turret_down'
                    ? DND_SCORING.TURRET
                    : DND_SCORING.TERMINAL;
            const kind =
              bev.type === 'generator_down'
                ? 'generator'
                : bev.type === 'radar_down'
                  ? 'radar'
                  : bev.type === 'turret_down'
                    ? 'turret'
                    : 'terminal';
            this.ctf.score[scoringTeam] += pts;
            this.modeState.dndStructureCooldowns[structKey] = DND_SCORING.STRUCTURE_COOLDOWN_SEC;
            outEvents.push({
              ...this.nextEventBase(),
              kind: 'mode',
              event: {
                type: 'dnd_structure_scored',
                scoringTeam,
                structureKind: kind,
                points: pts,
                newScore: this.ctf.score[scoringTeam],
              },
            });
          }
        }
      }
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'base',
        event: bev,
      });
    }

    for (let i = 0; i < killDropEvents.length; i++) {
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: killDropEvents[i],
      });
    }

    this.stepActiveMode(dt, postBaseFF, outEvents);

    this.recordPoseHistory();
    return outEvents;
  }

  private declareModeWinner(
    winnerTeam: Team | 'draw',
    winnerActorId: string | null,
    winnerActorName: string | null,
    outEvents: SimEvent[]
  ): void {
    this.ctf.winner = winnerTeam;
    this.modeState.winnerActorId = winnerActorId;
    this.modeState.winnerActorName = winnerActorName;
    outEvents.push({
      ...this.nextEventBase(),
      kind: 'mode',
      event: {
        type: 'mode_match_end',
        mode: this.settings.mode,
        winnerTeam,
        winnerActorId,
        winnerActorName,
      },
    });
    outEvents.push({
      ...this.nextEventBase(),
      kind: 'ctf',
      event: { type: 'match_end', winner: winnerTeam },
    });
  }

  private stepActiveMode(
    dt: number,
    activeFF: { crimson_talon: boolean; azure_spire: boolean },
    outEvents: SimEvent[]
  ): void {
    if (this.ctf.winner !== null) return;
    const mode = this.settings.mode;

    if (mode === 'ctf') {
      const ctfEvents = stepCtf(
        this.ctf,
        this.actors,
        dt,
        this.colliders,
        false,
        activeFF,
        this.map,
        this.settings.scoreLimit
      );
      for (let i = 0; i < ctfEvents.length; i++) {
        const ce = ctfEvents[i];
        outEvents.push({
          ...this.nextEventBase(),
          kind: 'ctf',
          event: ce,
        });
        if (ce.type === 'overtime_start') {
          outEvents.push({
            ...this.nextEventBase(),
            kind: 'mode',
            event: { type: 'overtime_start', durationSec: ce.durationSec },
          });
        }
      }
      return;
    }

    // Time-Trial mode
    if (mode === 'time_trial') {
      const tt = this.modeState.timeTrial;
      const runner = this.actors.find((a) => a.controller === 'human' && a.alive) ?? this.actors.find((a) => a.alive);
      if (!runner || tt.finished) return;
      const gates = this.map.skiGates;
      if (tt.started) {
        tt.elapsedSec += dt;
        const spd = Math.hypot(runner.vel.x, runner.vel.z);
        if (spd > tt.peakSpeedMs) tt.peakSpeedMs = spd;
        tt.speedSumMs += spd;
        tt.speedSamples += 1;
      }
      const nextGate = gates[tt.nextGateIndex];
      if (nextGate) {
        const dist = Math.hypot(
          runner.pos.x - nextGate.pos.x,
          runner.pos.y + 1.0 - nextGate.pos.y,
          runner.pos.z - nextGate.pos.z
        );
        if (dist <= nextGate.radius) {
          if (tt.nextGateIndex === 0) {
            tt.started = true;
            tt.elapsedSec = 0;
            tt.splitTimes = [0];
          } else {
            tt.splitTimes.push(tt.elapsedSec);
          }
          outEvents.push({
            ...this.nextEventBase(),
            kind: 'mode',
            event: {
              type: 'time_trial_gate',
              gateIndex: tt.nextGateIndex,
              totalGates: gates.length,
              elapsedSec: tt.elapsedSec,
            },
          });
          tt.nextGateIndex += 1;
          if (tt.nextGateIndex >= gates.length) {
            tt.finished = true;
            tt.medal = computeTimeTrialMedal(tt.elapsedSec, this.map.timeTrialParSec);
            outEvents.push({
              ...this.nextEventBase(),
              kind: 'mode',
              event: {
                type: 'time_trial_finish',
                elapsedSec: tt.elapsedSec,
                medal: tt.medal,
                peakSpeedMs: tt.peakSpeedMs,
              },
            });
            this.declareModeWinner(runner.team, runner.id, runner.name, outEvents);
          }
        }
      }
      return;
    }

    // Shared countdown for Rabbit, C&H, D&D, DM
    this.ctf.matchTimeRemaining = Math.max(0, this.ctf.matchTimeRemaining - dt);

    if (mode === 'rabbit') {
      const rf = this.ctf.flags.crimson_talon;
      if (rf.status === 'CARRIED') {
        const carrier = rf.carrierId ? this.getActorById(rf.carrierId) : undefined;
        if (!carrier || !carrier.alive) {
          if (carrier) {
            this.dropAnyCarriedFlag(carrier, [], activeFF);
          } else {
            returnFlagToBase(rf);
            this.modeState.rabbitCarrierId = null;
          }
        } else {
          this.modeState.rabbitCarrierId = carrier.id;
          rf.pos.x = carrier.pos.x;
          rf.pos.y = carrier.pos.y + 2.3;
          rf.pos.z = carrier.pos.z;
          this.modeState.rabbitScoreAccumSec += dt;
          while (this.modeState.rabbitScoreAccumSec >= RABBIT_SCORING.HOLD_TICK_INTERVAL_SEC) {
            this.modeState.rabbitScoreAccumSec -= RABBIT_SCORING.HOLD_TICK_INTERVAL_SEC;
            carrier.score = (carrier.score ?? 0) + 1;
          }
        }
      } else if (rf.status === 'DROPPED') {
        this.modeState.rabbitCarrierId = null;
        const expired = stepDroppedFlagPhysics(rf, dt, this.colliders, activeFF, this.map);
        if (expired) {
          returnFlagToBase(rf);
          outEvents.push({
            ...this.nextEventBase(),
            kind: 'mode',
            event: { type: 'rabbit_return' },
          });
        }
      } else {
        this.modeState.rabbitCarrierId = null;
      }

      // Check Rabbit pickup if flag is loose
      if (rf.status !== 'CARRIED') {
        for (let i = 0; i < this.actors.length; i++) {
          const a = this.actors[i];
          if (!a.alive) continue;
          const lockedOut =
            rf.status === 'DROPPED' &&
            rf.pickupLockoutId === a.id &&
            (rf.pickupLockoutTimer ?? 0) > 0;
          if (lockedOut) continue;
          const d = Math.hypot(a.pos.x - rf.pos.x, a.pos.y + 1.0 - rf.pos.y, a.pos.z - rf.pos.z);
          if (d <= CTF.FLAG_TOUCH_RADIUS) {
            rf.status = 'CARRIED';
            rf.carrierId = a.id;
            rf.dropTimer = 0;
            this.modeState.rabbitCarrierId = a.id;
            this.modeState.rabbitScoreAccumSec = 0;
            outEvents.push({
              ...this.nextEventBase(),
              kind: 'mode',
              event: { type: 'rabbit_grab', actorId: a.id, actorName: a.name, team: a.team },
            });
            break;
          }
        }
      }

      // Check Rabbit score limit or timeout
      let leader: ActorState | null = null;
      for (let i = 0; i < this.actors.length; i++) {
        const a = this.actors[i];
        if (!leader || (a.score ?? 0) > (leader.score ?? 0)) {
          leader = a;
        }
      }
      if (leader && (leader.score ?? 0) >= this.settings.scoreLimit) {
        this.declareModeWinner(leader.team, leader.id, leader.name, outEvents);
        return;
      }
      if (this.ctf.matchTimeRemaining <= 0) {
        if (leader && (leader.score ?? 0) > 0) {
          this.declareModeWinner(leader.team, leader.id, leader.name, outEvents);
        } else {
          this.declareModeWinner('draw', null, null, outEvents);
        }
      }
      return;
    }

    if (mode === 'cnh') {
      const cps = this.modeState.controlPoints;
      let ctOwned = 0;
      let asOwned = 0;
      for (let i = 0; i < cps.length; i++) {
        const cp = cps[i];
        if (cp.flipCooldown > 0) cp.flipCooldown = Math.max(0, cp.flipCooldown - dt);
        if (cp.flipCooldown <= 0) {
          for (let a = 0; a < this.actors.length; a++) {
            const actor = this.actors[a];
            if (!actor.alive || cp.owner === actor.team) continue;
            const hd = Math.hypot(actor.pos.x - cp.pos.x, actor.pos.z - cp.pos.z);
            if (hd <= cp.captureRadius && Math.abs(actor.pos.y - cp.pos.y) <= 4.5) {
              cp.owner = actor.team;
              cp.flipCooldown = 2.0;
              actor.score = (actor.score ?? 0) + 25;
              if (i === 0) {
                syncOutpostOwner(this.baseSystems, cp.owner, true);
              }
              outEvents.push({
                ...this.nextEventBase(),
                kind: 'mode',
                event: {
                  type: 'control_point_captured',
                  cpId: cp.id,
                  label: cp.label,
                  team: actor.team,
                  actorId: actor.id,
                  actorName: actor.name,
                },
              });
              break;
            }
          }
        }
        if (cp.owner === 'crimson_talon') ctOwned += 1;
        else if (cp.owner === 'azure_spire') asOwned += 1;
      }

      const ctRate = ctOwned + (cps.length > 0 && ctOwned === cps.length ? 1 : 0);
      const asRate = asOwned + (cps.length > 0 && asOwned === cps.length ? 1 : 0);
      this.modeState.cnhAccum.crimson_talon += ctRate * dt;
      this.modeState.cnhAccum.azure_spire += asRate * dt;
      if (this.modeState.cnhAccum.crimson_talon >= 1.0) {
        const add = Math.floor(this.modeState.cnhAccum.crimson_talon);
        this.modeState.cnhAccum.crimson_talon -= add;
        this.ctf.score.crimson_talon += add;
      }
      if (this.modeState.cnhAccum.azure_spire >= 1.0) {
        const add = Math.floor(this.modeState.cnhAccum.azure_spire);
        this.modeState.cnhAccum.azure_spire -= add;
        this.ctf.score.azure_spire += add;
      }
      if (
        this.ctf.score.crimson_talon >= this.settings.scoreLimit ||
        (this.ctf.overtime && this.ctf.score.crimson_talon > this.ctf.score.azure_spire)
      ) {
        this.declareModeWinner('crimson_talon', null, null, outEvents);
        return;
      }
      if (
        this.ctf.score.azure_spire >= this.settings.scoreLimit ||
        (this.ctf.overtime && this.ctf.score.azure_spire > this.ctf.score.crimson_talon)
      ) {
        this.declareModeWinner('azure_spire', null, null, outEvents);
        return;
      }
      if (this.ctf.matchTimeRemaining <= 0) {
        if (this.ctf.score.crimson_talon > this.ctf.score.azure_spire) {
          this.declareModeWinner('crimson_talon', null, null, outEvents);
        } else if (this.ctf.score.azure_spire > this.ctf.score.crimson_talon) {
          this.declareModeWinner('azure_spire', null, null, outEvents);
        } else if (!this.ctf.overtime) {
          this.ctf.overtime = true;
          this.ctf.matchTimeRemaining = OVERTIME_MAX_SEC;
          outEvents.push({
            ...this.nextEventBase(),
            kind: 'mode',
            event: { type: 'overtime_start', durationSec: OVERTIME_MAX_SEC },
          });
        } else {
          this.declareModeWinner('draw', null, null, outEvents);
        }
      }
      return;
    }

    if (mode === 'dnd') {
      for (const k of Object.keys(this.modeState.dndStructureCooldowns)) {
        const next = Math.max(0, this.modeState.dndStructureCooldowns[k] - dt);
        if (next <= 0) delete this.modeState.dndStructureCooldowns[k];
        else this.modeState.dndStructureCooldowns[k] = next;
      }
      const teams: Team[] = ['crimson_talon', 'azure_spire'];
      for (let t = 0; t < teams.length; t++) {
        const defending = teams[t];
        const attacking = getEnemyTeam(defending);
        if (!this.baseSystems.teams[defending].generator.online) {
          this.modeState.dndBleedAccum[attacking] += dt;
          while (this.modeState.dndBleedAccum[attacking] >= DND_SCORING.GEN_DOWN_BLEED_INTERVAL_SEC) {
            this.modeState.dndBleedAccum[attacking] -= DND_SCORING.GEN_DOWN_BLEED_INTERVAL_SEC;
            this.ctf.score[attacking] += 1;
          }
        }
      }
      if (
        this.ctf.score.crimson_talon >= this.settings.scoreLimit ||
        (this.ctf.overtime && this.ctf.score.crimson_talon > this.ctf.score.azure_spire)
      ) {
        this.declareModeWinner('crimson_talon', null, null, outEvents);
        return;
      }
      if (
        this.ctf.score.azure_spire >= this.settings.scoreLimit ||
        (this.ctf.overtime && this.ctf.score.azure_spire > this.ctf.score.crimson_talon)
      ) {
        this.declareModeWinner('azure_spire', null, null, outEvents);
        return;
      }
      if (this.ctf.matchTimeRemaining <= 0) {
        if (this.ctf.score.crimson_talon > this.ctf.score.azure_spire) {
          this.declareModeWinner('crimson_talon', null, null, outEvents);
        } else if (this.ctf.score.azure_spire > this.ctf.score.crimson_talon) {
          this.declareModeWinner('azure_spire', null, null, outEvents);
        } else if (!this.ctf.overtime) {
          this.ctf.overtime = true;
          this.ctf.matchTimeRemaining = OVERTIME_MAX_SEC;
          outEvents.push({
            ...this.nextEventBase(),
            kind: 'mode',
            event: { type: 'overtime_start', durationSec: OVERTIME_MAX_SEC },
          });
        } else {
          this.declareModeWinner('draw', null, null, outEvents);
        }
      }
      return;
    }

    if (mode === 'dm') {
      let leader: ActorState | null = null;
      for (let i = 0; i < this.actors.length; i++) {
        const a = this.actors[i];
        if (!leader || a.kills > leader.kills) {
          leader = a;
        }
      }
      if (leader && leader.kills >= this.settings.scoreLimit) {
        this.declareModeWinner(leader.team, leader.id, leader.name, outEvents);
        return;
      }
      if (this.ctf.matchTimeRemaining <= 0) {
        if (leader && leader.kills > 0) {
          this.declareModeWinner(leader.team, leader.id, leader.name, outEvents);
        } else {
          this.declareModeWinner('draw', null, null, outEvents);
        }
      }
    }
  }
}
