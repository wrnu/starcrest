import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  handleLeaderboardRequest,
  resetLeaderboardWorkerRateLimits,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../../../cloudflare/leaderboard';
import { createStarcrestServer } from '../../../server/src/index';
import { LeaderboardStore } from '../../../server/src/leaderboardStore';
import { MAP_ORDER, MAPS } from '../../game/maps';
import { buildParGhostForMap, type TimeTrialGhostRun } from '../../game/timeTrialGhost';
import type { MapId } from '../../game/types';
import {
  CAREER_SORT_METRICS,
  constantTimeHexEqual,
  hashPlayerTokenHex,
  validateCareerStatsSubmission,
  validateTimeTrialSubmission,
} from '../leaderboard';
import { MatchCareerSubmissionGuard } from '../leaderboardClient';

const VALID_PLAYER_A = 'player_alpha_1234567890';
const VALID_TOKEN_A = 'tok_alpha_secret_0123456789abcdef0123456789';
const VALID_PLAYER_B = 'player_bravo_1234567890';
const VALID_TOKEN_B = 'tok_bravo_secret_0123456789abcdef0123456789';

function makeScaledParGhost(mapId: MapId, scale: number): TimeTrialGhostRun {
  const base = buildParGhostForMap(MAPS[mapId]);
  const elapsedSec = Math.round(base.elapsedSec * scale * 1000) / 1000;
  const splitTimes = base.splitTimes.map((s, idx) =>
    idx === 0 ? 0 : idx === base.splitTimes.length - 1 ? elapsedSec : Math.round(s * scale * 1000) / 1000
  );
  const packed = base.packed.slice();
  for (let i = 0; i < packed.length; i += 6) {
    packed[i] = Math.round(packed[i] * scale);
  }
  return {
    version: 1,
    mapId,
    source: 'pb',
    elapsedSec,
    splitTimes,
    packed,
  };
}

function makeTimeTrialBody(opts: {
  playerId?: string;
  playerToken?: string;
  callsign?: string;
  mapId?: MapId;
  scale?: number;
  peakSpeedMs?: number;
  avgSpeedMs?: number;
  ghostOverride?: TimeTrialGhostRun;
}) {
  const mapId = opts.mapId ?? 'mistfall_valley';
  const ghost = opts.ghostOverride ?? makeScaledParGhost(mapId, opts.scale ?? 1.0);
  return {
    playerId: opts.playerId ?? VALID_PLAYER_A,
    playerToken: opts.playerToken ?? VALID_TOKEN_A,
    callsign: opts.callsign ?? 'Valkyrie',
    mapId,
    elapsedSec: ghost.elapsedSec,
    peakSpeedMs: opts.peakSpeedMs ?? 72.5,
    avgSpeedMs: opts.avgSpeedMs ?? 45.2,
    splitTimes: ghost.splitTimes,
    ghost,
  };
}

/**
 * Faithful in-memory D1 mock supporting every prepared query executed by cloudflare/leaderboard.ts.
 */
