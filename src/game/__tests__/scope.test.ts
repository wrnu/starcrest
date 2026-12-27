import { describe, expect, it } from 'vitest';
import { PHYSICS } from '../config';
import { MatchSimulation } from '../sim';
import { isActorInScopeReticle, resolveScopeZoomForState } from '../weapons';

describe('Tactical Optical Scope Invariants & Reticle Precision (STARCREST-057)', () => {
  it('resets 2.5x and 5.0x scope to 1x on offline [K] K-out death, combat death, and terminal open', () => {
    const sim = new MatchSimulation({ seed: 17, teamSize: 2, botBackfill: false });
    const player = sim.addHumanPlayer('player', 'Pilot', 'crimson_talon');

    let zoomLevel: 1 | 2.5 | 5 = 5;
    expect(resolveScopeZoomForState(zoomLevel, player.alive, false)).toBe(5);

    // Simulate offline KeyK calling kOutActor synchronously between ticks
    sim.kOutActor(player.id);
    expect(player.alive).toBe(false);

    // Level-triggered invariant resets scope immediately (even without an edge transition)
    zoomLevel = resolveScopeZoomForState(zoomLevel, player.alive, false);
    expect(zoomLevel).toBe(1);

    // Stepping simulation while dead must keep zoom at 1x even if externally set to 2.5x
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(resolveScopeZoomForState(2.5, player.alive, false)).toBe(1);

    // Opening Inventory Terminal while alive and scoped resets scope to 1x
    player.alive = true;
    expect(resolveScopeZoomForState(2.5, player.alive, true)).toBe(1);
    expect(resolveScopeZoomForState(5, player.alive, true)).toBe(1);

    // Alive with terminal closed preserves active magnification
    expect(resolveScopeZoomForState(2.5, player.alive, false)).toBe(2.5);
    expect(resolveScopeZoomForState(5, player.alive, false)).toBe(5);
  });

  it('locks on-reticle actors but rejects off-reticle actors 2-4 deg away in 2.5x and 5.0x scope', () => {
    const eye = { x: 0, y: 20, z: 0 };
    const look = { x: 0, y: 0, z: -1 };
    const maxDist = 500;

    // Directly centered actors lock cleanly at close and long range
    expect(isActorInScopeReticle(eye, look, { x: 0, y: 20, z: -30 }, 2.5, maxDist)).toBe(true);
    expect(isActorInScopeReticle(eye, look, { x: 0.9, y: 20, z: -35 }, 2.5, maxDist)).toBe(true);
    expect(isActorInScopeReticle(eye, look, { x: 0, y: 20, z: -260 }, 5, maxDist)).toBe(true);

    // Off-reticle actors at 2°, 3°, and 4° never steal rangefinder lock in 2.5x or 5.0x
    for (const deg of [2, 3, 4]) {
      const rad = (deg * Math.PI) / 180;
      for (const dist of [80, 150, 250]) {
        const offCenter = {
          x: Math.sin(rad) * dist,
          y: 20,
          z: -Math.cos(rad) * dist,
        };
        expect(isActorInScopeReticle(eye, look, offCenter, 2.5, maxDist)).toBe(false);
        expect(isActorInScopeReticle(eye, look, offCenter, 5, maxDist)).toBe(false);
      }
    }

    // Angular lock cone tightens inversely with magnification:
    // 0.25° (~4.36 mils) at 350m (~1.53m lateral) locks in 2.5x (~5.6 mils) but NOT 5.0x (~2.8 mils)
    const radQuarterDeg = (0.25 * Math.PI) / 180;
    const subtleOffset = {
      x: Math.sin(radQuarterDeg) * 350,
      y: 20,
      z: -Math.cos(radQuarterDeg) * 350,
    };
    expect(isActorInScopeReticle(eye, look, subtleOffset, 2.5, maxDist)).toBe(true);
    expect(isActorInScopeReticle(eye, look, subtleOffset, 5, maxDist)).toBe(false);

    // Occluded actor beyond terrain/structure maxDist or behind camera never locks
    expect(isActorInScopeReticle(eye, look, { x: 0, y: 20, z: -180 }, 5, 120)).toBe(false);
    expect(isActorInScopeReticle(eye, look, { x: 0, y: 20, z: 40 }, 2.5, maxDist)).toBe(false);
  });
});
