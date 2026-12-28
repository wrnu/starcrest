import type { ArmorClassId, GraphicsQuality, PackId, Team } from './types';

export type TelemetryWeaponId =
  | 'discus'
  | 'chaingun'
  | 'grenade'
  | 'laser'
  | 'mortar'
  | 'plasma'
  | 'elf'
  | 'blaster'
  | 'targeter';

export const TELEMETRY_WEAPON_IDS: readonly TelemetryWeaponId[] = [
  'discus',
  'chaingun',
  'grenade',
  'laser',
  'mortar',
  'plasma',
  'elf',
  'blaster',
  'targeter',
];

export const TELEMETRY_CLASS_IDS: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];
export const TELEMETRY_PACK_IDS: readonly PackId[] = ['energy', 'shield', 'repair'];

export interface WeaponTelemetryStats {
  shots: number;
  hits: number;
  directHits: number;
  kills: number;
  airshots: number;
  damageDealt: number;
  selfBoosts: number;
  accuracyPct: number;
}

export interface PerfTelemetrySnapshot {
  fpsAvg: number;
  fpsMin: number;
  frameTimeMsP50: number;
  frameTimeMsP95: number;
  frameTimeMsP99: number;
  stutters33ms: number;
  stutters50ms: number;
  simStepMsAvg: number;
  renderMsAvg: number;
  drawCallsAvg: number;
  drawCallsMax: number;
  trianglesAvg: number;
  trianglesMax: number;
  geometries: number;
  textures: number;
  dpr: number;
  viewport: { width: number; height: number };
  quality: GraphicsQuality;
  gpuRenderer: string;
  pingMsP50: number;
  pingMsP95: number;
  jitterMs: number;
  reconcileCorrections: number;
  hardSnaps: number;
  voicePlayed: number;
  voiceSuppressed: number;
}

export interface TelemetryHeatmap {
  gridSize: 16;
  mapSize: number;
  occupancy: number[];
  kills: number[];
  deaths: number[];
}

export interface GameplayTelemetrySnapshot {
  sessionId: string;
  startedAtIso: string;
  endedAtIso: string;
  durationSec: number;
  mode: 'offline' | 'multiplayer';
  mapName: string;
  mapSize: number;
  team: Team;
  score: Record<Team, number>;
  winner: Team | 'draw' | null;
  kills: number;
  deaths: number;
  caps: number;
  peakSpeedMs: number;
  avgSkiSpeedMs: number;
  timeSkiingSec: number;
  timeJettingSec: number;
  timeAirborneSec: number;
  maxSkiChain: number;
  oobCount: number;
  distanceTraveledM: number;
  classTimeSec: Record<ArmorClassId, number>;
  classSwitches: number;
  weapons: Record<TelemetryWeaponId, WeaponTelemetryStats>;
  packActivations: Record<PackId, number>;
  beltGrenadesThrown: number;
  flagGrabs: number;
  flagCaptures: number;
  flagDrops: number;
  flagReturns: number;
  flagPasses: number;
  flagCarrierTimeSec: number;
  terminalUses: number;
  hpRepairedAtTerminal: number;
  ammoRefilledCount: number;
  generatorKills: number;
  generatorRepairs: number;
  turretKills: number;
  turretDeaths: number;
  heatmap: TelemetryHeatmap;
}

export interface TelemetrySessionReport {
  schemaVersion: 1;
  perf: PerfTelemetrySnapshot;
  gameplay: GameplayTelemetrySnapshot;
}

export interface TelemetryLiveOverlay {
  fps: number;
  frameTimeMsP95: number;
  drawCalls: number;
  triangles: number;
  pingMs: number;
  accuracyPct: number;
  peakSpeedMs: number;
  armorClass: ArmorClassId;
  weapon: string;
  stutters33ms: number;
  voicePlayed: number;
  voiceSuppressed: number;
}

export const TELEMETRY_STORAGE_KEY = 'starcrest_telemetry_v1';
export const MAX_STORED_REPORTS = 30;

// Fixed histogram configuration for zero-allocation full-session percentiles
// Frame time: 0..200ms in 0.5ms bins (400 bins + 1 overflow bin)
const FT_BIN_MS = 0.5;
const FT_BIN_COUNT = 401;
// Ping: 0..500ms in 2ms bins (250 bins + 1 overflow bin)
const PING_BIN_MS = 2;
const PING_BIN_COUNT = 251;
const RING_SIZE = 300;
const HEATMAP_GRID = 16;
const HEATMAP_CELLS = HEATMAP_GRID * HEATMAP_GRID;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function makeSessionId(): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `sc_${Date.now().toString(36)}_${rand}`;
}

