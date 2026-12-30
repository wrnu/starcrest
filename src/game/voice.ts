import { DEATH_SCREAM_MAX_DIST_M, type SoundEngine } from './audio';
import {
  VOICE_PERSONA_ORDER,
  isVoicePersona,
  sanitizeVoicePersona,
  type ActiveCommState,
  type ArmorClassId,
  type BotRole,
  type MapId,
  type Team,
  type Vec3,
  type VoicePersona,
} from './types';

export { VOICE_PERSONA_ORDER, isVoicePersona, sanitizeVoicePersona, type VoicePersona } from './types';

export type VoiceCategory =
  | 'deploy'
  | 'flag_grab'
  | 'flag_drop'
  | 'flag_return'
  | 'flag_capture'
  | 'gen_down'
  | 'gen_up'
  | 'base_attack'
  | 'carrier_down'
  | 'skyshot'
  | 'repair_gen'
  | 'quick_comms'
  | 'death_scream';

export const VOICE_PERSONA_META: Record<
  VoicePersona,
  { label: string; shortLabel: string; gender: 'female' | 'male' }
> = {
  vanguard_f: { label: 'Vanguard (Female 1)', shortLabel: 'VANGUARD F', gender: 'female' },
  recon_f: { label: 'Recon (Female 2)', shortLabel: 'RECON F', gender: 'female' },
  command_m: { label: 'Command (Male 1)', shortLabel: 'COMMAND M', gender: 'male' },
  heavy_m: { label: 'Heavy (Male 2)', shortLabel: 'HEAVY M', gender: 'male' },
};

export interface VoiceManifestEntry {
  id: string;
  persona: VoicePersona;
  category: VoiceCategory;
  text: string;
  file: string;
  durationSec: number;
  mapId?: MapId;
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
  localTeam?: Team;
  role: BotRole | 'player';
  category: VoiceCategory;
  pos: Vec3;
  isPlayer?: boolean;
  preferredLineId?: string;
  voicePersona?: VoicePersona;
}

export interface DeathScreamRequest {
  actorId: string;
  persona: VoicePersona;
  pos: Vec3;
  vel?: Vec3;
  isLocal: boolean;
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

export interface VoiceLoadedStats {
  decodedCount: number;
  quickCommsDecoded: number;
  quickCommsTotal: number;
  deathScreamsDecoded: number;
  deathScreamsTotal: number;
  lastDeathScreamId: string | null;
  lastDeathScreamPersona: VoicePersona | null;
  deathScreamCount: number;
}

export const GLOBAL_VOICE_COOLDOWN_SEC = 9.0;
export const CRITICAL_VOICE_COOLDOWN_SEC = 2.5;
export const ACTOR_VOICE_COOLDOWN_SEC = 22.0;
export const SPATIAL_VOICE_RANGE_M = 85;
export const DEATH_SCREAM_DEDUPE_SEC = 0.25;
export const DEATH_SCREAM_MAX_DECODE_STALE_MS = 250;

export const CATEGORY_COOLDOWN_SEC: Record<VoiceCategory, number> = {
  deploy: 60.0,
  flag_grab: 3.5,
  flag_capture: 3.5,
  flag_drop: 12.0,
  flag_return: 12.0,
  gen_down: 10.0,
  gen_up: 10.0,
  base_attack: 22.0,
  carrier_down: 14.0,
  skyshot: 8.0,
  repair_gen: 25.0,
  quick_comms: 0.0,
  death_scream: 0.0,
};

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
  quick_comms: 0,
  death_scream: 0,
  flag_capture: 0,
  flag_grab: 0,
  gen_down: 0,
  skyshot: 0,
  flag_drop: 1,
  flag_return: 1,
  gen_up: 1,
  carrier_down: 1,
  base_attack: 2,
  repair_gen: 2,
  deploy: 2,
};

const QUICK_COMMS_FALLBACK_SCRIPTS: ReadonlyArray<readonly [string, string, number]> = [
  ['01', 'Scrap!', 0.9],
  ['02', 'I have the flag—cover me!', 1.8],
  ['03', 'Defend our flag!', 1.3],
  ['04', 'Thanks—owe you one!', 1.4],
  ['05', 'Attack their base!', 1.3],
  ['06', 'Need cover, coming in hot!', 1.7],
  ['07', 'Repair our generator!', 1.5],
  ['08', 'Flag is loose—grab it!', 1.415],
];

