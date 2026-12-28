import { PHYSICS } from '../../src/game/config';
import type { TelemetryStore } from './telemetryStore';
import { HITSCAN_INTERP_BUFFER_SEC, MAX_HITSCAN_REWIND_SEC, MatchSimulation, type SimEvent } from '../../src/game/sim';
import type {
  ArmorClassId,
  PackId,
  PlayerCommand,
  QuickCommKey,
  RoomPrivacy,
  RoomSummary,
  RosterEntry,
  Team,
  TeamOrderKind,
  Vec3,
  WeaponId,
} from '../../src/game/types';
import {
  encodeServerSnapshot,
  type ServerControlMessage,
  type ServerSnapshot,
  type SnapshotActor,
  type SnapshotProjectile,
} from '../../src/net/protocol';

const TICK_NS = BigInt(Math.round(PHYSICS.FIXED_DT * 1e9));
const MAX_SUBSTEPS = 4;
const SNAPSHOT_EVERY_N_TICKS = 3; // 20 Hz from 60 Hz sim
const REMATCH_DELAY_SEC = 10.0;
const RATE_LIMIT_TOKENS_PER_SEC = 75;
const TEAM_ORDER_COOLDOWN_MS = 500;
const TURRET_CONTROL_COOLDOWN_MS = 250;
const RATE_LIMIT_MAX_BURST = 24;
const MAX_COMMANDS_PER_TICK = 2;
const CATCHUP_QUEUE_THRESHOLD = 3;
const MAX_QUEUE_LEN = 16;

export interface RoomClientSocket {
  readonly clientId: string;
  callsign: string;
  pingMs: number;
  sendBinary(data: Uint8Array): void;
  sendJson(msg: ServerControlMessage): void;
}

interface ConnectedPlayer {
  socket: RoomClientSocket;
  actorId: string;
  slotId: number;
  lastAckSeq: number;
  lastQueuedSeq: number;
  cmdQueue: PlayerCommand[];
  rateTokens: number;
  lastTokenRefillMs: number;
  lastTeamOrderMs: number;
  lastTurretControlMs: number;
}

export interface MatchRoomOptions {
  code: string;
  name: string;
  privacy: RoomPrivacy;
  botBackfill: boolean;
  seed?: number;
  teamSize?: number;
  autoStart?: boolean;
  telemetryStore?: TelemetryStore;
}

export class MatchRoom {
  readonly code: string;
  readonly name: string;
  readonly privacy: RoomPrivacy;
  readonly botBackfill: boolean;
  readonly maxHumans: number;
  readonly sim: MatchSimulation;

  private readonly clients = new Map<string, ConnectedPlayer>();
  private readonly slotByActorId = new Map<string, number>();
  private readonly usedSlots = new Set<number>();
  private readonly snapshotScratch = new ArrayBuffer(8192);

  private pendingEvents: SimEvent[] = [];
  private rematchCountdownSec = 0;
  private emptySinceMs: number | null = Date.now();
  private lastHrNs: bigint = process.hrtime.bigint();
  private accumNs = 0n;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private readonly telemetryStore?: TelemetryStore;
  private readonly tickDurationsMs: number[] = [];
  private matchStartTick = 0;
  private genOnlineTicks = 0;
  private genTotalTicks = 0;

  constructor(opts: MatchRoomOptions) {
    this.code = opts.code;
    this.name = opts.name;
    this.privacy = opts.privacy;
    // Enforce spec invariant: botBackfill=false only honored for private rooms
    this.botBackfill = opts.privacy === 'private' ? opts.botBackfill : true;
    this.telemetryStore = opts.telemetryStore;
    const teamSize = opts.teamSize ?? 5;
    this.maxHumans = teamSize * 2;
    this.sim = new MatchSimulation({
      seed: opts.seed ?? Math.floor(Math.random() * 0x7fffffff),
      teamSize,
      botBackfill: this.botBackfill,
    });
    this.syncSlotAssignments();
    if (opts.autoStart !== false) {
      this.startLoop();
    }
  }

  get humanCount(): number {
    return this.clients.size;
  }

  isFull(): boolean {
    return this.clients.size >= this.maxHumans;
  }

  getEmptyDurationMs(nowMs = Date.now()): number {
    if (this.clients.size > 0 || this.emptySinceMs === null) return 0;
    return Math.max(0, nowMs - this.emptySinceMs);
  }