function histogramPercentile(
  bins: Uint32Array,
  total: number,
  binWidth: number,
  percentile: number
): number {
  if (total <= 0) return 0;
  const target = Math.max(1, Math.ceil(total * percentile));
  let acc = 0;
  for (let i = 0; i < bins.length; i++) {
    acc += bins[i];
    if (acc >= target) {
      return round2((i + 0.5) * binWidth);
    }
  }
  return round2((bins.length - 1) * binWidth);
}

export interface TelemetrySessionMeta {
  mode: 'offline' | 'multiplayer';
  mapName: string;
  mapSize: number;
  team: Team;
  quality?: GraphicsQuality;
  dpr?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  gpuRenderer?: string;
}

/**
 * Zero-GC per-frame performance and gameplay telemetry collector.
 * Uses pre-allocated typed arrays (ring buffer + fixed histograms + 16x16 heatmaps)
 * so recordFrame() and recordGameplayStep() perform zero heap allocations.
 */
export class TelemetryCollector {
  // Pre-allocated performance buffers
  private readonly frameRing = new Float32Array(RING_SIZE);
  private frameRingIdx = 0;
  private frameRingCount = 0;
  private readonly ftHistogram = new Uint32Array(FT_BIN_COUNT);
  private readonly pingHistogram = new Uint32Array(PING_BIN_COUNT);

  // Running perf accumulators
  private frameCount = 0;
  private totalFrameMs = 0;
  private minFps = Infinity;
  private stutters33ms = 0;
  private stutters50ms = 0;
  private simStepMsSum = 0;
  private renderMsSum = 0;
  private drawCallsSum = 0;
  private drawCallsMax = 0;
  private lastDrawCalls = 0;
  private trianglesSum = 0;
  private trianglesMax = 0;
  private lastTriangles = 0;
  private geometries = 0;
  private textures = 0;
  private dpr = 1;
  private viewportWidth = 1280;
  private viewportHeight = 720;
  private quality: GraphicsQuality = 'high';
  private gpuRenderer = 'unknown';

  // Network & voice perf counters
  private pingSamples = 0;
  private lastPingMs = -1;
  private jitterDiffSum = 0;
  private jitterCount = 0;
  private reconcileCorrections = 0;
  private hardSnaps = 0;
  private voicePlayed = 0;
  private voiceSuppressed = 0;

  // Session metadata & gameplay stats
  private sessionId = makeSessionId();
  private startedAtIso = new Date().toISOString();
  private mode: 'offline' | 'multiplayer' = 'offline';
  private mapName = 'Mistfall Valley';
  private mapSize = 700;
  private team: Team = 'crimson_talon';
  private scoreCt = 0;
  private scoreAs = 0;
  private winner: Team | 'draw' | null = null;
  private durationSec = 0;
  private kills = 0;
  private deaths = 0;
  private caps = 0;
  private peakSpeedMs = 0;
  private skiSpeedWeightedSum = 0;
  private timeSkiingSec = 0;
  private timeJettingSec = 0;
  private timeAirborneSec = 0;
  private maxSkiChain = 0;
  private oobCount = 0;
  private wasOob = false;
  private distanceTraveledM = 0;
  private hasPrevPos = false;
  private prevPosX = 0;
  private prevPosY = 0;
  private prevPosZ = 0;

  private readonly classTimeSec: Record<ArmorClassId, number> = {
    light: 0,
    medium: 0,
    heavy: 0,
  };
  private classSwitches = 0;

  private readonly weapons: Record<TelemetryWeaponId, WeaponTelemetryStats> = {
    discus: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    chaingun: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    grenade: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    laser: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    mortar: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    plasma: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    elf: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    blaster: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
    targeter: { shots: 0, hits: 0, directHits: 0, kills: 0, airshots: 0, damageDealt: 0, selfBoosts: 0, accuracyPct: 0 },
  };

  private readonly packActivations: Record<PackId, number> = {
    energy: 0,
    shield: 0,
    repair: 0,
    ammo_pack: 0,
    deploy_turret: 0,
    deploy_inv: 0,
    deploy_sensor: 0,
      sensor_jammer: 0,
  };