function createMockD1Database(): D1DatabaseLike {
  const profiles = new Map<string, Record<string, unknown>>();
  const ttRuns = new Map<string, Record<string, unknown>>(); // `${map_id}:${player_id}`
  const submittedMatches = new Map<string, { match_id: string; player_id: string; created_at: number }>();

  const isListed = (p: Record<string, unknown>): boolean =>
    Number(p.matches_played) > 0 ||
    Number(p.top_speed_ms) > 0 ||
    Number(p.kills) > 0 ||
    Number(p.caps) > 0 ||
    Number(p.blue_plates) > 0;

  const execQuery = (sql: string, params: unknown[]) => {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q === 'SELECT COUNT(*) AS cnt FROM time_trial_runs WHERE map_id = ?') {
      const mapId = String(params[0]);
      let cnt = 0;
      for (const r of ttRuns.values()) if (r.map_id === mapId) cnt++;
      return { rows: [{ cnt }] };
    }

    if (q.startsWith('SELECT COUNT(*) AS cnt FROM time_trial_runs WHERE map_id = ? AND (elapsed_sec < ?')) {
      const [mapId, elapsed, elapsed2, achieved] = params;
      let cnt = 0;
      for (const r of ttRuns.values()) {
        if (r.map_id !== mapId) continue;
        if (
          Number(r.elapsed_sec) < Number(elapsed) ||
          (Number(r.elapsed_sec) === Number(elapsed2) && Number(r.achieved_at) < Number(achieved))
        ) {
          cnt++;
        }
      }
      return { rows: [{ cnt }] };
    }

    if (q.startsWith('SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE map_id = ? ORDER BY elapsed_sec ASC, achieved_at ASC LIMIT ?')) {
      const mapId = String(params[0]);
      const limit = Number(params[1]);
      const list = Array.from(ttRuns.values())
        .filter((r) => r.map_id === mapId)
        .sort((a, b) => Number(a.elapsed_sec) - Number(b.elapsed_sec) || Number(a.achieved_at) - Number(b.achieved_at))
        .slice(0, limit);
      return { rows: list };
    }

    if (q.startsWith('SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, ghost_json, achieved_at FROM time_trial_runs WHERE map_id = ? AND player_id = ?')) {
      const row = ttRuns.get(`${params[0]}:${params[1]}`);
      return { rows: row ? [row] : [] };
    }

    if (q.startsWith('SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, ghost_json, achieved_at FROM time_trial_runs WHERE map_id = ? ORDER BY elapsed_sec ASC, achieved_at ASC LIMIT 1')) {
      const mapId = String(params[0]);
      const list = Array.from(ttRuns.values())
        .filter((r) => r.map_id === mapId)
        .sort((a, b) => Number(a.elapsed_sec) - Number(b.elapsed_sec) || Number(a.achieved_at) - Number(b.achieved_at));
      return { rows: list.slice(0, 1) };
    }

    if (q.startsWith('SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE map_id = ? AND player_id = ?')) {
      const row = ttRuns.get(`${params[0]}:${params[1]}`);
      return { rows: row ? [row] : [] };
    }

    if (q.startsWith('SELECT map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, achieved_at FROM time_trial_runs WHERE player_id = ?')) {
      const pid = String(params[0]);
      return { rows: Array.from(ttRuns.values()).filter((r) => r.player_id === pid) };
    }

    if (q.startsWith('SELECT player_id, secret_hash, callsign, top_speed_ms, last_tt_at FROM player_profiles WHERE player_id = ?')) {
      const p = profiles.get(String(params[0]));
      return { rows: p ? [{ ...p }] : [] };
    }

    if (q.startsWith('SELECT player_id, secret_hash, callsign, matches_played') && q.endsWith('WHERE player_id = ?')) {
      const p = profiles.get(String(params[0]));
      return { rows: p ? [{ ...p }] : [] };
    }

    if (q.startsWith('SELECT player_id, callsign, matches_played') && q.endsWith('WHERE player_id = ?')) {
      const p = profiles.get(String(params[0]));
      if (!p) return { rows: [] };
      const copy = { ...p };
      delete copy.secret_hash;
      return { rows: [copy] };
    }

    if (q.startsWith('INSERT INTO player_profiles (player_id, secret_hash, callsign, top_speed_ms, last_stats_at, last_tt_at, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0, ?, ?) ON CONFLICT(player_id) DO NOTHING')) {
      const [player_id, secret_hash, callsign, created_at, updated_at] = params;
      const key = String(player_id);
      if (!profiles.has(key)) {
        profiles.set(key, {
          player_id,
          secret_hash,
          callsign,
          matches_played: 0,
          wins: 0,
          kills: 0,
          deaths: 0,
          caps: 0,
          flag_returns: 0,
          blue_plates: 0,
          midair_hits: 0,
          gen_kills: 0,
          top_speed_ms: 0,
          total_score: 0,
          last_stats_at: 0,
          last_tt_at: 0,
          created_at,
          updated_at,
        });
      }
      return { rows: [] };
    }

    if (q.startsWith('INSERT INTO player_profiles (player_id, secret_hash, callsign, top_speed_ms, last_tt_at, created_at, updated_at)')) {
      const [player_id, secret_hash, callsign, top_speed_ms, last_tt_at, created_at, updated_at] = params;
      const key = String(player_id);
      if (profiles.has(key)) {
        throw new Error('UNIQUE constraint failed: player_profiles.player_id');
      }
      profiles.set(key, {
        player_id,
        secret_hash,
        callsign,
        matches_played: 0,
        wins: 0,
        kills: 0,
        deaths: 0,
        caps: 0,
        flag_returns: 0,
        blue_plates: 0,
        midair_hits: 0,
        gen_kills: 0,
        top_speed_ms,
        total_score: 0,
        last_stats_at: 0,
        last_tt_at,
        created_at,
        updated_at,
      });
      return { rows: [] };
    }

    if (q.startsWith('UPDATE player_profiles SET callsign = ?, top_speed_ms = MAX(top_speed_ms, ?), last_tt_at = ?, updated_at = ? WHERE player_id = ?')) {
      const [callsign, peak_speed_ms, last_tt_at, updated_at, player_id] = params;
      const p = profiles.get(String(player_id));
      if (p) {
        p.callsign = callsign;
        p.top_speed_ms = Math.max(Number(p.top_speed_ms), Number(peak_speed_ms));
        p.last_tt_at = last_tt_at;
        p.updated_at = updated_at;
      }
      return { rows: [] };
    }

    if (q === 'UPDATE time_trial_runs SET callsign = ? WHERE player_id = ?') {
      const [callsign, player_id] = params;
      for (const r of ttRuns.values()) {
        if (r.player_id === player_id) r.callsign = callsign;
      }
      return { rows: [] };
    }

    if (q.startsWith('INSERT INTO time_trial_runs')) {
      const [map_id, player_id, callsign, elapsed_sec, medal, peak_speed_ms, avg_speed_ms, split_times_json, ghost_json, achieved_at] = params;
      ttRuns.set(`${map_id}:${player_id}`, {
        map_id,
        player_id,
        callsign,
        elapsed_sec,
        medal,
        peak_speed_ms,
        avg_speed_ms,
        split_times_json,
        ghost_json,
        achieved_at,
      });
      return { rows: [] };
    }

    if (q.startsWith('SELECT COUNT(*) AS cnt FROM player_profiles WHERE (matches_played > 0')) {
      const [bp, bp2, kills, bp3, kills2, updatedAt] = params;
      let cnt = 0;
      for (const p of profiles.values()) {
        if (!isListed(p)) continue;
        if (
          Number(p.blue_plates) > Number(bp) ||
          (Number(p.blue_plates) === Number(bp2) && Number(p.kills) > Number(kills)) ||
          (Number(p.blue_plates) === Number(bp3) &&
            Number(p.kills) === Number(kills2) &&
            Number(p.updated_at) < Number(updatedAt))
        ) {
          cnt++;
        }
      }
      return { rows: [{ cnt }] };
    }

    if (q.startsWith('SELECT COUNT(*) AS cnt FROM player_profiles WHERE matches_played > 0')) {
      let cnt = 0;
      for (const p of profiles.values()) if (isListed(p)) cnt++;
      return { rows: [{ cnt }] };
    }

    if (q.startsWith('SELECT player_id, callsign, matches_played') && q.includes('ORDER BY')) {
      const limit = Number(params[0]);
      const listed = Array.from(profiles.values())
        .filter(isListed)
        .map((p) => {
          const copy = { ...p };
          delete copy.secret_hash;
          return copy;
        });
      if (q.includes('ORDER BY blue_plates DESC')) {
        listed.sort((a, b) => Number(b.blue_plates) - Number(a.blue_plates) || Number(b.kills) - Number(a.kills) || Number(a.updated_at) - Number(b.updated_at));
      } else if (q.includes('ORDER BY caps DESC')) {
        listed.sort((a, b) => Number(b.caps) - Number(a.caps) || Number(b.wins) - Number(a.wins) || Number(a.updated_at) - Number(b.updated_at));
      } else if (q.includes('ORDER BY kills DESC')) {
        listed.sort((a, b) => Number(b.kills) - Number(a.kills) || Number(b.wins) - Number(a.wins) || Number(a.updated_at) - Number(b.updated_at));
      } else if (q.includes('ORDER BY wins DESC')) {
        listed.sort((a, b) => Number(b.wins) - Number(a.wins) || Number(b.kills) - Number(a.kills) || Number(a.updated_at) - Number(b.updated_at));
      } else if (q.includes('ORDER BY top_speed_ms DESC')) {
        listed.sort((a, b) => Number(b.top_speed_ms) - Number(a.top_speed_ms) || Number(b.blue_plates) - Number(a.blue_plates) || Number(a.updated_at) - Number(b.updated_at));
      }
      return { rows: listed.slice(0, limit) };
    }

    if (q === 'SELECT match_id FROM submitted_matches WHERE match_id = ?') {
      const m = submittedMatches.get(String(params[0]));
      return { rows: m ? [{ match_id: m.match_id }] : [] };
    }

    if (q.startsWith('INSERT INTO submitted_matches')) {
      const [match_id, player_id, created_at] = params;
      if (submittedMatches.has(String(match_id))) {
        throw new Error('UNIQUE constraint failed: submitted_matches.match_id');
      }
      submittedMatches.set(String(match_id), {
        match_id: String(match_id),
        player_id: String(player_id),
        created_at: Number(created_at),
      });
      return { rows: [] };
    }

    if (q.startsWith('UPDATE player_profiles SET callsign = ?, matches_played = matches_played + 1')) {
      const [callsign, winInc, kills, deaths, caps, flagReturns, bluePlates, midairHits, genKills, nextTopSpeed, score, lastStatsAt, updatedAt, playerId] = params;
      const p = profiles.get(String(playerId));
      if (p) {
        p.callsign = callsign;
        p.matches_played = Number(p.matches_played) + 1;
        p.wins = Number(p.wins) + Number(winInc);
        p.kills = Number(p.kills) + Number(kills);
        p.deaths = Number(p.deaths) + Number(deaths);
        p.caps = Number(p.caps) + Number(caps);
        p.flag_returns = Number(p.flag_returns) + Number(flagReturns);
        p.blue_plates = Number(p.blue_plates) + Number(bluePlates);
        p.midair_hits = Number(p.midair_hits) + Number(midairHits);
        p.gen_kills = Number(p.gen_kills) + Number(genKills);
        p.top_speed_ms = Math.max(Number(p.top_speed_ms), Number(nextTopSpeed));
        p.total_score = Number(p.total_score) + Number(score);
        p.last_stats_at = Number(lastStatsAt);
        p.updated_at = Number(updatedAt);
      }
      return { rows: [] };
    }

    if (q.startsWith('INSERT INTO player_profiles (player_id, secret_hash, callsign, matches_played')) {
      const [player_id, secret_hash, callsign, wins, kills, deaths, caps, flag_returns, blue_plates, midair_hits, gen_kills, top_speed_ms, total_score, last_stats_at, created_at, updated_at] = params;
      const key = String(player_id);
      if (profiles.has(key)) {
        throw new Error('UNIQUE constraint failed: player_profiles.player_id');
      }
      profiles.set(key, {
        player_id,
        secret_hash,
        callsign,
        matches_played: 1,
        wins,
        kills,
        deaths,
        caps,
        flag_returns,
        blue_plates,
        midair_hits,
        gen_kills,
        top_speed_ms,
        total_score,
        last_stats_at,
        last_tt_at: 0,
        created_at,
        updated_at,
      });
      return { rows: [] };
    }

    if (q.startsWith('DELETE FROM submitted_matches WHERE created_at < ?')) {
      const cutoff = Number(params[0]);
      for (const [k, v] of submittedMatches) {
        if (v.created_at < cutoff) submittedMatches.delete(k);
      }
      return { rows: [] };
    }

    throw new Error(`Unhandled mock D1 SQL: ${q}`);
  };

  const makeStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return makeStmt(sql, values);
    },
    async first<T = unknown>(): Promise<T | null> {
      await Promise.resolve();
      const res = execQuery(sql, bound);
      return (res.rows[0] as T | undefined) ?? null;
    },
    async all<T = unknown>(): Promise<{ results?: T[] }> {
      await Promise.resolve();
      const res = execQuery(sql, bound);
      return { results: res.rows as T[] };
    },
    async run(): Promise<unknown> {
      await Promise.resolve();
      execQuery(sql, bound);
      return { success: true };
    },
  });

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
  };
}

