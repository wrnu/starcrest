import { ARMOR_CLASSES, createDefaultAmmo, CTF, OVERTIME_MAX_SEC, PHYSICS, WEAPON_ORDER } from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { EMPTY_COLLIDERS, isColliderSolidForTeam } from './physics';
import { forEachNearbyCylinder } from './spatialGrid';
import type { ActiveForceFields, ActorState, FlagState, Team, Vec3, WorldColliders } from './types';

export type CtfEvent =
  | { type: 'flag_grab'; team: Team; actorId: string; actorName: string; fromBase: boolean }
  | { type: 'flag_drop'; team: Team; actorId: string; actorName: string; autoReturned: boolean; passed?: boolean; concussed?: boolean }
  | { type: 'flag_return'; team: Team; byActorName: string | null }
  | { type: 'flag_capture'; scoringTeam: Team; actorId: string; actorName: string; newScore: number }
  | { type: 'overtime_start'; durationSec: number }
  | { type: 'match_end'; winner: Team | 'draw' };

export interface CtfState {
  flags: Record<Team, FlagState>;
  score: Record<Team, number>;
  matchTimeRemaining: number;
  winner: Team | 'draw' | null;
  overtime?: boolean;
}

export function getEnemyTeam(team: Team): Team {
  return team === 'crimson_talon' ? 'azure_spire' : 'crimson_talon';
}

function cloneVec(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function createCtfState(
  map: MapDefinition = DEFAULT_MAP,
  timeLimitSec: number = CTF.MATCH_DURATION_SEC
): CtfState {
  return {
    flags: {
      crimson_talon: {
        team: 'crimson_talon',
        status: 'AT_BASE',
        pos: cloneVec(map.bases.crimson_talon.flagStand),
        vel: { x: 0, y: 0, z: 0 },
        basePos: cloneVec(map.bases.crimson_talon.flagStand),
        carrierId: null,
        dropTimer: 0,
        pickupLockoutId: null,
        pickupLockoutTimer: 0,
      },
      azure_spire: {
        team: 'azure_spire',
        status: 'AT_BASE',
        pos: cloneVec(map.bases.azure_spire.flagStand),
        vel: { x: 0, y: 0, z: 0 },
        basePos: cloneVec(map.bases.azure_spire.flagStand),
        carrierId: null,
        dropTimer: 0,
        pickupLockoutId: null,
        pickupLockoutTimer: 0,
      },
    },
    score: {
      crimson_talon: 0,
      azure_spire: 0,
    },
    matchTimeRemaining: timeLimitSec,
    winner: null,
    overtime: false,
  };
}

export function returnFlagToBase(flag: FlagState): void {
  flag.status = 'AT_BASE';
  flag.carrierId = null;
  flag.dropTimer = 0;
  flag.pickupLockoutId = null;
  flag.pickupLockoutTimer = 0;
  flag.pos.x = flag.basePos.x;
  flag.pos.y = flag.basePos.y;
  flag.pos.z = flag.basePos.z;
  flag.vel.x = 0;
  flag.vel.y = 0;
  flag.vel.z = 0;
}

function isOutOfBoundsPos(pos: Vec3, map: MapDefinition = DEFAULT_MAP): boolean {
  return Math.abs(pos.x) > map.softBoundary || Math.abs(pos.z) > map.softBoundary;
}

const FLAG_RADIUS = 0.35;

function sampleFlagSupportHeight(
  x: number,
  prevY: number,
  z: number,
  colliders: WorldColliders,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): number {
  let bestY = map.getHeight(x, z);

  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) {
      const t =
        r.axis === 'z'
          ? Math.max(0, Math.min(1, (z - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)))
          : Math.max(0, Math.min(1, (x - r.minX) / Math.max(0.001, r.maxX - r.minX)));
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      const minFlagY =
        r.thickness !== undefined && r.thickness > 0
          ? Math.max(rampY - 0.85, rampY - r.thickness)
          : rampY - 0.85;
      if (prevY >= minFlagY && rampY > bestY) {
        bestY = rampY;
      }
    }
  }

  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, null, activeForceFields)) continue;
    if (
      x + FLAG_RADIUS > b.minX &&
      x - FLAG_RADIUS < b.maxX &&
      z + FLAG_RADIUS > b.minZ &&
      z - FLAG_RADIUS < b.maxZ
    ) {
      if (prevY >= b.maxY - 0.85 && b.maxY > bestY) {
        bestY = b.maxY;
      }
    }
  }

  forEachNearbyCylinder(colliders, x, z, FLAG_RADIUS, (c) => {
    const dx = x - c.x;
    const dz = z - c.z;
    const sumR = c.radius + FLAG_RADIUS;
    if (dx * dx + dz * dz < sumR * sumR) {
      if (prevY >= c.maxY - 0.85 && c.maxY > bestY) {
        bestY = c.maxY;
      }
    }
  });

  return bestY;
}

