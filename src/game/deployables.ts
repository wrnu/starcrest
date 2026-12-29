import {
  ARMOR_CLASSES,
  getActorMaxAmmo,
  getActorMaxBeltGrenades,
  getActorMaxMines,
  PACKS,
  PHYSICS,
  WEAPON_ORDER,
} from './config';
import { isActorSensorJammed, type BaseSystemsState } from './baseSystems';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { areActorsHostile, canDamageActor, type CombatRulesContext } from './modes';
import { applyRadialImpulse } from './physics';
import type {
  ActiveForceFields,
  ActorState,
  BeaconState,
  DeployableKind,
  DeployableState,
  MineState,
  PackId,
  ProjectileState,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';
import {
  applyDamageToActor,
  computeInheritedVelocity,
  hasBlastLineOfSight,
  raycastTerrain,
  segmentBoxHit,
  segmentRampHit,
  segmentSphereHit,
  type StructureDamageHooks,
  type WeaponEvent,
} from './weapons';

export const MINE = {
  throwSpeed: 16,
  inheritance: 0.5,
  gravity: 19.6,
  armDelaySec: 0.65,
  triggerRadius: 3.2,
  blastRadius: 9.5,
  blastDamage: 95,
  knockback: 24,
  mineDiscDamage: 135,
  mineDiscRadius: 11.5,
  mineDiscKnockback: 32,
  chainRadius: 5.5,
  shotHitRadius: 1.05,
  maxPerTeam: 12,
  maxAge: 180,
  cooldownSec: 0.75,
} as const;

export const BEACON = {
  placeRange: 12,
  maxHealth: 35,
  spotRadius: 18,
  damageBonusMult: 1.15,
  maxPerTeam: 6,
  maxAge: 240,
  cooldownSec: 0.75,
} as const;

export const DEPLOYABLES = {
  turret: {
    maxHealth: 140,
    range: 75,
    fireCooldown: 1.05,
    boltSpeed: 88,
    boltDamage: 12,
    turnRate: 2.8,
    requiresGenPower: false,
    maxPerTeam: 4,
    deployCooldownSec: 10,
  },
  inv: {
    maxHealth: 180,
    radius: 3.8,
    requiresGenPower: true,
    maxPerTeam: 2,
    deployCooldownSec: 12,
  },
  sensor: {
    maxHealth: 90,
    radarRadius: 140,
    requiresGenPower: false,
    maxPerTeam: 4,
    deployCooldownSec: 10,
  },
  ammo_crate: {
    maxHealth: 80,
    pickupRadius: 3.0,
    uses: 3,
    requiresGenPower: false,
    maxPerTeam: 2,
    deployCooldownSec: 15,
  },
} as const;

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function hasDeployableLos(
  from: Vec3,
  to: Vec3,
  colliders: WorldColliders,
  team?: Team,
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  ignoreStructureId?: string
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1.0) return true;
  if (segmentBoxHit(from, to, colliders, team, activeForceFields, ignoreStructureId)) return false;
  if (segmentRampHit(from, to, colliders)) return false;
  const steps = Math.max(3, Math.min(12, Math.ceil(dist / 8)));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    if (y <= map.getHeight(x, z) + 0.25) return false;
  }
  return true;
}

const DEPLOY_INV_BOXES_PER_UNIT = 4;
const DEPLOY_INV_PAD_HEIGHT = 0.18;
const DEPLOY_TURRET_HEIGHT = 1.55;
const DEPLOY_SENSOR_HEIGHT = 2.05;

/**
 * Synchronizes dynamic physical AABB colliders for all active solid field deployables
 * matching TacticalObjectsRenderer geometry:
 * - Remote Inventory Station (`kind === "inv"`): smooth 0.18m pad + solid back gantry + side pylons
 * - Deployable Turret (`kind === "turret"`): solid tripod + turret chassis (barrelLead 1.4m clears box)
 * - Pulse Sensor (`kind === "sensor"`): solid tripod + sensor mast/dish housing
 * - Ammo Crate (`kind === "ammo_crate"`): intentionally non-blocking walk-over pickup
 * Only mutates `colliders.boxes` and increments `colliders.version` when active solid deployables
 * actually change (zero allocations on steady-state ticks).
 */