const DEATH_SCREAM_FALLBACK_SCRIPTS: ReadonlyArray<readonly [string, string, number]> = [
  ['01', 'Aaaargh!', 0.72],
  ['02', 'Nooo—aaagh!', 0.95],
  ['03', 'Uuuurgh! Aah!', 0.7],
];

// Built-in contextual fallback lines (meaningful situational callouts + per-persona quick_comms + death_screams)
const FALLBACK_LINES: VoiceManifestEntry[] = [
  { id: 'deploy_01', persona: 'vanguard_f', category: 'deploy', mapId: 'mistfall_valley', text: 'Drop-jets hot! Mistfall Valley is ours.', file: 'audio/voices/deploy_01.mp3', durationSec: 2.2 },
  { id: 'deploy_mistfall_02', persona: 'command_m', category: 'deploy', mapId: 'mistfall_valley', text: 'Alpine bowls ahead—hit the Mistfall ridge and take their flag!', file: 'audio/voices/deploy_mistfall_02.mp3', durationSec: 2.9 },
  { id: 'deploy_skybridge_01', persona: 'recon_f', category: 'deploy', mapId: 'skybridge_canyon', text: 'Jets online! Seize the Skybridge span and own the canyon!', file: 'audio/voices/deploy_skybridge_01.mp3', durationSec: 2.8 },
  { id: 'deploy_skybridge_02', persona: 'command_m', category: 'deploy', mapId: 'skybridge_canyon', text: 'Skybridge Canyon is live—control the high span and watch the gorge!', file: 'audio/voices/deploy_skybridge_02.mp3', durationSec: 3.1 },
  { id: 'deploy_sunscorch_01', persona: 'heavy_m', category: 'deploy', mapId: 'sunscorch_basin', text: 'Sunscorch Basin is ours! Carve the red-rock bowls and push hard!', file: 'audio/voices/deploy_sunscorch_01.mp3', durationSec: 3.0 },
  { id: 'deploy_sunscorch_02', persona: 'vanguard_f', category: 'deploy', mapId: 'sunscorch_basin', text: 'Thermal updrafts hot—burn across Sunscorch Basin and lock the spire!', file: 'audio/voices/deploy_sunscorch_02.mp3', durationSec: 3.0 },
  { id: 'deploy_starfall_01', persona: 'command_m', category: 'deploy', mapId: 'starfall_caldera', text: 'Dropping into Starfall Caldera—seize the volcanic core!', file: 'audio/voices/deploy_starfall_01.mp3', durationSec: 2.8 },
  { id: 'deploy_starfall_02', persona: 'recon_f', category: 'deploy', mapId: 'starfall_caldera', text: 'Obsidian slopes locked in! Ride the Starfall rim and move out!', file: 'audio/voices/deploy_starfall_02.mp3', durationSec: 2.9 },
  { id: 'flag_grab_01', persona: 'vanguard_f', category: 'flag_grab', text: "I've got their flag! Escort me home!", file: 'audio/voices/flag_grab_01.mp3', durationSec: 2.1 },
  { id: 'flag_grab_02', persona: 'recon_f', category: 'flag_grab', text: 'Enemy flag secured—burning out at high speed!', file: 'audio/voices/flag_grab_02.mp3', durationSec: 2.2 },
  { id: 'flag_grab_03', persona: 'command_m', category: 'flag_grab', text: 'Alert! Hostile grabbed our flag—intercept!', file: 'audio/voices/flag_grab_03.mp3', durationSec: 2.2 },
  { id: 'flag_grab_04', persona: 'heavy_m', category: 'flag_grab', text: 'Our flag is out—cut off the carrier!', file: 'audio/voices/flag_grab_04.mp3', durationSec: 2.1 },
  { id: 'flag_drop_01', persona: 'recon_f', category: 'flag_drop', text: 'Enemy flag is loose—grab it!', file: 'audio/voices/flag_drop_01.mp3', durationSec: 1.7 },
  { id: 'flag_drop_02', persona: 'command_m', category: 'flag_drop', text: 'Our flag is down in the field—return it now!', file: 'audio/voices/flag_drop_02.mp3', durationSec: 2.0 },
  { id: 'flag_return_01', persona: 'vanguard_f', category: 'flag_return', text: 'Our flag is back on the stand!', file: 'audio/voices/flag_return_01.mp3', durationSec: 1.7 },
  { id: 'flag_return_02', persona: 'command_m', category: 'flag_return', text: 'Flag returned—stand is secure!', file: 'audio/voices/flag_return_02.mp3', durationSec: 1.7 },
  { id: 'flag_capture_01', persona: 'vanguard_f', category: 'flag_capture', text: 'Touchdown! Point on the board!', file: 'audio/voices/flag_capture_01.mp3', durationSec: 1.9 },
  { id: 'gen_down_01', persona: 'command_m', category: 'gen_down', text: 'Our generator is down! Terminals and turrets offline!', file: 'audio/voices/gen_down_01.mp3', durationSec: 2.4 },
  { id: 'gen_down_02', persona: 'heavy_m', category: 'gen_down', text: 'Enemy generator destroyed! Push their base now!', file: 'audio/voices/gen_down_02.mp3', durationSec: 2.2 },
  { id: 'gen_up_01', persona: 'vanguard_f', category: 'gen_up', text: 'Generator back online—base defenses active!', file: 'audio/voices/gen_up_01.mp3', durationSec: 2.1 },
  { id: 'gen_up_02', persona: 'command_m', category: 'gen_up', text: 'Base power restored—terminals are live!', file: 'audio/voices/gen_up_02.mp3', durationSec: 2.0 },
  { id: 'base_attack_01', persona: 'heavy_m', category: 'base_attack', text: 'Hostiles breaching our base perimeter!', file: 'audio/voices/base_attack_01.mp3', durationSec: 1.9 },
  { id: 'base_attack_02', persona: 'command_m', category: 'base_attack', text: 'Enemy raider at our generator—need backup!', file: 'audio/voices/base_attack_02.mp3', durationSec: 2.1 },
  { id: 'carrier_down_01', persona: 'recon_f', category: 'carrier_down', text: 'Enemy flag carrier eliminated!', file: 'audio/voices/carrier_down_01.mp3', durationSec: 1.8 },
  { id: 'carrier_down_02', persona: 'vanguard_f', category: 'carrier_down', text: 'Carrier down! Recover our flag!', file: 'audio/voices/carrier_down_02.mp3', durationSec: 1.8 },
  { id: 'skyshot_01', persona: 'vanguard_f', category: 'skyshot', text: 'Mid-air direct! Skyshot confirmed!', file: 'audio/voices/skyshot_01.mp3', durationSec: 2.1 },
  { id: 'repair_gen_01', persona: 'command_m', category: 'repair_gen', text: 'Moving to repair our generator—cover me!', file: 'audio/voices/repair_gen_01.mp3', durationSec: 2.1 },
  { id: 'repair_gen_02', persona: 'vanguard_f', category: 'repair_gen', text: 'Patching up base power now!', file: 'audio/voices/repair_gen_02.mp3', durationSec: 1.7 },
  ...QUICK_COMMS_FALLBACK_SCRIPTS.map(([num, text, durationSec]) => ({
    id: `quick_comms_${num}`,
    persona: 'vanguard_f' as VoicePersona,
    category: 'quick_comms' as VoiceCategory,
    text,
    file: `audio/voices/quick_comms_${num}.mp3`,
    durationSec,
  })),
  ...(['recon_f', 'command_m', 'heavy_m'] as const).flatMap((persona) =>
    QUICK_COMMS_FALLBACK_SCRIPTS.map(([num, text, durationSec]) => ({
      id: `quick_comms_${persona}_${num}`,
      persona,
      category: 'quick_comms' as VoiceCategory,
      text,
      file: `audio/voices/quick_comms_${persona}_${num}.mp3`,
      durationSec,
    }))
  ),
  ...VOICE_PERSONA_ORDER.flatMap((persona) =>
    DEATH_SCREAM_FALLBACK_SCRIPTS.map(([num, text, durationSec]) => ({
      id: `death_scream_${persona}_${num}`,
      persona,
      category: 'death_scream' as VoiceCategory,
      text,
      file: `audio/voices/death_scream_${persona}_${num}.mp3`,
      durationSec,
    }))
  ),
];

