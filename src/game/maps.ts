import {
  createBaseCollidersForBases,
  createBaseLayoutForMap,
  MAP,
} from './config';
import type {
  BaseLayoutConfig,
  MapBiome,
  MapId,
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

function makeDefaultSurfaceFn(
  heightFn: (x: number, z: number) => number,
  normalFn: (x: number, z: number) => Vec3,
  biome: MapBiome
): (x: number, z: number, y?: number) => SurfaceType {
  return (x: number, z: number): SurfaceType => {
    const normal = normalFn(x, z);
    if (normal.y < 0.78) return 'rock';
    if (biome === 'mesa') {
      const h = heightFn(x, z);
      return h > 22 ? 'rock' : 'grass';
    }
    const h = heightFn(x, z);
    if (biome === 'canyon') {
      return h > 26 ? 'snow' : h > 10 ? 'rock' : 'grass';
    }
    return h > 10.5 ? 'snow' : 'grass';
  };
}

// =============================================================================
// MAP 1: MISTFALL VALLEY (Canon Alpine Valley — bit-for-bit identical heightfield)
// =============================================================================

export function getMistfallHeight(x: number, z: number): number {
  const h1 = 24.0 * Math.cos(x * 0.015) * Math.cos(z * 0.013);
  const h2 = 13.0 * Math.cos(x * 0.028 + 0.45) * Math.cos(z * 0.023);
  const h3 = 7.0 * Math.sin(x * 0.010) * Math.cos(z * 0.031);

  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  const midRidge =
    26.0 *
    Math.exp(-(z * z) / 10500) *
    Math.exp(-((absX - 115) * (absX - 115)) / 5600);

  const midSaddleDip =
    -30.0 *
    Math.exp(-(x * x) / 7600) *
    Math.exp(-(z * z) / 10500);

  const flankBowl =
    -22.0 *
    Math.exp(-((absX - 240) * (absX - 240)) / 12800) *
    Math.exp(-(z * z) / 36000);

  const baseLeadValley =
    -18.0 *
    Math.exp(-((absZ - 305) * (absZ - 305)) / 10500) *
    Math.exp(-(x * x) / 68000);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 42.0 * smoothstep(560, MAP.HALF_SIZE, distEdge);

  let height = 12.0 + h1 + h2 + h3 + midRidge + midSaddleDip + flankBowl + baseLeadValley + outerRim;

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
      { x: 0, z: 365, yOff: 4.0 },
      { x: -105, z: 255, yOff: 4.5 },
      { x: -235, z: 115, yOff: 4.5 },
      { x: -235, z: -50, yOff: 4.5 },
      { x: -115, z: -195, yOff: 4.5 },
      { x: 0, z: -305, yOff: 4.2 },
      { x: 145, z: -215, yOff: 4.5 },
      { x: 240, z: -35, yOff: 4.5 },
      { x: 185, z: 190, yOff: 4.5 },
      { x: 0, z: 392, yOff: 4.0 },
    ],
    getMistfallHeight
  ),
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
  createColliders: () => createBaseCollidersForBases(mistfallBases),
};

// =============================================================================
// MAP 2: SKYBRIDGE CANYON (Broadside-Inspired High Twin-Tower Bases + Skybridge)
// =============================================================================

const SKYBRIDGE_BASE_Z = 400;
const SKYBRIDGE_BASE_Y = 38;
const SKYBRIDGE_DECK_Y = 26;
const SKYBRIDGE_FLOOR_Y = 2;

export function getSkybridgeHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // Smooth symmetrical canyon profile rising from deep gorge at z=0 to high mesas near |z|=400
  const mesaRise = 30.0 * smoothstep(95, 360, absZ);
  // Deep east-west canyon trough along z = 0
  const canyonGorge = -14.0 * Math.exp(-(z * z) / 14500);
  // Flanking high-speed canyon half-pipe bowls at |x| = 260
  const outerBowl =
    -15.0 *
    Math.exp(-((absX - 260) * (absX - 260)) / 14000) *
    Math.exp(-(z * z) / 52000);
  // Rolling alpine ridge modulation for continuous carving
  const roll1 = 11.0 * Math.cos(x * 0.014) * Math.cos(z * 0.015);
  const roll2 = 6.5 * Math.cos(x * 0.026 + 0.7) * Math.sin(absZ * 0.018);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 48.0 * smoothstep(555, MAP.HALF_SIZE, distEdge);

  let height = 10.0 + mesaRise + canyonGorge + outerBowl + roll1 + roll2 + outerRim;

  // Flatten central underpass floor beneath the Skybridge & approach ramps (|x|<=36, |z|<=102)
  const bx = smoothstep(32, 68, absX);
  const bz = smoothstep(96, 148, absZ);
  const bridgeFloorBlend = Math.max(bx, bz);
  if (bridgeFloorBlend < 1.0) {
    height = SKYBRIDGE_FLOOR_Y * (1 - bridgeFloorBlend) + height * bridgeFloorBlend;
  }

  // Smoothstep-flatten symmetrical high twin-tower base plateaus at (0, +-400) to y = 38m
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

