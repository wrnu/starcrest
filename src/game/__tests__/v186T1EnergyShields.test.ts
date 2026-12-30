import { describe, expect, it } from 'vitest';
import {
  applyArmorClassToActor,
  ARMOR_CLASSES,
  createDefaultAmmo,
  getActorMaxEnergy,
  isEnergyOnlyWeapon,
  isWeaponAllowedForLoadout,
  PACKS,
  PHYSICS,
  sanitizeLoadoutWeapons,
  WEAPONS,
} from '../config';
import { stepActorPhysics } from '../physics';
import { MatchSimulation } from '../sim';
import { getHeight } from '../terrain';
import type { ActorState, ArmorClassId, PackId, PlayerCommand, ProjectileState, Team } from '../types';
import {
  applyDamageToActor,
  stepActorPack,
  stepProjectiles,
  tryFireWeapon,
  type WeaponEvent,
} from '../weapons';
import { PACK_TACTICAL_META, getWeaponOrdnanceTag } from '../../ui/armorySvg';
import { ClientPredictor } from '../../net/prediction';
import { PROTOCOL_VERSION, SNAPSHOT_ACTOR_BYTES } from '../../net/protocol';

function makeActor(
  id: string,
  team: Team,
  armorClass: ArmorClassId,
  pack: PackId,
  pos = { x: 0, y: 18, z: 0 }
): ActorState {
  const actor: ActorState = {
    id,
    name: id,
    team,
    isPlayer: true,
    controller: 'human',
    role: 'capper',
    armorClass,
    pack,
    packActive: false,
    packCooldown: 0,
    beltGrenades: 3,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: sanitizeLoadoutWeapons(armorClass, undefined, pack),
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    skiChain: 0,
    skiChainTimer: 0,
    jumpBufferTimer: 0,
    skiPulseTimer: 0,
    coyoteTimer: 0,
    groundContactTimer: PHYSICS.GROUND_TRACTION_RAMP_SEC,
    energy: getActorMaxEnergy(armorClass, pack),
    maxEnergy: getActorMaxEnergy(armorClass, pack),
    jetRechargeTimer: 0,
    health: ARMOR_CLASSES[armorClass].maxHealth,
    maxHealth: ARMOR_CLASSES[armorClass].maxHealth,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: createDefaultAmmo(pack),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
  applyArmorClassToActor(actor, armorClass, pack);
  return actor;
}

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

describe('Starcrest v18.6 — Authentic 1998 T1 Energy, Shield Pack & Weapon Mechanics (STARCREST-145..147)', () => {
  it('1. Plasma Cannon uses physical ammo (0 energy drain) and is 100% absorbed by enemy Shield Pack', () => {
    expect(WEAPONS.plasma.maxAmmo).toBe(36);
    expect(isEnergyOnlyWeapon('plasma')).toBe(false);
    expect(WEAPONS.plasma.bypassesShield).toBeFalsy();

    const shooter = makeActor('plasma_shooter', 'crimson_talon', 'medium', 'shield', { x: 0, y: 18, z: 0 });
    const target = makeActor('shield_target', 'azure_spire', 'medium', 'shield', { x: 0, y: 18, z: -12 });
    shooter.weapon = 'plasma';
    const startEnergy = shooter.energy;
    const startAmmo = shooter.ammo.plasma;

    const projectiles: ProjectileState[] = [];
    const nextId = { value: 1 };
    const events: WeaponEvent[] = [];
    const proj = tryFireWeapon(shooter, { x: 0, y: 0, z: -1 }, projectiles, nextId, events);
    expect(proj).not.toBeNull();
    expect(shooter.ammo.plasma).toBe(startAmmo - 1);
    expect(shooter.energy).toBe(startEnergy); // 0 suit energy drained!

    // Target activates Shield Pack and takes the plasma hit
    target.packActive = true;
    target.energy = 100;
    const hpBefore = target.health;
    for (let i = 0; i < 30 && projectiles.some((p) => p.active); i++) {
      events.push(...stepProjectiles(projectiles, [shooter, target], { boxes: [], ramps: [], cylinders: [] }, PHYSICS.FIXED_DT));
    }
    const hit = events.find((e) => e.type === 'hit' && e.victimId === target.id);
    expect(hit).toBeDefined();
    if (hit && hit.type === 'hit') {
      expect(hit.weapon).toBe('plasma');
      expect(hit.shieldAbsorbed).toBe(true);
      expect(hit.damage).toBe(0);
    }
    expect(target.health).toBe(hpBefore);
    expect(target.energy).toBeCloseTo(100 - WEAPONS.plasma.directDamage * PACKS.shield.energyPerHpAbsorbed, 1);
  });

  it('2. Shield Pack drains 4.5 EN/s (no regen while ON, auto-off <= 0.05 EN), absorbs 100% into EN (0.85 standard / 1.15 heavy explosive), overflows to HP, and excludes self-damage', () => {
    expect(PACKS.shield.passiveDrainPerSec).toBe(4.5);
    expect(PACKS.shield.absorbFraction).toBe(1.0);
    expect(PACKS.shield.energyPerHpAbsorbed).toBe(0.85);
    expect(PACKS.shield.heavyExplosiveEnergyPerHp).toBe(1.15);

    const events: WeaponEvent[] = [];
    const defender = makeActor('def', 'azure_spire', 'medium', 'shield');
    defender.energy = 100;
    stepActorPack(defender, true, { x: 0, y: 0, z: -1 }, [defender], 0, events);
    expect(defender.packActive).toBe(true);

    // Passive drain: 1s of shield ON while idle drains 4.5 EN and prevents jet recharge
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        defender,
        { forward: 0, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
      stepActorPack(defender, false, { x: 0, y: 0, z: -1 }, [defender], PHYSICS.FIXED_DT, events);
    }
    expect(defender.energy).toBeCloseTo(100 - 4.5, 1);
    expect(defender.packActive).toBe(true);

    // Auto-deactivate at <= 0.05 EN
    defender.energy = 0.1;
    stepActorPack(defender, false, { x: 0, y: 0, z: -1 }, [defender], PHYSICS.FIXED_DT, events);
    expect(defender.energy).toBeLessThanOrEqual(0.05);
    expect(defender.packActive).toBe(false);

    // Standard hit (Arc Discus 90 dmg) at 100 EN -> 100% absorbed into 76.5 EN, 0 HP lost, hit event emitted with shieldAbsorbed: true
    defender.packActive = true;
    defender.energy = 100;
    defender.health = 120;
    defender.lastAttackerId = undefined;
    const stdEvents: WeaponEvent[] = [];
    applyDamageToActor(defender, 'atk', 'crimson_talon', 'discus', 90, true, false, stdEvents);
    expect(defender.health).toBe(120);
    expect(defender.energy).toBeCloseTo(100 - 90 * 0.85, 2);
    expect(defender.packActive).toBe(true);
    expect(defender.lastAttackerId).toBeUndefined(); // 0 HP damage keeps kill attribution clean
    const stdHit = stdEvents.find((e) => e.type === 'hit');
    expect(stdHit).toBeDefined();
    if (stdHit && stdHit.type === 'hit') {
      expect(stdHit.damage).toBe(0);
      expect(stdHit.shieldAbsorbed).toBe(true);
    }

    // Heavy explosive hit (Mortar 60 dmg) at 100 EN -> 1.15 EN/HP (69 EN drained), 0 HP lost
    defender.packActive = true;
    defender.energy = 100;
    defender.health = 120;
    const heavyEvents: WeaponEvent[] = [];
    applyDamageToActor(defender, 'atk', 'crimson_talon', 'mortar', 60, false, false, heavyEvents);
    expect(defender.health).toBe(120);
    expect(defender.energy).toBeCloseTo(100 - 60 * 1.15, 2);

    // Grenade / Mine explosive uses 1.15 EN/HP as well
    defender.packActive = true;
    defender.energy = 100;
    applyDamageToActor(defender, 'atk', 'crimson_talon', 'grenade', 40, false, false, heavyEvents);
    expect(defender.energy).toBeCloseTo(100 - 40 * 1.15, 2);

    // Partial overflow: 20 EN vs 90 Discus damage -> absorbs 20 / 0.85 = 23.5294 HP, drops shield, overflow 66.4706 hits HP
    defender.packActive = true;
    defender.energy = 20;
    defender.health = 120;
    const overflowEvents: WeaponEvent[] = [];
    applyDamageToActor(defender, 'atk', 'crimson_talon', 'discus', 90, true, false, overflowEvents);
    const expectedAbsorbed = 20 / 0.85;
    const expectedOverflow = 90 - expectedAbsorbed;
    expect(defender.energy).toBe(0);
    expect(defender.packActive).toBe(false);
    expect(defender.health).toBeCloseTo(120 - expectedOverflow, 2);
    expect(defender.lastAttackerId).toBe('atk');

    // Self-damage is NOT absorbed by own Shield Pack (disc-jump consistency)
    defender.packActive = true;
    defender.energy = 100;
    defender.health = 120;
    applyDamageToActor(defender, defender.id, defender.team, 'discus', 18, false, false, overflowEvents);
    expect(defender.energy).toBe(100);
    expect(defender.health).toBe(102);
  });

  it('3. Blaster (direct & turret), ELF, and Cratering all bypass Shield Pack (0 energy drained, full HP damage)', () => {
    expect(WEAPONS.blaster.bypassesShield).toBe(true);
    expect(WEAPONS.elf.bypassesShield).toBe(true);

    const victim = makeActor('shielded', 'azure_spire', 'medium', 'shield');
    victim.packActive = true;
    victim.energy = 100;
    victim.health = 120;
    const events: WeaponEvent[] = [];

    // Blaster direct / ricochet / turret bypasses Shield Pack completely
    applyDamageToActor(victim, 'atk', 'crimson_talon', 'blaster', 28, true, false, events);
    expect(victim.energy).toBe(100);
    expect(victim.packActive).toBe(true);
    expect(victim.health).toBe(92);
    const blasterHit = events.find((e) => e.type === 'hit' && e.weapon === 'blaster');
    expect(blasterHit && blasterHit.type === 'hit' ? blasterHit.shieldAbsorbed : undefined).toBeUndefined();

    // ELF bypasses Shield Pack even without explicit bypassShield arg
    applyDamageToActor(victim, 'atk', 'crimson_talon', 'elf', 14, true, false, events);
    expect(victim.energy).toBe(100);
    expect(victim.health).toBe(78);

    // Cratering bypasses Shield Pack (no crater energy drain, full HP damage)
    const sim = new MatchSimulation({ seed: 18601, teamSize: 2, botBackfill: false });
    const jumper = sim.addHumanPlayer('j1', 'Jumper', 'crimson_talon');
    applyArmorClassToActor(jumper, 'medium', 'shield');
    const gy = getHeight(20, 440);
    jumper.pos = { x: 20, y: gy + 0.2, z: 440 };
    jumper.vel = { x: 0, y: -38, z: 0 };
    jumper.grounded = false;
    jumper.packActive = true;
    jumper.energy = 100;
    jumper.health = 120;
    const inputs = new Map<string, PlayerCommand>([[jumper.id, makeCmd(1)]]);
    const evs = sim.step(PHYSICS.FIXED_DT, inputs);
    const crater = evs.find((e) => e.kind === 'weapon' && e.event.type === 'crater');
    expect(crater).toBeDefined();
    expect(jumper.health).toBeLessThan(120);
    // Energy only lost 1 tick of passive drain (4.5 / 60 = 0.075), NOT crater damage
    expect(jumper.energy).toBeCloseTo(100 - PACKS.shield.passiveDrainPerSec * PHYSICS.FIXED_DT, 2);
  });

  it('4. Energy Pack is purely passive (+55% regen, +15 max EN, [Q] toggle is a clean no-op)', () => {
    expect(PACKS.energy.passiveRegenMult).toBe(1.55);
    expect(PACKS.energy.passiveEnergyBonus).toBe(15);
    expect(PACKS.energy.burstEnergy).toBe(0);
    expect(PACKS.energy.isPassive).toBe(true);
    expect(PACK_TACTICAL_META.energy.tag).toBe('PASSIVE');

    const strider = makeActor('en_light', 'crimson_talon', 'light', 'energy');
    expect(strider.maxEnergy).toBe(ARMOR_CLASSES.light.maxEnergy + 15); // 135

    // [Q] toggle does nothing
    strider.energy = 40;
    const events: WeaponEvent[] = [];
    stepActorPack(strider, true, { x: 0, y: 0, z: -1 }, [strider], PHYSICS.FIXED_DT, events);
    expect(strider.energy).toBe(40);
    expect(strider.packActive).toBe(false);
    expect(strider.packCooldown).toBe(0);
    expect(events.length).toBe(0);

    // Passive +55% regen (Light 20 * 1.55 = 31 EN/s -> 0 -> 135 EN in ~4.35s)
    strider.energy = 0;
    strider.jetRechargeTimer = 0;
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(
        strider,
        { forward: 0, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT
      );
    }
    expect(strider.energy).toBeCloseTo(ARMOR_CLASSES.light.jetRegen * 1.55, 1);
  });

  it('5. Rail Laser is pure energy (maxAmmo 0), requires Energy Pack in Armory/runtime, dry-fires < 12 EN, flushes 100% energy, scales linearly, and Skyshot 1-shots airborne Light', () => {
    expect(WEAPONS.laser.maxAmmo).toBe(0);
    expect(isEnergyOnlyWeapon('laser')).toBe(true);
    expect(WEAPONS.laser.requiresPack).toBe('energy');
    expect(WEAPONS.laser.drainsAllEnergy).toBe(true);
    expect(getWeaponOrdnanceTag('laser')).toBe('HITSCAN • EN');

    // Loadout helper & sanitization enforce Energy Pack requirement
    expect(isWeaponAllowedForLoadout('light', 'laser', 'energy')).toBe(true);
    expect(isWeaponAllowedForLoadout('light', 'laser', 'shield')).toBe(false);
    expect(isWeaponAllowedForLoadout('medium', 'laser', 'energy')).toBe(false);

    expect(sanitizeLoadoutWeapons('light', ['discus', 'chaingun', 'laser'], 'energy')).toEqual([
      'discus',
      'chaingun',
      'laser',
    ]);
    const lightShieldSlots = sanitizeLoadoutWeapons('light', ['discus', 'chaingun', 'laser'], 'shield');
    expect(lightShieldSlots).not.toContain('laser');
    expect(lightShieldSlots.length).toBe(3);

    // Runtime tryFireWeapon refuses to fire Laser without Energy Pack even if forced
    const sniper = makeActor('sniper', 'crimson_talon', 'light', 'shield', { x: 0, y: 18, z: 0 });
    const target = makeActor('target', 'azure_spire', 'heavy', 'repair', { x: 0, y: 18, z: -25 });
    sniper.weapon = 'laser';
    sniper.energy = sniper.maxEnergy;
    const blockedEvents: WeaponEvent[] = [];
    tryFireWeapon(sniper, { x: 0, y: 0, z: -1 }, [], { value: 1 }, blockedEvents, () => 0.5, [sniper, target]);
    expect(blockedEvents.length).toBe(0);
    expect(sniper.energy).toBe(sniper.maxEnergy);

    // Switch to Energy Pack (maxEnergy = 135)
    applyArmorClassToActor(sniper, 'light', 'energy', ['discus', 'chaingun', 'laser']);
    sniper.weapon = 'laser';
    expect(sniper.maxEnergy).toBe(135);
    expect(sniper.ammo.laser).toBe(0);

    // Dry-fire below 12 EN (11.9 EN)
    sniper.energy = 11.9;
    const dryEvents: WeaponEvent[] = [];
    tryFireWeapon(sniper, { x: 0, y: 0, z: -1 }, [], { value: 1 }, dryEvents, () => 0.5, [sniper, target]);
    expect(dryEvents.length).toBe(0);
    expect(sniper.energy).toBe(11.9);

    // Half energy (67.5 / 135 = 50%) -> flushes energy to 0, deals 31 ground dmg
    sniper.energy = 67.5;
    const halfEvents: WeaponEvent[] = [];
    const hp0 = target.health;
    tryFireWeapon(sniper, { x: 0, y: 0, z: -1 }, [], { value: 1 }, halfEvents, () => 0.5, [sniper, target]);
    expect(sniper.energy).toBe(0);
    expect(target.health).toBeCloseTo(hp0 - 31, 1);

    // Full energy (135 / 135 = 100%) on airborne Light (85 HP) -> flushes energy to 0, Skyshot deals 88 dmg -> 1-shot kill!
    const airLight = makeActor('air_light', 'azure_spire', 'light', 'energy', { x: 0, y: 30, z: -25 });
    airLight.grounded = false;
    sniper.weaponCooldown = 0;
    sniper.energy = 135;
    const skyEvents: WeaponEvent[] = [];
    tryFireWeapon(sniper, { x: 0, y: 12 / 25, z: -1 }, [], { value: 1 }, skyEvents, () => 0.5, [sniper, airLight]);
    expect(sniper.energy).toBe(0);
    expect(airLight.alive).toBe(false);
    expect(airLight.health).toBe(0);
    expect(skyEvents.some((e) => e.type === 'kill' && e.airshot)).toBe(true);

    // ClientPredictor parity: predicts pure-energy full flush only with Energy Pack
    const predActor = makeActor('pred', 'crimson_talon', 'light', 'energy');
    predActor.weapon = 'laser';
    predActor.energy = 135;
    const predictor = new ClientPredictor();
    predictor.recordAndPredict(
      predActor,
      { forward: 0, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: true },
      PHYSICS.FIXED_DT,
      { boxes: [], ramps: [], cylinders: [] }
    );
    expect(predActor.energy).toBe(0);
    expect(predActor.weaponCooldown).toBeCloseTo(WEAPONS.laser.cooldown, 2);
  });

  it('6. Protocol v5 wire compatibility remains completely unchanged', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    expect(SNAPSHOT_ACTOR_BYTES).toBe(60);
  });
});