export function syncDeployableColliders(
  colliders: WorldColliders,
  staticBoxCount: number,
  deployables: readonly DeployableState[]
): boolean {
  const boxes = colliders.boxes;
  const scanStart = Math.max(0, Math.min(staticBoxCount, boxes.length));
  let existingDynCount = 0;
  let firstDynIdx = -1;
  for (let i = scanStart; i < boxes.length; i++) {
    if (boxes[i].dynamicDeployable) {
      if (firstDynIdx === -1) firstDynIdx = i;
      existingDynCount++;
    }
  }

  let expectedDynCount = 0;
  let unchanged = true;
  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active || d.health <= 0 || d.kind === 'ammo_crate') continue;
    const boxCount = d.kind === 'inv' ? DEPLOY_INV_BOXES_PER_UNIT : 1;
    const expectedMaxY =
      d.kind === 'inv'
        ? d.pos.y + DEPLOY_INV_PAD_HEIGHT
        : d.kind === 'turret'
          ? d.pos.y + DEPLOY_TURRET_HEIGHT
          : d.pos.y + DEPLOY_SENSOR_HEIGHT;
    if (unchanged) {
      const baseIdx = firstDynIdx >= 0 ? firstDynIdx + expectedDynCount : -1;
      const leadBox = baseIdx >= 0 ? boxes[baseIdx] : undefined;
      if (
        !leadBox ||
        !leadBox.dynamicDeployable ||
        leadBox.structureId !== d.id ||
        Math.abs((leadBox.minX + leadBox.maxX) * 0.5 - d.pos.x) > 1e-4 ||
        Math.abs(leadBox.maxY - expectedMaxY) > 1e-4 ||
        Math.abs((leadBox.minZ + leadBox.maxZ) * 0.5 - d.pos.z) > 1e-4
      ) {
        unchanged = false;
      }
    }
    expectedDynCount += boxCount;
  }

  if (unchanged && existingDynCount === expectedDynCount) {
    return false;
  }

  // Strip ONLY previously generated dynamic deployable boxes, preserving any static/custom boxes.
  if (existingDynCount > 0) {
    let write = scanStart;
    for (let i = scanStart; i < boxes.length; i++) {
      if (!boxes[i].dynamicDeployable) {
        boxes[write++] = boxes[i];
      }
    }
    boxes.length = write;
  }

  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active || d.health <= 0 || d.kind === 'ammo_crate') continue;

    if (d.kind === 'inv') {
      const cos = Math.cos(d.yaw);
      const sin = Math.sin(d.yaw);
      const pushRotated = (
        suffix: string,
        lx0: number,
        lx1: number,
        y0: number,
        y1: number,
        lz0: number,
        lz1: number
      ): void => {
        const x00 = d.pos.x + lx0 * cos + lz0 * sin;
        const z00 = d.pos.z - lx0 * sin + lz0 * cos;
        const x10 = d.pos.x + lx1 * cos + lz0 * sin;
        const z10 = d.pos.z - lx1 * sin + lz0 * cos;
        const x01 = d.pos.x + lx0 * cos + lz1 * sin;
        const z01 = d.pos.z - lx0 * sin + lz1 * cos;
        const x11 = d.pos.x + lx1 * cos + lz1 * sin;
        const z11 = d.pos.z - lx1 * sin + lz1 * cos;
        boxes.push({
          id: `${d.id}_${suffix}`,
          minX: Math.min(x00, x10, x01, x11),
          maxX: Math.max(x00, x10, x01, x11),
          minY: d.pos.y + y0,
          maxY: d.pos.y + y1,
          minZ: Math.min(z00, z10, z01, z11),
          maxZ: Math.max(z00, z10, z01, z11),
          structureId: d.id,
          dynamicDeployable: true,
        });
      };

      // Rotationally-symmetric octagonal standing pad (step-up 0.18m)
      boxes.push({
        id: `${d.id}_pad`,
        minX: d.pos.x - 1.45,
        maxX: d.pos.x + 1.45,
        minY: d.pos.y - 0.10,
        maxY: d.pos.y + DEPLOY_INV_PAD_HEIGHT,
        minZ: d.pos.z - 1.45,
        maxZ: d.pos.z + 1.45,
        structureId: d.id,
        dynamicDeployable: true,
      });
      // Solid armored back gantry + capacitor ribs (+Z local in tacticalVisuals.ts)
      pushRotated('back', -0.82, 0.82, -0.10, 2.40, 0.55, 1.02);
      // Solid armored left & right side pylons (open front bay on -Z local)
      pushRotated('wing_l', -1.20, -0.84, -0.10, 2.38, 0.02, 0.62);
      pushRotated('wing_r', 0.84, 1.20, -0.10, 2.38, 0.02, 0.62);
    } else if (d.kind === 'turret') {
      boxes.push({
        id: `${d.id}_body`,
        minX: d.pos.x - 0.62,
        maxX: d.pos.x + 0.62,
        minY: d.pos.y - 0.05,
        maxY: d.pos.y + DEPLOY_TURRET_HEIGHT,
        minZ: d.pos.z - 0.62,
        maxZ: d.pos.z + 0.62,
        structureId: d.id,
        dynamicDeployable: true,
      });
    } else if (d.kind === 'sensor') {
      boxes.push({
        id: `${d.id}_body`,
        minX: d.pos.x - 0.50,
        maxX: d.pos.x + 0.50,
        minY: d.pos.y - 0.05,
        maxY: d.pos.y + DEPLOY_SENSOR_HEIGHT,
        minZ: d.pos.z - 0.50,
        maxZ: d.pos.z + 0.50,
        structureId: d.id,
        dynamicDeployable: true,
      });
    }
  }

  colliders.version = (colliders.version ?? 0) + 1;
  return true;
}

/** Backwards-compatible alias for syncDeployableColliders. */
export const syncDeployableInvColliders = syncDeployableColliders;

export function packToDeployableKind(pack: PackId): DeployableKind | null {
  if (pack === 'deploy_turret') return 'turret';
  if (pack === 'deploy_inv') return 'inv';
  if (pack === 'deploy_sensor') return 'sensor';
  if (pack === 'ammo_pack') return 'ammo_crate';
  return null;
}

