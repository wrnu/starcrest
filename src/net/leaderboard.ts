import { isMapId, MAPS } from '../game/maps';
import { computeTimeTrialMedal } from '../game/modes';
import {
  sampleGhostRun,
  validateStoredGhost,
  type TimeTrialGhostRun,
} from '../game/timeTrialGhost';
import type { GameModeId, MapId } from '../game/types';

export type LeaderboardBackend = 'd1' | 'local';

export type CareerSortMetric = 'bluePlates' | 'caps' | 'kills' | 'wins' | 'topSpeedMs';

export const CAREER_SORT_METRICS: readonly CareerSortMetric[] = [
  'bluePlates',
  'caps',
  'kills',
  'wins',
  'topSpeedMs',
];

export const VALID_LEADERBOARD_MODES: ReadonlySet<GameModeId> = new Set([
  'ctf',
  'rabbit',
  'cnh',
  'dnd',
  'dm',
  'time_trial',
]);

export const LEADERBOARD_LIMITS = {
  defaultLimit: 25,
  minLimit: 1,
  maxLimit: 50,
  maxTimeTrialBodyBytes: 64 * 1024,
  maxStatsBodyBytes: 8 * 1024,
  maxGhostJsonBytes: 48 * 1024,
  minTimeTrialSec: 12.0,
  maxTimeTrialSec: 600.0,
  minSplitDeltaSec: 0.2,
  maxSplitEndDriftSec: 0.25,
  minPeakSpeedMs: 5,
  maxPeakSpeedMs: 140,
  minAvgSpeedMs: 3,
  gateProximityMarginM: 18,
  maxGhostStepSpeedMs: 165,
  timeTrialCooldownMs: 3_000,
  statsCooldownMs: 5_000,
  readRateWindowMs: 60_000,
  readRateMax: 60,
  writeRateWindowMs: 60_000,
  writeRateMax: 10,
  minCombatDurationSec: 10,
  minTimeTrialDurationSec: 5,
  maxDurationSec: 3600,
  maxKills: 120,
  maxDeaths: 120,
  maxCaps: 25,
  maxFlagReturns: 40,
  maxBluePlates: 60,
  maxMidairHits: 120,
  maxGenKills: 20,
  maxScore: 5000,
  maxTopSpeedMs: 140,
} as const;

export type TimeTrialMedal = 'gold' | 'silver' | 'bronze' | 'none';

export interface TimeTrialLeaderboardEntry {
  rank: number;
  playerId: string;
  callsign: string;
  mapId: MapId;
  elapsedSec: number;
  medal: TimeTrialMedal;
  peakSpeedMs: number;
  avgSpeedMs: number;
  achievedAt: number;
  hasGhost: boolean;
}

export interface CareerLeaderboardEntry {
  rank: number;
  playerId: string;
  callsign: string;
  matchesPlayed: number;
  wins: number;
  kills: number;
  deaths: number;
  caps: number;
  flagReturns: number;
  bluePlates: number;
  midairHits: number;
  genKills: number;
  topSpeedMs: number;
  totalScore: number;
  updatedAt: number;
}

export interface TimeTrialLeaderboardResponse {
  mapId: MapId;
  backend: LeaderboardBackend;
  totalEntries: number;
  worldRecord: TimeTrialLeaderboardEntry | null;
  entries: TimeTrialLeaderboardEntry[];
}

export interface TimeTrialGhostResponse {
  mapId: MapId;
  rank: number;
  playerId: string;
  callsign: string;
  elapsedSec: number;
  medal: TimeTrialMedal;
  peakSpeedMs: number;
  avgSpeedMs: number;
  achievedAt: number;
  ghost: TimeTrialGhostRun;
}

export interface TimeTrialSubmitPayload {
  playerId: string;
  playerToken: string;
  callsign: string;
  mapId: MapId;
  elapsedSec: number;
  peakSpeedMs: number;
  avgSpeedMs: number;
  splitTimes: number[];
  ghost: TimeTrialGhostRun;
}

export interface TimeTrialSubmitResponse {
  ok: true;
  backend: LeaderboardBackend;
  isNewPersonalBest: boolean;
  isNewWorldRecord: boolean;
  rank: number;
  totalEntries: number;
  entry: TimeTrialLeaderboardEntry;
  previousBestSec: number | null;
}

