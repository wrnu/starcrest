import { ARMOR_CLASSES, getActorMaxEnergy, PACKS, PHYSICS } from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { forEachNearbyCylinder } from './spatialGrid';
import type { AABBCollider, ActiveForceFields, ActorState, MoveInput, Team, Vec3, WorldColliders } from './types';

export const EMPTY_COLLIDERS: WorldColliders = { boxes: [], ramps: [], cylinders: [] };

export function clampDelta(rawDt: number): number {
  if (!Number.isFinite(rawDt) || rawDt <= 0) return 0;
  return Math.min(rawDt, PHYSICS.MAX_FRAME_DT);
}

export function getForwardHorizontal(yaw: number): Vec3 {
  return { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
}

export function getRightHorizontal(yaw: number): Vec3 {
  return { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
}

export function getLookDirection(yaw: number, pitch: number): Vec3 {
  const cosPitch = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cosPitch,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cosPitch,
  };
}

export function applyImpulse(vel: Vec3, impulse: Vec3): void {
  vel.x += impulse.x;
  vel.y += impulse.y;
  vel.z += impulse.z;
}

export function applyRadialImpulse(
  actorPos: Vec3,
  actorVel: Vec3,
  origin: Vec3,
  radius: number,
  maxKnockback: number,
  impulseScale = 1.0
): number {
  const dx = actorPos.x - origin.x;
  const dy = actorPos.y + PHYSICS.PLAYER_HEIGHT * 0.5 - origin.y;
  const dz = actorPos.z - origin.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= radius) return 0;

  const falloff = 1 - dist / radius;
  const mag = maxKnockback * impulseScale * (0.35 + 0.65 * falloff);
  let nx: number;
  let ny: number;
  let nz: number;
  if (dist > 0.001) {
    nx = dx / dist;
    ny = dy / dist;
    nz = dz / dist;
  } else {
    nx = 0;
    ny = 1;
    nz = 0;
  }
  // Slight upward bias so foot shots give crisp disc-boosts
  const upBias = Math.max(ny, 0.25);
  const norm = Math.hypot(nx, upBias, nz) || 1;
  actorVel.x += (nx / norm) * mag;
  actorVel.y += (upBias / norm) * mag;
  actorVel.z += (nz / norm) * mag;
  return falloff;
}

export interface SurfaceHit {
  y: number;
  normal: Vec3;
}

export interface PhysicsStepResult {
  impactSpeed: number;
  impactKind: 'none' | 'ground' | 'wall';
  impactX: number;
  impactY: number;
  impactZ: number;
}

export function createPhysicsStepResult(): PhysicsStepResult {
  return {
    impactSpeed: 0,
    impactKind: 'none',
    impactX: 0,
    impactY: 0,
    impactZ: 0,
  };
}

export function computeCraterDamage(
  impactSpeed: number,
  kind: 'ground' | 'wall',
  mass: number
): number {
  const threshold =
    kind === 'wall' ? PHYSICS.CRATER_WALL_THRESHOLD : PHYSICS.CRATER_GROUND_THRESHOLD;
  if (!Number.isFinite(impactSpeed) || impactSpeed <= threshold) return 0;
  const m = Number.isFinite(mass) && mass > 0 ? mass : 1.0;
  return Math.round((impactSpeed - threshold) * PHYSICS.CRATER_DAMAGE_SCALE * Math.sqrt(m));
}

export function isColliderSolidForTeam(
  box: AABBCollider,
  actorTeam: Team | null | undefined,
  activeForceFields?: ActiveForceFields
): boolean {
  if (!box.teamGate) return true;
  if (!activeForceFields || !activeForceFields[box.teamGate]) return false;
  if (actorTeam === box.teamGate) return false;
  return true;
}

export function sampleSupportSurface(
  x: number,
  y: number,
  z: number,
  colliders: WorldColliders,
  actorTeam?: Team | null,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): SurfaceHit {
  let bestY = map.getHeight(x, z);
  let bestNormal = map.getNormal(x, z);

  // Check walkable ramps
  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    if (x >= r.minX - 0.3 && x <= r.maxX + 0.3 && z >= r.minZ - 0.3 && z <= r.maxZ + 0.3) {
      let t: number;
      let slope: number;
      let nx = 0;
      let nz = 0;
      if (r.axis === 'z') {
        t = Math.max(0, Math.min(1, (z - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)));
        slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxZ - r.minZ);
        nz = -slope;
      } else {
        t = Math.max(0, Math.min(1, (x - r.minX) / Math.max(0.001, r.maxX - r.minX)));
        slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxX - r.minX);
        nx = -slope;
      }
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      const minFootY =
        r.thickness !== undefined && r.thickness > 0
          ? Math.max(rampY - 1.2, rampY - r.thickness + 0.05)
          : rampY - 1.2;
      if (rampY >= bestY && y >= minFootY) {
        const inv = 1 / Math.hypot(nx, 1, nz);
        bestY = rampY;
        bestNormal = { x: nx * inv, y: inv, z: nz * inv };
      }
    }
  }

  // Check box tops (standable platforms / flag stands / roofs)
  const rad = PHYSICS.PLAYER_RADIUS;
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, actorTeam, activeForceFields)) continue;
    if (x + rad > b.minX && x - rad < b.maxX && z + rad > b.minZ && z - rad < b.maxZ) {
      if (b.maxY >= bestY && y >= b.maxY - 0.85) {
        bestY = b.maxY;
        bestNormal = { x: 0, y: 1, z: 0 };
      }
    }
  }

  // Check cylinder tops (standable boulders, mesas, spires, beacons)
  forEachNearbyCylinder(colliders, x, z, rad, (c) => {
    const dx = x - c.x;
    const dz = z - c.z;
    const sumR = c.radius + rad;
    if (dx * dx + dz * dz < sumR * sumR) {
      if (c.maxY >= bestY && y >= c.maxY - 0.85) {
        bestY = c.maxY;
        bestNormal = { x: 0, y: 1, z: 0 };
      }
    }
  });

  return { y: bestY, normal: bestNormal };
}

