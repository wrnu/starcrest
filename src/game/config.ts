import type { AABBCollider, ActorState, ArmorClassId, BaseLayoutConfig, BeltGrenadeKind, PackId, ProjectileFuseMode, Team, Vec3, WeaponId, WorldColliders } from './types';

export const PHYSICS = {
  FIXED_DT: 1 / 60,
  MAX_FRAME_DT: 0.05,
  GRAVITY: 20.0,                  // Exact 1998 Tribes 1 Darkstar gravity (-20 m/s^2)
  PLAYER_EYE_HEIGHT: 1.75,
  PLAYER_RADIUS: 0.65,
  PLAYER_HEIGHT: 2.0,

  WALK_ACCEL: 58,                 // T1 groundForce/mass crisp ground response
  MAX_WALK_SPEED: 9.0,            // Medium baseline (overridden per armor class)
  WALK_FRICTION: 8.5,             // T1 groundTraction braking once settled
  GROUND_TRACTION_RAMP_SEC: 0.14, // T1 currentFriction recovery ramp after touchdown
  MAX_WALK_SLOPE_DOT: 0.68,       // ~47 deg max walkable slope (steeper faces slide)

  JUMP_VELOCITY: 8.5,             // T1 jumpImpulse/mass (~1.81m clear jump under g=20)
  SKI_HOP_VELOCITY: 2.2,          // Subtle T1 terrain-skim hop along slope normal
  JUMP_BUFFER_SEC: 0.18,
  COYOTE_TIME_SEC: 0.08,
  SKI_PULSE_SEC: 0.34,
  SKI_CHAIN_WINDOW_SEC: 1.8,
  SKI_CATCH_MIN_SPEED: 10.0,

  SKI_FRICTION: 0.012,
  SKI_CARVE_ACCEL: 6.5,           // Purely perpendicular lateral ski-edge carving (never adds forward speed)
  SKI_BRAKE_ACCEL: 7.0,           // Holding opposite velocity gently snow-plows
  GROUND_SNAP_DIST: 0.4,
  CREST_LAUNCH_NORMAL_VEL: 2.2,

  CRATER_GROUND_THRESHOLD: 24.0,
  CRATER_WALL_THRESHOLD: 26.0,
  CRATER_DAMAGE_SCALE: 2.25,

  MAX_ENERGY: 100,
  MIN_JET_IGNITE_ENERGY: 5.0,     // T1 minJetEnergy hysteresis (ignite >= 5; sustain down to > 0.01)
  JET_DRAIN: 24,
  JET_RECHARGE: 17,
  JET_RECHARGE_DELAY: 0.15,
  JET_UP_THRUST: 24.8,            // Medium baseline (overridden per armor class)
  JET_AIR_ACCEL: 0,               // Deprecated flat term — replaced by shared-pool sidePower * jetThrust
  AIR_PASSIVE_ACCEL: 0.0,         // Exact T1: pure ballistic flight when jets are off
  AIR_DRAG_LINEAR: 0.028,         // Medium baseline T1 drag/mass linear coefficient (/s)
  AIR_DRAG: 0.00038,              // Subtle quadratic high-speed trim
  AIR_DRAG_SKI_TUCK_MULT: 0.75,
  AIR_DRAG_JET_MULT: 0.92,
  AIR_DRAG_UPRIGHT_MULT: 1.00,
  AIR_DRAG_VERTICAL_MULT: 2.40,   // Linear vertical drag mult (freefall terminal vel ~80 m/s)
  AIR_DRAG_VERTICAL_QUAD_MULT: 5.20,
  AIR_DRAG_ENVELOPE_RATIO: 0.95,
  AIR_DRAG_ENVELOPE_GAIN: 0.35,
  MAX_HORIZ_SPEED: 160,           // Anti-tunneling engine safety ceiling (no artificial 95 m/s brick wall)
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
  GEN_OFFSET_Z: 36,
  BUNKER_WIDTH: 36,
  BUNKER_DEPTH: 22,
  BUNKER_HEIGHT: 6.8,
  BUNKER_CEILING_HEIGHT: 5.6,
  BUNKER_WALL_THICK: 1.2,
  BUNKER_Z_START: 21.0,
  BUNKER_Z_END: 43.0,
  INDOOR_TURRET_Z_LOCAL: 26.2,
  INDOOR_TURRET_Y_OFF: 4.35,
} as const;

