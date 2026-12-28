import fs from 'node:fs';
import path from 'node:path';
import {
  TELEMETRY_CLASS_IDS,
  TELEMETRY_WEAPON_IDS,
  type TelemetrySessionReport,
  type TelemetryWeaponId,
} from '../../src/game/telemetry';
import type { ArmorClassId, Team } from '../../src/game/types';

export const MAX_TELEMETRY_BODY_BYTES = 64 * 1024; // 64 KiB
export const MAX_IN_MEMORY_RECORDS = 2000;
export const MAX_TELEMETRY_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB rotation ceiling
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_MIN = 12;
const SUMMARY_RATE_LIMIT_MAX_PER_MIN = 60;
const MAX_TRACKED_RATE_LIMIT_IPS = 4096;

export interface StoredClientRecord {
  kind: 'client_session';
  id: string;
  receivedAtIso: string;
  report: TelemetrySessionReport;
}

export interface StoredServerMatchRecord {
  kind: 'server_match';
  id: string;
  receivedAtIso: string;
  roomCode: string;
  durationSec: number;
  humanCount: number;
  winner: Team | 'draw' | null;
  score: Record<Team, number>;
  tickMsP95: number;
  generatorUptimePct: number;
}

export type StoredTelemetryRecord = StoredClientRecord | StoredServerMatchRecord;

export interface TelemetrySummary {
  totalSessions: number;
  serverMatches: number;
  perf: {
    medianFps: number;
    p95FrameTimeMs: number;
    avgDrawCalls: number;
  };
  gameplay: {
    classSharePct: Record<ArmorClassId, number>;
    weaponStats: Record<
      TelemetryWeaponId,
      { shots: number; hits: number; kills: number; airshots: number; accuracyPct: number }
    >;
    avgSkiSpeedMs: number;
    avgPeakSpeedMs: number;
    avgMatchDurationSec: number;
    avgGeneratorUptimePct: number;
  };
  recentSessions: Array<{
    id: string;
    receivedAtIso: string;
    mode: string;
    mapName: string;
    durationSec: number;
    fpsAvg: number;
    kills: number;
    deaths: number;
    caps: number;
    peakSpeedMs: number;
  }>;
}

function clampFinite(v: unknown, min: number, max: number, fallback = 0): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v < min ? min : v > max ? max : v;
}

