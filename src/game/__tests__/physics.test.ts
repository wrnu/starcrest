import { describe, expect, it } from 'vitest';
import { BASES, createBaseColliders, CTF, MAP, PHYSICS, WEAPONS } from '../config';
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
    controller: 'human',
    isPlayer: true,
    role: 'capper',
    armorClass: 'medium',
    pack: 'shield',
    packActive: false,
    packCooldown: 0,
    maxEnergy: 100,
    beltGrenades: 3,
    beltGrenadeCooldown: 0,
    loadoutSlots: ['discus', 'chaingun', 'grenade'],
    pos: { x, y: getHeight(x, z), z },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    jumpBufferTimer: 0,
    coyoteTimer: 0,
    skiPulseTimer: 0,
    skiChainTimer: 0,
    skiChain: 0,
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
      laser: WEAPONS.laser.maxAmmo,
      mortar: WEAPONS.mortar.maxAmmo,
      plasma: WEAPONS.plasma.maxAmmo,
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

  it('executes a regular jump (~2.0m height) on a single Space press and lands with walk friction', () => {
    const actor = makeActor(0, MAP.BASE_Z);
    const startY = actor.pos.y;
    let peakHeight = 0;
    let everSkied = false;

    for (let i = 0; i < 90; i++) {
      const input: MoveInput = {
        forward: 0,
        right: 0,
        jumpPressed: i === 0,
        jet: false,
        yaw: 0,
        pitch: 0,
        fire: false,
      };
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
      peakHeight = Math.max(peakHeight, actor.pos.y - startY);
      if (actor.skiing) everSkied = true;
    }

    expect(peakHeight).toBeGreaterThan(1.7);
    expect(peakHeight).toBeLessThan(2.35);
    expect(everSkied).toBe(false);
    expect(actor.grounded).toBe(true);
    expect(actor.skiing).toBe(false);
  });

  it('does NOT auto-ski when Space is held (only single initial keydown press)', () => {
    const start = findDownhillPoint();
    const actor = makeActor(start.x, start.z);
    actor.vel.x = -Math.sin(start.yaw) * 12;
    actor.vel.z = -Math.cos(start.yaw) * 12;

    let everSkied = false;
    for (let i = 0; i < 180; i++) {
      // Holding Space without repeat only fires jumpPressed on tick 0
      const input: MoveInput = {
        forward: 1,
        right: 0,
        jumpPressed: i === 0,
        jet: false,
        yaw: start.yaw,
        pitch: 0,
        fire: false,
      };
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
      if (actor.skiing) everSkied = true;
    }

    expect(everSkied).toBe(false);
    expect(Math.hypot(actor.vel.x, actor.vel.z)).toBeLessThan(20);
  });

  it('engages skiing and accelerates past 35 m/s with repeated Space taps downhill', () => {
    const start = findDownhillPoint();
    const actor = makeActor(start.x, start.z);
    actor.vel.x = -Math.sin(start.yaw) * 14;
    actor.vel.z = -Math.cos(start.yaw) * 14;

    let peakSpeed = 0;
    let skiTicks = 0;
    for (let i = 0; i < 240; i++) {
      // Rhythmic Space taps every ~0.22s (13 ticks)
      const tap = i % 13 === 0;
      const input: MoveInput = {
        forward: 1,
        right: 0,
        jumpPressed: tap,
        jet: false,
        yaw: start.yaw,
        pitch: 0,
        fire: false,
      };
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
      if (actor.skiing) skiTicks++;
      const speed = Math.hypot(actor.vel.x, actor.vel.y, actor.vel.z);
      if (speed > peakSpeed) peakSpeed = speed;
    }

    expect(skiTicks).toBeGreaterThan(60);
    expect(peakSpeed).toBeGreaterThan(35);
  });

  it('catches landing into ski after jetpack flight when tapping Space before touchdown', () => {
    const start = findDownhillPoint();
    const actor = makeActor(start.x, start.z);
    actor.pos.y += 10;
    actor.grounded = false;
    actor.vel.x = -Math.sin(start.yaw) * 18;
    actor.vel.z = -Math.cos(start.yaw) * 18;
    actor.vel.y = -6;

    let caughtSki = false;
    let peakSpeed = 0;
    for (let i = 0; i < 150; i++) {
      const alt = actor.pos.y - getHeight(actor.pos.x, actor.pos.z);
      // Buffer Space tap right before touchdown and continue tapping rhythmically
      const tap = (alt < 2.4 && actor.vel.y < 0 && actor.jumpBufferTimer <= 0) || (actor.skiing && i % 14 === 0);
      const input: MoveInput = {
        forward: 1,
        right: 0,
        jumpPressed: tap,
        jet: false,
        yaw: start.yaw,
        pitch: 0,
        fire: false,
      };
      stepActorPhysics(actor, input, PHYSICS.FIXED_DT);
      if (actor.skiing) caughtSki = true;
      const spd = Math.hypot(actor.vel.x, actor.vel.y, actor.vel.z);
      if (spd > peakSpeed) peakSpeed = spd;
    }

    expect(caughtSki).toBe(true);
    expect(peakSpeed).toBeGreaterThan(26);
  });

  it('preserves momentum when tap-skiing uphill instead of hard-stopping', () => {
    const start = findDownhillPoint();
    const uphillYaw = start.yaw + Math.PI;
    const actor = makeActor(start.x, start.z);
    actor.vel.x = -Math.sin(uphillYaw) * 45;
    actor.vel.z = -Math.cos(uphillYaw) * 45;

    for (let i = 0; i < 30; i++) {
      const input: MoveInput = {
        forward: 0,
        right: 0,
        jumpPressed: i % 12 === 0,
        jet: false,
        yaw: uphillYaw,
        pitch: 0,
        fire: false,
      };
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
      jumpPressed: false,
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
    enemy.grounded = false;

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

  it('does not emit SKYSHOT airshot against grounded or low-hop enemy on elevated flag stand', () => {
    const colliders = createBaseColliders();
    const stand = BASES.azure_spire.flagStand; // topY = 16.4, terrain = 12.0

    // Case A: grounded enemy standing on elevated flag stand
    const shooter = makeActor(0, stand.z + 18);
    shooter.pos.y = stand.y;
    const groundedEnemy = makeActor(stand.x, stand.z);
    groundedEnemy.id = 'enemy-stand';
    groundedEnemy.team = 'azure_spire';
    groundedEnemy.pos.y = stand.y;
    groundedEnemy.grounded = true;

    const projectiles: ProjectileState[] = [];
    const aim = {
      x: 0,
      y: groundedEnemy.pos.y + 1.1 - (shooter.pos.y + 1.59),
      z: groundedEnemy.pos.z - shooter.pos.z,
    };
    tryFireWeapon(shooter, aim, projectiles, { value: 1 }, []);

    const eventsA: WeaponEvent[] = [];
    for (let i = 0; i < 40 && projectiles.length > 0; i++) {
      eventsA.push(...stepProjectiles(projectiles, [shooter, groundedEnemy], colliders, PHYSICS.FIXED_DT));
    }
    const directA = eventsA.find((e) => e.type === 'hit' && e.direct);
    expect(directA).toBeDefined();
    expect(directA && directA.type === 'hit' ? directA.airshot : true).toBe(false);

    // Case B: enemy airborne > 2m above the elevated flag stand DOES trigger SKYSHOT
    shooter.weaponCooldown = 0;
    const flyingEnemy = makeActor(stand.x, stand.z);
    flyingEnemy.id = 'enemy-high';
    flyingEnemy.team = 'azure_spire';
    flyingEnemy.pos.y = stand.y + 4.0;
    flyingEnemy.grounded = false;

    const aimHigh = {
      x: 0,
      y: flyingEnemy.pos.y + 1.1 - (shooter.pos.y + 1.59),
      z: flyingEnemy.pos.z - shooter.pos.z,
    };
    tryFireWeapon(shooter, aimHigh, projectiles, { value: 2 }, []);

    const eventsB: WeaponEvent[] = [];
    for (let i = 0; i < 40 && projectiles.length > 0; i++) {
      eventsB.push(...stepProjectiles(projectiles, [shooter, flyingEnemy], colliders, PHYSICS.FIXED_DT));
    }
    const directB = eventsB.find((e) => e.type === 'hit' && e.direct);
    expect(directB).toBeDefined();
    expect(directB && directB.type === 'hit' ? directB.airshot : false).toBe(true);
  });

  it('blocks fast projectiles with solid base walls before hitting enemies behind cover', () => {
    const colliders = createBaseColliders();
    // Azure Spire tower_0 spans x in [-19, -13], y in [12, 26], z in [-223, -217]
    const tower = colliders.boxes.find((b) => b.id === 'azure_spire_tower_0')!;
    expect(tower).toBeDefined();
    const midY = (tower.minY + tower.maxY) * 0.5;
    const midZ = (tower.minZ + tower.maxZ) * 0.5;

    // Place fast chaingun projectile just outside tower.minX moving +X through tower toward enemy behind tower.maxX
    const shooter = makeActor(tower.minX - 2, midZ);
    shooter.pos.y = midY;
    const enemy = makeActor(tower.maxX + 0.8, midZ);
    enemy.id = 'cover-enemy';
    enemy.team = 'azure_spire';
    enemy.pos.y = midY - 0.9;

    const proj: ProjectileState = {
      id: 99,
      weapon: 'chaingun',
      ownerId: shooter.id,
      team: shooter.team,
      pos: { x: tower.minX - 0.5, y: midY, z: midZ },
      prevPos: { x: tower.minX - 0.5, y: midY, z: midZ },
      // Very fast velocity so a single fixed step spans across both the tower wall and enemy
      vel: { x: 520, y: 0, z: 0 },
      age: 0.2,
      maxAge: 2.0,
      bouncesLeft: 0,
      active: true,
    };

    const events = stepProjectiles([proj], [shooter, enemy], colliders, PHYSICS.FIXED_DT);
    expect(events.some((e) => e.type === 'hit')).toBe(false);
    expect(enemy.health).toBe(CTF.MAX_HEALTH);
    const explode = events.find((e) => e.type === 'explode');
    expect(explode).toBeDefined();
    if (explode && explode.type === 'explode') {
      expect(explode.pos.x).toBeCloseTo(tower.minX, 2);
    }
  });

  it('collides Arc Discus and Grenade projectiles with solid base ski ramps', () => {
    const colliders = createBaseColliders();
    // Crimson Talon north ski ramp: x in [-5, 5], z in [200, 214], yStart = 12, yEnd = 16.4
    const ramp = colliders.ramps.find((r) => r.id === 'crimson_talon_ramp_n')!;
    expect(ramp).toBeDefined();
    const midZ = (ramp.minZ + ramp.maxZ) * 0.5; // 207 -> rampY = 14.2
    const expectedRampY = (ramp.yStart + ramp.yEnd) * 0.5;

    const player = makeActor(0, midZ);
    player.pos.y = expectedRampY;

    // 1. Arc Discus fired downward hits ramp surface (~14.2), not terrain beneath (12.0)
    const discus: ProjectileState = {
      id: 101,
      weapon: 'discus',
      ownerId: player.id,
      team: player.team,
      pos: { x: 0, y: expectedRampY + 1.4, z: midZ },
      prevPos: { x: 0, y: expectedRampY + 1.4, z: midZ },
      vel: { x: 0, y: -85, z: 0 },
      age: 0.05,
      maxAge: 4.5,
      bouncesLeft: 0,
      active: true,
    };
    const discusEvents = stepProjectiles([discus], [player], colliders, PHYSICS.FIXED_DT);
    const explode = discusEvents.find((e) => e.type === 'explode');
    expect(explode).toBeDefined();
    if (explode && explode.type === 'explode') {
      expect(explode.pos.y).toBeCloseTo(expectedRampY, 1);
    }
    expect(player.vel.y).toBeGreaterThan(5); // Disc-boost impulse applied from ramp impact

    // 2. Grenade fired downward bounces off sloped ramp rather than falling through
    const grenade: ProjectileState = {
      id: 102,
      weapon: 'grenade',
      ownerId: player.id,
      team: player.team,
      pos: { x: 0, y: expectedRampY + 0.5, z: midZ },
      prevPos: { x: 0, y: expectedRampY + 0.5, z: midZ },
      vel: { x: 0, y: -40, z: 0 },
      age: 0.2,
      maxAge: 2.5,
      bouncesLeft: 2,
      active: true,
    };
    const grenEvents = stepProjectiles([grenade], [], colliders, PHYSICS.FIXED_DT);
    expect(grenEvents.some((e) => e.type === 'bounce')).toBe(true);
    expect(grenade.pos.y).toBeGreaterThan(expectedRampY);
    expect(grenade.vel.y).toBeGreaterThan(0);
    expect(grenade.vel.z).toBeLessThan(0); // Reflected down the north-facing ramp slope
  });
});