export function tryThrowMine(
  actor: ActorState,
  aimDir: Vec3,
  mines: MineState[],
  nextId: { value: number },
  events: WeaponEvent[]
): MineState | null {
  if (!actor.alive || actor.mines <= 0 || actor.mineCooldown > 0) return null;

  // Enforce per-team cap (FIFO eviction)
  let teamCount = 0;
  let oldestIdx = -1;
  for (let i = 0; i < mines.length; i++) {
    if (mines[i].active && mines[i].team === actor.team) {
      if (oldestIdx === -1) oldestIdx = i;
      teamCount++;
    }
  }
  if (teamCount >= MINE.maxPerTeam && oldestIdx !== -1) {
    mines[oldestIdx].active = false;
  }

  const norm = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const dir: Vec3 = { x: aimDir.x / norm, y: aimDir.y / norm, z: aimDir.z / norm };
  const spawnPos: Vec3 = {
    x: actor.pos.x + dir.x * 1.0,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.18 + dir.y * 1.0,
    z: actor.pos.z + dir.z * 1.0,
  };
  const vel = computeInheritedVelocity(dir, MINE.throwSpeed, actor.vel, MINE.inheritance);
  vel.y += 2.2;

  const mine: MineState = {
    id: nextId.value++,
    ownerId: actor.id,
    team: actor.team,
    pos: spawnPos,
    vel,
    grounded: false,
    armed: false,
    age: 0,
    maxAge: MINE.maxAge,
    active: true,
  };
  mines.push(mine);
  actor.mines = Math.max(0, actor.mines - 1);
  actor.mineCooldown = MINE.cooldownSec;
  events.push({
    type: 'mine_throw',
    actorId: actor.id,
    team: actor.team,
    pos: { ...spawnPos },
  });
  return mine;
}

