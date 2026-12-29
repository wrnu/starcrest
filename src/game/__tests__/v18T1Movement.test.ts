import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBaseSystemsState } from '../baseSystems';
import { classifyBaseZone, computeBotInput, createSingleBot } from '../bots';
import { ARMOR_CLASSES, BASES, createBaseColliders, CTF, MAP, PHYSICS, WEAPONS } from '../config';
import { createCtfState } from '../ctf';
import { DEFAULT_MAP, type MapDefinition } from '../maps';
import {
  applyAerodynamicDrag,
  applyRadialImpulse,
  EMPTY_COLLIDERS,
  estimateAerodynamicDragDecel,
  stepActorPhysics,
} from '../physics';
import { getHeight, getNormal } from '../terrain';
import type { ActorState, ArmorClassId, MoveInput } from '../types';
import { ClientPredictor } from '../../net/prediction';
import { decodeServerSnapshot, encodeServerSnapshot, PROTOCOL_VERSION, type ServerSnapshot } from '../../net/protocol';

const IDLE_INPUT: MoveInput = {
  forward: 0,
  right: 0,
  jumpPressed: false,
  jet: false,
  yaw: 0,
  pitch: 0,
  fire: false,
};

function makeActor(
  armorClass: ArmorClassId = 'medium',
  x = 0,
  z: number = MAP.BASE_Z,
  map: MapDefinition = DEFAULT_MAP
): ActorState {
  const cls = ARMOR_CLASSES[armorClass];
  return {
    id: `t1-${armorClass}`,
    name: cls.name,
    team: 'crimson_talon',
    controller: 'human',
    isPlayer: true,
    role: 'capper',
    armorClass,
    pack: cls.defaultPack,
    packActive: false,
    packCooldown: 0,
    maxEnergy: cls.maxEnergy,
    beltGrenades: 3,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: [...cls.defaultWeapons],
    pos: { x, y: map.getHeight(x, z), z },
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
    energy: cls.maxEnergy,
    jetRechargeTimer: 0,
    health: cls.maxHealth,
    maxHealth: cls.maxHealth,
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

function makeSyntheticPlaneMap(slopeDeg: number): MapDefinition {
  // Plane descending toward +Z with constant slopeDeg angle from horizontal
  const rad = (slopeDeg * Math.PI) / 180;
  const ny = Math.cos(rad);
  const nz = Math.sin(rad);
  const tanSlope = Math.tan(rad);
  return {
    ...DEFAULT_MAP,
    getHeight: (_x: number, z: number) => 200 - z * tanSlope,
    getNormal: () => ({ x: 0, y: ny, z: nz }),
  };
}

describe('STARCREST-122: Authentic T1 Jetpack Thrust-Vectoring, Jump-Jet & Class Datablocks', () => {
  it('implements shared-pool sidePower split: vertical > tilted climb, velocity-dot taper, 100% lift above jetForwardSpeed & crisp A/D/S carving', () => {
    const med = ARMOR_CLASSES.medium;

    // 1. Pure vertical jet climbs significantly higher than jetting while holding W from low speed
    const pureVert = makeActor('medium', 0, 0);
    const tilted = makeActor('medium', 0, 0);
    pureVert.pos.y = 120;
    tilted.pos.y = 120;
    pureVert.grounded = false;
    tilted.grounded = false;

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(pureVert, { ...IDLE_INPUT, jet: true }, PHYSICS.FIXED_DT);
      stepActorPhysics(tilted, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);
    }
    expect(pureVert.pos.y).toBeGreaterThan(tilted.pos.y + 4.0);
    expect(Math.hypot(tilted.vel.x, tilted.vel.z)).toBeGreaterThan(10.0);

    // 2. Single airborne tick: check exact velocity-dot taper against jetForwardSpeed (19 m/s Medium)
    const slowFwd = makeActor('medium', 0, 0);
    const halfFwd = makeActor('medium', 0, 0);
    const fastFwd = makeActor('medium', 0, 0);
    for (const a of [slowFwd, halfFwd, fastFwd]) {
      a.pos.y = 150;
      a.grounded = false;
    }
    slowFwd.vel = { x: 0, y: 0, z: 0 };
    halfFwd.vel = { x: 0, y: 0, z: -med.jetForwardSpeed * 0.5 };
    fastFwd.vel = { x: 0, y: 0, z: -(med.jetForwardSpeed + 8) };

    const fastBeforeZ = fastFwd.vel.z;
    stepActorPhysics(slowFwd, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);
    stepActorPhysics(halfFwd, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);
    stepActorPhysics(fastFwd, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);

    // At >= jetForwardSpeed, sidePower === 0 -> 100% vertical thrust (upAccel = jetThrust) & zero forward jet push
    expect(fastFwd.vel.y).toBeGreaterThan(halfFwd.vel.y);
    expect(halfFwd.vel.y).toBeGreaterThan(slowFwd.vel.y);
    expect(Math.abs(fastFwd.vel.z)).toBeLessThanOrEqual(Math.abs(fastBeforeZ)); // only drag, no forward thrust
    expect(fastFwd.vel.y).toBeCloseTo((med.jetThrust - PHYSICS.GRAVITY) * PHYSICS.FIXED_DT, 2);

    // 3. At high forward speed (30 m/s north), A/D lateral carving and S air-braking receive full jetSideForce authority
    const carver = makeActor('medium', 0, 0);
    const braker = makeActor('medium', 0, 0);
    carver.pos.y = 150;
    braker.pos.y = 150;
    carver.grounded = false;
    braker.grounded = false;
    carver.vel = { x: 0, y: 0, z: -30 };
    braker.vel = { x: 0, y: 0, z: -30 };

    stepActorPhysics(carver, { ...IDLE_INPUT, right: 1, jet: true }, PHYSICS.FIXED_DT);
    stepActorPhysics(braker, { ...IDLE_INPUT, forward: -1, jet: true }, PHYSICS.FIXED_DT);

    const expectedSideDelta = med.jetSideForce * med.jetThrust * PHYSICS.FIXED_DT;
    expect(carver.vel.x).toBeGreaterThan(expectedSideDelta * 0.95);
    expect(braker.vel.z).toBeGreaterThan(-30 + expectedSideDelta * 0.95);

    // 4. Analog stick wishMag = 0.5 scales sidePower proportionally, trading less vertical lift than full tilt
    const halfStick = makeActor('medium', 0, 0);
    const fullStick = makeActor('medium', 0, 0);
    halfStick.pos.y = 150;
    fullStick.pos.y = 150;
    halfStick.grounded = false;
    fullStick.grounded = false;
    stepActorPhysics(halfStick, { ...IDLE_INPUT, right: 0.5, jet: true }, PHYSICS.FIXED_DT);
    stepActorPhysics(fullStick, { ...IDLE_INPUT, right: 1.0, jet: true }, PHYSICS.FIXED_DT);
    expect(halfStick.vel.x).toBeCloseTo(fullStick.vel.x * 0.5, 3);
    expect(halfStick.vel.y).toBeGreaterThan(fullStick.vel.y);
  });

  it('applies 100% pure-vertical thrust on grounded liftoff tick (no W+RMB scrape) and vectors on tick 1', () => {
    const actor = makeActor('medium', 0, MAP.BASE_Z);
    const med = ARMOR_CLASSES.medium;

    // Tick 0: grounded + W + RMB -> sidePower = 0 (pure vertical liftoff)
    stepActorPhysics(actor, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);
    expect(actor.grounded).toBe(false);
    expect(Math.hypot(actor.vel.x, actor.vel.z)).toBeLessThan(1e-4);
    expect(actor.vel.y).toBeCloseTo((med.jetThrust - PHYSICS.GRAVITY) * PHYSICS.FIXED_DT, 2);

    // Tick 1: now airborne + W + RMB -> horizontal thrust engages
    stepActorPhysics(actor, { ...IDLE_INPUT, forward: 1, jet: true }, PHYSICS.FIXED_DT);
    expect(actor.vel.z).toBeLessThan(-0.25);
  });

  it('executes simultaneous Space+RMB Jump-Jetting, clears 14m Watchtower in Heavy, and handles dry-tank < 5 EN gracefully', () => {
    // 1. Simultaneous Jump-Jet climbs dramatically higher than pure standing jet
    const jumpJetter = makeActor('medium', 0, MAP.BASE_Z);
    const pureJetter = makeActor('medium', 0, MAP.BASE_Z);
    const startY = jumpJetter.pos.y;

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(jumpJetter, { ...IDLE_INPUT, jumpPressed: i === 0, jet: true }, PHYSICS.FIXED_DT);
      stepActorPhysics(pureJetter, { ...IDLE_INPUT, jumpPressed: false, jet: true }, PHYSICS.FIXED_DT);
    }
    expect(jumpJetter.pos.y - startY).toBeGreaterThan((pureJetter.pos.y - startY) + 5.0);

    // 2. Heavy (Juggernaut) Jump-Jetting vertically clears 4.4m flag stand & 14m Watchtower on a single tank
    const heavy = makeActor('heavy', 0, MAP.BASE_Z);
    const heavyStartY = heavy.pos.y;
    let peakClimb = 0;
    for (let i = 0; i < 240; i++) {
      stepActorPhysics(heavy, { ...IDLE_INPUT, jumpPressed: i === 0, jet: true }, PHYSICS.FIXED_DT);
      peakClimb = Math.max(peakClimb, heavy.pos.y - heavyStartY);
    }
    expect(peakClimb).toBeGreaterThan(14.5);

    // 3. Dry-tank Jump-Jet (< 5.0 EN) refuses ignition AND still performs a normal jump
    const dryActor = makeActor('medium', 0, MAP.BASE_Z);
    dryActor.energy = 3.0;
    stepActorPhysics(dryActor, { ...IDLE_INPUT, jumpPressed: true, jet: true }, PHYSICS.FIXED_DT);
    expect(dryActor.jetting).toBe(false);
    expect(dryActor.vel.y).toBeGreaterThan(PHYSICS.JUMP_VELOCITY - 0.5);
  });

  it('enforces MIN_JET_IGNITE_ENERGY = 5.0 ignition hysteresis and sustains down to depletion without sputtering', () => {
    const actor = makeActor('medium', 0, MAP.BASE_Z);
    actor.energy = 4.9;
    stepActorPhysics(actor, { ...IDLE_INPUT, jet: true }, PHYSICS.FIXED_DT);
    expect(actor.jetting).toBe(false);

    // Above threshold: ignites and sustains smoothly even after dropping below 5.0
    actor.energy = 5.5;
    let ticksSustainedBelowFive = 0;
    let ignited = false;
    for (let i = 0; i < 30; i++) {
      stepActorPhysics(actor, { ...IDLE_INPUT, jet: true }, PHYSICS.FIXED_DT);
      if (i === 0) ignited = actor.jetting;
      if (actor.jetting && actor.energy < PHYSICS.MIN_JET_IGNITE_ENERGY) {
        ticksSustainedBelowFive++;
      }
    }
    expect(ignited).toBe(true);
    expect(ticksSustainedBelowFive).toBeGreaterThanOrEqual(5);
    expect(actor.jetting).toBe(false); // depleted and locked out until >= 5.0
  });

  it('enforces zero unpowered mid-air control (AIR_PASSIVE_ACCEL = 0, pure ballistic arc)', () => {
    expect(PHYSICS.AIR_PASSIVE_ACCEL).toBe(0);
    const a = makeActor('medium', 0, 0);
    const b = makeActor('medium', 0, 0);
    a.pos.y = 200;
    b.pos.y = 200;
    a.grounded = false;
    b.grounded = false;
    a.vel = { x: 0, y: 0, z: -20 };
    b.vel = { x: 0, y: 0, z: -20 };

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(a, { ...IDLE_INPUT, forward: 1, right: 1, jet: false }, PHYSICS.FIXED_DT);
      stepActorPhysics(b, IDLE_INPUT, PHYSICS.FIXED_DT);
    }
    expect(a.vel.x).toBeCloseTo(b.vel.x, 6);
    expect(a.vel.z).toBeCloseTo(b.vel.z, 6);
    expect(a.pos.x).toBeCloseTo(b.pos.x, 6);
  });
});

