import type { ActorState, ArmorClassId, BeltGrenadeKind, PackId, Team, Vec3, WeaponId, WorldColliders } from './types';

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

  CRATER_GROUND_THRESHOLD: 24.0,
  CRATER_WALL_THRESHOLD: 26.0,
  CRATER_DAMAGE_SCALE: 2.25,

  MAX_ENERGY: 100,
  JET_DRAIN: 28,
  JET_RECHARGE: 18,
  JET_RECHARGE_DELAY: 0.15,
  JET_UP_THRUST: 29.5,
  JET_AIR_ACCEL: 16,
  AIR_PASSIVE_ACCEL: 4.5,
  AIR_DRAG: 0.008,
  AIR_DRAG_SKI_TUCK_MULT: 0.62,
  AIR_DRAG_JET_MULT: 0.90,
  AIR_DRAG_UPRIGHT_MULT: 1.00,
  AIR_DRAG_VERTICAL_MULT: 1.60,
  AIR_DRAG_ENVELOPE_RATIO: 0.78,
  AIR_DRAG_ENVELOPE_GAIN: 1.50,
  MAX_HORIZ_SPEED: 95,
} as const;

export const REPAIR_KIT = {
  MAX_KITS: 1,
  HEAL_FRACTION: 0.35,
  DURATION_SEC: 2.5,
} as const;

export const DEATH_DROPS = {
  MAX_ACTIVE: 16,
  LIFETIME_SEC: 30.0,
  PICKUP_RADIUS: 2.4,
} as const;

export const MAP = {
  NAME: 'Mistfall Valley',
  SIZE: 1400,
  HALF_SIZE: 700,
  SOFT_BOUNDARY: 660,
  HARD_BOUNDARY: 694,
  TERRAIN_SEGMENTS: 256,
  BASE_Z: 460,
  BASE_PLATEAU_HEIGHT: 18,
  BASE_FLAT_RADIUS: 52,
  BASE_BLEND_RADIUS: 115,
  MIDFIELD_SADDLE_HEIGHT: 16,
  MIDFIELD_FLAT_RADIUS: 14,
  MIDFIELD_BLEND_RADIUS: 82,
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
  GEN_OFFSET_Z: 32,
  GEN_WALL_WIDTH: 5.5,
  GEN_WALL_HEIGHT: 4.6,
  GEN_WALL_THICK: 1.6,
} as const;

export const MIDFIELD_STATION: Vec3 = {
  x: 0,
  y: MAP.MIDFIELD_SADDLE_HEIGHT,
  z: 0,
};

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
    inventoryStations: [Vec3, Vec3];
    generator: Vec3;
    turrets: [Vec3, Vec3];
    radarSensor: Vec3;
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
    repairPad: { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: MAP.BASE_Z - 14 },
    inventoryStations: [
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: MAP.BASE_Z - 14 },
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: MAP.BASE_Z + 10 },
    ],
    generator: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: MAP.BASE_Z + BASE_GEOMETRY.GEN_OFFSET_Z },
    turrets: [
      { x: -BASE_GEOMETRY.TOWER_OFFSET_X, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.TOWER_HEIGHT, z: MAP.BASE_Z },
      { x: BASE_GEOMETRY.TOWER_OFFSET_X, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.TOWER_HEIGHT, z: MAP.BASE_Z },
    ],
    radarSensor: { x: -28, y: MAP.BASE_PLATEAU_HEIGHT, z: MAP.BASE_Z + 24 },
    spawns: [
      { x: -14, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 24 },
      { x: 14, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 24 },
      { x: -32, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 10 },
      { x: 32, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z - 10 },
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z + 12 },
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: MAP.BASE_Z + 12 },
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
    repairPad: { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: -MAP.BASE_Z + 14 },
    inventoryStations: [
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: -MAP.BASE_Z + 14 },
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.1, z: -MAP.BASE_Z - 10 },
    ],
    generator: { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: -MAP.BASE_Z - BASE_GEOMETRY.GEN_OFFSET_Z },
    turrets: [
      { x: -BASE_GEOMETRY.TOWER_OFFSET_X, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.TOWER_HEIGHT, z: -MAP.BASE_Z },
      { x: BASE_GEOMETRY.TOWER_OFFSET_X, y: MAP.BASE_PLATEAU_HEIGHT + BASE_GEOMETRY.TOWER_HEIGHT, z: -MAP.BASE_Z },
    ],
    radarSensor: { x: 28, y: MAP.BASE_PLATEAU_HEIGHT, z: -MAP.BASE_Z - 24 },
    spawns: [
      { x: 14, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 24 },
      { x: -14, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 24 },
      { x: 32, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 10 },
      { x: -32, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z + 10 },
      { x: 24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z - 12 },
      { x: -24, y: MAP.BASE_PLATEAU_HEIGHT + 0.2, z: -MAP.BASE_Z - 12 },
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

    // Armored generator bunker blast-wall baffles (wide side entryways for smooth flanks)
    const gen = cfg.generator;
    const zSign = team === 'crimson_talon' ? 1 : -1;
    const gw = BASE_GEOMETRY.GEN_WALL_WIDTH;
    const gh = BASE_GEOMETRY.GEN_WALL_HEIGHT;
    const gt = BASE_GEOMETRY.GEN_WALL_THICK;
    // Valley-facing blast shield with side entrances at x = ±6..±11
    colliders.boxes.push({
      id: `${team}_gen_shield_front`,
      minX: gen.x - gw,
      maxX: gen.x + gw,
      minY: baseY,
      maxY: baseY + gh,
      minZ: gen.z - zSign * 5.2 - gt * 0.5,
      maxZ: gen.z - zSign * 5.2 + gt * 0.5,
    });
    // Rear bunker backstop
    colliders.boxes.push({
      id: `${team}_gen_shield_back`,
      minX: gen.x - gw * 1.15,
      maxX: gen.x + gw * 1.15,
      minY: baseY,
      maxY: baseY + gh,
      minZ: gen.z + zSign * 5.2 - gt * 0.5,
      maxZ: gen.z + zSign * 5.2 + gt * 0.5,
    });
  }

  return colliders;
}