export function detonateMine(
  mine: MineState,
  mines: MineState[],
  actors: ActorState[],
  colliders: WorldColliders,
  hooks: StructureDamageHooks | undefined,
  events: WeaponEvent[],
  opts?: {
    mineDisc?: boolean;
    attackerId?: string;
    attackerTeam?: Team;
    weapon?: WeaponId;
    visited?: Set<number>;
    rules?: CombatRulesContext;
    map?: MapDefinition;
    activeForceFields?: ActiveForceFields;
  }
): void {
  if (!mine.active) return;
  const visited = opts?.visited ?? new Set<number>();
  if (visited.has(mine.id)) return;
  visited.add(mine.id);
  mine.active = false;

  const mineDisc = Boolean(opts?.mineDisc);
  const attackerId = opts?.attackerId ?? mine.ownerId;
  const attackerTeam = opts?.attackerTeam ?? mine.team;
  const weapon: WeaponId = opts?.weapon ?? 'grenade';
  const radius = mineDisc ? MINE.mineDiscRadius : MINE.blastRadius;
  const baseDamage = mineDisc ? MINE.mineDiscDamage : MINE.blastDamage;
  const knockback = mineDisc ? MINE.mineDiscKnockback : MINE.knockback;
  const blastPos: Vec3 = { x: mine.pos.x, y: mine.pos.y + 0.2, z: mine.pos.z };

  events.push({
    type: 'mine_explode',
    mineId: mine.id,
    team: mine.team,
    pos: { ...blastPos },
    radius,
    mineDisc,
    attackerId,
  });
  events.push({
    type: 'explode',
    weapon,
    pos: { ...blastPos },
    radius,
    direct: mineDisc,
    normal: { x: 0, y: 1, z: 0 },
  });

  const blastMap = opts?.map ?? DEFAULT_MAP;
  const activeFF = opts?.activeForceFields;
  const upNormal: Vec3 = { x: 0, y: 1, z: 0 };

  // Radial splash damage & knockback (occluded by walls, roofs, ramps & terrain)
  for (let i = 0; i < actors.length; i++) {
    const target = actors[i];
    if (!target.alive) continue;
    const isSelf = target.id === attackerId;
    const rules = opts?.rules;
    const isEnemy = !isSelf && areActorsHostile({ id: attackerId, team: attackerTeam }, target, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null);
    if (!canDamageActor({ id: attackerId, team: attackerTeam }, target, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null, rules?.friendlyFire ?? false)) continue;

    const quickDist = Math.hypot(
      target.pos.x - blastPos.x,
      (target.pos.y + 0.9) - blastPos.y,
      target.pos.z - blastPos.z
    );
    if (quickDist >= radius + 0.5) continue;

    const torsoPt: Vec3 = { x: target.pos.x, y: target.pos.y + 1.05, z: target.pos.z };
    const headPt: Vec3 = { x: target.pos.x, y: target.pos.y + 1.65, z: target.pos.z };
    if (!hasBlastLineOfSight(blastPos, upNormal, [torsoPt, headPt], colliders, blastMap, activeFF, attackerTeam)) {
      continue;
    }

    const impScale = (ARMOR_CLASSES[target.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).impulseScale;
    const falloff = applyRadialImpulse(
      target.pos,
      target.vel,
      blastPos,
      radius,
      knockback,
      impScale
    );
    if (falloff > 0) {
      const rawDmg = baseDamage * (0.3 + 0.7 * falloff);
      const beaconMult = !isSelf ? (hooks?.getBeaconDamageMult?.(target, attackerTeam) ?? 1.0) : 1.0;
      const dmg = isSelf ? Math.min(rawDmg, 32) : rawDmg * beaconMult;
      applyDamageToActor(
        target,
        attackerId,
        attackerTeam,
        weapon,
        dmg,
        mineDisc,
        false,
        events,
        blastPos,
        blastPos,
        false,
        mineDisc && isEnemy,
        rules
      );
    }
  }

  hooks?.onExplosion?.(blastPos, radius, baseDamage, 1.35, attackerId, attackerTeam, upNormal);

  // Chain-detonate nearby active mines cleanly with visited loop guard & wall LOS check
  for (let i = 0; i < mines.length; i++) {
    const other = mines[i];
    if (!other.active || visited.has(other.id)) continue;
    const d = Math.hypot(
      other.pos.x - blastPos.x,
      other.pos.y - blastPos.y,
      other.pos.z - blastPos.z
    );
    if (
      d <= MINE.chainRadius &&
      hasBlastLineOfSight(
        blastPos,
        upNormal,
        [{ x: other.pos.x, y: other.pos.y + 0.25, z: other.pos.z }],
        colliders,
        blastMap,
        activeFF,
        attackerTeam
      )
    ) {
      detonateMine(other, mines, actors, colliders, hooks, events, {
        mineDisc,
        attackerId,
        attackerTeam,
        weapon,
        visited,
        rules: opts?.rules,
        map: blastMap,
        activeForceFields: activeFF,
      });
    }
  }
}

export function stepMines(
  mines: MineState[],
  actors: ActorState[],
  colliders: WorldColliders,
  dt: number,
  hooks: StructureDamageHooks | undefined,
  events: WeaponEvent[],
  activeForceFields?: ActiveForceFields,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext
): void {
  if (mines.length === 0) return;

  for (let i = 0; i < mines.length; i++) {
    const m = mines[i];
    if (!m.active) continue;
    m.age += dt;
    if (m.age >= m.maxAge) {
      m.active = false;
      continue;
    }

    if (!m.grounded) {
      const prev: Vec3 = { x: m.pos.x, y: m.pos.y, z: m.pos.z };
      m.vel.y -= MINE.gravity * dt;
      m.pos.x += m.vel.x * dt;
      m.pos.y += m.vel.y * dt;
      m.pos.z += m.vel.z * dt;

      // Clamp to hard boundary
      if (Math.abs(m.pos.x) > map.hardBoundary) {
        m.pos.x = Math.sign(m.pos.x) * map.hardBoundary;
        m.vel.x *= -0.3;
      }
      if (Math.abs(m.pos.z) > map.hardBoundary) {
        m.pos.z = Math.sign(m.pos.z) * map.hardBoundary;
        m.vel.z *= -0.3;
      }

      const bHit = segmentBoxHit(prev, m.pos, colliders, m.team, activeForceFields);
      const rHit = segmentRampHit(prev, m.pos, colliders);
      const hit = bHit && (!rHit || bHit.t <= rHit.t) ? bHit : rHit;
      if (hit) {
        m.pos.x = hit.point.x + hit.normal.x * 0.08;
        m.pos.y = hit.point.y + hit.normal.y * 0.08;
        m.pos.z = hit.point.z + hit.normal.z * 0.08;
        if (hit.normal.y >= 0.5) {
          m.vel.x = 0;
          m.vel.y = 0;
          m.vel.z = 0;
          m.grounded = true;
        } else {
          const vn = m.vel.x * hit.normal.x + m.vel.y * hit.normal.y + m.vel.z * hit.normal.z;
          m.vel.x = (m.vel.x - 2 * vn * hit.normal.x) * 0.35;
          m.vel.y = (m.vel.y - 2 * vn * hit.normal.y) * 0.35;
          m.vel.z = (m.vel.z - 2 * vn * hit.normal.z) * 0.35;
        }
      } else {
        const gy = map.getHeight(m.pos.x, m.pos.z);
        if (m.pos.y <= gy + 0.06) {
          m.pos.y = gy + 0.06;
          m.vel.x = 0;
          m.vel.y = 0;
          m.vel.z = 0;
          m.grounded = true;
        }
      }
    }

    if (!m.armed && m.age >= MINE.armDelaySec) {
      m.armed = true;
      events.push({
        type: 'mine_arm',
        mineId: m.id,
        team: m.team,
        pos: { ...m.pos },
      });
    }

    if (m.armed && m.active) {
      for (let j = 0; j < actors.length; j++) {
        const a = actors[j];
        if (!a.alive) continue;
        if (!areActorsHostile({ id: m.ownerId, team: m.team }, a, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null)) continue;
        const d = Math.hypot(
          a.pos.x - m.pos.x,
          (a.pos.y + 0.9) - m.pos.y,
          a.pos.z - m.pos.z
        );
        if (
          d <= MINE.triggerRadius &&
          hasBlastLineOfSight(
            { x: m.pos.x, y: m.pos.y + 0.2, z: m.pos.z },
            { x: 0, y: 1, z: 0 },
            [
              { x: a.pos.x, y: a.pos.y + 1.05, z: a.pos.z },
              { x: a.pos.x, y: a.pos.y + 1.65, z: a.pos.z },
            ],
            colliders,
            map,
            activeForceFields,
            m.team
          )
        ) {
          detonateMine(m, mines, actors, colliders, hooks, events, {
            mineDisc: false,
            attackerId: m.ownerId,
            attackerTeam: m.team,
            weapon: 'grenade',
            rules,
            map,
            activeForceFields,
          });
          break;
        }
      }
    }
  }

  let write = 0;
  for (let i = 0; i < mines.length; i++) {
    if (mines[i].active) {
      mines[write++] = mines[i];
    }
  }
  mines.length = write;
}

/**
 * Checks if a projectile or hitscan ray hits any active mine (airborne or grounded,
 * armed or unarmed, friendly or enemy) to trigger authentic Tribes Mine-Discing.
 */
export function checkMineShotDetonation(
  from: Vec3,
  to: Vec3,
  shooterId: string,
  shooterTeam: Team,
  weapon: WeaponId,
  mines: MineState[],
  actors: ActorState[],
  colliders: WorldColliders,
  hooks: StructureDamageHooks | undefined,
  events: WeaponEvent[],
  activeForceFields?: ActiveForceFields,
  rules?: CombatRulesContext,
  map: MapDefinition = DEFAULT_MAP
): { t: number; point: Vec3 } | null {
  let bestMine: MineState | null = null;
  let bestT = Infinity;
  let bestPoint: Vec3 | null = null;

  for (let i = 0; i < mines.length; i++) {
    const m = mines[i];
    if (!m.active) continue;
    const hit = segmentSphereHit(from, to, m.pos, MINE.shotHitRadius);
    if (hit.hit && hit.t < bestT) {
      if (segmentBoxHit(from, m.pos, colliders, shooterTeam, activeForceFields)) continue;
      bestT = hit.t;
      bestMine = m;
      bestPoint = hit.point;
    }
  }

  if (!bestMine || !bestPoint) return null;
  detonateMine(bestMine, mines, actors, colliders, hooks, events, {
    mineDisc: true,
    attackerId: shooterId,
    attackerTeam: shooterTeam,
    weapon,
    rules,
    map,
    activeForceFields,
  });
  return { t: bestT, point: bestPoint };
}

export function tryPlaceBeacon(
  actor: ActorState,
  aimDir: Vec3,
  beacons: BeaconState[],
  colliders: WorldColliders,
  nextId: { value: number },
  events: WeaponEvent[],
  map: MapDefinition = DEFAULT_MAP
): BeaconState | null {
  if (!actor.alive || actor.beacons <= 0 || actor.beaconCooldown > 0) return null;

  const norm = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const dir: Vec3 = { x: aimDir.x / norm, y: aimDir.y / norm, z: aimDir.z / norm };
  const eye: Vec3 = {
    x: actor.pos.x,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT,
    z: actor.pos.z,
  };
  const end: Vec3 = {
    x: eye.x + dir.x * BEACON.placeRange,
    y: eye.y + dir.y * BEACON.placeRange,
    z: eye.z + dir.z * BEACON.placeRange,
  };

  let bestT = 1.01;
  let hitPos: Vec3 | null = null;
  let hitNormal: Vec3 = { x: 0, y: 1, z: 0 };

  const bHit = segmentBoxHit(eye, end, colliders);
  if (bHit && bHit.t < bestT) {
    bestT = bHit.t;
    hitPos = bHit.point;
    hitNormal = bHit.normal;
  }
  const rHit = segmentRampHit(eye, end, colliders);
  if (rHit && rHit.t < bestT) {
    bestT = rHit.t;
    hitPos = rHit.point;
    hitNormal = rHit.normal;
  }
  const tHit = raycastTerrain(eye, dir, BEACON.placeRange * Math.min(1, bestT));
  if (tHit && tHit.dist / BEACON.placeRange < bestT) {
    bestT = tHit.dist / BEACON.placeRange;
    hitPos = tHit.point;
    hitNormal = tHit.normal;
  }

  // Fallback: drop at feet/ahead if looking horizontally on ground
  if (!hitPos) {
    const fx = actor.pos.x + dir.x * 2.2;
    const fz = actor.pos.z + dir.z * 2.2;
    const gy = map.getHeight(fx, fz);
    if (Math.abs(actor.pos.y - gy) <= 3.5) {
      hitPos = { x: fx, y: gy + 0.05, z: fz };
      hitNormal = map.getNormal(fx, fz);
    }
  }

  if (!hitPos) return null;
  if (Math.abs(hitPos.x) > map.softBoundary || Math.abs(hitPos.z) > map.softBoundary) {
    return null;
  }

  // Enforce maxPerTeam = 6 (FIFO)
  let teamCount = 0;
  let oldestIdx = -1;
  for (let i = 0; i < beacons.length; i++) {
    if (beacons[i].active && beacons[i].team === actor.team) {
      if (oldestIdx === -1) oldestIdx = i;
      teamCount++;
    }
  }
  if (teamCount >= BEACON.maxPerTeam && oldestIdx !== -1) {
    beacons[oldestIdx].active = false;
  }

  const beacon: BeaconState = {
    id: nextId.value++,
    ownerId: actor.id,
    team: actor.team,
    pos: {
      x: hitPos.x + hitNormal.x * 0.05,
      y: hitPos.y + hitNormal.y * 0.05,
      z: hitPos.z + hitNormal.z * 0.05,
    },
    normal: hitNormal,
    health: BEACON.maxHealth,
    maxHealth: BEACON.maxHealth,
    age: 0,
    maxAge: BEACON.maxAge,
    active: true,
  };
  beacons.push(beacon);
  actor.beacons = Math.max(0, actor.beacons - 1);
  actor.beaconCooldown = BEACON.cooldownSec;
  events.push({
    type: 'beacon_place',
    actorId: actor.id,
    team: actor.team,
    pos: { ...beacon.pos },
  });
  return beacon;
}

export function isActorTaggedByBeacon(
  victim: ActorState,
  attackerTeam: Team,
  beacons: readonly BeaconState[]
): boolean {
  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i];
    if (!b.active || b.health <= 0 || b.team !== attackerTeam) continue;
    const d = Math.hypot(
      victim.pos.x - b.pos.x,
      victim.pos.y - b.pos.y,
      victim.pos.z - b.pos.z
    );
    if (d <= BEACON.spotRadius) return true;
  }
  return false;
}