export const MIDFIELD_STATION: Vec3 = {
  x: 0,
  y: MAP.MIDFIELD_SADDLE_HEIGHT,
  z: 0,
};

export function createBaseLayoutForMap(
  baseZ: number,
  plateauY: number
): Record<Team, BaseLayoutConfig> {
  return {
    crimson_talon: {
      name: 'Crimson Talon',
      shortName: 'CT',
      colorHex: 0xd93848,
      accentHex: 0xff6b7a,
      cssColor: '#ff4d5e',
      center: { x: 0, y: plateauY, z: baseZ },
      flagStand: { x: 0, y: plateauY + BASE_GEOMETRY.PLATFORM_HEIGHT, z: baseZ },
      repairPad: { x: -24, y: plateauY + 0.1, z: baseZ - 14 },
      vehiclePad: { x: 24, y: plateauY + 0.1, z: baseZ - 14 },
      inventoryStations: [
        { x: -13.2, y: plateauY + 0.1, z: baseZ + 32.0 },
        { x: 13.2, y: plateauY + 0.1, z: baseZ + 32.0 },
      ],
      generator: { x: 0, y: plateauY, z: baseZ + BASE_GEOMETRY.GEN_OFFSET_Z },
      turrets: [
        { x: -BASE_GEOMETRY.TOWER_OFFSET_X, y: plateauY + BASE_GEOMETRY.TOWER_HEIGHT, z: baseZ },
        { x: BASE_GEOMETRY.TOWER_OFFSET_X, y: plateauY + BASE_GEOMETRY.TOWER_HEIGHT, z: baseZ },
        {
          x: 0,
          y: plateauY + BASE_GEOMETRY.INDOOR_TURRET_Y_OFF,
          z: baseZ + BASE_GEOMETRY.INDOOR_TURRET_Z_LOCAL,
        },
      ],
      radarSensor: {
        x: -11.0,
        y: plateauY + BASE_GEOMETRY.BUNKER_HEIGHT,
        z: baseZ + 38.0,
      },
      spawns: [
        { x: -14, y: plateauY + 0.2, z: baseZ - 24 },
        { x: 14, y: plateauY + 0.2, z: baseZ - 24 },
        { x: -28, y: plateauY + 0.2, z: baseZ - 8 },
        { x: 28, y: plateauY + 0.2, z: baseZ - 8 },
        { x: -12.5, y: plateauY + 0.2, z: baseZ + 25.5 },
        { x: 12.5, y: plateauY + 0.2, z: baseZ + 25.5 },
      ],
    },
    azure_spire: {
      name: 'Azure Spire',
      shortName: 'AS',
      colorHex: 0x2b8ae6,
      accentHex: 0x52e5ff,
      cssColor: '#4aa8ff',
      center: { x: 0, y: plateauY, z: -baseZ },
      flagStand: { x: 0, y: plateauY + BASE_GEOMETRY.PLATFORM_HEIGHT, z: -baseZ },
      repairPad: { x: 24, y: plateauY + 0.1, z: -baseZ + 14 },
      vehiclePad: { x: -24, y: plateauY + 0.1, z: -baseZ + 14 },
      inventoryStations: [
        { x: -13.2, y: plateauY + 0.1, z: -baseZ - 32.0 },
        { x: 13.2, y: plateauY + 0.1, z: -baseZ - 32.0 },
      ],
      generator: { x: 0, y: plateauY, z: -baseZ - BASE_GEOMETRY.GEN_OFFSET_Z },
      turrets: [
        { x: -BASE_GEOMETRY.TOWER_OFFSET_X, y: plateauY + BASE_GEOMETRY.TOWER_HEIGHT, z: -baseZ },
        { x: BASE_GEOMETRY.TOWER_OFFSET_X, y: plateauY + BASE_GEOMETRY.TOWER_HEIGHT, z: -baseZ },
        {
          x: 0,
          y: plateauY + BASE_GEOMETRY.INDOOR_TURRET_Y_OFF,
          z: -baseZ - BASE_GEOMETRY.INDOOR_TURRET_Z_LOCAL,
        },
      ],
      radarSensor: {
        x: 11.0,
        y: plateauY + BASE_GEOMETRY.BUNKER_HEIGHT,
        z: -baseZ - 38.0,
      },
      spawns: [
        { x: 14, y: plateauY + 0.2, z: -baseZ + 24 },
        { x: -14, y: plateauY + 0.2, z: -baseZ + 24 },
        { x: 28, y: plateauY + 0.2, z: -baseZ + 8 },
        { x: -28, y: plateauY + 0.2, z: -baseZ + 8 },
        { x: 12.5, y: plateauY + 0.2, z: -baseZ - 25.5 },
        { x: -12.5, y: plateauY + 0.2, z: -baseZ - 25.5 },
      ],
    },
  };
}

