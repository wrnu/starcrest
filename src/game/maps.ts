import {
  createBaseCollidersForBases,
  createBaseLayoutForMap,
  MAP,
} from './config';
import { appendMapSceneryColliders } from './scenery';
import type {
  AABBCollider,
  BaseLayoutConfig,
  MapBiome,
  MapId,
  RampCollider,
  SurfaceType,
  Team,
  Vec3,
  WorldColliders,
} from './types';

export interface ControlPointDef {
  id: string;
  label: string;
  pos: Vec3;
  captureRadius: number;
}

export interface SkiGateDef {
  index: number;
  pos: Vec3;
  yaw: number;
  radius: number;
}

export interface MapVisualTheme {
  biome: MapBiome;
  sunDir: [number, number, number];
  sunColorHex: number;
  sunIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  fogColorHex: number;
  fogNear: number;
  fogFar: number;
  skyTopHex: number;
  skyHorizonHex: number;
  terrainTintSnow: [number, number, number];
  terrainTintRock: [number, number, number];
  terrainTintGrass: [number, number, number];
  treeDensity: number;
  rockDensity: number;
  propsSeed: number;
}

export interface MapDefinition {
  id: MapId;
  name: string;
  subtitle: string;
  size: number;
  halfSize: number;
  softBoundary: number;
  hardBoundary: number;
  terrainSegments: number;
  baseZ: number;
  basePlateauHeight: number;
  baseFlatRadius: number;
  baseBlendRadius: number;
  midfieldFlatRadius: number;
  hasSkybridge?: boolean;
  getHeight(x: number, z: number): number;
  getNormal(x: number, z: number): Vec3;
  getSurfaceType(x: number, z: number, y?: number): SurfaceType;
  bases: Record<Team, BaseLayoutConfig>;
  midfieldStation: Vec3;
  controlPoints: ControlPointDef[];
  skiGates: SkiGateDef[];
  botRoutes?: {
    westCapper: readonly Vec3[];
    eastCapper: readonly Vec3[];
  };
  timeTrialStart: { pos: Vec3; yaw: number };
  timeTrialParSec: { gold: number; silver: number; bronze: number };
  theme: MapVisualTheme;
  createColliders(): WorldColliders;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function makeNormalFn(heightFn: (x: number, z: number) => number): (x: number, z: number) => Vec3 {
  return (x: number, z: number): Vec3 => {
    const eps = 0.5;
    const dhdx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps);
    const dhdz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps);
    const nx = -dhdx;
    const ny = 1;
    const nz = -dhdz;
    const invLen = 1 / Math.hypot(nx, ny, nz);
    return { x: nx * invLen, y: ny * invLen, z: nz * invLen };
  };
}

function buildSkiGates(
  waypoints: Array<{ x: number; z: number; yOff?: number; fixedY?: number; radius?: number }>,
  heightFn: (x: number, z: number) => number
): SkiGateDef[] {
  const gates: SkiGateDef[] = [];
  for (let i = 0; i < waypoints.length; i++) {
    const cur = waypoints[i];
    const next = waypoints[(i + 1) % waypoints.length];
    const prev = waypoints[Math.max(0, i - 1)];
    const dx = i < waypoints.length - 1 ? next.x - cur.x : cur.x - prev.x;
    const dz = i < waypoints.length - 1 ? next.z - cur.z : cur.z - prev.z;
    const yaw = Math.atan2(dx, -dz);
    const y = cur.fixedY !== undefined ? cur.fixedY : heightFn(cur.x, cur.z) + (cur.yOff ?? 4.2);
    gates.push({
      index: i,
      pos: { x: cur.x, y, z: cur.z },
      yaw,
      radius: cur.radius ?? 11.0,
    });
  }
  return gates;
}

function plateauPeak(
  x: number,
  z: number,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
  height: number,
  flatness = 2.0
): number {
  const dx = (x - cx) / rx;
  const dz = (z - cz) / rz;
  const g = Math.exp(-(dx * dx + dz * dz));
  return (height * Math.tanh(g * flatness)) / Math.tanh(flatness);
}

function makeDefaultSurfaceFn(
  heightFn: (x: number, z: number) => number,
  normalFn: (x: number, z: number) => Vec3,
  biome: MapBiome
): (x: number, z: number, y?: number) => SurfaceType {
  return (x: number, z: number): SurfaceType => {
    const normal = normalFn(x, z);
    if (normal.y < 0.78) return 'rock';
    const h = heightFn(x, z);
    if (biome === 'alpine') {
      return h > 10.5 ? 'snow' : 'grass';
    }
    // Non-alpine biomes (Skybridge basalt, Sunscorch sandstone, Starfall obsidian) are rock terrain throughout
    return 'rock';
  };
}

// =============================================================================
// MAP 1: MISTFALL VALLEY (Alpine Snow — THE ONLY SNOW MAP, Route-First Peaks & Bowls)
// =============================================================================

export function getMistfallHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  const h1 = 15.0 * Math.cos(x * 0.0135) * Math.cos(z * 0.0125);
  const h2 = 8.0 * Math.cos(x * 0.024 + 0.4) * Math.cos(z * 0.021);
  const h3 = 4.5 * Math.sin(x * 0.009) * Math.cos(z * 0.028);

  // Midfield flanking shoulders keeping r<=80m smooth (<= 22 deg) around (0,0) relay saddle
  const midShoulder =
    18.0 *
    Math.exp(-(z * z) / 11000) *
    Math.exp(-((absX - 132) * (absX - 132)) / 6400);

  const midSaddleDip =
    -16.0 *
    Math.exp(-(x * x) / 8200) *
    Math.exp(-(z * z) / 11000);

  // Varied-height inner alpine crags & towering outer glacial peaks (65-79m vertical relief)
  const innerCrags =
    36.0 *
    Math.exp(-((absX - 155) * (absX - 155)) / 5200) *
    Math.exp(-((absZ - 175) * (absZ - 175)) / 6200);
  const outerPeaks =
    54.0 *
      Math.exp(-((absX - 360) * (absX - 360)) / 7800) *
      Math.exp(-((absZ - 135) * (absZ - 135)) / 9200) +
    46.0 *
      Math.exp(-((absX - 385) * (absX - 385)) / 8200) *
      Math.exp(-((absZ - 320) * (absZ - 320)) / 8800);

  // Classic Tribes behind-base back-route diving launch hills (z = ±575 & flank spurs)
  const backRouteRidge =
    34.0 *
      Math.exp(-(x * x) / 15000) *
      Math.exp(-((absZ - 575) * (absZ - 575)) / 3600) +
    28.0 *
      Math.exp(-((absX - 155) * (absX - 155)) / 7600) *
      Math.exp(-((absZ - 535) * (absZ - 535)) / 4800);

  // Carved glacial half-pipe capper bowls (|x| ~ 238) & base lead-in express chutes
  const flankBowl =
    -15.0 *
    Math.exp(-((absX - 238) * (absX - 238)) / 10500) *
    Math.exp(-(z * z) / 42000);

  const baseLeadValley =
    -13.0 *
    Math.exp(-((absZ - 300) * (absZ - 300)) / 9500) *
    Math.exp(-(x * x) / 52000);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 52.0 * smoothstep(565, MAP.HALF_SIZE, distEdge);

  let height =
    20.0 +
    h1 +
    h2 +
    h3 +
    midShoulder +
    midSaddleDip +
    innerCrags +
    outerPeaks +
    backRouteRidge +
    flankBowl +
    baseLeadValley +
    outerRim;
  if (height < 2.0) {
    height = 2.0 - 2.5 * Math.tanh((2.0 - height) / 8.0);
  }

  const distMid = Math.hypot(x, z);
  if (distMid < MAP.MIDFIELD_BLEND_RADIUS) {
    const midBlend = smoothstep(MAP.MIDFIELD_FLAT_RADIUS, MAP.MIDFIELD_BLEND_RADIUS, distMid);
    height = MAP.MIDFIELD_SADDLE_HEIGHT * (1 - midBlend) + height * midBlend;
  }

  const distSouth = Math.hypot(x, z - MAP.BASE_Z);
  const distNorth = Math.hypot(x, z + MAP.BASE_Z);
  const minBaseDist = Math.min(distSouth, distNorth);

  if (minBaseDist < MAP.BASE_BLEND_RADIUS) {
    const blend = smoothstep(MAP.BASE_FLAT_RADIUS, MAP.BASE_BLEND_RADIUS, minBaseDist);
    height = MAP.BASE_PLATEAU_HEIGHT * (1 - blend) + height * blend;
  }

  return height;
}

