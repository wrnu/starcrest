import { describe, expect, it } from 'vitest';
import { createBaseSystemsState, stepBaseSystems } from '../baseSystems';
import { computeBotInput, createSingleBot } from '../bots';
import { ARMOR_CLASSES, BASES, createDefaultAmmo, PHYSICS } from '../config';
import { createCtfState, stepDroppedFlagPhysics } from '../ctf';
import {
  findDeploySurface,
  stepMines,
  tryPlaceBeacon,
  tryThrowMine,
} from '../deployables';
import { DEFAULT_MAP, MAP_ORDER, MAPS } from '../maps';
import {
  createPhysicsStepResult,
  getAltitudeAboveSupport,
  sampleSupportSurface,
  stepActorPhysics,
} from '../physics';
import { getMapScenery, SKI_RUN_BEACONS } from '../scenery';
import { MatchSimulation } from '../sim';
import { forEachNearbyCylinder } from '../spatialGrid';
import { getSurfaceType } from '../surface';
import type {
  ActorState,
  BeaconState,
  CylinderCollider,
  MineState,
  MoveInput,
  PlayerCommand,
  ProjectileState,
  Vec3,
  WorldColliders,
} from '../types';
import { stepVehiclePhysics, VEHICLE_CONFIGS, type VehicleState } from '../vehicles';
import {
  hasBlastLineOfSight,
  segmentCylinderHit,
  segmentSingleCylinderHit,
  segmentSolidHit,
  stepProjectiles,
  tryFireWeapon,
  type WeaponEvent,
} from '../weapons';
import { ClientPredictor } from '../../net/prediction';
import { decodeServerSnapshot, encodeServerSnapshot, PROTOCOL_VERSION, type ServerSnapshot } from '../../net/protocol';

function makeActor(overrides: Partial<ActorState> = {}): ActorState {
  const cls = ARMOR_CLASSES.medium;
  return {
    id: 'p1',
    name: 'TestTrooper',
    team: 'crimson_talon',
    controller: 'human',
    isPlayer: true,
    role: 'capper',
    armorClass: 'medium',
    pack: 'energy',
    loadoutSlots: ['discus', 'chaingun', 'laser', 'blaster'],
    pos: { x: 0, y: 20, z: 0 },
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
    groundContactTimer: PHYSICS.GROUND_TRACTION_RAMP_SEC,
    health: cls.maxHealth,
    maxHealth: cls.maxHealth,
    energy: cls.maxEnergy,
    maxEnergy: cls.maxEnergy,
    jetRechargeTimer: 0,
    packActive: false,
    packCooldown: 0,
    beltGrenades: 4,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    vehicleId: null,
    vehicleSeat: -1,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: createDefaultAmmo('energy'),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botWaypointIndex: 0,
    botTimer: 0,
    ...overrides,
  };
}

function idleInput(overrides: Partial<MoveInput> = {}): MoveInput {
  return {
    forward: 0,
    right: 0,
    jumpPressed: false,
    jet: false,
    yaw: 0,
    pitch: 0,
    fire: false,
    ...overrides,
  };
}