  getEmptySinceMs(): number | null {
    if (this.clients.size > 0) return null;
    return this.emptySinceMs;
  }

  resendRoomJoined(clientId: string): boolean {
    const player = this.clients.get(clientId);
    if (!player) return false;
    this.syncSlotAssignments();
    player.socket.sendJson({
      type: 'room_joined',
      room: this.getSummary(),
      localActorId: player.actorId,
      localSlotId: player.slotId,
      roster: this.getRoster(),
      seed: this.sim.config.seed,
    });
    this.sendSnapshotToClient(player);
    return true;
  }

  getSummary(): RoomSummary {
    return {
      code: this.code,
      name: this.name,
      privacy: this.privacy,
      botBackfill: this.botBackfill,
      humanCount: this.clients.size,
      maxHumans: this.maxHumans,
      score: {
        crimson_talon: this.sim.ctf.score.crimson_talon,
        azure_spire: this.sim.ctf.score.azure_spire,
      },
      matchTimeRemaining: this.sim.ctf.matchTimeRemaining,
    };
  }

  private allocateSlotId(): number {
    for (let s = 0; s < 126; s++) {
      if (!this.usedSlots.has(s)) {
        this.usedSlots.add(s);
        return s;
      }
    }
    return 126;
  }

  private syncSlotAssignments(): void {
    const activeIds = new Set<string>();
    for (let i = 0; i < this.sim.actors.length; i++) {
      const a = this.sim.actors[i];
      activeIds.add(a.id);
      if (!this.slotByActorId.has(a.id)) {
        this.slotByActorId.set(a.id, this.allocateSlotId());
      }
    }
    for (const [actorId, slot] of this.slotByActorId) {
      if (!activeIds.has(actorId)) {
        this.slotByActorId.delete(actorId);
        this.usedSlots.delete(slot);
      }
    }
    for (const p of this.clients.values()) {
      const slot = this.slotByActorId.get(p.actorId);
      if (slot !== undefined) p.slotId = slot;
    }
  }

  getRoster(): RosterEntry[] {
    this.syncSlotAssignments();
    return this.sim.actors.map((a) => ({
      slotId: this.slotByActorId.get(a.id) ?? 0,
      actorId: a.id,
      name: a.name,
      team: a.team,
      controller: a.controller,
      role: a.role,
      armorClass: a.armorClass,
      pack: a.pack,
      loadoutSlots: [...a.loadoutSlots],
    }));
  }

  addClient(
    socket: RoomClientSocket,
    preferredTeam?: Team
  ): { ok: true; actorId: string; slotId: number } | { ok: false; code: string; message: string } {
    if (this.clients.has(socket.clientId)) {
      const existing = this.clients.get(socket.clientId)!;
      return { ok: true, actorId: existing.actorId, slotId: existing.slotId };
    }
    if (this.isFull()) {
      return { ok: false, code: 'ROOM_FULL', message: 'Room is full (10/10 players).' };
    }

    const actorId = `human_${socket.clientId}`;
    let actor;
    try {
      actor = this.sim.addHumanPlayer(actorId, socket.callsign, preferredTeam);
    } catch {
      return { ok: false, code: 'ROOM_FULL', message: 'Room is full.' };
    }

    this.syncSlotAssignments();
    const slotId = this.slotByActorId.get(actor.id) ?? 0;

    const nowMs = Date.now();
    this.clients.set(socket.clientId, {
      socket,
      actorId: actor.id,
      slotId,
      lastAckSeq: 0,
      lastQueuedSeq: 0,
      cmdQueue: [],
      rateTokens: RATE_LIMIT_MAX_BURST,
      lastTokenRefillMs: nowMs,
      lastTeamOrderMs: 0,
      lastTurretControlMs: 0,
    });
    this.emptySinceMs = null;

    const roster = this.getRoster();
    const summary = this.getSummary();

    socket.sendJson({
      type: 'room_joined',
      room: summary,
      localActorId: actor.id,
      localSlotId: slotId,
      roster,
      seed: this.sim.config.seed,
    });

    // Notify everyone else of updated roster + send immediate snapshot to newcomer
    this.broadcastRoster(socket.clientId);
    this.flushImmediateEvents(this.sim.drainPendingEvents());
    this.sendSnapshotToClient(this.clients.get(socket.clientId)!);

    return { ok: true, actorId: actor.id, slotId };
  }