const getMistfallNormal = makeNormalFn(getMistfallHeight);
const mistfallBases = createBaseLayoutForMap(MAP.BASE_Z, MAP.BASE_PLATEAU_HEIGHT);

const MISTFALL_VALLEY: MapDefinition = {
  id: 'mistfall_valley',
  name: 'Mistfall Valley',
  subtitle: 'Classic Alpine Bowls',
  size: MAP.SIZE,
  halfSize: MAP.HALF_SIZE,
  softBoundary: MAP.SOFT_BOUNDARY,
  hardBoundary: MAP.HARD_BOUNDARY,
  terrainSegments: MAP.TERRAIN_SEGMENTS,
  baseZ: MAP.BASE_Z,
  basePlateauHeight: MAP.BASE_PLATEAU_HEIGHT,
  baseFlatRadius: MAP.BASE_FLAT_RADIUS,
  baseBlendRadius: MAP.BASE_BLEND_RADIUS,
  midfieldFlatRadius: MAP.MIDFIELD_FLAT_RADIUS,
  getHeight: getMistfallHeight,
  getNormal: getMistfallNormal,
  getSurfaceType: makeDefaultSurfaceFn(getMistfallHeight, getMistfallNormal, 'alpine'),
  bases: mistfallBases,
  midfieldStation: { x: 0, y: MAP.MIDFIELD_SADDLE_HEIGHT, z: 0 },
  controlPoints: [
    { id: 'alpha_relay', label: 'ALPHA RELAY', pos: { x: 0, y: MAP.MIDFIELD_SADDLE_HEIGHT, z: 0 }, captureRadius: 5.5 },
    { id: 'west_crest', label: 'WEST CREST', pos: { x: -215, y: getMistfallHeight(-215, 0), z: 0 }, captureRadius: 5.5 },
    { id: 'east_crest', label: 'EAST CREST', pos: { x: 215, y: getMistfallHeight(215, 0), z: 0 }, captureRadius: 5.5 },
  ],
  skiGates: buildSkiGates(
    [
      { x: 0, z: 355, yOff: 4.2 },
      { x: -115, z: 265, yOff: 4.5 },
      { x: -238, z: 120, yOff: 4.5 },
      { x: -238, z: -85, yOff: 4.5 },
      { x: -125, z: -265, yOff: 4.5 },
      { x: 0, z: -320, yOff: 4.2 },
      { x: 135, z: -255, yOff: 4.5 },
      { x: 238, z: -40, yOff: 4.5 },
      { x: 215, z: 195, yOff: 4.5 },
      { x: 0, z: 388, yOff: 4.2 },
    ],
    getMistfallHeight
  ),
  botRoutes: {
    westCapper: [
      { x: -110, y: 0, z: 300 },
      { x: -238, y: 0, z: 85 },
      { x: -238, y: 0, z: -110 },
      { x: -115, y: 0, z: -295 },
    ],
    eastCapper: [
      { x: 110, y: 0, z: 300 },
      { x: 238, y: 0, z: 85 },
      { x: 238, y: 0, z: -110 },
      { x: 115, y: 0, z: -295 },
    ],
  },
  timeTrialStart: { pos: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: 420 }, yaw: 0 },
  timeTrialParSec: { gold: 52, silver: 68, bronze: 88 },
  theme: {
    biome: 'alpine',
    sunDir: [0.56, 0.37, 0.74],
    sunColorHex: 0xfff1dc,
    sunIntensity: 3.05,
    hemiSkyHex: 0x9ad0ff,
    hemiGroundHex: 0x36485c,
    fogColorHex: 0xc4d8ea,
    fogNear: 1250,
    fogFar: 2450,
    skyTopHex: 0x6f9fd4,
    skyHorizonHex: 0xb8cfe6,
    terrainTintSnow: [1.0, 1.0, 1.0],
    terrainTintRock: [1.0, 1.0, 1.0],
    terrainTintGrass: [1.0, 1.0, 1.0],
    treeDensity: 1.0,
    rockDensity: 1.0,
    propsSeed: 9137,
  },
  createColliders: () =>
    appendMapSceneryColliders(
      createBaseCollidersForBases(mistfallBases, MISTFALL_VALLEY.midfieldStation),
      MISTFALL_VALLEY
    ),
};

// =============================================================================
// MAP 2: SKYBRIDGE CANYON (Broadside-Inspired High Twin-Tower Bases + Skybridge)
// =============================================================================

const SKYBRIDGE_BASE_Z = 400;
const SKYBRIDGE_BASE_Y = 38;
const SKYBRIDGE_DECK_Y = 26;
const SKYBRIDGE_RIM_Y = 30;
const SKYBRIDGE_FLOOR_Y = 2;

