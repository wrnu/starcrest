import { describe, expect, it } from 'vitest';
import { ARMOR_CLASSES, BASES, DEATH_DROPS, PHYSICS, REPAIR_KIT } from '../config';
import { computeCraterDamage, createPhysicsStepResult, stepActorPhysics } from '../physics';
import { MatchSimulation } from '../sim';
import { getHeight, getNormal } from '../terrain';
import type { PlayerCommand } from '../types';

function idleCmd(seq: number, tick: number, overrides: Partial<PlayerCommand> = {}): PlayerCommand {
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

describe('STARCREST-062 Cratering, Field Repair Kit ([H]) & Scavengable Death Drops', () => {
  it('deals ZERO cratering damage on slope-matched 80 m/s Tap-to-Ski catches (Tap-to-Ski canon)', () => {
    const sim = new MatchSimulation({ seed: 6201, teamSize: 2, botBackfill: false });
    const player = sim.addHumanPlayer('p1', 'Skier', 'crimson_talon');

    // Locate a steep downhill valley slope and align 80 m/s velocity tangent to the slope normal
    let bestX = 0;
    let bestZ = 180;
    let bestSlope = 0;
    for (let z = 120; z <= 320; z += 10) {
      const n = getNormal(0, z);
      const slope = Math.hypot(n.x, n.z);
      if (slope > bestSlope) {
        bestSlope = slope;
        bestZ = z;
      }
    }
    const n = getNormal(bestX, bestZ);
    const groundY = getHeight(bestX, bestZ);
    // Construct an 80 m/s vector strictly tangent to the slope surface (v . n = 0)
    const tx = 0;
    const tz = -1;
    const tDotN = tx * n.x + tz * n.z;
    const rawX = tx - tDotN * n.x;
    const rawY = -tDotN * n.y;
    const rawZ = tz - tDotN * n.z;
    const tLen = Math.hypot(rawX, rawY, rawZ);
    const speed = 80;

    player.pos = { x: bestX, y: groundY + 0.15, z: bestZ };
    player.vel = {
      x: (rawX / tLen) * speed,
      y: (rawY / tLen) * speed - 0.5,
      z: (rawZ / tLen) * speed,
    };
    player.grounded = false;
    player.skiPulseTimer = PHYSICS.SKI_PULSE_SEC;
    player.skiChain = 2;

    const startHp = player.health;
    const res = createPhysicsStepResult();
    stepActorPhysics(
      player,
      { forward: 0, right: 0, jumpPressed: true, jet: false, yaw: 0, pitch: 0, fire: false },
      PHYSICS.FIXED_DT,
      sim.colliders,
      res
    );

    expect(res.impactKind).toBe('none');
    expect(res.impactSpeed).toBe(0);
    expect(player.health).toBe(startHp);
  });

  it('applies authoritative crater damage on flat vertical slam, Shield Pack does NOT absorb cratering (1998 T1), and lethal slam drops flag + spawns drop', () => {
    const sim = new MatchSimulation({ seed: 6202, teamSize: 2, botBackfill: false });
    const p1 = sim.addHumanPlayer('p1', 'Dropper', 'crimson_talon');
    const base = BASES.crimson_talon.center;

    // Pure formula check for vn = 36 m/s on Medium (mass = 1.0)
    const expectedDmg = computeCraterDamage(36, 'ground', ARMOR_CLASSES.medium.mass);
    expect(expectedDmg).toBe(Math.round((36 - 24) * 2.25 * 1.0)); // 27 HP

    // 1. Unshielded flat drop onto flat base plateau
    const gy = getHeight(base.x + 20, base.z - 20);
    p1.pos = { x: base.x + 20, y: gy + 0.2, z: base.z - 20 };
    p1.vel = { x: 0, y: -36, z: 0 };
    p1.grounded = false;
    p1.health = 120;

    const inputs = new Map<string, PlayerCommand>();
    inputs.set(p1.id, idleCmd(1, 1));
    const evs1 = sim.step(PHYSICS.FIXED_DT, inputs);
    const craterEv1 = evs1.find((e) => e.kind === 'weapon' && e.event.type === 'crater');
    expect(craterEv1).toBeDefined();
    expect(p1.health).toBeLessThan(120);
    const unshieldedLoss = 120 - p1.health;

    // 2. Shield Pack active does NOT absorb crater damage in 1998 T1 (full HP damage, zero crater energy drain)
    p1.pos = { x: base.x + 20, y: gy + 0.2, z: base.z - 20 };
    p1.vel = { x: 0, y: -36, z: 0 };
    p1.grounded = false;
    p1.health = 120;
    p1.pack = 'shield';
    p1.packActive = true;
    p1.energy = 100;
    inputs.set(p1.id, idleCmd(2, 2));
    sim.step(PHYSICS.FIXED_DT, inputs);
    const shieldedLoss = 120 - p1.health;
    expect(shieldedLoss).toBe(unshieldedLoss);
    // Only 1 tick of passive shield drain (4.5 * 1/60 = 0.075 EN), zero crater absorption drain
    expect(p1.energy).toBeCloseTo(100 - 4.5 * PHYSICS.FIXED_DT, 2);

    // 3. Lethal crater slam kills actor, drops enemy flag, and spawns a scavengable death drop
    p1.packActive = false;
    p1.health = 15;
    p1.pos = { x: base.x + 20, y: gy + 0.2, z: base.z - 20 };
    p1.vel = { x: 0, y: -42, z: 0 };
    p1.grounded = false;
    sim.ctf.flags.azure_spire.status = 'CARRIED';
    sim.ctf.flags.azure_spire.carrierId = p1.id;

    inputs.set(p1.id, idleCmd(3, 3));
    const evs3 = sim.step(PHYSICS.FIXED_DT, inputs);
    expect(p1.alive).toBe(false);
    expect(sim.ctf.flags.azure_spire.status).toBe('DROPPED');
    expect(sim.droppedPacks.length).toBe(1);
    expect(evs3.some((e) => e.kind === 'weapon' && e.event.type === 'crater' && e.event.lethal)).toBe(true);
  });

  it('heals +35% max HP over 2.5s via Field Repair Kit ([H]), does not waste at full HP, and refills at powered terminal', () => {
    const sim = new MatchSimulation({ seed: 6203, teamSize: 2, botBackfill: false });
    const p1 = sim.addHumanPlayer('p1', 'Medic', 'crimson_talon');
    const inputs = new Map<string, PlayerCommand>();

    // Pressing [H] at full HP does NOT waste the Repair Kit
    expect(p1.repairKits).toBe(REPAIR_KIT.MAX_KITS);
    inputs.set(p1.id, idleCmd(1, 1, { useRepairKit: true }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(p1.repairKits).toBe(1);
    expect(p1.repairKitTimer).toBe(0);

    // Wounded player uses [H] -> heals +35% max HP over 2.5s
    p1.health = 50;
    inputs.set(p1.id, idleCmd(2, 2, { useRepairKit: true }));
    const useEvs = sim.step(PHYSICS.FIXED_DT, inputs);
    expect(p1.repairKits).toBe(0);
    expect(p1.repairKitTimer).toBeGreaterThan(2.4);
    expect(useEvs.some((e) => e.kind === 'weapon' && e.event.type === 'repair_kit_use')).toBe(true);

    for (let t = 0; t < 160; t++) {
      inputs.set(p1.id, idleCmd(3 + t, 3 + t));
      sim.step(PHYSICS.FIXED_DT, inputs);
    }
    expect(p1.repairKitTimer).toBe(0);
    expect(p1.health).toBeCloseTo(50 + p1.maxHealth * REPAIR_KIT.HEAL_FRACTION, 0);

    // Standing at powered base terminal refills Repair Kit back to 1
    const term = BASES.crimson_talon.inventoryStations[0];
    p1.pos = { x: term.x, y: term.y, z: term.z };
    inputs.set(p1.id, idleCmd(200, 200));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(p1.repairKits).toBe(1);
  });

  it('spawns scavengable death drop on kill, refills ammo/grenades/mines on touch, and expires at 30s', () => {
    const sim = new MatchSimulation({ seed: 6204, teamSize: 2, botBackfill: false });
    const victim = sim.addHumanPlayer('v1', 'Fallen', 'azure_spire');
    const scavenger = sim.addHumanPlayer('s1', 'Scavenger', 'crimson_talon');
    const dropPos = { x: 20, y: getHeight(20, 20), z: 20 };
    victim.pos = { ...dropPos };
    const drop = sim.spawnDeathDrop(victim);
    expect(sim.droppedPacks.length).toBe(1);

    // Scavenger walks over drop while missing ammo, grenades, mines, and repair kit
    scavenger.pos = { x: drop.pos.x + 0.5, y: drop.pos.y, z: drop.pos.z };
    scavenger.ammo.discus = 5;
    scavenger.beltGrenades = 1;
    scavenger.mines = 1;
    scavenger.repairKits = 0;
    const inputs = new Map<string, PlayerCommand>();
    inputs.set(scavenger.id, idleCmd(1, 1));
    const evs = sim.step(PHYSICS.FIXED_DT, inputs);

    expect(sim.droppedPacks.length).toBe(0);
    expect(scavenger.ammo.discus).toBeGreaterThan(5);
    expect(scavenger.beltGrenades).toBe(2);
    expect(scavenger.mines).toBe(2);
    expect(scavenger.repairKits).toBe(1);
    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'drop_pickup')).toBe(true);

    // Unclaimed drop expires at 30s
    const drop2 = sim.spawnDeathDrop(victim);
    scavenger.pos = { x: -200, y: getHeight(-200, -200), z: -200 };
    drop2.age = DEATH_DROPS.LIFETIME_SEC - 0.01;
    inputs.set(scavenger.id, idleCmd(2, 2));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(sim.droppedPacks.length).toBe(0);
  });
});
