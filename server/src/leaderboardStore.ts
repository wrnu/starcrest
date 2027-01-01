import fs from 'node:fs';
import path from 'node:path';
import { isMapId } from '../../src/game/maps';
import { validateStoredGhost, type TimeTrialGhostRun } from '../../src/game/timeTrialGhost';
import type { MapId } from '../../src/game/types';
import {
  clampLeaderboardLimit,
  constantTimeHexEqual,
  hashPlayerTokenHex,
  isCareerSortMetric,
  isValidPlayerId,
  LEADERBOARD_LIMITS,
  validateCareerStatsSubmission,
  validateTimeTrialSubmission,
  type CareerLeaderboardEntry,
  type CareerLeaderboardResponse,
  type CareerSortMetric,
  type CareerStatsSubmitResponse,
  type MyLeaderboardProfileResponse,
  type TimeTrialGhostResponse,
  type TimeTrialLeaderboardEntry,
  type TimeTrialLeaderboardResponse,
  type TimeTrialMedal,
  type TimeTrialSubmitResponse,
} from '../../src/net/leaderboard';

interface StoredPlayerProfile {
  playerId: string;
  secretHash: string;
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
  lastStatsAt: number;
  lastTtAt: number;
  createdAt: number;
  updatedAt: number;
}

interface StoredTimeTrialRun {
  mapId: MapId;
  playerId: string;
  callsign: string;
  elapsedSec: number;
  medal: TimeTrialMedal;
  peakSpeedMs: number;
  avgSpeedMs: number;
  splitTimes: number[];
  ghost: TimeTrialGhostRun;
  achievedAt: number;
}

interface PersistedLeaderboardDisk {
  version: 1;
  profiles: StoredPlayerProfile[];
  timeTrials: StoredTimeTrialRun[];
  submittedMatches: Array<{ matchId: string; playerId: string; createdAt: number }>;
}

export type StoreResult<T> =
  | { ok: true; status: 200; data: T }
  | { ok: false; status: number; error: string };

const MATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SUBMITTED_MATCHES = 20_000;

function compareTimeTrial(a: StoredTimeTrialRun, b: StoredTimeTrialRun): number {
  if (a.elapsedSec !== b.elapsedSec) return a.elapsedSec - b.elapsedSec;
  if (a.achievedAt !== b.achievedAt) return a.achievedAt - b.achievedAt;
  return a.playerId.localeCompare(b.playerId);
}

function compareCareer(sort: CareerSortMetric, a: StoredPlayerProfile, b: StoredPlayerProfile): number {
  switch (sort) {
    case 'bluePlates':
      return b.bluePlates - a.bluePlates || b.kills - a.kills || a.updatedAt - b.updatedAt;
    case 'caps':
      return b.caps - a.caps || b.wins - a.wins || a.updatedAt - b.updatedAt;
    case 'kills':
      return b.kills - a.kills || b.wins - a.wins || a.updatedAt - b.updatedAt;
    case 'wins':
      return b.wins - a.wins || b.kills - a.kills || a.updatedAt - b.updatedAt;
    case 'topSpeedMs':
      return b.topSpeedMs - a.topSpeedMs || b.bluePlates - a.bluePlates || a.updatedAt - b.updatedAt;
  }
}

function isProfileListed(p: StoredPlayerProfile): boolean {
  return (
    p.matchesPlayed > 0 ||
    p.topSpeedMs > 0 ||
    p.kills > 0 ||
    p.caps > 0 ||
    p.bluePlates > 0
  );
}

function toTimeTrialEntry(run: StoredTimeTrialRun, rank: number): TimeTrialLeaderboardEntry {
  return {
    rank,
    playerId: run.playerId,
    callsign: run.callsign,
    mapId: run.mapId,
    elapsedSec: run.elapsedSec,
    medal: run.medal,
    peakSpeedMs: run.peakSpeedMs,
    avgSpeedMs: run.avgSpeedMs,
    achievedAt: run.achievedAt,
    hasGhost: true,
  };
}