export function getSkybridgeHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // 1. Sinuous East-West canyon rim curve (0 near bridge so abutments anchor symmetrically into cliffs)
  const bridgeCenterMask = smoothstep(32, 84, absX);
  const wallCurve = bridgeCenterMask * (6.5 * Math.sin(x * 0.0115) + 3.5 * Math.cos(x * 0.0235));
  const zCanyon = Math.max(0, absZ + wallCurve);

  // 2. Carved flank ski-chute & gorge openings (|x| ~ 220..265) widening cliffs into skiable half-pipes
  const flankChute = Math.exp(-((absX - 248) * (absX - 248)) / 5400);
  const wallStart = 46 + flankChute * 8;
  const wallEnd = 68 + flankChute * 92;
  // Sheer ~28m stratified canyon cliff wall (58-63 deg on sheer flanks, 20-25 deg in carved ski chutes)
  const canyonWall = (SKYBRIDGE_RIM_Y - SKYBRIDGE_FLOOR_Y) * smoothstep(wallStart, wallEnd, zCanyon);

  // 3. High mesa shelves, towering basalt monoliths & rear drop-in ridges (strictly behind rim!)
  const mesaFactor = smoothstep(wallStart + 8, wallEnd + 22, zCanyon);
  const mesaShelf = (SKYBRIDGE_BASE_Y - SKYBRIDGE_RIM_Y) * smoothstep(130, 340, absZ) * mesaFactor;

  const outerMonoliths =
    (plateauPeak(absX, absZ, 395, 115, 78, 86, 56.0, 2.2) +
      plateauPeak(absX, absZ, 415, 315, 82, 82, 42.0, 2.0)) *
    mesaFactor;
  const innerButtresses = plateauPeak(absX, absZ, 168, 220, 56, 58, 30.0, 1.9) * mesaFactor;

  const rearDropIn =
    (32.0 *
      Math.exp(-(x * x) / 18000) *
      Math.exp(-((absZ - 525) * (absZ - 525)) / 4200) +
      24.0 *
        Math.exp(-((absX - 185) * (absX - 185)) / 8200) *
        Math.exp(-((absZ - 390) * (absZ - 390)) / 7200)) *
    mesaFactor;

  // Subtle canyon floor rock undulations outside the central underpass
  const floorUndulation = 1.6 * Math.cos(x * 0.025) * Math.cos(z * 0.04) * (1 - mesaFactor);
  // Gentle rolling high-mesa topography behind the rim (attenuated in flank chutes)
  const mesaRoll =
    (4.0 * Math.cos(x * 0.013) * Math.cos(z * 0.014) +
      2.5 * Math.cos(x * 0.024 + 0.6) * Math.sin(absZ * 0.016)) *
    mesaFactor *
    (1 - 0.55 * flankChute);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 54.0 * smoothstep(560, MAP.HALF_SIZE, distEdge);

  let height =
    SKYBRIDGE_FLOOR_Y +
    canyonWall +
    mesaShelf +
    outerMonoliths +
    innerButtresses +
    rearDropIn +
    floorUndulation +
    mesaRoll +
    outerRim;

  // 4. Flatten central underpass floor beneath the Skybridge span (|x| <= 24, |z| <= 48)
  const bx = smoothstep(22, 46, absX);
  const bz = smoothstep(46, 54, absZ);
  const bridgeFloorBlend = Math.max(bx, bz);
  if (bridgeFloorBlend < 1.0) {
    height = SKYBRIDGE_FLOOR_Y * (1 - bridgeFloorBlend) + height * bridgeFloorBlend;
  }

  // 5. Flush rim abutment roadway notch (|x| <= 16, |z| in [68..96] -> flush y = 25.88m..26.0m entry;
  // recessed -0.55m strictly beneath the z=+-66..+-84 concrete abutment slab so 8m terrain quads never Z-fight the deck!)
  if (absX < 38 && absZ > 60 && absZ < 142) {
    const nx = 1 - smoothstep(16, 38, absX);
    const nzIn = smoothstep(60, 68, absZ);
    const nzOut = 1 - smoothstep(98, 142, absZ);
    const notchBlend = nx * nzIn * nzOut;
    const underAbutMask = (1 - smoothstep(10, 18, absX)) * (1 - smoothstep(79, 86, absZ));
    const targetY = SKYBRIDGE_DECK_Y - 0.10 - 0.65 * underAbutMask;
    height = height * (1 - notchBlend) + targetY * notchBlend;
  }

  // 6. Smoothstep-flatten symmetrical high twin-tower base plateaus at (0, +-400) to y = 38m
  const distSouth = Math.hypot(x, z - SKYBRIDGE_BASE_Z);
  const distNorth = Math.hypot(x, z + SKYBRIDGE_BASE_Z);
  const minBaseDist = Math.min(distSouth, distNorth);
  if (minBaseDist < 118) {
    const blend = smoothstep(52, 118, minBaseDist);
    height = SKYBRIDGE_BASE_Y * (1 - blend) + height * blend;
  }

  return height;
}

const getSkybridgeNormal = makeNormalFn(getSkybridgeHeight);
const skybridgeBases = createBaseLayoutForMap(SKYBRIDGE_BASE_Z, SKYBRIDGE_BASE_Y);

export interface SkybridgeSteelStrutSpec {
  id: string;
  start: Vec3;
  end: Vec3;
  width: number;
  height: number;
  ramp: RampCollider;
}

export interface SkybridgeSteelSpecs {
  thrustBlocks: AABBCollider[];
  pierCaps: AABBCollider[];
  undertrussChords: AABBCollider[];
  undertrussDiagonals: SkybridgeSteelStrutSpec[];
  arches: SkybridgeSteelStrutSpec[];
  hangers: Array<{ collider: AABBCollider; visualMaxY: number }>;
  archBraces: AABBCollider[];
  apexBeacons: AABBCollider[];
}

let cachedSkybridgeSteelSpecs: SkybridgeSteelSpecs | null = null;

/**
 * Single source of truth for Skybridge Canyon's steel truss & overhead arch system
 * (shared between createSkybridgeColliders() physics and buildSkybridgeStructure() 3D meshes).
 */
