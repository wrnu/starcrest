import { CTF, PHYSICS, WEAPONS } from './config';
import { applyRadialImpulse, getAltitudeAboveTerrain } from './physics';
import { getHeight, getNormal } from './terrain';
import type {
  ActorState,
  ProjectileState,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';

export type WeaponEvent =
  | { type: 'fire'; weapon: WeaponId; pos: Vec3; shooterId: string }
  | { type: 'bounce'; pos: Vec3 }
  | {
      type: 'explode';
      weapon: WeaponId;
      pos: Vec3;
      radius: number;
      direct: boolean;
    }
  | {
      type: 'hit';
      attackerId: string;
      victimId: string;
      damage: number;
      weapon: WeaponId;
      direct: boolean;
      airshot: boolean;
    }
  | {
      type: 'kill';
      attackerId: string;
      victimId: string;
      weapon: WeaponId;
      airshot: boolean;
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

function segmentBoxHit(
  a: Vec3,
  b: Vec3,
  colliders: WorldColliders
): { hit: boolean; point: Vec3; normal: Vec3 } | null {
  for (let i = 0; i < colliders.boxes.length; i++) {
    const box = colliders.boxes[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;

    let tmin = 0;
    let tmax = 1;
    let hitNormal: Vec3 = { x: 0, y: 1, z: 0 };

    const axes: Array<{
      origin: number;
      delta: number;
      min: number;
      max: number;
      nNeg: Vec3;
      nPos: Vec3;
    }> = [
      {
        origin: a.x,
        delta: dx,
        min: box.minX,
        max: box.maxX,
        nNeg: { x: -1, y: 0, z: 0 },
        nPos: { x: 1, y: 0, z: 0 },
      },
      {
        origin: a.y,
        delta: dy,
        min: box.minY,
        max: box.maxY,
        nNeg: { x: 0, y: -1, z: 0 },
        nPos: { x: 0, y: 1, z: 0 },
      },
      {
        origin: a.z,
        delta: dz,
        min: box.minZ,
        max: box.maxZ,
        nNeg: { x: 0, y: 0, z: -1 },
        nPos: { x: 0, y: 0, z: 1 },
      },
    ];

    let missed = false;
    for (let k = 0; k < 3; k++) {
      const ax = axes[k];
      if (Math.abs(ax.delta) < 1e-7) {
        if (ax.origin < ax.min || ax.origin > ax.max) {
          missed = true;
          break;
        }
      } else {
        const inv = 1 / ax.delta;
        let t1 = (ax.min - ax.origin) * inv;
        let t2 = (ax.max - ax.origin) * inv;
        let nEnter = ax.nNeg;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
          nEnter = ax.nPos;
        }
        if (t1 > tmin) {
          tmin = t1;
          hitNormal = nEnter;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) {
          missed = true;
          break;
        }
      }
    }

    if (!missed && tmin >= 0 && tmin <= 1) {
      return {
        hit: true,
        point: {
          x: a.x + dx * tmin,
          y: a.y + dy * tmin,
          z: a.z + dz * tmin,
        },
        normal: hitNormal,
      };
    }
  }
  return null;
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
  events.push({ type: 'fire', weapon: actor.weapon, pos: muzzlePos, shooterId: actor.id });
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
  events: WeaponEvent[]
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
    });
  }
}

function detonateProjectile(
  proj: ProjectileState,
  impactPos: Vec3,
  directVictim: ActorState | null,
  actors: ActorState[],
  events: WeaponEvent[]
): void {
  proj.active = false;
  const cfg = WEAPONS[proj.weapon];

  events.push({
    type: 'explode',
    weapon: proj.weapon,
    pos: { ...impactPos },
    radius: cfg.splashRadius,
    direct: directVictim !== null,
  });

  if (directVictim && directVictim.alive) {
    const isSelf = directVictim.id === proj.ownerId;
    const isEnemy = directVictim.team !== proj.team;
    const altitude = getAltitudeAboveTerrain(directVictim.pos);
    const airshot =
      proj.weapon === 'discus' && isEnemy && altitude > CTF.AIRSHOT_MIN_ALTITUDE;

    const dmg = isSelf ? Math.min(cfg.directDamage, cfg.selfDamageCap) : cfg.directDamage;
    applyDamageToActor(
      directVictim,
      proj.ownerId,
      proj.team,
      proj.weapon,
      dmg,
      true,
      airshot,
      events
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
          events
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

    // 1. Swept segment-vs-sphere check against actors
    let bestVictim: ActorState | null = null;
    let bestT = Infinity;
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
      if (res.hit && res.t < bestT) {
        bestT = res.t;
        bestVictim = actor;
        bestHitPoint = res.point;
      }
    }

    if (bestVictim && bestHitPoint) {
      detonateProjectile(p, bestHitPoint, bestVictim, actors, events);
      continue;
    }

    // 2. Check solid base box colliders
    const boxHit = segmentBoxHit(p.prevPos, p.pos, colliders);
    if (boxHit) {
      if (p.bouncesLeft > 0) {
        p.bouncesLeft -= 1;
        const vn =
          p.vel.x * boxHit.normal.x +
          p.vel.y * boxHit.normal.y +
          p.vel.z * boxHit.normal.z;
        p.vel.x = (p.vel.x - 2 * vn * boxHit.normal.x) * cfg.restitution;
        p.vel.y = (p.vel.y - 2 * vn * boxHit.normal.y) * cfg.restitution;
        p.vel.z = (p.vel.z - 2 * vn * boxHit.normal.z) * cfg.restitution;
        p.pos.x = boxHit.point.x + boxHit.normal.x * 0.15;
        p.pos.y = boxHit.point.y + boxHit.normal.y * 0.15;
        p.pos.z = boxHit.point.z + boxHit.normal.z * 0.15;
        events.push({ type: 'bounce', pos: { ...p.pos } });
        continue;
      }
      detonateProjectile(p, boxHit.point, null, actors, events);
      continue;
    }

    // 3. Check terrain heightfield impact
    const groundY = getHeight(p.pos.x, p.pos.z);
    if (p.pos.y <= groundY) {
      const impactPos: Vec3 = { x: p.pos.x, y: groundY + 0.05, z: p.pos.z };
      if (p.bouncesLeft > 0) {
        p.bouncesLeft -= 1;
        const n = getNormal(p.pos.x, p.pos.z);
        const vn = p.vel.x * n.x + p.vel.y * n.y + p.vel.z * n.z;
        p.vel.x = (p.vel.x - 2 * vn * n.x) * cfg.restitution;
        p.vel.y = (p.vel.y - 2 * vn * n.y) * cfg.restitution;
        p.vel.z = (p.vel.z - 2 * vn * n.z) * cfg.restitution;
        p.pos.y = groundY + 0.15;
        events.push({ type: 'bounce', pos: { ...impactPos } });
        continue;
      }
      detonateProjectile(p, impactPos, null, actors, events);
      continue;
    }

    // 4. Fuse / max age expiry
    if (p.age >= p.maxAge) {
      if (cfg.splashRadius > 0) {
        detonateProjectile(p, p.pos, null, actors, events);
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