  removeClient(clientId: string): boolean {
    const player = this.clients.get(clientId);
    if (!player) return false;
    this.clients.delete(clientId);

    this.sim.removeHumanPlayer(player.actorId);
    this.syncSlotAssignments();

    if (this.clients.size === 0) {
      this.emptySinceMs = Date.now();
    } else {
      this.broadcastRoster();
      this.flushImmediateEvents(this.sim.drainPendingEvents());
    }
    return true;
  }

  handleTeamSwitch(clientId: string, targetTeam: Team): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const res = this.sim.switchTeam(player.actorId, targetTeam);
    if (!res.ok) {
      player.socket.sendJson({
        type: 'error',
        code: 'TEAM_SWITCH_DENIED',
        message: res.reason ?? 'Cannot switch teams right now.',
      });
      return;
    }
    this.syncSlotAssignments();
    this.broadcastRoster();
    this.flushImmediateEvents(this.sim.drainPendingEvents());
    this.broadcastSnapshots();
  }

  handleQuickComm(clientId: string, key: QuickCommKey): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const ev = this.sim.queueQuickComm(player.actorId, key);
    if (!ev) return;
    this.flushImmediateEvents(this.sim.drainPendingEvents());
  }

  handleSelectLoadout(
    clientId: string,
    armorClass: ArmorClassId,
    pack: PackId,
    weapons?: WeaponId[]
  ): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const res = this.sim.selectLoadout(player.actorId, armorClass, pack, weapons);
    if (!res.ok) {
      player.socket.sendJson({
        type: 'error',
        code: 'LOADOUT_DENIED',
        message: res.reason ?? 'Cannot change loadout here.',
      });
      return;
    }
    this.broadcastRoster();
    this.broadcastSnapshots();
  }

  handleTurretControl(clientId: string, turretId: string | null): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const actor = this.sim.getActorById(player.actorId);
    const wasPiloting = Boolean(actor?.controlledTurretId);
    if (turretId === null && !wasPiloting) return;

    const nowMs = Date.now();
    // Always allow clean immediate exit from a currently piloted turret, while enforcing
    // >= 250ms cooldown on engaging/switching to prevent broadcastSnapshots amplification.
    if (turretId !== null && nowMs - player.lastTurretControlMs < TURRET_CONTROL_COOLDOWN_MS) {
      return;
    }
    player.lastTurretControlMs = nowMs;

    const ok = this.sim.setTurretControl(player.actorId, turretId);
    if (!ok && turretId !== null) {
      player.socket.sendJson({
        type: 'error',
        code: 'TURRET_CONTROL_DENIED',
        message: 'Turret unavailable or already piloted.',
      });
      return;
    }
    this.broadcastSnapshots();
  }

  handleTeamOrder(clientId: string, kind: TeamOrderKind | null, waypoint?: Vec3 | null): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const nowMs = Date.now();
    if (nowMs - player.lastTeamOrderMs < TEAM_ORDER_COOLDOWN_MS) {
      return;
    }
    player.lastTeamOrderMs = nowMs;
    this.sim.issueTeamOrder(player.actorId, kind, waypoint);
    this.flushImmediateEvents(this.sim.drainPendingEvents());
  }

  handleKOut(clientId: string): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    if (this.sim.kOutActor(player.actorId)) {
      this.flushImmediateEvents(this.sim.drainPendingEvents());
      this.broadcastSnapshots();
    }
  }

  handleClientInputs(clientId: string, commands: PlayerCommand[]): void {
    const player = this.clients.get(clientId);
    if (!player || commands.length === 0) return;

    const nowMs = Date.now();
    const elapsedSec = Math.max(0, (nowMs - player.lastTokenRefillMs) / 1000);
    player.lastTokenRefillMs = nowMs;
    player.rateTokens = Math.min(
      RATE_LIMIT_MAX_BURST,
      player.rateTokens + elapsedSec * RATE_LIMIT_TOKENS_PER_SEC
    );

    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i];
      // Deduplicate redundant older commands via monotonic seq
      if (cmd.seq <= player.lastQueuedSeq || cmd.seq <= player.lastAckSeq) {
        continue;
      }
      if (player.rateTokens < 1) {
        break;
      }
      player.rateTokens -= 1;
      player.lastQueuedSeq = cmd.seq;
      player.cmdQueue.push(cmd);
      if (player.cmdQueue.length > MAX_QUEUE_LEN) {
        const dropped = player.cmdQueue.shift()!;
        const head = player.cmdQueue[0];
        if (head) {
          if (dropped.jumpPressed) head.jumpPressed = true;
          if (dropped.fire && dropped.weapon === head.weapon) head.fire = true;
        }
      }
    }
  }

  private broadcastRoster(excludeClientId?: string): void {
    const msg: ServerControlMessage = {
      type: 'roster_update',
      roster: this.getRoster(),
      room: this.getSummary(),
    };
    for (const [id, p] of this.clients) {
      if (id === excludeClientId) continue;
      p.socket.sendJson(msg);
    }
  }

  private flushImmediateEvents(events: SimEvent[]): void {
    if (events.length === 0 || this.clients.size === 0) return;
    let hasTeamScopedOrder = false;
    for (let i = 0; i < events.length; i++) {
      if (events[i].kind === 'team_order') {
        hasTeamScopedOrder = true;
        break;
      }
    }
    if (!hasTeamScopedOrder) {
      const msg: ServerControlMessage = { type: 'sim_events', events };
      for (const p of this.clients.values()) {
        p.socket.sendJson(msg);
      }
      return;
    }
    for (const p of this.clients.values()) {
      const recipientTeam = this.sim.getActorById(p.actorId)?.team;
      const filtered = events.filter(
        (ev) => ev.kind !== 'team_order' || (recipientTeam !== undefined && ev.team === recipientTeam)
      );
      if (filtered.length > 0) {
        p.socket.sendJson({ type: 'sim_events', events: filtered });
      }
    }
  }

  private startLoop(): void {
    this.lastHrNs = process.hrtime.bigint();
    this.timer = setInterval(() => {
      if (this.disposed) return;
      this.pumpClock();
    }, 4);
    this.timer.unref?.();
  }

  private pumpClock(): void {
    const nowNs = process.hrtime.bigint();
    const deltaNs = nowNs - this.lastHrNs;
    this.lastHrNs = nowNs;

    // Pause simulation when no humans are in the room (saves CPU & preserves clean initial state)
    if (this.clients.size === 0) {
      this.accumNs = 0n;
      return;
    }

    this.accumNs += deltaNs > 0n ? deltaNs : 0n;
    const maxAccum = TICK_NS * BigInt(MAX_SUBSTEPS);
    if (this.accumNs > maxAccum) {
      this.accumNs = maxAccum;
    }

    let steps = 0;
    while (this.accumNs >= TICK_NS && steps < MAX_SUBSTEPS) {
      this.accumNs -= TICK_NS;
      this.stepOneTick();
      steps += 1;
    }
  }

  stepOneTick(): void {
    // Handle post-match podium countdown -> automatic rematch
    if (this.sim.ctf.winner !== null) {
      if (this.rematchCountdownSec <= 0) {
        this.rematchCountdownSec = REMATCH_DELAY_SEC;
      } else {
        this.rematchCountdownSec = Math.max(0, this.rematchCountdownSec - PHYSICS.FIXED_DT);
        if (this.rematchCountdownSec <= 0) {
          this.sim.resetForRematch((this.sim.config.seed + 1013904223) >>> 0);
          this.matchStartTick = this.sim.tick;
          this.tickDurationsMs.length = 0;
          this.genOnlineTicks = 0;
          this.genTotalTicks = 0;
          this.syncSlotAssignments();
          this.broadcastRoster();
          this.broadcastSnapshots();
          return;
        }
      }
      this.sim.tick += 1;
      if (this.sim.tick % SNAPSHOT_EVERY_N_TICKS === 0) {
        this.broadcastSnapshots();
      }
      return;
    }

    const humanInputs = new Map<string, PlayerCommand[]>();
    const leadSecByActor = new Map<string, number>();
    const hitscanRewindSecByActor = new Map<string, number>();

    for (const player of this.clients.values()) {
      // Execute 1 command per tick in steady state (keeping a 1-2 tick jitter cushion) or up to
      // MAX_COMMANDS_PER_TICK (2) when catching up a >= 3-command backlog. Each popped command runs
      // its own full FIXED_DT physics + cooldown + fire step inside MatchSimulation.step() so
      // ackInputSeq stays 1:1 with physics steps and fire/jumpPressed clicks are never collapsed.
      const toProcess =
        player.cmdQueue.length >= CATCHUP_QUEUE_THRESHOLD
          ? Math.min(MAX_COMMANDS_PER_TICK, player.cmdQueue.length)
          : Math.min(1, player.cmdQueue.length);

      if (toProcess > 0) {
        const batch: PlayerCommand[] = [];
        for (let p = 0; p < toProcess; p++) {
          const next = player.cmdQueue.shift()!;
          player.lastAckSeq = next.seq;
          batch.push(next);
        }
        humanInputs.set(player.actorId, batch);
      }
      // Bounded spawn lead (half RTT, capped at <= 60ms) + hitscan lag rewind (half RTT + 50ms interp, capped at <= 200ms)
      if (player.socket.pingMs > 0) {
        leadSecByActor.set(player.actorId, player.socket.pingMs / 2000);
        hitscanRewindSecByActor.set(
          player.actorId,
          Math.min(MAX_HITSCAN_REWIND_SEC, player.socket.pingMs / 2000 + HITSCAN_INTERP_BUFFER_SEC)
        );
      }
    }

    const t0 = process.hrtime.bigint();
    const tickEvents = this.sim.step(
      PHYSICS.FIXED_DT,
      humanInputs,
      leadSecByActor,
      hitscanRewindSecByActor
    );
    this.genTotalTicks += 2;
    if (this.sim.baseSystems.teams.crimson_talon.generator.online) this.genOnlineTicks += 1;
    if (this.sim.baseSystems.teams.azure_spire.generator.online) this.genOnlineTicks += 1;
    const tickMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (this.tickDurationsMs.length < 3600) {
      this.tickDurationsMs.push(tickMs);
    } else {
      this.tickDurationsMs[this.sim.tick % 3600] = tickMs;
    }
    let urgent = false;
    for (let i = 0; i < tickEvents.length; i++) {
      const ev = tickEvents[i];
      this.pendingEvents.push(ev);
      if (
        ev.kind === 'comms' ||
        ev.kind === 'team_order' ||
        ev.kind === 'roster' ||
        ev.kind === 'base' ||
        (ev.kind === 'weapon' && ev.event.type === 'kill') ||
        (ev.kind === 'ctf' &&
          (ev.event.type === 'flag_capture' || ev.event.type === 'match_end'))
      ) {
        urgent = true;
      }
      if (ev.kind === 'ctf' && ev.event.type === 'match_end') {
        this.rematchCountdownSec = REMATCH_DELAY_SEC;
        if (this.telemetryStore) {
          let tickP95 = 0;
          if (this.tickDurationsMs.length > 0) {
            const sorted = [...this.tickDurationsMs].sort((a, b) => a - b);
            tickP95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
          }
          this.telemetryStore.recordServerMatch({
            roomCode: this.code,
            durationSec: (this.sim.tick - this.matchStartTick) * PHYSICS.FIXED_DT,
            humanCount: this.clients.size,
            winner: ev.event.winner,
            score: {
              crimson_talon: this.sim.ctf.score.crimson_talon,
              azure_spire: this.sim.ctf.score.azure_spire,
            },
            tickMsP95: tickP95,
            generatorUptimePct: this.genTotalTicks > 0 ? (this.genOnlineTicks / this.genTotalTicks) * 100 : 100,
          });
        }
      }
    }

    if (urgent && this.pendingEvents.length > 0) {
      const batch = this.pendingEvents;
      this.pendingEvents = [];
      this.flushImmediateEvents(batch);
    }

    if (this.sim.tick % SNAPSHOT_EVERY_N_TICKS === 0) {
      if (this.pendingEvents.length > 0) {
        const batch = this.pendingEvents;
        this.pendingEvents = [];
        this.flushImmediateEvents(batch);
      }
      this.broadcastSnapshots();
    }
  }

  private buildSnapshotBase(): ServerSnapshot {
    this.syncSlotAssignments();
    const pingByActor = new Map<string, number>();
    for (const p of this.clients.values()) {
      pingByActor.set(p.actorId, p.socket.pingMs);
    }

    const deployTurretIndexById = new Map<string, number>();
    for (let i = 0; i < this.sim.deployables.length; i++) {
      deployTurretIndexById.set(this.sim.deployables[i].id, i);
    }

    const resolveControlledSlot = (team: Team, turretId: string | null | undefined): number => {
      if (!turretId) return -1;
      const sys = this.sim.baseSystems.teams[team];
      if (sys.turrets[0].id === turretId) return 0;
      if (sys.turrets[1].id === turretId) return 1;
      if (sys.turrets[2].id === turretId) return 2;
      const depIdx = deployTurretIndexById.get(turretId);
      if (depIdx !== undefined && depIdx < 24) return 3 + depIdx;
      return -1;
    };

    const actors: SnapshotActor[] = this.sim.actors.map((a) => ({
      slotId: this.slotByActorId.get(a.id) ?? 0,
      team: a.team,
      controller: a.controller,
      weapon: a.weapon,
      role: a.role,
      armorClass: a.armorClass,
      pack: a.pack,
      packActive: a.packActive,
      packCooldown: a.packCooldown,
      beltGrenades: a.beltGrenades,
      mines: a.mines,
      beacons: a.beacons,
      repairKits: a.repairKits,
      repairKitActive: a.repairKitTimer > 0,
      controlledTurretSlot: resolveControlledSlot(a.team, a.controlledTurretId),
      loadoutSlots: [...a.loadoutSlots],
      maxHealth: a.maxHealth,
      maxEnergy: a.maxEnergy,
      alive: a.alive,
      grounded: a.grounded,
      skiing: a.skiing,
      jetting: a.jetting,
      outOfBounds: a.outOfBounds,
      skiChain: a.skiChain,
      pos: a.pos,
      vel: a.vel,
      yaw: a.yaw,
      pitch: a.pitch,
      health: a.health,
      energy: a.energy,
      ammo: a.ammo,
      weaponCooldown: a.weaponCooldown,
      jumpBufferTimer: a.jumpBufferTimer,
      skiPulseTimer: a.skiPulseTimer,
      coyoteTimer: a.coyoteTimer,
      respawnTimer: a.respawnTimer,
      kills: a.kills,
      deaths: a.deaths,
      caps: a.caps,
      pingMs: pingByActor.get(a.id) ?? 0,
    }));

    const projectiles: SnapshotProjectile[] = this.sim.projectiles.map((p) => ({
      id: p.id,
      weapon: p.weapon,
      ownerSlotId: this.slotByActorId.get(p.ownerId) ?? 255,
      team: p.team,
      bouncesLeft: p.bouncesLeft,
      pos: p.pos,
      vel: p.vel,
      age: p.age,
    }));

    const ctFlag = this.sim.ctf.flags.crimson_talon;
    const asFlag = this.sim.ctf.flags.azure_spire;
    const ctSys = this.sim.baseSystems.teams.crimson_talon;
    const asSys = this.sim.baseSystems.teams.azure_spire;

    return {
      serverTick: this.sim.tick,
      ackInputSeq: 0,
      matchTimeRemaining: this.sim.ctf.matchTimeRemaining,
      matchEnded: this.sim.ctf.winner !== null,
      winner: this.sim.ctf.winner,
      score: {
        crimson_talon: this.sim.ctf.score.crimson_talon,
        azure_spire: this.sim.ctf.score.azure_spire,
      },
      rematchCountdownSec: this.rematchCountdownSec,
      flags: {
        crimson_talon: {
          team: 'crimson_talon',
          status: ctFlag.status,
          carrierSlotId: ctFlag.carrierId ? (this.slotByActorId.get(ctFlag.carrierId) ?? -1) : -1,
          dropTimer: ctFlag.dropTimer,
          pos: ctFlag.pos,
          vel: ctFlag.vel,
        },
        azure_spire: {
          team: 'azure_spire',
          status: asFlag.status,
          carrierSlotId: asFlag.carrierId ? (this.slotByActorId.get(asFlag.carrierId) ?? -1) : -1,
          dropTimer: asFlag.dropTimer,
          pos: asFlag.pos,
          vel: asFlag.vel,
        },
      },
      baseSystems: {
        crimson_talon: {
          generatorHp: ctSys.generator.health,
          generatorOnline: ctSys.generator.online,
          radarHp: ctSys.radar.health,
          radarOnline: ctSys.radar.online,
          turrets: [
            {
              hp: ctSys.turrets[0].health,
              online: ctSys.turrets[0].online,
              yaw: ctSys.turrets[0].yaw,
              pitch: ctSys.turrets[0].pitch,
            },
            {
              hp: ctSys.turrets[1].health,
              online: ctSys.turrets[1].online,
              yaw: ctSys.turrets[1].yaw,
              pitch: ctSys.turrets[1].pitch,
            },
            {
              hp: ctSys.turrets[2].health,
              online: ctSys.turrets[2].online,
              yaw: ctSys.turrets[2].yaw,
              pitch: ctSys.turrets[2].pitch,
            },
          ],
          terminals: [
            { hp: ctSys.terminals[0].health, destroyed: ctSys.terminals[0].destroyed },
            { hp: ctSys.terminals[1].health, destroyed: ctSys.terminals[1].destroyed },
          ],
        },
        azure_spire: {
          generatorHp: asSys.generator.health,
          generatorOnline: asSys.generator.online,
          radarHp: asSys.radar.health,
          radarOnline: asSys.radar.online,
          turrets: [
            {
              hp: asSys.turrets[0].health,
              online: asSys.turrets[0].online,
              yaw: asSys.turrets[0].yaw,
              pitch: asSys.turrets[0].pitch,
            },
            {
              hp: asSys.turrets[1].health,
              online: asSys.turrets[1].online,
              yaw: asSys.turrets[1].yaw,
              pitch: asSys.turrets[1].pitch,
            },
            {
              hp: asSys.turrets[2].health,
              online: asSys.turrets[2].online,
              yaw: asSys.turrets[2].yaw,
              pitch: asSys.turrets[2].pitch,
            },
          ],
          terminals: [
            { hp: asSys.terminals[0].health, destroyed: asSys.terminals[0].destroyed },
            { hp: asSys.terminals[1].health, destroyed: asSys.terminals[1].destroyed },
          ],
        },
      },
      actors,
      projectiles,
      mines: this.sim.mines.map((m) => ({
        id: m.id,
        team: m.team,
        ownerSlotId: this.slotByActorId.get(m.ownerId) ?? 255,
        grounded: m.grounded,
        armed: m.armed,
        pos: m.pos,
      })),
      beacons: this.sim.beacons.map((b) => ({
        id: b.id,
        team: b.team,
        health: b.health,
        pos: b.pos,
      })),
      deployables: this.sim.deployables.map((d) => ({
        numId: d.numId,
        kind: d.kind,
        team: d.team,
        online: d.online,
        powered: d.powered,
        usesLeft: d.usesLeft,
        health: d.health,
        pos: d.pos,
        yaw: d.yaw,
        pitch: d.pitch,
      })),
      droppedPacks: this.sim.droppedPacks.map((dp) => ({
        id: dp.id,
        weapon: dp.weapon,
        ammoAmount: dp.ammoAmount,
        repairKit: dp.repairKit,
        pos: dp.pos,
      })),
      paintedTargets: {
        crimson_talon: {
          team: 'crimson_talon',
          active: this.sim.paintedTargets.crimson_talon.active,
          painterSlotId: this.slotByActorId.get(this.sim.paintedTargets.crimson_talon.painterId) ?? 255,
          timer: this.sim.paintedTargets.crimson_talon.timer,
          pos: this.sim.paintedTargets.crimson_talon.pos,
        },
        azure_spire: {
          team: 'azure_spire',
          active: this.sim.paintedTargets.azure_spire.active,
          painterSlotId: this.slotByActorId.get(this.sim.paintedTargets.azure_spire.painterId) ?? 255,
          timer: this.sim.paintedTargets.azure_spire.timer,
          pos: this.sim.paintedTargets.azure_spire.pos,
        },
      },
    };
  }

  private sendSnapshotToClient(player: ConnectedPlayer, base?: ServerSnapshot): void {
    const snap = base ?? this.buildSnapshotBase();
    snap.ackInputSeq = player.lastAckSeq;
    const encoded = encodeServerSnapshot(snap, this.snapshotScratch);
    // Copy exact view so async ws send buffers don't alias the shared scratch buffer
    player.socket.sendBinary(encoded.slice());
  }

  private broadcastSnapshots(): void {
    if (this.clients.size === 0) return;
    const base = this.buildSnapshotBase();
    for (const player of this.clients.values()) {
      this.sendSnapshotToClient(player, base);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.clients.clear();
  }
}