describe('Shared Leaderboard Validation & Anti-Cheat (STARCREST-168)', () => {
  it('accepts valid buildParGhostForMap submissions across all 4 maps and computes authoritative medals', () => {
    for (const mapId of MAP_ORDER) {
      const goldBody = makeTimeTrialBody({ mapId, scale: 0.96 });
      const goldRes = validateTimeTrialSubmission(goldBody);
      expect(goldRes.ok).toBe(true);
      if (goldRes.ok) {
        expect(goldRes.value.medal).toBe('gold');
      }

      const silverBody = makeTimeTrialBody({ mapId, scale: 1.15 });
      const silverRes = validateTimeTrialSubmission(silverBody);
      expect(silverRes.ok).toBe(true);
      if (silverRes.ok) {
        expect(silverRes.value.medal).toBe('silver');
      }
    }
  });

  it('rejects teleporting ghosts, off-course gate-skipping ghosts, sub-12s runs, non-monotonic splits, and oversized ghosts', () => {
    // 1. Teleporting ghost (> 165 m/s jump between consecutive samples)
    const teleportGhost = makeScaledParGhost('mistfall_valley', 1.0);
    const jumpIdx = 20 * 6;
    teleportGhost.packed[jumpIdx + 1] += 2500; // +250m in 0.1s -> 2500 m/s
    const teleportRes = validateTimeTrialSubmission(
      makeTimeTrialBody({ mapId: 'mistfall_valley', ghostOverride: teleportGhost })
    );
    expect(teleportRes.ok).toBe(false);
    if (!teleportRes.ok) {
      expect(teleportRes.status).toBe(400);
      expect(teleportRes.error).toContain('teleport');
    }

    // 2. Off-course gate-skipping ghost (gradually offset all samples by 120m -> passes speed check, fails gate check)
    const offCourseGhost = makeScaledParGhost('mistfall_valley', 1.0);
    for (let i = 0; i < offCourseGhost.packed.length; i += 6) {
      offCourseGhost.packed[i + 1] += 1200; // +120m X offset
    }
    const gateRes = validateTimeTrialSubmission(
      makeTimeTrialBody({ mapId: 'mistfall_valley', ghostOverride: offCourseGhost })
    );
    expect(gateRes.ok).toBe(false);
    if (!gateRes.ok) {
      expect(gateRes.status).toBe(400);
      expect(gateRes.error).toContain('missed ski gate');
    }

    // 3. Sub-12s elapsed time
    const fastBody = makeTimeTrialBody({ mapId: 'mistfall_valley', scale: 0.2 });
    const fastRes = validateTimeTrialSubmission(fastBody);
    expect(fastRes.ok).toBe(false);
    if (!fastRes.ok) expect(fastRes.status).toBe(400);

    // 4. Non-monotonic splitTimes
    const badSplitsBody = makeTimeTrialBody({ mapId: 'mistfall_valley', scale: 1.0 });
    badSplitsBody.splitTimes = badSplitsBody.splitTimes.slice();
    badSplitsBody.splitTimes[4] = badSplitsBody.splitTimes[3] + 0.05;
    const splitsRes = validateTimeTrialSubmission(badSplitsBody);
    expect(splitsRes.ok).toBe(false);

    // 5. > 48 KiB ghost payload -> 413
    const hugeGhost = makeScaledParGhost('mistfall_valley', 1.0);
    while (JSON.stringify(hugeGhost).length <= 49_152) {
      const lastBase = hugeGhost.packed.length - 6;
      const nextT = hugeGhost.packed[lastBase] + 10;
      hugeGhost.packed.push(
        nextT,
        hugeGhost.packed[lastBase + 1],
        hugeGhost.packed[lastBase + 2],
        hugeGhost.packed[lastBase + 3],
        hugeGhost.packed[lastBase + 4],
        1
      );
    }
    const hugeRes = validateTimeTrialSubmission(
      makeTimeTrialBody({ mapId: 'mistfall_valley', ghostOverride: hugeGhost })
    );
    expect(hugeRes.ok).toBe(false);
    if (!hugeRes.ok) expect(hugeRes.status).toBe(413);
  });

  it('validates career stats submissions and enforces mathematical & range bounds', () => {
    const valid = validateCareerStatsSubmission({
      matchId: 'match_valid_001',
      playerId: VALID_PLAYER_A,
      playerToken: VALID_TOKEN_A,
      callsign: 'Valkyrie',
      mapId: 'skybridge_canyon',
      mode: 'ctf',
      source: 'multiplayer',
      durationSec: 420,
      won: true,
      kills: 14,
      deaths: 5,
      caps: 2,
      flagReturns: 3,
      bluePlates: 4,
      midairHits: 6,
      genKills: 1,
      topSpeedMs: 74.5,
      score: 320,
    });
    expect(valid.ok).toBe(true);

    // bluePlates > midairHits -> rejected
    const badBp = validateCareerStatsSubmission({
      matchId: 'match_bad_bp_002',
      playerId: VALID_PLAYER_A,
      playerToken: VALID_TOKEN_A,
      callsign: 'Valkyrie',
      mapId: 'skybridge_canyon',
      mode: 'ctf',
      source: 'solo',
      durationSec: 120,
      won: false,
      kills: 5,
      deaths: 2,
      caps: 0,
      flagReturns: 0,
      bluePlates: 5,
      midairHits: 3,
      genKills: 0,
      topSpeedMs: 52,
      score: 100,
    });
    expect(badBp.ok).toBe(false);

    // Combat duration < 10s -> rejected
    const shortMatch = validateCareerStatsSubmission({
      matchId: 'match_short_003',
      playerId: VALID_PLAYER_A,
      playerToken: VALID_TOKEN_A,
      callsign: 'Valkyrie',
      mapId: 'mistfall_valley',
      mode: 'dm',
      source: 'solo',
      durationSec: 6,
      won: true,
      kills: 1,
      deaths: 0,
      caps: 0,
      flagReturns: 0,
      bluePlates: 0,
      midairHits: 0,
      genKills: 0,
      topSpeedMs: 40,
      score: 10,
    });
    expect(shortMatch.ok).toBe(false);

    // Out-of-range kills -> rejected
    const badKills = validateCareerStatsSubmission({
      matchId: 'match_kills_004',
      playerId: VALID_PLAYER_A,
      playerToken: VALID_TOKEN_A,
      callsign: 'Valkyrie',
      mapId: 'mistfall_valley',
      mode: 'dm',
      source: 'solo',
      durationSec: 300,
      won: true,
      kills: 121,
      deaths: 0,
      caps: 0,
      flagReturns: 0,
      bluePlates: 0,
      midairHits: 0,
      genKills: 0,
      topSpeedMs: 40,
      score: 10,
    });
    expect(badKills.ok).toBe(false);
  });

  it('hashes player tokens consistently with constant-time comparison', async () => {
    const h1 = await hashPlayerTokenHex(VALID_TOKEN_A);
    const h2 = await hashPlayerTokenHex(VALID_TOKEN_A);
    const h3 = await hashPlayerTokenHex(VALID_TOKEN_B);
    expect(h1).toHaveLength(64);
    expect(constantTimeHexEqual(h1, h2)).toBe(true);
    expect(constantTimeHexEqual(h1, h3)).toBe(false);
  });
});

