import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearTelemetryHistory,
  exportTelemetryJson,
  loadTelemetryHistory,
  MAX_STORED_REPORTS,
  saveTelemetryReport,
  TelemetryCollector,
} from '../telemetry';
import { createStarcrestServer, type StarcrestServerHandle } from '../../../server/src/index';
import { TelemetryStore } from '../../../server/src/telemetryStore';

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

describe('STARCREST-047 Telemetry Collector & Server Store', () => {
  const servers: StarcrestServerHandle[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.close();
    }
    while (tmpDirs.length > 0) {
      const d = tmpDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('computes accurate p50/p95/p99 frame times, stutters, and guards NaN/Infinity', () => {
    const col = new TelemetryCollector({
      mode: 'offline',
      mapName: 'Mistfall Valley',
      mapSize: 1400,
      team: 'crimson_talon',
    });

    // 90 frames at 16ms, 7 frames at 20ms, 2 frames at 38ms (>33ms), 1 frame at 60ms (>50ms)
    for (let i = 0; i < 90; i++) col.recordFrame(16, 1.2, 7.5, 72, 120000, 40, 25);
    for (let i = 0; i < 7; i++) col.recordFrame(20, 1.5, 9.0, 78, 125000, 40, 25);
    for (let i = 0; i < 2; i++) col.recordFrame(38, 2.0, 14.0, 84, 130000, 40, 25);
    col.recordFrame(60, 2.5, 22.0, 90, 140000, 40, 25);

    // Invalid frames must be ignored silently
    col.recordFrame(Number.NaN, 1, 1, 1, 1, 1, 1);
    col.recordFrame(Number.POSITIVE_INFINITY, 1, 1, 1, 1, 1, 1);
    col.recordFrame(-5, 1, 1, 1, 1, 1, 1);

    const rep = col.buildReport();
    expect(rep.schemaVersion).toBe(1);
    expect(rep.perf.stutters33ms).toBe(3);
    expect(rep.perf.stutters50ms).toBe(1);
    expect(rep.perf.frameTimeMsP50).toBeGreaterThanOrEqual(15.5);
    expect(rep.perf.frameTimeMsP50).toBeLessThanOrEqual(17.0);
    expect(rep.perf.frameTimeMsP95).toBeGreaterThanOrEqual(19.5);
    expect(rep.perf.frameTimeMsP95).toBeLessThanOrEqual(21.5);
    expect(rep.perf.frameTimeMsP99).toBeGreaterThanOrEqual(37.5);
    expect(rep.perf.drawCallsMax).toBe(90);
    expect(rep.perf.fpsAvg).toBeGreaterThan(50);
  });

  it('tracks gameplay stats, weapon accuracy, pings, and 16x16 spatial heatmaps', () => {
    const col = new TelemetryCollector({ mapSize: 1400, team: 'azure_spire' });
    col.recordPlayerStep(0.5, 0, 18, 0, 55, true, true, false, false, 3, false, true, 'light');
    col.recordPlayerStep(0.5, 10, 18, 0, 72, true, true, true, true, 4, true, true, 'light');
    col.recordShot('discus');
    col.recordShot('discus');
    col.recordHit('discus', 90, true, true, false);
    col.recordKill('discus', 100, -100);
    col.recordDeath(-50, 200);
    col.recordFlagEvent('grab');
    col.recordFlagEvent('capture');
    col.recordTerminalUse(45, true);
    col.recordBaseEvent('generator_kill');
    col.recordPing(32);
    col.recordPing(44);
    col.recordVoice(true);
    col.recordVoice(false);

    const rep = col.buildReport();
    expect(rep.gameplay.peakSpeedMs).toBe(72);
    expect(rep.gameplay.timeSkiingSec).toBe(1);
    expect(rep.gameplay.flagCarrierTimeSec).toBe(1);
    expect(rep.gameplay.oobCount).toBe(1);
    expect(rep.gameplay.classTimeSec.light).toBe(1);
    expect(rep.gameplay.weapons.discus.shots).toBe(2);
    expect(rep.gameplay.weapons.discus.hits).toBe(1);
    expect(rep.gameplay.weapons.discus.airshots).toBe(1);
    expect(rep.gameplay.weapons.discus.accuracyPct).toBe(50);
    expect(rep.gameplay.caps).toBe(1);
    expect(rep.gameplay.terminalUses).toBe(1);
    expect(rep.gameplay.generatorKills).toBe(1);
    expect(rep.gameplay.heatmap.gridSize).toBe(16);
    expect(rep.gameplay.heatmap.occupancy.length).toBe(256);
    expect(rep.gameplay.heatmap.kills.reduce((a, b) => a + b, 0)).toBe(1);
    expect(rep.gameplay.heatmap.deaths.reduce((a, b) => a + b, 0)).toBe(1);
    expect(rep.perf.jitterMs).toBe(12);
    expect(rep.perf.voicePlayed).toBe(1);
    expect(rep.perf.voiceSuppressed).toBe(1);
  });

  it('caps localStorage rolling history to 30 reports and exports valid JSON', () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < MAX_STORED_REPORTS + 5; i++) {
      const col = new TelemetryCollector({ mapSize: 1400 });
      col.recordFrame(16.6, 1, 6, 70, 100000, 30, 20);
      const rep = col.buildReport();
      rep.gameplay.sessionId = `sess_${i}`;
      saveTelemetryReport(rep, storage);
    }

    const loaded = loadTelemetryHistory(storage);
    expect(loaded.length).toBe(MAX_STORED_REPORTS);
    expect(loaded[0].gameplay.sessionId).toBe('sess_5');
    expect(loaded[loaded.length - 1].gameplay.sessionId).toBe(`sess_${MAX_STORED_REPORTS + 4}`);

    const exported = JSON.parse(exportTelemetryJson(undefined, storage));
    expect(exported.count).toBe(MAX_STORED_REPORTS);
    clearTelemetryHistory(storage);
    expect(loadTelemetryHistory(storage).length).toBe(0);
  });

  it('validates, rate-limits, persists NDJSON, and aggregates live HTTP /api/telemetry endpoints', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-tel-'));
    tmpDirs.push(tmpDir);
    const telPath = path.join(tmpDir, 'telemetry.ndjson');

    // Unit-check TelemetryStore rate limiting
    const unitStore = new TelemetryStore(path.join(tmpDir, 'unit.ndjson'));
    const sample = new TelemetryCollector({ mapSize: 1400 });
    sample.recordFrame(16, 1, 6, 74, 120000, 30, 20);
    sample.recordPlayerStep(5, 0, 18, 0, 62, true, true, false, false, 2, false, false, 'light');
    sample.recordShot('discus');
    sample.recordHit('discus', 90, true, false, false);
    const sampleJson = JSON.stringify(sample.buildReport());

    for (let i = 0; i < 12; i++) {
      expect(unitStore.ingestClientJson(sampleJson, '10.0.0.1').ok).toBe(true);
    }
    const limited = unitStore.ingestClientJson(sampleJson, '10.0.0.1');
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.status).toBe(429);

    // Live HTTP server check
    const srv = await createStarcrestServer({ port: 0, host: '127.0.0.1', telemetryFilePath: telPath });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;

    // Valid POST
    const okRes = await fetch(`${base}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: sampleJson,
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; id: string };
    expect(okBody.ok).toBe(true);
    expect(okBody.id.length).toBeGreaterThan(4);

    // Malformed schema -> 400
    const badRes = await fetch(`${base}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 999 }),
    });
    expect(badRes.status).toBe(400);

    // Oversized > 64 KiB -> 413
    const hugeRes = await fetch(`${base}/api/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 1, pad: 'x'.repeat(70_000) }),
    });
    expect(hugeRes.status).toBe(413);

    // GET /api/telemetry/summary
    const sumRes = await fetch(`${base}/api/telemetry/summary`);
    expect(sumRes.status).toBe(200);
    const summary = (await sumRes.json()) as ReturnType<TelemetryStore['getSummary']>;
    expect(summary.totalSessions).toBe(1);
    expect(summary.perf.medianFps).toBeGreaterThan(55);
    expect(summary.gameplay.classSharePct.light).toBe(100);
    expect(summary.gameplay.weaponStats.discus.accuracyPct).toBe(100);
    expect(summary.recentSessions.length).toBe(1);

    // Cached in-memory summary + async disk flush persistence across restarts
    const cached1 = srv.telemetry.getSummary();
    const cached2 = srv.telemetry.getSummary();
    expect(cached1).toBe(cached2);
    await srv.telemetry.flush();
    const reloaded = new TelemetryStore(telPath);
    expect(reloaded.getSummary().totalSessions).toBe(1);

    // Expired rate-limit IP keys are evicted and summary endpoint enforces rate limits
    const rlStore = new TelemetryStore(path.join(tmpDir, 'rl.ndjson'));
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 300; i++) {
      expect(rlStore.checkRateLimit(`192.0.2.${i}`, t0)).toBe(true);
    }
    expect(rlStore.getTrackedIpCount()).toBeGreaterThan(200);
    // Advance past 60s window -> stale IP entries pruned
    expect(rlStore.checkRateLimit('198.51.100.1', t0 + 120_000)).toBe(true);
    expect(rlStore.getTrackedIpCount()).toBe(1);

    for (let i = 0; i < 60; i++) {
      expect(rlStore.checkSummaryRateLimit('198.51.100.9', t0)).toBe(true);
    }
    expect(rlStore.checkSummaryRateLimit('198.51.100.9', t0)).toBe(false);
  });
});