export function stepDroppedFlagPhysics(
  flag: FlagState,
  dt: number,
  colliders: WorldColliders,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): boolean {
  const prevY = flag.pos.y;
  flag.vel.y -= PHYSICS.GRAVITY * dt;
  flag.pos.x += flag.vel.x * dt;
  flag.pos.y += flag.vel.y * dt;
  flag.pos.z += flag.vel.z * dt;
  resolveFlagBoxSides(flag, prevY, colliders, activeForceFields);
  const supportY = sampleFlagSupportHeight(flag.pos.x, prevY, flag.pos.z, colliders, activeForceFields, map);
  if (flag.pos.y <= supportY + 0.1) {
    flag.pos.y = supportY + 0.1;
    flag.vel.y = 0;
    flag.vel.x *= Math.max(0, 1 - 6 * dt);
    flag.vel.z *= Math.max(0, 1 - 6 * dt);
  }
  if (flag.pickupLockoutTimer && flag.pickupLockoutTimer > 0) {
    flag.pickupLockoutTimer = Math.max(0, flag.pickupLockoutTimer - dt);
    if (flag.pickupLockoutTimer <= 0) flag.pickupLockoutId = null;
  }
  flag.dropTimer -= dt;
  return flag.dropTimer <= 0 || isOutOfBoundsPos(flag.pos, map);
}

