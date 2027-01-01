import {
  saveCachedWrGhost,
  type TimeTrialGhostRun,
} from '../game/timeTrialGhost';
import type { MapId } from '../game/types';
import {
  isValidPlayerId,
  isValidPlayerToken,
  type CareerLeaderboardEntry,
  type CareerLeaderboardResponse,
  type CareerSortMetric,
  type CareerStatsSubmitPayload,
  type CareerStatsSubmitResponse,
  type MyLeaderboardProfileResponse,
  type TimeTrialGhostResponse,
  type TimeTrialLeaderboardResponse,
  type TimeTrialSubmitPayload,
  type TimeTrialSubmitResponse,
} from './leaderboard';

export const PLAYER_ID_STORAGE_KEY = 'starcrest_player_id_v1';
export const PLAYER_SECRET_STORAGE_KEY = 'starcrest_player_secret_v1';
export const CAREER_CACHE_STORAGE_KEY = 'starcrest_career_cache_v1';
export const GHOST_PREF_STORAGE_KEY = 'starcrest_tt_ghost_pref_v1';

export interface PlayerIdentity {
  playerId: string;
  playerToken: string;
}

export interface LocalCareerCache {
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

export type LeaderboardApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; offline: boolean };

function randomTokenHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

let memoryIdentity: PlayerIdentity | null = null;

export function getOrCreatePlayerIdentity(): PlayerIdentity {
  if (memoryIdentity) return memoryIdentity;
  let storedId: string | null = null;
  let storedToken: string | null = null;
  try {
    storedId = window.localStorage.getItem(PLAYER_ID_STORAGE_KEY);
    storedToken = window.localStorage.getItem(PLAYER_SECRET_STORAGE_KEY);
  } catch {
    // storage unavailable
  }

  const playerId = isValidPlayerId(storedId) ? storedId : `p_${randomTokenHex(14)}`;
  const playerToken = isValidPlayerToken(storedToken) ? storedToken : `t_${randomTokenHex(24)}`;

  try {
    window.localStorage.setItem(PLAYER_ID_STORAGE_KEY, playerId);
    window.localStorage.setItem(PLAYER_SECRET_STORAGE_KEY, playerToken);
  } catch {
    // ignore storage quota errors
  }

  memoryIdentity = { playerId, playerToken };
  return memoryIdentity;
}

export function generateMatchId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  return `m_${Date.now().toString(36)}_${randomTokenHex(8)}`;
}