function resolveBoxCeilingCollisions(
  actor: ActorState,
  prevY: number,
  colliders: WorldColliders,
  activeForceFields?: ActiveForceFields,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, actor.team, activeForceFields)) continue;
    if (
      actor.pos.x + rad <= b.minX ||
      actor.pos.x - rad >= b.maxX ||
      actor.pos.z + rad <= b.minZ ||
      actor.pos.z - rad >= b.maxZ
    ) {
      continue;
    }
    if (prevY + h <= b.minY + 0.22 && actor.pos.y + h > b.minY) {
      actor.pos.y = b.minY - h;
      if (actor.vel.y > 0) {
        const ceilingImpact = actor.vel.y;
        actor.vel.y = 0;
        if (
          outResult &&
          ceilingImpact > PHYSICS.CRATER_WALL_THRESHOLD &&
          ceilingImpact > outResult.impactSpeed
        ) {
          outResult.impactSpeed = ceilingImpact;
          outResult.impactKind = 'wall';
          outResult.impactX = actor.pos.x;
          outResult.impactY = b.minY;
          outResult.impactZ = actor.pos.z;
        }
      }
    }
  }
}

function resolveCylinderCeilingCollisions(
  actor: ActorState,
  prevY: number,
  colliders: WorldColliders,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  forEachNearbyCylinder(colliders, actor.pos.x, actor.pos.z, rad, (c) => {
    const dx = actor.pos.x - c.x;
    const dz = actor.pos.z - c.z;
    const sumR = c.radius + rad;
    if (dx * dx + dz * dz >= sumR * sumR) return;
    if (prevY + h <= c.minY + 0.22 && actor.pos.y + h > c.minY) {
      actor.pos.y = c.minY - h;
      if (actor.vel.y > 0) {
        const ceilingImpact = actor.vel.y;
        actor.vel.y = 0;
        if (
          outResult &&
          ceilingImpact > PHYSICS.CRATER_WALL_THRESHOLD &&
          ceilingImpact > outResult.impactSpeed
        ) {
          outResult.impactSpeed = ceilingImpact;
          outResult.impactKind = 'wall';
          outResult.impactX = actor.pos.x;
          outResult.impactY = c.minY;
          outResult.impactZ = actor.pos.z;
        }
      }
    }
  });
}

function resolveCylinderSideCollisions(
  actor: ActorState,
  colliders: WorldColliders,
  outResult?: PhysicsStepResult
): void {
  if (!colliders.cylinders || colliders.cylinders.length === 0) return;
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;

  // 2 passes prevent wedging when skiing into tight rock clusters or rock+tree pairs
  for (let pass = 0; pass < 2; pass++) {
    let pushed = false;
    forEachNearbyCylinder(colliders, actor.pos.x, actor.pos.z, rad, (c) => {
      if (actor.pos.y >= c.maxY - 0.30 || actor.pos.y + h <= c.minY + 0.02) {
        return;
      }
      const dx = actor.pos.x - c.x;
      const dz = actor.pos.z - c.z;
      const minDist = c.radius + rad;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-5 ? dx / dist : 1;
        const nz = dist > 1e-5 ? dz / dist : 0;
        // +1e-4 clearance prevents 1-ulp inward rounding from triggering side-wall top-snap in sampleSupportSurface
        const pushDist = minDist + 1e-4;
        actor.pos.x = c.x + nx * pushDist;
        actor.pos.z = c.z + nz * pushDist;
        pushed = true;

        // Smooth radial glancing: remove inward normal velocity component, preserve tangential glide
        const vn = -(actor.vel.x * nx + actor.vel.z * nz);
        if (vn > 0) {
          actor.vel.x += vn * nx;
          actor.vel.z += vn * nz;
          if (outResult && vn > PHYSICS.CRATER_WALL_THRESHOLD && vn > outResult.impactSpeed) {
            outResult.impactSpeed = vn;
            outResult.impactKind = 'wall';
            outResult.impactX = actor.pos.x;
            outResult.impactY = actor.pos.y;
            outResult.impactZ = actor.pos.z;
          }
        }
      }
    });
    if (!pushed) break;
  }
}

function resolveBoxSideCollisions(
  actor: ActorState,
  colliders: WorldColliders,
  activeForceFields?: ActiveForceFields,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, actor.team, activeForceFields)) continue;
    if (actor.pos.y >= b.maxY - 0.30 || actor.pos.y + h <= b.minY + 0.02) {
      continue;
    }
    const overlapX1 = actor.pos.x + rad - b.minX;
    const overlapX2 = b.maxX - (actor.pos.x - rad);
    const overlapZ1 = actor.pos.z + rad - b.minZ;
    const overlapZ2 = b.maxZ - (actor.pos.z - rad);

    if (overlapX1 > 0 && overlapX2 > 0 && overlapZ1 > 0 && overlapZ2 > 0) {
      const minXOverlap = Math.min(overlapX1, overlapX2);
      const minZOverlap = Math.min(overlapZ1, overlapZ2);
      let wallImpact = 0;
      if (minXOverlap < minZOverlap) {
        if (overlapX1 < overlapX2) {
          actor.pos.x = b.minX - rad;
          if (actor.vel.x > 0) {
            wallImpact = actor.vel.x;
            actor.vel.x = 0;
          }
        } else {
          actor.pos.x = b.maxX + rad;
          if (actor.vel.x < 0) {
            wallImpact = -actor.vel.x;
            actor.vel.x = 0;
          }
        }
      } else {
        if (overlapZ1 < overlapZ2) {
          actor.pos.z = b.minZ - rad;
          if (actor.vel.z > 0) {
            wallImpact = actor.vel.z;
            actor.vel.z = 0;
          }
        } else {
          actor.pos.z = b.maxZ + rad;
          if (actor.vel.z < 0) {
            wallImpact = -actor.vel.z;
            actor.vel.z = 0;
          }
        }
      }
      if (outResult && wallImpact > PHYSICS.CRATER_WALL_THRESHOLD && wallImpact > outResult.impactSpeed) {
        outResult.impactSpeed = wallImpact;
        outResult.impactKind = 'wall';
        outResult.impactX = actor.pos.x;
        outResult.impactY = actor.pos.y;
        outResult.impactZ = actor.pos.z;
      }
    }
  }
}