export function resolveVoicePersona(actorName: string): VoicePersona {
  const key = actorName.trim().toLowerCase();
  return PERSONA_BY_NAME[key] ?? 'vanguard_f';
}

export function resolveActorVoicePersona(
  actor?: { name?: string; voicePersona?: VoicePersona; armorClass?: ArmorClassId } | null
): VoicePersona {
  if (!actor) return 'vanguard_f';
  if (isVoicePersona(actor.voicePersona)) {
    return actor.voicePersona;
  }
  if (typeof actor.name === 'string' && actor.name.trim().length > 0) {
    const key = actor.name.trim().toLowerCase();
    const mapped = PERSONA_BY_NAME[key];
    if (mapped) return mapped;
  }
  if (actor.armorClass === 'heavy') return 'heavy_m';
  if (actor.armorClass === 'light') return 'recon_f';
  return 'vanguard_f';
}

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
  const syllabic =
    0.22 + 0.78 * Math.pow(Math.max(0.0001, s1 * 0.55 + s2 * 0.30 + s3 * 0.15), 1.25);
  const pauseDip = 0.82 + 0.18 * Math.sin(u * Math.PI * 5.0 + seed);
  const env = attack * release * syllabic * pauseDip;
  return env < 0 ? 0 : env > 1 ? 1 : env;
}

