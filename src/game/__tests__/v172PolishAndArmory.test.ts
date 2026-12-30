import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { selectRemoteMovementSoundKey, SoundEngine } from '../audio';
import {
  createBaseSystemsState,
  createStructureDamageHooks,
  fireTurretProjectile,
  isActorNearMidfieldSwitch,
  stepBaseSystems,
} from '../baseSystems';
import { ARMOR_CLASSES, createDefaultAmmo, PHYSICS } from '../config';
import {
  findDeploySurface,
  stepDeployables,
  syncDeployableColliders,
} from '../deployables';
import { MAP_ORDER, MAPS } from '../maps';
const ALL_MAPS = MAP_ORDER.map((id) => MAPS[id]);
import { stepActorPhysics } from '../physics';
import { getSurfaceType } from '../surface';
import type {
  ActorState,
  ArmorClassId,
  DeployableState,
  HudSnapshot,
  PackId,
  ProjectileState,
  WeaponId,
} from '../types';
import { segmentBoxHit, stepProjectiles, tryFireWeapon, type WeaponEvent } from '../weapons';
import { HudRenderer } from '../../ui/hud';

function makeTestActor(id: string, team: 'crimson_talon' | 'azure_spire', x: number, y: number, z: number): ActorState {
  return {
    id,
    name: id,
    team,
    controller: 'human',
    isPlayer: true,
    pos: { x, y, z },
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

class MockNode {
  tagName: string;
  id = '';
  className = '';
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: MockNode[] = [];
  listeners = new Map<string, Array<() => void>>();
  disabled = false;
  type = '';
  private _textContent = '';
  textWrites = 0;
  classWrites = 0;
  styleWrites = 0;
  replaceChildrenCalls = 0;
  style: Record<string, string>;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const self = this;
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set(target, prop, value) {
        self.styleWrites++;
        target[String(prop)] = String(value);
        return true;
      },
      get(target, prop) {
        return target[String(prop)] ?? '';
      },
    });
  }

  get textContent(): string {
    return this._textContent;
  }
  set textContent(v: string) {
    this.textWrites++;
    this._textContent = String(v);
  }

  get classList() {
    const self = this;
    return {
      toggle(cls: string, force?: boolean) {
        const parts = new Set(self.className.split(/\s+/).filter(Boolean));
        const has = parts.has(cls);
        const next = force !== undefined ? force : !has;
        if (next) parts.add(cls);
        else parts.delete(cls);
        self.className = Array.from(parts).join(' ');
        self.classWrites++;
      },
      contains(cls: string) {
        return self.className.split(/\s+/).includes(cls);
      },
    };
  }

  get firstElementChild(): MockNode | null {
    return this.children[0] ?? null;
  }

  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
    if (k === 'class') this.className = v;
    if (k === 'id') this.id = v;
  }

  appendChild(node: MockNode): MockNode {
    if (node.tagName === '#FRAGMENT') {
      for (const ch of node.children) this.children.push(ch);
      node.children = [];
    } else {
      this.children.push(node);
    }
    return node;
  }

  append(...nodes: MockNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: MockNode[]): void {
    this.replaceChildrenCalls++;
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(ev: string, fn: () => void): void {
    const arr = this.listeners.get(ev) ?? [];
    arr.push(fn);
    this.listeners.set(ev, arr);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn();
  }

  private collectAll(out: MockNode[]): void {
    for (const ch of this.children) {
      out.push(ch);
      ch.collectAll(out);
    }
  }

  private matches(sel: string): boolean {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    if (sel.startsWith('[')) {
      const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (!m) return false;
      const key = m[1];
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        return m[2] !== undefined ? this.dataset[camel] === m[2] : camel in this.dataset;
      }
      return m[2] !== undefined ? this.attrs[key] === m[2] : key in this.attrs;
    }
    return this.tagName === sel.toUpperCase();
  }

  querySelectorAll(sel: string): MockNode[] {
    const all: MockNode[] = [];
    this.collectAll(all);
    return all.filter((n) => n.matches(sel));
  }

  querySelector(sel: string): MockNode | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

