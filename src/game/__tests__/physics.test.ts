import { describe, expect, it } from 'vitest';
import { ARMOR_CLASSES, BASES, createBaseColliders, CTF, MAP, PHYSICS, WEAPONS } from '../config';
import {
  applyAerodynamicDrag,
  applyRadialImpulse,
  clampDelta,
  EMPTY_COLLIDERS,
  stepActorPhysics,
} from '../physics';
import { getHeight, getNormal } from '../terrain';
import type { ActorState, MoveInput, ProjectileState } from '../types';
import { createCtfState, dropFlagForActor, stepCtf } from '../ctf';
import {
  computeInheritedVelocity,
  segmentBoxHit,
  segmentRampHit,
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
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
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
      elf: 0,
      blaster: 0,
      targeter: 0,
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
  // Find a sustained skiable alpine bowl slope (avoiding steep cliff lips with short run-out)
  let best = { x: 180, z: -240, score: -Infinity, nx: 0, nz: 1 };
  for (let x = -320; x <= 320; x += 20) {
    for (let z = -320; z <= 320; z += 20) {
      const n = getNormal(x, z);
      const horiz = Math.hypot(n.x, n.z);
      if (horiz < 0.22 || horiz > 0.55) continue;
      const dirX = n.x / horiz;
      const dirZ = n.z / horiz;
      const h0 = getHeight(x, z);
      const hMid = getHeight(x + dirX * 45, z + dirZ * 45);
      const hFar = getHeight(x + dirX * 95, z + dirZ * 95);
      if (hMid >= h0 || hFar >= hMid) continue;
      const drop = h0 - hFar;
      if (drop > best.score) {
        best = { x, z, score: drop, nx: n.x, nz: n.z };
      }
    }
  }
  const yaw = Math.atan2(-best.nx, -best.nz);
  return { x: best.x, z: best.z, yaw };
}

