import {
  canActorSwapLoadout,
  createBaseSystemsState,
  createStructureDamageHooks,
  findActorTerminal,
  stepBaseSystems,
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
  getActorMaxEnergy,
  PHYSICS,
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
import { getLookDirection, stepActorPhysics } from './physics';
import { getHeight } from './terrain';
import type {
  ActorState,
  ArmorClassId,
  BotRole,
  MoveInput,
  PackId,
  PlayerCommand,
  ProjectileState,
  QuickCommKey,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';
import {
  stepActorPack,
  stepProjectiles,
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
};

export const QUICK_COMM_KEYS: readonly QuickCommKey[] = ['S', 'C', 'D', 'G', 'A', 'F', 'T', 'H'];

export const QUICK_COMM_COOLDOWN_SEC = 2.0;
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
    w === 'plasma'
  );
}

export class MatchSimulation {
  readonly colliders: WorldColliders;
  readonly config: Required<MatchSimConfig>;
  tick = 0;
  actors: ActorState[] = [];
  projectiles: ProjectileState[] = [];
  ctf: CtfState;
  baseSystems: BaseSystemsState;

  private rng: () => number;
  private nextProjId = { value: 1 };
  private nextEventId = 1;
  private spawnCounter = 0;
  private pendingEvents: SimEvent[] = [];
  private readonly lastCommTimeSec = new Map<string, number>();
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
    this.spawnCounter = 0;
    this.projectiles = [];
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

    // Mark/update active actors in-place to avoid per-tick GC churn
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

