import { buildSoundBank, type SoundBank, type SoundKey } from './audioSynth';
import type {
  ActorState,
  AudioSettings,
  FlagState,
  MapId,
  ProjectileState,
  SpatialAudioMode,
  SurfaceType,
  Team,
  Vec3,
  VehicleKind,
  VoicePersona,
  WeaponId,
} from './types';

export const SPEED_OF_SOUND = 343.3;
export const ONE_SHOT_POOL_SIZE = 24;
export const HRTF_DISTANCE_THRESHOLD = 110;
export const DEATH_SCREAM_MAX_DIST_M = 115;
export const MAX_CONCURRENT_DEATH_SCREAMS = 4;
const ZERO_VEC: Vec3 = { x: 0, y: 0, z: 0 };

export type MusicState = 'menu' | 'gameplay' | 'overtime' | 'none';

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  masterVolume: 0.8,
  sfxVolume: 0.9,
  ambientVolume: 0.65,
  musicVolume: 0.45,
  voiceVolume: 0.9,
  spatialMode: 'hrtf',
};

export interface VoicePeerAudioChain {
  setGain(v: number): void;
  setRadioFilter(on: boolean): void;
  setSpatial(on: boolean, pos?: Vec3 | null): void;
  updatePosition(pos: Vec3 | null): void;
  getLevel(): number;
  dispose(): void;
}

export interface VoiceSlotMeta {
  active: boolean;
  priority: number; // 0 = highest (UI/local), 1 = explosions/hits, 2 = distant/whiz, 3 = bot foley
  startedAt: number;
  endAt: number;
}

export interface AudioTelemetry {
  unlocked: boolean;
  muted: boolean;
  spatialMode: SpatialAudioMode;
  masterVolume: number;
  sfxVolume: number;
  ambientVolume: number;
  musicVolume: number;
  musicState: MusicState;
  activeOneShotVoices: number;
  active3DLoops: number;
  reverbReady: boolean;
  bankCount: number;
  buildTimeMs: number;
  listenerPos: [number, number, number];
  sfxSamplesLoaded: number;
  sfxSamplesTotal: number;
  sfxPackReady: boolean;
}

export interface SfxManifestEntry {
  loop: boolean;
  gainScale?: number;
  files: string[];
}

export interface SfxManifest {
  version: number;
  engine?: string;
  keyCount: number;
  fileCount: number;
  entries: Partial<Record<SoundKey, SfxManifestEntry>>;
}

const MAX_CONCURRENT_SFX = 4;
const LOOP_TRIM_THRESHOLD = 0.0018; // ~ -55 dB
const SFX_TIER1_KEYS: readonly SoundKey[] = [
  'fire_discus',
  'fire_chaingun',
  'fire_grenade',
  'fire_laser',
  'fire_plasma',
  'fire_mortar',
  'explode_discus',
  'explode_grenade',
  'explode_mortar',
  'explode_plasma',
  'blue_plate_chime',
  'ski_snow_loop',
  'jet_loop',
  'wind_alpine_loop',
  'chaingun_spin_loop',
  'vehicle_hover_loop',
  'music_menu_loop',
  'music_overtime_loop',
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/**
 * Computes explicit radial Doppler playbackRate (Web Audio deprecated AudioListener.dopplerFactor).
 * Approaching source -> rate > 1.0; receding source -> rate < 1.0; clamped to [0.72, 1.45].
 */
export function computeDopplerRate(
  srcPos: Vec3,
  srcVel: Vec3,
  listenerPos: Vec3,
  listenerVel: Vec3,
  scale = 0.85
): number {
  const dx = srcPos.x - listenerPos.x;
  const dy = srcPos.y - listenerPos.y;
  const dz = srcPos.z - listenerPos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dist) || dist < 0.5) return 1.0;
  const relRadialVel =
    ((srcVel.x - listenerVel.x) * dx +
      (srcVel.y - listenerVel.y) * dy +
      (srcVel.z - listenerVel.z) * dz) /
    dist;
  if (!Number.isFinite(relRadialVel)) return 1.0;
  const ratio = SPEED_OF_SOUND / Math.max(120, SPEED_OF_SOUND + relRadialVel * scale);
  return clamp(ratio, 0.72, 1.45);
}

/**
 * Exponential cold-air high-frequency absorption curve: 18 kHz close -> 850 Hz at 240m.
 */
export function computeAirAbsorptionHz(dist: number): number {
  const d = Math.max(0, Number.isFinite(dist) ? dist : 0);
  return clamp(18000 * Math.pow(0.055, d / 240), 850, 18000);
}

/**
 * Speed-of-sound propagation delay for distant world blasts/heavy shots (> 25m, capped at 0.45s).
 */
export function computeSpeedOfSoundDelay(dist: number, applyDelay = true): number {
  if (!applyDelay || !Number.isFinite(dist) || dist <= 25) return 0;
  return Math.min(0.45, dist / SPEED_OF_SOUND);
}

/**
 * Distance-scaled wet alpine canyon reverb send (explosions receive +0.18 canyon echo bonus).
 */
export function computeReverbSend(dist: number, isExplosion = false): number {
  const d = Math.max(0, Number.isFinite(dist) ? dist : 0);
  const base = clamp(0.06 + (d / 160) * 0.52, 0.06, 0.58);
  return isExplosion ? Math.min(0.76, base + 0.18) : base;
}

/**
 * Priority-based voice pool allocator with stealing.
 * Prefers inactive or expired slots; otherwise steals the oldest slot with equal-or-lower priority
 * (higher numeric tier). Returns -1 if all slots hold strictly higher-priority active voices.
 */
export function selectVoiceSlot(
  slots: readonly VoiceSlotMeta[],
  priority: number,
  now: number
): number {
  for (let i = 0; i < slots.length; i++) {
    if (!slots[i].active || now >= slots[i].endAt) {
      return i;
    }
  }
  let victimIdx = -1;
  let worstPriority = priority - 1;
  let oldestStart = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s.priority >= priority) {
      if (s.priority > worstPriority || (s.priority === worstPriority && s.startedAt < oldestStart)) {
        worstPriority = s.priority;
        oldestStart = s.startedAt;
        victimIdx = i;
      }
    }
  }
  return victimIdx;
}

/**
 * Removes MP3 encoder boundary padding (< -55 dB, preserving >= 60% of the buffer) and folds
 * the trailing crossfadeSec onto the start with equal-power sin/cos overlap-add so looping
 * AudioBufferSourceNodes wrap cleanly with zero boundary clicks and strictly finite [-1, 1] PCM.
 */
export function sanitizeDecodedLoopBuffer(
  ctx: BaseAudioContext,
  buf: AudioBuffer,
  crossfadeSec = 0.014
): AudioBuffer {
  const numCh = Math.max(1, buf.numberOfChannels);
  const sr = buf.sampleRate;
  const len = buf.length;
  if (len <= 0) {
    return ctx.createBuffer(numCh, 1, sr);
  }

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numCh; ch++) {
    channels.push(buf.getChannelData(ch));
  }

  // 1. Scan across all channels for leading/trailing near-silent MP3 padding (< -55 dB)
  let start = 0;
  while (start < len) {
    let active = false;
    for (let ch = 0; ch < numCh; ch++) {
      const s = channels[ch][start];
      if (Number.isFinite(s) && Math.abs(s) >= LOOP_TRIM_THRESHOLD) {
        active = true;
        break;
      }
    }
    if (active) break;
    start++;
  }

  let end = len;
  while (end > start) {
    let active = false;
    for (let ch = 0; ch < numCh; ch++) {
      const s = channels[ch][end - 1];
      if (Number.isFinite(s) && Math.abs(s) >= LOOP_TRIM_THRESHOLD) {
        active = true;
        break;
      }
    }
    if (active) break;
    end--;
  }

  // Preserve at least 60% of the original buffer (and handle all-silent buffers safely)
  const minKeep = Math.max(1, Math.ceil(len * 0.6));
  if (start >= end) {
    start = 0;
    end = len;
  } else if (end - start < minKeep) {
    const deficit = minKeep - (end - start);
    const padLeft = Math.floor(deficit / 2);
    const padRight = deficit - padLeft;
    start = Math.max(0, start - padLeft);
    end = Math.min(len, end + padRight);
    if (end - start < minKeep) {
      if (start === 0) {
        end = Math.min(len, minKeep);
      } else {
        start = Math.max(0, end - minKeep);
      }
    }
  }

  const trimmedLen = Math.max(1, end - start);
  const requestedFade = Math.max(0, Math.floor(crossfadeSec * sr));
  const fadeSamples = Math.min(requestedFade, Math.floor(trimmedLen / 6));
  const outLen = Math.max(1, trimmedLen - fadeSamples);

  const out = ctx.createBuffer(numCh, outLen, sr);
  const halfPi = Math.PI * 0.5;

  for (let ch = 0; ch < numCh; ch++) {
    const src = channels[ch];
    const dst = out.getChannelData(ch);

    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const wIn = Math.sin(t * halfPi);
      const wOut = Math.cos(t * halfPi);
      const headRaw = src[start + i];
      const tailRaw = src[start + outLen + i];
      const head = Number.isFinite(headRaw) ? headRaw : 0;
      const tail = Number.isFinite(tailRaw) ? tailRaw : 0;
      dst[i] = clamp(head * wIn + tail * wOut, -1, 1);
    }

    for (let i = fadeSamples; i < outLen; i++) {
      const raw = src[start + i];
      dst[i] = Number.isFinite(raw) ? clamp(raw, -1, 1) : 0;
    }
  }

  return out;
}

interface OneShotVoice extends VoiceSlotMeta {
  lpf: BiquadFilterNode;
  panner: PannerNode;
  dryGain: GainNode;
  wetGain: GainNode;
  source: AudioBufferSourceNode | null;
}

interface SpatialLoopSlot {
  lpf: BiquadFilterNode;
  panner: PannerNode;
  dryGain: GainNode;
  wetGain: GainNode;
  source: AudioBufferSourceNode | null;
  currentKey: SoundKey | null;
  active: boolean;
}

function setAudioParamSmooth(param: AudioParam | undefined, val: number, now: number, tc = 0.015): void {
  if (!param || !Number.isFinite(val)) return;
  param.setTargetAtTime(val, now, tc);
}

/**
 * Selects the biome-accurate looping SoundKey for nearby bots & remote MP players.
 */