describe('STARCREST-117: Solid Physical Colliders for Hero Base, Outpost & Deployable Structures', () => {
  it('blocks troopers against Base Generator, Watchtower Turret, Radar, Midfield Pillars/Switch/Turret, and keeps all spawns clear across all 4 maps', () => {
    for (const map of ALL_MAPS) {
      const colliders = map.createColliders();
      const ctBase = map.bases.crimson_talon;
      const baseSys = createBaseSystemsState(map);

      // 1. Base Tokamak Generator physically stops a walking trooper
      const gen = ctBase.generator;
      const genWalker = makeTestActor('gen_walker', 'crimson_talon', gen.x + 3.4, gen.y, gen.z);
      for (let i = 0; i < 45; i++) {
        stepActorPhysics(
          genWalker,
          { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
          PHYSICS.FIXED_DT,
          colliders,
          undefined,
          undefined,
          map
        );
      }
      expect(genWalker.pos.x).toBeGreaterThanOrEqual(gen.x + 2.25 + PHYSICS.PLAYER_RADIUS - 0.05);

      // 2. Watchtower Turret box blocks walking through turret pedestal
      const tur0 = ctBase.turrets[0];
      const turWalker = makeTestActor('tur_walker', 'crimson_talon', tur0.x + 2.4, tur0.y, tur0.z);
      for (let i = 0; i < 35; i++) {
        stepActorPhysics(
          turWalker,
          { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
          PHYSICS.FIXED_DT,
          colliders,
          undefined,
          undefined,
          map
        );
      }
      expect(turWalker.pos.x).toBeGreaterThanOrEqual(tur0.x + 1.25 + PHYSICS.PLAYER_RADIUS - 0.06);

      // 3. Rooftop Radar box blocks walking through radar mast
      const rad = ctBase.radarSensor;
      const radWalker = makeTestActor('rad_walker', 'crimson_talon', rad.x + 2.4, rad.y, rad.z);
      for (let i = 0; i < 35; i++) {
        stepActorPhysics(
          radWalker,
          { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
          PHYSICS.FIXED_DT,
          colliders,
          undefined,
          undefined,
          map
        );
      }
      expect(radWalker.pos.x).toBeGreaterThanOrEqual(rad.x + 1.15 + PHYSICS.PLAYER_RADIUS - 0.06);

      // 4. Midfield Outpost: 4 corner pillars + canopy + switch pylon + mortar turret all exist & block
      const mid = map.midfieldStation;
      const pillar0 = colliders.boxes.find((b) => b.id === 'midfield_pillar_0');
      const canopy = colliders.boxes.find((b) => b.id === 'midfield_canopy');
      const switchPylon = colliders.boxes.find((b) => b.id === 'midfield_switch_pylon');
      const midTurretBox = colliders.boxes.find((b) => b.id === 'midfield_turret_box');
      expect(pillar0).toBeDefined();
      expect(canopy).toBeDefined();
      expect(switchPylon).toBeDefined();
      expect(midTurretBox?.structureId).toBe('midfield_turret');

      // Walking into the Outpost Switch Pylon stops flush outside pylon yet satisfies [E] switch interaction
      const swWalker = makeTestActor('sw_walker', 'crimson_talon', mid.x + 2.1, mid.y, mid.z + 3.4);
      for (let i = 0; i < 35; i++) {
        stepActorPhysics(
          swWalker,
          { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
          PHYSICS.FIXED_DT,
          colliders,
          undefined,
          undefined,
          map
        );
      }
      expect(swWalker.pos.x).toBeGreaterThanOrEqual(mid.x + 0.68 + PHYSICS.PLAYER_RADIUS - 0.06);
      expect(isActorNearMidfieldSwitch(baseSys, swWalker)).toBe(true);

      // 5. Zero base or outpost spawn points overlap any collider box
      const spawns = [
        ...map.bases.crimson_talon.spawns,
        ...map.bases.azure_spire.spawns,
        ...baseSys.midfieldOutpost.spawns,
      ];
      for (const sp of spawns) {
        const overlaps = colliders.boxes.some(
          (b) =>
            sp.x + PHYSICS.PLAYER_RADIUS > b.minX &&
            sp.x - PHYSICS.PLAYER_RADIUS < b.maxX &&
            sp.z + PHYSICS.PLAYER_RADIUS > b.minZ &&
            sp.z - PHYSICS.PLAYER_RADIUS < b.maxZ &&
            sp.y + PHYSICS.PLAYER_HEIGHT > b.minY &&
            sp.y < b.maxY - 0.05
        );
        expect(overlaps, `${map.id} spawn (${sp.x},${sp.y},${sp.z}) overlaps collider`).toBe(false);
      }
    }
  });

  it('preserves non-self-occluding turret LOS and direct/splash damage across Generators, Turrets, Radar, Outpost Turret & Deployables', () => {
    const map = ALL_MAPS[0]; // Mistfall Valley
    const colliders = map.createColliders();
    const staticCount = colliders.boxes.length;
    const baseSys = createBaseSystemsState(map);
    const baseEvents: Parameters<typeof createStructureDamageHooks>[1] = [];
    const deployables: DeployableState[] = [];
    const weaponEvents: WeaponEvent[] = [];

    // Deploy a Turret, a Pulse Sensor, and an Ammo Crate
    const azBase = map.bases.azure_spire;
    const depTur: DeployableState = {
      id: 'dep_turret_1',
      numId: 1,
      kind: 'turret',
      team: 'azure_spire',
      ownerId: 'az_eng',
      pos: { x: 26, y: map.getHeight(26, 0), z: 0 },
      yaw: 0,
      pitch: 0,
      health: 160,
      maxHealth: 160,
      powered: true,
      online: true,
      cooldown: 0,
      targetId: null,
      usesLeft: 0,
      active: true,
    };
    const depSen: DeployableState = {
      id: 'dep_sensor_1',
      numId: 2,
      kind: 'sensor',
      team: 'azure_spire',
      ownerId: 'az_eng',
      pos: { x: 34, y: map.getHeight(34, 0), z: 0 },
      yaw: 0,
      pitch: 0,
      health: 120,
      maxHealth: 120,
      powered: true,
      online: true,
      cooldown: 0,
      targetId: null,
      usesLeft: 0,
      active: true,
    };
    const depAmmo: DeployableState = {
      id: 'dep_ammo_1',
      numId: 3,
      kind: 'ammo_crate',
      team: 'azure_spire',
      ownerId: 'az_eng',
      pos: { x: 42, y: map.getHeight(42, 0), z: 0 },
      yaw: 0,
      pitch: 0,
      health: 100,
      maxHealth: 100,
      powered: true,
      online: true,
      cooldown: 0,
      targetId: null,
      usesLeft: 4,
      active: true,
    };
    deployables.push(depTur, depSen, depAmmo);

    const v0 = colliders.version ?? 0;
    expect(syncDeployableColliders(colliders, staticCount, deployables)).toBe(true);
    expect(colliders.version).toBe(v0 + 1);
    // Steady-state call does zero rebuilds & zero version bumps
    expect(syncDeployableColliders(colliders, staticCount, deployables)).toBe(false);
    expect(colliders.version).toBe(v0 + 1);
    // Turret + Sensor add 1 dynamic box each; Ammo Crate adds 0
    expect(colliders.boxes.filter((b) => b.dynamicDeployable).length).toBe(2);

    // Physical blocking check against Deployable Turret
    const turBump = makeTestActor('tur_bump', 'crimson_talon', depTur.pos.x + 1.8, depTur.pos.y, depTur.pos.z);
    for (let i = 0; i < 30; i++) {
      stepActorPhysics(
        turBump,
        { forward: 0, right: -1, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
        PHYSICS.FIXED_DT,
        colliders,
        undefined,
        undefined,
        map
      );
    }
    expect(turBump.pos.x).toBeGreaterThanOrEqual(depTur.pos.x + 0.62 + PHYSICS.PLAYER_RADIUS - 0.06);

    // Watchtower Turret & Deployable Turret LOS must NOT self-occlude!
    const enemyOutside = makeTestActor(
      'enemy_1',
      'crimson_talon',
      azBase.turrets[0].x,
      azBase.turrets[0].y + 1.5,
      azBase.turrets[0].z + 25
    );
    const enemyNearDep = makeTestActor('enemy_2', 'crimson_talon', depTur.pos.x, depTur.pos.y, depTur.pos.z + 18);
    const projs: ProjectileState[] = [];
    const nextId = { value: 1 };
    stepBaseSystems(
      baseSys,
      [enemyOutside],
      projs,
      nextId,
      colliders,
      0.05,
      weaponEvents,
      deployables,
      undefined,
      map
    );
    expect(baseSys.teams.azure_spire.turrets[0].targetId).toBe(enemyOutside.id);

    stepDeployables(
      deployables,
      baseSys,
      [enemyNearDep],
      projs,
      nextId,
      colliders,
      0.05,
      weaponEvents,
      undefined,
      map
    );
    expect(depTur.targetId).toBe(enemyNearDep.id);

    // Direct Discus / Laser & Splash Explosions damage enemy Generator, Turret, Radar, Outpost Turret & Deployables
    baseSys.midfieldOutpost.owner = 'azure_spire';
    baseSys.midfieldOutpost.turret.team = 'azure_spire';
    baseSys.midfieldOutpost.turret.online = true;
    const hooks = createStructureDamageHooks(baseSys, baseEvents, {
      colliders,
      map,
      deployables,
      weaponEvents,
    });

    // Direct Laser hit on Azure Generator core from inside Generator Hall
    const gen = baseSys.teams.azure_spire.generator;
    const raider = makeTestActor('raider', 'crimson_talon', gen.pos.x + 4.5, gen.pos.y, gen.pos.z);
    raider.pack = 'energy';
    raider.weapon = 'laser';
    raider.yaw = Math.PI * 0.5; // looking -X toward generator
    const genHpBefore = gen.health;
    tryFireWeapon(raider, { x: -1, y: 0, z: 0 }, projs, nextId, weaponEvents, Math.random, [raider], colliders, hooks, undefined, undefined, map);
    expect(gen.health).toBeLessThan(genHpBefore);

    // Splash explosion beside Azure Generator, Watchtower Turret, Radar, Outpost Turret & Deployables
    const genHp2 = gen.health;
    hooks.onExplosion?.(
      { x: gen.pos.x + 2.4, y: gen.pos.y + 1.8, z: gen.pos.z },
      8.0,
      70,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    expect(gen.health).toBeLessThan(genHp2);

    const turHpBefore = baseSys.teams.azure_spire.turrets[0].health;
    const tPos = baseSys.teams.azure_spire.turrets[0].pos;
    hooks.onExplosion?.(
      { x: tPos.x + 1.35, y: tPos.y + 1.0, z: tPos.z },
      6.0,
      60,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    expect(baseSys.teams.azure_spire.turrets[0].health).toBeLessThan(turHpBefore);

    const radHpBefore = baseSys.teams.azure_spire.radar.health;
    const rPos = baseSys.teams.azure_spire.radar.pos;
    hooks.onExplosion?.(
      { x: rPos.x + 1.25, y: rPos.y + 1.2, z: rPos.z },
      6.0,
      60,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    expect(baseSys.teams.azure_spire.radar.health).toBeLessThan(radHpBefore);

    const outTurHpBefore = baseSys.midfieldOutpost.turret.health;
    const oPos = baseSys.midfieldOutpost.turret.pos;
    hooks.onExplosion?.(
      { x: oPos.x + 1.35, y: oPos.y + 1.0, z: oPos.z },
      6.0,
      60,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    expect(baseSys.midfieldOutpost.turret.health).toBeLessThan(outTurHpBefore);

    // Destroy both deployables via splash and confirm dynamic boxes are removed cleanly
    hooks.onExplosion?.(
      { x: depTur.pos.x + 0.7, y: depTur.pos.y + 0.8, z: depTur.pos.z },
      6.0,
      300,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    hooks.onExplosion?.(
      { x: depSen.pos.x + 0.6, y: depSen.pos.y + 0.8, z: depSen.pos.z },
      6.0,
      300,
      1.0,
      raider.id,
      'crimson_talon',
      { x: 1, y: 0, z: 0 }
    );
    expect(depTur.active).toBe(false);
    expect(depSen.active).toBe(false);
    expect(syncDeployableColliders(colliders, staticCount, deployables)).toBe(true);
    expect(colliders.boxes.filter((b) => b.dynamicDeployable).length).toBe(0);

    // Verify stepProjectiles + Discus hits enemy Pulse Sensor cleanly
    depSen.active = true;
    depSen.health = 120;
    syncDeployableColliders(colliders, staticCount, deployables);
    const discusShooter = makeTestActor('disc_s', 'crimson_talon', depSen.pos.x - 10, depSen.pos.y, depSen.pos.z);
    discusShooter.weapon = 'discus';
    discusShooter.yaw = -Math.PI * 0.5; // +X
    discusShooter.pitch = -0.05;
    const discProjs: ProjectileState[] = [];
    tryFireWeapon(discusShooter, { x: 1, y: -0.05, z: 0 }, discProjs, nextId, weaponEvents, Math.random, [discusShooter], colliders, hooks, undefined, undefined, map);
    for (let i = 0; i < 20; i++) {
      stepProjectiles(discProjs, [discusShooter], colliders, PHYSICS.FIXED_DT, hooks, undefined, map);
    }
    expect(depSen.health).toBeLessThan(120);
  });

  it('watchtower and indoor ceiling turret projectiles clear their own collider boxes at steep diagonal angles', () => {
    const map = ALL_MAPS[0]; // Mistfall Valley
    const colliders = map.createColliders();
    const baseSys = createBaseSystemsState(map);
    const hooks = createStructureDamageHooks(baseSys, [], { colliders, map });
    const watchtower = baseSys.teams.azure_spire.turrets[0];
    const indoorCeiling = baseSys.teams.azure_spire.turrets[2];
    expect(Boolean(watchtower.indoor)).toBe(false);
    expect(indoorCeiling.indoor).toBe(true);

    const wtBox = colliders.boxes.find((b) => b.structureId === watchtower.id)!;
    const inBox = colliders.boxes.find((b) => b.structureId === indoorCeiling.id)!;
    expect(wtBox).toBeDefined();
    expect(inBox).toBeDefined();
    const turretOnlyColliders = { boxes: [wtBox, inBox], ramps: [] };

    const projs: ProjectileState[] = [];
    const nextId = { value: 100 };
    const fireEvents: WeaponEvent[] = [];

    // Watchtower aiming steeply downward at diagonal azimuth (pitch = -0.68, yaw = PI/4)
    const wtYaw = Math.PI / 4;
    const wtPitch = -0.68;
    const wtDir = {
      x: -Math.sin(wtYaw) * Math.cos(wtPitch),
      y: Math.sin(wtPitch),
      z: -Math.cos(wtYaw) * Math.cos(wtPitch),
    };
    const wtProj = fireTurretProjectile({
      turret: watchtower,
      muzzleOrigin: { x: watchtower.pos.x, y: watchtower.pos.y + 1.35, z: watchtower.pos.z },
      aimDir: wtDir,
      ownerId: watchtower.id,
      team: watchtower.team,
      projectiles: projs,
      nextProjId: nextId,
      weaponEvents: fireEvents,
    });
    expect(wtProj.sourceStructureId).toBe(watchtower.id);

    // Indoor ceiling turret aiming steeply upward at diagonal azimuth (pitch = +0.45, yaw = PI/4)
    const inYaw = Math.PI / 4;
    const inPitch = 0.45;
    const inDir = {
      x: -Math.sin(inYaw) * Math.cos(inPitch),
      y: Math.sin(inPitch),
      z: -Math.cos(inYaw) * Math.cos(inPitch),
    };
    const inProj = fireTurretProjectile({
      turret: indoorCeiling,
      muzzleOrigin: { x: indoorCeiling.pos.x, y: indoorCeiling.pos.y - 0.45, z: indoorCeiling.pos.z },
      aimDir: inDir,
      ownerId: indoorCeiling.id,
      team: indoorCeiling.team,
      projectiles: projs,
      nextProjId: nextId,
      weaponEvents: fireEvents,
    });
    expect(inProj.sourceStructureId).toBe(indoorCeiling.id);

    // Confirm both spawn points genuinely overlap their own turret AABBs without ignoreStructureId
    const wtNext = {
      x: wtProj.pos.x + wtProj.vel.x * PHYSICS.FIXED_DT,
      y: wtProj.pos.y + wtProj.vel.y * PHYSICS.FIXED_DT,
      z: wtProj.pos.z + wtProj.vel.z * PHYSICS.FIXED_DT,
    };
    const inNext = {
      x: inProj.pos.x + inProj.vel.x * PHYSICS.FIXED_DT,
      y: inProj.pos.y + inProj.vel.y * PHYSICS.FIXED_DT,
      z: inProj.pos.z + inProj.vel.z * PHYSICS.FIXED_DT,
    };
    expect(segmentBoxHit(wtProj.pos, wtNext, turretOnlyColliders, watchtower.team)).not.toBeNull();
    expect(segmentBoxHit(inProj.pos, inNext, turretOnlyColliders, indoorCeiling.team)).not.toBeNull();

    const wtStart = { ...wtProj.pos };
    const inStart = { ...inProj.pos };
    const wtVelInit = { ...wtProj.vel };
    const inVelInit = { ...inProj.vel };

    // Step 4 physics ticks against the turret colliders: neither shot self-detonates or self-ricochets
    for (let i = 0; i < 4; i++) {
      const evs = stepProjectiles(projs, [], turretOnlyColliders, PHYSICS.FIXED_DT, hooks, undefined, map);
      const selfHits = evs.filter((e) => e.type === 'explode' || e.type === 'bounce');
      expect(selfHits).toHaveLength(0);
    }

    expect(wtProj.active).toBe(true);
    expect(inProj.active).toBe(true);
    expect(Math.hypot(wtProj.pos.x - wtStart.x, wtProj.pos.y - wtStart.y, wtProj.pos.z - wtStart.z)).toBeGreaterThan(2.0);
    expect(Math.hypot(inProj.pos.x - inStart.x, inProj.pos.y - inStart.y, inProj.pos.z - inStart.z)).toBeGreaterThan(2.0);
    // Horizontal velocities unchanged (no self-ricochet)
    expect(wtProj.vel.x).toBeCloseTo(wtVelInit.x, 3);
    expect(wtProj.vel.z).toBeCloseTo(wtVelInit.z, 3);
    expect(inProj.vel.x).toBeCloseTo(inVelInit.x, 3);
    expect(inProj.vel.z).toBeCloseTo(inVelInit.z, 3);

    // Also verify indoor turret clears tick 1 against full map colliders without clipping its own box
    const fullInProjs: ProjectileState[] = [];
    const fullInProj = fireTurretProjectile({
      turret: indoorCeiling,
      muzzleOrigin: { x: indoorCeiling.pos.x, y: indoorCeiling.pos.y - 0.45, z: indoorCeiling.pos.z },
      aimDir: inDir,
      ownerId: indoorCeiling.id,
      team: indoorCeiling.team,
      projectiles: fullInProjs,
      nextProjId: nextId,
      weaponEvents: fireEvents,
    });
    const tick1Evs = stepProjectiles(fullInProjs, [], colliders, PHYSICS.FIXED_DT, hooks, undefined, map);
    expect(tick1Evs.filter((e) => e.type === 'explode' || e.type === 'bounce')).toHaveLength(0);
    expect(fullInProj.active).toBe(true);
  });

  it('findDeploySurface raycasts against the active map heightfield (not hardcoded Mistfall)', () => {
    const caldera = ALL_MAPS.find((m) => m.id === 'starfall_caldera')!;
    const colliders = caldera.createColliders();
    const baseSys = createBaseSystemsState(caldera);
    const x = 120;
    const z = 80;
    const gy = caldera.getHeight(x, z);
    const eng = makeTestActor('caldera_eng', 'crimson_talon', x, gy, z);
    eng.pack = 'deploy_turret';
    const aimDir = { x: 0, y: -0.65, z: -0.76 };
    const surf = findDeploySurface(eng, aimDir, colliders, baseSys, [], caldera);
    expect(surf.ok).toBe(true);
    if (surf.ok) {
      const expectedY = caldera.getHeight(surf.pos.x, surf.pos.z);
      expect(Math.abs(surf.pos.y - expectedY)).toBeLessThan(0.5);
    }
  });
});

describe('STARCREST-118: Native Diegetic In-Game Armory Terminal UI', () => {
  it('renders chamfered SVG Exo-Chassis + 4 segmented telemetry bars + 8 Pack SVGs + Hardpoint Rack & Ordnance Matrix with ZERO <select> elements', () => {
    const origDoc = globalThis.document;
    const mockDoc = {
      createElement: (tag: string) => new MockNode(tag),
      createElementNS: (_ns: string, tag: string) => new MockNode(tag),
      createDocumentFragment: () => new MockNode('#FRAGMENT'),
    };
    (globalThis as unknown as { document: unknown }).document = mockDoc;

    try {
      const root = new MockNode('div');
      const termMenu = new MockNode('div');
      termMenu.id = 'hud-terminal-menu';
      const classGrid = new MockNode('div');
      classGrid.id = 'term-class-grid';
      const packGrid = new MockNode('div');
      packGrid.id = 'term-pack-grid';
      const weaponsGrid = new MockNode('div');
      weaponsGrid.id = 'term-weapons-grid';
      const favGrid = new MockNode('div');
      favGrid.id = 'term-fav-grid';
      const statusBadge = new MockNode('span');
      statusBadge.id = 'term-status-badge';
      const holoStage = new MockNode('div');
      holoStage.id = 'term-holo-stage';
      const telemetryBars = new MockNode('div');
      telemetryBars.id = 'term-telemetry-bars';
      const chassisSpecs = new MockNode('div');
      chassisSpecs.id = 'term-chassis-specs';
      const stagedSummary = new MockNode('div');
      stagedSummary.id = 'term-staged-summary';
      const applyBtn = new MockNode('button');
      applyBtn.id = 'term-apply-btn';
      const closeBtn = new MockNode('button');
      closeBtn.id = 'term-close-btn';
      termMenu.append(
        statusBadge,
        classGrid,
        holoStage,
        telemetryBars,
        chassisSpecs,
        favGrid,
        packGrid,
        weaponsGrid,
        stagedSummary,
        applyBtn,
        closeBtn
      );
      root.append(termMenu);

      const selectedCalls: Array<{ cls: ArmorClassId; pack: PackId; weapons: WeaponId[] }> = [];
      let uiTicks = 0;
      const hud = Object.create(HudRenderer.prototype) as HudRenderer;
      const raw = hud as unknown as Record<string, unknown>;
      raw.root = root;
      raw.callbacks = {
        onSelectLoadout: (cls: ArmorClassId, pack: PackId, weapons: WeaponId[]) => {
          selectedCalls.push({ cls, pack, weapons });
        },
        onTerminalUiTick: () => {
          uiTicks++;
        },
      };
      raw.terminalMenuEl = termMenu;
      raw.termStatusBadgeEl = statusBadge;
      raw.termHoloStageEl = holoStage;
      raw.termTelemetryBarsEl = telemetryBars;
      raw.termChassisSpecsEl = chassisSpecs;
      raw.termWeaponsGridEl = weaponsGrid;
      raw.termFavGridEl = favGrid;
      raw.termStagedSummaryEl = stagedSummary;
      raw.selectedMenuClass = 'medium';
      raw.selectedMenuPack = 'shield';
      raw.selectedMenuWeapons = [...ARMOR_CLASSES.medium.defaultWeapons];
      raw.selectedMenuHardpoint = 0;
      raw.activeLoadoutClass = 'medium';
      raw.activeLoadoutPack = 'shield';
      raw.activeLoadoutWeapons = [...ARMOR_CLASSES.medium.defaultWeapons];
      raw.favorites = [null, null, null, null, null];

      (hud as unknown as { buildTerminalMenuDom(): void }).buildTerminalMenuDom();

      // ZERO <select> elements in #hud-terminal-menu!
      expect(termMenu.querySelectorAll('select').length).toBe(0);
      // 3 chassis cards, 8 pack buttons with inline SVG glyphs, 5 Quick-Rig cells
      expect(classGrid.querySelectorAll('.term-card').length).toBe(3);
      expect(packGrid.querySelectorAll('.term-pack-btn').length).toBe(8);
      expect(packGrid.querySelectorAll('svg').length).toBe(8);
      expect(favGrid.querySelectorAll('.term-fav-cell').length).toBe(5);
      // Holographic Exo-Trooper SVG + 4 segmented telemetry bars (40 segments total)
      expect(holoStage.querySelectorAll('svg').length).toBe(1);
      expect(telemetryBars.querySelectorAll('.term-stat-row').length).toBe(4);
      expect(telemetryBars.querySelectorAll('.term-seg').length).toBe(40);
      // Medium starts with 4 hardpoints and STAGED status
      expect(weaponsGrid.querySelectorAll('.term-hardpoint-btn').length).toBe(4);
      expect(statusBadge.textContent).toBe('STAGED');

      // Switch to Heavy (Juggernaut) -> updates silhouette, 5 hardpoints, MODIFIED badge
      const heavyCard = classGrid.querySelector('[data-class-id="heavy"]')!;
      heavyCard.click();
      expect(weaponsGrid.querySelectorAll('.term-hardpoint-btn').length).toBe(5);
      expect(holoStage.querySelector('svg')?.className).toContain('class-heavy');
      expect(statusBadge.textContent).toBe('MODIFIED');
      expect(uiTicks).toBeGreaterThan(0);

      // Select hardpoint [2] via keyboard helper and swap weapons cleanly (no duplicates!)
      expect(hud.selectTerminalHardpoint(1)).toBe(true);
      const beforeSlots = [...(raw.selectedMenuWeapons as WeaponId[])];
      const slot0Wpn = beforeSlots[0];
      const ordBtn = weaponsGrid.querySelector(`[data-weapon-id="${slot0Wpn}"]`)!;
      ordBtn.click();
      const afterSlots = raw.selectedMenuWeapons as WeaponId[];
      expect(afterSlots[1]).toBe(slot0Wpn);
      expect(afterSlots[0]).toBe(beforeSlots[1]);
      expect(new Set(afterSlots).size).toBe(afterSlots.length);

      // Press [Enter] / applyTerminalLoadout emits sanitized 5-slot Heavy loadout
      hud.applyTerminalLoadout();
      expect(selectedCalls.length).toBe(1);
      expect(selectedCalls[0].cls).toBe('heavy');
      expect(selectedCalls[0].weapons.length).toBe(5);
      expect(statusBadge.textContent).toBe('STAGED');
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });

  it('preserves z-index: 40, chamfered polygon clip-path in style.css and zero innerHTML in armorySvg.ts', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf8');
    const armorySvgSrc = readFileSync(resolve(process.cwd(), 'src/ui/armorySvg.ts'), 'utf8');
    const termBlock = css.slice(css.indexOf('.hud-terminal-menu {'), css.indexOf('.hud-terminal-menu.visible'));
    expect(termBlock).toContain('z-index: 40;');
    expect(termBlock).toContain('clip-path: polygon(');
    expect(termBlock).toContain('border-radius: 0;');
    expect(armorySvgSrc).not.toContain('innerHTML');
  });
});

describe('STARCREST-119: Biome-Accurate Remote Ski Audio & MP onRejoined Deployable Cleanup', () => {
  it('selects rock/metal/snow/jet loops accurately across all 4 maps and passes surface through updateWorldEmitters', () => {
    expect(selectRemoteMovementSoundKey(true, 'rock')).toBe('jet_loop');
    expect(selectRemoteMovementSoundKey(false, 'metal')).toBe('ski_metal_loop');
    expect(selectRemoteMovementSoundKey(false, 'rock')).toBe('ski_rock_loop');
    expect(selectRemoteMovementSoundKey(false, 'snow')).toBe('ski_snow_loop');
    expect(selectRemoteMovementSoundKey(false, 'grass')).toBe('ski_snow_loop');

    // Verify map-to-surface-to-soundKey resolution across all 4 biomes + metal flag stand
    const mistfall = ALL_MAPS.find((m) => m.id === 'mistfall_valley')!;
    const sunscorch = ALL_MAPS.find((m) => m.id === 'sunscorch_basin')!;
    const caldera = ALL_MAPS.find((m) => m.id === 'starfall_caldera')!;
    const skybridge = ALL_MAPS.find((m) => m.id === 'skybridge_canyon')!;

    expect(
      selectRemoteMovementSoundKey(
        false,
        getSurfaceType({ x: -215, y: mistfall.getHeight(-215, 0), z: 0 }, mistfall.createColliders(), mistfall)
      )
    ).toBe('ski_snow_loop');
    expect(
      selectRemoteMovementSoundKey(
        false,
        getSurfaceType({ x: -200, y: sunscorch.getHeight(-200, -130), z: -130 }, sunscorch.createColliders(), sunscorch)
      )
    ).toBe('ski_rock_loop');
    expect(
      selectRemoteMovementSoundKey(
        false,
        getSurfaceType({ x: -225, y: caldera.getHeight(-225, -95), z: -95 }, caldera.createColliders(), caldera)
      )
    ).toBe('ski_rock_loop');
    expect(
      selectRemoteMovementSoundKey(
        false,
        getSurfaceType({ x: 0, y: 26.0, z: 20 }, skybridge.createColliders(), skybridge)
      )
    ).toBe('ski_metal_loop');

    // Verify SoundEngine.updateWorldEmitters binds ski_rock_loop when resolveSurface returns 'rock'
    const se = new SoundEngine();
    const raw = se as unknown as Record<string, unknown>;
    raw.ctx = { currentTime: 1.0 };
    raw.bank = {};
    raw.paused = false;
    raw.hidden = false;
    raw.muted = false;
    raw.listenerPos = { x: 0, y: 10, z: 0 };
    raw.botLoops = [{}];
    raw.projLoops = [];
    raw.beaconLoops = [];
    const bindSpy = vi.fn();
    raw.bindLoopSlot = bindSpy;
    raw.muteLoopSlot = vi.fn();

    const remoteSkier = makeTestActor('bot_1', 'azure_spire', 15, 10, 0);
    remoteSkier.skiing = true;
    remoteSkier.jetting = false;
    remoteSkier.vel = { x: 40, y: 0, z: 0 };

    se.updateWorldEmitters(
      [],
      [remoteSkier],
      {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', pos: { x: 0, y: 0, z: 460 }, vel: { x: 0, y: 0, z: 0 }, basePos: { x: 0, y: 0, z: 460 }, carrierId: null, dropTimer: 0 },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', pos: { x: 0, y: 0, z: -460 }, vel: { x: 0, y: 0, z: 0 }, basePos: { x: 0, y: 0, z: -460 }, carrierId: null, dropTimer: 0 },
      },
      [],
      'local_player',
      'crimson_talon',
      () => 'rock'
    );
    expect(bindSpy).toHaveBeenCalledTimes(1);
    expect(bindSpy.mock.calls[0][1]).toBe('ski_rock_loop');
  });

  it('unconditionally clears deployables, mines, beacons, droppedPacks & dynamic colliders in engine onRejoined', () => {
    const engineSrc = readFileSync(resolve(process.cwd(), 'src/game/engine.ts'), 'utf8');
    const startIdx = engineSrc.indexOf('onRejoined: (payload) => {');
    const endIdx = engineSrc.indexOf('this.applyRoster(payload.roster, payload.room);', startIdx);
    const onRejoinedBlock = engineSrc.slice(startIdx, endIdx);
    const afterArenaIf = onRejoinedBlock.slice(onRejoinedBlock.lastIndexOf('this.lastServerTick = 0;'));
    expect(afterArenaIf).toContain('this.deployables = []');
    expect(afterArenaIf).toContain('this.mines = []');
    expect(afterArenaIf).toContain('this.beacons = []');
    expect(afterArenaIf).toContain('this.droppedPacks = []');
    expect(afterArenaIf).toContain('syncDeployableColliders(this.world.colliders, this.world.staticColliderBoxCount, this.deployables)');
    expect(afterArenaIf).toContain('this.world.syncTacticalObjects(');
  });
});

describe('STARCREST-120: Zero-Churn HUD Frame-Pacing & Time-Trial In-Place Timer', () => {
  it('produces ZERO #hud-mode-bar childList rebuilds across 60 advancing Time-Trial frames while ticking stopwatch in place', () => {
    const origDoc = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => new MockNode(tag),
      createDocumentFragment: () => new MockNode('#FRAGMENT'),
    };
    try {
      const hud = Object.create(HudRenderer.prototype) as HudRenderer;
      const raw = hud as unknown as Record<string, unknown>;
      const topBarCtfEl = new MockNode('div');
      const modeBarEl = new MockNode('div');
      const ttSplitEl = new MockNode('div');
      raw.topBarCtfEl = topBarCtfEl;
      raw.modeBarEl = modeBarEl;
      raw.ttSplitEl = ttSplitEl;
      raw.lastModeBarSig = '';
      raw.ttTimerEl = null;
      raw.ttPeakEl = null;
      raw.keybinds = { respawn: 'KeyK' };
      raw.textCache = new WeakMap();
      raw.classCache = new WeakMap();
      raw.displayCache = new WeakMap();

      const renderModeTopBar = (hud as unknown as { renderModeTopBar(s: Partial<HudSnapshot>): void }).renderModeTopBar.bind(hud);

      for (let frame = 0; frame < 60; frame++) {
        renderModeTopBar({
          mode: 'time_trial',
          matchTimeRemaining: 600 - frame * 0.016,
          score: { crimson_talon: 0, azure_spire: 0 },
          timeTrial: {
            started: true,
            finished: false,
            medal: 'none',
            elapsedSec: frame * 0.017,
            nextGateIndex: 1,
            totalGates: 10,
            peakSpeedMs: 42 + frame * 0.2,
            personalBestSec: 55.2,
            lastSplitDeltaSec: null,
            ghostSource: 'pb',
            ghostTargetSec: 55.2,
            splitDelta: null,
          },
        });
      }

      // Built ONCE on frame 0, ZERO childList rebuilds across frames 1..59!
      expect(modeBarEl.replaceChildrenCalls).toBe(1);
      const timerNode = raw.ttTimerEl as MockNode;
      const peakNode = raw.ttPeakEl as MockNode;
      expect(timerNode.textContent).toBe('00:01.00');
      expect(peakNode.textContent).toBe('PEAK 54 m/s');

      // Steady-state dirty check: identical values cause ZERO DOM writes
      const textWritesBefore = timerNode.textWrites;
      const displayWritesBefore = topBarCtfEl.styleWrites;
      renderModeTopBar({
        mode: 'time_trial',
        matchTimeRemaining: 599,
        score: { crimson_talon: 0, azure_spire: 0 },
        timeTrial: {
          started: true,
          finished: false,
          medal: 'none',
          elapsedSec: 59 * 0.017,
          nextGateIndex: 1,
          totalGates: 10,
          peakSpeedMs: 42 + 59 * 0.2,
          personalBestSec: 55.2,
          lastSplitDeltaSec: null,
          ghostSource: 'pb',
          ghostTargetSec: 55.2,
          splitDelta: null,
        },
      });
      expect(modeBarEl.replaceChildrenCalls).toBe(1);
      expect(timerNode.textWrites).toBe(textWritesBefore);
      expect(topBarCtfEl.styleWrites).toBe(displayWritesBefore);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });

  it('performs ZERO redundant DOM writes on steady-state WeakMap mutators', () => {
    const hud = Object.create(HudRenderer.prototype) as HudRenderer;
    const raw = hud as unknown as Record<string, unknown>;
    raw.textCache = new WeakMap();
    raw.classCache = new WeakMap();
    raw.displayCache = new WeakMap();
    raw.widthCache = new WeakMap();

    const el = new MockNode('div');
    const setText = (hud as unknown as { setText(e: unknown, v: string): void }).setText.bind(hud);
    const setClass = (hud as unknown as { setClass(e: unknown, v: string): void }).setClass.bind(hud);
    const setDisplay = (hud as unknown as { setDisplay(e: unknown, v: string): void }).setDisplay.bind(hud);
    const setWidthPct = (hud as unknown as { setWidthPct(e: unknown, p: number): void }).setWidthPct.bind(hud);

    setText(el, '120/120');
    setClass(el, 'gen-pill online');
    setDisplay(el, 'flex');
    setWidthPct(el, 85.44);

    const tw = el.textWrites;
    const sw = el.styleWrites;
    for (let i = 0; i < 30; i++) {
      setText(el, '120/120');
      setClass(el, 'gen-pill online');
      setDisplay(el, 'flex');
      setWidthPct(el, 85.44);
    }
    expect(el.textWrites).toBe(tw);
    expect(el.styleWrites).toBe(sw);
  });
});

describe('STARCREST-121: README v17.2 Modernization & Vite Production Bundle Splitting', () => {
  it('documents v17.2 features, all 4 maps including Starfall Caldera, PB Ghost, and [I] Weapon Inspect', () => {
    const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8');
    expect(readme).toMatch(/Core Features \(v1[78]\.\d+\)/);
    expect(readme).toContain('4 Distinct Maps & Biomes');
    expect(readme).toContain('Starfall Caldera');
    expect(readme).toContain('PB Ghost');
    expect(readme).toContain('Weapon Inspect');
    expect(readme).toContain('Diegetic Exo-Suit Armory Terminal');
  });

  it('configures clean manualChunks splitting game-audio, game-render, and game-sim in vite.config.ts', () => {
    const viteCfg = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain("'game-audio'");
    expect(viteCfg).toContain("'game-render'");
    expect(viteCfg).toContain("'game-sim'");
  });
});

describe('STARCREST-149: 1998 T1 ENERGY Label Parity', () => {
  it('labels the HUD vitals bar and Armory chassis pool ENERGY instead of jet-prefixed energy labels', () => {
    const hudSrc = readFileSync(resolve(process.cwd(), 'src/ui/hud.ts'), 'utf8');
    expect(hudSrc).toContain('<div class="bar-label"><span>ARMOR</span><span id="hud-hp-val">120</span></div>');
    expect(hudSrc).toContain('<div class="bar-label"><span>ENERGY</span><span id="hud-en-val">100</span></div>');
    expect(hudSrc).toContain("label: 'ARMOR HP'");
    expect(hudSrc).toContain("label: 'ENERGY'");
    expect(hudSrc).toContain("label: 'JET THRUST'");
    expect(hudSrc).toContain("label: 'JET FWD CAP'");
    expect(hudSrc).not.toContain("label: 'CAPACITOR'");

    const forbiddenLabelRe = new RegExp(['jet', 'energy'].join('\\s+'), 'i');
    const uiDir = resolve(process.cwd(), 'src/ui');
    for (const file of readdirSync(uiDir)) {
      if (!file.endsWith('.ts') && !file.endsWith('.css')) continue;
      const content = readFileSync(resolve(uiDir, file), 'utf8');
      expect(content).not.toMatch(forbiddenLabelRe);
    }
    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(indexHtml).not.toMatch(forbiddenLabelRe);
  });
});