  private beltGrenadesThrown = 0;
  private flagGrabs = 0;
  private flagCaptures = 0;
  private flagDrops = 0;
  private flagReturns = 0;
  private flagPasses = 0;
  private flagCarrierTimeSec = 0;
  private terminalUses = 0;
  private hpRepairedAtTerminal = 0;
  private ammoRefilledCount = 0;
  private generatorKills = 0;
  private generatorRepairs = 0;
  private turretKills = 0;
  private turretDeaths = 0;

  // Pre-allocated 16x16 spatial heatmaps
  private readonly heatmapOccupancy = new Float32Array(HEATMAP_CELLS);
  private readonly heatmapKills = new Uint32Array(HEATMAP_CELLS);
  private readonly heatmapDeaths = new Uint32Array(HEATMAP_CELLS);

  // Reusable live overlay object (updated in-place when requested)
  private readonly liveOverlayScratch: TelemetryLiveOverlay = {
    fps: 0,
    frameTimeMsP95: 0,
    drawCalls: 0,
    triangles: 0,
    pingMs: 0,
    accuracyPct: 0,
    peakSpeedMs: 0,
    armorClass: 'medium',
    weapon: 'discus',
    stutters33ms: 0,
    voicePlayed: 0,
    voiceSuppressed: 0,
  };

  constructor(meta?: Partial<TelemetrySessionMeta>) {
    this.reset(meta);
  }

  reset(meta?: Partial<TelemetrySessionMeta>): void {
    this.frameRing.fill(0);
    this.frameRingIdx = 0;
    this.frameRingCount = 0;
    this.ftHistogram.fill(0);
    this.pingHistogram.fill(0);

    this.frameCount = 0;
    this.totalFrameMs = 0;
    this.minFps = Infinity;
    this.stutters33ms = 0;
    this.stutters50ms = 0;
    this.simStepMsSum = 0;
    this.renderMsSum = 0;
    this.drawCallsSum = 0;
    this.drawCallsMax = 0;
    this.lastDrawCalls = 0;
    this.trianglesSum = 0;
    this.trianglesMax = 0;
    this.lastTriangles = 0;
    this.geometries = 0;
    this.textures = 0;
    if (meta?.dpr !== undefined && Number.isFinite(meta.dpr)) this.dpr = meta.dpr;
    if (meta?.viewportWidth !== undefined && Number.isFinite(meta.viewportWidth)) {
      this.viewportWidth = Math.max(1, Math.round(meta.viewportWidth));
    }
    if (meta?.viewportHeight !== undefined && Number.isFinite(meta.viewportHeight)) {
      this.viewportHeight = Math.max(1, Math.round(meta.viewportHeight));
    }
    if (meta?.quality) this.quality = meta.quality;
    if (meta?.gpuRenderer) this.gpuRenderer = meta.gpuRenderer.slice(0, 128);

    this.pingSamples = 0;
    this.lastPingMs = -1;
    this.jitterDiffSum = 0;
    this.jitterCount = 0;
    this.reconcileCorrections = 0;
    this.hardSnaps = 0;
    this.voicePlayed = 0;
    this.voiceSuppressed = 0;

    this.sessionId = makeSessionId();
    this.startedAtIso = new Date().toISOString();
    if (meta?.mode) this.mode = meta.mode;
    if (meta?.mapName) this.mapName = meta.mapName;
    if (meta?.mapSize !== undefined && Number.isFinite(meta.mapSize) && meta.mapSize > 0) {
      this.mapSize = meta.mapSize;
    }
    if (meta?.team) this.team = meta.team;
    this.scoreCt = 0;
    this.scoreAs = 0;
    this.winner = null;
    this.durationSec = 0;
    this.kills = 0;
    this.deaths = 0;
    this.caps = 0;
    this.peakSpeedMs = 0;
    this.skiSpeedWeightedSum = 0;
    this.timeSkiingSec = 0;
    this.timeJettingSec = 0;
    this.timeAirborneSec = 0;
    this.maxSkiChain = 0;
    this.oobCount = 0;
    this.wasOob = false;
    this.distanceTraveledM = 0;
    this.hasPrevPos = false;

    this.classTimeSec.light = 0;
    this.classTimeSec.medium = 0;
    this.classTimeSec.heavy = 0;
    this.classSwitches = 0;

    for (let i = 0; i < TELEMETRY_WEAPON_IDS.length; i++) {
      const w = this.weapons[TELEMETRY_WEAPON_IDS[i]];
      w.shots = 0;
      w.hits = 0;
      w.directHits = 0;
      w.kills = 0;
      w.airshots = 0;
      w.damageDealt = 0;
      w.selfBoosts = 0;
      w.accuracyPct = 0;
    }

    this.packActivations.energy = 0;
    this.packActivations.shield = 0;
    this.packActivations.repair = 0;
    this.packActivations.ammo_pack = 0;
    this.packActivations.deploy_turret = 0;
    this.packActivations.deploy_inv = 0;
    this.packActivations.deploy_sensor = 0;

    this.beltGrenadesThrown = 0;
    this.flagGrabs = 0;
    this.flagCaptures = 0;
    this.flagDrops = 0;
    this.flagReturns = 0;
    this.flagPasses = 0;
    this.flagCarrierTimeSec = 0;
    this.terminalUses = 0;
    this.hpRepairedAtTerminal = 0;
    this.ammoRefilledCount = 0;
    this.generatorKills = 0;
    this.generatorRepairs = 0;
    this.turretKills = 0;
    this.turretDeaths = 0;

    this.heatmapOccupancy.fill(0);
    this.heatmapKills.fill(0);
    this.heatmapDeaths.fill(0);
  }

