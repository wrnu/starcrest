import { ARMOR_CLASSES, getActorMaxEnergy, PACKS, PHYSICS } from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import type { AABBCollider, ActiveForceFields, ActorState, MoveInput, Team, Vec3, WorldColliders } from './types';

export const EMPTY_COLLIDERS: WorldColliders = { boxes: [], ramps: [] };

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
      if (rampY >= bestY && y >= rampY - 1.2) {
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
    if (actor.pos.y >= b.maxY - 0.25 || actor.pos.y + h <= b.minY + 0.02) {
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

function resolveRampSideCollisions(
  actor: ActorState,
  colliders: WorldColliders,
  outResult?: PhysicsStepResult
): void {
  const rad = PHYSICS.PLAYER_RADIUS;
  const h = PHYSICS.PLAYER_HEIGHT;
  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    const rampMinY = Math.min(r.yStart, r.yEnd);
    if (actor.pos.y + h <= rampMinY) continue;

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

      // Walkable deck grace: allow smooth entry onto low ramp lip or riding on sloped deck
      if (actor.pos.y >= rampY - 0.70) {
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

function redirectVelocityAlongSlope(vel: Vec3, normal: Vec3, retainFactor: number, maxSpeed: number = PHYSICS.MAX_HORIZ_SPEED): void {
  const vn = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
  if (vn >= 0) return;

  const speedBefore = Math.hypot(vel.x, vel.y, vel.z);
  vel.x -= vn * normal.x;
  vel.y -= vn * normal.y;
  vel.z -= vn * normal.z;

  if (retainFactor > 0) {
    const speedAfter = Math.hypot(vel.x, vel.y, vel.z);
    if (speedAfter > 0.25 && speedBefore > speedAfter) {
      const target = Math.min(speedBefore * retainFactor, maxSpeed);
      if (target > speedAfter) {
        const scale = target / speedAfter;
        vel.x *= scale;
        vel.y *= scale;
        vel.z *= scale;
      }
    }
  }
}

export function getAerodynamicPostureMult(skiing: boolean, jetting: boolean): number {
  if (skiing && !jetting) return PHYSICS.AIR_DRAG_SKI_TUCK_MULT;
  if (jetting) return PHYSICS.AIR_DRAG_JET_MULT;
  return PHYSICS.AIR_DRAG_UPRIGHT_MULT;
}

/**
 * Pure quadratic 3D aerodynamic air resistance (a_d = -k_eff * |v| * v) with
 * smooth high-speed envelope ramp and unconditionally stable semi-implicit update.
 * Returns instantaneous drag deceleration magnitude (m/s^2).
 */
export function applyAerodynamicDrag(
  vel: Vec3,
  airDragCoeff: number,
  postureMult: number,
  maxSkiSpeed: number,
  dt: number
): number {
  if (dt <= 0 || airDragCoeff <= 0 || postureMult <= 0) return 0;
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed <= 1e-4) return 0;

  const softSpeed = Math.max(1, maxSkiSpeed * PHYSICS.AIR_DRAG_ENVELOPE_RATIO);
  const env =
    speed > softSpeed
      ? 1 + PHYSICS.AIR_DRAG_ENVELOPE_GAIN * ((speed - softSpeed) / softSpeed)
      : 1;

  const kh = airDragCoeff * postureMult * env;
  const kv = kh * PHYSICS.AIR_DRAG_VERTICAL_MULT;

  const fh = 1 / (1 + kh * speed * dt);
  const fv = 1 / (1 + kv * speed * dt);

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
  maxSkiSpeed: number
): number {
  if (airDragCoeff <= 0 || postureMult <= 0) return 0;
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed <= 1e-4) return 0;
  const softSpeed = Math.max(1, maxSkiSpeed * PHYSICS.AIR_DRAG_ENVELOPE_RATIO);
  const env =
    speed > softSpeed
      ? 1 + PHYSICS.AIR_DRAG_ENVELOPE_GAIN * ((speed - softSpeed) / softSpeed)
      : 1;
  const kh = airDragCoeff * postureMult * env;
  const kv = kh * PHYSICS.AIR_DRAG_VERTICAL_MULT;
  return Math.hypot(kh * speed * vel.x, kv * speed * vel.y, kh * speed * vel.z);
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

  // Jetpack energy management
  const wantsJet = input.jet && actor.energy > 0.01;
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
    // Jetpack lifts off ground cleanly and applies upward + air-control thrust
    actor.grounded = false;
    actor.skiing = false;
    actor.skiPulseTimer = 0;
    actor.vel.y += (jetUpThrust - PHYSICS.GRAVITY) * dt;
    actor.vel.x += wishX * PHYSICS.JET_AIR_ACCEL * wishMag * dt;
    actor.vel.z += wishZ * PHYSICS.JET_AIR_ACCEL * wishMag * dt;
  } else if (actor.jumpBufferTimer > 0 && (wasGrounded || actor.coyoteTimer > 0)) {
    // Case A: Edge-triggered Space press on ground or within coyote window
    actor.jumpBufferTimer = 0;
    actor.coyoteTimer = 0;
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
      redirectVelocityAlongSlope(actor.vel, n, 0.99, maxSkiSpeed);
      actor.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      actor.skiChain += 1;
      actor.skiChainTimer = PHYSICS.SKI_CHAIN_WINDOW_SEC;

      // Apply responsive lateral carving on the ski-hop tick
      if (wishLen > 1e-4) {
        const wDotN = wishX * n.x + wishZ * n.z;
        const wx = wishX - wDotN * n.x;
        const wy = -wDotN * n.y;
        const wz = wishZ - wDotN * n.z;
        const wNorm = Math.hypot(wx, wy, wz) || 1;
        actor.vel.x += (wx / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
        actor.vel.y += (wy / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
        actor.vel.z += (wz / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
      }

      applyCappedNormalHop(actor.vel, n, PHYSICS.SKI_HOP_VELOCITY);
      actor.grounded = false;
      actor.skiing = true;
    } else {
      // Crisp regular jump (~2.0m clear height under GRAVITY = 19.6)
      actor.vel.y = Math.max(actor.vel.y, PHYSICS.JUMP_VELOCITY);
      actor.grounded = false;
      actor.skiing = false;
      actor.skiChain = 1;
      actor.skiChainTimer = PHYSICS.SKI_CHAIN_WINDOW_SEC;
    }
  } else if (wasGrounded && actor.skiPulseTimer > 0) {
    // Case B: Active Ski Pulse while grounded — near-zero friction, slope gravity, carving
    actor.grounded = true;
    actor.skiing = true;
    const n = preSurface.normal;

    redirectVelocityAlongSlope(actor.vel, n, 1.0, maxSkiSpeed);

    // Gravity projected onto slope tangent: g_tan = g - (g . n) n
    const gDotN = -PHYSICS.GRAVITY * n.y;
    const gx = -gDotN * n.x;
    const gy = -PHYSICS.GRAVITY - gDotN * n.y;
    const gz = -gDotN * n.z;
    actor.vel.x += gx * dt;
    actor.vel.y += gy * dt;
    actor.vel.z += gz * dt;

    // Gentle lateral/directional carving projected onto tangent plane
    if (wishLen > 1e-4) {
      const wDotN = wishX * n.x + wishZ * n.z;
      const wx = wishX - wDotN * n.x;
      const wy = -wDotN * n.y;
      const wz = wishZ - wDotN * n.z;
      const wNorm = Math.hypot(wx, wy, wz) || 1;
      actor.vel.x += (wx / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
      actor.vel.y += (wy / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
      actor.vel.z += (wz / wNorm) * PHYSICS.SKI_CARVE_ACCEL * wishMag * dt;
    }

    // Near-zero ski friction
    const skiDrag = Math.max(0, 1 - PHYSICS.SKI_FRICTION * dt);
    actor.vel.x *= skiDrag;
    actor.vel.y *= skiDrag;
    actor.vel.z *= skiDrag;
  } else if (wasGrounded) {
    // Case C: Normal Walking — crisp ground friction & bounded walk speed
    actor.grounded = true;
    actor.skiing = false;
    const n = preSurface.normal;

    const frictionScale = Math.max(0, 1 - PHYSICS.WALK_FRICTION * dt);
    actor.vel.x *= frictionScale;
    actor.vel.z *= frictionScale;

    if (wishLen > 1e-4) {
      const currentAlongWish = actor.vel.x * wishX + actor.vel.z * wishZ;
      const addSpeed = maxWalkSpeed * wishMag - currentAlongWish;
      if (addSpeed > 0) {
        const accelSpeed = Math.min(addSpeed, PHYSICS.WALK_ACCEL * wishMag * dt);
        actor.vel.x += wishX * accelSpeed;
        actor.vel.z += wishZ * accelSpeed;
      }
    }

    const vn = actor.vel.x * n.x + actor.vel.y * n.y + actor.vel.z * n.z;
    actor.vel.x -= vn * n.x;
    actor.vel.y -= vn * n.y;
    actor.vel.z -= vn * n.z;
  } else {
    // Case D: Airborne (no jet)
    actor.grounded = false;
    actor.skiing = actor.skiPulseTimer > 0;
    actor.vel.y -= PHYSICS.GRAVITY * dt;
    if (wishLen > 1e-4) {
      actor.vel.x += wishX * PHYSICS.AIR_PASSIVE_ACCEL * wishMag * dt;
      actor.vel.z += wishZ * PHYSICS.AIR_PASSIVE_ACCEL * wishMag * dt;
    }
  }

  // Quadratic 3D character air resistance (class- and posture-dependent)
  const dragPostureMult = getAerodynamicPostureMult(actor.skiing, wantsJet);
  applyAerodynamicDrag(actor.vel, cls.airDragCoeff, dragPostureMult, maxSkiSpeed, dt);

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

  clampHorizontalSpeed(actor.vel, maxSkiSpeed);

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

  // Resolve indoor ceiling head-bumps before lateral walls, then solid box & ramp flank walls
  resolveBoxCeilingCollisions(actor, prevY, colliders, activeForceFields, outResult);
  resolveBoxSideCollisions(actor, colliders, activeForceFields, outResult);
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
      // Catch slope cleanly — convert vertical drop into downhill ski momentum
      redirectVelocityAlongSlope(actor.vel, n, wasGrounded ? 1.0 : 0.985, maxSkiSpeed);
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
      redirectVelocityAlongSlope(actor.vel, n, 0);
      actor.grounded = !wantsJet;
      actor.skiing = false;
    }
  } else if (!justHopped && wasGrounded && !wantsJet && distAbove <= PHYSICS.GROUND_SNAP_DIST) {
    const vn = actor.vel.x * n.x + actor.vel.y * n.y + actor.vel.z * n.z;
    if (vn <= PHYSICS.CREST_LAUNCH_NORMAL_VEL) {
      actor.pos.y = postSurface.y;
      const activeSki = actor.skiPulseTimer > 0;
      redirectVelocityAlongSlope(actor.vel, n, activeSki ? 1.0 : 0, maxSkiSpeed);
      actor.grounded = true;
      actor.skiing = activeSki;
    } else {
      actor.grounded = false;
      actor.skiing = actor.skiPulseTimer > 0;
    }
  } else {
    actor.grounded = false;
    actor.skiing = !wantsJet && actor.skiPulseTimer > 0;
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
      if (rampY <= pos.y + 0.5 && rampY > supportY) {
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

  return Math.max(0, pos.y - supportY);
}
