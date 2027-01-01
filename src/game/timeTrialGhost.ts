import type { MapDefinition } from './maps';
import type { MapId, Vec3 } from './types';

export type GhostSourceId = 'wr' | 'pb' | 'gold_par';

export interface GhostStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface GhostSample {
  t: number; // seconds since Gate 0 crossed
  x: number;
  y: number;
  z: number;
  yaw: number;
  skiing: boolean;
  jetting: boolean;
}

export interface TimeTrialGhostRun {
  version: 1;
  mapId: MapId;
  source: GhostSourceId;
  holderCallsign?: string;
  elapsedSec: number;
  splitTimes: number[];
  // Flat packed array [t*100, x*10, y*10, z*10, yaw*100, flags] for compact JSON (~15-35 KB)
  packed: number[];
}

export interface SplitDeltaFeedback {
  gateIndex: number;
  totalGates: number;
  elapsedSec: number;
  deltaSec: number | null; // negative = ahead of ghost (faster), positive = behind
  source: GhostSourceId;
  holderCallsign?: string;
  formatted: string; // e.g. "-0.84s" or "+0.42s"
}

export const GHOST_STORAGE_PREFIX = 'starcrest_tt_ghost_v1_';
export const WR_GHOST_STORAGE_PREFIX = 'starcrest_tt_wr_ghost_v1_';
const SAMPLE_INTERVAL_SEC = 0.1; // 10 Hz
const MAX_GHOST_SAMPLES = 3000; // 300 seconds cap
const STRIDE = 6;
const FLAG_SKIING = 1;
const FLAG_JETTING = 2;

function resolveDefaultStorage(storage?: GhostStorageLike | null): GhostStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    const g = globalThis as { localStorage?: GhostStorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeGhostCallsign(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 20);
  return cleaned.length > 0 ? cleaned : undefined;
}

function wrapAngleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function packSample(
  out: number[],
  t: number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  skiing: boolean,
  jetting: boolean
): void {
  const flags = (skiing ? FLAG_SKIING : 0) | (jetting ? FLAG_JETTING : 0);
  out.push(
    Math.round(Math.max(0, t) * 100),
    Math.round(x * 10),
    Math.round(y * 10),
    Math.round(z * 10),
    Math.round(yaw * 100),
    flags
  );
}

function unpackAt(packed: number[], idx: number): GhostSample {
  const base = idx * STRIDE;
  const flags = packed[base + 5] | 0;
  return {
    t: packed[base] / 100,
    x: packed[base + 1] / 10,
    y: packed[base + 2] / 10,
    z: packed[base + 3] / 10,
    yaw: packed[base + 4] / 100,
    skiing: (flags & FLAG_SKIING) !== 0,
    jetting: (flags & FLAG_JETTING) !== 0,
  };
}

export class TimeTrialGhostRecorder {
  private packed: number[] = [];
  private lastSampleTime = -1;
  private lastState: GhostSample | null = null;

  reset(): void {
    this.packed = [];
    this.lastSampleTime = -1;
    this.lastState = null;
  }

  get sampleCount(): number {
    return Math.floor(this.packed.length / STRIDE);
  }

  record(
    elapsedSec: number,
    pos: Vec3,
    yaw: number,
    skiing: boolean,
    jetting: boolean
  ): void {
    if (!Number.isFinite(elapsedSec) || elapsedSec < 0) return;
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
    const safeYaw = Number.isFinite(yaw) ? yaw : 0;

    this.lastState = {
      t: elapsedSec,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      yaw: safeYaw,
      skiing,
      jetting,
    };

    const count = this.sampleCount;
    if (count >= MAX_GHOST_SAMPLES) return;

    if (count === 0) {
      packSample(this.packed, elapsedSec, pos.x, pos.y, pos.z, safeYaw, skiing, jetting);
      this.lastSampleTime = elapsedSec;
      return;
    }

    if (elapsedSec - this.lastSampleTime >= SAMPLE_INTERVAL_SEC - 1e-4) {
      packSample(this.packed, elapsedSec, pos.x, pos.y, pos.z, safeYaw, skiing, jetting);
      this.lastSampleTime = elapsedSec;
    }
  }

