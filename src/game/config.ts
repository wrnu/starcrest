import type { Team, Vec3, WeaponId, WorldColliders } from './types';

export const PHYSICS = {
  FIXED_DT: 1 / 60,
  MAX_FRAME_DT: 0.05,
  GRAVITY: 19.6,
  PLAYER_EYE_HEIGHT: 1.75,
  PLAYER_RADIUS: 0.65,
  PLAYER_HEIGHT: 2.0,

  WALK_ACCEL: 55,
  MAX_WALK_SPEED: 14,
  WALK_FRICTION: 8.0,

  JUMP_VELOCITY: 8.8,
  SKI_HOP_VELOCITY: 2.6,
  JUMP_BUFFER_SEC: 0.18,
  COYOTE_TIME_SEC: 0.08,
  SKI_PULSE_SEC: 0.34,
  SKI_CHAIN_WINDOW_SEC: 1.8,
  SKI_CATCH_MIN_SPEED: 10.0,

  SKI_FRICTION: 0.015,
  SKI_CARVE_ACCEL: 12,
  GROUND_SNAP_DIST: 0.4,
  CREST_LAUNCH_NORMAL_VEL: 2.2,

  MAX_ENERGY: 100,
  JET_DRAIN: 28,
  JET_RECHARGE: 18,
  JET_RECHARGE_DELAY: 0.15,
  JET_UP_THRUST: 29.5,
  JET_AIR_ACCEL: 16,
  AIR_PASSIVE_ACCEL: 4.5,
  AIR_DRAG: 0.008,
  MAX_HORIZ_SPEED: 95,
} as const;

export const MAP = {
  NAME: 'Mistfall Valley',
  SIZE: 700,
  HALF_SIZE: 350,
  SOFT_BOUNDARY: 330,
  HARD_BOUNDARY: 347,
  TERRAIN_SEGMENTS: 256,
  BASE_Z: 220,
  BASE_PLATEAU_HEIGHT: 12,
  BASE_FLAT_RADIUS: 34,
  BASE_BLEND_RADIUS: 74,
} as const;

export const BASE_GEOMETRY = {
  PLATFORM_WIDTH: 12,
  PLATFORM_HEIGHT: 4.4,
  PLATFORM_DEPTH: 12,
  RAMP_LENGTH: 11,
  RAMP_WIDTH: 7.5,
  TOWER_OFFSET_X: 16,
  TOWER_SIZE: 5.5,
  TOWER_HEIGHT: 14,
} as const;

export const BASES: Record<
  Team,
  {
    name: string;
    shortName: string;
    colorHex: number;
    accentHex: number;
    cssColor: string;
    center: Vec3;
    flagStand: Vec3;
    repairPad: Vec3;
    spawns: Vec3[];
  }
> = {
  crimson_talon: {
    name: 'Crimson Talon',
    shortName: 'CT',
    colorHex: 0xd93848,
    accentHex: 0xff6b7a,
    cssColor: '#ff4d5e',
    center: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: MAP.BASE_Z },
    flagStand: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.PLATFORM_HEIGHT, z: MAP.BASE_Z },
    repairPad: { x: 26, y: MAP.BASE_PLATEAU_HEIGHT + 0.35, z: MAP.BASE_Z - 6 },
    spawns: [
      { x: -10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 14 },
      { x: 10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 14 },
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z + 4 },
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 4 },
      { x: -10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z + 18 },
    ],
  },
  azure_spire: {
    name: 'Azure Spire',
    shortName: 'AS',
    colorHex: 0x2b8ae6,
    accentHex: 0x52e5ff,
    cssColor: '#4aa8ff',
    center: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: -MAP.BASE_Z },
    flagStand: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.PLATFORM_HEIGHT, z: -MAP.BASE_Z },
    repairPad: { x: -26, y: MAP.BASE_PLATEAU_HEIGHT + 0.35, z: -MAP.BASE_Z + 6 },
    spawns: [
      { x: 10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 14 },
      { x: -10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 14 },
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z - 4 },
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 4 },
      { x: 10, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z - 18 },
    ],
  },
};

