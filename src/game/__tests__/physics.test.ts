import { describe, expect, it } from 'vitest';
import { CTF, MAP, PHYSICS, WEAPONS } from '../config';
import {
  applyRadialImpulse,
  clampDelta,
  EMPTY_COLLIDERS,
  stepActorPhysics,
} from '../physics';
import { getHeight, getNormal } from '../terrain';
import type { ActorState, MoveInput, ProjectileState } from '../types';
import {
  computeInheritedVelocity,
  stepProjectiles,
  tryFireWeapon,
  type WeaponEvent,
} from '../weapons';

function makeActor(x = 0, z = 0): ActorState {
  return {
    id: 'test-actor',
    name: 'Tester',
    team: 'crimson_talon',
    isPlayer: true,
    role: 'capper',
    pos: { x, y: getHeight(x, z), z },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    energy: PHYSICS.MAX_ENERGY,
    jetRechargeTimer: 0,
    health: CTF.MAX_HEALTH,
    maxHealth: CTF.MAX_HEALTH,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: {
      discus: WEAPONS.discus.maxAmmo,
      chaingun: WEAPONS.chaingun.maxAmmo,
      grenade: WEAPONS.grenade.maxAmmo,
    },
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
}

function findDownhillPoint(): { x: number; z: number; yaw: number } {
  let best = { x: 25, z: 10, slope: 0, nx: 0, nz: 1 };
  for (let x = -180; x <= 180; x += 10) {
    for (let z = -140; z <= 140; z += 10) {
      const n = getNormal(x, z);
      const horiz = Math.hypot(n.x, n.z);
      if (horiz > best.slope) {
        best = { x, z, slope: horiz, nx: n.x, nz: n.z };
      }
    }
  }
  const yaw = Math.atan2(-best.nx, -best.nz);
  return { x: best.x, z: best.z, yaw };
}

describe('terrain & alpine ski-jet movement physics', () => {
  it('generates symmetrical base plateaus at (0, +220) and (0, -220)', () => {
    expect(getHeight(0, MAP.BASE_Z)).toBeCloseTo(MAP.BASE_PLATEAU_HEIGHT, 3);
    expect(getHeight(0, -MAP.BASE_Z)).toBeCloseTo(MAP.BASE_PLATEAU_HEIGHT, 3);
    const nSouth = getNormal(0, MAP.BASE_Z);
    const nNorth = getNormal(0, -MAP.BASE_Z);
    expect(nSouth.y).toBeCloseTo(1, 3);
    expect(nNorth.y).toBeCloseTo(1, 3);
  });

  it('clamps frame delta to <= 0.05s to prevent tunneling on tab resume', () => {
    expect(clampDelta(0.5)).toBe(PHYSICS.MAX_FRAME_DT);
    expect(clampDelta(0.016)).toBeCloseTo(0.016, 6);
    expect(clampDelta(-1)).toBe(0);
  });

  it('accelerates past 30 m/s when skiing downhill', () => {
    const start = findDownhillPoint();
    const actor = makeActor(start.x, start.z);
    actor.vel.x = -Math.sin(start.yaw) * 14;
    actor.vel.z = -Math.cos(start.yaw) * 14;

    const input: MoveInput = {
      forward: 1,
      right: 0,
      ski: true,
      jet: false,
      yaw: start.yaw,
      pitch: 0,
      fire: false,
    };

    let peakSpeed = 0;
    for (let i = 0; i < 240; i++) {
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
      const speed = Math.hypot(actor.vel.x, actor.vel.y, actor.vel.z);
      if (speed > peakSpeed) peakSpeed = speed;
    }

    expect(peakSpeed).toBeGreaterThan(30);
  });

  it('preserves momentum when skiing uphill instead of hard-stopping', () => {
    const start = findDownhillPoint();
    const uphillYaw = start.yaw + Math.PI;
    const actor = makeActor(start.x, start.z);
    actor.vel.x = -Math.sin(uphillYaw) * 45;
    actor.vel.z = -Math.cos(uphillYaw) * 45;

    const input: MoveInput = {
      forward: 0,
      right: 0,
      ski: true,
      jet: false,
      yaw: uphillYaw,
      pitch: 0,
      fire: false,
    };

    for (let i = 0; i < 30; i++) {
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
    }

    const remainingSpeed = Math.hypot(actor.vel.x, actor.vel.y, actor.vel.z);
    expect(remainingSpeed).toBeGreaterThan(25);
  });

  it('drains jetpack energy while lifting and recharges after release delay', () => {
    const actor = makeActor(0, MAP.BASE_Z);
    const startY = actor.pos.y;
    const jetInput: MoveInput = {
      forward: 0,
      right: 0,
      ski: false,
      jet: true,
      yaw: 0,
      pitch: 0,
      fire: false,
    };

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(actor, jetInput, PHYSICS.FIXED_DT);
    }

    expect(actor.pos.y).toBeGreaterThan(startY + 3.5);
    expect(actor.energy).toBeLessThan(PHYSICS.MAX_ENERGY - 25);
    const energyAfterJet = actor.energy;

    const idleInput: MoveInput = { ...jetInput, jet: false };
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(actor, idleInput, PHYSICS.FIXED_DT);
    }

    expect(actor.energy).toBeGreaterThan(energyAfterJet + 10);
  });

  it('applies radial disc-boost impulse to boost player velocity', () => {
    const actor = makeActor(0, MAP.BASE_Z);
    const explosionOrigin = {
      x: actor.pos.x,
      y: actor.pos.y,
      z: actor.pos.z + 1.5,
    };

    const falloff = applyRadialImpulse(
      actor.pos,
      actor.vel,
      explosionOrigin,
      WEAPONS.discus.splashRadius,
      WEAPONS.discus.knockback
    );

    expect(falloff).toBeGreaterThan(0.5);
    const boostSpeed = Math.hypot(actor.vel.x, actor.vel.y, actor.vel.z);
    expect(boostSpeed).toBeGreaterThan(15);
    expect(actor.vel.z).toBeLessThan(-10);
    expect(actor.vel.y).toBeGreaterThan(5);
  });
});