function toCareerEntry(profile: StoredPlayerProfile, rank: number): CareerLeaderboardEntry {
  return {
    rank,
    playerId: profile.playerId,
    callsign: profile.callsign,
    matchesPlayed: profile.matchesPlayed,
    wins: profile.wins,
    kills: profile.kills,
    deaths: profile.deaths,
    caps: profile.caps,
    flagReturns: profile.flagReturns,
    bluePlates: profile.bluePlates,
    midairHits: profile.midairHits,
    genKills: profile.genKills,
    topSpeedMs: profile.topSpeedMs,
    totalScore: profile.totalScore,
    updatedAt: profile.updatedAt,
  };
}

export class LeaderboardStore {
  private readonly filePath: string | null;
  private readonly profiles = new Map<string, StoredPlayerProfile>();
  private readonly timeTrials = new Map<string, StoredTimeTrialRun>(); // `${mapId}:${playerId}`
  private readonly submittedMatches = new Map<string, { playerId: string; createdAt: number }>();
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushPromise: Promise<void> | null = null;

  constructor(filePath?: string | null) {
    this.filePath = filePath === null ? null : filePath ? path.resolve(filePath) : null;
    if (this.filePath) {
      this.loadFromDisk();
    }
  }

  private ttKey(mapId: MapId, playerId: string): string {
    return `${mapId}:${playerId}`;
  }

