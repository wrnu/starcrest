import crypto from 'node:crypto';
import { PHYSICS } from '../../src/game/config';
import { getMapDefinition, MAP_ORDER } from '../../src/game/maps';
import { getModeDefaults, MODE_META } from '../../src/game/modes';
import type { TelemetryStore } from './telemetryStore';
import { HITSCAN_INTERP_BUFFER_SEC, MAX_HITSCAN_REWIND_SEC, MatchSimulation, type SimEvent } from '../../src/game/sim';
import { sanitizeVoicePersona } from '../../src/game/types';
import type {
  ArmorClassId,
  BotDifficulty,
  GameModeId,
  MapId,
  MapRotationMode,
  MapVoteCandidate,
  MapVoteState,
  MatchSettings,
  PackId,
  PlayerCommand,
  QuickCommKey,
  RoomAdminRole,
  RoomMemberInfo,
  RoomPrivacy,
  RoomSummary,
  RoomUpdatePatch,
  RosterEntry,
  Team,
  TeamOrderKind,
  Vec3,
  VehicleKind,
  VoiceChannelMode,
  VoicePeerInfo,
  VoicePersona,
  VoiceSignalPayload,
  WeaponId,
} from '../../src/game/types';
import {
  canPeerHearVoice,
  deduplicateCallsign,
  encodeServerSnapshot,
  sanitizeChatText,
  sanitizeMapPool,
  sanitizeRoomName,
  type ServerControlMessage,
  type ServerSnapshot,
  type SnapshotActor,
  type SnapshotProjectile,
  type SnapshotVehicle,
} from '../../src/net/protocol';

const TICK_NS = BigInt(Math.round(PHYSICS.FIXED_DT * 1e9));
const MAX_SUBSTEPS = 4;
const SNAPSHOT_EVERY_N_TICKS = 3; // 20 Hz from 60 Hz sim
const REMATCH_DELAY_SEC = 12.0;

const MP_VOTE_MODE_CYCLE: readonly GameModeId[] = ['ctf', 'cnh', 'rabbit', 'dnd', 'dm'];

export function buildMapVoteCandidates(
  currentMapId: MapId,
  currentMode: GameModeId,
  mapPool?: readonly MapId[],
  mapRotation: MapRotationMode = 'rotate'
): MapVoteCandidate[] {
  if (mapRotation === 'static') return [];
  const pool = mapPool && mapPool.length > 0 ? sanitizeMapPool(mapPool) : [...MAP_ORDER];
  if (pool.length <= 1) return [];

  const baseMode: GameModeId = currentMode === 'time_trial' ? 'ctf' : currentMode;
  const mk = (mapId: MapId, mode: GameModeId): MapVoteCandidate => ({
    mapId,
    mode,
    mapName: getMapDefinition(mapId).name,
    modeShortName: MODE_META[mode].shortName,
  });

  if (pool.length === MAP_ORDER.length) {
    const curIdx = Math.max(0, MAP_ORDER.indexOf(currentMapId));
    const map0 = MAP_ORDER[(curIdx + 1) % MAP_ORDER.length];
    const map1 = MAP_ORDER[(curIdx + 2) % MAP_ORDER.length];
    const map2 = MAP_ORDER[(curIdx + 3) % MAP_ORDER.length];
    const modeIdx = MP_VOTE_MODE_CYCLE.indexOf(baseMode);
    const altMode: GameModeId =
      MP_VOTE_MODE_CYCLE[(modeIdx >= 0 ? modeIdx + 1 : 1) % MP_VOTE_MODE_CYCLE.length];
    return [mk(map0, baseMode), mk(map1, baseMode), mk(map2, altMode)];
  }

  const others = pool.filter((m) => m !== currentMapId);
  const ordered = [...others, ...(pool.includes(currentMapId) ? [currentMapId] : [])].slice(0, 3);
  return ordered.map((m) => mk(m, baseMode));
}

export function computeMapVoteTallies(
  candidateCount: number,
  votes: Iterable<number>
): { tallies: number[]; winningIndex: number } {
  const tallies = new Array<number>(Math.max(0, candidateCount)).fill(0);
  for (const idx of votes) {
    if (Number.isInteger(idx) && idx >= 0 && idx < tallies.length) {
      tallies[idx] += 1;
    }
  }
  let winningIndex = 0;
  let bestCount = -1;
  for (let i = 0; i < tallies.length; i++) {
    if (tallies[i] > bestCount) {
      bestCount = tallies[i];
      winningIndex = i;
    }
  }
  return { tallies, winningIndex };
}
const RATE_LIMIT_TOKENS_PER_SEC = 75;
const TEAM_ORDER_COOLDOWN_MS = 500;
const TURRET_CONTROL_COOLDOWN_MS = 250;
const MAP_VOTE_COOLDOWN_MS = 250;
const RATE_LIMIT_MAX_BURST = 24;
const MAX_COMMANDS_PER_TICK = 2;
const CATCHUP_QUEUE_THRESHOLD = 3;
const MAX_QUEUE_LEN = 16;
const MAX_SPECTATORS = 8;
const CHAT_RATE_TOKENS_PER_SEC = 1.25; // 1 msg / 800ms
const CHAT_RATE_MAX_BURST = 4;
const VOICE_STATE_TOKENS_PER_SEC = 12;
const VOICE_STATE_MAX_BURST = 16;
const VOICE_SIGNAL_TOKENS_PER_SEC = 30;
const VOICE_SIGNAL_MAX_BURST = 60;

interface ClientVoiceState {
  enabled: boolean;
  channel: VoiceChannelMode;
  speaking: boolean;
  muted: boolean;
  stateTokens: number;
  lastStateRefillMs: number;
  signalTokens: number;
  lastSignalRefillMs: number;
}

export interface RoomClientSocket {
  readonly clientId: string;
  callsign: string;
  voicePersona?: VoicePersona;
  pingMs: number;
  sendBinary(data: Uint8Array): void;
  sendJson(msg: ServerControlMessage): void;
}

interface ConnectedPlayer {
  socket: RoomClientSocket;
  actorId: string;
  slotId: number;
  displayCallsign: string;
  lastAckSeq: number;
  lastQueuedSeq: number;
  cmdQueue: PlayerCommand[];
  rateTokens: number;
  lastTokenRefillMs: number;
  lastTeamOrderMs: number;
  lastTurretControlMs: number;
  lastVehicleInteractMs: number;
  lastVehicleSpawnMs: number;
  lastMapVoteMs: number;
  chatTokens: number;
  lastChatRefillMs: number;
  voice: ClientVoiceState;
}

interface ConnectedSpectator {
  socket: RoomClientSocket;
  displayCallsign: string;
  chatTokens: number;
  lastChatRefillMs: number;
  voice: ClientVoiceState;
}

