import { describe, expect, it } from 'vitest';
import { TURRET_SPECS } from '../baseSystems';
import { BELT_GRENADES, createDefaultAmmo, PHYSICS, WEAPONS } from '../config';
import { DEFAULT_MAP, type MapDefinition } from '../maps';
import type { ActorState, ProjectileState, WorldColliders } from '../types';
import {
  computeMortarBallisticAim,
  stepProjectiles,
  tryFireWeapon,
  tryThrowBeltGrenade,
  updateWeaponCooldowns,
  type WeaponEvent,
} from '../weapons';
import {
  PROTOCOL_VERSION,
  SNAPSHOT_ACTOR_BYTES,
  SNAPSHOT_PROJ_BYTES,
  decodeServerSnapshot,
  encodeServerSnapshot,
} from '../../net/protocol';

function createEmptyColliders(): WorldColliders {
  return { boxes: [], ramps: [], cylinders: [] };
}

function createFlatMap(elevation = 0): MapDefinition {
  return {
    ...DEFAULT_MAP,
    getHeight: () => elevation,
    getNormal: () => ({ x: 0, y: 1, z: 0 }),
  };
}

function createSlopedMap(slopeZ = -0.35, baseY = 40): MapDefinition {
  // Terrain descends along +Z: height(x, z) = baseY + slopeZ * z
  const ny = 1 / Math.hypot(1, slopeZ);
  const nz = -slopeZ * ny; // points slightly +Z (downhill) and +Y (up)
  return {
    ...DEFAULT_MAP,
    getHeight: (_x: number, z: number) => baseY + slopeZ * z,
    getNormal: () => ({ x: 0, y: ny, z: nz }),
  };
}

function makeActor(id: string, team: 'crimson_talon' | 'azure_spire', overrides: Partial<ActorState> = {}): ActorState {
  return {
    id,
    name: id,
    team,
    controller: 'human',
    isPlayer: true,
    role: 'capper',
    armorClass: 'heavy',
    pack: 'energy',
    packActive: false,
    packCooldown: 0,
    beltGrenades: 5,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: ['discus', 'chaingun', 'grenade', 'mortar', 'plasma'],
    pos: { x: 0, y: 0, z: 0 },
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
    energy: 100,
    maxEnergy: 115,
    jetRechargeTimer: 0,
    health: 160,
    maxHealth: 160,
    alive: true,
    respawnTimer: 0,
    weapon: 'grenade',
    weaponCooldown: 0,
    chaingunSpin: 0,
    chaingunBloom: 0,
    ammo: createDefaultAmmo('energy'),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
    ...overrides,
  };
}

