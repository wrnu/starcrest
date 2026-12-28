import { describe, expect, it } from 'vitest';
import { WEAPONS, applyArmorClassToActor, PHYSICS } from '../config';
import { MatchSimulation } from '../sim';
import {
  damageVehicle,
  ejectActorFromVehicle,
  getVehicleSeatWorldPos,
  isVehicleEmpty,
  stepVehiclePhysics,
  tryBoardVehicle,
  tryFireVehicleWeapon,
  VEHICLE_ABANDON_SEC,
  VEHICLE_CEILING_Y,
  VEHICLE_CONFIGS,
  type VehicleEvent,
} from '../vehicles';
import type { MoveInput, PlayerCommand } from '../types';

function makeInput(overrides: Partial<PlayerCommand> = {}): PlayerCommand {
  return {
    seq: 1,
    tick: 1,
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

describe('Starcrest v14 Aerial Vehicles & Base Vehicle Pads (STARCREST-085)', () => {
  it('spawns Scout, LPC, and HPC from powered Vehicle Pad, enforces armor pilot rules, pad cooldown, stacking & generator guards', () => {
    const sim = new MatchSimulation({ seed: 101, teamSize: 3, botBackfill: false, mode: 'ctf' });
    const p1 = sim.addHumanPlayer('p1', 'Ace', 'crimson_talon');
    const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;

    // Move p1 onto friendly vehicle pad
    p1.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };

    // Heavy armor cannot pilot Scout or LPC, CAN pilot HPC
    applyArmorClassToActor(p1, 'heavy', 'repair');
    expect(sim.spawnVehicle(p1.id, 'scout').ok).toBe(false);
    expect(sim.spawnVehicle(p1.id, 'lpc').ok).toBe(false);
    const hpcRes = sim.spawnVehicle(p1.id, 'hpc');
    expect(hpcRes.ok).toBe(true);
    expect(p1.vehicleId).toBe(hpcRes.vehicle!.id);
    expect(p1.vehicleSeat).toBe(0);
    expect(pad.spawnCooldown).toBeCloseTo(VEHICLE_CONFIGS.hpc.padCooldownSec, 2);

    // Eject and verify pad stacking guard blocks spawning another vehicle while HPC sits on pad
    expect(sim.interactVehicle(p1.id).action).toBe('eject');
    expect(p1.vehicleId).toBeNull();
    pad.spawnCooldown = 0;
    p1.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    applyArmorClassToActor(p1, 'light', 'energy');
    const blocked = sim.spawnVehicle(p1.id, 'scout');
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toContain('Clear the Vehicle Pad');

    // Move HPC clear of pad -> Scout spawns cleanly
    hpcRes.vehicle!.pos.x += 25;
    const scoutRes = sim.spawnVehicle(p1.id, 'scout');
    expect(scoutRes.ok).toBe(true);
    expect(scoutRes.vehicle!.kind).toBe('scout');
    expect(p1.vehicleId).toBe(scoutRes.vehicle!.id);

    // Generator offline disables Vehicle Pad spawning, while already-spawned vehicles remain active
    sim.interactVehicle(p1.id);
    scoutRes.vehicle!.pos.x += 25;
    pad.spawnCooldown = 0;
    sim.baseSystems.teams.crimson_talon.generator.health = 0;
    sim.baseSystems.teams.crimson_talon.generator.online = false;
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(pad.online).toBe(false);
    p1.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    expect(sim.spawnVehicle(p1.id, 'lpc').ok).toBe(false);
    expect(scoutRes.vehicle!.active).toBe(true);
  });

  it('supports multi-seat LPC boarding, hijacking empty enemy vehicle, eject with inherited momentum, and passenger firing/repair', () => {
    const sim = new MatchSimulation({ seed: 202, teamSize: 3, botBackfill: false, mode: 'ctf' });
    const pilot = sim.addHumanPlayer('pilot', 'PilotA', 'crimson_talon');
    const pax = sim.addHumanPlayer('pax', 'GunnerB', 'crimson_talon');
    const enemy = sim.addHumanPlayer('enemy', 'RaiderC', 'azure_spire');
    const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;

    applyArmorClassToActor(pilot, 'medium', 'shield');
    applyArmorClassToActor(pax, 'heavy', 'repair');
    pilot.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    const lpcRes = sim.spawnVehicle(pilot.id, 'lpc');
    expect(lpcRes.ok).toBe(true);
    const lpc = lpcRes.vehicle!;

    // Heavy teammate boards LPC as passenger seat 1 (even though Heavy cannot pilot LPC!)
    pax.pos = { x: lpc.pos.x + 2, y: lpc.pos.y, z: lpc.pos.z };
    const boardPax = sim.interactVehicle(pax.id);
    expect(boardPax.ok).toBe(true);
    expect(boardPax.action).toBe('board');
    expect(pax.vehicleId).toBe(lpc.id);
    expect(pax.vehicleSeat).toBe(1);

    // Enemy cannot board an occupied friendly LPC
    enemy.pos = { x: lpc.pos.x + 2, y: lpc.pos.y, z: lpc.pos.z };
    expect(sim.interactVehicle(enemy.id).ok).toBe(false);

    // Fly forward with afterburner, fire pilot nose plasma & passenger handheld discus & passenger mid-flight repair
    lpc.health = 320;
    for (let i = 0; i < 45; i++) {
      const inputs = new Map<string, PlayerCommand>();
      inputs.set(
        pilot.id,
        makeInput({ seq: i + 1, tick: i + 1, forward: 1, jumpPressed: true, jet: true, yaw: 0, pitch: 0.05, fire: i === 5 })
      );
      inputs.set(
        pax.id,
        makeInput({ seq: i + 1, tick: i + 1, yaw: 0.4, pitch: 0, fire: i === 5, packToggle: i === 1, weapon: 'discus' })
      );
      sim.step(PHYSICS.FIXED_DT, inputs);
    }

    // Vehicle moved forward at speed, passenger stayed locked to seat, pilot fired twin plasma & pax fired discus + repaired hull
    expect(Math.hypot(lpc.vel.x, lpc.vel.z)).toBeGreaterThan(20);
    const expectedSeat = getVehicleSeatWorldPos(lpc, 1);
    expect(Math.hypot(pax.pos.x - expectedSeat.x, pax.pos.y - expectedSeat.y, pax.pos.z - expectedSeat.z)).toBeLessThan(0.05);
    expect(lpc.health).toBeGreaterThan(320); // Passenger Repair Pack healed dropship mid-air!
    expect(sim.projectiles.some((p) => p.fromVehicle && p.ownerId === pilot.id)).toBe(true);
    expect(sim.projectiles.some((p) => !p.fromVehicle && p.ownerId === pax.id && p.weapon === 'discus')).toBe(true);

    // Eject passenger carries full dropship momentum + upward pop!
    const preVelZ = lpc.vel.z;
    sim.interactVehicle(pax.id);
    expect(pax.vehicleId).toBeNull();
    expect(pax.vel.z).toBeCloseTo(preVelZ, 1);
    expect(pax.vel.y).toBeGreaterThanOrEqual(8.0);

    // Pilot ejects -> vehicle empty -> enemy hijacks it and flips vehicle.team to azure_spire!
    sim.interactVehicle(pilot.id);
    expect(isVehicleEmpty(lpc)).toBe(true);
    enemy.pos = { x: lpc.pos.x + 1.5, y: lpc.pos.y, z: lpc.pos.z };
    const hijack = sim.interactVehicle(enemy.id);
    expect(hijack.ok).toBe(true);
    expect(lpc.team).toBe('azure_spire');
    expect(lpc.pilotId).toBe(enemy.id);
  });

  it('enforces ceiling/boundary clamps, vehicle destruction eject + splash, abandonment cleanup, and mode gating', () => {
    const sim = new MatchSimulation({ seed: 303, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const pilot = sim.addHumanPlayer('p1', 'Flyer', 'crimson_talon');
    const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;
    pilot.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    const v = sim.spawnVehicle(pilot.id, 'scout').vehicle!;

    // Ceiling & boundary clamp
    v.pos = { x: sim.map.softBoundary + 50, y: VEHICLE_CEILING_Y + 40, z: 0 };
    v.vel = { x: 40, y: 20, z: 0 };
    const flyIn: MoveInput = { forward: 1, right: 0, jumpPressed: true, jet: false, yaw: 0, pitch: 0.4, fire: false };
    stepVehiclePhysics(v, flyIn, PHYSICS.FIXED_DT, sim.map, sim.colliders);
    expect(v.pos.x).toBeLessThanOrEqual(sim.map.softBoundary);
    expect(v.pos.y).toBeLessThanOrEqual(VEHICLE_CEILING_Y);

    // Pilot carries enemy flag in vehicle -> vehicle destroyed -> occupant ejected with blast dmg & flag drops if lethal
    sim.ctf.flags.azure_spire.status = 'CARRIED';
    sim.ctf.flags.azure_spire.carrierId = pilot.id;
    pilot.health = 30; // lethal when 45 explosion eject dmg hits
    const vEvs: VehicleEvent[] = [];
    const wEvs: any[] = [];
    damageVehicle(v, 999, 'enemy_1', 'azure_spire', sim.vehicles, sim.actors, vEvs, wEvs);
    expect(v.active).toBe(false);
    expect(pilot.vehicleId).toBeNull();
    expect(pilot.alive).toBe(false);
    expect(pilot.vel.y).toBeGreaterThanOrEqual(12.0); // momentum preserved for ragdoll!
    expect(vEvs.some((e) => e.type === 'vehicle_destroyed')).toBe(true);

    // Abandonment cleanup at 45s
    const sim2 = new MatchSimulation({ seed: 304, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const p2 = sim2.addHumanPlayer('p2', 'Abandoner', 'crimson_talon');
    const pad2 = sim2.baseSystems.teams.crimson_talon.vehiclePad;
    p2.pos = { x: pad2.pos.x, y: pad2.pos.y, z: pad2.pos.z };
    const v2 = sim2.spawnVehicle(p2.id, 'scout').vehicle!;
    sim2.interactVehicle(p2.id);
    v2.abandonTimer = VEHICLE_ABANDON_SEC - 0.01;
    sim2.step(PHYSICS.FIXED_DT, new Map());
    expect(sim2.vehicles.length).toBe(0);

    // Mode gating: disabled in rabbit, dm, time_trial
    for (const mode of ['rabbit', 'dm', 'time_trial'] as const) {
      const mSim = new MatchSimulation({ seed: 305, teamSize: 2, botBackfill: false, mode });
      const mp = mSim.addHumanPlayer('mp1', 'Runner', 'crimson_talon');
      const mPad = mSim.baseSystems.teams.crimson_talon.vehiclePad;
      mp.pos = { x: mPad.pos.x, y: mPad.pos.y, z: mPad.pos.z };
      expect(mSim.spawnVehicle(mp.id, 'scout').ok).toBe(false);
    }

    // Silence unused imports lint check
    void ejectActorFromVehicle;
    void tryBoardVehicle;
    void tryFireVehicleWeapon;
  });

  it('hover-climbs smoothly on Scout, LPC, and HPC when Space/jumpPressed is held continuously (P1-V14-1)', () => {
    for (const kind of ['scout', 'lpc', 'hpc'] as const) {
      const sim = new MatchSimulation({ seed: 306, teamSize: 2, botBackfill: false, mode: 'ctf' });
      const pilot = sim.addHumanPlayer('pilot_hover', 'HoverPilot', 'crimson_talon');
      const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;
      pilot.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
      const spawn = sim.spawnVehicle(pilot.id, kind);
      expect(spawn.ok).toBe(true);
      const v = spawn.vehicle!;
      const yBefore = v.pos.y;

      // Hold jumpPressed continuously for 0.65s (39 ticks @ 60Hz)
      for (let i = 0; i < 39; i++) {
        sim.step(
          PHYSICS.FIXED_DT,
          new Map([[pilot.id, makeInput({ seq: i + 1, tick: i + 1, jumpPressed: true, yaw: v.yaw, pitch: 0 })]])
        );
      }
      expect(v.pos.y - yBefore).toBeGreaterThan(4.0);
    }

    // Verify LPC & HPC passenger seat offsets sit flush on boarding skids / gunwale decks (P1-V14-2)
    expect(VEHICLE_CONFIGS.lpc.seatOffsets[1].y).toBeCloseTo(-0.13, 2);
    expect(VEHICLE_CONFIGS.lpc.seatOffsets[2].y).toBeCloseTo(-0.13, 2);
    for (let s = 1; s <= 4; s++) {
      expect(VEHICLE_CONFIGS.hpc.seatOffsets[s].y).toBeCloseTo(0.07, 2);
    }
  });

  it('prevents 2x direct+splash vehicle damage (P1-REV-V14-1), disables pilot zero-drain pack exploit (P1-REV-V14-2), and blocks ELF drain through solid walls (P1-REV-V14-4)', () => {
    const sim = new MatchSimulation({ seed: 309, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const pilot = sim.addHumanPlayer('p1', 'Pilot', 'crimson_talon');
    const enemy = sim.addHumanPlayer('e1', 'Enemy', 'azure_spire');
    pilot.pack = 'sensor_jammer';
    pilot.packActive = true;

    const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;
    pilot.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    const spawn = sim.spawnVehicle(pilot.id, 'hpc');
    expect(spawn.ok).toBe(true);
    const v = spawn.vehicle!;

    // P1-REV-V14-2: Pilot personal pack is cleared on spawn and stays off while piloting
    expect(pilot.packActive).toBe(false);
    pilot.packActive = true;
    sim.step(PHYSICS.FIXED_DT, new Map([[pilot.id, makeInput({ seq: 1, tick: 1, yaw: v.yaw, pitch: 0 })]]));
    expect(pilot.packActive).toBe(false);

    // P1-REV-V14-1: Direct Arc Discus hit applies exact 1x WEAPONS.discus.directDamage (90), NOT 2x (180)
    const hpBefore = v.health;
    sim.projectiles.push({
      id: 777,
      ownerId: enemy.id,
      team: enemy.team,
      weapon: 'discus',
      pos: { x: v.pos.x, y: v.pos.y, z: v.pos.z - 5.0 },
      prevPos: { x: v.pos.x, y: v.pos.y, z: v.pos.z - 8.0 },
      vel: { x: 0, y: 0, z: 95 },
      age: 0.05,
      maxAge: 3.0,
      bouncesLeft: 0,
      active: true,
    });
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(hpBefore - v.health).toBe(WEAPONS.discus.directDamage);

    // P1-REV-V14-4: ELF drain cannot pass through solid bunker wall
    const baseZ = sim.map.bases.crimson_talon.center.z;
    const baseY = sim.map.basePlateauHeight;
    v.pos = { x: -19.8, y: baseY + 1.5, z: baseZ + 26.0 }; // just outside solid west wall
    v.energy = 100;
    const vHpBeforeElf = v.health;
    enemy.loadoutSlots = ['elf', 'discus', 'chaingun'];
    enemy.weapon = 'elf';
    enemy.pos = { x: -13.5, y: baseY, z: baseZ + 26.0 }; // inside bunker behind solid west wall
    enemy.yaw = Math.PI * 0.5; // facing -x toward vehicle through wall
    enemy.pitch = 0;
    sim.step(PHYSICS.FIXED_DT, new Map([[enemy.id, makeInput({ seq: 1, tick: 1, fire: true, yaw: Math.PI * 0.5, pitch: 0 })]]));
    expect(v.energy).toBe(100);
    expect(v.health).toBe(vHpBeforeElf);
  });
});