describe('Local Node LeaderboardStore Persistence & Semantics (STARCREST-168)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists atomically to disk, enforces token ownership, PB replacement, WR ranking, callsign propagation, idempotency, cooldown, and 5-metric career sorting', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-lb-'));
    tmpDirs.push(tmpDir);
    const filePath = path.join(tmpDir, 'leaderboards.json');

    const store = new LeaderboardStore(filePath);
    let now = 1_798_750_000_000;

    // Submit Player A initial run (scale 1.05 -> slower than Gold)
    const r1 = await store.submitTimeTrial(
      makeTimeTrialBody({ playerId: VALID_PLAYER_A, playerToken: VALID_TOKEN_A, callsign: 'Alpha', scale: 1.05 }),
      now
    );
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.data.isNewPersonalBest).toBe(true);
      expect(r1.data.isNewWorldRecord).toBe(true);
      expect(r1.data.rank).toBe(1);
    }

    // Cooldown (< 3s) -> 429
    const rCooldown = await store.submitTimeTrial(
      makeTimeTrialBody({ playerId: VALID_PLAYER_A, playerToken: VALID_TOKEN_A, callsign: 'Alpha', scale: 0.95 }),
      now + 1_000
    );
    expect(rCooldown.ok).toBe(false);
    if (!rCooldown.ok) expect(rCooldown.status).toBe(429);

    // Token mismatch for Player A -> 403
    const rSpoof = await store.submitTimeTrial(
      makeTimeTrialBody({ playerId: VALID_PLAYER_A, playerToken: VALID_TOKEN_B, callsign: 'Hacker', scale: 0.9 }),
      now + 5_000
    );
    expect(rSpoof.ok).toBe(false);
    if (!rSpoof.ok) expect(rSpoof.status).toBe(403);

    // Player B beats Player A -> becomes #1 WR
    now += 5_000;
    const r2 = await store.submitTimeTrial(
      makeTimeTrialBody({ playerId: VALID_PLAYER_B, playerToken: VALID_TOKEN_B, callsign: 'Bravo', scale: 0.92 }),
      now
    );
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.data.isNewWorldRecord).toBe(true);
      expect(r2.data.rank).toBe(1);
      expect(r2.data.totalEntries).toBe(2);
    }

    // Player A submits SLOWER run with NEW callsign -> keeps old best time, propagates callsign!
    now += 5_000;
    const r3 = await store.submitTimeTrial(
      makeTimeTrialBody({ playerId: VALID_PLAYER_A, playerToken: VALID_TOKEN_A, callsign: 'AlphaPrime', scale: 1.15 }),
      now
    );
    expect(r3.ok).toBe(true);
    if (r3.ok) {
      expect(r3.data.isNewPersonalBest).toBe(false);
      expect(r3.data.rank).toBe(2);
      expect(r3.data.entry.callsign).toBe('AlphaPrime');
    }

    // Career stats with matchId idempotency
    now += 6_000;
    const s1 = await store.submitCareerStats(
      {
        matchId: 'match_alpha_001',
        playerId: VALID_PLAYER_A,
        playerToken: VALID_TOKEN_A,
        callsign: 'AlphaPrime',
        mapId: 'mistfall_valley',
        mode: 'ctf',
        source: 'multiplayer',
        durationSec: 400,
        won: true,
        kills: 15,
        deaths: 4,
        caps: 3,
        flagReturns: 2,
        bluePlates: 6,
        midairHits: 9,
        genKills: 1,
        topSpeedMs: 79.4,
        score: 350,
      },
      now
    );
    expect(s1.ok).toBe(true);
    if (s1.ok) expect(s1.data.duplicate).toBe(false);

    // Duplicate matchId -> returns duplicate: true without double-counting
    const s1Dup = await store.submitCareerStats(
      {
        matchId: 'match_alpha_001',
        playerId: VALID_PLAYER_A,
        playerToken: VALID_TOKEN_A,
        callsign: 'AlphaPrime',
        mapId: 'mistfall_valley',
        mode: 'ctf',
        source: 'multiplayer',
        durationSec: 400,
        won: true,
        kills: 15,
        deaths: 4,
        caps: 3,
        flagReturns: 2,
        bluePlates: 6,
        midairHits: 9,
        genKills: 1,
        topSpeedMs: 79.4,
        score: 350,
      },
      now + 100
    );
    expect(s1Dup.ok).toBe(true);
    if (s1Dup.ok) {
      expect(s1Dup.data.duplicate).toBe(true);
      expect(s1Dup.data.profile.bluePlates).toBe(6);
      expect(s1Dup.data.profile.matchesPlayed).toBe(1);
    }

    // Player B submits career stats (higher kills & speed, fewer bluePlates/caps)
    const s2 = await store.submitCareerStats(
      {
        matchId: 'match_bravo_001',
        playerId: VALID_PLAYER_B,
        playerToken: VALID_TOKEN_B,
        callsign: 'Bravo',
        mapId: 'skybridge_canyon',
        mode: 'dm',
        source: 'solo',
        durationSec: 320,
        won: false,
        kills: 28,
        deaths: 7,
        caps: 0,
        flagReturns: 0,
        bluePlates: 2,
        midairHits: 4,
        genKills: 0,
        topSpeedMs: 88.2,
        score: 290,
      },
      now
    );
    expect(s2.ok).toBe(true);

    // Flush to disk and reload into a brand new LeaderboardStore instance
    await store.flush();
    const reloaded = new LeaderboardStore(filePath);

    const ttBoard = reloaded.getTimeTrialLeaderboard('mistfall_valley', 10);
    expect(ttBoard.ok).toBe(true);
    if (ttBoard.ok) {
      expect(ttBoard.data.worldRecord?.playerId).toBe(VALID_PLAYER_B);
      expect(ttBoard.data.entries.map((e) => e.callsign)).toEqual(['Bravo', 'AlphaPrime']);
    }

    const wrGhost = reloaded.getTimeTrialGhost('mistfall_valley');
    expect(wrGhost.ok).toBe(true);
    if (wrGhost.ok) {
      expect(wrGhost.data.rank).toBe(1);
      expect(wrGhost.data.ghost.source).toBe('wr');
      expect(wrGhost.data.ghost.holderCallsign).toBe('Bravo');
    }

    // Verify all 5 career sort metrics
    for (const metric of CAREER_SORT_METRICS) {
      const board = reloaded.getCareerLeaderboard(metric, 10);
      expect(board.ok).toBe(true);
      if (board.ok) {
        expect(board.data.entries).toHaveLength(2);
        const top = board.data.entries[0].playerId;
        if (metric === 'kills' || metric === 'topSpeedMs') {
          expect(top).toBe(VALID_PLAYER_B);
        } else {
          expect(top).toBe(VALID_PLAYER_A);
        }
      }
    }
  });
});

