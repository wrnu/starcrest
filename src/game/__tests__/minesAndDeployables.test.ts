import { describe, expect, it } from 'vitest';
import { applyArmorClassToActor, BASES, getActorMaxAmmo, PHYSICS } from '../config';
import { damageGenerator, findActorTerminal } from '../baseSystems';
import { BEACON, checkMineShotDetonation, DEPLOYABLES, isEnemySpottedByTeam, MINE, tryThrowMine } from '../deployables';
import { MatchSimulation } from '../sim';
import { getHeight } from '../terrain';
import type { PlayerCommand } from '../types';
import type { WeaponEvent } from '../weapons';

function cmd(seq: number, tick: number, overrides: Partial<PlayerCommand> = {}): PlayerCommand {
  return {
    seq,
    tick,
    forward: 0,
    right: 0,
    jumpPressed: false,
    jet: false,
    yaw: 0,
    pitch: 0,
    fire: false,
    weapon: 'discus',
    ...overrides,
  };
}

describe('STARCREST-064 Mines, Mine-Discing, Beacons & 4 Deployable Packs', () => {
  it('arms mines after 0.65s, ignores allies, and detonates on enemy within 3.2m', () => {
    const sim = new MatchSimulation({ seed: 6401, teamSize: 2, botBackfill: false });
    const hof = sim.addHumanPlayer('hof', 'HeavyOnFlag', 'crimson_talon');
    const ally = sim.addHumanPlayer('ally', 'Ally', 'crimson_talon');
    const enemy = sim.addHumanPlayer('en', 'Capper', 'azure_spire');
    const gy = getHeight(0, 440);
    hof.pos = { x: 0, y: gy, z: 440 };
    ally.pos = { x: 0, y: gy, z: 438 };
    enemy.pos = { x: 60, y: getHeight(60, 440), z: 440 };

    const inputs = new Map<string, PlayerCommand>();
    inputs.set(hof.id, cmd(1, 1, { dropMine: true, pitch: -0.4 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(sim.mines.length).toBe(1);
    expect(sim.mines[0].armed).toBe(false);
    expect(hof.mines).toBe(2);

    // Step 0.75s -> mine arms, ally standing right beside it does NOT trigger
    for (let i = 0; i < 45; i++) {
      ally.pos = { x: sim.mines[0].pos.x + 0.5, y: sim.mines[0].pos.y, z: sim.mines[0].pos.z };
      inputs.set(hof.id, cmd(i + 2, i + 2));
      sim.step(PHYSICS.FIXED_DT, inputs);
    }
    expect(sim.mines.length).toBe(1);
    expect(sim.mines[0].armed).toBe(true);

    // Enemy steps within 3.2m -> boom!
    const hpBefore = enemy.health;
    enemy.pos = { x: sim.mines[0].pos.x + 1.5, y: sim.mines[0].pos.y, z: sim.mines[0].pos.z };
    inputs.set(hof.id, cmd(60, 60));
    const evs = sim.step(PHYSICS.FIXED_DT, inputs);
    expect(sim.mines.length).toBe(0);
    expect(enemy.health).toBeLessThan(hpBefore);
    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'mine_explode' && !e.event.mineDisc)).toBe(true);
  });

  it('Mine-Discing: shooting an airborne unarmed mine with Discus triggers 135-dmg blast + mineDisc accolade + safe chain reactions', () => {
    const sim = new MatchSimulation({ seed: 6402, teamSize: 2, botBackfill: false });
    const shooter = sim.addHumanPlayer('s1', 'TribesVet', 'crimson_talon');
    const victim = sim.addHumanPlayer('v1', 'Enemy', 'azure_spire');
    const gy = getHeight(0, 100);
    shooter.pos = { x: 0, y: gy, z: 100 };
    victim.pos = { x: 0, y: gy, z: 86 };
    victim.health = 120;

    // Spawn 2 nearby mines (1 airborne unarmed + 1 chained 3m away)
    const evs: WeaponEvent[] = [];
    const m1 = tryThrowMine(shooter, { x: 0, y: 0, z: -1 }, sim.mines, { value: 1 }, evs)!;
    m1.pos = { x: 0, y: gy + 1.6, z: 88 };
    m1.armed = false;
    m1.grounded = false;
    shooter.mineCooldown = 0;
    const m2 = tryThrowMine(shooter, { x: 0, y: 0, z: -1 }, sim.mines, { value: 2 }, evs)!;
    m2.pos = { x: 2.5, y: gy + 0.1, z: 88 };

    const hitEvs: WeaponEvent[] = [];
    const hit = checkMineShotDetonation(
      { x: 0, y: gy + 1.6, z: 95 },
      { x: 0, y: gy + 1.6, z: 80 },
      shooter.id,
      shooter.team,
      'discus',
      sim.mines,
      sim.actors,
      sim.colliders,
      undefined,
      hitEvs
    );

    expect(hit).not.toBeNull();
    // Both mines chained cleanly with zero infinite recursion
    expect(m1.active).toBe(false);
    expect(m2.active).toBe(false);
    const mineExplodes = hitEvs.filter((e): e is Extract<WeaponEvent, { type: 'mine_explode' }> => e.type === 'mine_explode' && e.mineDisc);
    expect(mineExplodes.length).toBe(2);
    expect(mineExplodes[0].radius).toBe(MINE.mineDiscRadius);
    const enemyHit = hitEvs.find((e) => e.type === 'hit' && e.victimId === victim.id && e.mineDisc);
    expect(enemyHit).toBeDefined();
    expect(victim.health).toBeLessThan(120);
  });

  it('Deployable Turret fires with main Gen down, Remote Inv tracks Gen power, Pulse Sensor spots at 140m, and Ammo Pack grants +50% ammo + 3-use crate', () => {
    const sim = new MatchSimulation({ seed: 6403, teamSize: 2, botBackfill: false });
    const eng = sim.addHumanPlayer('eng', 'Engineer', 'crimson_talon');
    const enemy = sim.addHumanPlayer('en', 'Raider', 'azure_spire');
    const base = BASES.crimson_talon.center;
    const gy = getHeight(base.x + 12, base.z - 12);
    eng.pos = { x: base.x + 12, y: gy, z: base.z - 12 };
    eng.yaw = 0;
    eng.pitch = -0.5;
    enemy.pos = { x: base.x + 12, y: getHeight(base.x + 12, base.z - 45), z: base.z - 45 };

    const inputs = new Map<string, PlayerCommand>();

    // 1. Deployable Turret works EVEN WHEN Base Generator is down!
    applyArmorClassToActor(eng, 'medium', 'deploy_turret');
    inputs.set(eng.id, cmd(1, 1, { deployPack: true, pitch: -0.5 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(sim.deployables.some((d) => d.kind === 'turret')).toBe(true);

    // Destroy Crimson Talon Base Generator
    damageGenerator(sim.baseSystems, 'crimson_talon', 9999, enemy.id, []);
    expect(sim.baseSystems.teams.crimson_talon.generator.online).toBe(false);

    let depTurretFired = false;
    for (let i = 0; i < 90; i++) {
      inputs.set(eng.id, cmd(i + 2, i + 2));
      const evs = sim.step(PHYSICS.FIXED_DT, inputs);
      if (evs.some((e) => e.kind === 'weapon' && e.event.type === 'fire' && e.event.shooterId.includes('_dep_turret_'))) {
        depTurretFired = true;
        break;
      }
    }
    expect(depTurretFired).toBe(true);

    // 2. Remote Inventory Station shuts down when Gen is offline, works when Gen is online
    eng.pos = { x: base.x - 10, y: getHeight(base.x - 10, base.z - 12), z: base.z - 12 };
    applyArmorClassToActor(eng, 'medium', 'deploy_inv');
    inputs.set(eng.id, cmd(100, 100, { deployPack: true, pitch: -0.5 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    const inv = sim.deployables.find((d) => d.kind === 'inv')!;
    expect(inv).toBeDefined();
    expect(inv.powered).toBe(false);
    eng.pos = { x: inv.pos.x, y: inv.pos.y, z: inv.pos.z };
    expect(findActorTerminal(sim.baseSystems, eng, sim.deployables)?.powered).toBe(false);

    // Restore Generator -> Remote Inv powers up!
    sim.baseSystems.teams.crimson_talon.generator.health = 500;
    sim.baseSystems.teams.crimson_talon.generator.online = true;
    inputs.set(eng.id, cmd(101, 101));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(inv.powered).toBe(true);
    expect(findActorTerminal(sim.baseSystems, eng, sim.deployables)?.powered).toBe(true);

    // 3. Pulse Sensor spots enemy within 140m even when Base Radar is offline (placed clear of Midfield Inv Station)
    eng.pos = { x: 8, y: getHeight(8, 0), z: 0 };
    applyArmorClassToActor(eng, 'medium', 'deploy_sensor');
    inputs.set(eng.id, cmd(110, 110, { deployPack: true, pitch: -0.5 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    const sens = sim.deployables.find((d) => d.kind === 'sensor')!;
    expect(sens).toBeDefined();
    enemy.pos = { x: sens.pos.x + 110, y: getHeight(sens.pos.x + 110, sens.pos.z), z: sens.pos.z };
    const farViewer = { x: 0, y: 18, z: 460 }; // > 450m from enemy
    expect(isEnemySpottedByTeam(enemy, farViewer, 'crimson_talon', 220, sim.deployables, sim.beacons)).toBe(true);

    // 4. Ammo Pack grants +50% max ammo, +2 grenades, +2 mines & drops 3-use Ammo Supply Crate
    eng.pos = { x: 40, y: getHeight(40, 0), z: 0 };
    applyArmorClassToActor(eng, 'medium', 'ammo_pack');
    expect(eng.ammo.discus).toBe(getActorMaxAmmo('discus', 'ammo_pack'));
    expect(eng.beltGrenades).toBe(5);
    expect(eng.mines).toBe(5);
    inputs.set(eng.id, cmd(120, 120, { deployPack: true, pitch: -0.5 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    const crate = sim.deployables.find((d) => d.kind === 'ammo_crate')!;
    expect(crate).toBeDefined();
    expect(crate.usesLeft).toBe(DEPLOYABLES.ammo_crate.uses);

    eng.pos = { x: crate.pos.x, y: crate.pos.y, z: crate.pos.z };
    eng.ammo.discus = 2;
    inputs.set(eng.id, cmd(121, 121));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(eng.ammo.discus).toBeGreaterThan(2);
    expect(crate.usesLeft).toBe(2);
  });

  it('Beacons enforce per-team cap of 6 and spot enemies within 18m', () => {
    const sim = new MatchSimulation({ seed: 6404, teamSize: 2, botBackfill: false });
    const scout = sim.addHumanPlayer('sc', 'Scout', 'crimson_talon');
    const enemy = sim.addHumanPlayer('en', 'Enemy', 'azure_spire');
    const inputs = new Map<string, PlayerCommand>();

    for (let i = 0; i < 8; i++) {
      scout.beacons = 3;
      scout.beaconCooldown = 0;
      scout.pos = { x: -40 + i * 10, y: getHeight(-40 + i * 10, 0), z: 0 };
      inputs.set(scout.id, cmd(i + 1, i + 1, { placeBeacon: true, pitch: -0.6 }));
      sim.step(PHYSICS.FIXED_DT, inputs);
    }
    expect(sim.beacons.length).toBe(BEACON.maxPerTeam);

    const lastB = sim.beacons[sim.beacons.length - 1];
    enemy.pos = { x: lastB.pos.x + 8, y: lastB.pos.y, z: lastB.pos.z };
    expect(
      isEnemySpottedByTeam(enemy, { x: 0, y: 18, z: 460 }, 'crimson_talon', 220, sim.deployables, sim.beacons)
    ).toBe(true);
  });

  it('P1-REV-1: solid wall blocks projectile Mine-Discing behind it without double explosion', () => {
    const sim = new MatchSimulation({ seed: 6405, teamSize: 2, botBackfill: false });
    const shooter = sim.addHumanPlayer('sh', 'Shooter', 'crimson_talon');
    const wallY = getHeight(0, 0) + 10;

    // Place a solid wall at z = -4 between shooter (z = 0) and mine (z = -6.5)
    sim.colliders.boxes.push({
      id: 'test_mine_blocker_wall',
      minX: -5,
      maxX: 5,
      minY: wallY - 5,
      maxY: wallY + 5,
      minZ: -4.5,
      maxZ: -3.5,
    });

    sim.mines.push({
      id: 999,
      ownerId: shooter.id,
      team: 'crimson_talon',
      pos: { x: 0, y: wallY, z: -6.5 },
      vel: { x: 0, y: 0, z: 0 },
      grounded: true,
      armed: true,
      age: 2,
      maxAge: 180,
      active: true,
    });

    // Spawn a fast discus sweeping from z = -2.0 to z = -7.5 in one tick (wall at -3.5..-4.5, mine at -6.5)
    sim.projectiles.push({
      id: 777,
      weapon: 'discus',
      ownerId: shooter.id,
      team: 'crimson_talon',
      pos: { x: 0, y: wallY, z: -2.0 },
      prevPos: { x: 0, y: wallY, z: -2.0 },
      vel: { x: 0, y: 0, z: -330 },
      age: 0.2,
      maxAge: 2.0,
      bouncesLeft: 0,
      active: true,
    });

    const events = sim.step(PHYSICS.FIXED_DT, new Map());
    // Mine behind the wall MUST remain intact and un-detonated!
    expect(sim.mines.length).toBe(1);
    expect(sim.mines[0].active).toBe(true);
    const mineDiscEvs = events.filter((e) => e.kind === 'weapon' && e.event.type === 'mine_explode');
    expect(mineDiscEvs.length).toBe(0);
    // Only the single discus wall impact explosion occurs
    const explodeEvs = events.filter((e) => e.kind === 'weapon' && e.event.type === 'explode');
    expect(explodeEvs.length).toBe(1);
  });
});