export function loadLocalCareerCache(): LocalCareerCache | null {
  try {
    const raw = window.localStorage.getItem(CAREER_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalCareerCache>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      playerId: typeof parsed.playerId === 'string' ? parsed.playerId : getOrCreatePlayerIdentity().playerId,
      callsign: typeof parsed.callsign === 'string' ? parsed.callsign : 'Pilot',
      matchesPlayed: Number(parsed.matchesPlayed) || 0,
      wins: Number(parsed.wins) || 0,
      kills: Number(parsed.kills) || 0,
      deaths: Number(parsed.deaths) || 0,
      caps: Number(parsed.caps) || 0,
      flagReturns: Number(parsed.flagReturns) || 0,
      bluePlates: Number(parsed.bluePlates) || 0,
      midairHits: Number(parsed.midairHits) || 0,
      genKills: Number(parsed.genKills) || 0,
      topSpeedMs: Number(parsed.topSpeedMs) || 0,
      totalScore: Number(parsed.totalScore) || 0,
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

export function saveLocalCareerCache(entry: CareerLeaderboardEntry | LocalCareerCache): void {
  const payload: LocalCareerCache = {
    playerId: entry.playerId,
    callsign: entry.callsign,
    matchesPlayed: entry.matchesPlayed,
    wins: entry.wins,
    kills: entry.kills,
    deaths: entry.deaths,
    caps: entry.caps,
    flagReturns: entry.flagReturns,
    bluePlates: entry.bluePlates,
    midairHits: entry.midairHits,
    genKills: entry.genKills,
    topSpeedMs: entry.topSpeedMs,
    totalScore: entry.totalScore,
    updatedAt: entry.updatedAt || Date.now(),
  };
  try {
    window.localStorage.setItem(CAREER_CACHE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

export function recordLocalCareerMatchDelta(
  callsign: string,
  delta: {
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
): LocalCareerCache {
  const identity = getOrCreatePlayerIdentity();
  const prev = loadLocalCareerCache();
  const next: LocalCareerCache = {
    playerId: identity.playerId,
    callsign,
    matchesPlayed: (prev?.matchesPlayed ?? 0) + 1,
    wins: (prev?.wins ?? 0) + (delta.won ? 1 : 0),
    kills: (prev?.kills ?? 0) + Math.max(0, Math.round(delta.kills)),
    deaths: (prev?.deaths ?? 0) + Math.max(0, Math.round(delta.deaths)),
    caps: (prev?.caps ?? 0) + Math.max(0, Math.round(delta.caps)),
    flagReturns: (prev?.flagReturns ?? 0) + Math.max(0, Math.round(delta.flagReturns)),
    bluePlates: (prev?.bluePlates ?? 0) + Math.max(0, Math.round(delta.bluePlates)),
    midairHits: (prev?.midairHits ?? 0) + Math.max(0, Math.round(delta.midairHits)),
    genKills: (prev?.genKills ?? 0) + Math.max(0, Math.round(delta.genKills)),
    topSpeedMs: Math.max(prev?.topSpeedMs ?? 0, Number.isFinite(delta.topSpeedMs) ? delta.topSpeedMs : 0),
    totalScore: (prev?.totalScore ?? 0) + Math.max(0, Math.round(delta.score)),
    updatedAt: Date.now(),
  };
  saveLocalCareerCache(next);
  return next;
}

export function downloadGhostRunJson(
  ghost: TimeTrialGhostRun,
  meta?: { callsign?: string; rank?: number; elapsedSec?: number }
): void {
  const safeCallsign = (meta?.callsign ?? ghost.holderCallsign ?? 'record')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20) || 'record';
  const elapsed = (meta?.elapsedSec ?? ghost.elapsedSec).toFixed(2).replace('.', '_');
  const filename = `starcrest-ghost-${ghost.mapId}-${safeCallsign}-${elapsed}s.json`;
  const blob = new Blob([JSON.stringify(ghost, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchLeaderboardJson<T>(
  url: string,
  init?: RequestInit
): Promise<LeaderboardApiResult<T>> {
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...init,
    });
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const msg =
        payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `Request failed (${res.status})`;
      return {
        ok: false,
        status: res.status,
        error: msg,
        offline: res.status === 503 || res.status >= 502,
      };
    }
    return { ok: true, data: payload as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error',
      offline: true,
    };
  }
}

export async function fetchTimeTrialLeaderboard(
  mapId: MapId,
  limit = 25
): Promise<LeaderboardApiResult<TimeTrialLeaderboardResponse>> {
  const qs = new URLSearchParams({ map: mapId, limit: String(limit) });
  return fetchLeaderboardJson<TimeTrialLeaderboardResponse>(
    `/api/leaderboards/time-trial?${qs.toString()}`
  );
}

export async function fetchWorldRecordGhost(
  mapId: MapId,
  playerId?: string
): Promise<LeaderboardApiResult<TimeTrialGhostResponse>> {
  const qs = new URLSearchParams({ map: mapId });
  if (playerId) qs.set('playerId', playerId);
  const res = await fetchLeaderboardJson<TimeTrialGhostResponse>(
    `/api/leaderboards/time-trial/ghost?${qs.toString()}`
  );
  if (res.ok && !playerId && res.data?.ghost) {
    saveCachedWrGhost({
      ...res.data.ghost,
      mapId,
      source: 'wr',
      holderCallsign: res.data.callsign,
    });
  }
  return res;
}

export async function submitTimeTrialRun(
  payload: Omit<TimeTrialSubmitPayload, 'playerId' | 'playerToken'>
): Promise<LeaderboardApiResult<TimeTrialSubmitResponse>> {
  const identity = getOrCreatePlayerIdentity();
  const body: TimeTrialSubmitPayload = {
    ...payload,
    playerId: identity.playerId,
    playerToken: identity.playerToken,
  };
  return fetchLeaderboardJson<TimeTrialSubmitResponse>('/api/leaderboards/time-trial', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function fetchCareerLeaderboard(
  sort: CareerSortMetric = 'bluePlates',
  limit = 25
): Promise<LeaderboardApiResult<CareerLeaderboardResponse>> {
  const qs = new URLSearchParams({ sort, limit: String(limit) });
  return fetchLeaderboardJson<CareerLeaderboardResponse>(
    `/api/leaderboards/career?${qs.toString()}`
  );
}

export async function submitCareerStats(
  payload: Omit<CareerStatsSubmitPayload, 'playerId' | 'playerToken'>
): Promise<LeaderboardApiResult<CareerStatsSubmitResponse>> {
  const identity = getOrCreatePlayerIdentity();
  const body: CareerStatsSubmitPayload = {
    ...payload,
    playerId: identity.playerId,
    playerToken: identity.playerToken,
  };
  const res = await fetchLeaderboardJson<CareerStatsSubmitResponse>('/api/leaderboards/stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok && res.data?.profile) {
    saveLocalCareerCache(res.data.profile);
  }
  return res;
}

export async function fetchMyLeaderboardProfile(): Promise<
  LeaderboardApiResult<MyLeaderboardProfileResponse>
> {
  const identity = getOrCreatePlayerIdentity();
  const qs = new URLSearchParams({ playerId: identity.playerId });
  const res = await fetchLeaderboardJson<MyLeaderboardProfileResponse>(
    `/api/leaderboards/me?${qs.toString()}`
  );
  if (res.ok && res.data?.profile) {
    saveLocalCareerCache(res.data.profile);
  }
  return res;
}

export type CareerEndDecision<T> =
  | { action: 'record'; matchId: string; payload: T }
  | { action: 'defer'; matchId: string }
  | { action: 'ignore' };

/**
 * Per-match deduplication & authoritative-summary guard for career stats recording.
 * In multiplayer, GameEngine fires onMatchEnd once on snap.matchEnded (provisional local summary)
 * and again milliseconds later when the server-authoritative MatchSummaryPayload arrives.
 * This guard guarantees recordLocalCareerMatchDelta() and submitCareerStats() run at most once
 * per match, preferring the authoritative server summary while retaining a clean disconnect fallback.
 */
export class MatchCareerSubmissionGuard<T> {
  private matchId: string;
  private recordedMatchId: string | null = null;
  private pendingFallback: { matchId: string; payload: T } | null = null;

  constructor(initialMatchId: string = generateMatchId()) {
    this.matchId = initialMatchId;
  }

  getCurrentMatchId(): string {
    return this.matchId;
  }

  isRecordedForCurrentMatch(): boolean {
    return this.recordedMatchId === this.matchId;
  }

  reset(nextMatchId: string = generateMatchId()): string {
    this.matchId = nextMatchId;
    this.recordedMatchId = null;
    this.pendingFallback = null;
    return this.matchId;
  }

  onMatchEnd(
    payload: T,
    opts: { isMp: boolean; authoritative: boolean }
  ): CareerEndDecision<T> {
    if (this.recordedMatchId === this.matchId) {
      return { action: 'ignore' };
    }
    if (opts.isMp && !opts.authoritative) {
      this.pendingFallback = { matchId: this.matchId, payload };
      return { action: 'defer', matchId: this.matchId };
    }
    this.recordedMatchId = this.matchId;
    this.pendingFallback = null;
    return { action: 'record', matchId: this.matchId, payload };
  }

  flushPendingFallback(expectedMatchId?: string): { matchId: string; payload: T } | null {
    const pending = this.pendingFallback;
    if (!pending) return null;
    if (expectedMatchId && pending.matchId !== expectedMatchId) return null;
    this.pendingFallback = null;
    if (this.recordedMatchId === pending.matchId) return null;
    this.recordedMatchId = pending.matchId;
    return pending;
  }
}