function resolveRampCeilingCollisions(
  actor: ActorState,
  prevY: number,
  colliders: WorldColliders,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    if (r.thickness === undefined || r.thickness <= 0) continue;
    if (
      actor.pos.x + rad <= r.minX ||
      actor.pos.x - rad >= r.maxX ||
      actor.pos.z + rad <= r.minZ ||
      actor.pos.z - rad >= r.maxZ
    ) {
      continue;
    }
    const cx = Math.max(r.minX, Math.min(r.maxX, actor.pos.x));
    const cz = Math.max(r.minZ, Math.min(r.maxZ, actor.pos.z));
    const t =
      r.axis === 'z'
        ? Math.max(0, Math.min(1, (cz - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)))
        : Math.max(0, Math.min(1, (cx - r.minX) / Math.max(0.001, r.maxX - r.minX)));
    const rampY = r.yStart + (r.yEnd - r.yStart) * t;
    const botY = rampY - r.thickness;
    if (prevY + h <= botY + 0.25 && actor.pos.y + h > botY) {
      actor.pos.y = botY - h;
      if (actor.vel.y > 0) {
        const ceilingImpact = actor.vel.y;
        actor.vel.y = 0;
        if (
          outResult &&
          ceilingImpact > PHYSICS.CRATER_WALL_THRESHOLD &&
          ceilingImpact > outResult.impactSpeed
        ) {
          outResult.impactSpeed = ceilingImpact;
          outResult.impactKind = 'wall';
          outResult.impactX = actor.pos.x;
          outResult.impactY = botY;
          outResult.impactZ = actor.pos.z;
        }
      }
    }
  }
}

function resolveRampSideCollisions(
  actor: ActorState,
  colliders: WorldColliders,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    const hasThickness = r.thickness !== undefined && r.thickness > 0;
    const rampCoarseMinY = Math.min(r.yStart, r.yEnd) - (hasThickness ? r.thickness! : 0);
    if (actor.pos.y + h <= rampCoarseMinY) continue;

    const overlapX1 = actor.pos.x + rad - r.minX;
    const overlapX2 = r.maxX - (actor.pos.x - rad);
    const overlapZ1 = actor.pos.z + rad - r.minZ;
    const overlapZ2 = r.maxZ - (actor.pos.z - rad);

    if (overlapX1 > 0 && overlapX2 > 0 && overlapZ1 > 0 && overlapZ2 > 0) {
      const cx = Math.max(r.minX, Math.min(r.maxX, actor.pos.x));
      const cz = Math.max(r.minZ, Math.min(r.maxZ, actor.pos.z));
      const t =
        r.axis === 'z'
          ? Math.max(0, Math.min(1, (cz - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)))
          : Math.max(0, Math.min(1, (cx - r.minX) / Math.max(0.001, r.maxX - r.minX)));
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      const rampBotY = hasThickness ? rampY - r.thickness! : Math.min(r.yStart, r.yEnd);
      if (actor.pos.y + h <= rampBotY + 0.02) {
        continue;
      }

      // Walkable deck grace: allow smooth entry onto low ramp lip or riding on sloped deck
      const stepGrace = hasThickness ? Math.min(0.70, r.thickness! * 0.72) : 0.70;
      if (actor.pos.y >= rampY - stepGrace) {
        continue;
      }

      const minXOverlap = Math.min(overlapX1, overlapX2);
      const minZOverlap = Math.min(overlapZ1, overlapZ2);
      let wallImpact = 0;
      if (minXOverlap < minZOverlap) {
        if (overlapX1 < overlapX2) {
          actor.pos.x = r.minX - rad;
          if (actor.vel.x > 0) {
            wallImpact = actor.vel.x;
            actor.vel.x = 0;
          }
        } else {
          actor.pos.x = r.maxX + rad;
          if (actor.vel.x < 0) {
            wallImpact = -actor.vel.x;
            actor.vel.x = 0;
          }
        }
      } else {
        if (overlapZ1 < overlapZ2) {
          actor.pos.z = r.minZ - rad;
          if (actor.vel.z > 0) {
            wallImpact = actor.vel.z;
            actor.vel.z = 0;
          }
        } else {
          actor.pos.z = r.maxZ + rad;
          if (actor.vel.z < 0) {
            wallImpact = -actor.vel.z;
            actor.vel.z = 0;
          }
        }
      }
      if (outResult && wallImpact > PHYSICS.CRATER_WALL_THRESHOLD && wallImpact > outResult.impactSpeed) {
        outResult.impactSpeed = wallImpact;
        outResult.impactKind = 'wall';
        outResult.impactX = actor.pos.x;
        outResult.impactY = actor.pos.y;
        outResult.impactZ = actor.pos.z;
      }
    }
  }
}

/**
 * Authentic T1 pure geometric slope tangent projection: v' = v - (v . n) n.
 * Falling onto a downslope naturally converts vertical drop into downhill speed,
 * curved bowls retain ~99.5% speed geometrically, and flat drops absorb vertical
 * impact cleanly without inflating horizontal speed.
 */
function projectVelocityOntoSlope(vel: Vec3, normal: Vec3): void {
  const vn = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
  if (vn >= 0) return;
  vel.x -= vn * normal.x;
  vel.y -= vn * normal.y;
  vel.z -= vn * normal.z;
}