describe('Starcrest weapons, 50% velocity inheritance, and Skyshot airshot detection', () => {
  it('applies exact 50% shooter velocity inheritance to Arc Discus projectiles', () => {
    const shooterVel = { x: 40, y: 10, z: -60 };
    const aimDir = { x: 0, y: 0, z: -1 };
    const projVel = computeInheritedVelocity(aimDir, WEAPONS.discus.muzzleSpeed, shooterVel, 0.5);

    expect(projVel.x).toBeCloseTo(20, 4);
    expect(projVel.y).toBeCloseTo(5, 4);
    expect(projVel.z).toBeCloseTo(-85 - 30, 4);
  });

  it('caps self-damage on Arc Discus disc-boost while applying upward/forward impulse', () => {
    const player = makeActor(0, MAP.BASE_Z);
    const projectiles: ProjectileState[] = [];
    const events: WeaponEvent[] = [];
    const nextId = { value: 1 };

    const aimDir = { x: 0, y: -0.92, z: 0.39 };
    const fired = tryFireWeapon(player, aimDir, projectiles, nextId, events);
    expect(fired).not.toBeNull();

    for (let i = 0; i < 15; i++) {
      stepProjectiles(projectiles, [player], EMPTY_COLLIDERS, PHYSICS.FIXED_DT);
    }

    const damageTaken = CTF.MAX_HEALTH - player.health;
    expect(damageTaken).toBeGreaterThan(0);
    expect(damageTaken).toBeLessThanOrEqual(WEAPONS.discus.selfDamageCap);
    expect(Math.hypot(player.vel.x, player.vel.y, player.vel.z)).toBeGreaterThan(10);
  });

  it('emits airshot event on direct Arc Discus hit against airborne enemy', () => {
    const shooter = makeActor(0, 0);
    const enemy = makeActor(0, -18);
    enemy.id = 'enemy-1';
    enemy.team = 'azure_spire';
    enemy.pos.y = getHeight(0, -18) + 8.0; // Clearly airborne (> 2m)

    const projectiles: ProjectileState[] = [];
    const fireEvents: WeaponEvent[] = [];
    const aim = {
      x: 0,
      y: enemy.pos.y + 1.1 - (shooter.pos.y + 1.59),
      z: enemy.pos.z - shooter.pos.z,
    };
    tryFireWeapon(shooter, aim, projectiles, { value: 1 }, fireEvents);

    const allEvents: WeaponEvent[] = [];
    for (let i = 0; i < 40 && projectiles.length > 0; i++) {
      allEvents.push(...stepProjectiles(projectiles, [shooter, enemy], EMPTY_COLLIDERS, PHYSICS.FIXED_DT));
    }

    const airshotHit = allEvents.find((e) => e.type === 'hit' && e.airshot);
    expect(airshotHit).toBeDefined();
    expect(enemy.health).toBe(CTF.MAX_HEALTH - WEAPONS.discus.directDamage);
  });
});
