import { describe, expect, it } from 'vitest';
import {
  applyArmorClassToActor,
  ARMOR_CLASSES,
  createBaseColliders,
  createDefaultAmmo,
  getActorMaxEnergy,
  PACKS,
  PHYSICS,
} from '../config';
import { createCtfState, passFlagForActor, stepCtf } from '../ctf';
import { stepActorPhysics } from '../physics';
import { MatchSimulation } from '../sim';
import type { ActorState, ArmorClassId, PackId, ProjectileState } from '../types';
import {
  stepActorPack,
  tryFireWeapon,
  tryThrowBeltGrenade,
  type WeaponEvent,
} from '../weapons';

function makeActor(
  id: string,
  team: 'crimson_talon' | 'azure_spire',
  armorClass: ArmorClassId,
  pack?: PackId,
  pos = { x: 0, y: 18, z: 0 }
): ActorState {
  const cls = ARMOR_CLASSES[armorClass];
  const resolvedPack = pack ?? cls.defaultPack;
  const maxEnergy = getActorMaxEnergy(armorClass, resolvedPack);
  return {
    id,
    name: id,
    team,
    controller: 'human',
    isPlayer: false,
    role: 'capper',
    armorClass,
    pack: resolvedPack,
    packActive: false,
    packCooldown: 0,
    maxEnergy,
    beltGrenades: cls.maxBeltGrenades,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: [...cls.defaultWeapons],
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    jumpBufferTimer: 0,
    coyoteTimer: 0,
    skiPulseTimer: 0,
    skiChainTimer: 0,
    skiChain: 0,
    energy: maxEnergy,
    jetRechargeTimer: 0,
    health: cls.maxHealth,
    maxHealth: cls.maxHealth,
    alive: true,
    respawnTimer: 0,
    weapon: cls.defaultWeapons[0],
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: createDefaultAmmo(),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
}

describe('STARCREST-049 Armor Classes, 6 Weapons, Packs, Belt Grenades & Flag Pass', () => {
  it('applies distinct HP, Energy, walk/ski caps, and visual scales across Light, Medium, and Heavy', () => {
    const light = makeActor('l1', 'crimson_talon', 'light');
    const med = makeActor('m1', 'crimson_talon', 'medium');
    const heavy = makeActor('h1', 'crimson_talon', 'heavy');

    expect(light.maxHealth).toBe(85);
    expect(med.maxHealth).toBe(120);
    expect(heavy.maxHealth).toBe(195);

    // Light + Energy pack gets +15 bonus max energy (120 + 15 = 135)
    expect(light.maxEnergy).toBe(135);
    expect(med.maxEnergy).toBe(100);
    expect(heavy.maxEnergy).toBe(95);

    expect(light.loadoutSlots).toEqual(['discus', 'chaingun', 'laser']);
    expect(med.loadoutSlots).toEqual(['discus', 'chaingun', 'grenade', 'plasma']);
    expect(heavy.loadoutSlots).toEqual(['discus', 'plasma', 'mortar', 'chaingun', 'elf']);

    // Light jets climb noticeably faster than Heavy
    for (let i = 0; i < 60; i++) {
      const inp = { forward: 0, right: 0, jumpPressed: false, jet: true, yaw: 0, pitch: 0, fire: false };
      stepActorPhysics(light, inp, PHYSICS.FIXED_DT);
      stepActorPhysics(heavy, inp, PHYSICS.FIXED_DT);
    }
    expect(light.pos.y).toBeGreaterThan(heavy.pos.y + 1.5);
  });

  it('scales Rail Laser hitscan damage linearly with full capacitor energy, requires Energy Pack, and dry-fires below 12 energy', () => {
    const sniper = makeActor('sniper', 'crimson_talon', 'light', 'energy', { x: 20, y: 18, z: 460 });
    const target = makeActor('target', 'azure_spire', 'heavy', 'repair', { x: 20, y: 18, z: 430 });
    sniper.weapon = 'laser';
    const projectiles: ProjectileState[] = [];
    const nextId = { value: 1 };
    const events: WeaponEvent[] = [];

    // Pure energy weapon: 0 physical ammo
    expect(sniper.ammo.laser).toBe(0);

    // Below 12 energy -> dry-fire (no beam, energy unchanged)
    sniper.energy = 10;
    tryFireWeapon(sniper, { x: 0, y: 0, z: -1 }, projectiles, nextId, events, () => 0.5, [sniper, target]);
    expect(events.length).toBe(0);
    expect(sniper.energy).toBe(10);

    // Partial energy (50% of maxEnergy = 67.5 / 135) -> 50% damage (31 dmg) & flushes energy to 0
    sniper.energy = sniper.maxEnergy * 0.5;
    tryFireWeapon(sniper, { x: 0, y: 0, z: -1 }, projectiles, nextId, events, () => 0.5, [sniper, target]);
    expect(events.some((e) => e.type === 'beam')).toBe(true);
    expect(sniper.energy).toBe(0);
    expect(target.health).toBeCloseTo(195 - 31, 0);

    // Full energy (100% of maxEnergy = 135) on airborne enemy -> full Skyshot damage (88 dmg) & flushes energy to 0
    sniper.weaponCooldown = 0;
    sniper.energy = sniper.maxEnergy;
    target.grounded = false;
    target.pos.y = 32;
    const hpBefore = target.health;
    const airEvents: WeaponEvent[] = [];
    tryFireWeapon(sniper, { x: 0, y: 14 / 30, z: -1 }, projectiles, nextId, airEvents, () => 0.5, [sniper, target]);
    const hit = airEvents.find((e) => e.type === 'hit');
    expect(hit).toBeDefined();
    if (hit && hit.type === 'hit') {
      expect(hit.airshot).toBe(true);
      expect(hit.damage).toBeCloseTo(88, 0);
    }
    expect(sniper.energy).toBe(0);
    expect(target.health).toBeCloseTo(hpBefore - 88, 0);
  });

  it('keeps Energy Pack purely passive, Shield Pack 100% energy absorption, and Repair Pack ally/self healing', () => {
    const events: WeaponEvent[] = [];
    // Energy Pack is purely passive in 1998 T1 ([Q] is a no-op, no burst, no cooldown)
    const strider = makeActor('s', 'crimson_talon', 'light', 'energy');
    strider.energy = 20;
    stepActorPack(strider, true, { x: 0, y: 0, z: -1 }, [strider], PHYSICS.FIXED_DT, events);
    expect(strider.energy).toBe(20);
    expect(strider.packActive).toBe(false);
    expect(strider.packCooldown).toBe(0);
    expect(events.some((e) => e.type === 'pack_burst')).toBe(false);

    // Shield Pack absorbs 100% of incoming standard damage using 0.85 energy per HP absorbed
    const vanguard = makeActor('v', 'azure_spire', 'medium', 'shield', { x: 0, y: 18, z: -10 });
    stepActorPack(vanguard, true, { x: 0, y: 0, z: -1 }, [vanguard], PHYSICS.FIXED_DT, events);
    expect(vanguard.packActive).toBe(true);
    const attacker = makeActor('a', 'crimson_talon', 'light', 'energy', { x: 0, y: 18, z: 0 });
    attacker.weapon = 'laser';
    const hp0 = vanguard.health;
    const en0 = vanguard.energy;
    tryFireWeapon(attacker, { x: 0, y: 0, z: -1 }, [], { value: 1 }, events, () => 0.5, [attacker, vanguard]);
    // Full 135 EN Laser -> 62 raw dmg -> 100% absorbed into 62 * 0.85 = 52.7 EN, 0 HP lost!
    expect(vanguard.health).toBe(hp0);
    expect(en0 - vanguard.energy).toBeCloseTo(62 * PACKS.shield.energyPerHpAbsorbed, 1);

    // Repair Pack heals self and wounded ally in 16m cone
    const eng = makeActor('eng', 'crimson_talon', 'medium', 'repair', { x: 0, y: 18, z: 0 });
    const ally = makeActor('ally', 'crimson_talon', 'heavy', 'repair', { x: 0, y: 18, z: -8 });
    eng.health = 80;
    ally.health = 100;
    const repEvents: WeaponEvent[] = [];
    stepActorPack(eng, true, { x: 0, y: 0, z: -1 }, [eng, ally], 0.5, repEvents);
    expect(eng.health).toBeGreaterThan(80);
    expect(ally.health).toBeGreaterThan(110);
    expect(repEvents.some((e) => e.type === 'repair_beam')).toBe(true);
  });

  it('forces enemy flag drop on Light Impulse Nitron splash without dropping own carried flag', () => {
    const sim = new MatchSimulation({ seed: 77, teamSize: 2, botBackfill: false });
    const ctLight = sim.addHumanPlayer('ct_l', 'Strider', 'crimson_talon');
    const asCarrier = sim.addHumanPlayer('as_c', 'Runner', 'azure_spire');
    applyArmorClassToActor(ctLight, 'light', 'energy');
    applyArmorClassToActor(asCarrier, 'medium', 'shield');

    // Azure Spire runner grabs CT flag
    const ctStand = sim.ctf.flags.crimson_talon.basePos;
    asCarrier.pos = { ...ctStand };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.crimson_talon.status).toBe('CARRIED');
    expect(sim.ctf.flags.crimson_talon.carrierId).toBe(asCarrier.id);

    // CT Light throws Impulse Nitron right beside enemy carrier -> concusses enemy flag drop!
    ctLight.pos = { x: asCarrier.pos.x, y: asCarrier.pos.y, z: asCarrier.pos.z + 4 };
    const events: WeaponEvent[] = [];
    const proj = tryThrowBeltGrenade(ctLight, { x: 0, y: -0.2, z: -1 }, sim.projectiles, { value: 900 }, events);
    expect(proj?.beltKind).toBe('impulse');
    // Force detonation right next to carrier
    if (proj) {
      proj.pos = { x: asCarrier.pos.x, y: asCarrier.pos.y + 0.5, z: asCarrier.pos.z + 1.5 };
      proj.age = proj.maxAge;
    }
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.crimson_talon.status).toBe('DROPPED');

    // Now CT Light carries Azure Spire flag and self-nitrons -> NEVER drops own carried flag!
    ctLight.pos = { ...sim.ctf.flags.azure_spire.basePos };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(sim.ctf.flags.azure_spire.carrierId).toBe(ctLight.id);
    ctLight.vel = { x: 0, y: 0, z: 0 };
    ctLight.beltGrenadeCooldown = 0;
    const selfProj = tryThrowBeltGrenade(ctLight, { x: 0, y: -1, z: 0 }, sim.projectiles, { value: 901 }, events);
    if (selfProj) {
      selfProj.pos = { x: ctLight.pos.x, y: ctLight.pos.y + 0.2, z: ctLight.pos.z + 1.0 };
      selfProj.bouncesLeft = 0;
      selfProj.age = selfProj.maxAge;
    }
    const speedBefore = Math.hypot(ctLight.vel.x, ctLight.vel.y, ctLight.vel.z);
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(sim.ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(Math.hypot(ctLight.vel.x, ctLight.vel.y, ctLight.vel.z)).toBeGreaterThan(speedBefore + 10);
  });

  it('supports Flag Pass [F] with 0.5s thrower re-pickup lockout so teammates can catch it', () => {
    const colliders = createBaseColliders();
    const ctf = createCtfState();
    const thrower = makeActor('t1', 'crimson_talon', 'light', 'energy', { ...ctf.flags.azure_spire.basePos });
    const catcher = makeActor('t2', 'crimson_talon', 'medium', 'shield', {
      x: thrower.pos.x,
      y: thrower.pos.y,
      z: thrower.pos.z - 5,
    });

    stepCtf(ctf, [thrower], PHYSICS.FIXED_DT, colliders);
    expect(ctf.flags.azure_spire.carrierId).toBe('t1');

    const passEvs: ReturnType<typeof stepCtf> = [];
    const ok = passFlagForActor(ctf, thrower, { x: 0, y: 0.1, z: -1 }, passEvs, colliders);
    expect(ok).toBe(true);
    expect(ctf.flags.azure_spire.status).toBe('DROPPED');

    // Immediate tick: thrower cannot re-grab due to 0.5s lockout
    stepCtf(ctf, [thrower], PHYSICS.FIXED_DT, colliders);
    expect(ctf.flags.azure_spire.status).toBe('DROPPED');

    // Simulate flag flying forward into teammate catcher
    for (let i = 0; i < 20 && ctf.flags.azure_spire.status === 'DROPPED'; i++) {
      stepCtf(ctf, [thrower, catcher], PHYSICS.FIXED_DT, colliders);
    }
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(ctf.flags.azure_spire.carrierId).toBe('t2');
  });

  it('STARCREST-054: Light retains more velocity than Medium, and Medium more than Heavy from an identical 70 m/s launch', () => {
    const light = makeActor('aero-l', 'crimson_talon', 'light', 'energy', { x: 0, y: 300, z: 0 });
    const medium = makeActor('aero-m', 'crimson_talon', 'medium', 'shield', { x: 0, y: 300, z: 0 });
    const heavy = makeActor('aero-h', 'crimson_talon', 'heavy', 'repair', { x: 0, y: 300, z: 0 });

    for (const a of [light, medium, heavy]) {
      a.grounded = false;
      a.vel = { x: 0, y: 0, z: -70 };
    }

    const input = {
      forward: 0,
      right: 0,
      jumpPressed: false,
      jet: false,
      yaw: 0,
      pitch: 0,
      fire: false,
    };

    for (let i = 0; i < 90; i++) {
      stepActorPhysics(light, input, PHYSICS.FIXED_DT);
      stepActorPhysics(medium, input, PHYSICS.FIXED_DT);
      stepActorPhysics(heavy, input, PHYSICS.FIXED_DT);
    }

    const vLight = Math.hypot(light.vel.x, light.vel.z);
    const vMed = Math.hypot(medium.vel.x, medium.vel.z);
    const vHeavy = Math.hypot(heavy.vel.x, heavy.vel.z);

    expect(vLight).toBeGreaterThan(vMed + 1.0);
    expect(vMed).toBeGreaterThan(vHeavy + 1.8);
    expect(vLight).toBeLessThan(68);
  });

  it('tags belt grenade throws with isBeltGrenade: true so Grenade Launcher shot stats stay clean', () => {
    const actor = makeActor('light_1', 'crimson_talon', 'light', 'energy');
    const projs: ProjectileState[] = [];
    const nextId = { value: 1 };
    const events: WeaponEvent[] = [];
    const proj = tryThrowBeltGrenade(actor, { x: 0, y: 0, z: -1 }, projs, nextId, events);
    expect(proj).not.toBeNull();
    const fireEv = events.find((e) => e.type === 'fire');
    expect(fireEv && fireEv.type === 'fire' && fireEv.isBeltGrenade).toBe(true);
  });
});