describe('Cloudflare Worker Edge D1 Leaderboard Handler (STARCREST-168)', () => {
  afterEach(() => {
    resetLeaderboardWorkerRateLimits();
  });

  it('returns 503 when STARCREST_DB binding is absent', async () => {
    const res = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial?map=mistfall_valley'),
      {}
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('handles all 6 D1 routes, enforces Origin on POST, and never leaks secret_hash', async () => {
    const db = createMockD1Database();
    const env = {
      STARCREST_DB: db,
      ALLOWED_ORIGINS: 'https://starcrest.wrnu.dev',
    };
    const now = 1_798_750_100_000;

    // Empty map returns 200 with null worldRecord
    const emptyRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial?map=mistfall_valley'),
      env,
      now
    );
    expect(emptyRes.status).toBe(200);
    const emptyJson = (await emptyRes.json()) as { backend: string; totalEntries: number; worldRecord: unknown };
    expect(emptyJson.backend).toBe('d1');
    expect(emptyJson.totalEntries).toBe(0);
    expect(emptyJson.worldRecord).toBeNull();

    // Missing ghost -> 404
    const noGhostRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial/ghost?map=mistfall_valley'),
      env,
      now
    );
    expect(noGhostRes.status).toBe(404);

    // Forbidden Origin on POST -> 403
    const badOriginRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify(makeTimeTrialBody({ mapId: 'mistfall_valley', scale: 0.95 })),
      }),
      env,
      now
    );
    expect(badOriginRes.status).toBe(403);

    // Valid POST time-trial -> 200 WR #1
    const postTtRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://starcrest.wrnu.dev',
        },
        body: JSON.stringify(makeTimeTrialBody({ mapId: 'mistfall_valley', scale: 0.95 })),
      }),
      env,
      now
    );
    expect(postTtRes.status).toBe(200);
    const postTtText = await postTtRes.text();
    expect(postTtText).not.toContain('secret_hash');
    const postTtJson = JSON.parse(postTtText) as { isNewWorldRecord: boolean; rank: number; backend: string };
    expect(postTtJson.backend).toBe('d1');
    expect(postTtJson.isNewWorldRecord).toBe(true);
    expect(postTtJson.rank).toBe(1);

    // GET WR ghost -> 200 with source 'wr'
    const ghostRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial/ghost?map=mistfall_valley'),
      env,
      now
    );
    expect(ghostRes.status).toBe(200);
    const ghostJson = (await ghostRes.json()) as { ghost: TimeTrialGhostRun; callsign: string };
    expect(ghostJson.ghost.source).toBe('wr');
    expect(ghostJson.ghost.holderCallsign).toBe('Valkyrie');

    // POST career stats -> 200, then duplicate -> duplicate: true
    const statsPayload = {
      matchId: 'cf_match_001',
      playerId: VALID_PLAYER_A,
      playerToken: VALID_TOKEN_A,
      callsign: 'Valkyrie',
      mapId: 'mistfall_valley',
      mode: 'ctf',
      source: 'multiplayer',
      durationSec: 360,
      won: true,
      kills: 11,
      deaths: 3,
      caps: 2,
      flagReturns: 1,
      bluePlates: 3,
      midairHits: 5,
      genKills: 1,
      topSpeedMs: 75.5,
      score: 260,
    };
    const postStats1 = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/stats', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://starcrest.wrnu.dev',
        },
        body: JSON.stringify(statsPayload),
      }),
      env,
      now
    );
    expect(postStats1.status).toBe(200);
    const stats1Text = await postStats1.text();
    expect(stats1Text).not.toContain('secret_hash');
    expect(JSON.parse(stats1Text).duplicate).toBe(false);

    const postStatsDup = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/stats', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://starcrest.wrnu.dev',
        },
        body: JSON.stringify(statsPayload),
      }),
      env,
      now + 100
    );
    expect(postStatsDup.status).toBe(200);
    expect((await postStatsDup.json()).duplicate).toBe(true);

    // GET career & GET me
    const careerRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/career?sort=bluePlates&limit=10'),
      env,
      now
    );
    expect(careerRes.status).toBe(200);
    const careerText = await careerRes.text();
    expect(careerText).not.toContain('secret_hash');
    expect(JSON.parse(careerText).entries[0].bluePlates).toBe(3);

    const meRes = await handleLeaderboardRequest(
      new Request(`https://starcrest.wrnu.dev/api/leaderboards/me?playerId=${VALID_PLAYER_A}`),
      env,
      now
    );
    expect(meRes.status).toBe(200);
    const meText = await meRes.text();
    expect(meText).not.toContain('secret_hash');
    const meJson = JSON.parse(meText) as {
      profile: { bluePlates: number } | null;
      timeTrials: Record<string, { rank: number }>;
    };
    expect(meJson.profile?.bluePlates).toBe(3);
    expect(meJson.timeTrials.mistfall_valley.rank).toBe(1);
  });

  it('handles concurrent first-time Time-Trial + Career Stats submissions without PRIMARY KEY races or orphaned submitted_matches', async () => {
    const db = createMockD1Database();
    const env = { STARCREST_DB: db };
    const now = 2_000_000;
    const freshPlayerId = 'player_fresh_race_9876543210';
    const freshToken = 'tok_fresh_race_secret_0123456789abcdef0123456789';

    const ttReq = new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://starcrest.wrnu.dev',
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: JSON.stringify(
        makeTimeTrialBody({
          playerId: freshPlayerId,
          playerToken: freshToken,
          callsign: 'FirstFlight',
          mapId: 'skybridge_canyon',
          scale: 0.92,
          peakSpeedMs: 88.4,
        })
      ),
    });

    const statsReq = new Request('https://starcrest.wrnu.dev/api/leaderboards/stats', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://starcrest.wrnu.dev',
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: JSON.stringify({
        playerId: freshPlayerId,
        playerToken: freshToken,
        matchId: 'match-first-tt-race-0001',
        callsign: 'FirstFlight',
        mapId: 'skybridge_canyon',
        mode: 'time_trial',
        source: 'solo',
        durationSec: 42,
        won: true,
        kills: 0,
        deaths: 0,
        caps: 0,
        flagReturns: 0,
        bluePlates: 0,
        midairHits: 0,
        genKills: 0,
        topSpeedMs: 74.1,
        score: 250,
      }),
    });

    const [ttRes, statsRes] = await Promise.all([
      handleLeaderboardRequest(ttReq, env, now),
      handleLeaderboardRequest(statsReq, env, now),
    ]);
    expect(ttRes.status).toBe(200);
    expect(statsRes.status).toBe(200);

    const ttJson = (await ttRes.json()) as { ok: boolean; isNewWorldRecord: boolean; rank: number };
    const statsJson = (await statsRes.json()) as {
      ok: boolean;
      duplicate?: boolean;
      profile: { matchesPlayed: number; topSpeedMs: number };
    };
    expect(ttJson.ok).toBe(true);
    expect(ttJson.isNewWorldRecord).toBe(true);
    expect(ttJson.rank).toBe(1);
    expect(statsJson.ok).toBe(true);
    expect(statsJson.duplicate).toBeFalsy();
    expect(statsJson.profile.matchesPlayed).toBe(1);

    // Final profile preserves MAX(top_speed_ms) across both concurrent writes and the WR ghost exists
    const meRes = await handleLeaderboardRequest(
      new Request(`https://starcrest.wrnu.dev/api/leaderboards/me?playerId=${freshPlayerId}`),
      env,
      now + 100
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      profile: { matchesPlayed: number; topSpeedMs: number } | null;
      timeTrials: Record<string, { rank: number }>;
    };
    expect(meJson.profile?.matchesPlayed).toBe(1);
    expect(meJson.profile?.topSpeedMs).toBeCloseTo(88.4, 2);
    expect(meJson.timeTrials.skybridge_canyon?.rank).toBe(1);

    // Token hijack attempt against the newly ensured profile still fails cleanly with 403 before touching submitted_matches
    const spoofRes = await handleLeaderboardRequest(
      new Request('https://starcrest.wrnu.dev/api/leaderboards/stats', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://starcrest.wrnu.dev',
          'CF-Connecting-IP': '198.51.100.43',
        },
        body: JSON.stringify({
          playerId: freshPlayerId,
          playerToken: VALID_TOKEN_B,
          matchId: 'match-spoof-attempt-0002',
          callsign: 'Spoofer',
          mapId: 'skybridge_canyon',
          mode: 'ctf',
          source: 'solo',
          durationSec: 60,
          won: true,
          kills: 5,
          deaths: 1,
          caps: 1,
          flagReturns: 0,
          bluePlates: 2,
          midairHits: 2,
          genKills: 0,
          topSpeedMs: 50,
          score: 300,
        }),
      }),
      env,
      now + 20_000
    );
    expect(spoofRes.status).toBe(403);
  });
});