export interface MatchRoomOptions {
  code: string;
  name: string;
  privacy: RoomPrivacy;
  botBackfill: boolean;
  persistent?: boolean;
  creatorIp?: string;
  seed?: number;
  teamSize?: number;
  mapId?: MapId;
  mapRotation?: MapRotationMode;
  mapPool?: MapId[];
  mode?: GameModeId;
  botDifficulty?: BotDifficulty;
  scoreLimit?: number;
  timeLimitSec?: number;
  friendlyFire?: boolean;
  autoStart?: boolean;
  telemetryStore?: TelemetryStore;
}

export interface AddClientOptions {
  preservedDisplayCallsign?: string;
  adminToken?: string;
  isInitialCreator?: boolean;
}

export class MatchRoom {
  readonly code: string;
  name: string;
  privacy: RoomPrivacy;
  botBackfill: boolean;
  maxHumans: number;
  readonly persistent: boolean;
  readonly creatorIp?: string;
  mapRotation: MapRotationMode;
  mapPool: MapId[];
  readonly sim: MatchSimulation;

  private readonly clients = new Map<string, ConnectedPlayer>();
  private readonly spectators = new Map<string, ConnectedSpectator>();
  private readonly validAdminTokens = new Map<string, RoomAdminRole>();
  private readonly clientAdminRole = new Map<string, RoomAdminRole>();
  private readonly clientAdminToken = new Map<string, string>();
  private readonly slotByActorId = new Map<string, number>();
  private readonly usedSlots = new Set<number>();
  private readonly snapshotScratch = new ArrayBuffer(8192);

