import { describe, expect, it } from 'vitest';
import { hermite1D, lerpAngle, SnapshotInterpolator } from '../interpolation';
import type { ServerSnapshot, SnapshotActor } from '../protocol';

function makeSnap(tick: number, actorOverrides: Partial<SnapshotActor>): ServerSnapshot {
  const actor: SnapshotActor = {
    slotId: 1,
    team: 'azure_spire',
    controller: 'human',
    weapon: 'discus',
    role: 'capper',
    armorClass: 'medium',
    pack: 'shield',
    packActive: false,
    packCooldown: 0,
    beltGrenades: 3,
    maxHealth: 120,
    maxEnergy: 100,
    alive: true,
    grounded: true,
    skiing: true,
    jetting: false,
    outOfBounds: false,
    skiChain: 3,
    pos: { x: 0, y: 12, z: 0 },
    vel: { x: 0, y: 0, z: 60 },
    yaw: 0,
    pitch: 0,
    health: 100,
    energy: 100,
    ammo: { discus: 24, chaingun: 120, grenade: 16, laser: 18, mortar: 14, plasma: 36, elf: 0, blaster: 0, targeter: 0 },
    weaponCooldown: 0,
    jumpBufferTimer: 0,
    skiPulseTimer: 0.2,
    coyoteTimer: 0,
    respawnTimer: 0,
    kills: 0,
    deaths: 0,
    caps: 0,
    pingMs: 30,
    ...actorOverrides,
  };

  return {
    serverTick: tick,
    ackInputSeq: 0,
    matchTimeRemaining: 500,
    matchEnded: false,
    winner: null,
    score: { crimson_talon: 0, azure_spire: 0 },
    rematchCountdownSec: 0,
    flags: {
      crimson_talon: {
        team: 'crimson_talon',
        status: 'AT_BASE',
        carrierSlotId: -1,
        dropTimer: 0,
        pos: { x: 0, y: 16.4, z: 220 },
        vel: { x: 0, y: 0, z: 0 },
      },
      azure_spire: {
        team: 'azure_spire',
        status: 'AT_BASE',
        carrierSlotId: -1,
        dropTimer: 0,
        pos: { x: 0, y: 16.4, z: -220 },
        vel: { x: 0, y: 0, z: 0 },
      },
    },
    actors: [actor],
    projectiles: [],
  };
}

describe('SnapshotInterpolator (STARCREST-034)', () => {
  it('interpolates 60 m/s carved trajectories smoothly with Cubic Hermite continuity', () => {
    const dt = 0.05; // 50ms between 20 Hz snapshots
    // Exact constant-velocity check at 60 m/s
    expect(hermite1D(0, 60, 3.0, 60, dt, 0.5)).toBeCloseTo(1.5, 5);

    // Curving velocity: starts moving +X at 60 m/s, curves to +40 m/s over 50ms -> midpoint bulges ahead of linear midpoint
    const mid = hermite1D(0, 60, 2.5, 40, dt, 0.5);
    expect(mid).toBeGreaterThan(1.25);
    expect(mid).toBeLessThan(1.5);

    const interp = new SnapshotInterpolator();
    // Push 5 snapshots at 20 Hz (ticks 3, 6, 9, 12, 15 -> 50ms intervals)
    for (let i = 1; i <= 5; i++) {
      const tick = i * 3;
      const tSec = i * 0.05;
      interp.pushSnapshot(
        makeSnap(tick, {
          pos: { x: 0, y: 12, z: tSec * 60 },
          vel: { x: 0, y: 0, z: 60 },
        }),
        1000 + i * 50
      );
    }

    const sA = interp.sample(1000 + 250);
    const sB = interp.sample(1000 + 266);
    expect(sA).not.toBeNull();
    expect(sB).not.toBeNull();
    // 16ms at 60 m/s -> ~0.96m smooth forward progress
    const dz = sB!.actors[0].pos.z - sA!.actors[0].pos.z;
    expect(dz).toBeGreaterThan(0.75);
    expect(dz).toBeLessThan(1.15);
  });

  it('wraps yaw along the shortest angular path across ±π', () => {
    const mid = lerpAngle(3.05, -3.05, 0.5);
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(0.01);

    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(makeSnap(3, { yaw: 3.04 }), 1000);
    interp.pushSnapshot(makeSnap(6, { yaw: -3.04 }), 1050);
    interp.pushSnapshot(makeSnap(9, { yaw: -2.95 }), 1100);
    interp.pushSnapshot(makeSnap(12, { yaw: -2.9 }), 1150);

    const sampled = interp.sample(1110);
    expect(sampled).not.toBeNull();
    // Must stay near ±π, NEVER cross 0
    expect(Math.abs(sampled!.actors[0].yaw)).toBeGreaterThan(2.8);
  });

  it('clamps adaptive jitter delay strictly inside [70, 140]ms and caps extrapolation <= 100ms', () => {
    const interp = new SnapshotInterpolator();
    // Feed steady arrivals -> delay stays >= 70ms and <= 140ms
    for (let i = 1; i <= 10; i++) {
      interp.pushSnapshot(makeSnap(i * 3, { pos: { x: 0, y: 12, z: i * 3 } }), 1000 + i * 50);
    }
    expect(interp.getDelayMs()).toBeGreaterThanOrEqual(70);
    expect(interp.getDelayMs()).toBeLessThanOrEqual(140);

    // Feed bursty high-jitter arrivals -> delay rises but never exceeds 140ms
    let recv = 1600;
    for (let i = 11; i <= 25; i++) {
      recv += i % 2 === 0 ? 130 : 5;
      interp.pushSnapshot(makeSnap(i * 3, { pos: { x: 0, y: 12, z: i * 3 } }), recv);
    }
    expect(interp.getDelayMs()).toBeGreaterThan(85);
    expect(interp.getDelayMs()).toBeLessThanOrEqual(140);

    // Long stall (2 seconds later) -> extrapolation capped at <= 100ms (<= 6.0m at 60 m/s)
    const stalled = interp.sample(recv + 2000);
    expect(stalled).not.toBeNull();
    const lastZ = 25 * 3;
    expect(stalled!.actors[0].pos.z - lastZ).toBeCloseTo(6.0, 1);
  });
});