export interface CareerLeaderboardResponse {
  sort: CareerSortMetric;
  backend: LeaderboardBackend;
  totalPlayers: number;
  entries: CareerLeaderboardEntry[];
}

export interface CareerStatsSubmitPayload {
  matchId: string;
  playerId: string;
  playerToken: string;
  callsign: string;
  mapId: MapId;
  mode: GameModeId;
  source: 'solo' | 'multiplayer';
  durationSec: number;
  won: boolean;
  kills: number;
  deaths: number;
  caps: number;
  flagReturns: number;
  bluePlates: number;
  midairHits: number;
  genKills: number;
  topSpeedMs: number;
  score: number;
}

export interface CareerStatsSubmitResponse {
  ok: true;
  backend: LeaderboardBackend;
  duplicate: boolean;
  profile: CareerLeaderboardEntry;
}

export interface MyLeaderboardProfileResponse {
  backend: LeaderboardBackend;
  profile: CareerLeaderboardEntry | null;
  timeTrials: Partial<Record<MapId, TimeTrialLeaderboardEntry>>;
}

export interface ValidatedTimeTrialSubmission {
  playerId: string;
  playerToken: string;
  callsign: string;
  mapId: MapId;
  elapsedSec: number;
  medal: TimeTrialMedal;
  peakSpeedMs: number;
  avgSpeedMs: number;
  splitTimes: number[];
  ghost: TimeTrialGhostRun;
  ghostJson: string;
  splitTimesJson: string;
}

export interface ValidatedCareerStatsSubmission {
  matchId: string;
  playerId: string;
  playerToken: string;
  callsign: string;
  mapId: MapId;
  mode: GameModeId;
  source: 'solo' | 'multiplayer';
  durationSec: number;
  won: boolean;
  kills: number;
  deaths: number;
  caps: number;
  flagReturns: number;
  bluePlates: number;
  midairHits: number;
  genKills: number;
  topSpeedMs: number;
  score: number;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string };

const PLAYER_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const PLAYER_TOKEN_RE = /^[A-Za-z0-9_-]{24,128}$/;
const MATCH_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const GHOST_STRIDE = 6;
const GATE_SAMPLE_OFFSETS = [-0.15, 0, 0.15] as const;

export function isCareerSortMetric(v: unknown): v is CareerSortMetric {
  return (
    v === 'bluePlates' ||
    v === 'caps' ||
    v === 'kills' ||
    v === 'wins' ||
    v === 'topSpeedMs'
  );
}

export function isValidPlayerId(v: unknown): v is string {
  return typeof v === 'string' && PLAYER_ID_RE.test(v);
}

export function isValidPlayerToken(v: unknown): v is string {
  return typeof v === 'string' && PLAYER_TOKEN_RE.test(v);
}

export function isValidMatchId(v: unknown): v is string {
  return typeof v === 'string' && MATCH_ID_RE.test(v);
}

export function sanitizeLeaderboardCallsign(raw: unknown): string {
  if (typeof raw !== 'string') return 'Pilot';
  const cleaned = raw.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 20);
  return cleaned.length > 0 ? cleaned : 'Pilot';
}

export function clampLeaderboardLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return LEADERBOARD_LIMITS.defaultLimit;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return LEADERBOARD_LIMITS.defaultLimit;
  const i = Math.floor(n);
  if (i < LEADERBOARD_LIMITS.minLimit) return LEADERBOARD_LIMITS.minLimit;
  if (i > LEADERBOARD_LIMITS.maxLimit) return LEADERBOARD_LIMITS.maxLimit;
  return i;
}

