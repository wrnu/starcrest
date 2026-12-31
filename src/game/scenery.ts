import type { MapDefinition } from './maps';
import type { CylinderCollider, WorldColliders } from './types';

export const SKI_RUN_BEACONS: ReadonlyArray<readonly [number, number]> = [
  [-155, -240], [155, -240], [-155, 240], [155, 240],
  [-325, -120], [325, -120], [-325, 120], [325, 120],
  [-135, 0], [135, 0],
];

// Measured directly from production GLB accessors in public/models/alpine_rock_0..2.glb
const ROCK_GLB_SPECS = [
  // alpine_rock_0.glb (GraniteBoulder0): [-1.583..1.590] x [-0.751..2.150] x [-1.398..1.425]
  { cx: 0.003, cz: 0.013, halfX: 1.586, halfZ: 1.412, minY: -0.751, maxY: 2.150 },
  // alpine_rock_1.glb (GraniteBoulder1): [-2.180..2.179] x [-0.752..1.541] x [-1.868..1.866]
  { cx: -0.001, cz: -0.001, halfX: 2.179, halfZ: 1.867, minY: -0.752, maxY: 1.541 },
  // alpine_rock_2.glb (GraniteBoulder2): [-2.080..2.075] x [-0.753..1.459] x [-1.989..1.946]
  { cx: -0.003, cz: -0.021, halfX: 2.077, halfZ: 1.968, minY: -0.753, maxY: 1.459 },
] as const;

export interface PinePlacement {
  x: number;
  y: number;
  z: number;
  scaleXZ: number;
  scaleY: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  lod: 0 | 1;
}

export interface RockPlacement {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  variant: 0 | 1 | 2;
}

export interface BeaconPlacement {
  x: number;
  y: number;
  z: number;
}