/**
 * Authentic T1 ski edge steering:
 * - Below maxWalkSpeed: allows modest low-speed push-off to roll onto a slope lip
 *   (NEVER accelerates forward past maxWalkSpeed on flat ground).
 * - Above 1 m/s: decomposes WASD into purely perpendicular lateral edge carving
 *   (rotates velocity cleanly without free forward speed) and reverse ski-plow braking.
 */
function applySkiEdgeControl(
  vel: Vec3,
  normal: Vec3,
  wishX: number,
  wishZ: number,
  wishMag: number,
  maxWalkSpeed: number,
  dt: number
): void {
  if (wishMag <= 1e-4 || dt <= 0) return;
  const vHoriz = Math.hypot(vel.x, vel.z);
  const pushCap = maxWalkSpeed * wishMag;

  if (vHoriz <= 1.0) {
    const velAlongWish = vel.x * wishX + vel.z * wishZ;
    const headroom = pushCap - velAlongWish;
    if (headroom <= 0) return;
    const wDotN = wishX * normal.x + wishZ * normal.z;
    const tx = wishX - wDotN * normal.x;
    const ty = -wDotN * normal.y;
    const tz = wishZ - wDotN * normal.z;
    const tNorm = Math.hypot(tx, ty, tz);
    if (tNorm > 1e-4) {
      const add = Math.min(headroom, PHYSICS.SKI_CARVE_ACCEL * wishMag * dt);
      vel.x += (tx / tNorm) * add;
      vel.y += (ty / tNorm) * add;
      vel.z += (tz / tNorm) * add;
    }
    return;
  }

  const vHatX = vel.x / vHoriz;
  const vHatZ = vel.z / vHoriz;
  const wishDotV = wishX * vHatX + wishZ * vHatZ;

  // 1. Low-speed forward push-off (strictly bounded by maxWalkSpeed * wishMag) OR opposite ski-plow braking
  if (wishDotV > 0 && vHoriz < pushCap) {
    const vDotN = vHatX * normal.x + vHatZ * normal.z;
    const ftx = vHatX - vDotN * normal.x;
    const fty = -vDotN * normal.y;
    const ftz = vHatZ - vDotN * normal.z;
    const ftNorm = Math.hypot(ftx, fty, ftz);
    if (ftNorm > 1e-4) {
      const add = Math.min(pushCap - vHoriz, PHYSICS.SKI_CARVE_ACCEL * wishDotV * wishMag * dt);
      vel.x += (ftx / ftNorm) * add;
      vel.y += (fty / ftNorm) * add;
      vel.z += (ftz / ftNorm) * add;
    }
  } else if (wishDotV < -0.15) {
    const vDotN = vHatX * normal.x + vHatZ * normal.z;
    const btx = vHatX - vDotN * normal.x;
    const bty = -vDotN * normal.y;
    const btz = vHatZ - vDotN * normal.z;
    const btNorm = Math.hypot(btx, bty, btz);
    if (btNorm > 1e-4) {
      const speed3d = Math.hypot(vel.x, vel.y, vel.z);
      const brake = Math.min(
        vHoriz,
        speed3d,
        PHYSICS.SKI_BRAKE_ACCEL * -wishDotV * wishMag * dt
      );
      vel.x -= (btx / btNorm) * brake;
      vel.y -= (bty / btNorm) * brake;
      vel.z -= (btz / btNorm) * brake;
    }
  }

  // 2. Purely perpendicular lateral ski-edge carving (never adds forward speed)
  const latX = wishX - wishDotV * vHatX;
  const latZ = wishZ - wishDotV * vHatZ;
  const latLen = Math.hypot(latX, latZ);
  if (latLen > 1e-4) {
    const lDotN = latX * normal.x + latZ * normal.z;
    const ltx = latX - lDotN * normal.x;
    const lty = -lDotN * normal.y;
    const ltz = latZ - lDotN * normal.z;
    const ltNorm = Math.hypot(ltx, lty, ltz);
    if (ltNorm > 1e-4) {
      const carveMag = PHYSICS.SKI_CARVE_ACCEL * latLen * wishMag * dt;
      vel.x += (ltx / ltNorm) * carveMag;
      vel.y += (lty / ltNorm) * carveMag;
      vel.z += (ltz / ltNorm) * carveMag;
    }
  }
}

export function getAerodynamicPostureMult(skiing: boolean, jetting: boolean): number {
  if (skiing && !jetting) return PHYSICS.AIR_DRAG_SKI_TUCK_MULT;
  if (jetting) return PHYSICS.AIR_DRAG_JET_MULT;
  return PHYSICS.AIR_DRAG_UPRIGHT_MULT;
}

/**
 * Authentic T1 linear-dominant 3D aerodynamic air resistance (drag/mass + subtle quadratic trim)
 * with unconditionally stable semi-implicit update.
 * Returns instantaneous drag deceleration magnitude (m/s^2).
 */
export function applyAerodynamicDrag(
  vel: Vec3,
  airDragCoeff: number,
  postureMult: number,
  maxSkiSpeed: number,
  dt: number,
  airDragLinear: number = PHYSICS.AIR_DRAG_LINEAR
): number {
  if (dt <= 0 || postureMult <= 0 || (airDragCoeff <= 0 && airDragLinear <= 0)) return 0;
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed <= 1e-4) return 0;

  const softSpeed = Math.max(1, maxSkiSpeed * PHYSICS.AIR_DRAG_ENVELOPE_RATIO);
  const env =
    speed > softSpeed
      ? 1 + PHYSICS.AIR_DRAG_ENVELOPE_GAIN * ((speed - softSpeed) / softSpeed)
      : 1;

  const khLin = Math.max(0, airDragLinear) * postureMult;
  const khQuad = Math.max(0, airDragCoeff) * postureMult * env;
  const kvLin = khLin * PHYSICS.AIR_DRAG_VERTICAL_MULT;
  const kvQuad = khQuad * PHYSICS.AIR_DRAG_VERTICAL_QUAD_MULT;

  const fh = 1 / (1 + (khLin + khQuad * speed) * dt);
  const fv = 1 / (1 + (kvLin + kvQuad * speed) * dt);

  const prevVx = vel.x;
  const prevVy = vel.y;
  const prevVz = vel.z;

  vel.x *= fh;
  vel.y *= fv;
  vel.z *= fh;

  return Math.hypot(prevVx - vel.x, prevVy - vel.y, prevVz - vel.z) / dt;
}