describe('MatchCareerSubmissionGuard MP Deduplication (STARCREST-168)', () => {
  it('defers provisional MP onMatchEnd until authoritative server MatchSummaryPayload arrives and records exactly once', () => {
    const guard = new MatchCareerSubmissionGuard<{ bluePlates: number; source: string }>('mp-match-1');

    // 1. Provisional snap.matchEnded fires before server MatchSummaryPayload arrives -> defer
    const first = guard.onMatchEnd(
      { bluePlates: 0, source: 'provisional' },
      { isMp: true, authoritative: false }
    );
    expect(first).toEqual({ action: 'defer', matchId: 'mp-match-1' });
    expect(guard.isRecordedForCurrentMatch()).toBe(false);

    // 2. Authoritative server MatchSummaryPayload arrives -> record once with authoritative values
    const second = guard.onMatchEnd(
      { bluePlates: 4, source: 'authoritative' },
      { isMp: true, authoritative: true }
    );
    expect(second).toEqual({
      action: 'record',
      matchId: 'mp-match-1',
      payload: { bluePlates: 4, source: 'authoritative' },
    });
    expect(guard.isRecordedForCurrentMatch()).toBe(true);

    // 3. Any duplicate callback or fallback flush for the same match is ignored
    expect(
      guard.onMatchEnd({ bluePlates: 4, source: 'duplicate' }, { isMp: true, authoritative: true })
    ).toEqual({ action: 'ignore' });
    expect(guard.flushPendingFallback('mp-match-1')).toBeNull();

    // 4. Match resume / rematch resets guard with a new matchId
    guard.reset('mp-match-2');
    expect(guard.isRecordedForCurrentMatch()).toBe(false);
    const nextMatch = guard.onMatchEnd(
      { bluePlates: 2, source: 'authoritative' },
      { isMp: true, authoritative: true }
    );
    expect(nextMatch).toEqual({
      action: 'record',
      matchId: 'mp-match-2',
      payload: { bluePlates: 2, source: 'authoritative' },
    });
  });

  it('flushes deferred provisional MP summary once on disconnect/timeout if server summary never arrives', () => {
    const guard = new MatchCareerSubmissionGuard<{ kills: number }>('mp-match-dc');
    expect(guard.onMatchEnd({ kills: 7 }, { isMp: true, authoritative: false })).toEqual({
      action: 'defer',
      matchId: 'mp-match-dc',
    });

    const flushed = guard.flushPendingFallback('mp-match-dc');
    expect(flushed).toEqual({ matchId: 'mp-match-dc', payload: { kills: 7 } });
    // Second flush or late authoritative packet for same match is ignored
    expect(guard.flushPendingFallback('mp-match-dc')).toBeNull();
    expect(guard.onMatchEnd({ kills: 7 }, { isMp: true, authoritative: true })).toEqual({
      action: 'ignore',
    });
  });

  it('records solo matches immediately and prevents duplicate local career increments', () => {
    const guard = new MatchCareerSubmissionGuard<{ caps: number }>('solo-match-1');
    expect(guard.onMatchEnd({ caps: 3 }, { isMp: false, authoritative: true })).toEqual({
      action: 'record',
      matchId: 'solo-match-1',
      payload: { caps: 3 },
    });
    expect(guard.onMatchEnd({ caps: 3 }, { isMp: false, authoritative: true })).toEqual({
      action: 'ignore',
    });
  });
});

