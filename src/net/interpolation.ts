import { PHYSICS } from '../game/config';
import type { Team, Vec3 } from '../game/types';
import {
  wrapAnglePi,
  type ServerSnapshot,
  type SnapshotActor,
  type SnapshotFlag,
  type SnapshotBeacon,
  type SnapshotDeployable,
  type SnapshotDroppedPack,
  type SnapshotMidfieldOutpost,
  type SnapshotMine,
  type SnapshotPaintedTarget,
  type SnapshotProjectile,
  type SnapshotTeamBaseSystems,
  type SnapshotVehicle,
} from './protocol';

const MAX_BUFFERED_SNAPSHOTS = 16;
const MIN_DELAY_MS = 70;
const MAX_DELAY_MS = 140;
const BASE_DELAY_MS = 80;
const MAX_EXTRAPOLATION_MS = 100;
const TELEPORT_SNAP_DIST_SQ = 14 * 14;

export interface TimedSnapshot {
  snapshot: ServerSnapshot;
  serverTimeMs: number;
  recvTimeMs: number;
}

export interface InterpolatedWorldState {
  serverTick: number;
  matchTimeRemaining: number;
  matchEnded: boolean;
  overtime: boolean;
  winner: Team | 'draw' | null;
  score: Record<Team, number>;
  rematchCountdownSec: number;
  flags: Record<Team, SnapshotFlag>;
  baseSystems?: Record<Team, SnapshotTeamBaseSystems>;
  midfieldOutpost?: SnapshotMidfieldOutpost;
  vehicles?: SnapshotVehicle[];
  actors: SnapshotActor[];
  projectiles: SnapshotProjectile[];
  mines?: SnapshotMine[];
  beacons?: SnapshotBeacon[];
  deployables?: SnapshotDeployable[];
  droppedPacks?: SnapshotDroppedPack[];
  paintedTargets?: Record<Team, SnapshotPaintedTarget>;
  delayMs: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerpAngle(a: number, b: number, t: number): number {
  const diff = wrapAnglePi(b - a);
  return wrapAnglePi(a + diff * t);
}

/**
 * Evaluates a 1D Cubic Hermite spline between (p0, v0) and (p1, v1) over duration dtSec.
 */
export function hermite1D(
  p0: number,
  v0: number,
  p1: number,
  v1: number,
  dtSec: number,
  u: number
): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * p0 + h10 * dtSec * v0 + h01 * p1 + h11 * dtSec * v1;
}

function hermiteVec3(p0: Vec3, v0: Vec3, p1: Vec3, v1: Vec3, dtSec: number, u: number): Vec3 {
  return {
    x: hermite1D(p0.x, v0.x, p1.x, v1.x, dtSec, u),
    y: hermite1D(p0.y, v0.y, p1.y, v1.y, dtSec, u),
    z: hermite1D(p0.z, v0.z, p1.z, v1.z, dtSec, u),
  };
}

function lerpVec3(a: Vec3, b: Vec3, u: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    z: a.z + (b.z - a.z) * u,
  };
}

export class SnapshotInterpolator {
  private readonly buffer: TimedSnapshot[] = [];
  private jitterMs = 0;
  private targetDelayMs = BASE_DELAY_MS;
  private clockOffsetMs = 0;
  private hasClock = false;

  reset(): void {
    this.buffer.length = 0;
    this.jitterMs = 0;
    this.targetDelayMs = BASE_DELAY_MS;
    this.clockOffsetMs = 0;
    this.hasClock = false;
  }

  getDelayMs(): number {
    return this.targetDelayMs;
  }

  getJitterMs(): number {
    return this.jitterMs;
  }

  getBufferLength(): number {
    return this.buffer.length;
  }

  pushSnapshot(snapshot: ServerSnapshot, recvTimeMs: number): void {
    const serverTimeMs = snapshot.serverTick * PHYSICS.FIXED_DT * 1000;

    if (this.buffer.length > 0) {
      const last = this.buffer[this.buffer.length - 1];
      if (snapshot.serverTick <= last.snapshot.serverTick) {
        // Ignore stale / out-of-order snapshot (unless match restarted at tick 0)
        if (last.snapshot.serverTick - snapshot.serverTick < 120) {
          return;
        }
        this.reset();
      } else {
        const dtServer = serverTimeMs - last.serverTimeMs;
        const dtRecv = recvTimeMs - last.recvTimeMs;
        const sampleJitter = Math.abs(dtRecv - dtServer);
        this.jitterMs = this.jitterMs * 0.85 + Math.min(80, sampleJitter) * 0.15;
        this.targetDelayMs = clamp(BASE_DELAY_MS + 2 * this.jitterMs, MIN_DELAY_MS, MAX_DELAY_MS);
      }
    }

    const estOffset = serverTimeMs - recvTimeMs;
    if (!this.hasClock || Math.abs(estOffset - this.clockOffsetMs) > 250) {
      this.clockOffsetMs = estOffset;
      this.hasClock = true;
    } else {
      this.clockOffsetMs = this.clockOffsetMs * 0.92 + estOffset * 0.08;
    }

    this.buffer.push({ snapshot, serverTimeMs, recvTimeMs });
    if (this.buffer.length > MAX_BUFFERED_SNAPSHOTS) {
      this.buffer.shift();
    }
  }