export const BASES: Record<Team, BaseLayoutConfig> = createBaseLayoutForMap(
  MAP.BASE_Z,
  MAP.BASE_PLATEAU_HEIGHT
);

/**
 * Appends exact physical AABB colliders for a permanent Inventory Station kiosk
 * matching scripts/build_base_props_aaa.py (build_inventory_terminal) and world.ts placement:
 * - Smooth step-up standing pad (maxY = floorY + 0.24 < 0.30m physics step-over margin)
 * - Solid armored back gantry + diagnostic console
 * - Solid left & right flared wing-pylons (leaving a 2.30m clear front entry bay)
 * - Solid overhead gantry canopy arch (3.31m interior headroom; standable on top)
 * All boxes share `structureId` so enemy splash/direct-hit checks never self-occlude.
 */
export function appendInventoryStationColliders(
  boxes: AABBCollider[],
  pos: Vec3,
  rotY: number,
  idPrefix: string,
  structureId: string,
  floorY: number = pos.y
): void {
  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  const pushLocal = (
    suffix: string,
    lx0: number,
    lx1: number,
    y0: number,
    y1: number,
    lz0: number,
    lz1: number
  ): void => {
    const x00 = pos.x + lx0 * cos + lz0 * sin;
    const z00 = pos.z - lx0 * sin + lz0 * cos;
    const x10 = pos.x + lx1 * cos + lz0 * sin;
    const z10 = pos.z - lx1 * sin + lz0 * cos;
    const x01 = pos.x + lx0 * cos + lz1 * sin;
    const z01 = pos.z - lx0 * sin + lz1 * cos;
    const x11 = pos.x + lx1 * cos + lz1 * sin;
    const z11 = pos.z - lx1 * sin + lz1 * cos;
    boxes.push({
      id: `${idPrefix}_${suffix}`,
      minX: Math.min(x00, x10, x01, x11),
      maxX: Math.max(x00, x10, x01, x11),
      minY: floorY + y0,
      maxY: floorY + y1,
      minZ: Math.min(z00, z10, z01, z11),
      maxZ: Math.max(z00, z10, z01, z11),
      structureId,
    });
  };

  pushLocal('pad', -1.85, 1.85, 0, 0.24, -1.85, 1.85);
  pushLocal('back', -1.40, 1.40, 0, 3.85, -1.85, -0.75);
  pushLocal('wing_l', -2.15, -1.15, 0, 3.65, -1.60, 0.15);
  pushLocal('wing_r', 1.15, 2.15, 0, 3.65, -1.60, 0.15);
  pushLocal('canopy', -1.82, 1.82, 3.55, 4.35, -1.67, 0.11);
}