  private pendingEvents: SimEvent[] = [];
  private rematchCountdownSec = 0;
  private mapVoteCandidates: MapVoteCandidate[] = [];
  private readonly mapVotes = new Map<string, number>();
  private mapVoteEndsAtMs = 0;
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
    this.persistent = Boolean(opts.persistent);
    this.creatorIp = opts.creatorIp;
    this.mapRotation = opts.mapRotation === 'static' ? 'static' : 'rotate';
    this.telemetryStore = opts.telemetryStore;
    const teamSize = opts.mode === 'time_trial' ? 1 : Math.max(1, Math.min(8, opts.teamSize ?? 5));
    this.maxHumans = opts.mode === 'time_trial' ? 1 : teamSize * 2;
    const initialPool =
      this.mapRotation === 'static'
        ? [opts.mapId ?? 'mistfall_valley']
        : opts.mapPool && opts.mapPool.length > 0
          ? sanitizeMapPool(opts.mapPool)
          : [...MAP_ORDER];
    const resolvedMapId =
      opts.mapId && (this.mapRotation === 'static' || initialPool.includes(opts.mapId))
        ? opts.mapId
        : (opts.mapId ?? initialPool[0]);
    this.mapPool =
      this.mapRotation === 'static'
        ? [resolvedMapId]
        : initialPool.includes(resolvedMapId)
          ? initialPool
          : [resolvedMapId, ...initialPool].slice(0, MAP_ORDER.length);
    this.sim = new MatchSimulation({
      seed: opts.seed ?? Math.floor(Math.random() * 0x7fffffff),
      teamSize,
      botBackfill: this.botBackfill,
      mapId: resolvedMapId,
      mode: opts.mode,
      botDifficulty: opts.botDifficulty,
      scoreLimit: opts.scoreLimit,
      timeLimitSec: opts.timeLimitSec,
      friendlyFire: opts.friendlyFire,
    });
    this.syncSlotAssignments();
    if (opts.autoStart !== false) {
      this.startLoop();
    }
  }

  get humanCount(): number {
    return this.clients.size;
  }

  get spectatorCount(): number {
    return this.spectators.size;
  }

  isFull(): boolean {
    return this.clients.size >= this.maxHumans;
  }

  isSpectatorsFull(): boolean {
    return this.spectators.size >= MAX_SPECTATORS;
  }

  getEmptyDurationMs(nowMs = Date.now()): number {
    if (this.clients.size > 0 || this.spectators.size > 0 || this.emptySinceMs === null) return 0;
    return Math.max(0, nowMs - this.emptySinceMs);
  }

  getEmptySinceMs(): number | null {
    if (this.clients.size > 0 || this.spectators.size > 0) return null;
    return this.emptySinceMs;
  }

  issueCreatorToken(): string {
    const token = crypto.randomBytes(24).toString('base64url');
    this.validAdminTokens.set(token, 'creator');
    return token;
  }

  verifyAdminToken(candidate?: string): RoomAdminRole | null {
    if (!candidate || typeof candidate !== 'string') return null;
    const candBuf = Buffer.from(candidate, 'utf8');
    let matchedRole: RoomAdminRole | null = null;
    for (const [stored, role] of this.validAdminTokens) {
      const storedBuf = Buffer.from(stored, 'utf8');
      if (candBuf.length === storedBuf.length && crypto.timingSafeEqual(candBuf, storedBuf)) {
        matchedRole = role;
      }
    }
    return matchedRole;
  }

  getClientAdminRole(clientId: string): RoomAdminRole | null {
    return this.clientAdminRole.get(clientId) ?? null;
  }

  isClientAdmin(clientId: string, candidateToken?: string): boolean {
    if (this.clientAdminRole.has(clientId)) return true;
    return this.verifyAdminToken(candidateToken) !== null;
  }

  private collectActiveCallsigns(excludeClientId?: string, excludeActorId?: string): string[] {
    const names: string[] = [];
    for (let i = 0; i < this.sim.actors.length; i++) {
      const a = this.sim.actors[i];
      if (a.id === excludeActorId) continue;
      names.push(a.name);
    }
    for (const [id, p] of this.clients) {
      if (id === excludeClientId) continue;
      names.push(p.displayCallsign);
    }
    for (const [id, s] of this.spectators) {
      if (id === excludeClientId) continue;
      names.push(s.displayCallsign);
    }
    return names;
  }

  getMembers(): RoomMemberInfo[] {
    const members: RoomMemberInfo[] = [];
    for (const [clientId, p] of this.clients) {
      const actor = this.sim.getActorById(p.actorId);
      members.push({
        clientId,
        actorId: p.actorId,
        callsign: p.displayCallsign,
        team: actor?.team ?? 'crimson_talon',
        adminRole: this.clientAdminRole.get(clientId) ?? null,
      });
    }
    for (const [clientId, s] of this.spectators) {
      members.push({
        clientId,
        actorId: null,
        callsign: s.displayCallsign,
        team: 'spectator',
        adminRole: this.clientAdminRole.get(clientId) ?? null,
      });
    }
    return members;
  }

  resendRoomJoined(clientId: string): boolean {
    const player = this.clients.get(clientId);
    if (player) {
      this.syncSlotAssignments();
      player.socket.sendJson({
        type: 'room_joined',
        room: this.getSummary(),
        localActorId: player.actorId,
        localSlotId: player.slotId,
        isSpectator: false,
        settings: this.sim.settings,
        roster: this.getRoster(),
        seed: this.sim.config.seed,
        adminRole: this.getClientAdminRole(clientId),
        members: this.getMembers(),
      });
      this.sendSnapshotToClient(player);
      this.sendLateJoinMatchState(player.socket, clientId);
      this.sendVoicePeersToSocket(player.socket, clientId);
      return true;
    }
    const spec = this.spectators.get(clientId);
    if (spec) {
      this.syncSlotAssignments();
      spec.socket.sendJson({
        type: 'room_joined',
        room: this.getSummary(),
        localActorId: null,
        localSlotId: -1,
        isSpectator: true,
        settings: this.sim.settings,
        roster: this.getRoster(),
        seed: this.sim.config.seed,
        adminRole: this.getClientAdminRole(clientId),
        members: this.getMembers(),
      });
      this.sendSnapshotToSpectator(spec);
      this.sendLateJoinMatchState(spec.socket, clientId);
      this.sendVoicePeersToSocket(spec.socket, clientId);
      return true;
    }
    return false;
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
      mapId: this.sim.settings.mapId,
      mapRotation: this.mapRotation,
      mapPool: [...this.mapPool],
      persistent: this.persistent,
      teamSize: this.sim.settings.teamSize,
      mode: this.sim.settings.mode,
      botDifficulty: this.sim.settings.botDifficulty,
      scoreLimit: this.sim.settings.scoreLimit,
      timeLimitSec: this.sim.settings.timeLimitSec,
      friendlyFire: this.sim.settings.friendlyFire,
      spectatorCount: this.spectators.size,
      maxSpectators: MAX_SPECTATORS,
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
    const clientByActor = new Map<string, string>();
    for (const [cid, p] of this.clients) {
      clientByActor.set(p.actorId, cid);
    }
    return this.sim.actors.map((a) => {
      const cid = clientByActor.get(a.id);
      const adminRole = cid ? this.clientAdminRole.get(cid) : undefined;
      return {
        slotId: this.slotByActorId.get(a.id) ?? 0,
        actorId: a.id,
        name: a.name,
        team: a.team,
        controller: a.controller,
        role: a.role,
        ...(a.voicePersona ? { voicePersona: a.voicePersona } : {}),
        armorClass: a.armorClass,
        pack: a.pack,
        loadoutSlots: [...a.loadoutSlots],
        score: Math.round(a.score ?? 0),
        flagCaps: a.flagCaps ?? a.caps,
        flagReturns: a.flagReturns ?? 0,
        bluePlates: a.bluePlates ?? 0,
        midairHits: a.midairHits ?? 0,
        genKills: a.genKills ?? 0,
        topSpeedMs: Math.round((a.topSpeedMs ?? 0) * 10) / 10,
        ...(cid ? { clientId: cid } : {}),
        ...(adminRole ? { adminRole } : {}),
      };
    });
  }

  private bindClientAdminToken(clientId: string, adminToken?: string): RoomAdminRole | null {
    if (adminToken) {
      const verified = this.verifyAdminToken(adminToken);
      if (verified) {
        this.clientAdminRole.set(clientId, verified);
        this.clientAdminToken.set(clientId, adminToken);
        return verified;
      }
    }
    return this.clientAdminRole.get(clientId) ?? null;
  }

  addSpectator(
    socket: RoomClientSocket,
    preservedVoice?: ClientVoiceState,
    opts?: AddClientOptions
  ): { ok: true } | { ok: false; code: string; message: string } {
    if (this.spectators.has(socket.clientId)) return { ok: true };
    if (this.isSpectatorsFull()) {
      return { ok: false, code: 'SPECTATORS_FULL', message: 'Spectator slots are full (8/8).' };
    }
    const nowMs = Date.now();
    const displayCallsign =
      opts?.preservedDisplayCallsign ??
      deduplicateCallsign(socket.callsign, this.collectActiveCallsigns(socket.clientId));
    const adminRole = this.bindClientAdminToken(socket.clientId, opts?.adminToken);
    const spec: ConnectedSpectator = {
      socket,
      displayCallsign,
      chatTokens: CHAT_RATE_MAX_BURST,
      lastChatRefillMs: nowMs,
      voice: preservedVoice ? { ...preservedVoice, speaking: false } : this.createDefaultVoiceState(nowMs),
    };
    this.spectators.set(socket.clientId, spec);
    this.emptySinceMs = null;
    this.syncSlotAssignments();
    socket.sendJson({
      type: 'room_joined',
      room: this.getSummary(),
      localActorId: null,
      localSlotId: -1,
      isSpectator: true,
      settings: this.sim.settings,
      roster: this.getRoster(),
      seed: this.sim.config.seed,
      adminRole,
      ...(opts?.isInitialCreator && opts.adminToken ? { adminToken: opts.adminToken } : {}),
      members: this.getMembers(),
    });
    this.broadcastRoster(socket.clientId);
    this.sendSnapshotToSpectator(spec);
    this.sendLateJoinMatchState(socket, socket.clientId);
    this.broadcastVoicePeers();
    return { ok: true };
  }

  addClient(
    socket: RoomClientSocket,
    preferredTeam?: Team,
    spectator = false,
    preservedVoice?: ClientVoiceState,
    opts?: AddClientOptions
  ): { ok: true; actorId: string | null; slotId: number } | { ok: false; code: string; message: string } {
    if (spectator) {
      const res = this.addSpectator(socket, preservedVoice, opts);
      if (!res.ok) return res;
      return { ok: true, actorId: null, slotId: -1 };
    }
    if (this.clients.has(socket.clientId)) {
      const existing = this.clients.get(socket.clientId)!;
      return { ok: true, actorId: existing.actorId, slotId: existing.slotId };
    }
    if (this.isFull()) {
      return { ok: false, code: 'ROOM_FULL', message: `Room is full (${this.maxHumans}/${this.maxHumans} players).` };
    }

    const actorId = `human_${socket.clientId}`;
    let actor;
    try {
      actor = this.sim.addHumanPlayer(actorId, socket.callsign, preferredTeam);
    } catch {
      return { ok: false, code: 'ROOM_FULL', message: 'Room is full.' };
    }
    // Deduplicate AFTER addHumanPlayer so any evicted backfill bot does not cause false numbering
    const displayCallsign =
      opts?.preservedDisplayCallsign ??
      deduplicateCallsign(socket.callsign, this.collectActiveCallsigns(socket.clientId, actor.id));
    actor.name = displayCallsign;
    if (socket.voicePersona) {
      actor.voicePersona = sanitizeVoicePersona(socket.voicePersona);
    }

    this.syncSlotAssignments();
    const slotId = this.slotByActorId.get(actor.id) ?? 0;
    const adminRole = this.bindClientAdminToken(socket.clientId, opts?.adminToken);

    const nowMs = Date.now();
    this.clients.set(socket.clientId, {
      socket,
      actorId: actor.id,
      slotId,
      displayCallsign,
      lastAckSeq: 0,
      lastQueuedSeq: 0,
      cmdQueue: [],
      rateTokens: RATE_LIMIT_MAX_BURST,
      lastTokenRefillMs: nowMs,
      lastTeamOrderMs: 0,
      lastTurretControlMs: 0,
      lastVehicleInteractMs: 0,
      lastVehicleSpawnMs: 0,
      lastMapVoteMs: 0,
      chatTokens: CHAT_RATE_MAX_BURST,
      lastChatRefillMs: nowMs,
      voice: preservedVoice ? { ...preservedVoice, speaking: false } : this.createDefaultVoiceState(nowMs),
    });
    this.emptySinceMs = null;

    const roster = this.getRoster();
    const summary = this.getSummary();

    socket.sendJson({
      type: 'room_joined',
      room: summary,
      localActorId: actor.id,
      localSlotId: slotId,
      isSpectator: false,
      settings: this.sim.settings,
      roster,
      seed: this.sim.config.seed,
      adminRole,
      ...(opts?.isInitialCreator && opts.adminToken ? { adminToken: opts.adminToken } : {}),
      members: this.getMembers(),
    });

    // Notify everyone else of updated roster + send immediate snapshot to newcomer
    this.broadcastRoster(socket.clientId);
    this.flushImmediateEvents(this.sim.drainPendingEvents());
    this.sendSnapshotToClient(this.clients.get(socket.clientId)!);
    this.sendLateJoinMatchState(socket, socket.clientId);
    this.broadcastVoicePeers();

    return { ok: true, actorId: actor.id, slotId };
  }

  removeClient(clientId: string): boolean {
    // Session ends, but validAdminTokens keeps the token intact so admin can rejoin/manage from Lobby
    this.clientAdminRole.delete(clientId);
    this.clientAdminToken.delete(clientId);

    const spec = this.spectators.get(clientId);
    if (spec) {
      this.spectators.delete(clientId);
      if (this.clients.size === 0 && this.spectators.size === 0) {
        this.emptySinceMs = Date.now();
      } else {
        this.broadcastRoster();
        this.broadcastVoicePeers();
      }
      return true;
    }

    const player = this.clients.get(clientId);
    if (!player) return false;
    this.clients.delete(clientId);
    if (this.mapVotes.delete(clientId) && this.mapVoteCandidates.length > 0) {
      this.broadcastMapVoteState();
    }

    this.sim.removeHumanPlayer(player.actorId);
    this.syncSlotAssignments();

    if (this.clients.size === 0 && this.spectators.size === 0) {
      this.emptySinceMs = Date.now();
    } else {
      this.broadcastRoster();
      this.flushImmediateEvents(this.sim.drainPendingEvents());
      this.broadcastVoicePeers();
    }
    return true;
  }

  setClientVoicePersona(clientId: string, persona: VoicePersona): boolean {
    const clean = sanitizeVoicePersona(persona);
    const player = this.clients.get(clientId);
    if (player) {
      player.socket.voicePersona = clean;
      const changed = this.sim.setActorVoicePersona(player.actorId, clean);
      if (changed) {
        this.broadcastRoster();
      }
      return changed;
    }
    const spec = this.spectators.get(clientId);
    if (spec) {
      spec.socket.voicePersona = clean;
      return true;
    }
    return false;
  }

  handleSpectateToggle(clientId: string, spectate: boolean): void {
    if (spectate) {
      const player = this.clients.get(clientId);
      if (!player) return;
      if (this.isSpectatorsFull()) {
        player.socket.sendJson({
          type: 'error',
          code: 'SPECTATORS_FULL',
          message: 'Spectator slots are full.',
        });
        return;
      }
      const sock = player.socket;
      const preservedVoice: ClientVoiceState = { ...player.voice, speaking: false };
      const preservedDisplayCallsign = player.displayCallsign;
      this.clients.delete(clientId);
      const removedVote = this.mapVotes.delete(clientId);
      this.sim.removeHumanPlayer(player.actorId);
      this.syncSlotAssignments();
      this.flushImmediateEvents(this.sim.drainPendingEvents());
      this.addSpectator(sock, preservedVoice, { preservedDisplayCallsign });
      if (removedVote && this.mapVoteCandidates.length > 0) {
        this.broadcastMapVoteState();
      }
      this.broadcastSnapshots();
    } else {
      const spec = this.spectators.get(clientId);
      if (!spec) return;
      if (this.isFull()) {
        spec.socket.sendJson({
          type: 'error',
          code: 'ROOM_FULL',
          message: 'Room is full — cannot rejoin active team.',
        });
        return;
      }
      const sock = spec.socket;
      const preservedVoice: ClientVoiceState = { ...spec.voice, speaking: false };
      const preservedDisplayCallsign = spec.displayCallsign;
      this.spectators.delete(clientId);
      const joined = this.addClient(sock, undefined, false, preservedVoice, {
        preservedDisplayCallsign,
      });
      if (!joined.ok) {
        this.spectators.set(clientId, spec);
        sock.sendJson({
          type: 'error',
          code: joined.code,
          message: joined.message,
        });
      }
    }
  }

  handleChat(clientId: string, scope: 'all' | 'team', rawText: string): void {
    const text = sanitizeChatText(rawText);
    if (!text) return;

    const player = this.clients.get(clientId);
    const spec = !player ? this.spectators.get(clientId) : undefined;
    const holder = player ?? spec;
    if (!holder) return;

    const nowMs = Date.now();
    const elapsedSec = Math.max(0, (nowMs - holder.lastChatRefillMs) / 1000);
    holder.lastChatRefillMs = nowMs;
    holder.chatTokens = Math.min(
      CHAT_RATE_MAX_BURST,
      holder.chatTokens + elapsedSec * CHAT_RATE_TOKENS_PER_SEC
    );
    if (holder.chatTokens < 1) {
      return;
    }
    holder.chatTokens -= 1;

    const senderTeam: Team | 'spectator' = player
      ? (this.sim.getActorById(player.actorId)?.team ?? 'crimson_talon')
      : 'spectator';
    const msg: ServerControlMessage = {
      type: 'chat',
      senderId: clientId,
      senderName: holder.displayCallsign,
      senderTeam,
      scope,
      text,
      serverTimeMs: nowMs,
    };

    if (scope === 'all') {
      for (const p of this.clients.values()) p.socket.sendJson(msg);
      for (const s of this.spectators.values()) s.socket.sendJson(msg);
      return;
    }
    // Team-scoped chat
    if (senderTeam === 'spectator') {
      for (const s of this.spectators.values()) s.socket.sendJson(msg);
    } else {
      for (const p of this.clients.values()) {
        const team = this.sim.getActorById(p.actorId)?.team;
        if (team === senderTeam) {
          p.socket.sendJson(msg);
        }
      }
    }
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
    this.broadcastVoicePeers();
  }

  private createDefaultVoiceState(nowMs: number): ClientVoiceState {
    const isFfa = this.sim.settings.mode === 'dm' || this.sim.settings.mode === 'rabbit';
    return {
      enabled: true,
      channel: isFfa ? 'all' : 'team',
      speaking: false,
      muted: false,
      stateTokens: VOICE_STATE_MAX_BURST,
      lastStateRefillMs: nowMs,
      signalTokens: VOICE_SIGNAL_MAX_BURST,
      lastSignalRefillMs: nowMs,
    };
  }

  getVoicePeers(): VoicePeerInfo[] {
    const peers: VoicePeerInfo[] = [];
    for (const [clientId, p] of this.clients) {
      const actor = this.sim.getActorById(p.actorId);
      peers.push({
        clientId,
        actorId: p.actorId,
        callsign: p.displayCallsign,
        team: actor?.team ?? 'crimson_talon',
        enabled: p.voice.enabled,
        channel: p.voice.channel,
        speaking: p.voice.enabled && !p.voice.muted && p.voice.speaking,
        muted: p.voice.muted,
      });
    }
    for (const [clientId, s] of this.spectators) {
      peers.push({
        clientId,
        actorId: null,
        callsign: s.displayCallsign,
        team: 'spectator',
        enabled: s.voice.enabled,
        channel: s.voice.channel,
        speaking: s.voice.enabled && !s.voice.muted && s.voice.speaking,
        muted: s.voice.muted,
      });
    }
    return peers;
  }

  private getVoicePeersForRecipient(allPeers: VoicePeerInfo[], recipientClientId: string): VoicePeerInfo[] {
    const recipient = allPeers.find((p) => p.clientId === recipientClientId);
    if (!recipient) return allPeers;
    const mode = this.sim.settings.mode;
    return allPeers.map((peer) => {
      if (peer.clientId === recipientClientId) return peer;
      if (!canPeerHearVoice(peer, recipient, mode)) {
        return peer.speaking ? { ...peer, speaking: false } : peer;
      }
      return peer;
    });
  }

  private sendVoicePeersToSocket(socket: RoomClientSocket, recipientClientId: string): void {
    const allPeers = this.getVoicePeers();
    socket.sendJson({
      type: 'voice_peers',
      peers: this.getVoicePeersForRecipient(allPeers, recipientClientId),
    });
  }

  broadcastVoicePeers(): void {
    const allPeers = this.getVoicePeers();
    for (const [clientId, p] of this.clients) {
      p.socket.sendJson({
        type: 'voice_peers',
        peers: this.getVoicePeersForRecipient(allPeers, clientId),
      });
    }
    for (const [clientId, s] of this.spectators) {
      s.socket.sendJson({
        type: 'voice_peers',
        peers: this.getVoicePeersForRecipient(allPeers, clientId),
      });
    }
  }

  handleVoiceState(
    clientId: string,
    state: { enabled: boolean; channel: VoiceChannelMode; speaking: boolean; muted: boolean }
  ): void {
    const holder = this.clients.get(clientId) ?? this.spectators.get(clientId);
    if (!holder) return;
    const nowMs = Date.now();
    const v = holder.voice;
    const elapsedSec = Math.max(0, (nowMs - v.lastStateRefillMs) / 1000);
    v.lastStateRefillMs = nowMs;
    v.stateTokens = Math.min(
      VOICE_STATE_MAX_BURST,
      v.stateTokens + elapsedSec * VOICE_STATE_TOKENS_PER_SEC
    );
    if (v.stateTokens < 1) return;
    v.stateTokens -= 1;

    const nextEnabled = Boolean(state.enabled);
    const nextMuted = Boolean(state.muted);
    const nextSpeaking = nextEnabled && !nextMuted && Boolean(state.speaking);
    const nextChannel = state.channel;

    const changed =
      v.enabled !== nextEnabled ||
      v.channel !== nextChannel ||
      v.speaking !== nextSpeaking ||
      v.muted !== nextMuted;
    if (!changed) return;

    v.enabled = nextEnabled;
    v.channel = nextChannel;
    v.speaking = nextSpeaking;
    v.muted = nextMuted;
    this.broadcastVoicePeers();
  }

  handleVoiceSignal(fromClientId: string, targetClientId: string, signal: VoiceSignalPayload): void {
    if (fromClientId === targetClientId) return;
    const fromPlayer = this.clients.get(fromClientId);
    const fromSpec = !fromPlayer ? this.spectators.get(fromClientId) : undefined;
    const fromHolder = fromPlayer ?? fromSpec;
    const targetPlayer = this.clients.get(targetClientId);
    const targetSpec = !targetPlayer ? this.spectators.get(targetClientId) : undefined;
    const targetHolder = targetPlayer ?? targetSpec;
    if (!fromHolder || !targetHolder) return;
    if (!fromHolder.voice.enabled || !targetHolder.voice.enabled) return;

    const fromTeam: Team | 'spectator' = fromPlayer
      ? (this.sim.getActorById(fromPlayer.actorId)?.team ?? 'crimson_talon')
      : 'spectator';
    const targetTeam: Team | 'spectator' = targetPlayer
      ? (this.sim.getActorById(targetPlayer.actorId)?.team ?? 'crimson_talon')
      : 'spectator';
    const fromPeer = {
      clientId: fromClientId,
      team: fromTeam,
      enabled: fromHolder.voice.enabled,
      channel: fromHolder.voice.channel,
    };
    const targetPeer = {
      clientId: targetClientId,
      team: targetTeam,
      enabled: targetHolder.voice.enabled,
      channel: targetHolder.voice.channel,
    };
    const mode = this.sim.settings.mode;
    if (!canPeerHearVoice(fromPeer, targetPeer, mode) && !canPeerHearVoice(targetPeer, fromPeer, mode)) {
      return;
    }

    const nowMs = Date.now();
    const v = fromHolder.voice;
    const elapsedSec = Math.max(0, (nowMs - v.lastSignalRefillMs) / 1000);
    v.lastSignalRefillMs = nowMs;
    v.signalTokens = Math.min(
      VOICE_SIGNAL_MAX_BURST,
      v.signalTokens + elapsedSec * VOICE_SIGNAL_TOKENS_PER_SEC
    );
    if (v.signalTokens < 1) return;
    v.signalTokens -= 1;

    targetHolder.socket.sendJson({
      type: 'voice_signal',
      fromClientId,
      signal,
    });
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

  handleVehicleSpawn(clientId: string, kind: VehicleKind): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const nowMs = Date.now();
    if (nowMs - player.lastVehicleSpawnMs < TURRET_CONTROL_COOLDOWN_MS) return;
    player.lastVehicleSpawnMs = nowMs;
    const res = this.sim.spawnVehicle(player.actorId, kind);
    if (!res.ok) {
      player.socket.sendJson({
        type: 'error',
        code: 'VEHICLE_SPAWN_DENIED',
        message: res.reason ?? 'Cannot spawn vehicle right now.',
      });
      return;
    }
    this.flushImmediateEvents(this.sim.drainPendingEvents());
    this.broadcastSnapshots();
  }

  handleVehicleInteract(clientId: string): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    const actor = this.sim.getActorById(player.actorId);
    const isSeated = actor?.vehicleId != null;
    const nowMs = Date.now();
    // Always allow immediate eject when seated; enforce >=250ms cooldown on boarding/retries to prevent snapshot amplification
    if (!isSeated && nowMs - player.lastVehicleInteractMs < TURRET_CONTROL_COOLDOWN_MS) {
      return;
    }
    player.lastVehicleInteractMs = nowMs;
    const res = this.sim.interactVehicle(player.actorId);
    if (!res.ok) {
      player.socket.sendJson({
        type: 'error',
        code: 'VEHICLE_INTERACT_DENIED',
        message: res.reason ?? 'Cannot board or eject right now.',
      });
      return;
    }
    this.flushImmediateEvents(this.sim.drainPendingEvents());
    this.broadcastSnapshots();
  }

  handleOutpostInteract(clientId: string): void {
    const player = this.clients.get(clientId);
    if (!player) return;
    if (this.sim.interactOutpost(player.actorId)) {
      this.flushImmediateEvents(this.sim.drainPendingEvents());
      this.broadcastSnapshots();
    }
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
      members: this.getMembers(),
    };
    for (const [id, p] of this.clients) {
      if (id === excludeClientId) continue;
      p.socket.sendJson(msg);
    }
    for (const [id, s] of this.spectators) {
      if (id === excludeClientId) continue;
      s.socket.sendJson(msg);
    }
  }

  private broadcastMatchSummary(): void {
    const msg: ServerControlMessage = {
      type: 'match_summary',
      summary: this.sim.getMatchSummary(),
    };
    for (const p of this.clients.values()) p.socket.sendJson(msg);
    for (const s of this.spectators.values()) s.socket.sendJson(msg);
  }

  private flushImmediateEvents(events: SimEvent[]): void {
    if (events.length === 0 || (this.clients.size === 0 && this.spectators.size === 0)) return;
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
      for (const s of this.spectators.values()) {
        s.socket.sendJson(msg);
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
    const specFiltered = events.filter((ev) => ev.kind !== 'team_order');
    if (specFiltered.length > 0) {
      for (const s of this.spectators.values()) {
        s.socket.sendJson({ type: 'sim_events', events: specFiltered });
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

    // Pause simulation when no humans or spectators are in the room
    if (this.clients.size === 0 && this.spectators.size === 0) {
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

  getMapVoteState(clientId?: string): MapVoteState | null {
    if (this.sim.ctf.winner === null || this.mapVoteCandidates.length === 0) return null;
    const { tallies, winningIndex } = computeMapVoteTallies(
      this.mapVoteCandidates.length,
      this.mapVotes.values()
    );
    const yourVote =
      clientId && this.clients.has(clientId)
        ? (this.mapVotes.get(clientId) ?? null)
        : null;
    return {
      candidates: this.mapVoteCandidates,
      tallies,
      endsAtMs: this.mapVoteEndsAtMs,
      winningIndex,
      yourVoteIndex: yourVote,
    };
  }

  private startMapVote(): void {
    this.mapVoteCandidates = buildMapVoteCandidates(
      this.sim.settings.mapId,
      this.sim.settings.mode,
      this.mapPool,
      this.mapRotation
    );
    this.mapVotes.clear();
    if (this.mapVoteCandidates.length === 0) {
      this.mapVoteEndsAtMs = 0;
      return;
    }
    this.mapVoteEndsAtMs = Date.now() + REMATCH_DELAY_SEC * 1000;
    this.broadcastMapVoteState();
  }

  private broadcastMapVoteState(): void {
    if (this.mapVoteCandidates.length === 0) return;
    for (const [cid, player] of this.clients) {
      const state = this.getMapVoteState(cid);
      if (state) {
        player.socket.sendJson({ type: 'map_vote_state', vote: state });
      }
    }
    const specState = this.getMapVoteState();
    if (specState) {
      for (const spec of this.spectators.values()) {
        spec.socket.sendJson({ type: 'map_vote_state', vote: specState });
      }
    }
  }

  private sendLateJoinMatchState(socket: RoomClientSocket, clientId: string): void {
    if (this.sim.ctf.winner !== null) {
      socket.sendJson({
        type: 'match_summary',
        summary: this.sim.getMatchSummary(),
      });
    }
    const vState = this.getMapVoteState(clientId);
    if (vState) {
      socket.sendJson({ type: 'map_vote_state', vote: vState });
    }
  }

  castMapVote(clientId: string, candidateIndex: number, nowMs = Date.now()): boolean {
    const player = this.clients.get(clientId);
    if (!player) return false;
    if (this.sim.ctf.winner === null || this.mapVoteCandidates.length === 0) return false;
    if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= this.mapVoteCandidates.length) {
      return false;
    }
    if (this.mapVotes.get(clientId) === candidateIndex) {
      return true;
    }
    if (nowMs - player.lastMapVoteMs < MAP_VOTE_COOLDOWN_MS) {
      return false;
    }
    player.lastMapVoteMs = nowMs;
    this.mapVotes.set(clientId, candidateIndex);
    this.broadcastMapVoteState();
    return true;
  }

  stepOneTick(): void {
    // Handle post-match podium countdown -> voted arena/mode seamless rotation
    if (this.sim.ctf.winner !== null) {
      if (this.rematchCountdownSec <= 0) {
        this.rematchCountdownSec = REMATCH_DELAY_SEC;
        if (this.mapVoteCandidates.length === 0) {
          this.startMapVote();
        }
      } else {
        this.rematchCountdownSec = Math.max(0, this.rematchCountdownSec - PHYSICS.FIXED_DT);
        if (this.rematchCountdownSec <= 0) {
          const { winningIndex } = computeMapVoteTallies(
            this.mapVoteCandidates.length,
            this.mapVotes.values()
          );
          const pick = this.mapVoteCandidates[winningIndex] ?? null;
          this.mapVoteCandidates = [];
          this.mapVotes.clear();
          this.mapVoteEndsAtMs = 0;

          const nextSeed = (this.sim.config.seed + 1013904223) >>> 0;
          if (pick) {
            const modeChanged = pick.mode !== this.sim.settings.mode;
            const modeDefs = getModeDefaults(pick.mode);
            this.sim.resetForRematch(nextSeed, {
              mapId: pick.mapId,
              mode: pick.mode,
              scoreLimit: modeChanged ? modeDefs.scoreLimit : this.sim.settings.scoreLimit,
              timeLimitSec: modeChanged ? modeDefs.timeLimitSec : this.sim.settings.timeLimitSec,
            });
          } else {
            const lockedMap = this.mapPool[0] ?? this.sim.settings.mapId;
            this.sim.resetForRematch(nextSeed, {
              mapId: lockedMap,
              mode: this.sim.settings.mode,
              scoreLimit: this.sim.settings.scoreLimit,
              timeLimitSec: this.sim.settings.timeLimitSec,
            });
          }

          this.matchStartTick = this.sim.tick;
          this.tickDurationsMs.length = 0;
          this.genOnlineTicks = 0;
          this.genTotalTicks = 0;
          this.syncSlotAssignments();
          for (const [cid, p] of this.clients.entries()) {
            const actor = this.sim.getActorById(p.actorId);
            if (actor) actor.name = p.displayCallsign;
            if (p.socket.voicePersona) {
              this.sim.setActorVoicePersona(p.actorId, p.socket.voicePersona);
            }
            this.resendRoomJoined(cid);
          }
          for (const sid of this.spectators.keys()) {
            this.resendRoomJoined(sid);
          }
          this.broadcastRoster();
          this.broadcastVoicePeers();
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
        ev.kind === 'vehicle' ||
        ev.kind === 'mode' ||
        (ev.kind === 'weapon' && ev.event.type === 'kill') ||
        (ev.kind === 'ctf' &&
          (ev.event.type === 'flag_capture' || ev.event.type === 'match_end'))
      ) {
        urgent = true;
      }
      if (ev.kind === 'ctf' && ev.event.type === 'match_end') {
        this.rematchCountdownSec = REMATCH_DELAY_SEC;
        this.broadcastRoster();
        this.broadcastMatchSummary();
        this.startMapVote();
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

    if (this.sim.tick % 60 === 0 && (this.clients.size > 0 || this.spectators.size > 0)) {
      this.broadcastRoster();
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
      if (this.sim.baseSystems.midfieldOutpost.turret.id === turretId) return 27;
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
      vehicleId: a.vehicleId ?? null,
      vehicleSeat: a.vehicleSeat ?? -1,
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
      ...(p.turretKind ? { turretKind: p.turretKind } : {}),
      ...(p.fromVehicle ? { fromVehicle: true, vehicleKind: p.vehicleKind } : {}),
    }));

    const vehicles: SnapshotVehicle[] = this.sim.vehicles.map((v) => ({
      id: v.id,
      kind: v.kind,
      team: v.team,
      pos: v.pos,
      vel: v.vel,
      yaw: v.yaw,
      pitch: v.pitch,
      roll: v.roll,
      health: v.health,
      energy: v.energy,
      weaponCooldown: v.weaponCooldown,
      pilotSlotId: v.pilotId ? (this.slotByActorId.get(v.pilotId) ?? -1) : -1,
      passengerSlotIds: [
        v.passengerIds[0] ? (this.slotByActorId.get(v.passengerIds[0]) ?? -1) : -1,
        v.passengerIds[1] ? (this.slotByActorId.get(v.passengerIds[1]) ?? -1) : -1,
        v.passengerIds[2] ? (this.slotByActorId.get(v.passengerIds[2]) ?? -1) : -1,
        v.passengerIds[3] ? (this.slotByActorId.get(v.passengerIds[3]) ?? -1) : -1,
      ],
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
      overtime: Boolean(this.sim.ctf.overtime),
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
          vehiclePad: {
            hp: ctSys.vehiclePad.health,
            online: ctSys.vehiclePad.online,
            destroyed: ctSys.vehiclePad.destroyed,
            spawnCooldown: ctSys.vehiclePad.spawnCooldown,
          },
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
          vehiclePad: {
            hp: asSys.vehiclePad.health,
            online: asSys.vehiclePad.online,
            destroyed: asSys.vehiclePad.destroyed,
            spawnCooldown: asSys.vehiclePad.spawnCooldown,
          },
        },
      },
      midfieldOutpost: {
        owner: this.sim.baseSystems.midfieldOutpost.owner,
        flipCooldown: this.sim.baseSystems.midfieldOutpost.flipCooldown,
        turretHp: this.sim.baseSystems.midfieldOutpost.turret.health,
        turretOnline: this.sim.baseSystems.midfieldOutpost.turret.online,
        turretDestroyed: this.sim.baseSystems.midfieldOutpost.turret.destroyed,
        turretYaw: this.sim.baseSystems.midfieldOutpost.turret.yaw,
        turretPitch: this.sim.baseSystems.midfieldOutpost.turret.pitch,
      },
      vehicles,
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
      modeState: {
        mode: this.sim.settings.mode,
        rabbitCarrierSlot: this.sim.modeState.rabbitCarrierId
          ? (this.slotByActorId.get(this.sim.modeState.rabbitCarrierId) ?? -1)
          : -1,
        controlPoints: this.sim.modeState.controlPoints.map((cp) => ({
          owner: cp.owner,
          flipCooldown: cp.flipCooldown,
        })),
        flagsBitfield: this.sim.settings.friendlyFire ? 1 : 0,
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

  private sendSnapshotToSpectator(spec: ConnectedSpectator, base?: ServerSnapshot): void {
    const snap = base ?? this.buildSnapshotBase();
    snap.ackInputSeq = 0;
    const encoded = encodeServerSnapshot(snap, this.snapshotScratch);
    spec.socket.sendBinary(encoded.slice());
  }

  private broadcastSnapshots(): void {
    if (this.clients.size === 0 && this.spectators.size === 0) return;
    const base = this.buildSnapshotBase();
    for (const player of this.clients.values()) {
      this.sendSnapshotToClient(player, base);
    }
    for (const spec of this.spectators.values()) {
      this.sendSnapshotToSpectator(spec, base);
    }
  }

  setAdminRole(
    callerClientId: string,
    callerToken: string | undefined,
    targetClientId: string,
    makeAdmin: boolean
  ): { ok: true } | { ok: false; code: string; message: string } {
    if (!this.isClientAdmin(callerClientId, callerToken)) {
      return { ok: false, code: 'NOT_ADMIN', message: 'Admin privileges required.' };
    }
    const targetPlayer = this.clients.get(targetClientId);
    const targetSpec = !targetPlayer ? this.spectators.get(targetClientId) : undefined;
    const targetSocket = targetPlayer?.socket ?? targetSpec?.socket;
    if (!targetSocket) {
      return { ok: false, code: 'PLAYER_NOT_FOUND', message: 'Target player is not in this room.' };
    }

    const currentRole = this.clientAdminRole.get(targetClientId) ?? null;
    if (!makeAdmin) {
      if (currentRole === 'creator') {
        return {
          ok: false,
          code: 'CANNOT_DEMOTE_CREATOR',
          message: 'The original room creator cannot be demoted.',
        };
      }
      const boundToken = this.clientAdminToken.get(targetClientId);
      if (boundToken) {
        this.validAdminTokens.delete(boundToken);
      }
      this.clientAdminRole.delete(targetClientId);
      this.clientAdminToken.delete(targetClientId);
      targetSocket.sendJson({ type: 'room_admin_revoked', code: this.code });
      this.broadcastRoster();
      return { ok: true };
    }

    if (currentRole === 'creator' || currentRole === 'admin') {
      return { ok: true };
    }
    const coToken = crypto.randomBytes(24).toString('base64url');
    this.validAdminTokens.set(coToken, 'admin');
    this.clientAdminRole.set(targetClientId, 'admin');
    this.clientAdminToken.set(targetClientId, coToken);
    targetSocket.sendJson({
      type: 'room_admin_grant',
      code: this.code,
      role: 'admin',
      adminToken: coToken,
    });
    this.broadcastRoster();
    return { ok: true };
  }

  applyAdminUpdate(
    patch: RoomUpdatePatch
  ):
    | { ok: true; restarted: boolean; summary: RoomSummary; settings: MatchSettings }
    | { ok: false; code: string; message: string } {
    const nextMode = patch.mode ?? this.sim.settings.mode;
    if (nextMode === 'time_trial') {
      return { ok: false, code: 'INVALID_MODE', message: 'Time Trial is not supported in multiplayer rooms.' };
    }
    const nextTeamSize =
      patch.teamSize !== undefined
        ? Math.max(1, Math.min(8, Math.floor(patch.teamSize)))
        : this.sim.settings.teamSize;
    const nextMaxHumans = nextTeamSize * 2;
    if (patch.teamSize !== undefined) {
      let ctHumans = 0;
      let asHumans = 0;
      for (const p of this.clients.values()) {
        const a = this.sim.getActorById(p.actorId);
        if (a?.team === 'azure_spire') asHumans++;
        else ctHumans++;
      }
      if (this.clients.size > nextMaxHumans || ctHumans > nextTeamSize || asHumans > nextTeamSize) {
        return {
          ok: false,
          code: 'TEAM_SIZE_TOO_SMALL',
          message: `Cannot shrink team size below active player count (${this.clients.size}).`,
        };
      }
    }

    const nextPrivacy: RoomPrivacy = patch.privacy ?? this.privacy;
    const nextBotBackfill: boolean =
      nextPrivacy === 'private'
        ? (patch.botBackfill ?? this.botBackfill)
        : true;
    const nextRotation: MapRotationMode = patch.mapRotation ?? this.mapRotation;
    let nextMapId: MapId = patch.mapId ?? this.sim.settings.mapId;
    let nextMapPool: MapId[];
    if (nextRotation === 'static') {
      nextMapPool = [nextMapId];
    } else if (patch.mapPool && patch.mapPool.length > 0) {
      nextMapPool = sanitizeMapPool(patch.mapPool);
      if (patch.mapId === undefined && !nextMapPool.includes(nextMapId)) {
        nextMapId = nextMapPool[0];
      } else if (!nextMapPool.includes(nextMapId)) {
        nextMapPool = [nextMapId, ...nextMapPool].slice(0, MAP_ORDER.length);
      }
    } else if (this.mapRotation === 'static' && nextRotation === 'rotate') {
      nextMapPool = [...MAP_ORDER];
    } else {
      nextMapPool = [...this.mapPool];
      if (!nextMapPool.includes(nextMapId)) {
        nextMapPool = [nextMapId, ...nextMapPool].slice(0, MAP_ORDER.length);
      }
    }

    const nextName = patch.name !== undefined ? sanitizeRoomName(patch.name) : this.name;
    const nextBotDiff = patch.botDifficulty ?? this.sim.settings.botDifficulty;
    const nextScoreLimit =
      patch.scoreLimit !== undefined
        ? Math.max(1, Math.min(1000, Math.floor(patch.scoreLimit)))
        : this.sim.settings.scoreLimit;
    const nextTimeLimitSec =
      patch.timeLimitSec !== undefined
        ? Math.max(60, Math.min(3600, Math.floor(patch.timeLimitSec)))
        : this.sim.settings.timeLimitSec;
    const nextFriendlyFire = patch.friendlyFire ?? this.sim.settings.friendlyFire;

    const restarted =
      nextMapId !== this.sim.settings.mapId ||
      nextMode !== this.sim.settings.mode ||
      nextTeamSize !== this.sim.settings.teamSize ||
      nextBotBackfill !== this.botBackfill;

    this.name = nextName;
    this.privacy = nextPrivacy;
    this.botBackfill = nextBotBackfill;
    this.maxHumans = nextMaxHumans;
    this.mapRotation = nextRotation;
    this.mapPool = nextMapPool;

    if (restarted) {
      this.rematchCountdownSec = 0;
      this.mapVoteCandidates = [];
      this.mapVotes.clear();
      this.mapVoteEndsAtMs = 0;
      const nextSeed = (this.sim.config.seed + 1013904223) >>> 0;
      this.sim.resetForRematch(
        nextSeed,
        {
          mapId: nextMapId,
          mode: nextMode,
          teamSize: nextTeamSize,
          botDifficulty: nextBotDiff,
          scoreLimit: nextScoreLimit,
          timeLimitSec: nextTimeLimitSec,
          friendlyFire: nextFriendlyFire,
        },
        nextBotBackfill
      );
      this.matchStartTick = this.sim.tick;
      this.tickDurationsMs.length = 0;
      this.genOnlineTicks = 0;
      this.genTotalTicks = 0;
      this.syncSlotAssignments();
      for (const [cid, p] of this.clients.entries()) {
        const actor = this.sim.getActorById(p.actorId);
        if (actor) actor.name = p.displayCallsign;
        if (p.socket.voicePersona) {
          this.sim.setActorVoicePersona(p.actorId, p.socket.voicePersona);
        }
        this.resendRoomJoined(cid);
      }
      for (const sid of this.spectators.keys()) {
        this.resendRoomJoined(sid);
      }
    } else {
      const prevTimeLimit = this.sim.settings.timeLimitSec;
      this.sim.settings.botDifficulty = nextBotDiff;
      this.sim.settings.scoreLimit = nextScoreLimit;
      this.sim.settings.timeLimitSec = nextTimeLimitSec;
      this.sim.settings.friendlyFire = nextFriendlyFire;
      this.sim.config.botDifficulty = nextBotDiff;
      this.sim.config.scoreLimit = nextScoreLimit;
      this.sim.config.timeLimitSec = nextTimeLimitSec;
      this.sim.config.friendlyFire = nextFriendlyFire;
      if (nextTimeLimitSec !== prevTimeLimit && this.sim.ctf.winner === null) {
        const delta = nextTimeLimitSec - prevTimeLimit;
        this.sim.ctf.matchTimeRemaining = Math.max(
          5,
          Math.min(nextTimeLimitSec, this.sim.ctf.matchTimeRemaining + delta)
        );
      }
    }

    const summary = this.getSummary();
    const updateMsg: ServerControlMessage = {
      type: 'room_updated',
      room: summary,
      restarted,
      settings: this.sim.settings,
    };
    for (const p of this.clients.values()) p.socket.sendJson(updateMsg);
    for (const s of this.spectators.values()) s.socket.sendJson(updateMsg);
    this.broadcastRoster();
    return { ok: true, restarted, summary, settings: this.sim.settings };
  }

  closeByAdmin(reason = 'Room closed by admin.'): string[] {
    const affectedIds = [...this.clients.keys(), ...this.spectators.keys()];
    const msg: ServerControlMessage = {
      type: 'room_closed',
      code: this.code,
      reason,
    };
    for (const p of this.clients.values()) p.socket.sendJson(msg);
    for (const s of this.spectators.values()) s.socket.sendJson(msg);
    this.dispose();
    return affectedIds;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.clients.clear();
    this.spectators.clear();
  }
}