describe('terrain & alpine ski-jet movement physics', () => {
  it('generates symmetrical base plateaus at (0, +460) and (0, -460)', () => {
    expect(getHeight(0, MAP.BASE_Z)).toBeCloseTo(MAP.BASE_PLATEAU_HEIGHT, 3);
    expect(getHeight(0, -MAP.BASE_Z)).toBeCloseTo(MAP.BASE_PLATEAU_HEIGHT, 3);
    const nSouth = getNormal(0, MAP.BASE_Z);
    const nNorth = getNormal(0, -MAP.BASE_Z);
    expect(nSouth.y).toBeCloseTo(1, 3);
    expect(nNorth.y).toBeCloseTo(1, 3);
  });

  it('carves a smooth, skiable midfield relay saddle at (0, 0) with <= 22 deg max slope within 80m', () => {
    expect(getHeight(0, 0)).toBeCloseTo(MAP.MIDFIELD_SADDLE_HEIGHT, 3);
    expect(getNormal(0, 0).y).toBeCloseTo(1, 3);

    let maxSlopeDeg = 0;
    for (let r = 2; r <= 80; r += 2) {
      for (let a = 0; a < 32; a++) {
        const ang = (a * Math.PI * 2) / 32;
        const n = getNormal(r * Math.cos(ang), r * Math.sin(ang));
        const slopeDeg = (Math.acos(Math.max(-1, Math.min(1, n.y))) * 180) / Math.PI;
        if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;
      }
    }
    expect(maxSlopeDeg).toBeLessThanOrEqual(22.0);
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
    // Start within Medium T1 maxWalkSpeed (9.0 m/s) so tick-0 jumpPressed is a regular jump, not a high-speed catch
    actor.vel.x = -Math.sin(start.yaw) * 8;
    actor.vel.z = -Math.cos(start.yaw) * 8;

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

    // Under T1 Medium jetThrust (24.8 vs g=20.0, net +4.8 m/s^2) & jetDrain=24/s, 1s standing jet climbs ~2.38m and drains 24 EN
    expect(actor.pos.y).toBeGreaterThan(startY + 2.0);
    expect(actor.energy).toBeLessThan(PHYSICS.MAX_ENERGY - 22);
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

  it('STARCREST-054: applies T1 linear-dominant + quadratic trim 3D air drag (> 2.2x stronger at 60 m/s than 30 m/s on horizontal & vertical axes)', () => {
    const med = ARMOR_CLASSES.medium;
    const v30 = { x: 24, y: -18, z: 0 }; // |v| = 30 m/s
    const v60 = { x: 48, y: -36, z: 0 }; // |v| = 60 m/s

    const decel30 = applyAerodynamicDrag(v30, med.airDragCoeff, PHYSICS.AIR_DRAG_UPRIGHT_MULT, med.maxSkiSpeed, PHYSICS.FIXED_DT, med.airDragLinear);
    const decel60 = applyAerodynamicDrag(v60, med.airDragCoeff, PHYSICS.AIR_DRAG_UPRIGHT_MULT, med.maxSkiSpeed, PHYSICS.FIXED_DT, med.airDragLinear);

    expect(decel30).toBeGreaterThan(0);
    expect(decel60 / decel30).toBeGreaterThanOrEqual(2.2);
    // Both horizontal and vertical components experience positive aerodynamic drag
    expect(v60.x).toBeLessThan(48);
    expect(v60.y).toBeGreaterThan(-36);
  });

  it('STARCREST-054: retains measurably higher velocity in ski tuck than upright flight from 65 m/s', () => {
    const tucked = makeActor(0, 0);
    const upright = makeActor(0, 0);
    tucked.pos.y = 300;
    upright.pos.y = 300;
    tucked.grounded = false;
    upright.grounded = false;
    tucked.vel = { x: 0, y: 0, z: -65 };
    upright.vel = { x: 0, y: 0, z: -65 };

    const idleInput: MoveInput = {
      forward: 0,
      right: 0,
      jumpPressed: false,
      jet: false,
      yaw: 0,
      pitch: 0,
      fire: false,
    };

    for (let i = 0; i < 90; i++) {
      // Keep tucked actor in active ski posture while upright stays untucked
      tucked.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      upright.skiPulseTimer = 0;
      stepActorPhysics(tucked, idleInput, PHYSICS.FIXED_DT);
      stepActorPhysics(upright, idleInput, PHYSICS.FIXED_DT);
    }

    const tuckedHoriz = Math.hypot(tucked.vel.x, tucked.vel.z);
    const uprightHoriz = Math.hypot(upright.vel.x, upright.vel.z);
    // T1 linear-dominant air drag glides further overall while preserving measurable ski-tuck advantage
    expect(tuckedHoriz).toBeGreaterThan(uprightHoriz + 1.0);
    expect(uprightHoriz).toBeLessThan(62);
  });

  it('STARCREST-054: converges smoothly to a finite vertical terminal velocity in high-altitude freefall', () => {
    const actor = makeActor(0, 0);
    actor.pos.y = 2000;
    actor.grounded = false;
    actor.vel = { x: 0, y: 0, z: 0 };

    const idleInput: MoveInput = {
      forward: 0,
      right: 0,
      jumpPressed: false,
      jet: false,
      yaw: 0,
      pitch: 0,
      fire: false,
    };

    let speedAt10s = 0;
    let speedAt12s = 0;
    for (let i = 0; i < 720; i++) {
      stepActorPhysics(actor, idleInput, PHYSICS.FIXED_DT);
      if (i === 599) speedAt10s = Math.abs(actor.vel.y);
      if (i === 719) speedAt12s = Math.abs(actor.vel.y);
    }

    // Without air resistance, 12s freefall at g=19.6 would exceed 235 m/s;
    // with quadratic vertical drag it stabilizes cleanly around ~74 m/s.
    expect(speedAt12s).toBeGreaterThan(55);
    expect(speedAt12s).toBeLessThan(95);
    expect(Math.abs(speedAt12s - speedAt10s)).toBeLessThan(1.5);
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

  it('enforces Starsiege: Tribes Tap-to-Ski canon: jumpPressed=false never activates skiing downhill while rhythmic taps build skiChain', () => {
    const start = findDownhillPoint();

    // 1. Holding forward with jumpPressed=false MUST NEVER activate skiing (no Hold-to-Ski!)
    const noTapActor = makeActor(start.x, start.z);
    noTapActor.yaw = start.yaw;
    noTapActor.vel = { x: -Math.sin(start.yaw) * 14, y: 0, z: -Math.cos(start.yaw) * 14 };
    for (let i = 0; i < 90; i++) {
      stepActorPhysics(
        noTapActor,
        { forward: 1, right: 0, jumpPressed: false, jet: false, yaw: start.yaw, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
      expect(noTapActor.skiing).toBe(false);
    }
    expect(noTapActor.skiChain).toBe(0);

    // 2. Rhythmic jumpPressed=true taps activate skiing=true and build skiChain
    const tapActor = makeActor(start.x, start.z);
    tapActor.yaw = start.yaw;
    tapActor.vel = { x: -Math.sin(start.yaw) * 14, y: 0, z: -Math.cos(start.yaw) * 14 };
    let sawSkiing = false;
    let maxChain = 0;
    for (let i = 0; i < 150; i++) {
      const tap = i % 13 === 0;
      stepActorPhysics(
        tapActor,
        { forward: 1, right: 0, jumpPressed: tap, jet: false, yaw: start.yaw, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
      if (tapActor.skiing) sawSkiing = true;
      if (tapActor.skiChain > maxChain) maxChain = tapActor.skiChain;
    }
    expect(sawSkiing).toBe(true);
    expect(maxChain).toBeGreaterThanOrEqual(2);
  });

  it('scales walking speed and ski carve proportionally for analog inputs (0 < wishLen < 1) while preserving digital (±1) behavior', () => {
    const slowWalk = makeActor(0, MAP.BASE_Z);
    const fullWalk = makeActor(0, MAP.BASE_Z);
    const diagWalk = makeActor(0, MAP.BASE_Z);

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        slowWalk,
        { forward: 0.4, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
      stepActorPhysics(
        fullWalk,
        { forward: 1.0, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
      stepActorPhysics(
        diagWalk,
        { forward: 1.0, right: 1.0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
    }

    const slowSpd = Math.hypot(slowWalk.vel.x, slowWalk.vel.z);
    const fullSpd = Math.hypot(fullWalk.vel.x, fullWalk.vel.z);
    const diagSpd = Math.hypot(diagWalk.vel.x, diagWalk.vel.z);

    // 40% stick deflection walks at ~40% of full speed
    expect(slowSpd).toBeGreaterThan(fullSpd * 0.34);
    expect(slowSpd).toBeLessThan(fullSpd * 0.46);
    // Digital diagonal (1, 1) clamps wishMag to 1.0 (never sqrt(2)x) and applies T1 directional walk blend
    const medBackSide = ARMOR_CLASSES.medium.backSideWalkMult;
    const expectedDiagMult = medBackSide + (1 - medBackSide) * (1 / Math.SQRT2);
    expect(diagSpd).toBeLessThanOrEqual(fullSpd);
    expect(diagSpd).toBeCloseTo(fullSpd * expectedDiagMult, 2);

    // Proportional ski carving on partial stick vs full stick
    const halfCarve = makeActor(0, MAP.BASE_Z);
    const fullCarve = makeActor(0, MAP.BASE_Z);
    halfCarve.skiPulseTimer = 0.25;
    fullCarve.skiPulseTimer = 0.25;
    halfCarve.vel.z = -25;
    fullCarve.vel.z = -25;

    stepActorPhysics(
      halfCarve,
      { forward: 0, right: 0.5, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
      PHYSICS.FIXED_DT
    );
    stepActorPhysics(
      fullCarve,
      { forward: 0, right: 1.0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
      PHYSICS.FIXED_DT
    );

    expect(halfCarve.vel.x).toBeGreaterThan(0);
    expect(halfCarve.vel.x).toBeCloseTo(fullCarve.vel.x * 0.5, 4);
  });

  it('blocks players walking into elevated base ramp side walls while keeping low-end ramp ski entry snag-free (STARCREST-073)', () => {
    const colliders = createBaseColliders();
    const ramp = colliders.ramps.find((r) => r.minZ > 430 && r.maxZ < 455)!;
    expect(ramp).toBeDefined();

    // 1. Walking sideways directly into tall eastern flank wall (z=446 where rampY ~ 19.9m, actor at y=18.0)
    const flankWalker = makeActor(ramp.maxX + 1.4, 446.0);
    flankWalker.pos.y = 18.0;
    flankWalker.grounded = true;
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        flankWalker,
        { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders
      );
    }
    expect(flankWalker.pos.x).toBeGreaterThanOrEqual(ramp.maxX + PHYSICS.PLAYER_RADIUS - 0.03);

    // 2. Walking/skiing straight onto the low lip (z=ramp.minZ - 1.5 -> ramp.maxZ) climbs cleanly onto the bastion deck without snagging
    const climber = makeActor(0, ramp.minZ - 1.5);
    climber.pos.y = 18.0;
    climber.vel.z = 16;
    climber.grounded = true;
    for (let i = 0; i < 160; i++) {
      stepActorPhysics(
        climber,
        { forward: -1, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders
      );
    }
    expect(climber.pos.z).toBeGreaterThan(453.0);
    expect(climber.pos.y).toBeGreaterThanOrEqual(22.2);

    // 3. Projectile segment hits the solid ramp wedge flank cleanly
    expect(
      segmentRampHit(
        { x: ramp.maxX + 2.0, y: 18.8, z: 446.0 },
        { x: ramp.minX - 2.0, y: 18.8, z: 446.0 },
        colliders
      )
    ).not.toBeNull();
  });

  it('clamps upward jetting cleanly against indoor bunker ceiling without clipping or lateral ejection (STARCREST-073)', () => {
    const colliders = createBaseColliders();
    // Stand in clear Generator Hall aisle (x = 4.5 avoids the solid Generator Core at x = 0, z = 495)
    const raider = makeActor(4.5, 496.0);
    raider.pos.y = 18.0;
    raider.grounded = true;
    raider.energy = 100;

    for (let i = 0; i < 90; i++) {
      raider.energy = 100;
      stepActorPhysics(
        raider,
        { forward: 0, right: 0, jumpPressed: i === 0, jet: true, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders
      );
    }
    expect(raider.pos.y + PHYSICS.PLAYER_HEIGHT).toBeLessThanOrEqual(23.62);
    expect(Math.abs(raider.pos.x - 4.5)).toBeLessThan(0.5);
    expect(Math.abs(raider.pos.z - 496.0)).toBeLessThan(0.5);
  });

  it('enforces power-linked Team Force-Field portals for players, projectiles & dropped flags (STARCREST-073)', () => {
    const colliders = createBaseColliders();
    const ctBase = BASES.crimson_talon;
    const ffOnline = { crimson_talon: true, azure_spire: true };
    const ffOffline = { crimson_talon: false, azure_spire: true };

    // 1. Enemy player (azure_spire) is blocked from walking west through Crimson Talon's active Force Field
    const enemy = makeActor(19.0, ctBase.center.z + 32.0);
    enemy.team = 'azure_spire';
    enemy.pos.y = 18.0;
    enemy.grounded = true;
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        enemy,
        { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders,
        undefined,
        ffOnline
      );
    }
    expect(enemy.pos.x).toBeGreaterThanOrEqual(17.4);

    // 2. Friendly player (crimson_talon) passes right through own active Force Field
    const friendly = makeActor(19.0, ctBase.center.z + 32.0);
    friendly.team = 'crimson_talon';
    friendly.pos.y = 18.0;
    friendly.grounded = true;
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        friendly,
        { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders,
        undefined,
        ffOnline
      );
    }
    // Passes cleanly through Force Field (x=17.0..17.8) into Armory vestibule (stops at solid East Inv back x=15.05+0.65=15.70)
    expect(friendly.pos.x).toBeLessThan(16.0);

    // 3. When Crimson Talon generator goes offline, enemy walks straight through the deactivated portal!
    const enemyAfterDown = makeActor(19.0, ctBase.center.z + 32.0);
    enemyAfterDown.team = 'azure_spire';
    enemyAfterDown.pos.y = 18.0;
    enemyAfterDown.grounded = true;
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        enemyAfterDown,
        { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders,
        undefined,
        ffOffline
      );
    }
    expect(enemyAfterDown.pos.x).toBeLessThan(16.0);

    // 4. Projectile LOS: enemy shot blocked by active Force Field, friendly shot passes into Armory vestibule, enemy passes when offline
    const segA = { x: 19.5, y: 19.5, z: ctBase.center.z + 32.0 };
    const segB = { x: 15.5, y: 19.5, z: ctBase.center.z + 32.0 };
    expect(segmentBoxHit(segA, segB, colliders, 'azure_spire', ffOnline)).not.toBeNull();
    expect(segmentBoxHit(segA, segB, colliders, 'crimson_talon', ffOnline)).toBeNull();
    expect(segmentBoxHit(segA, segB, colliders, 'azure_spire', ffOffline)).toBeNull();

    // 5. Dropped flag beneath solid bunker roof (Armory wing x=12, z=492) settles cleanly onto indoor floor (y=18.0) instead of teleporting onto roof (y=24.8)
    const ctf = createCtfState();
    const carrier = makeActor(12.0, ctBase.center.z + 32.0);
    carrier.pos.y = 18.0;
    carrier.vel = { x: 0, y: 0, z: 0 };
    ctf.flags.azure_spire.status = 'CARRIED';
    ctf.flags.azure_spire.carrierId = carrier.id;
    dropFlagForActor(ctf, carrier, [], colliders, ffOnline);
    // Move carrier away so it doesn't immediately re-pick the flag while it falls
    carrier.pos = { x: 0, y: 18.0, z: 0 };
    for (let i = 0; i < 180; i++) {
      stepCtf(ctf, [carrier], PHYSICS.FIXED_DT, colliders, false, ffOnline);
    }
    expect(ctf.flags.azure_spire.pos.y).toBeGreaterThanOrEqual(17.9);
    expect(ctf.flags.azure_spire.pos.y).toBeLessThan(19.0);

    // 6. Dropped flag sliding along floor (y = 18.1) bounces off floor-level bunker walls & active Force Fields (P1-REV-2)
    const wallFlag = ctf.flags.azure_spire;
    wallFlag.status = 'DROPPED';
    wallFlag.dropTimer = 30;
    wallFlag.pos = { x: 0, y: 18.1, z: ctBase.center.z + 20.0 };
    wallFlag.vel = { x: 0, y: 0, z: 14.0 }; // sliding into bunker_front_pier (z_local 21.0..22.2)
    for (let i = 0; i < 40; i++) {
      stepCtf(ctf, [carrier], PHYSICS.FIXED_DT, colliders, false, ffOnline);
    }
    expect(wallFlag.pos.z).toBeLessThan(ctBase.center.z + 21.0);

    // Sliding into active East Force Field (x = 17.0..17.8) bounces back outside
    wallFlag.pos = { x: 18.8, y: 18.1, z: ctBase.center.z + 32.0 };
    wallFlag.vel = { x: -14.0, y: 0, z: 0 };
    for (let i = 0; i < 40; i++) {
      stepCtf(ctf, [carrier], PHYSICS.FIXED_DT, colliders, false, ffOnline);
    }
    expect(wallFlag.pos.x).toBeGreaterThanOrEqual(17.75);

    // Once Force Field is offline, sliding flag passes cleanly inside the Armory!
    wallFlag.pos = { x: 18.8, y: 18.1, z: ctBase.center.z + 32.0 };
    wallFlag.vel = { x: -14.0, y: 0, z: 0 };
    for (let i = 0; i < 40; i++) {
      stepCtf(ctf, [carrier], PHYSICS.FIXED_DT, colliders, false, ffOffline);
    }
    expect(wallFlag.pos.x).toBeLessThan(16.8);

    // Tossing flag upward inside enclosed Armory clamps cleanly under the 23.6m bunker ceiling
    wallFlag.pos = { x: 12.0, y: 22.8, z: ctBase.center.z + 32.0 };
    wallFlag.vel = { x: 0, y: 14.0, z: 0 };
    let peakY = wallFlag.pos.y;
    for (let i = 0; i < 30; i++) {
      stepCtf(ctf, [carrier], PHYSICS.FIXED_DT, colliders, false, ffOnline);
      if (wallFlag.pos.y > peakY) peakY = wallFlag.pos.y;
    }
    expect(peakY).toBeLessThanOrEqual(23.6);
  });
});
