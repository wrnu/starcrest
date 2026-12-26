import { describe, expect, it } from 'vitest';
import {
  canActorSwapLoadout,
  createBaseSystemsState,
  createStructureDamageHooks,
  damageGenerator,
  GENERATOR_BACKUP_DELAY_SEC,
  GENERATOR_MAX_HP,
  getTeamRadarRange,
  RADAR_RANGE_OFFLINE,
  RADAR_RANGE_ONLINE,
  repairGenerator,
  stepBaseSystems,
  type BaseSystemEvent,
} from '../baseSystems';
import { BASES, createBaseColliders, PHYSICS, WEAPONS } from '../config';
import { MatchSimulation } from '../sim';
import type { ProjectileState } from '../types';
import { stepProjectiles, type WeaponEvent } from '../weapons';

describe('STARCREST-050 Inventory Terminals, Base Power Grid & Turrets', () => {
  it('powers down terminals, turrets, and radar when Generator is destroyed and restores at 50% repair', () => {
    const state = createBaseSystemsState();
    const events: BaseSystemEvent[] = [];

    expect(state.teams.azure_spire.generator.online).toBe(true);
    expect(state.teams.azure_spire.terminals[0].powered).toBe(true);
    expect(state.teams.azure_spire.turrets[0].online).toBe(true);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_ONLINE);

    // Destroy Azure Spire generator
    damageGenerator(state, 'azure_spire', GENERATOR_MAX_HP, 'ct_raider', events);
    expect(state.teams.azure_spire.generator.online).toBe(false);
    expect(state.teams.azure_spire.terminals[0].powered).toBe(false);
    expect(state.teams.azure_spire.terminals[1].powered).toBe(false);
    expect(state.teams.azure_spire.turrets[0].online).toBe(false);
    expect(state.teams.azure_spire.radar.online).toBe(false);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_OFFLINE);
    expect(events.some((e) => e.type === 'generator_down' && e.team === 'azure_spire')).toBe(true);
    // Neutral midfield terminal stays online!
    expect(state.midfieldTerminal.powered).toBe(true);

    // Partial repair below 50% (200 HP) keeps generator offline
    repairGenerator(state, 'azure_spire', 200, 'as_eng', events);
    expect(state.teams.azure_spire.generator.online).toBe(false);

    // Repair across 50% threshold (250 HP) brings entire base grid back online!
    repairGenerator(state, 'azure_spire', 60, 'as_eng', events);
    expect(state.teams.azure_spire.generator.online).toBe(true);
    expect(state.teams.azure_spire.terminals[0].powered).toBe(true);
    expect(state.teams.azure_spire.turrets[0].online).toBe(true);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_ONLINE);
    expect(events.some((e) => e.type === 'generator_up' && e.team === 'azure_spire')).toBe(true);
  });

  it('heals, refills ammo/grenades, and allows class swap only at powered Inventory Terminals', () => {
    const sim = new MatchSimulation({ seed: 99, teamSize: 2, botBackfill: false });
    const player = sim.addHumanPlayer('p1', 'You', 'crimson_talon');

    // Away from terminal -> class swap rejected
    player.pos = { x: 100, y: 18, z: 100 };
    expect(sim.selectLoadout(player.id, 'heavy', 'repair').ok).toBe(false);

    // Step onto powered friendly Inventory Terminal -> heals, refills ammo/grenades, permits class swap
    const term0 = BASES.crimson_talon.inventoryStations[0];
    player.pos = { x: term0.x, y: term0.y, z: term0.z };
    player.health = 40;
    player.ammo.discus = 3;
    player.beltGrenades = 0;
    sim.step(0.5, new Map());

    expect(player.health).toBeGreaterThan(55);
    expect(player.ammo.discus).toBe(WEAPONS.discus.maxAmmo);
    expect(player.beltGrenades).toBe(3);
    expect(canActorSwapLoadout(sim.baseSystems, player)).toBe(true);
    expect(sim.selectLoadout(player.id, 'heavy', 'repair').ok).toBe(true);
    expect(player.armorClass).toBe('heavy');
    expect(player.maxHealth).toBe(195);

    // Destroy Crimson Talon generator -> friendly terminal blocks resupply & class swap!
    damageGenerator(sim.baseSystems, 'crimson_talon', GENERATOR_MAX_HP, 'enemy', []);
    player.health = 50;
    player.ammo.mortar = 1;
    sim.step(0.5, new Map());
    expect(player.atTerminal).toBe(true);
    expect(player.atTerminalPowered).toBe(false);
    expect(player.ammo.mortar).toBe(1);
    expect(sim.selectLoadout(player.id, 'light', 'energy').ok).toBe(false);
  });

  it('auto-restores destroyed generator after 75s anti-deadlock backup timer', () => {
    const state = createBaseSystemsState();
    const colliders = createBaseColliders();
    damageGenerator(state, 'crimson_talon', GENERATOR_MAX_HP, 'raider', []);
    expect(state.teams.crimson_talon.generator.online).toBe(false);

    // Advance 75s backup wait + 12s capacitor recharge
    for (let i = 0; i < (GENERATOR_BACKUP_DELAY_SEC + 12) * 10; i++) {
      stepBaseSystems(state, [], [], { value: 1 }, colliders, 0.1, []);
    }
    expect(state.teams.crimson_talon.generator.online).toBe(true);
    expect(state.teams.crimson_talon.generator.health).toBeGreaterThanOrEqual(250);
  });

  it('tracks and fires watchtower Auto-Defense Turrets at intruding enemies when powered', () => {
    const sim = new MatchSimulation({ seed: 101, teamSize: 2, botBackfill: false });
    const intruder = sim.addHumanPlayer('raider', 'Raider', 'crimson_talon');
    const turPos = BASES.azure_spire.turrets[0];
    // Hover intruder 35m in front of Azure Spire watchtower turret with clear LOS
    intruder.pos = { x: turPos.x, y: turPos.y + 2, z: turPos.z + 35 };

    const weaponEvents: WeaponEvent[] = [];
    for (let i = 0; i < 90; i++) {
      stepBaseSystems(
        sim.baseSystems,
        sim.actors,
        sim.projectiles,
        { value: 500 + i },
        sim.colliders,
        PHYSICS.FIXED_DT,
        weaponEvents
      );
    }
    expect(sim.baseSystems.teams.azure_spire.turrets[0].targetId).toBe(intruder.id);
    expect(weaponEvents.some((e) => e.type === 'fire' && e.shooterId === 'azure_spire_turret_0')).toBe(true);
  });

  it('applies 2.2x Fusion Mortar siege multiplier to enemy Generator', () => {
    const state = createBaseSystemsState();
    const colliders = createBaseColliders();
    const events: BaseSystemEvent[] = [];
    const hooks = createStructureDamageHooks(state, events);
    const genPos = BASES.azure_spire.generator;
    const mortarProj: ProjectileState = {
      id: 1,
      weapon: 'mortar',
      ownerId: 'ct_heavy',
      team: 'crimson_talon',
      pos: { x: genPos.x, y: genPos.y + 1.5, z: genPos.z + 1.0 },
      prevPos: { x: genPos.x, y: genPos.y + 2.0, z: genPos.z + 2.0 },
      vel: { x: 0, y: -5, z: -10 },
      age: 3.5,
      maxAge: 3.4,
      bouncesLeft: 0,
      active: true,
    };
    stepProjectiles([mortarProj], [], colliders, PHYSICS.FIXED_DT, hooks);
    // 165 * 2.2 = 363 structure damage from a single direct/close mortar shell!
    expect(state.teams.azure_spire.generator.health).toBeLessThan(200);
  });

  it('keeps dead player health at 0 when selecting loadout during respawn and returns accurate denial reasons', () => {
    const sim = new MatchSimulation({ seed: 109, teamSize: 2, botBackfill: false });
    const player = sim.addHumanPlayer('player', 'You', 'crimson_talon');
    // Move away from any terminal while alive -> denial mentions powered terminal (not offline generator)
    player.pos = { x: 140, y: 20, z: 140 };
    const awayRes = sim.selectLoadout(player.id, 'heavy', 'energy');
    expect(awayRes.ok).toBe(false);
    expect(awayRes.reason).toContain('powered Inventory Terminal');

    // Destroy own generator while standing at own terminal -> denial specifically mentions offline generator
    const termPos = BASES.crimson_talon.inventoryStations[0];
    player.pos = { x: termPos.x, y: termPos.y, z: termPos.z };
    damageGenerator(sim.baseSystems, 'crimson_talon', GENERATOR_MAX_HP, 'enemy', []);
    const offlineRes = sim.selectLoadout(player.id, 'heavy', 'energy');
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.reason?.toLowerCase()).toContain('offline');

    // K-out while dead -> loadout swap succeeds without setting health = maxHealth while dead
    expect(sim.kOutActor(player.id)).toBe(true);
    expect(player.alive).toBe(false);
    expect(player.health).toBe(0);
    const deadRes = sim.selectLoadout(player.id, 'heavy', 'energy');
    expect(deadRes.ok).toBe(true);
    expect(player.armorClass).toBe('heavy');
    expect(player.maxHealth).toBe(195);
    expect(player.health).toBe(0);

    // Respawning restores full Heavy maxHealth
    sim.respawnActor(player);
    expect(player.alive).toBe(true);
    expect(player.health).toBe(195);
  });
});