function resolveFlagBoxSides(
  flag: FlagState,
  prevY: number,
  colliders: WorldColliders,
  activeForceFields?: ActiveForceFields
): void {
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (!isColliderSolidForTeam(b, null, activeForceFields)) continue;
    // Ceiling clamp for flags tossed upward into enclosed room roofs (never trigger on floor-level walls!)
    if (
      flag.vel.y > 0 &&
      flag.pos.x + FLAG_RADIUS > b.minX &&
      flag.pos.x - FLAG_RADIUS < b.maxX &&
      flag.pos.z + FLAG_RADIUS > b.minZ &&
      flag.pos.z - FLAG_RADIUS < b.maxZ &&
      prevY <= b.minY - 0.05 &&
      flag.pos.y > b.minY - 0.1
    ) {
      flag.pos.y = b.minY - 0.1;
      flag.vel.y = -flag.vel.y * 0.25;
      continue;
    }
    if (
      prevY >= b.maxY - 0.25 ||
      flag.pos.y >= b.maxY - 0.25 ||
      (flag.pos.y <= b.minY - 0.15 && prevY <= b.minY - 0.15)
    ) {
      continue;
    }
    const overlapX1 = flag.pos.x + FLAG_RADIUS - b.minX;
    const overlapX2 = b.maxX - (flag.pos.x - FLAG_RADIUS);
    const overlapZ1 = flag.pos.z + FLAG_RADIUS - b.minZ;
    const overlapZ2 = b.maxZ - (flag.pos.z - FLAG_RADIUS);

    if (overlapX1 > 0 && overlapX2 > 0 && overlapZ1 > 0 && overlapZ2 > 0) {
      const minXOverlap = Math.min(overlapX1, overlapX2);
      const minZOverlap = Math.min(overlapZ1, overlapZ2);
      if (minXOverlap < minZOverlap) {
        if (overlapX1 < overlapX2) {
          flag.pos.x = b.minX - FLAG_RADIUS;
          if (flag.vel.x > 0) flag.vel.x = -flag.vel.x * 0.3;
        } else {
          flag.pos.x = b.maxX + FLAG_RADIUS;
          if (flag.vel.x < 0) flag.vel.x = -flag.vel.x * 0.3;
        }
      } else {
        if (overlapZ1 < overlapZ2) {
          flag.pos.z = b.minZ - FLAG_RADIUS;
          if (flag.vel.z > 0) flag.vel.z = -flag.vel.z * 0.3;
        } else {
          flag.pos.z = b.maxZ + FLAG_RADIUS;
          if (flag.vel.z < 0) flag.vel.z = -flag.vel.z * 0.3;
        }
      }
    }
  }

  // Solid cylinder collision (rocks, trees, beacons) for dropped/tossed flags
  forEachNearbyCylinder(colliders, flag.pos.x, flag.pos.z, FLAG_RADIUS, (c) => {
    const dx = flag.pos.x - c.x;
    const dz = flag.pos.z - c.z;
    const sumR = c.radius + FLAG_RADIUS;
    const distSq = dx * dx + dz * dz;
    if (distSq >= sumR * sumR) return;

    if (
      flag.vel.y > 0 &&
      prevY <= c.minY - 0.05 &&
      flag.pos.y > c.minY - 0.1
    ) {
      flag.pos.y = c.minY - 0.1;
      flag.vel.y = -flag.vel.y * 0.25;
      return;
    }
    if (
      prevY >= c.maxY - 0.25 ||
      flag.pos.y >= c.maxY - 0.25 ||
      (flag.pos.y <= c.minY - 0.15 && prevY <= c.minY - 0.15)
    ) {
      return;
    }

    const dist = Math.sqrt(distSq);
    const nx = dist > 1e-5 ? dx / dist : 1;
    const nz = dist > 1e-5 ? dz / dist : 0;
    flag.pos.x = c.x + nx * sumR;
    flag.pos.z = c.z + nz * sumR;
    const vn = -(flag.vel.x * nx + flag.vel.z * nz);
    if (vn > 0) {
      flag.vel.x += 1.3 * vn * nx;
      flag.vel.z += 1.3 * vn * nz;
    }
  });

  // Solid ramp side-wall collision for dropped flags
  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    const hasThickness = r.thickness !== undefined && r.thickness > 0;
    const rampCoarseMinY = Math.min(r.yStart, r.yEnd) - (hasThickness ? r.thickness! : 0);
    if (flag.pos.y + FLAG_RADIUS < rampCoarseMinY) continue;
    const overlapX1 = flag.pos.x + FLAG_RADIUS - r.minX;
    const overlapX2 = r.maxX - (flag.pos.x - FLAG_RADIUS);
    const overlapZ1 = flag.pos.z + FLAG_RADIUS - r.minZ;
    const overlapZ2 = r.maxZ - (flag.pos.z - FLAG_RADIUS);
    if (overlapX1 > 0 && overlapX2 > 0 && overlapZ1 > 0 && overlapZ2 > 0) {
      const cx = Math.max(r.minX, Math.min(r.maxX, flag.pos.x));
      const cz = Math.max(r.minZ, Math.min(r.maxZ, flag.pos.z));
      const t =
        r.axis === 'z'
          ? Math.max(0, Math.min(1, (cz - r.minZ) / Math.max(0.001, r.maxZ - r.minZ)))
          : Math.max(0, Math.min(1, (cx - r.minX) / Math.max(0.001, r.maxX - r.minX)));
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      const rampBotY = hasThickness ? rampY - r.thickness! : Math.min(r.yStart, r.yEnd);
      if (flag.pos.y + FLAG_RADIUS <= rampBotY) continue;
      const stepGrace = hasThickness ? Math.min(0.65, r.thickness! * 0.72) : 0.65;
      if (flag.pos.y >= rampY - stepGrace || prevY >= rampY - stepGrace) continue;

      const minXOverlap = Math.min(overlapX1, overlapX2);
      const minZOverlap = Math.min(overlapZ1, overlapZ2);
      if (minXOverlap < minZOverlap) {
        if (overlapX1 < overlapX2) {
          flag.pos.x = r.minX - FLAG_RADIUS;
          if (flag.vel.x > 0) flag.vel.x = -flag.vel.x * 0.3;
        } else {
          flag.pos.x = r.maxX + FLAG_RADIUS;
          if (flag.vel.x < 0) flag.vel.x = -flag.vel.x * 0.3;
        }
      } else {
        if (overlapZ1 < overlapZ2) {
          flag.pos.z = r.minZ - FLAG_RADIUS;
          if (flag.vel.z > 0) flag.vel.z = -flag.vel.z * 0.3;
        } else {
          flag.pos.z = r.maxZ + FLAG_RADIUS;
          if (flag.vel.z < 0) flag.vel.z = -flag.vel.z * 0.3;
        }
      }
    }
  }
}