  setEnvironment(
    quality: GraphicsQuality,
    dpr: number,
    viewportWidth: number,
    viewportHeight: number,
    gpuRenderer?: string
  ): void {
    this.quality = quality;
    if (Number.isFinite(dpr) && dpr > 0) this.dpr = dpr;
    if (Number.isFinite(viewportWidth) && viewportWidth > 0) {
      this.viewportWidth = Math.round(viewportWidth);
    }
    if (Number.isFinite(viewportHeight) && viewportHeight > 0) {
      this.viewportHeight = Math.round(viewportHeight);
    }
    if (gpuRenderer) this.gpuRenderer = gpuRenderer.slice(0, 128);
  }

  setMatchState(
    team: Team,
    scoreCt: number,
    scoreAs: number,
    winner: Team | 'draw' | null
  ): void {
    this.team = team;
    this.scoreCt = Math.max(0, Math.round(finiteOr(scoreCt, 0)));
    this.scoreAs = Math.max(0, Math.round(finiteOr(scoreAs, 0)));
    this.winner = winner;
  }

  /**
   * Zero-allocation per-frame performance sample.
   */
  recordFrame(
    frameTimeMs: number,
    simStepMs: number,
    renderMs: number,
    drawCalls: number,
    triangles: number,
    geometries: number,
    textures: number
  ): void {
    if (!Number.isFinite(frameTimeMs) || frameTimeMs <= 0) return;
    const ft = frameTimeMs > 1000 ? 1000 : frameTimeMs;
    const sim = Number.isFinite(simStepMs) && simStepMs >= 0 ? simStepMs : 0;
    const ren = Number.isFinite(renderMs) && renderMs >= 0 ? renderMs : 0;
    const calls = Number.isFinite(drawCalls) && drawCalls >= 0 ? Math.round(drawCalls) : 0;
    const tris = Number.isFinite(triangles) && triangles >= 0 ? Math.round(triangles) : 0;

    this.frameRing[this.frameRingIdx] = ft;
    this.frameRingIdx = (this.frameRingIdx + 1) % RING_SIZE;
    if (this.frameRingCount < RING_SIZE) this.frameRingCount++;

    let bin = Math.floor(ft / FT_BIN_MS);
    if (bin < 0) bin = 0;
    else if (bin >= FT_BIN_COUNT) bin = FT_BIN_COUNT - 1;
    this.ftHistogram[bin] += 1;

    this.frameCount += 1;
    this.totalFrameMs += ft;
    const instFps = 1000 / ft;
    if (instFps < this.minFps) this.minFps = instFps;
    if (ft > 33.333) this.stutters33ms += 1;
    if (ft > 50.0) this.stutters50ms += 1;

    this.simStepMsSum += sim;
    this.renderMsSum += ren;
    this.drawCallsSum += calls;
    if (calls > this.drawCallsMax) this.drawCallsMax = calls;
    this.lastDrawCalls = calls;
    this.trianglesSum += tris;
    if (tris > this.trianglesMax) this.trianglesMax = tris;
    this.lastTriangles = tris;
    if (Number.isFinite(geometries) && geometries >= 0) this.geometries = Math.round(geometries);
    if (Number.isFinite(textures) && textures >= 0) this.textures = Math.round(textures);
  }