export function getSkybridgeSteelSpecs(): SkybridgeSteelSpecs {
  if (cachedSkybridgeSteelSpecs) return cachedSkybridgeSteelSpecs;

  const thrustBlocks: AABBCollider[] = [];
  for (const sz of [-1, 1] as const) {
    const zTag = sz < 0 ? 'n' : 's';
    const tz = sz * 66.0;
    thrustBlocks.push({
      id: `skybridge_thrust_block_${zTag}_w`,
      minX: -8.65,
      maxX: -7.05,
      minY: 25.0,
      maxY: 28.4,
      minZ: tz - 1.8,
      maxZ: tz + 1.8,
      surface: 'metal',
    });
    thrustBlocks.push({
      id: `skybridge_thrust_block_${zTag}_e`,
      minX: 7.05,
      maxX: 8.65,
      minY: 25.0,
      maxY: 28.4,
      minZ: tz - 1.8,
      maxZ: tz + 1.8,
      surface: 'metal',
    });
  }

  const pierCaps: AABBCollider[] = [];
  const pierZs = [-44, -18, 18, 44];
  for (let i = 0; i < pierZs.length; i++) {
    const pz = pierZs[i];
    pierCaps.push({
      id: `skybridge_pier_cap_w_${i}`,
      minX: -8.3,
      maxX: -4.8,
      minY: 22.8,
      maxY: 24.4,
      minZ: pz - 2.0,
      maxZ: pz + 2.0,
      surface: 'metal',
    });
    pierCaps.push({
      id: `skybridge_pier_cap_e_${i}`,
      minX: 4.8,
      maxX: 8.3,
      minY: 22.8,
      maxY: 24.4,
      minZ: pz - 2.0,
      maxZ: pz + 2.0,
      surface: 'metal',
    });
  }

  const undertrussChords: AABBCollider[] = [];
  const undertrussDiagonals: SkybridgeSteelStrutSpec[] = [];
  const trussBays = 16;
  const bayLen = 132.0 / trussBays; // 8.25m
  const halfBay = bayLen * 0.5; // 4.125m
  const diagDrop = 2.2; // 24.3 -> 22.1
  const diagHalfVert = 0.19 / (halfBay / Math.hypot(halfBay, diagDrop)); // ~0.21531m
  const diagThickness = diagHalfVert * 2; // ~0.43062m

  for (const sx of [-1, 1] as const) {
    const side = sx < 0 ? 'w' : 'e';
    const tx = sx * 7.25;
    undertrussChords.push({
      id: `skybridge_undertruss_chord_${side}`,
      minX: tx - 0.36,
      maxX: tx + 0.36,
      minY: 21.8,
      maxY: 22.45,
      minZ: -66.0,
      maxZ: 66.0,
      surface: 'metal',
    });
    for (let b = 0; b < trussBays; b++) {
      const zA = -66.0 + b * bayLen;
      const zB = zA + bayLen;
      const zM = (zA + zB) * 0.5;
      const idA = `skybridge_undertruss_diag_${side}_${b}_a`;
      const idB = `skybridge_undertruss_diag_${side}_${b}_b`;
      undertrussDiagonals.push({
        id: idA,
        start: { x: tx, y: 24.3, z: zA },
        end: { x: tx, y: 22.1, z: zM },
        width: 0.38,
        height: 0.38,
        ramp: {
          id: idA,
          minX: tx - 0.19,
          maxX: tx + 0.19,
          minZ: zA,
          maxZ: zM,
          yStart: 24.3 + diagHalfVert,
          yEnd: 22.1 + diagHalfVert,
          axis: 'z',
          thickness: diagThickness,
          surface: 'metal',
        },
      });
      undertrussDiagonals.push({
        id: idB,
        start: { x: tx, y: 22.1, z: zM },
        end: { x: tx, y: 24.3, z: zB },
        width: 0.38,
        height: 0.38,
        ramp: {
          id: idB,
          minX: tx - 0.19,
          maxX: tx + 0.19,
          minZ: zM,
          maxZ: zB,
          yStart: 22.1 + diagHalfVert,
          yEnd: 24.3 + diagHalfVert,
          axis: 'z',
          thickness: diagThickness,
          surface: 'metal',
        },
      });
    }
  }

  const arches: SkybridgeSteelStrutSpec[] = [];
  const hangers: Array<{ collider: AABBCollider; visualMaxY: number }> = [];
  const archBraces: AABBCollider[] = [];
  const archSteps = 16;
  const archHalfVert = 0.48;
  const archThickness = 0.96;

  for (let i = 0; i < archSteps; i++) {
    const t0 = i / archSteps;
    const t1 = (i + 1) / archSteps;
    const z0 = -66.0 + t0 * 132.0;
    const z1 = -66.0 + t1 * 132.0;
    const y0 = 26.4 + Math.sin(t0 * Math.PI) * 15.6;
    const y1 = 26.4 + Math.sin(t1 * Math.PI) * 15.6;

    for (const sx of [-1, 1] as const) {
      const side = sx < 0 ? 'w' : 'e';
      const ax = sx * 7.82;
      const archId = `skybridge_arch_${side}_${i}`;
      arches.push({
        id: archId,
        start: { x: ax, y: y0, z: z0 },
        end: { x: ax, y: y1, z: z1 },
        width: 0.78,
        height: 0.94,
        ramp: {
          id: archId,
          minX: ax - 0.39,
          maxX: ax + 0.39,
          minZ: z0,
          maxZ: z1,
          yStart: y0 + archHalfVert,
          yEnd: y1 + archHalfVert,
          axis: 'z',
          thickness: archThickness,
          surface: 'metal',
        },
      });

      if (i > 0 && i < archSteps && Math.abs(z0) > 10.5) {
        hangers.push({
          collider: {
            id: `skybridge_hanger_${side}_${i}`,
            minX: ax - 0.15,
            maxX: ax + 0.15,
            minY: 26.9,
            maxY: y0 - 0.30,
            minZ: z0 - 0.15,
            maxZ: z0 + 0.15,
            surface: 'metal',
          },
          visualMaxY: y0,
        });
      }
    }

    if (y0 >= 35.0 && i % 2 === 0) {
      archBraces.push({
        id: `skybridge_arch_brace_${i}`,
        minX: -7.85,
        maxX: 7.85,
        minY: y0 - 0.34,
        maxY: y0 + 0.34,
        minZ: z0 - 0.34,
        maxZ: z0 + 0.34,
        surface: 'metal',
      });
    }
  }

  const apexBeacons: AABBCollider[] = [];
  for (const sx of [-1, 1] as const) {
    const side = sx < 0 ? 'w' : 'e';
    const ax = sx * 7.82;
    apexBeacons.push({
      id: `skybridge_arch_beacon_${side}`,
      minX: ax - 0.45,
      maxX: ax + 0.45,
      minY: 42.0,
      maxY: 42.75,
      minZ: -0.48,
      maxZ: 0.48,
      surface: 'metal',
    });
  }

  cachedSkybridgeSteelSpecs = {
    thrustBlocks,
    pierCaps,
    undertrussChords,
    undertrussDiagonals,
    arches,
    hangers,
    archBraces,
    apexBeacons,
  };
  return cachedSkybridgeSteelSpecs;
}