export function createBaseColliders(): WorldColliders {
  const colliders: WorldColliders = { boxes: [], ramps: [] };
  const teams: Team[] = ['crimson_talon', 'azure_spire'];
  const {
    PLATFORM_WIDTH: platW,
    PLATFORM_HEIGHT: platH,
    PLATFORM_DEPTH: platD,
    RAMP_LENGTH: rampLen,
    RAMP_WIDTH: rampW,
    TOWER_OFFSET_X: towerOffX,
    TOWER_SIZE: towerSize,
    TOWER_HEIGHT: towerH,
  } = BASE_GEOMETRY;

  for (const team of teams) {
    const cfg = BASES[team];
    const cx = cfg.center.x;
    const baseY = cfg.center.y;
    const cz = cfg.center.z;

    colliders.boxes.push({
      id: `${team}_flag_plat`,
      minX: cx - platW / 2,
      maxX: cx + platW / 2,
      minY: baseY,
      maxY: baseY + platH,
      minZ: cz - platD / 2,
      maxZ: cz + platD / 2,
    });

    colliders.ramps.push({
      id: `${team}_ramp_n`,
      minX: cx - rampW / 2,
      maxX: cx + rampW / 2,
      minZ: cz - platD / 2 - rampLen,
      maxZ: cz - platD / 2,
      yStart: baseY,
      yEnd: baseY + platH,
      axis: 'z',
    });

    colliders.ramps.push({
      id: `${team}_ramp_s`,
      minX: cx - rampW / 2,
      maxX: cx + rampW / 2,
      minZ: cz + platD / 2,
      maxZ: cz + platD / 2 + rampLen,
      yStart: baseY + platH,
      yEnd: baseY,
      axis: 'z',
    });

    const towerOffsets = [-towerOffX, towerOffX];
    for (let i = 0; i < towerOffsets.length; i++) {
      const tx = cx + towerOffsets[i];
      colliders.boxes.push({
        id: `${team}_tower_${i}`,
        minX: tx - towerSize / 2,
        maxX: tx + towerSize / 2,
        minY: baseY,
        maxY: baseY + towerH,
        minZ: cz - towerSize / 2,
        maxZ: cz + towerSize / 2,
      });
    }
  }

  return colliders;
}

export interface WeaponConfig {
  id: WeaponId;
  name: string;
  key: string;
  muzzleSpeed: number;
  inheritance: number;
  gravity: number;
  cooldown: number;
  spinUp: number;
  spreadRad: number;
  directDamage: number;
  splashDamageMin: number;
  splashRadius: number;
  knockback: number;
  selfDamageCap: number;
  maxAmmo: number;
  maxAge: number;
  bounces: number;
  restitution: number;
  hitRadius: number;
}

export const WEAPONS: Record<WeaponId, WeaponConfig> = {
  discus: {
    id: 'discus',
    name: 'Arc Discus',
    key: '1',
    muzzleSpeed: 85,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.85,
    spinUp: 0,
    spreadRad: 0,
    directDamage: 90,
    splashDamageMin: 20,
    splashRadius: 7.5,
    knockback: 22,
    selfDamageCap: 18,
    maxAmmo: 24,
    maxAge: 4.5,
    bounces: 0,
    restitution: 0,
    hitRadius: 1.05,
  },
  chaingun: {
    id: 'chaingun',
    name: 'Chaingun',
    key: '2',
    muzzleSpeed: 220,
    inheritance: 0.5,
    gravity: 4.0,
    cooldown: 0.07,
    spinUp: 0.2,
    spreadRad: 0.018,
    directDamage: 9,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 1.2,
    selfDamageCap: 0,
    maxAmmo: 120,
    maxAge: 2.2,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.75,
  },
  grenade: {
    id: 'grenade',
    name: 'Grenade Launcher',
    key: '3',
    muzzleSpeed: 52,
    inheritance: 0.5,
    gravity: 19.6,
    cooldown: 1.05,
    spinUp: 0,
    spreadRad: 0.008,
    directDamage: 115,
    splashDamageMin: 25,
    splashRadius: 12.0,
    knockback: 28,
    selfDamageCap: 28,
    maxAmmo: 16,
    maxAge: 2.0,
    bounces: 1,
    restitution: 0.45,
    hitRadius: 1.0,
  },
};

export const WEAPON_ORDER: WeaponId[] = ['discus', 'chaingun', 'grenade'];

export const CTF = {
  WIN_SCORE: 5,
  MATCH_DURATION_SEC: 600,
  FLAG_DROP_RETURN_SEC: 30,
  FLAG_TOUCH_RADIUS: 3.0,
  REPAIR_PAD_RADIUS: 4.2,
  REPAIR_HP_PER_SEC: 35,
  RESPAWN_DELAY_SEC: 4.0,
  AIRSHOT_MIN_ALTITUDE: 2.0,
  MAX_HEALTH: 100,
} as const;