  finalize(mapId: MapId, elapsedSec: number, splitTimes: readonly number[]): TimeTrialGhostRun {
    const out = this.packed.slice();
    const safeElapsed = Math.max(0.01, Number.isFinite(elapsedSec) ? elapsedSec : 0.01);
    if (this.lastState) {
      const count = Math.floor(out.length / STRIDE);
      const lastT = count > 0 ? out[(count - 1) * STRIDE] / 100 : -1;
      if (count === 0 || safeElapsed - lastT > 0.015) {
        if (count < MAX_GHOST_SAMPLES) {
          packSample(
            out,
            safeElapsed,
            this.lastState.x,
            this.lastState.y,
            this.lastState.z,
            this.lastState.yaw,
            this.lastState.skiing,
            this.lastState.jetting
          );
        } else if (count > 0) {
          // Overwrite final slot with exact finish pose
          const base = (count - 1) * STRIDE;
          out[base] = Math.round(safeElapsed * 100);
          out[base + 1] = Math.round(this.lastState.x * 10);
          out[base + 2] = Math.round(this.lastState.y * 10);
          out[base + 3] = Math.round(this.lastState.z * 10);
          out[base + 4] = Math.round(this.lastState.yaw * 100);
          out[base + 5] =
            (this.lastState.skiing ? FLAG_SKIING : 0) | (this.lastState.jetting ? FLAG_JETTING : 0);
        }
      }
    }

    const cleanSplits = splitTimes.map((s) =>
      Number.isFinite(s) && s >= 0 ? Math.round(s * 1000) / 1000 : 0
    );

    return {
      version: 1,
      mapId,
      source: 'pb',
      elapsedSec: Math.round(safeElapsed * 1000) / 1000,
      splitTimes: cleanSplits,
      packed: out,
    };
  }
}

export function sampleGhostRun(
  run: TimeTrialGhostRun | null | undefined,
  elapsedSec: number
): GhostSample | null {
  if (!run || !Array.isArray(run.packed)) return null;
  const count = Math.floor(run.packed.length / STRIDE);
  if (count <= 0) return null;

  const t = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0;
  const first = unpackAt(run.packed, 0);
  if (count === 1 || t <= first.t) {
    return first;
  }
  const last = unpackAt(run.packed, count - 1);
  if (t >= last.t) {
    return last;
  }

  // Binary search for largest index lo with packed[lo].t <= t
  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    const midT = run.packed[mid * STRIDE] / 100;
    if (midT <= t) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = unpackAt(run.packed, lo);
  const b = unpackAt(run.packed, hi);
  const span = b.t - a.t;
  const alpha = span > 1e-5 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0;
  const dyaw = wrapAngleDelta(a.yaw, b.yaw);

  return {
    t,
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
    yaw: a.yaw + dyaw * alpha,
    skiing: alpha < 0.5 ? a.skiing : b.skiing,
    jetting: alpha < 0.5 ? a.jetting : b.jetting,
  };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Deterministic 10 Hz Gold-Par pace ghost racing smoothly through all 10 ski gates
 * so players always have a live rival & accurate per-gate split deltas on their very first run.
 */
export function buildParGhostForMap(map: MapDefinition): TimeTrialGhostRun {
  const gates = map.skiGates;
  const goldSec = Math.max(10, map.timeTrialParSec.gold);
  if (gates.length === 0) {
    return {
      version: 1,
      mapId: map.id,
      source: 'gold_par',
      elapsedSec: goldSec,
      splitTimes: [],
      packed: [],
    };
  }

  // Control knots are the gate centers (lowered ~2.2m from ring center to ski/jet line)
  const knots: Vec3[] = gates.map((g) => ({
    x: g.pos.x,
    y: Math.max(map.getHeight(g.pos.x, g.pos.z) + 0.5, g.pos.y - 2.0),
    z: g.pos.z,
  }));

  // Segment arc lengths for realistic constant-flow timing across all gates
  const segLens: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
    segLens.push(len);
    totalLen += len;
  }

  const splitTimes: number[] = [0];
  let accumLen = 0;
  for (let i = 0; i < segLens.length; i++) {
    accumLen += segLens[i];
    const splitSec = i === segLens.length - 1 ? goldSec : (accumLen / totalLen) * goldSec;
    splitTimes.push(Math.round(splitSec * 1000) / 1000);
  }

  const evalKnotSpline = (tSec: number): Vec3 => {
    if (knots.length === 1 || tSec <= 0) return { ...knots[0] };
    if (tSec >= goldSec) return { ...knots[knots.length - 1] };

    let seg = 0;
    for (let i = 0; i < splitTimes.length - 1; i++) {
      if (tSec >= splitTimes[i] && tSec <= splitTimes[i + 1]) {
        seg = i;
        break;
      }
    }
    const t0 = splitTimes[seg];
    const t1 = splitTimes[seg + 1];
    const u = t1 > t0 ? Math.max(0, Math.min(1, (tSec - t0) / (t1 - t0))) : 0;

    const p0 = knots[Math.max(0, seg - 1)];
    const p1 = knots[seg];
    const p2 = knots[Math.min(knots.length - 1, seg + 1)];
    const p3 = knots[Math.min(knots.length - 1, seg + 2)];

    const x = catmullRom(p0.x, p1.x, p2.x, p3.x, u);
    const z = catmullRom(p0.z, p1.z, p2.z, p3.z, u);
    const rawY = catmullRom(p0.y, p1.y, p2.y, p3.y, u);
    const groundY = map.getHeight(x, z);
    // Keep ghost cleanly above terrain with natural ski-arc cresting
    const y = Math.max(rawY, groundY + 0.35);
    return { x, y, z };
  };

  const packed: number[] = [];
  const stepCount = Math.min(MAX_GHOST_SAMPLES - 1, Math.max(2, Math.ceil(goldSec / SAMPLE_INTERVAL_SEC)));

  for (let i = 0; i <= stepCount; i++) {
    const t = i === stepCount ? goldSec : Math.min(goldSec, i * SAMPLE_INTERVAL_SEC);
    const cur = evalKnotSpline(t);
    const lookT = Math.min(goldSec, t + 0.08);
    const prevT = Math.max(0, t - 0.08);
    const ahead = evalKnotSpline(lookT);
    const behind = evalKnotSpline(prevT);
    const dx = ahead.x - behind.x;
    const dy = ahead.y - behind.y;
    const dz = ahead.z - behind.z;
    const yaw = Math.hypot(dx, dz) > 1e-4 ? Math.atan2(-dx, -dz) : gates[0].yaw;
    const groundY = map.getHeight(cur.x, cur.z);
    const ascending = dy > 0.25 || cur.y - groundY > 2.8;
    const skiing = !ascending;
    const jetting = ascending;
    packSample(packed, t, cur.x, cur.y, cur.z, yaw, skiing, jetting);
  }

  return {
    version: 1,
    mapId: map.id,
    source: 'gold_par',
    elapsedSec: goldSec,
    splitTimes,
    packed,
  };
}