export function stepBeacons(beacons: BeaconState[], dt: number): void {
  if (beacons.length === 0) return;
  let write = 0;
  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i];
    if (!b.active || b.health <= 0) continue;
    b.age += dt;
    if (b.age < b.maxAge) {
      beacons[write++] = b;
    } else {
      b.active = false;
    }
  }
  beacons.length = write;
}

export function findDeploySurface(
  actor: ActorState,
  aimDir: Vec3,
  colliders: WorldColliders,
  _baseSystems: BaseSystemsState,
  deployables: readonly DeployableState[],
  map: MapDefinition = DEFAULT_MAP
): { ok: true; pos: Vec3; normal: Vec3 } | { ok: false; reason: string } {
  const maxRange = 10.0;
  const norm = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
  const dir: Vec3 = { x: aimDir.x / norm, y: aimDir.y / norm, z: aimDir.z / norm };
  const eye: Vec3 = {
    x: actor.pos.x,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT,
    z: actor.pos.z,
  };
  const end: Vec3 = {
    x: eye.x + dir.x * maxRange,
    y: eye.y + dir.y * maxRange,
    z: eye.z + dir.z * maxRange,
  };

  let bestT = 1.01;
  let hitPos: Vec3 | null = null;
  let hitNormal: Vec3 = { x: 0, y: 1, z: 0 };

  const bHit = segmentBoxHit(eye, end, colliders);
  if (bHit && bHit.t < bestT) {
    bestT = bHit.t;
    hitPos = bHit.point;
    hitNormal = bHit.normal;
  }
  const rHit = segmentRampHit(eye, end, colliders);
  if (rHit && rHit.t < bestT) {
    bestT = rHit.t;
    hitPos = rHit.point;
    hitNormal = rHit.normal;
  }
  const tHit = raycastTerrain(eye, dir, maxRange * Math.min(1, bestT), map);
  if (tHit && tHit.dist / maxRange < bestT) {
    bestT = tHit.dist / maxRange;
    hitPos = tHit.point;
    hitNormal = tHit.normal;
  }

  // Fallback: place 2.6m ahead on flat ground if looking level
  if (!hitPos) {
    const horizLen = Math.hypot(dir.x, dir.z) || 1;
    const fx = actor.pos.x + (dir.x / horizLen) * 2.6;
    const fz = actor.pos.z + (dir.z / horizLen) * 2.6;
    const gy = map.getHeight(fx, fz);
    if (Math.abs(actor.pos.y - gy) <= 3.0) {
      hitPos = { x: fx, y: gy, z: fz };
      hitNormal = map.getNormal(fx, fz);
    }
  }

  if (!hitPos) {
    return { ok: false, reason: 'NO VALID DEPLOY SURFACE IN RANGE' };
  }
  if (hitNormal.y < 0.82) {
    return { ok: false, reason: 'SURFACE TOO STEEP TO DEPLOY' };
  }
  if (Math.abs(hitPos.x) > map.softBoundary || Math.abs(hitPos.z) > map.softBoundary) {
    return { ok: false, reason: 'CANNOT DEPLOY OUT OF BOUNDS' };
  }

  // Clearance >= 4.0m from both flag stands
  const stands = [map.bases.crimson_talon.flagStand, map.bases.azure_spire.flagStand];
  for (let i = 0; i < stands.length; i++) {
    const st = stands[i];
    if (Math.hypot(hitPos.x - st.x, hitPos.y - st.y, hitPos.z - st.z) < 4.0) {
      return { ok: false, reason: 'TOO CLOSE TO FLAG STAND' };
    }
  }

  // Clearance >= 2.5m from existing deployables
  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active) continue;
    if (Math.hypot(hitPos.x - d.pos.x, hitPos.y - d.pos.y, hitPos.z - d.pos.z) < 2.5) {
      return { ok: false, reason: 'TOO CLOSE TO EXISTING DEPLOYABLE' };
    }
  }

  return { ok: true, pos: hitPos, normal: hitNormal };
}

