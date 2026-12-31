import type { SimEvent } from '../game/sim';
import { sanitizeVoicePersona } from '../game/types';
import type {
  ArmorClassId,
  BotDifficulty,
  GameModeId,
  MapId,
  MapRotationMode,
  MapVoteState,
  MatchSettings,
  MatchSummaryPayload,
  NetConnectionState,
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
  VoiceIceServerConfig,
  VoicePeerInfo,
  VoicePersona,
  VoiceSignalPayload,
  WeaponId,
} from '../game/types';
import {
  decodeServerSnapshot,
  encodeClientInput,
  isServerControlMessage,
  PROTOCOL_VERSION,
  sanitizeCallsign,
  type ClientControlMessage,
  type ServerControlMessage,
  type ServerSnapshot,
} from './protocol';
import {
  getStoredAdminEntry,
  getStoredAdminToken,
  removeStoredAdminToken,
  saveStoredAdminToken,
} from './roomAdminStore';
import { BrowserWebSocketTransport, type INetTransport } from './transport';

export interface RoomJoinedPayload {
  room: RoomSummary;
  localActorId: string | null;
  localSlotId: number;
  isSpectator?: boolean;
  settings?: MatchSettings;
  roster: RosterEntry[];
  seed: number;
  adminRole?: RoomAdminRole | null;
  adminToken?: string;
  members?: RoomMemberInfo[];
}

export type NetChatPayload = Extract<ServerControlMessage, { type: 'chat' }>;

export interface NetClientCallbacks {
  onStateChange?: (state: NetConnectionState, reason?: string) => void;
  onSnapshot?: (snapshot: ServerSnapshot, recvTimeMs: number) => void;
  onSimEvents?: (events: SimEvent[]) => void;
  onRosterUpdate?: (roster: RosterEntry[], room?: RoomSummary, members?: RoomMemberInfo[]) => void;
  onRejoined?: (payload: RoomJoinedPayload) => void;
  onRoomList?: (rooms: RoomSummary[]) => void;
  onRoomUpdated?: (room: RoomSummary, restarted: boolean, settings?: MatchSettings) => void;
  onRoomClosed?: (code: string, reason: string) => void;
  onRoomDeleted?: (code: string) => void;
  onRoomAdminGrant?: (code: string, role: RoomAdminRole, adminToken: string) => void;
  onRoomAdminRevoked?: (code: string) => void;
  onRoomAdminRooms?: (rooms: RoomSummary[], staleCodes: string[]) => void;
  onChat?: (msg: NetChatPayload) => void;
  onMatchSummary?: (summary: MatchSummaryPayload) => void;
  onMapVoteState?: (vote: MapVoteState) => void;
  onVoicePeers?: (peers: VoicePeerInfo[]) => void;
  onVoiceSignal?: (fromClientId: string, signal: VoiceSignalPayload) => void;
  onError?: (code: string, message: string) => void;
}

export type TransportFactory = (url: string, onOpen: () => void) => INetTransport;

const RECONNECT_DELAYS_MS = [1000, 2000, 4000];
const PING_INTERVAL_MS = 1000;

