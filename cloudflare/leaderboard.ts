import { isMapId } from '../src/game/maps';
import { validateStoredGhost } from '../src/game/timeTrialGhost';
import type { MapId } from '../src/game/types';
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
  type MyLeaderboardProfileResponse,
  type TimeTrialGhostResponse,
  type TimeTrialLeaderboardEntry,
  type TimeTrialLeaderboardResponse,
  type TimeTrialMedal,
} from '../src/net/leaderboard';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface LeaderboardWorkerEnv {
  STARCREST_DB?: D1DatabaseLike;
  ALLOWED_ORIGINS?: string;
}

interface ProfileRow {
  player_id: string;
  secret_hash?: string;
  callsign: string;
  matches_played: number;
  wins: number;
  kills: number;
  deaths: number;
  caps: number;
  flag_returns: number;
  blue_plates: number;
  midair_hits: number;
  gen_kills: number;
  top_speed_ms: number;
  total_score: number;
  last_stats_at: number;
  last_tt_at: number;
  created_at: number;
  updated_at: number;
}

interface TimeTrialRow {
  map_id: string;
  player_id: string;
  callsign: string;
  elapsed_sec: number;
  medal: string;
  peak_speed_ms: number;
  avg_speed_ms: number;
  split_times_json?: string;
  ghost_json?: string;
  achieved_at: number;
}

interface CountRow {
  cnt: number;
}

class IsolateRateLimiter {
  private readonly hitsByIp = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxHits: number;

  constructor(windowMs: number, maxHits: number) {
    this.windowMs = windowMs;
    this.maxHits = maxHits;
  }

  allow(ip: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const prev = this.hitsByIp.get(ip);
    const active = prev ? prev.filter((t) => t > cutoff) : [];
    if (active.length >= this.maxHits) {
      this.hitsByIp.set(ip, active);
      return false;
    }
    active.push(nowMs);
    this.hitsByIp.set(ip, active);
    if (this.hitsByIp.size > 2048) {
      for (const [k, list] of this.hitsByIp) {
        const kept = list.filter((t) => t > cutoff);
        if (kept.length === 0) this.hitsByIp.delete(k);
        else this.hitsByIp.set(k, kept);
      }
    }
    return true;
  }

  reset(): void {
    this.hitsByIp.clear();
  }
}

const readLimiter = new IsolateRateLimiter(
  LEADERBOARD_LIMITS.readRateWindowMs,
  LEADERBOARD_LIMITS.readRateMax
);
const writeLimiter = new IsolateRateLimiter(
  LEADERBOARD_LIMITS.writeRateWindowMs,
  LEADERBOARD_LIMITS.writeRateMax
);
const MATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let statsWriteCounter = 0;

export function resetLeaderboardWorkerRateLimits(): void {
  readLimiter.reset();
  writeLimiter.reset();
  statsWriteCounter = 0;
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function getRequestIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return xff || 'unknown';
}

function isOriginAllowed(request: Request, url: URL, allowedOriginsRaw?: string): boolean {
  const originHeader = request.headers.get('origin')?.trim().toLowerCase();
  if (!originHeader) return true;

  if (typeof allowedOriginsRaw === 'string' && allowedOriginsRaw.trim().length > 0) {
    const allowed = new Set(
      allowedOriginsRaw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0)
    );
    return allowed.has(originHeader);
  }

  return originHeader === url.origin.toLowerCase();
}

async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  const contentLenRaw = request.headers.get('content-length');
  if (contentLenRaw) {
    const declared = Number(contentLenRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} byte limit.` };
    }
  }

  let buf: ArrayBuffer;
  try {
    buf = await request.arrayBuffer();
  } catch {
    return { ok: false, status: 400, error: 'Failed to read request body.' };
  }

  if (buf.byteLength > maxBytes) {
    return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} byte limit.` };
  }

  let text: string;
  try {
    text = new TextDecoder().decode(buf);
  } catch {
    return { ok: false, status: 400, error: 'Invalid UTF-8 body.' };
  }

  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload.' };
  }
}

function toTimeTrialMedal(raw: string): TimeTrialMedal {
  if (raw === 'gold' || raw === 'silver' || raw === 'bronze') return raw;
  return 'none';
}