  recordPing(pingMs: number): void {
    if (!Number.isFinite(pingMs) || pingMs < 0) return;
    const clamped = pingMs > 2000 ? 2000 : pingMs;
    let bin = Math.floor(clamped / PING_BIN_MS);
    if (bin < 0) bin = 0;
    else if (bin >= PING_BIN_COUNT) bin = PING_BIN_COUNT - 1;
    this.pingHistogram[bin] += 1;
    this.pingSamples += 1;
    if (this.lastPingMs >= 0) {
      this.jitterDiffSum += Math.abs(clamped - this.lastPingMs);
      this.jitterCount += 1;
    }
    this.lastPingMs = clamped;
  }

  recordReconcile(hardSnap: boolean): void {
    this.reconcileCorrections += 1;
    if (hardSnap) this.hardSnaps += 1;
  }

  recordVoice(played: boolean): void {
    if (played) this.voicePlayed += 1;
    else this.voiceSuppressed += 1;
  }

  private worldToHeatmapIndex(x: number, z: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return -1;
    const half = this.mapSize * 0.5;
    if (half <= 0) return -1;
    const u = (x + half) / this.mapSize;
    const v = (z + half) / this.mapSize;
    const gx = Math.max(0, Math.min(HEATMAP_GRID - 1, Math.floor(u * HEATMAP_GRID)));
    const gz = Math.max(0, Math.min(HEATMAP_GRID - 1, Math.floor(v * HEATMAP_GRID)));
    return gz * HEATMAP_GRID + gx;
  }

  /**
   * Zero-allocation per-sim-step gameplay movement & spatial telemetry update.
   */
  recordPlayerStep(
    dt: number,
    posX: number,
    posY: number,
    posZ: number,
    speedMs: number,
    alive: boolean,
    skiing: boolean,
    jetting: boolean,
    airborne: boolean,
    skiChain: number,
    outOfBounds: boolean,
    carryingEnemyFlag: boolean,
    armorClass: ArmorClassId
  ): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.durationSec += dt;

    if (!alive) {
      this.hasPrevPos = false;
      this.wasOob = false;
      return;
    }

    this.classTimeSec[armorClass] += dt;

    if (Number.isFinite(speedMs) && speedMs >= 0) {
      if (speedMs > this.peakSpeedMs) this.peakSpeedMs = speedMs;
      if (skiing) {
        this.timeSkiingSec += dt;
        this.skiSpeedWeightedSum += speedMs * dt;
      }
    }
    if (jetting) this.timeJettingSec += dt;
    if (airborne) this.timeAirborneSec += dt;
    if (skiChain > this.maxSkiChain) this.maxSkiChain = skiChain;
    if (outOfBounds && !this.wasOob) this.oobCount += 1;
    this.wasOob = outOfBounds;
    if (carryingEnemyFlag) this.flagCarrierTimeSec += dt;

    if (this.hasPrevPos && Number.isFinite(posX) && Number.isFinite(posY) && Number.isFinite(posZ)) {
      const dx = posX - this.prevPosX;
      const dy = posY - this.prevPosY;
      const dz = posZ - this.prevPosZ;
      const stepDist = Math.hypot(dx, dy, dz);
      // Guard against respawn teleport jumps
      if (stepDist < 20) {
        this.distanceTraveledM += stepDist;
      }
    }
    this.prevPosX = posX;
    this.prevPosY = posY;
    this.prevPosZ = posZ;
    this.hasPrevPos = true;