export function selectRemoteMovementSoundKey(jetting: boolean, surface: SurfaceType): SoundKey {
  if (jetting) return 'jet_loop';
  if (surface === 'metal') return 'ski_metal_loop';
  if (surface === 'rock') return 'ski_rock_loop';
  return 'ski_snow_loop';
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private bank: SoundBank | null = null;

  // Mastering & buses
  private masterBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private radioBus: GainNode | null = null;
  private voiceChatBus: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private voiceChatActive = false;
  private voiceDeafened = false;
  private liveVoiceDuckActive = false;
  private readonly voicePeerChains = new Set<{ panner: PannerNode; dispose(): void }>();
  private activeVoiceSource: AudioBufferSourceNode | null = null;
  private activeVoiceNodes: AudioNode[] = [];
  private readonly activeDeathScreams: Array<{ source: AudioBufferSourceNode; nodes: AudioNode[]; startedAt: number }> = [];
  private activePreviewSource: AudioBufferSourceNode | null = null;
  private activePreviewNodes: AudioNode[] = [];
  private reverbSend: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;

  // 24-voice 3D one-shot pool
  private readonly oneShotPool: OneShotVoice[] = [];
  // 12 continuous 3D Doppler emitter slots: 6 projectiles + 4 bots + 2 beacons
  private readonly projLoops: SpatialLoopSlot[] = [];
  private readonly botLoops: SpatialLoopSlot[] = [];
  private readonly beaconLoops: SpatialLoopSlot[] = [];

  // Local player continuous loops
  private skiSnowGain: GainNode | null = null;
  private skiRockGain: GainNode | null = null;
  private skiMetalGain: GainNode | null = null;
  private skiFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private jetGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private spinGain: GainNode | null = null;
  private spinSource: AudioBufferSourceNode | null = null;
  private healGain: GainNode | null = null;
  private repairBeamGain: GainNode | null = null;
  private vehicleHoverGain: GainNode | null = null;
  private vehicleHoverFilter: BiquadFilterNode | null = null;
  private vehicleHoverSource: AudioBufferSourceNode | null = null;
  private musicState: MusicState = 'none';
  private musicLoopGain: GainNode | null = null;
  private musicLoopSource: AudioBufferSourceNode | null = null;
  private musicLoopKey: SoundKey | null = null;
  private musicStingSource: AudioBufferSourceNode | null = null;
  private musicStingActive = false;

  private readonly rrCounters = new Map<SoundKey, number>();
  private readonly whizzedProjIds = new Set<number>();
  private readonly listenerPos: Vec3 = { x: 0, y: 20, z: 0 };
  private readonly listenerVel: Vec3 = { x: 0, y: 0, z: 0 };

  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private muted = false;
  private paused = true;
  private hidden = false;
  private lowEnergyTimer = 0;
  private lastJumpAt = -Infinity;
  private lastSkiCatchAt = -Infinity;

  // Tracked local loops + neural SFX hot-swap state (STARCREST-040)
  private readonly baseUrl: string;
  private readonly localLoopEntries = new Map<
    SoundKey,
    { dest: AudioNode; source: AudioBufferSourceNode | null }
  >();
  private readonly sfxGainScales = new Map<SoundKey, number>();
  private readonly rawSfxBuffers = new Map<string, ArrayBuffer>();
  private readonly inflightRawFetches = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly loadedSfxKeys = new Set<SoundKey>();
  private readonly sfxManifestEntries = new Map<SoundKey, SfxManifestEntry>();
  private sfxOrderedKeys: SoundKey[] = [];
  private sfxSamplesTotal = 0;
  private sfxManifestLoaded = false;
  private sfxManifestLoading = false;
  private sfxDecodeStarted = false;
  private loadGen = 0;

  // Scratch candidate arrays (zero hot-loop allocations)
  private readonly projCandidates: Array<{ proj: ProjectileState; distSq: number }> = [];
  private readonly botCandidates: Array<{ actor: ActorState; distSq: number }> = [];
  private readonly activeProjIds = new Set<number>();

  constructor() {
    const rawBase = import.meta.env?.BASE_URL ?? '/';
    this.baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  }

  private getSfxGainScale(key: SoundKey): number {
    return this.sfxGainScales.get(key) ?? 1.0;
  }

  /**
   * Non-blocking boot prefetch for neural SFX manifest + raw MP3 bytes (Tier 1 combat/loops first,
   * max concurrency 4). Safe in headless/Node/offline environments (silently keeps procedural fallback).
   */
  prefetchSfx(): void {
    if (this.sfxManifestLoaded || this.sfxManifestLoading || typeof fetch !== 'function') return;
    this.sfxManifestLoading = true;
    const gen = this.loadGen;
    const url = `${this.baseUrl}audio/sfx/manifest.json`;

    let req: Promise<Response>;
    try {
      req = fetch(url);
    } catch {
      this.sfxManifestLoading = false;
      return;
    }

    req
      .then((res) => (res.ok ? (res.json() as Promise<SfxManifest>) : null))
      .then((data) => {
        if (gen !== this.loadGen) return;
        if (!data || !data.entries || typeof data.entries !== 'object') return;

        const validEntries = new Map<SoundKey, SfxManifestEntry>();
        for (const [rawKey, entry] of Object.entries(data.entries)) {
          if (
            entry &&
            Array.isArray(entry.files) &&
            entry.files.length > 0 &&
            entry.files.every((f) => typeof f === 'string' && f.length > 0)
          ) {
            validEntries.set(rawKey as SoundKey, {
              loop: Boolean(entry.loop),
              gainScale: typeof entry.gainScale === 'number' ? entry.gainScale : 1.0,
              files: entry.files,
            });
          }
        }
        if (validEntries.size === 0) return;

        const tier1Set = new Set<SoundKey>(SFX_TIER1_KEYS);
        const ordered: SoundKey[] = [];
        for (const k of SFX_TIER1_KEYS) {
          if (validEntries.has(k)) ordered.push(k);
        }
        for (const k of validEntries.keys()) {
          if (!tier1Set.has(k)) ordered.push(k);
        }

        this.sfxManifestEntries.clear();
        for (const [k, v] of validEntries) {
          this.sfxManifestEntries.set(k, v);
        }
        this.sfxOrderedKeys = ordered;
        this.sfxSamplesTotal = ordered.length;
        this.sfxManifestLoaded = true;

        if (this.ctx && this.bank) {
          this.startSfxSampleDecode(gen);
        } else {
          this.prefetchRawSfxBytes(gen);
        }
      })
      .catch(() => {
        // Offline / 404 / headless fallback: keep synchronous procedural audioSynth buffers
      })
      .finally(() => {
        if (gen === this.loadGen) {
          this.sfxManifestLoading = false;
        }
      });
  }

  private fetchRawSfxFile(file: string, gen: number): Promise<ArrayBuffer | null> {
    if (gen !== this.loadGen) return Promise.resolve(null);
    const cached = this.rawSfxBuffers.get(file);
    if (cached) {
      return Promise.resolve(cached);
    }
    const existing = this.inflightRawFetches.get(file);
    if (existing) {
      return existing;
    }
    if (typeof fetch !== 'function') return Promise.resolve(null);

    let req: Promise<Response>;
    try {
      req = fetch(`${this.baseUrl}${file}`);
    } catch {
      return Promise.resolve(null);
    }

    const p = req
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (gen !== this.loadGen || !buf) return null;
        if (!this.sfxDecodeStarted) {
          this.rawSfxBuffers.set(file, buf);
        }
        return buf;
      })
      .catch(() => null)
      .finally(() => {
        if (this.inflightRawFetches.get(file) === p) {
          this.inflightRawFetches.delete(file);
        }
      });

    this.inflightRawFetches.set(file, p);
    return p;
  }

  private prefetchRawSfxBytes(gen: number): void {
    const files: string[] = [];
    for (const key of this.sfxOrderedKeys) {
      const entry = this.sfxManifestEntries.get(key);
      if (!entry) continue;
      for (const f of entry.files) {
        files.push(f);
      }
    }
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < files.length) {
        if (gen !== this.loadGen || this.sfxDecodeStarted) return;
        const file = files[cursor++];
        await this.fetchRawSfxFile(file, gen);
      }
    };
    const count = Math.min(MAX_CONCURRENT_SFX, files.length);
    for (let i = 0; i < count; i++) {
      void worker();
    }
  }

  private startSfxSampleDecode(gen = this.loadGen): void {
    if (gen !== this.loadGen || !this.ctx || !this.bank) return;
    if (!this.sfxManifestLoaded) {
      if (!this.sfxManifestLoading) {
        this.prefetchSfx();
      }
      return;
    }
    if (this.sfxDecodeStarted) return;
    this.sfxDecodeStarted = true;

    const keys = this.sfxOrderedKeys.slice();
    let cursor = 0;

    const decodeKey = async (key: SoundKey): Promise<void> => {
      if (gen !== this.loadGen || !this.ctx || !this.bank) return;
      if (this.loadedSfxKeys.has(key)) return;
      const entry = this.sfxManifestEntries.get(key);
      if (!entry || entry.files.length === 0) return;

      const decodedList: AudioBuffer[] = [];
      for (const file of entry.files) {
        if (gen !== this.loadGen || !this.ctx || !this.bank) return;
        let raw = this.rawSfxBuffers.get(file) ?? null;
        if (raw) {
          this.rawSfxBuffers.delete(file);
        } else {
          raw = await this.fetchRawSfxFile(file, gen);
          this.rawSfxBuffers.delete(file);
        }
        if (gen !== this.loadGen || !this.ctx || !this.bank || !raw) continue;
        if (typeof this.ctx.decodeAudioData !== 'function') return;

        try {
          const decoded = await this.ctx.decodeAudioData(raw.slice(0));
          if (gen !== this.loadGen || !this.ctx || !this.bank || !decoded) return;
          const finalBuf = entry.loop ? sanitizeDecodedLoopBuffer(this.ctx, decoded) : decoded;
          decodedList.push(finalBuf);
        } catch {
          // Corrupt/unsupported clip: ignore and keep procedural fallback if none succeed
        }
      }

      if (gen !== this.loadGen || !this.ctx || !this.bank) return;
      if (decodedList.length > 0) {
        this.swapKeyBuffers(key, decodedList, entry.loop, entry.gainScale ?? 1.0);
      }
    };

    const worker = async (): Promise<void> => {
      while (cursor < keys.length) {
        if (gen !== this.loadGen || !this.ctx || !this.bank) return;
        const key = keys[cursor++];
        await decodeKey(key);
      }
    };

    const count = Math.min(MAX_CONCURRENT_SFX, keys.length);
    for (let i = 0; i < count; i++) {
      void worker();
    }
  }

  /**
   * Atomically hot-swaps decoded neural AudioBuffers into the live SoundBank and cleanly rebinds
   * any active local or 3D spatial loops without clicks or stale spinSource references.
   */
  private swapKeyBuffers(
    key: SoundKey,
    buffers: AudioBuffer[],
    _isLoop: boolean,
    gainScale: number
  ): void {
    if (!this.ctx || !this.bank || buffers.length === 0) return;
    this.bank.buffers.set(key, buffers);
    this.sfxGainScales.set(
      key,
      clamp(Number.isFinite(gainScale) ? gainScale : 1.0, 0.25, 2.0)
    );
    this.loadedSfxKeys.add(key);

    // Hot-swap tracked local continuous loops
    const localEntry = this.localLoopEntries.get(key);
    if (localEntry) {
      if (localEntry.source) {
        try {
          localEntry.source.stop();
          localEntry.source.disconnect();
        } catch {
          // ignore already-stopped source
        }
        localEntry.source = null;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buffers[0];
      src.loop = true;
      src.connect(localEntry.dest);
      src.start(this.ctx.currentTime);
      localEntry.source = src;
      if (key === 'chaingun_spin_loop') {
        this.spinSource = src;
      } else if (key === 'wind_alpine_loop') {
        this.windSource = src;
      } else if (key === 'vehicle_hover_loop') {
        this.vehicleHoverSource = src;
      }
    }

    // Hot-swap active music loop when neural music MP3 finishes decoding
    if (this.musicLoopKey === key && (this.musicState === 'menu' || this.musicState === 'overtime')) {
      this.startOrSwapMusicLoop(key);
    }

    // Mark any matching active spatial loop slots for clean rebind on next updateWorldEmitters()
    const markSlotsForRebind = (slots: SpatialLoopSlot[]): void => {
      for (let i = 0; i < slots.length; i++) {
        if (slots[i].currentKey === key) {
          slots[i].currentKey = null;
        }
      }
    };
    markSlotsForRebind(this.projLoops);
    markSlotsForRebind(this.botLoops);
    markSlotsForRebind(this.beaconLoops);
  }

  /**
   * Must be called inside a user gesture (Deploy/Resume/click) to satisfy autoplay rules.
   */
  unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
        this.initGraph(this.ctx);
      } catch {
        this.ctx = null;
      }
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.applyBusVolumes();
    if (this.ctx && this.bank) {
      this.startSfxSampleDecode(this.loadGen);
    }
  }

  async unlockAsync(): Promise<boolean> {
    this.unlock();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // ignore browser autoplay rejection
      }
      this.applyBusVolumes();
    }
    return this.ctx.state === 'running';
  }

  private initGraph(ctx: AudioContext): void {
    this.bank = buildSoundBank(ctx);

    // Mastering: masterBus -> DynamicsCompressor -> Safety Peak Limiter -> destination
    this.masterBus = ctx.createGain();
    this.masterBus.gain.value = 0;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -10;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.14;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 2;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.05;

    this.masterBus.connect(this.compressor);
    this.compressor.connect(this.limiter);
    this.limiter.connect(ctx.destination);

    // Mix buses
    this.sfxBus = ctx.createGain();
    this.ambientBus = ctx.createGain();
    this.uiBus = ctx.createGain();
    this.radioBus = ctx.createGain();
    this.voiceChatBus = ctx.createGain();
    this.voiceChatBus.gain.value = this.voiceDeafened ? 0 : clamp(this.settings.voiceVolume ?? 0.9, 0, 1);
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = clamp(this.settings.musicVolume, 0, 1);
    this.musicLoopGain = ctx.createGain();
    this.musicLoopGain.gain.value = 0;
    this.reverbSend = ctx.createGain();
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.62;

    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = this.bank.impulseResponse;
    this.reverbNode.normalize = true;

    this.sfxBus.connect(this.masterBus);
    this.ambientBus.connect(this.masterBus);
    this.uiBus.connect(this.masterBus);
    this.radioBus.connect(this.masterBus);
    this.voiceChatBus.connect(this.masterBus);
    this.musicLoopGain.connect(this.musicGain);
    this.musicGain.connect(this.masterBus);
    this.reverbSend.connect(this.reverbNode);
    this.reverbNode.connect(this.reverbReturn);
    this.reverbReturn.connect(this.sfxBus);

    // Pre-allocate 24 spatial one-shot chains
    this.oneShotPool.length = 0;
    for (let i = 0; i < ONE_SHOT_POOL_SIZE; i++) {
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 18000;

      const panner = this.createPanner(ctx, 8, 220, 1.0);
      const dryGain = ctx.createGain();
      dryGain.gain.value = 1.0;
      const wetGain = ctx.createGain();
      wetGain.gain.value = 0.12;

      lpf.connect(panner);
      panner.connect(dryGain);
      panner.connect(wetGain);
      dryGain.connect(this.sfxBus);
      wetGain.connect(this.reverbSend);

      this.oneShotPool.push({
        lpf,
        panner,
        dryGain,
        wetGain,
        source: null,
        active: false,
        priority: 3,
        startedAt: 0,
        endAt: 0,
      });
    }

    // Pre-allocate 12 continuous 3D Doppler emitter chains (6 proj + 4 bot + 2 beacon)
    this.projLoops.length = 0;
    for (let i = 0; i < 6; i++) {
      this.projLoops.push(this.createSpatialLoopSlot(ctx, 5, 110, 1.35));
    }
    this.botLoops.length = 0;
    for (let i = 0; i < 4; i++) {
      this.botLoops.push(this.createSpatialLoopSlot(ctx, 4, 80, 1.5));
    }
    this.beaconLoops.length = 0;
    for (let i = 0; i < 2; i++) {
      this.beaconLoops.push(this.createSpatialLoopSlot(ctx, 4, 65, 1.5));
    }

    // Local player continuous loops
    this.setupLocalLoops(ctx);
    this.applyBusVolumes();
  }

  private createPanner(
    ctx: AudioContext,
    refDistance: number,
    maxDistance: number,
    rolloffFactor: number
  ): PannerNode {
    const p = ctx.createPanner();
    p.panningModel = this.settings.spatialMode === 'hrtf' ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = refDistance;
    p.maxDistance = maxDistance;
    p.rolloffFactor = rolloffFactor;
    return p;
  }

  private createSpatialLoopSlot(
    ctx: AudioContext,
    refDistance: number,
    maxDistance: number,
    rolloff: number
  ): SpatialLoopSlot {
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 14000;
    const panner = this.createPanner(ctx, refDistance, maxDistance, rolloff);
    const dryGain = ctx.createGain();
    dryGain.gain.value = 0;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0;

    lpf.connect(panner);
    panner.connect(dryGain);
    panner.connect(wetGain);
    dryGain.connect(this.sfxBus!);
    wetGain.connect(this.reverbSend!);

    return {
      lpf,
      panner,
      dryGain,
      wetGain,
      source: null,
      currentKey: null,
      active: false,
    };
  }

  private startLoopBuffer(
    ctx: AudioContext,
    key: SoundKey,
    dest: AudioNode
  ): AudioBufferSourceNode | null {
    const buf = this.bank?.buffers.get(key)?.[0];
    const src = buf ? ctx.createBufferSource() : null;
    if (src && buf) {
      src.buffer = buf;
      src.loop = true;
      src.connect(dest);
      src.start();
    }
    this.localLoopEntries.set(key, { dest, source: src });
    return src;
  }

  private setupLocalLoops(ctx: AudioContext): void {
    if (!this.sfxBus || !this.ambientBus || !this.bank) return;
    this.localLoopEntries.clear();

    // Surface-crossfaded ski loops
    this.skiFilter = ctx.createBiquadFilter();
    this.skiFilter.type = 'lowpass';
    this.skiFilter.frequency.value = 1200;
    this.skiFilter.connect(this.sfxBus);

    this.skiSnowGain = ctx.createGain();
    this.skiSnowGain.gain.value = 0;
    this.skiSnowGain.connect(this.skiFilter);
    this.startLoopBuffer(ctx, 'ski_snow_loop', this.skiSnowGain);

    this.skiRockGain = ctx.createGain();
    this.skiRockGain.gain.value = 0;
    this.skiRockGain.connect(this.skiFilter);
    this.startLoopBuffer(ctx, 'ski_rock_loop', this.skiRockGain);

    this.skiMetalGain = ctx.createGain();
    this.skiMetalGain.gain.value = 0;
    this.skiMetalGain.connect(this.skiFilter);
    this.startLoopBuffer(ctx, 'ski_metal_loop', this.skiMetalGain);

    // Stereo alpine wind bed
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 900;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.ambientBus);
    this.windSource = this.startLoopBuffer(ctx, 'wind_alpine_loop', this.windFilter);

    // Local jetpack thruster loop
    this.jetFilter = ctx.createBiquadFilter();
    this.jetFilter.type = 'lowpass';
    this.jetFilter.frequency.value = 1200;
    this.jetGain = ctx.createGain();
    this.jetGain.gain.value = 0;
    this.jetFilter.connect(this.jetGain);
    this.jetGain.connect(this.sfxBus);
    this.startLoopBuffer(ctx, 'jet_loop', this.jetFilter);

    // Chaingun rotary barrel spin-up motor whine
    this.spinGain = ctx.createGain();
    this.spinGain.gain.value = 0;
    this.spinGain.connect(this.sfxBus);
    this.spinSource = this.startLoopBuffer(ctx, 'chaingun_spin_loop', this.spinGain);

    // Repair pad harmonic heal shimmer
    this.healGain = ctx.createGain();
    this.healGain.gain.value = 0;
    this.healGain.connect(this.sfxBus);
    this.startLoopBuffer(ctx, 'repair_heal_loop', this.healGain);

    // Repair Pack focused plasma-welder beam loop (STARCREST-055)
    this.repairBeamGain = ctx.createGain();
    this.repairBeamGain.gain.value = 0;
    this.repairBeamGain.connect(this.sfxBus);
    this.startLoopBuffer(ctx, 'pack_repair_loop', this.repairBeamGain);

    // Continuous VTOL dropship hover turbine loop (STARCREST-096)
    this.vehicleHoverFilter = ctx.createBiquadFilter();
    this.vehicleHoverFilter.type = 'lowpass';
    this.vehicleHoverFilter.frequency.value = 1100;
    this.vehicleHoverGain = ctx.createGain();
    this.vehicleHoverGain.gain.value = 0;
    this.vehicleHoverFilter.connect(this.vehicleHoverGain);
    this.vehicleHoverGain.connect(this.sfxBus);
    this.vehicleHoverSource = this.startLoopBuffer(ctx, 'vehicle_hover_loop', this.vehicleHoverFilter);

    // If a music state was requested before unlock(), engage it now
    if (this.musicState === 'menu' || this.musicState === 'overtime') {
      this.applyMusicStateNow();
    }
  }

  private applyBusVolumes(): void {
    if (!this.ctx || !this.masterBus || !this.sfxBus || !this.ambientBus || !this.uiBus) return;
    const now = this.ctx.currentTime;
    const musicAudibleWhilePaused = this.musicState === 'menu' || this.musicStingActive;
    const voiceAudibleWhilePaused = this.voiceChatActive && !this.voiceDeafened;
    const previewAudibleWhilePaused = this.activePreviewSource !== null;
    const masterSilenced =
      this.muted || this.hidden || (this.paused && !musicAudibleWhilePaused && !voiceAudibleWhilePaused && !previewAudibleWhilePaused);
    const masterTarget = masterSilenced ? 0 : clamp(this.settings.masterVolume, 0, 1) * 0.85;
    const gameplayMul = this.paused ? 0 : 1;
    const duckSfx = this.liveVoiceDuckActive ? 0.84 : 1.0;
    const duckAmbient = this.liveVoiceDuckActive ? 0.66 : 1.0;
    const duckMusic = this.liveVoiceDuckActive ? 0.66 : 1.0;
    const duckTc = this.liveVoiceDuckActive ? 0.06 : 0.28;
    const sfxVol = clamp(this.settings.sfxVolume, 0, 1) * gameplayMul * duckSfx;
    const ambientVol =
      clamp(this.settings.ambientVolume, 0, 1) *
      (this.activeVoiceSource ? 0.75 : 1.0) *
      duckAmbient *
      gameplayMul;
    const musicVol = clamp(this.settings.musicVolume, 0, 1) * duckMusic;
    const voiceVol =
      this.muted || this.hidden || this.voiceDeafened
        ? 0
        : clamp(this.settings.voiceVolume ?? 0.9, 0, 1);

    this.masterBus.gain.setTargetAtTime(masterTarget, now, masterSilenced ? 0.04 : 0.02);
    this.sfxBus.gain.setTargetAtTime(sfxVol, now, duckTc);
    if (this.radioBus) {
      this.radioBus.gain.setTargetAtTime(sfxVol, now, 0.04);
    }
    if (this.voiceChatBus) {
      this.voiceChatBus.gain.setTargetAtTime(voiceVol, now, 0.025);
    }
    this.ambientBus.gain.cancelScheduledValues?.(now);
    this.ambientBus.gain.setTargetAtTime(ambientVol, now, duckTc);
    this.uiBus.gain.setTargetAtTime(clamp(this.settings.sfxVolume, 0, 1) * gameplayMul * 0.92, now, 0.02);
    if (this.musicGain) {
      const musicActive = !this.muted && !this.hidden && (!this.paused || musicAudibleWhilePaused);
      this.musicGain.gain.setTargetAtTime(musicActive ? musicVol : 0, now, duckTc);
    }
  }

  setSettings(partial: Partial<AudioSettings>): void {
    this.settings = {
      masterVolume: clamp(partial.masterVolume ?? this.settings.masterVolume, 0, 1),
      sfxVolume: clamp(partial.sfxVolume ?? this.settings.sfxVolume, 0, 1),
      ambientVolume: clamp(partial.ambientVolume ?? this.settings.ambientVolume, 0, 1),
      musicVolume: clamp(partial.musicVolume ?? this.settings.musicVolume, 0, 1),
      voiceVolume: clamp(partial.voiceVolume ?? this.settings.voiceVolume ?? 0.9, 0, 1),
      spatialMode: partial.spatialMode ?? this.settings.spatialMode,
    };
    if (this.ctx) {
      const model: PanningModelType = this.settings.spatialMode === 'hrtf' ? 'HRTF' : 'equalpower';
      for (let i = 0; i < this.oneShotPool.length; i++) {
        this.oneShotPool[i].panner.panningModel = model;
      }
      for (let i = 0; i < this.projLoops.length; i++) this.projLoops[i].panner.panningModel = model;
      for (let i = 0; i < this.botLoops.length; i++) this.botLoops[i].panner.panningModel = model;
      for (let i = 0; i < this.beaconLoops.length; i++) this.beaconLoops[i].panner.panningModel = model;
      for (const chain of this.voicePeerChains) chain.panner.panningModel = model;
    }
    this.applyBusVolumes();
  }

  getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  getVoiceChatBus(): GainNode | null {
    return this.voiceChatBus;
  }

  setVoiceChatActive(active: boolean): void {
    if (this.voiceChatActive === active) return;
    this.voiceChatActive = active;
    this.applyBusVolumes();
  }

  setVoiceDeafened(deafened: boolean): void {
    if (this.voiceDeafened === deafened) return;
    this.voiceDeafened = deafened;
    this.applyBusVolumes();
  }

  setLiveVoiceDucking(active: boolean): void {
    if (this.liveVoiceDuckActive === active) return;
    this.liveVoiceDuckActive = active;
    this.applyBusVolumes();
  }

  playRadioSquelch(transmitStart: boolean): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (this.muted || this.hidden || this.voiceDeafened) return;
    const dest = this.voiceChatBus ?? this.uiBus;
    if (!dest) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(transmitStart ? 1180 : 960, now);
      osc.frequency.exponentialRampToValueAtTime(transmitStart ? 1480 : 720, now + 0.032);
      const peak = transmitStart ? 0.07 : 0.055;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now);
      osc.stop(now + 0.038);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }
  }

  createVoicePeerNodes(
    stream: MediaStream,
    opts: { radioFilter: boolean; spatial: boolean; gain: number }
  ): VoicePeerAudioChain | null {
    if (!this.ctx || !this.voiceChatBus) return null;
    const ctx = this.ctx;
    const bus = this.voiceChatBus;
    let source: MediaStreamAudioSourceNode;
    try {
      source = ctx.createMediaStreamSource(stream);
    } catch {
      return null;
    }

    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = opts.radioFilter ? 240 : 10;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2400;
    presence.Q.value = 1.1;
    presence.gain.value = opts.radioFilter ? 3.0 : 0;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = opts.radioFilter ? 4600 : 20000;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.45;
    const timeBuf = new Float32Array(analyser.fftSize);

    const peerGain = ctx.createGain();
    peerGain.gain.value = clamp(opts.gain, 0, 2);

    const panner = this.createPanner(ctx, 6, 55, 1.4);
    panner.distanceModel = 'inverse';

    source.connect(hpf);
    hpf.connect(presence);
    presence.connect(lpf);
    lpf.connect(analyser);
    analyser.connect(peerGain);

    let spatialConnected = false;
    let disposed = false;
    const applyRouting = (spatial: boolean): void => {
      if (disposed) return;
      try {
        peerGain.disconnect();
      } catch {
        // ignore
      }
      try {
        panner.disconnect();
      } catch {
        // ignore
      }
      if (spatial) {
        peerGain.connect(panner);
        panner.connect(bus);
        spatialConnected = true;
      } else {
        peerGain.connect(bus);
        spatialConnected = false;
      }
    };
    applyRouting(opts.spatial);

    const handle: VoicePeerAudioChain = {
      setGain(v: number): void {
        if (disposed) return;
        peerGain.gain.setTargetAtTime(clamp(v, 0, 2), ctx.currentTime, 0.02);
      },
      setRadioFilter(on: boolean): void {
        if (disposed) return;
        const now = ctx.currentTime;
        hpf.frequency.setTargetAtTime(on ? 240 : 10, now, 0.02);
        presence.gain.setTargetAtTime(on ? 3.0 : 0, now, 0.02);
        lpf.frequency.setTargetAtTime(on ? 4600 : 20000, now, 0.02);
      },
      setSpatial(on: boolean, pos?: Vec3 | null): void {
        if (disposed) return;
        if (on !== spatialConnected) {
          applyRouting(on);
        }
        if (on && pos) {
          handle.updatePosition(pos);
        }
      },
      updatePosition(pos: Vec3 | null): void {
        if (disposed || !pos || !spatialConnected) return;
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
        const now = ctx.currentTime;
        if (panner.positionX) {
          panner.positionX.setValueAtTime(pos.x, now);
          panner.positionY.setValueAtTime(pos.y, now);
          panner.positionZ.setValueAtTime(pos.z, now);
        } else {
          panner.setPosition(pos.x, pos.y, pos.z);
        }
      },
      getLevel(): number {
        if (disposed) return 0;
        try {
          analyser.getFloatTimeDomainData(timeBuf);
          let sumSq = 0;
          for (let i = 0; i < timeBuf.length; i++) {
            sumSq += timeBuf[i] * timeBuf[i];
          }
          const rms = Math.sqrt(sumSq / timeBuf.length);
          return clamp(rms * 2.8, 0, 1);
        } catch {
          return 0;
        }
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        try {
          source.disconnect();
          hpf.disconnect();
          presence.disconnect();
          lpf.disconnect();
          analyser.disconnect();
          peerGain.disconnect();
          panner.disconnect();
        } catch {
          // ignore
        }
      },
    };

    const tracked = {
      panner,
      dispose: () => {
        this.voicePeerChains.delete(tracked);
        handle.dispose();
      },
    };
    this.voicePeerChains.add(tracked);

    return {
      setGain: handle.setGain,
      setRadioFilter: handle.setRadioFilter,
      setSpatial: handle.setSpatial,
      updatePosition: handle.updatePosition,
      getLevel: handle.getLevel,
      dispose: tracked.dispose,
    };
  }

  getSettings(): AudioSettings {
    return { ...this.settings };
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.applyBusVolumes();
    if (paused) {
      this.stopActiveVoice();
      this.stopAllDeathScreams();
      this.silenceAllContinuousLoops();
    }
  }

  setDocumentHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.applyBusVolumes();
    if (hidden) {
      this.stopActiveVoice();
      this.stopAllDeathScreams();
      this.stopPreviewVoice();
      this.silenceAllContinuousLoops();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    this.applyBusVolumes();
    return this.muted;
  }

  getMusicState(): MusicState {
    return this.musicState;
  }

  private stopMusicSting(): void {
    if (this.musicStingSource) {
      try {
        this.musicStingSource.onended = null;
        this.musicStingSource.stop();
        this.musicStingSource.disconnect();
      } catch {
        // ignore
      }
      this.musicStingSource = null;
    }
    this.musicStingActive = false;
  }

  private startOrSwapMusicLoop(key: SoundKey): void {
    if (!this.ctx || !this.bank || !this.musicLoopGain) return;
    const buf = this.bank.buffers.get(key)?.[0];
    if (!buf) return;
    if (this.musicLoopSource) {
      try {
        this.musicLoopSource.stop();
        this.musicLoopSource.disconnect();
      } catch {
        // ignore
      }
      this.musicLoopSource = null;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.musicLoopGain);
    src.start(this.ctx.currentTime);
    this.musicLoopSource = src;
    this.musicLoopKey = key;
  }

  private applyMusicStateNow(): void {
    if (!this.ctx || !this.musicLoopGain) return;
    const now = this.ctx.currentTime;
    if (this.musicState === 'menu' || this.musicState === 'overtime') {
      const targetKey: SoundKey =
        this.musicState === 'menu' ? 'music_menu_loop' : 'music_overtime_loop';
      if (this.musicLoopKey !== targetKey || !this.musicLoopSource) {
        this.startOrSwapMusicLoop(targetKey);
      }
      const targetLevel =
        (this.musicState === 'menu' ? 0.42 : 0.48) * this.getSfxGainScale(targetKey);
      this.musicLoopGain.gain.cancelScheduledValues?.(now);
      this.musicLoopGain.gain.setTargetAtTime(targetLevel, now, 0.35);
    } else {
      this.musicLoopGain.gain.cancelScheduledValues?.(now);
      this.musicLoopGain.gain.setTargetAtTime(0, now, 0.28);
    }
  }

  setMusicState(state: MusicState): void {
    if (state === this.musicState && this.musicLoopSource) {
      this.applyBusVolumes();
      return;
    }
    this.musicState = state;
    if (state === 'gameplay' || state === 'overtime') {
      this.stopMusicSting();
    }
    this.applyMusicStateNow();
    this.applyBusVolumes();
  }

  playMatchSting(outcome: 'victory' | 'defeat'): void {
    this.musicState = 'none';
    this.applyMusicStateNow();
    if (!this.ctx || !this.bank || !this.musicGain || this.muted || this.hidden) {
      this.applyBusVolumes();
      return;
    }
    this.stopMusicSting();
    const key: SoundKey = outcome === 'victory' ? 'music_victory' : 'music_defeat';
    const buf = this.pickBuffer(key);
    if (!buf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(clamp(0.75 * this.getSfxGainScale(key), 0, 1.5), now);
    src.connect(g);
    g.connect(this.musicGain);
    this.musicStingSource = src;
    this.musicStingActive = true;
    this.applyBusVolumes();
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
      } catch {
        // ignore
      }
      if (this.musicStingSource === src) {
        this.musicStingSource = null;
        this.musicStingActive = false;
        this.applyBusVolumes();
      }
    };
    src.start(now);
  }

  private silenceLocalLoops(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    setAudioParamSmooth(this.skiSnowGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.skiRockGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.skiMetalGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.windGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.jetGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.spinGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.healGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.repairBeamGain?.gain, 0, now, 0.03);
    setAudioParamSmooth(this.vehicleHoverGain?.gain, 0, now, 0.04);
  }

  private silenceWorldLoops(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const silenceSlots = (slots: SpatialLoopSlot[]): void => {
      for (let i = 0; i < slots.length; i++) {
        slots[i].active = false;
        setAudioParamSmooth(slots[i].dryGain.gain, 0, now, 0.03);
        setAudioParamSmooth(slots[i].wetGain.gain, 0, now, 0.03);
      }
    };
    silenceSlots(this.projLoops);
    silenceSlots(this.botLoops);
    silenceSlots(this.beaconLoops);
  }

  private silenceAllContinuousLoops(): void {
    this.silenceLocalLoops();
    this.silenceWorldLoops();
  }

  /**
   * Syncs Web Audio 3D AudioListener pose & velocity every frame from the render camera.
   */
  updateListener(pos: Vec3, forward: Vec3, up: Vec3, vel: Vec3): void {
    if (!isFiniteVec3(pos) || !isFiniteVec3(forward) || !isFiniteVec3(up) || !isFiniteVec3(vel)) {
      return;
    }
    this.listenerPos.x = pos.x;
    this.listenerPos.y = pos.y;
    this.listenerPos.z = pos.z;
    this.listenerVel.x = vel.x;
    this.listenerVel.y = vel.y;
    this.listenerVel.z = vel.z;

    if (!this.ctx) return;
    const listener = this.ctx.listener;
    const now = this.ctx.currentTime;

    if (listener.positionX && listener.forwardX && listener.upX) {
      setAudioParamSmooth(listener.positionX, pos.x, now, 0.015);
      setAudioParamSmooth(listener.positionY, pos.y, now, 0.015);
      setAudioParamSmooth(listener.positionZ, pos.z, now, 0.015);
      setAudioParamSmooth(listener.forwardX, forward.x, now, 0.015);
      setAudioParamSmooth(listener.forwardY, forward.y, now, 0.015);
      setAudioParamSmooth(listener.forwardZ, forward.z, now, 0.015);
      setAudioParamSmooth(listener.upX, up.x, now, 0.015);
      setAudioParamSmooth(listener.upY, up.y, now, 0.015);
      setAudioParamSmooth(listener.upZ, up.z, now, 0.015);
    } else if (typeof listener.setPosition === 'function' && typeof listener.setOrientation === 'function') {
      listener.setPosition(pos.x, pos.y, pos.z);
      listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  }

  private pickBuffer(key: SoundKey): AudioBuffer | null {
    const list = this.bank?.buffers.get(key);
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];
    const idx = this.rrCounters.get(key) ?? 0;
    this.rrCounters.set(key, (idx + 1) % list.length);
    return list[idx];
  }

  private setPannerPosition(panner: PannerNode, pos: Vec3, now: number, instant = false): void {
    if (!isFiniteVec3(pos)) return;
    if (panner.positionX) {
      if (instant) {
        panner.positionX.setValueAtTime(pos.x, now);
        panner.positionY.setValueAtTime(pos.y, now);
        panner.positionZ.setValueAtTime(pos.z, now);
      } else {
        setAudioParamSmooth(panner.positionX, pos.x, now, 0.015);
        setAudioParamSmooth(panner.positionY, pos.y, now, 0.015);
        setAudioParamSmooth(panner.positionZ, pos.z, now, 0.015);
      }
    } else if (typeof panner.setPosition === 'function') {
      panner.setPosition(pos.x, pos.y, pos.z);
    }
  }

  /** Plays a non-spatial local / UI buffer directly on uiBus or sfxBus (zero delay). */
  private playLocalBuffer(
    key: SoundKey,
    gainLevel: number,
    playbackRate = 1.0,
    bus: 'ui' | 'sfx' = 'ui',
    jitter = 0.03,
    reverbSendGain = 0,
    delaySec = 0
  ): void {
    if (!this.ctx || !this.bank || this.muted || this.paused || this.hidden) return;
    const buf = this.pickBuffer(key);
    if (!buf) return;
    const targetBus = bus === 'ui' ? this.uiBus : this.sfxBus;
    if (!targetBus) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const rate = playbackRate * (1 + (Math.random() * 2 - 1) * jitter);
    src.playbackRate.setValueAtTime(clamp(rate, 0.5, 2.0), now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(clamp(gainLevel * this.getSfxGainScale(key), 0, 1.6), now);
    src.connect(g);
    g.connect(targetBus);

    let gWet: GainNode | null = null;
    if (reverbSendGain > 0 && this.reverbSend) {
      gWet = this.ctx.createGain();
      gWet.gain.setValueAtTime(clamp(reverbSendGain, 0, 1.0), now);
      src.connect(gWet);
      gWet.connect(this.reverbSend);
    }

    const startAt = now + Math.max(0, delaySec);
    src.onended = () => {
      src.disconnect();
      g.disconnect();
      if (gWet) gWet.disconnect();
    };
    src.start(startAt);
  }

  /** Plays a pooled 3D HRTF spatial one-shot with air absorption, reverb send, and optional speed-of-sound delay. */
  private playSpatialOneShot(opts: {
    key: SoundKey;
    pos: Vec3;
    gain: number;
    maxDist: number;
    priority: number;
    isExplosion?: boolean;
    applyDelay?: boolean;
    playbackRate?: number;
    jitter?: number;
    refDistance?: number;
  }): void {
    if (!this.ctx || !this.bank || this.muted || this.paused || this.hidden) return;
    if (!isFiniteVec3(opts.pos)) return;

    const dist = Math.hypot(
      opts.pos.x - this.listenerPos.x,
      opts.pos.y - this.listenerPos.y,
      opts.pos.z - this.listenerPos.z
    );
    if (!Number.isFinite(dist) || dist > opts.maxDist) return;

    const buf = this.pickBuffer(opts.key);
    if (!buf) return;

    const now = this.ctx.currentTime;
    const slotIdx = selectVoiceSlot(this.oneShotPool, opts.priority, now);
    if (slotIdx < 0) return;

    const voice = this.oneShotPool[slotIdx];
    if (voice.source) {
      try {
        voice.source.onended = null;
        voice.source.stop();
        voice.source.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      voice.source = null;
    }

    const delay = computeSpeedOfSoundDelay(dist, Boolean(opts.applyDelay));
    const startAt = now + delay;
    const rate = clamp(
      (opts.playbackRate ?? 1.0) * (1 + (Math.random() * 2 - 1) * (opts.jitter ?? 0.04)),
      0.65,
      1.6
    );

    // Distance-tiered panning: HRTF < 110m (in hrtf mode), equalpower past 110m
    voice.panner.panningModel =
      this.settings.spatialMode === 'hrtf' && dist < HRTF_DISTANCE_THRESHOLD
        ? 'HRTF'
        : 'equalpower';
    voice.panner.refDistance = opts.refDistance ?? 9;
    voice.panner.maxDistance = opts.maxDist;
    this.setPannerPosition(voice.panner, opts.pos, now, true);

    const cutoff = computeAirAbsorptionHz(dist);
    voice.lpf.frequency.setValueAtTime(cutoff, now);

    const distGain =
      clamp(1 - (dist / opts.maxDist) * 0.72, 0.12, 1.0) * opts.gain * this.getSfxGainScale(opts.key);
    const wet = computeReverbSend(dist, Boolean(opts.isExplosion));
    voice.dryGain.gain.setValueAtTime(distGain, now);
    voice.wetGain.gain.setValueAtTime(distGain * wet, now);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(rate, now);
    src.connect(voice.lpf);

    voice.source = src;
    voice.active = true;
    voice.priority = opts.priority;
    voice.startedAt = startAt;
    voice.endAt = startAt + buf.duration / rate + 0.04;

    src.onended = () => {
      if (voice.source === src) {
        voice.active = false;
        voice.source = null;
      }
      src.disconnect();
    };
    src.start(startAt);
  }

  /**
   * Updates local player continuous loops: surface-crossfaded ski carve, alpine wind bed,
   * jetpack turbine + low-energy beep, chaingun rotary spin-up, and repair-pad healing shimmer.
   */
  updateLocalLoops(params: {
    skiing: boolean;
    grounded: boolean;
    jetting: boolean;
    energy: number;
    maxEnergy: number;
    speedMs: number;
    altitudeY: number;
    carveRate: number;
    dragIntensity?: number;
    surface: SurfaceType;
    chaingunSpinNorm: number;
    healing: boolean;
    alive?: boolean;
    paused: boolean;
    dt: number;
    vehicleKind?: VehicleKind | null;
    vehicleSpeedMs?: number;
    vehicleBoosting?: boolean;
    mapId?: MapId;
  }): void {
    if (!this.ctx || !this.skiFilter) return;
    if (params.paused || this.paused || this.hidden) {
      this.stopActiveVoice();
    this.silenceAllContinuousLoops();
      return;
    }
    if (params.alive === false) {
      this.silenceLocalLoops();
      return;
    }
    const now = this.ctx.currentTime;
    const speedNorm = clamp(params.speedMs / 65, 0, 1);
    const carveBoost = clamp(Math.abs(params.carveRate) * 0.35, 0, 0.35);

    // 1. Surface-crossfaded ski carve loops (STARCREST-148: rebalanced ~-11.5 dB under weapons/comms)
    const skiBase =
      params.skiing && params.grounded ? (0.02 + speedNorm * 0.1) * (1 + carveBoost * 0.45) : 0;
    const isMetal = params.surface === 'metal';
    const isRock = params.surface === 'rock';
    const isSnowOrGrass = !isMetal && !isRock;

    setAudioParamSmooth(
      this.skiSnowGain?.gain,
      isSnowOrGrass ? skiBase * this.getSfxGainScale('ski_snow_loop') : 0,
      now,
      0.05
    );
    setAudioParamSmooth(
      this.skiRockGain?.gain,
      isRock ? skiBase * 0.92 * this.getSfxGainScale('ski_rock_loop') : 0,
      now,
      0.05
    );
    setAudioParamSmooth(
      this.skiMetalGain?.gain,
      isMetal ? skiBase * 0.85 * this.getSfxGainScale('ski_metal_loop') : 0,
      now,
      0.05
    );
    setAudioParamSmooth(
      this.skiFilter.frequency,
      650 + speedNorm * 1900 + carveBoost * 600,
      now,
      0.05
    );

    // 2. Stereo biome-tuned altitude, airspeed & aerodynamic drag wind bed
    const altNorm = clamp((params.altitudeY - 6) / 55, 0, 1);
    const airSpeedBoost = clamp((params.speedMs - 16) / 48, 0, 1);
    const dragNorm = clamp(params.dragIntensity ?? 0, 0, 1);
    const mapId = params.mapId ?? 'mistfall_valley';
    const windRate =
      mapId === 'skybridge_canyon'
        ? 0.84
        : mapId === 'sunscorch_basin'
          ? 0.93
          : mapId === 'starfall_caldera'
            ? 0.88
            : 1.0;
    const windFreqScale =
      mapId === 'skybridge_canyon'
        ? 0.78
        : mapId === 'sunscorch_basin'
          ? 1.08
          : mapId === 'starfall_caldera'
            ? 0.86
            : 1.0;
    const windQ =
      mapId === 'skybridge_canyon'
        ? 2.4
        : mapId === 'sunscorch_basin'
          ? 1.5
          : mapId === 'starfall_caldera'
            ? 2.0
            : 0.85;
    const windLevel =
      (0.055 + altNorm * 0.09 + airSpeedBoost * 0.21 + dragNorm * 0.08) *
      this.getSfxGainScale('wind_alpine_loop');
    setAudioParamSmooth(this.windGain?.gain, windLevel, now, 0.08);
    setAudioParamSmooth(
      this.windFilter?.frequency,
      (460 + altNorm * 580 + airSpeedBoost * 1700 + dragNorm * 650) * windFreqScale,
      now,
      0.08
    );
    setAudioParamSmooth(this.windFilter?.Q, windQ, now, 0.12);
    if (this.windSource) {
      setAudioParamSmooth(this.windSource.playbackRate, windRate, now, 0.15);
    }

    // 3. Jetpack turbine roar + low-energy cockpit warning pulse (< 18%)
    const jetLevel = params.jetting ? 0.18 * this.getSfxGainScale('jet_loop') : 0;
    setAudioParamSmooth(this.jetGain?.gain, jetLevel, now, 0.04);
    setAudioParamSmooth(this.jetFilter?.frequency, params.jetting ? 1350 + speedNorm * 750 : 600, now, 0.05);

    if (params.jetting && params.energy / Math.max(1, params.maxEnergy) < 0.18) {
      this.lowEnergyTimer -= params.dt;
      if (this.lowEnergyTimer <= 0) {
        this.lowEnergyTimer = 0.32;
        this.playLocalBuffer('low_energy_pulse', 0.22, 1.0, 'ui', 0.01);
      }
    } else {
      this.lowEnergyTimer = 0;
    }

    // 4. Chaingun rotary barrel spin-up whine
    const spinNorm = clamp(params.chaingunSpinNorm, 0, 1);
    setAudioParamSmooth(
      this.spinGain?.gain,
      spinNorm > 0.04 ? spinNorm * 0.16 * this.getSfxGainScale('chaingun_spin_loop') : 0,
      now,
      0.03
    );
    if (this.spinSource) {
      setAudioParamSmooth(this.spinSource.playbackRate, 0.55 + spinNorm * 1.15, now, 0.03);
    }

    // 5. Repair pad healing shimmer
    setAudioParamSmooth(
      this.healGain?.gain,
      params.healing ? 0.18 * this.getSfxGainScale('repair_heal_loop') : 0,
      now,
      0.06
    );

    // 6. Continuous VTOL dropship hover turbine loop modulated by hull, speed & boost (STARCREST-096)
    const vKind = params.vehicleKind ?? null;
    if (vKind) {
      const vSpeedNorm = clamp((params.vehicleSpeedMs ?? params.speedMs) / 70, 0, 1);
      const boostBonus = params.vehicleBoosting ? 1 : 0;
      const basePitch = vKind === 'scout' ? 1.18 : vKind === 'lpc' ? 0.94 : 0.76;
      const hoverGain =
        (0.16 + vSpeedNorm * 0.14 + boostBonus * 0.10) *
        this.getSfxGainScale('vehicle_hover_loop');
      setAudioParamSmooth(this.vehicleHoverGain?.gain, hoverGain, now, 0.05);
      setAudioParamSmooth(
        this.vehicleHoverFilter?.frequency,
        650 + vSpeedNorm * 1650 + boostBonus * 950,
        now,
        0.05
      );
      if (this.vehicleHoverSource) {
        setAudioParamSmooth(
          this.vehicleHoverSource.playbackRate,
          clamp(basePitch + vSpeedNorm * 0.32 + boostBonus * 0.10, 0.55, 1.8),
          now,
          0.05
        );
      }
    } else {
      setAudioParamSmooth(this.vehicleHoverGain?.gain, 0, now, 0.06);
    }
  }

  /** Backward-compatible helper retained for any callers not yet passing full surface params. */
  updateMovementLoops(skiing: boolean, jetting: boolean, speedMs: number, paused: boolean): void {
    this.updateLocalLoops({
      skiing,
      grounded: true,
      jetting,
      energy: 100,
      maxEnergy: 100,
      speedMs,
      altitudeY: 16,
      carveRate: 0,
      surface: 'snow',
      chaingunSpinNorm: 0,
      healing: false,
      paused,
      dt: 1 / 60,
    });
  }

  private bindLoopSlot(
    slot: SpatialLoopSlot,
    key: SoundKey,
    pos: Vec3,
    vel: Vec3,
    gain: number,
    maxDist: number
  ): void {
    if (!this.ctx || !this.bank) return;
    const now = this.ctx.currentTime;

    if (slot.currentKey !== key || !slot.source) {
      if (slot.source) {
        try {
          slot.source.stop();
          slot.source.disconnect();
        } catch {
          // ignore
        }
        slot.source = null;
      }
      const buf = this.bank.buffers.get(key)?.[0];
      if (!buf) return;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(slot.lpf);
      src.start(now);
      slot.source = src;
      slot.currentKey = key;
    }

    const dist = Math.hypot(
      pos.x - this.listenerPos.x,
      pos.y - this.listenerPos.y,
      pos.z - this.listenerPos.z
    );
    slot.panner.panningModel =
      this.settings.spatialMode === 'hrtf' && dist < HRTF_DISTANCE_THRESHOLD
        ? 'HRTF'
        : 'equalpower';
    this.setPannerPosition(slot.panner, pos, now, !slot.active);
    setAudioParamSmooth(slot.lpf.frequency, computeAirAbsorptionHz(dist), now, 0.04);

    const doppler = computeDopplerRate(pos, vel, this.listenerPos, this.listenerVel, 0.85);
    setAudioParamSmooth(slot.source.playbackRate, doppler, now, 0.025);

    const atten = clamp(1 - dist / maxDist, 0, 1);
    const level = gain * atten * this.getSfxGainScale(key);
    const wet = computeReverbSend(dist, false);
    setAudioParamSmooth(slot.dryGain.gain, level, now, 0.03);
    setAudioParamSmooth(slot.wetGain.gain, level * wet, now, 0.03);
    slot.active = level > 0.004;
  }

  private muteLoopSlot(slot: SpatialLoopSlot): void {
    if (!this.ctx) return;
    slot.active = false;
    const now = this.ctx.currentTime;
    setAudioParamSmooth(slot.dryGain.gain, 0, now, 0.04);
    setAudioParamSmooth(slot.wetGain.gain, 0, now, 0.04);
  }

  /**
   * Updates up to 12 continuous 3D Doppler emitters every frame:
   *  - 6 closest airborne projectiles (+ close-pass < 8m whiz-by trigger!)
   *  - 4 closest nearby bots (< 75m jetpack roar & ski carve)
   *  - 2 nearest world beacons (Repair Pads & Flags)
   */
  updateWorldEmitters(
    projectiles: readonly ProjectileState[],
    actors: readonly ActorState[],
    flags: Record<Team, FlagState>,
    repairPads: readonly Vec3[],
    playerId: string,
    playerTeam: Team,
    resolveSurface?: (pos: Vec3) => SurfaceType
  ): void {
    if (!this.ctx || !this.bank || this.paused || this.hidden || this.muted) {
      return;
    }

    // 1. Projectiles (6 closest discus/grenade + whiz-by for hostile fast projectiles)
    this.projCandidates.length = 0;
    const activeIds = this.activeProjIds;
    activeIds.clear();
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;
      activeIds.add(p.id);
      const dx = p.pos.x - this.listenerPos.x;
      const dy = p.pos.y - this.listenerPos.y;
      const dz = p.pos.z - this.listenerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      // Close-pass whiz-by trigger (< 8.0m, > 25 m/s, hostile/non-self, once per projectile ID)
      if (
        distSq < 64 &&
        p.ownerId !== playerId &&
        p.team !== playerTeam &&
        !this.whizzedProjIds.has(p.id)
      ) {
        const spd = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        if (spd > 25) {
          this.whizzedProjIds.add(p.id);
          this.playSpatialOneShot({
            key: 'whiz_by',
            pos: p.pos,
            gain: 0.62,
            maxDist: 36,
            priority: 2,
            refDistance: 4,
            playbackRate: computeDopplerRate(p.pos, p.vel, this.listenerPos, this.listenerVel, 0.7),
          });
        }
      }

      if ((p.weapon === 'discus' || p.weapon === 'grenade' || p.weapon === 'mortar' || p.weapon === 'plasma') && distSq < 95 * 95) {
        this.projCandidates.push({ proj: p, distSq });
      }
    }
    // Prune expired whiz-by IDs
    for (const id of this.whizzedProjIds) {
      if (!activeIds.has(id)) this.whizzedProjIds.delete(id);
    }

    this.projCandidates.sort((a, b) => a.distSq - b.distSq);
    for (let i = 0; i < this.projLoops.length; i++) {
      const cand = this.projCandidates[i];
      if (cand) {
        const key: SoundKey = cand.proj.weapon === 'discus' ? 'proj_discus_loop' : 'proj_grenade_loop';
        this.bindLoopSlot(this.projLoops[i], key, cand.proj.pos, cand.proj.vel, 0.24, 95);
      } else {
        this.muteLoopSlot(this.projLoops[i]);
      }
    }

    // 2. Nearby Bots (< 75m jetpack roar or ski carve)
    this.botCandidates.length = 0;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (a.id === playerId || !a.alive) continue;
      if (!a.jetting && !a.skiing) continue;
      const dx = a.pos.x - this.listenerPos.x;
      const dy = a.pos.y - this.listenerPos.y;
      const dz = a.pos.z - this.listenerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 75 * 75) {
        this.botCandidates.push({ actor: a, distSq });
      }
    }
    this.botCandidates.sort((a, b) => a.distSq - b.distSq);
    for (let i = 0; i < this.botLoops.length; i++) {
      const cand = this.botCandidates[i];
      if (cand) {
        const a = cand.actor;
        const surface: SurfaceType = !a.jetting && resolveSurface ? resolveSurface(a.pos) : 'snow';
        const key: SoundKey = selectRemoteMovementSoundKey(a.jetting, surface);
        const spd = Math.hypot(a.vel.x, a.vel.y, a.vel.z);
        const gain = a.jetting ? 0.34 : clamp(spd / 55, 0.08, 0.28);
        this.bindLoopSlot(this.botLoops[i], key, a.pos, a.vel, gain, 75);
      } else {
        this.muteLoopSlot(this.botLoops[i]);
      }
    }

    // 3. Nearest Repair Pad & Flag Beacon (so dropped flags & repair pads are locatable by ear)
    const zeroVel: Vec3 = { x: 0, y: 0, z: 0 };
    let bestPad: Vec3 | null = null;
    let bestPadDistSq = 48 * 48;
    for (let i = 0; i < repairPads.length; i++) {
      const p = repairPads[i];
      const dSq =
        (p.x - this.listenerPos.x) ** 2 +
        (p.y - this.listenerPos.y) ** 2 +
        (p.z - this.listenerPos.z) ** 2;
      if (dSq < bestPadDistSq) {
        bestPadDistSq = dSq;
        bestPad = p;
      }
    }
    if (bestPad) {
      this.bindLoopSlot(this.beaconLoops[0], 'beacon_repair_loop', bestPad, zeroVel, 0.14, 48);
    } else {
      this.muteLoopSlot(this.beaconLoops[0]);
    }

    let bestFlagPos: Vec3 | null = null;
    let bestFlagDistSq = 60 * 60;
    const teamList: Team[] = ['crimson_talon', 'azure_spire'];
    for (let i = 0; i < teamList.length; i++) {
      const f = flags[teamList[i]];
      if (f.status === 'CARRIED' && f.carrierId === playerId) continue;
      const dSq =
        (f.pos.x - this.listenerPos.x) ** 2 +
        (f.pos.y - this.listenerPos.y) ** 2 +
        (f.pos.z - this.listenerPos.z) ** 2;
      // Dropped flags get a slight priority boost so players can hunt them by ear
      const effDistSq = f.status === 'DROPPED' ? dSq * 0.5 : dSq;
      if (effDistSq < bestFlagDistSq) {
        bestFlagDistSq = effDistSq;
        bestFlagPos = f.pos;
      }
    }
    if (bestFlagPos) {
      this.bindLoopSlot(this.beaconLoops[1], 'beacon_flag_loop', bestFlagPos, zeroVel, 0.16, 60);
    } else {
      this.muteLoopSlot(this.beaconLoops[1]);
    }
  }

  // --- Gameplay One-Shot Triggers ---

  playWeaponFire(weapon: WeaponId, pos: Vec3, _listenerPos: Vec3, isLocal: boolean): void {
    const key: SoundKey =
      weapon === 'discus'
        ? 'fire_discus'
        : weapon === 'chaingun'
          ? 'fire_chaingun'
          : weapon === 'grenade'
            ? 'fire_grenade'
            : weapon === 'laser'
              ? 'fire_laser'
              : weapon === 'plasma'
                ? 'fire_plasma'
                : weapon === 'blaster'
                  ? 'blaster_fire'
                  : 'fire_mortar';
    if (isLocal) {
      const gain =
        weapon === 'chaingun'
          ? 0.44
          : weapon === 'blaster'
            ? 0.42
            : weapon === 'mortar'
              ? 0.86
              : weapon === 'laser'
                ? 0.74
                : weapon === 'plasma'
                  ? 0.70
                  : 0.72;
      const wetSend =
        weapon === 'chaingun'
          ? 0.07
          : weapon === 'blaster'
            ? 0.09
            : weapon === 'mortar'
              ? 0.18
              : weapon === 'laser'
                ? 0.15
                : 0.14;
      this.playLocalBuffer(key, gain, 1.0, 'sfx', 0.03, wetSend);
      return;
    }
    this.playSpatialOneShot({
      key,
      pos,
      gain:
        weapon === 'chaingun'
          ? 0.48
          : weapon === 'blaster'
            ? 0.46
            : weapon === 'mortar'
              ? 0.90
              : weapon === 'laser'
                ? 0.78
                : 0.74,
      playbackRate: 1.0,
      jitter: 0.03,
      maxDist:
        weapon === 'chaingun'
          ? 145
          : weapon === 'blaster'
            ? 155
            : weapon === 'mortar'
              ? 260
              : weapon === 'laser'
                ? 230
                : 195,
      priority: 1,
      applyDelay: weapon !== 'chaingun' && weapon !== 'blaster',
      refDistance: 10,
    });
  }

  playPackCue(kind: 'energy' | 'shield' | 'shield_hit' | 'repair' | 'terminal' | 'sensor_jammer', pos?: Vec3): void {
    if (kind === 'shield_hit') {
      if (pos) {
        const d = Math.hypot(
          pos.x - this.listenerPos.x,
          pos.y - this.listenerPos.y,
          pos.z - this.listenerPos.z
        );
        if (d > 3.5) {
          this.playSpatialOneShot({
            key: 'pack_shield_hit',
            pos,
            gain: 0.54,
            maxDist: 90,
            priority: 2,
            refDistance: 8,
          });
          return;
        }
      }
      this.playLocalBuffer('pack_shield_hit', 0.44, 1.0, 'sfx', 0.03);
      return;
    }
    if (kind === 'energy') {
      this.playLocalBuffer('pack_energy_surge', 0.44, 1.0, 'ui', 0.02);
      return;
    }
    if (kind === 'shield') {
      this.playLocalBuffer('pack_shield_activate', 0.42, 1.0, 'ui', 0.02);
      return;
    }
    if (kind === 'terminal') {
      this.playLocalBuffer('discus_ready', 0.36, 1.25, 'ui', 0.015);
      return;
    }
    if (kind === 'sensor_jammer') {
      this.playLocalBuffer('sensor_jammer_on', 0.44, 1.0, 'ui', 0.02);
      return;
    }
    this.playLocalBuffer('weapon_switch_discus', 0.30, 1.15, 'ui', 0.02);
  }

  updateRepairBeamAudio(active: boolean, pos?: Vec3): void {
    if (!this.ctx || !this.repairBeamGain) return;
    const now = this.ctx.currentTime;
    if (!active || this.paused || this.hidden) {
      setAudioParamSmooth(this.repairBeamGain.gain, 0, now, 0.03);
      return;
    }
    let atten = 1.0;
    if (pos && isFiniteVec3(pos)) {
      const dist = Math.hypot(
        pos.x - this.listenerPos.x,
        pos.y - this.listenerPos.y,
        pos.z - this.listenerPos.z
      );
      atten = clamp(1 - dist / 45, 0, 1);
    }
    const targetGain = 0.28 * atten * this.getSfxGainScale('pack_repair_loop');
    setAudioParamSmooth(this.repairBeamGain.gain, targetGain, now, 0.04);
  }

  playTacticalCue(
    key:
      | 'elf_zap'
      | 'blaster_ricochet'
      | 'targeter_paint'
      | 'mine_throw'
      | 'mine_arm'
      | 'mine_disc_boom'
      | 'beacon_place'
      | 'deploy_place'
      | 'repair_kit'
      | 'drop_pickup'
      | 'crater_thud'
      | 'turret_link',
    pos?: Vec3,
    isLocal = false
  ): void {
    if (isLocal || !pos) {
      this.playLocalBuffer(key, key === 'mine_disc_boom' || key === 'crater_thud' ? 0.62 : 0.42, 1.0, 'sfx', 0.02);
      return;
    }
    this.playSpatialOneShot({
      key,
      pos,
      gain: key === 'mine_disc_boom' ? 0.82 : 0.48,
      maxDist: key === 'mine_disc_boom' ? 180 : 85,
      priority: key === 'mine_disc_boom' ? 1 : 3,
      refDistance: 10,
    });
  }

    playDiscusReady(): void {
    this.playLocalBuffer('discus_ready', 0.16, 1.0, 'ui', 0.01);
  }

  playWeaponSwitch(weapon: WeaponId): void {
    const key: SoundKey =
      weapon === 'mortar' || weapon === 'laser' || weapon === 'plasma'
        ? 'weapon_switch_heavy'
        : weapon === 'discus'
          ? 'weapon_switch_discus'
          : weapon === 'chaingun'
            ? 'weapon_switch_chaingun'
            : 'weapon_switch_grenade';
    this.playLocalBuffer(key, 0.34, 1.0, 'ui', 0.02);
  }

  playVehicleCue(
    kind: 'spawn' | 'board' | 'eject' | 'impact' | 'destroyed' | 'outpost_flip',
    pos?: Vec3
  ): void {
    if (kind === 'destroyed') {
      if (pos) {
        this.playExplosion(pos, this.listenerPos, 'mortar');
      } else {
        this.playLocalBuffer('explode_mortar', 0.72, 0.92, 'sfx', 0.03);
      }
      return;
    }
    if (kind === 'impact') {
      this.playLocalBuffer('land_metal', 0.55, 0.78, 'sfx', 0.04);
      return;
    }
    if (kind === 'outpost_flip') {
      this.playLocalBuffer('outpost_capture', 0.56, 1.0, 'ui', 0.01);
      return;
    }
    if (kind === 'spawn') {
      this.playLocalBuffer('vehicle_spawn', 0.50, 1.0, 'ui', 0.02);
      return;
    }
    if (kind === 'board') {
      this.playLocalBuffer('vehicle_board', 0.46, 1.0, 'ui', 0.02);
      return;
    }
    this.playLocalBuffer('vehicle_eject', 0.50, 1.0, 'sfx', 0.03);
  }

  playForceFieldPass(): void {
    this.playLocalBuffer('forcefield_pass', 0.36, 1.0, 'sfx', 0.025);
  }

  playMissileLockWarn(): void {
    this.playLocalBuffer('missile_lock_warn', 0.44, 1.0, 'ui', 0.01);
  }

  playDryFire(): void {
    this.playLocalBuffer('dry_fire', 0.32, 1.0, 'ui', 0.02);
  }

  playExplosion(
    pos: Vec3,
    _listenerPos: Vec3,
    kind: 'discus' | 'grenade' | 'mortar' | 'plasma' | boolean = false
  ): void {
    if (kind === 'mortar') {
      this.playSpatialOneShot({
        key: 'explode_mortar',
        pos,
        gain: 1.22,
        maxDist: 310,
        priority: 0,
        isExplosion: true,
        applyDelay: true,
        refDistance: 18,
      });
      return;
    }
    if (kind === 'plasma') {
      this.playSpatialOneShot({
        key: 'explode_plasma',
        pos,
        gain: 0.85,
        maxDist: 175,
        priority: 1,
        isExplosion: true,
        applyDelay: true,
        refDistance: 11,
      });
      return;
    }
    const heavy = kind === true || kind === 'grenade';
    this.playSpatialOneShot({
      key: heavy ? 'explode_grenade' : 'explode_discus',
      pos,
      gain: heavy ? 1.08 : 0.92,
      maxDist: heavy ? 260 : 230,
      priority: 1,
      isExplosion: true,
      applyDelay: true,
      refDistance: 14,
    });
  }

  playBulletImpact(pos: Vec3, surface: SurfaceType): void {
    const key: SoundKey =
      surface === 'metal'
        ? 'impact_bullet_metal'
        : surface === 'rock'
          ? 'impact_bullet_rock'
          : 'impact_bullet_snow';
    this.playSpatialOneShot({
      key,
      pos,
      gain: 0.48,
      maxDist: 75,
      priority: 2,
      refDistance: 5,
    });
  }

  playBounce(pos: Vec3, _listenerPos: Vec3, surface: SurfaceType = 'rock'): void {
    const key: SoundKey =
      surface === 'metal' ? 'bounce_metal' : surface === 'snow' || surface === 'grass' ? 'bounce_snow' : 'bounce_rock';
    this.playSpatialOneShot({
      key,
      pos,
      gain: 0.56,
      maxDist: 100,
      priority: 2,
      refDistance: 6,
    });
  }

  playJump(): void {
    if (!this.ctx || !this.bank || this.muted || this.paused || this.hidden) return;
    const now = this.ctx.currentTime;
    if (now - this.lastJumpAt < 0.14) return;
    this.lastJumpAt = now;
    this.playLocalBuffer('jump_push', 0.12, 1.0, 'sfx', 0.05);
  }

  playSkiCatch(speedMs: number): void {
    if (!this.ctx || !this.bank || this.muted || this.paused || this.hidden) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSkiCatchAt < 0.26) return;
    this.lastSkiCatchAt = now;
    const pitch = clamp(0.92 + (speedMs / 65) * 0.28, 0.9, 1.25);
    this.playLocalBuffer('ski_catch_bite', 0.13, pitch, 'sfx', 0.04);
  }

  playLanding(impactSpeed: number, surface: SurfaceType, skiing = false): void {
    const norm = clamp((impactSpeed - 3) / 22, 0.15, 1.0);
    const key: SoundKey =
      surface === 'metal' ? 'land_metal' : surface === 'rock' ? 'land_rock' : 'land_snow';
    const baseGain = 0.14 + norm * 0.26;
    const gain = skiing ? baseGain * 0.4 : baseGain;
    this.playLocalBuffer(key, gain, 1.05 - norm * 0.16, 'sfx', 0.04);
  }

  playFootstep(surface: SurfaceType): void {
    const key: SoundKey =
      surface === 'metal' ? 'footstep_metal' : surface === 'rock' ? 'footstep_rock' : 'footstep_snow';
    this.playLocalBuffer(key, 0.20, 1.0, 'sfx', 0.06);
  }

  playJetIgnite(): void {
    this.playLocalBuffer('jet_ignite', 0.18, 1.0, 'sfx', 0.04);
  }

  playJetStop(): void {
    this.playLocalBuffer('jet_stop', 0.13, 1.0, 'sfx', 0.04);
  }

  playDamageTaken(damage: number): void {
    const gain = clamp(0.32 + (damage / 80) * 0.48, 0.32, 0.85);
    this.playLocalBuffer('damage_hit', gain, 1.0, 'sfx', 0.05);
  }

  playDeath(delaySec = 0): void {
    const safeDelay = Number.isFinite(delaySec) && delaySec > 0 ? delaySec : 0;
    const gain = safeDelay > 0 ? 0.44 : 0.55;
    this.playLocalBuffer('death_flatline', gain, 1.0, 'ui', 0.01, 0, safeDelay);
  }

  playRespawn(): void {
    this.playLocalBuffer('respawn_whoosh', 0.42, 1.0, 'ui', 0.02);
  }

  playHitmarker(direct = false): void {
    this.playLocalBuffer('hitmarker', direct ? 0.44 : 0.32, direct ? 1.16 : 0.96, 'ui', 0.02);
  }

  playKillConfirm(): void {
    this.playLocalBuffer('kill_confirm', 0.52, 1.0, 'ui', 0.01);
  }

  playAirshotChime(isBluePlate = false): void {
    this.playLocalBuffer(
      isBluePlate ? 'blue_plate_chime' : 'skyshot_chime',
      isBluePlate ? 0.70 : 0.62,
      1.0,
      'ui',
      0.0
    );
  }

  playFlagCue(
    kind: 'grab' | 'grab_ally' | 'grab_enemy' | 'capture' | 'return' | 'drop' | 'comms' | 'countdown'
  ): void {
    const map: Record<typeof kind, SoundKey> = {
      grab: 'flag_grab_ally',
      grab_ally: 'flag_grab_ally',
      grab_enemy: 'flag_grab_enemy',
      capture: 'flag_capture',
      return: 'flag_return',
      drop: 'flag_drop',
      comms: 'comms_squelch',
      countdown: 'countdown_tick',
    };
    this.playLocalBuffer(map[kind], kind === 'comms' ? 0.34 : 0.48, 1.0, 'ui', 0.0);
  }

  getTelemetry(): AudioTelemetry {
    const now = this.ctx?.currentTime ?? 0;
    let activeOneShots = 0;
    for (let i = 0; i < this.oneShotPool.length; i++) {
      if (this.oneShotPool[i].active && now < this.oneShotPool[i].endAt) {
        activeOneShots++;
      }
    }
    let activeLoops = 0;
    for (let i = 0; i < this.projLoops.length; i++) if (this.projLoops[i].active) activeLoops++;
    for (let i = 0; i < this.botLoops.length; i++) if (this.botLoops[i].active) activeLoops++;
    for (let i = 0; i < this.beaconLoops.length; i++) if (this.beaconLoops[i].active) activeLoops++;

    return {
      unlocked: Boolean(this.ctx && this.ctx.state === 'running'),
      muted: this.muted,
      spatialMode: this.settings.spatialMode,
      masterVolume: this.settings.masterVolume,
      sfxVolume: this.settings.sfxVolume,
      ambientVolume: this.settings.ambientVolume,
      musicVolume: this.settings.musicVolume,
      musicState: this.musicState,
      activeOneShotVoices: activeOneShots,
      active3DLoops: activeLoops,
      reverbReady: Boolean(this.reverbNode?.buffer),
      bankCount: this.bank?.buffers.size ?? 0,
      buildTimeMs: this.bank ? Math.round(this.bank.buildTimeMs * 10) / 10 : 0,
      listenerPos: [
        Math.round(this.listenerPos.x * 10) / 10,
        Math.round(this.listenerPos.y * 10) / 10,
        Math.round(this.listenerPos.z * 10) / 10,
      ],
      sfxSamplesLoaded: this.loadedSfxKeys.size,
      sfxSamplesTotal: this.sfxSamplesTotal,
      sfxPackReady: this.sfxSamplesTotal > 0 && this.loadedSfxKeys.size === this.sfxSamplesTotal,
    };
  }


  async decodeVoiceArrayBuffer(data: ArrayBuffer): Promise<AudioBuffer | null> {
    if (!this.ctx) return null;
    try {
      return await this.ctx.decodeAudioData(data.slice(0));
    } catch {
      return null;
    }
  }

  private disconnectVoiceNodes(nodes: AudioNode[]): void {
    for (let i = 0; i < nodes.length; i++) {
      try {
        nodes[i].disconnect();
      } catch {
        // ignore
      }
    }
  }

  stopActiveVoice(): void {
    if (this.activeVoiceSource) {
      try {
        this.activeVoiceSource.onended = null;
        this.activeVoiceSource.stop();
        this.activeVoiceSource.disconnect();
      } catch {
        // already stopped
      }
      this.activeVoiceSource = null;
    }
    if (this.activeVoiceNodes.length > 0) {
      this.disconnectVoiceNodes(this.activeVoiceNodes);
      this.activeVoiceNodes = [];
    }
    if (this.ctx && this.ambientBus) {
      const now = this.ctx.currentTime;
      this.ambientBus.gain.cancelScheduledValues?.(now);
      setAudioParamSmooth(this.ambientBus.gain, clamp(this.settings.ambientVolume, 0, 1), now, 0.08);
    }
  }

  playVoiceBuffer(
    buffer: AudioBuffer,
    opts: { pos: Vec3; spatial: boolean; radioMix: number; durationSec: number }
  ): void {
    if (!this.ctx || !this.radioBus || !this.sfxBus || this.muted || this.paused || this.hidden) return;
    if (this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.stopActiveVoice();

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const transientNodes: AudioNode[] = [];

    // Radio bus feed (clear helmet comms)
    if (opts.radioMix > 0.02) {
      const rGain = ctx.createGain();
      rGain.gain.value = clamp(opts.radioMix, 0, 1.2) * 0.85;
      src.connect(rGain);
      rGain.connect(this.radioBus);
      transientNodes.push(rGain);
    }

    // 3D HRTF spatial trooper helmet projection when nearby (< 75m)
    if (opts.spatial && isFiniteVec3(opts.pos)) {
      const panner = this.createPanner(ctx, 4, 85, 1.15);
      this.setPannerPosition(panner, opts.pos, now, true);
      const sGain = ctx.createGain();
      sGain.gain.value = 0.92;
      src.connect(panner);
      panner.connect(sGain);
      sGain.connect(this.sfxBus);
      transientNodes.push(panner, sGain);
    }

    // Duck ambient wind subtly by -2.5dB (~0.75x) while trooper speaks; restore dynamically in onended
    if (this.ambientBus) {
      const ducked = clamp(this.settings.ambientVolume, 0, 1) * 0.75;
      this.ambientBus.gain.cancelScheduledValues?.(now);
      setAudioParamSmooth(this.ambientBus.gain, ducked, now, 0.04);
    }

    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      this.disconnectVoiceNodes(transientNodes);
      if (this.activeVoiceSource === src) {
        this.activeVoiceSource = null;
        this.activeVoiceNodes = [];
        if (this.ctx && this.ambientBus) {
          const t = this.ctx.currentTime;
          this.ambientBus.gain.cancelScheduledValues?.(t);
          setAudioParamSmooth(this.ambientBus.gain, clamp(this.settings.ambientVolume, 0, 1), t, 0.12);
        }
      }
    };

    this.activeVoiceSource = src;
    this.activeVoiceNodes = transientNodes;
    src.start(now);
  }

  stopAllDeathScreams(): void {
    for (let i = 0; i < this.activeDeathScreams.length; i++) {
      const entry = this.activeDeathScreams[i];
      try {
        entry.source.onended = null;
        entry.source.stop();
        entry.source.disconnect();
      } catch {
        // ignore already-stopped source
      }
      this.disconnectVoiceNodes(entry.nodes);
    }
    this.activeDeathScreams.length = 0;
  }

  stopPreviewVoice(): void {
    const hadPreview = this.activePreviewSource !== null;
    if (this.activePreviewSource) {
      try {
        this.activePreviewSource.onended = null;
        this.activePreviewSource.stop();
        this.activePreviewSource.disconnect();
      } catch {
        // ignore
      }
      this.activePreviewSource = null;
    }
    if (this.activePreviewNodes.length > 0) {
      this.disconnectVoiceNodes(this.activePreviewNodes);
      this.activePreviewNodes = [];
    }
    if (hadPreview) {
      this.applyBusVolumes();
    }
  }

  getActiveDeathScreamCount(): number {
    return this.activeDeathScreams.length;
  }

  playVoicePreviewBuffer(buffer: AudioBuffer, gainScale = 0.9): boolean {
    if (!this.ctx || !this.masterBus || this.muted || this.hidden) return false;
    if (this.ctx.state !== 'running') return false;
    const voiceVol = clamp(this.settings.voiceVolume ?? 0.9, 0, 1);
    if (voiceVol <= 0.001) return false;

    this.stopPreviewVoice();
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(clamp(gainScale, 0.1, 1.2) * voiceVol, now);
    src.connect(gainNode);
    gainNode.connect(this.masterBus);

    const nodes: AudioNode[] = [gainNode];
    this.activePreviewSource = src;
    this.activePreviewNodes = nodes;
    this.applyBusVolumes();

    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      this.disconnectVoiceNodes(nodes);
      if (this.activePreviewSource === src) {
        this.activePreviewSource = null;
        this.activePreviewNodes = [];
        this.applyBusVolumes();
      }
    };

    src.start(now);
    return true;
  }

  playDeathScreamBuffer(
    buffer: AudioBuffer,
    opts: { pos: Vec3; vel?: Vec3; isLocal: boolean; playbackRate?: number }
  ): boolean {
    if (!this.ctx || !this.masterBus || !this.sfxBus || this.muted || this.paused || this.hidden) {
      return false;
    }
    if (this.ctx.state !== 'running') return false;
    const voiceVol = clamp(this.settings.voiceVolume ?? 0.9, 0, 1);
    if (voiceVol <= 0.001) return false;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    let dist = 0;
    if (!opts.isLocal) {
      if (!isFiniteVec3(opts.pos)) return false;
      dist = Math.hypot(
        opts.pos.x - this.listenerPos.x,
        opts.pos.y - this.listenerPos.y,
        opts.pos.z - this.listenerPos.z
      );
      if (!Number.isFinite(dist) || dist > DEATH_SCREAM_MAX_DIST_M) return false;
    }

    // Enforce polyphony cap by evicting oldest active scream
    while (this.activeDeathScreams.length >= MAX_CONCURRENT_DEATH_SCREAMS) {
      const oldest = this.activeDeathScreams.shift();
      if (oldest) {
        try {
          oldest.source.onended = null;
          oldest.source.stop();
          oldest.source.disconnect();
        } catch {
          // ignore
        }
        this.disconnectVoiceNodes(oldest.nodes);
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const transientNodes: AudioNode[] = [];

    if (opts.isLocal) {
      const baseRate = opts.playbackRate ?? 1.0;
      const jitter = 1 + (Math.random() * 2 - 1) * 0.025;
      src.playbackRate.setValueAtTime(clamp(baseRate * jitter, 0.75, 1.3), now);
      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0.9 * voiceVol, now);
      src.connect(gainNode);
      gainNode.connect(this.masterBus);
      transientNodes.push(gainNode);
    } else {
      const vel = opts.vel && isFiniteVec3(opts.vel) ? opts.vel : ZERO_VEC;
      const doppler = clamp(
        computeDopplerRate(opts.pos, vel, this.listenerPos, this.listenerVel, 0.75),
        0.86,
        1.18
      );
      const jitter = 1 + (Math.random() * 2 - 1) * 0.03;
      const baseRate = opts.playbackRate ?? 1.0;
      src.playbackRate.setValueAtTime(clamp(baseRate * doppler * jitter, 0.8, 1.25), now);

      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(computeAirAbsorptionHz(dist), now);

      const panner = this.createPanner(ctx, 12, DEATH_SCREAM_MAX_DIST_M, 1.05);
      panner.panningModel =
        this.settings.spatialMode === 'hrtf' && dist < HRTF_DISTANCE_THRESHOLD
          ? 'HRTF'
          : 'equalpower';
      this.setPannerPosition(panner, opts.pos, now, true);

      const dryGainVal = clamp(1 - (dist / DEATH_SCREAM_MAX_DIST_M) * 0.78, 0.14, 1.0) * 0.92 * voiceVol;
      const dryGain = ctx.createGain();
      dryGain.gain.setValueAtTime(dryGainVal, now);

      src.connect(lpf);
      lpf.connect(panner);
      panner.connect(dryGain);
      dryGain.connect(this.sfxBus);
      transientNodes.push(lpf, panner, dryGain);

      if (this.reverbSend) {
        const wetAmt = computeReverbSend(dist, false) * 0.65;
        if (wetAmt > 0.005) {
          const wetGain = ctx.createGain();
          wetGain.gain.setValueAtTime(dryGainVal * wetAmt, now);
          lpf.connect(wetGain);
          wetGain.connect(this.reverbSend);
          transientNodes.push(wetGain);
        }
      }
    }

    const record = { source: src, nodes: transientNodes, startedAt: now };
    this.activeDeathScreams.push(record);

    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      this.disconnectVoiceNodes(transientNodes);
      const idx = this.activeDeathScreams.indexOf(record);
      if (idx >= 0) {
        this.activeDeathScreams.splice(idx, 1);
      }
    };

    src.start(now);
    return true;
  }

  /** Procedural formant fallback ONLY if neural death scream MP3 fails to load. */
  playDeathScreamFallback(
    persona: VoicePersona,
    pos: Vec3,
    isLocal: boolean,
    allowWhilePaused = false
  ): boolean {
    if (!this.ctx || !this.masterBus || !this.sfxBus || this.muted || this.hidden) return false;
    if (this.paused && !allowWhilePaused) return false;
    if (this.ctx.state !== 'running') return false;
    const voiceVol = clamp(this.settings.voiceVolume ?? 0.9, 0, 1);
    if (voiceVol <= 0.001) return false;

    const ctx = this.ctx;
    const dur = 0.55;
    const sr = ctx.sampleRate || 24000;
    const len = Math.max(1, Math.floor(sr * dur));
    const buf = ctx.createBuffer(1, len, sr);
    const ch = buf.getChannelData(0);
    const baseFreq =
      persona === 'heavy_m'
        ? 145
        : persona === 'command_m'
          ? 185
          : persona === 'recon_f'
            ? 340
            : 295;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const u = t / dur;
      const f = baseFreq * (1.18 - 0.42 * u);
      const env = Math.min(1, t / 0.025) * Math.pow(Math.max(0, 1 - u), 1.35);
      const grit = (Math.sin(2 * Math.PI * f * t) + 0.45 * Math.sin(2 * Math.PI * f * 2.02 * t) + 0.25 * Math.sin(2 * Math.PI * f * 3.01 * t)) * 0.42;
      ch[i] = grit * env;
    }
    if (allowWhilePaused) {
      return this.playVoicePreviewBuffer(buf, 0.72);
    }
    return this.playDeathScreamBuffer(buf, { pos, isLocal });
  }

  dispose(): void {
    this.loadGen++;
    this.lastJumpAt = -Infinity;
    this.lastSkiCatchAt = -Infinity;
    this.stopActiveVoice();
    this.stopAllDeathScreams();
    this.stopPreviewVoice();
    this.silenceAllContinuousLoops();

    for (const entry of this.localLoopEntries.values()) {
      if (entry.source) {
        try {
          entry.source.stop();
          entry.source.disconnect();
        } catch {
          // ignore already-stopped source
        }
        entry.source = null;
      }
    }
    this.localLoopEntries.clear();
    this.spinSource = null;
    this.windSource = null;
    this.vehicleHoverSource = null;
    this.stopMusicSting();
    if (this.musicLoopSource) {
      try {
        this.musicLoopSource.stop();
        this.musicLoopSource.disconnect();
      } catch {
        // ignore
      }
      this.musicLoopSource = null;
    }
    this.musicLoopKey = null;

    const stopSpatialSlots = (slots: SpatialLoopSlot[]): void => {
      for (let i = 0; i < slots.length; i++) {
        const src = slots[i].source;
        if (src) {
          try {
            src.stop();
            src.disconnect();
          } catch {
            // ignore
          }
          slots[i].source = null;
        }
        slots[i].currentKey = null;
        slots[i].active = false;
      }
    };
    stopSpatialSlots(this.projLoops);
    stopSpatialSlots(this.botLoops);
    stopSpatialSlots(this.beaconLoops);

    for (let i = 0; i < this.oneShotPool.length; i++) {
      const src = this.oneShotPool[i].source;
      if (src) {
        try {
          src.onended = null;
          src.stop();
          src.disconnect();
        } catch {
          // ignore
        }
        this.oneShotPool[i].source = null;
      }
      this.oneShotPool[i].active = false;
    }

    for (const chain of [...this.voicePeerChains]) {
      chain.dispose();
    }
    this.voicePeerChains.clear();
    this.voiceChatBus = null;
    this.voiceChatActive = false;
    this.liveVoiceDuckActive = false;

    this.rawSfxBuffers.clear();
    this.inflightRawFetches.clear();
    this.sfxGainScales.clear();
    this.loadedSfxKeys.clear();
    this.sfxManifestEntries.clear();
    this.sfxOrderedKeys = [];
    this.sfxSamplesTotal = 0;
    this.sfxManifestLoaded = false;
    this.sfxManifestLoading = false;
    this.sfxDecodeStarted = false;

    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.repairBeamGain = null;
    this.bank = null;
    this.oneShotPool.length = 0;
    this.projLoops.length = 0;
    this.botLoops.length = 0;
    this.beaconLoops.length = 0;
  }
}