function cleanStr(v: unknown, maxLen: number, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  return v.replace(/[\r\n\0]/g, ' ').trim().slice(0, maxLen);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const res = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
  return Math.round(res * 100) / 100;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function sanitizeArray256(v: unknown): number[] {
  const out = new Array<number>(256).fill(0);
  if (!Array.isArray(v)) return out;
  const len = Math.min(256, v.length);
  for (let i = 0; i < len; i++) {
    out[i] = round2(clampFinite(v[i], 0, 1e6, 0));
  }
  return out;
}

export function validateAndSanitizeReport(raw: unknown): TelemetrySessionReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) return null;
  if (!obj.perf || typeof obj.perf !== 'object') return null;
  if (!obj.gameplay || typeof obj.gameplay !== 'object') return null;

  const p = obj.perf as Record<string, unknown>;
  const g = obj.gameplay as Record<string, unknown>;
  const vp = (p.viewport && typeof p.viewport === 'object'
    ? p.viewport
    : {}) as Record<string, unknown>;
  const scoreRaw = (g.score && typeof g.score === 'object'
    ? g.score
    : {}) as Record<string, unknown>;
  const classTimeRaw = (g.classTimeSec && typeof g.classTimeSec === 'object'
    ? g.classTimeSec
    : {}) as Record<string, unknown>;
  const weaponsRaw = (g.weapons && typeof g.weapons === 'object'
    ? g.weapons
    : {}) as Record<string, unknown>;
  const packRaw = (g.packActivations && typeof g.packActivations === 'object'
    ? g.packActivations
    : {}) as Record<string, unknown>;
  const hmRaw = (g.heatmap && typeof g.heatmap === 'object'
    ? g.heatmap
    : {}) as Record<string, unknown>;

  const weapons = {} as TelemetrySessionReport['gameplay']['weapons'];
  for (const wid of TELEMETRY_WEAPON_IDS) {
    const w = (weaponsRaw[wid] && typeof weaponsRaw[wid] === 'object'
      ? weaponsRaw[wid]
      : {}) as Record<string, unknown>;
    const shots = Math.round(clampFinite(w.shots, 0, 1e6));
    const hits = Math.round(clampFinite(w.hits, 0, 1e6));
    weapons[wid] = {
      shots,
      hits,
      directHits: Math.round(clampFinite(w.directHits, 0, 1e6)),
      kills: Math.round(clampFinite(w.kills, 0, 1e5)),
      airshots: Math.round(clampFinite(w.airshots, 0, 1e5)),
      damageDealt: round2(clampFinite(w.damageDealt, 0, 1e7)),
      selfBoosts: Math.round(clampFinite(w.selfBoosts, 0, 1e5)),
      accuracyPct: shots > 0 ? Math.min(100, round2((hits / shots) * 100)) : 0,
    };
  }

  const team: Team = g.team === 'azure_spire' ? 'azure_spire' : 'crimson_talon';
  const winner: Team | 'draw' | null =
    g.winner === 'crimson_talon' || g.winner === 'azure_spire' || g.winner === 'draw'
      ? g.winner
      : null;

  return {
    schemaVersion: 1,
    perf: {
      fpsAvg: round2(clampFinite(p.fpsAvg, 0, 1000)),
      fpsMin: round2(clampFinite(p.fpsMin, 0, 1000)),
      frameTimeMsP50: round2(clampFinite(p.frameTimeMsP50, 0, 2000)),
      frameTimeMsP95: round2(clampFinite(p.frameTimeMsP95, 0, 2000)),
      frameTimeMsP99: round2(clampFinite(p.frameTimeMsP99, 0, 2000)),
      stutters33ms: Math.round(clampFinite(p.stutters33ms, 0, 1e7)),
      stutters50ms: Math.round(clampFinite(p.stutters50ms, 0, 1e7)),
      simStepMsAvg: round2(clampFinite(p.simStepMsAvg, 0, 1000)),
      renderMsAvg: round2(clampFinite(p.renderMsAvg, 0, 1000)),
      drawCallsAvg: round2(clampFinite(p.drawCallsAvg, 0, 1e5)),
      drawCallsMax: Math.round(clampFinite(p.drawCallsMax, 0, 1e5)),
      trianglesAvg: Math.round(clampFinite(p.trianglesAvg, 0, 1e8)),
      trianglesMax: Math.round(clampFinite(p.trianglesMax, 0, 1e8)),
      geometries: Math.round(clampFinite(p.geometries, 0, 1e6)),
      textures: Math.round(clampFinite(p.textures, 0, 1e6)),
      dpr: round2(clampFinite(p.dpr, 0.5, 8, 1)),
      viewport: {
        width: Math.round(clampFinite(vp.width, 1, 16384, 1280)),
        height: Math.round(clampFinite(vp.height, 1, 16384, 720)),
      },
      quality: p.quality === 'balanced' ? 'balanced' : 'high',
      gpuRenderer: cleanStr(p.gpuRenderer, 128, 'unknown'),
      pingMsP50: round2(clampFinite(p.pingMsP50, 0, 5000)),
      pingMsP95: round2(clampFinite(p.pingMsP95, 0, 5000)),
      jitterMs: round2(clampFinite(p.jitterMs, 0, 5000)),
      reconcileCorrections: Math.round(clampFinite(p.reconcileCorrections, 0, 1e7)),
      hardSnaps: Math.round(clampFinite(p.hardSnaps, 0, 1e7)),
      voicePlayed: Math.round(clampFinite(p.voicePlayed, 0, 1e5)),
      voiceSuppressed: Math.round(clampFinite(p.voiceSuppressed, 0, 1e6)),
    },
    gameplay: {
      sessionId: cleanStr(g.sessionId, 64, `sc_${Date.now().toString(36)}`),
      startedAtIso: cleanStr(g.startedAtIso, 40, new Date().toISOString()),
      endedAtIso: cleanStr(g.endedAtIso, 40, new Date().toISOString()),
      durationSec: round2(clampFinite(g.durationSec, 0, 86400)),
      mode: g.mode === 'multiplayer' ? 'multiplayer' : 'offline',
      mapName: cleanStr(g.mapName, 64, 'Mistfall Valley'),
      mapSize: Math.round(clampFinite(g.mapSize, 100, 10000, 1400)),
      team,
      score: {
        crimson_talon: Math.round(clampFinite(scoreRaw.crimson_talon, 0, 255)),
        azure_spire: Math.round(clampFinite(scoreRaw.azure_spire, 0, 255)),
      },
      winner,
      kills: Math.round(clampFinite(g.kills, 0, 1e5)),
      deaths: Math.round(clampFinite(g.deaths, 0, 1e5)),
      caps: Math.round(clampFinite(g.caps, 0, 1e4)),
      peakSpeedMs: round2(clampFinite(g.peakSpeedMs, 0, 500)),
      avgSkiSpeedMs: round2(clampFinite(g.avgSkiSpeedMs, 0, 500)),
      timeSkiingSec: round2(clampFinite(g.timeSkiingSec, 0, 86400)),
      timeJettingSec: round2(clampFinite(g.timeJettingSec, 0, 86400)),
      timeAirborneSec: round2(clampFinite(g.timeAirborneSec, 0, 86400)),
      maxSkiChain: Math.round(clampFinite(g.maxSkiChain, 0, 1e5)),
      oobCount: Math.round(clampFinite(g.oobCount, 0, 1e5)),
      distanceTraveledM: round2(clampFinite(g.distanceTraveledM, 0, 1e7)),
      classTimeSec: {
        light: round2(clampFinite(classTimeRaw.light, 0, 86400)),
        medium: round2(clampFinite(classTimeRaw.medium, 0, 86400)),
        heavy: round2(clampFinite(classTimeRaw.heavy, 0, 86400)),
      },
      classSwitches: Math.round(clampFinite(g.classSwitches, 0, 1e4)),
      weapons,
      packActivations: {
        energy: Math.round(clampFinite(packRaw.energy, 0, 1e5)),
        shield: Math.round(clampFinite(packRaw.shield, 0, 1e5)),
        repair: Math.round(clampFinite(packRaw.repair, 0, 1e5)),
        ammo_pack: Math.round(clampFinite(packRaw.ammo_pack, 0, 1e5)),
        deploy_turret: Math.round(clampFinite(packRaw.deploy_turret, 0, 1e5)),
        deploy_inv: Math.round(clampFinite(packRaw.deploy_inv, 0, 1e5)),
        deploy_sensor: Math.round(clampFinite(packRaw.deploy_sensor, 0, 1e5)),
        sensor_jammer: Math.round(clampFinite(packRaw.sensor_jammer, 0, 1e5)),
      },
      beltGrenadesThrown: Math.round(clampFinite(g.beltGrenadesThrown, 0, 1e5)),
      flagGrabs: Math.round(clampFinite(g.flagGrabs, 0, 1e4)),
      flagCaptures: Math.round(clampFinite(g.flagCaptures, 0, 1e4)),
      flagDrops: Math.round(clampFinite(g.flagDrops, 0, 1e4)),
      flagReturns: Math.round(clampFinite(g.flagReturns, 0, 1e4)),
      flagPasses: Math.round(clampFinite(g.flagPasses, 0, 1e4)),
      flagCarrierTimeSec: round2(clampFinite(g.flagCarrierTimeSec, 0, 86400)),
      terminalUses: Math.round(clampFinite(g.terminalUses, 0, 1e4)),
      hpRepairedAtTerminal: round2(clampFinite(g.hpRepairedAtTerminal, 0, 1e7)),
      ammoRefilledCount: Math.round(clampFinite(g.ammoRefilledCount, 0, 1e4)),
      generatorKills: Math.round(clampFinite(g.generatorKills, 0, 1e4)),
      generatorRepairs: Math.round(clampFinite(g.generatorRepairs, 0, 1e4)),
      turretKills: Math.round(clampFinite(g.turretKills, 0, 1e4)),
      turretDeaths: Math.round(clampFinite(g.turretDeaths, 0, 1e4)),
      heatmap: {
        gridSize: 16,
        mapSize: Math.round(clampFinite(hmRaw.mapSize, 100, 10000, 1400)),
        occupancy: sanitizeArray256(hmRaw.occupancy),
        kills: sanitizeArray256(hmRaw.kills),
        deaths: sanitizeArray256(hmRaw.deaths),
      },
    },
  };
}