  sample(nowMs: number): InterpolatedWorldState | null {
    if (this.buffer.length === 0) return null;

    const latest = this.buffer[this.buffer.length - 1];
    if (this.buffer.length === 1) {
      return this.extrapolateFrom(latest, 0);
    }

    const renderServerTimeMs = nowMs + this.clockOffsetMs - this.targetDelayMs;

    // Before oldest buffered snapshot -> return oldest
    if (renderServerTimeMs <= this.buffer[0].serverTimeMs) {
      return this.extrapolateFrom(this.buffer[0], 0);
    }

    // Ahead of newest snapshot -> capped extrapolation <= 100ms
    if (renderServerTimeMs >= latest.serverTimeMs) {
      const aheadMs = Math.min(MAX_EXTRAPOLATION_MS, renderServerTimeMs - latest.serverTimeMs);
      return this.extrapolateFrom(latest, aheadMs / 1000);
    }

    // Find bracketing pair [s0, s1]
    let idx = 0;
    for (let i = 0; i < this.buffer.length - 1; i++) {
      if (
        this.buffer[i].serverTimeMs <= renderServerTimeMs &&
        renderServerTimeMs <= this.buffer[i + 1].serverTimeMs
      ) {
        idx = i;
        break;
      }
    }

    const s0 = this.buffer[idx];
    const s1 = this.buffer[idx + 1];
    const spanMs = Math.max(1, s1.serverTimeMs - s0.serverTimeMs);
    const dtSec = spanMs / 1000;
    const u = clamp((renderServerTimeMs - s0.serverTimeMs) / spanMs, 0, 1);

    const a0BySlot = new Map<number, SnapshotActor>();
    for (let i = 0; i < s0.snapshot.actors.length; i++) {
      a0BySlot.set(s0.snapshot.actors[i].slotId, s0.snapshot.actors[i]);
    }

    const actors: SnapshotActor[] = s1.snapshot.actors.map((a1) => {
      const a0 = a0BySlot.get(a1.slotId);
      if (!a0 || a0.team !== a1.team || a0.alive !== a1.alive) {
        return { ...a1, pos: { ...a1.pos }, vel: { ...a1.vel }, ammo: { ...a1.ammo } };
      }

      const dx = a1.pos.x - a0.pos.x;
      const dy = a1.pos.y - a0.pos.y;
      const dz = a1.pos.z - a0.pos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      const pos =
        distSq > TELEPORT_SNAP_DIST_SQ
          ? { ...a1.pos }
          : hermiteVec3(a0.pos, a0.vel, a1.pos, a1.vel, dtSec, u);
      const vel = distSq > TELEPORT_SNAP_DIST_SQ ? { ...a1.vel } : lerpVec3(a0.vel, a1.vel, u);

      return {
        ...a1,
        pos,
        vel,
        yaw: lerpAngle(a0.yaw, a1.yaw, u),
        pitch: a0.pitch + (a1.pitch - a0.pitch) * u,
        ammo: { ...a1.ammo },
      };
    });

    const p0ById = new Map<number, SnapshotProjectile>();
    for (let i = 0; i < s0.snapshot.projectiles.length; i++) {
      p0ById.set(s0.snapshot.projectiles[i].id, s0.snapshot.projectiles[i]);
    }

    const projectiles: SnapshotProjectile[] = s1.snapshot.projectiles.map((p1) => {
      const p0 = p0ById.get(p1.id);
      if (!p0) {
        return { ...p1, pos: { ...p1.pos }, vel: { ...p1.vel } };
      }
      const pos = hermiteVec3(p0.pos, p0.vel, p1.pos, p1.vel, dtSec, u);
      const vel = lerpVec3(p0.vel, p1.vel, u);
      return {
        ...p1,
        pos,
        vel,
        age: p0.age + (p1.age - p0.age) * u,
      };
    });

    const interpolateFlag = (f0: SnapshotFlag, f1: SnapshotFlag): SnapshotFlag => {
      const dx = f1.pos.x - f0.pos.x;
      const dy = f1.pos.y - f0.pos.y;
      const dz = f1.pos.z - f0.pos.z;
      const snapFlag = f0.status !== f1.status || dx * dx + dy * dy + dz * dz > TELEPORT_SNAP_DIST_SQ;
      return {
        ...f1,
        pos: snapFlag ? { ...f1.pos } : hermiteVec3(f0.pos, f0.vel, f1.pos, f1.vel, dtSec, u),
        vel: snapFlag ? { ...f1.vel } : lerpVec3(f0.vel, f1.vel, u),
      };
    };

    const v0ById = new Map<number, SnapshotVehicle>();
    const s0Vehs = s0.snapshot.vehicles ?? [];
    for (let i = 0; i < s0Vehs.length; i++) {
      v0ById.set(s0Vehs[i].id, s0Vehs[i]);
    }
    const vehicles: SnapshotVehicle[] = (s1.snapshot.vehicles ?? []).map((v1) => {
      const v0 = v0ById.get(v1.id);
      if (!v0 || v0.kind !== v1.kind) {
        return { ...v1, pos: { ...v1.pos }, vel: { ...v1.vel }, passengerSlotIds: [...v1.passengerSlotIds] };
      }
      const dx = v1.pos.x - v0.pos.x;
      const dy = v1.pos.y - v0.pos.y;
      const dz = v1.pos.z - v0.pos.z;
      const snapVeh = dx * dx + dy * dy + dz * dz > TELEPORT_SNAP_DIST_SQ * 4;
      return {
        ...v1,
        pos: snapVeh ? { ...v1.pos } : hermiteVec3(v0.pos, v0.vel, v1.pos, v1.vel, dtSec, u),
        vel: snapVeh ? { ...v1.vel } : lerpVec3(v0.vel, v1.vel, u),
        yaw: lerpAngle(v0.yaw, v1.yaw, u),
        pitch: v0.pitch + (v1.pitch - v0.pitch) * u,
        roll: v0.roll + (v1.roll - v0.roll) * u,
        passengerSlotIds: [...v1.passengerSlotIds],
      };
    });

    return {
      serverTick: s1.snapshot.serverTick,
      matchTimeRemaining:
        s0.snapshot.matchTimeRemaining +
        (s1.snapshot.matchTimeRemaining - s0.snapshot.matchTimeRemaining) * u,
      matchEnded: s1.snapshot.matchEnded,
      overtime: Boolean(s1.snapshot.overtime),
      winner: s1.snapshot.winner,
      score: { ...s1.snapshot.score },
      rematchCountdownSec: s1.snapshot.rematchCountdownSec,
      flags: {
        crimson_talon: interpolateFlag(
          s0.snapshot.flags.crimson_talon,
          s1.snapshot.flags.crimson_talon
        ),
        azure_spire: interpolateFlag(s0.snapshot.flags.azure_spire, s1.snapshot.flags.azure_spire),
      },
      baseSystems: s1.snapshot.baseSystems,
      midfieldOutpost: s1.snapshot.midfieldOutpost,
      vehicles,
      actors,
      projectiles,
      mines: s1.snapshot.mines,
      beacons: s1.snapshot.beacons,
      deployables: s1.snapshot.deployables,
      droppedPacks: s1.snapshot.droppedPacks,
      paintedTargets: s1.snapshot.paintedTargets,
      delayMs: this.targetDelayMs,
    };
  }