export function dropFlagForActor(
  ctf: CtfState,
  actor: ActorState,
  events: CtfEvent[],
  colliders: WorldColliders = EMPTY_COLLIDERS,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): void {
  const enemyTeam = getEnemyTeam(actor.team);
  const flag = ctf.flags[enemyTeam];
  if (flag.status !== 'CARRIED' || flag.carrierId !== actor.id) return;

  if (isOutOfBoundsPos(actor.pos, map)) {
    returnFlagToBase(flag);
    events.push({
      type: 'flag_drop',
      team: enemyTeam,
      actorId: actor.id,
      actorName: actor.name,
      autoReturned: true,
    });
    events.push({ type: 'flag_return', team: enemyTeam, byActorName: null });
    return;
  }

  flag.status = 'DROPPED';
  flag.carrierId = null;
  flag.dropTimer = CTF.FLAG_DROP_RETURN_SEC;
  const dropStartY = actor.pos.y + 1.2;
  const supportY = sampleFlagSupportHeight(actor.pos.x, dropStartY, actor.pos.z, colliders, activeForceFields, map);
  flag.pos.x = actor.pos.x;
  flag.pos.y = Math.max(dropStartY, supportY + 0.5);
  flag.pos.z = actor.pos.z;
  flag.vel.x = actor.vel.x * 0.45;
  flag.vel.y = Math.max(4.5, actor.vel.y * 0.35 + 4.0);
  flag.vel.z = actor.vel.z * 0.45;

  events.push({
    type: 'flag_drop',
    team: enemyTeam,
    actorId: actor.id,
    actorName: actor.name,
    autoReturned: false,
  });
}

export function concussFlagForActor(
  ctf: CtfState,
  victim: ActorState,
  events: CtfEvent[],
  colliders: WorldColliders = EMPTY_COLLIDERS,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): boolean {
  const enemyTeam = getEnemyTeam(victim.team);
  const flag = ctf.flags[enemyTeam];
  if (flag.status !== 'CARRIED' || flag.carrierId !== victim.id) return false;
  dropFlagForActor(ctf, victim, events, colliders, activeForceFields, map);
  flag.pickupLockoutId = victim.id;
  flag.pickupLockoutTimer = 1.2;
  const last = events[events.length - 1];
  if (last && last.type === 'flag_drop') {
    last.concussed = true;
  }
  return true;
}