export function resolveWebSocketUrl(overrideUrl?: string): string {
  if (overrideUrl) return overrideUrl;
  if (typeof window !== 'undefined' && window.location) {
    const params = new URLSearchParams(window.location.search);
    const paramServer = params.get('server');
    if (paramServer && (paramServer.startsWith('ws://') || paramServer.startsWith('wss://'))) {
      return paramServer;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return 'ws://127.0.0.1:8080/ws';
}

export class NetClient {
  private readonly url: string;
  private readonly transportFactory: TransportFactory;
  private readonly inputScratch = new ArrayBuffer(64);
  private callbacks: NetClientCallbacks;

  private transport: INetTransport | null = null;
  private state: NetConnectionState = 'disconnected';
  private clientId = '';
  private callsign = 'Pilot';
  private voicePersona: VoicePersona = 'vanguard_f';
  private activeRoomCode = '';
  private manualDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private pingMs = 0;
  private clockOffsetMs = 0;
  private lastSnapshotTimeMs = 0;

  private pendingWelcome: {
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private pendingJoin: {
    resolve: (payload: RoomJoinedPayload) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private pendingRoomList: {
    resolve: (rooms: RoomSummary[]) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private pendingAdminCheck: {
    resolve: (res: { rooms: RoomSummary[]; staleCodes: string[] }) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private iceServers: VoiceIceServerConfig[] = [];
  private pendingMatchSummary: MatchSummaryPayload | null = null;
  private pendingMapVoteState: MapVoteState | null = null;
  private pendingVoicePeers: VoicePeerInfo[] | null = null;
  private pendingVoiceSignals: Array<{ fromClientId: string; signal: VoiceSignalPayload }> = [];

  constructor(
    callbacks: NetClientCallbacks = {},
    overrideUrl?: string,
    transportFactory?: TransportFactory
  ) {
    this.callbacks = callbacks;
    this.url = resolveWebSocketUrl(overrideUrl);
    this.transportFactory =
      transportFactory ?? ((u, onOpen) => new BrowserWebSocketTransport(u, onOpen));
  }

  setCallbacks(callbacks: NetClientCallbacks): void {
    this.callbacks = callbacks;
    if (this.pendingMatchSummary && this.callbacks.onMatchSummary) {
      const summary = this.pendingMatchSummary;
      this.pendingMatchSummary = null;
      this.callbacks.onMatchSummary(summary);
    }
    if (this.pendingMapVoteState && this.callbacks.onMapVoteState) {
      const vote = this.pendingMapVoteState;
      this.pendingMapVoteState = null;
      this.callbacks.onMapVoteState(vote);
    }
    if (this.pendingVoicePeers && this.callbacks.onVoicePeers) {
      const peers = this.pendingVoicePeers;
      this.pendingVoicePeers = null;
      this.callbacks.onVoicePeers(peers);
    }
    if (this.pendingVoiceSignals.length > 0 && this.callbacks.onVoiceSignal) {
      const queued = this.pendingVoiceSignals;
      this.pendingVoiceSignals = [];
      for (let i = 0; i < queued.length; i++) {
        this.callbacks.onVoiceSignal(queued[i].fromClientId, queued[i].signal);
      }
    }
  }

  getIceServers(): VoiceIceServerConfig[] {
    return this.iceServers.map((s) => ({ ...s }));
  }

  getState(): NetConnectionState {
    return this.state;
  }

  getPingMs(): number {
    return Math.round(this.pingMs);
  }

  getClockOffsetMs(): number {
    return this.clockOffsetMs;
  }

  getClientId(): string {
    return this.clientId;
  }

  getRoomCode(): string {
    return this.activeRoomCode;
  }

  isConnectionUnstable(nowMs = performance.now()): boolean {
    if (this.state !== 'connected' || !this.activeRoomCode || this.lastSnapshotTimeMs === 0) {
      return false;
    }
    return nowMs - this.lastSnapshotTimeMs > 650;
  }

  private setState(next: NetConnectionState, reason?: string): void {
    if (this.state === next && !reason) return;
    this.state = next;
    this.callbacks.onStateChange?.(next, reason);
  }

  async connect(callsign: string): Promise<void> {
    this.callsign = sanitizeCallsign(callsign);
    this.manualDisconnect = false;
    this.clearReconnectTimer();

    if (this.transport && this.transport.readyState === 'open' && this.clientId) {
      // Refresh callsign via hello
      this.sendControl({
        type: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        callsign: this.callsign,
        voicePersona: this.voicePersona,
      });
      return;
    }

    this.closeTransportOnly();
    this.setState('connecting');

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingWelcome = null;
        this.closeTransportOnly();
        this.setState('disconnected', 'Connection timed out');
        reject(new Error('Could not reach Starcrest multiplayer server.'));
      }, 6000);

      this.pendingWelcome = { resolve, reject, timer };

      let transport: INetTransport;
      try {
        transport = this.transportFactory(this.url, () => {
          transport.sendJson({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            callsign: this.callsign,
            voicePersona: this.voicePersona,
          } satisfies ClientControlMessage);
        });
      } catch (err) {
        clearTimeout(timer);
        this.pendingWelcome = null;
        this.setState('disconnected', 'Failed to open WebSocket');
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      this.transport = transport;
      this.bindTransport(transport);
    });
  }

  private bindTransport(transport: INetTransport): void {
    transport.onBinary((data) => {
      if (transport !== this.transport) return;
      const snap = decodeServerSnapshot(data);
      if (!snap) return;
      const nowMs = performance.now();
      this.lastSnapshotTimeMs = nowMs;
      this.callbacks.onSnapshot?.(snap, nowMs);
    });

    transport.onJson((raw) => {
      if (transport !== this.transport) return;
      if (!isServerControlMessage(raw)) return;
      this.handleServerMessage(raw);
    });

    transport.onError(() => {
      if (transport !== this.transport) return;
      if (this.pendingWelcome) {
        const pw = this.pendingWelcome;
        this.pendingWelcome = null;
        clearTimeout(pw.timer);
        pw.reject(new Error('Unable to connect to multiplayer server.'));
      }
    });

    transport.onClose((_code, reason) => {
      if (transport !== this.transport) return;
      this.stopPingLoop();
      this.transport = null;

      if (this.pendingWelcome) {
        const pw = this.pendingWelcome;
        this.pendingWelcome = null;
        clearTimeout(pw.timer);
        pw.reject(new Error(reason || 'Connection closed during handshake.'));
      }
      if (this.pendingJoin) {
        const pj = this.pendingJoin;
        this.pendingJoin = null;
        clearTimeout(pj.timer);
        pj.reject(new Error(reason || 'Disconnected while joining room.'));
      }
      if (this.pendingRoomList) {
        const pr = this.pendingRoomList;
        this.pendingRoomList = null;
        clearTimeout(pr.timer);
        pr.reject(new Error('Disconnected while fetching rooms.'));
      }
      if (this.pendingAdminCheck) {
        const pa = this.pendingAdminCheck;
        this.pendingAdminCheck = null;
        clearTimeout(pa.timer);
        pa.reject(new Error('Disconnected while checking admin rooms.'));
      }

      if (!this.manualDisconnect && this.activeRoomCode) {
        this.scheduleReconnect();
      } else {
        this.setState('disconnected', reason || undefined);
      }
    });
  }

  private handleServerMessage(msg: ServerControlMessage): void {
    switch (msg.type) {
      case 'welcome': {
        this.clientId = msg.clientId;
        this.iceServers = Array.isArray(msg.iceServers) ? msg.iceServers : [];
        this.reconnectAttempt = 0;
        this.setState('connected');
        this.startPingLoop();
        this.sendPing();
        if (this.pendingWelcome) {
          const pw = this.pendingWelcome;
          this.pendingWelcome = null;
          clearTimeout(pw.timer);
          pw.resolve();
        }
        break;
      }
      case 'room_list': {
        if (this.pendingRoomList) {
          const pr = this.pendingRoomList;
          this.pendingRoomList = null;
          clearTimeout(pr.timer);
          pr.resolve(msg.rooms);
        }
        this.callbacks.onRoomList?.(msg.rooms);
        break;
      }
      case 'room_joined': {
        this.activeRoomCode = msg.room.code;
        this.lastSnapshotTimeMs = performance.now();
        this.pendingMatchSummary = null;
        this.pendingMapVoteState = null;
        this.pendingVoicePeers = null;
        this.pendingVoiceSignals = [];
        if (msg.adminToken && msg.adminRole) {
          saveStoredAdminToken(msg.room.code, msg.adminToken, msg.adminRole, msg.room.name);
        }
        const payload: RoomJoinedPayload = {
          room: msg.room,
          localActorId: msg.localActorId,
          localSlotId: msg.localSlotId,
          isSpectator: msg.isSpectator,
          settings: msg.settings,
          roster: msg.roster,
          seed: msg.seed,
          adminRole: msg.adminRole,
          adminToken: msg.adminToken,
          members: msg.members,
        };
        if (this.pendingJoin) {
          const pj = this.pendingJoin;
          this.pendingJoin = null;
          clearTimeout(pj.timer);
          pj.resolve(payload);
        } else {
          // Reconnect rejoin succeeded (server assigns fresh clientId/localActorId/localSlotId)
          this.callbacks.onRejoined?.(payload);
        }
        break;
      }
      case 'roster_update': {
        this.callbacks.onRosterUpdate?.(msg.roster, msg.room, msg.members);
        break;
      }
      case 'room_updated': {
        const existing = getStoredAdminEntry(msg.room.code);
        if (existing) {
          saveStoredAdminToken(msg.room.code, existing.token, existing.role, msg.room.name);
        }
        this.callbacks.onRoomUpdated?.(msg.room, msg.restarted, msg.settings);
        break;
      }
      case 'room_closed': {
        if (this.activeRoomCode === msg.code) {
          this.activeRoomCode = '';
        }
        removeStoredAdminToken(msg.code);
        this.callbacks.onRoomClosed?.(msg.code, msg.reason);
        break;
      }
      case 'room_deleted': {
        if (this.activeRoomCode === msg.code) {
          this.activeRoomCode = '';
        }
        removeStoredAdminToken(msg.code);
        this.callbacks.onRoomDeleted?.(msg.code);
        break;
      }
      case 'room_admin_grant': {
        saveStoredAdminToken(msg.code, msg.adminToken, msg.role, msg.code);
        this.callbacks.onRoomAdminGrant?.(msg.code, msg.role, msg.adminToken);
        break;
      }
      case 'room_admin_revoked': {
        removeStoredAdminToken(msg.code);
        this.callbacks.onRoomAdminRevoked?.(msg.code);
        break;
      }
      case 'room_admin_rooms': {
        for (let i = 0; i < msg.staleCodes.length; i++) {
          removeStoredAdminToken(msg.staleCodes[i]);
        }
        if (this.pendingAdminCheck) {
          const pa = this.pendingAdminCheck;
          this.pendingAdminCheck = null;
          clearTimeout(pa.timer);
          pa.resolve({ rooms: msg.rooms, staleCodes: msg.staleCodes });
        }
        this.callbacks.onRoomAdminRooms?.(msg.rooms, msg.staleCodes);
        break;
      }
      case 'sim_events': {
        this.callbacks.onSimEvents?.(msg.events);
        break;
      }
      case 'chat': {
        this.callbacks.onChat?.(msg);
        break;
      }
      case 'match_summary': {
        if (this.callbacks.onMatchSummary) {
          this.callbacks.onMatchSummary(msg.summary);
        } else {
          this.pendingMatchSummary = msg.summary;
        }
        break;
      }
      case 'map_vote_state': {
        if (this.callbacks.onMapVoteState) {
          this.callbacks.onMapVoteState(msg.vote);
        } else {
          this.pendingMapVoteState = msg.vote;
        }
        break;
      }
      case 'voice_peers': {
        if (this.callbacks.onVoicePeers) {
          this.callbacks.onVoicePeers(msg.peers);
        } else {
          this.pendingVoicePeers = msg.peers;
        }
        break;
      }
      case 'voice_signal': {
        if (this.callbacks.onVoiceSignal) {
          this.callbacks.onVoiceSignal(msg.fromClientId, msg.signal);
        } else if (this.pendingVoiceSignals.length < 32) {
          this.pendingVoiceSignals.push({ fromClientId: msg.fromClientId, signal: msg.signal });
        }
        break;
      }
      case 'pong': {
        const now = performance.now();
        const rtt = Math.max(0, Math.min(1000, now - msg.clientTimeMs));
        this.pingMs = this.pingMs === 0 ? rtt : this.pingMs * 0.75 + rtt * 0.25;
        const estOffset = msg.serverTimeMs + rtt * 0.5 - now;
        this.clockOffsetMs =
          this.clockOffsetMs === 0 ? estOffset : this.clockOffsetMs * 0.85 + estOffset * 0.15;
        break;
      }
      case 'error': {
        if (this.pendingJoin) {
          const pj = this.pendingJoin;
          this.pendingJoin = null;
          clearTimeout(pj.timer);
          pj.reject(new Error(msg.message));
        }
        this.callbacks.onError?.(msg.code, msg.message);
        break;
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
      this.activeRoomCode = '';
      this.setState('disconnected', 'Lost connection to server');
      return;
    }
    const delayMs = RECONNECT_DELAYS_MS[this.reconnectAttempt++];
    this.setState('reconnecting', `Reconnecting (${this.reconnectAttempt}/${RECONNECT_DELAYS_MS.length})...`);
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      if (this.manualDisconnect || !this.activeRoomCode) return;
      const code = this.activeRoomCode;
      this.connect(this.callsign)
        .then(() => {
          if (!this.manualDisconnect && code) {
            const adminToken = getStoredAdminToken(code);
            this.sendControl({
              type: 'room_join',
              code,
              ...(adminToken ? { adminToken } : {}),
            });
          }
        })
        .catch(() => {
          if (!this.manualDisconnect && this.activeRoomCode) {
            this.scheduleReconnect();
          }
        });
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => this.sendPing(), PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendPing(): void {
    this.sendControl({ type: 'ping', clientTimeMs: performance.now() });
  }

  private sendControl(msg: ClientControlMessage): void {
    if (!this.transport || this.transport.readyState !== 'open') return;
    this.transport.sendJson(msg);
  }

  async requestRoomList(): Promise<RoomSummary[]> {
    if (!this.transport || this.transport.readyState !== 'open') {
      throw new Error('Not connected');
    }
    return new Promise<RoomSummary[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRoomList = null;
        reject(new Error('Room list request timed out'));
      }, 4000);
      this.pendingRoomList = { resolve, reject, timer };
      this.sendControl({ type: 'room_list' });
    });
  }

  async createRoom(opts: {
    name?: string;
    privacy: RoomPrivacy;
    botBackfill: boolean;
    mapId?: MapId;
    mapRotation?: MapRotationMode;
    mapPool?: MapId[];
    mode?: GameModeId;
    teamSize?: number;
    botDifficulty?: BotDifficulty;
    scoreLimit?: number;
    timeLimitSec?: number;
    friendlyFire?: boolean;
  }): Promise<RoomJoinedPayload> {
    if (!this.transport || this.transport.readyState !== 'open') {
      throw new Error('Not connected');
    }
    return new Promise<RoomJoinedPayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingJoin = null;
        reject(new Error('Create room timed out'));
      }, 5000);
      this.pendingJoin = { resolve, reject, timer };
      this.sendControl({
        type: 'room_create',
        name: opts.name,
        privacy: opts.privacy,
        botBackfill: opts.botBackfill,
        mapId: opts.mapId,
        ...(opts.mapRotation ? { mapRotation: opts.mapRotation } : {}),
        ...(opts.mapPool && opts.mapPool.length > 0 ? { mapPool: opts.mapPool } : {}),
        mode: opts.mode,
        teamSize: opts.teamSize,
        botDifficulty: opts.botDifficulty,
        scoreLimit: opts.scoreLimit,
        timeLimitSec: opts.timeLimitSec,
        friendlyFire: opts.friendlyFire,
      });
    });
  }

  async joinRoom(opts: {
    code?: string;
    quickPlay?: boolean;
    preferredTeam?: Team;
    preferredMode?: GameModeId;
    spectator?: boolean;
    adminToken?: string;
  }): Promise<RoomJoinedPayload> {
    if (!this.transport || this.transport.readyState !== 'open') {
      throw new Error('Not connected');
    }
    const adminToken = opts.adminToken ?? (opts.code ? getStoredAdminToken(opts.code) : undefined);
    return new Promise<RoomJoinedPayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingJoin = null;
        reject(new Error('Join room timed out'));
      }, 5000);
      this.pendingJoin = { resolve, reject, timer };
      this.sendControl({
        type: 'room_join',
        code: opts.code,
        quickPlay: opts.quickPlay,
        preferredTeam: opts.preferredTeam,
        preferredMode: opts.preferredMode,
        spectator: opts.spectator,
        ...(adminToken ? { adminToken } : {}),
      });
    });
  }

  updateRoom(code: string, patch: RoomUpdatePatch, adminToken?: string): void {
    const tok = adminToken ?? getStoredAdminToken(code);
    this.sendControl({
      type: 'room_update',
      code,
      ...(tok ? { adminToken: tok } : {}),
      patch,
    });
  }

  deleteRoom(code: string, adminToken?: string): void {
    const tok = adminToken ?? getStoredAdminToken(code);
    this.sendControl({
      type: 'room_delete',
      code,
      ...(tok ? { adminToken: tok } : {}),
    });
  }

  setRoomAdmin(targetClientId: string, isAdmin: boolean, code?: string, adminToken?: string): void {
    const targetCode = code ?? (this.activeRoomCode || undefined);
    const tok = adminToken ?? (targetCode ? getStoredAdminToken(targetCode) : undefined);
    this.sendControl({
      type: 'room_admin_set',
      ...(targetCode ? { code: targetCode } : {}),
      targetClientId,
      isAdmin,
      ...(tok ? { adminToken: tok } : {}),
    });
  }

  async checkAdminRooms(
    tokens: Array<{ code: string; adminToken: string }>
  ): Promise<{ rooms: RoomSummary[]; staleCodes: string[] }> {
    if (!this.transport || this.transport.readyState !== 'open') {
      throw new Error('Not connected');
    }
    if (tokens.length === 0) return { rooms: [], staleCodes: [] };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAdminCheck = null;
        reject(new Error('Admin room check timed out'));
      }, 4000);
      this.pendingAdminCheck = { resolve, reject, timer };
      this.sendControl({
        type: 'room_admin_check',
        tokens: tokens.slice(0, 24),
      });
    });
  }

  leaveRoom(): void {
    this.activeRoomCode = '';
    this.pendingMatchSummary = null;
    this.pendingMapVoteState = null;
    this.pendingVoicePeers = null;
    this.pendingVoiceSignals = [];
    this.sendControl({ type: 'room_leave' });
  }

  switchTeam(team: Team): void {
    this.sendControl({ type: 'team_switch', team });
  }

  sendQuickComm(key: QuickCommKey): void {
    this.sendControl({ type: 'quick_comms', key });
  }

  sendSelectLoadout(armorClass: ArmorClassId, pack: PackId, weapons?: WeaponId[]): void {
    this.sendControl({ type: 'select_loadout', armorClass, pack, weapons });
  }

  sendTurretControl(turretId: string | null): void {
    this.sendControl({ type: 'turret_control', turretId });
  }

  sendVehicleSpawn(kind: VehicleKind): void {
    this.sendControl({ type: 'vehicle_spawn', kind });
  }

  sendVehicleInteract(): void {
    this.sendControl({ type: 'vehicle_interact' });
  }

  sendMapVote(candidateIndex: number): void {
    this.sendControl({ type: 'map_vote', candidateIndex });
  }

  sendOutpostInteract(): void {
    this.sendControl({ type: 'outpost_interact' });
  }

  sendTeamOrder(kind: TeamOrderKind | null, waypoint?: Vec3 | null): void {
    this.sendControl({ type: 'team_order', kind, waypoint: waypoint ?? null });
  }

  sendKOut(): void {
    this.sendControl({ type: 'k_out' });
  }

  sendChat(scope: 'all' | 'team', text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.sendControl({ type: 'chat', scope, text: trimmed.slice(0, 160) });
  }

  sendSpectateToggle(spectate: boolean): void {
    this.sendControl({ type: 'spectate_toggle', spectate });
  }

  setVoicePersona(persona: VoicePersona): void {
    const clean = sanitizeVoicePersona(persona);
    const changed = this.voicePersona !== clean;
    this.voicePersona = clean;
    if (changed && this.transport && this.transport.readyState === 'open' && this.clientId) {
      this.sendControl({ type: 'set_voice_persona', voicePersona: clean });
    }
  }

  getVoicePersona(): VoicePersona {
    return this.voicePersona;
  }

  sendVoiceState(state: {
    enabled: boolean;
    channel: VoiceChannelMode;
    speaking: boolean;
    muted: boolean;
  }): void {
    this.sendControl({
      type: 'voice_state',
      enabled: state.enabled,
      channel: state.channel,
      speaking: state.speaking,
      muted: state.muted,
    });
  }

  sendVoiceSignal(targetClientId: string, signal: VoiceSignalPayload): void {
    this.sendControl({
      type: 'voice_signal',
      targetClientId,
      signal,
    });
  }

  sendInputPacket(commands: readonly PlayerCommand[]): void {
    if (!this.transport || this.transport.readyState !== 'open' || commands.length === 0) return;
    const encoded = encodeClientInput(commands, this.inputScratch);
    this.transport.sendBinary(encoded);
  }

  private closeTransportOnly(): void {
    this.stopPingLoop();
    if (this.transport) {
      const prev = this.transport;
      this.transport = null;
      prev.close(1000, 'Client closing');
    }
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.activeRoomCode = '';
    this.clientId = '';
    this.pendingMatchSummary = null;
    this.pendingMapVoteState = null;
    this.pendingVoicePeers = null;
    this.pendingVoiceSignals = [];
    this.clearReconnectTimer();
    this.closeTransportOnly();
    this.setState('disconnected');
  }
}