  private extrapolateFrom(entry: TimedSnapshot, extraSec: number): InterpolatedWorldState {
    const s = entry.snapshot;
    const actors: SnapshotActor[] = s.actors.map((a) => ({
      ...a,
      pos: a.alive
        ? {
            x: a.pos.x + a.vel.x * extraSec,
            y: a.pos.y + a.vel.y * extraSec,
            z: a.pos.z + a.vel.z * extraSec,
          }
        : { ...a.pos },
      vel: { ...a.vel },
      ammo: { ...a.ammo },
    }));

    const projectiles: SnapshotProjectile[] = s.projectiles.map((p) => ({
      ...p,
      pos: {
        x: p.pos.x + p.vel.x * extraSec,
        y: p.pos.y + p.vel.y * extraSec,
        z: p.pos.z + p.vel.z * extraSec,
      },
      vel: { ...p.vel },
      age: p.age + extraSec,
    }));

    const extrapFlag = (f: SnapshotFlag): SnapshotFlag => ({
      ...f,
      pos:
        f.status === 'AT_BASE'
          ? { ...f.pos }
          : {
              x: f.pos.x + f.vel.x * extraSec,
              y: f.pos.y + f.vel.y * extraSec,
              z: f.pos.z + f.vel.z * extraSec,
            },
      vel: { ...f.vel },
    });

    return {
      serverTick: s.serverTick,
      matchTimeRemaining: Math.max(0, s.matchTimeRemaining - extraSec),
      matchEnded: s.matchEnded,
      overtime: Boolean(s.overtime),
      winner: s.winner,
      score: { ...s.score },
      rematchCountdownSec: s.rematchCountdownSec,
      flags: {
        crimson_talon: extrapFlag(s.flags.crimson_talon),
        azure_spire: extrapFlag(s.flags.azure_spire),
      },
      baseSystems: s.baseSystems,
      midfieldOutpost: s.midfieldOutpost,
      vehicles: (s.vehicles ?? []).map((v) => ({
        ...v,
        pos: {
          x: v.pos.x + v.vel.x * extraSec,
          y: v.pos.y + v.vel.y * extraSec,
          z: v.pos.z + v.vel.z * extraSec,
        },
        vel: { ...v.vel },
        passengerSlotIds: [...v.passengerSlotIds],
      })),
      actors,
      projectiles,
      mines: s.mines,
      beacons: s.beacons,
      deployables: s.deployables,
      droppedPacks: s.droppedPacks,
      paintedTargets: s.paintedTargets,
      delayMs: this.targetDelayMs,
    };
  }
}