export interface ArmorClassConfig {
  id: ArmorClassId;
  name: string;
  maxHealth: number;
  maxEnergy: number;
  jetThrust: number;
  jetDrain: number;
  jetRegen: number;
  maxWalkSpeed: number;
  maxSkiSpeed: number;
  mass: number;
  impulseScale: number;
  airDragCoeff: number;
  visualScale: [number, number, number];
  maxWeaponSlots: 3 | 4 | 5;
  defaultWeapons: WeaponId[];
  allowedWeapons: readonly WeaponId[];
  defaultPack: PackId;
  beltGrenade: BeltGrenadeKind;
  maxBeltGrenades: number;
}

export const ARMOR_CLASSES: Record<ArmorClassId, ArmorClassConfig> = {
  light: {
    id: 'light',
    name: 'Strider',
    maxHealth: 85,
    maxEnergy: 120,
    jetThrust: 33.0,
    jetDrain: 24,
    jetRegen: 22,
    maxWalkSpeed: 16.5,
    maxSkiSpeed: 108,
    mass: 0.82,
    impulseScale: 1.22,
    airDragCoeff: 0.0016,
    visualScale: [0.90, 0.96, 0.90],
    maxWeaponSlots: 3,
    defaultWeapons: ['discus', 'chaingun', 'laser'],
    allowedWeapons: ['discus', 'chaingun', 'grenade', 'laser', 'plasma', 'elf', 'blaster', 'targeter'],
    defaultPack: 'energy',
    beltGrenade: 'impulse',
    maxBeltGrenades: 3,
  },
  medium: {
    id: 'medium',
    name: 'Vanguard',
    maxHealth: 120,
    maxEnergy: 100,
    jetThrust: 29.5,
    jetDrain: 27,
    jetRegen: 18,
    maxWalkSpeed: 14.2,
    maxSkiSpeed: 95,
    mass: 1.0,
    impulseScale: 1.0,
    airDragCoeff: 0.0021,
    visualScale: [1.0, 1.0, 1.0],
    maxWeaponSlots: 4,
    defaultWeapons: ['discus', 'chaingun', 'grenade', 'plasma'],
    allowedWeapons: ['discus', 'chaingun', 'grenade', 'plasma', 'elf', 'blaster', 'targeter'],
    defaultPack: 'shield',
    beltGrenade: 'frag',
    maxBeltGrenades: 3,
  },
  heavy: {
    id: 'heavy',
    name: 'Juggernaut',
    maxHealth: 195,
    maxEnergy: 95,
    jetThrust: 26.8,
    jetDrain: 30,
    jetRegen: 15,
    maxWalkSpeed: 11.5,
    maxSkiSpeed: 76,
    mass: 1.55,
    impulseScale: 0.65,
    airDragCoeff: 0.0031,
    visualScale: [1.18, 1.08, 1.16],
    maxWeaponSlots: 5,
    defaultWeapons: ['discus', 'plasma', 'mortar', 'chaingun', 'elf'],
    allowedWeapons: ['discus', 'chaingun', 'grenade', 'mortar', 'plasma', 'elf', 'blaster', 'targeter'],
    defaultPack: 'repair',
    beltGrenade: 'frag',
    maxBeltGrenades: 3,
  },
};