function toTimeTrialEntry(row: TimeTrialRow, rank: number): TimeTrialLeaderboardEntry {
  return {
    rank,
    playerId: row.player_id,
    callsign: row.callsign,
    mapId: row.map_id as MapId,
    elapsedSec: Number(row.elapsed_sec),
    medal: toTimeTrialMedal(row.medal),
    peakSpeedMs: Number(row.peak_speed_ms),
    avgSpeedMs: Number(row.avg_speed_ms),
    achievedAt: Number(row.achieved_at),
    hasGhost: true,
  };
}

function toCareerEntry(row: ProfileRow, rank: number): CareerLeaderboardEntry {
  return {
    rank,
    playerId: row.player_id,
    callsign: row.callsign,
    matchesPlayed: Number(row.matches_played),
    wins: Number(row.wins),
    kills: Number(row.kills),
    deaths: Number(row.deaths),
    caps: Number(row.caps),
    flagReturns: Number(row.flag_returns),
    bluePlates: Number(row.blue_plates),
    midairHits: Number(row.midair_hits),
    genKills: Number(row.gen_kills),
    topSpeedMs: Number(row.top_speed_ms),
    totalScore: Number(row.total_score),
    updatedAt: Number(row.updated_at),
  };
}

function getCareerOrderBySql(sort: CareerSortMetric): string {
  switch (sort) {
    case 'bluePlates':
      return 'blue_plates DESC, kills DESC, updated_at ASC';
    case 'caps':
      return 'caps DESC, wins DESC, updated_at ASC';
    case 'kills':
      return 'kills DESC, wins DESC, updated_at ASC';
    case 'wins':
      return 'wins DESC, kills DESC, updated_at ASC';
    case 'topSpeedMs':
      return 'top_speed_ms DESC, blue_plates DESC, updated_at ASC';
  }
}

async function computeTimeTrialRank(
  db: D1DatabaseLike,
  mapId: MapId,
  elapsedSec: number,
  achievedAt: number
): Promise<number> {
  const ahead = await db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM time_trial_runs WHERE map_id = ? AND (elapsed_sec < ? OR (elapsed_sec = ? AND achieved_at < ?))'
    )
    .bind(mapId, elapsedSec, elapsedSec, achievedAt)
    .first<CountRow>();
  return Number(ahead?.cnt ?? 0) + 1;
}

async function computeCareerRankByBluePlates(
  db: D1DatabaseLike,
  row: ProfileRow
): Promise<number> {
  const ahead = await db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM player_profiles WHERE (matches_played > 0 OR top_speed_ms > 0 OR kills > 0 OR caps > 0 OR blue_plates > 0) AND (blue_plates > ? OR (blue_plates = ? AND kills > ?) OR (blue_plates = ? AND kills = ? AND updated_at < ?))'
    )
    .bind(
      row.blue_plates,
      row.blue_plates,
      row.kills,
      row.blue_plates,
      row.kills,
      row.updated_at
    )
    .first<CountRow>();
  return Number(ahead?.cnt ?? 0) + 1;
}