export async function hashPlayerTokenHex(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const webCrypto = (
    globalThis as unknown as {
      crypto: { subtle: { digest(alg: string, data: Uint8Array): Promise<ArrayBuffer> } };
    }
  ).crypto;
  const digest = await webCrypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function constantTimeHexEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function roundTo(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function checkIntegerBound(
  raw: unknown,
  field: string,
  min: number,
  max: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    return { ok: false, error: `${field} must be an integer between ${min} and ${max}.` };
  }
  return { ok: true, value: raw };
}

export function validateTimeTrialSubmission(
  raw: unknown
): ValidationResult<ValidatedTimeTrialSubmission> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;

  if (!isValidPlayerId(obj.playerId)) {
    return { ok: false, status: 400, error: 'Invalid playerId format.' };
  }
  if (!isValidPlayerToken(obj.playerToken)) {
    return { ok: false, status: 400, error: 'Invalid playerToken format.' };
  }
  const callsign = sanitizeLeaderboardCallsign(obj.callsign);

  if (!isMapId(obj.mapId)) {
    return { ok: false, status: 400, error: 'Invalid mapId.' };
  }
  const map = MAPS[obj.mapId];

  const elapsedSecRaw = obj.elapsedSec;
  if (
    typeof elapsedSecRaw !== 'number' ||
    !Number.isFinite(elapsedSecRaw) ||
    elapsedSecRaw < LEADERBOARD_LIMITS.minTimeTrialSec ||
    elapsedSecRaw > LEADERBOARD_LIMITS.maxTimeTrialSec
  ) {
    return {
      ok: false,
      status: 400,
      error: `elapsedSec must be between ${LEADERBOARD_LIMITS.minTimeTrialSec} and ${LEADERBOARD_LIMITS.maxTimeTrialSec}.`,
    };
  }
  const elapsedSec = roundTo(elapsedSecRaw, 3);

  const peakSpeedRaw = obj.peakSpeedMs;
  if (
    typeof peakSpeedRaw !== 'number' ||
    !Number.isFinite(peakSpeedRaw) ||
    peakSpeedRaw < LEADERBOARD_LIMITS.minPeakSpeedMs ||
    peakSpeedRaw > LEADERBOARD_LIMITS.maxPeakSpeedMs
  ) {
    return {
      ok: false,
      status: 400,
      error: `peakSpeedMs must be between ${LEADERBOARD_LIMITS.minPeakSpeedMs} and ${LEADERBOARD_LIMITS.maxPeakSpeedMs}.`,
    };
  }
  const peakSpeedMs = roundTo(peakSpeedRaw, 2);

  const avgSpeedRaw = obj.avgSpeedMs;
  if (
    typeof avgSpeedRaw !== 'number' ||
    !Number.isFinite(avgSpeedRaw) ||
    avgSpeedRaw < LEADERBOARD_LIMITS.minAvgSpeedMs ||
    avgSpeedRaw > peakSpeedMs + 0.5
  ) {
    return {
      ok: false,
      status: 400,
      error: `avgSpeedMs must be between ${LEADERBOARD_LIMITS.minAvgSpeedMs} and peakSpeedMs.`,
    };
  }
  const avgSpeedMs = roundTo(avgSpeedRaw, 2);

  const gateCount = map.skiGates.length;
  if (!Array.isArray(obj.splitTimes) || obj.splitTimes.length !== gateCount) {
    return {
      ok: false,
      status: 400,
      error: `splitTimes must contain exactly ${gateCount} gate splits.`,
    };
  }
  const splitTimes: number[] = [];
  for (let i = 0; i < gateCount; i++) {
    const val = obj.splitTimes[i];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      return { ok: false, status: 400, error: `Invalid splitTimes[${i}].` };
    }
    const rounded = roundTo(val, 3);
    if (i === 0 && rounded !== 0) {
      return { ok: false, status: 400, error: 'splitTimes[0] must be 0.' };
    }
    if (i > 0 && rounded - splitTimes[i - 1] < LEADERBOARD_LIMITS.minSplitDeltaSec) {
      return {
        ok: false,
        status: 400,
        error: `splitTimes[${i}] must be at least ${LEADERBOARD_LIMITS.minSplitDeltaSec}s after splitTimes[${i - 1}].`,
      };
    }
    splitTimes.push(rounded);
  }
  if (Math.abs(splitTimes[gateCount - 1] - elapsedSec) > LEADERBOARD_LIMITS.maxSplitEndDriftSec) {
    return {
      ok: false,
      status: 400,
      error: 'Final split time does not match elapsedSec.',
    };
  }

  const validGhost = validateStoredGhost(obj.ghost, obj.mapId);
  if (!validGhost) {
    return { ok: false, status: 400, error: 'Invalid or corrupt ghost run payload.' };
  }
  if (Math.abs(validGhost.elapsedSec - elapsedSec) > LEADERBOARD_LIMITS.maxSplitEndDriftSec) {
    return { ok: false, status: 400, error: 'Ghost elapsedSec does not match submission elapsedSec.' };
  }

  // Normalize ghost metadata for storage
  const normalizedGhost: TimeTrialGhostRun = {
    version: 1,
    mapId: obj.mapId,
    source: 'pb',
    elapsedSec,
    splitTimes,
    packed: validGhost.packed,
  };

  const ghostJson = JSON.stringify(normalizedGhost);
  if (utf8ByteLength(ghostJson) > LEADERBOARD_LIMITS.maxGhostJsonBytes) {
    return { ok: false, status: 413, error: 'Ghost payload exceeds 48 KiB limit.' };
  }

  // Anti-teleport step speed check & monotonic sample timestamps
  const packed = normalizedGhost.packed;
  const sampleCount = packed.length / GHOST_STRIDE;
  let prevT = packed[0] / 100;
  let prevX = packed[1] / 10;
  let prevY = packed[2] / 10;
  let prevZ = packed[3] / 10;
  if (prevT < 0 || prevT > 0.5) {
    return { ok: false, status: 400, error: 'Ghost trajectory must start near t=0.' };
  }
  for (let i = 1; i < sampleCount; i++) {
    const base = i * GHOST_STRIDE;
    const t = packed[base] / 100;
    const x = packed[base + 1] / 10;
    const y = packed[base + 2] / 10;
    const z = packed[base + 3] / 10;
    if (t < prevT - 1e-4) {
      return { ok: false, status: 400, error: 'Ghost sample timestamps must be monotonic.' };
    }
    const dt = Math.max(t - prevT, 0.05);
    const dist = Math.hypot(x - prevX, y - prevY, z - prevZ);
    if (dist / dt > LEADERBOARD_LIMITS.maxGhostStepSpeedMs) {
      return {
        ok: false,
        status: 400,
        error: 'Ghost trajectory failed physical speed verification (teleport detected).',
      };
    }
    prevT = t;
    prevX = x;
    prevY = y;
    prevZ = z;
  }

  // Physical 10-gate proximity check
  for (let i = 0; i < gateCount; i++) {
    const gate = map.skiGates[i];
    const maxDist = gate.radius + LEADERBOARD_LIMITS.gateProximityMarginM;
    let minGateDist = Infinity;
    for (const offset of GATE_SAMPLE_OFFSETS) {
      const sample = sampleGhostRun(normalizedGhost, Math.max(0, splitTimes[i] + offset));
      if (!sample) continue;
      const d = Math.hypot(
        sample.x - gate.pos.x,
        sample.y - gate.pos.y,
        sample.z - gate.pos.z
      );
      if (d < minGateDist) minGateDist = d;
    }
    if (!Number.isFinite(minGateDist) || minGateDist > maxDist) {
      return {
        ok: false,
        status: 400,
        error: `Ghost trajectory missed ski gate ${i + 1}.`,
      };
    }
  }

  const medal = computeTimeTrialMedal(elapsedSec, map.timeTrialParSec);

  return {
    ok: true,
    value: {
      playerId: obj.playerId,
      playerToken: obj.playerToken,
      callsign,
      mapId: obj.mapId,
      elapsedSec,
      medal,
      peakSpeedMs,
      avgSpeedMs,
      splitTimes,
      ghost: normalizedGhost,
      ghostJson,
      splitTimesJson: JSON.stringify(splitTimes),
    },
  };
}