export function createBaseCollidersForBases(
  bases: Record<Team, BaseLayoutConfig>,
  midfieldStation: Vec3 = MIDFIELD_STATION,
  hasSkybridge = false
): WorldColliders {
  const colliders: WorldColliders = { boxes: [], ramps: [], cylinders: [] };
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
    const cfg = bases[team];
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

    const zSign = team === 'crimson_talon' ? 1 : -1;
    const addLocalBox = (
      id: string,
      x0: number,
      x1: number,
      yOff0: number,
      yOff1: number,
      zl0: number,
      zl1: number,
      teamGate?: Team
    ): void => {
      const zA = cz + zSign * zl0;
      const zB = cz + zSign * zl1;
      colliders.boxes.push({
        id: `${team}_${id}`,
        minX: cx + Math.min(x0, x1),
        maxX: cx + Math.max(x0, x1),
        minY: baseY + yOff0,
        maxY: baseY + yOff1,
        minZ: Math.min(zA, zB),
        maxZ: Math.max(zA, zB),
        ...(teamGate ? { teamGate } : {}),
      });
    };

    const ceilH = BASE_GEOMETRY.BUNKER_CEILING_HEIGHT;
    const roofH = BASE_GEOMETRY.BUNKER_HEIGHT;

    addLocalBox('bunker_front_l', -18.0, -8.5, 0, ceilH, 21.0, 22.2);
    addLocalBox('bunker_front_hdr_l', -8.5, -3.5, 4.2, ceilH, 21.0, 22.2);
    addLocalBox('bunker_front_pier', -3.5, 3.5, 0, ceilH, 21.0, 22.2);
    addLocalBox('bunker_front_hdr_r', 3.5, 8.5, 4.2, ceilH, 21.0, 22.2);
    addLocalBox('bunker_front_r', 8.5, 18.0, 0, ceilH, 21.0, 22.2);

    addLocalBox('bunker_rear_l', -18.0, -2.5, 0, ceilH, 41.8, 43.0);
    addLocalBox('bunker_rear_hdr', -2.5, 2.5, 4.0, ceilH, 41.8, 43.0);
    addLocalBox('bunker_rear_r', 2.5, 18.0, 0, ceilH, 41.8, 43.0);

    addLocalBox('bunker_west_front', -18.0, -16.8, 0, ceilH, 22.2, 29.8);
    addLocalBox('bunker_west_hdr', -18.0, -16.8, 4.0, ceilH, 29.8, 34.2);
    addLocalBox('bunker_west_rear', -18.0, -16.8, 0, ceilH, 34.2, 41.8);
    addLocalBox('bunker_forcefield_w', -17.8, -17.0, 0, 4.0, 29.8, 34.2, team);

    addLocalBox('bunker_east_front', 16.8, 18.0, 0, ceilH, 22.2, 29.8);
    addLocalBox('bunker_east_hdr', 16.8, 18.0, 4.0, ceilH, 29.8, 34.2);
    addLocalBox('bunker_east_rear', 16.8, 18.0, 0, ceilH, 34.2, 41.8);
    addLocalBox('bunker_forcefield_e', 17.0, 17.8, 0, 4.0, 29.8, 34.2, team);

    addLocalBox('bunker_part_w_front', -9.6, -8.6, 0, ceilH, 22.2, 27.6);
    addLocalBox('bunker_part_w_hdr', -9.6, -8.6, 4.2, ceilH, 27.6, 36.4);
    addLocalBox('bunker_part_w_rear', -9.6, -8.6, 0, ceilH, 36.4, 41.8);

    addLocalBox('bunker_part_e_front', 8.6, 9.6, 0, ceilH, 22.2, 27.6);
    addLocalBox('bunker_part_e_hdr', 8.6, 9.6, 4.2, ceilH, 27.6, 36.4);
    addLocalBox('bunker_part_e_rear', 8.6, 9.6, 0, ceilH, 36.4, 41.8);

    addLocalBox('bunker_roof_front', -18.0, 18.0, ceilH, roofH, 21.0, 27.6);
    addLocalBox('bunker_roof_rear', -18.0, 18.0, ceilH, roofH, 32.4, 43.0);
    addLocalBox('bunker_roof_west', -18.0, -2.4, ceilH, roofH, 27.6, 32.4);
    addLocalBox('bunker_roof_east', 2.4, 18.0, ceilH, roofH, 27.6, 32.4);

    // Solid Vehicle Pad apron (12m x 0.25m x 12m)
    colliders.boxes.push({
      id: `${team}_vehicle_pad`,
      minX: cfg.vehiclePad.x - 6.0,
      maxX: cfg.vehiclePad.x + 6.0,
      minY: baseY - 0.25,
      maxY: baseY,
      minZ: cfg.vehiclePad.z - 6.0,
      maxZ: cfg.vehiclePad.z + 6.0,
    });

    // Solid Vehicle Pad Requisition Pedestal (matching world.ts visual BoxGeometry 1.1 x 1.35 x 0.75 at baseY + 0.08 + 0.75)
    const pedX = cfg.vehiclePad.x + (team === 'crimson_talon' ? -5.1 : 5.1);
    colliders.boxes.push({
      id: `${team}_vehicle_pad_pedestal`,
      minX: pedX - 0.55,
      maxX: pedX + 0.55,
      minY: baseY,
      maxY: baseY + 1.50,
      minZ: cfg.vehiclePad.z - 0.38,
      maxZ: cfg.vehiclePad.z + 0.38,
    });

    // Solid Generator-Powered Nanite Repair Pad (STARCREST-154 / v19.3):
    // Flush step-up deck (maxY = baseY + 0.24 < 0.30m step-up) + 4 solid corner emitter pylons (±2.55m X / ±1.85m Z, 1.10 x 3.45 x 0.96m)
    const rep = cfg.repairPad;
    colliders.boxes.push({
      id: `${team}_repair_pad_deck`,
      minX: rep.x - 3.8,
      maxX: rep.x + 3.8,
      minY: baseY - 0.25,
      maxY: baseY + 0.24,
      minZ: rep.z - 3.8,
      maxZ: rep.z + 3.8,
    });
    let repPylonIdx = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = rep.x + sx * 2.55;
        const pz = rep.z + sz * 1.85;
        colliders.boxes.push({
          id: `${team}_repair_pad_pylon_${repPylonIdx++}`,
          minX: px - 0.55,
          maxX: px + 0.55,
          minY: baseY,
          maxY: baseY + 3.45,
          minZ: pz - 0.48,
          maxZ: pz + 0.48,
        });
      }
    }

    // Solid Indoor Inventory Station kiosks (west faces +X, east faces -X)
    for (let idx = 0; idx < cfg.inventoryStations.length; idx++) {
      const st = cfg.inventoryStations[idx];
      const rotY = st.x < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      appendInventoryStationColliders(
        colliders.boxes,
        st,
        rotY,
        `${team}_inv_${idx}`,
        `${team}_terminal_${idx}`,
        baseY
      );
    }

    // Solid Base Tokamak Generator (core pedestal + upper crown spire, tagged with structureId)
    const gen = cfg.generator;
    colliders.boxes.push(
      {
        id: `${team}_gen_core`,
        minX: gen.x - 2.25,
        maxX: gen.x + 2.25,
        minY: baseY,
        maxY: baseY + 4.9,
        minZ: gen.z - 2.25,
        maxZ: gen.z + 2.25,
        structureId: `${team}_generator`,
      },
      {
        id: `${team}_gen_crown`,
        minX: gen.x - 1.05,
        maxX: gen.x + 1.05,
        minY: baseY + 4.9,
        maxY: baseY + 5.85,
        minZ: gen.z - 1.05,
        maxZ: gen.z + 1.05,
        structureId: `${team}_generator`,
      }
    );

    // Solid Watchtower (i=0,1) & Indoor Ceiling (i=2) Auto-Defense Turrets
    for (let i = 0; i < cfg.turrets.length; i++) {
      const tur = cfg.turrets[i];
      if (i < 2) {
        colliders.boxes.push({
          id: `${team}_turret_box_${i}`,
          minX: tur.x - 1.25,
          maxX: tur.x + 1.25,
          minY: tur.y,
          maxY: tur.y + 2.15,
          minZ: tur.z - 1.25,
          maxZ: tur.z + 1.25,
          structureId: `${team}_turret_${i}`,
        });
      } else {
        colliders.boxes.push({
          id: `${team}_turret_box_${i}`,
          minX: tur.x - 0.88,
          maxX: tur.x + 0.88,
          minY: tur.y - 0.72,
          maxY: tur.y + 0.45,
          minZ: tur.z - 0.88,
          maxZ: tur.z + 0.88,
          structureId: `${team}_turret_${i}`,
        });
      }
    }

    // Solid Bunker Rooftop Radar Array mast/dish housing
    const rad = cfg.radarSensor;
    colliders.boxes.push({
      id: `${team}_radar_box`,
      minX: rad.x - 1.15,
      maxX: rad.x + 1.15,
      minY: rad.y,
      maxY: rad.y + 2.4,
      minZ: rad.z - 1.15,
      maxZ: rad.z + 1.15,
      structureId: `${team}_radar`,
    });
  }

  // Solid Midfield Outpost Inventory Station kiosk (open front bay faces +Z)
  appendInventoryStationColliders(
    colliders.boxes,
    midfieldStation,
    0,
    'midfield_inv',
    'midfield_terminal',
    midfieldStation.y
  );

  // Solid Midfield Outpost architecture: 4 corner support pillars, overhead gull-wing canopy,
  // control switch pylon, and Heavy Mortar Turret (leaving wide open 4-way ski/walk bays)
  const midY = midfieldStation.y;
  let pillarIdx = 0;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = midfieldStation.x + sx * 3.5;
      const pz = midfieldStation.z + sz * 3.5;
      colliders.boxes.push({
        id: `midfield_pillar_${pillarIdx++}`,
        minX: px - 0.72,
        maxX: px + 0.72,
        minY: midY,
        maxY: midY + 4.25,
        minZ: pz - 0.72,
        maxZ: pz + 0.72,
      });
    }
  }
  colliders.boxes.push(
    {
      id: 'midfield_canopy',
      minX: midfieldStation.x - 4.85,
      maxX: midfieldStation.x + 4.85,
      minY: midY + 3.95,
      maxY: midY + 5.05,
      minZ: midfieldStation.z - 4.4,
      maxZ: midfieldStation.z + 4.4,
    },
    {
      id: 'midfield_switch_pylon',
      minX: midfieldStation.x - 0.68,
      maxX: midfieldStation.x + 0.68,
      minY: midY,
      maxY: midY + 2.25,
      minZ: midfieldStation.z + 3.4 - 0.68,
      maxZ: midfieldStation.z + 3.4 + 0.68,
    }
  );
  const outTurPos = hasSkybridge
    ? { x: midfieldStation.x + 5.6, y: midY + 0.1, z: midfieldStation.z - 4.2 }
    : { x: midfieldStation.x, y: midY + 5.1, z: midfieldStation.z - 2.4 };
  colliders.boxes.push({
    id: 'midfield_turret_box',
    minX: outTurPos.x - 1.25,
    maxX: outTurPos.x + 1.25,
    minY: outTurPos.y,
    maxY: outTurPos.y + 2.15,
    minZ: outTurPos.z - 1.25,
    maxZ: outTurPos.z + 1.25,
    structureId: 'midfield_turret',
  });

  return colliders;
}

