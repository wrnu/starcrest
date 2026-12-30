import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createBaseSystemsState,
  createStructureDamageHooks,
  findActorTerminal,
  getActiveForceFields,
} from '../baseSystems';
import { applyArmorClassToActor, createDefaultAmmo, PHYSICS } from '../config';
import { MAP_ORDER, MAPS } from '../maps';
import { stepActorPhysics } from '../physics';
import { MatchSimulation } from '../sim';
import type { ActorState, MoveInput, PlayerCommand, Team, Vec3 } from '../types';
import { segmentBoxHit, stepProjectiles, tryFireWeapon, type WeaponEvent } from '../weapons';

const IDLE_MOVE: MoveInput = {
  forward: 0,
  right: 0,
  jumpPressed: false,
  jet: false,
  yaw: 0,
  pitch: 0,
  fire: false,
};

function makeActor(id: string, team: Team, pos: Vec3): ActorState {
  return {
    id,
    name: id,
    team,
    controller: 'human',
    isPlayer: true,
    pos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    health: 120,
    maxHealth: 120,
    energy: 100,
    maxEnergy: 100,
    jetRechargeTimer: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    skiPulseTimer: 0,
    skiChainTimer: 0,
    skiChain: 0,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: createDefaultAmmo('shield'),
    armorClass: 'medium',
    pack: 'shield',
    packActive: false,
    packCooldown: 0,
    loadoutSlots: ['discus', 'chaingun', 'grenade', 'plasma'],
    beltGrenades: 3,
    beltGrenadeCooldown: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    controlledTurretId: null,
    vehicleId: null,
    vehicleSeat: -1,
    kills: 0,
    deaths: 0,
    role: 'capper',
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
}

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

function parseRuleZIndex(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\n)\\s*(?:[^\\n{}]*,\\s*)?${escaped}\\s*(?:,[^{]*)?\\{([\\s\\S]*?)\\}`, 'g');
  let found: number | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const zMatch = match[1].match(/z-index\s*:\s*(\d+)/);
    if (zMatch) found = Number(zMatch[1]);
  }
  if (found === null) {
    throw new Error(`Missing explicit z-index for selector "${selector}" in src/style.css`);
  }
  return found;
}

describe('STARCREST-115: Deterministic HUD Z-Index Layering Above Helmet Visor', () => {
  it('places all core HUD bars, panels, reticle, and feeds strictly above .hud-visor and atmospheric overlays', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf8');

    // Screen-edge atmospheric layer (1..8)
    const zLowHealth = parseRuleZIndex(css, '.hud-low-health');
    const zShield = parseRuleZIndex(css, '.hud-shield-border');
    const zSpeedLines = parseRuleZIndex(css, '.hud-speed-lines');
    const zWind = parseRuleZIndex(css, '.hud-wind-streaks');
    const zVisor = parseRuleZIndex(css, '.hud-visor');
    const zIff = parseRuleZIndex(css, '.iff-layer');
    const zScope = parseRuleZIndex(css, '.hud-scope-overlay');

    expect(zLowHealth).toBe(1);
    expect(zShield).toBe(1);
    expect(zSpeedLines).toBe(2);
    expect(zWind).toBe(3);
    expect(zVisor).toBe(4);
    expect(zIff).toBe(6);
    expect(zScope).toBe(8);

    // Reticle & combat indicators (10) strictly above visor & scope
    for (const sel of ['.crosshair', '.hitmarker', '.damage-arc-wrap', '.hud-lead-caret', '.hud-lead-tick']) {
      expect(parseRuleZIndex(css, sel)).toBeGreaterThan(zScope);
      expect(parseRuleZIndex(css, sel)).toBeGreaterThan(zVisor);
    }

    // Core HUD panels & top score/info bars (12..14) strictly above visor, wind streaks, and scope
    for (const sel of [
      '.hud-panel',
      '.hud-bottom-left',
      '.hud-feed',
      '.hud-telemetry',
      '.hud-top-bar',
      '.hud-mode-bar',
      '.hud-net-pill',
      '.hud-outpost-pill',
      '.hud-missile-lock',
      '.hud-vehicle',
    ]) {
      const z = parseRuleZIndex(css, sel);
      expect(z).toBeGreaterThan(zVisor);
      expect(z).toBeGreaterThan(zWind);
      expect(z).toBeGreaterThan(zScope);
    }

    // Top score/info bars sit cleanly at z-index 14
    expect(parseRuleZIndex(css, '.hud-top-bar')).toBe(14);
    expect(parseRuleZIndex(css, '.hud-mode-bar')).toBe(14);
    expect(parseRuleZIndex(css, '.hud-net-pill')).toBe(14);
    expect(parseRuleZIndex(css, '.hud-outpost-pill')).toBe(14);

    // Toasts/banners sit above core HUD panels (16) and below Scoreboard (20) / Interactive Menus (25..42)
    const zScoreboard = parseRuleZIndex(css, '.scoreboard-overlay');
    const zComms = parseRuleZIndex(css, '.hud-comms');
    const zTerminal = parseRuleZIndex(css, '.hud-terminal-menu');
    const zCmd = parseRuleZIndex(css, '.hud-command-circuit');
    for (const sel of [
      '.hud-mortar-arc',
      '.spectator-banner',
      '.killcam-banner',
      '.boundary-warning',
      '.net-status-banner',
      '.hud-tt-split',
      '.hud-streak-banner',
      '.banner-toast',
      '.accolade-toast',
      '.terminal-prompt',
      '.respawn-banner',
    ]) {
      const z = parseRuleZIndex(css, sel);
      expect(z).toBeGreaterThan(14);
      expect(z).toBeLessThan(zScoreboard);
    }
    expect(parseRuleZIndex(css, '.hud-chat')).toBe(18);
    expect(zScoreboard).toBe(20);
    expect(zComms).toBe(25);
    expect(zTerminal).toBe(40);
    expect(zCmd).toBe(42);
  });
});

describe('STARCREST-116: Physical Permanent & Deployable Inventory Stations', () => {
  it('blocks troopers from walking through back gantry & side wings while allowing smooth front-bay pad step-up across all 4 maps', () => {
    for (const mapId of MAP_ORDER) {
      const map = MAPS[mapId];
      const colliders = map.createColliders();
      const baseSystems = createBaseSystemsState(map);

      // 1. Verify zero base or midfield outpost spawns overlap any solid collider box
      const allSpawns = [
        ...map.bases.crimson_talon.spawns,
        ...map.bases.azure_spire.spawns,
        ...baseSystems.midfieldOutpost.spawns,
      ];
      for (const sp of allSpawns) {
        for (const box of colliders.boxes) {
          if (box.teamGate) continue;
          const overlapX = sp.x + PHYSICS.PLAYER_RADIUS > box.minX && sp.x - PHYSICS.PLAYER_RADIUS < box.maxX;
          const overlapZ = sp.z + PHYSICS.PLAYER_RADIUS > box.minZ && sp.z - PHYSICS.PLAYER_RADIUS < box.maxZ;
          const overlapY = sp.y < box.maxY - 0.25 && sp.y + PHYSICS.PLAYER_HEIGHT > box.minY + 0.02;
          expect(overlapX && overlapY && overlapZ, `${mapId} spawn overlaps ${box.id}`).toBe(false);
        }
      }

      // 2. Midfield station (rotY = 0, back at -Z, wings at +-X, open front at +Z)
      const mid = map.midfieldStation;
      // Walking +Z into back gantry from behind (z = -3.2 -> +Z) must stop before back gantry (z = -1.85 - 0.65 = -2.5)
      const midBack = makeActor('mid_back', 'crimson_talon', { x: mid.x, y: mid.y, z: mid.z - 3.2 });
      for (let i = 0; i < 60; i++) {
        stepActorPhysics(midBack, { ...IDLE_MOVE, forward: -1 }, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      }
      expect(midBack.pos.z).toBeLessThanOrEqual(mid.z - 2.45);

      // Walking +X into left wing-pylon from x = -3.5 at z = -0.6 must stop before left wing (x = -2.15 - 0.65 = -2.8)
      const midWing = makeActor('mid_wing', 'crimson_talon', { x: mid.x - 3.5, y: mid.y, z: mid.z - 0.6 });
      for (let i = 0; i < 60; i++) {
        stepActorPhysics(midWing, { ...IDLE_MOVE, right: 1 }, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      }
      expect(midWing.pos.x).toBeLessThanOrEqual(mid.x - 2.75);

      // Walking -Z into open front bay from z = +3.2 smoothly steps onto the +0.24m pad and triggers findActorTerminal
      const midFront = makeActor('mid_front', 'crimson_talon', { x: mid.x, y: mid.y, z: mid.z + 3.2 });
      for (let i = 0; i < 45; i++) {
        stepActorPhysics(midFront, { ...IDLE_MOVE, forward: 1 }, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      }
      // Reaches standing bay (pushed cleanly in front of back gantry z = -0.75 + 0.65 = -0.10)
      expect(midFront.pos.z).toBeGreaterThanOrEqual(mid.z - 0.15);
      expect(midFront.pos.z).toBeLessThan(mid.z + 1.5);
      expect(midFront.pos.y).toBeCloseTo(mid.y + 0.24, 1);
      expect(findActorTerminal(baseSystems, midFront)).not.toBeNull();

      // 3. Base West Indoor Station (x = -13.2, rotY = +PI/2, open front faces +X, back at x = -15.05..-13.95)
      const westSt = map.bases.crimson_talon.inventoryStations[0];
      const baseY = map.bases.crimson_talon.center.y;
      // Walking -X into open front bay from x = -10.5 smoothly steps onto pad and stays stopped by back gantry
      const baseFront = makeActor('base_front', 'crimson_talon', { x: westSt.x + 2.7, y: baseY, z: westSt.z });
      for (let i = 0; i < 60; i++) {
        stepActorPhysics(baseFront, { ...IDLE_MOVE, right: -1 }, PHYSICS.FIXED_DT, colliders, undefined, undefined, map);
      }
      expect(baseFront.pos.x).toBeGreaterThanOrEqual(westSt.x - 0.75 - PHYSICS.PLAYER_RADIUS - 0.05);
      expect(baseFront.pos.x).toBeLessThan(westSt.x + 1.0);
      expect(baseFront.pos.y).toBeCloseTo(baseY + 0.24, 1);
      expect(findActorTerminal(baseSystems, baseFront)).not.toBeNull();
    }
  });

  it('allows direct shots & splash from behind/beside an enemy inventory station to damage it while blocking friendly/neutral shots', () => {
    const map = MAPS.mistfall_valley;
    const colliders = map.createColliders();
    const baseSystems = createBaseSystemsState(map);
    const baseEvents: any[] = [];
    const hooks = createStructureDamageHooks(baseSystems, baseEvents, { colliders, map, mode: 'ctf' });
    const ctSys = baseSystems.teams.crimson_talon;
    const westTerm = ctSys.terminals[0];
    const baseY = map.bases.crimson_talon.center.y;

    // 1. Direct Arc Discus hitting the side wing-pylon (z = westTerm.pos.z - 1.75, outside the 1.5m core sphere!)
    const startHp = westTerm.health;
    const enemyShooter = makeActor('raider', 'azure_spire', {
      x: westTerm.pos.x - 0.4,
      y: baseY,
      z: westTerm.pos.z - 5.0,
    });
    const projs: any[] = [
      {
        id: 1,
        weapon: 'discus',
        ownerId: enemyShooter.id,
        team: 'azure_spire',
        pos: { x: westTerm.pos.x - 0.4, y: baseY + 1.6, z: westTerm.pos.z - 3.5 },
        prevPos: { x: westTerm.pos.x - 0.4, y: baseY + 1.6, z: westTerm.pos.z - 3.5 },
        vel: { x: 0, y: 0, z: 85 },
        age: 0,
        maxAge: 2,
        bouncesLeft: 0,
        active: true,
      },
    ];
    for (let i = 0; i < 4; i++) {
      stepProjectiles(projs, [enemyShooter], colliders, PHYSICS.FIXED_DT, hooks, getActiveForceFields(baseSystems), map);
    }
    expect(projs.length).toBe(0);
    expect(westTerm.health).toBeLessThan(startHp);

    // 2. Direct Rail Laser hitting the upper back gantry (y = baseY + 3.2) deals direct structure damage
    const afterDiscHp = westTerm.health;
    const laserShooter = makeActor('sniper', 'azure_spire', {
      x: westTerm.pos.x - 2.6,
      y: baseY + 1.4,
      z: westTerm.pos.z,
    });
    laserShooter.pack = 'energy';
    laserShooter.weapon = 'laser';
    laserShooter.loadoutSlots = ['discus', 'chaingun', 'laser'];
    laserShooter.yaw = -Math.PI * 0.5; // looking +X into westTerm back gantry
    laserShooter.pitch = 0;
    const laserEvents: WeaponEvent[] = [];
    tryFireWeapon(
      laserShooter,
      { x: 1, y: 0, z: 0 },
      [],
      { value: 10 },
      laserEvents,
      Math.random,
      [laserShooter],
      colliders,
      hooks,
      undefined,
      getActiveForceFields(baseSystems),
      map
    );
    expect(westTerm.health).toBeLessThan(afterDiscHp);

    // 3. Splash detonation right on the back gantry face damages the enemy terminal (zero self-occlusion)
    const afterLaserHp = westTerm.health;
    hooks.onExplosion!(
      { x: westTerm.pos.x - 1.9, y: baseY + 1.4, z: westTerm.pos.z },
      7.5,
      90,
      1.1,
      'raider',
      'azure_spire',
      { x: -1, y: 0, z: 0 }
    );
    expect(westTerm.health).toBeLessThan(afterLaserHp);

    // 4. Neutral Midfield Inventory Station physically blocks projectile segments without taking damage
    const mid = map.midfieldStation;
    const midHit = segmentBoxHit(
      { x: mid.x, y: mid.y + 1.6, z: mid.z - 4 },
      { x: mid.x, y: mid.y + 1.6, z: mid.z + 4 },
      colliders,
      'crimson_talon'
    );
    expect(midHit).not.toBeNull();
  });

  it('adds physical colliders for deployed Remote Inventory Stations and removes them cleanly upon destruction', () => {
    const sim = new MatchSimulation({ seed: 11601, teamSize: 2, botBackfill: false });
    const eng = sim.addHumanPlayer('eng', 'Engineer', 'crimson_talon');
    const enemy = sim.addHumanPlayer('enemy', 'Raider', 'azure_spire');
    const startBoxCount = sim.colliders.boxes.length;
    const startVersion = sim.colliders.version ?? 0;

    // Place engineer on flat base plateau clear of base structures and deploy a Remote Inv Station (yaw = 0 -> back on +Z)
    const base = sim.map.bases.crimson_talon.center;
    const gx = base.x - 10;
    const gz = base.z - 14;
    eng.pos = { x: gx, y: sim.map.getHeight(gx, gz), z: gz };
    applyArmorClassToActor(eng, 'medium', 'deploy_inv');
    const inputs = new Map<string, PlayerCommand>();
    inputs.set(eng.id, cmd(1, 1, { deployPack: true, yaw: 0, pitch: -0.5 }));
    sim.step(PHYSICS.FIXED_DT, inputs);

    const inv = sim.deployables.find((d) => d.kind === 'inv' && d.active);
    expect(inv).toBeDefined();
    expect(sim.colliders.boxes.length).toBeGreaterThan(startBoxCount);
    expect(sim.colliders.version ?? 0).toBeGreaterThan(startVersion);

    // Walking -Z into the solid back gantry (+Z side) physically stops the trooper
    const blockerTest = makeActor('walk_back', 'azure_spire', {
      x: inv!.pos.x,
      y: inv!.pos.y,
      z: inv!.pos.z + 2.5,
    });
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(blockerTest, { ...IDLE_MOVE, forward: 1 }, PHYSICS.FIXED_DT, sim.colliders, undefined, undefined, sim.map);
    }
    expect(blockerTest.pos.z).toBeGreaterThanOrEqual(inv!.pos.z + 1.02 + PHYSICS.PLAYER_RADIUS - 0.08);

    // Walking +Z into the open front bay (-Z side) smoothly steps onto the standing pad and accesses terminal
    const frontTest = makeActor('walk_front', 'crimson_talon', {
      x: inv!.pos.x,
      y: inv!.pos.y,
      z: inv!.pos.z - 2.4,
    });
    for (let i = 0; i < 45; i++) {
      stepActorPhysics(frontTest, { ...IDLE_MOVE, forward: -1 }, PHYSICS.FIXED_DT, sim.colliders, undefined, undefined, sim.map);
    }
    expect(frontTest.pos.y).toBeCloseTo(inv!.pos.y + 0.18, 1);
    expect(findActorTerminal(sim.baseSystems, frontTest, sim.deployables)).not.toBeNull();

    // Enemy shoots the back gantry with lethal direct discus shots -> destroys Remote Inv & strips its colliders cleanly!
    const verBeforeDestroy = sim.colliders.version ?? 0;
    enemy.pos = { x: inv!.pos.x, y: inv!.pos.y, z: inv!.pos.z + 6 };
    for (let shot = 0; shot < 4 && inv!.active; shot++) {
      sim.projectiles.push({
        id: 900 + shot,
        weapon: 'discus',
        ownerId: enemy.id,
        team: 'azure_spire',
        pos: { x: inv!.pos.x, y: inv!.pos.y + 1.4, z: inv!.pos.z + 3.0 },
        prevPos: { x: inv!.pos.x, y: inv!.pos.y + 1.4, z: inv!.pos.z + 3.0 },
        vel: { x: 0, y: 0, z: -85 },
        age: 0,
        maxAge: 2,
        bouncesLeft: 0,
        active: true,
      });
      for (let t = 0; t < 4; t++) {
        sim.step(PHYSICS.FIXED_DT, new Map());
      }
    }

    expect(inv!.active).toBe(false);
    expect(sim.colliders.boxes.length).toBe(startBoxCount);
    expect(sim.colliders.version ?? 0).toBeGreaterThan(verBeforeDestroy);

    // Trooper can now walk freely through the cleared space where the Remote Inv stood (zero ghost walls)
    const walkThrough = makeActor('walk_clear', 'azure_spire', {
      x: inv!.pos.x,
      y: inv!.pos.y,
      z: inv!.pos.z + 2.5,
    });
    for (let i = 0; i < 60; i++) {
      stepActorPhysics(walkThrough, { ...IDLE_MOVE, forward: 1 }, PHYSICS.FIXED_DT, sim.colliders, undefined, undefined, sim.map);
    }
    expect(walkThrough.pos.z).toBeLessThan(inv!.pos.z - 1.0);
  });
});