function createSkybridgeColliders(): WorldColliders {
  const colliders = createBaseCollidersForBases(skybridgeBases, { x: 0, y: SKYBRIDGE_DECK_Y, z: 0 }, true);

  // 1. Main rim-to-rim suspended Skybridge deck (132m chasm span z=-66..66, top y=26.0, solid ceiling y=24.4)
  colliders.boxes.push({
    id: 'skybridge_deck',
    minX: -8.0,
    maxX: 8.0,
    minY: 24.4,
    maxY: SKYBRIDGE_DECK_Y,
    minZ: -66.0,
    maxZ: 66.0,
  });

  // 2. Massive North & South cliff-anchored concrete rim abutments (z = +-66..+-86, flush top y = 26.0)
  colliders.boxes.push({
    id: 'skybridge_abutment_n',
    minX: -9.6,
    maxX: 9.6,
    minY: 0.0,
    maxY: SKYBRIDGE_DECK_Y,
    minZ: -86.0,
    maxZ: -66.0,
  });
  colliders.boxes.push({
    id: 'skybridge_abutment_s',
    minX: -9.6,
    maxX: 9.6,
    minY: 0.0,
    maxY: SKYBRIDGE_DECK_Y,
    minZ: 66.0,
    maxZ: 86.0,
  });

  // 3. Flared cliff-anchor buttress wings embedded into North & South sheer canyon walls
  colliders.boxes.push({
    id: 'skybridge_wing_nw',
    minX: -13.4,
    maxX: -9.6,
    minY: 0.0,
    maxY: 27.4,
    minZ: -84.0,
    maxZ: -67.0,
  });
  colliders.boxes.push({
    id: 'skybridge_wing_ne',
    minX: 9.6,
    maxX: 13.4,
    minY: 0.0,
    maxY: 27.4,
    minZ: -84.0,
    maxZ: -67.0,
  });
  colliders.boxes.push({
    id: 'skybridge_wing_sw',
    minX: -13.4,
    maxX: -9.6,
    minY: 0.0,
    maxY: 27.4,
    minZ: 67.0,
    maxZ: 84.0,
  });
  colliders.boxes.push({
    id: 'skybridge_wing_se',
    minX: 9.6,
    maxX: 13.4,
    minY: 0.0,
    maxY: 27.4,
    minZ: 67.0,
    maxZ: 84.0,
  });

  // 4. Smooth flush rim transition bevel aprons (z = +-86..+-92, 0.15m lip into y=26.0 mesa road)
  colliders.ramps.push({
    id: 'skybridge_ramp_n',
    minX: -8.0,
    maxX: 8.0,
    minZ: -92.0,
    maxZ: -86.0,
    yStart: 25.85,
    yEnd: SKYBRIDGE_DECK_Y,
    axis: 'z',
  });
  colliders.ramps.push({
    id: 'skybridge_ramp_s',
    minX: -8.0,
    maxX: 8.0,
    minZ: 86.0,
    maxZ: 92.0,
    yStart: SKYBRIDGE_DECK_Y,
    yEnd: 25.85,
    axis: 'z',
  });

  // 5. 8 paired towering support piers along the outer edges of the span (leaving a 10m-wide clear central underpass)
  const pierZs = [-44, -18, 18, 44];
  for (let i = 0; i < pierZs.length; i++) {
    const pz = pierZs[i];
    colliders.boxes.push({
      id: `skybridge_pier_w_${i}`,
      minX: -7.6,
      maxX: -5.0,
      minY: 0.0,
      maxY: 24.4,
      minZ: pz - 1.5,
      maxZ: pz + 1.5,
    });
    colliders.boxes.push({
      id: `skybridge_pier_e_${i}`,
      minX: 5.0,
      maxX: 7.6,
      minY: 0.0,
      maxY: 24.4,
      minZ: pz - 1.5,
      maxZ: pz + 1.5,
    });
    // Flared outer pier footings (flares outward only so |x| < 5.0 central underpass stays 100% open)
    colliders.boxes.push({
      id: `skybridge_footing_w_${i}`,
      minX: -8.6,
      maxX: -5.0,
      minY: 0.0,
      maxY: 4.2,
      minZ: pz - 2.2,
      maxZ: pz + 2.2,
    });
    colliders.boxes.push({
      id: `skybridge_footing_e_${i}`,
      minX: 5.0,
      maxX: 8.6,
      minY: 0.0,
      maxY: 4.2,
      minZ: pz - 2.2,
      maxZ: pz + 2.2,
    });
    // Upper overhead under-deck cross-tie beams (well above ground ski traffic)
    colliders.boxes.push({
      id: `skybridge_crosstie_${i}`,
      minX: -5.0,
      maxX: 5.0,
      minY: 22.4,
      maxY: 23.8,
      minZ: pz - 0.9,
      maxZ: pz + 0.9,
    });
  }

  // 6. Outer deck parapet rails (z = +-10..+-66, leaving central 20m open drop-off around Midfield Station)
  const railSegs: Array<[string, number, number]> = [
    ['n', -66.0, -10.0],
    ['s', 10.0, 66.0],
  ];
  for (const [tag, z0, z1] of railSegs) {
    colliders.boxes.push({
      id: `skybridge_rail_w_${tag}`,
      minX: -8.0,
      maxX: -7.35,
      minY: SKYBRIDGE_DECK_Y,
      maxY: SKYBRIDGE_DECK_Y + 1.1,
      minZ: z0,
      maxZ: z1,
    });
    colliders.boxes.push({
      id: `skybridge_rail_e_${tag}`,
      minX: 7.35,
      maxX: 8.0,
      minY: SKYBRIDGE_DECK_Y,
      maxY: SKYBRIDGE_DECK_Y + 1.1,
      minZ: z0,
      maxZ: z1,
    });
  }

  // 7. Stepped abutment parapet curbs along North & South cliff anchor approaches (|z| in [66..86])
  const abutSegs: Array<[string, number, number]> = [
    ['n', -86.0, -66.0],
    ['s', 66.0, 86.0],
  ];
  for (const [tag, z0, z1] of abutSegs) {
    colliders.boxes.push({
      id: `skybridge_abutment_rail_w_${tag}`,
      minX: -9.6,
      maxX: -8.0,
      minY: SKYBRIDGE_DECK_Y,
      maxY: SKYBRIDGE_DECK_Y + 1.6,
      minZ: z0,
      maxZ: z1,
    });
    colliders.boxes.push({
      id: `skybridge_abutment_rail_e_${tag}`,
      minX: 8.0,
      maxX: 9.6,
      minY: SKYBRIDGE_DECK_Y,
      maxY: SKYBRIDGE_DECK_Y + 1.6,
      minZ: z0,
      maxZ: z1,
    });
  }

  // 8. Solid steel truss & overhead suspension arch system (STARCREST-171 single source of truth)
  const steel = getSkybridgeSteelSpecs();
  for (let i = 0; i < steel.thrustBlocks.length; i++) colliders.boxes.push(steel.thrustBlocks[i]);
  for (let i = 0; i < steel.pierCaps.length; i++) colliders.boxes.push(steel.pierCaps[i]);
  for (let i = 0; i < steel.undertrussChords.length; i++) colliders.boxes.push(steel.undertrussChords[i]);
  for (let i = 0; i < steel.hangers.length; i++) colliders.boxes.push(steel.hangers[i].collider);
  for (let i = 0; i < steel.archBraces.length; i++) colliders.boxes.push(steel.archBraces[i]);
  for (let i = 0; i < steel.apexBeacons.length; i++) colliders.boxes.push(steel.apexBeacons[i]);
  for (let i = 0; i < steel.undertrussDiagonals.length; i++) colliders.ramps.push(steel.undertrussDiagonals[i].ramp);
  for (let i = 0; i < steel.arches.length; i++) colliders.ramps.push(steel.arches[i].ramp);

  return appendMapSceneryColliders(colliders, SKYBRIDGE_CANYON);
}