function makeVehicle(overrides: Partial<VehicleState> = {}): VehicleState {
  const cfg = VEHICLE_CONFIGS.scout;
  return {
    id: 1,
    kind: 'scout',
    team: 'crimson_talon',
    pos: { x: 0, y: 22, z: 460 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    roll: 0,
    health: cfg.maxHealth,
    maxHealth: cfg.maxHealth,
    energy: cfg.maxEnergy,
    maxEnergy: cfg.maxEnergy,
    pilotId: 'p1',
    passengerIds: [],
    weaponCooldown: 0,
    abandonTimer: 0,
    active: true,
    ...overrides,
  };
}

describe('Starcrest v18.1 — Solid World Props & Environmental Collision (STARCREST-126..129)', () => {
  it('populates deterministic scenery layouts & synced CylinderColliders across all 4 maps', () => {
    const expectedPines: Record<string, number> = {
      mistfall_valley: 180,
      skybridge_canyon: 63,
      sunscorch_basin: 0,
      starfall_caldera: 0,
    };

    for (const mapId of MAP_ORDER) {
      const map = MAPS[mapId];
      const layoutA = getMapScenery(map);
      const layoutB = getMapScenery(map);
      expect(layoutA).toBe(layoutB); // WeakMap cached
      expect(layoutA.pines.length).toBe(expectedPines[mapId]);
      expect(layoutA.rocks.length).toBeGreaterThanOrEqual(220);
      expect(layoutA.beacons.length).toBe(SKI_RUN_BEACONS.length);

      const cols = map.createColliders();
      const cyls = cols.cylinders ?? [];
      expect(cyls.length).toBe(
        layoutA.pines.length * 2 + layoutA.rocks.length + layoutA.beacons.length
      );

      // Verify finite geometry & under-canopy head clearance > PLAYER_HEIGHT
      for (const c of cyls) {
        expect(Number.isFinite(c.x)).toBe(true);
        expect(Number.isFinite(c.z)).toBe(true);
        expect(c.radius).toBeGreaterThan(0);
        expect(c.maxY).toBeGreaterThan(c.minY);
        if (c.kind === 'tree_canopy') {
          const groundY = map.getHeight(c.x, c.z);
          expect(c.minY - groundY).toBeGreaterThanOrEqual(2.14);
          expect(c.minY - groundY).toBeGreaterThan(PHYSICS.PLAYER_HEIGHT);
        }
      }
    }
  });

  it('keeps Ski Time-Trial gates, CnH control points, bot routes, spawns & beacons clear of rock/tree overlaps across all 4 maps', () => {
    for (const mapId of MAP_ORDER) {
      const map = MAPS[mapId];
      const layout = getMapScenery(map);
      const cyls = (map.createColliders().cylinders ?? []).filter((c) => c.kind !== 'beacon');

      for (const gate of map.skiGates) {
        for (const c of cyls) {
          const edgeDist = Math.hypot(c.x - gate.pos.x, c.z - gate.pos.z) - c.radius;
          expect(edgeDist, `${mapId} ${c.id} vs skiGate ${gate.index}`).toBeGreaterThan(gate.radius);
        }
      }

      for (const cp of map.controlPoints) {
        for (const c of cyls) {
          const edgeDist = Math.hypot(c.x - cp.pos.x, c.z - cp.pos.z) - c.radius;
          expect(edgeDist, `${mapId} ${c.id} vs CP ${cp.id}`).toBeGreaterThan(cp.captureRadius);
        }
      }

      const waypoints = [
        ...(map.botRoutes?.westCapper ?? []),
        ...(map.botRoutes?.eastCapper ?? []),
      ];
      for (const wp of waypoints) {
        for (const c of cyls) {
          const edgeDist = Math.hypot(c.x - wp.x, c.z - wp.z) - c.radius;
          expect(edgeDist, `${mapId} ${c.id} vs bot waypoint`).toBeGreaterThan(6.0);
        }
      }

      const spawns = [
        ...map.bases.crimson_talon.spawns,
        ...map.bases.azure_spire.spawns,
        map.midfieldStation,
        map.timeTrialStart.pos,
      ];
      for (const sp of spawns) {
        for (const c of cyls) {
          const edgeDist = Math.hypot(c.x - sp.x, c.z - sp.z) - c.radius;
          expect(edgeDist, `${mapId} ${c.id} vs spawn`).toBeGreaterThan(10.0);
        }
      }

      for (const b of layout.beacons) {
        for (const r of layout.rocks) {
          expect(Math.hypot(r.x - b.x, r.z - b.z)).toBeGreaterThanOrEqual(8 - 1e-4);
        }
        for (const p of layout.pines) {
          expect(Math.hypot(p.x - b.x, p.z - b.z)).toBeGreaterThanOrEqual(8 - 1e-4);
        }
      }
    }
  });

  it('closes Vehicle Pad pedestal & Skybridge pier footing/cross-tie collider gaps and resets groundContactTimer on respawn', () => {
    for (const mapId of MAP_ORDER) {
      const cols = MAPS[mapId].createColliders();
      expect(cols.boxes.some((b) => b.id === 'crimson_talon_vehicle_pad_pedestal')).toBe(true);
      expect(cols.boxes.some((b) => b.id === 'azure_spire_vehicle_pad_pedestal')).toBe(true);
    }

    // Walking straight into Crimson Vehicle Pad pedestal on Mistfall must be blocked
    const mistCols = MAPS.mistfall_valley.createColliders();
    const ped = mistCols.boxes.find((b) => b.id === 'crimson_talon_vehicle_pad_pedestal')!;
    const walker = makeActor({
      pos: { x: ped.minX - 1.2, y: ped.minY, z: (ped.minZ + ped.maxZ) * 0.5 },
      yaw: -Math.PI * 0.5, // faces +X
    });
    for (let i = 0; i < 45; i++) {
      stepActorPhysics(
        walker,
        idleInput({ forward: 1, yaw: -Math.PI * 0.5 }),
        PHYSICS.FIXED_DT,
        mistCols,
        undefined,
        undefined,
        MAPS.mistfall_valley
      );
    }
    expect(walker.pos.x).toBeLessThanOrEqual(ped.minX - PHYSICS.PLAYER_RADIUS + 0.02);

    // Skybridge footings & cross-ties exist and leave |x| < 5.0 underpass open
    const skyCols = MAPS.skybridge_canyon.createColliders();
    for (let i = 0; i < 4; i++) {
      const fw = skyCols.boxes.find((b) => b.id === `skybridge_footing_w_${i}`)!;
      const fe = skyCols.boxes.find((b) => b.id === `skybridge_footing_e_${i}`)!;
      const ct = skyCols.boxes.find((b) => b.id === `skybridge_crosstie_${i}`)!;
      expect(fw).toBeDefined();
      expect(fe).toBeDefined();
      expect(ct).toBeDefined();
      expect(fw.maxX).toBeLessThanOrEqual(-5.0);
      expect(fe.minX).toBeGreaterThanOrEqual(5.0);
      expect(ct.minY).toBeGreaterThan(20.0);
    }
    expect(segmentSolidHit({ x: 0, y: 4, z: -50 }, { x: 0, y: 4, z: 50 }, skyCols)).toBeNull();
    expect(segmentSolidHit({ x: -8.0, y: 2.0, z: -48 }, { x: -8.0, y: 2.0, z: -40 }, skyCols)).not.toBeNull();
    expect(segmentSolidHit({ x: 0, y: 23.0, z: -48 }, { x: 0, y: 23.0, z: -40 }, skyCols)).not.toBeNull();

    // Reviewer v18.0 P2: respawnActor resets groundContactTimer cleanly
    const sim = new MatchSimulation({ seed: 42, teamSize: 1, botBackfill: false });
    const h = sim.addHumanPlayer('p1', 'Hero', 'crimson_talon');
    h.groundContactTimer = 0;
    sim.respawnActor(h);
    expect(h.groundContactTimer).toBe(PHYSICS.GROUND_TRACTION_RAMP_SEC);
  });

  it('matches brute-force ray-cylinder hits 100% across 1,000 random rays via 2D spatial hash grid & deduplicates wide mesas', () => {
    const mistCols = MAPS.mistfall_valley.createColliders();
    const cyls = mistCols.cylinders!;
    let seed = 1337;
    const rng = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    let hitsChecked = 0;
    for (let i = 0; i < 1000; i++) {
      let a: Vec3;
      let b: Vec3;
      if (i % 2 === 0) {
        const target = cyls[i % cyls.length];
        const ang = rng() * Math.PI * 2;
        const dist = 5 + rng() * 140;
        const yMid = (target.minY + target.maxY) * 0.5;
        a = {
          x: target.x + Math.cos(ang) * dist,
          y: yMid + (rng() - 0.5) * 16,
          z: target.z + Math.sin(ang) * dist,
        };
        b = {
          x: target.x - Math.cos(ang) * 20 + (rng() - 0.5) * 4,
          y: yMid + (rng() - 0.5) * 12,
          z: target.z - Math.sin(ang) * 20 + (rng() - 0.5) * 4,
        };
      } else {
        a = { x: (rng() * 2 - 1) * 520, y: rng() * 45, z: (rng() * 2 - 1) * 520 };
        b = { x: (rng() * 2 - 1) * 520, y: rng() * 45, z: (rng() * 2 - 1) * 520 };
      }

      const gridHit = segmentCylinderHit(a, b, mistCols);
      let bruteHit: ReturnType<typeof segmentSingleCylinderHit> = null;
      for (let j = 0; j < cyls.length; j++) {
        const h = segmentSingleCylinderHit(a, b, cyls[j]);
        if (h && (!bruteHit || h.t < bruteHit.t)) bruteHit = h;
      }

      if (bruteHit === null) {
        expect(gridHit).toBeNull();
      } else {
        hitsChecked++;
        expect(gridHit).not.toBeNull();
        expect(Math.abs(gridHit!.t - bruteHit.t)).toBeLessThan(1e-6);
      }
    }
    expect(hitsChecked).toBeGreaterThan(250);

    // Wide Sunscorch mesa spanning multiple 32m cells is visited at most once per query
    const sunCols = MAPS.sunscorch_basin.createColliders();
    const wideMesa = sunCols.cylinders!.reduce((a, b) => (b.radius > a.radius ? b : a));
    const seen = new Set<string>();
    let duplicateCount = 0;
    forEachNearbyCylinder(sunCols, wideMesa.x, wideMesa.z, 20, (c) => {
      if (seen.has(c.id)) duplicateCount++;
      seen.add(c.id);
    });
    expect(seen.has(wideMesa.id)).toBe(true);
    expect(duplicateCount).toBe(0);

    // Cache invalidation when cylinders mutate
    const customCols: WorldColliders = { boxes: [], ramps: [], cylinders: [] };
    expect(segmentCylinderHit({ x: -5, y: 2, z: 0 }, { x: 5, y: 2, z: 0 }, customCols)).toBeNull();
    customCols.cylinders!.push({
      id: 'added_rock',
      x: 0,
      z: 0,
      radius: 1.5,
      minY: 0,
      maxY: 5,
      surface: 'rock',
      kind: 'rock',
    });
    expect(segmentCylinderHit({ x: -5, y: 2, z: 0 }, { x: 5, y: 2, z: 0 }, customCols)).not.toBeNull();
  });

  it('blocks players from passing through rocks, pine trunks, inner canopies & beacons, supports boulder tops, glances smoothly & craters on head-on impact', () => {
    const flatY = DEFAULT_MAP.getHeight(0, 460);
    const rock: CylinderCollider = {
      id: 'test_rock',
      x: 10,
      z: 460,
      radius: 2.5,
      minY: flatY - 1,
      maxY: flatY + 4.0,
      surface: 'rock',
      kind: 'rock',
    };
    const trunk: CylinderCollider = {
      id: 'test_trunk',
      x: -12,
      z: 460,
      radius: 0.55,
      minY: flatY - 1,
      maxY: flatY + 10.0,
      surface: 'rock',
      kind: 'tree_trunk',
    };
    const canopy: CylinderCollider = {
      id: 'test_canopy',
      x: -12,
      z: 460,
      radius: 1.35,
      minY: flatY + 2.3,
      maxY: flatY + 8.5,
      surface: 'rock',
      kind: 'tree_canopy',
    };
    const cols: WorldColliders = { boxes: [], ramps: [], cylinders: [rock, trunk, canopy] };

    // 1. Walking into boulder cannot penetrate radius + PLAYER_RADIUS
    const walker = makeActor({ pos: { x: 4.5, y: flatY, z: 460 }, yaw: -Math.PI * 0.5 });
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(walker, idleInput({ forward: 1, yaw: -Math.PI * 0.5 }), PHYSICS.FIXED_DT, cols);
    }
    expect(Math.hypot(walker.pos.x - rock.x, walker.pos.z - rock.z)).toBeGreaterThanOrEqual(
      rock.radius + PHYSICS.PLAYER_RADIUS - 0.02
    );

    // 2. Walking under pine canopy reaches right up to the trunk cleanly, then stops at trunk
    const underTree = makeActor({ pos: { x: -8.5, y: flatY, z: 460 }, yaw: Math.PI * 0.5 });
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(underTree, idleInput({ forward: 1, yaw: Math.PI * 0.5 }), PHYSICS.FIXED_DT, cols);
    }
    const distToTree = Math.hypot(underTree.pos.x - trunk.x, underTree.pos.z - trunk.z);
    expect(distToTree).toBeLessThan(canopy.radius + PHYSICS.PLAYER_RADIUS - 0.15);
    expect(distToTree).toBeGreaterThanOrEqual(trunk.radius + PHYSICS.PLAYER_RADIUS - 0.02);

    // 3. Jetting upward underneath pine canopy bonks the canopy ceiling
    const jetUnder = makeActor({
      pos: { x: -12 + 1.0, y: flatY, z: 460 },
      vel: { x: 0, y: 12, z: 0 },
      grounded: false,
    });
    for (let i = 0; i < 20; i++) {
      stepActorPhysics(jetUnder, idleInput({ jet: true }), PHYSICS.FIXED_DT, cols);
    }
    expect(jetUnder.pos.y + PHYSICS.PLAYER_HEIGHT).toBeLessThanOrEqual(canopy.minY + 0.05);

    // 4. Standable boulder top + altitude above support === 0
    const perch = makeActor({
      pos: { x: rock.x, y: rock.maxY + 0.4, z: rock.z },
      grounded: false,
    });
    for (let i = 0; i < 30; i++) {
      stepActorPhysics(perch, idleInput(), PHYSICS.FIXED_DT, cols);
    }
    expect(perch.grounded).toBe(true);
    expect(perch.pos.y).toBeCloseTo(rock.maxY, 2);
    expect(sampleSupportSurface(perch.pos.x, perch.pos.y, perch.pos.z, cols).y).toBeCloseTo(rock.maxY, 2);
    expect(getAltitudeAboveSupport(perch.pos, cols)).toBeLessThan(0.05);

    // 5. High-speed glancing ski slides tangentially around boulder (retains speed)
    const glancer = makeActor({
      pos: { x: rock.x - 3.6, y: flatY + 0.2, z: rock.z + 2.5 },
      vel: { x: 34, y: 0, z: 0 },
      grounded: false,
      skiing: true,
      skiPulseTimer: 0.3,
    });
    for (let i = 0; i < 6; i++) {
      stepActorPhysics(glancer, idleInput(), PHYSICS.FIXED_DT, cols);
    }
    expect(Math.hypot(glancer.vel.x, glancer.vel.z)).toBeGreaterThan(22);
    expect(Math.hypot(glancer.pos.x - rock.x, glancer.pos.z - rock.z)).toBeGreaterThanOrEqual(
      rock.radius + PHYSICS.PLAYER_RADIUS - 0.02
    );

    // 6. Head-on high-speed slam registers crater wall impact
    const slammer = makeActor({
      pos: { x: rock.x - (rock.radius + PHYSICS.PLAYER_RADIUS) - 0.1, y: flatY + 0.2, z: rock.z },
      vel: { x: 36, y: 0, z: 0 },
      grounded: false,
    });
    const res = createPhysicsStepResult();
    stepActorPhysics(slammer, idleInput(), PHYSICS.FIXED_DT, cols, res, undefined, DEFAULT_MAP);
    expect(res.impactKind).toBe('wall');
    expect(res.impactSpeed).toBeGreaterThan(PHYSICS.CRATER_WALL_THRESHOLD);

    // 7. 2-pass tight cluster prevents wedging between adjacent boulders
    const pairCols: WorldColliders = {
      boxes: [],
      ramps: [],
      cylinders: [
        { id: 'rA', x: 20, z: 458.6, radius: 1.5, minY: flatY - 1, maxY: flatY + 4 },
        { id: 'rB', x: 20, z: 461.4, radius: 1.5, minY: flatY - 1, maxY: flatY + 4 },
      ],
    };
    const wedger = makeActor({ pos: { x: 17.5, y: flatY, z: 460 }, yaw: -Math.PI * 0.5 });
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(wedger, idleInput({ forward: 1, yaw: -Math.PI * 0.5 }), PHYSICS.FIXED_DT, pairCols);
    }
    for (const c of pairCols.cylinders!) {
      expect(Math.hypot(wedger.pos.x - c.x, wedger.pos.z - c.z)).toBeGreaterThanOrEqual(
        c.radius + PHYSICS.PLAYER_RADIUS - 0.02
      );
    }
  });

  it('bounces vehicles & dropped flags off solid rocks/trees and classifies rock/metal surface audio accurately', () => {
    const flatY = DEFAULT_MAP.getHeight(0, 460);
    const rock: CylinderCollider = {
      id: 'prop_rock_0',
      x: 20,
      z: 460,
      radius: 3.0,
      minY: flatY - 1,
      maxY: flatY + 6.0,
      surface: 'rock',
      kind: 'rock',
    };
    const beacon: CylinderCollider = {
      id: 'prop_beacon_0',
      x: -20,
      z: 460,
      radius: 0.36,
      minY: flatY - 0.5,
      maxY: flatY + 5.6,
      surface: 'metal',
      kind: 'beacon',
    };
    const cols: WorldColliders = { boxes: [], ramps: [], cylinders: [rock, beacon] };

    // 1. High-speed Shrike flying straight into boulder rebounds & records crash impact
    const shrike = makeVehicle({
      pos: { x: 12, y: flatY + 2.5, z: 460 },
      vel: { x: 45, y: 0, z: 0 },
      yaw: -Math.PI * 0.5,
    });
    let impacted = false;
    let maxImpact = 0;
    for (let i = 0; i < 20; i++) {
      const r = stepVehiclePhysics(shrike, idleInput({ yaw: -Math.PI * 0.5 }), PHYSICS.FIXED_DT, DEFAULT_MAP, cols);
      if (r.impacted) impacted = true;
      if (r.impactSpeed > maxImpact) maxImpact = r.impactSpeed;
    }
    expect(impacted).toBe(true);
    expect(maxImpact).toBeGreaterThan(30);
    expect(shrike.vel.x).toBeLessThan(0);
    expect(Math.hypot(shrike.pos.x - rock.x, shrike.pos.z - rock.z)).toBeGreaterThan(rock.radius);

    // 2. Dropped flag thrown sideways bounces off boulder & dropped above lands on boulder top
    const ctf = createCtfState(DEFAULT_MAP);
    const flag = ctf.flags.crimson_talon;
    flag.status = 'DROPPED';
    flag.dropTimer = 30;
    flag.pos = { x: rock.x - rock.radius - 0.4, y: flatY + 2.0, z: rock.z };
    flag.vel = { x: 18, y: 0, z: 0 };
    stepDroppedFlagPhysics(flag, 0.05, cols);
    expect(flag.pos.x).toBeLessThanOrEqual(rock.x - rock.radius - 0.34);
    expect(flag.vel.x).toBeLessThan(0);

    flag.pos = { x: rock.x, y: rock.maxY + 0.5, z: rock.z };
    flag.vel = { x: 0, y: -2, z: 0 };
    for (let i = 0; i < 20; i++) {
      stepDroppedFlagPhysics(flag, PHYSICS.FIXED_DT, cols);
    }
    expect(flag.pos.y).toBeCloseTo(rock.maxY + 0.1, 2);

    // 3. Surface classification: rock on boulder, metal on beacon
    expect(getSurfaceType({ x: rock.x, y: rock.maxY, z: rock.z }, cols)).toBe('rock');
    expect(getSurfaceType({ x: beacon.x, y: flatY + 2.0, z: beacon.z }, cols)).toBe('metal');
  });

  it('handles analytical ray-cylinder edge cases, blocks weapons/blasts/turrets, ricochets Blaster off curved rock, supports mines/beacons/bots & 3P camera', () => {
    const flatY = DEFAULT_MAP.getHeight(0, 460);
    const rock: CylinderCollider = {
      id: 'cover_rock',
      x: 15,
      z: 460,
      radius: 2.2,
      minY: flatY - 1,
      maxY: flatY + 5.0,
      surface: 'rock',
      kind: 'rock',
    };
    const cols: WorldColliders = { boxes: [], ramps: [], cylinders: [rock] };

    // 1. segmentSingleCylinderHit edge cases (origin-inside, top cap, bottom cap, curved side, NaN-free)
    const insideHit = segmentSingleCylinderHit(
      { x: 15.5, y: flatY + 2, z: 460 },
      { x: 25, y: flatY + 2, z: 460 },
      rock
    );
    expect(insideHit).not.toBeNull();
    expect(insideHit!.t).toBe(0);
    expect(Number.isFinite(insideHit!.normal.x)).toBe(true);

    const topHit = segmentSingleCylinderHit(
      { x: 15, y: flatY + 9, z: 460 },
      { x: 15, y: flatY + 2, z: 460 },
      rock
    );
    expect(topHit).not.toBeNull();
    expect(topHit!.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(topHit!.point.y).toBeCloseTo(rock.maxY, 4);

    const botHit = segmentSingleCylinderHit(
      { x: 15, y: flatY - 5, z: 460 },
      { x: 15, y: flatY + 2, z: 460 },
      rock
    );
    expect(botHit).not.toBeNull();
    expect(botHit!.normal).toEqual({ x: 0, y: -1, z: 0 });

    const sideHit = segmentSingleCylinderHit(
      { x: 5, y: flatY + 2, z: 461.1 },
      { x: 25, y: flatY + 2, z: 461.1 },
      rock
    );
    expect(sideHit).not.toBeNull();
    expect(Math.hypot(sideHit!.normal.x, sideHit!.normal.y, sideHit!.normal.z)).toBeCloseTo(1, 4);
    expect(sideHit!.normal.z).toBeGreaterThan(0.4);
    expect(sideHit!.normal.x).toBeLessThan(-0.7);

    // 2. Hitscan Laser Rifle blocked by boulder (enemy behind boulder takes 0 damage)
    const shooter = makeActor({ id: 's1', team: 'crimson_talon', weapon: 'laser', pos: { x: 5, y: flatY, z: 460 } });
    const target = makeActor({ id: 'e1', team: 'azure_spire', pos: { x: 25, y: flatY, z: 460 }, health: 100 });
    const projs: ProjectileState[] = [];
    const nextId = { value: 1 };
    const events: WeaponEvent[] = [];
    tryFireWeapon(shooter, { x: 1, y: 0, z: 0 }, projs, nextId, events, () => 0.5, [shooter, target], cols);
    expect(target.health).toBe(100);

    // 3. Blaster curved-surface ricochet off boulder emits surface: rock and deflects diagonally
    const blasterProj: ProjectileState = {
      id: 99,
      ownerId: 's1',
      team: 'crimson_talon',
      weapon: 'blaster',
      pos: { x: 10, y: flatY + 2.0, z: 461.1 },
      prevPos: { x: 10, y: flatY + 2.0, z: 461.1 },
      vel: { x: 80, y: 0, z: 0 },
      age: 0,
      maxAge: 2.5,
      bouncesLeft: 3,
      active: true,
    };
    const bEvents = stepProjectiles([blasterProj], [shooter], cols, 0.1, undefined, undefined, DEFAULT_MAP);
    const bounceEv = bEvents.find((e) => e.type === 'bounce');
    expect(bounceEv).toBeDefined();
    expect(bounceEv && bounceEv.type === 'bounce' ? bounceEv.surface : null).toBe('rock');
    expect(blasterProj.vel.z).toBeGreaterThan(20);

    // 4. Splash blast LOS blocked by boulder
    const blastBehind = hasBlastLineOfSight(
      { x: 11, y: flatY + 1.5, z: 460 },
      { x: -1, y: 0, z: 0 },
      [{ x: 19, y: flatY + 1.0, z: 460 }],
      cols
    );
    expect(blastBehind).toBe(false);

    // 5. Base turret LOS blocked by boulder
    const baseSys = createBaseSystemsState(DEFAULT_MAP);
    const tur = baseSys.teams.crimson_talon.turrets[0];
    const turBlock: CylinderCollider = {
      id: 'turret_blocker',
      x: tur.pos.x + 8,
      z: tur.pos.z,
      radius: 2.5,
      minY: tur.pos.y - 4,
      maxY: tur.pos.y + 8,
    };
    const enemyNearTurret = makeActor({
      id: 'e2',
      team: 'azure_spire',
      pos: { x: tur.pos.x + 18, y: tur.pos.y, z: tur.pos.z },
    });
    const turProjs: ProjectileState[] = [];
    stepBaseSystems(
      baseSys,
      [enemyNearTurret],
      turProjs,
      { value: 1 },
      { boxes: [], ramps: [], cylinders: [turBlock] },
      0.5,
      [],
      undefined,
      undefined,
      DEFAULT_MAP
    );
    expect(turProjs.length).toBe(0);

    // 6. Beacon sticks to boulder side, mine bounces off boulder, deployable places on boulder top
    const beacons: BeaconState[] = [];
    const placedBeacon = tryPlaceBeacon(
      makeActor({ pos: { x: 10, y: flatY, z: 460 } }),
      { x: 1, y: 0, z: 0 },
      beacons,
      cols,
      { value: 1 },
      []
    );
    expect(placedBeacon).not.toBeNull();
    expect(placedBeacon!.pos.x).toBeCloseTo(rock.x - rock.radius - 0.05, 2);

    const mines: MineState[] = [];
    const thrown = tryThrowMine(
      makeActor({ pos: { x: 11.5, y: flatY + 1.2, z: 460 }, vel: { x: 0, y: 0, z: 0 } }),
      { x: 1, y: 0, z: 0 },
      mines,
      { value: 1 },
      []
    );
    expect(thrown).not.toBeNull();
    for (let i = 0; i < 10; i++) {
      stepMines(mines, [], cols, 0.03, undefined, []);
    }
    expect(Math.hypot(thrown!.pos.x - rock.x, thrown!.pos.z - rock.z)).toBeGreaterThanOrEqual(
      rock.radius - 0.05
    );

    const depSpot = findDeploySurface(
      makeActor({ pos: { x: rock.x, y: rock.maxY + 2.0, z: rock.z - 2.0 } }),
      { x: 0, y: -0.7, z: 0.7 },
      cols,
      baseSys,
      [],
      DEFAULT_MAP
    );
    expect(depSpot.ok).toBe(true);
    if (depSpot.ok) {
      expect(depSpot.pos.y).toBeCloseTo(rock.maxY, 1);
    }

    // 7. Bot 7-ray avoidance steers around boulder dead ahead
    const bot = createSingleBot('crimson_talon', 0, undefined, 0, DEFAULT_MAP);
    bot.pos = { x: 8, y: flatY, z: 460 };
    bot.yaw = -Math.PI * 0.5;
    bot.role = 'capper';
    const ctf = createCtfState(DEFAULT_MAP);
    ctf.flags.azure_spire.status = 'DROPPED';
    ctf.flags.azure_spire.pos = { x: 35, y: flatY, z: 460 };
    const botCmd = computeBotInput(bot, [bot], ctf, 0.05, baseSys, null, [], DEFAULT_MAP, { colliders: cols });
    const straightYaw = -Math.PI * 0.5;
    let yawDiff = Math.abs(botCmd.yaw - straightYaw);
    if (yawDiff > Math.PI) yawDiff = Math.PI * 2 - yawDiff;
    expect(yawDiff).toBeGreaterThan(0.2);

    // 8. 3P camera swept raycast hits boulder between eye and desired behind-camera point
    const camHit = segmentSolidHit(
      { x: 18, y: flatY + 1.6, z: 460 },
      { x: 13.8, y: flatY + 2.15, z: 460 },
      cols
    );
    expect(camHit).not.toBeNull();
    expect(camHit!.t).toBeLessThan(0.5);
  });

  it('maintains Protocol v5 client-prediction vs authoritative-server parity while colliding with a Mistfall boulder', () => {
    const map = MAPS.mistfall_valley;
    const layout = getMapScenery(map);
    const rock = layout.colliders.find((c) => c.kind === 'rock' && c.radius >= 1.5)!;
    expect(rock).toBeDefined();

    // Verify headless MatchSimulation creates identical scenery cylinders
    const sim = new MatchSimulation({ seed: 99, mapId: 'mistfall_valley', teamSize: 1, botBackfill: false });
    expect(sim.colliders.cylinders?.length).toBe(layout.colliders.length);

    const serverActor = sim.addHumanPlayer('p1', 'Hero', 'crimson_talon');
    const startX = rock.x - rock.radius - 2.0;
    const startZ = rock.z;
    const startY = map.getHeight(startX, startZ);
    serverActor.pos = { x: startX, y: startY, z: startZ };
    serverActor.vel = { x: 0, y: 0, z: 0 };
    serverActor.grounded = true;
    serverActor.yaw = -Math.PI * 0.5;

    const clientActor = makeActor({
      ...serverActor,
      pos: { ...serverActor.pos },
      vel: { ...serverActor.vel },
      ammo: { ...serverActor.ammo },
      loadoutSlots: [...serverActor.loadoutSlots],
    });
    const clientColliders = map.createColliders();
    const predictor = new ClientPredictor();
    predictor.setMap(map);

    const input = idleInput({ forward: 1, yaw: -Math.PI * 0.5 });
    const inputsMap = new Map<string, PlayerCommand>();
    let midSnapActor: ActorState | null = null;
    for (let seq = 1; seq <= 45; seq++) {
      predictor.recordAndPredict(clientActor, input, PHYSICS.FIXED_DT, clientColliders, seq * 16);
      inputsMap.set(serverActor.id, {
        ...input,
        seq,
        tick: seq,
        weapon: serverActor.weapon,
      });
      sim.step(PHYSICS.FIXED_DT, inputsMap);
      if (seq === 20) {
        midSnapActor = {
          ...serverActor,
          pos: { ...serverActor.pos },
          vel: { ...serverActor.vel },
          ammo: { ...serverActor.ammo },
          loadoutSlots: [...serverActor.loadoutSlots],
        };
      }
    }

    const errBeforeReconcile = Math.hypot(
      clientActor.pos.x - serverActor.pos.x,
      clientActor.pos.y - serverActor.pos.y,
      clientActor.pos.z - serverActor.pos.z
    );
    expect(errBeforeReconcile).toBeLessThan(0.01);
    expect(Math.hypot(serverActor.pos.x - rock.x, serverActor.pos.z - rock.z)).toBeGreaterThanOrEqual(
      rock.radius + PHYSICS.PLAYER_RADIUS - 0.02
    );

    const mid = midSnapActor!;
    const snap: ServerSnapshot = {
      serverTick: 20,
      ackInputSeq: 20,
      matchTimeRemaining: 590,
      matchEnded: false,
      winner: null,
      score: { crimson_talon: 0, azure_spire: 0 },
      rematchCountdownSec: 0,
      actors: [
        {
          slotId: 1,
          controller: 'human',
          pingMs: 12,
          team: mid.team,
          role: mid.role,
          armorClass: mid.armorClass,
          pack: mid.pack,
          packActive: mid.packActive,
          packCooldown: mid.packCooldown,
          beltGrenades: mid.beltGrenades,
          mines: mid.mines,
          beacons: mid.beacons,
          repairKits: mid.repairKits,
          repairKitActive: false,
          loadoutSlots: mid.loadoutSlots,
          alive: mid.alive,
          grounded: mid.grounded,
          skiing: mid.skiing,
          jetting: mid.jetting,
          outOfBounds: mid.outOfBounds,
          skiChain: mid.skiChain,
          pos: { ...mid.pos },
          vel: { ...mid.vel },
          yaw: mid.yaw,
          pitch: mid.pitch,
          health: mid.health,
          maxHealth: mid.maxHealth,
          energy: mid.energy,
          maxEnergy: mid.maxEnergy,
          weapon: mid.weapon,
          ammo: { ...mid.ammo },
          weaponCooldown: mid.weaponCooldown,
          jumpBufferTimer: mid.jumpBufferTimer,
          skiPulseTimer: mid.skiPulseTimer,
          coyoteTimer: mid.coyoteTimer,
          respawnTimer: mid.respawnTimer,
          kills: mid.kills,
          deaths: mid.deaths,
          caps: mid.caps,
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

    const res = predictor.reconcile(clientActor, decoded!.actors[0], 20, clientColliders);
    expect(res.replayedCount).toBe(25);
    expect(res.errorMeters).toBeLessThan(0.05);
  });
});
