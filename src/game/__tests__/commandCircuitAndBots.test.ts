import { describe, expect, it } from 'vitest';
import { applyArmorClassToActor, BASES, PHYSICS } from '../config';
import { computeBotInput } from '../bots';
import { MatchSimulation } from '../sim';
import { getHeight } from '../terrain';
import type { PlayerCommand } from '../types';
import { resolveScopeZoomForState } from '../weapons';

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

describe('STARCREST-065 Command Circuit, Remote Turret Piloting, Responsive Bot Orders & Flag-Passing', () => {
  it('allows remote piloting of online Base Turret & Deployable Turret, freezes trooper, auto-exits on >25 burst damage/destruction, and resets scope', () => {
    expect(resolveScopeZoomForState(5, true, false, true, false)).toBe(1);
    expect(resolveScopeZoomForState(2.5, true, false, false, true)).toBe(1);
    expect(resolveScopeZoomForState(5, true, false, false, false)).toBe(5);

    const sim = new MatchSimulation({ seed: 6501, teamSize: 2, botBackfill: false });
    const pilot = sim.addHumanPlayer('p1', 'Commander', 'crimson_talon');
    const enemy = sim.addHumanPlayer('e1', 'Attacker', 'azure_spire');
    const startPos = { ...pilot.pos };

    // 1. Pilot Base Turret 0
    const baseTurret = sim.baseSystems.teams.crimson_talon.turrets[0];
    expect(sim.setTurretControl(pilot.id, baseTurret.id)).toBe(true);
    expect(pilot.controlledTurretId).toBe(baseTurret.id);

    const inputs = new Map<string, PlayerCommand>();
    inputs.set(
      pilot.id,
      cmd(1, 1, { forward: 1, right: 1, jumpPressed: true, yaw: 1.25, pitch: 0.35, fire: true })
    );
    sim.step(PHYSICS.FIXED_DT, inputs);

    // Trooper stays frozen horizontally while turret aims & fires bolt credited to pilot
    expect(Math.hypot(pilot.pos.x - startPos.x, pilot.pos.z - startPos.z)).toBeLessThan(0.05);
    expect(baseTurret.yaw).toBeCloseTo(1.25, 2);
    expect(baseTurret.pitch).toBeCloseTo(0.35, 2);
    expect(sim.projectiles.some((p) => p.fromTurret && p.ownerId === pilot.id)).toBe(true);

    // 2. Taking > 25 burst damage while piloting auto-disengages remote turret link!
    sim.projectiles = [];
    pilot.health = 100;
    // Shoot pilot point-blank with enemy discus
    enemy.pos = { x: pilot.pos.x, y: pilot.pos.y, z: pilot.pos.z - 3 };
    enemy.yaw = Math.PI;
    enemy.pitch = 0;
    inputs.set(pilot.id, cmd(2, 2));
    inputs.set(enemy.id, cmd(2, 2, { fire: true, yaw: Math.PI, pitch: 0, weapon: 'discus' }));
    for (let i = 0; i < 6; i++) {
      inputs.set(pilot.id, cmd(2 + i, 2 + i));
      inputs.set(enemy.id, cmd(2 + i, 2 + i, { fire: i === 0, yaw: Math.PI, pitch: 0, weapon: 'discus' }));
      sim.step(PHYSICS.FIXED_DT, inputs);
      if (pilot.controlledTurretId === null) break;
    }
    expect(pilot.controlledTurretId).toBeNull();

    // 3. Pilot a Deployable Turret & verify auto-exit on turret destruction
    pilot.alive = true;
    pilot.health = 120;
    applyArmorClassToActor(pilot, 'medium', 'deploy_turret');
    pilot.pos = { x: 10, y: getHeight(10, 420), z: 420 };
    inputs.set(pilot.id, cmd(20, 20, { deployPack: true, pitch: -0.5 }));
    inputs.delete(enemy.id);
    sim.step(PHYSICS.FIXED_DT, inputs);
    const depTurret = sim.deployables.find((d) => d.kind === 'turret')!;
    expect(depTurret).toBeDefined();
    expect(sim.setTurretControl(pilot.id, depTurret.id)).toBe(true);

    inputs.set(pilot.id, cmd(21, 21, { yaw: -0.9, pitch: 0.2, fire: true }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(depTurret.yaw).toBeCloseTo(-0.9, 2);

    // Destroy deployable turret -> auto-exits turret control next tick
    depTurret.health = 0;
    depTurret.active = false;
    inputs.set(pilot.id, cmd(22, 22));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(pilot.controlledTurretId).toBeNull();
  });

  it('redirects bots to honor [V] Quick-Comms & Command Circuit orders (repair_gen, defend_flag, attack_gen)', () => {
    const sim = new MatchSimulation({ seed: 6502, teamSize: 5, botBackfill: true });
    const player = sim.addHumanPlayer('p1', 'Leader', 'crimson_talon');

    // Damage Crimson Talon generator and issue [V][G] Repair our generator!
    const ownGen = sim.baseSystems.teams.crimson_talon.generator;
    ownGen.health = 300;
    const ev = sim.queueQuickComm(player.id, 'G');
    expect(ev).not.toBeNull();
    expect(sim.teamOrders.crimson_talon?.kind).toBe('repair_gen');

    const repairBot = sim.actors.find(
      (a) => a.controller === 'bot' && a.team === 'crimson_talon' && a.pack === 'repair'
    )!;
    expect(repairBot).toBeDefined();
    repairBot.pos = { x: ownGen.pos.x + 6, y: ownGen.pos.y, z: ownGen.pos.z };
    const botIn = computeBotInput(
      repairBot,
      sim.actors,
      sim.ctf,
      PHYSICS.FIXED_DT,
      sim.baseSystems,
      sim.teamOrders.crimson_talon,
      sim.deployables
    );
    expect(botIn.packToggle).toBe(true); // Activates Repair Pack on generator!

    // Issue [V][R] Attack their generator!
    sim.tick += 200; // bypass 2s comm cooldown
    sim.queueQuickComm(player.id, 'R');
    expect(sim.teamOrders.crimson_talon?.kind).toBe('attack_gen');
  });

  it('low-HP bot flag carrier passes the enemy flag to a nearby allied human', () => {
    const sim = new MatchSimulation({ seed: 6503, teamSize: 3, botBackfill: true });
    const human = sim.addHumanPlayer('p1', 'Receiver', 'crimson_talon');
    const bot = sim.actors.find((a) => a.controller === 'bot' && a.team === 'crimson_talon')!;

    const gy = getHeight(0, 120);
    bot.pos = { x: 0, y: gy, z: 120 };
    bot.vel = { x: 0, y: 0, z: 12 };
    bot.health = bot.maxHealth * 0.2; // < 35% HP!
    human.pos = { x: 0, y: getHeight(0, 134), z: 134 }; // 14m away toward home base
    human.vel = { x: 0, y: 0, z: 25 };

    sim.ctf.flags.azure_spire.status = 'CARRIED';
    sim.ctf.flags.azure_spire.carrierId = bot.id;

    const botIn = computeBotInput(
      bot,
      sim.actors,
      sim.ctf,
      PHYSICS.FIXED_DT,
      sim.baseSystems,
      null,
      sim.deployables
    );
    expect(botIn.passFlag).toBe(true);

    // Stepping simulation actually tosses the flag into DROPPED state with carrier lockout
    const inputs = new Map<string, PlayerCommand>();
    inputs.set(human.id, cmd(1, 1));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(sim.ctf.flags.azure_spire.status).toBe('DROPPED');
    expect(sim.ctf.flags.azure_spire.pickupLockoutId).toBe(bot.id);
    expect(BASES.crimson_talon.center.z).toBeGreaterThan(0);
  });
});