    const cell = this.worldToHeatmapIndex(posX, posZ);
    if (cell >= 0) {
      this.heatmapOccupancy[cell] += dt;
    }
  }

  recordShot(weapon: TelemetryWeaponId): void {
    const w = this.weapons[weapon];
    if (w) w.shots += 1;
  }

  recordHit(
    weapon: TelemetryWeaponId,
    damage: number,
    direct: boolean,
    airshot: boolean,
    isSelf: boolean
  ): void {
    const w = this.weapons[weapon];
    if (!w) return;
    if (isSelf) {
      w.selfBoosts += 1;
      return;
    }
    w.hits += 1;
    if (direct) w.directHits += 1;
    if (airshot) w.airshots += 1;
    if (Number.isFinite(damage) && damage > 0) w.damageDealt += damage;
  }

  recordKill(weapon: TelemetryWeaponId, victimX?: number, victimZ?: number): void {
    this.kills += 1;
    const w = this.weapons[weapon];
    if (w) w.kills += 1;
    if (victimX !== undefined && victimZ !== undefined) {
      const cell = this.worldToHeatmapIndex(victimX, victimZ);
      if (cell >= 0) this.heatmapKills[cell] += 1;
    }
  }

  recordDeath(posX: number, posZ: number): void {
    this.deaths += 1;
    const cell = this.worldToHeatmapIndex(posX, posZ);
    if (cell >= 0) this.heatmapDeaths[cell] += 1;
  }

  recordClassSwitch(): void {
    this.classSwitches += 1;
  }

  recordPackActivation(pack: PackId): void {
    this.packActivations[pack] += 1;
  }

  recordBeltGrenadeThrown(): void {
    this.beltGrenadesThrown += 1;
  }

  recordFlagEvent(kind: 'grab' | 'capture' | 'drop' | 'return' | 'pass'): void {
    if (kind === 'grab') this.flagGrabs += 1;
    else if (kind === 'capture') {
      this.flagCaptures += 1;
      this.caps += 1;
    } else if (kind === 'drop') this.flagDrops += 1;
    else if (kind === 'return') this.flagReturns += 1;
    else if (kind === 'pass') this.flagPasses += 1;
  }

  recordTerminalUse(hpRepaired: number, ammoRefilled: boolean): void {
    this.terminalUses += 1;
    if (Number.isFinite(hpRepaired) && hpRepaired > 0) {
      this.hpRepairedAtTerminal += hpRepaired;
    }
    if (ammoRefilled) this.ammoRefilledCount += 1;
  }

  recordTerminalHealDelta(hpDelta: number): void {
    if (Number.isFinite(hpDelta) && hpDelta > 0) {
      this.hpRepairedAtTerminal += hpDelta;
    }
  }

  recordBaseEvent(kind: 'generator_kill' | 'generator_repair' | 'turret_kill' | 'turret_death'): void {
    if (kind === 'generator_kill') this.generatorKills += 1;
    else if (kind === 'generator_repair') this.generatorRepairs += 1;
    else if (kind === 'turret_kill') this.turretKills += 1;
    else if (kind === 'turret_death') this.turretDeaths += 1;
  }

  getRollingFps(): number {
    if (this.frameRingCount === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.frameRingCount; i++) {
      sum += this.frameRing[i];
    }
    return sum > 0 ? (this.frameRingCount * 1000) / sum : 0;
  }

  getOverallAccuracyPct(): number {
    let totalShots = 0;
    let totalHits = 0;
    for (let i = 0; i < TELEMETRY_WEAPON_IDS.length; i++) {
      const w = this.weapons[TELEMETRY_WEAPON_IDS[i]];
      totalShots += w.shots;
      totalHits += w.hits;
    }
    if (totalShots <= 0) return 0;
    return Math.min(100, round2((totalHits / totalShots) * 100));
  }

  getLiveOverlay(armorClass: ArmorClassId, weapon: string, currentPingMs: number): TelemetryLiveOverlay {
    const out = this.liveOverlayScratch;
    out.fps = Math.round(this.getRollingFps());
    out.frameTimeMsP95 = histogramPercentile(this.ftHistogram, this.frameCount, FT_BIN_MS, 0.95);
    out.drawCalls = this.lastDrawCalls;
    out.triangles = this.lastTriangles;
    out.pingMs = Math.round(finiteOr(currentPingMs, 0));
    out.accuracyPct = this.getOverallAccuracyPct();
    out.peakSpeedMs = Math.round(this.peakSpeedMs);
    out.armorClass = armorClass;
    out.weapon = weapon;
    out.stutters33ms = this.stutters33ms;
    out.voicePlayed = this.voicePlayed;
    out.voiceSuppressed = this.voiceSuppressed;
    return out;
  }

  buildReport(): TelemetrySessionReport {
    const fc = this.frameCount;
    const avgFt = fc > 0 ? this.totalFrameMs / fc : 0;
    const fpsAvg = avgFt > 0 ? round2(1000 / avgFt) : 0;
    const fpsMin = Number.isFinite(this.minFps) ? round2(this.minFps) : 0;

    const weaponsOut = {} as Record<TelemetryWeaponId, WeaponTelemetryStats>;
    for (let i = 0; i < TELEMETRY_WEAPON_IDS.length; i++) {
      const id = TELEMETRY_WEAPON_IDS[i];
      const w = this.weapons[id];
      weaponsOut[id] = {
        shots: w.shots,
        hits: w.hits,
        directHits: w.directHits,
        kills: w.kills,
        airshots: w.airshots,
        damageDealt: round2(w.damageDealt),
        selfBoosts: w.selfBoosts,
        accuracyPct: w.shots > 0 ? Math.min(100, round2((w.hits / w.shots) * 100)) : 0,
      };
    }

    const occupancy: number[] = new Array(HEATMAP_CELLS);
    const killsMap: number[] = new Array(HEATMAP_CELLS);
    const deathsMap: number[] = new Array(HEATMAP_CELLS);
    for (let i = 0; i < HEATMAP_CELLS; i++) {
      occupancy[i] = round2(this.heatmapOccupancy[i]);
      killsMap[i] = this.heatmapKills[i];
      deathsMap[i] = this.heatmapDeaths[i];
    }

    return {
      schemaVersion: 1,
      perf: {
        fpsAvg,
        fpsMin,
        frameTimeMsP50: histogramPercentile(this.ftHistogram, fc, FT_BIN_MS, 0.5),
        frameTimeMsP95: histogramPercentile(this.ftHistogram, fc, FT_BIN_MS, 0.95),
        frameTimeMsP99: histogramPercentile(this.ftHistogram, fc, FT_BIN_MS, 0.99),
        stutters33ms: this.stutters33ms,
        stutters50ms: this.stutters50ms,
        simStepMsAvg: fc > 0 ? round2(this.simStepMsSum / fc) : 0,
        renderMsAvg: fc > 0 ? round2(this.renderMsSum / fc) : 0,
        drawCallsAvg: fc > 0 ? round2(this.drawCallsSum / fc) : 0,
        drawCallsMax: this.drawCallsMax,
        trianglesAvg: fc > 0 ? Math.round(this.trianglesSum / fc) : 0,
        trianglesMax: this.trianglesMax,
        geometries: this.geometries,
        textures: this.textures,
        dpr: round2(this.dpr),
        viewport: { width: this.viewportWidth, height: this.viewportHeight },
        quality: this.quality,
        gpuRenderer: this.gpuRenderer,
        pingMsP50: histogramPercentile(this.pingHistogram, this.pingSamples, PING_BIN_MS, 0.5),
        pingMsP95: histogramPercentile(this.pingHistogram, this.pingSamples, PING_BIN_MS, 0.95),
        jitterMs: this.jitterCount > 0 ? round2(this.jitterDiffSum / this.jitterCount) : 0,
        reconcileCorrections: this.reconcileCorrections,
        hardSnaps: this.hardSnaps,
        voicePlayed: this.voicePlayed,
        voiceSuppressed: this.voiceSuppressed,
      },
      gameplay: {
        sessionId: this.sessionId,
        startedAtIso: this.startedAtIso,
        endedAtIso: new Date().toISOString(),
        durationSec: round2(this.durationSec),
        mode: this.mode,
        mapName: this.mapName,
        mapSize: this.mapSize,
        team: this.team,
        score: {
          crimson_talon: this.scoreCt,
          azure_spire: this.scoreAs,
        },
        winner: this.winner,
        kills: this.kills,
        deaths: this.deaths,
        caps: this.caps,
        peakSpeedMs: round2(this.peakSpeedMs),
        avgSkiSpeedMs:
          this.timeSkiingSec > 0.05 ? round2(this.skiSpeedWeightedSum / this.timeSkiingSec) : 0,
        timeSkiingSec: round2(this.timeSkiingSec),
        timeJettingSec: round2(this.timeJettingSec),
        timeAirborneSec: round2(this.timeAirborneSec),
        maxSkiChain: this.maxSkiChain,
        oobCount: this.oobCount,
        distanceTraveledM: round2(this.distanceTraveledM),
        classTimeSec: {
          light: round2(this.classTimeSec.light),
          medium: round2(this.classTimeSec.medium),
          heavy: round2(this.classTimeSec.heavy),
        },
        classSwitches: this.classSwitches,
        weapons: weaponsOut,
        packActivations: {
          energy: this.packActivations.energy,
          shield: this.packActivations.shield,
          repair: this.packActivations.repair,
          ammo_pack: this.packActivations.ammo_pack,
          deploy_turret: this.packActivations.deploy_turret,
          deploy_inv: this.packActivations.deploy_inv,
          deploy_sensor: this.packActivations.deploy_sensor,
          sensor_jammer: this.packActivations.sensor_jammer,
        },
        beltGrenadesThrown: this.beltGrenadesThrown,
        flagGrabs: this.flagGrabs,
        flagCaptures: this.flagCaptures,
        flagDrops: this.flagDrops,
        flagReturns: this.flagReturns,
        flagPasses: this.flagPasses,
        flagCarrierTimeSec: round2(this.flagCarrierTimeSec),
        terminalUses: this.terminalUses,
        hpRepairedAtTerminal: round2(this.hpRepairedAtTerminal),
        ammoRefilledCount: this.ammoRefilledCount,
        generatorKills: this.generatorKills,
        generatorRepairs: this.generatorRepairs,
        turretKills: this.turretKills,
        turretDeaths: this.turretDeaths,
        heatmap: {
          gridSize: 16,
          mapSize: this.mapSize,
          occupancy,
          kills: killsMap,
          deaths: deathsMap,
        },
      },
    };
  }
}