export function validateStoredGhost(raw: unknown, expectedMapId: MapId): TimeTrialGhostRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (obj.mapId !== expectedMapId) return null;
  if (typeof obj.elapsedSec !== 'number' || !Number.isFinite(obj.elapsedSec) || obj.elapsedSec <= 0 || obj.elapsedSec > 3600) {
    return null;
  }
  if (!Array.isArray(obj.packed)) return null;
  const packed = obj.packed;
  if (packed.length < STRIDE * 2 || packed.length > MAX_GHOST_SAMPLES * STRIDE || packed.length % STRIDE !== 0) {
    return null;
  }
  for (let i = 0; i < packed.length; i++) {
    if (typeof packed[i] !== 'number' || !Number.isFinite(packed[i])) {
      return null;
    }
  }
  if (!Array.isArray(obj.splitTimes) || obj.splitTimes.length > 64) return null;
  const splitTimes: number[] = [];
  for (let i = 0; i < obj.splitTimes.length; i++) {
    const v = obj.splitTimes[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
    splitTimes.push(v);
  }
  const source: GhostSourceId =
    obj.source === 'wr' ? 'wr' : obj.source === 'gold_par' ? 'gold_par' : 'pb';
  const holderCallsign = sanitizeGhostCallsign(obj.holderCallsign);
  return {
    version: 1,
    mapId: expectedMapId,
    source,
    ...(holderCallsign ? { holderCallsign } : {}),
    elapsedSec: obj.elapsedSec,
    splitTimes,
    packed: packed as number[],
  };
}