export async function handleLeaderboardRequest(
  request: Request,
  env: LeaderboardWorkerEnv,
  nowMs = Date.now()
): Promise<Response> {
  const db = env.STARCREST_DB;
  if (!db) {
    return jsonResponse(503, { error: 'Leaderboard database is unavailable.' });
  }

  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  const clientIp = getRequestIp(request);

  if (method === 'GET') {
    if (!readLimiter.allow(clientIp, nowMs)) {
      return jsonResponse(429, { error: 'Leaderboard rate limit exceeded.' });
    }
  } else if (method === 'POST') {
    if (!isOriginAllowed(request, url, env.ALLOWED_ORIGINS)) {
      return jsonResponse(403, { error: 'Forbidden origin.' });
    }
    if (!writeLimiter.allow(clientIp, nowMs)) {
      return jsonResponse(429, { error: 'Leaderboard submission rate limit exceeded.' });
    }
  } else {
    return jsonResponse(405, { error: 'Method not allowed.' });
  }

  try {
    // 1. GET /api/leaderboards/time-trial?map=<mapId>&limit=25
    if (method === 'GET' && pathname === '/api/leaderboards/time-trial') {
      const mapParam = url.searchParams.get('map');
      if (!isMapId(mapParam)) {
        return jsonResponse(400, { error: 'Valid map query parameter is required.' });
      }
      const limit = clampLeaderboardLimit(url.searchParams.get('limit'));
      const [countRow, rowsRes] = await Promise.all([
        db
          .prepare('SELECT COUNT(*) AS cnt FROM time_trial_runs WHERE map_id = ?')
          .bind(mapParam)
          .first<CountRow>(),
        db
          .prepare(
            'SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE map_id = ? ORDER BY elapsed_sec ASC, achieved_at ASC LIMIT ?'
          )
          .bind(mapParam, limit)
          .all<TimeTrialRow>(),
      ]);

      const entries = (rowsRes.results ?? []).map((r, i) => toTimeTrialEntry(r, i + 1));
      const payload: TimeTrialLeaderboardResponse = {
        mapId: mapParam,
        backend: 'd1',
        totalEntries: Number(countRow?.cnt ?? entries.length),
        worldRecord: entries[0] ?? null,
        entries,
      };
      return jsonResponse(200, payload);
    }

    // 2. GET /api/leaderboards/time-trial/ghost?map=<mapId>&playerId=<optional>
    if (method === 'GET' && pathname === '/api/leaderboards/time-trial/ghost') {
      const mapParam = url.searchParams.get('map');
      if (!isMapId(mapParam)) {
        return jsonResponse(400, { error: 'Valid map query parameter is required.' });
      }
      const playerIdParam = url.searchParams.get('playerId');
      let row: TimeTrialRow | null = null;
      let rank = 1;

      if (playerIdParam !== null && playerIdParam !== '') {
        if (!isValidPlayerId(playerIdParam)) {
          return jsonResponse(400, { error: 'Invalid playerId format.' });
        }
        row = await db
          .prepare(
            'SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, ghost_json, achieved_at FROM time_trial_runs WHERE map_id = ? AND player_id = ?'
          )
          .bind(mapParam, playerIdParam)
          .first<TimeTrialRow>();
        if (row) {
          rank = await computeTimeTrialRank(
            db,
            mapParam,
            Number(row.elapsed_sec),
            Number(row.achieved_at)
          );
        }
      } else {
        row = await db
          .prepare(
            'SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, ghost_json, achieved_at FROM time_trial_runs WHERE map_id = ? ORDER BY elapsed_sec ASC, achieved_at ASC LIMIT 1'
          )
          .bind(mapParam)
          .first<TimeTrialRow>();
        rank = 1;
      }

      if (!row || !row.ghost_json) {
        return jsonResponse(404, { error: 'No ghost record found for this map.' });
      }

      let parsedGhost: unknown;
      try {
        parsedGhost = JSON.parse(row.ghost_json);
      } catch {
        return jsonResponse(500, { error: 'Stored ghost data is corrupted.' });
      }
      const validGhost = validateStoredGhost(parsedGhost, mapParam);
      if (!validGhost) {
        return jsonResponse(500, { error: 'Stored ghost data is invalid.' });
      }

      const payload: TimeTrialGhostResponse = {
        mapId: mapParam,
        rank,
        playerId: row.player_id,
        callsign: row.callsign,
        elapsedSec: Number(row.elapsed_sec),
        medal: toTimeTrialMedal(row.medal),
        peakSpeedMs: Number(row.peak_speed_ms),
        avgSpeedMs: Number(row.avg_speed_ms),
        achievedAt: Number(row.achieved_at),
        ghost: {
          ...validGhost,
          source: rank === 1 ? 'wr' : 'pb',
          holderCallsign: row.callsign,
        },
      };
      return jsonResponse(200, payload);
    }

    // 3. POST /api/leaderboards/time-trial
    if (method === 'POST' && pathname === '/api/leaderboards/time-trial') {
      const parsedBody = await readJsonBodyWithLimit(
        request,
        LEADERBOARD_LIMITS.maxTimeTrialBodyBytes
      );
      if (!parsedBody.ok) {
        return jsonResponse(parsedBody.status, { error: parsedBody.error });
      }

      const validated = validateTimeTrialSubmission(parsedBody.body);
      if (!validated.ok) {
        return jsonResponse(validated.status, { error: validated.error });
      }
      const v = validated.value;
      const secretHash = await hashPlayerTokenHex(v.playerToken);

      const existingProfile = await db
        .prepare(
          'SELECT player_id, secret_hash, callsign, top_speed_ms, last_tt_at FROM player_profiles WHERE player_id = ?'
        )
        .bind(v.playerId)
        .first<ProfileRow>();

      if (existingProfile) {
        if (
          !existingProfile.secret_hash ||
          !constantTimeHexEqual(existingProfile.secret_hash, secretHash)
        ) {
          return jsonResponse(403, { error: 'Player profile token mismatch.' });
        }
        if (
          Number(existingProfile.last_tt_at) > 0 &&
          nowMs - Number(existingProfile.last_tt_at) < LEADERBOARD_LIMITS.timeTrialCooldownMs
        ) {
          return jsonResponse(429, { error: 'Please wait before submitting another run.' });
        }
        const newTopSpeed = Math.max(Number(existingProfile.top_speed_ms), v.peakSpeedMs);
        await db
          .prepare(
            'UPDATE player_profiles SET callsign = ?, top_speed_ms = ?, last_tt_at = ?, updated_at = ? WHERE player_id = ?'
          )
          .bind(v.callsign, newTopSpeed, nowMs, nowMs, v.playerId)
          .run();
        if (existingProfile.callsign !== v.callsign) {
          await db
            .prepare('UPDATE time_trial_runs SET callsign = ? WHERE player_id = ?')
            .bind(v.callsign, v.playerId)
            .run();
        }
      } else {
        await db
          .prepare(
            'INSERT INTO player_profiles (player_id, secret_hash, callsign, top_speed_ms, last_tt_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(v.playerId, secretHash, v.callsign, v.peakSpeedMs, nowMs, nowMs, nowMs)
          .run();
      }

      const existingRun = await db
        .prepare(
          'SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE map_id = ? AND player_id = ?'
        )
        .bind(v.mapId, v.playerId)
        .first<TimeTrialRow>();

      const previousBestSec = existingRun ? Number(existingRun.elapsed_sec) : null;
      const isNewPersonalBest = existingRun === null || v.elapsedSec < Number(existingRun.elapsed_sec);

      let storedRow: TimeTrialRow;
      if (isNewPersonalBest) {
        await db
          .prepare(
            'INSERT INTO time_trial_runs (map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, split_times_json, ghost_json, achieved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(map_id, player_id) DO UPDATE SET callsign = excluded.callsign, elapsed_sec = excluded.elapsed_sec, medal = excluded.medal, peak_speed_ms = excluded.peak_speed_ms, avg_speed_ms = excluded.avg_speed_ms, split_times_json = excluded.split_times_json, ghost_json = excluded.ghost_json, achieved_at = excluded.achieved_at'
          )
          .bind(
            v.mapId,
            v.playerId,
            v.callsign,
            v.elapsedSec,
            v.medal,
            v.peakSpeedMs,
            v.avgSpeedMs,
            v.splitTimesJson,
            v.ghostJson,
            nowMs
          )
          .run();
        storedRow = {
          map_id: v.mapId,
          player_id: v.playerId,
          callsign: v.callsign,
          elapsed_sec: v.elapsedSec,
          medal: v.medal,
          peak_speed_ms: v.peakSpeedMs,
          avg_speed_ms: v.avgSpeedMs,
          achieved_at: nowMs,
        };
      } else {
        storedRow = {
          ...existingRun,
          callsign: v.callsign,
        };
      }

      const [rank, totalRow] = await Promise.all([
        computeTimeTrialRank(db, v.mapId, Number(storedRow.elapsed_sec), Number(storedRow.achieved_at)),
        db
          .prepare('SELECT COUNT(*) AS cnt FROM time_trial_runs WHERE map_id = ?')
          .bind(v.mapId)
          .first<CountRow>(),
      ]);

      return jsonResponse(200, {
        ok: true,
        backend: 'd1',
        isNewPersonalBest,
        isNewWorldRecord: isNewPersonalBest && rank === 1,
        rank,
        totalEntries: Number(totalRow?.cnt ?? 1),
        entry: toTimeTrialEntry(storedRow, rank),
        previousBestSec,
      });
    }

    // 4. GET /api/leaderboards/career?sort=bluePlates&limit=25
    if (method === 'GET' && pathname === '/api/leaderboards/career') {
      const sortParam = url.searchParams.get('sort') ?? 'bluePlates';
      if (!isCareerSortMetric(sortParam)) {
        return jsonResponse(400, { error: 'Invalid sort metric.' });
      }
      const limit = clampLeaderboardLimit(url.searchParams.get('limit'));
      const orderBy = getCareerOrderBySql(sortParam);

      const [countRow, rowsRes] = await Promise.all([
        db
          .prepare(
            'SELECT COUNT(*) AS cnt FROM player_profiles WHERE matches_played > 0 OR top_speed_ms > 0 OR kills > 0 OR caps > 0 OR blue_plates > 0'
          )
          .first<CountRow>(),
        db
          .prepare(
            `SELECT player_id, callsign, matches_played, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, updated_at FROM player_profiles WHERE matches_played > 0 OR top_speed_ms > 0 OR kills > 0 OR caps > 0 OR blue_plates > 0 ORDER BY ${orderBy} LIMIT ?`
          )
          .bind(limit)
          .all<ProfileRow>(),
      ]);

      const entries = (rowsRes.results ?? []).map((r, i) => toCareerEntry(r, i + 1));
      const payload: CareerLeaderboardResponse = {
        sort: sortParam,
        backend: 'd1',
        totalPlayers: Number(countRow?.cnt ?? entries.length),
        entries,
      };
      return jsonResponse(200, payload);
    }

    // 5. POST /api/leaderboards/stats
    if (method === 'POST' && pathname === '/api/leaderboards/stats') {
      const parsedBody = await readJsonBodyWithLimit(
        request,
        LEADERBOARD_LIMITS.maxStatsBodyBytes
      );
      if (!parsedBody.ok) {
        return jsonResponse(parsedBody.status, { error: parsedBody.error });
      }

      const validated = validateCareerStatsSubmission(parsedBody.body);
      if (!validated.ok) {
        return jsonResponse(validated.status, { error: validated.error });
      }
      const v = validated.value;
      const secretHash = await hashPlayerTokenHex(v.playerToken);

      const existingProfile = await db
        .prepare(
          'SELECT player_id, secret_hash, callsign, matches_played, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, last_stats_at, last_tt_at, created_at, updated_at FROM player_profiles WHERE player_id = ?'
        )
        .bind(v.playerId)
        .first<ProfileRow>();

      if (existingProfile) {
        if (
          !existingProfile.secret_hash ||
          !constantTimeHexEqual(existingProfile.secret_hash, secretHash)
        ) {
          return jsonResponse(403, { error: 'Player profile token mismatch.' });
        }
      }

      const existingMatch = await db
        .prepare('SELECT match_id FROM submitted_matches WHERE match_id = ?')
        .bind(v.matchId)
        .first<{ match_id: string }>();

      if (existingMatch && existingProfile) {
        const rank = await computeCareerRankByBluePlates(db, existingProfile);
        return jsonResponse(200, {
          ok: true,
          backend: 'd1',
          duplicate: true,
          profile: toCareerEntry(existingProfile, rank),
        });
      }

      if (
        existingProfile &&
        Number(existingProfile.last_stats_at) > 0 &&
        nowMs - Number(existingProfile.last_stats_at) < LEADERBOARD_LIMITS.statsCooldownMs
      ) {
        return jsonResponse(429, { error: 'Please wait before submitting another match.' });
      }

      try {
        await db
          .prepare('INSERT INTO submitted_matches (match_id, player_id, created_at) VALUES (?, ?, ?)')
          .bind(v.matchId, v.playerId, nowMs)
          .run();
      } catch {
        // Concurrent duplicate submission race
        if (existingProfile) {
          const rank = await computeCareerRankByBluePlates(db, existingProfile);
          return jsonResponse(200, {
            ok: true,
            backend: 'd1',
            duplicate: true,
            profile: toCareerEntry(existingProfile, rank),
          });
        }
        return jsonResponse(409, { error: 'Duplicate matchId.' });
      }

      const winInc = v.won ? 1 : 0;
      if (existingProfile) {
        const nextTopSpeed = Math.max(Number(existingProfile.top_speed_ms), v.topSpeedMs);
        await db
          .prepare(
            'UPDATE player_profiles SET callsign = ?, matches_played = matches_played + 1, wins = wins + ?, kills = kills + ?, deaths = deaths + ?, caps = caps + ?, flag_returns = flag_returns + ?, blue_plates = blue_plates + ?, midair_hits = midair_hits + ?, gen_kills = gen_kills + ?, top_speed_ms = ?, total_score = total_score + ?, last_stats_at = ?, updated_at = ? WHERE player_id = ?'
          )
          .bind(
            v.callsign,
            winInc,
            v.kills,
            v.deaths,
            v.caps,
            v.flagReturns,
            v.bluePlates,
            v.midairHits,
            v.genKills,
            nextTopSpeed,
            v.score,
            nowMs,
            nowMs,
            v.playerId
          )
          .run();
        if (existingProfile.callsign !== v.callsign) {
          await db
            .prepare('UPDATE time_trial_runs SET callsign = ? WHERE player_id = ?')
            .bind(v.callsign, v.playerId)
            .run();
        }
      } else {
        await db
          .prepare(
            'INSERT INTO player_profiles (player_id, secret_hash, callsign, matches_played, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, last_stats_at, last_tt_at, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)'
          )
          .bind(
            v.playerId,
            secretHash,
            v.callsign,
            winInc,
            v.kills,
            v.deaths,
            v.caps,
            v.flagReturns,
            v.bluePlates,
            v.midairHits,
            v.genKills,
            v.topSpeedMs,
            v.score,
            nowMs,
            nowMs,
            nowMs
          )
          .run();
      }

      statsWriteCounter += 1;
      if (statsWriteCounter % 50 === 0) {
        await db
          .prepare('DELETE FROM submitted_matches WHERE created_at < ?')
          .bind(nowMs - MATCH_RETENTION_MS)
          .run();
      }

      const updatedProfile = await db
        .prepare(
          'SELECT player_id, callsign, matches_played, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, last_stats_at, last_tt_at, created_at, updated_at FROM player_profiles WHERE player_id = ?'
        )
        .bind(v.playerId)
        .first<ProfileRow>();

      if (!updatedProfile) {
        return jsonResponse(500, { error: 'Failed to read updated profile.' });
      }
      const rank = await computeCareerRankByBluePlates(db, updatedProfile);
      return jsonResponse(200, {
        ok: true,
        backend: 'd1',
        duplicate: false,
        profile: toCareerEntry(updatedProfile, rank),
      });
    }

    // 6. GET /api/leaderboards/me?playerId=<playerId>
    if (method === 'GET' && pathname === '/api/leaderboards/me') {
      const playerIdParam = url.searchParams.get('playerId');
      if (!isValidPlayerId(playerIdParam)) {
        return jsonResponse(400, { error: 'Valid playerId query parameter is required.' });
      }

      const [profileRow, ttRows] = await Promise.all([
        db
          .prepare(
            'SELECT player_id, callsign, matches_played, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, last_stats_at, last_tt_at, created_at, updated_at FROM player_profiles WHERE player_id = ?'
          )
          .bind(playerIdParam)
          .first<ProfileRow>(),
        db
          .prepare(
            'SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE player_id = ?'
          )
          .bind(playerIdParam)
          .all<TimeTrialRow>(),
      ]);

      let profile: CareerLeaderboardEntry | null = null;
      if (profileRow) {
        const rank = await computeCareerRankByBluePlates(db, profileRow);
        profile = toCareerEntry(profileRow, rank);
      }

      const timeTrials: Partial<Record<MapId, TimeTrialLeaderboardEntry>> = {};
      for (const row of ttRows.results ?? []) {
        if (!isMapId(row.map_id)) continue;
        const rank = await computeTimeTrialRank(
          db,
          row.map_id,
          Number(row.elapsed_sec),
          Number(row.achieved_at)
        );
        timeTrials[row.map_id] = toTimeTrialEntry(row, rank);
      }

      const payload: MyLeaderboardProfileResponse = {
        backend: 'd1',
        profile,
        timeTrials,
      };
      return jsonResponse(200, payload);
    }

    return jsonResponse(404, { error: 'Not found' });
  } catch (err) {
    console.error('[Starcrest D1 Leaderboard] Request failed:', err);
    return jsonResponse(500, { error: 'Leaderboard storage error.' });
  }
}
