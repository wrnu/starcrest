import { describe, expect, it } from 'vitest';
import { ARMOR_CLASSES, PHYSICS, sanitizeLoadoutWeapons, WEAPONS } from '../config';
import { getLookDirection } from '../physics';
import { MatchSimulation } from '../sim';
import { getHeight } from '../terrain';
import type { PlayerCommand } from '../types';
import { computeMortarBallisticAim, stepProjectiles, tryFireWeapon, type WeaponEvent } from '../weapons';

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

describe('STARCREST-063 ELF Gun, Blaster, Targeting Laser & 3/4/5-Slot Loadouts', () => {
  it('enforces 3/4/5 class weapon slots, class exclusives (Laser/Mortar), and deduplication', () => {
    // Light: 3 slots, Laser allowed, Mortar rejected, duplicates stripped
    const light = sanitizeLoadoutWeapons('light', ['discus', 'discus', 'mortar', 'laser', 'blaster']);
    expect(light).toEqual(['discus', 'laser', 'blaster']);
    expect(light.length).toBe(ARMOR_CLASSES.light.maxWeaponSlots);

    // Medium: 4 slots, neither Laser nor Mortar allowed
    const med = sanitizeLoadoutWeapons('medium', ['laser', 'mortar', 'blaster', 'elf']);
    expect(med.length).toBe(4);
    expect(med).not.toContain('laser');
    expect(med).not.toContain('mortar');
    expect(med[0]).toBe('blaster');
    expect(med[1]).toBe('elf');

    // Heavy: 5 slots, Mortar allowed, Laser rejected
    const heavy = sanitizeLoadoutWeapons('heavy', ['mortar', 'laser', 'elf', 'blaster', 'targeter', 'discus']);
    expect(heavy.length).toBe(5);
    expect(heavy).toContain('mortar');
    expect(heavy).not.toContain('laser');
    expect(new Set(heavy).size).toBe(5);
  });

  it('ELF Gun drains 32/s enemy energy, strips Shield Pack, deals 14/s HP (bypassing shield), and respects 28m/14° cone', () => {
    const sim = new MatchSimulation({ seed: 6301, teamSize: 2, botBackfill: false });
    const shooter = sim.addHumanPlayer('s1', 'ElfUser', 'crimson_talon');
    const target = sim.addHumanPlayer('t1', 'ShieldedCapper', 'azure_spire');

    const gy = getHeight(0, 40);
    shooter.pos = { x: 0, y: gy, z: 40 };
    shooter.yaw = 0; // looking along -Z
    shooter.pitch = 0;
    shooter.loadoutSlots = ['elf', 'discus', 'chaingun', 'plasma'];
    shooter.weapon = 'elf';
    shooter.energy = 100;

    target.pos = { x: 0, y: getHeight(0, 22), z: 22 }; // 18m straight ahead
    target.pack = 'shield';
    target.packActive = true;
    target.energy = 28;
    target.health = 120;

    const inputs = new Map<string, PlayerCommand>();
    let beamEvents = 0;
    for (let i = 0; i < 60; i++) {
      // Hold target stationary at 18m
      target.pos = { x: 0, y: getHeight(0, 22), z: 22 };
      target.vel = { x: 0, y: 0, z: 0 };
      inputs.set(shooter.id, cmd(i + 1, i + 1, { weapon: 'elf', fire: true, yaw: 0, pitch: 0 }));
      inputs.set(target.id, cmd(i + 1, i + 1, { yaw: Math.PI }));
      const evs = sim.step(PHYSICS.FIXED_DT, inputs);
      beamEvents += evs.filter((e) => e.kind === 'weapon' && e.event.type === 'elf_beam').length;
    }

    expect(beamEvents).toBeGreaterThan(5);
    expect(target.energy).toBeLessThan(1);
    expect(target.packActive).toBe(false); // Shield Pack stripped!
    expect(target.health).toBeCloseTo(120 - 14, 0); // Full ~14 HP/s bypassed shield
    expect(shooter.energy).toBeLessThan(98);

    // Out of range (35m > 28m) deals 0 damage
    const hpAfterLock = target.health;
    target.pos = { x: 0, y: getHeight(0, 5), z: 5 };
    target.energy = 80;
    inputs.set(shooter.id, cmd(70, 70, { weapon: 'elf', fire: true, yaw: 0, pitch: 0 }));
    sim.step(PHYSICS.FIXED_DT, inputs);
    expect(target.health).toBe(hpAfterLock);
    expect(target.energy).toBeGreaterThanOrEqual(80);
  });

  it('Blaster fires energy-only (0 ammo), bounces up to 3 times off walls/terrain with speed preserved', () => {
    const sim = new MatchSimulation({ seed: 6302, teamSize: 2, botBackfill: false });
    const shooter = sim.addHumanPlayer('b1', 'Blaster', 'crimson_talon');
    shooter.loadoutSlots = ['blaster', 'discus', 'chaingun', 'plasma'];
    shooter.weapon = 'blaster';
    shooter.ammo.blaster = 0;
    shooter.energy = 60;
    shooter.pos = { x: 0, y: getHeight(0, 0) + 1.0, z: 0 };

    const events: WeaponEvent[] = [];
    const projs = sim.projectiles;
    const nextId = { value: 1 };
    const downDir = getLookDirection(0, -0.55);
    const bolt = tryFireWeapon(shooter, downDir, projs, nextId, events, Math.random, sim.actors, sim.colliders);
    expect(bolt).not.toBeNull();
    expect(bolt!.weapon).toBe('blaster');
    expect(bolt!.bouncesLeft).toBe(3);
    expect(shooter.energy).toBe(60 - (WEAPONS.blaster.energyCost ?? 6));

    const speedBefore = Math.hypot(bolt!.vel.x, bolt!.vel.y, bolt!.vel.z);
    let bounces = 0;
    for (let i = 0; i < 40 && bolt!.active; i++) {
      const evs = stepProjectiles(projs, sim.actors, sim.colliders, PHYSICS.FIXED_DT);
      bounces += evs.filter((e) => e.type === 'bounce' && e.weapon === 'blaster').length;
    }
    expect(bounces).toBeGreaterThanOrEqual(1);
    expect(bolt!.bouncesLeft).toBeLessThan(3);
    const speedAfter = Math.hypot(bolt!.vel.x, bolt!.vel.y, bolt!.vel.z);
    expect(speedAfter).toBeCloseTo(speedBefore, 1); // restitution === 1.0 preserves speed!
  });

  it('Targeting Laser paints team target (1.5s hold) and computeMortarBallisticAim solves exact arc within 220m', () => {
    const sim = new MatchSimulation({ seed: 6303, teamSize: 2, botBackfill: false });
    const scout = sim.addHumanPlayer('sc1', 'Spotter', 'crimson_talon');
    scout.loadoutSlots = ['discus', 'chaingun', 'targeter'];
    scout.weapon = 'targeter';
    scout.pos = { x: 0, y: getHeight(0, 200) + 2, z: 200 };

    const inputs = new Map<string, PlayerCommand>();
    inputs.set(scout.id, cmd(1, 1, { weapon: 'targeter', fire: true, yaw: 0, pitch: -0.25 }));
    const evs = sim.step(PHYSICS.FIXED_DT, inputs);
    expect(evs.some((e) => e.kind === 'weapon' && e.event.type === 'target_paint')).toBe(true);
    expect(sim.paintedTargets.crimson_talon.active).toBe(true);
    expect(sim.paintedTargets.crimson_talon.timer).toBeCloseTo(1.5, 1);

    // Pure ballistic arc verification for Fusion Mortar (speed 64 m/s, gravity 19.6)
    const origin = { x: 0, y: 20, z: 0 };
    const target = { x: 0, y: 20, z: -120 };
    const sol = computeMortarBallisticAim(origin, target, WEAPONS.mortar.muzzleSpeed, WEAPONS.mortar.gravity, 220);
    expect(sol).not.toBeNull();
    expect(sol!.inRange).toBe(true);
    // Verify landing point using projectile kinematics
    const t = sol!.timeOfFlight;
    const vx = -Math.sin(sol!.yawRad) * Math.cos(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
    const vy = Math.sin(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
    const vz = -Math.cos(sol!.yawRad) * Math.cos(sol!.pitchRad) * WEAPONS.mortar.muzzleSpeed;
    const landX = origin.x + vx * t;
    const landY = origin.y + vy * t - 0.5 * WEAPONS.mortar.gravity * t * t;
    const landZ = origin.z + vz * t;
    expect(landX).toBeCloseTo(target.x, 1);
    expect(landY).toBeCloseTo(target.y, 1);
    expect(landZ).toBeCloseTo(target.z, 1);

    // Beyond 220m reports out of range
    const far = computeMortarBallisticAim(origin, { x: 0, y: 20, z: -260 }, 64, 19.6, 220);
    expect(far).not.toBeNull();
    expect(far!.inRange).toBe(false);
  });

  it('ELF Projector structure beam is occluded by intervening solid walls', () => {
    const sim = new MatchSimulation({ seed: 6304, teamSize: 2, botBackfill: false });
    const shooter = sim.addHumanPlayer('elf_sh', 'ElfShooter', 'crimson_talon');
    shooter.loadoutSlots = ['discus', 'elf', 'blaster', 'plasma'];
    shooter.weapon = 'elf';
    shooter.energy = 80;
    const baseY = getHeight(0, 0) + 6;
    shooter.pos = { x: 0, y: baseY, z: 0 };

    // Put solid wall at z = -6 between shooter (z=0) and enemy deployable (z=-12)
    sim.colliders.boxes.push({
      id: 'elf_wall_blocker',
      minX: -6,
      maxX: 6,
      minY: baseY - 2,
      maxY: baseY + 8,
      minZ: -6.5,
      maxZ: -5.5,
    });
    sim.deployables.push({
      id: 'azure_spire_dep_turret_99',
      numId: 99,
      kind: 'turret',
      ownerId: 'enemy',
      team: 'azure_spire',
      pos: { x: 0, y: baseY, z: -12 },
      yaw: 0,
      pitch: 0,
      health: 150,
      maxHealth: 150,
      online: true,
      powered: true,
      cooldown: 0,
      usesLeft: 0,
      targetId: null,
      active: true,
    });

    const inputs = new Map<string, PlayerCommand>();
    inputs.set(shooter.id, cmd(1, 1, { weapon: 'elf', fire: true, yaw: 0, pitch: 0 }));
    for (let i = 0; i < 10; i++) {
      sim.step(PHYSICS.FIXED_DT, inputs);
    }
    expect(sim.deployables[0].health).toBe(150);
  });
});