const SKYBRIDGE_CANYON: MapDefinition = {
  id: 'skybridge_canyon',
  name: 'Skybridge Canyon',
  subtitle: 'High Twin-Tower Gorge',
  size: MAP.SIZE,
  halfSize: MAP.HALF_SIZE,
  softBoundary: MAP.SOFT_BOUNDARY,
  hardBoundary: MAP.HARD_BOUNDARY,
  terrainSegments: MAP.TERRAIN_SEGMENTS,
  baseZ: SKYBRIDGE_BASE_Z,
  basePlateauHeight: SKYBRIDGE_BASE_Y,
  baseFlatRadius: 52,
  baseBlendRadius: 118,
  midfieldFlatRadius: 24,
  hasSkybridge: true,
  getHeight: getSkybridgeHeight,
  getNormal: getSkybridgeNormal,
  getSurfaceType: makeDefaultSurfaceFn(getSkybridgeHeight, getSkybridgeNormal, 'canyon'),
  bases: skybridgeBases,
  midfieldStation: { x: 0, y: SKYBRIDGE_DECK_Y, z: 0 },
  controlPoints: [
    { id: 'skybridge_span', label: 'SKYBRIDGE SPAN', pos: { x: 0, y: SKYBRIDGE_DECK_Y, z: 0 }, captureRadius: 5.5 },
    { id: 'west_gorge', label: 'WEST GORGE', pos: { x: -220, y: getSkybridgeHeight(-220, 0), z: 0 }, captureRadius: 5.5 },
    { id: 'east_gorge', label: 'EAST GORGE', pos: { x: 220, y: getSkybridgeHeight(220, 0), z: 0 }, captureRadius: 5.5 },
  ],
  skiGates: buildSkiGates(
    [
      { x: 0, z: 300, yOff: 4.5 },
      { x: 0, z: 145, yOff: 4.5 },
      { x: 0, z: 0, fixedY: SKYBRIDGE_DECK_Y + 4.5 },
      { x: -115, z: -145, yOff: 4.8 },
      { x: -258, z: -30, yOff: 4.8 },
      { x: -255, z: 155, yOff: 4.8 },
      { x: 110, z: 120, yOff: 4.8 },
      { x: 258, z: -25, yOff: 4.8 },
      { x: 225, z: 220, yOff: 4.8 },
      { x: 0, z: 330, yOff: 4.5 },
    ],
    getSkybridgeHeight
  ),
  botRoutes: {
    westCapper: [
      { x: -120, y: 0, z: 270 },
      { x: -258, y: 0, z: 65 },
      { x: -258, y: 0, z: -90 },
      { x: -120, y: 0, z: -275 },
    ],
    eastCapper: [
      { x: 120, y: 0, z: 270 },
      { x: 258, y: 0, z: 65 },
      { x: 258, y: 0, z: -90 },
      { x: 120, y: 0, z: -275 },
    ],
  },
  timeTrialStart: { pos: { x: 0, y: SKYBRIDGE_BASE_Y + 0.2, z: 360 }, yaw: 0 },
  timeTrialParSec: { gold: 48, silver: 64, bronze: 84 },
  theme: {
    biome: 'canyon',
    sunDir: [0.76, 0.24, 0.60],
    sunColorHex: 0xffcfa0,
    sunIntensity: 3.15,
    hemiSkyHex: 0x6f8ec8,
    hemiGroundHex: 0x3c323a,
    fogColorHex: 0xc2927d,
    fogNear: 1200,
    fogFar: 2400,
    skyTopHex: 0x1a2846,
    skyHorizonHex: 0xd98a64,
    terrainTintSnow: [0.46, 0.48, 0.56],
    terrainTintRock: [0.58, 0.62, 0.74],
    terrainTintGrass: [0.36, 0.48, 0.40],
    treeDensity: 0.35,
    rockDensity: 1.45,
    propsSeed: 4219,
  },
  createColliders: createSkybridgeColliders,
};

// =============================================================================
// MAP 3: SUNSCORCH BASIN (Raindance-Inspired Sweeping Arid Red-Rock Ski Bowls)
// =============================================================================

const SUNSCORCH_BASE_Z = 440;
const SUNSCORCH_BASE_Y = 14;
const SUNSCORCH_MID_Y = 20;

export function getSunscorchHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // Ultra-fluid point-symmetrical Raindance rolling ski dunes
  const dune1 = 14.0 * Math.cos(x * 0.0115) * Math.cos(z * 0.0105);
  const dune2 = 7.5 * Math.sin(x * 0.017) * Math.sin(z * 0.015);
  const dune3 = 5.0 * Math.cos((x + z) * 0.0125);

  // Point-symmetrical S-curve arroyo super-highway troughs (down to -4m)
  const arroyoW = -18.0 * Math.exp(-((x + 225) * (x + 225) + (z + 75) * (z + 75)) / 21000);
  const arroyoE = -18.0 * Math.exp(-((x - 225) * (x - 225) + (z - 75) * (z - 75)) / 21000);

  // Flat-topped red-rock sandstone mesas & canyon passes (64-82m desert landmark buttes)
  const mesaOuterNW = plateauPeak(x, z, -335, -195, 84, 82, 56.0, 2.5);
  const mesaOuterSE = plateauPeak(x, z, 335, 195, 84, 82, 56.0, 2.5);
  const mesaOuterNE = plateauPeak(x, z, 325, -245, 76, 78, 48.0, 2.4);
  const mesaOuterSW = plateauPeak(x, z, -325, 245, 76, 78, 48.0, 2.4);
  const mesaInnerA = plateauPeak(x, z, -175, 215, 62, 64, 40.0, 2.3);
  const mesaInnerB = plateauPeak(x, z, 175, -215, 62, 64, 40.0, 2.3);

  // 360-degree base crater launch rings (r ~ 160m) with carved front entry notches
  const dSouth = Math.hypot(x, z - SUNSCORCH_BASE_Z);
  const dNorth = Math.hypot(x, z + SUNSCORCH_BASE_Z);
  const minBaseDist = Math.min(dSouth, dNorth);
  const baseRelZ = dSouth < dNorth ? z - SUNSCORCH_BASE_Z : -(z + SUNSCORCH_BASE_Z);
  const baseAngle = Math.atan2(x, -baseRelZ);
  const frontNotch = 1.0 - 0.52 * Math.exp(-(baseAngle * baseAngle) / 0.14);
  const launchRim = 22.0 * frontNotch * Math.exp(-((minBaseDist - 160) * (minBaseDist - 160)) / 4400);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 48.0 * smoothstep(565, MAP.HALF_SIZE, distEdge);

  let height =
    17.0 +
    dune1 +
    dune2 +
    dune3 +
    arroyoW +
    arroyoE +
    mesaOuterNW +
    mesaOuterSE +
    mesaOuterNE +
    mesaOuterSW +
    mesaInnerA +
    mesaInnerB +
    launchRim +
    outerRim;
  if (height < -1.0) {
    height = -1.0 - 3.5 * Math.tanh((-1.0 - height) / 10.0);
  }

  // Flatten midfield Basin Spire saddle at (0, 0) to y = 20m
  const distMid = Math.hypot(x, z);
  if (distMid < 78) {
    const midBlend = smoothstep(14, 78, distMid);
    height = SUNSCORCH_MID_Y * (1 - midBlend) + height * midBlend;
  }

  // Smoothstep-flatten symmetrical base basins at (0, +-440) to y = 14m
  if (minBaseDist < 112) {
    const blend = smoothstep(52, 112, minBaseDist);
    height = SUNSCORCH_BASE_Y * (1 - blend) + height * blend;
  }

  return height;
}