export interface MapSceneryLayout {
  pines: readonly PinePlacement[];
  rocks: readonly RockPlacement[];
  beacons: readonly BeaconPlacement[];
  colliders: readonly CylinderCollider[];
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Shared exclusion zones keeping bases, midfield outposts, Skybridge corridors,
 * flank ski bowls, Ski Time-Trial gates, CnH control points, bot capper waypoints,
 * and boundary beacons 100% clear of solid rocks and trees.
 */
export function isExcludedForScenery(map: MapDefinition, x: number, z: number): boolean {
  const dSouth = Math.hypot(x, z - map.baseZ);
  const dNorth = Math.hypot(x, z + map.baseZ);
  if (Math.min(dSouth, dNorth) < map.baseBlendRadius + 10) return true;

  if (Math.hypot(x, z) < map.midfieldFlatRadius + 18) return true;

  const ax = Math.abs(x);
  const az = Math.abs(z);
  if (map.hasSkybridge && ax < 30 && az < 108) return true;
  if (ax >= 175 && ax <= 305 && az < 340) return true;
  if (ax < 36 && az < map.baseZ - 10) return true;
  if (ax > map.softBoundary - 12 || az > map.softBoundary - 12) return true;

  // Ski Time-Trial gates (16m clearance around gate center)
  for (let i = 0; i < map.skiGates.length; i++) {
    const g = map.skiGates[i];
    const dx = x - g.pos.x;
    const dz = z - g.pos.z;
    if (dx * dx + dz * dz < 16 * 16) return true;
  }

  // CnH control points (14m clearance)
  for (let i = 0; i < map.controlPoints.length; i++) {
    const cp = map.controlPoints[i];
    const dx = x - cp.pos.x;
    const dz = z - cp.pos.z;
    if (dx * dx + dz * dz < 14 * 14) return true;
  }

  // Bot capper route waypoints (14m clearance)
  if (map.botRoutes) {
    const west = map.botRoutes.westCapper;
    for (let i = 0; i < west.length; i++) {
      const dx = x - west[i].x;
      const dz = z - west[i].z;
      if (dx * dx + dz * dz < 14 * 14) return true;
    }
    const east = map.botRoutes.eastCapper;
    for (let i = 0; i < east.length; i++) {
      const dx = x - east[i].x;
      const dz = z - east[i].z;
      if (dx * dx + dz * dz < 14 * 14) return true;
    }
  }

  // Ski-run boundary beacons (8m clearance)
  for (let i = 0; i < SKI_RUN_BEACONS.length; i++) {
    const dx = x - SKI_RUN_BEACONS[i][0];
    const dz = z - SKI_RUN_BEACONS[i][1];
    if (dx * dx + dz * dz < 8 * 8) return true;
  }

  return false;
}

const sceneryCache = new WeakMap<MapDefinition, MapSceneryLayout>();

function generateMapScenery(map: MapDefinition): MapSceneryLayout {
  const rng = mulberry32(map.theme.propsSeed);

  const pines: PinePlacement[] = [];
  const rocks: RockPlacement[] = [];
  const beacons: BeaconPlacement[] = [];
  const colliders: CylinderCollider[] = [];

  const targetPines = Math.round(180 * map.theme.treeDensity);
  for (let attempt = 0; attempt < 2600 && pines.length < targetPines; attempt++) {
    const x = (rng() * 2 - 1) * (map.softBoundary - 18);
    const z = (rng() * 2 - 1) * (map.softBoundary - 18);
    if (isExcludedForScenery(map, x, z)) continue;

    const y = map.getHeight(x, z);
    const n = map.getNormal(x, z);
    const maxPineY = map.theme.biome === 'canyon' ? 40 : 27;
    const minPineNy = map.theme.biome === 'canyon' ? 0.80 : 0.78;
    if (y > maxPineY || n.y < minPineNy) continue;

    let tooClose = false;
    for (let j = 0; j < pines.length; j++) {
      const dx = pines[j].x - x;
      const dz = pines[j].z - z;
      if (dx * dx + dz * dz < 68) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const idx = pines.length;
    const scaleXZ = 0.78 + rng() * 0.56;
    const rotY = rng() * Math.PI * 2;
    const tiltX = (rng() - 0.5) * 0.08;
    const tiltZ = (rng() - 0.5) * 0.08;
    const scaleY = scaleXZ * (0.92 + rng() * 0.2);
    const lod: 0 | 1 = Math.hypot(x, z) < 340 ? 0 : 1;

    pines.push({ x, y, z, scaleXZ, scaleY, rotY, tiltX, tiltZ, lod });

    // Solid timber trunk from ground to crown apex
    colliders.push({
      id: `prop_pine_trunk_${idx}`,
      x,
      z,
      radius: 0.52 * scaleXZ,
      minY: y - 0.8,
      maxY: y - 0.28 + 10.2 * scaleY,
      surface: 'rock',
      kind: 'tree_trunk',
    });

    // Dense inner bough core (always >= 2.15m clearance above ground so troopers walk under cleanly)
    colliders.push({
      id: `prop_pine_canopy_${idx}`,
      x,
      z,
      radius: 1.12 * scaleXZ,
      minY: y + Math.max(2.15, 2.5 * scaleY),
      maxY: y - 0.28 + 8.6 * scaleY,
      surface: 'rock',
      kind: 'tree_canopy',
    });
  }

  const targetRocks = Math.round(220 * map.theme.rockDensity);
  for (let attempt = 0; attempt < 4200 && rocks.length < targetRocks; attempt++) {
    const x = (rng() * 2 - 1) * (map.softBoundary - 16);
    const z = (rng() * 2 - 1) * (map.softBoundary - 16);
    if (isExcludedForScenery(map, x, z)) continue;

    const y = map.getHeight(x, z);
    const variant = Math.floor(rng() * 3) as 0 | 1 | 2;
    const distEdge = Math.max(Math.abs(x), Math.abs(z));
    const isRimMonolith = distEdge > 250 || y > 22;
    const s = 0.72 + rng() * 1.25;
    const rotY = rng() * Math.PI * 2;
    const rotX = (rng() - 0.5) * (map.theme.biome === 'alpine' ? 0.22 : 0.10);
    const rotZ = (rng() - 0.5) * (map.theme.biome === 'alpine' ? 0.22 : 0.10);

    let sx = s * (0.90 + rng() * 0.38);
    let sy = s * (0.78 + rng() * 0.44);
    let sz = s * (0.90 + rng() * 0.38);
    if (map.theme.biome === 'canyon' && isRimMonolith) {
      sx *= 1.18;
      sy *= variant === 0 ? (2.1 + rng() * 1.1) : (1.55 + rng() * 0.75);
      sz *= 1.18;
    } else if (map.theme.biome === 'mesa' && isRimMonolith) {
      sx *= variant === 1 ? (2.0 + rng() * 0.95) : (1.35 + rng() * 0.55);
      sy *= variant === 0 ? (1.9 + rng() * 0.90) : (1.45 + rng() * 0.65);
      sz *= variant === 1 ? (1.9 + rng() * 0.90) : (1.35 + rng() * 0.55);
    } else if (map.theme.biome === 'caldera' && isRimMonolith) {
      sx *= 1.14;
      sy *= variant === 0 ? (2.25 + rng() * 1.15) : (1.65 + rng() * 0.80);
      sz *= 1.14;
    }

    const idx = rocks.length;
    rocks.push({ x, y, z, sx, sy, sz, rotX, rotY, rotZ, variant });

    const spec = ROCK_GLB_SPECS[variant];
    const cosY = Math.cos(rotY);
    const sinY = Math.sin(rotY);
    const wx = x + (spec.cx * sx) * cosY + (spec.cz * sz) * sinY;
    const wz = z - (spec.cx * sx) * sinY + (spec.cz * sz) * cosY;
    const radius = Math.sqrt((spec.halfX * sx) * (spec.halfZ * sz)) * 0.86;
    const basePosY = y - 0.38 * sy;
    const minY = Math.min(y - 1.0, basePosY + spec.minY * sy);
    const maxY = Math.max(y + 0.55, basePosY + spec.maxY * sy * 0.88);

    colliders.push({
      id: `prop_rock_${idx}`,
      x: wx,
      z: wz,
      radius,
      minY,
      maxY,
      surface: 'rock',
      kind: 'rock',
    });
  }

  // Deterministic hero Meshy stratified cliff buttresses anchored along Skybridge Canyon rim shoulders
  if (map.hasSkybridge) {
    const rimRng = mulberry32((map.theme.propsSeed ^ 0x51c7b9) >>> 0);
    // 24 deterministic shoulder anchors across inner rim (|x| in 44..144) & outer rim (|x| in 312..442)
    const rimCandidates: Array<[number, number]> = [
      [-46, -68], [46, -68], [-46, 68], [46, 68],
      [-74, -71], [74, -71], [-74, 71], [74, 71],
      [-108, -72], [108, -72], [-108, 72], [108, 72],
      [-142, -69], [142, -69], [-142, 69], [142, 69],
      [-328, -72], [328, -72], [-328, 72], [328, 72],
      [-392, -74], [392, -74], [-392, 74], [392, 74],
    ];
    let addedRim = 0;
    for (let i = 0; i < rimCandidates.length && addedRim < 22; i++) {
      const [baseX, baseZ] = rimCandidates[i];
      const rx = baseX + (rimRng() - 0.5) * 8.0;
      const rz = baseZ + (rimRng() - 0.5) * 5.0;
      if (isExcludedForScenery(map, rx, rz)) continue;

      const variant = (i % 2 === 0 ? 0 : 1) as 0 | 1;
      const sx = (variant === 0 ? 2.15 : 2.35) + rimRng() * 0.55;
      const sy = (variant === 0 ? 3.25 : 2.55) + rimRng() * 0.95;
      const sz = (variant === 0 ? 2.05 : 2.25) + rimRng() * 0.55;
      const rotY = rimRng() * Math.PI * 2;
      const rotX = (rimRng() - 0.5) * 0.08;
      const rotZ = (rimRng() - 0.5) * 0.08;

      const spec = ROCK_GLB_SPECS[variant];
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const wx = rx + (spec.cx * sx) * cosY + (spec.cz * sz) * sinY;
      const wz = rz - (spec.cx * sx) * sinY + (spec.cz * sz) * cosY;
      const radius = Math.sqrt((spec.halfX * sx) * (spec.halfZ * sz)) * 0.86;

      // Verify scaled radius keeps strict clearance from gates, control points, bot routes & beacons
      let clear = true;
      for (let g = 0; g < map.skiGates.length && clear; g++) {
        if (Math.hypot(wx - map.skiGates[g].pos.x, wz - map.skiGates[g].pos.z) < radius + 12) clear = false;
      }
      for (let cp = 0; cp < map.controlPoints.length && clear; cp++) {
        if (Math.hypot(wx - map.controlPoints[cp].pos.x, wz - map.controlPoints[cp].pos.z) < radius + 12) clear = false;
      }
      if (map.botRoutes && clear) {
        const allPts = [...map.botRoutes.westCapper, ...map.botRoutes.eastCapper];
        for (let b = 0; b < allPts.length && clear; b++) {
          if (Math.hypot(wx - allPts[b].x, wz - allPts[b].z) < radius + 12) clear = false;
        }
      }
      for (let bk = 0; bk < SKI_RUN_BEACONS.length && clear; bk++) {
        if (Math.hypot(wx - SKI_RUN_BEACONS[bk][0], wz - SKI_RUN_BEACONS[bk][1]) < radius + 8) clear = false;
      }
      if (!clear) continue;

      const ry = map.getHeight(rx, rz);
      const idx = rocks.length;
      rocks.push({ x: rx, y: ry, z: rz, sx, sy, sz, rotX, rotY, rotZ, variant });
      const basePosY = ry - 0.38 * sy;
      const minY = Math.min(ry - 1.0, basePosY + spec.minY * sy);
      const maxY = Math.max(ry + 0.55, basePosY + spec.maxY * sy * 0.88);
      colliders.push({
        id: `prop_rock_${idx}`,
        x: wx,
        z: wz,
        radius,
        minY,
        maxY,
        surface: 'rock',
        kind: 'rock',
      });
      addedRim++;
    }
  }

  for (let i = 0; i < SKI_RUN_BEACONS.length; i++) {
    const [bx, bz] = SKI_RUN_BEACONS[i];
    const by = map.getHeight(bx, bz);
    beacons.push({ x: bx, y: by, z: bz });
    colliders.push({
      id: `prop_beacon_${i}`,
      x: bx,
      z: bz,
      radius: 0.36,
      minY: by - 0.5,
      maxY: by + 5.60,
      surface: 'metal',
      kind: 'beacon',
    });
  }

  return { pines, rocks, beacons, colliders };
}

export function getMapScenery(map: MapDefinition): MapSceneryLayout {
  let layout = sceneryCache.get(map);
  if (!layout) {
    layout = generateMapScenery(map);
    sceneryCache.set(map, layout);
  }
  return layout;
}

export function appendMapSceneryColliders(
  colliders: WorldColliders,
  map: MapDefinition
): WorldColliders {
  const layout = getMapScenery(map);
  if (!colliders.cylinders) {
    colliders.cylinders = [];
  }
  for (let i = 0; i < layout.colliders.length; i++) {
    colliders.cylinders.push(layout.colliders[i]);
  }
  return colliders;
}
