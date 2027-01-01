import { describe, expect, it } from 'vitest';
import {
  classifyBaseZone,
  computeBotInput,
  computeLeadAim,
  createSingleBot,
  getCapperRoute,
  routeNavigationTarget,
} from '../bots';
import { createBaseSystemsState } from '../baseSystems';
import { PHYSICS } from '../config';
import { createCtfState } from '../ctf';
import { DEFAULT_MAP, MAPS } from '../maps';
import { stepActorPhysics } from '../physics';

describe('STARCREST-092 Smart Bot AI Wall/LOS Awareness & Bidirectional Pathfinding', () => {
  const map = DEFAULT_MAP;
  const colliders = map.createColliders();
  const baseZ = map.bases.crimson_talon.center.z;
  const baseY = map.basePlateauHeight;

  it('never fires at enemies occluded by solid base bunker walls, but fires when LOS is clear', () => {
    const ctf = createCtfState(map);
    const baseSystems = createBaseSystemsState(map);

    const bot = createSingleBot('crimson_talon', 3, undefined, 0, map); // defender
    bot.pos = { x: 0, y: baseY, z: baseZ + 25.0 }; // inside gen_room behind front pier
    bot.yaw = 0; // looking toward -z (through solid front pier)
    bot.pitch = 0;

    const enemyBehindWall = createSingleBot('azure_spire', 0, undefined, 0, map);
    enemyBehindWall.pos = { x: 0, y: baseY, z: baseZ + 17.5 }; // outside front pier

    // Across 20 ticks looking directly toward occluded enemy, bot must NEVER fire into the wall
    for (let i = 0; i < 20; i++) {
      const input = computeBotInput(
        bot,
        [bot, enemyBehindWall],
        ctf,
        PHYSICS.FIXED_DT,
        baseSystems,
        null,
        [],
        map,
        { colliders }
      );
      expect(input.fire).toBe(false);
    }

    // Move both into open valley (clear of Midfield Inventory Station at x=0,z=0) -> bot acquires & fires cleanly
    const gy = map.getHeight(12, 0);
    bot.pos = { x: 12, y: map.getHeight(12, 18), z: 18 };
    bot.yaw = 0;
    bot.pitch = 0;
    enemyBehindWall.pos = { x: 12, y: gy, z: -12 };

    let firedWithClearLos = false;
    for (let i = 0; i < 40; i++) {
      const input = computeBotInput(
        bot,
        [bot, enemyBehindWall],
        ctf,
        PHYSICS.FIXED_DT,
        baseSystems,
        null,
        [],
        map,
        { colliders }
      );
      bot.yaw = input.yaw;
      bot.pitch = input.pitch;
      if (input.fire) {
        firedWithClearLos = true;
        break;
      }
    }
    expect(firedWithClearLos).toBe(true);
  });

  it('never fires through tall terrain mountain ridges', () => {
    const ctf = createCtfState(map);
    const baseSystems = createBaseSystemsState(map);

    // Inner alpine crag peaks around (155, 175) (~58m); place bot and enemy on opposite flanks at low elevation
    const bot = createSingleBot('crimson_talon', 2, undefined, 0, map);
    bot.pos = { x: 110, y: map.getHeight(110, 175), z: 175 };
    const enemy = createSingleBot('azure_spire', 2, undefined, 0, map);
    enemy.pos = { x: 205, y: map.getHeight(205, 175), z: 175 };
    bot.yaw = Math.atan2(-(enemy.pos.x - bot.pos.x), -(enemy.pos.z - bot.pos.z));
    bot.pitch = 0;

    for (let i = 0; i < 15; i++) {
      const input = computeBotInput(
        bot,
        [bot, enemy],
        ctf,
        PHYSICS.FIXED_DT,
        baseSystems,
        null,
        [],
        map,
        { colliders }
      );
      expect(input.fire).toBe(false);
    }
  });

  it('routes bots out of base bunkers via airlocks without ceiling-slam jetting and cleanly exits in live physics', () => {
    const ctf = createCtfState(map);
    const baseSystems = createBaseSystemsState(map);
    const bot = createSingleBot('crimson_talon', 0, undefined, 0, map); // capper heading out to enemy flag
    bot.pos = { x: -13.0, y: baseY, z: baseZ + 26.0 }; // deep inside West Armory wing
    expect(classifyBaseZone(bot.pos, 'crimson_talon', map)).toBe('armory_west');

    let everJettedIndoors = false;
    let exitedBunker = false;
    for (let step = 0; step < 360; step++) {
      const zoneBefore = classifyBaseZone(bot.pos, 'crimson_talon', map);
      const input = computeBotInput(
        bot,
        [bot],
        ctf,
        PHYSICS.FIXED_DT,
        baseSystems,
        null,
        [],
        map,
        { colliders }
      );
      if (zoneBefore !== 'outside' && input.jet) {
        everJettedIndoors = true;
      }
      stepActorPhysics(bot, input, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      if (classifyBaseZone(bot.pos, 'crimson_talon', map) === 'outside') {
        exitedBunker = true;
        break;
      }
    }

    expect(everJettedIndoors).toBe(false);
    expect(exitedBunker).toBe(true);
  });

  it('routes rear/side bunker approaches and Skybridge elevated deck objectives through ramps & airlocks', () => {
    const bot = createSingleBot('crimson_talon', 4, undefined, 0, map);
    const enemyGen = map.bases.azure_spire.generator;
    // Behind Azure bunker (z_local = (z - (-460)) * -1 > 41 -> z < -501)
    bot.pos = { x: 10.0, y: baseY, z: -510.0 };
    const rearRoute = routeNavigationTarget(bot, enemyGen, 'crimson_talon', map);
    expect(rearRoute.wp.x).toBeCloseTo(0, 1);
    expect(rearRoute.wp.z).toBeCloseTo(-460 - 45.5, 1);

    // Skybridge Canyon: floor bot in canyon chasm heading to elevated Skybridge deck (0, 26, 0) routes to flank ascent chute
    const sky = MAPS.skybridge_canyon;
    const skyBot = createSingleBot('crimson_talon', 0, undefined, 0, sky);
    skyBot.pos = { x: 18, y: 2.0, z: 25 };
    const skyRoute = routeNavigationTarget(skyBot, sky.midfieldStation, 'crimson_talon', sky);
    expect(Math.abs(skyRoute.wp.z)).toBeGreaterThanOrEqual(90);
    expect(Math.abs(skyRoute.wp.x)).toBeGreaterThanOrEqual(120);

    // Skybridge Canyon: mid-chute bot (|z| >= 66, still y < 20m) keeps climbing to rim exit instead of snapping into cliff wall
    skyBot.pos = { x: 225, y: 10.2, z: 85 };
    const midChuteRoute = routeNavigationTarget(skyBot, sky.midfieldStation, 'crimson_talon', sky);
    expect(Math.abs(midChuteRoute.wp.z)).toBeGreaterThanOrEqual(90);
    expect(Math.abs(midChuteRoute.wp.x)).toBeGreaterThanOrEqual(120);

    // Skybridge Canyon: high-rim bot outside bridge approach corridor routes cleanly onto rim abutment (0, 26, +-86)
    skyBot.pos = { x: 45, y: 29.0, z: 95 };
    const rimRouteS = routeNavigationTarget(skyBot, sky.midfieldStation, 'crimson_talon', sky);
    expect(rimRouteS.wp.x).toBeCloseTo(0, 1);
    expect(rimRouteS.wp.y).toBeCloseTo(26.0, 1);
    expect(rimRouteS.wp.z).toBeCloseTo(86.0, 1);

    skyBot.pos = { x: -45, y: 29.0, z: -95 };
    const rimRouteN = routeNavigationTarget(skyBot, sky.midfieldStation, 'crimson_talon', sky);
    expect(rimRouteN.wp.x).toBeCloseTo(0, 1);
    expect(rimRouteN.wp.y).toBeCloseTo(26.0, 1);
    expect(rimRouteN.wp.z).toBeCloseTo(-86.0, 1);
  });

  it('provides distinct map-specific capper routes across all 3 maps', () => {
    const rMistfall = getCapperRoute('crimson_talon', -1, false, MAPS.mistfall_valley);
    const rSkybridge = getCapperRoute('crimson_talon', -1, false, MAPS.skybridge_canyon);
    const rSunscorch = getCapperRoute('crimson_talon', -1, false, MAPS.sunscorch_basin);

    expect(rMistfall.length).toBeGreaterThanOrEqual(5);
    expect(rSkybridge.length).toBeGreaterThanOrEqual(5);
    expect(rSunscorch.length).toBeGreaterThanOrEqual(5);
    expect(rMistfall[1].x).not.toBe(rSkybridge[1].x);
    expect(rSunscorch[1].z).not.toBe(rMistfall[1].z);
  });

  it('enforces reaction delay, engagement range caps & leadFactor inheritance scaling across difficulties (STARCREST-172)', () => {
    const ctf = createCtfState(map);
    const baseSystems = createBaseSystemsState(map);

    // 1. Reaction delay holds fire during acquisition window then opens fire cleanly
    const runReactionCheck = (difficulty: 'rookie' | 'veteran' | 'ace'): number => {
      const bot = createSingleBot('crimson_talon', 3, undefined, 0, map);
      const enemy = createSingleBot('azure_spire', 0, undefined, 0, map);
      bot.pos = { x: 25, y: map.getHeight(25, 25), z: 25 };
      enemy.pos = { x: 25, y: map.getHeight(25, -5), z: -5 };
      bot.yaw = 0;
      bot.pitch = 0;
      bot.loadoutSlots = ['discus'];
      bot.weapon = 'discus';

      for (let tick = 1; tick <= 60; tick++) {
        const input = computeBotInput(
          bot,
          [bot, enemy],
          ctf,
          PHYSICS.FIXED_DT,
          baseSystems,
          null,
          [],
          map,
          { colliders, difficulty }
        );
        bot.yaw = input.yaw;
        bot.pitch = input.pitch;
        if (input.fire) return tick * PHYSICS.FIXED_DT;
      }
      return Infinity;
    };

    const rookieDelay = runReactionCheck('rookie');
    const vetDelay = runReactionCheck('veteran');
    const aceDelay = runReactionCheck('ace');
    expect(rookieDelay).toBeGreaterThanOrEqual(0.58 - 1e-4);
    expect(rookieDelay).toBeLessThan(1.0);
    expect(vetDelay).toBeGreaterThanOrEqual(0.32 - 1e-4);
    expect(vetDelay).toBeLessThan(rookieDelay);
    expect(aceDelay).toBeGreaterThanOrEqual(0.10 - 1e-4);
    expect(aceDelay).toBeLessThan(vetDelay);

    // 2. Engagement range caps block Rookie at 150m & Veteran laser-sniping at 190m while Ace still engages
    const canEngageAt = (difficulty: 'rookie' | 'veteran' | 'ace', distZ: number): boolean => {
      const bot = createSingleBot('crimson_talon', 0, undefined, 0, map); // light scout with laser + energy pack
      const enemy = createSingleBot('azure_spire', 0, undefined, 0, map);
      bot.pack = 'energy';
      bot.energy = bot.maxEnergy;
      bot.loadoutSlots = ['discus', 'chaingun', 'laser'];
      bot.pos = { x: 40, y: map.getHeight(40, distZ * 0.5) + 4, z: distZ * 0.5 };
      enemy.pos = { x: 40, y: map.getHeight(40, -distZ * 0.5) + 4, z: -distZ * 0.5 };
      bot.yaw = 0;
      bot.pitch = 0;

      for (let tick = 0; tick < 55; tick++) {
        const input = computeBotInput(
          bot,
          [bot, enemy],
          ctf,
          PHYSICS.FIXED_DT,
          baseSystems,
          null,
          [],
          map,
          { colliders, difficulty }
        );
        bot.yaw = input.yaw;
        bot.pitch = input.pitch;
        if (input.fire) return true;
      }
      return false;
    };

    expect(canEngageAt('rookie', 150)).toBe(false);
    expect(canEngageAt('veteran', 190)).toBe(false);
    expect(canEngageAt('ace', 190)).toBe(true);

    // 3. computeLeadAim scales shooter velocity inheritance by leadFactor (not 100% constant compensation)
    const shooter = createSingleBot('crimson_talon', 0, undefined, 0, map);
    const target = createSingleBot('azure_spire', 0, undefined, 0, map);
    shooter.pos = { x: 0, y: 20, z: 50 };
    shooter.vel = { x: 35, y: 0, z: 0 };
    target.pos = { x: 0, y: 20, z: 0 };
    target.vel = { x: 0, y: 0, z: 0 };

    const aimNoLead = computeLeadAim(shooter, target, 'discus', 0);
    const aimRookie = computeLeadAim(shooter, target, 'discus', 0.28);
    const aimAce = computeLeadAim(shooter, target, 'discus', 0.94);
    expect(Math.abs(aimNoLead.yaw)).toBeLessThan(1e-4);
    expect(Math.abs(aimRookie.yaw)).toBeGreaterThan(0.01);
    expect(Math.abs(aimAce.yaw)).toBeGreaterThan(Math.abs(aimRookie.yaw) * 2.5);
  });
});
