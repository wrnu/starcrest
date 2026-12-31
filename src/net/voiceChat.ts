import type { VoicePeerAudioChain } from '../game/audio';
import type {
  GameModeId,
  Team,
  Vec3,
  VoiceChannelMode,
  VoiceHudState,
  VoiceIceServerConfig,
  VoiceInputMode,
  VoiceMicState,
  VoicePeerInfo,
  VoiceRosterHudEntry,
  VoiceSettings,
  VoiceSignalPayload,
  VoiceSpeakerHudEntry,
} from '../game/types';
import { canPeerHearVoice, isVoiceChannelMode, type VoiceAccessPeer } from './protocol';

export const VOICE_SETTINGS_STORAGE_KEY = 'starcrest_voice_settings_v1';
export const PTT_HANGOVER_MS = 180;
export const VAD_HANGOVER_MS = 320;

const MAX_ICE_RESTARTS = 2;
const ICE_RESTART_BACKOFF_MS = [1500, 4000];
const STATE_MIN_INTERVAL_MS = 125; // <= 8 voice_state messages/sec
const REMOTE_SPEAKING_RMS_THRESHOLD = 0.025;
const TURN_SCHEME_RE = /^turns?:/i;

export function hasTurnRelayConfig(servers: readonly VoiceIceServerConfig[]): boolean {
  for (let i = 0; i < servers.length; i++) {
    const urls = servers[i].urls;
    if (typeof urls === 'string') {
      if (TURN_SCHEME_RE.test(urls.trim())) return true;
    } else if (Array.isArray(urls)) {
      for (let j = 0; j < urls.length; j++) {
        if (TURN_SCHEME_RE.test(urls[j].trim())) return true;
      }
    }
  }
  return false;
}

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = {
  enabled: true,
  inputMode: 'ptt',
  channel: 'team',
  deafened: false,
  radioFilter: true,
  vadThresholdDb: -42,
  inputDeviceId: '',
};

export interface VoiceAudioSinkElement {
  muted: boolean;
  autoplay: boolean;
  playsInline?: boolean;
  srcObject: MediaProvider | null;
  play?: () => Promise<void> | void;
  pause?: () => void;
}

export interface VoiceLocalMeter {
  getRms(): number;
  dispose(): void;
}

export interface VoiceSoundBridge {
  getAudioContext(): AudioContext | null;
  setVoiceChatActive(active: boolean): void;
  setVoiceDeafened(deafened: boolean): void;
  setLiveVoiceDucking(active: boolean): void;
  playRadioSquelch(transmitStart: boolean): void;
  createVoicePeerNodes(
    stream: MediaStream,
    opts: { radioFilter: boolean; spatial: boolean; gain: number }
  ): VoicePeerAudioChain | null;
}

export interface VoiceChatFactories {
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  createAudioElement?: () => VoiceAudioSinkElement;
  createLocalMeter?: (stream: MediaStream, ctx: AudioContext | null) => VoiceLocalMeter | null;
  isSecureContext?: () => boolean;
  nowMs?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface VoiceRoomContext {
  localClientId: string;
  mode: GameModeId;
  iceServers: VoiceIceServerConfig[];
  localCallsign?: string;
  localActorId?: string | null;
  localTeam?: Team | 'spectator';
  sendState: (state: {
    enabled: boolean;
    channel: VoiceChannelMode;
    speaking: boolean;
    muted: boolean;
  }) => void;
  sendSignal: (targetClientId: string, signal: VoiceSignalPayload) => void;
  refreshIceServers?: () => Promise<VoiceIceServerConfig[] | null>;
}

interface PeerConnState {
  peerId: string;
  pc: RTCPeerConnection;
  polite: boolean;
  sender: RTCRtpSender | null;
  attachedTrack: MediaStreamTrack | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  remoteStream: MediaStream | null;
  sinkEl: VoiceAudioSinkElement | null;
  audioChain: VoicePeerAudioChain | null;
  iceRestartAttempts: number;
  iceRestartTimer: ReturnType<typeof setTimeout> | null;
  level: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function sanitizeVoiceSettings(raw: unknown): VoiceSettings {
  const base: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS };
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const inputMode: VoiceInputMode = r.inputMode === 'vad' ? 'vad' : 'ptt';
  const channel: VoiceChannelMode = isVoiceChannelMode(r.channel) ? r.channel : 'team';
  const vadThresholdDb =
    typeof r.vadThresholdDb === 'number' && Number.isFinite(r.vadThresholdDb)
      ? Math.round(clamp(r.vadThresholdDb, -60, -20))
      : DEFAULT_VOICE_SETTINGS.vadThresholdDb;
  const inputDeviceId =
    typeof r.inputDeviceId === 'string' && r.inputDeviceId.length <= 256 ? r.inputDeviceId : '';

  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_VOICE_SETTINGS.enabled,
    inputMode,
    channel,
    deafened: typeof r.deafened === 'boolean' ? r.deafened : DEFAULT_VOICE_SETTINGS.deafened,
    radioFilter:
      typeof r.radioFilter === 'boolean' ? r.radioFilter : DEFAULT_VOICE_SETTINGS.radioFilter,
    vadThresholdDb,
    inputDeviceId,
  };
}

export function loadStoredVoiceSettings(): VoiceSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_VOICE_SETTINGS };
    }
    const raw = window.localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
    return sanitizeVoiceSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota/privacy errors
  }
}

