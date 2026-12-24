import { CTF, PHYSICS, WEAPONS } from './config';
import { applyRadialImpulse, getAltitudeAboveSupport } from './physics';
import { getSurfaceType } from './surface';
import { getHeight, getNormal } from './terrain';
import type {
  ActorState,
  ProjectileState,
  SurfaceType,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';

export type WeaponEvent =
  | {
      type: 'fire';
      weapon: WeaponId;
      pos: Vec3;
      shooterId: string;
      vel?: Vec3;
      shooterPos?: Vec3;
    }
  | { type: 'bounce'; pos: Vec3; normal?: Vec3; surface?: SurfaceType }
  | {
      type: 'explode';
      weapon: WeaponId;
      pos: Vec3;
      radius: number;
      direct: boolean;
      normal?: Vec3;
      surface?: SurfaceType;
    }
  | {
      type: 'hit';
      attackerId: string;
      victimId: string;
      damage: number;
      weapon: WeaponId;
      direct: boolean;
      airshot: boolean;
      shooterPos?: Vec3;
      victimPos?: Vec3;
    }
  | {
      type: 'kill';
      attackerId: string;
      victimId: string;
      weapon: WeaponId;
      airshot: boolean;
      victimPos?: Vec3;
    };

export function computeInheritedVelocity(
  dir: Vec3,
  muzzleSpeed: number,
  shooterVel: Vec3,
  inheritance = 0.5
): Vec3 {
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  const nx = dir.x / len;
  const ny = dir.y / len;
  const nz = dir.z / len;
  return {
    x: nx * muzzleSpeed + shooterVel.x * inheritance,
    y: ny * muzzleSpeed + shooterVel.y * inheritance,
    z: nz * muzzleSpeed + shooterVel.z * inheritance,
  };
}

export function segmentSphereHit(
  a: Vec3,
  b: Vec3,
  center: Vec3,
  radius: number
): { hit: boolean; t: number; point: Vec3 } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;

  let t = 0;
  if (abLenSq > 1e-8) {
    t = ((center.x - a.x) * abx + (center.y - a.y) * aby + (center.z - a.z) * abz) / abLenSq;
    t = Math.max(0, Math.min(1, t));
  }

  const px = a.x + abx * t;
  const py = a.y + aby * t;
  const pz = a.z + abz * t;
  const dx = px - center.x;
  const dy = py - center.y;
  const dz = pz - center.z;
  const hit = dx * dx + dy * dy + dz * dz <= radius * radius;
  return { hit, t, point: { x: px, y: py, z: pz } };
}

interface WorldHit {
  t: number;
  point: Vec3;
  normal: Vec3;
}

function segmentBoxHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  for (let i = 0; i < colliders.boxes.length; i++) {
    const box = colliders.boxes[i];
    let tmin = 0;
    let tmax = 1;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    // X slab
    if (Math.abs(dx) < 1e-7) {
      if (a.x < box.minX || a.x > box.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (box.minX - a.x) * inv;
      let t2 = (box.maxX - a.x) * inv;
      let enx = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enx = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = enx;
        ny = 0;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Y slab
    if (Math.abs(dy) < 1e-7) {
      if (a.y < box.minY || a.y > box.maxY) continue;
    } else {
      const inv = 1 / dy;
      let t1 = (box.minY - a.y) * inv;
      let t2 = (box.maxY - a.y) * inv;
      let eny = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        eny = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = eny;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Z slab
    if (Math.abs(dz) < 1e-7) {
      if (a.z < box.minZ || a.z > box.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (box.minZ - a.z) * inv;
      let t2 = (box.maxZ - a.z) * inv;
      let enz = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enz = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = 0;
        nz = enz;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    if (tmin >= 0 && tmin <= 1 && tmin < bestT) {
      bestT = tmin;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
    }
  }

  if (bestT > 1) return null;
  return {
    t: bestT,
    point: {
      x: a.x + dx * bestT,
      y: a.y + dy * bestT,
      z: a.z + dz * bestT,
    },
    normal: { x: bestNx, y: bestNy, z: bestNz },
  };
}

function segmentRampHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): WorldHit | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  let bestT = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    let tmin = 0;
    let tmax = 1;
    let nx = 0;
    let ny = 1;
    let nz = 0;

    // X slab
    if (Math.abs(dx) < 1e-7) {
      if (a.x < r.minX || a.x > r.maxX) continue;
    } else {
      const inv = 1 / dx;
      let t1 = (r.minX - a.x) * inv;
      let t2 = (r.maxX - a.x) * inv;
      let enx = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enx = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = enx;
        ny = 0;
        nz = 0;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Z slab
    if (Math.abs(dz) < 1e-7) {
      if (a.z < r.minZ || a.z > r.maxZ) continue;
    } else {
      const inv = 1 / dz;
      let t1 = (r.minZ - a.z) * inv;
      let t2 = (r.maxZ - a.z) * inv;
      let enz = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        enz = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        nx = 0;
        ny = 0;
        nz = enz;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }

    // Bottom Y half-space (y >= minY)
    const minY = Math.min(r.yStart, r.yEnd);
    if (Math.abs(dy) < 1e-7) {
      if (a.y < minY) continue;
    } else {
      const tBot = (minY - a.y) / dy;
      if (dy > 0) {
        if (tBot > tmin) {
          tmin = tBot;
          nx = 0;
          ny = -1;
          nz = 0;
        }
      } else {
        if (tBot < tmax) tmax = tBot;
      }
      if (tmin > tmax) continue;
    }

    // Sloped top plane half-space: y - rampY(axis) <= 0
    let slope: number;
    let f0: number;
    let df: number;
    let snx = 0;
    let snz = 0;
    if (r.axis === 'z') {
      slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxZ - r.minZ);
      f0 = a.y - (r.yStart + slope * (a.z - r.minZ));
      df = dy - slope * dz;
      snz = -slope;
    } else {
      slope = (r.yEnd - r.yStart) / Math.max(0.001, r.maxX - r.minX);
      f0 = a.y - (r.yStart + slope * (a.x - r.minX));
      df = dy - slope * dx;
      snx = -slope;
    }

    if (Math.abs(df) < 1e-7) {
      if (f0 > 0) continue;
    } else {
      const tPlane = -f0 / df;
      if (df < 0) {
        if (tPlane > tmin) {
          tmin = tPlane;
          const invLen = 1 / Math.hypot(snx, 1, snz);
          nx = snx * invLen;
          ny = invLen;
          nz = snz * invLen;
        }
      } else {
        if (tPlane < tmax) tmax = tPlane;
      }
      if (tmin > tmax) continue;
    }

    if (tmin >= 0 && tmin <= 1 && tmin < bestT) {
      bestT = tmin;
      bestNx = nx;
      bestNy = ny;
      bestNz = nz;
    }
  }

  if (bestT > 1) return null;
  return {
    t: bestT,
    point: {
      x: a.x + dx * bestT,
      y: a.y + dy * bestT,
      z: a.z + dz * bestT,
    },
    normal: { x: bestNx, y: bestNy, z: bestNz },
  };
}

export function updateWeaponCooldowns(
  actor: ActorState,
  firing: boolean,
  dt: number
): void {
  if (actor.weaponCooldown > 0) {
    actor.weaponCooldown = Math.max(0, actor.weaponCooldown - dt);
  }
  if (actor.weapon === 'chaingun' && firing && actor.alive && actor.ammo.chaingun > 0) {
    actor.chaingunSpin = Math.min(WEAPONS.chaingun.spinUp, actor.chaingunSpin + dt);
  } else {
    actor.chaingunSpin = Math.max(0, actor.chaingunSpin - dt * 1.5);
  }
}

export function tryFireWeapon(
  actor: ActorState,
  aimDir: Vec3,
  projectiles: ProjectileState[],
  nextId: { value: number },
  events: WeaponEvent[],
  rng: () => number = Math.random
): ProjectileState | null {
  if (!actor.alive) return null;
  const cfg = WEAPONS[actor.weapon];
  if (actor.weaponCooldown > 0) return null;
  if (actor.ammo[actor.weapon] <= 0) return null;
  if (cfg.spinUp > 0 && actor.chaingunSpin < cfg.spinUp) return null;

  // Apply weapon spread
  let dx = aimDir.x;
  let dy = aimDir.y;
  let dz = aimDir.z;
  if (cfg.spreadRad > 0) {
    dx += (rng() - 0.5) * 2 * cfg.spreadRad;
    dy += (rng() - 0.5) * 2 * cfg.spreadRad;
    dz += (rng() - 0.5) * 2 * cfg.spreadRad;
  }
  const norm = Math.hypot(dx, dy, dz) || 1;
  const dir: Vec3 = { x: dx / norm, y: dy / norm, z: dz / norm };

  const muzzlePos: Vec3 = {
    x: actor.pos.x + dir.x * 1.05,
    y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16 + dir.y * 1.05,
    z: actor.pos.z + dir.z * 1.05,
  };

  const vel = computeInheritedVelocity(dir, cfg.muzzleSpeed, actor.vel, cfg.inheritance);

  const proj: ProjectileState = {
    id: nextId.value++,
    weapon: actor.weapon,
    ownerId: actor.id,
    team: actor.team,
    pos: { ...muzzlePos },
    prevPos: { ...muzzlePos },
    vel,
    age: 0,
    maxAge: cfg.maxAge,
    bouncesLeft: cfg.bounces,
    active: true,
  };

  projectiles.push(proj);
  actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
  actor.weaponCooldown = cfg.cooldown;
  events.push({ type: 'fire', weapon: actor.weapon, pos: muzzlePos, shooterId: actor.id, vel: { ...vel }, shooterPos: { ...actor.pos } });
  return proj;
}

function applyDamageToActor(
  victim: ActorState,
  attackerId: string,
  attackerTeam: Team,
  weapon: WeaponId,
  damage: number,
  direct: boolean,
  airshot: boolean,
  events: WeaponEvent[],
  sourcePos?: Vec3
): void {
  if (!victim.alive || damage <= 0) return;

  // Prevent friendly fire on teammates (self-damage is allowed & capped for disc-boosting)
  const isSelf = victim.id === attackerId;
  if (!isSelf && victim.team === attackerTeam) return;

  victim.health = Math.max(0, victim.health - damage);
  events.push({
    type: 'hit',
    attackerId,
    victimId: victim.id,
    damage,
    weapon,
    direct,
    airshot,
    shooterPos: sourcePos ? { ...sourcePos } : undefined,
    victimPos: { ...victim.pos },
  });

  if (victim.health <= 0) {
    victim.alive = false;
    victim.respawnTimer = CTF.RESPAWN_DELAY_SEC;
    victim.deaths += 1;
    events.push({
      type: 'kill',
      attackerId,
      victimId: victim.id,
      weapon,
      airshot,
      victimPos: { ...victim.pos },
    });
  }
}

function detonateProjectile(
  proj: ProjectileState,
  impactPos: Vec3,
  directVictim: ActorState | null,
  actors: ActorState[],
  colliders: WorldColliders,
  events: WeaponEvent[],
  impactNormal: Vec3 = { x: 0, y: 1, z: 0 }
): void {
  proj.active = false;
  const cfg = WEAPONS[proj.weapon];
  const surface = getSurfaceType(impactPos, colliders);

  events.push({
    type: 'explode',
    weapon: proj.weapon,
    pos: { ...impactPos },
    radius: cfg.splashRadius,
    direct: directVictim !== null,
    normal: { ...impactNormal },
    surface,
  });

  if (directVictim && directVictim.alive) {
    const isSelf = directVictim.id === proj.ownerId;
    const isEnemy = directVictim.team !== proj.team;
    const altitude = getAltitudeAboveSupport(directVictim.pos, colliders);
    const airshot =
      proj.weapon === 'discus' &&
      isEnemy &&
      !directVictim.grounded &&
      altitude > CTF.AIRSHOT_MIN_ALTITUDE;

    const dmg = isSelf ? Math.min(cfg.directDamage, cfg.selfDamageCap) : cfg.directDamage;
    applyDamageToActor(
      directVictim,
      proj.ownerId,
      proj.team,
      proj.weapon,
      dmg,
      true,
      airshot,
      events,
      proj.prevPos
    );

    if (cfg.knockback > 0 && (isSelf || isEnemy)) {
      const inv = 1 / (Math.hypot(proj.vel.x, proj.vel.y, proj.vel.z) || 1);
      directVictim.vel.x += proj.vel.x * inv * cfg.knockback * 0.65;
      directVictim.vel.y += Math.max(4, proj.vel.y * inv * cfg.knockback * 0.4 + 4.5);
      directVictim.vel.z += proj.vel.z * inv * cfg.knockback * 0.65;
    }
  }

  // Splash damage & radial knockback (enables Arc Discus / Grenade disc-boosting)
  if (cfg.splashRadius > 0) {
    for (let i = 0; i < actors.length; i++) {
      const target = actors[i];
      if (!target.alive) continue;
      if (directVictim && target.id === directVictim.id) continue;

      const isSelf = target.id === proj.ownerId;
      const isEnemy = target.team !== proj.team;
      if (!isSelf && !isEnemy) continue;

      const falloff = applyRadialImpulse(
        target.pos,
        target.vel,
        impactPos,
        cfg.splashRadius,
        cfg.knockback
      );

      if (falloff > 0) {
        const rawSplash =
          cfg.splashDamageMin + (cfg.directDamage * 0.85 - cfg.splashDamageMin) * falloff;
        const dmg = isSelf ? Math.min(rawSplash, cfg.selfDamageCap) : rawSplash;
        applyDamageToActor(
          target,
          proj.ownerId,
          proj.team,
          proj.weapon,
          dmg,
          false,
          false,
          events,
          impactPos
        );
      }
    }
  }
}

export function stepProjectiles(
  projectiles: ProjectileState[],
  actors: ActorState[],
  colliders: WorldColliders,
  dt: number
): WeaponEvent[] {
  const events: WeaponEvent[] = [];

  for (let i = 0; i < projectiles.length; i++) {
    const p = projectiles[i];
    if (!p.active) continue;

    const cfg = WEAPONS[p.weapon];
    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;

    p.vel.y -= cfg.gravity * dt;
    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    p.pos.z += p.vel.z * dt;
    p.age += dt;

    // 1. Find earliest world impact across solid boxes, base ramps, and terrain
    let bestWorldHit: WorldHit | null = segmentBoxHit(p.prevPos, p.pos, colliders);

    const rampHit = segmentRampHit(p.prevPos, p.pos, colliders);
    if (rampHit && (!bestWorldHit || rampHit.t < bestWorldHit.t)) {
      bestWorldHit = rampHit;
    }

    const groundY = getHeight(p.pos.x, p.pos.z);
    if (p.pos.y <= groundY) {
      const prevGroundY = getHeight(p.prevPos.x, p.prevPos.z);
      const prevClear = p.prevPos.y - prevGroundY;
      const currClear = p.pos.y - groundY;
      const terrainT =
        prevClear <= 0
          ? 0
          : Math.max(0, Math.min(1, prevClear / Math.max(1e-6, prevClear - currClear)));
      if (!bestWorldHit || terrainT < bestWorldHit.t) {
        const hx = p.prevPos.x + (p.pos.x - p.prevPos.x) * terrainT;
        const hz = p.prevPos.z + (p.pos.z - p.prevPos.z) * terrainT;
        const hy = getHeight(hx, hz) + 0.05;
        bestWorldHit = {
          t: terrainT,
          point: { x: hx, y: hy, z: hz },
          normal: getNormal(hx, hz),
        };
      }
    }

    // 2. Swept segment-vs-sphere check against actors
    let bestVictim: ActorState | null = null;
    let bestActorT = Infinity;
    let bestHitPoint: Vec3 | null = null;

    for (let j = 0; j < actors.length; j++) {
      const actor = actors[j];
      if (!actor.alive) continue;
      if (actor.id === p.ownerId && p.age < 0.1) continue;
      if (actor.id !== p.ownerId && actor.team === p.team) continue;

      const center: Vec3 = {
        x: actor.pos.x,
        y: actor.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55,
        z: actor.pos.z,
      };
      const res = segmentSphereHit(p.prevPos, p.pos, center, cfg.hitRadius);
      if (res.hit && res.t < bestActorT) {
        bestActorT = res.t;
        bestVictim = actor;
        bestHitPoint = res.point;
      }
    }

    // 3. Resolve whichever impact occurred first along the swept segment
    if (bestVictim && bestHitPoint && (!bestWorldHit || bestActorT <= bestWorldHit.t)) {
      detonateProjectile(p, bestHitPoint, bestVictim, actors, colliders, events);
      continue;
    }

    if (bestWorldHit) {
      if (p.bouncesLeft > 0) {
        p.bouncesLeft -= 1;
        const n = bestWorldHit.normal;
        const vn = p.vel.x * n.x + p.vel.y * n.y + p.vel.z * n.z;
        p.vel.x = (p.vel.x - 2 * vn * n.x) * cfg.restitution;
        p.vel.y = (p.vel.y - 2 * vn * n.y) * cfg.restitution;
        p.vel.z = (p.vel.z - 2 * vn * n.z) * cfg.restitution;
        p.pos.x = bestWorldHit.point.x + n.x * 0.15;
        p.pos.y = bestWorldHit.point.y + n.y * 0.15;
        p.pos.z = bestWorldHit.point.z + n.z * 0.15;
        events.push({ type: 'bounce', pos: { ...p.pos }, normal: { ...n }, surface: getSurfaceType(bestWorldHit.point, colliders) });
        continue;
      }
      detonateProjectile(p, bestWorldHit.point, null, actors, colliders, events, bestWorldHit.normal);
      continue;
    }

    // 4. Fuse / max age expiry
    if (p.age >= p.maxAge) {
      if (cfg.splashRadius > 0) {
        detonateProjectile(p, p.pos, null, actors, colliders, events);
      } else {
        p.active = false;
      }
    }
  }

  // Compact active projectiles in place
  let write = 0;
  for (let i = 0; i < projectiles.length; i++) {
    if (projectiles[i].active) {
      projectiles[write++] = projectiles[i];
    }
  }
  projectiles.length = write;

  return events;
}
