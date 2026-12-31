import { describe, expect, it } from 'vitest';
import { ARMOR_CLASSES, BASE_GEOMETRY, createDefaultAmmo, PHYSICS } from '../config';
import { detonateMine, tryThrowMine } from '../deployables';
import { DEFAULT_MAP, MAPS } from '../maps';
import { MatchSimulation } from '../sim';
import type { ActorState, ProjectileState } from '../types';
import { destroyVehicle, trySpawnVehicle, type VehicleEvent } from '../vehicles';
import {
  hasBlastLineOfSight,
  hasLineOfSightSegment,
  stepProjectiles,
  type WeaponEvent,
} from '../weapons';

function makeActor(id: string, team: 'crimson_talon' | 'azure_spire', pos: { x: number; y: number; z: number }): ActorState {
  const cls = ARMOR_CLASSES.medium;
  return {
    id,
    name: id,
    team,
    controller: 'human',
    isPlayer: false,
    role: 'defender',
    armorClass: 'medium',
    pack: 'energy',
    packActive: false,
    packCooldown: 0,
    maxEnergy: cls.maxEnergy,
    beltGrenades: 2,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 2,
    beaconCooldown: 0,
    controlledTurretId: null,
    vehicleId: null,
    vehicleSeat: -1,
    loadoutSlots: ['discus', 'chaingun', 'grenade', 'mortar'],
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
    energy: cls.maxEnergy,
    jetRechargeTimer: 0,
    health: cls.maxHealth,
    maxHealth: cls.maxHealth,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: createDefaultAmmo('energy'),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
}

describe('STARCREST-091 Universal Explosion & Splash Wall Occlusion', () => {
  const map = DEFAULT_MAP;
  const colliders = map.createColliders();
  const baseZ = map.bases.crimson_talon.center.z; // +460
  const baseY = map.basePlateauHeight; // 18

  it('blocks projectile splash damage & knockback through solid bunker front wall while damaging same-room actors', () => {
    // Crimson front wall sits at z = baseZ + [21.0..22.2]; solid center pier spans x in [-3.5..+3.5]
    const shooter = makeActor('shooter', 'azure_spire', { x: 0, y: baseY, z: baseZ + 29.0 });
    const insideEnemy = makeActor('inside', 'crimson_talon', { x: 1.0, y: baseY, z: baseZ + 25.5 });
    const outsideEnemy = makeActor('outside', 'crimson_talon', { x: 0, y: baseY, z: baseZ + 19.2 });
    const actors = [shooter, insideEnemy, outsideEnemy];

    // Heavy mortar shell detonating right inside the solid front pier at z = baseZ + 22.8
    const proj: ProjectileState = {
      id: 1,
      ownerId: shooter.id,
      team: shooter.team,
      weapon: 'mortar',
      pos: { x: 0, y: baseY + 1.0, z: baseZ + 23.2 },
      prevPos: { x: 0, y: baseY + 1.0, z: baseZ + 24.5 },
      vel: { x: 0, y: 0, z: -65 },
      age: 0.1,
      maxAge: 4.0,
      bouncesLeft: 0,
      active: true,
    };

    const evs = stepProjectiles([proj], actors, colliders, PHYSICS.FIXED_DT, undefined, undefined, map);
    expect(evs.some((e) => e.type === 'explode')).toBe(true);
    // Inside room actor takes full mortar splash + knockback
    expect(insideEnemy.health).toBeLessThan(insideEnemy.maxHealth);
    expect(Math.hypot(insideEnemy.vel.x, insideEnemy.vel.y, insideEnemy.vel.z)).toBeGreaterThan(1.0);
    // Outside actor behind solid front wall takes 0 damage and 0 knockback
    expect(outsideEnemy.health).toBe(outsideEnemy.maxHealth);
    expect(outsideEnemy.vel).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('blocks indoor bunker floor blasts from hitting actors on the solid roof slab while allowing blasts through open Front Airlock', () => {
    const shooter = makeActor('shooter', 'azure_spire', { x: 6.0, y: baseY, z: baseZ + 28.0 });
    const roofEnemy = makeActor('roof', 'crimson_talon', { x: 6.0, y: baseY + BASE_GEOMETRY.BUNKER_HEIGHT, z: baseZ + 24.5 });
    const doorwayEnemy = makeActor('doorway', 'crimson_talon', { x: 6.0, y: baseY, z: baseZ + 19.5 });
    const actors = [shooter, roofEnemy, doorwayEnemy];

    // Mortar hitting floor right inside the open East Front Airlock (x = +6.0, z = baseZ + 23.0)
    const proj: ProjectileState = {
      id: 2,
      ownerId: shooter.id,
      team: shooter.team,
      weapon: 'mortar',
      pos: { x: 6.0, y: baseY + 0.4, z: baseZ + 23.2 },
      prevPos: { x: 6.0, y: baseY + 1.5, z: baseZ + 23.2 },
      vel: { x: 0, y: -45, z: 0 },
      age: 0.1,
      maxAge: 4.0,
      bouncesLeft: 0,
      active: true,
    };

    stepProjectiles([proj], actors, colliders, PHYSICS.FIXED_DT, undefined, undefined, map);
    // Solid roof slab blocks 100% of blast damage & knockback
    expect(roofEnemy.health).toBe(roofEnemy.maxHealth);
    expect(roofEnemy.vel).toEqual({ x: 0, y: 0, z: 0 });
    // Open Front Airlock (x in [3.5..8.5], y in [0..4.2]) legitimately passes blast to enemy in doorway sightline
    expect(doorwayEnemy.health).toBeLessThan(doorwayEnemy.maxHealth);
    expect(Math.hypot(doorwayEnemy.vel.x, doorwayEnemy.vel.y, doorwayEnemy.vel.z)).toBeGreaterThan(1.0);
  });

  it('preserves self disc-jumping on terrain and beside walls (+0.16m impactNormal air-side nudge)', () => {
    const gx = 0;
    const gz = 0;
    const gy = map.getHeight(gx, gz);
    const self = makeActor('self', 'crimson_talon', { x: gx, y: gy, z: gz });
    self.vel = { x: 0, y: 0, z: -25 };

    // Discus impacting floor right behind the player's boots
    const proj: ProjectileState = {
      id: 3,
      ownerId: self.id,
      team: self.team,
      weapon: 'discus',
      pos: { x: gx, y: gy + 0.3, z: gz + 1.2 },
      prevPos: { x: gx, y: gy + 1.2, z: gz + 0.4 },
      vel: { x: 0, y: -55, z: 35 },
      age: 0.05,
      maxAge: 3.0,
      bouncesLeft: 0,
      active: true,
    };

    stepProjectiles([proj], [self], colliders, PHYSICS.FIXED_DT, undefined, undefined, map);
    // Self disc-jump applies strong forward/upward boost
    expect(self.vel.y).toBeGreaterThan(3.0);
    expect(Math.hypot(self.vel.x, self.vel.z)).toBeGreaterThan(25.0);
  });

  it('blocks mine splash damage and chain-mine detonation across a solid bunker wall', () => {
    const owner = makeActor('owner', 'azure_spire', { x: 0, y: baseY, z: baseZ + 26.0 });
    const outsideVictim = makeActor('victim', 'crimson_talon', { x: 0, y: baseY, z: baseZ + 19.5 });
    const mines: ReturnType<typeof tryThrowMine>[] = [];
    const throwEvs: WeaponEvent[] = [];

    const mInside = tryThrowMine(owner, { x: 0, y: 0, z: -1 }, mines as never, { value: 1 }, throwEvs)!;
    mInside.pos = { x: 0, y: baseY + 0.1, z: baseZ + 23.0 };
    mInside.armed = true;
    mInside.grounded = true;
    owner.mineCooldown = 0;

    const mOutside = tryThrowMine(owner, { x: 0, y: 0, z: -1 }, mines as never, { value: 2 }, throwEvs)!;
    mOutside.pos = { x: 0, y: baseY + 0.1, z: baseZ + 20.2 }; // only 2.8m away, but separated by solid bunker front pier!
    mOutside.armed = true;
    mOutside.grounded = true;

    const detEvs: WeaponEvent[] = [];
    detonateMine(mInside, mines as never, [owner, outsideVictim], colliders, undefined, detEvs, {
      attackerId: owner.id,
      attackerTeam: owner.team,
      map,
    });

    expect(mInside.active).toBe(false);
    // Wall blocks chain detonation of mine on opposite side!
    expect(mOutside.active).toBe(true);
    // Wall blocks splash damage & knockback to outside victim!
    expect(outsideVictim.health).toBe(outsideVictim.maxHealth);
    expect(outsideVictim.vel).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('blocks vehicle destruction explosion splash through solid bunker walls and blocks indoor blasts from damaging outside vehicles', () => {
    const sim = new MatchSimulation({ seed: 9101, teamSize: 1, botBackfill: false });
    const pilot = sim.addHumanPlayer('p1', 'Pilot', 'crimson_talon');
    const insideEnemy = sim.addHumanPlayer('e1', 'Inside', 'azure_spire');

    // Place enemy inside crimson bunker behind solid west outer wall (x in [-18..-16.8], z_local in [22.2..29.8])
    insideEnemy.pos = { x: -13.5, y: baseY, z: baseZ + 26.0 };
    insideEnemy.vel = { x: 0, y: 0, z: 0 };

    const pad = sim.baseSystems.teams.crimson_talon.vehiclePad;
    pilot.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    const vehEvents: VehicleEvent[] = [];
    const spawnRes = trySpawnVehicle({
      actor: pilot,
      kind: 'scout',
      pad,
      vehicles: sim.vehicles,
      nextVehicleId: { value: 1 },
      mode: 'ctf',
      events: vehEvents,
    });
    expect(spawnRes.ok).toBe(true);
    const v = spawnRes.ok ? spawnRes.vehicle : null;
    expect(v).not.toBeNull();
    // Move scout just outside the solid west bunker wall (only ~6m from insideEnemy, separated by 1.2m wall)
    v!.pos = { x: -19.8, y: baseY + 1.5, z: baseZ + 26.0 };

    // 1. Indoor mortar detonating inside the bunker does 0 splash damage to the scout parked outside the wall
    const hpBefore = v!.health;
    sim.projectiles.push({
      id: 999,
      ownerId: insideEnemy.id,
      team: insideEnemy.team,
      weapon: 'mortar',
      pos: { x: -16.0, y: baseY + 1.0, z: baseZ + 26.0 },
      prevPos: { x: -14.0, y: baseY + 1.0, z: baseZ + 26.0 },
      vel: { x: -65, y: 0, z: 0 },
      age: 0.1,
      maxAge: 4.0,
      bouncesLeft: 0,
      active: true,
    });
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(v!.health).toBe(hpBefore);

    // 2. Destroying the outside scout deals 0 radial explosion splash/knockback to insideEnemy through the solid wall
    insideEnemy.health = insideEnemy.maxHealth;
    insideEnemy.vel = { x: 0, y: 0, z: 0 };
    const wepEvs: WeaponEvent[] = [];
    destroyVehicle(v!, sim.vehicles, sim.actors, pilot.id, pilot.team, vehEvents, wepEvs, undefined, undefined, sim.colliders, map);
    expect(insideEnemy.health).toBe(insideEnemy.maxHealth);
    expect(insideEnemy.vel).toEqual({ x: 0, y: 0, z: 0 });

    // Verify helper blocks blasts across Skybridge deck, solid rim abutments & sheer canyon cliff walls
    const sky = MAPS.skybridge_canyon;
    const skyCol = sky.createColliders();
    // Solid Skybridge deck blocks blasts between underpass and roadway
    expect(
      hasLineOfSightSegment(
        { x: 0, y: 18, z: 16 },
        { x: 0, y: 28, z: 16 },
        skyCol,
        sky
      )
    ).toBe(false);
    // Solid North rim abutment blocks blasts through cliff anchor block
    expect(
      hasLineOfSightSegment(
        { x: 0, y: 12, z: -60 },
        { x: 0, y: 12, z: -90 },
        skyCol,
        sky
      )
    ).toBe(false);
    // Sheer ~28m canyon cliff wall blocks blasts between canyon floor and behind the rim
    expect(
      hasLineOfSightSegment(
        { x: 75, y: 5, z: 36 },
        { x: 75, y: 18, z: 82 },
        skyCol,
        sky
      )
    ).toBe(false);
    expect(
      hasBlastLineOfSight(
        { x: 0, y: baseY + 1.0, z: baseZ + 23.0 },
        { x: 0, y: 0, z: 1 },
        [{ x: 0, y: baseY + 1.05, z: baseZ + 19.0 }],
        colliders,
        map
      )
    ).toBe(false);
  });
});