function defaultCreateLocalMeter(
  stream: MediaStream,
  ctx: AudioContext | null
): VoiceLocalMeter | null {
  if (!ctx) return null;
  try {
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.35;
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    const buf = new Float32Array(analyser.fftSize);
    source.connect(analyser);
    analyser.connect(zeroGain);
    zeroGain.connect(ctx.destination);
    let disposed = false;
    return {
      getRms(): number {
        if (disposed) return 0;
        try {
          analyser.getFloatTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
          return Math.sqrt(sumSq / buf.length);
        } catch {
          return 0;
        }
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        try {
          source.disconnect();
          analyser.disconnect();
          zeroGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return null;
  }
}

function defaultCreateAudioElement(): VoiceAudioSinkElement {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const el = document.createElement('audio') as HTMLAudioElement & { playsInline?: boolean };
    el.muted = true;
    el.autoplay = true;
    el.playsInline = true;
    el.setAttribute?.('playsinline', '');
    return el;
  }
  return {
    muted: true,
    autoplay: true,
    playsInline: true,
    srcObject: null,
  };
}

export class VoiceChatManager {
  private readonly sound: VoiceSoundBridge;
  private readonly factories: VoiceChatFactories;

  private settings: VoiceSettings;
  private inRoom = false;
  private disposed = false;
  private roomEpoch = 0;

  private localClientId = '';
  private localCallsign = 'Pilot';
  private localActorId: string | null = null;
  private localTeam: Team | 'spectator' = 'crimson_talon';
  private mode: GameModeId = 'ctf';
  private iceServers: VoiceIceServerConfig[] = [];
  private relayConfigured = false;
  private sendStateFn: VoiceRoomContext['sendState'] | null = null;
  private sendSignalFn: VoiceRoomContext['sendSignal'] | null = null;
  private refreshIceServersFn: VoiceRoomContext['refreshIceServers'] | null = null;

  private readonly peersById = new Map<string, VoicePeerInfo>();
  private readonly conns = new Map<string, PeerConnState>();
  private readonly mutedPeers = new Set<string>();
  private readonly peerVolumes = new Map<string, number>();

  private micState: VoiceMicState = 'idle';
  private micPromise: Promise<VoiceMicState> | null = null;
  private localStream: MediaStream | null = null;
  private localMeterTrack: MediaStreamTrack | null = null;
  private localTrack: MediaStreamTrack | null = null;
  private localMeter: VoiceLocalMeter | null = null;
  private localLevel = 0;

  private mutedSelf = false;
  private pttHeld = false;
  private pttHangoverUntilMs = 0;
  private vadHangoverUntilMs = 0;
  private transmitting = false;

  private lastSentStateMs = -1e9;
  private lastSentStateSig = '';
  private pendingStateSync = false;

  constructor(
    sound: VoiceSoundBridge,
    factories: VoiceChatFactories = {},
    initialSettings?: Partial<VoiceSettings>
  ) {
    this.sound = sound;
    this.factories = factories;
    this.settings = sanitizeVoiceSettings(
      initialSettings ? { ...loadStoredVoiceSettings(), ...initialSettings } : loadStoredVoiceSettings()
    );
    this.sound.setVoiceDeafened(this.settings.deafened);
  }

  private nowMs(): number {
    if (this.factories.nowMs) return this.factories.nowMs();
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  private scheduleTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    return this.factories.setTimeoutFn ? this.factories.setTimeoutFn(fn, ms) : setTimeout(fn, ms);
  }

  private cancelTimeout(id: ReturnType<typeof setTimeout>): void {
    if (this.factories.clearTimeoutFn) {
      this.factories.clearTimeoutFn(id);
    } else {
      clearTimeout(id);
    }
  }

  getSettings(): VoiceSettings {
    return { ...this.settings };
  }

  getMicState(): VoiceMicState {
    return this.micState;
  }

  isTransmitting(): boolean {
    return this.transmitting;
  }

  isSelfMuted(): boolean {
    return this.mutedSelf;
  }

  getEffectiveChannel(): VoiceChannelMode {
    const isFfa = this.mode === 'dm' || this.mode === 'rabbit';
    if (isFfa && this.settings.channel === 'team') return 'all';
    return this.settings.channel;
  }

  setSettings(partial: Partial<VoiceSettings>, persist = true): void {
    const prev = this.settings;
    this.settings = sanitizeVoiceSettings({ ...this.settings, ...partial });
    if (persist) saveVoiceSettings(this.settings);

    this.sound.setVoiceDeafened(this.settings.deafened);
    this.sound.setVoiceChatActive(this.inRoom && this.settings.enabled && !this.settings.deafened);

    // Update radio filter & deafened sink fallback on all active peer connections
    for (const conn of this.conns.values()) {
      conn.audioChain?.setRadioFilter(this.settings.radioFilter);
      this.syncPeerAudioGain(conn);
    }

    // If device changed while mic is active, re-acquire cleanly
    if (
      this.inRoom &&
      this.settings.enabled &&
      this.localStream &&
      partial.inputDeviceId !== undefined &&
      prev.inputDeviceId !== this.settings.inputDeviceId
    ) {
      this.releaseMicrophone();
      void this.requestMicrophone();
    }

    // If voice disabled, tear down peer connections and release mic
    if (!this.settings.enabled) {
      this.pttHeld = false;
      this.pttHangoverUntilMs = 0;
      this.vadHangoverUntilMs = 0;
      this.transmitting = false;
      this.closeAllPeerConnections();
      this.releaseMicrophone();
      this.sound.setLiveVoiceDucking(false);
      if (this.inRoom) {
        this.pushVoiceState(true);
      }
    } else if (this.inRoom) {
      // Emit updated voice_state ahead of any newly initiated voice_signal offers
      this.pushVoiceState(true);
      if (this.settings.inputMode === 'vad' && !this.localTrack && this.micState === 'idle') {
        void this.requestMicrophone();
      }
      this.reconcilePeers();
    }
  }

  setIceServers(servers: readonly VoiceIceServerConfig[]): void {
    this.iceServers = servers.map((s) => ({
      urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
      ...(s.username ? { username: s.username } : {}),
      ...(s.credential ? { credential: s.credential } : {}),
    }));
    this.relayConfigured = hasTurnRelayConfig(this.iceServers);
  }

  isRelayConfigured(): boolean {
    return this.relayConfigured;
  }

  enterRoom(ctx: VoiceRoomContext): void {
    if (this.disposed) return;

    // P0-REV-V18.2-1: In-room spectate toggle or post-match rematch keeps the same localClientId.
    // Update room context in place to preserve healthy RTCPeerConnections & active mic (no offer deadlock).
    if (this.inRoom && this.localClientId === ctx.localClientId) {
      this.mode = ctx.mode;
      this.setIceServers(ctx.iceServers);
      if (ctx.localCallsign) this.localCallsign = ctx.localCallsign;
      if (ctx.localActorId !== undefined) this.localActorId = ctx.localActorId;
      if (ctx.localTeam) this.localTeam = ctx.localTeam;
      this.sendStateFn = ctx.sendState;
      this.sendSignalFn = ctx.sendSignal;
      this.refreshIceServersFn = ctx.refreshIceServers ?? null;
      const existingSelf = this.peersById.get(this.localClientId);
      if (existingSelf) {
        this.peersById.set(this.localClientId, {
          ...existingSelf,
          callsign: this.localCallsign,
          actorId: this.localActorId,
          team: this.localTeam,
        });
      }
      this.sound.setVoiceDeafened(this.settings.deafened);
      this.sound.setVoiceChatActive(this.settings.enabled && !this.settings.deafened);
      this.pushVoiceState(true);
      this.reconcilePeers();
      if (
        this.settings.enabled &&
        this.settings.inputMode === 'vad' &&
        !this.localTrack &&
        this.micState === 'idle'
      ) {
        void this.requestMicrophone();
      }
      return;
    }

    // P2-REV-V18.2-2: Keep an already-ready pre-room lobby mic stream on fresh room entry when voice is enabled.
    const keepReadyLobbyMic =
      !this.inRoom &&
      this.settings.enabled &&
      this.micState === 'ready' &&
      this.localStream !== null &&
      this.localTrack !== null;
    this.leaveRoomInternal(!keepReadyLobbyMic);
    if (keepReadyLobbyMic && this.localTrack) {
      this.localTrack.enabled = false;
    }

    this.roomEpoch += 1;
    this.inRoom = true;
    this.localClientId = ctx.localClientId;
    this.mode = ctx.mode;
    this.setIceServers(ctx.iceServers);
    if (ctx.localCallsign) this.localCallsign = ctx.localCallsign;
    if (ctx.localActorId !== undefined) this.localActorId = ctx.localActorId;
    if (ctx.localTeam) this.localTeam = ctx.localTeam;
    this.sendStateFn = ctx.sendState;
    this.sendSignalFn = ctx.sendSignal;
    this.refreshIceServersFn = ctx.refreshIceServers ?? null;
    this.pttHeld = false;
    this.pttHangoverUntilMs = 0;
    this.vadHangoverUntilMs = 0;
    this.transmitting = false;
    this.lastSentStateSig = '';
    this.pendingStateSync = false;

    this.sound.setVoiceDeafened(this.settings.deafened);
    this.sound.setVoiceChatActive(this.settings.enabled && !this.settings.deafened);

    // Send initial authoritative voice state (listen-first: no getUserMedia prompt on PTT!)
    this.pushVoiceState(true);

    // Only auto-request microphone on join if user explicitly chose Open Mic (VAD)
    if (
      this.settings.enabled &&
      this.settings.inputMode === 'vad' &&
      !this.localTrack &&
      this.micState === 'idle'
    ) {
      void this.requestMicrophone();
    }
  }

  leaveRoom(): void {
    this.leaveRoomInternal(true);
  }

  private leaveRoomInternal(releaseMic: boolean): void {
    this.roomEpoch += 1;
    this.inRoom = false;
    this.pttHeld = false;
    this.pttHangoverUntilMs = 0;
    this.vadHangoverUntilMs = 0;
    this.transmitting = false;
    this.localLevel = 0;
    this.peersById.clear();
    this.closeAllPeerConnections();
    if (releaseMic) {
      this.releaseMicrophone();
    }
    this.sendStateFn = null;
    this.sendSignalFn = null;
    this.refreshIceServersFn = null;
    this.relayConfigured = false;
    this.lastSentStateSig = '';
    this.pendingStateSync = false;
    this.sound.setLiveVoiceDucking(false);
    this.sound.setVoiceChatActive(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.leaveRoom();
    this.mutedPeers.clear();
    this.peerVolumes.clear();
  }

  setPttHeld(held: boolean): void {
    if (!this.inRoom || this.disposed) {
      this.pttHeld = false;
      this.pttHangoverUntilMs = 0;
      return;
    }
    if (held) {
      if (!this.settings.enabled || this.settings.deafened || this.mutedSelf) {
        this.pttHeld = false;
        return;
      }
      this.pttHeld = true;
      this.pttHangoverUntilMs = 0;
      if (!this.localTrack && (this.micState === 'idle' || this.micState === 'no_device')) {
        void this.requestMicrophone();
      }
    } else {
      if (this.pttHeld) {
        this.pttHangoverUntilMs = this.nowMs() + PTT_HANGOVER_MS;
      }
      this.pttHeld = false;
    }
  }

  forceReleasePtt(): void {
    this.pttHeld = false;
    this.pttHangoverUntilMs = 0;
    if (this.localTrack && this.settings.inputMode === 'ptt') {
      this.localTrack.enabled = false;
    }
    if (this.transmitting && this.settings.inputMode === 'ptt') {
      this.transmitting = false;
      this.pushVoiceState(true);
    }
  }

  toggleSelfMute(): boolean {
    this.mutedSelf = !this.mutedSelf;
    if (this.mutedSelf) {
      this.pttHeld = false;
      this.pttHangoverUntilMs = 0;
      this.vadHangoverUntilMs = 0;
      if (this.localTrack) this.localTrack.enabled = false;
      this.transmitting = false;
    }
    if (this.inRoom) {
      this.pushVoiceState(true);
    }
    return this.mutedSelf;
  }

  togglePeerMute(clientId: string): boolean {
    if (!clientId || clientId === this.localClientId) return false;
    let nowMuted: boolean;
    if (this.mutedPeers.has(clientId)) {
      this.mutedPeers.delete(clientId);
      nowMuted = false;
    } else {
      this.mutedPeers.add(clientId);
      nowMuted = true;
    }
    const conn = this.conns.get(clientId);
    if (conn) this.syncPeerAudioGain(conn);
    return nowMuted;
  }

  isPeerMuted(clientId: string): boolean {
    return this.mutedPeers.has(clientId);
  }

  setPeerVolume(clientId: string, volume: number): void {
    if (!clientId) return;
    this.peerVolumes.set(clientId, clamp(volume, 0, 2));
    const conn = this.conns.get(clientId);
    if (conn) this.syncPeerAudioGain(conn);
  }

  async enumerateInputDevices(): Promise<MediaDeviceInfo[]> {
    try {
      const fn =
        this.factories.enumerateDevices ??
        (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices
          ? () => navigator.mediaDevices.enumerateDevices()
          : null);
      if (!fn) return [];
      const list = await fn();
      return list.filter((d) => d.kind === 'audioinput');
    } catch {
      return [];
    }
  }

  async requestMicrophone(): Promise<VoiceMicState> {
    if (this.disposed) return 'idle';
    if (this.localTrack && this.micState === 'ready') return 'ready';
    if (this.micPromise) return this.micPromise;

    const isSecure = this.factories.isSecureContext
      ? this.factories.isSecureContext()
      : typeof window === 'undefined'
        ? true
        : window.isSecureContext;
    if (!isSecure) {
      this.micState = 'insecure_context';
      return this.micState;
    }

    const gum =
      this.factories.getUserMedia ??
      (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
        ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
        : null);
    if (!gum) {
      this.micState = 'unsupported';
      return this.micState;
    }

    const reqEpoch = this.roomEpoch;
    this.micState = 'requesting';

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (this.settings.inputDeviceId) {
      audioConstraints.deviceId = { exact: this.settings.inputDeviceId };
    }

    const p = (async (): Promise<VoiceMicState> => {
      try {
        let stream: MediaStream;
        try {
          stream = await gum({ audio: audioConstraints, video: false });
        } catch (err) {
          // If exact saved deviceId disappeared, retry with browser default device once
          const name = (err as { name?: string })?.name ?? '';
          if (
            this.settings.inputDeviceId &&
            (name === 'OverconstrainedError' || name === 'NotFoundError')
          ) {
            this.settings = { ...this.settings, inputDeviceId: '' };
            stream = await gum({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
              video: false,
            });
          } else {
            throw err;
          }
        }

        // Guard against leaveRoom()/dispose()/disable firing while the browser mic prompt was open
        if (this.disposed || this.roomEpoch !== reqEpoch || !this.settings.enabled) {
          this.stopStreamTracks(stream);
          this.micState = 'idle';
          return this.micState;
        }

        const audioTrack = stream.getAudioTracks?.()[0] ?? null;
        if (!audioTrack) {
          this.stopStreamTracks(stream);
          this.micState = 'no_device';
          return this.micState;
        }

        // P1-V18.2-1: Keep captured meterTrack enabled=true so MediaStreamAudioSourceNode
        // feeds live RMS into VAD & Pause MIC LEVEL even while idle; clone a dedicated
        // sendTrack for RTCRtpSender PTT/VAD transmission gating.
        audioTrack.enabled = true;
        const sendTrack =
          typeof audioTrack.clone === 'function' ? audioTrack.clone() : audioTrack;
        sendTrack.enabled = false;
        this.localStream = stream;
        this.localMeterTrack = audioTrack;
        this.localTrack = sendTrack;
        this.micState = 'ready';
        this.attachLocalMeter();
        this.reconcileAllSenderTracks();
        return this.micState;
      } catch (err) {
        const name = (err as { name?: string })?.name ?? '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          this.micState = 'denied';
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          this.micState = 'no_device';
        } else {
          this.micState = 'unsupported';
        }
        return this.micState;
      } finally {
        this.micPromise = null;
      }
    })();

    this.micPromise = p;
    return p;
  }

  private attachLocalMeter(): void {
    if (!this.localStream || this.localMeter) return;
    const ctx = this.sound.getAudioContext();
    const factory = this.factories.createLocalMeter ?? defaultCreateLocalMeter;
    this.localMeter = factory(this.localStream, ctx);
  }

  private stopStreamTracks(stream: MediaStream | null): void {
    if (!stream) return;
    try {
      const tracks = stream.getTracks?.() ?? [];
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].stop?.();
      }
    } catch {
      // ignore
    }
  }

  private releaseMicrophone(): void {
    if (this.localMeter) {
      this.localMeter.dispose();
      this.localMeter = null;
    }
    if (this.localTrack && this.localTrack !== this.localMeterTrack) {
      try {
        this.localTrack.stop?.();
      } catch {
        // ignore
      }
    }
    this.stopStreamTracks(this.localStream);
    this.localStream = null;
    this.localMeterTrack = null;
    this.localTrack = null;
    this.localLevel = 0;
    if (this.micState === 'ready' || this.micState === 'requesting') {
      this.micState = 'idle';
    }
  }

  private getLocalAccessPeer(): VoiceAccessPeer {
    const existing = this.peersById.get(this.localClientId);
    return {
      clientId: this.localClientId,
      team: existing?.team ?? this.localTeam,
      enabled: this.settings.enabled,
      channel: this.getEffectiveChannel(),
    };
  }

  private canSendToPeer(peer: VoicePeerInfo): boolean {
    if (!this.inRoom || !this.settings.enabled) return false;
    return canPeerHearVoice(this.getLocalAccessPeer(), peer, this.mode);
  }

  private shouldConnectToPeer(peer: VoicePeerInfo): boolean {
    if (!this.inRoom || !this.settings.enabled) return false;
    if (peer.clientId === this.localClientId) return false;
    const me = this.getLocalAccessPeer();
    return (
      canPeerHearVoice(me, peer, this.mode) || canPeerHearVoice(peer, me, this.mode)
    );
  }

  updatePeers(peers: VoicePeerInfo[]): void {
    if (!this.inRoom || this.disposed) return;

    this.peersById.clear();
    for (let i = 0; i < peers.length; i++) {
      const p = peers[i];
      this.peersById.set(p.clientId, p);
      if (p.clientId === this.localClientId) {
        this.localCallsign = p.callsign;
        this.localActorId = p.actorId;
        this.localTeam = p.team;
      }
    }

    this.reconcilePeers();
  }

  private reconcilePeers(): void {
    if (!this.inRoom || this.disposed) return;

    // 1. Close peer connections for departed or ineligible peers
    for (const [peerId] of [...this.conns]) {
      const peer = this.peersById.get(peerId);
      if (!peer || !this.shouldConnectToPeer(peer)) {
        this.closePeerConnection(peerId);
      }
    }

    if (!this.settings.enabled) return;

    // 2. Open/reconcile connections for eligible peers
    for (const [peerId, peer] of this.peersById) {
      if (!this.shouldConnectToPeer(peer)) continue;
      let conn = this.conns.get(peerId);
      const shouldOffer = this.localClientId > peerId;
      if (!conn) {
        conn = this.createPeerConn(peerId, shouldOffer) ?? undefined;
        if (!conn) continue;
        if (shouldOffer) {
          void this.initiateOffer(conn, false);
        }
      }
      this.reconcileSenderTrack(conn, peer);
      conn.audioChain?.setSpatial(peer.channel === 'proximity');
      this.syncPeerAudioGain(conn);
    }
  }

  private reconcileAllSenderTracks(): void {
    for (const [peerId, conn] of this.conns) {
      const peer = this.peersById.get(peerId);
      if (!peer) continue;
      this.reconcileSenderTrack(conn, peer);
    }
  }

  private reconcileSenderTrack(conn: PeerConnState, peer: VoicePeerInfo): void {
    if (!conn.sender) return;
    const shouldSend = this.canSendToPeer(peer);
    const desiredTrack = shouldSend && this.localTrack ? this.localTrack : null;
    if (conn.attachedTrack === desiredTrack) return;
    conn.attachedTrack = desiredTrack;
    try {
      void Promise.resolve(conn.sender.replaceTrack(desiredTrack)).catch(() => {});
    } catch {
      // ignore closed sender
    }
  }

  private createPeerConn(peerId: string, isOfferer: boolean): PeerConnState | null {
    const createPc =
      this.factories.createPeerConnection ??
      (typeof RTCPeerConnection !== 'undefined'
        ? (cfg: RTCConfiguration) => new RTCPeerConnection(cfg)
        : null);
    if (!createPc) return null;

    const rtcConfig: RTCConfiguration = {
      iceServers: this.iceServers.map((s) => ({
        urls: s.urls,
        ...(s.username ? { username: s.username } : {}),
        ...(s.credential ? { credential: s.credential } : {}),
      })),
    };

    let pc: RTCPeerConnection;
    try {
      pc = createPc(rtcConfig);
    } catch {
      return null;
    }

    const polite = this.localClientId < peerId;
    const conn: PeerConnState = {
      peerId,
      pc,
      polite,
      sender: null,
      attachedTrack: null,
      makingOffer: false,
      ignoreOffer: false,
      pendingIceCandidates: [],
      remoteStream: null,
      sinkEl: null,
      audioChain: null,
      iceRestartAttempts: 0,
      iceRestartTimer: null,
      level: 0,
    };

    // On offerer, pre-create a bidirectional sendrecv audio transceiver so listen-only clients
    // receive remote audio immediately and later upgrade via sender.replaceTrack without renegotiation.
    if (isOfferer && typeof pc.addTransceiver === 'function') {
      try {
        const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
        conn.sender = transceiver.sender;
      } catch {
        // ignore
      }
    }

    pc.onicecandidate = (ev) => {
      if (this.conns.get(peerId) !== conn || !this.inRoom || !this.sendSignalFn) return;
      if (ev.candidate) {
        this.sendSignalFn(peerId, {
          kind: 'ice',
          candidate: ev.candidate.candidate ?? '',
          sdpMid: ev.candidate.sdpMid ?? null,
          sdpMLineIndex: ev.candidate.sdpMLineIndex ?? null,
        });
      }
    };

    pc.ontrack = (ev) => {
      if (this.conns.get(peerId) !== conn || !this.inRoom) return;
      let stream: MediaStream | null = ev.streams && ev.streams[0] ? ev.streams[0] : null;
      if (!stream && ev.track && typeof MediaStream !== 'undefined') {
        stream = new MediaStream([ev.track]);
      }
      if (!stream) return;
      this.attachRemoteStream(conn, stream);
    };

    const handleFailureState = (): void => {
      if (this.conns.get(peerId) !== conn || !this.inRoom) return;
      const iceState = pc.iceConnectionState;
      const connState = pc.connectionState;
      if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') {
        conn.iceRestartAttempts = 0;
        if (conn.iceRestartTimer) {
          this.cancelTimeout(conn.iceRestartTimer);
          conn.iceRestartTimer = null;
        }
        return;
      }
      if (iceState === 'failed' || connState === 'failed') {
        if (conn.iceRestartAttempts >= MAX_ICE_RESTARTS || conn.iceRestartTimer) return;
        const delayMs =
          ICE_RESTART_BACKOFF_MS[Math.min(conn.iceRestartAttempts, ICE_RESTART_BACKOFF_MS.length - 1)];
        conn.iceRestartAttempts += 1;
        conn.iceRestartTimer = this.scheduleTimeout(() => {
          conn.iceRestartTimer = null;
          if (this.conns.get(peerId) !== conn || !this.inRoom) return;
          void this.restartPeerIce(conn);
        }, delayMs);
      }
    };

    pc.oniceconnectionstatechange = handleFailureState;
    pc.onconnectionstatechange = handleFailureState;

    this.conns.set(peerId, conn);
    return conn;
  }

  private attachRemoteStream(conn: PeerConnState, stream: MediaStream): void {
    conn.remoteStream = stream;

    // Chromium #933677 workaround: attach a hidden muted <audio autoplay playsInline> sink
    // so MediaStreamAudioSourceNode always decodes WebRTC packets reliably.
    if (!conn.sinkEl) {
      const createAudio = this.factories.createAudioElement ?? defaultCreateAudioElement;
      const sinkEl = createAudio();
      sinkEl.muted = true;
      sinkEl.autoplay = true;
      sinkEl.playsInline = true;
      conn.sinkEl = sinkEl;
    }
    conn.sinkEl.srcObject = stream;
    try {
      const p = conn.sinkEl.play?.();
      if (p && typeof (p as Promise<void>).catch === 'function') {
        (p as Promise<void>).catch(() => {});
      }
    } catch {
      // ignore autoplay rejections before gesture
    }

    this.tryAttachWebAudioChain(conn);
  }

  private tryAttachWebAudioChain(conn: PeerConnState): void {
    if (!conn.remoteStream || conn.audioChain) return;
    const ctx = this.sound.getAudioContext();
    if (!ctx || ctx.state !== 'running') {
      // Temporarily allow direct sinkEl playback until AudioContext unlocks
      this.syncPeerAudioGain(conn);
      return;
    }
    const peer = this.peersById.get(conn.peerId);
    const gain = this.computePeerEffectiveGain(conn.peerId);
    const chain = this.sound.createVoicePeerNodes(conn.remoteStream, {
      radioFilter: this.settings.radioFilter,
      spatial: peer?.channel === 'proximity',
      gain,
    });
    if (chain) {
      conn.audioChain = chain;
      if (conn.sinkEl) {
        conn.sinkEl.muted = true;
      }
    }
  }

  private computePeerEffectiveGain(peerId: string): number {
    if (this.settings.deafened || this.mutedPeers.has(peerId)) return 0;
    return clamp(this.peerVolumes.get(peerId) ?? 1.0, 0, 2);
  }

  private syncPeerAudioGain(conn: PeerConnState): void {
    const gain = this.computePeerEffectiveGain(conn.peerId);
    if (conn.audioChain) {
      conn.audioChain.setGain(gain);
      if (conn.sinkEl) conn.sinkEl.muted = true;
    } else if (conn.sinkEl) {
      conn.sinkEl.muted = gain <= 0;
    }
  }

  private async restartPeerIce(conn: PeerConnState): Promise<void> {
    if (!this.inRoom || this.conns.get(conn.peerId) !== conn) return;
    if (this.refreshIceServersFn) {
      try {
        const fresh = await this.refreshIceServersFn();
        if (fresh && fresh.length > 0 && this.inRoom && this.conns.get(conn.peerId) === conn) {
          this.setIceServers(fresh);
          if (typeof conn.pc.setConfiguration === 'function') {
            conn.pc.setConfiguration({
              iceServers: this.iceServers.map((s) => ({
                urls: s.urls,
                ...(s.username ? { username: s.username } : {}),
                ...(s.credential ? { credential: s.credential } : {}),
              })),
            });
          }
        }
      } catch {
        // Proceed with existing ICE servers on refresh failure
      }
    }
    if (!this.inRoom || this.conns.get(conn.peerId) !== conn) return;
    await this.initiateOffer(conn, true);
  }

  private async initiateOffer(conn: PeerConnState, iceRestart: boolean): Promise<void> {
    if (!this.inRoom || this.conns.get(conn.peerId) !== conn || !this.sendSignalFn) return;
    try {
      conn.ignoreOffer = false;
      conn.makingOffer = true;
      const peer = this.peersById.get(conn.peerId);
      if (peer) this.reconcileSenderTrack(conn, peer);
      const offer = await conn.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (!this.inRoom || this.conns.get(conn.peerId) !== conn) return;
      if (conn.pc.signalingState !== 'stable') return;
      await conn.pc.setLocalDescription(offer);
      if (!this.inRoom || this.conns.get(conn.peerId) !== conn) return;
      const sdp = conn.pc.localDescription?.sdp ?? offer.sdp;
      if (sdp) {
        this.sendSignalFn(conn.peerId, { kind: 'offer', sdp });
      }
    } catch {
      // ignore transient negotiation errors
    } finally {
      conn.makingOffer = false;
    }
  }

  async handleSignal(fromClientId: string, signal: VoiceSignalPayload): Promise<void> {
    if (!this.inRoom || this.disposed || !this.settings.enabled) return;
    if (!fromClientId || fromClientId === this.localClientId) return;

    const peer = this.peersById.get(fromClientId);
    if (peer && !this.shouldConnectToPeer(peer)) return;

    let conn = this.conns.get(fromClientId);
    if (!conn) {
      conn = this.createPeerConn(fromClientId, false) ?? undefined;
      if (!conn) return;
    }

    const pc = conn.pc;
    try {
      if (signal.kind === 'offer') {
        const offerCollision = conn.makingOffer || pc.signalingState !== 'stable';
        conn.ignoreOffer = !conn.polite && offerCollision;
        if (conn.ignoreOffer) return;

        await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        if (!this.inRoom || this.conns.get(fromClientId) !== conn) return;

        // Guarantee answerer negotiates a=sendrecv so future replaceTrack(micTrack) needs zero renegotiation
        const transceivers = pc.getTransceivers?.() ?? [];
        const audioTransceiver = transceivers.find(
          (t) =>
            t.receiver?.track?.kind === 'audio' ||
            t.sender?.track?.kind === 'audio' ||
            t.mid !== null
        );
        if (audioTransceiver) {
          if (audioTransceiver.direction !== 'sendrecv') {
            try {
              audioTransceiver.direction = 'sendrecv';
            } catch {
              // ignore read-only mock
            }
          }
          conn.sender = audioTransceiver.sender;
        } else if (typeof pc.addTransceiver === 'function') {
          const t = pc.addTransceiver('audio', { direction: 'sendrecv' });
          conn.sender = t.sender;
        }
        if (peer) {
          this.reconcileSenderTrack(conn, peer);
        }

        await this.flushPendingIce(conn);
        const answer = await pc.createAnswer();
        if (!this.inRoom || this.conns.get(fromClientId) !== conn) return;
        await pc.setLocalDescription(answer);
        if (!this.inRoom || this.conns.get(fromClientId) !== conn || !this.sendSignalFn) return;
        const sdp = pc.localDescription?.sdp ?? answer.sdp;
        if (sdp) {
          this.sendSignalFn(fromClientId, { kind: 'answer', sdp });
        }
      } else if (signal.kind === 'answer') {
        if (pc.signalingState !== 'have-local-offer') return;
        conn.ignoreOffer = false;
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        if (!this.inRoom || this.conns.get(fromClientId) !== conn) return;
        await this.flushPendingIce(conn);
      } else if (signal.kind === 'ice') {
        if (conn.ignoreOffer) return;
        const candidate: RTCIceCandidateInit = {
          candidate: signal.candidate,
          sdpMid: signal.sdpMid ?? undefined,
          sdpMLineIndex: signal.sdpMLineIndex ?? undefined,
        };
        if (!pc.remoteDescription) {
          if (conn.pendingIceCandidates.length < 64) {
            conn.pendingIceCandidates.push(candidate);
          }
        } else {
          try {
            await pc.addIceCandidate(candidate);
          } catch {
            // ignore stale candidates
          }
        }
      }
    } catch {
      // swallow malformed or raced signaling cleanly
    }
  }

  private async flushPendingIce(conn: PeerConnState): Promise<void> {
    if (conn.pendingIceCandidates.length === 0) return;
    const queued = conn.pendingIceCandidates;
    conn.pendingIceCandidates = [];
    for (let i = 0; i < queued.length; i++) {
      try {
        await conn.pc.addIceCandidate(queued[i]);
      } catch {
        // ignore stale candidates
      }
    }
  }

  private closePeerConnection(peerId: string): void {
    const conn = this.conns.get(peerId);
    if (!conn) return;
    this.conns.delete(peerId);
    if (conn.iceRestartTimer) {
      this.cancelTimeout(conn.iceRestartTimer);
      conn.iceRestartTimer = null;
    }
    if (conn.audioChain) {
      conn.audioChain.dispose();
      conn.audioChain = null;
    }
    if (conn.sinkEl) {
      try {
        conn.sinkEl.pause?.();
        conn.sinkEl.srcObject = null;
      } catch {
        // ignore
      }
      conn.sinkEl = null;
    }
    try {
      conn.pc.onicecandidate = null;
      conn.pc.ontrack = null;
      conn.pc.oniceconnectionstatechange = null;
      conn.pc.onconnectionstatechange = null;
      conn.pc.close();
    } catch {
      // ignore
    }
  }

  private closeAllPeerConnections(): void {
    for (const peerId of [...this.conns.keys()]) {
      this.closePeerConnection(peerId);
    }
  }

  private pushVoiceState(force = false): void {
    if (!this.inRoom || !this.sendStateFn) return;
    const channel = this.getEffectiveChannel();
    const enabled = this.settings.enabled;
    const muted = this.mutedSelf || this.settings.deafened;
    const speaking = enabled && !muted && this.transmitting;
    const sig = `${enabled ? 1 : 0}|${channel}|${speaking ? 1 : 0}|${muted ? 1 : 0}`;
    if (!force && sig === this.lastSentStateSig) return;

    const now = this.nowMs();
    if (!force && now - this.lastSentStateMs < STATE_MIN_INTERVAL_MS) {
      this.pendingStateSync = true;
      return;
    }

    this.lastSentStateSig = sig;
    this.lastSentStateMs = now;
    this.pendingStateSync = false;
    this.sendStateFn({ enabled, channel, speaking, muted });
  }

  tick(_dt: number, getActorPosByActorId?: (actorId: string) => Vec3 | null): void {
    if (!this.inRoom || this.disposed) return;

    const now = this.nowMs();

    // Ensure local meter attaches once AudioContext unlocks
    if (this.localStream && !this.localMeter) {
      this.attachLocalMeter();
    }

    // 1. Local mic metering + PTT / VAD transmission gating
    const rawRms = this.localMeter ? this.localMeter.getRms() : 0;
    const clampedRms = Number.isFinite(rawRms) ? Math.max(0, rawRms) : 0;
    const localDb = clampedRms > 1e-5 ? 20 * Math.log10(clampedRms) : -96;
    this.localLevel = clamp(clampedRms * 3.0, 0, 1);

    let nextTransmitting = false;
    if (this.settings.enabled && !this.settings.deafened && !this.mutedSelf && this.localTrack) {
      if (this.settings.inputMode === 'ptt') {
        nextTransmitting = this.pttHeld || now < this.pttHangoverUntilMs;
      } else {
        if (localDb >= this.settings.vadThresholdDb) {
          this.vadHangoverUntilMs = now + VAD_HANGOVER_MS;
        }
        nextTransmitting = localDb >= this.settings.vadThresholdDb || now < this.vadHangoverUntilMs;
      }
    }

    if (this.localTrack && this.localTrack.enabled !== nextTransmitting) {
      this.localTrack.enabled = nextTransmitting;
    }

    if (nextTransmitting !== this.transmitting) {
      this.transmitting = nextTransmitting;
      if (this.settings.inputMode === 'ptt' && this.settings.radioFilter) {
        this.sound.playRadioSquelch(nextTransmitting);
      }
      this.pushVoiceState(false);
    } else if (this.pendingStateSync && now - this.lastSentStateMs >= STATE_MIN_INTERVAL_MS) {
      this.pushVoiceState(false);
    }

    // 2. Remote peer Web Audio upgrade, RMS metering, 3D proximity tracking & ducking
    let anyRemoteSpeaking = false;
    for (const [peerId, conn] of this.conns) {
      if (conn.remoteStream && !conn.audioChain) {
        this.tryAttachWebAudioChain(conn);
      }
      const peer = this.peersById.get(peerId);
      const mutedByLocal = this.mutedPeers.has(peerId);

      if (conn.audioChain) {
        const level = mutedByLocal || this.settings.deafened ? 0 : conn.audioChain.getLevel();
        conn.level = level;
        if (peer?.channel === 'proximity' && peer.actorId && getActorPosByActorId) {
          const pos = getActorPosByActorId(peer.actorId);
          conn.audioChain.setSpatial(true, pos);
        } else {
          conn.audioChain.setSpatial(false);
        }
        if (level > REMOTE_SPEAKING_RMS_THRESHOLD) {
          anyRemoteSpeaking = true;
        }
      } else {
        const serverSpeaking = Boolean(peer?.speaking) && !mutedByLocal && !this.settings.deafened;
        conn.level = serverSpeaking ? 0.4 : 0;
        if (serverSpeaking) anyRemoteSpeaking = true;
      }
    }

    this.sound.setLiveVoiceDucking(anyRemoteSpeaking);
  }

  getHudSnapshot(pttKeyLabel: string, muteKeyLabel: string): VoiceHudState {
    const channel = this.getEffectiveChannel();
    const activeSpeakers: VoiceSpeakerHudEntry[] = [];
    const roster: VoiceRosterHudEntry[] = [];
    let connectedPeers = 0;
    let eligiblePeers = 0;

    if (this.transmitting) {
      activeSpeakers.push({
        clientId: this.localClientId,
        actorId: this.localActorId,
        callsign: this.localCallsign,
        team: this.localTeam,
        channel,
        level: Math.max(0.25, this.localLevel),
        isLocal: true,
        mutedByLocal: false,
      });
    }

    for (const [peerId, peer] of this.peersById) {
      if (peerId === this.localClientId) continue;
      const eligible = this.shouldConnectToPeer(peer);
      if (eligible) eligiblePeers += 1;

      const conn = this.conns.get(peerId);
      const isConnected =
        Boolean(conn) &&
        (conn!.pc.connectionState === 'connected' ||
          conn!.pc.iceConnectionState === 'connected' ||
          conn!.pc.iceConnectionState === 'completed');
      if (isConnected) connectedPeers += 1;

      const mutedByLocal = this.mutedPeers.has(peerId);
      const level = conn?.level ?? 0;
      const remoteSpeaking =
        !mutedByLocal &&
        !this.settings.deafened &&
        (level > REMOTE_SPEAKING_RMS_THRESHOLD ||
          (peer.speaking && canPeerHearVoice(peer, this.getLocalAccessPeer(), this.mode)));

      if (remoteSpeaking && activeSpeakers.length < 5) {
        activeSpeakers.push({
          clientId: peer.clientId,
          actorId: peer.actorId,
          callsign: peer.callsign,
          team: peer.team,
          channel: peer.channel,
          level: Math.max(0.22, level),
          isLocal: false,
          mutedByLocal: false,
        });
      }

      roster.push({
        clientId: peer.clientId,
        actorId: peer.actorId,
        callsign: peer.callsign,
        team: peer.team,
        enabled: peer.enabled,
        channel: peer.channel,
        speaking: remoteSpeaking,
        mutedSelf: peer.muted,
        mutedByLocal,
        connected: isConnected,
        level,
      });
    }

    return {
      enabled: this.settings.enabled,
      micState: this.micState,
      inputMode: this.settings.inputMode,
      channel,
      transmitting: this.transmitting,
      mutedSelf: this.mutedSelf,
      deafened: this.settings.deafened,
      localLevel: this.localLevel,
      connectedPeers,
      eligiblePeers,
      pttKeyLabel,
      muteKeyLabel,
      activeSpeakers,
      roster,
    };
  }

  /** Read-only diagnostic handle for QA & tests (connection states, sender tracks, live RTCPeerConnections). */
  getPeerDiagnostics(): Array<{
    peerId: string;
    connectionState: RTCPeerConnectionState;
    iceConnectionState: RTCIceConnectionState;
    hasSenderTrack: boolean;
    hasRemoteStream: boolean;
    pc: RTCPeerConnection;
  }> {
    const out: Array<{
      peerId: string;
      connectionState: RTCPeerConnectionState;
      iceConnectionState: RTCIceConnectionState;
      hasSenderTrack: boolean;
      hasRemoteStream: boolean;
      pc: RTCPeerConnection;
    }> = [];
    for (const [peerId, conn] of this.conns) {
      out.push({
        peerId,
        connectionState: conn.pc.connectionState,
        iceConnectionState: conn.pc.iceConnectionState,
        hasSenderTrack: conn.attachedTrack !== null,
        hasRemoteStream: conn.remoteStream !== null,
        pc: conn.pc,
      });
    }
    return out;
  }
}