export function tryDeployPack(
  actor: ActorState,
  aimDir: Vec3,
  deployables: DeployableState[],
  colliders: WorldColliders,
  baseSystems: BaseSystemsState,
  nextId: { value: number },
  events: WeaponEvent[],
  map: MapDefinition = DEFAULT_MAP
): DeployableState | null {
  if (!actor.alive) return null;
  const kind = packToDeployableKind(actor.pack);
  if (!kind) return null;

  if (actor.packCooldown > 0) {
    events.push({
      type: 'deploy_fail',
      actorId: actor.id,
      reason: `DEPLOY READY IN ${Math.ceil(actor.packCooldown)}s`,
    });
    return null;
  }

  const surf = findDeploySurface(actor, aimDir, colliders, baseSystems, deployables, map);
  if (!surf.ok) {
    events.push({
      type: 'deploy_fail',
      actorId: actor.id,
      reason: surf.reason,
    });
    return null;
  }

  const cfg = DEPLOYABLES[kind];
  // Enforce per-team cap for this kind (FIFO eviction)
  let count = 0;
  let oldestIdx = -1;
  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (d.active && d.team === actor.team && d.kind === kind) {
      if (oldestIdx === -1) oldestIdx = i;
      count++;
    }
  }
  if (count >= cfg.maxPerTeam && oldestIdx !== -1) {
    deployables[oldestIdx].active = false;
  }

  const numId = nextId.value++;
  const genOnline = baseSystems.teams[actor.team].generator.online;
  const powered = cfg.requiresGenPower ? genOnline : true;
  const dep: DeployableState = {
    id: `${actor.team}_dep_${kind}_${numId}`,
    numId,
    kind,
    ownerId: actor.id,
    team: actor.team,
    pos: { x: surf.pos.x, y: surf.pos.y, z: surf.pos.z },
    yaw: actor.yaw,
    pitch: 0,
    health: cfg.maxHealth,
    maxHealth: cfg.maxHealth,
    online: powered,
    powered,
    cooldown: 0,
    usesLeft: kind === 'ammo_crate' ? DEPLOYABLES.ammo_crate.uses : 0,
    targetId: null,
    active: true,
  };
  deployables.push(dep);
  actor.packCooldown = cfg.deployCooldownSec;
  events.push({
    type: 'deploy_place',
    actorId: actor.id,
    team: actor.team,
    kind,
    pos: { ...dep.pos },
  });
  return dep;
}

