import { describe, expect, it } from 'vitest';
import {
  canActorSwapLoadout,
  createBaseSystemsState,
  createStructureDamageHooks,
  damageGenerator,
  damageRadar,
  damageTerminal,
  damageTurret,
  GENERATOR_BACKUP_DELAY_SEC,
  GENERATOR_MAX_HP,
  getLocalRepairPadState,
  getTeamRadarRange,
  INDOOR_TURRET_RANGE,
  RADAR_MAX_HP,
  RADAR_ONLINE_THRESHOLD,
  RADAR_RANGE_OFFLINE,
  RADAR_RANGE_ONLINE,
  repairGenerator,
  stepBaseSystems,
  syncBasePowerFlags,
  TERMINAL_MAX_HP,
  TERMINAL_ONLINE_THRESHOLD,
  TURRET_MAX_HP,
  TURRET_ONLINE_THRESHOLD,
  type BaseSystemEvent,
} from '../baseSystems';
import { BASES, createBaseColliders, PHYSICS, WEAPONS } from '../config';
import { isColliderSolidForTeam } from '../physics';
import { MatchSimulation } from '../sim';
import type { ProjectileState } from '../types';
import { stepActorPack, stepProjectiles, type WeaponEvent } from '../weapons';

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

  it('applies 2.2x Fusion Mortar siege multiplier ONCE to enemy Generator (no double damage, bounce, or pre-intercept mutation)', () => {
    const state = createBaseSystemsState();
    const colliders = createBaseColliders();
    const events: BaseSystemEvent[] = [];
    const hooks = createStructureDamageHooks(state, events);
    const genPos = BASES.azure_spire.generator;

    // 1. Bouncing mortar shell hitting generator bounces cleanly with 0 structure damage
    const bouncingProj: ProjectileState = {
      id: 10,
      weapon: 'mortar',
      ownerId: 'ct_heavy',
      team: 'crimson_talon',
      pos: { x: genPos.x, y: genPos.y + 2.2, z: genPos.z + 3.0 },
      prevPos: { x: genPos.x, y: genPos.y + 2.2, z: genPos.z + 3.5 },
      vel: { x: 0, y: 0, z: -60 },
      age: 0.5,
      maxAge: 3.4,
      bouncesLeft: 2,
      active: true,
    };
    stepProjectiles([bouncingProj], [], colliders, PHYSICS.FIXED_DT, hooks);
    expect(bouncingProj.active).toBe(true);
    expect(bouncingProj.bouncesLeft).toBe(1);
    expect(state.teams.azure_spire.generator.health).toBe(GENERATOR_MAX_HP);

    // 2. Defending trooper standing in open side doorway in front of generator intercepts Chaingun bullet -> 0 generator damage
    const sim = new MatchSimulation({ seed: 112, teamSize: 2, botBackfill: false });
    const defender = sim.addHumanPlayer('as_def', 'Defender', 'azure_spire');
    defender.pos = { x: genPos.x + 3.5, y: genPos.y + 1.2, z: genPos.z };
    const cgProj: ProjectileState = {
      id: 11,
      weapon: 'chaingun',
      ownerId: 'ct_raider',
      team: 'crimson_talon',
      pos: { x: genPos.x + 5.0, y: genPos.y + 2.2, z: genPos.z },
      prevPos: { x: genPos.x + 5.5, y: genPos.y + 2.2, z: genPos.z },
      vel: { x: -260, y: 0, z: 0 },
      age: 0.2,
      maxAge: 1.5,
      bouncesLeft: 0,
      active: true,
    };
    const defHpBefore = defender.health;
    stepProjectiles([cgProj], [defender], colliders, PHYSICS.FIXED_DT, hooks);
    expect(defender.health).toBeLessThan(defHpBefore);
    expect(state.teams.azure_spire.generator.health).toBe(GENERATOR_MAX_HP);

    // 3. Single detonating Fusion Mortar deals 165 * 2.2 = 363 damage ONCE (500 -> ~137 HP, NOT 0!)
    const mortarProj: ProjectileState = {
      id: 1,
      weapon: 'mortar',
      ownerId: 'ct_heavy',
      team: 'crimson_talon',
      pos: { x: genPos.x, y: genPos.y + 2.2, z: genPos.z + 2.6 },
      prevPos: { x: genPos.x, y: genPos.y + 2.2, z: genPos.z + 3.4 },
      vel: { x: 0, y: 0, z: -50 },
      age: 3.5,
      maxAge: 3.4,
      bouncesLeft: 0,
      active: true,
    };
    stepProjectiles([mortarProj], [], colliders, PHYSICS.FIXED_DT, hooks);
    expect(state.teams.azure_spire.generator.health).toBeGreaterThanOrEqual(130);
    expect(state.teams.azure_spire.generator.health).toBeLessThanOrEqual(142);
    expect(state.teams.azure_spire.generator.online).toBe(true);
  });

  it('enforces 50% repair hysteresis on destroyed Turret and Radar at 60 Hz and emits turret_up / radar_up once', () => {
    const sim = new MatchSimulation({ seed: 113, teamSize: 2, botBackfill: false });
    const eng = sim.addHumanPlayer('as_eng', 'Engineer', 'azure_spire');
    eng.pack = 'repair';
    eng.packActive = true;
    eng.energy = 100;

    const state = createBaseSystemsState();
    const events: BaseSystemEvent[] = [];
    const hooks = createStructureDamageHooks(state, events);
    const turret = state.teams.azure_spire.turrets[0];
    const radar = state.teams.azure_spire.radar;

    // Destroy Turret -> offline & destroyed
    damageTurret(state, turret, TURRET_MAX_HP, 'ct_raider', events);
    syncBasePowerFlags(state);
    expect(turret.health).toBe(0);
    expect(turret.destroyed).toBe(true);
    expect(turret.online).toBe(false);
    expect(events.filter((e) => e.type === 'turret_down').length).toBe(1);

    // Repair turret at 60 Hz with Repair Pack
    eng.pos = { x: turret.pos.x, y: turret.pos.y, z: turret.pos.z + 4.0 };
    const lookAtTurret = { x: 0, y: 0, z: -1 };
    const wev: WeaponEvent[] = [];

    // Tick 1 (0.633 HP): MUST remain offline & zero turret_up events
    stepActorPack(eng, false, lookAtTurret, [], PHYSICS.FIXED_DT, wev, hooks);
    syncBasePowerFlags(state);
    expect(turret.health).toBeGreaterThan(0);
    expect(turret.health).toBeLessThan(TURRET_ONLINE_THRESHOLD);
    expect(turret.online).toBe(false);
    expect(events.filter((e) => e.type === 'turret_up').length).toBe(0);

    // Continue 60 Hz ticks until full repair
    for (let tick = 0; tick < 360; tick++) {
      eng.energy = 100;
      eng.packActive = true;
      stepActorPack(eng, false, lookAtTurret, [], PHYSICS.FIXED_DT, wev, hooks);
      syncBasePowerFlags(state);
      if (turret.health < TURRET_ONLINE_THRESHOLD) {
        expect(turret.online).toBe(false);
      } else {
        expect(turret.online).toBe(true);
      }
    }
    expect(turret.online).toBe(true);
    expect(turret.destroyed).toBe(false);
    expect(events.filter((e) => e.type === 'turret_up').length).toBe(1);

    // Destroy Radar -> offline (220m range) & destroyed
    damageRadar(state, 'azure_spire', RADAR_MAX_HP, 'ct_raider', events);
    syncBasePowerFlags(state);
    expect(radar.health).toBe(0);
    expect(radar.destroyed).toBe(true);
    expect(radar.online).toBe(false);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_OFFLINE);
    expect(events.filter((e) => e.type === 'radar_down').length).toBe(1);

    // Repair radar at 60 Hz
    eng.pos = { x: radar.pos.x, y: radar.pos.y, z: radar.pos.z + 4.0 };
    const lookAtRadar = { x: 0, y: 0.1, z: -1 };
    stepActorPack(eng, false, lookAtRadar, [], PHYSICS.FIXED_DT, wev, hooks);
    syncBasePowerFlags(state);
    expect(radar.online).toBe(false);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_OFFLINE);
    expect(events.filter((e) => e.type === 'radar_up').length).toBe(0);

    for (let tick = 0; tick < 300; tick++) {
      eng.energy = 100;
      eng.packActive = true;
      stepActorPack(eng, false, lookAtRadar, [], PHYSICS.FIXED_DT, wev, hooks);
      syncBasePowerFlags(state);
      if (radar.health < RADAR_ONLINE_THRESHOLD) {
        expect(radar.online).toBe(false);
      } else {
        expect(radar.online).toBe(true);
      }
    }
    expect(radar.online).toBe(true);
    expect(radar.destroyed).toBe(false);
    expect(getTeamRadarRange(state, 'azure_spire')).toBe(RADAR_RANGE_ONLINE);
    expect(events.filter((e) => e.type === 'radar_up').length).toBe(1);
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

  it('supports Indoor Gen-Room Turret (turrets[2]), individually destructible/repairable Inventory Terminals, and clean bunker spawns (STARCREST-074)', () => {
    const colliders = createBaseColliders();
    const state = createBaseSystemsState();
    const events: BaseSystemEvent[] = [];

    for (const team of ['crimson_talon', 'azure_spire'] as const) {
      const sys = state.teams[team];
      expect(sys.turrets.length).toBe(3);
      expect(sys.turrets[2].indoor).toBe(true);
      expect(sys.turrets[2].id).toBe(`${team}_turret_2`);
      expect(sys.terminals.length).toBe(2);
      expect(sys.terminals[0].maxHealth).toBe(TERMINAL_MAX_HP);
      expect(sys.terminals[0].powered).toBe(true);

      // Zero spawn points may overlap any solid bunker/platform collider!
      for (const sp of BASES[team].spawns) {
        for (const box of colliders.boxes) {
          if (!isColliderSolidForTeam(box, team, { crimson_talon: true, azure_spire: true })) continue;
          const overlapX = sp.x + PHYSICS.PLAYER_RADIUS > box.minX && sp.x - PHYSICS.PLAYER_RADIUS < box.maxX;
          const overlapZ = sp.z + PHYSICS.PLAYER_RADIUS > box.minZ && sp.z - PHYSICS.PLAYER_RADIUS < box.maxZ;
          const overlapY = sp.y + PHYSICS.PLAYER_HEIGHT > box.minY + 0.05 && sp.y < box.maxY - 0.05;
          expect(overlapX && overlapY && overlapZ, `${team} spawn (${sp.x},${sp.y},${sp.z}) overlaps collider`).toBe(false);
        }
      }
    }

    // Destroying Terminal 0 takes ONLY Terminal 0 offline while Terminal 1 stays usable; Repair Pack restores at 50% threshold
    const ctSys = state.teams.crimson_talon;
    const term0Pos = ctSys.terminals[0].pos;
    const term1Pos = ctSys.terminals[1].pos;
    expect(damageTerminal(state, ctSys.terminals[0], TERMINAL_MAX_HP, 'enemy', events)).toBe(true);
    syncBasePowerFlags(state);
    expect(ctSys.terminals[0].destroyed).toBe(true);
    expect(ctSys.terminals[0].powered).toBe(false);
    expect(ctSys.terminals[1].powered).toBe(true);
    expect(events.some((e) => e.type === 'terminal_down')).toBe(true);

    const sim = new MatchSimulation({ seed: 212, teamSize: 2, botBackfill: false });
    const eng = sim.addHumanPlayer('eng', 'Engineer', 'crimson_talon');
    eng.pos = { ...term0Pos };
    expect(canActorSwapLoadout(state, eng)).toBe(false);
    eng.pos = { ...term1Pos };
    expect(canActorSwapLoadout(state, eng)).toBe(true);

    // Repair Terminal 0 via Repair Pack
    eng.pos = { x: term0Pos.x + 2.5, y: term0Pos.y, z: term0Pos.z };
    eng.pack = 'repair';
    const hooks = createStructureDamageHooks(state, events);
    const lookAtTerm0 = { x: -1, y: 0.25, z: 0 };
    const wev: WeaponEvent[] = [];
    for (let tick = 0; tick < 220; tick++) {
      eng.energy = 100;
      eng.packActive = true;
      stepActorPack(eng, false, lookAtTerm0, [], PHYSICS.FIXED_DT, wev, hooks);
      syncBasePowerFlags(state);
    }
    expect(ctSys.terminals[0].health).toBeGreaterThanOrEqual(TERMINAL_ONLINE_THRESHOLD);
    expect(ctSys.terminals[0].destroyed).toBe(false);
    expect(ctSys.terminals[0].powered).toBe(true);
    expect(events.some((e) => e.type === 'terminal_up')).toBe(true);

    // Indoor Gen-Room Turret piloting via Command Circuit + auto-engagement inside chamber
    expect(sim.setTurretControl(eng.id, 'crimson_talon_turret_2')).toBe(true);
    expect(eng.controlledTurretId).toBe('crimson_talon_turret_2');
    expect(sim.setTurretControl(eng.id, null)).toBe(true);

    const indoorTur = state.teams.crimson_talon.turrets[2];
    const raider = sim.addHumanPlayer('raider', 'Raider', 'azure_spire');
    raider.pos = { x: 0, y: 18.0, z: BASES.crimson_talon.center.z + 32.0 };
    const distToTurret = Math.hypot(raider.pos.x - indoorTur.pos.x, raider.pos.z - indoorTur.pos.z);
    expect(distToTurret).toBeLessThan(INDOOR_TURRET_RANGE);
    const proj: ProjectileState[] = [];
    const nextProjId = { value: 1 };
    const turWev: WeaponEvent[] = [];
    for (let tick = 0; tick < 120; tick++) {
      stepBaseSystems(state, [raider], proj, nextProjId, colliders, PHYSICS.FIXED_DT, turWev);
    }
    expect(indoorTur.targetId).toBe(raider.id);
    expect(proj.length).toBeGreaterThan(0);
  });

  it('blocks exterior splash damage through solid bunker roof/walls & active Force Fields (P1-REV-1) and aims indoor turrets inward (P1-V12B-2)', () => {
    const colliders = createBaseColliders();
    const state = createBaseSystemsState();
    const events: BaseSystemEvent[] = [];
    const hooks = createStructureDamageHooks(state, events, { colliders });

    // Indoor turrets default facing INWARD toward the Generator Chamber (never into the front concrete pier!)
    expect(state.teams.crimson_talon.turrets[2].yaw).toBeCloseTo(Math.PI, 4);
    expect(state.teams.azure_spire.turrets[2].yaw).toBeCloseTo(0, 4);
    expect(state.teams.crimson_talon.turrets[2].pitch).toBeCloseTo(-0.22, 2);

    const ctSys = state.teams.crimson_talon;
    const genStartHp = ctSys.generator.health;
    const indoorTurStartHp = ctSys.turrets[2].health;
    const term0StartHp = ctSys.terminals[0].health;
    const term1StartHp = ctSys.terminals[1].health;

    // 1. Exterior Mortar splash on solid bunker roof slabs (bunker_roof_front & bunker_roof_rear): 0 wallbang damage!
    hooks.onExplosion!(
      { x: 0, y: 24.85, z: BASES.crimson_talon.center.z + 24.5 },
      18.0,
      140,
      1.35,
      'raider',
      'azure_spire'
    );
    hooks.onExplosion!(
      { x: 0, y: 24.85, z: BASES.crimson_talon.center.z + 36.0 },
      18.0,
      140,
      1.35,
      'raider',
      'azure_spire'
    );
    expect(ctSys.generator.health).toBe(genStartHp);
    expect(ctSys.turrets[2].health).toBe(indoorTurStartHp);
    expect(ctSys.terminals[0].health).toBe(term0StartHp);
    expect(ctSys.terminals[1].health).toBe(term1StartHp);

    // 2. Exterior splash outside active East Force Field (x = 18.8) cannot damage East Terminal while Generator is online
    hooks.onExplosion!(
      { x: 18.8, y: 19.2, z: BASES.crimson_talon.center.z + 32.0 },
      12.0,
      110,
      1.2,
      'raider',
      'azure_spire'
    );
    expect(ctSys.terminals[1].health).toBe(term1StartHp);

    // 3. Interior splash inside Generator Chamber damages Generator & Indoor Turret normally
    hooks.onExplosion!(
      { x: 0, y: 19.5, z: BASES.crimson_talon.center.z + 29.5 },
      9.0,
      110,
      1.2,
      'raider',
      'azure_spire'
    );
    expect(ctSys.generator.health).toBeLessThan(genStartHp);
    expect(ctSys.turrets[2].health).toBeLessThan(indoorTurStartHp);

    // 4. Once Generator drops (Force Field collapses), exterior splash through the open East portal damages East Terminal!
    ctSys.generator.health = 0;
    ctSys.generator.online = false;
    hooks.onExplosion!(
      { x: 18.8, y: 19.2, z: BASES.crimson_talon.center.z + 32.0 },
      12.0,
      110,
      1.2,
      'raider',
      'azure_spire'
    );
    expect(ctSys.terminals[1].health).toBeLessThan(term1StartHp);
  });

  it('enforces solid Repair Pad deck + 4 corner pylon colliders and gates trooper/vehicle repair on Base Generator power (STARCREST-154 / v19.3)', () => {
    const colliders = createBaseColliders();
    for (const team of ['crimson_talon', 'azure_spire'] as const) {
      const deck = colliders.boxes.find((b) => b.id === `${team}_repair_pad_deck`);
      expect(deck, `missing ${team}_repair_pad_deck`).toBeDefined();
      expect(deck!.maxY - BASES[team].center.y).toBeCloseTo(0.24, 2);
      for (let i = 0; i < 4; i++) {
        const pylon = colliders.boxes.find((b) => b.id === `${team}_repair_pad_pylon_${i}`);
        expect(pylon, `missing ${team}_repair_pad_pylon_${i}`).toBeDefined();
        expect(pylon!.maxY - BASES[team].center.y).toBeCloseTo(3.45, 2);
        const cx = 0.5 * (pylon!.minX + pylon!.maxX);
        const cz = 0.5 * (pylon!.minZ + pylon!.maxZ);
        expect(Math.abs(cx - BASES[team].repairPad.x)).toBeCloseTo(2.55, 2);
        expect(Math.abs(cz - BASES[team].repairPad.z)).toBeCloseTo(1.85, 2);
        expect(pylon!.maxX - pylon!.minX).toBeCloseTo(1.1, 2);
        expect(pylon!.maxZ - pylon!.minZ).toBeCloseTo(0.96, 2);
      }
    }

    const sim = new MatchSimulation();
    const state = createBaseSystemsState();
    const pad = BASES.crimson_talon.repairPad;
    const trooper = sim.actors[0];
    trooper.team = 'crimson_talon';
    trooper.pos = { x: pad.x, y: pad.y, z: pad.z };
    trooper.health = 50;
    const veh = {
      id: 1,
      kind: 'scout' as const,
      team: 'crimson_talon' as const,
      active: true,
      pos: { x: pad.x + 1.0, y: pad.y + 0.5, z: pad.z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      roll: 0,
      health: 100,
      maxHealth: 280,
      energy: 100,
      maxEnergy: 100,
      weaponCooldown: 0,
      pilotId: null,
      passengerIds: [] as (string | null)[],
      abandonTimer: 0,
    };

    const nextProjId = { value: 1 };
    // Generator online -> repairs both friendly trooper & parked vehicle
    stepBaseSystems(state, [trooper], [], nextProjId, colliders, 1.0, [], [], undefined, undefined, undefined, [], [veh]);
    expect(trooper.health).toBeGreaterThan(50);
    expect(veh.health).toBeGreaterThan(100);

    // Generator destroyed -> Repair Pad powers down, zero trooper or vehicle repair
    const hpAfterOnline = trooper.health;
    const vehHpAfterOnline = veh.health;
    state.teams.crimson_talon.generator.health = 0;
    state.teams.crimson_talon.generator.online = false;
    stepBaseSystems(state, [trooper], [], nextProjId, colliders, 1.0, [], [], undefined, undefined, undefined, [], [veh]);
    expect(trooper.health).toBe(hpAfterOnline);
    expect(veh.health).toBe(vehHpAfterOnline);
  });

  it('heals seated pilots/passengers on powered outdoor Repair Pad even at full vehicle hull, respects non-base modes, and reports accurate getLocalRepairPadState (STARCREST-163)', () => {
    const colliders = createBaseColliders();
    const sim = new MatchSimulation();
    const state = createBaseSystemsState();
    const pad = BASES.crimson_talon.repairPad;

    const pilot = sim.actors[0];
    pilot.team = 'crimson_talon';
    pilot.alive = true;
    pilot.vehicleId = 7;
    pilot.vehicleSeat = 0;
    pilot.health = 45;
    pilot.energy = 20;
    pilot.pos = { x: pad.x, y: pad.y + 1.0, z: pad.z };

    const passenger = sim.actors[1];
    passenger.team = 'crimson_talon';
    passenger.alive = true;
    passenger.vehicleId = 7;
    passenger.vehicleSeat = 1;
    passenger.health = 60;
    passenger.energy = 30;
    passenger.pos = { x: pad.x, y: pad.y + 1.0, z: pad.z };

    const fullHullVeh = {
      id: 7,
      kind: 'lpc' as const,
      team: 'crimson_talon' as const,
      active: true,
      pos: { x: pad.x + 0.8, y: pad.y + 0.8, z: pad.z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      roll: 0,
      health: 520,
      maxHealth: 520,
      energy: 100,
      maxEnergy: 100,
      weaponCooldown: 0,
      pilotId: pilot.id,
      passengerIds: [passenger.id, null, null, null] as (string | null)[],
      abandonTimer: 0,
    };

    // Proximity helper reports repairing for full-hull vehicle with injured pilot
    const inVehRepairing = getLocalRepairPadState(pilot, sim.map, state, 'ctf', [fullHullVeh]);
    expect(inVehRepairing).toEqual({
      visible: true,
      online: true,
      repairing: true,
      target: 'vehicle',
      vehicleName: 'VALKYRIE LPC',
    });

    // Stepping baseSystems heals BOTH seated pilot and passenger even though vehicle hull is full!
    const nextProjId = { value: 1 };
    stepBaseSystems(
      state,
      [pilot, passenger],
      [],
      nextProjId,
      colliders,
      1.0,
      [],
      [],
      undefined,
      undefined,
      undefined,
      [],
      [fullHullVeh]
    );
    expect(pilot.health).toBeGreaterThan(45);
    expect(pilot.energy).toBeGreaterThan(20);
    expect(passenger.health).toBeGreaterThan(60);
    expect(passenger.energy).toBeGreaterThan(30);

    // Non-base mode (DM) stays completely dormant
    const hpBeforeDm = pilot.health;
    expect(getLocalRepairPadState(pilot, sim.map, state, 'dm', [fullHullVeh])).toBeNull();
    stepBaseSystems(
      state,
      [pilot, passenger],
      [],
      nextProjId,
      colliders,
      1.0,
      [],
      [],
      undefined,
      undefined,
      { mode: 'dm', friendlyFire: false },
      [],
      [fullHullVeh]
    );
    expect(pilot.health).toBe(hpBeforeDm);

    // On-foot ready vs repairing vs offline vs out-of-range
    pilot.vehicleId = null;
    pilot.vehicleSeat = undefined;
    pilot.health = pilot.maxHealth;
    pilot.energy = pilot.maxEnergy;
    const onFootReady = getLocalRepairPadState(pilot, sim.map, state, 'ctf', []);
    expect(onFootReady).toEqual({
      visible: true,
      online: true,
      repairing: false,
      target: 'trooper',
    });

    pilot.health = pilot.maxHealth - 20;
    const onFootRepairing = getLocalRepairPadState(pilot, sim.map, state, 'ctf', []);
    expect(onFootRepairing?.repairing).toBe(true);

    state.teams.crimson_talon.generator.online = false;
    const onFootOffline = getLocalRepairPadState(pilot, sim.map, state, 'ctf', []);
    expect(onFootOffline).toEqual({
      visible: true,
      online: false,
      repairing: false,
      target: 'trooper',
    });

    pilot.pos = { x: pad.x + 25, y: pad.y, z: pad.z };
    expect(getLocalRepairPadState(pilot, sim.map, state, 'ctf', [])).toBeNull();
  });
});
