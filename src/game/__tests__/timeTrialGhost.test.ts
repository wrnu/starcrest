import { describe, expect, it } from 'vitest';
import { MAP_ORDER, MAPS } from '../maps';
import {
  buildParGhostForMap,
  computeSplitDelta,
  finalizeTimeTrialGhostRun,
  clearCachedWrGhost,
  GHOST_STORAGE_PREFIX,
  loadCachedWrGhost,
  loadStoredGhost,
  saveCachedWrGhost,
  selectActiveGhostRun,
  sampleGhostRun,
  saveStoredGhostIfFaster,
  TimeTrialGhostRecorder,
} from '../timeTrialGhost';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('Ski Time-Trial PB Ghost Runner & Split Deltas (STARCREST-111)', () => {
  it('records at 10 Hz cadence, captures t=0 and exact finish, and interpolates positions + shortest-arc yaw', () => {
    const rec = new TimeTrialGhostRecorder();
    // Simulate 60 Hz ticks across 1.25s with yaw crossing the +-PI wrap boundary
    for (let i = 0; i <= 75; i++) {
      const t = i / 60;
      const yaw = t < 0.6 ? Math.PI - 0.15 : -Math.PI + 0.15;
      rec.record(t, { x: t * 20, y: 10 + t * 2, z: -t * 30 }, yaw, t < 0.5, t >= 0.5);
    }

    const run = rec.finalize('starfall_caldera', 1.25, [0, 0.62, 1.25]);
    expect(run.version).toBe(1);
    expect(run.mapId).toBe('starfall_caldera');
    expect(run.source).toBe('pb');
    expect(run.elapsedSec).toBeCloseTo(1.25, 2);
    expect(run.packed.length % 6).toBe(0);
    // ~10 Hz over 1.25s -> 13..15 samples
    expect(run.packed.length / 6).toBeGreaterThanOrEqual(12);
    expect(run.packed.length / 6).toBeLessThanOrEqual(16);

    // Mid-interval interpolation
    const mid = sampleGhostRun(run, 0.35);
    expect(mid).not.toBeNull();
    expect(mid!.x).toBeCloseTo(7.0, 0);
    expect(mid!.y).toBeCloseTo(10.7, 0);
    expect(mid!.z).toBeCloseTo(-10.5, 0);
    expect(mid!.skiing).toBe(true);

    // Shortest-arc wrap across +PI / -PI (must stay near +-PI, never jump through 0!)
    const across = sampleGhostRun(run, 0.55);
    expect(across).not.toBeNull();
    expect(Math.abs(across!.yaw)).toBeGreaterThan(2.5);

    // Clean start/end clamping
    const before = sampleGhostRun(run, -5);
    const after = sampleGhostRun(run, 99);
    expect(before!.t).toBe(0);
    expect(after!.t).toBeCloseTo(1.25, 2);
  });

  it('builds a deterministic terrain-following Gold-Par ghost across all 4 maps with 10 valid gate splits', () => {
    for (const id of MAP_ORDER) {
      const map = MAPS[id];
      const parA = buildParGhostForMap(map);
      const parB = buildParGhostForMap(map);

      expect(parA.version).toBe(1);
      expect(parA.mapId).toBe(id);
      expect(parA.source).toBe('gold_par');
      expect(parA.elapsedSec).toBe(map.timeTrialParSec.gold);
      expect(parA.splitTimes).toHaveLength(10);
      expect(parA.splitTimes[0]).toBe(0);
      expect(parA.splitTimes[9]).toBeCloseTo(map.timeTrialParSec.gold, 2);
      // Strictly deterministic
      expect(parA.packed).toEqual(parB.packed);

      // Every sampled point stays cleanly above terrain and finite
      for (let t = 0; t <= parA.elapsedSec; t += 2.5) {
        const s = sampleGhostRun(parA, t);
        expect(s).not.toBeNull();
        expect(Number.isFinite(s!.x)).toBe(true);
        expect(Number.isFinite(s!.y)).toBe(true);
        expect(Number.isFinite(s!.z)).toBe(true);
        const groundY = map.getHeight(s!.x, s!.z);
        expect(s!.y).toBeGreaterThanOrEqual(groundY + 0.15);
      }
    }
  });

  it('computes formatted ahead/behind split deltas accurately against PB or Gold-Par reference', () => {
    const par = buildParGhostForMap(MAPS.mistfall_valley);
    const g4Ref = par.splitTimes[4];

    const ahead = computeSplitDelta(4, 10, g4Ref - 0.84, par);
    expect(ahead.source).toBe('gold_par');
    expect(ahead.deltaSec).toBeCloseTo(-0.84, 2);
    expect(ahead.formatted).toBe('-0.84s');

    const pbRun = { ...par, source: 'pb' as const };
    const behind = computeSplitDelta(4, 10, g4Ref + 0.42, pbRun);
    expect(behind.source).toBe('pb');
    expect(behind.deltaSec).toBeCloseTo(0.42, 2);
    expect(behind.formatted).toBe('+0.42s');
  });

  it('persists faster PB ghosts, ignores slower runs, and discards corrupt/tampered localStorage payloads safely', () => {
    const storage = createMemoryStorage();
    const map = MAPS.starfall_caldera;
    const basePar = buildParGhostForMap(map);

    // Corrupt JSON -> cleanly discarded, returns null
    storage.setItem(`${GHOST_STORAGE_PREFIX}${map.id}`, '{not-valid-json');
    expect(loadStoredGhost(map.id, storage)).toBeNull();
    expect(storage.getItem(`${GHOST_STORAGE_PREFIX}${map.id}`)).toBeNull();

    // Tampered schema (wrong version / non-multiple-of-6 packed / NaN) -> cleanly discarded
    storage.setItem(
      `${GHOST_STORAGE_PREFIX}${map.id}`,
      JSON.stringify({ version: 99, mapId: map.id, elapsedSec: 12, splitTimes: [], packed: [1, 2, 3] })
    );
    expect(loadStoredGhost(map.id, storage)).toBeNull();

    // Save first PB (46.5s) -> succeeds
    const run1 = { ...basePar, source: 'pb' as const, elapsedSec: 46.5 };
    expect(saveStoredGhostIfFaster(run1, storage)).toBe(true);
    const loaded1 = loadStoredGhost(map.id, storage);
    expect(loaded1?.elapsedSec).toBe(46.5);
    expect(loaded1?.source).toBe('pb');

    // Slower run (49.2s) -> rejected, keeps 46.5s PB
    const runSlower = { ...basePar, source: 'pb' as const, elapsedSec: 49.2 };
    expect(saveStoredGhostIfFaster(runSlower, storage)).toBe(false);
    expect(loadStoredGhost(map.id, storage)?.elapsedSec).toBe(46.5);

    // Faster run (42.1s) -> replaces PB
    const runFaster = { ...basePar, source: 'pb' as const, elapsedSec: 42.1 };
    expect(saveStoredGhostIfFaster(runFaster, storage)).toBe(true);
    expect(loadStoredGhost(map.id, storage)?.elapsedSec).toBe(42.1);
  });

  it('computes final split delta against the pre-finish ghost BEFORE promoting a new PB (P1-REV-V17-2)', () => {
    const storage = createMemoryStorage();
    const map = MAPS.starfall_caldera;
    const goldPar = buildParGhostForMap(map); // e.g., 42.0s

    // First run beats Gold-Par by 2.34s -> finalSplit must report -2.34s vs gold_par (NOT 0.00s vs self!)
    const firstFinishSec = goldPar.elapsedSec - 2.34;
    const firstSplits = goldPar.splitTimes.map((t, i) => (i === 9 ? firstFinishSec : t));
    const firstRun = { ...goldPar, source: 'pb' as const, elapsedSec: firstFinishSec, splitTimes: firstSplits };

    const res1 = finalizeTimeTrialGhostRun(goldPar, firstRun, 10, storage);
    expect(res1.savedNewGhost).toBe(true);
    expect(res1.nextActiveGhost?.elapsedSec).toBeCloseTo(firstFinishSec, 2);
    expect(res1.finalSplit.source).toBe('gold_par');
    expect(res1.finalSplit.deltaSec).toBeCloseTo(-2.34, 2);
    expect(res1.finalSplit.formatted).toBe('-2.34s');

    // Second run beats previous PB by 1.12s -> finalSplit must report -1.12s vs pb (NOT 0.00s!)
    const secondFinishSec = firstFinishSec - 1.12;
    const secondSplits = firstSplits.map((t, i) => (i === 9 ? secondFinishSec : t));
    const secondRun = { ...firstRun, elapsedSec: secondFinishSec, splitTimes: secondSplits };

    const res2 = finalizeTimeTrialGhostRun(res1.nextActiveGhost, secondRun, 10, storage);
    expect(res2.savedNewGhost).toBe(true);
    expect(res2.nextActiveGhost?.elapsedSec).toBeCloseTo(secondFinishSec, 2);
    expect(res2.finalSplit.source).toBe('pb');
    expect(res2.finalSplit.deltaSec).toBeCloseTo(-1.12, 2);
    expect(res2.finalSplit.formatted).toBe('-1.12s');
  });

  it('supports cached WR #1 ghosts, fallback selection (wr -> pb -> gold_par), and preserves WR rival on slower finishes (STARCREST-168)', () => {
    const storage = createMemoryStorage();
    const map = MAPS.mistfall_valley;
    const par = buildParGhostForMap(map);

    // No WR and no PB -> falls back to Gold Par
    const fallback1 = selectActiveGhostRun('wr', map, storage);
    expect(fallback1.source).toBe('gold_par');

    // Save PB (49.5s) -> wr preference falls back to PB
    const pbRun = { ...par, source: 'pb' as const, elapsedSec: 49.5 };
    expect(saveStoredGhostIfFaster(pbRun, storage)).toBe(true);
    const fallback2 = selectActiveGhostRun('wr', map, storage);
    expect(fallback2.source).toBe('pb');
    expect(fallback2.elapsedSec).toBe(49.5);

    // Save cached WR #1 (44.2s by Valkyrie) -> wr preference picks WR #1
    const wrRun = { ...par, source: 'wr' as const, holderCallsign: 'Valkyrie', elapsedSec: 44.2 };
    expect(saveCachedWrGhost(wrRun, storage)).toBe(true);
    const loadedWr = loadCachedWrGhost(map.id, storage);
    expect(loadedWr?.source).toBe('wr');
    expect(loadedWr?.holderCallsign).toBe('Valkyrie');
    const selectedWr = selectActiveGhostRun('wr', map, storage);
    expect(selectedWr.source).toBe('wr');
    expect(selectedWr.elapsedSec).toBe(44.2);

    // pb & gold_par preferences still pick their respective ghosts
    expect(selectActiveGhostRun('pb', map, storage).source).toBe('pb');
    expect(selectActiveGhostRun('gold_par', map, storage).source).toBe('gold_par');

    // Racing WR (44.2s) and finishing at 46.8s (faster than PB 49.5s, slower than WR 44.2s):
    // saves new PB 46.8s, computes split vs WR, and keeps WR 44.2s as nextActiveGhost!
    const slowerThanWr = { ...par, source: 'pb' as const, elapsedSec: 46.8 };
    const fin1 = finalizeTimeTrialGhostRun(selectedWr, slowerThanWr, 10, storage);
    expect(fin1.savedNewGhost).toBe(true);
    expect(loadStoredGhost(map.id, storage)?.elapsedSec).toBe(46.8);
    expect(fin1.nextActiveGhost?.source).toBe('wr');
    expect(fin1.nextActiveGhost?.elapsedSec).toBe(44.2);
    expect(fin1.finalSplit.source).toBe('wr');

    // Beating WR (43.1s) promotes nextActiveGhost to new WR time
    const beatsWr = { ...par, source: 'pb' as const, elapsedSec: 43.1 };
    const fin2 = finalizeTimeTrialGhostRun(selectedWr, beatsWr, 10, storage);
    expect(fin2.savedNewGhost).toBe(true);
    expect(fin2.nextActiveGhost?.source).toBe('wr');
    expect(fin2.nextActiveGhost?.elapsedSec).toBe(43.1);

    clearCachedWrGhost(map.id, storage);
    expect(loadCachedWrGhost(map.id, storage)).toBeNull();
  });
});