export const ARMOR_CLASS_ORDER: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];

export const PACKS = {
  energy: {
    id: 'energy' as PackId,
    name: 'Energy Pack',
    passiveRegenMult: 1.25,
    passiveEnergyBonus: 15,
    burstEnergy: 35,
    burstDurationSec: 1.4,
    cooldownSec: 14.0,
    isDeployable: false,
  },
  shield: {
    id: 'shield' as PackId,
    name: 'Shield Pack',
    passiveDrainPerSec: 3.5,
    absorbFraction: 0.65,
    energyPerHpAbsorbed: 0.8,
    isDeployable: false,
  },
  repair: {
    id: 'repair' as PackId,
    name: 'Repair Pack',
    minEnergyToActivate: 5,
    drainPerSec: 6.0,
    beamRange: 16.0,
    targetHealPerSec: 38.0,
    selfHealPerSec: 12.0,
    isDeployable: false,
  },
  ammo_pack: {
    id: 'ammo_pack' as PackId,
    name: 'Ammo Pack',
    ammoMult: 1.5,
    extraGrenades: 2,
    extraMines: 2,
    deployCooldownSec: 15.0,
    isDeployable: true,
  },
  deploy_turret: {
    id: 'deploy_turret' as PackId,
    name: 'Deploy Turret',
    deployCooldownSec: 10.0,
    isDeployable: true,
  },
  deploy_inv: {
    id: 'deploy_inv' as PackId,
    name: 'Remote Inv',
    deployCooldownSec: 12.0,
    isDeployable: true,
  },
  deploy_sensor: {
    id: 'deploy_sensor' as PackId,
    name: 'Pulse Sensor',
    deployCooldownSec: 10.0,
    isDeployable: true,
  },
} as const;

export const PACK_ORDER: readonly PackId[] = [
  'energy',
  'shield',
  'repair',
  'ammo_pack',
  'deploy_turret',
  'deploy_inv',
  'deploy_sensor',
];

export const BELT_GRENADES: Record<
  BeltGrenadeKind,
  {
    name: string;
    throwSpeed: number;
    inheritance: number;
    gravity: number;
    fuseSec: number;
    bounces: number;
    restitution: number;
    directDamage: number;
    splashDamageMin: number;
    splashRadius: number;
    knockback: number;
    selfDamageCap: number;
    structureDamageMult: number;
    concussEnemyFlag: boolean;
    cooldownSec: number;
  }