export interface TelemetryStorageLike {
  getItem?(key: string): string | null;
  setItem?(key: string, value: string): void;
  removeItem?(key: string): void;
}

function getDefaultStorage(): TelemetryStorageLike | undefined {
  const g = globalThis as unknown as { localStorage?: TelemetryStorageLike };
  return g.localStorage;
}

export function loadTelemetryHistory(storage?: TelemetryStorageLike): TelemetrySessionReport[] {
  try {
    const store = storage ?? getDefaultStorage();
    if (!store || typeof store.getItem !== 'function') return [];
    const raw = store.getItem(TELEMETRY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is TelemetrySessionReport =>
        Boolean(item) && typeof item === 'object' && item.schemaVersion === 1
    );
  } catch {
    return [];
  }
}

export function saveTelemetryReport(
  report: TelemetrySessionReport,
  storage?: TelemetryStorageLike
): TelemetrySessionReport[] {
  try {
    const store = storage ?? getDefaultStorage();
    if (!store || typeof store.setItem !== 'function') return [report];
    const history = loadTelemetryHistory(store).filter(
      (r) => r.gameplay?.sessionId !== report.gameplay.sessionId
    );
    history.push(report);
    while (history.length > MAX_STORED_REPORTS) {
      history.shift();
    }
    store.setItem(TELEMETRY_STORAGE_KEY, JSON.stringify(history));
    return history;
  } catch {
    return [report];
  }
}