  private loadFromDisk(): void {
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedLeaderboardDisk>;
      if (!parsed || parsed.version !== 1) return;

      if (Array.isArray(parsed.profiles)) {
        for (const p of parsed.profiles) {
          if (
            p &&
            typeof p.playerId === 'string' &&
            typeof p.secretHash === 'string' &&
            typeof p.callsign === 'string'
          ) {
            this.profiles.set(p.playerId, {
              playerId: p.playerId,
              secretHash: p.secretHash,
              callsign: p.callsign,
              matchesPlayed: Number(p.matchesPlayed) || 0,
              wins: Number(p.wins) || 0,
              kills: Number(p.kills) || 0,
              deaths: Number(p.deaths) || 0,
              caps: Number(p.caps) || 0,
              flagReturns: Number(p.flagReturns) || 0,
              bluePlates: Number(p.bluePlates) || 0,
              midairHits: Number(p.midairHits) || 0,
              genKills: Number(p.genKills) || 0,
              topSpeedMs: Number(p.topSpeedMs) || 0,
              totalScore: Number(p.totalScore) || 0,
              lastStatsAt: Number(p.lastStatsAt) || 0,
              lastTtAt: Number(p.lastTtAt) || 0,
              createdAt: Number(p.createdAt) || 0,
              updatedAt: Number(p.updatedAt) || 0,
            });
          }
        }
      }

      if (Array.isArray(parsed.timeTrials)) {
        for (const r of parsed.timeTrials) {
          if (!r || !isMapId(r.mapId) || typeof r.playerId !== 'string') continue;
          const validGhost = validateStoredGhost(r.ghost, r.mapId);
          if (!validGhost) continue;
          this.timeTrials.set(this.ttKey(r.mapId, r.playerId), {
            mapId: r.mapId,
            playerId: r.playerId,
            callsign: String(r.callsign || 'Pilot'),
            elapsedSec: Number(r.elapsedSec) || validGhost.elapsedSec,
            medal:
              r.medal === 'gold' || r.medal === 'silver' || r.medal === 'bronze'
                ? r.medal
                : 'none',
            peakSpeedMs: Number(r.peakSpeedMs) || 0,
            avgSpeedMs: Number(r.avgSpeedMs) || 0,
            splitTimes: Array.isArray(r.splitTimes) ? r.splitTimes.map(Number) : validGhost.splitTimes,
            ghost: validGhost,
            achievedAt: Number(r.achievedAt) || 0,
          });
        }
      }

      if (Array.isArray(parsed.submittedMatches)) {
        for (const m of parsed.submittedMatches) {
          if (m && typeof m.matchId === 'string' && typeof m.playerId === 'string') {
            this.submittedMatches.set(m.matchId, {
              playerId: m.playerId,
              createdAt: Number(m.createdAt) || 0,
            });
          }
        }
      }
    } catch {
      // Ignore corrupt/missing disk snapshot and start cleanly
    }
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (!this.filePath || this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 400);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.filePath || !this.dirty) return;
    if (this.flushPromise) {
      await this.flushPromise;
      if (!this.dirty) return;
    }

    this.dirty = false;
    const payload: PersistedLeaderboardDisk = {
      version: 1,
      profiles: Array.from(this.profiles.values()),
      timeTrials: Array.from(this.timeTrials.values()),
      submittedMatches: Array.from(this.submittedMatches.entries()).map(([matchId, v]) => ({
        matchId,
        playerId: v.playerId,
        createdAt: v.createdAt,
      })),
    };

    const targetPath = this.filePath;
    const doWrite = async (): Promise<void> => {
      const dir = path.dirname(targetPath);
      await fs.promises.mkdir(dir, { recursive: true });
      const tmpPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
      const json = JSON.stringify(payload);
      await fs.promises.writeFile(tmpPath, json, 'utf8');
      await fs.promises.rename(tmpPath, targetPath);
    };

    this.flushPromise = doWrite().finally(() => {
      this.flushPromise = null;
    });
    await this.flushPromise;
  }

  private getSortedRunsForMap(mapId: MapId): StoredTimeTrialRun[] {
    const list: StoredTimeTrialRun[] = [];
    for (const run of this.timeTrials.values()) {
      if (run.mapId === mapId) list.push(run);
    }
    list.sort(compareTimeTrial);
    return list;
  }

  private getCareerRankByBluePlates(profile: StoredPlayerProfile): number {
    const listed = Array.from(this.profiles.values()).filter(isProfileListed);
    listed.sort((a, b) => compareCareer('bluePlates', a, b));
    const idx = listed.findIndex((p) => p.playerId === profile.playerId);
    return idx >= 0 ? idx + 1 : listed.length + 1;
  }

  getTimeTrialLeaderboard(mapParam: unknown, limitParam?: unknown): StoreResult<TimeTrialLeaderboardResponse> {
    if (!isMapId(mapParam)) {
      return { ok: false, status: 400, error: 'Valid map query parameter is required.' };
    }
    const limit = clampLeaderboardLimit(limitParam);
    const sorted = this.getSortedRunsForMap(mapParam);
    const entries = sorted.slice(0, limit).map((r, i) => toTimeTrialEntry(r, i + 1));
    return {
      ok: true,
      status: 200,
      data: {
        mapId: mapParam,
        backend: 'local',
        totalEntries: sorted.length,
        worldRecord: entries[0] ?? null,
        entries,
      },
    };
  }

  getTimeTrialGhost(mapParam: unknown, playerIdParam?: string | null): StoreResult<TimeTrialGhostResponse> {
    if (!isMapId(mapParam)) {
      return { ok: false, status: 400, error: 'Valid map query parameter is required.' };
    }
    const sorted = this.getSortedRunsForMap(mapParam);
    let target: StoredTimeTrialRun | undefined;
    let rank = 1;

    if (playerIdParam !== undefined && playerIdParam !== null && playerIdParam !== '') {
      if (!isValidPlayerId(playerIdParam)) {
        return { ok: false, status: 400, error: 'Invalid playerId format.' };
      }
      const idx = sorted.findIndex((r) => r.playerId === playerIdParam);
      if (idx >= 0) {
        target = sorted[idx];
        rank = idx + 1;
      }
    } else {
      target = sorted[0];
      rank = 1;
    }

    if (!target) {
      return { ok: false, status: 404, error: 'No ghost record found for this map.' };
    }

    return {
      ok: true,
      status: 200,
      data: {
        mapId: mapParam,
        rank,
        playerId: target.playerId,
        callsign: target.callsign,
        elapsedSec: target.elapsedSec,
        medal: target.medal,
        peakSpeedMs: target.peakSpeedMs,
        avgSpeedMs: target.avgSpeedMs,
        achievedAt: target.achievedAt,
        ghost: {
          ...target.ghost,
          source: rank === 1 ? 'wr' : 'pb',
          holderCallsign: target.callsign,
        },
      },
    };
  }

  async submitTimeTrial(raw: unknown, nowMs = Date.now()): Promise<StoreResult<TimeTrialSubmitResponse>> {
    const validated = validateTimeTrialSubmission(raw);
    if (!validated.ok) {
      return { ok: false, status: validated.status, error: validated.error };
    }
    const v = validated.value;
    const secretHash = await hashPlayerTokenHex(v.playerToken);

    let profile = this.profiles.get(v.playerId);
    if (profile) {
      if (!constantTimeHexEqual(profile.secretHash, secretHash)) {
        return { ok: false, status: 403, error: 'Player profile token mismatch.' };
      }
      if (
        profile.lastTtAt > 0 &&
        nowMs - profile.lastTtAt < LEADERBOARD_LIMITS.timeTrialCooldownMs
      ) {
        return { ok: false, status: 429, error: 'Please wait before submitting another run.' };
      }
      const callsignChanged = profile.callsign !== v.callsign;
      profile.callsign = v.callsign;
      profile.topSpeedMs = Math.max(profile.topSpeedMs, v.peakSpeedMs);
      profile.lastTtAt = nowMs;
      profile.updatedAt = nowMs;
      if (callsignChanged) {
        for (const run of this.timeTrials.values()) {
          if (run.playerId === v.playerId) {
            run.callsign = v.callsign;
          }
        }
      }
    } else {
      profile = {
        playerId: v.playerId,
        secretHash,
        callsign: v.callsign,
        matchesPlayed: 0,
        wins: 0,
        kills: 0,
        deaths: 0,
        caps: 0,
        flagReturns: 0,
        bluePlates: 0,
        midairHits: 0,
        genKills: 0,
        topSpeedMs: v.peakSpeedMs,
        totalScore: 0,
        lastStatsAt: 0,
        lastTtAt: nowMs,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      this.profiles.set(v.playerId, profile);
    }

    const key = this.ttKey(v.mapId, v.playerId);
    const existingRun = this.timeTrials.get(key);
    const previousBestSec = existingRun ? existingRun.elapsedSec : null;
    const isNewPersonalBest = !existingRun || v.elapsedSec < existingRun.elapsedSec;

    let storedRun: StoredTimeTrialRun;
    if (isNewPersonalBest) {
      storedRun = {
        mapId: v.mapId,
        playerId: v.playerId,
        callsign: v.callsign,
        elapsedSec: v.elapsedSec,
        medal: v.medal,
        peakSpeedMs: v.peakSpeedMs,
        avgSpeedMs: v.avgSpeedMs,
        splitTimes: v.splitTimes.slice(),
        ghost: v.ghost,
        achievedAt: nowMs,
      };
      this.timeTrials.set(key, storedRun);
    } else {
      existingRun.callsign = v.callsign;
      storedRun = existingRun;
    }

    this.scheduleFlush();

    const sorted = this.getSortedRunsForMap(v.mapId);
    const idx = sorted.findIndex((r) => r.playerId === v.playerId);
    const rank = idx >= 0 ? idx + 1 : sorted.length;

    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        backend: 'local',
        isNewPersonalBest,
        isNewWorldRecord: isNewPersonalBest && rank === 1,
        rank,
        totalEntries: sorted.length,
        entry: toTimeTrialEntry(storedRun, rank),
        previousBestSec,
      },
    };
  }

  getCareerLeaderboard(sortParam?: unknown, limitParam?: unknown): StoreResult<CareerLeaderboardResponse> {
    const sort = sortParam === undefined || sortParam === null || sortParam === '' ? 'bluePlates' : sortParam;
    if (!isCareerSortMetric(sort)) {
      return { ok: false, status: 400, error: 'Invalid sort metric.' };
    }
    const limit = clampLeaderboardLimit(limitParam);
    const listed = Array.from(this.profiles.values()).filter(isProfileListed);
    listed.sort((a, b) => compareCareer(sort, a, b));
    const entries = listed.slice(0, limit).map((p, i) => toCareerEntry(p, i + 1));
    return {
      ok: true,
      status: 200,
      data: {
        sort,
        backend: 'local',
        totalPlayers: listed.length,
        entries,
      },
    };
  }

  async submitCareerStats(raw: unknown, nowMs = Date.now()): Promise<StoreResult<CareerStatsSubmitResponse>> {
    const validated = validateCareerStatsSubmission(raw);
    if (!validated.ok) {
      return { ok: false, status: validated.status, error: validated.error };
    }
    const v = validated.value;
    const secretHash = await hashPlayerTokenHex(v.playerToken);

    let profile = this.profiles.get(v.playerId);
    if (profile) {
      if (!constantTimeHexEqual(profile.secretHash, secretHash)) {
        return { ok: false, status: 403, error: 'Player profile token mismatch.' };
      }
    }

    if (this.submittedMatches.has(v.matchId) && profile) {
      const rank = this.getCareerRankByBluePlates(profile);
      return {
        ok: true,
        status: 200,
        data: {
          ok: true,
          backend: 'local',
          duplicate: true,
          profile: toCareerEntry(profile, rank),
        },
      };
    }

    if (
      profile &&
      profile.lastStatsAt > 0 &&
      nowMs - profile.lastStatsAt < LEADERBOARD_LIMITS.statsCooldownMs
    ) {
      return { ok: false, status: 429, error: 'Please wait before submitting another match.' };
    }

    if (this.submittedMatches.has(v.matchId)) {
      return { ok: false, status: 409, error: 'Duplicate matchId.' };
    }

    this.submittedMatches.set(v.matchId, { playerId: v.playerId, createdAt: nowMs });
    if (this.submittedMatches.size > MAX_SUBMITTED_MATCHES) {
      const cutoff = nowMs - MATCH_RETENTION_MS;
      for (const [mId, meta] of this.submittedMatches) {
        if (meta.createdAt < cutoff || this.submittedMatches.size > MAX_SUBMITTED_MATCHES) {
          this.submittedMatches.delete(mId);
        }
      }
    }

    if (profile) {
      const callsignChanged = profile.callsign !== v.callsign;
      profile.callsign = v.callsign;
      profile.matchesPlayed += 1;
      if (v.won) profile.wins += 1;
      profile.kills += v.kills;
      profile.deaths += v.deaths;
      profile.caps += v.caps;
      profile.flagReturns += v.flagReturns;
      profile.bluePlates += v.bluePlates;
      profile.midairHits += v.midairHits;
      profile.genKills += v.genKills;
      profile.topSpeedMs = Math.max(profile.topSpeedMs, v.topSpeedMs);
      profile.totalScore += v.score;
      profile.lastStatsAt = nowMs;
      profile.updatedAt = nowMs;
      if (callsignChanged) {
        for (const run of this.timeTrials.values()) {
          if (run.playerId === v.playerId) {
            run.callsign = v.callsign;
          }
        }
      }
    } else {
      profile = {
        playerId: v.playerId,
        secretHash,
        callsign: v.callsign,
        matchesPlayed: 1,
        wins: v.won ? 1 : 0,
        kills: v.kills,
        deaths: v.deaths,
        caps: v.caps,
        flagReturns: v.flagReturns,
        bluePlates: v.bluePlates,
        midairHits: v.midairHits,
        genKills: v.genKills,
        topSpeedMs: v.topSpeedMs,
        totalScore: v.score,
        lastStatsAt: nowMs,
        lastTtAt: 0,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      this.profiles.set(v.playerId, profile);
    }

    this.scheduleFlush();

    const rank = this.getCareerRankByBluePlates(profile);
    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        backend: 'local',
        duplicate: false,
        profile: toCareerEntry(profile, rank),
      },
    };
  }

  getMyProfile(playerIdParam: unknown): StoreResult<MyLeaderboardProfileResponse> {
    if (!isValidPlayerId(playerIdParam)) {
      return { ok: false, status: 400, error: 'Valid playerId query parameter is required.' };
    }
    const profileRow = this.profiles.get(playerIdParam);
    const profile = profileRow
      ? toCareerEntry(profileRow, this.getCareerRankByBluePlates(profileRow))
      : null;

    const timeTrials: Partial<Record<MapId, TimeTrialLeaderboardEntry>> = {};
    const byMap = new Map<MapId, StoredTimeTrialRun[]>();
    for (const run of this.timeTrials.values()) {
      let arr = byMap.get(run.mapId);
      if (!arr) {
        arr = [];
        byMap.set(run.mapId, arr);
      }
      arr.push(run);
    }
    for (const [mapId, list] of byMap) {
      list.sort(compareTimeTrial);
      const idx = list.findIndex((r) => r.playerId === playerIdParam);
      if (idx >= 0) {
        timeTrials[mapId] = toTimeTrialEntry(list[idx], idx + 1);
      }
    }

    return {
      ok: true,
      status: 200,
      data: {
        backend: 'local',
        profile,
        timeTrials,
      },
    };
  }
}