> = {
  impulse: {
    name: 'Impulse Nitron',
    throwSpeed: 36,
    inheritance: 0.65,
    gravity: 19.6,
    fuseSec: 1.35,
    bounces: 1,
    restitution: 0.35,
    directDamage: 24,
    splashDamageMin: 8,
    splashRadius: 10.5,
    knockback: 36,
    selfDamageCap: 8,
    structureDamageMult: 1.0,
    concussEnemyFlag: true,
    cooldownSec: 0.85,
  },
  frag: {
    name: 'Frag Grenade',
    throwSpeed: 36,
    inheritance: 0.65,
    gravity: 19.6,
    fuseSec: 1.35,
    bounces: 1,
    restitution: 0.42,
    directDamage: 110,
    splashDamageMin: 26,
    splashRadius: 11.5,
    knockback: 26,
    selfDamageCap: 26,
    structureDamageMult: 1.5,
    concussEnemyFlag: false,
    cooldownSec: 0.85,
  },
};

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
  airshotDamage?: number;
  splashDamageMin: number;
  splashRadius: number;
  knockback: number;
  selfDamageCap: number;
  maxAmmo: number;
  maxAge: number;
  bounces: number;
  restitution: number;
  hitRadius: number;
  isHitscan?: boolean;
  isContinuousBeam?: boolean;
  isTargeter?: boolean;
  maxRange?: number;
  energyCost?: number;
  minEnergy?: number;
  targetEnergyDrainPerSec?: number;
  tugAccel?: number;
  structureDamageMult?: number;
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
    structureDamageMult: 1.1,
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
    structureDamageMult: 0.75,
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
    structureDamageMult: 1.5,
  },
  laser: {
    id: 'laser',
    name: 'Rail Laser',
    key: '3',
    muzzleSpeed: 1000,
    inheritance: 0,
    gravity: 0,
    cooldown: 1.35,
    spinUp: 0,
    spreadRad: 0,
    directDamage: 62,
    airshotDamage: 88,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 2.5,
    selfDamageCap: 0,
    maxAmmo: 18,
    maxAge: 0.1,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.9,
    isHitscan: true,
    maxRange: 520,
    energyCost: 26,
    minEnergy: 12,
    structureDamageMult: 0.6,
  },
  mortar: {
    id: 'mortar',
    name: 'Fusion Mortar',
    key: '3',
    muzzleSpeed: 64,
    inheritance: 0.45,
    gravity: 19.6,
    cooldown: 1.65,
    spinUp: 0,
    spreadRad: 0.004,
    directDamage: 165,
    splashDamageMin: 35,
    splashRadius: 18.0,
    knockback: 34,
    selfDamageCap: 42,
    maxAmmo: 14,
    maxAge: 3.4,
    bounces: 1,
    restitution: 0.35,
    hitRadius: 1.2,
    structureDamageMult: 2.2,
  },
  plasma: {
    id: 'plasma',
    name: 'Plasma Cannon',
    key: '2',
    muzzleSpeed: 105,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.44,
    spinUp: 0,
    spreadRad: 0.004,
    directDamage: 52,
    splashDamageMin: 16,
    splashRadius: 4.5,
    knockback: 10,
    selfDamageCap: 14,
    maxAmmo: 36,
    maxAge: 2.8,
    bounces: 0,
    restitution: 0,
    hitRadius: 1.15,
    structureDamageMult: 1.15,
  },
  elf: {
    id: 'elf',
    name: 'ELF Projector',
    key: '4',
    muzzleSpeed: 0,
    inheritance: 0,
    gravity: 0,
    cooldown: 0.08,
    spinUp: 0,
    spreadRad: 0,
    directDamage: 14,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 0,
    selfDamageCap: 0,
    maxAmmo: 0,
    maxAge: 0.1,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.9,
    isContinuousBeam: true,
    maxRange: 28,
    energyCost: 4,
    minEnergy: 2,
    targetEnergyDrainPerSec: 32,
    tugAccel: 9.0,
    structureDamageMult: 0.35,
  },
  blaster: {
    id: 'blaster',
    name: 'Blaster',
    key: '4',
    muzzleSpeed: 140,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.24,
    spinUp: 0,
    spreadRad: 0.004,
    directDamage: 28,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 4,
    selfDamageCap: 14,
    maxAmmo: 0,
    maxAge: 1.8,
    bounces: 3,
    restitution: 1.0,
    hitRadius: 0.65,
    energyCost: 6,
    minEnergy: 6,
    structureDamageMult: 0.85,
  },
  targeter: {
    id: 'targeter',
    name: 'Targeting Laser',
    key: '5',
    muzzleSpeed: 0,
    inheritance: 0,
    gravity: 0,
    cooldown: 0.08,
    spinUp: 0,
    spreadRad: 0,
    directDamage: 0,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 0,
    selfDamageCap: 0,
    maxAmmo: 0,
    maxAge: 0.1,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.5,
    isTargeter: true,
    maxRange: 420,
    energyCost: 0,
    minEnergy: 0,
    structureDamageMult: 0,
  },
};

export const WEAPON_ORDER: WeaponId[] = [
  'discus',
  'chaingun',
  'grenade',
  'laser',
  'mortar',
  'plasma',
  'elf',
  'blaster',
  'targeter',
];

export function isEnergyOnlyWeapon(weapon: WeaponId): boolean {
  return WEAPONS[weapon].maxAmmo === 0;
}

export function getActorMaxAmmo(weapon: WeaponId, pack: PackId = 'shield'): number {
  const base = WEAPONS[weapon].maxAmmo;
  if (base <= 0) return 0;
  return pack === 'ammo_pack' ? Math.round(base * PACKS.ammo_pack.ammoMult) : base;
}