describe('Live Node HTTP /api/leaderboards/* Round-Trip (STARCREST-168)', () => {
  it('serves all 5 endpoints over HTTP with Cache-Control: no-store, Origin enforcement, and rate limits', async () => {
    const handle = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      disableTelemetry: true,
      leaderboardFilePath: null,
      allowedOrigins: ['http://127.0.0.1:5173'],
      leaderboardReadRateMax: 5,
    });
    const base = `http://127.0.0.1:${handle.port}`;

    try {
      // POST time-trial with forbidden origin -> 403
      const badOrig = await fetch(`${base}/api/leaderboards/time-trial`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify(makeTimeTrialBody({ mapId: 'skybridge_canyon', scale: 0.94 })),
      });
      expect(badOrig.status).toBe(403);

      // Valid POST time-trial -> 200
      const okTt = await fetch(`${base}/api/leaderboards/time-trial`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:5173',
        },
        body: JSON.stringify(makeTimeTrialBody({ mapId: 'skybridge_canyon', scale: 0.94 })),
      });
      expect(okTt.status).toBe(200);
      expect(okTt.headers.get('cache-control')).toBe('no-store');
      expect(okTt.headers.get('x-content-type-options')).toBe('nosniff');
      const ttData = (await okTt.json()) as { backend: string; isNewWorldRecord: boolean };
      expect(ttData.backend).toBe('local');
      expect(ttData.isNewWorldRecord).toBe(true);

      // GET time-trial board & ghost
      const boardRes = await fetch(`${base}/api/leaderboards/time-trial?map=skybridge_canyon`);
      expect(boardRes.status).toBe(200);
      expect(boardRes.headers.get('cache-control')).toBe('no-store');
      const boardJson = (await boardRes.json()) as { totalEntries: number };
      expect(boardJson.totalEntries).toBe(1);

      const ghostRes = await fetch(`${base}/api/leaderboards/time-trial/ghost?map=skybridge_canyon`);
      expect(ghostRes.status).toBe(200);
      const ghostJson = (await ghostRes.json()) as { ghost: TimeTrialGhostRun };
      expect(ghostJson.ghost.source).toBe('wr');

      // Hit remaining read rate limit (max 5 -> 6th returns 429)
      for (let i = 0; i < 3; i++) {
        const r = await fetch(`${base}/api/leaderboards/career?sort=bluePlates`);
        expect(r.status).toBe(200);
      }
      const limited = await fetch(`${base}/api/leaderboards/career?sort=bluePlates`);
      expect(limited.status).toBe(429);
    } finally {
      await handle.close();
    }
  });
});