describe('STARCREST-174: Authentic 1998 Starsiege: Tribes Weapon Physics & Ballistics', () => {
  describe('1. Grenade Launcher (bounce_fuse, heavy T1 bounce/roll, high lob, direct hit & exact maxAge)', () => {
    it('flat -15 deg shot has controlled low hop (<0.8m), 0.45-0.65 tangential retention, <30m post-bounce travel, settles into rolling, and detonates at firstBounceAge + 2.0s', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('gl_shooter', 'crimson_talon', { weapon: 'grenade', pos: { x: 0, y: 0.4, z: 0 } });

      // Flat -15 deg shot forward along -Z
      const pitch = -15 * (Math.PI / 180);
      const aimDir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
      const projs: ProjectileState[] = [];
      const nextId = { value: 1 };
      const fireEvents: WeaponEvent[] = [];
      const p = tryFireWeapon(shooter, aimDir, projs, nextId, fireEvents, () => 0.5, [shooter], colliders, undefined, undefined, undefined, flatMap);
      expect(p).not.toBeNull();
      expect(p!.bouncesLeft).toBe(24);

      const initialHorizSpeed = Math.hypot(p!.vel.x, p!.vel.z);
      let bounceEvents = 0;
      let firstBounceAge: number | undefined;
      let firstBouncePos: { x: number; z: number } | undefined;
      let firstBounceRetention = 0;
      let maxBounceHeight = 0;
      let everRolled = false;
      let explodedAtAge = -1;
      let explodePos = { x: 0, y: 0, z: 0 };

      for (let tick = 0; tick < 600 && p!.active; tick++) {
        const preBounces = p!.bouncesLeft;
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        for (const ev of evs) {
          if (ev.type === 'bounce') bounceEvents++;
          if (ev.type === 'explode') {
            explodedAtAge = p!.age;
            explodePos = { ...ev.pos };
          }
        }
        if (firstBounceAge === undefined && p!.firstBounceAge !== undefined) {
          firstBounceAge = p!.firstBounceAge;
          firstBouncePos = { x: p!.pos.x, z: p!.pos.z };
          if (p!.bouncesLeft < preBounces) {
            firstBounceRetention = Math.hypot(p!.vel.x, p!.vel.z) / initialHorizSpeed;
          }
        }
        if (firstBounceAge !== undefined) {
          maxBounceHeight = Math.max(maxBounceHeight, p!.pos.y);
        }
        if (p!.rolling) everRolled = true;
      }

      const hardBounces = 24 - p!.bouncesLeft;
      const postBounceTravel = firstBouncePos
        ? Math.hypot(explodePos.x - firstBouncePos.x, explodePos.z - firstBouncePos.z)
        : Infinity;

      expect(hardBounces).toBeGreaterThanOrEqual(1);
      expect(hardBounces).toBeLessThanOrEqual(3);
      expect(maxBounceHeight).toBeLessThan(0.8);
      expect(firstBounceRetention).toBeGreaterThanOrEqual(0.45);
      expect(firstBounceRetention).toBeLessThanOrEqual(0.65);
      expect(everRolled).toBe(true);
      expect(postBounceTravel).toBeLessThan(30);
      expect(bounceEvents).toBeLessThanOrEqual(4);
      expect(firstBounceAge).toBeDefined();
      expect(explodedAtAge).toBeGreaterThan(0);
      expect(Math.abs(explodedAtAge - (firstBounceAge! + 2.0))).toBeLessThanOrEqual(0.1);
    });

    it('high 45-deg Grenade Launcher lob stays airborne past 3.0s, has first-bounce apex <3.5m, and settles on ground before detonating ~2.0s after landing', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('gl_lob', 'crimson_talon', { weapon: 'grenade', pos: { x: 0, y: 0, z: 0 } });
      const pitch = Math.PI / 4;
      const aimDir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, aimDir, projs, { value: 1 }, [], () => 0.5, [shooter], colliders, undefined, undefined, undefined, flatMap)!;

      let activeAt3s = false;
      let firstBounceAge: number | undefined;
      let maxPostBounceY = 0;
      let everRolled = false;
      let explodeAge = -1;
      let explodeY = Infinity;

      for (let tick = 0; tick < 600 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (p.age >= 3.0 && p.age < 3.05 && p.active && p.firstBounceAge === undefined) {
          activeAt3s = true;
        }
        if (firstBounceAge === undefined && p.firstBounceAge !== undefined) {
          firstBounceAge = p.firstBounceAge;
        }
        if (firstBounceAge !== undefined) {
          maxPostBounceY = Math.max(maxPostBounceY, p.pos.y);
        }
        if (p.rolling) everRolled = true;
        const exp = evs.find((e) => e.type === 'explode');
        if (exp && exp.type === 'explode') {
          explodeAge = p.age;
          explodeY = exp.pos.y;
        }
      }

      expect(activeAt3s).toBe(true);
      expect(firstBounceAge).toBeGreaterThan(3.5);
      expect(maxPostBounceY).toBeLessThan(3.5);
      expect(everRolled).toBe(true);
      expect(explodeY).toBeLessThan(0.5);
      expect(explodeAge).toBeGreaterThan(5.5);
      expect(Math.abs(explodeAge - (firstBounceAge! + 2.0))).toBeLessThanOrEqual(0.1);
    });

    it('bounce_fuse landing on exact maxAge tick detonates cleanly with 0 spurious bounce events', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const dt = PHYSICS.FIXED_DT;
      const p: ProjectileState = {
        id: 175,
        weapon: 'grenade',
        ownerId: 'gl_maxage',
        team: 'crimson_talon',
        pos: { x: 0, y: 0.1, z: 0 },
        prevPos: { x: 0, y: 0.1, z: 0 },
        vel: { x: 0, y: -15, z: -10 },
        age: WEAPONS.grenade.maxAge - dt,
        maxAge: WEAPONS.grenade.maxAge,
        bouncesLeft: 24,
        active: true,
      };

      const evs = stepProjectiles([p], [], colliders, dt, undefined, undefined, flatMap);
      expect(p.active).toBe(false);
      expect(evs.filter((e) => e.type === 'bounce')).toHaveLength(0);
      expect(evs.filter((e) => e.type === 'explode')).toHaveLength(1);
    });

    it('direct hit on an enemy actor before bounce detonates immediately', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('gl_s', 'crimson_talon', { weapon: 'grenade', pos: { x: 0, y: 0, z: 0 } });
      const enemy = makeActor('gl_e', 'azure_spire', { pos: { x: 0, y: 0, z: -12 }, health: 160, maxHealth: 160 });
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, { x: 0, y: 0, z: -1 }, projs, { value: 1 }, [], () => 0.5, [shooter, enemy], colliders, undefined, undefined, undefined, flatMap)!;

      let exploded = false;
      for (let tick = 0; tick < 60 && p.active; tick++) {
        const evs = stepProjectiles(projs, [shooter, enemy], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (evs.some((e) => e.type === 'explode')) exploded = true;
      }

      expect(exploded).toBe(true);
      expect(p.firstBounceAge).toBeUndefined();
      expect(p.age).toBeLessThan(0.5);
      expect(enemy.health).toBeLessThan(160);
    });
  });

  describe('2. Fusion Mortar (long-range air flight, unarmed bank/roll-to-arm, direct Air Mail & ledge drop-off)', () => {
    it('long-range 45-deg mortar lob (>200m, ~4.8s flight) stays alive past 3.4s and detonates immediately on first ground impact (age >= 2.0s)', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('m_lob', 'crimson_talon', { weapon: 'mortar', pos: { x: 0, y: 0, z: 0 } });
      const pitch = Math.PI / 4;
      const aimDir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, aimDir, projs, { value: 1 }, [], () => 0.5, [shooter], colliders, undefined, undefined, undefined, flatMap)!;

      let activeAt35s = false;
      let bounceCount = 0;
      let explodePosZ = 0;
      let explodeAge = -1;

      for (let tick = 0; tick < 600 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (p.age >= 3.5 && p.age < 3.55 && p.active) activeAt35s = true;
        bounceCount += evs.filter((e) => e.type === 'bounce').length;
        const exp = evs.find((e) => e.type === 'explode');
        if (exp && exp.type === 'explode') {
          explodePosZ = exp.pos.z;
          explodeAge = p.age;
        }
      }

      expect(activeAt35s).toBe(true);
      expect(bounceCount).toBe(0); // Armed during flight -> immediate detonation on ground impact
      expect(Math.abs(explodePosZ)).toBeGreaterThan(200);
      expect(explodeAge).toBeGreaterThan(4.5);
      expect(explodeAge).toBeLessThan(5.4);
    });

    it('close-range flat -15 deg mortar shot has heavy T1 thud (<0.6m hop, <24m post-bounce travel), settles into rolling, and detonates at age >= 2.0s', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('m_flat', 'crimson_talon', { weapon: 'mortar', pos: { x: 0, y: 0.4, z: 0 } });
      const pitch = -15 * (Math.PI / 180);
      const aimDir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, aimDir, projs, { value: 1 }, [], () => 0.5, [shooter], colliders, undefined, undefined, undefined, flatMap)!;

      let firstBouncePos: { x: number; z: number } | undefined;
      let maxBounceHeight = 0;
      let everRolled = false;
      let explodeAge = -1;
      let explodePos = { x: 0, y: 0, z: 0 };

      for (let tick = 0; tick < 300 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (!firstBouncePos && p.firstBounceAge !== undefined) {
          firstBouncePos = { x: p.pos.x, z: p.pos.z };
        }
        if (firstBouncePos) {
          maxBounceHeight = Math.max(maxBounceHeight, p.pos.y);
        }
        if (p.rolling) everRolled = true;
        const exp = evs.find((e) => e.type === 'explode');
        if (exp && exp.type === 'explode') {
          explodeAge = p.age;
          explodePos = { ...exp.pos };
        }
      }

      const postBounceTravel = firstBouncePos
        ? Math.hypot(explodePos.x - firstBouncePos.x, explodePos.z - firstBouncePos.z)
        : Infinity;

      expect(firstBouncePos).toBeDefined();
      expect(maxBounceHeight).toBeLessThan(0.6);
      expect(postBounceTravel).toBeLessThan(24);
      expect(everRolled).toBe(true);
      expect(explodeAge).toBeGreaterThanOrEqual(2.0 - 0.02);
      expect(explodeAge).toBeLessThanOrEqual(2.15);
    });

    it('close-range wall-to-floor mortar bank shot (<2.0s) rebounds with heavy damping (0.38-0.58 tangential retention), settles into rolling, and detonates at age >= 2.0s', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      // Vertical wall at z = -5 spanning x in [-20, 20], y in [0, 20]
      colliders.boxes.push({
        id: 'bank_wall',
        minX: -20,
        maxX: 20,
        minY: 0,
        maxY: 20,
        minZ: -6,
        maxZ: -5,
      });

      const shooter = makeActor('m_bank', 'crimson_talon', { weapon: 'mortar', pos: { x: 0, y: 0.5, z: 0 } });
      // Aim diagonally into the wall so it rebounds sideways & slightly downward onto flat ground
      const dx = 0.65;
      const dy = -0.05;
      const dz = -0.75;
      const len = Math.hypot(dx, dy, dz);
      const aimDir = { x: dx / len, y: dy / len, z: dz / len };
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, aimDir, projs, { value: 1 }, [], () => 0.5, [shooter], colliders, undefined, undefined, undefined, flatMap)!;

      let floorSkipRetention = 0;
      let sawWallBounce = false;
      let everRolled = false;
      let explodeAge = -1;

      for (let tick = 0; tick < 300 && p.active; tick++) {
        const preHoriz = Math.hypot(p.vel.x, p.vel.z);
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        for (const ev of evs) {
          if (ev.type === 'bounce') {
            if (!sawWallBounce && ev.normal && Math.abs(ev.normal.z) > 0.5) {
              sawWallBounce = true;
            } else if (sawWallBounce && floorSkipRetention === 0 && ev.normal && ev.normal.y > 0.8) {
              floorSkipRetention = Math.hypot(p.vel.x, p.vel.z) / Math.max(1e-6, preHoriz);
            }
          }
          if (ev.type === 'explode') explodeAge = p.age;
        }
        if (p.rolling) everRolled = true;
      }

      const totalBounces = 24 - p.bouncesLeft;
      expect(sawWallBounce).toBe(true);
      expect(totalBounces).toBeGreaterThanOrEqual(2);
      expect(floorSkipRetention).toBeGreaterThanOrEqual(0.38);
      expect(floorSkipRetention).toBeLessThanOrEqual(0.58); // ~48% heavy mortar tangential retention
      expect(everRolled).toBe(true);
      expect(explodeAge).toBeGreaterThanOrEqual(2.0 - 0.02);
      expect(explodeAge).toBeLessThanOrEqual(2.15);
    });

    it('direct hit on enemy actor while mortar is unarmed (age < 2.0s) detonates immediately', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('m_s', 'crimson_talon', { weapon: 'mortar', pos: { x: 0, y: 0, z: 0 } });
      const enemy = makeActor('m_e', 'azure_spire', { pos: { x: 0, y: 0, z: -15 }, health: 160, maxHealth: 160 });
      const projs: ProjectileState[] = [];
      const p = tryFireWeapon(shooter, { x: 0, y: 0, z: -1 }, projs, { value: 1 }, [], () => 0.5, [shooter, enemy], colliders, undefined, undefined, undefined, flatMap)!;

      let exploded = false;
      for (let tick = 0; tick < 60 && p.active; tick++) {
        const evs = stepProjectiles(projs, [shooter, enemy], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (evs.some((e) => e.type === 'explode')) exploded = true;
      }

      expect(exploded).toBe(true);
      expect(p.age).toBeLessThan(0.6);
      expect(enemy.alive).toBe(false); // 165 direct damage kills 160 HP heavy
    });

    it('clears rolling state when an unarmed mortar rolls off an elevated balcony ledge so it does not explode mid-air at 2.0s', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      // Elevated platform at y = 30, z in [-5, 5]
      colliders.boxes.push({
        id: 'balcony',
        minX: -10,
        maxX: 10,
        minY: 28,
        maxY: 30,
        minZ: -5,
        maxZ: 5,
      });

      // Rolling unarmed mortar approaching ledge at z = -5 moving at -8 m/s
      const p: ProjectileState = {
        id: 77,
        weapon: 'mortar',
        ownerId: 'm_ledge',
        team: 'crimson_talon',
        pos: { x: 0, y: 30.02, z: -3.5 },
        prevPos: { x: 0, y: 30.02, z: -3.5 },
        vel: { x: 0, y: 0, z: -8 },
        age: 1.4,
        maxAge: WEAPONS.mortar.maxAge,
        bouncesLeft: 24,
        rolling: true,
        active: true,
      };
      const projs = [p];

      let clearedRollingInAir = false;
      let alivePastArmingInAir = false;
      let explodeY = -1;

      for (let tick = 0; tick < 300 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (p.pos.z < -5.2 && p.pos.y > 5 && !p.rolling) {
          clearedRollingInAir = true;
        }
        if (p.age >= 2.05 && p.pos.y > 5 && p.active) {
          alivePastArmingInAir = true;
        }
        const exp = evs.find((e) => e.type === 'explode');
        if (exp && exp.type === 'explode') {
          explodeY = exp.pos.y;
        }
      }

      expect(clearedRollingInAir).toBe(true);
      expect(alivePastArmingInAir).toBe(true);
      expect(explodeY).toBeLessThan(1.0); // Exploded on ground impact below, NOT mid-air!
    });
  });

  describe('3. Downhill Slope & Static Floor Rolling', () => {
    it('grenade settled on a sloped terrain rolls smoothly downhill without tunneling or bounce-event spam', () => {
      const slopedMap = createSlopedMap(-0.35, 50); // descends along +Z
      const colliders = createEmptyColliders();
      const startY = slopedMap.getHeight(0, 0) + 0.05;
      const p: ProjectileState = {
        id: 88,
        weapon: 'grenade',
        ownerId: 'slope_s',
        team: 'crimson_talon',
        pos: { x: 0, y: startY, z: 0 },
        prevPos: { x: 0, y: startY, z: 0 },
        vel: { x: 0, y: -0.5, z: 1.0 },
        age: 0.1,
        maxAge: WEAPONS.grenade.maxAge,
        bouncesLeft: 24,
        active: true,
      };
      const projs = [p];
      let bounceEvents = 0;
      let rollingTicks = 0;
      let tunneled = false;

      for (let tick = 0; tick < 200 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, slopedMap);
        bounceEvents += evs.filter((e) => e.type === 'bounce').length;
        if (p.rolling) rollingTicks++;
        const gy = slopedMap.getHeight(p.pos.x, p.pos.z);
        if (p.pos.y < gy - 0.05) tunneled = true;
      }

      expect(tunneled).toBe(false);
      expect(rollingTicks).toBeGreaterThan(60);
      expect(bounceEvents).toBe(0);
      expect(p.pos.z).toBeGreaterThan(2.5); // Accelerated smoothly downhill along +Z despite heavier rolling drag
    });

    it('glides smoothly on a flat static box floor collider without 20Hz micro-sawtooth and stops cleanly below 0.15 m/s', () => {
      const flatMap = createFlatMap(-20);
      const colliders = createEmptyColliders();
      colliders.boxes.push({
        id: 'flat_deck',
        minX: -50,
        maxX: 50,
        minY: 8,
        maxY: 10,
        minZ: -50,
        maxZ: 50,
      });

      const p: ProjectileState = {
        id: 89,
        weapon: 'grenade',
        ownerId: 'deck_s',
        team: 'crimson_talon',
        pos: { x: 0, y: 10.02, z: 0 },
        prevPos: { x: 0, y: 10.02, z: 0 },
        vel: { x: 0, y: 0, z: -1.5 },
        age: 0.1,
        maxAge: WEAPONS.grenade.maxAge,
        bouncesLeft: 24,
        rolling: true,
        firstBounceAge: 0.1,
        active: true,
      };
      const projs = [p];
      let bounceEvents = 0;
      let maxVerticalDev = 0;
      let reachedRest = false;

      for (let tick = 0; tick < 115 && p.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        bounceEvents += evs.filter((e) => e.type === 'bounce').length;
        maxVerticalDev = Math.max(maxVerticalDev, Math.abs(p.pos.y - 10.02));
        if (Math.hypot(p.vel.x, p.vel.y, p.vel.z) === 0) reachedRest = true;
      }

      expect(bounceEvents).toBe(0);
      expect(maxVerticalDev).toBeLessThan(0.01); // Smoothly glued to deck, zero sawtooth!
      expect(reachedRest).toBe(true);
    });
  });

  describe('4. Belt Grenades (Frag & Impulse Nitron) & Outpost Mortar Turret', () => {
    it('both Belt Frag (2.0s) and Belt Impulse Nitron (1.5s) on flat -15 deg throw have controlled low hop (<0.6m), <18m post-impact skid, and exact timed_fuse', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();

      expect(BELT_GRENADES.frag.gravity).toBe(PHYSICS.GRAVITY);
      expect(BELT_GRENADES.frag.fuseSec).toBe(2.0);
      expect(BELT_GRENADES.frag.bounces).toBe(24);
      expect(BELT_GRENADES.frag.restitution).toBe(0.28);
      expect(BELT_GRENADES.frag.bounceFriction).toBe(0.42);
      expect(BELT_GRENADES.frag.rollingFriction).toBe(2.5);
      expect(BELT_GRENADES.impulse.gravity).toBe(PHYSICS.GRAVITY);
      expect(BELT_GRENADES.impulse.fuseSec).toBe(1.5);
      expect(BELT_GRENADES.impulse.bounces).toBe(24);
      expect(BELT_GRENADES.impulse.restitution).toBe(0.22);
      expect(BELT_GRENADES.impulse.bounceFriction).toBe(0.48);
      expect(BELT_GRENADES.impulse.rollingFriction).toBe(2.8);

      for (const armorClass of ['light', 'medium'] as const) {
        const expectedFuse = armorClass === 'light' ? 1.5 : 2.0;
        const thrower = makeActor(`belt_${armorClass}`, 'crimson_talon', {
          armorClass,
          pos: { x: 0, y: 0.4, z: 0 },
          beltGrenades: 3,
        });
        const pitch = -15 * (Math.PI / 180);
        const aimDir = { x: 0, y: Math.sin(pitch), z: -Math.cos(pitch) };
        const projs: ProjectileState[] = [];
        const p = tryThrowBeltGrenade(thrower, aimDir, projs, { value: 1 }, [])!;
        expect(p).not.toBeNull();

        let firstBouncePos: { x: number; z: number } | undefined;
        let maxBounceH = 0;
        let everRolled = false;
        let explodeAge = -1;
        let explodePos = { x: 0, y: 0, z: 0 };

        for (let tick = 0; tick < 200 && p.active; tick++) {
          const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
          if (!firstBouncePos && p.firstBounceAge !== undefined) {
            firstBouncePos = { x: p.pos.x, z: p.pos.z };
          }
          if (firstBouncePos) {
            maxBounceH = Math.max(maxBounceH, p.pos.y);
          }
          if (p.rolling) everRolled = true;
          const exp = evs.find((e) => e.type === 'explode');
          if (exp && exp.type === 'explode') {
            explodeAge = p.age;
            explodePos = { ...exp.pos };
          }
        }

        const bounces = 24 - p.bouncesLeft;
        const postImpactSkid = firstBouncePos
          ? Math.hypot(explodePos.x - firstBouncePos.x, explodePos.z - firstBouncePos.z)
          : Infinity;

        expect(bounces).toBeGreaterThanOrEqual(1);
        expect(bounces).toBeLessThanOrEqual(2);
        expect(maxBounceH).toBeLessThan(0.6);
        expect(postImpactSkid).toBeLessThan(18);
        expect(everRolled).toBe(true);
        expect(Math.abs(explodeAge - expectedFuse)).toBeLessThanOrEqual(0.05);
      }
    });

    it('Outpost Mortar Turret matches heavy T1 mortar specs (64 m/s, g=20, 16 bounces, rest=0.20, 1.5s arming, 7.5s maxAge)', () => {
      expect(TURRET_SPECS.mortar.speed).toBe(64);
      expect(TURRET_SPECS.mortar.gravity).toBe(PHYSICS.GRAVITY);
      expect(TURRET_SPECS.mortar.bounces).toBe(16);
      expect(TURRET_SPECS.mortar.restitution).toBe(0.2);
      expect(TURRET_SPECS.mortar.armTimeSec).toBe(1.5);
      expect(TURRET_SPECS.mortar.bounceFriction).toBe(0.52);
      expect(TURRET_SPECS.mortar.rollingFriction).toBe(3.2);
      expect(TURRET_SPECS.mortar.maxAge).toBe(7.5);

      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shell: ProjectileState = {
        id: 95,
        weapon: 'mortar',
        fromTurret: true,
        turretKind: 'mortar',
        turretDamage: TURRET_SPECS.mortar.directDamage,
        turretSplashMin: TURRET_SPECS.mortar.splashDamageMin,
        turretSplashRadius: TURRET_SPECS.mortar.splashRadius,
        turretGravity: TURRET_SPECS.mortar.gravity,
        turretRestitution: TURRET_SPECS.mortar.restitution,
        turretArmTimeSec: TURRET_SPECS.mortar.armTimeSec,
        turretBounceFriction: TURRET_SPECS.mortar.bounceFriction,
        turretRollingFriction: TURRET_SPECS.mortar.rollingFriction,
        ownerId: 'turret_0',
        team: 'crimson_talon',
        pos: { x: 0, y: 2.0, z: 0 },
        prevPos: { x: 0, y: 2.0, z: 0 },
        vel: { x: 0, y: -12, z: -25 },
        age: 0,
        maxAge: TURRET_SPECS.mortar.maxAge,
        bouncesLeft: TURRET_SPECS.mortar.bounces,
        active: true,
      };
      const projs = [shell];
      let everRolled = false;
      let explodeAge = -1;
      for (let tick = 0; tick < 200 && shell.active; tick++) {
        const evs = stepProjectiles(projs, [], colliders, PHYSICS.FIXED_DT, undefined, undefined, flatMap);
        if (shell.rolling) everRolled = true;
        if (evs.some((e) => e.type === 'explode')) explodeAge = shell.age;
      }

      expect(16 - shell.bouncesLeft).toBeGreaterThanOrEqual(1);
      expect(everRolled).toBe(true);
      expect(explodeAge).toBeGreaterThanOrEqual(1.48);
      expect(explodeAge).toBeLessThanOrEqual(1.65);
    });
  });

  describe('5. Full 9-Weapon Parity, Chaingun Progressive Bloom, 280m Mortar HUD Arc & Protocol v5 Safety', () => {
    it('enforces exact 1998 T1 arsenal matrix across all weapons', () => {
      // Grenade Launcher & Fusion Mortar heavy T1 elasticity/friction (STARCREST-175)
      expect(WEAPONS.grenade.restitution).toBe(0.28);
      expect(WEAPONS.grenade.bounceFriction).toBe(0.45);
      expect(WEAPONS.grenade.rollingFriction).toBe(2.6);
      expect(WEAPONS.mortar.restitution).toBe(0.2);
      expect(WEAPONS.mortar.bounceFriction).toBe(0.52);
      expect(WEAPONS.mortar.rollingFriction).toBe(3.2);

      // Discus
      expect(WEAPONS.discus.cooldown).toBe(1.0);
      expect(WEAPONS.discus.muzzleSpeed).toBe(85);
      expect(WEAPONS.discus.splashRadius).toBe(8.0);
      expect(WEAPONS.discus.knockback).toBe(25);
      expect(WEAPONS.discus.maxAge).toBe(5.0);

      // Chaingun
      expect(WEAPONS.chaingun.muzzleSpeed).toBe(280);
      expect(WEAPONS.chaingun.gravity).toBe(0);
      expect(WEAPONS.chaingun.cooldown).toBe(0.08);
      expect(WEAPONS.chaingun.spinUp).toBe(0.22);
      expect(WEAPONS.chaingun.spreadRad).toBe(0.008);
      expect(WEAPONS.chaingun.spreadMaxRad).toBe(0.028);
      expect(WEAPONS.chaingun.directDamage).toBe(10);
      expect(WEAPONS.chaingun.maxAmmo).toBe(150);

      // Plasma (strictly slower than Discus, 0 spread, 36 maxAmmo preserved)
      expect(WEAPONS.plasma.muzzleSpeed).toBe(70);
      expect(WEAPONS.plasma.muzzleSpeed).toBeLessThan(WEAPONS.discus.muzzleSpeed);
      expect(WEAPONS.plasma.spreadRad).toBe(0);
      expect(WEAPONS.plasma.cooldown).toBe(0.56);
      expect(WEAPONS.plasma.directDamage).toBe(56);
      expect(WEAPONS.plasma.splashRadius).toBe(5.0);
      expect(WEAPONS.plasma.maxAmmo).toBe(36);
      expect(WEAPONS.plasma.bypassesShield).toBeFalsy();

      // Blaster
      expect(WEAPONS.blaster.muzzleSpeed).toBe(150);
      expect(WEAPONS.blaster.spreadRad).toBe(0);
      expect(WEAPONS.blaster.cooldown).toBe(0.22);
      expect(WEAPONS.blaster.bounces).toBe(3);
      expect(WEAPONS.blaster.restitution).toBe(1.0);
      expect(WEAPONS.blaster.bounceFriction).toBe(0);

      // Rail Laser
      expect(WEAPONS.laser.cooldown).toBe(1.25);
      expect(WEAPONS.laser.maxRange).toBe(550);
      expect(WEAPONS.laser.maxAmmo).toBe(0);
      expect(WEAPONS.laser.drainsAllEnergy).toBe(true);
      expect(WEAPONS.laser.requiresPack).toBe('energy');
    });

    it('Chaingun progressive full-auto bloom ramps 0 -> 1.0 over 10 shots, widens spread vs shot #1, and resets after 0.6s pause', () => {
      const flatMap = createFlatMap(0);
      const colliders = createEmptyColliders();
      const shooter = makeActor('cg_s', 'crimson_talon', {
        weapon: 'chaingun',
        chaingunSpin: WEAPONS.chaingun.spinUp,
        chaingunBloom: 0,
      });

      const aimDir = { x: 0, y: 0, z: -1 };
      const projs: ProjectileState[] = [];
      const nextId = { value: 1 };
      const deviations: number[] = [];

      // Deterministic extreme RNG (1.0 -> +effectiveSpread on every axis) to measure cone width directly
      for (let shot = 0; shot < 10; shot++) {
        shooter.weaponCooldown = 0;
        const p = tryFireWeapon(shooter, aimDir, projs, nextId, [], () => 1.0, [shooter], colliders, undefined, undefined, undefined, flatMap)!;
        expect(p).not.toBeNull();
        const speed = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        const cosAng = Math.max(-1, Math.min(1, -p.vel.z / speed));
        deviations.push(Math.acos(cosAng));
      }

      expect(shooter.chaingunBloom).toBeCloseTo(1.0, 5);
      expect(deviations[9]).toBeGreaterThan(deviations[0] * 2.5);

      // Pause firing for 0.6s -> bloom decays back to 0 (0.6 * 1.8 = 1.08 >= 1.0)
      for (let i = 0; i < 36; i++) {
        updateWeaponCooldowns(shooter, false, PHYSICS.FIXED_DT);
      }
      expect(shooter.chaingunBloom).toBe(0);
    });

    it('computeMortarBallisticAim solves a 250m elevated mortar shot using default maxRange = 280', () => {
      const origin = { x: 0, y: 65, z: 0 };
      const target = { x: 0, y: 20, z: -250 };
      const sol = computeMortarBallisticAim(origin, target, WEAPONS.mortar.muzzleSpeed, WEAPONS.mortar.gravity);
      expect(sol).not.toBeNull();
      expect(sol!.inRange).toBe(true);
      const t = sol!.timeOfFlight;
      const vx = -Math.sin(sol!.yawRad) * Math.cos(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
      const vy = Math.sin(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
      const vz = -Math.cos(sol!.yawRad) * Math.cos(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
      expect(origin.x + vx * t).toBeCloseTo(target.x, 1);
      expect(origin.y + vy * t - 0.5 * WEAPONS.mortar.gravity * t * t).toBeCloseTo(target.y, 1);
      expect(origin.z + vz * t).toBeCloseTo(target.z, 1);
    });

    it('preserves Protocol v5 binary layout and encodes 90 m/s skier Chaingun tracer (325 m/s) without int16 clipping', () => {
      expect(PROTOCOL_VERSION).toBe(5);
      expect(SNAPSHOT_ACTOR_BYTES).toBe(60);
      expect(SNAPSHOT_PROJ_BYTES).toBe(30);

      const buf = encodeServerSnapshot({
        serverTick: 100,
        ackInputSeq: 50,
        matchTimeRemaining: 500,
        matchEnded: false,
        winner: null,
        score: { crimson_talon: 0, azure_spire: 0 },
        rematchCountdownSec: 0,
        actors: [],
        flags: {
          crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
          azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
        },
        projectiles: [
          {
            id: 42,
            weapon: 'chaingun',
            ownerSlotId: 0,
            team: 'crimson_talon',
            bouncesLeft: 24,
            pos: { x: 10, y: 20, z: -30 },
            vel: { x: 0, y: 0, z: -(WEAPONS.chaingun.muzzleSpeed + 90 * WEAPONS.chaingun.inheritance) }, // -325 m/s
            age: 8.5,
          },
        ],
      });
      const decoded = decodeServerSnapshot(buf);
      expect(decoded).not.toBeNull();
      expect(decoded!.projectiles).toHaveLength(1);
      expect(decoded!.projectiles[0].vel.z).toBeCloseTo(-325, 1);
      expect(decoded!.projectiles[0].bouncesLeft).toBe(24);
      expect(decoded!.projectiles[0].age).toBeCloseTo(8.5, 2);
    });
  });
});