export function validateCareerStatsSubmission(
  raw: unknown
): ValidationResult<ValidatedCareerStatsSubmission> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;

  if (!isValidMatchId(obj.matchId)) {
    return { ok: false, status: 400, error: 'Invalid matchId format.' };
  }
  if (!isValidPlayerId(obj.playerId)) {
    return { ok: false, status: 400, error: 'Invalid playerId format.' };
  }
  if (!isValidPlayerToken(obj.playerToken)) {
    return { ok: false, status: 400, error: 'Invalid playerToken format.' };
  }
  const callsign = sanitizeLeaderboardCallsign(obj.callsign);

  if (!isMapId(obj.mapId)) {
    return { ok: false, status: 400, error: 'Invalid mapId.' };
  }
  if (typeof obj.mode !== 'string' || !VALID_LEADERBOARD_MODES.has(obj.mode as GameModeId)) {
    return { ok: false, status: 400, error: 'Invalid mode.' };
  }
  const mode = obj.mode as GameModeId;

  if (obj.source !== 'solo' && obj.source !== 'multiplayer') {
    return { ok: false, status: 400, error: 'source must be "solo" or "multiplayer".' };
  }

  const minDur =
    mode === 'time_trial'
      ? LEADERBOARD_LIMITS.minTimeTrialDurationSec
      : LEADERBOARD_LIMITS.minCombatDurationSec;
  if (
    typeof obj.durationSec !== 'number' ||
    !Number.isFinite(obj.durationSec) ||
    obj.durationSec < minDur ||
    obj.durationSec > LEADERBOARD_LIMITS.maxDurationSec
  ) {
    return {
      ok: false,
      status: 400,
      error: `durationSec must be between ${minDur} and ${LEADERBOARD_LIMITS.maxDurationSec}.`,
    };
  }

  if (typeof obj.won !== 'boolean') {
    return { ok: false, status: 400, error: 'won must be a boolean.' };
  }

  const kills = checkIntegerBound(obj.kills, 'kills', 0, LEADERBOARD_LIMITS.maxKills);
  if (!kills.ok) return { ok: false, status: 400, error: kills.error };
  const deaths = checkIntegerBound(obj.deaths, 'deaths', 0, LEADERBOARD_LIMITS.maxDeaths);
  if (!deaths.ok) return { ok: false, status: 400, error: deaths.error };
  const caps = checkIntegerBound(obj.caps, 'caps', 0, LEADERBOARD_LIMITS.maxCaps);
  if (!caps.ok) return { ok: false, status: 400, error: caps.error };
  const flagReturns = checkIntegerBound(
    obj.flagReturns,
    'flagReturns',
    0,
    LEADERBOARD_LIMITS.maxFlagReturns
  );
  if (!flagReturns.ok) return { ok: false, status: 400, error: flagReturns.error };
  const bluePlates = checkIntegerBound(
    obj.bluePlates,
    'bluePlates',
    0,
    LEADERBOARD_LIMITS.maxBluePlates
  );
  if (!bluePlates.ok) return { ok: false, status: 400, error: bluePlates.error };
  const midairHits = checkIntegerBound(
    obj.midairHits,
    'midairHits',
    0,
    LEADERBOARD_LIMITS.maxMidairHits
  );
  if (!midairHits.ok) return { ok: false, status: 400, error: midairHits.error };
  const genKills = checkIntegerBound(obj.genKills, 'genKills', 0, LEADERBOARD_LIMITS.maxGenKills);
  if (!genKills.ok) return { ok: false, status: 400, error: genKills.error };
  const score = checkIntegerBound(obj.score, 'score', 0, LEADERBOARD_LIMITS.maxScore);
  if (!score.ok) return { ok: false, status: 400, error: score.error };

  if (bluePlates.value > midairHits.value) {
    return { ok: false, status: 400, error: 'bluePlates cannot exceed midairHits.' };
  }

  if (
    typeof obj.topSpeedMs !== 'number' ||
    !Number.isFinite(obj.topSpeedMs) ||
    obj.topSpeedMs < 0 ||
    obj.topSpeedMs > LEADERBOARD_LIMITS.maxTopSpeedMs
  ) {
    return {
      ok: false,
      status: 400,
      error: `topSpeedMs must be between 0 and ${LEADERBOARD_LIMITS.maxTopSpeedMs}.`,
    };
  }

  return {
    ok: true,
    value: {
      matchId: obj.matchId,
      playerId: obj.playerId,
      playerToken: obj.playerToken,
      callsign,
      mapId: obj.mapId,
      mode,
      source: obj.source,
      durationSec: roundTo(obj.durationSec, 2),
      won: obj.won,
      kills: kills.value,
      deaths: deaths.value,
      caps: caps.value,
      flagReturns: flagReturns.value,
      bluePlates: bluePlates.value,
      midairHits: midairHits.value,
      genKills: genKills.value,
      topSpeedMs: roundTo(obj.topSpeedMs, 2),
      score: score.value,
    },
  };
}