export function damageDeployable(
  dep: DeployableState,
  damage: number,
  attackerId: string,
  events: WeaponEvent[]
): boolean {
  if (!dep.active || damage <= 0 || dep.health <= 0) return false;
  dep.health = Math.max(0, dep.health - damage);
  if (dep.health <= 0) {
    dep.active = false;
    dep.online = false;
    dep.targetId = null;
    events.push({
      type: 'deploy_destroyed',
      deployableId: dep.id,
      team: dep.team,
      kind: dep.kind,
      attackerId,
      pos: { ...dep.pos },
    });
  }
  return true;
}

export function stepDeployables(
  deployables: DeployableState[],
  baseSystems: BaseSystemsState,
  actors: ActorState[],
  projectiles: ProjectileState[],
  nextProjId: { value: number },
  colliders: WorldColliders,
  dt: number,
  events: WeaponEvent[],
  pilotedTurretIds?: ReadonlySet<string>,
  map: MapDefinition = DEFAULT_MAP,
  rules?: CombatRulesContext,
  beacons?: readonly BeaconState[],
  flagCarrierIds?: ReadonlySet<string>
): void {
  if (deployables.length === 0) return;

  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active || d.health <= 0) {
      d.active = false;
      d.online = false;
      continue;
    }

    const genOnline = baseSystems.teams[d.team].generator.online;
    if (d.kind === 'inv') {
      d.powered = genOnline;
      d.online = d.powered && d.health > 0;
      continue;
    }

    d.powered = true;
    d.online = d.health > 0;

    if (d.kind === 'sensor') {
      continue;
    }

    if (d.kind === 'ammo_crate') {
      if (d.usesLeft <= 0) {
        d.active = false;
        continue;
      }
      for (let a = 0; a < actors.length; a++) {
        const ally = actors[a];
        if (!ally.alive || ally.team !== d.team) continue;
        const dist = Math.hypot(
          ally.pos.x - d.pos.x,
          ally.pos.y - d.pos.y,
          ally.pos.z - d.pos.z
        );
        if (dist > DEPLOYABLES.ammo_crate.pickupRadius) continue;

        let used = false;
        let ammoAdded = 0;
        let firstWeapon: WeaponId = ally.weapon;
        for (let w = 0; w < WEAPON_ORDER.length; w++) {
          const wid = WEAPON_ORDER[w];
          const maxA = getActorMaxAmmo(wid, ally.pack);
          if (maxA > 0 && ally.ammo[wid] < maxA) {
            const add = Math.min(maxA - ally.ammo[wid], Math.max(1, Math.ceil(maxA * 0.5)));
            ally.ammo[wid] += add;
            ammoAdded += add;
            firstWeapon = wid;
            used = true;
          }
        }
        const maxG = getActorMaxBeltGrenades(ally.armorClass, ally.pack);
        let grenadesAdded = 0;
        if (ally.beltGrenades < maxG) {
          ally.beltGrenades = Math.min(maxG, ally.beltGrenades + 1);
          grenadesAdded = 1;
          used = true;
        }
        const maxM = getActorMaxMines(ally.pack);
        let minesAdded = 0;
        if (ally.mines < maxM) {
          ally.mines = Math.min(maxM, ally.mines + 1);
          minesAdded = 1;
          used = true;
        }
        if (used) {
          d.usesLeft -= 1;
          events.push({
            type: 'drop_pickup',
            actorId: ally.id,
            weapon: firstWeapon,
            ammoAdded,
            grenadesAdded,
            minesAdded,
            repairKitAdded: false,
            pos: { ...d.pos },
          });
          if (d.usesLeft <= 0) {
            d.active = false;
          }
          break;
        }
      }
      continue;
    }

    if (d.kind === 'turret') {
      if (d.cooldown > 0) d.cooldown = Math.max(0, d.cooldown - dt);
      if (pilotedTurretIds && pilotedTurretIds.has(d.id)) {
        continue; // Human pilot controls yaw/pitch/fire
      }

      const muzzleOrigin: Vec3 = { x: d.pos.x, y: d.pos.y + 1.25, z: d.pos.z };
      let bestTarget: ActorState | null = null;
      let bestDist: number = DEPLOYABLES.turret.range;
      for (let a = 0; a < actors.length; a++) {
        const enemy = actors[a];
        if (!enemy.alive) continue;
      if (!areActorsHostile({ id: d.ownerId, team: d.team }, enemy, rules?.mode ?? 'ctf', rules?.rabbitCarrierId ?? null)) continue;
        const tPos: Vec3 = { x: enemy.pos.x, y: enemy.pos.y + 1.1, z: enemy.pos.z };
        const dist = Math.hypot(
          tPos.x - muzzleOrigin.x,
          tPos.y - muzzleOrigin.y,
          tPos.z - muzzleOrigin.z
        );
        if (dist >= bestDist) continue;
        if (isActorSensorJammed(enemy, actors, beacons, d.team)) {
          const maxJamDist = flagCarrierIds?.has(enemy.id)
            ? PACKS.sensor_jammer.jammedFlagTurretDetectRange
            : PACKS.sensor_jammer.jammedTurretDetectRange;
          if (dist > maxJamDist) continue;
        }
        const activeFF: ActiveForceFields = {
          crimson_talon: baseSystems.teams.crimson_talon.generator.online,
          azure_spire: baseSystems.teams.azure_spire.generator.online,
        };
        if (!hasDeployableLos(muzzleOrigin, tPos, colliders, d.team, activeFF, map, d.id)) continue;
        bestDist = dist;
        bestTarget = enemy;
      }

      if (!bestTarget) {
        d.targetId = null;
        continue;
      }

      d.targetId = bestTarget.id;
      const tFlight = Math.min(1.0, bestDist / DEPLOYABLES.turret.boltSpeed);
      const leadX = bestTarget.pos.x + bestTarget.vel.x * tFlight * 0.6;
      const leadY = bestTarget.pos.y + 1.1 + bestTarget.vel.y * tFlight * 0.5;
      const leadZ = bestTarget.pos.z + bestTarget.vel.z * tFlight * 0.6;
      const dx = leadX - muzzleOrigin.x;
      const dy = leadY - muzzleOrigin.y;
      const dz = leadZ - muzzleOrigin.z;
      const horiz = Math.hypot(dx, dz) || 0.001;
      const desiredYaw = Math.atan2(-dx, -dz);
      const desiredPitch = Math.max(-0.85, Math.min(1.1, Math.atan2(dy, horiz)));

      const yawDiff = wrapAngle(desiredYaw - d.yaw);
      const maxTurn = DEPLOYABLES.turret.turnRate * dt;
      d.yaw = wrapAngle(d.yaw + Math.max(-maxTurn, Math.min(maxTurn, yawDiff)));
      const pitchDiff = desiredPitch - d.pitch;
      d.pitch += Math.max(-maxTurn, Math.min(maxTurn, pitchDiff));

      if (d.cooldown <= 0 && Math.abs(yawDiff) < 0.25 && Math.abs(pitchDiff) < 0.25) {
        const cosP = Math.cos(d.pitch);
        const fx = -Math.sin(d.yaw) * cosP;
        const fy = Math.sin(d.pitch);
        const fz = -Math.cos(d.yaw) * cosP;
        const spawnPos: Vec3 = {
          x: muzzleOrigin.x + fx * 1.4,
          y: muzzleOrigin.y + fy * 1.4,
          z: muzzleOrigin.z + fz * 1.4,
        };
        const vel: Vec3 = {
          x: fx * DEPLOYABLES.turret.boltSpeed,
          y: fy * DEPLOYABLES.turret.boltSpeed,
          z: fz * DEPLOYABLES.turret.boltSpeed,
        };
        projectiles.push({
          id: nextProjId.value++,
          weapon: 'plasma',
          fromTurret: true,
          sourceStructureId: d.id,
          turretDamage: DEPLOYABLES.turret.boltDamage,
          ownerId: d.ownerId,
          team: d.team,
          pos: { ...spawnPos },
          prevPos: { ...spawnPos },
          vel,
          age: 0,
          maxAge: 1.2,
          bouncesLeft: 0,
          active: true,
        });
        d.cooldown = DEPLOYABLES.turret.fireCooldown;
        events.push({
          type: 'fire',
          weapon: 'plasma',
          pos: spawnPos,
          shooterId: d.id,
          vel,
          shooterPos: muzzleOrigin,
        });
      }
    }
  }

  let write = 0;
  for (let i = 0; i < deployables.length; i++) {
    if (deployables[i].active) {
      deployables[write++] = deployables[i];
    }
  }
  deployables.length = write;
}

