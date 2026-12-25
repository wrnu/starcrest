import { describe, expect, it } from 'vitest';
import { BASES, PHYSICS } from '../config';
import { MatchSimulation } from '../sim';
import type { PlayerCommand } from '../types';

function makeCmd(seq: number, overrides: Partial<PlayerCommand> = {}): PlayerCommand {
  return {
    seq,
    tick: seq,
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

describe('MatchSimulation (STARCREST-032)', () => {
  it('runs deterministically with the same seed and identical human commands', () => {
    const simA = new MatchSimulation({ seed: 4242, teamSize: 5, botBackfill: true });
    const simB = new MatchSimulation({ seed: 4242, teamSize: 5, botBackfill: true });

    simA.addHumanPlayer('p1', 'Alpha', 'crimson_talon');
    simB.addHumanPlayer('p1', 'Alpha', 'crimson_talon');

    for (let t = 1; t <= 90; t++) {
      const cmd = makeCmd(t, {
        forward: 1,
        jumpPressed: t % 20 === 1,
        jet: t >= 30 && t <= 45,
        fire: t === 50 || t === 55,
        weapon: t >= 50 ? 'chaingun' : 'discus',
      });
      const inputs = new Map<string, PlayerCommand>([['p1', cmd]]);
      simA.step(PHYSICS.FIXED_DT, inputs);
      simB.step(PHYSICS.FIXED_DT, inputs);
    }

    expect(simA.actors.length).toBe(simB.actors.length);
    for (let i = 0; i < simA.actors.length; i++) {
      expect(simA.actors[i].id).toBe(simB.actors[i].id);
      expect(simA.actors[i].pos.x).toBeCloseTo(simB.actors[i].pos.x, 6);
      expect(simA.actors[i].pos.y).toBeCloseTo(simB.actors[i].pos.y, 6);
      expect(simA.actors[i].pos.z).toBeCloseTo(simB.actors[i].pos.z, 6);
      expect(simA.actors[i].vel.x).toBeCloseTo(simB.actors[i].vel.x, 6);
    }
    expect(simA.projectiles.length).toBe(simB.projectiles.length);
  });

  it('replaces bots on human join and drops carried flag + restores bot on human disconnect', () => {
    const sim = new MatchSimulation({ seed: 99, teamSize: 5, botBackfill: true });
    expect(sim.actors.length).toBe(10);
    expect(sim.actors.filter((a) => a.team === 'crimson_talon').length).toBe(5);
    expect(sim.actors.filter((a) => a.team === 'azure_spire').length).toBe(5);

    const p1 = sim.addHumanPlayer('h1', 'Falcon', 'crimson_talon');
    expect(p1.controller).toBe('human');
    expect(sim.actors.filter((a) => a.team === 'crimson_talon').length).toBe(5);
    expect(sim.actors.filter((a) => a.team === 'crimson_talon' && a.controller === 'bot').length).toBe(4);

    // Give Falcon the enemy Azure Spire flag
    p1.pos = { ...BASES.azure_spire.flagStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(sim.ctf.flags.azure_spire.carrierId).toBe('h1');

    // Disconnect Falcon -> flag must drop unconditionally & bot backfill restores 5 CT actors
    const removed = sim.removeHumanPlayer('h1');
    expect(removed).toBe(true);
    expect(sim.ctf.flags.azure_spire.status).toBe('DROPPED');
    expect(sim.ctf.flags.azure_spire.carrierId).toBeNull();
    expect(sim.actors.filter((a) => a.team === 'crimson_talon').length).toBe(5);
    expect(sim.actors.filter((a) => a.team === 'crimson_talon' && a.controller === 'bot').length).toBe(5);
  });

  it('supports Private No-Bots mode (0 bots) and symmetrical CTF captures for both Crimson and Azure', () => {
    const sim = new MatchSimulation({ seed: 77, teamSize: 5, botBackfill: false });
    expect(sim.actors.length).toBe(0);

    const crimsonHuman = sim.addHumanPlayer('h1', 'Vanguard', 'crimson_talon');
    const azureHuman = sim.addHumanPlayer('h2', 'Glacier', 'azure_spire');
    expect(sim.actors.length).toBe(2);
    expect(sim.actors.every((a) => a.controller === 'human')).toBe(true);

    // 1. Azure Spire human grabs Crimson Talon flag and captures at Azure Spire stand
    azureHuman.pos = { ...BASES.crimson_talon.flagStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.crimson_talon.status).toBe('CARRIED');
    expect(sim.ctf.flags.crimson_talon.carrierId).toBe('h2');

    azureHuman.pos = { ...BASES.azure_spire.flagStand };
    const azCapEvents = sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.score.azure_spire).toBe(1);
    expect(
      azCapEvents.some(
        (e) => e.kind === 'ctf' && e.event.type === 'flag_capture' && e.event.scoringTeam === 'azure_spire'
      )
    ).toBe(true);

    // 2. Crimson Talon human grabs Azure Spire flag and captures at Crimson Talon stand
    crimsonHuman.pos = { ...BASES.azure_spire.flagStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.azure_spire.status).toBe('CARRIED');

    crimsonHuman.pos = { ...BASES.crimson_talon.flagStand };
    const ctCapEvents = sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.score.crimson_talon).toBe(1);
    expect(
      ctCapEvents.some(
        (e) => e.kind === 'ctf' && e.event.type === 'flag_capture' && e.event.scoringTeam === 'crimson_talon'
      )
    ).toBe(true);
  });

  it('enforces team switch flag drop, balance guard, quick-comms cooldown, and bounded spawn lead', () => {
    const sim = new MatchSimulation({ seed: 123, teamSize: 5, botBackfill: true });
    sim.addHumanPlayer('h1', 'Pilot1', 'crimson_talon');
    const h2 = sim.addHumanPlayer('h2', 'Pilot2', 'azure_spire');
    const h3 = sim.addHumanPlayer('h3', 'Pilot3', 'azure_spire');
    expect(h2.team).toBe('azure_spire');
    expect(h3.team).toBe('azure_spire');

    // Azure has 2 humans, Crimson has 1 -> h1 switching to Azure must be rejected (2 > 1)
    const denied = sim.switchTeam('h1', 'azure_spire');
    expect(denied.ok).toBe(false);

    // h2 switching from Azure (2) to Crimson (1) is allowed and drops carried flag first
    h2.pos = { ...BASES.crimson_talon.flagStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.crimson_talon.carrierId).toBe('h2');

    const allowed = sim.switchTeam('h2', 'crimson_talon');
    expect(allowed.ok).toBe(true);
    expect(h2.team).toBe('crimson_talon');
    expect(sim.ctf.flags.crimson_talon.status).toBe('DROPPED');

    // Quick-comms >= 2.0s cooldown enforcement
    const c1 = sim.queueQuickComm('h1', 'S');
    const c2 = sim.queueQuickComm('h1', 'D');
    expect(c1).not.toBeNull();
    expect(c2).toBeNull();

    // Advance 2.1s -> comms allowed again
    for (let i = 0; i < 126; i++) {
      sim.step(PHYSICS.FIXED_DT, new Map());
    }
    expect(sim.queueQuickComm('h1', 'D')).not.toBeNull();

    // Bounded server spawn lead (clamped <= 60ms)
    const simNoLead = new MatchSimulation({ seed: 55, teamSize: 5, botBackfill: false });
    const simWithLead = new MatchSimulation({ seed: 55, teamSize: 5, botBackfill: false });
    simNoLead.addHumanPlayer('s1', 'Shooter', 'crimson_talon');
    simWithLead.addHumanPlayer('s1', 'Shooter', 'crimson_talon');

    const fireMap = new Map<string, PlayerCommand>([
      ['s1', makeCmd(1, { fire: true, weapon: 'discus', yaw: 0, pitch: 0 })],
    ]);
    simNoLead.step(PHYSICS.FIXED_DT, fireMap);
    // Request huge 0.5s lead -> must clamp to 0.06s (~5.1m ahead for 85 m/s discus)
    simWithLead.step(PHYSICS.FIXED_DT, fireMap, new Map([['s1', 0.5]]));

    expect(simNoLead.projectiles.length).toBe(1);
    expect(simWithLead.projectiles.length).toBe(1);
    const dz = Math.abs(simWithLead.projectiles[0].pos.z - simNoLead.projectiles[0].pos.z);
    expect(dz).toBeGreaterThan(4.5);
    expect(dz).toBeLessThan(6.0);
  });

  it('rejects equal-team stacking (1v1 -> 2v0, 2v2 -> 3v1) without dropping flags while allowing balanced switches', () => {
    const sim = new MatchSimulation({ seed: 303, teamSize: 5, botBackfill: false });
    const h1 = sim.addHumanPlayer('h1', 'SoloOne', 'crimson_talon');

    // 1v0 -> 0v1 (solo player swapping teams) must still be allowed
    expect(sim.switchTeam('h1', 'azure_spire').ok).toBe(true);
    expect(h1.team).toBe('azure_spire');
    expect(sim.switchTeam('h1', 'crimson_talon').ok).toBe(true);
    expect(h1.team).toBe('crimson_talon');

    // 1v1 -> 2v0 must be rejected and must NOT drop carried flag
    const h2 = sim.addHumanPlayer('h2', 'Duelist', 'azure_spire');
    h1.pos = { ...BASES.azure_spire.flagStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.azure_spire.carrierId).toBe('h1');

    const denied1v1 = sim.switchTeam('h1', 'azure_spire');
    expect(denied1v1.ok).toBe(false);
    expect(h1.team).toBe('crimson_talon');
    expect(sim.ctf.flags.azure_spire.carrierId).toBe('h1');

    // 2v2 -> 3v1 must also be rejected
    sim.addHumanPlayer('h3', 'Wing1', 'crimson_talon');
    sim.addHumanPlayer('h4', 'Wing2', 'azure_spire');
    expect(sim.switchTeam('h2', 'crimson_talon').ok).toBe(false);
    expect(h2.team).toBe('azure_spire');
  });

  it('executes catch-up command batches sequentially (preserving fire clicks and 1:1 physics steps)', () => {
    const simBatch = new MatchSimulation({ seed: 808, teamSize: 5, botBackfill: false });
    const simSerial = new MatchSimulation({ seed: 808, teamSize: 5, botBackfill: false });
    simBatch.addHumanPlayer('h1', 'Pilot', 'crimson_talon');
    simSerial.addHumanPlayer('h1', 'Pilot', 'crimson_talon');

    const cmd1 = makeCmd(1, { forward: 1, jumpPressed: true, fire: true, weapon: 'discus' });
    const cmd2 = makeCmd(2, { forward: 1, jumpPressed: false, fire: false, weapon: 'discus' });

    simBatch.step(PHYSICS.FIXED_DT, new Map([['h1', [cmd1, cmd2]]]));

    simSerial.step(PHYSICS.FIXED_DT, new Map([['h1', cmd1]]));
    simSerial.step(PHYSICS.FIXED_DT, new Map([['h1', cmd2]]));

    const aBatch = simBatch.getActorById('h1')!;
    const aSerial = simSerial.getActorById('h1')!;

    // Fire click on cmd1 must NOT be dropped by cmd2(fire=false)
    expect(simBatch.projectiles.length).toBe(1);
    expect(simSerial.projectiles.length).toBe(1);

    // 2 sequential FIXED_DT physics steps must match 2 serial ticks 1:1
    expect(aBatch.pos.x).toBeCloseTo(aSerial.pos.x, 5);
    expect(aBatch.pos.y).toBeCloseTo(aSerial.pos.y, 5);
    expect(aBatch.pos.z).toBeCloseTo(aSerial.pos.z, 5);
    expect(aBatch.vel.y).toBeCloseTo(aSerial.vel.y, 5);
  });
});