export class TelemetryStore {
  readonly filePath: string;
  private readonly ipTimestamps = new Map<string, number[]>();
  private readonly summaryIpTimestamps = new Map<string, number[]>();
  private readonly records: StoredTelemetryRecord[] = [];
  private cachedSummary: TelemetrySummary | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private dirReady = false;
  private diskDisabled = false;
  private ratePruneCounter = 0;
  private nextId = 1;

  constructor(explicitFilePath?: string, disableDisk?: boolean) {
    const envDisabled =
      typeof process !== 'undefined' &&
      String(process.env.DISABLE_TELEMETRY ?? '').trim().toLowerCase() === 'true';
    this.diskDisabled = Boolean(disableDisk ?? envDisabled);
    const envDir =
      (typeof process !== 'undefined' &&
        (process.env.TELEMETRY_DIR || process.env.STARCREST_TELEMETRY_DIR)) ||
      'data';
    this.filePath = explicitFilePath ?? path.resolve(envDir, 'telemetry.ndjson');
    if (!this.diskDisabled) {
      this.loadInitialRecords();
    }
  }

  private loadInitialRecords(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const content = fs.readFileSync(this.filePath, 'utf8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as StoredTelemetryRecord;
          if (parsed && (parsed.kind === 'client_session' || parsed.kind === 'server_match')) {
            this.records.push(parsed);
          }
        } catch {
          // Skip corrupted NDJSON lines gracefully
        }
      }
      if (this.records.length > MAX_IN_MEMORY_RECORDS) {
        this.records.splice(0, this.records.length - MAX_IN_MEMORY_RECORDS);
      }
    } catch {
      // Never fail startup on unreadable telemetry log
    }
  }

  private pruneRateLimitMap(map: Map<string, number[]>, cutoff: number): void {
    for (const [k, arr] of map) {
      let firstValid = 0;
      while (firstValid < arr.length && arr[firstValid] < cutoff) {
        firstValid++;
      }
      if (firstValid >= arr.length) {
        map.delete(k);
      } else if (firstValid > 0) {
        arr.splice(0, firstValid);
      }
    }
    while (map.size > MAX_TRACKED_RATE_LIMIT_IPS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  private checkWindowRateLimit(
    map: Map<string, number[]>,
    ip: string,
    maxPerMin: number,
    nowMs: number
  ): boolean {
    const key = ip || 'unknown';
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
    this.ratePruneCounter += 1;
    if (this.ratePruneCounter >= 64 || map.size > 256) {
      this.ratePruneCounter = 0;
      this.pruneRateLimitMap(map, cutoff);
    }

    let arr = map.get(key);
    if (arr) {
      let firstValid = 0;
      while (firstValid < arr.length && arr[firstValid] < cutoff) {
        firstValid++;
      }
      if (firstValid > 0) arr.splice(0, firstValid);
      if (arr.length === 0) {
        map.delete(key);
        arr = undefined;
      }
    }

    if (arr && arr.length >= maxPerMin) {
      return false;
    }

    if (!arr) {
      if (map.size >= MAX_TRACKED_RATE_LIMIT_IPS) {
        this.pruneRateLimitMap(map, cutoff);
      }
      arr = [nowMs];
      map.set(key, arr);
    } else {
      arr.push(nowMs);
    }
    return true;
  }

  checkRateLimit(ip: string, nowMs = Date.now()): boolean {
    return this.checkWindowRateLimit(this.ipTimestamps, ip, RATE_LIMIT_MAX_PER_MIN, nowMs);
  }

  checkSummaryRateLimit(ip: string, nowMs = Date.now()): boolean {
    return this.checkWindowRateLimit(
      this.summaryIpTimestamps,
      ip,
      SUMMARY_RATE_LIMIT_MAX_PER_MIN,
      nowMs
    );
  }

  /** Test/diagnostics helper: number of active rate-limit IP entries currently tracked. */
  getTrackedIpCount(): number {
    return this.ipTimestamps.size;
  }

  ingestClientJson(
    rawJson: string,
    clientIp: string
  ): { ok: true; id: string } | { ok: false; status: number; error: string } {
    if (Buffer.byteLength(rawJson, 'utf8') > MAX_TELEMETRY_BODY_BYTES) {
      return { ok: false, status: 413, error: 'Telemetry payload exceeds 64 KiB limit.' };
    }
    if (!this.checkRateLimit(clientIp)) {
      return { ok: false, status: 429, error: 'Telemetry rate limit exceeded (12/min).' };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, status: 400, error: 'Invalid JSON payload.' };
    }
    const sanitized = validateAndSanitizeReport(parsed);
    if (!sanitized) {
      return { ok: false, status: 400, error: 'Invalid telemetry report schema (expected schemaVersion 1).' };
    }

    const id = `tel_${Date.now().toString(36)}_${this.nextId++}`;
    const record: StoredClientRecord = {
      kind: 'client_session',
      id,
      receivedAtIso: new Date().toISOString(),
      report: sanitized,
    };
    this.appendRecord(record);
    return { ok: true, id };
  }

  recordServerMatch(input: Omit<StoredServerMatchRecord, 'kind' | 'id' | 'receivedAtIso'>): string {
    const id = `srv_${Date.now().toString(36)}_${this.nextId++}`;
    const record: StoredServerMatchRecord = {
      kind: 'server_match',
      id,
      receivedAtIso: new Date().toISOString(),
      ...input,
      durationSec: round2(clampFinite(input.durationSec, 0, 86400)),
      tickMsP95: round2(clampFinite(input.tickMsP95, 0, 1000)),
      generatorUptimePct: round2(clampFinite(input.generatorUptimePct, 0, 100, 100)),
    };
    this.appendRecord(record);
    return id;
  }

  private appendRecord(record: StoredTelemetryRecord): void {
    this.records.push(record);
    if (this.records.length > MAX_IN_MEMORY_RECORDS) {
      this.records.splice(0, this.records.length - MAX_IN_MEMORY_RECORDS);
    }
    this.cachedSummary = null;

    if (this.diskDisabled) return;
    const line = `${JSON.stringify(record)}\n`;
    this.writeQueue = this.writeQueue
      .then(() => this.appendLineAsync(line))
      .catch(() => {
        // Never crash game server on disk telemetry write error
      });
  }

  private async appendLineAsync(line: string): Promise<void> {
    if (this.diskDisabled) return;
    try {
      if (!this.dirReady) {
        await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
        this.dirReady = true;
      }
      try {
        const st = await fs.promises.stat(this.filePath);
        if (st.size >= MAX_TELEMETRY_FILE_BYTES) {
          await fs.promises.rename(this.filePath, `${this.filePath}.1`).catch(() => {});
        }
      } catch {
        // File may not exist yet
      }
      await fs.promises.appendFile(this.filePath, line, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EROFS' || code === 'EPERM') {
        this.diskDisabled = true;
      }
    }
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  readAllRecords(): StoredTelemetryRecord[] {
    return this.records.slice();
  }

  getSummary(): TelemetrySummary {
    if (this.cachedSummary) return this.cachedSummary;
    const records = this.records;
    const clientRecs: StoredClientRecord[] = [];
    const serverRecs: StoredServerMatchRecord[] = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (r.kind === 'client_session') clientRecs.push(r);
      else serverRecs.push(r);
    }

    const fpsList: number[] = [];
    const ftP95List: number[] = [];
    let drawCallsSum = 0;
    let drawCallsN = 0;
    let skiSpeedSum = 0;
    let skiSpeedN = 0;
    let peakSpeedSum = 0;
    let durationSum = 0;

    const classTotals: Record<ArmorClassId, number> = { light: 0, medium: 0, heavy: 0 };
    const weaponAgg = {} as TelemetrySummary['gameplay']['weaponStats'];
    for (const wid of TELEMETRY_WEAPON_IDS) {
      weaponAgg[wid] = { shots: 0, hits: 0, kills: 0, airshots: 0, accuracyPct: 0 };
    }

    for (let i = 0; i < clientRecs.length; i++) {
      const rep = clientRecs[i].report;
      if (rep.perf.fpsAvg > 0) fpsList.push(rep.perf.fpsAvg);
      if (rep.perf.frameTimeMsP95 > 0) ftP95List.push(rep.perf.frameTimeMsP95);
      if (rep.perf.drawCallsAvg > 0) {
        drawCallsSum += rep.perf.drawCallsAvg;
        drawCallsN += 1;
      }
      if (rep.gameplay.avgSkiSpeedMs > 0) {
        skiSpeedSum += rep.gameplay.avgSkiSpeedMs;
        skiSpeedN += 1;
      }
      peakSpeedSum += rep.gameplay.peakSpeedMs;
      durationSum += rep.gameplay.durationSec;

      for (const cid of TELEMETRY_CLASS_IDS) {
        classTotals[cid] += rep.gameplay.classTimeSec[cid] ?? 0;
      }
      for (const wid of TELEMETRY_WEAPON_IDS) {
        const w = rep.gameplay.weapons[wid];
        if (!w) continue;
        weaponAgg[wid].shots += w.shots;
        weaponAgg[wid].hits += w.hits;
        weaponAgg[wid].kills += w.kills;
        weaponAgg[wid].airshots += w.airshots;
      }
    }

    const totalClassTime = classTotals.light + classTotals.medium + classTotals.heavy;
    const classSharePct: Record<ArmorClassId, number> = {
      light: totalClassTime > 0 ? round2((classTotals.light / totalClassTime) * 100) : 0,
      medium: totalClassTime > 0 ? round2((classTotals.medium / totalClassTime) * 100) : 0,
      heavy: totalClassTime > 0 ? round2((classTotals.heavy / totalClassTime) * 100) : 0,
    };

    for (const wid of TELEMETRY_WEAPON_IDS) {
      const w = weaponAgg[wid];
      w.accuracyPct = w.shots > 0 ? Math.min(100, round2((w.hits / w.shots) * 100)) : 0;
    }

    let genUptimeSum = 0;
    for (let i = 0; i < serverRecs.length; i++) {
      genUptimeSum += serverRecs[i].generatorUptimePct;
    }

    const recentSessions = clientRecs
      .slice(-20)
      .reverse()
      .map((r) => ({
        id: r.id,
        receivedAtIso: r.receivedAtIso,
        mode: r.report.gameplay.mode,
        mapName: r.report.gameplay.mapName,
        durationSec: r.report.gameplay.durationSec,
        fpsAvg: r.report.perf.fpsAvg,
        kills: r.report.gameplay.kills,
        deaths: r.report.gameplay.deaths,
        caps: r.report.gameplay.caps,
        peakSpeedMs: r.report.gameplay.peakSpeedMs,
      }));

    const summary: TelemetrySummary = {
      totalSessions: clientRecs.length,
      serverMatches: serverRecs.length,
      perf: {
        medianFps: median(fpsList),
        p95FrameTimeMs: median(ftP95List),
        avgDrawCalls: drawCallsN > 0 ? round2(drawCallsSum / drawCallsN) : 0,
      },
      gameplay: {
        classSharePct,
        weaponStats: weaponAgg,
        avgSkiSpeedMs: skiSpeedN > 0 ? round2(skiSpeedSum / skiSpeedN) : 0,
        avgPeakSpeedMs: clientRecs.length > 0 ? round2(peakSpeedSum / clientRecs.length) : 0,
        avgMatchDurationSec: clientRecs.length > 0 ? round2(durationSum / clientRecs.length) : 0,
        avgGeneratorUptimePct:
          serverRecs.length > 0 ? round2(genUptimeSum / serverRecs.length) : 100,
      },
      recentSessions,
    };
    this.cachedSummary = summary;
    return summary;
  }
}