export function getActorMaxBeltGrenades(armorClass: ArmorClassId, pack: PackId = 'shield'): number {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  return cls.maxBeltGrenades + (pack === 'ammo_pack' ? PACKS.ammo_pack.extraGrenades : 0);
}

export function getActorMaxMines(pack: PackId = 'shield'): number {
  return 3 + (pack === 'ammo_pack' ? PACKS.ammo_pack.extraMines : 0);
}

export function createDefaultAmmo(pack: PackId = 'shield'): Record<WeaponId, number> {
  return {
    discus: getActorMaxAmmo('discus', pack),
    chaingun: getActorMaxAmmo('chaingun', pack),
    grenade: getActorMaxAmmo('grenade', pack),
    laser: getActorMaxAmmo('laser', pack),
    mortar: getActorMaxAmmo('mortar', pack),
    plasma: getActorMaxAmmo('plasma', pack),
    elf: 0,
    blaster: 0,
    targeter: 0,
  };
}

export function sanitizeLoadoutWeapons(
  armorClass: ArmorClassId,
  requested?: readonly WeaponId[]
): WeaponId[] {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  const maxSlots = cls.maxWeaponSlots;
  const allowed = cls.allowedWeapons;
  const out: WeaponId[] = [];

  if (requested && requested.length > 0) {
    for (let i = 0; i < requested.length && out.length < maxSlots; i++) {
      const w = requested[i];
      if (allowed.includes(w) && !out.includes(w)) {
        out.push(w);
      }
    }
  }
  for (let i = 0; i < cls.defaultWeapons.length && out.length < maxSlots; i++) {
    const w = cls.defaultWeapons[i];
    if (allowed.includes(w) && !out.includes(w)) {
      out.push(w);
    }
  }
  for (let i = 0; i < allowed.length && out.length < maxSlots; i++) {
    const w = allowed[i];
    if (!out.includes(w)) {
      out.push(w);
    }
  }
  return out;
}

export function getActorMaxEnergy(armorClass: ArmorClassId, pack: PackId): number {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  return cls.maxEnergy + (pack === 'energy' ? PACKS.energy.passiveEnergyBonus : 0);
}

export function applyArmorClassToActor(
  actor: ActorState,
  armorClass: ArmorClassId,
  pack?: PackId,
  weapons?: readonly WeaponId[]
): void {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  const resolvedPack = pack ?? cls.defaultPack;
  actor.armorClass = cls.id;
  actor.pack = resolvedPack;
  actor.packActive = false;
  actor.packCooldown = 0;
  actor.maxHealth = cls.maxHealth;
  if (actor.alive) {
    actor.health = cls.maxHealth;
  }
  actor.maxEnergy = getActorMaxEnergy(cls.id, resolvedPack);
  if (actor.alive) {
    actor.energy = actor.maxEnergy;
  }
  actor.loadoutSlots = sanitizeLoadoutWeapons(cls.id, weapons);
  if (!actor.loadoutSlots.includes(actor.weapon)) {
    actor.weapon = actor.loadoutSlots[0];
  }
  actor.beltGrenades = getActorMaxBeltGrenades(cls.id, resolvedPack);
  actor.beltGrenadeCooldown = 0;
  actor.mines = getActorMaxMines(resolvedPack);
  actor.mineCooldown = 0;
  actor.beacons = 3;
  actor.beaconCooldown = 0;
  actor.repairKits = REPAIR_KIT.MAX_KITS;
  actor.repairKitTimer = 0;
  const fullAmmo = createDefaultAmmo(resolvedPack);
  for (const wid of WEAPON_ORDER) {
    actor.ammo[wid] = fullAmmo[wid];
  }
}

export const CTF = {
  WIN_SCORE: 5,
  MATCH_DURATION_SEC: 600,
  FLAG_DROP_RETURN_SEC: 30,
  FLAG_TOUCH_RADIUS: 3.0,
  REPAIR_PAD_RADIUS: 4.2,
  REPAIR_HP_PER_SEC: 35,
  TERMINAL_RADIUS: 3.8,
  TERMINAL_HEAL_PER_SEC: 45,
  TERMINAL_ENERGY_PER_SEC: 45,
  RESPAWN_DELAY_SEC: 4.0,
  AIRSHOT_MIN_ALTITUDE: 2.0,
  MAX_HEALTH: 120,
} as const;