/**
 * Non-mutating estimate of instantaneous aerodynamic drag deceleration (m/s^2)
 * for wind audio / HUD feedback.
 */
export function estimateAerodynamicDragDecel(
  vel: Vec3,
  airDragCoeff: number,
  postureMult: number,
  maxSkiSpeed: number,
  airDragLinear: number = PHYSICS.AIR_DRAG_LINEAR
): number {
  if (postureMult <= 0 || (airDragCoeff <= 0 && airDragLinear <= 0)) return 0;
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed <= 1e-4) return 0;
  const softSpeed = Math.max(1, maxSkiSpeed * PHYSICS.AIR_DRAG_ENVELOPE_RATIO);
  const env =
    speed > softSpeed
      ? 1 + PHYSICS.AIR_DRAG_ENVELOPE_GAIN * ((speed - softSpeed) / softSpeed)
      : 1;
  const khLin = Math.max(0, airDragLinear) * postureMult;
  const khQuad = Math.max(0, airDragCoeff) * postureMult * env;
  const kvLin = khLin * PHYSICS.AIR_DRAG_VERTICAL_MULT;
  const kvQuad = khQuad * PHYSICS.AIR_DRAG_VERTICAL_QUAD_MULT;
  const ah = khLin + khQuad * speed;
  const av = kvLin + kvQuad * speed;
  return Math.hypot(ah * vel.x, av * vel.y, ah * vel.z);
}

function clampHorizontalSpeed(vel: Vec3, maxSpeed: number): void {
  const horiz = Math.hypot(vel.x, vel.z);
  if (horiz > maxSpeed) {
    const scale = maxSpeed / horiz;
    vel.x *= scale;
    vel.z *= scale;
  }
}

function applyCappedNormalHop(vel: Vec3, normal: Vec3, targetNormalVel: number): void {
  const vn = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
  if (vn < targetNormalVel) {
    const add = targetNormalVel - vn;
    vel.x += normal.x * add;
    vel.y += normal.y * add;
    vel.z += normal.z * add;
  }
}

/**
 * Pure fixed-timestep movement step implementing classic jump-tap alpine skiing,
 * slope-tangent momentum redirection, jetpack thrust/energy, and boundaries.
 */
