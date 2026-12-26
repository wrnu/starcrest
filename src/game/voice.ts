import type { SoundEngine } from './audio';
import type { ActiveCommState, BotRole, Team, Vec3 } from './types';

export type VoicePersona = 'vanguard_f' | 'command_m' | 'recon_f' | 'heavy_m';

export type VoiceCategory =
  | 'deploy'
  | 'engage'
  | 'ski_boost'
  | 'kill'
  | 'skyshot'
  | 'under_fire'
  | 'flag_grab'
  | 'flag_capture'
  | 'quick_comms';

export interface VoiceManifestEntry {
  id: string;
  persona: VoicePersona;
  category: VoiceCategory;
  text: string;
  file: string;
  durationSec: number;
}

export interface VoiceManifest {
  version: number;
  engine?: string;
  count: number;
  lines: VoiceManifestEntry[];
}

export interface VoiceRequest {
  actorId: string;
  actorName: string;
  team: Team;
  role: BotRole | 'player';
  category: VoiceCategory;
  pos: Vec3;
  isPlayer?: boolean;
  preferredLineId?: string;
}

export interface ActiveVoicePlayback {
  entry: VoiceManifestEntry;
  actorId: string;
  actorName: string;
  team: Team;
  role: BotRole | 'player';
  elapsed: number;
  duration: number;
  priority: number;
  seed: number;
}

export const GLOBAL_VOICE_COOLDOWN_SEC = 2.4;
export const ACTOR_VOICE_COOLDOWN_SEC = 6.5;
export const SPATIAL_VOICE_RANGE_M = 75;

const PERSONA_BY_NAME: Record<string, VoicePersona> = {
  valkyrie: 'vanguard_f',
  aegis: 'vanguard_f',
  you: 'vanguard_f',
  player: 'vanguard_f',
  corsair: 'command_m',
  iceman: 'command_m',
  kestrel: 'recon_f',
  phantom: 'recon_f',
  raptor: 'recon_f',
  warden: 'heavy_m',
  striker: 'heavy_m',
  bulwark: 'heavy_m',
};

const CATEGORY_PRIORITY: Record<VoiceCategory, number> = {
  flag_capture: 0,
  flag_grab: 0,
  skyshot: 0,
  quick_comms: 0,
  kill: 1,
  deploy: 1,
  under_fire: 2,
  engage: 3,
  ski_boost: 3,
};

// Built-in fallback lines so subtitles & visor pulses work even before manifest.json resolves
const FALLBACK_LINES: VoiceManifestEntry[] = [
  { id: 'deploy_01', persona: 'vanguard_f', category: 'deploy', text: 'Drop-jets hot! Mistfall Valley is ours.', file: 'audio/voices/deploy_01.mp3', durationSec: 2.3 },
  { id: 'engage_01', persona: 'vanguard_f', category: 'engage', text: 'Contact on the ridge—engaging!', file: 'audio/voices/engage_01.mp3', durationSec: 2.0 },
  { id: 'ski_boost_01', persona: 'recon_f', category: 'ski_boost', text: 'Carving down the slope—hitting Mach!', file: 'audio/voices/ski_boost_01.mp3', durationSec: 2.1 },
  { id: 'kill_01', persona: 'command_m', category: 'kill', text: 'Target neutralized!', file: 'audio/voices/kill_01.mp3', durationSec: 1.4 },
  { id: 'skyshot_01', persona: 'vanguard_f', category: 'skyshot', text: 'Mid-air direct! Skyshot confirmed!', file: 'audio/voices/skyshot_01.mp3', durationSec: 2.1 },
  { id: 'under_fire_01', persona: 'vanguard_f', category: 'under_fire', text: 'Taking heavy fire—shields dropping!', file: 'audio/voices/under_fire_01.mp3', durationSec: 2.0 },
  { id: 'flag_grab_01', persona: 'vanguard_f', category: 'flag_grab', text: "I've got their flag! Escort me home!", file: 'audio/voices/flag_grab_01.mp3', durationSec: 2.2 },
  { id: 'flag_capture_01', persona: 'vanguard_f', category: 'flag_capture', text: 'Touchdown! Point on the board!', file: 'audio/voices/flag_capture_01.mp3', durationSec: 1.9 },
  { id: 'quick_comms_01', persona: 'vanguard_f', category: 'quick_comms', text: 'Scrap!', file: 'audio/voices/quick_comms_01.mp3', durationSec: 0.9 },
  { id: 'quick_comms_02', persona: 'vanguard_f', category: 'quick_comms', text: 'I have the flag—cover me!', file: 'audio/voices/quick_comms_02.mp3', durationSec: 1.8 },
  { id: 'quick_comms_03', persona: 'vanguard_f', category: 'quick_comms', text: 'Defend our flag!', file: 'audio/voices/quick_comms_03.mp3', durationSec: 1.3 },
  { id: 'quick_comms_04', persona: 'vanguard_f', category: 'quick_comms', text: 'Thanks—owe you one!', file: 'audio/voices/quick_comms_04.mp3', durationSec: 1.4 },
  { id: 'quick_comms_05', persona: 'vanguard_f', category: 'quick_comms', text: 'Attack their base!', file: 'audio/voices/quick_comms_05.mp3', durationSec: 1.3 },
  { id: 'quick_comms_06', persona: 'vanguard_f', category: 'quick_comms', text: 'Need cover, coming in hot!', file: 'audio/voices/quick_comms_06.mp3', durationSec: 1.7 },
];

