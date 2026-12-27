import { describe, expect, it } from 'vitest';
import { applyArmorClassToActor, PHYSICS } from '../config';
import { MAX_HITSCAN_REWIND_SEC, MatchSimulation } from '../sim';
import { getHeight } from '../terrain';
import type { PlayerCommand } from '../types';

function aimAngles(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): { yaw: number; pitch: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const horiz = Math.hypot(dx, dz) || 1e-6;
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, horiz);
  return { yaw, pitch };
}

function makeCmd(seq: number, tick: number, yaw: number, pitch: number, fire: boolean): PlayerCommand {
  return {
    seq,
    tick,
    weapon: 'laser',
    forward: 0,
    right: 0,
    jumpPressed: false,
    jet: false,
    yaw,
    pitch,
    fire,
  };
}

describe('Authoritative Server-Side Hitscan Lag Rewind (STARCREST-058)', () => {
  it('registers a Rail Laser hit on a 60 m/s moving capper at 120ms rewind and misses at 0ms rewind', () => {
    const setupMatch = () => {
      const sim = new MatchSimulation({ seed: 42, teamSize: 2, botBackfill: false });
      const sniper = sim.addHumanPlayer('sniper', 'Sniper', 'crimson_talon');
      const capper = sim.addHumanPlayer('capper', 'Capper', 'azure_spire');
      applyArmorClassToActor(sniper, 'light', 'energy');
      applyArmorClassToActor(capper, 'light', 'energy');
      sniper.weapon = 'laser';
      sniper.energy = sniper.maxEnergy;

      const baseY = Math.max(getHeight(0, 40), getHeight(0, -20)) + 16;
      sniper.pos = { x: 0, y: baseY, z: 40 };
      sniper.vel = { x: 0, y: 0, z: 0 };
      sniper.grounded = true;

      capper.pos = { x: -30, y: baseY, z: -20 };
      capper.vel = { x: 60, y: 0, z: 0 };
      capper.grounded = false;

      let histPos120ms = { x: 0, y: 0, z: 0 };
      for (let t = 1; t <= 14; t++) {
        capper.pos.x = -30 + 60 * t * PHYSICS.FIXED_DT;
        capper.pos.y = baseY;
        capper.pos.z = -20;
        capper.vel = { x: 60, y: 0, z: 0 };
        capper.grounded = false;
        sniper.pos = { x: 0, y: baseY, z: 40 };
        sniper.vel = { x: 0, y: 0, z: 0 };
        sim.step(PHYSICS.FIXED_DT, new Map());
        if (t === 7) {
          histPos120ms = { x: capper.pos.x, y: capper.pos.y, z: capper.pos.z };
        }
      }
      return { sim, sniper, capper, histPos120ms };
    };

    // Case A: 120ms rewind -> hits historical pose cleanly
    {
      const { sim, sniper, capper, histPos120ms } = setupMatch();
      const muzzle = { x: sniper.pos.x, y: sniper.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14, z: sniper.pos.z };
      const aimTarget = { x: histPos120ms.x, y: histPos120ms.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: histPos120ms.z };
      const { yaw, pitch } = aimAngles(muzzle, aimTarget);

      const hpBefore = capper.health;
      const inputs = new Map<string, PlayerCommand>([['sniper', makeCmd(1, sim.tick + 1, yaw, pitch, true)]]);
      const rewinds = new Map<string, number>([['sniper', 0.12]]);
      const evs = sim.step(PHYSICS.FIXED_DT, inputs, undefined, rewinds);

      const hitEv = evs.find((e) => e.kind === 'weapon' && e.event.type === 'hit');
      expect(hitEv).toBeDefined();
      expect(capper.health).toBeLessThan(hpBefore);
    }

    // Case B: 0ms rewind aimed at same 120ms-old position -> misses
    {
      const { sim, sniper, capper, histPos120ms } = setupMatch();
      const muzzle = { x: sniper.pos.x, y: sniper.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14, z: sniper.pos.z };
      const aimTarget = { x: histPos120ms.x, y: histPos120ms.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: histPos120ms.z };
      const { yaw, pitch } = aimAngles(muzzle, aimTarget);

      const hpBefore = capper.health;
      const inputs = new Map<string, PlayerCommand>([['sniper', makeCmd(1, sim.tick + 1, yaw, pitch, true)]]);
      const evs = sim.step(PHYSICS.FIXED_DT, inputs, undefined, new Map([['sniper', 0]]));

      const hitEv = evs.find((e) => e.kind === 'weapon' && e.event.type === 'hit');
      expect(hitEv).toBeUndefined();
      expect(capper.health).toBe(hpBefore);
    }
  });

  it('strictly clamps rewind at MAX_HITSCAN_REWIND_SEC (200ms) so 350ms-old targets miss', () => {
    expect(MAX_HITSCAN_REWIND_SEC).toBe(0.20);
    const sim = new MatchSimulation({ seed: 77, teamSize: 2, botBackfill: false });
    const sniper = sim.addHumanPlayer('sniper', 'Sniper', 'crimson_talon');
    const capper = sim.addHumanPlayer('capper', 'Capper', 'azure_spire');
    applyArmorClassToActor(sniper, 'light', 'energy');
    applyArmorClassToActor(capper, 'light', 'energy');
    sniper.weapon = 'laser';
    sniper.energy = sniper.maxEnergy;

    const baseY = Math.max(getHeight(0, 40), getHeight(0, -20)) + 16;
    let pos350msAgo = { x: 0, y: 0, z: 0 };
    for (let t = 1; t <= 22; t++) {
      capper.pos = { x: -40 + 60 * t * PHYSICS.FIXED_DT, y: baseY, z: -20 };
      capper.vel = { x: 60, y: 0, z: 0 };
      capper.grounded = false;
      sniper.pos = { x: 0, y: baseY, z: 40 };
      sniper.vel = { x: 0, y: 0, z: 0 };
      sim.step(PHYSICS.FIXED_DT, new Map());
      if (t === 1) {
        pos350msAgo = { x: capper.pos.x, y: capper.pos.y, z: capper.pos.z };
      }
    }

    const muzzle = { x: sniper.pos.x, y: sniper.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14, z: sniper.pos.z };
    const aimTarget = { x: pos350msAgo.x, y: pos350msAgo.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: pos350msAgo.z };
    const { yaw, pitch } = aimAngles(muzzle, aimTarget);

    const hpBefore = capper.health;
    const inputs = new Map<string, PlayerCommand>([['sniper', makeCmd(1, sim.tick + 1, yaw, pitch, true)]]);
    const evs = sim.step(PHYSICS.FIXED_DT, inputs, undefined, new Map([['sniper', 0.40]]));

    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'hit')).toBe(false);
    expect(capper.health).toBe(hpBefore);
  });

  it('blocks rewound hitscan shots behind static base colliders (no wallbangs)', () => {
    const sim = new MatchSimulation({ seed: 99, teamSize: 2, botBackfill: false });
    const sniper = sim.addHumanPlayer('sniper', 'Sniper', 'crimson_talon');
    const capper = sim.addHumanPlayer('capper', 'Capper', 'azure_spire');
    applyArmorClassToActor(sniper, 'light', 'energy');
    applyArmorClassToActor(capper, 'light', 'energy');
    sniper.weapon = 'laser';
    sniper.energy = sniper.maxEnergy;

    const tower = sim.colliders.boxes.find((b) => b.id.includes('tower'))!;
    expect(tower).toBeDefined();
    const midY = (tower.minY + tower.maxY) * 0.5;
    const midZ = (tower.minZ + tower.maxZ) * 0.5;

    for (let t = 1; t <= 8; t++) {
      sniper.pos = { x: tower.minX - 10, y: midY - PHYSICS.PLAYER_EYE_HEIGHT, z: midZ };
      sniper.vel = { x: 0, y: 0, z: 0 };
      capper.pos = { x: tower.maxX + 10, y: midY - PHYSICS.PLAYER_HEIGHT * 0.55, z: midZ };
      capper.vel = { x: 0, y: 0, z: 0 };
      sim.step(PHYSICS.FIXED_DT, new Map());
    }

    const muzzle = { x: sniper.pos.x, y: sniper.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14, z: sniper.pos.z };
    const aimTarget = { x: capper.pos.x, y: capper.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: capper.pos.z };
    const { yaw, pitch } = aimAngles(muzzle, aimTarget);

    const hpBefore = capper.health;
    const inputs = new Map<string, PlayerCommand>([['sniper', makeCmd(1, sim.tick + 1, yaw, pitch, true)]]);
    const evs = sim.step(PHYSICS.FIXED_DT, inputs, undefined, new Map([['sniper', 0.10]]));

    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'hit')).toBe(false);
    expect(capper.health).toBe(hpBefore);
  });

  it('never damages an already-dead target even if it was alive in rewound pose history', () => {
    const sim = new MatchSimulation({ seed: 123, teamSize: 2, botBackfill: false });
    const sniper = sim.addHumanPlayer('sniper', 'Sniper', 'crimson_talon');
    const capper = sim.addHumanPlayer('capper', 'Capper', 'azure_spire');
    applyArmorClassToActor(sniper, 'light', 'energy');
    applyArmorClassToActor(capper, 'light', 'energy');
    sniper.weapon = 'laser';
    sniper.energy = sniper.maxEnergy;

    const baseY = Math.max(getHeight(0, 40), getHeight(0, -10)) + 16;
    for (let t = 1; t <= 8; t++) {
      sniper.pos = { x: 0, y: baseY, z: 40 };
      sniper.vel = { x: 0, y: 0, z: 0 };
      capper.pos = { x: 0, y: baseY, z: -10 };
      capper.vel = { x: 0, y: 0, z: 0 };
      sim.step(PHYSICS.FIXED_DT, new Map());
    }

    capper.alive = false;
    capper.health = 0;
    capper.respawnTimer = 4.0;

    const muzzle = { x: sniper.pos.x, y: sniper.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.14, z: sniper.pos.z };
    const aimTarget = { x: capper.pos.x, y: capper.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55, z: capper.pos.z };
    const { yaw, pitch } = aimAngles(muzzle, aimTarget);

    const inputs = new Map<string, PlayerCommand>([['sniper', makeCmd(1, sim.tick + 1, yaw, pitch, true)]]);
    const evs = sim.step(PHYSICS.FIXED_DT, inputs, undefined, new Map([['sniper', 0.10]]));

    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'hit')).toBe(false);
    expect(capper.alive).toBe(false);
  });

  it('anchors sampleRewoundPoses to the current firing tick without 1-tick bias', () => {
    const sim = new MatchSimulation({ seed: 55, teamSize: 2, botBackfill: false });
    const capper = sim.addHumanPlayer('capper', 'Capper', 'azure_spire');
    const baseY = getHeight(0, 0) + 16;

    for (let t = 1; t <= 12; t++) {
      capper.pos = { x: t * 1.0, y: baseY, z: 0 };
      capper.vel = { x: 0, y: 0, z: 0 };
      capper.grounded = false;
      sim.step(PHYSICS.FIXED_DT, new Map());
    }
    // Simulate mid-tick firing on tick 13 (before recordPoseHistory runs for tick 13)
    sim.tick += 1;
    const out = new Map();
    const ok = sim.sampleRewoundPoses(6 * PHYSICS.FIXED_DT, out);
    expect(ok).toBe(true);
    // 13 - 6 = tick 7 (x === 7.0), not tick 6 (x === 6.0)
    expect(out.get('capper')?.x).toBeCloseTo(7.0, 2);
  });
});