export function clearTelemetryHistory(storage?: TelemetryStorageLike): void {
  try {
    const store = storage ?? getDefaultStorage();
    store?.removeItem?.(TELEMETRY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function exportTelemetryJson(
  currentReport?: TelemetrySessionReport,
  storage?: TelemetryStorageLike
): string {
  const history = loadTelemetryHistory(storage);
  const combined = [...history];
  if (currentReport) {
    const idx = combined.findIndex(
      (r) => r.gameplay?.sessionId === currentReport.gameplay.sessionId
    );
    if (idx >= 0) combined[idx] = currentReport;
    else combined.push(currentReport);
  }
  return JSON.stringify(
    {
      exportedAtIso: new Date().toISOString(),
      schemaVersion: 1,
      count: combined.length,
      sessions: combined,
    },
    null,
    2
  );
}

export function submitTelemetryReport(
  report: TelemetrySessionReport,
  endpoint = '/api/telemetry',
  useBeacon = false
): void {
  try {
    const payload = JSON.stringify(report);
    const nav = (globalThis as unknown as {
      navigator?: { sendBeacon?: (url: string, data: unknown) => boolean };
    }).navigator;
    if (useBeacon && nav && typeof nav.sendBeacon === 'function' && typeof Blob !== 'undefined') {
      const blob = new Blob([payload], { type: 'application/json' });
      nav.sendBeacon(endpoint, blob);
      return;
    }
    if (typeof fetch === 'function') {
      void fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {
        // Silent failure in Vite-only offline mode
      });
    }
  } catch {
    // Never surface telemetry transport failures to gameplay console
  }
}