describe('STARCREST-123: Pure Geometric Slope Skiing, Progressive Traction, Steep-Slope Slide & T1 Air Drag', () => {
  it('converts downslope drop cleanly into downhill speed while flat-ground drop yields ZERO horizontal speed inflation', () => {
    // 1. Flat ground drop while buffering ski tap -> 0 horizontal boost
    const flatMap = makeSyntheticPlaneMap(0);
    const flatDrop = makeActor('medium', 0, 0, flatMap);
    flatDrop.pos.y = flatMap.getHeight(0, 0) + 1.0;
    flatDrop.grounded = false;
    flatDrop.vel = { x: 0, y: -20, z: 0 };

    for (let i = 0; i < 10; i++) {
      stepActorPhysics(
        flatDrop,
        { ...IDLE_INPUT, jumpPressed: i === 0 },
        PHYSICS.FIXED_DT,
        EMPTY_COLLIDERS,
        undefined,
        undefined,
        flatMap
      );
    }
    expect(Math.hypot(flatDrop.vel.x, flatDrop.vel.z)).toBeLessThan(0.05);

    // 2. 30-degree downslope drop while buffering ski tap -> converts drop into +Z downhill velocity
    const slopeMap = makeSyntheticPlaneMap(30);
    const slopeDrop = makeActor('medium', 0, 0, slopeMap);
    slopeDrop.pos.y = slopeMap.getHeight(0, 0) + 1.0;
    slopeDrop.grounded = false;
    slopeDrop.vel = { x: 0, y: -20, z: 0 };

    for (let i = 0; i < 10; i++) {
      stepActorPhysics(
        slopeDrop,
        { ...IDLE_INPUT, jumpPressed: i === 0 },
        PHYSICS.FIXED_DT,
        EMPTY_COLLIDERS,
        undefined,
        undefined,
        slopeMap
      );
    }
    expect(slopeDrop.vel.z).toBeGreaterThan(8.5);
  });

  it('blocks flat-ground forward ski acceleration above maxWalkSpeed, handles NaN-safe zero-speed carve & ski-plow braking', () => {
    const flatMap = makeSyntheticPlaneMap(0);
    const med = ARMOR_CLASSES.medium;

    // 1. Rapidly tapping Space + holding W on flat ground never exceeds maxWalkSpeed
    const flatRunner = makeActor('medium', 0, 0, flatMap);
    let peakFlatHoriz = 0;
    for (let i = 0; i < 240; i++) {
      stepActorPhysics(
        flatRunner,
        { ...IDLE_INPUT, forward: 1, jumpPressed: i % 10 === 0 },
        PHYSICS.FIXED_DT,
        EMPTY_COLLIDERS,
        undefined,
        undefined,
        flatMap
      );
      const h = Math.hypot(flatRunner.vel.x, flatRunner.vel.z);
      if (h > peakFlatHoriz) peakFlatHoriz = h;
    }
    expect(peakFlatHoriz).toBeLessThanOrEqual(med.maxWalkSpeed + 0.25);

    // 2. Zero-speed ski carve is NaN-safe and allows low-speed push-off
    const zeroSkier = makeActor('medium', 0, 0, flatMap);
    zeroSkier.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
    zeroSkier.vel = { x: 0, y: 0, z: 0 };
    stepActorPhysics(
      zeroSkier,
      { ...IDLE_INPUT, forward: 1, right: 0 },
      PHYSICS.FIXED_DT,
      EMPTY_COLLIDERS,
      undefined,
      undefined,
      flatMap
    );
    expect(Number.isFinite(zeroSkier.vel.x)).toBe(true);
    expect(Number.isFinite(zeroSkier.vel.z)).toBe(true);
    expect(zeroSkier.vel.z).toBeLessThan(0);

    // 3. High-speed lateral carving rotates without gaining free speed; reverse input brakes cleanly without reversing
    const fastCarver = makeActor('medium', 0, 0, flatMap);
    fastCarver.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
    fastCarver.vel = { x: 0, y: 0, z: -40 };
    for (let i = 0; i < 30; i++) {
      fastCarver.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      stepActorPhysics(
        fastCarver,
        { ...IDLE_INPUT, right: 1 },
        PHYSICS.FIXED_DT,
        EMPTY_COLLIDERS,
        undefined,
        undefined,
        flatMap
      );
    }
    expect(fastCarver.vel.x).toBeGreaterThan(2.0);
    expect(Math.hypot(fastCarver.vel.x, fastCarver.vel.z)).toBeLessThan(40.0);

    const braker = makeActor('medium', 0, 0, flatMap);
    braker.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
    braker.vel = { x: 0, y: 0, z: -20 };
    for (let i = 0; i < 30; i++) {
      braker.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      stepActorPhysics(
        braker,
        { ...IDLE_INPUT, forward: -1 },
        PHYSICS.FIXED_DT,
        EMPTY_COLLIDERS,
        undefined,
        undefined,
        flatMap
      );
    }
    expect(braker.vel.z).toBeGreaterThan(-17.5);
    expect(braker.vel.z).toBeLessThan(0);
  });

  it('applies progressive touchdown ground traction, directional class walk speeds, and steep-slope (>47 deg) sliding', () => {
    const flatMap = makeSyntheticPlaneMap(0);

    // 1. Progressive traction ramp: newly-landed actor (groundContactTimer=0) loses less speed on tick 1 than settled actor
    const freshTouch = makeActor('medium', 0, 0, flatMap);
    const settled = makeActor('medium', 0, 0, flatMap);
    freshTouch.vel = { x: 0, y: 0, z: -30 };
    settled.vel = { x: 0, y: 0, z: -30 };
    freshTouch.groundContactTimer = undefined; // also proves optional undefined field is NaN-safe
    settled.groundContactTimer = PHYSICS.GROUND_TRACTION_RAMP_SEC;

    stepActorPhysics(freshTouch, IDLE_INPUT, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
    stepActorPhysics(settled, IDLE_INPUT, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);

    expect(Number.isFinite(freshTouch.vel.z)).toBe(true);
    expect(Math.abs(freshTouch.vel.z)).toBeGreaterThan(Math.abs(settled.vel.z) + 2.0);
    expect(freshTouch.groundContactTimer).toBeCloseTo(PHYSICS.FIXED_DT, 5);

    // 2. Class & directional walk speeds: Light (11.5) > Med (9.0) > Heavy (6.5); forward > strafe/back
    const lightFwd = makeActor('light', 0, 0, flatMap);
    const medFwd = makeActor('medium', 0, 0, flatMap);
    const medStrafe = makeActor('medium', 0, 0, flatMap);
    const medBack = makeActor('medium', 0, 0, flatMap);
    const heavyFwd = makeActor('heavy', 0, 0, flatMap);

    for (let i = 0; i < 60; i++) {
      stepActorPhysics(lightFwd, { ...IDLE_INPUT, forward: 1 }, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
      stepActorPhysics(medFwd, { ...IDLE_INPUT, forward: 1 }, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
      stepActorPhysics(medStrafe, { ...IDLE_INPUT, right: 1 }, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
      stepActorPhysics(medBack, { ...IDLE_INPUT, forward: -1 }, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
      stepActorPhysics(heavyFwd, { ...IDLE_INPUT, forward: 1 }, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, flatMap);
    }
    const vLight = Math.hypot(lightFwd.vel.x, lightFwd.vel.z);
    const vMed = Math.hypot(medFwd.vel.x, medFwd.vel.z);
    const vMedStrafe = Math.hypot(medStrafe.vel.x, medStrafe.vel.z);
    const vMedBack = Math.hypot(medBack.vel.x, medBack.vel.z);
    const vHeavy = Math.hypot(heavyFwd.vel.x, heavyFwd.vel.z);

    expect(vLight).toBeCloseTo(ARMOR_CLASSES.light.maxWalkSpeed, 1);
    expect(vMed).toBeCloseTo(ARMOR_CLASSES.medium.maxWalkSpeed, 1);
    expect(vHeavy).toBeCloseTo(ARMOR_CLASSES.heavy.maxWalkSpeed, 1);
    expect(vMedStrafe).toBeCloseTo(ARMOR_CLASSES.medium.maxWalkSpeed * ARMOR_CLASSES.medium.backSideWalkMult, 1);
    expect(vMedBack).toBeCloseTo(ARMOR_CLASSES.medium.maxWalkSpeed * ARMOR_CLASSES.medium.backSideWalkMult, 1);

    // 3. Steep slope (53 deg, n.y ~ 0.60 < MAX_WALK_SLOPE_DOT 0.68) causes grounded walker to slide downslope
    const cliffMap = makeSyntheticPlaneMap(53);
    const slider = makeActor('medium', 0, 0, cliffMap);
    slider.groundContactTimer = PHYSICS.GROUND_TRACTION_RAMP_SEC;
    for (let i = 0; i < 45; i++) {
      stepActorPhysics(slider, IDLE_INPUT, PHYSICS.FIXED_DT, EMPTY_COLLIDERS, undefined, undefined, cliffMap);
    }
    expect(slider.vel.z).toBeGreaterThan(3.0);
    expect(slider.pos.z).toBeGreaterThan(1.0);
  });

  it('provides silky T1 linear-dominant air glide, accurate drag estimation, and uncapped Light disc-jump > 110 m/s', () => {
    const lightCls = ARMOR_CLASSES.light;
    const glider = makeActor('light', 0, 0);
    glider.pos.y = 400;
    glider.grounded = false;
    glider.vel = { x: 0, y: 0, z: -60 };

    // 2s cross-valley glide from 60 m/s retains > 85% horizontal speed under T1 linear-dominant drag
    for (let i = 0; i < 120; i++) {
      glider.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
      stepActorPhysics(glider, IDLE_INPUT, PHYSICS.FIXED_DT);
    }
    expect(Math.hypot(glider.vel.x, glider.vel.z)).toBeGreaterThan(51);

    // Uncapped speed ceiling (MAX_HORIZ_SPEED = 160): Light disc-jump from 98 m/s cleanly exceeds 110 m/s
    const speedster = makeActor('light', 0, 0);
    speedster.pos.y = 200;
    speedster.grounded = false;
    speedster.vel = { x: 0, y: 0, z: -98 };
    applyRadialImpulse(
      speedster.pos,
      speedster.vel,
      { x: speedster.pos.x, y: speedster.pos.y, z: speedster.pos.z + 1.0 },
      WEAPONS.discus.splashRadius,
      WEAPONS.discus.knockback,
      lightCls.impulseScale
    );
    stepActorPhysics(speedster, IDLE_INPUT, PHYSICS.FIXED_DT);
    const boostedHoriz = Math.hypot(speedster.vel.x, speedster.vel.z);
    expect(boostedHoriz).toBeGreaterThan(110);
    expect(boostedHoriz).toBeLessThanOrEqual(PHYSICS.MAX_HORIZ_SPEED);

    // estimateAerodynamicDragDecel matches applyAerodynamicDrag closely
    const sample = { x: 0, y: -10, z: -55 };
    const est = estimateAerodynamicDragDecel(
      sample,
      lightCls.airDragCoeff,
      PHYSICS.AIR_DRAG_SKI_TUCK_MULT,
      lightCls.maxSkiSpeed,
      lightCls.airDragLinear
    );
    const actual = applyAerodynamicDrag(
      { ...sample },
      lightCls.airDragCoeff,
      PHYSICS.AIR_DRAG_SKI_TUCK_MULT,
      lightCls.maxSkiSpeed,
      PHYSICS.FIXED_DT,
      lightCls.airDragLinear
    );
    expect(est).toBeCloseTo(actual, 1);
  });
});

describe('STARCREST-124 & STARCREST-125: T1 Bot Climbing, MP Protocol v5 Prediction Parity & README', () => {
  it('enables Heavy bots to Jump-Jet & release WASD vertically onto the elevated 4.4m Flag Stand without stalling', () => {
    const map = DEFAULT_MAP;
    const colliders = createBaseColliders();
    const ctf = createCtfState(map);
    const baseSystems = createBaseSystemsState(map);

    // Place a Heavy bot right next to the enemy Azure Spire elevated flag stand (height +4.4m above plateau)
    const enemyStand = BASES.azure_spire.flagStand;
    const bot = createSingleBot('crimson_talon', 4, undefined, 0, map); // raider (heavy)
    bot.armorClass = 'heavy';
    bot.role = 'capper'; // targets enemy flag stand directly
    bot.maxEnergy = ARMOR_CLASSES.heavy.maxEnergy;
    bot.energy = ARMOR_CLASSES.heavy.maxEnergy;
    bot.pos = { x: enemyStand.x + 8.0, y: map.basePlateauHeight, z: enemyStand.z };
    bot.vel = { x: 0, y: 0, z: 0 };
    bot.grounded = true;

    let sawJumpJetTakeoff = false;
    let sawVerticalHold = false;
    let reachedDeckHeight = false;

    for (let i = 0; i < 180; i++) {
      const inp = computeBotInput(bot, [bot], ctf, PHYSICS.FIXED_DT, baseSystems, null, [], map, { colliders });
      if (bot.grounded && inp.jet && inp.jumpPressed) sawJumpJetTakeoff = true;
      if (inp.jet && bot.pos.y < enemyStand.y - 0.5 && inp.forward === 0 && inp.right === 0) {
        sawVerticalHold = true;
      }
      stepActorPhysics(bot, inp, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      if (bot.pos.y >= enemyStand.y - 0.15) {
        reachedDeckHeight = true;
        break;
      }
    }

    expect(sawJumpJetTakeoff).toBe(true);
    expect(sawVerticalHold).toBe(true);
    expect(reachedDeckHeight).toBe(true);
  });

  it('keeps Protocol v5 snapshot wire format 100% compatible and maintains ClientPredictor reconciliation parity under T1 physics', () => {
    const colliders = createBaseColliders();
    const predictor = new ClientPredictor();
    predictor.setMap(DEFAULT_MAP);

    const clientActor = makeActor('light', 0, MAP.BASE_Z);
    const serverActor = makeActor('light', 0, MAP.BASE_Z);

    // Run 30 ticks of simultaneous Jump-Jet + WASD jet-carving + landing
    const cmds: MoveInput[] = [];
    for (let i = 0; i < 30; i++) {
      const inp: MoveInput = {
        forward: i >= 4 && i < 18 ? 1 : 0,
        right: i >= 10 && i < 22 ? 1 : 0,
        jumpPressed: i === 0 || i === 25,
        jet: i < 20,
        yaw: 0.25,
        pitch: 0,
        fire: false,
      };
      cmds.push(inp);
      predictor.recordAndPredict(clientActor, inp, PHYSICS.FIXED_DT, colliders, i * 16);
      stepActorPhysics(serverActor, inp, PHYSICS.FIXED_DT, colliders);
    }

    // Encode & decode a Protocol v5 snapshot at tick 15 (mid-flight) and reconcile remaining 15 buffered ticks
    const midServer = makeActor('light', 0, MAP.BASE_Z);
    for (let i = 0; i < 15; i++) {
      stepActorPhysics(midServer, cmds[i], PHYSICS.FIXED_DT, colliders);
    }

    const snap: ServerSnapshot = {
      serverTick: 15,
      ackInputSeq: 15,
      matchTimeRemaining: 590,
      matchEnded: false,
      winner: null,
      score: { crimson_talon: 0, azure_spire: 0 },
      rematchCountdownSec: 0,
      actors: [
        {
          slotId: 1,
          controller: 'human',
          pingMs: 20,
          team: midServer.team,
          role: midServer.role,
          armorClass: midServer.armorClass,
          pack: midServer.pack,
          packActive: midServer.packActive,
          packCooldown: midServer.packCooldown,
          beltGrenades: midServer.beltGrenades,
          mines: midServer.mines,
          beacons: midServer.beacons,
          repairKits: midServer.repairKits,
          repairKitActive: false,
          loadoutSlots: midServer.loadoutSlots,
          alive: midServer.alive,
          grounded: midServer.grounded,
          skiing: midServer.skiing,
          jetting: midServer.jetting,
          outOfBounds: midServer.outOfBounds,
          skiChain: midServer.skiChain,
          pos: { ...midServer.pos },
          vel: { ...midServer.vel },
          yaw: midServer.yaw,
          pitch: midServer.pitch,
          health: midServer.health,
          maxHealth: midServer.maxHealth,
          energy: midServer.energy,
          maxEnergy: midServer.maxEnergy,
          weapon: midServer.weapon,
          ammo: { ...midServer.ammo },
          weaponCooldown: midServer.weaponCooldown,
          jumpBufferTimer: midServer.jumpBufferTimer,
          skiPulseTimer: midServer.skiPulseTimer,
          coyoteTimer: midServer.coyoteTimer,
          respawnTimer: midServer.respawnTimer,
          kills: midServer.kills,
          deaths: midServer.deaths,
          caps: midServer.caps,
          vehicleId: null,
          vehicleSeat: -1,
        },
      ],
      flags: {
        crimson_talon: {
          team: 'crimson_talon',
          status: 'AT_BASE',
          pos: { ...BASES.crimson_talon.flagStand },
          vel: { x: 0, y: 0, z: 0 },
          carrierSlotId: -1,
          dropTimer: 0,
        },
        azure_spire: {
          team: 'azure_spire',
          status: 'AT_BASE',
          pos: { ...BASES.azure_spire.flagStand },
          vel: { x: 0, y: 0, z: 0 },
          carrierSlotId: -1,
          dropTimer: 0,
        },
      },
      projectiles: [],
      vehicles: [],
    };

    expect(PROTOCOL_VERSION).toBe(5);
    const decoded = decodeServerSnapshot(encodeServerSnapshot(snap));
    expect(decoded).not.toBeNull();
    expect(decoded!.actors.length).toBe(1);

    const res = predictor.reconcile(clientActor, decoded!.actors[0], 15, colliders);
    expect(res.replayedCount).toBe(15);
    expect(res.errorMeters).toBeLessThan(0.15);
    expect(Math.hypot(clientActor.pos.x - serverActor.pos.x, clientActor.pos.y - serverActor.pos.y, clientActor.pos.z - serverActor.pos.z)).toBeLessThan(0.15);
    expect(classifyBaseZone(clientActor.pos, 'crimson_talon', DEFAULT_MAP)).toBe('outside');
  });

  it('documents v18.0 T1 movement physics in README.md and preserves Tap-to-Ski canon', () => {
    const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8');
    expect(readme).toMatch(/Core Features \(v18\.\d+\)/);
    expect(readme).toContain('Jump-Jet');
    expect(readme).toContain('Tap-to-Ski');
    expect(getNormal(0, MAP.BASE_Z).y).toBeCloseTo(1, 3);
    expect(getHeight(0, MAP.BASE_Z)).toBeCloseTo(MAP.BASE_PLATEAU_HEIGHT, 3);
    expect(CTF.MAX_HEALTH).toBeGreaterThan(0);
  });
});
