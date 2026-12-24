import { describe, expect, it } from 'vitest';
import {
  computeAirAbsorptionHz,
  computeDopplerRate,
  computeReverbSend,
  computeSpeedOfSoundDelay,
  selectVoiceSlot,
  SPEED_OF_SOUND,
  type VoiceSlotMeta,
} from '../audio';
import { BASES, createBaseColliders } from '../config';
import { getSurfaceType } from '../surface';
import { getHeight } from '../terrain';

describe('3D Spatial Audio physics & voice-pool allocation (STARCREST-015/016)', () => {
  it('computes approaching & receding radial Doppler pitch shift clamped to [0.72, 1.45]', () => {
    const listenerPos = { x: 0, y: 10, z: 0 };
    const listenerVel = { x: 0, y: 0, z: 0 };

    // Projectile approaching straight toward listener along -Z -> rate > 1.0
    const approach = computeDopplerRate(
      { x: 0, y: 10, z: 40 },
      { x: 0, y: 0, z: -90 },
      listenerPos,
      listenerVel
    );
    expect(approach).toBeGreaterThan(1.15);
    expect(approach).toBeLessThanOrEqual(1.45);

    // Projectile receding away from listener along +Z -> rate < 1.0
    const recede = computeDopplerRate(
      { x: 0, y: 10, z: 40 },
      { x: 0, y: 0, z: 90 },
      listenerPos,
      listenerVel
    );
    expect(recede).toBeLessThan(0.88);
    expect(recede).toBeGreaterThanOrEqual(0.72);

    // Extreme supersonic relative velocity clamps safely to [0.72, 1.45]
    const extremeApproach = computeDopplerRate(
      { x: 0, y: 10, z: 20 },
      { x: 0, y: 0, z: -900 },
      listenerPos,
      listenerVel
    );
    expect(extremeApproach).toBe(1.45);

    const extremeRecede = computeDopplerRate(
      { x: 0, y: 10, z: 20 },
      { x: 0, y: 0, z: 900 },
      listenerPos,
      listenerVel
    );
    expect(extremeRecede).toBe(0.72);

    // Very close source (< 0.5m) returns 1.0 safely without division spike
    expect(
      computeDopplerRate({ x: 0.1, y: 10, z: 0.1 }, { x: 50, y: 0, z: 0 }, listenerPos, listenerVel)
    ).toBe(1.0);
  });

  it('computes speed-of-sound propagation delay (> 25m, capped at 0.45s)', () => {
    expect(computeSpeedOfSoundDelay(10, true)).toBe(0);
    expect(computeSpeedOfSoundDelay(25, true)).toBe(0);
    expect(computeSpeedOfSoundDelay(100, false)).toBe(0);
    expect(computeSpeedOfSoundDelay(100, true)).toBeCloseTo(100 / SPEED_OF_SOUND, 4);
    expect(computeSpeedOfSoundDelay(300, true)).toBe(0.45);
  });

  it('computes monotonic air-absorption LPF cutoff from 18 kHz close down to 850 Hz far', () => {
    const near = computeAirAbsorptionHz(0);
    const mid = computeAirAbsorptionHz(120);
    const far = computeAirAbsorptionHz(240);
    const extreme = computeAirAbsorptionHz(600);

    expect(near).toBe(18000);
    expect(mid).toBeLessThan(near);
    expect(mid).toBeGreaterThan(far);
    expect(far).toBeCloseTo(18000 * 0.055, 0);
    expect(extreme).toBe(850);
  });

  it('scales alpine reverb send with distance and boosts explosions', () => {
    const near = computeReverbSend(0, false);
    const far = computeReverbSend(160, false);
    const blast = computeReverbSend(80, true);
    const normal = computeReverbSend(80, false);

    expect(near).toBeCloseTo(0.06, 3);
    expect(far).toBeCloseTo(0.58, 3);
    expect(blast).toBeGreaterThan(normal);
  });

  it('allocates free/expired voice slots first and steals lowest-priority oldest slot when full', () => {
    const slots: VoiceSlotMeta[] = [
      { active: true, priority: 1, startedAt: 1.0, endAt: 5.0 },
      { active: true, priority: 3, startedAt: 2.0, endAt: 5.0 },
      { active: true, priority: 3, startedAt: 1.5, endAt: 5.0 },
      { active: true, priority: 2, startedAt: 0.5, endAt: 5.0 },
    ];

    // Priority 1 should steal slot 2 (priority 3, oldest startedAt=1.5)
    expect(selectVoiceSlot(slots, 1, 2.5)).toBe(2);

    // If all slots hold priority 0, a priority 2 sound cannot steal them
    const highOnly: VoiceSlotMeta[] = [
      { active: true, priority: 0, startedAt: 1.0, endAt: 5.0 },
      { active: true, priority: 0, startedAt: 1.2, endAt: 5.0 },
    ];
    expect(selectVoiceSlot(highOnly, 2, 2.5)).toBe(-1);

    // Expired slot is immediately reused regardless of priority
    expect(selectVoiceSlot(highOnly, 3, 5.5)).toBe(0);
  });

  it('classifies base platforms/ramps as metal and alpine slopes as snow/rock/grass accurately', () => {
    const colliders = createBaseColliders();
    const flagStand = BASES.crimson_talon.flagStand;
    expect(getSurfaceType(flagStand, colliders)).toBe('metal');

    // High snowy perimeter ridge -> snow or rock depending on slope
    let sawSnow = false;
    let sawGrass = false;
    let sawRock = false;
    for (let x = -220; x <= 220; x += 20) {
      for (let z = -220; z <= 220; z += 20) {
        const y = getHeight(x, z);
        const surf = getSurfaceType({ x, y, z }, colliders);
        if (surf === 'snow') sawSnow = true;
        if (surf === 'grass') sawGrass = true;
        if (surf === 'rock') sawRock = true;
      }
    }
    expect(sawSnow).toBe(true);
    expect(sawGrass || sawRock).toBe(true);
  });
});