export function loadStoredGhost(mapId: MapId, storage?: GhostStorageLike | null): TimeTrialGhostRun | null {
  const store = resolveDefaultStorage(storage);
  if (!store) return null;
  const key = `${GHOST_STORAGE_PREFIX}${mapId}`;
  try {
    const text = store.getItem(key);
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    const valid = validateStoredGhost(parsed, mapId);
    if (!valid) {
      // Discard corrupt/tampered entry cleanly so future loads don't re-parse junk
      try {
        store.removeItem(key);
      } catch {
        // ignore
      }
      return null;
    }
    return { ...valid, source: 'pb' };
  } catch {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
}

export function saveStoredGhostIfFaster(
  run: TimeTrialGhostRun,
  storage?: GhostStorageLike | null
): boolean {
  const valid = validateStoredGhost({ ...run, source: 'pb' }, run.mapId);
  if (!valid) return false;
  const store = resolveDefaultStorage(storage);
  if (!store) return false;
  const existing = loadStoredGhost(valid.mapId, store);
  if (existing && existing.elapsedSec <= valid.elapsedSec) {
    return false;
  }
  try {
    store.setItem(`${GHOST_STORAGE_PREFIX}${valid.mapId}`, JSON.stringify(valid));
    return true;
  } catch {
    return false;
  }
}

export function loadCachedWrGhost(
  mapId: MapId,
  storage?: GhostStorageLike | null
): TimeTrialGhostRun | null {
  const store = resolveDefaultStorage(storage);
  if (!store) return null;
  const key = `${WR_GHOST_STORAGE_PREFIX}${mapId}`;
  try {
    const text = store.getItem(key);
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    const valid = validateStoredGhost(parsed, mapId);
    if (!valid) {
      try {
        store.removeItem(key);
      } catch {
        // ignore
      }
      return null;
    }
    return { ...valid, source: 'wr' };
  } catch {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
}

export function saveCachedWrGhost(
  run: TimeTrialGhostRun,
  storage?: GhostStorageLike | null
): boolean {
  const valid = validateStoredGhost({ ...run, source: 'wr' }, run.mapId);
  if (!valid) return false;
  const store = resolveDefaultStorage(storage);
  if (!store) return false;
  try {
    store.setItem(`${WR_GHOST_STORAGE_PREFIX}${valid.mapId}`, JSON.stringify(valid));
    return true;
  } catch {
    return false;
  }
}

export function clearCachedWrGhost(mapId: MapId, storage?: GhostStorageLike | null): void {
  const store = resolveDefaultStorage(storage);
  if (!store) return;
  try {
    store.removeItem(`${WR_GHOST_STORAGE_PREFIX}${mapId}`);
  } catch {
    // ignore
  }
}

export function selectActiveGhostRun(
  preference: GhostSourceId,
  map: MapDefinition,
  storage?: GhostStorageLike | null
): TimeTrialGhostRun {
  if (preference === 'wr') {
    return (
      loadCachedWrGhost(map.id, storage) ??
      loadStoredGhost(map.id, storage) ??
      buildParGhostForMap(map)
    );
  }
  if (preference === 'pb') {
    return loadStoredGhost(map.id, storage) ?? buildParGhostForMap(map);
  }
  return buildParGhostForMap(map);
}

export function computeSplitDelta(
  gateIndex: number,
  totalGates: number,
  elapsedSec: number,
  refRun: TimeTrialGhostRun | null | undefined
): SplitDeltaFeedback {
  const source: GhostSourceId = refRun?.source ?? 'gold_par';
  let deltaSec: number | null = null;
  if (
    refRun &&
    gateIndex > 0 &&
    gateIndex < refRun.splitTimes.length &&
    Number.isFinite(refRun.splitTimes[gateIndex])
  ) {
    deltaSec = elapsedSec - refRun.splitTimes[gateIndex];
  } else if (refRun && gateIndex > 0 && totalGates > 1 && Number.isFinite(refRun.elapsedSec)) {
    const est = (refRun.elapsedSec * gateIndex) / (totalGates - 1);
    deltaSec = elapsedSec - est;
  }

  let formatted = '';
  if (deltaSec !== null && Number.isFinite(deltaSec)) {
    const sign = deltaSec <= 0 ? '' : '+';
    formatted = `${sign}${deltaSec.toFixed(2)}s`;
  }

  return {
    gateIndex,
    totalGates,
    elapsedSec,
    deltaSec,
    source,
    ...(refRun?.holderCallsign ? { holderCallsign: refRun.holderCallsign } : {}),
    formatted,
  };
}

/**
 * Computes the final split delta against the pre-finish ghost reference BEFORE
 * persisting and promoting a faster PB ghost so new PBs report their true margin beaten.
 * Preserves an active WR #1 ghost rival unless the new finish beats it.
 */
export function finalizeTimeTrialGhostRun(
  prevGhostRef: TimeTrialGhostRun | null | undefined,
  finishedGhost: TimeTrialGhostRun,
  totalGates: number,
  storage?: GhostStorageLike | null
): {
  savedNewGhost: boolean;
  nextActiveGhost: TimeTrialGhostRun | null;
  finalSplit: SplitDeltaFeedback;
} {
  const savedNewGhost = saveStoredGhostIfFaster(finishedGhost, storage);
  const finalSplit = computeSplitDelta(
    Math.max(1, totalGates - 1),
    totalGates,
    finishedGhost.elapsedSec,
    prevGhostRef
  );

  let nextActiveGhost: TimeTrialGhostRun | null;
  if (prevGhostRef?.source === 'wr') {
    if (finishedGhost.elapsedSec < prevGhostRef.elapsedSec) {
      nextActiveGhost = { ...finishedGhost, source: 'wr' };
    } else {
      nextActiveGhost = prevGhostRef;
    }
  } else {
    nextActiveGhost = savedNewGhost ? finishedGhost : (prevGhostRef ?? null);
  }

  return {
    savedNewGhost,
    nextActiveGhost,
    finalSplit,
  };
}