/**
 * Checks if an enemy actor is spotted by either team radar, an allied Pulse Sensor
 * (140m independent bubble), or an allied Beacon (18m spot radius).
 */
export function isEnemySpottedByTeam(
  enemy: ActorState,
  viewerPos: Vec3,
  viewerTeam: Team,
  teamRadarRange: number,
  deployables: readonly DeployableState[],
  beacons: readonly BeaconState[]
): boolean {
  const distFromViewer = Math.hypot(enemy.pos.x - viewerPos.x, enemy.pos.z - viewerPos.z);
  if (distFromViewer <= teamRadarRange) return true;

  for (let i = 0; i < deployables.length; i++) {
    const d = deployables[i];
    if (!d.active || !d.online || d.kind !== 'sensor' || d.team !== viewerTeam) continue;
    const ds = Math.hypot(enemy.pos.x - d.pos.x, enemy.pos.z - d.pos.z);
    if (ds <= DEPLOYABLES.sensor.radarRadius) return true;
  }

  for (let i = 0; i < beacons.length; i++) {
    const b = beacons[i];
    if (!b.active || b.health <= 0 || b.team !== viewerTeam) continue;
    const db = Math.hypot(enemy.pos.x - b.pos.x, enemy.pos.y - b.pos.y, enemy.pos.z - b.pos.z);
    if (db <= BEACON.spotRadius) return true;
  }

  return false;
}
