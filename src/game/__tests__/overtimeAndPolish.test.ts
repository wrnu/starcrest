import { describe, expect, it } from 'vitest';
import { OVERTIME_MAX_SEC } from '../config';
import { createCtfState, stepCtf } from '../ctf';
import { DEFAULT_MAP } from '../maps';
import { MatchSimulation } from '../sim';
import { detectMissileLockWarning } from '../weapons';
import {
  decodeServerSnapshot,
  encodeServerSnapshot,
  PROTOCOL_VERSION,
  type ServerSnapshot,
} from '../../net/protocol';
import type { ActorState, ProjectileState } from '../types';

function makeActor(id: string, team: 'crimson_talon' | 'azure_spire', pos = { x: 0, y: 20, z: 0 }): ActorState {
  const sim = new MatchSimulation({ seed: 1, teamSize: 1, botBackfill: true });
  const base = sim.actors.find((a) => a.team === team) ?? sim.actors[0];
  return {
    ...base,
    id,
    name: id,
    team,
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    alive: true,
    health: 120,
    maxHealth: 120,
    caps: 0,
    score: 0,
  };
}

describe('Starcrest v15 Sudden Death Overtime & Combat Polish (STARCREST-097)', () => {
  it('enters 120s Sudden Death Overtime on tied CTF at 0:00, ends immediately on next capture, and draws if cap expires', () => {
    const ctf = createCtfState(DEFAULT_MAP, 1.0);
    ctf.score.crimson_talon = 2;
    ctf.score.azure_spire = 2;
    const capper = makeActor('p1', 'crimson_talon', DEFAULT_MAP.bases.crimson_talon.flagStand);

    // Hit 0:00 while tied -> enter Overtime (not draw!)
    const evOt = stepCtf(ctf, [capper], 1.1, undefined, false, undefined, DEFAULT_MAP, 5);
    expect(ctf.winner).toBeNull();
    expect(ctf.overtime).toBe(true);
    expect(ctf.matchTimeRemaining).toBeCloseTo(OVERTIME_MAX_SEC, 2);
    expect(evOt.some((e) => e.type === 'overtime_start' && e.durationSec === OVERTIME_MAX_SEC)).toBe(true);

    // Next capture in Overtime wins immediately even though score (3) < scoreLimit (5)
    ctf.flags.azure_spire.status = 'CARRIED';
    ctf.flags.azure_spire.carrierId = capper.id;
    const evWin = stepCtf(ctf, [capper], 0.1, undefined, false, undefined, DEFAULT_MAP, 5);
    expect(ctf.score.crimson_talon).toBe(3);
    expect(ctf.winner).toBe('crimson_talon');
    expect(evWin.some((e) => e.type === 'match_end' && e.winner === 'crimson_talon')).toBe(true);

    // Unbreakable tie after full 120s Overtime cap resolves cleanly to 'draw'
    const ctfDraw = createCtfState(DEFAULT_MAP, 0.2);
    ctfDraw.score.crimson_talon = 1;
    ctfDraw.score.azure_spire = 1;
    stepCtf(ctfDraw, [], 0.5, undefined, false, undefined, DEFAULT_MAP, 5);
    expect(ctfDraw.overtime).toBe(true);
    expect(ctfDraw.winner).toBeNull();
    const evDraw = stepCtf(ctfDraw, [], OVERTIME_MAX_SEC + 1, undefined, false, undefined, DEFAULT_MAP, 5);
    expect(ctfDraw.winner).toBe('draw');
    expect(evDraw.some((e) => e.type === 'match_end' && e.winner === 'draw')).toBe(true);
  });

  it('triggers Sudden Death Overtime for tied C&H and D&D at 0:00 and resolves immediately on next score', () => {
    for (const mode of ['cnh', 'dnd'] as const) {
      const sim = new MatchSimulation({
        seed: 99,
        teamSize: 1,
        botBackfill: false,
        mode,
        scoreLimit: 100,
        timeLimitSec: 1,
      });
      sim.ctf.score.crimson_talon = 12;
      sim.ctf.score.azure_spire = 12;
      sim.ctf.matchTimeRemaining = 0.05;

      const evs1 = sim.step(0.1, new Map());
      expect(sim.ctf.overtime, `${mode} should enter overtime`).toBe(true);
      expect(sim.ctf.winner, `${mode} should not end on tie`).toBeNull();
      expect(sim.ctf.matchTimeRemaining).toBeGreaterThan(100);
      expect(
        evs1.some((e) => e.kind === 'mode' && e.event.type === 'overtime_start'),
        `${mode} should emit overtime_start mode event`
      ).toBe(true);

      // Next point breaks the tie and immediately wins
      sim.ctf.score.azure_spire = 13;
      const evs2 = sim.step(0.05, new Map());
      expect(sim.ctf.winner, `${mode} next score should win immediately`).toBe('azure_spire');
      expect(evs2.some((e) => e.kind === 'ctf' && e.event.type === 'match_end')).toBe(true);
    }
  });

  it('roundtrips overtime flag over Protocol v5 headerFlags bit 3 without bumping PROTOCOL_VERSION', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    const baseSnap: ServerSnapshot = {
      serverTick: 1200,
      ackInputSeq: 55,
      matchTimeRemaining: 118.5,
      matchEnded: false,
      overtime: true,
      winner: null,
      score: { crimson_talon: 2, azure_spire: 2 },
      rematchCountdownSec: 0,
      flags: {
        crimson_talon: {
          team: 'crimson_talon',
          status: 'AT_BASE',
          carrierSlotId: -1,
          dropTimer: 0,
          pos: { x: 0, y: 10, z: 100 },
          vel: { x: 0, y: 0, z: 0 },
        },
        azure_spire: {
          team: 'azure_spire',
          status: 'AT_BASE',
          carrierSlotId: -1,
          dropTimer: 0,
          pos: { x: 0, y: 10, z: -100 },
          vel: { x: 0, y: 0, z: 0 },
        },
      },
      actors: [],
      projectiles: [],
    };

    const encodedTrue = encodeServerSnapshot(baseSnap);
    const decodedTrue = decodeServerSnapshot(encodedTrue);
    expect(decodedTrue).not.toBeNull();
    expect(decodedTrue!.overtime).toBe(true);
    expect(decodedTrue!.matchEnded).toBe(false);
    expect(decodedTrue!.winner).toBeNull();

    const encodedFalse = encodeServerSnapshot({ ...baseSnap, overtime: false });
    const decodedFalse = decodeServerSnapshot(encodedFalse);
    expect(decodedFalse).not.toBeNull();
    expect(decodedFalse!.overtime).toBe(false);
    expect(encodedTrue.byteLength).toBe(encodedFalse.byteLength);
  });

  it('detects homing missile lock for targeted player & occupied dropship and clears when rocket expires or passes', () => {
    const mkRocket = (overrides: Partial<ProjectileState>): ProjectileState => ({
      id: 1,
      weapon: 'discus',
      fromTurret: true,
      turretKind: 'rocket',
      ownerId: 'turret_as_1',
      team: 'azure_spire',
      pos: { x: 0, y: 20, z: 60 },
      prevPos: { x: 0, y: 20, z: 62 },
      vel: { x: 0, y: 0, z: -82 },
      age: 0.4,
      maxAge: 2.6,
      bouncesLeft: 0,
      active: true,
      ...overrides,
    });

    const playerPos = { x: 0, y: 19, z: 0 };

    // 1. Direct player homing lock
    expect(
      detectMissileLockWarning(
        [mkRocket({ homingTargetId: 'local_p' })],
        'local_p',
        'crimson_talon',
        playerPos
      )
    ).toBe(true);

    // 2. Occupied dropship homing lock
    expect(
      detectMissileLockWarning(
        [mkRocket({ homingTargetId: null, homingTargetVehicleId: 7 })],
        'local_p',
        'crimson_talon',
        playerPos,
        7,
        { x: 0, y: 25, z: 0 }
      )
    ).toBe(true);

    // 3. MP spatial fallback (no homingTargetId, converging rocket within 120m & 25 deg)
    expect(
      detectMissileLockWarning(
        [mkRocket({ fromTurret: undefined, turretKind: undefined, homingTargetId: undefined, homingTargetVehicleId: undefined })],
        'local_p',
        'crimson_talon',
        playerPos
      )
    ).toBe(true);

    // 4. Clears when inactive or flying away
    expect(
      detectMissileLockWarning(
        [mkRocket({ active: false, homingTargetId: 'local_p' })],
        'local_p',
        'crimson_talon',
        playerPos
      )
    ).toBe(false);

    expect(
      detectMissileLockWarning(
        [mkRocket({ homingTargetId: undefined, homingTargetVehicleId: undefined, vel: { x: 0, y: 0, z: 82 } })],
        'local_p',
        'crimson_talon',
        playerPos
      )
    ).toBe(false);
  });
});
