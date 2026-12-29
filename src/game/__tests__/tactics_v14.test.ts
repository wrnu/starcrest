import { describe, expect, it } from 'vitest';
import {
  findActorTerminal,
  isActorSensorJammed,
  isEnemyVisibleOnRadar,
  OUTPOST_CAPTURE_SCORE,
  TURRET_SPECS,
} from '../baseSystems';
import { applyArmorClassToActor, PACKS, PHYSICS } from '../config';
import { MatchSimulation } from '../sim';
import * as THREE from 'three';
import {
  bindTrooperRig,
  createTrooperAnimState,
  DEATH_COLLAPSE_DURATION,
  stepDeathTumble,
  updateTrooperAnimation,
} from '../trooperAnim';
import { stepActorPack, stepProjectiles } from '../weapons';
import type { BeaconState, PlayerCommand, ProjectileState } from '../types';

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

describe('Starcrest v14 Tactical Depth Suite (STARCREST-086..089)', () => {
  it('STARCREST-086: Midfield Outpost switch flips ownership, terminal exclusivity, 260m radar, outpost mortar turret, forward spawns & C&H lockstep', () => {
    const sim = new MatchSimulation({ seed: 8601, teamSize: 3, botBackfill: false, mode: 'ctf' });
    const ct = sim.addHumanPlayer('ct1', 'CrimsonCap', 'crimson_talon');
    const az = sim.addHumanPlayer('az1', 'AzureScout', 'azure_spire');
    const outpost = sim.baseSystems.midfieldOutpost;

    expect(outpost.owner).toBeNull();
    expect(outpost.turret.turretKind).toBe('mortar');

    // Touch capture flips outpost to crimson_talon and awards +25 score
    ct.pos = { x: outpost.switchPos.x, y: outpost.switchPos.y, z: outpost.switchPos.z };
    sim.step(PHYSICS.FIXED_DT, new Map());
    expect(outpost.owner).toBe('crimson_talon');
    expect(outpost.turret.team).toBe('crimson_talon');
    expect(outpost.turret.online).toBe(true);
    expect(ct.score).toBeGreaterThanOrEqual(OUTPOST_CAPTURE_SCORE);

    // Midfield Inventory Terminal is now exclusive to crimson_talon
    const midTerm = sim.baseSystems.midfieldTerminal;
    expect(midTerm.team).toBe('crimson_talon');
    ct.pos = { x: midTerm.pos.x, y: midTerm.pos.y, z: midTerm.pos.z };
    az.pos = { x: midTerm.pos.x, y: midTerm.pos.y, z: midTerm.pos.z };
    expect(findActorTerminal(sim.baseSystems, ct)?.terminal.id).toBe(midTerm.id);
    expect(findActorTerminal(sim.baseSystems, az)).toBeNull();

    // Midfield 260m Pulse Radar detects enemy near midfield even if Crimson base radar is offline & viewer is far away
    sim.baseSystems.teams.crimson_talon.radar.health = 0;
    sim.baseSystems.teams.crimson_talon.radar.online = false;
    az.pos = { x: outpost.switchPos.x + 150, y: sim.map.getHeight(150, 0) + 2, z: 0 };
    expect(
      isEnemyVisibleOnRadar(
        az,
        { x: 0, y: 20, z: 450 },
        'crimson_talon',
        sim.baseSystems,
        sim.actors,
        sim.deployables,
        sim.beacons
      )
    ).toBe(true);

    // Flip cooldown blocks immediate recapture, then [E] interact flips to azure_spire
    az.pos = { x: outpost.switchPos.x, y: outpost.switchPos.y, z: outpost.switchPos.z };
    expect(sim.interactOutpost(az.id)).toBe(false);
    outpost.flipCooldown = 0;
    expect(sim.interactOutpost(az.id)).toBe(true);
    expect(outpost.owner).toBe('azure_spire');
    expect(sim.baseSystems.midfieldTerminal.team).toBe('azure_spire');
    expect(outpost.turret.team).toBe('azure_spire');

    // Forward spawn safety: uncontested -> spawns near outpost; contested -> falls back to base
    ct.pos = { x: 0, y: 20, z: 450 };
    az.role = 'raider';
    sim.respawnActor(az);
    const d0 = Math.hypot(az.pos.x - outpost.spawns[0].x, az.pos.z - outpost.spawns[0].z);
    const d1 = Math.hypot(az.pos.x - outpost.spawns[1].x, az.pos.z - outpost.spawns[1].z);
    expect(Math.min(d0, d1)).toBeLessThan(1.0);

    // Place enemy within 10m of outpost spawn -> must fall back to home base spawn
    ct.pos = { x: outpost.spawns[0].x, y: outpost.spawns[0].y, z: outpost.spawns[0].z };
    sim.respawnActor(az);
    expect(az.pos.z).toBeLessThan(-100);

    // C&H lockstep sync: controlPoints[0].owner drives midfieldOutpost.owner
    const cnhSim = new MatchSimulation({ seed: 8602, teamSize: 2, botBackfill: false, mode: 'cnh' });
    const cp0 = cnhSim.modeState.controlPoints[0];
    const pCnh = cnhSim.addHumanPlayer('cnh1', 'Capper', 'crimson_talon');
    pCnh.pos = { x: cp0.pos.x, y: cp0.pos.y, z: cp0.pos.z };
    for (let i = 0; i < 6; i++) {
      cnhSim.step(PHYSICS.FIXED_DT, new Map());
    }
    expect(cp0.owner).toBe('crimson_talon');
    expect(cnhSim.baseSystems.midfieldOutpost.owner).toBe('crimson_talon');

    // Mode gating: disabled in rabbit/dm/time_trial
    for (const mode of ['rabbit', 'dm', 'time_trial'] as const) {
      const mSim = new MatchSimulation({ seed: 8603, teamSize: 2, botBackfill: false, mode });
      const mp = mSim.addHumanPlayer('mp1', 'Solo', 'crimson_talon');
      mp.pos = { ...mSim.baseSystems.midfieldOutpost.switchPos };
      expect(mSim.interactOutpost(mp.id)).toBe(false);
    }
  });

  it('STARCREST-087: Sensor Jammer Pack drains energy, cloaks wearer + 18m allied aura from radar/turrets, and is countered by enemy Beacons', () => {
    const sim = new MatchSimulation({ seed: 8701, teamSize: 3, botBackfill: false, mode: 'ctf' });
    const jammer = sim.addHumanPlayer('j1', 'Ghost', 'crimson_talon');
    const allyNear = sim.addHumanPlayer('j2', 'Wingman', 'crimson_talon');
    const allyFar = sim.addHumanPlayer('j3', 'Sniper', 'crimson_talon');
    applyArmorClassToActor(jammer, 'light', 'sensor_jammer');
    jammer.pos = { x: 0, y: 20, z: 0 };
    allyNear.pos = { x: 14, y: 20, z: 0 }; // within 18m aura
    allyFar.pos = { x: 32, y: 20, z: 0 }; // outside 18m aura

    // Activate Sensor Jammer via packToggle
    const startEnergy = jammer.energy;
    stepActorPack(jammer, true, { x: 0, y: 0, z: -1 }, sim.actors, 1.0, []);
    expect(jammer.packActive).toBe(true);
    expect(jammer.energy).toBeLessThan(startEnergy - 4.0);
    expect(jammer.energy).toBeCloseTo(startEnergy - PACKS.sensor_jammer.drainPerSec, 1);

    // Wearer and nearby ally (< 18m) are jammed; distant ally (> 18m) is NOT jammed
    expect(isActorSensorJammed(jammer, sim.actors, sim.beacons, 'azure_spire')).toBe(true);
    expect(isActorSensorJammed(allyNear, sim.actors, sim.beacons, 'azure_spire')).toBe(true);
    expect(isActorSensorJammed(allyFar, sim.actors, sim.beacons, 'azure_spire')).toBe(false);

    // Enemy Radar omits jammed wearer & nearby ally, sees unjammed distant ally
    const azViewer = { x: 0, y: 20, z: -300 };
    expect(
      isEnemyVisibleOnRadar(jammer, azViewer, 'azure_spire', sim.baseSystems, sim.actors, sim.deployables, sim.beacons)
    ).toBe(false);
    expect(
      isEnemyVisibleOnRadar(allyNear, azViewer, 'azure_spire', sim.baseSystems, sim.actors, sim.deployables, sim.beacons)
    ).toBe(false);
    expect(
      isEnemyVisibleOnRadar(allyFar, azViewer, 'azure_spire', sim.baseSystems, sim.actors, sim.deployables, sim.beacons)
    ).toBe(true);

    // Enemy auto-turret cannot lock onto jammed player at 45m (> 12m cap)
    const azRocket = sim.baseSystems.teams.azure_spire.turrets[0];
    jammer.pos = { x: azRocket.pos.x, y: azRocket.pos.y + 8, z: azRocket.pos.z + 45 };
    azRocket.cooldown = 0;
    for (let i = 0; i < 20; i++) {
      sim.step(PHYSICS.FIXED_DT, new Map());
    }
    expect(sim.projectiles.filter((p) => p.fromTurret && p.ownerId === azRocket.id).length).toBe(0);

    // Enemy Beacon counterplay paints right through ECM jamming!
    const enemyBeacon: BeaconState = {
      id: 99,
      team: 'azure_spire',
      ownerId: 'az_scout',
      pos: { x: jammer.pos.x + 2, y: jammer.pos.y, z: jammer.pos.z },
      normal: { x: 0, y: 1, z: 0 },
      health: 60,
      maxHealth: 60,
      age: 0,
      maxAge: 90,
      active: true,
    };
    sim.beacons.push(enemyBeacon);
    expect(isActorSensorJammed(jammer, sim.actors, sim.beacons, 'azure_spire')).toBe(false);
    expect(
      isEnemyVisibleOnRadar(jammer, azViewer, 'azure_spire', sim.baseSystems, sim.actors, sim.deployables, sim.beacons)
    ).toBe(true);

    // Auto-deactivates when energy drains to 0
    jammer.energy = 0.05;
    stepActorPack(jammer, false, { x: 0, y: 0, z: -1 }, sim.actors, 0.2, []);
    expect(jammer.packActive).toBe(false);
  });

  it('STARCREST-088: Distinct Turret Archetypes (Rocket homing + Jammer break, Plasma, Indoor Ricochet Blaster, Outpost Mortar) & [O] remote piloting parity', () => {
    const sim = new MatchSimulation({ seed: 8801, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const ct = sim.addHumanPlayer('ct1', 'Tech', 'crimson_talon');
    const az = sim.addHumanPlayer('az1', 'Target', 'azure_spire');
    const ctSys = sim.baseSystems.teams.crimson_talon;
    const outpost = sim.baseSystems.midfieldOutpost;

    // 1. Verify all 4 distinct turret kinds
    expect(ctSys.turrets[0].turretKind).toBe('rocket');
    expect(ctSys.turrets[1].turretKind).toBe('plasma');
    expect(ctSys.turrets[2].turretKind).toBe('blaster');
    expect(outpost.turret.turretKind).toBe('mortar');

    // 2. Claim midfield outpost and verify [O] Command Circuit remote piloting fires each distinct archetype!
    outpost.flipCooldown = 0;
    ct.pos = { ...outpost.switchPos };
    expect(sim.interactOutpost(ct.id)).toBe(true);
    outpost.turret.cooldown = 0;

    const turretCases: Array<{ id: string; expectedKind: 'rocket' | 'plasma' | 'blaster' | 'mortar' }> = [
      { id: ctSys.turrets[0].id, expectedKind: 'rocket' },
      { id: ctSys.turrets[1].id, expectedKind: 'plasma' },
      { id: ctSys.turrets[2].id, expectedKind: 'blaster' },
      { id: outpost.turret.id, expectedKind: 'mortar' },
    ];
    for (const tc of turretCases) {
      sim.projectiles.length = 0;
      expect(sim.setTurretControl(ct.id, tc.id)).toBe(true);
      const inputs = new Map<string, PlayerCommand>();
      inputs.set(ct.id, makeInput({ seq: 10, tick: 10, yaw: 0, pitch: tc.expectedKind === 'blaster' ? -0.35 : 0.25, fire: true }));
      sim.step(PHYSICS.FIXED_DT, inputs);
      const fired = sim.projectiles.find((p) => p.fromTurret && p.turretKind === tc.expectedKind);
      expect(fired, `turret ${tc.expectedKind} projs=${JSON.stringify(sim.projectiles.map(x=>({w:x.weapon,tk:x.turretKind,ft:x.fromTurret})))}`).toBeDefined();
      if (tc.expectedKind === 'blaster') {
        expect(fired!.bouncesLeft).toBe(TURRET_SPECS.blaster.bounces);
        expect(fired!.turretSplashRadius).toBe(0);
      } else if (tc.expectedKind === 'mortar') {
        expect(fired!.turretGravity).toBeCloseTo(TURRET_SPECS.mortar.gravity, 2);
        expect(fired!.turretSplashRadius).toBeCloseTo(TURRET_SPECS.mortar.splashRadius, 2);
      }
      sim.setTurretControl(ct.id, null);
    }

    // 3. Rocket turret gentle homing steers toward airborne enemy, and Sensor Jammer breaks homing lock!
    az.pos = { x: 40, y: 65, z: 0 };
    az.vel = { x: 0, y: 0, z: 0 };
    applyArmorClassToActor(az, 'light', 'sensor_jammer');
    az.packActive = false;

    const rocketProj: ProjectileState = {
      id: 777,
      ownerId: ctSys.turrets[0].id,
      team: 'crimson_talon',
      weapon: 'discus',
      pos: { x: 0, y: 50, z: 0 },
      prevPos: { x: 0, y: 50, z: 0 },
      vel: { x: 0, y: 0, z: -82 },
      age: 0,
      maxAge: 4.0,
      active: true,
      bouncesLeft: 0,
      fromTurret: true,
      turretKind: 'rocket',
      turretDamage: 48,
      turretSplashMin: 14,
      turretSplashRadius: 6.5,
      homingTargetId: az.id,
      homingTurnRate: TURRET_SPECS.rocket.homingTurnRate,
    };
    const projs = [rocketProj];
    for (let i = 0; i < 15; i++) {
      stepProjectiles(projs, sim.actors, sim.colliders, PHYSICS.FIXED_DT, undefined, undefined, sim.map);
    }
    expect(rocketProj.vel.x).toBeGreaterThan(10); // Steered cleanly toward target at +X!

    // Now activate Sensor Jammer on target -> homing immediately breaks (no further turn toward +X)!
    az.packActive = true;
    const rocketJammed: ProjectileState = {
      ...rocketProj,
      id: 778,
      pos: { x: 0, y: 50, z: 0 },
      prevPos: { x: 0, y: 50, z: 0 },
      vel: { x: 0, y: 0, z: -82 },
      age: 0,
      active: true,
    };
    const projs2 = [rocketJammed];
    for (let i = 0; i < 15; i++) {
      stepProjectiles(projs2, sim.actors, sim.colliders, PHYSICS.FIXED_DT, undefined, undefined, sim.map);
    }
    expect(Math.abs(rocketJammed.vel.x)).toBeLessThan(0.01); // Straight line, lock broken!
  });

  it('STARCREST-089: Momentum-Preserving Ragdoll preserves lethal velocity, bounces/skids across terrain, handles stationary collapse, and keeps Tap-to-Ski untouched', () => {
    const sim = new MatchSimulation({ seed: 8901, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const victim = sim.addHumanPlayer('v1', 'Skier', 'crimson_talon');
    victim.pos = { x: 0, y: sim.map.getHeight(0, 0) + 12, z: 0 };
    victim.vel = { x: 58, y: 4, z: -15 };
    victim.health = 20;

    // 1. Lethal projectile hit preserves high-speed ski velocity + explosion knockback (never zeroed on death)
    const lethalDisc: ProjectileState = {
      id: 901,
      weapon: 'discus',
      ownerId: 'enemy_1',
      team: 'azure_spire',
      pos: { x: victim.pos.x - 0.8, y: victim.pos.y + 1.0, z: victim.pos.z },
      prevPos: { x: victim.pos.x - 2.4, y: victim.pos.y + 1.0, z: victim.pos.z },
      vel: { x: 95, y: 0, z: 0 },
      age: 0,
      maxAge: 3.0,
      bouncesLeft: 0,
      active: true,
    };
    stepProjectiles([lethalDisc], sim.actors, sim.colliders, PHYSICS.FIXED_DT, undefined, undefined, sim.map);
    expect(victim.alive).toBe(false);
    expect(victim.vel.x).toBeGreaterThan(60);
    expect(victim.vel.y).toBeGreaterThan(6);

    // 2. High-speed death tumble carries trajectory, bounces off terrain & settles cleanly
    const anim = createTrooperAnimState(1);
    anim.wasAlive = true;
    anim.deathPos = { ...victim.pos };
    anim.deathVel = { ...victim.vel };
    anim.deathDuration = Math.min(3.2, 1.35 + Math.hypot(victim.vel.x, victim.vel.y, victim.vel.z) * 0.032);
    anim.deathAngVel = { x: 5.2, y: 2.0, z: 3.1 };
    anim.deathTimer = 0;

    let bouncedAny = false;
    const startX = anim.deathPos.x;
    for (let i = 0; i < 180; i++) {
      const res = stepDeathTumble(anim, PHYSICS.FIXED_DT, sim.map, sim.colliders);
      if (res.bounced) bouncedAny = true;
      expect(Number.isFinite(anim.deathPos.x)).toBe(true);
      expect(Number.isFinite(anim.deathPos.y)).toBe(true);
      expect(Number.isFinite(anim.deathPos.z)).toBe(true);
    }
    expect(bouncedAny).toBe(true);
    expect(anim.deathBounces).toBeGreaterThanOrEqual(1);
    expect(anim.deathPos.x - startX).toBeGreaterThan(25); // Carried high-speed ski momentum!

    // 3. Stationary collapse retains classic 1.35s duration & near-zero displacement
    const statAnim = createTrooperAnimState(2);
    statAnim.deathPos = { x: 0, y: sim.map.getHeight(0, 0) + 0.3, z: 0 };
    statAnim.deathVel = { x: 0, y: 0, z: 0 };
    statAnim.deathDuration = DEATH_COLLAPSE_DURATION;
    for (let i = 0; i < 60; i++) {
      stepDeathTumble(statAnim, PHYSICS.FIXED_DT, sim.map, sim.colliders);
    }
    expect(statAnim.deathDuration).toBe(1.35);
    expect(Math.hypot(statAnim.deathPos.x, statAnim.deathPos.z)).toBeLessThan(1.5);

    // 4. T1 core physics constants match v18.0 Tribes 1 calibration
    expect(PHYSICS.GRAVITY).toBe(20.0);
    expect(PHYSICS.JUMP_VELOCITY).toBe(8.5);
    expect(PHYSICS.SKI_FRICTION).toBe(0.012);
    expect(PHYSICS.JET_UP_THRUST).toBe(24.8);
  });

  it('initializes local 1P death ragdoll on first newly-created visual frame & braces vehicle passengers (P1-V14-2 / P1-V14-3)', () => {
    const sim = new MatchSimulation({ seed: 410, teamSize: 2, botBackfill: false, mode: 'ctf' });
    const dummyRoot = new THREE.Group();
    const rig = bindTrooperRig(dummyRoot);

    const anim1p = createTrooperAnimState(0);
    expect(anim1p.wasAlive).toBe(true);
    const startY = sim.map.getHeight(0, 0) + 2.0;
    const vis = updateTrooperAnimation(
      rig,
      anim1p,
      {
        alive: false,
        grounded: false,
        skiing: true,
        jetting: false,
        pos: { x: 0, y: startY, z: 12 },
        vel: { x: 60, y: 8, z: 0 },
        yaw: 0,
        pitch: 0,
      },
      PHYSICS.FIXED_DT,
      sim.map,
      sim.colliders
    );
    expect(vis).toBe(true);
    expect(anim1p.wasAlive).toBe(false);
    expect(anim1p.deathDuration).toBeGreaterThan(2.5);
    for (let i = 0; i < 30; i++) {
      updateTrooperAnimation(
        rig,
        anim1p,
        {
          alive: false,
          grounded: false,
          skiing: false,
          jetting: false,
          pos: { x: 0, y: startY, z: 12 },
          vel: { x: 60, y: 8, z: 0 },
          yaw: 0,
          pitch: 0,
        },
        PHYSICS.FIXED_DT,
        sim.map,
        sim.colliders
      );
    }
    expect(anim1p.deathPos.x).toBeGreaterThan(20);

    const paxAnim = createTrooperAnimState(1);
    for (let i = 0; i < 30; i++) {
      updateTrooperAnimation(
        rig,
        paxAnim,
        {
          alive: true,
          grounded: false,
          skiing: false,
          jetting: false,
          ridingVehicle: true,
          pos: { x: 0, y: 30, z: 0 },
          vel: { x: 40, y: 0, z: 0 },
          yaw: 0,
          pitch: 0,
        },
        PHYSICS.FIXED_DT,
        sim.map,
        sim.colliders
      );
    }
    expect(paxAnim.wAir).toBeLessThan(0.05);
    expect(paxAnim.wSki).toBeGreaterThan(0.5);
  });
});