const getSunscorchNormal = makeNormalFn(getSunscorchHeight);
const sunscorchBases = createBaseLayoutForMap(SUNSCORCH_BASE_Z, SUNSCORCH_BASE_Y);

const SUNSCORCH_BASIN: MapDefinition = {
  id: 'sunscorch_basin',
  name: 'Sunscorch Basin',
  subtitle: 'Arid Red-Rock Ski Bowls',
  size: MAP.SIZE,
  halfSize: MAP.HALF_SIZE,
  softBoundary: MAP.SOFT_BOUNDARY,
  hardBoundary: MAP.HARD_BOUNDARY,
  terrainSegments: MAP.TERRAIN_SEGMENTS,
  baseZ: SUNSCORCH_BASE_Z,
  basePlateauHeight: SUNSCORCH_BASE_Y,
  baseFlatRadius: 52,
  baseBlendRadius: 112,
  midfieldFlatRadius: 14,
  getHeight: getSunscorchHeight,
  getNormal: getSunscorchNormal,
  getSurfaceType: makeDefaultSurfaceFn(getSunscorchHeight, getSunscorchNormal, 'mesa'),
  bases: sunscorchBases,
  midfieldStation: { x: 0, y: SUNSCORCH_MID_Y, z: 0 },
  controlPoints: [
    { id: 'basin_spire', label: 'BASIN SPIRE', pos: { x: 0, y: SUNSCORCH_MID_Y, z: 0 }, captureRadius: 5.5 },
    { id: 'nw_dune', label: 'NORTH-WEST DUNE', pos: { x: -200, y: getSunscorchHeight(-200, -130), z: -130 }, captureRadius: 5.5 },
    { id: 'se_dune', label: 'SOUTH-EAST DUNE', pos: { x: 200, y: getSunscorchHeight(200, 130), z: 130 }, captureRadius: 5.5 },
  ],
  skiGates: buildSkiGates(
    [
      { x: 0, z: 325, yOff: 4.5 },
      { x: -105, z: 165, yOff: 4.5 },
      { x: -225, z: -55, yOff: 4.5 },
      { x: -165, z: -245, yOff: 4.5 },
      { x: 0, z: -285, yOff: 4.5 },
      { x: 115, z: -155, yOff: 4.5 },
      { x: 225, z: 65, yOff: 4.5 },
      { x: 165, z: 245, yOff: 4.5 },
      { x: 0, z: 95, yOff: 4.5 },
      { x: 0, z: 365, yOff: 4.5 },
    ],
    getSunscorchHeight
  ),
  botRoutes: {
    westCapper: [
      { x: -95, y: 0, z: 270 },
      { x: -225, y: 0, z: -65 },
      { x: -155, y: 0, z: -275 },
    ],
    eastCapper: [
      { x: 155, y: 0, z: 275 },
      { x: 225, y: 0, z: 65 },
      { x: 95, y: 0, z: -270 },
    ],
  },
  timeTrialStart: { pos: { x: 0, y: SUNSCORCH_BASE_Y + 0.2, z: 398 }, yaw: 0 },
  timeTrialParSec: { gold: 50, silver: 66, bronze: 86 },
  theme: {
    biome: 'mesa',
    sunDir: [0.48, 0.52, 0.70],
    sunColorHex: 0xffe4b8,
    sunIntensity: 3.3,
    hemiSkyHex: 0x7cb8f0,
    hemiGroundHex: 0x6b452e,
    fogColorHex: 0xd9b388,
    fogNear: 1250,
    fogFar: 2450,
    skyTopHex: 0x2d66a8,
    skyHorizonHex: 0xe3b178,
    terrainTintSnow: [0.54, 0.24, 0.10],
    terrainTintRock: [1.38, 0.58, 0.28],
    terrainTintGrass: [1.55, 0.74, 0.36],
    treeDensity: 0.0,
    rockDensity: 1.45,
    propsSeed: 7741,
  },
  createColliders: () =>
    appendMapSceneryColliders(
      createBaseCollidersForBases(sunscorchBases, SUNSCORCH_BASIN.midfieldStation),
      SUNSCORCH_BASIN
    ),
};

// =============================================================================
// MAP 4: STARFALL CALDERA (Volcanic Obsidian Rollercoaster Ski Bowl & Magma Core)
// =============================================================================

const STARFALL_BASE_Z = 435;
const STARFALL_BASE_Y = 26.0;
const STARFALL_MID_Y = 7.5;

export function getStarfallHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // Macro volcanic crater bowl: deep glowing magma basin near r < 175m, sweeping up into rollercoaster rim (r ~ 240..360m)
  const r = Math.hypot(x * 0.92, z * 0.78);
  const basinFloor = 2.6 + 1.1 * Math.cos(x * 0.018) * Math.cos(z * 0.016) - 3.0 * Math.exp(-((r - 88) * (r - 88)) / 4500);
  const rimWave =
    1.0 +
    0.16 * Math.cos(Math.atan2(z, x) * 4.0) +
    0.11 * Math.sin(x * 0.012) * Math.cos(z * 0.013);
  const rimRing = 36.0 * rimWave * Math.exp(-((r - 305) * (r - 305)) / 18500);
  const craterBowlSlope = 14.0 * smoothstep(135, 340, r);

  // Outer volcanic obsidian peaks framing the caldera horizon (+48m..+58m, smooth slopes)
  const peakNW = plateauPeak(x, z, -415, -310, 96, 98, 38.0, 1.9);
  const peakNE = plateauPeak(x, z, 415, -310, 96, 98, 38.0, 1.9);
  const peakSW = plateauPeak(x, z, -415, 310, 96, 98, 38.0, 1.9);
  const peakSE = plateauPeak(x, z, 415, 310, 96, 98, 38.0, 1.9);

  // Dual concentric half-pipe capper chutes along |x| ~ 225m running along z in [-320, 320]
  const capperChutes =
    -16.0 *
    Math.exp(-((absX - 225) * (absX - 225)) / 4200) *
    Math.exp(-(z * z) / 110000);

  // Curved base approach ski chutes (|z| ~ 310m) & behind-base back-route diving ridges (|z| ~ 565m)
  const approachChutes =
    -8.5 *
    Math.exp(-((absZ - 310) * (absZ - 310)) / 3600) *
    Math.exp(-(x * x) / 38000);
  const backRouteRidges =
    34.0 *
    Math.exp(-((absZ - 565) * (absZ - 565)) / 5200) *
    Math.exp(-(x * x) / 95000);

  // Inner basalt launch spines at (+-115, +-165) — broad Gaussian ski jump ramps (n.y > 0.45)
  const spineNW = 21.5 * Math.exp(-(((x + 115) * (x + 115)) / 4800 + ((z + 165) * (z + 165)) / 5200));
  const spineNE = 21.5 * Math.exp(-(((x - 115) * (x - 115)) / 4800 + ((z + 165) * (z + 165)) / 5200));
  const spineSW = 21.5 * Math.exp(-(((x + 115) * (x + 115)) / 4800 + ((z - 165) * (z - 165)) / 5200));
  const spineSE = 21.5 * Math.exp(-(((x - 115) * (x - 115)) / 4800 + ((z - 165) * (z - 165)) / 5200));

  // Soft outer rim sealing seamlessly into the vista skirt
  const distEdge = Math.max(absX, absZ);
  const outerRim = 44.0 * smoothstep(565, MAP.HALF_SIZE, distEdge);

  let height =
    basinFloor +
    craterBowlSlope +
    rimRing +
    peakNW +
    peakNE +
    peakSW +
    peakSE +
    capperChutes +
    approachChutes +
    backRouteRidges +
    spineNW +
    spineNE +
    spineSW +
    spineSE +
    outerRim;

  if (height < 2.4) {
    height = 2.4 - 1.2 * Math.tanh((2.4 - height) / 6.0);
  }

  // Smoothstep-raise central CALDERA CORE Outpost island pad at (0, 0) cleanly above magma ring
  const distMid = Math.hypot(x, z);
  if (distMid < 46) {
    const midBlend = smoothstep(14, 46, distMid);
    height = STARFALL_MID_Y * (1 - midBlend) + height * midBlend;
  }

  // Smoothstep-flatten symmetrical base citadels at (0, +-435) to y = 26.0m
  const dSouth = Math.hypot(x, z - STARFALL_BASE_Z);
  const dNorth = Math.hypot(x, z + STARFALL_BASE_Z);
  const minBaseDist = Math.min(dSouth, dNorth);
  if (minBaseDist < 112) {
    const blend = smoothstep(52, 112, minBaseDist);
    height = STARFALL_BASE_Y * (1 - blend) + height * blend;
  }

  return height;
}