export function stepActorPhysics(
  actor: ActorState,
  input: MoveInput,
  dt: number,
  colliders: WorldColliders = EMPTY_COLLIDERS,
  outResult?: PhysicsStepResult,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): void {
  if (outResult) {
    outResult.impactSpeed = 0;
    outResult.impactKind = 'none';
    outResult.impactX = 0;
    outResult.impactY = 0;
    outResult.impactZ = 0;
  }
  if (!actor.alive || dt <= 0) return;

  actor.yaw = input.yaw;
  actor.pitch = input.pitch;

  const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
  const maxEnergy = actor.maxEnergy > 0 ? actor.maxEnergy : getActorMaxEnergy(cls.id, actor.pack ?? cls.defaultPack);
  const jetRegen = cls.jetRegen * (actor.pack === 'energy' ? PACKS.energy.passiveRegenMult : 1.0);
  const jetDrain = cls.jetDrain;
  const jetUpThrust = cls.jetThrust;
  const maxWalkSpeed = cls.maxWalkSpeed;
  const maxSkiSpeed = cls.maxSkiSpeed;

  // Build horizontal wish direction from yaw + WASD
  const fwd = getForwardHorizontal(input.yaw);
  const right = getRightHorizontal(input.yaw);
  let wishX = fwd.x * input.forward + right.x * input.right;
  let wishZ = fwd.z * input.forward + right.z * input.right;
  const wishLen = Math.hypot(wishX, wishZ);
  const wishMag = wishLen > 1e-4 ? Math.min(1, wishLen) : 0;
  if (wishLen > 1e-4) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }

  // Edge-triggered jump buffer & rhythmic ski timers
  if (input.jumpPressed) {
    actor.jumpBufferTimer = PHYSICS.JUMP_BUFFER_SEC;
  } else if (actor.jumpBufferTimer > 0) {
    actor.jumpBufferTimer = Math.max(0, actor.jumpBufferTimer - dt);
  }
  if (actor.skiPulseTimer > 0) {
    actor.skiPulseTimer = Math.max(0, actor.skiPulseTimer - dt);
  }
  if (actor.skiChainTimer > 0) {
    actor.skiChainTimer = Math.max(0, actor.skiChainTimer - dt);
  }
  if (actor.skiChainTimer <= 0 && actor.grounded && actor.skiPulseTimer <= 0) {
    actor.skiChain = 0;
  }

  // Jetpack energy management with T1 minJetEnergy ignition hysteresis
  const minJetEnergy = actor.jetting ? 0.01 : PHYSICS.MIN_JET_IGNITE_ENERGY;
  const wantsJet = input.jet && actor.energy >= minJetEnergy;
  actor.jetting = wantsJet;
  if (wantsJet) {
    actor.energy = Math.max(0, actor.energy - jetDrain * dt);
    actor.jetRechargeTimer = PHYSICS.JET_RECHARGE_DELAY;
  } else {
    if (actor.jetRechargeTimer > 0) {
      actor.jetRechargeTimer = Math.max(0, actor.jetRechargeTimer - dt);
    } else {
      actor.energy = Math.min(maxEnergy, actor.energy + jetRegen * dt);
    }
  }

  // Sample surface directly beneath actor & update coyote time
  const preSurface = sampleSupportSurface(
    actor.pos.x,
    actor.pos.y,
    actor.pos.z,
    colliders,
    actor.team,
    activeForceFields,
    map
  );
  const wasGrounded = actor.grounded && actor.pos.y <= preSurface.y + PHYSICS.GROUND_SNAP_DIST;
  if (wasGrounded) {
    actor.coyoteTimer = PHYSICS.COYOTE_TIME_SEC;
  } else if (actor.coyoteTimer > 0) {
    actor.coyoteTimer = Math.max(0, actor.coyoteTimer - dt);
  }

  let justHopped = false;

  if (wantsJet) {
    // Authentic T1 simultaneous Jump-Jetting (Space + RMB on ground/coyote)
    if (actor.jumpBufferTimer > 0 && (wasGrounded || actor.coyoteTimer > 0)) {
      actor.jumpBufferTimer = 0;
      actor.coyoteTimer = 0;
      justHopped = true;
      actor.vel.y = Math.max(actor.vel.y, PHYSICS.JUMP_VELOCITY);
    }
    actor.grounded = false;
    actor.skiing = false;
    actor.skiPulseTimer = 0;
    actor.groundContactTimer = 0;

    // Darkstar T1 shared-pool jetpack thrust vectoring:
    // - On liftoff tick (wasGrounded) or zero WASD: 100% pure vertical lift.
    // - While airborne with WASD: split total jetThrust into sideForce + upForce
    //   using velocity alignment against cls.jetForwardSpeed.
    let sidePower = 0;
    if (!wasGrounded && wishMag > 0) {
      const orientation = actor.vel.x * wishX + actor.vel.z * wishZ;
      if (orientation < cls.jetForwardSpeed) {
        const rawSide = 1 - orientation / cls.jetForwardSpeed;
        sidePower = Math.max(0, Math.min(rawSide, cls.jetSideForce)) * wishMag;
      }
    }
    const upAccel = (1 - sidePower) * jetUpThrust;
    const sideAccel = sidePower * jetUpThrust;
    actor.vel.y += (upAccel - PHYSICS.GRAVITY) * dt;
    if (sideAccel > 0 && wishMag > 0) {
      actor.vel.x += wishX * sideAccel * dt;
      actor.vel.z += wishZ * sideAccel * dt;
    }
  } else if (actor.jumpBufferTimer > 0 && (wasGrounded || actor.coyoteTimer > 0)) {
    // Case A: Edge-triggered Space press on ground or within coyote window
    actor.jumpBufferTimer = 0;
    actor.coyoteTimer = 0;
    actor.groundContactTimer = 0;
    justHopped = true;

    const n = preSurface.normal;
    const horizSpeed = Math.hypot(actor.vel.x, actor.vel.z);
    // Regular jump on first press while standing/walking; rhythmic taps or high-speed/air catches engage skiing
    const triggerSki =
      actor.skiPulseTimer > 0 ||
      actor.skiChain >= 1 ||
      horizSpeed > maxWalkSpeed + 0.5 ||
      (!wasGrounded && (horizSpeed >= PHYSICS.SKI_CATCH_MIN_SPEED || actor.vel.y < -3.5));

    if (triggerSki) {
      projectVelocityOntoSlope(actor.vel, n);
      actor.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      actor.skiChain += 1;
      actor.skiChainTimer = PHYSICS.SKI_CHAIN_WINDOW_SEC;

      // Apply authentic T1 ski-edge steering (perpendicular carve / bounded low-speed push / brake)
      applySkiEdgeControl(actor.vel, n, wishX, wishZ, wishMag, maxWalkSpeed, dt);

      applyCappedNormalHop(actor.vel, n, PHYSICS.SKI_HOP_VELOCITY);
      actor.grounded = false;
      actor.skiing = true;
    } else {
      // Crisp T1 regular jump (~1.81m clear height under GRAVITY = 20.0)
      actor.vel.y = Math.max(actor.vel.y, PHYSICS.JUMP_VELOCITY);
      actor.grounded = false;
      actor.skiing = false;
      actor.skiChain = 1;
      actor.skiChainTimer = PHYSICS.SKI_CHAIN_WINDOW_SEC;
    }
  } else if (wasGrounded && actor.skiPulseTimer > 0) {
    // Case B: Active Ski Pulse while grounded — near-zero friction, slope gravity, perpendicular edge carving
    actor.grounded = true;
    actor.skiing = true;
    actor.groundContactTimer = 0;
    const n = preSurface.normal;

    projectVelocityOntoSlope(actor.vel, n);

    // Gravity projected onto slope tangent: g_tan = g - (g . n) n
    const gDotN = -PHYSICS.GRAVITY * n.y;
    const gx = -gDotN * n.x;
    const gy = -PHYSICS.GRAVITY - gDotN * n.y;
    const gz = -gDotN * n.z;
    actor.vel.x += gx * dt;
    actor.vel.y += gy * dt;
    actor.vel.z += gz * dt;

    // Purely perpendicular lateral carving, reverse ski-plow braking, or low-speed push-off
    applySkiEdgeControl(actor.vel, n, wishX, wishZ, wishMag, maxWalkSpeed, dt);

    // Near-zero ski friction
    const skiDrag = Math.max(0, 1 - PHYSICS.SKI_FRICTION * dt);
    actor.vel.x *= skiDrag;
    actor.vel.y *= skiDrag;
    actor.vel.z *= skiDrag;
  } else if (wasGrounded) {
    // Case C: Normal Walking — T1 progressive touchdown traction, directional speed caps & steep-slope slide
    actor.grounded = true;
    actor.skiing = false;
    const n = preSurface.normal;

    actor.groundContactTimer = Math.min(
      PHYSICS.GROUND_TRACTION_RAMP_SEC,
      (actor.groundContactTimer ?? 0) + dt
    );
    const traction =
      0.15 + 0.85 * (actor.groundContactTimer / PHYSICS.GROUND_TRACTION_RAMP_SEC);
    const isSteepSlope = n.y < PHYSICS.MAX_WALK_SLOPE_DOT;
    const effectiveTraction = isSteepSlope ? traction * 0.2 : traction;

    if (isSteepSlope) {
      // Unwalkable steep slope (> ~47 deg): gravity pulls actor downslope
      const gDotN = -PHYSICS.GRAVITY * n.y;
      actor.vel.x += -gDotN * n.x * dt;
      actor.vel.y += (-PHYSICS.GRAVITY - gDotN * n.y) * dt;
      actor.vel.z += -gDotN * n.z * dt;
    }

    const frictionScale = Math.max(0, 1 - PHYSICS.WALK_FRICTION * effectiveTraction * dt);
    if (wishLen > 1e-4) {
      const inputHypot = Math.hypot(input.forward, input.right);
      const dirMult =
        input.forward > 0 && inputHypot > 1e-4
          ? cls.backSideWalkMult + (1 - cls.backSideWalkMult) * (input.forward / inputHypot)
          : cls.backSideWalkMult;
      const targetWalkSpeed = maxWalkSpeed * dirMult * wishMag;
      const vAlong = actor.vel.x * wishX + actor.vel.z * wishZ;
      const perpX = actor.vel.x - vAlong * wishX;
      const perpZ = actor.vel.z - vAlong * wishZ;

      let nextAlong = vAlong;
      if (nextAlong > targetWalkSpeed) {
        // Above walk cap (e.g. non-ski touchdown): smoothly brake toward targetWalkSpeed via traction ramp
        nextAlong = Math.max(targetWalkSpeed, nextAlong * frictionScale);
      } else {
        if (nextAlong < 0) {
          nextAlong *= frictionScale;
        }
        const addSpeed = targetWalkSpeed - nextAlong;
        if (addSpeed > 0) {
          nextAlong += Math.min(addSpeed, PHYSICS.WALK_ACCEL * effectiveTraction * wishMag * dt);
        }
      }

      actor.vel.x = wishX * nextAlong + perpX * frictionScale;
      actor.vel.z = wishZ * nextAlong + perpZ * frictionScale;
    } else {
      actor.vel.x *= frictionScale;
      actor.vel.z *= frictionScale;
    }

    const vn = actor.vel.x * n.x + actor.vel.y * n.y + actor.vel.z * n.z;
    actor.vel.x -= vn * n.x;
    actor.vel.y -= vn * n.y;
    actor.vel.z -= vn * n.z;
  } else {
    // Case D: Airborne (no jet) — authentic T1 pure ballistic arc (zero passive air control)
    actor.grounded = false;
    actor.skiing = actor.skiPulseTimer > 0;
    actor.groundContactTimer = 0;
    actor.vel.y -= PHYSICS.GRAVITY * dt;
    if (PHYSICS.AIR_PASSIVE_ACCEL > 0 && wishLen > 1e-4) {
      actor.vel.x += wishX * PHYSICS.AIR_PASSIVE_ACCEL * wishMag * dt;
      actor.vel.z += wishZ * PHYSICS.AIR_PASSIVE_ACCEL * wishMag * dt;
    }
  }

  // T1 linear-dominant 3D character air resistance (class- and posture-dependent)
  const dragPostureMult = getAerodynamicPostureMult(actor.skiing, wantsJet);
  applyAerodynamicDrag(actor.vel, cls.airDragCoeff, dragPostureMult, maxSkiSpeed, dt, cls.airDragLinear);

  // Soft boundary pushback beyond map soft boundary
  let oob = false;
  if (Math.abs(actor.pos.x) > map.softBoundary) {
    oob = true;
    const over = Math.abs(actor.pos.x) - map.softBoundary;
    const sign = Math.sign(actor.pos.x);
    actor.vel.x -= sign * (32 + over * 5.5) * dt;
  }
  if (Math.abs(actor.pos.z) > map.softBoundary) {
    oob = true;
    const over = Math.abs(actor.pos.z) - map.softBoundary;
    const sign = Math.sign(actor.pos.z);
    actor.vel.z -= sign * (32 + over * 5.5) * dt;
  }
  actor.outOfBounds = oob;

  clampHorizontalSpeed(actor.vel, PHYSICS.MAX_HORIZ_SPEED);

  // Integrate position
  const prevY = actor.pos.y;
  actor.pos.x += actor.vel.x * dt;
  actor.pos.y += actor.vel.y * dt;
  actor.pos.z += actor.vel.z * dt;

  // Hard boundary safety clamp inside mesh
  if (actor.pos.x > map.hardBoundary) {
    actor.pos.x = map.hardBoundary;
    if (actor.vel.x > 0) actor.vel.x *= -0.35;
  } else if (actor.pos.x < -map.hardBoundary) {
    actor.pos.x = -map.hardBoundary;
    if (actor.vel.x < 0) actor.vel.x *= -0.35;
  }
  if (actor.pos.z > map.hardBoundary) {
    actor.pos.z = map.hardBoundary;
    if (actor.vel.z > 0) actor.vel.z *= -0.35;
  } else if (actor.pos.z < -map.hardBoundary) {
    actor.pos.z = -map.hardBoundary;
    if (actor.vel.z < 0) actor.vel.z *= -0.35;
  }

  // Resolve ceiling head-bumps before lateral walls, then solid box, cylinder & ramp flank walls
  resolveBoxCeilingCollisions(actor, prevY, colliders, activeForceFields, outResult);
  resolveCylinderCeilingCollisions(actor, prevY, colliders, outResult);
  resolveRampCeilingCollisions(actor, prevY, colliders, outResult);
  resolveBoxSideCollisions(actor, colliders, activeForceFields, outResult);
  resolveCylinderSideCollisions(actor, colliders, outResult);
  resolveRampSideCollisions(actor, colliders, outResult);

  // Post-integration ground / slope collision & touchdown catch
  const postSurface = sampleSupportSurface(
    actor.pos.x,
    actor.pos.y,
    actor.pos.z,
    colliders,
    actor.team,
    activeForceFields,
    map
  );
  const n = postSurface.normal;
  const distAbove = actor.pos.y - postSurface.y;

  if (distAbove <= 0) {
    if (!wasGrounded && outResult) {
      const impactVn = -(actor.vel.x * n.x + actor.vel.y * n.y + actor.vel.z * n.z);
      if (impactVn > PHYSICS.CRATER_GROUND_THRESHOLD && impactVn > outResult.impactSpeed) {
        outResult.impactSpeed = impactVn;
        outResult.impactKind = 'ground';
        outResult.impactX = actor.pos.x;
        outResult.impactY = postSurface.y;
        outResult.impactZ = actor.pos.z;
      }
    }
    actor.pos.y = postSurface.y;
    const horizSpeed = Math.hypot(actor.vel.x, actor.vel.z);
    const canCatchSki =
      !wantsJet &&
      (actor.skiPulseTimer > 0 ||
        (actor.jumpBufferTimer > 0 &&
          (actor.skiChain >= 1 ||
            horizSpeed >= PHYSICS.SKI_CATCH_MIN_SPEED ||
            actor.vel.y < -4.0)));

    if (canCatchSki) {
      // Catch slope cleanly — pure geometric projection converts downslope drops into downhill speed
      projectVelocityOntoSlope(actor.vel, n);
      actor.groundContactTimer = 0;
      if (actor.jumpBufferTimer > 0) {
        actor.jumpBufferTimer = 0;
        actor.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
        actor.skiChain = Math.max(2, actor.skiChain + 1);
        actor.skiChainTimer = PHYSICS.SKI_CHAIN_WINDOW_SEC;
        if (wasGrounded) {
          applyCappedNormalHop(actor.vel, n, PHYSICS.SKI_HOP_VELOCITY);
          actor.grounded = false;
        } else {
          // Airborne landing-catch: stick cleanly onto slope so full carving & slope gravity engage immediately
          actor.grounded = true;
        }
        actor.skiing = true;
      } else {
        actor.grounded = true;
        actor.skiing = true;
      }
    } else {
      projectVelocityOntoSlope(actor.vel, n);
      actor.grounded = !wantsJet;
      actor.skiing = false;
      if (!actor.grounded) actor.groundContactTimer = 0;
    }
  } else if (!justHopped && wasGrounded && !wantsJet && distAbove <= PHYSICS.GROUND_SNAP_DIST) {
    const vn = actor.vel.x * n.x + actor.vel.y * n.y + actor.vel.z * n.z;
    if (vn <= PHYSICS.CREST_LAUNCH_NORMAL_VEL) {
      actor.pos.y = postSurface.y;
      const activeSki = actor.skiPulseTimer > 0;
      projectVelocityOntoSlope(actor.vel, n);
      actor.grounded = true;
      actor.skiing = activeSki;
      if (activeSki) actor.groundContactTimer = 0;
    } else {
      actor.grounded = false;
      actor.skiing = actor.skiPulseTimer > 0;
      actor.groundContactTimer = 0;
    }
  } else {
    actor.grounded = false;
    actor.skiing = !wantsJet && actor.skiPulseTimer > 0;
    actor.groundContactTimer = 0;
  }
}