  /**
   * Samples linearly-interpolated actor poses `rewindSec` in the past (strictly clamped to
   * `[0, MAX_HITSCAN_REWIND_SEC]`) into a reusable caller-owned Map (zero per-shot GC).
   */
  sampleRewoundPoses(rewindSec: number, out: Map<string, RewoundActorPose>): boolean {
    if (this.poseHistoryCount <= 0) return false;
    const clampedRewind = Number.isFinite(rewindSec)
      ? clamp(rewindSec, 0, MAX_HITSCAN_REWIND_SEC)
      : 0;
    const latestIdx = (this.poseHistoryHead - 1 + POSE_HISTORY_CAPACITY) % POSE_HISTORY_CAPACITY;
    const latest = this.poseHistory[latestIdx];
    const currentTime = Math.max(latest.timeSec, this.tick * PHYSICS.FIXED_DT);
    const targetTime = currentTime - clampedRewind;

    // Locate bracketing history slots s0 (<= targetTime) and s1 (>= targetTime)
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
    const alpha =
      span > 1e-6 ? clamp((targetTime - s0.timeSec) / span, 0, 1) : 1;

    // Remove stale IDs not present in either bracketing slot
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
      }));

    this.reset(seed);
    for (const h of humans) {
      const created = this.addHumanPlayer(h.id, h.name, h.team);
      created.isPlayer = h.isPlayer;
      applyArmorClassToActor(created, h.armorClass, h.pack);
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
      beltGrenades: cls.maxBeltGrenades,
      beltGrenadeCooldown: 0,
      loadoutSlots: [...cls.defaultWeapons] as [WeaponId, WeaponId, WeaponId],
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
      ammo: createDefaultAmmo(),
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
   * Selects armor class and pack when the actor is dead/spawning OR standing at
   * a powered friendly/midfield Inventory Terminal.
   */
  selectLoadout(
    actorId: string,
    armorClass: ArmorClassId,
    pack?: PackId
  ): { ok: boolean; reason?: string } {
    const actor = this.getActorById(actorId);
    if (!actor) return { ok: false, reason: 'Player not found' };
    if (!canActorSwapLoadout(this.baseSystems, actor)) {
      const hit = findActorTerminal(this.baseSystems, actor);
      return {
        ok: false,
        reason:
          hit && !hit.powered
            ? 'Terminal offline — repair Base Generator.'
            : 'Must be at a powered Inventory Terminal (or respawning) to switch loadout.',
      };
    }
    applyArmorClassToActor(actor, armorClass, pack);
    return { ok: true };
  }

  /**
   * Tactical Respawn / K-Out ([K]): drops any carried flag and initiates respawn.
   */
  kOutActor(actorId: string): boolean {
    const actor = this.getActorById(actorId);
    if (!actor || !actor.alive) return false;
    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(this.ctf, actor, dropEvents, this.colliders);
    for (let i = 0; i < dropEvents.length; i++) {
      this.pendingEvents.push({
        ...this.nextEventBase(),
        kind: 'ctf',
        event: dropEvents[i],
      });
    }
    actor.alive = false;
    actor.health = 0;
    actor.packActive = false;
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
    actor.beltGrenades = cls.maxBeltGrenades;
    actor.beltGrenadeCooldown = 0;
    actor.loadoutSlots = [...cls.defaultWeapons] as [WeaponId, WeaponId, WeaponId];
    if (!actor.loadoutSlots.includes(actor.weapon)) {
      actor.weapon = actor.loadoutSlots[0];
    }
    actor.alive = true;
    actor.respawnTimer = 0;
    actor.weaponCooldown = 0;
    actor.chaingunSpin = 0;
    const fullAmmo = createDefaultAmmo();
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
    };
  }

  step(
    dt: number,
    humanInputs: ReadonlyMap<string, PlayerCommand | readonly PlayerCommand[]>,
    leadSecByActor?: ReadonlyMap<string, number>,
    hitscanRewindSecByActor?: ReadonlyMap<string, number>
  ): SimEvent[] {
    this.tick += 1;
    const outEvents: SimEvent[] = this.drainPendingEvents();

    if (this.ctf.winner !== null) {
      return outEvents;
    }

    const fireEvents: WeaponEvent[] = [];
    const leadEvents: WeaponEvent[] = [];
    const baseEvents: BaseSystemEvent[] = [];
    const actionCtfEvents: CtfEvent[] = [];
    const structureHooks = createStructureDamageHooks(this.baseSystems, baseEvents);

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
          const input = this.sanitizeCommand(actor, cmds[c]);
          stepActorPhysics(actor, input, dt, this.colliders);
          updateWeaponCooldowns(actor, input.fire, dt);
          const lookDir = getLookDirection(actor.yaw, actor.pitch);
          stepActorPack(actor, Boolean(input.packToggle), lookDir, this.actors, dt, fireEvents, structureHooks);

          if (input.passFlag) {
            passFlagForActor(this.ctf, actor, lookDir, actionCtfEvents, this.colliders);
          }
          if (input.throwGrenade) {
            tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
          }

          if (input.fire) {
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
              rewoundForShot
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
                const evs = stepProjectiles(single, this.actors, this.colliders, leadSec, structureHooks);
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
      } else {
        const input = computeBotInput(actor, this.actors, this.ctf, dt, this.baseSystems);
        stepActorPhysics(actor, input, dt, this.colliders);
        updateWeaponCooldowns(actor, input.fire, dt);
        const lookDir = getLookDirection(actor.yaw, actor.pitch);
        stepActorPack(actor, Boolean(input.packToggle), lookDir, this.actors, dt, fireEvents, structureHooks);

        if (input.throwGrenade) {
          tryThrowBeltGrenade(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
        }

        if (input.fire) {
          tryFireWeapon(
            actor,
            lookDir,
            this.projectiles,
            this.nextProjId,
            fireEvents,
            this.rng,
            this.actors,
            this.colliders,
            structureHooks
          );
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
      fireEvents
    );
    for (let i = 0; i < stepBaseEvents.length; i++) {
      baseEvents.push(stepBaseEvents[i]);
    }

    const projEvents = stepProjectiles(
      this.projectiles,
      this.actors,
      this.colliders,
      dt,
      structureHooks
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
          dropFlagForActor(this.ctf, victim, killDropEvents, this.colliders);
        }
      } else if (ev.type === 'flag_concuss') {
        const victim = this.getActorById(ev.victimId);
        if (victim) {
          concussFlagForActor(this.ctf, victim, killDropEvents, this.colliders);
        }
      }
      outEvents.push({
        ...this.nextEventBase(),
        kind: 'weapon',
        event: ev,
      });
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

    const ctfEvents = stepCtf(this.ctf, this.actors, dt, this.colliders, false);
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