const getStarfallNormal = makeNormalFn(getStarfallHeight);
const starfallBases = createBaseLayoutForMap(STARFALL_BASE_Z, STARFALL_BASE_Y);

const STARFALL_CALDERA: MapDefinition = {
  id: 'starfall_caldera',
  name: 'Starfall Caldera',
  subtitle: 'Volcanic Obsidian Ski Bowl',
  size: MAP.SIZE,
  halfSize: MAP.HALF_SIZE,
  softBoundary: MAP.SOFT_BOUNDARY,
  hardBoundary: MAP.HARD_BOUNDARY,
  terrainSegments: MAP.TERRAIN_SEGMENTS,
  baseZ: STARFALL_BASE_Z,
  basePlateauHeight: STARFALL_BASE_Y,
  baseFlatRadius: 52,
  baseBlendRadius: 112,
  midfieldFlatRadius: 14,
  getHeight: getStarfallHeight,
  getNormal: getStarfallNormal,
  getSurfaceType: makeDefaultSurfaceFn(getStarfallHeight, getStarfallNormal, 'caldera'),
  bases: starfallBases,
  midfieldStation: { x: 0, y: STARFALL_MID_Y, z: 0 },
  controlPoints: [
    { id: 'caldera_core', label: 'CALDERA CORE', pos: { x: 0, y: STARFALL_MID_Y, z: 0 }, captureRadius: 5.5 },
    { id: 'west_rim', label: 'WEST RIM', pos: { x: -225, y: getStarfallHeight(-225, -95), z: -95 }, captureRadius: 5.5 },
    { id: 'east_rim', label: 'EAST RIM', pos: { x: 225, y: getStarfallHeight(225, 95), z: 95 }, captureRadius: 5.5 },
  ],
  skiGates: buildSkiGates(
    [
      { x: 0, z: 325, yOff: 4.5 },
      { x: -125, z: 215, yOff: 4.5 },
      { x: -225, z: 65, yOff: 4.5 },
      { x: -225, z: -125, yOff: 4.5 },
      { x: -95, z: -285, yOff: 4.5 },
      { x: 95, z: -285, yOff: 4.5 },
      { x: 225, z: -110, yOff: 4.5 },
      { x: 225, z: 105, yOff: 4.5 },
      { x: 0, z: 0, fixedY: STARFALL_MID_Y + 4.5 },
      { x: 0, z: 360, yOff: 4.5 },
    ],
    getStarfallHeight
  ),
  botRoutes: {
    westCapper: [
      { x: -125, y: 0, z: 280 },
      { x: -225, y: 0, z: 75 },
      { x: -225, y: 0, z: -95 },
      { x: -125, y: 0, z: -280 },
    ],
    eastCapper: [
      { x: 125, y: 0, z: 280 },
      { x: 225, y: 0, z: 75 },
      { x: 225, y: 0, z: -95 },
      { x: 125, y: 0, z: -280 },
    ],
  },
  timeTrialStart: { pos: { x: 0, y: STARFALL_BASE_Y + 0.2, z: 382 }, yaw: 0 },
  timeTrialParSec: { gold: 48, silver: 64, bronze: 84 },
  theme: {
    biome: 'caldera',
    sunDir: [-0.55, 0.34, -0.76],
    sunColorHex: 0xff9a4d,
    sunIntensity: 3.15,
    hemiSkyHex: 0x5c6fa8,
    hemiGroundHex: 0x4a2618,
    fogColorHex: 0x3b2832,
    fogNear: 1180,
    fogFar: 2350,
    skyTopHex: 0x12172e,
    skyHorizonHex: 0xcf5d24,
    terrainTintSnow: [0.24, 0.22, 0.26],
    terrainTintRock: [0.46, 0.43, 0.50],
    terrainTintGrass: [0.58, 0.38, 0.30],
    treeDensity: 0.0,
    rockDensity: 1.55,
    propsSeed: 9103,
  },
  createColliders: () =>
    appendMapSceneryColliders(
      createBaseCollidersForBases(starfallBases, STARFALL_CALDERA.midfieldStation),
      STARFALL_CALDERA
    ),
};

export const MAP_ORDER: readonly MapId[] = [
  'mistfall_valley',
  'skybridge_canyon',
  'sunscorch_basin',
  'starfall_caldera',
];

export const MAPS: Record<MapId, MapDefinition> = {
  mistfall_valley: MISTFALL_VALLEY,
  skybridge_canyon: SKYBRIDGE_CANYON,
  sunscorch_basin: SUNSCORCH_BASIN,
  starfall_caldera: STARFALL_CALDERA,
};

export const DEFAULT_MAP_ID: MapId = 'mistfall_valley';
export const DEFAULT_MAP: MapDefinition = MAPS.mistfall_valley;

export function isMapId(v: unknown): v is MapId {
  return (
    v === 'mistfall_valley' ||
    v === 'skybridge_canyon' ||
    v === 'sunscorch_basin' ||
    v === 'starfall_caldera'
  );
}

export function getMapDefinition(id?: string): MapDefinition {
  if (isMapId(id)) return MAPS[id];
  return DEFAULT_MAP;
}