export function createBaseColliders(): WorldColliders {
  return createBaseCollidersForBases(BASES);
}

export interface ArmorClassConfig {
  id: ArmorClassId;
  name: string;
  maxHealth: number;
  maxEnergy: number;
  jetThrust: number;        // Total T1 jet acceleration budget (jetForce / mass, m/s^2)
  jetForwardSpeed: number;  // T1 JETFORWARD threshold (m/s)
  jetSideForce: number;     // T1 JETSIDEFORCE max horizontal thrust fraction (0..1)
  jetDrain: number;
  jetRegen: number;
  maxWalkSpeed: number;     // T1 maxForwardSpeed (m/s)
  backSideWalkMult: number; // T1 backward/strafe walk multiplier relative to forward
  maxSkiSpeed: number;      // Nominal reference ski speed for HUD telemetry & wind audio
  mass: number;
  impulseScale: number;
  airDragLinear: number;    // T1 drag / mass linear air resistance (/s)
  airDragCoeff: number;     // Subtle high-speed quadratic trim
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
    jetThrust: 26.5,
    jetForwardSpeed: 22.0,
    jetSideForce: 0.80,
    jetDrain: 22,
    jetRegen: 20,
    maxWalkSpeed: 11.5,
    backSideWalkMult: 0.90,
    maxSkiSpeed: 115,
    mass: 0.72,
    impulseScale: 1.32,
    airDragLinear: 0.022,
    airDragCoeff: 0.00028,
    visualScale: [1.0, 1.0, 1.0],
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
    jetThrust: 24.8,
    jetForwardSpeed: 19.0,
    jetSideForce: 0.80,
    jetDrain: 24,
    jetRegen: 17,
    maxWalkSpeed: 9.0,
    backSideWalkMult: 0.86,
    maxSkiSpeed: 95,
    mass: 1.0,
    impulseScale: 1.0,
    airDragLinear: 0.028,
    airDragCoeff: 0.00038,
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
    jetThrust: 22.4,
    jetForwardSpeed: 15.0,
    jetSideForce: 0.78,
    jetDrain: 24,
    jetRegen: 15,
    maxWalkSpeed: 6.5,
    backSideWalkMult: 0.80,
    maxSkiSpeed: 76,
    mass: 1.45,
    impulseScale: 0.68,
    airDragLinear: 0.038,
    airDragCoeff: 0.00055,
    visualScale: [1.0, 1.0, 1.0],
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
    passiveRegenMult: 1.55,
    passiveEnergyBonus: 15,
    burstEnergy: 0,
    burstDurationSec: 0,
    cooldownSec: 0,
    isPassive: true as const,
    isDeployable: false,
  },
  shield: {
    id: 'shield' as PackId,
    name: 'Shield Pack',
    passiveDrainPerSec: 4.5,
    absorbFraction: 1.0,
    energyPerHpAbsorbed: 0.85,
    heavyExplosiveEnergyPerHp: 1.15,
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
  sensor_jammer: {
    id: 'sensor_jammer' as PackId,
    name: 'Sensor Jammer',
    minEnergyToActivate: 6,
    drainPerSec: 5.5,
    jamRadius: 18.0,
    jammedTurretDetectRange: 12.0,
    jammedFlagTurretDetectRange: 22.0,
    jammedIffVisualRange: 14.0,
    isDeployable: false,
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
  'sensor_jammer',
];

export const BELT_GRENADES: Record<
  BeltGrenadeKind,
  {
    name: string;
    throwSpeed: number;
    inheritance: number;
    gravity: number;
    fuseMode?: ProjectileFuseMode;
    fuseSec: number;
    bounces: number;
    restitution: number;
    bounceFriction?: number;
    rollingFriction?: number;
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
    gravity: PHYSICS.GRAVITY,
    fuseMode: 'timed_fuse',
    fuseSec: 1.5,
    bounces: 24,
    restitution: 0.46,
    bounceFriction: 0.16,
    rollingFriction: 1.5,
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
    gravity: PHYSICS.GRAVITY,
    fuseMode: 'timed_fuse',
    fuseSec: 2.0,
    bounces: 24,
    restitution: 0.54,
    bounceFriction: 0.14,
    rollingFriction: 1.35,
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
  spreadMaxRad?: number;         // full-auto bloom ceiling (Chaingun)
  fuseMode?: ProjectileFuseMode; // default 'impact'
  armTimeSec?: number;           // for 'arm_then_impact' (Mortar 2.0s)
  postBounceFuseSec?: number;    // for 'bounce_fuse' (Grenade Launcher 2.0s from first contact)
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
  bounceFriction?: number;       // tangential damping fraction per hard bounce [0..1] (default 0)
  rollingFriction?: number;      // exponential surface rolling drag (/s) when settled (default 0)
  hitRadius: number;
  isHitscan?: boolean;
  isContinuousBeam?: boolean;
  isTargeter?: boolean;
  maxRange?: number;
  energyCost?: number;
  minEnergy?: number;
  requiresPack?: PackId;
  drainsAllEnergy?: boolean;
  bypassesShield?: boolean;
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
    cooldown: 1.0,
    spinUp: 0,
    spreadRad: 0,
    fuseMode: 'impact',
    directDamage: 90,
    splashDamageMin: 20,
    splashRadius: 8.0,
    knockback: 25,
    selfDamageCap: 18,
    maxAmmo: 24,
    maxAge: 5.0,
    bounces: 0,
    restitution: 0,
    hitRadius: 1.05,
    structureDamageMult: 1.1,
  },
  chaingun: {
    id: 'chaingun',
    name: 'Chaingun',
    key: '2',
    muzzleSpeed: 280,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.08,
    spinUp: 0.22,
    spreadRad: 0.008,
    spreadMaxRad: 0.028,
    fuseMode: 'impact',
    directDamage: 10,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 1.2,
    selfDamageCap: 0,
    maxAmmo: 150,
    maxAge: 1.8,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.75,
    structureDamageMult: 0.75,
  },
  grenade: {
    id: 'grenade',
    name: 'Grenade Launcher',
    key: '3',
    muzzleSpeed: 55,
    inheritance: 0.5,
    gravity: PHYSICS.GRAVITY,
    cooldown: 0.72,
    spinUp: 0,
    spreadRad: 0.004,
    fuseMode: 'bounce_fuse',
    postBounceFuseSec: 2.0,
    directDamage: 115,
    splashDamageMin: 25,
    splashRadius: 12.0,
    knockback: 28,
    selfDamageCap: 28,
    maxAmmo: 16,
    maxAge: 6.0,
    bounces: 24,
    restitution: 0.56,
    bounceFriction: 0.14,
    rollingFriction: 1.35,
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
    cooldown: 1.25,
    spinUp: 0,
    spreadRad: 0,
    fuseMode: 'impact',
    directDamage: 62,
    airshotDamage: 88,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 2.5,
    selfDamageCap: 0,
    maxAmmo: 0,
    maxAge: 0.1,
    bounces: 0,
    restitution: 0,
    hitRadius: 0.9,
    isHitscan: true,
    maxRange: 550,
    energyCost: 0, // drainsAllEnergy flushes 100% of remaining energy capacitor on fire (1998 T1)
    minEnergy: 12,
    requiresPack: 'energy',
    drainsAllEnergy: true,
    structureDamageMult: 0.6,
  },
  mortar: {
    id: 'mortar',
    name: 'Fusion Mortar',
    key: '3',
    muzzleSpeed: 68,
    inheritance: 0.5,
    gravity: PHYSICS.GRAVITY,
    cooldown: 1.75,
    spinUp: 0,
    spreadRad: 0.002,
    fuseMode: 'arm_then_impact',
    armTimeSec: 2.0,
    directDamage: 165,
    splashDamageMin: 35,
    splashRadius: 18.0,
    knockback: 34,
    selfDamageCap: 42,
    maxAmmo: 14,
    maxAge: 8.5,
    bounces: 24,
    restitution: 0.46,
    bounceFriction: 0.18,
    rollingFriction: 1.75,
    hitRadius: 1.2,
    structureDamageMult: 2.2,
  },
  plasma: {
    id: 'plasma',
    name: 'Plasma Cannon',
    key: '2',
    muzzleSpeed: 70,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.56,
    spinUp: 0,
    spreadRad: 0,
    fuseMode: 'impact',
    directDamage: 56,
    splashDamageMin: 18,
    splashRadius: 5.0,
    knockback: 10,
    selfDamageCap: 14,
    maxAmmo: 36,
    maxAge: 3.2,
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
    bypassesShield: true,
    targetEnergyDrainPerSec: 32,
    tugAccel: 9.0,
    structureDamageMult: 0.35,
  },
  blaster: {
    id: 'blaster',
    name: 'Blaster',
    key: '4',
    muzzleSpeed: 150,
    inheritance: 0.5,
    gravity: 0,
    cooldown: 0.22,
    spinUp: 0,
    spreadRad: 0,
    fuseMode: 'impact',
    directDamage: 28,
    splashDamageMin: 0,
    splashRadius: 0,
    knockback: 4,
    selfDamageCap: 14,
    maxAmmo: 0,
    maxAge: 1.8,
    bounces: 3,
    restitution: 1.0,
    bounceFriction: 0.0,
    hitRadius: 0.65,
    energyCost: 6,
    minEnergy: 6,
    bypassesShield: true,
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

export function isWeaponAllowedForLoadout(
  armorClass: ArmorClassId,
  weapon: WeaponId,
  pack?: PackId
): boolean {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  if (!cls.allowedWeapons.includes(weapon)) return false;
  const reqPack = WEAPONS[weapon]?.requiresPack;
  if (reqPack) {
    const resolvedPack = pack ?? cls.defaultPack;
    if (resolvedPack !== reqPack) return false;
  }
  return true;
}

export function sanitizeLoadoutWeapons(
  armorClass: ArmorClassId,
  requested?: readonly WeaponId[],
  pack?: PackId
): WeaponId[] {
  const cls = ARMOR_CLASSES[armorClass] ?? ARMOR_CLASSES.medium;
  const resolvedPack = pack ?? cls.defaultPack;
  const maxSlots = cls.maxWeaponSlots;
  const allowed = cls.allowedWeapons;
  const out: WeaponId[] = [];

  if (requested && requested.length > 0) {
    for (let i = 0; i < requested.length && out.length < maxSlots; i++) {
      const w = requested[i];
      if (isWeaponAllowedForLoadout(cls.id, w, resolvedPack) && !out.includes(w)) {
        out.push(w);
      }
    }
  }
  for (let i = 0; i < cls.defaultWeapons.length && out.length < maxSlots; i++) {
    const w = cls.defaultWeapons[i];
    if (isWeaponAllowedForLoadout(cls.id, w, resolvedPack) && !out.includes(w)) {
      out.push(w);
    }
  }
  for (let i = 0; i < allowed.length && out.length < maxSlots; i++) {
    const w = allowed[i];
    if (isWeaponAllowedForLoadout(cls.id, w, resolvedPack) && !out.includes(w)) {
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
  actor.loadoutSlots = sanitizeLoadoutWeapons(cls.id, weapons, resolvedPack);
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
  OVERTIME_MAX_SEC: 120,
} as const;

export const OVERTIME_MAX_SEC = 120;
