import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildSeamlessAlpineVistaGeometry } from '../atmosphere';
import { ARMOR_CLASSES, createDefaultAmmo, MAP, PHYSICS } from '../config';
import {
  DEFAULT_MAP,
  getMapDefinition,
  MAP_ORDER,
  MAPS,
} from '../maps';
import { sampleSupportSurface, stepActorPhysics } from '../physics';
import { getHeight, getNormal } from '../terrain';
import { VoiceDirector } from '../voice';
import type { ActorState, MoveInput } from '../types';

function makeActor(pos: { x: number; y: number; z: number }, vel = { x: 0, y: 0, z: 0 }): ActorState {
  const cls = ARMOR_CLASSES.light;
  return {
    id: 'tester',
    name: 'Tester',
    team: 'crimson_talon',
    isPlayer: true,
    controller: 'human',
    role: 'capper',
    armorClass: 'light',
    pack: 'energy',
    packActive: false,
    packCooldown: 0,
    maxEnergy: cls.maxEnergy,
    beltGrenades: 2,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 2,
    mineCooldown: 0,
    beacons: 2,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: ['discus', 'chaingun', 'grenade'],
    pos: { ...pos },
    vel: { ...vel },
    yaw: 0,
    pitch: 0,
    grounded: false,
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

const IDLE_INPUT: MoveInput = {
  forward: 0,
  right: 0,
  jumpPressed: false,
  jet: false,
  fire: false,
  yaw: 0,
  pitch: 0,
};

describe('Multi-Map Engine, Skybridge Colliders & Biome Vista (STARCREST-078)', () => {
  it('preserves Mistfall Valley heightfield and normals bit-for-bit against terrain.ts', () => {
    const mistfall = MAPS.mistfall_valley;
    expect(DEFAULT_MAP.id).toBe('mistfall_valley');
    expect(getMapDefinition('unknown_id').id).toBe('mistfall_valley');

    for (let x = -320; x <= 320; x += 64) {
      for (let z = -320; z <= 320; z += 64) {
        expect(mistfall.getHeight(x, z)).toBe(getHeight(x, z));
        const nMap = mistfall.getNormal(x, z);
        const nLegacy = getNormal(x, z);
        expect(nMap.x).toBe(nLegacy.x);
        expect(nMap.y).toBe(nLegacy.y);
        expect(nMap.z).toBe(nLegacy.z);
      }
    }
  });

  it('validates all 4 playable maps have finite heights, flat base plateaus, 3 C&H nodes, 10 ski gates, and seamless vista stitching', () => {
    expect(MAP_ORDER).toEqual(['mistfall_valley', 'skybridge_canyon', 'sunscorch_basin', 'starfall_caldera']);

    for (const id of MAP_ORDER) {
      const map = MAPS[id];
      expect(map.controlPoints.length).toBe(3);
      expect(map.skiGates.length).toBe(10);

      for (let x = -340; x <= 340; x += 85) {
        for (let z = -340; z <= 340; z += 85) {
          const h = map.getHeight(x, z);
          const n = map.getNormal(x, z);
          expect(Number.isFinite(h)).toBe(true);
          expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 3);
          expect(n.y).toBeGreaterThan(0.25);
        }
      }

      for (const team of ['crimson_talon', 'azure_spire'] as const) {
        const base = map.bases[team];
        expect(map.getHeight(base.center.x, base.center.z)).toBeCloseTo(map.basePlateauHeight, 1);
      }

      const geo = buildSeamlessAlpineVistaGeometry({}, map);
      const pos = geo.attributes.position as THREE.BufferAttribute;
      const sideSegs = MAP.TERRAIN_SEGMENTS;
      const perimSegs = sideSegs * 4;
      let maxGap = 0;
      for (let s = 0; s <= perimSegs; s += 8) {
        const vx = pos.getX(s);
        const vy = pos.getY(s);
        const vz = pos.getZ(s);
        maxGap = Math.max(maxGap, Math.abs(vy - map.getHeight(vx, vz)));
      }
      expect(maxGap).toBeLessThan(1e-3);
      geo.dispose();
    }
  });

  it('provides walkable Skybridge deck (y=26), ski ramps, solid underpass ceiling (y=24.4), blocking twin piers, and clear central underpass', () => {
    const sky = MAPS.skybridge_canyon;
    const col = sky.createColliders();

    // 1. Open deck top support (z=12) is y=26.0, and Midfield Inventory Station pad at (0,26,0) steps smoothly to 26.24
    const deckHit = sampleSupportSurface(0, 26.1, 12, col, 'crimson_talon', undefined, sky);
    expect(deckHit.y).toBeCloseTo(26.0, 2);
    expect(deckHit.normal.y).toBeGreaterThan(0.99);
    const padHit = sampleSupportSurface(0, 26.1, 0, col, 'crimson_talon', undefined, sky);
    expect(padHit.y).toBeCloseTo(26.24, 2);

    // 2. Rim-to-rim flush North & South cliff abutments (z=+-76 support y=26.0, z=+-86 mesa road flush within +-0.25m)
    const abutN = sampleSupportSurface(0, 26.2, -76, col, 'crimson_talon', undefined, sky);
    const abutS = sampleSupportSurface(0, 26.2, 76, col, 'crimson_talon', undefined, sky);
    expect(abutN.y).toBeCloseTo(26.0, 2);
    expect(abutS.y).toBeCloseTo(26.0, 2);
    expect(Math.abs(sky.getHeight(0, -86) - 26.0)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(sky.getHeight(0, 86) - 26.0)).toBeLessThanOrEqual(0.25);
    const abutBoxes = col.boxes.filter((b) => b.id === 'skybridge_abutment_n' || b.id === 'skybridge_abutment_s');
    expect(abutBoxes.length).toBe(2);

    // 2b. True sheer East-West canyon walls (|x| in [45, 110]: floor <= 4m, rim >= 27m, mid-wall normal.y <= 0.68)
    for (const x of [-110, -80, -50, 50, 80, 110]) {
      expect(sky.getHeight(x, 0), `canyon floor at x=${x}`).toBeLessThanOrEqual(4.0);
      expect(sky.getHeight(x, -76), `north rim at x=${x}`).toBeGreaterThanOrEqual(27.0);
      expect(sky.getHeight(x, 76), `south rim at x=${x}`).toBeGreaterThanOrEqual(27.0);
      let minWallNy = 1.0;
      for (let z = 48; z <= 68; z += 1) {
        minWallNy = Math.min(minWallNy, sky.getNormal(x, z).y, sky.getNormal(x, -z).y);
      }
      expect(minWallNy, `sheer cliff slope at x=${x}`).toBeLessThanOrEqual(0.68);
      expect(minWallNy, `cliff normal remains finite & > 0.25 at x=${x}`).toBeGreaterThan(0.25);
    }

    // 2c. Carved flank ski chutes (|x| = 245..258) descend smoothly into West/East Gorge (normal.y >= 0.85, floor <= 6m)
    for (const x of [-258, -245, 245, 258]) {
      expect(sky.getHeight(x, 0)).toBeLessThanOrEqual(6.0);
      for (let z = -150; z <= 150; z += 10) {
        expect(sky.getNormal(x, z).y, `flank chute skiability at (${x},${z})`).toBeGreaterThanOrEqual(0.85);
      }
    }

    // 3. Underpass floor is flat y=2.0m well below deck ceiling (y=24.4) with clear central corridor
    const underFloor = sky.getHeight(0, 0);
    expect(underFloor).toBeCloseTo(2.0, 2);
    const underHit = sampleSupportSurface(0, underFloor + 0.5, 0, col, 'crimson_talon', undefined, sky);
    expect(underHit.y).toBeCloseTo(underFloor, 1);

    // Jetting upward beneath the Skybridge deck hits the solid y=24.4 underside ceiling
    const actorUnder = makeActor({ x: 0, y: 21.8, z: 0 }, { x: 0, y: 18, z: 0 });
    stepActorPhysics(actorUnder, IDLE_INPUT, 0.1, col, undefined, undefined, sky);
    expect(actorUnder.pos.y).toBeLessThanOrEqual(24.4 - 1.7 + 0.1);
    expect(actorUnder.vel.y).toBeLessThanOrEqual(0);

    // 4. 8 support piers block horizontal movement
    const piers = col.boxes.filter((b) => b.id?.startsWith('skybridge_pier_'));
    expect(piers.length).toBe(8);
    const p0 = piers[0];
    const pierMidZ = (p0.minZ + p0.maxZ) * 0.5;
    const pierMidY = (p0.minY + p0.maxY) * 0.5;
    const actorHitPier = makeActor(
      { x: p0.minX - 0.5, y: pierMidY, z: pierMidZ },
      { x: 24, y: 0, z: 0 }
    );
    for (let i = 0; i < 6; i++) stepActorPhysics(actorHitPier, IDLE_INPUT, PHYSICS.FIXED_DT, col, undefined, undefined, sky);
    expect(actorHitPier.pos.x).toBeLessThan(p0.minX + 0.05);
  });

  it("calibrates distinct linear-space PBR terrain tints across alpine, canyon, mesa, and caldera biomes (P1-QA-R3-1 / STARCREST-110)", () => {
    const alpine = MAPS.mistfall_valley.theme.terrainTintSnow;
    const canyon = MAPS.skybridge_canyon.theme.terrainTintSnow;
    const mesa = MAPS.sunscorch_basin.theme.terrainTintSnow;
    const caldera = MAPS.starfall_caldera.theme.terrainTintSnow;

    // Mistfall remains pure alpine snow [1, 1, 1]
    expect(alpine).toEqual([1, 1, 1]);
    // Skybridge Canyon must be cool weathered granite/slate in linear space (not near-white snow)
    expect(Math.max(...canyon)).toBeLessThan(0.6);
    expect(canyon[2]).toBeGreaterThan(canyon[0]);
    // Sunscorch Basin must be warm terracotta/sandstone in linear space (strong R > G > B, low B)
    expect(mesa[0]).toBeGreaterThan(mesa[1] * 1.5);
    expect(mesa[1]).toBeGreaterThan(mesa[2] * 1.5);
    expect(mesa[2]).toBeLessThan(0.2);
    // Starfall Caldera must be dark volcanic obsidian charcoal (never white snow)
    expect(Math.max(...caldera)).toBeLessThan(0.35);
    expect(MAPS.starfall_caldera.theme.biome).toBe('caldera');
  });

  it('enforces Single-Snow Biome (ONLY Mistfall Valley has snow) + >= 60m vertical relief (>= 65m Caldera) & valid botRoutes on all 4 maps (STARCREST-093/110)', () => {
    for (const id of MAP_ORDER) {
      const map = MAPS[id];
      expect(map.botRoutes).toBeDefined();
      expect(map.botRoutes!.westCapper.length).toBeGreaterThanOrEqual(3);
      expect(map.botRoutes!.eastCapper.length).toBeGreaterThanOrEqual(3);

      let minH = Infinity;
      let maxH = -Infinity;
      let sawSnow = false;
      for (let x = -540; x <= 540; x += 20) {
        for (let z = -540; z <= 540; z += 20) {
          const h = map.getHeight(x, z);
          const n = map.getNormal(x, z);
          const s = map.getSurfaceType(x, z);
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
          if (s === 'snow') sawSnow = true;
          expect(n.y).toBeGreaterThan(0.25);
        }
      }

      // Dramatic hill/mountain height variety >= 60m (>= 65m on Starfall Caldera) inside playable bounds
      expect(maxH - minH).toBeGreaterThanOrEqual(id === 'starfall_caldera' ? 65.0 : 60.0);

      // Snow ONLY on Mistfall Valley; ZERO snow on Skybridge Canyon & Sunscorch Basin
      if (id === 'mistfall_valley') {
        expect(map.theme.biome).toBe('alpine');
        expect(sawSnow).toBe(true);
      } else {
        expect(map.theme.biome).not.toBe('alpine');
        expect(sawSnow).toBe(false);
      }
    }

    // Non-Mistfall deploy voice callouts never mention Mistfall Valley
    const vd = new VoiceDirector();
    vd.setLocalTeam('crimson_talon');
    vd.setActiveMap('sunscorch_basin', 'Sunscorch Basin');
    const pb = vd.request({
      actorId: 'b1',
      actorName: 'Valkyrie',
      team: 'crimson_talon',
      role: 'capper',
      category: 'deploy',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(pb).not.toBeNull();
    expect(pb!.entry.text).not.toContain('Mistfall Valley');

    // Starfall Caldera deploy voice callouts also never mention Mistfall Valley
    const vdCaldera = new VoiceDirector();
    vdCaldera.setLocalTeam('crimson_talon');
    vdCaldera.setActiveMap('starfall_caldera', 'Starfall Caldera');
    const pbCaldera = vdCaldera.request({
      actorId: 'b2',
      actorName: 'Obsidian',
      team: 'crimson_talon',
      role: 'capper',
      category: 'deploy',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(pbCaldera).not.toBeNull();
    expect(pbCaldera!.entry.text).not.toContain('Mistfall Valley');
  });
});