export function passFlagForActor(
  ctf: CtfState,
  actor: ActorState,
  lookDir: Vec3,
  events: CtfEvent[],
  colliders: WorldColliders = EMPTY_COLLIDERS,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP
): boolean {
  if (!actor.alive) return false;
  const enemyTeam = getEnemyTeam(actor.team);
  const flag = ctf.flags[enemyTeam];
  if (flag.status !== 'CARRIED' || flag.carrierId !== actor.id) return false;

  const norm = Math.hypot(lookDir.x, lookDir.y, lookDir.z) || 1;
  const lx = lookDir.x / norm;
  const ly = lookDir.y / norm;
  const lz = lookDir.z / norm;

  flag.status = 'DROPPED';
  flag.carrierId = null;
  flag.dropTimer = CTF.FLAG_DROP_RETURN_SEC;
  flag.pickupLockoutId = actor.id;
  flag.pickupLockoutTimer = 0.5;

  const startY = actor.pos.y + 1.5;
  const supportY = sampleFlagSupportHeight(actor.pos.x, startY, actor.pos.z, colliders, activeForceFields, map);
  flag.pos.x = actor.pos.x + lx * 1.1;
  flag.pos.y = Math.max(startY, supportY + 0.5);
  flag.pos.z = actor.pos.z + lz * 1.1;
  flag.vel.x = lx * 24 + actor.vel.x * 0.85;
  flag.vel.y = Math.max(4.5, ly * 24 + actor.vel.y * 0.85 + 3.0);
  flag.vel.z = lz * 24 + actor.vel.z * 0.85;

  events.push({
    type: 'flag_drop',
    team: enemyTeam,
    actorId: actor.id,
    actorName: actor.name,
    autoReturned: false,
    passed: true,
  });
  return true;
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function stepCtf(
  ctf: CtfState,
  actors: ActorState[],
  dt: number,
  colliders: WorldColliders = EMPTY_COLLIDERS,
  handleLegacyRepairPad = true,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  scoreLimit: number = CTF.WIN_SCORE
): CtfEvent[] {
  const events: CtfEvent[] = [];
  if (ctf.winner !== null) return events;

  // Match countdown
  ctf.matchTimeRemaining = Math.max(0, ctf.matchTimeRemaining - dt);
  if (ctf.matchTimeRemaining <= 0) {
    if (ctf.score.crimson_talon > ctf.score.azure_spire) {
      ctf.winner = 'crimson_talon';
      events.push({ type: 'match_end', winner: ctf.winner });
      return events;
    } else if (ctf.score.azure_spire > ctf.score.crimson_talon) {
      ctf.winner = 'azure_spire';
      events.push({ type: 'match_end', winner: ctf.winner });
      return events;
    } else if (!ctf.overtime) {
      ctf.overtime = true;
      ctf.matchTimeRemaining = OVERTIME_MAX_SEC;
      events.push({ type: 'overtime_start', durationSec: OVERTIME_MAX_SEC });
    } else {
      ctf.winner = 'draw';
      events.push({ type: 'match_end', winner: ctf.winner });
      return events;
    }
  }

  const actorById = new Map<string, ActorState>();
  for (let i = 0; i < actors.length; i++) {
    actorById.set(actors[i].id, actors[i]);
  }

  // Update both flags
  const teams: Team[] = ['crimson_talon', 'azure_spire'];
  for (let t = 0; t < teams.length; t++) {
    const team = teams[t];
    const flag = ctf.flags[team];

    if (flag.status === 'CARRIED') {
      const carrier = flag.carrierId ? actorById.get(flag.carrierId) : undefined;
      if (!carrier || !carrier.alive) {
        if (carrier) {
          dropFlagForActor(ctf, carrier, events, colliders, activeForceFields, map);
        } else {
          returnFlagToBase(flag);
          events.push({ type: 'flag_return', team, byActorName: null });
        }
      } else {
        flag.pos.x = carrier.pos.x;
        flag.pos.y = carrier.pos.y + 2.3;
        flag.pos.z = carrier.pos.z;
      }
    } else if (flag.status === 'DROPPED') {
      // Simulate dropped flag physics against terrain, base ramps, and solid base structures
      const prevY = flag.pos.y;
      flag.vel.y -= PHYSICS.GRAVITY * dt;
      flag.pos.x += flag.vel.x * dt;
      flag.pos.y += flag.vel.y * dt;
      flag.pos.z += flag.vel.z * dt;

      resolveFlagBoxSides(flag, prevY, colliders, activeForceFields);

      const supportY = sampleFlagSupportHeight(
        flag.pos.x,
        prevY,
        flag.pos.z,
        colliders,
        activeForceFields,
        map
      );
      if (flag.pos.y <= supportY + 0.1) {
        flag.pos.y = supportY + 0.1;
        flag.vel.y = 0;
        flag.vel.x *= Math.max(0, 1 - 6 * dt);
        flag.vel.z *= Math.max(0, 1 - 6 * dt);
      }

      if (flag.pickupLockoutTimer && flag.pickupLockoutTimer > 0) {
        flag.pickupLockoutTimer = Math.max(0, flag.pickupLockoutTimer - dt);
        if (flag.pickupLockoutTimer <= 0) flag.pickupLockoutId = null;
      }
      flag.dropTimer -= dt;
      if (flag.dropTimer <= 0 || isOutOfBoundsPos(flag.pos, map)) {
        returnFlagToBase(flag);
        events.push({ type: 'flag_return', team, byActorName: null });
      }
    }
  }

  // Actor interactions: repair pads, flag grabs, flag returns, flag captures
  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    if (!actor.alive) continue;

    // 1. Friendly repair / inventory pad (handled by stepBaseSystems when integrated in MatchSimulation)
    const pad = map.bases[actor.team].repairPad;
    const padDist = Math.hypot(actor.pos.x - pad.x, actor.pos.z - pad.z);
    if (handleLegacyRepairPad && padDist <= CTF.REPAIR_PAD_RADIUS && Math.abs(actor.pos.y - pad.y) <= 3.0) {
      actor.health = Math.min(actor.maxHealth, actor.health + CTF.REPAIR_HP_PER_SEC * dt);
      const full = createDefaultAmmo();
      for (let w = 0; w < WEAPON_ORDER.length; w++) {
        actor.ammo[WEAPON_ORDER[w]] = full[WEAPON_ORDER[w]];
      }
      const cls = ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
      actor.beltGrenades = cls.maxBeltGrenades;
      const maxEn = actor.maxEnergy > 0 ? actor.maxEnergy : PHYSICS.MAX_ENERGY;
      actor.energy = Math.min(maxEn, actor.energy + 30 * dt);
    }

    const ownFlag = ctf.flags[actor.team];
    const enemyTeam = getEnemyTeam(actor.team);
    const enemyFlag = ctf.flags[enemyTeam];
    const actorCenter: Vec3 = { x: actor.pos.x, y: actor.pos.y + 1.0, z: actor.pos.z };

    // 2. Touching friendly dropped flag -> instant return
    if (ownFlag.status === 'DROPPED' && dist3(actorCenter, ownFlag.pos) <= CTF.FLAG_TOUCH_RADIUS) {
      returnFlagToBase(ownFlag);
      actor.flagReturns = (actor.flagReturns ?? 0) + 1;
      actor.score = (actor.score ?? 0) + 15;
      events.push({ type: 'flag_return', team: actor.team, byActorName: actor.name });
    }

    // 3. Touching enemy flag (AT_BASE or DROPPED) -> grab (respecting flag-pass / concuss pickup lockout)
    const lockedOut =
      enemyFlag.status === 'DROPPED' &&
      enemyFlag.pickupLockoutId === actor.id &&
      (enemyFlag.pickupLockoutTimer ?? 0) > 0;
    if (
      !lockedOut &&
      (enemyFlag.status === 'AT_BASE' || enemyFlag.status === 'DROPPED') &&
      dist3(actorCenter, enemyFlag.pos) <= CTF.FLAG_TOUCH_RADIUS
    ) {
      const fromBase = enemyFlag.status === 'AT_BASE';
      enemyFlag.status = 'CARRIED';
      enemyFlag.carrierId = actor.id;
      enemyFlag.dropTimer = 0;
      actor.botWaypointIndex = 0;
      events.push({
        type: 'flag_grab',
        team: enemyTeam,
        actorId: actor.id,
        actorName: actor.name,
        fromBase,
      });
    }

    // 4. Carrying enemy flag across home flag stand while home flag is AT_BASE -> CAPTURE!
    if (
      enemyFlag.status === 'CARRIED' &&
      enemyFlag.carrierId === actor.id &&
      ownFlag.status === 'AT_BASE' &&
      dist3(actorCenter, ownFlag.basePos) <= CTF.FLAG_TOUCH_RADIUS + 0.8
    ) {
      ctf.score[actor.team] += 1;
      actor.caps += 1;
      actor.flagCaps = (actor.flagCaps ?? 0) + 1;
      actor.score = (actor.score ?? 0) + 50;
      actor.botWaypointIndex = 0;
      returnFlagToBase(enemyFlag);
      const newScore = ctf.score[actor.team];
      events.push({
        type: 'flag_capture',
        scoringTeam: actor.team,
        actorId: actor.id,
        actorName: actor.name,
        newScore,
      });

      if (newScore >= scoreLimit || ctf.overtime) {
        ctf.winner = actor.team;
        events.push({ type: 'match_end', winner: actor.team });
      }
    }
  }

  return events;
}