export function resolveVoicePersona(actorName: string): VoicePersona {
  const key = actorName.trim().toLowerCase();
  return PERSONA_BY_NAME[key] ?? 'vanguard_f';
}

/**
 * Deterministic natural syllabic speech amplitude envelope in [0, 1]
 * driving real-time helmet visor pulses and HUD Tactical Comms waveform bars.
 */
export function computeVoiceEnvelope(elapsedSec: number, durationSec: number, seed = 1): number {
  if (!Number.isFinite(elapsedSec) || !Number.isFinite(durationSec) || durationSec <= 0.05) {
    return 0;
  }
  if (elapsedSec < 0 || elapsedSec >= durationSec) return 0;
  const u = elapsedSec / durationSec;
  const attack = Math.min(1, elapsedSec / 0.08);
  const release = Math.min(1, (durationSec - elapsedSec) / 0.14);
  const s1 = 0.5 + 0.5 * Math.sin(elapsedSec * 23.0 + seed * 1.9);
  const s2 = 0.5 + 0.5 * Math.sin(elapsedSec * 11.4 + seed * 4.3);
  const s3 = 0.5 + 0.5 * Math.cos(elapsedSec * 37.0 + seed * 0.7);
  const syllabic = 0.22 + 0.78 * Math.pow(Math.max(0.0001, s1 * 0.55 + s2 * 0.30 + s3 * 0.15), 1.25);
  const pauseDip = 0.82 + 0.18 * Math.sin(u * Math.PI * 5.0 + seed);
  const env = attack * release * syllabic * pauseDip;
  return env < 0 ? 0 : env > 1 ? 1 : env;
}

/**
 * Pure, unit-testable tactical voice director handling priority selection,
 * anti-spam cooldowns, high-priority interrupts, and per-actor speech envelopes.
 */
export class VoiceDirector {
  private lines: VoiceManifestEntry[];
  private active: ActiveVoicePlayback | null = null;
  private now = 0;
  private globalCooldownUntil = 0;
  private readonly actorCooldownUntil = new Map<string, number>();
  private readonly rrCounters = new Map<string, number>();
  private seedCounter = 1;

  constructor(lines: VoiceManifestEntry[] = FALLBACK_LINES) {
    this.lines = lines.length > 0 ? lines : [...FALLBACK_LINES];
  }

  setLines(lines: VoiceManifestEntry[]): void {
    if (lines.length > 0) {
      this.lines = lines;
    }
  }

  getLines(): readonly VoiceManifestEntry[] {
    return this.lines;
  }

  reset(): void {
    this.active = null;
    this.now = 0;
    this.globalCooldownUntil = 0;
    this.actorCooldownUntil.clear();
  }

  step(dt: number): void {
    if (dt <= 0) return;
    this.now += dt;
    if (this.active) {
      this.active.elapsed += dt;
      if (this.active.elapsed >= this.active.duration) {
        this.active = null;
      }
    }
  }

  private pickLine(category: VoiceCategory, persona: VoicePersona, preferredLineId?: string): VoiceManifestEntry | null {
    if (preferredLineId) {
      const exact = this.lines.find((l) => l.id === preferredLineId);
      if (exact) return exact;
    }
    const exactPersona = this.lines.filter((l) => l.category === category && l.persona === persona);
    const pool = exactPersona.length > 0 ? exactPersona : this.lines.filter((l) => l.category === category);
    if (pool.length === 0) return null;
    const key = `${category}:${persona}`;
    const idx = this.rrCounters.get(key) ?? 0;
    this.rrCounters.set(key, (idx + 1) % pool.length);
    return pool[idx % pool.length];
  }