/**
 * Disciplined, low-chatter tactical voice director:
 * - Strictly friendly-team radio only (enemy bots never leak onto player radio)
 * - 9.0s global bot cooldown, 22.0s per-bot cooldown, per-category cooldowns
 * - Priority-0 critical objective interrupts respect >= 2.5s spacing
 * - Player [V] quick-comms always play immediately (persona-matched)
 */
export class VoiceDirector {
  private lines: VoiceManifestEntry[];
  private active: ActiveVoicePlayback | null = null;
  private localTeam: Team | null = null;
  private activeMapId: MapId = 'mistfall_valley';
  private activeMapName = 'Mistfall Valley';
  private now = 0;
  private globalCooldownUntil = 0;
  private criticalCooldownUntil = 0;
  private readonly actorCooldownUntil = new Map<string, number>();
  private readonly categoryCooldownUntil = new Map<VoiceCategory, number>();
  private readonly rrCounters = new Map<string, number>();
  private seedCounter = 1;

  constructor(lines: VoiceManifestEntry[] = FALLBACK_LINES) {
    this.lines = lines.length > 0 ? lines : [...FALLBACK_LINES];
  }

  setLocalTeam(team: Team | null): void {
    this.localTeam = team;
  }

  setActiveMap(mapId: MapId, mapName: string): void {
    this.activeMapId = mapId;
    this.activeMapName = mapName;
  }

  getActiveMapId(): MapId {
    return this.activeMapId;
  }

  getDeployPersonasForMap(mapId: MapId = this.activeMapId): VoicePersona[] {
    let matches = this.lines.filter((l) => l.category === 'deploy' && l.mapId === mapId);
    if (matches.length === 0) {
      matches = FALLBACK_LINES.filter((l) => l.category === 'deploy' && l.mapId === mapId);
    }
    const out: VoicePersona[] = [];
    for (let i = 0; i < matches.length; i++) {
      if (!out.includes(matches[i].persona)) out.push(matches[i].persona);
    }
    return out;
  }

  setLines(lines: VoiceManifestEntry[]): void {
    if (lines.length > 0) {
      this.lines = lines;
    }
  }

  getLines(): readonly VoiceManifestEntry[] {
    return this.lines;
  }

  getNow(): number {
    return this.now;
  }