export function getAltitudeAboveTerrain(pos: Vec3, map: MapDefinition = DEFAULT_MAP): number {
  return Math.max(0, pos.y - map.getHeight(pos.x, pos.z));
}

export function getAltitudeAboveSupport(
  pos: Vec3,
  colliders: WorldColliders = EMPTY_COLLIDERS,
  actorTeam?: Team | null,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): number {
  let supportY = map.getHeight(pos.x, pos.z);

  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    if (
      pos.x >= r.minX - 0.3 &&
      pos.x <= r.maxX + 0.3 &&
      pos.z >= r.minZ - 0.3 &&
      pos.z <= r.maxZ + 0.3
    ) {
      const t =
        r.axis === 'z'
          ? Math.max(0, Math.min(1, (pos.z - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)))
          : Math.max(0, Math.min(1, (pos.x - r.minX) / Math.max(0.001, r.maxX - r.minX)));
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      const aboveBeamBottom =
        r.thickness === undefined || r.thickness <= 0 || pos.y >= rampY - r.thickness;
      if (aboveBeamBottom && rampY <= pos.y + 0.5 && rampY > supportY) {
        supportY = rampY;
      }
    }
  }

  const rad = PHYSICS.PLAYER_RADIUS;
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, actorTeam, activeForceFields)) continue;
    if (
      pos.x + rad > b.minX &&
      pos.x - rad < b.maxX &&
      pos.z + rad > b.minZ &&
      pos.z - rad < b.maxZ
    ) {
      if (b.maxY <= pos.y + 0.5 && b.maxY > supportY) {
        supportY = b.maxY;
      }
    }
  }

  forEachNearbyCylinder(colliders, pos.x, pos.z, rad, (c) => {
    const dx = pos.x - c.x;
    const dz = pos.z - c.z;
    const sumR = c.radius + rad;
    if (dx * dx + dz * dz < sumR * sumR) {
      if (c.maxY <= pos.y + 0.5 && c.maxY > supportY) {
        supportY = c.maxY;
      }
    }
  });

  return Math.max(0, pos.y - supportY);
}