  /**
   * Attempts to trigger a voice line. Returns the accepted playback descriptor, or null if suppressed by cooldown/priority.
   */
  request(req: VoiceRequest): ActiveVoicePlayback | null {
    const priority = CATEGORY_PRIORITY[req.category] ?? 3;
    const isHighPriority = priority === 0;

    if (!isHighPriority) {
      if (this.now < this.globalCooldownUntil) return null;
      const actorCd = this.actorCooldownUntil.get(req.actorId) ?? 0;
      if (this.now < actorCd) return null;
      if (this.active && this.active.priority <= priority) return null;
    } else if (this.active && this.active.priority === 0 && req.category !== 'quick_comms') {
      // Allow quick_comms to always play immediately; otherwise let an active priority-0 finish most of its phrase
      if (this.active.elapsed < Math.min(0.6, this.active.duration * 0.45)) return null;
    }

    const persona = resolveVoicePersona(req.actorName);
    const entry = this.pickLine(req.category, persona, req.preferredLineId);
    if (!entry) return null;

    const playback: ActiveVoicePlayback = {
      entry,
      actorId: req.actorId,
      actorName: req.actorName,
      team: req.team,
      role: req.role,
      elapsed: 0,
      duration: Math.max(0.75, entry.durationSec),
      priority,
      seed: this.seedCounter++,
    };

    this.active = playback;
    this.globalCooldownUntil = this.now + (isHighPriority ? 1.1 : GLOBAL_VOICE_COOLDOWN_SEC);
    this.actorCooldownUntil.set(req.actorId, this.now + (isHighPriority ? 2.0 : ACTOR_VOICE_COOLDOWN_SEC));
    return playback;
  }

  getActivePlayback(): ActiveVoicePlayback | null {
    return this.active;
  }

  getActorVoicePulse(actorId: string): number {
    if (!this.active || this.active.actorId !== actorId) return 0;
    return computeVoiceEnvelope(this.active.elapsed, this.active.duration, this.active.seed);
  }

  getActiveCommState(): ActiveCommState | null {
    if (!this.active) return null;
    return {
      speakerId: this.active.actorId,
      speakerName: this.active.actorName,
      team: this.active.team,
      role: this.active.role,
      text: this.active.entry.text,
      envelope: computeVoiceEnvelope(this.active.elapsed, this.active.duration, this.active.seed),
      timeLeft: Math.max(0, this.active.duration - this.active.elapsed),
    };
  }
}

/**
 * Runtime voice comms controller bridging VoiceDirector, lazy MP3 decoding, and SoundEngine 3D HRTF + radio bus.
 */
export class VoiceCommsEngine {
  readonly director: VoiceDirector;
  private readonly sound: SoundEngine;
  private readonly baseUrl: string;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly rawBuffers = new Map<string, ArrayBuffer>();
  private readonly pendingLoads = new Set<string>();
  private manifestLoaded = false;
  private manifestLoading = false;

  constructor(sound: SoundEngine) {
    this.sound = sound;
    const rawBase = import.meta.env.BASE_URL ?? '/';
    this.baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
    this.director = new VoiceDirector();
  }