  reset(): void {
    this.active = null;
    this.now = 0;
    this.globalCooldownUntil = 0;
    this.criticalCooldownUntil = 0;
    this.actorCooldownUntil.clear();
    this.categoryCooldownUntil.clear();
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

  private pickLine(
    category: VoiceCategory,
    persona: VoicePersona,
    preferredLineId?: string
  ): VoiceManifestEntry | null {
    if (preferredLineId) {
      const qcMatch = /^quick_comms_(\d{2})$/.exec(preferredLineId);
      if (qcMatch && persona !== 'vanguard_f') {
        const personaQcId = `quick_comms_${persona}_${qcMatch[1]}`;
        const personaExact = this.lines.find((l) => l.id === personaQcId);
        if (personaExact) return personaExact;
      }
      const exact = this.lines.find((l) => l.id === preferredLineId);
      if (exact) return exact;
      if (qcMatch && persona !== 'vanguard_f') {
        const personaQcId = `quick_comms_${persona}_${qcMatch[1]}`;
        const personaFallback = FALLBACK_LINES.find((l) => l.id === personaQcId);
        if (personaFallback) return personaFallback;
      }
      const fallbackExact = FALLBACK_LINES.find((l) => l.id === preferredLineId);
      if (fallbackExact) return fallbackExact;
    }
    const targetGender = VOICE_PERSONA_META[persona].gender;
    const narrowByPersonaAndGender = (candidates: VoiceManifestEntry[]): VoiceManifestEntry[] => {
      if (candidates.length === 0) return candidates;
      const exact = candidates.filter((l) => l.persona === persona);
      if (exact.length > 0) return exact;
      const sameGender = candidates.filter(
        (l) => VOICE_PERSONA_META[l.persona]?.gender === targetGender
      );
      if (sameGender.length > 0) return sameGender;
      return candidates;
    };

    let pool: VoiceManifestEntry[];
    if (category === 'deploy') {
      // Strict per-map deploy routing (STARCREST-160): Mistfall Valley audio can NEVER play on other maps
      let deployPool = this.lines.filter(
        (l) => l.category === 'deploy' && l.mapId === this.activeMapId
      );
      if (deployPool.length === 0) {
        deployPool = FALLBACK_LINES.filter(
          (l) => l.category === 'deploy' && l.mapId === this.activeMapId
        );
      }
      pool = narrowByPersonaAndGender(deployPool);
    } else {
      const catLines = this.lines.filter((l) => l.category === category);
      pool = narrowByPersonaAndGender(catLines);
      if (pool.length === 0) {
        pool = narrowByPersonaAndGender(FALLBACK_LINES.filter((l) => l.category === category));
      }
    }
    if (pool.length === 0) return null;
    const key = category === 'deploy' ? `${category}:${this.activeMapId}:${persona}` : `${category}:${persona}`;
    const idx = this.rrCounters.get(key) ?? 0;
    this.rrCounters.set(key, (idx + 1) % pool.length);
    const chosen = pool[idx % pool.length];
    if (category === 'deploy' && this.activeMapId !== 'mistfall_valley' && chosen.text.includes('Mistfall Valley')) {
      return { ...chosen, text: chosen.text.replace(/Mistfall Valley/g, this.activeMapName) };
    }
    return chosen;
  }

  request(req: VoiceRequest): ActiveVoicePlayback | null {
    // Strictly friendly-team radio only: never broadcast enemy bot chatter
    const effectiveLocalTeam = req.localTeam ?? this.localTeam;
    if (!req.isPlayer && effectiveLocalTeam && req.team !== effectiveLocalTeam) {
      return null;
    }

    const priority = CATEGORY_PRIORITY[req.category] ?? 2;
    const isPlayerQuickComm = (Boolean(req.isPlayer) || req.role === 'player') && req.category === 'quick_comms';
    const isCritical = priority === 0;

    if (!isPlayerQuickComm) {
      const catCd = this.categoryCooldownUntil.get(req.category) ?? 0;
      if (this.now < catCd) return null;

      if (isCritical) {
        if (this.now < this.criticalCooldownUntil) return null;
        if (this.active && this.active.priority === 0) {
          if (this.active.elapsed < Math.min(0.8, this.active.duration * 0.5)) return null;
        }
      } else {
        if (this.now < this.globalCooldownUntil) return null;
        const actorCd = this.actorCooldownUntil.get(req.actorId) ?? 0;
        if (this.now < actorCd) return null;
        if (this.active && this.active.priority <= priority) return null;
      }
    }

    const persona = isVoicePersona(req.voicePersona)
      ? req.voicePersona
      : resolveVoicePersona(req.actorName);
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
    if (!isPlayerQuickComm) {
      this.criticalCooldownUntil = this.now + CRITICAL_VOICE_COOLDOWN_SEC;
      this.globalCooldownUntil = this.now + GLOBAL_VOICE_COOLDOWN_SEC;
      this.actorCooldownUntil.set(req.actorId, this.now + ACTOR_VOICE_COOLDOWN_SEC);
      const catSpan = CATEGORY_COOLDOWN_SEC[req.category] ?? 12.0;
      if (catSpan > 0) {
        this.categoryCooldownUntil.set(req.category, this.now + catSpan);
      }
    }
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

export class VoiceCommsEngine {
  readonly director: VoiceDirector;
  private readonly sound: SoundEngine;
  private readonly baseUrl: string;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly rawBuffers = new Map<string, ArrayBuffer>();
  private readonly pendingLoads = new Set<string>();
  private readonly pendingFetchPromises = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly pendingDecodePromises = new Map<string, Promise<AudioBuffer | null>>();
  private readonly lastDeathScreamAt = new Map<string, number>();
  private readonly deathScreamRr = new Map<VoicePersona, number>();
  private screamClockSec = 0;
  private lastDeathScreamId: string | null = null;
  private lastDeathScreamPersona: VoicePersona | null = null;
  private deathScreamCount = 0;
  private manifestLoaded = false;
  private manifestLoading = false;
  private decodeRequested = false;

  constructor(sound: SoundEngine) {
    this.sound = sound;
    const rawBase = import.meta.env.BASE_URL ?? '/';
    this.baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
    this.director = new VoiceDirector();
  }

  setLocalTeam(team: Team | null): void {
    this.director.setLocalTeam(team);
  }

  setActiveMap(mapId: MapId, mapName: string): void {
    this.director.setActiveMap(mapId, mapName);
    if (this.manifestLoaded) {
      const lines = this.director.getLines();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.category === 'deploy' && line.mapId === mapId) {
          this.fetchRawEntry(line);
        }
      }
    }
  }

  prefetch(): void {
    if (this.manifestLoaded || this.manifestLoading || typeof fetch !== 'function') return;
    this.manifestLoading = true;
    fetch(`${this.baseUrl}audio/voices/manifest.json`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: VoiceManifest | null) => {
        if (data && Array.isArray(data.lines) && data.lines.length > 0) {
          this.director.setLines(data.lines);
          this.manifestLoaded = true;
          const activeMapId = this.director.getActiveMapId();
          for (const line of data.lines) {
            if (
              line.category === 'death_scream' ||
              line.category === 'quick_comms' ||
              (line.category === 'deploy' && (!line.mapId || line.mapId === activeMapId)) ||
              line.category === 'flag_grab' ||
              line.category === 'gen_down'
            ) {
              this.fetchRawEntry(line);
            }
          }
          if (this.decodeRequested) {
            this.ensureLoaded();
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        this.manifestLoading = false;
      });
  }

  private fetchRawBuffer(entry: VoiceManifestEntry): Promise<ArrayBuffer | null> {
    const existingRaw = this.rawBuffers.get(entry.id);
    if (existingRaw) return Promise.resolve(existingRaw);

    const inFlight = this.pendingFetchPromises.get(entry.id);
    if (inFlight) return inFlight;

    if (typeof fetch !== 'function') return Promise.resolve(null);

    this.pendingLoads.add(entry.id);
    let promise!: Promise<ArrayBuffer | null>;
    promise = (async (): Promise<ArrayBuffer | null> => {
      try {
        const res = await fetch(`${this.baseUrl}${entry.file}`);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        this.rawBuffers.set(entry.id, arr);
        return arr;
      } catch {
        return null;
      } finally {
        if (this.pendingFetchPromises.get(entry.id) === promise) {
          this.pendingFetchPromises.delete(entry.id);
        }
        if (!this.pendingDecodePromises.has(entry.id)) {
          this.pendingLoads.delete(entry.id);
        }
      }
    })();

    this.pendingFetchPromises.set(entry.id, promise);
    return promise;
  }

  private fetchRawEntry(entry: VoiceManifestEntry): void {
    if (this.buffers.has(entry.id) || this.rawBuffers.has(entry.id)) {
      return;
    }
    void this.fetchRawBuffer(entry).then((arr) => {
      if (arr && this.decodeRequested) {
        void this.loadAndDecodeEntry(entry);
      }
    });
  }

  ensureLoaded(): void {
    this.decodeRequested = true;
    if (!this.manifestLoaded) {
      this.prefetch();
    }
    const lines = this.director.getLines();
    // Tier-1 priority: decode death_scream & quick_comms first for immediate impact/VGS response
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].category === 'death_scream' || lines[i].category === 'quick_comms') {
        void this.loadAndDecodeEntry(lines[i]);
      }
    }
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].category !== 'death_scream' && lines[i].category !== 'quick_comms') {
        void this.loadAndDecodeEntry(lines[i]);
      }
    }
  }

  private loadAndDecodeEntry(entry: VoiceManifestEntry): Promise<AudioBuffer | null> {
    const existingBuf = this.buffers.get(entry.id);
    if (existingBuf) return Promise.resolve(existingBuf);

    const existingPromise = this.pendingDecodePromises.get(entry.id);
    if (existingPromise) return existingPromise;

    const raw = this.rawBuffers.get(entry.id);
    let promise: Promise<AudioBuffer | null>;
    if (raw) {
      promise = (async (): Promise<AudioBuffer | null> => {
        try {
          const buf = await this.sound.decodeVoiceArrayBuffer(raw.slice(0));
          if (buf) {
            this.buffers.set(entry.id, buf);
            this.rawBuffers.delete(entry.id);
          }
          return buf;
        } catch {
          return null;
        }
      })();
    } else if (typeof fetch === 'function') {
      promise = (async (): Promise<AudioBuffer | null> => {
        try {
          const arr = await this.fetchRawBuffer(entry);
          if (!arr) return null;
          const buf = await this.sound.decodeVoiceArrayBuffer(arr.slice(0));
          if (buf) {
            this.buffers.set(entry.id, buf);
            this.rawBuffers.delete(entry.id);
          }
          return buf;
        } catch {
          return null;
        }
      })();
    } else {
      return Promise.resolve(null);
    }

    this.pendingLoads.add(entry.id);
    this.pendingDecodePromises.set(entry.id, promise);
    void promise.finally(() => {
      if (this.pendingDecodePromises.get(entry.id) === promise) {
        this.pendingDecodePromises.delete(entry.id);
      }
      this.pendingLoads.delete(entry.id);
    });
    return promise;
  }

  private pickDeathScreamEntry(persona: VoicePersona): VoiceManifestEntry | null {
    const lines = this.director.getLines();
    let pool = lines.filter((l) => l.category === 'death_scream' && l.persona === persona);
    if (pool.length === 0) {
      pool = FALLBACK_LINES.filter((l) => l.category === 'death_scream' && l.persona === persona);
    }
    if (pool.length === 0) {
      pool = FALLBACK_LINES.filter((l) => l.category === 'death_scream');
    }
    if (pool.length === 0) return null;
    const idx = this.deathScreamRr.get(persona) ?? 0;
    this.deathScreamRr.set(persona, (idx + 1) % pool.length);
    return pool[idx % pool.length];
  }

  /**
   * Dedicated polyphonic 1P + 3D spatial Tribes-style death scream trigger (STARCREST-142).
   * Bypasses VoiceDirector radio cooldowns and friendly-only filters so every local, ally,
   * and enemy death within 115m delivers an immediate persona-matched vocal cry.
   */
  triggerDeathScream(req: DeathScreamRequest, listenerPos: Vec3): VoiceManifestEntry | null {
    const actorKey = req.actorId || (req.isLocal ? '__local__' : '__unknown__');
    const lastAt = this.lastDeathScreamAt.get(actorKey);
    if (lastAt !== undefined && this.screamClockSec - lastAt < DEATH_SCREAM_DEDUPE_SEC) {
      return null;
    }

    if (!req.isLocal) {
      if (
        !Number.isFinite(req.pos.x) ||
        !Number.isFinite(req.pos.y) ||
        !Number.isFinite(req.pos.z)
      ) {
        return null;
      }
      const dist = Math.hypot(
        req.pos.x - listenerPos.x,
        req.pos.y - listenerPos.y,
        req.pos.z - listenerPos.z
      );
      if (!Number.isFinite(dist) || dist > DEATH_SCREAM_MAX_DIST_M) {
        return null;
      }
    }

    const persona = sanitizeVoicePersona(req.persona);
    const entry = this.pickDeathScreamEntry(persona);
    if (!entry) return null;

    this.lastDeathScreamAt.set(actorKey, this.screamClockSec);
    this.lastDeathScreamId = entry.id;
    this.lastDeathScreamPersona = persona;
    this.deathScreamCount++;
    this.ensureLoaded();

    const playOpts = {
      pos: { x: req.pos.x, y: req.pos.y, z: req.pos.z },
      vel: req.vel ? { x: req.vel.x, y: req.vel.y, z: req.vel.z } : undefined,
      isLocal: req.isLocal,
    };

    const buf = this.buffers.get(entry.id);
    if (buf) {
      this.sound.playDeathScreamBuffer(buf, playOpts);
    } else {
      const triggeredAtMs = Date.now();
      this.loadAndDecodeEntry(entry).then(
        (decoded) => {
          if (Date.now() - triggeredAtMs > DEATH_SCREAM_MAX_DECODE_STALE_MS) {
            return;
          }
          if (decoded) {
            this.sound.playDeathScreamBuffer(decoded, playOpts);
          } else {
            this.sound.playDeathScreamFallback(persona, playOpts.pos, playOpts.isLocal);
          }
        },
        () => {
          if (Date.now() - triggeredAtMs <= DEATH_SCREAM_MAX_DECODE_STALE_MS) {
            this.sound.playDeathScreamFallback(persona, playOpts.pos, playOpts.isLocal);
          }
        }
      );
    }

    return entry;
  }

  /**
   * Auditions either the persona's `"I have the flag—cover me!"` VGS callout or a matching death scream
   * cleanly from the Lobby or Pause screen (even while gameplay is paused).
   */
  async previewPersona(
    personaInput: VoicePersona,
    kind: 'callout' | 'scream' = 'callout'
  ): Promise<boolean> {
    const persona = sanitizeVoicePersona(personaInput);
    if (typeof this.sound.unlockAsync === 'function') {
      await this.sound.unlockAsync();
    } else if (typeof this.sound.unlock === 'function') {
      this.sound.unlock();
    }
    this.ensureLoaded();

    let entry: VoiceManifestEntry | null = null;
    if (kind === 'scream') {
      entry = this.pickDeathScreamEntry(persona);
    } else {
      const primaryId = persona === 'vanguard_f' ? 'quick_comms_02' : `quick_comms_${persona}_02`;
      const altId = persona === 'vanguard_f' ? 'quick_comms_01' : `quick_comms_${persona}_01`;
      const liveLines = this.director.getLines();
      entry =
        liveLines.find((l) => l.id === primaryId) ??
        liveLines.find((l) => l.id === altId) ??
        liveLines.find((l) => l.category === 'quick_comms' && l.persona === persona) ??
        FALLBACK_LINES.find((l) => l.id === primaryId) ??
        FALLBACK_LINES.find((l) => l.id === altId) ??
        null;
    }
    if (!entry) return false;

    const decoded = this.buffers.get(entry.id) ?? (await this.loadAndDecodeEntry(entry));
    if (decoded) {
      return this.sound.playVoicePreviewBuffer(decoded, kind === 'scream' ? 0.92 : 0.88);
    }
    if (kind === 'scream') {
      return this.sound.playDeathScreamFallback(persona, { x: 0, y: 0, z: 0 }, true, true);
    }
    return false;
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
      radioMix:
        req.isPlayer || req.role === 'player' || playback.priority <= 1 || dist >= SPATIAL_VOICE_RANGE_M
          ? 1.0
          : 0.45,
      durationSec: playback.duration,
    };

    const playIfCurrent = (buffer: AudioBuffer): void => {
      if (this.director.getActivePlayback() !== playback) return;
      const ctx =
        typeof this.sound.getAudioContext === 'function' ? this.sound.getAudioContext() : null;
      if (ctx && ctx.state === 'suspended' && typeof this.sound.unlockAsync === 'function') {
        void this.sound.unlockAsync().then((running) => {
          if (running && this.director.getActivePlayback() === playback) {
            this.sound.playVoiceBuffer(buffer, playOpts);
          }
        });
        return;
      }
      this.sound.playVoiceBuffer(buffer, playOpts);
    };

    if (buf) {
      playIfCurrent(buf);
    } else {
      this.loadAndDecodeEntry(playback.entry).then(
        (decoded) => {
          if (!decoded) {
            if (this.director.getActivePlayback() === playback) {
              this.sound.playFlagCue('comms');
            }
            return;
          }
          playIfCurrent(decoded);
        },
        () => {
          if (this.director.getActivePlayback() === playback) {
            this.sound.playFlagCue('comms');
          }
        }
      );
    }

    return playback;
  }

  getLoadedStats(): VoiceLoadedStats {
    const lines = this.director.getLines();
    let quickCommsTotal = 0;
    let quickCommsDecoded = 0;
    let deathScreamsTotal = 0;
    let deathScreamsDecoded = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].category === 'quick_comms') {
        quickCommsTotal++;
        if (this.buffers.has(lines[i].id)) {
          quickCommsDecoded++;
        }
      } else if (lines[i].category === 'death_scream') {
        deathScreamsTotal++;
        if (this.buffers.has(lines[i].id)) {
          deathScreamsDecoded++;
        }
      }
    }
    return {
      decodedCount: this.buffers.size,
      quickCommsDecoded,
      quickCommsTotal,
      deathScreamsDecoded,
      deathScreamsTotal,
      lastDeathScreamId: this.lastDeathScreamId,
      lastDeathScreamPersona: this.lastDeathScreamPersona,
      deathScreamCount: this.deathScreamCount,
    };
  }

  step(dt: number): void {
    if (dt > 0) {
      this.screamClockSec += dt;
    }
    this.director.step(dt);
  }

  reset(): void {
    this.director.reset();
    this.screamClockSec = 0;
    this.lastDeathScreamId = null;
    this.lastDeathScreamPersona = null;
    this.deathScreamCount = 0;
    this.lastDeathScreamAt.clear();
    this.sound.stopActiveVoice();
    this.sound.stopAllDeathScreams();
  }

  getActorVoicePulse(actorId: string): number {
    return this.director.getActorVoicePulse(actorId);
  }

  getActiveCommState(): ActiveCommState | null {
    return this.director.getActiveCommState();
  }

  dispose(): void {
    this.sound.stopActiveVoice();
    this.sound.stopAllDeathScreams();
    this.sound.stopPreviewVoice();
    this.buffers.clear();
    this.rawBuffers.clear();
    this.pendingLoads.clear();
    this.pendingDecodePromises.clear();
    this.lastDeathScreamAt.clear();
  }
}