function createSkybridgeColliders(): WorldColliders {
  const colliders = createBaseCollidersForBases(skybridgeBases);

  // Main elevated Skybridge deck (top y = 26.0, solid underpass ceiling y = 24.4)
  colliders.boxes.push({
    id: 'skybridge_deck',
    minX: -8.0,
    maxX: 8.0,
    minY: 24.4,
    maxY: SKYBRIDGE_DECK_Y,
    minZ: -56.0,
    maxZ: 56.0,
  });

  // North & South ski ramps descending smoothly from deck (y=26) to canyon floor (y=2)
  colliders.ramps.push({
    id: 'skybridge_ramp_n',
    minX: -7.2,
    maxX: 7.2,
    minZ: -92.0,
    maxZ: -56.0,
    yStart: SKYBRIDGE_FLOOR_Y,
    yEnd: SKYBRIDGE_DECK_Y,
    axis: 'z',
  });
  colliders.ramps.push({
    id: 'skybridge_ramp_s',
    minX: -7.2,
    maxX: 7.2,
    minZ: 56.0,
    maxZ: 92.0,
    yStart: SKYBRIDGE_DECK_Y,
    yEnd: SKYBRIDGE_FLOOR_Y,
    axis: 'z',
  });

  // 8 paired support piers along the outer edges of the span (leaving a 10m-wide clear central underpass)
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
  }

  // Low outer deck parapet rails (with central 20m open drop-off around z in [-10, 10])
  const railSegs: Array<[string, number, number]> = [
    ['n', -56.0, -10.0],
    ['s', 10.0, 56.0],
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

  return colliders;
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
      { x: 0, z: 310, yOff: 4.5 },
      { x: 0, z: 165, yOff: 4.5 },
      { x: 0, z: 0, fixedY: SKYBRIDGE_DECK_Y + 4.5 },
      { x: -115, z: -135, yOff: 4.8 },
      { x: -245, z: -20, yOff: 4.8 },
      { x: -185, z: 165, yOff: 4.8 },
      { x: 95, z: 140, yOff: 4.8 },
      { x: 250, z: -15, yOff: 4.8 },
      { x: 165, z: 215, yOff: 4.8 },
      { x: 0, z: 335, yOff: 4.5 },
    ],
    getSkybridgeHeight
  ),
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
    terrainTintSnow: [0.34, 0.34, 0.44],
    terrainTintRock: [0.68, 0.70, 0.86],
    terrainTintGrass: [0.52, 0.56, 0.66],
    treeDensity: 0.35,
    rockDensity: 1.35,
    propsSeed: 4219,
  },
  createColliders: createSkybridgeColliders,
};

// =============================================================================
// MAP 3: SUNSCORCH BASIN (Raindance-Inspired Sweeping Arid Red-Rock Ski Bowls)
// =============================================================================

const SUNSCORCH_BASE_Z = 440;
const SUNSCORCH_BASE_Y = 14;
const SUNSCORCH_MID_Y = 18;

export function getSunscorchHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // Ultra-fluid long-wavelength Raindance rolling ski dunes
  const dune1 = 22.0 * Math.cos(x * 0.0115) * Math.cos(z * 0.0105);
  const dune2 = 12.0 * Math.sin(x * 0.019 + 0.6) * Math.cos(z * 0.017);
  const dune3 = 6.0 * Math.cos((x + z) * 0.014);

  // Natural crater launch rims ringing each base basin (radius ~155m around base)
  const dSouth = Math.hypot(x, z - SUNSCORCH_BASE_Z);
  const dNorth = Math.hypot(x, z + SUNSCORCH_BASE_Z);
  const minBaseDist = Math.min(dSouth, dNorth);
  const launchRim = 22.0 * Math.exp(-((minBaseDist - 155) * (minBaseDist - 155)) / 4200);

  // Sweeping figure-8 mid-map speed bowls
  const westBowl = -18.0 * Math.exp(-((x + 210) * (x + 210) + (z + 80) * (z + 80)) / 22000);
  const eastBowl = -18.0 * Math.exp(-((x - 210) * (x - 210) + (z - 80) * (z - 80)) / 22000);

  const distEdge = Math.max(absX, absZ);
  const outerRim = 44.0 * smoothstep(560, MAP.HALF_SIZE, distEdge);

  let height = 16.0 + dune1 + dune2 + dune3 + launchRim + westBowl + eastBowl + outerRim;

  // Flatten midfield Basin Spire saddle at (0, 0)
  const distMid = Math.hypot(x, z);
  if (distMid < 76) {
    const midBlend = smoothstep(14, 76, distMid);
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
      { x: 0, z: 330, yOff: 4.5 },
      { x: -135, z: 215, yOff: 4.5 },
      { x: -225, z: 30, yOff: 4.5 },
      { x: -185, z: -165, yOff: 4.5 },
      { x: 0, z: -265, yOff: 4.5 },
      { x: 160, z: -165, yOff: 4.5 },
      { x: 225, z: 45, yOff: 4.5 },
      { x: 135, z: 205, yOff: 4.5 },
      { x: 0, z: 90, yOff: 4.5 },
      { x: 0, z: 365, yOff: 4.5 },
    ],
    getSunscorchHeight
  ),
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
    terrainTintRock: [1.42, 0.56, 0.26],
    terrainTintGrass: [1.60, 0.64, 0.28],
    treeDensity: 0.0,
    rockDensity: 1.4,
    propsSeed: 7741,
  },
  createColliders: () => createBaseCollidersForBases(sunscorchBases),
};

export const MAP_ORDER: readonly MapId[] = [
  'mistfall_valley',
  'skybridge_canyon',
  'sunscorch_basin',
];

export const MAPS: Record<MapId, MapDefinition> = {
  mistfall_valley: MISTFALL_VALLEY,
  skybridge_canyon: SKYBRIDGE_CANYON,
  sunscorch_basin: SUNSCORCH_BASIN,
};

export const DEFAULT_MAP_ID: MapId = 'mistfall_valley';
export const DEFAULT_MAP: MapDefinition = MAPS.mistfall_valley;

export function isMapId(v: unknown): v is MapId {
  return v === 'mistfall_valley' || v === 'skybridge_canyon' || v === 'sunscorch_basin';
}

export function getMapDefinition(id?: string): MapDefinition {
  if (isMapId(id)) return MAPS[id];
  return DEFAULT_MAP;
}