  /** Pre-fetches manifest.json & deploy clip bytes on boot (before AudioContext unlock) so opening deploy plays real speech. */
  prefetch(): void {
    if (this.manifestLoaded || this.manifestLoading || typeof fetch !== 'function') return;
    this.manifestLoading = true;
    fetch(`${this.baseUrl}audio/voices/manifest.json`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: VoiceManifest | null) => {
        if (data && Array.isArray(data.lines) && data.lines.length > 0) {
          this.director.setLines(data.lines);
          this.manifestLoaded = true;
          for (const line of data.lines) {
            if (line.category === 'deploy' || line.category === 'flag_grab') {
              this.fetchRawEntry(line);
            }
          }
        }
      })
      .catch(() => {
        // Offline / headless fallback: director keeps built-in subtitles + visor pulse
      })
      .finally(() => {
        this.manifestLoading = false;
      });
  }

  private fetchRawEntry(entry: VoiceManifestEntry): void {
    if (this.buffers.has(entry.id) || this.rawBuffers.has(entry.id) || this.pendingLoads.has(entry.id)) return;
    this.pendingLoads.add(entry.id);
    fetch(`${this.baseUrl}${entry.file}`)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => {
        if (arr) this.rawBuffers.set(entry.id, arr);
      })
      .catch(() => {
        // Ignore network errors gracefully
      })
      .finally(() => {
        this.pendingLoads.delete(entry.id);
      });
  }

  /** Ensures manifest is loaded and decodes pre-fetched + core voice clips after AudioContext unlock. */
  ensureLoaded(): void {
    if (!this.manifestLoaded) {
      this.prefetch();
    }
    const lines = this.director.getLines();
    for (let i = 0; i < Math.min(12, lines.length); i++) {
      this.preloadEntry(lines[i]);
    }
    for (const [id, raw] of this.rawBuffers) {
      if (!this.buffers.has(id) && !this.pendingLoads.has(id)) {
        this.pendingLoads.add(id);
        this.sound
          .decodeVoiceArrayBuffer(raw.slice(0))
          .then((buf) => {
            if (buf) {
              this.buffers.set(id, buf);
              this.rawBuffers.delete(id);
            }
          })
          .catch(() => {})
          .finally(() => {
            this.pendingLoads.delete(id);
          });
      }
    }
  }

  private preloadEntry(entry: VoiceManifestEntry): void {
    if (this.buffers.has(entry.id) || this.pendingLoads.has(entry.id)) return;
    this.pendingLoads.add(entry.id);
    const raw = this.rawBuffers.get(entry.id);
    const arrPromise = raw
      ? Promise.resolve(raw.slice(0))
      : fetch(`${this.baseUrl}${entry.file}`).then((res) => (res.ok ? res.arrayBuffer() : null));
    arrPromise
      .then((arr) => (arr ? this.sound.decodeVoiceArrayBuffer(arr) : null))
      .then((buf) => {
        if (buf) {
          this.buffers.set(entry.id, buf);
          this.rawBuffers.delete(entry.id);
        }
      })
      .catch(() => {
        // Ignore decode errors gracefully
      })
      .finally(() => {
        this.pendingLoads.delete(entry.id);
      });
  }

  trigger(req: VoiceRequest, listenerPos: Vec3): ActiveVoicePlayback | null {
    this.ensureLoaded();
    const playback = this.director.request(req);
    if (!playback) return null;

    const buf = this.buffers.get(playback.entry.id);
    const dist = Math.hypot(
      req.pos.x - listenerPos.x,
      req.pos.y - listenerPos.y,
      req.pos.z - listenerPos.z
    );
    const isSpatial = !req.isPlayer && dist < SPATIAL_VOICE_RANGE_M;
    const playOpts = {
      pos: req.pos,
      spatial: isSpatial,
      radioMix: req.isPlayer || playback.priority <= 1 || dist >= SPATIAL_VOICE_RANGE_M ? 1.0 : 0.45,
      durationSec: playback.duration,
    };

    if (buf) {
      this.sound.playVoiceBuffer(buf, playOpts);
    } else {
      const raw = this.rawBuffers.get(playback.entry.id);
      if (raw) {
        // Decode pre-fetched bytes right away (~5-15ms) and play actual voice speech!
        const entryId = playback.entry.id;
        this.sound
          .decodeVoiceArrayBuffer(raw.slice(0))
          .then((decoded) => {
            if (!decoded) {
              this.sound.playFlagCue('comms');
              return;
            }
            this.buffers.set(entryId, decoded);
            this.rawBuffers.delete(entryId);
            if (this.director.getActivePlayback() === playback) {
              this.sound.playVoiceBuffer(decoded, playOpts);
            }
          })
          .catch(() => {
            this.sound.playFlagCue('comms');
          });
      } else {
        // Lazy-load for next playback + emit crisp radio squelch fallback right now
        this.preloadEntry(playback.entry);
        this.sound.playFlagCue('comms');
      }
    }

    return playback;
  }

  step(dt: number): void {
    this.director.step(dt);
  }

  reset(): void {
    this.director.reset();
    this.sound.stopActiveVoice();
  }

  getActorVoicePulse(actorId: string): number {
    return this.director.getActorVoicePulse(actorId);
  }

  getActiveCommState(): ActiveCommState | null {
    return this.director.getActiveCommState();
  }

  dispose(): void {
    this.sound.stopActiveVoice();
    this.buffers.clear();
    this.rawBuffers.clear();
    this.pendingLoads.clear();
  }
}
