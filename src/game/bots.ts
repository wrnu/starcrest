import {
  ARMOR_CLASSES,
  BASE_GEOMETRY,
  createDefaultAmmo,
  getActorMaxEnergy,
  getActorMaxMines,
  isEnergyOnlyWeapon,
  PHYSICS,
  REPAIR_KIT,
  WEAPONS,
} from './config';
import type { BaseSystemsState } from './baseSystems';
import type { VehicleState } from './vehicles';
import { getEnemyTeam, type CtfState } from './ctf';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { areActorsHostile, getBotDifficultyTuning } from './modes';
import { getAltitudeAboveTerrain } from './physics';
import type {
  ActiveForceFields,
  ActorState,
  ArmorClassId,
  BotDifficulty,
  BotRole,
  DeployableState,
  ModeRuntimeState,
  MoveInput,
  PackId,
  Team,
  TeamOrderState,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';
import {
  hasLineOfSightSegment,
  segmentSolidHit,
} from './weapons';

export interface BotRosterEntry {
  name: string;
  role: BotRole;
  armorClass: ArmorClassId;
  pack: PackId;
}

export const BOT_ROSTERS: Record<Team, BotRosterEntry[]> = {
  crimson_talon: [
    { name: 'Valkyrie', role: 'capper', armorClass: 'light', pack: 'energy' },
    { name: 'Raptor', role: 'capper', armorClass: 'light', pack: 'energy' },
    { name: 'Kestrel', role: 'chaser', armorClass: 'medium', pack: 'shield' },
    { name: 'Corsair', role: 'defender', armorClass: 'medium', pack: 'repair' },
    { name: 'Warden', role: 'raider', armorClass: 'heavy', pack: 'repair' },
  ],
  azure_spire: [
    { name: 'Iceman', role: 'capper', armorClass: 'light', pack: 'energy' },
    { name: 'Phantom', role: 'capper', armorClass: 'light', pack: 'energy' },
    { name: 'Striker', role: 'chaser', armorClass: 'medium', pack: 'shield' },
    { name: 'Aegis', role: 'defender', armorClass: 'medium', pack: 'repair' },
    { name: 'Bulwark', role: 'raider', armorClass: 'heavy', pack: 'repair' },
  ],
};

export function createSingleBot(
  team: Team,
  slotIndex: number,
  existingIds?: Set<string>,
  spawnOffset = 0,
  map: MapDefinition = DEFAULT_MAP
): ActorState {
  const roster = BOT_ROSTERS[team];
  const idx = ((slotIndex % roster.length) + roster.length) % roster.length;
  const entry = roster[idx];
  const cls = ARMOR_CLASSES[entry.armorClass];
  const spawns = map.bases[team].spawns;
  const spawn = spawns[(idx + spawnOffset) % spawns.length];
  const groundY = map.getHeight(spawn.x, spawn.z);

  let idNum = idx + 1;
  let id = `${team}_bot_${idNum}`;
  if (existingIds) {
    while (existingIds.has(id)) {
      idNum += 1;
      id = `${team}_bot_${idNum}`;
    }
  }

  const maxEnergy = getActorMaxEnergy(cls.id, entry.pack);

  return {
    id,
    name: entry.name,
    team,
    controller: 'bot',
    isPlayer: false,
    role: entry.role,
    armorClass: cls.id,
    pack: entry.pack,
    packActive: false,
    packCooldown: 0,
    maxEnergy,
    beltGrenades: cls.maxBeltGrenades,
    beltGrenadeCooldown: 0,
    repairKits: REPAIR_KIT.MAX_KITS,
    repairKitTimer: 0,
    mines: getActorMaxMines(entry.pack),
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    vehicleId: null,
    vehicleSeat: -1,
    loadoutSlots: [...cls.defaultWeapons],
    pos: { x: spawn.x, y: Math.max(spawn.y, groundY), z: spawn.z },
    vel: { x: 0, y: 0, z: 0 },
    yaw: team === 'crimson_talon' ? 0 : Math.PI,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    jumpBufferTimer: 0,
    coyoteTimer: 0,
    skiPulseTimer: 0,
    skiChainTimer: 0,
    skiChain: 0,
    energy: maxEnergy,
    jetRechargeTimer: 0,
    health: cls.maxHealth,
    maxHealth: cls.maxHealth,
    alive: true,
    respawnTimer: 0,
    weapon: cls.defaultWeapons[0],
    weaponCooldown: 0,
    chaingunSpin: 0,
    chaingunBloom: 0,
    ammo: createDefaultAmmo(entry.pack),
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: idx * 1.3,
    botWaypointIndex: 0,
    score: 0,
    flagCaps: 0,
    flagReturns: 0,
    bluePlates: 0,
    midairHits: 0,
    genKills: 0,
    topSpeedMs: 0,
    lastAttackerId: null,
    lastAttackerWeapon: null,
    lastAttackerDistM: 0,
  };
}

export function createTeamBots(map: MapDefinition = DEFAULT_MAP): ActorState[] {
  const bots: ActorState[] = [];
  for (let i = 0; i < 4; i++) {
    bots.push(createSingleBot('crimson_talon', i, undefined, 1, map));
  }
  for (let i = 0; i < 5; i++) {
    bots.push(createSingleBot('azure_spire', i, undefined, 0, map));
  }
  return bots;
}

export type BaseZone = 'outside' | 'gen_room' | 'armory_west' | 'armory_east';

const defaultColliderCache = new WeakMap<MapDefinition, WorldColliders>();

function getDefaultMapColliders(map: MapDefinition): WorldColliders {
  let col = defaultColliderCache.get(map);
  if (!col) {
    col = map.createColliders();
    defaultColliderCache.set(map, col);
  }
  return col;
}

interface BotNavMemory {
  lastX: number;
  lastZ: number;
  sampleTimer: number;
  evadeTimer: number;
  evadeSign: number;
  lastTargetId: string | null;
  targetAcquireTimer: number;
  targetLostTimer: number;
}

const botNavMemoryMap = new WeakMap<ActorState, BotNavMemory>();

function getBotNavMemory(bot: ActorState): BotNavMemory {
  let mem = botNavMemoryMap.get(bot);
  if (!mem) {
    mem = {
      lastX: bot.pos.x,
      lastZ: bot.pos.z,
      sampleTimer: 0,
      evadeTimer: 0,
      evadeSign: (bot.id.charCodeAt(bot.id.length - 1) || 0) % 2 === 0 ? 1 : -1,
      lastTargetId: null,
      targetAcquireTimer: 0,
      targetLostTimer: 0,
    };
    botNavMemoryMap.set(bot, mem);
  }
  return mem;
}

export function classifyBaseZone(pos: Vec3, team: Team, map: MapDefinition): BaseZone {
  const tSign = team === 'crimson_talon' ? 1 : -1;
  const baseZ = map.bases[team].center.z;
  const localZ = (pos.z - baseZ) * tSign;
  if (
    localZ > BASE_GEOMETRY.BUNKER_Z_START &&
    localZ < BASE_GEOMETRY.BUNKER_Z_END &&
    Math.abs(pos.x) < 17.6 &&
    pos.y < map.basePlateauHeight + BASE_GEOMETRY.BUNKER_CEILING_HEIGHT - 0.15
  ) {
    if (pos.x < -9.1) return 'armory_west';
    if (pos.x > 9.1) return 'armory_east';
    return 'gen_room';
  }
  return 'outside';
}

function getBunkerMembership(
  pos: Vec3,
  map: MapDefinition
): { team: Team; zone: Exclude<BaseZone, 'outside'> } | null {
  const cZone = classifyBaseZone(pos, 'crimson_talon', map);
  if (cZone !== 'outside') return { team: 'crimson_talon', zone: cZone };
  const aZone = classifyBaseZone(pos, 'azure_spire', map);
  if (aZone !== 'outside') return { team: 'azure_spire', zone: aZone };
  return null;
}

/**
 * Bidirectional bunker/Skybridge waypoint router applied to ALL bot navigation objectives.
 * Handles bunker exits (Front/Rear Airlocks & friendly Force-Field portals), bunker entries
 * from any approach corner, interior armory partitions, and Skybridge ramp approaches.
 */
export function routeNavigationTarget(
  bot: ActorState,
  rawDest: Vec3,
  ownTeam: Team,
  map: MapDefinition
): { wp: Vec3; inside: boolean; insideBunker: boolean } {
  const botBunker = getBunkerMembership(bot.pos, map);
  const destBunker = getBunkerMembership(rawDest, map);
  const plateauY = map.basePlateauHeight;

  if (botBunker) {
    const tSign = botBunker.team === 'crimson_talon' ? 1 : -1;
    const baseZ = map.bases[botBunker.team].center.z;
    const botLocalZ = (bot.pos.z - baseZ) * tSign;
    const destLocalZ = (rawDest.z - baseZ) * tSign;

    // Navigating within the same base bunker
    if (destBunker && destBunker.team === botBunker.team) {
      if (botBunker.zone === destBunker.zone) {
        return { wp: rawDest, inside: true, insideBunker: true };
      }
      // Crossing between gen_room and armory_west/armory_east via partition doorway (z_local = 32)
      // Stay in the clear x = ±11.2 aisle in front of the solid Armory Inventory Station (x = ±13.2).
      if (Math.abs(botLocalZ - 32.0) > 2.6) {
        const aisleX =
          botBunker.zone === 'armory_west'
            ? -11.2
            : botBunker.zone === 'armory_east'
              ? 11.2
              : bot.pos.x;
        return {
          wp: { x: aisleX, y: plateauY, z: baseZ + tSign * 32.0 },
          inside: false,
          insideBunker: true,
        };
      }
      if (botBunker.zone !== 'gen_room' && destBunker.zone !== 'gen_room') {
        return {
          wp: { x: 0, y: plateauY, z: baseZ + tSign * 32.0 },
          inside: false,
          insideBunker: true,
        };
      }
      const targetX =
        destBunker.zone === 'armory_west'
          ? -11.2
          : destBunker.zone === 'armory_east'
            ? 11.2
            : botBunker.zone === 'armory_west'
              ? -5.8
              : 5.8;
      return {
        wp: { x: targetX, y: plateauY, z: baseZ + tSign * 32.0 },
        inside: false,
        insideBunker: true,
      };
    }

    // Exiting bunker toward an exterior destination
    if (botBunker.zone === 'armory_west' || botBunker.zone === 'armory_east') {
      const sideSign = botBunker.zone === 'armory_west' ? -1 : 1;
      // Friendly outer Force-Field portal (x = ±17.4, z_local = 32) if already in outer vestibule
      if (botBunker.team === ownTeam && rawDest.x * sideSign > 8 && bot.pos.x * sideSign > 15.2) {
        if (Math.abs(botLocalZ - 32.0) > 1.8) {
          return {
            wp: { x: sideSign * 15.9, y: plateauY, z: baseZ + tSign * 32.0 },
            inside: false,
            insideBunker: true,
          };
        }
        return {
          wp: { x: sideSign * 20.5, y: plateauY, z: baseZ + tSign * 32.0 },
          inside: false,
          insideBunker: true,
        };
      }
      // Step into clear interior aisle (x = ±11.2, clear of Inventory Station wings) then through partition doorway
      if (Math.abs(botLocalZ - 32.0) > 2.6) {
        return {
          wp: { x: sideSign * 11.2, y: plateauY, z: baseZ + tSign * 32.0 },
          inside: false,
          insideBunker: true,
        };
      }
      return {
        wp: { x: sideSign * 6.0, y: plateauY, z: baseZ + tSign * 32.0 },
        inside: false,
        insideBunker: true,
      };
    }

    // In gen_room exiting to exterior: Rear Airlock if destination is behind bunker, else Front Airlock
    if (destLocalZ > 43.0) {
      if (Math.abs(bot.pos.x) > 1.8 && botLocalZ < 41.2) {
        return {
          wp: { x: 0, y: plateauY, z: baseZ + tSign * 39.5 },
          inside: false,
          insideBunker: true,
        };
      }
      return {
        wp: { x: 0, y: plateauY, z: baseZ + tSign * 45.5 },
        inside: false,
        insideBunker: true,
      };
    }

    const airlockX =
      rawDest.x < -2.0 ? -6.0 : rawDest.x > 2.0 ? 6.0 : bot.pos.x < 0 ? -6.0 : 6.0;
    if (Math.abs(bot.pos.x - airlockX) > 2.2) {
      return {
        wp: { x: airlockX, y: plateauY, z: baseZ + tSign * 25.2 },
        inside: false,
        insideBunker: true,
      };
    }
    return {
      wp: { x: airlockX, y: plateauY, z: baseZ + tSign * 17.5 },
      inside: false,
      insideBunker: true,
    };
  }

  // Bot is outside; check if destination is inside either base bunker
  if (destBunker) {
    const targetTeam = destBunker.team;
    const tSign = targetTeam === 'crimson_talon' ? 1 : -1;
    const baseZ = map.bases[targetTeam].center.z;
    const botLocalZ = (bot.pos.z - baseZ) * tSign;

    // Friendly side Force-Field portal entry when entering own Armory from that flank
    if (
      targetTeam === ownTeam &&
      (destBunker.zone === 'armory_west' || destBunker.zone === 'armory_east')
    ) {
      const sideSign = destBunker.zone === 'armory_west' ? -1 : 1;
      const portalOuter: Vec3 = {
        x: sideSign * 20.5,
        y: plateauY,
        z: baseZ + tSign * 32.0,
      };
      if (bot.pos.x * sideSign > 16.5 && botLocalZ > 22.0 && botLocalZ < 42.0) {
        if (Math.abs(botLocalZ - 32.0) > 2.4 || bot.pos.x * sideSign > 21.5) {
          return { wp: portalOuter, inside: false, insideBunker: false };
        }
        return {
          wp: { x: sideSign * 15.9, y: plateauY, z: baseZ + tSign * 28.6 },
          inside: false,
          insideBunker: false,
        };
      }
    }

    // Approaching from behind the bunker -> enter via Rear Airlock (x = 0, z_local = 45.5 -> 39.5)
    if (botLocalZ > 41.0) {
      if (Math.abs(bot.pos.x) > 2.0) {
        return {
          wp: { x: 0, y: plateauY, z: baseZ + tSign * 45.5 },
          inside: false,
          insideBunker: false,
        };
      }
      return {
        wp: { x: 0, y: plateauY, z: baseZ + tSign * 39.5 },
        inside: false,
        insideBunker: false,
      };
    }

    // Beside the outer bunker walls -> clear the front corner before turning toward the Front Airlock
    if (botLocalZ > 20.5 && Math.abs(bot.pos.x) >= 17.2) {
      const sideSign = bot.pos.x < 0 ? -1 : 1;
      return {
        wp: { x: sideSign * 20.5, y: plateauY, z: baseZ + tSign * 17.0 },
        inside: false,
        insideBunker: false,
      };
    }

    // Standard Front Airlock funnel (x = ±6.0, z_local = 18.0 -> 25.5)
    const airlockX = bot.pos.x < 0 ? -6.0 : 6.0;
    if (botLocalZ < 20.5 && Math.abs(bot.pos.x - airlockX) > 2.2) {
      return {
        wp: { x: airlockX, y: plateauY, z: baseZ + tSign * 18.0 },
        inside: false,
        insideBunker: false,
      };
    }
    return {
      wp: { x: airlockX, y: plateauY, z: baseZ + tSign * 25.5 },
      inside: false,
      insideBunker: false,
    };
  }

  // Both outside: Skybridge rim-to-rim elevated deck routing
  if (
    map.hasSkybridge &&
    rawDest.y >= 22.0 &&
    Math.abs(rawDest.x) < 10.0 &&
    Math.abs(rawDest.z) < 66.0
  ) {
    const zSide = bot.pos.z >= 0 ? 1 : -1;
    // Canyon floor / mid-chute bot: climb out via nearest carved flank ascent chute until on the high rim (y >= 20m)
    if (bot.pos.y < 20.0) {
      const xSide = bot.pos.x >= 0 ? 1 : -1;
      const chuteX = xSide * 225;
      const chuteZ = zSide * 115;
      return {
        wp: { x: chuteX, y: map.getHeight(chuteX, chuteZ), z: chuteZ },
        inside: false,
        insideBunker: false,
      };
    }
    // Rim bot outside bridge approach corridor: align onto rim abutment entry before crossing deck
    if (bot.pos.y >= 20.0 && Math.abs(bot.pos.z) >= 66.0 && Math.abs(bot.pos.x) > 8.5) {
      return {
        wp: { x: 0, y: 26.0, z: zSide * 86.0 },
        inside: false,
        insideBunker: false,
      };
    }
  }

  return { wp: rawDest, inside: true, insideBunker: false };
}

export function getCapperRoute(
  team: Team,
  flankSign: number,
  returning: boolean,
  map: MapDefinition = DEFAULT_MAP
): Vec3[] {
  const zSign = team === 'crimson_talon' ? 1 : -1;
  const enemyStand = map.bases[getEnemyTeam(team)].flagStand;
  const homeStand = map.bases[team].flagStand;

  if (map.botRoutes) {
    const useWest = returning ? flankSign > 0 : flankSign < 0;
    const basePts = useWest ? map.botRoutes.westCapper : map.botRoutes.eastCapper;
    const ordered = returning ? [...basePts].reverse() : basePts;
    const mapped: Vec3[] = ordered.map((pt) => {
      const wz = pt.z * zSign;
      return {
        x: pt.x,
        y: pt.y > 0 ? pt.y : map.getHeight(pt.x, wz),
        z: wz,
      };
    });
    if (!returning) {
      mapped.push({ x: 0, y: map.basePlateauHeight, z: enemyStand.z + zSign * 22 });
      mapped.push(enemyStand);
    } else {
      mapped.push({ x: 0, y: map.basePlateauHeight, z: homeStand.z - zSign * 22 });
      mapped.push(homeStand);
    }
    return mapped;
  }

  const xFlank = flankSign * 210;
  const midZ = Math.round(map.baseZ * 0.62);

  if (!returning) {
    return [
      { x: xFlank * 0.38, y: 0, z: zSign * midZ },
      { x: xFlank * 0.92, y: 6, z: 0 },
      { x: xFlank * 0.32, y: 0, z: -zSign * midZ },
      { x: 0, y: map.basePlateauHeight, z: enemyStand.z + zSign * 22 },
      enemyStand,
    ];
  }
  return [
    { x: -xFlank * 0.38, y: 0, z: -zSign * midZ },
    { x: -xFlank * 0.92, y: 6, z: 0 },
    { x: -xFlank * 0.32, y: 0, z: zSign * midZ },
    { x: 0, y: map.basePlateauHeight, z: homeStand.z - zSign * 22 },
    homeStand,
  ];
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function selectBotWeapon(
  bot: ActorState,
  dist: number,
  targetAirborne: boolean,
  attackingStructure = false,
  difficulty: BotDifficulty = 'veteran'
): WeaponId {
  const slots = bot.loadoutSlots ?? ARMOR_CLASSES[bot.armorClass ?? 'medium'].defaultWeapons;
  const laserMaxRange = difficulty === 'rookie' ? 115 : difficulty === 'veteran' ? 155 : 220;
  const laserMinEnergyFrac = difficulty === 'rookie' ? 0.90 : 0.72;
  const has = (w: WeaponId) => {
    if (!slots.includes(w) || w === 'targeter') return false;
    const wCfg = WEAPONS[w];
    if (wCfg.requiresPack && bot.pack !== wCfg.requiresPack) return false;
    if (w === 'laser') return bot.energy >= Math.max(wCfg.minEnergy ?? 12, bot.maxEnergy * laserMinEnergyFrac);
    if (isEnergyOnlyWeapon(w)) return bot.energy >= (wCfg.minEnergy ?? 4) + 2;
    return bot.ammo[w] > 0;
  };

  if (attackingStructure) {
    if (has('mortar') && dist > 22 && dist < 150) return 'mortar';
    if (has('grenade') && dist < 60) return 'grenade';
    if (has('plasma') && dist < 75) return 'plasma';
    if (has('discus')) return 'discus';
    if (has('blaster') && dist < 45) return 'blaster';
  }

  if (targetAirborne && dist < 24 && has('elf')) {
    return 'elf';
  }
  if (dist < 30 && has('blaster')) {
    return 'blaster';
  }
  if (has('laser') && dist > 80 && dist <= laserMaxRange) {
    return 'laser';
  }
  if (has('mortar') && !targetAirborne && dist > 35 && dist < 135) {
    return 'mortar';
  }
  if (has('plasma') && dist < 48) {
    return 'plasma';
  }
  if (targetAirborne && dist < 85 && has('chaingun') && bot.ammo.chaingun > 10) {
    return 'chaingun';
  }
  if (dist < 42 && !targetAirborne && has('grenade') && Math.sin(bot.botTimer * 2) > 0.5) {
    return 'grenade';
  }
  for (let i = 0; i < slots.length; i++) {
    if (has(slots[i])) return slots[i];
  }
  return slots[0];
}

/**
 * Predictive lead aiming accounting for target velocity and velocity inheritance.
 */
export function computeLeadAim(
  shooter: ActorState,
  target: ActorState,
  weapon: WeaponId,
  leadFactor = 0.85
): { yaw: number; pitch: number; dist: number } {
  const cfg = WEAPONS[weapon];
  const sx = shooter.pos.x;
  const sy = shooter.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16;
  const sz = shooter.pos.z;

  const tx = target.pos.x;
  const ty = target.pos.y + 1.1;
  const tz = target.pos.z;

  const dist = Math.hypot(tx - sx, ty - sy, tz - sz);
  const tHit =
    cfg.isHitscan || cfg.isContinuousBeam || cfg.muzzleSpeed <= 0
      ? 0
      : Math.min(2.2, dist / Math.max(1, cfg.muzzleSpeed));

  const gravScale = 0.75 + 0.25 * leadFactor;
  const leadX = tx + (target.vel.x - shooter.vel.x * cfg.inheritance) * tHit * leadFactor;
  const leadY =
    ty +
    (target.vel.y - shooter.vel.y * cfg.inheritance) * tHit * leadFactor +
    0.5 * cfg.gravity * tHit * tHit * gravScale;
  const leadZ = tz + (target.vel.z - shooter.vel.z * cfg.inheritance) * tHit * leadFactor;

  const dx = leadX - sx;
  const dy = leadY - sy;
  const dz = leadZ - sz;
  const horiz = Math.hypot(dx, dz) || 0.001;

  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.max(-1.25, Math.min(1.25, Math.atan2(dy, horiz)));
  return { yaw, pitch, dist };
}

export interface BotModeContext {
  modeState?: ModeRuntimeState;
  difficulty?: BotDifficulty;
  colliders?: WorldColliders;
  activeForceFields?: ActiveForceFields;
}

export function computeBotInput(
  bot: ActorState,
  actors: ActorState[],
  ctf: CtfState,
  dt: number,
  baseSystems?: BaseSystemsState,
  teamOrder?: TeamOrderState | null,
  deployables?: readonly DeployableState[],
  map: MapDefinition = DEFAULT_MAP,
  modeCtx?: BotModeContext,
  vehicles?: readonly VehicleState[]
): MoveInput {
  bot.botTimer += dt;
  const ownTeam = bot.team;
  const enemyTeam = getEnemyTeam(ownTeam);
  const ownFlag = ctf.flags[ownTeam];
  const enemyFlag = ctf.flags[enemyTeam];
  const isCarryingFlag = enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === bot.id;
  const zSign = ownTeam === 'crimson_talon' ? 1 : -1;
  const altitude = getAltitudeAboveTerrain(bot.pos, map);
  const activeMode = modeCtx?.modeState?.mode ?? 'ctf';
  const rabbitCarrierId = modeCtx?.modeState?.rabbitCarrierId ?? null;
  const difficulty: BotDifficulty = modeCtx?.difficulty ?? 'veteran';
  const diffTuning = getBotDifficultyTuning(difficulty);
  const colliders = modeCtx?.colliders ?? getDefaultMapColliders(map);
  const activeFF = modeCtx?.activeForceFields;
  const botEye: Vec3 = {
    x: bot.pos.x,
    y: bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16,
    z: bot.pos.z,
  };

  let navTarget: Vec3;
  let isPreciseObjective = false;
  let isElevatedStand = false;
  let escapeBurst = false;
  let packToggle = false;
  let throwGrenade = false;
  let passFlag = false;
  let useRepairKit = false;
  let dropMine = false;
  let repairTargetPos: Vec3 | null = null;
  let siegeTargetPos: Vec3 | null = null;
  let siegeStructureId: string | undefined;
  let flagPassAimTarget: Vec3 | null = null;

  // Use Field Repair Kit ([H]) when wounded below 45% HP
  if (bot.alive && bot.repairKits > 0 && bot.repairKitTimer <= 0 && bot.health < bot.maxHealth * 0.45) {
    useRepairKit = true;
  }

  const flankSign = bot.id.endsWith('1') || bot.id.endsWith('3') ? 1 : -1;
  const ownSys = baseSystems?.teams[ownTeam];
  const enemySys = baseSystems?.teams[enemyTeam];

  const getInventoryStationStandPoint = (pos: Vec3): Vec3 => ({
    x: pos.x + (pos.x < 0 ? 1.0 : -1.0),
    y: pos.y,
    z: pos.z,
  });
  const getGeneratorRepairStandPoint = (genPos: Vec3): Vec3 => ({
    x: genPos.x + flankSign * 3.8,
    y: genPos.y,
    z: genPos.z - zSign * 4.2,
  });
  const getTurretRepairStandPoint = (turPos: Vec3): Vec3 => {
    const dx = bot.pos.x - turPos.x;
    const dz = bot.pos.z - turPos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.1) {
      return { x: turPos.x + (dx / len) * 3.2, y: turPos.y, z: turPos.z + (dz / len) * 3.2 };
    }
    return { x: turPos.x + flankSign * 3.2, y: turPos.y, z: turPos.z - zSign * 3.2 };
  };

  // Check if home inventory terminal is powered and nearby when wounded or low ammo
  // Target the open front standing bay (+1.0m toward room interior) so bots step cleanly onto the pad.
  const homeTerminal = getInventoryStationStandPoint(map.bases[ownTeam].inventoryStations[0]);
  const distToHomePad = Math.hypot(homeTerminal.x - bot.pos.x, homeTerminal.z - bot.pos.z);
  const homePowered = Boolean(ownSys?.generator.online);
  const lowAmmo = !isEnergyOnlyWeapon(bot.loadoutSlots[0]) && bot.ammo[bot.loadoutSlots[0]] <= 2;

  // Bot Flag-Passing: pass enemy flag to nearby faster / healthier / requesting allied human
  if (activeMode === 'ctf' && isCarryingFlag) {
    const botSpeed = Math.hypot(bot.vel.x, bot.vel.z);
    const homeCenter = map.bases[ownTeam].center;
    for (let i = 0; i < actors.length; i++) {
      const ally = actors[i];
      if (!ally.alive || ally.id === bot.id || ally.team !== ownTeam || ally.controller !== 'human') {
        continue;
      }
      const dist = Math.hypot(
        ally.pos.x - bot.pos.x,
        ally.pos.y - bot.pos.y,
        ally.pos.z - bot.pos.z
      );
      if (dist > 30 || dist < 2.5) continue;

      const allySpeed = Math.hypot(ally.vel.x, ally.vel.z);
      const toHomeX = homeCenter.x - ally.pos.x;
      const toHomeZ = homeCenter.z - ally.pos.z;
      const toHomeLen = Math.hypot(toHomeX, toHomeZ) || 1;
      const movingHome = (ally.vel.x * toHomeX + ally.vel.z * toHomeZ) / toHomeLen > 4;
      const requestedPass =
        teamOrder != null &&
        (teamOrder.kind === 'retrieve_flag' || teamOrder.kind === 'escort_player') &&
        teamOrder.issuerId === ally.id;

      if (bot.health < bot.maxHealth * 0.35 || (allySpeed > botSpeed + 6 && movingHome) || requestedPass) {
        flagPassAimTarget = {
          x: ally.pos.x + ally.vel.x * 0.25,
          y: ally.pos.y + 1.4,
          z: ally.pos.z + ally.vel.z * 0.25,
        };
        passFlag = true;
        break;
      }
    }
  }

  // Route helper wrapping unified bidirectional bunker/Skybridge pathfinding
  const routeIntoBunker = (_targetTeam: Team, dest: Vec3): { wp: Vec3; inside: boolean } => {
    const r = routeNavigationTarget(bot, dest, ownTeam, map);
    return { wp: r.wp, inside: r.inside };
  };

  // Engineer defender prioritizes repairing damaged friendly Generator / Turrets / Indoor Terminals!
  let damagedOwnStructure: { navPos: Vec3; repairPos: Vec3; indoor: boolean } | null = null;
  if (bot.pack === 'repair' && ownSys && !isCarryingFlag && (bot.role === 'defender' || teamOrder?.kind === 'repair_gen')) {
    if (ownSys.generator.health < ownSys.generator.maxHealth * (teamOrder?.kind === 'repair_gen' ? 0.99 : 0.92)) {
      damagedOwnStructure = {
        navPos: getGeneratorRepairStandPoint(ownSys.generator.pos),
        repairPos: ownSys.generator.pos,
        indoor: true,
      };
    } else {
      const dmgTur = ownSys.turrets.find((t) => t.health < t.maxHealth * 0.85);
      if (dmgTur) {
        damagedOwnStructure = {
          navPos: getTurretRepairStandPoint(dmgTur.pos),
          repairPos: dmgTur.pos,
          indoor: Boolean(dmgTur.indoor),
        };
      } else {
        const dmgTerm = ownSys.terminals.find((tm) => tm.health < tm.maxHealth * 0.85);
        if (dmgTerm) {
          damagedOwnStructure = {
            navPos: getInventoryStationStandPoint(dmgTerm.pos),
            repairPos: dmgTerm.pos,
            indoor: true,
          };
        }
      }
    }
  }

  // Responsive Squad Orders from [V] Quick-Comms & [O] Command Circuit
  let orderTarget: Vec3 | null = null;
  let orderPrecise = false;
  if (teamOrder && !isCarryingFlag) {
    if (teamOrder.kind === 'defend_flag' && (bot.role === 'defender' || bot.role === 'chaser')) {
      const stand = map.bases[ownTeam].flagStand;
      const angle = bot.botTimer * 0.65 + (bot.id.charCodeAt(bot.id.length - 1) % 5);
      orderTarget = {
        x: stand.x + Math.cos(angle) * 18,
        y: stand.y,
        z: stand.z + Math.sin(angle) * 18,
      };
      orderPrecise = true;
    } else if (teamOrder.kind === 'repair_gen' && bot.pack === 'repair' && ownSys) {
      const routed = routeIntoBunker(ownTeam, getGeneratorRepairStandPoint(ownSys.generator.pos));
      orderTarget = routed.wp;
      orderPrecise = true;
      if (routed.inside && ownSys.generator.health < ownSys.generator.maxHealth) {
        repairTargetPos = ownSys.generator.pos;
      }
    } else if (teamOrder.kind === 'attack_gen' && (bot.role === 'raider' || bot.role === 'capper') && enemySys) {
      const gen = enemySys.generator.pos;
      const raidSpot: Vec3 = { x: flankSign * 3.8, y: gen.y, z: gen.z + zSign * 6.5 };
      const routed = routeIntoBunker(enemyTeam, raidSpot);
      orderTarget = routed.wp;
      if (routed.inside) {
        siegeTargetPos = { x: gen.x, y: gen.y + 2.0, z: gen.z };
        siegeStructureId = enemySys.generator.id;
      }
      orderPrecise = Math.hypot(orderTarget.x - bot.pos.x, orderTarget.z - bot.pos.z) < 55;
    } else if (teamOrder.kind === 'attack_base' && (bot.role === 'raider' || bot.role === 'capper')) {
      orderTarget = map.bases[enemyTeam].flagStand;
      orderPrecise = Math.hypot(orderTarget.x - bot.pos.x, orderTarget.z - bot.pos.z) < 48;
    } else if (teamOrder.kind === 'retrieve_flag' && (bot.role === 'chaser' || bot.role === 'capper')) {
      if (enemyFlag.status === 'DROPPED') {
        orderTarget = enemyFlag.pos;
        orderPrecise = true;
      } else if (ownFlag.status === 'DROPPED') {
        orderTarget = ownFlag.pos;
        orderPrecise = true;
      } else if (ownFlag.status === 'CARRIED') {
        orderTarget = ownFlag.pos;
        orderPrecise = false;
      }
    } else if (teamOrder.kind === 'escort_player' && (bot.role === 'chaser' || bot.role === 'defender')) {
      const issuer = actors.find((a) => a.id === teamOrder.issuerId && a.alive && a.team === ownTeam);
      if (issuer) {
        orderTarget = { x: issuer.pos.x + flankSign * 8, y: issuer.pos.y, z: issuer.pos.z - zSign * 6 };
        orderPrecise = Math.hypot(issuer.pos.x - bot.pos.x, issuer.pos.z - bot.pos.z) < 28;
      }
    } else if (teamOrder.kind === 'waypoint' && teamOrder.waypoint && (bot.role === 'raider' || bot.role === 'chaser')) {
      orderTarget = teamOrder.waypoint;
      orderPrecise = Math.hypot(orderTarget.x - bot.pos.x, orderTarget.z - bot.pos.z) < 40;
    }
  }

  if (orderTarget) {
    navTarget = orderTarget;
    isPreciseObjective = orderPrecise;
  } else if ((bot.health < bot.maxHealth * 0.34 || lowAmmo) && !isCarryingFlag && homePowered && distToHomePad < 260) {
    navTarget = routeIntoBunker(ownTeam, homeTerminal).wp;
    isPreciseObjective = true;
  } else if (damagedOwnStructure) {
    const routed = routeIntoBunker(ownTeam, damagedOwnStructure.navPos);
    navTarget = routed.wp;
    isPreciseObjective = true;
    if (routed.inside || !damagedOwnStructure.indoor) {
      repairTargetPos = damagedOwnStructure.repairPos;
    }
  } else if (isCarryingFlag) {
    const route = getCapperRoute(ownTeam, flankSign, true, map);
    if (bot.botWaypointIndex < 3 && bot.pos.z * zSign > 220) {
      bot.botWaypointIndex = 3;
    }

    const idx = Math.min(bot.botWaypointIndex, route.length - 1);
    const wp = route[idx];
    const advanceRadius = idx === route.length - 2 ? 9.5 : 68;
    const lowEnough = idx !== route.length - 2 || altitude < 14;
    if (lowEnough && Math.hypot(wp.x - bot.pos.x, wp.z - bot.pos.z) < advanceRadius && idx < route.length - 1) {
      bot.botWaypointIndex = idx + 1;
    }

    const activeIdx = Math.min(bot.botWaypointIndex, route.length - 1);
    const distFromEnemyBase = Math.hypot(
      bot.pos.x - map.bases[enemyTeam].center.x,
      bot.pos.z - map.bases[enemyTeam].center.z
    );
    if (activeIdx === 0 && distFromEnemyBase < 75) {
      escapeBurst = true;
    }

    if (activeIdx === route.length - 1 && ownFlag.status === 'DROPPED') {
      const dropDist = Math.hypot(ownFlag.pos.x - bot.pos.x, ownFlag.pos.z - bot.pos.z);
      if (dropDist < 120) {
        navTarget = ownFlag.pos;
        isPreciseObjective = true;
      } else {
        navTarget = route[activeIdx];
        isPreciseObjective = true;
        isElevatedStand = true;
      }
    } else if (activeIdx === route.length - 1 && ownFlag.status === 'CARRIED') {
      const base = map.bases[ownTeam].center;
      const angle = bot.botTimer * 0.7;
      navTarget = {
        x: base.x + Math.cos(angle) * 24,
        y: base.y + 1,
        z: base.z - zSign * 18 + Math.sin(angle) * 12,
      };
      isPreciseObjective = true;
    } else {
      navTarget = route[activeIdx];
      const distToActiveWp = Math.hypot(navTarget.x - bot.pos.x, navTarget.z - bot.pos.z);
      isPreciseObjective = activeIdx === route.length - 1 || (activeIdx === route.length - 2 && distToActiveWp < 65);
      isElevatedStand = activeIdx === route.length - 1;
    }
  } else if (ownFlag.status === 'DROPPED' && (bot.role === 'defender' || bot.role === 'chaser')) {
    navTarget = ownFlag.pos;
    isPreciseObjective = true;
  } else if (ownFlag.status === 'CARRIED' && bot.role === 'chaser') {
    navTarget = ownFlag.pos;
    isPreciseObjective = Math.hypot(ownFlag.pos.x - bot.pos.x, ownFlag.pos.z - bot.pos.z) < 40;
  } else if (bot.role === 'capper') {
    if (enemyFlag.status === 'DROPPED') {
      navTarget = enemyFlag.pos;
      isPreciseObjective = true;
    } else if (enemyFlag.status === 'AT_BASE') {
      const route = getCapperRoute(ownTeam, flankSign, false, map);
      const idx = Math.min(bot.botWaypointIndex, route.length - 1);
      const wp = route[idx];
      const advanceRadius = idx === route.length - 2 ? 9.5 : 68;
      const lowEnough = idx !== route.length - 2 || altitude < 14;
      if (lowEnough && Math.hypot(wp.x - bot.pos.x, wp.z - bot.pos.z) < advanceRadius && idx < route.length - 1) {
        bot.botWaypointIndex = idx + 1;
      }
      const activeIdx = Math.min(bot.botWaypointIndex, route.length - 1);
      navTarget = route[activeIdx];
      const distToActiveWp = Math.hypot(navTarget.x - bot.pos.x, navTarget.z - bot.pos.z);
      isPreciseObjective = activeIdx === route.length - 1 || (activeIdx === route.length - 2 && distToActiveWp < 65);
      isElevatedStand = activeIdx === route.length - 1;
    } else {
      navTarget = enemyFlag.pos;
    }
  } else if (bot.role === 'raider') {
    if (enemySys && enemySys.generator.online) {
      const gen = enemySys.generator.pos;
      const raidSpot: Vec3 = { x: flankSign * 3.8, y: gen.y, z: gen.z + zSign * 6.5 };
      const routed = routeIntoBunker(enemyTeam, raidSpot);
      navTarget = routed.wp;
      if (routed.inside) {
        siegeTargetPos = { x: gen.x, y: gen.y + 2.0, z: gen.z };
        siegeStructureId = enemySys.generator.id;
      }
      isPreciseObjective = Math.hypot(navTarget.x - bot.pos.x, navTarget.z - bot.pos.z) < 55;
    } else {
      const stand = map.bases[ownTeam].flagStand;
      navTarget = { x: stand.x + 8, y: stand.y, z: stand.z - zSign * 14 };
      isPreciseObjective = true;
    }
  } else if (bot.role === 'defender') {
    const base = map.bases[ownTeam].center;
    const angle = bot.botTimer * 0.45 + (bot.id.endsWith('4') ? Math.PI : 0);
    navTarget = {
      x: base.x + Math.cos(angle) * 38,
      y: base.y + 1,
      z: base.z + Math.sin(angle) * 38,
    };
  } else {
    const angle = bot.botTimer * 0.35;
    navTarget = {
      x: Math.cos(angle) * 190,
      y: 16,
      z: Math.sin(angle) * 140,
    };
  }

  // Defenders periodically mine their home flag stand when patrolling nearby
  if (activeMode === 'ctf' && bot.role === 'defender' && bot.mines > 0 && bot.mineCooldown <= 0 && !isCarryingFlag) {
    const stand = map.bases[ownTeam].flagStand;
    const dStand = Math.hypot(bot.pos.x - stand.x, bot.pos.z - stand.z);
    if (dStand < 14 && Math.sin(bot.botTimer * 0.8) > 0.94) {
      dropMine = true;
    }
  }

  // Engage occupied enemy vehicles as priority combat targets only with clear LOS
  if (!siegeTargetPos && vehicles && vehicles.length > 0) {
    let bestVehDist = 165;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.active || v.team === ownTeam) continue;
      if (!v.pilotId && v.passengerIds.every((p) => p === null)) continue;
      const d = Math.hypot(v.pos.x - bot.pos.x, v.pos.y - bot.pos.y, v.pos.z - bot.pos.z);
      if (d < bestVehDist && hasLineOfSightSegment(botEye, v.pos, colliders, map, bot.team, activeFF)) {
        bestVehDist = d;
        const tLead = Math.min(1.1, d / 95);
        siegeTargetPos = {
          x: v.pos.x + v.vel.x * tLead * 0.65,
          y: v.pos.y + v.vel.y * tLead * 0.45,
          z: v.pos.z + v.vel.z * tLead * 0.65,
        };
      }
    }
  }

  // Raiders target nearby enemy deployables blocking approach only with clear LOS
  if (!siegeTargetPos && deployables && (bot.role === 'raider' || bot.role === 'chaser')) {
    for (let i = 0; i < deployables.length; i++) {
      const dep = deployables[i];
      if (!dep.active || dep.team === ownTeam) continue;
      const d = Math.hypot(dep.pos.x - bot.pos.x, dep.pos.y - bot.pos.y, dep.pos.z - bot.pos.z);
      const depAim: Vec3 = { x: dep.pos.x, y: dep.pos.y + 0.9, z: dep.pos.z };
      if (d < 65 && hasLineOfSightSegment(botEye, depAim, colliders, map, bot.team, activeFF, dep.id)) {
        siegeTargetPos = depAim;
        siegeStructureId = dep.id;
        break;
      }
    }
  }

  // Mode-aware objectives for Rabbit, Capture & Hold, Defend & Destroy, and Deathmatch
  if (activeMode === 'rabbit' && modeCtx?.modeState) {
    const rabbitFlag = ctf.flags.crimson_talon;
    if (rabbitCarrierId === bot.id) {
      const ang = bot.botTimer * 0.35 + (bot.id.charCodeAt(0) % 7);
      navTarget = {
        x: Math.cos(ang) * 235,
        y: map.getHeight(Math.cos(ang) * 235, Math.sin(ang) * 235),
        z: Math.sin(ang) * 235,
      };
      isPreciseObjective = false;
      isElevatedStand = false;
    } else if (rabbitCarrierId) {
      const carrier = actors.find((a) => a.id === rabbitCarrierId && a.alive);
      navTarget = carrier ? carrier.pos : rabbitFlag.pos;
      isPreciseObjective = false;
      isElevatedStand = false;
    } else {
      navTarget = rabbitFlag.pos;
      isPreciseObjective = true;
      isElevatedStand = false;
    }
  } else if (activeMode === 'cnh' && modeCtx?.modeState && modeCtx.modeState.controlPoints.length > 0) {
    const cps = modeCtx.modeState.controlPoints;
    const hash = bot.id.charCodeAt(bot.id.length - 1) || 0;
    const targetCp =
      cps.find((cp, idx) => cp.owner !== ownTeam && (idx + hash) % cps.length === 0) ??
      cps.find((cp) => cp.owner !== ownTeam) ??
      cps[hash % cps.length];
    navTarget = targetCp.pos;
    isPreciseObjective = Math.hypot(targetCp.pos.x - bot.pos.x, targetCp.pos.z - bot.pos.z) < 28;
    isElevatedStand = targetCp.pos.y > map.getHeight(targetCp.pos.x, targetCp.pos.z) + 2;
  } else if (activeMode === 'dnd' && baseSystems) {
    if (bot.role === 'defender' && ownSys && (!ownSys.generator.online || ownSys.generator.health < ownSys.generator.maxHealth * 0.75)) {
      const routed = routeIntoBunker(ownTeam, getGeneratorRepairStandPoint(ownSys.generator.pos));
      navTarget = routed.wp;
      if (routed.inside) {
        repairTargetPos = ownSys.generator.pos;
      }
      isPreciseObjective = true;
    } else if (enemySys) {
      if (enemySys.generator.online) {
        const gen = enemySys.generator.pos;
        const raidSpot: Vec3 = { x: flankSign * 3.8, y: gen.y, z: gen.z + zSign * 6.5 };
        const routed = routeIntoBunker(enemyTeam, raidSpot);
        navTarget = routed.wp;
        if (routed.inside) {
          siegeTargetPos = { x: gen.x, y: gen.y + 2.0, z: gen.z };
          siegeStructureId = enemySys.generator.id;
        }
        isPreciseObjective = Math.hypot(navTarget.x - bot.pos.x, navTarget.z - bot.pos.z) < 55;
      } else {
        const liveTur = enemySys.turrets.find((t) => t.online);
        const targetStruct = enemySys.radar.online
          ? enemySys.radar.pos
          : liveTur?.pos ?? enemySys.generator.pos;
        siegeStructureId = enemySys.radar.online
          ? enemySys.radar.id
          : liveTur?.id ?? enemySys.generator.id;
        navTarget = targetStruct;
        siegeTargetPos = { x: targetStruct.x, y: targetStruct.y + 1.4, z: targetStruct.z };
        isPreciseObjective = false;
      }
    }
  } else if (activeMode === 'dm') {
    let nearestOpp: ActorState | null = null;
    let nearestD = Infinity;
    for (let i = 0; i < actors.length; i++) {
      const o = actors[i];
      if (!o.alive || o.id === bot.id) continue;
      const d = Math.hypot(o.pos.x - bot.pos.x, o.pos.z - bot.pos.z);
      if (d < nearestD) {
        nearestD = d;
        nearestOpp = o;
      }
    }
    if (nearestOpp) {
      navTarget = nearestOpp.pos;
      isPreciseObjective = false;
      isElevatedStand = false;
    }
  }

  // Find combat target within engagement range WITH strict wall/ramp/terrain LOS gating
  let bestTarget: ActorState | null = null;
  let bestScore = Infinity;
  let nearestOccludedEnemy: ActorState | null = null;
  let nearestOccludedDist = 75;
  const laserCap = difficulty === 'rookie' ? 115 : difficulty === 'veteran' ? 155 : 210;
  const maxEngageRange = bot.loadoutSlots.includes('laser')
    ? laserCap
    : 135 * diffTuning.engageRangeScale;
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || !areActorsHostile(bot, other, activeMode, rabbitCarrierId)) continue;
    const d = Math.hypot(
      other.pos.x - bot.pos.x,
      other.pos.y - bot.pos.y,
      other.pos.z - bot.pos.z
    );
    if (d > maxEngageRange) continue;
    const isCarrier = ownFlag.status === 'CARRIED' && ownFlag.carrierId === other.id;
    const score = isCarrier ? d * 0.45 : d;
    if (score >= bestScore && (bestTarget !== null || d >= nearestOccludedDist)) continue;
    const chestPt: Vec3 = { x: other.pos.x, y: other.pos.y + 1.05, z: other.pos.z };
    const headPt: Vec3 = { x: other.pos.x, y: other.pos.y + 1.65, z: other.pos.z };
    const hasLos =
      hasLineOfSightSegment(botEye, chestPt, colliders, map, bot.team, activeFF) ||
      hasLineOfSightSegment(botEye, headPt, colliders, map, bot.team, activeFF);
    if (!hasLos) {
      if (d < nearestOccludedDist) {
        nearestOccludedDist = d;
        nearestOccludedEnemy = other;
      }
      continue;
    }
    if (score < bestScore) {
      bestScore = score;
      bestTarget = other;
    }
  }

  // Track per-bot target acquisition / reaction delay (STARCREST-172)
  const navMem = getBotNavMemory(bot);
  if (!bot.alive) {
    navMem.lastTargetId = null;
    navMem.targetAcquireTimer = 0;
    navMem.targetLostTimer = 0;
  } else if (bestTarget) {
    if (navMem.lastTargetId !== bestTarget.id) {
      navMem.lastTargetId = bestTarget.id;
      navMem.targetAcquireTimer = 0;
    }
    navMem.targetLostTimer = 0;
    navMem.targetAcquireTimer += dt;
  } else {
    navMem.targetLostTimer += dt;
    if (navMem.targetLostTimer > 0.6) {
      navMem.lastTargetId = null;
      navMem.targetAcquireTimer = 0;
    }
  }

  // If no direct-LOS target and pursuing close-quarters occluded enemy (DM or idle defender/chaser),
  // steer around the wall/airlock toward them rather than firing into solid concrete.
  if (
    !bestTarget &&
    nearestOccludedEnemy &&
    !isCarryingFlag &&
    !orderTarget &&
    !repairTargetPos &&
    (activeMode === 'dm' ||
      ((bot.role === 'chaser' || bot.role === 'defender') &&
        ownFlag.status === 'AT_BASE' &&
        nearestOccludedDist < 48))
  ) {
    navTarget = nearestOccludedEnemy.pos;
    isPreciseObjective = true;
  }

  // Apply unified bidirectional bunker exit/entry & Skybridge ramp pathfinding to ALL objectives
  const routedNav = routeNavigationTarget(bot, navTarget, ownTeam, map);
  navTarget = routedNav.wp;
  const botInsideBunker = routedNav.insideBunker;
  if (botInsideBunker || !routedNav.inside) {
    isPreciseObjective = true;
  }

  // Desired travel vector & velocity-compensated steering
  const moveDx = navTarget.x - bot.pos.x;
  const moveDz = navTarget.z - bot.pos.z;
  const moveDist = Math.hypot(moveDx, moveDz);
  const dirX = moveDist > 0.05 ? moveDx / moveDist : 0;
  const dirZ = moveDist > 0.05 ? moveDz / moveDist : 0;

  const horizSpeed = Math.hypot(bot.vel.x, bot.vel.z);
  const alongSpeed = bot.vel.x * dirX + bot.vel.z * dirZ;
  const perpVx = bot.vel.x - alongSpeed * dirX;
  const perpVz = bot.vel.z - alongSpeed * dirZ;
  const perpSpeed = Math.hypot(perpVx, perpVz);

  let steerX = dirX;
  let steerZ = dirZ;
  if (moveDist > 0.5) {
    if (isPreciseObjective) {
      const desiredSpeed =
        botInsideBunker
          ? 12
          : moveDist > 42
            ? 46
            : moveDist > 16
              ? 15 + (moveDist - 16) * 1.1
              : 14;
      const errX = dirX * desiredSpeed - bot.vel.x * 1.2;
      const errZ = dirZ * desiredSpeed - bot.vel.z * 1.2;
      const errLen = Math.hypot(errX, errZ);
      if (errLen > 0.5) {
        steerX = errX / errLen;
        steerZ = errZ / errLen;
      }
    } else {
      const blendX = dirX * 56 - perpVx * 1.35;
      const blendZ = dirZ * 56 - perpVz * 1.35;
      const blendLen = Math.hypot(blendX, blendZ);
      if (blendLen > 0.5) {
        steerX = blendX / blendLen;
        steerZ = blendZ / blendLen;
      }
    }
  }

  // Exterior 7-ray horizontal obstacle-avoidance whiskers (around bunker walls, towers, piers)
  if (!botInsideBunker && moveDist > 3.0) {
    const feelDist = Math.min(moveDist - 0.8, 14.0);
    if (feelDist > 2.2) {
      const waist: Vec3 = { x: bot.pos.x, y: bot.pos.y + 1.05, z: bot.pos.z };
      const testWhisker = (wx: number, wz: number): number => {
        const endPt: Vec3 = { x: waist.x + wx * feelDist, y: waist.y, z: waist.z + wz * feelDist };
        const hit = segmentSolidHit(waist, endPt, colliders, bot.team, activeFF);
        return hit ? hit.t : 1.0;
      };
      const centerT = testWhisker(steerX, steerZ);
      if (centerT < 0.98) {
        const offsetsDeg = [32, -32, 68, -68, 105, -105];
        let bestScoreW = -Infinity;
        let bestWx = steerX;
        let bestWz = steerZ;
        for (let oi = 0; oi < offsetsDeg.length; oi++) {
          const rad = (offsetsDeg[oi] * Math.PI) / 180;
          const c = Math.cos(rad);
          const s = Math.sin(rad);
          const wx = steerX * c - steerZ * s;
          const wz = steerX * s + steerZ * c;
          const tClear = testWhisker(wx, wz);
          const goalBias = (wx * dirX + wz * dirZ) * 0.35;
          const wScore = tClear + goalBias;
          if (wScore > bestScoreW) {
            bestScoreW = wScore;
            bestWx = wx;
            bestWz = wz;
          }
        }
        const bx = steerX * 0.2 + bestWx * 0.8;
        const bz = steerZ * 0.2 + bestWz * 0.8;
        const bLen = Math.hypot(bx, bz) || 1;
        steerX = bx / bLen;
        steerZ = bz / bLen;
      }
    }
  }

  // Progress-based lateral unstick recovery (replaces blind upward ceiling-slam jetting)
  navMem.sampleTimer += dt;
  if (navMem.evadeTimer > 0) {
    navMem.evadeTimer = Math.max(0, navMem.evadeTimer - dt);
  }
  if (navMem.sampleTimer >= 0.75) {
    const progressed = Math.hypot(bot.pos.x - navMem.lastX, bot.pos.z - navMem.lastZ);
    navMem.lastX = bot.pos.x;
    navMem.lastZ = bot.pos.z;
    navMem.sampleTimer = 0;
    if (moveDist > 5.0 && progressed < 1.1) {
      navMem.evadeTimer = 0.95;
      navMem.evadeSign = -navMem.evadeSign;
    }
  }
  const evadingObstacle = navMem.evadeTimer > 0 && moveDist > 3.0;
  if (evadingObstacle) {
    const sideX = -dirZ * navMem.evadeSign;
    const sideZ = dirX * navMem.evadeSign;
    const ex = steerX * 0.25 + sideX * 0.75;
    const ez = steerZ * 0.25 + sideZ * 0.75;
    const eLen = Math.hypot(ex, ez) || 1;
    steerX = ex / eLen;
    steerZ = ez / eLen;
  }

  const steerYaw = Math.atan2(-steerX, -steerZ);

  const hasMuzzleClearance = (aimYaw: number, aimPitch: number, targetDist: number, weapon: WeaponId): boolean => {
    const cosP = Math.cos(aimPitch);
    const dx = -Math.sin(aimYaw) * cosP;
    const dy = Math.sin(aimPitch);
    const dz = -Math.cos(aimYaw) * cosP;
    const maxClear = WEAPONS[weapon].splashRadius > 0 ? 11.0 : 5.5;
    const clearDist = Math.min(Math.max(1.5, targetDist - 1.4), maxClear);
    const endPt: Vec3 = {
      x: botEye.x + dx * clearDist,
      y: botEye.y + dy * clearDist,
      z: botEye.z + dz * clearDist,
    };
    return hasLineOfSightSegment(botEye, endPt, colliders, map, bot.team, activeFF);
  };

  let desiredYaw = steerYaw;
  let desiredPitch = 0;
  let shouldFire = false;

  if (flagPassAimTarget) {
    const px = flagPassAimTarget.x - bot.pos.x;
    const py = flagPassAimTarget.y - (bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT);
    const pz = flagPassAimTarget.z - bot.pos.z;
    desiredYaw = Math.atan2(-px, -pz);
    desiredPitch = Math.max(-0.5, Math.min(0.65, Math.atan2(py, Math.hypot(px, pz) || 0.1) + 0.15));
  } else if (repairTargetPos && moveDist < 15) {
    const rx = repairTargetPos.x - bot.pos.x;
    const ry = repairTargetPos.y + 1.5 - (bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT);
    const rz = repairTargetPos.z - bot.pos.z;
    desiredYaw = Math.atan2(-rx, -rz);
    desiredPitch = Math.max(-1.0, Math.min(1.0, Math.atan2(ry, Math.hypot(rx, rz) || 0.1)));
    if (!bot.packActive && bot.energy > 12) {
      packToggle = true;
    }
  } else {
    if (bot.pack === 'repair' && bot.packActive && bot.health >= bot.maxHealth * 0.92) {
      packToggle = true;
    }

    if (bestTarget) {
      const targetAlt = getAltitudeAboveTerrain(bestTarget.pos, map);
      const dist = Math.hypot(
        bestTarget.pos.x - bot.pos.x,
        bestTarget.pos.y - bot.pos.y,
        bestTarget.pos.z - bot.pos.z
      );
      bot.weapon = selectBotWeapon(bot, dist, !bestTarget.grounded || targetAlt > 3.5, false, difficulty);
      const lead = computeLeadAim(bot, bestTarget, bot.weapon, diffTuning.leadFactor);

      // Independent dual-frequency Lissajous yaw + pitch aim wander (avoids rhythmic 0.000 bullseye sweeps)
      let idHash = 0;
      for (let hi = 0; hi < bot.id.length; hi++) {
        idHash = (idHash * 31 + bot.id.charCodeAt(hi)) | 0;
      }
      const s1 = (Math.abs(idHash) % 628) * 0.01;
      const s2 = (Math.abs(idHash * 7 + 13) % 628) * 0.01;
      const s3 = (Math.abs(idHash * 17 + 29) % 628) * 0.01;
      const jitter =
        diffTuning.aimJitterRad * (bot.weapon === 'laser' && difficulty !== 'ace' ? 1.25 : 1.0);
      const t = bot.botTimer;
      const yawSway = jitter * (0.65 * Math.sin(2.9 * t + s1) + 0.35 * Math.cos(5.3 * t + s2));
      const pitchSway =
        jitter * 0.72 * (0.65 * Math.cos(2.3 * t + s3) + 0.35 * Math.sin(4.7 * t + s1));
      desiredYaw = lead.yaw + yawSway;
      desiredPitch = Math.max(-1.25, Math.min(1.25, lead.pitch + pitchSway));

      const yawErr = Math.abs(wrapAngle(desiredYaw - bot.yaw));
      const baseWeaponRange =
        bot.weapon === 'mortar'
          ? 140
          : bot.weapon === 'elf'
            ? 27
            : bot.weapon === 'blaster'
              ? 55
              : bot.weapon === 'grenade'
                ? 68
                : bot.weapon === 'chaingun'
                  ? 92
                  : 112;
      const maxRange =
        bot.weapon === 'laser' ? laserCap : baseWeaponRange * diffTuning.engageRangeScale;
      const targetAcquired = navMem.targetAcquireTimer >= diffTuning.reactionDelaySec;
      if (targetAcquired && dist < maxRange && yawErr < 0.24) {
        const clearShot = hasMuzzleClearance(bot.yaw, bot.pitch, dist, bot.weapon);
        if (clearShot) {
          const isBurstWeapon =
            bot.weapon === 'chaingun' || bot.weapon === 'elf' || bot.weapon === 'blaster';
          const burstPhase = (s1 / (Math.PI * 2)) % 1;
          const burstGate =
            !isBurstWeapon || (bot.botTimer * 0.7 + burstPhase) % 1 < diffTuning.burstDuty;
          shouldFire = burstGate;
        }
      }

      if (bot.pack === 'shield') {
        const shieldHpFrac = difficulty === 'rookie' ? 0.55 : 0.85;
        const shouldShield = dist < 75 && bot.health < bot.maxHealth * shieldHpFrac && bot.energy > 35;
        if (shouldShield && !bot.packActive) packToggle = true;
        else if (!shouldShield && bot.packActive && bot.energy < 20) packToggle = true;
      }

      const isEnemyCarrier = ownFlag.status === 'CARRIED' && ownFlag.carrierId === bestTarget.id;
      if (
        difficulty !== 'rookie' &&
        isEnemyCarrier &&
        dist < 34 &&
        bot.beltGrenades > 0 &&
        bot.beltGrenadeCooldown <= 0 &&
        yawErr < 0.3
      ) {
        throwGrenade = true;
      }
    } else if (siegeTargetPos) {
      const sDist = Math.hypot(
        siegeTargetPos.x - bot.pos.x,
        siegeTargetPos.y - bot.pos.y,
        siegeTargetPos.z - bot.pos.z
      );
      if (sDist < 135) {
        bot.weapon = selectBotWeapon(bot, sDist, false, true, difficulty);
        const cfg = WEAPONS[bot.weapon];
        const tHit = cfg.muzzleSpeed > 0 ? Math.min(2.4, sDist / Math.max(1, cfg.muzzleSpeed)) : 0;
        const dx = siegeTargetPos.x - bot.pos.x;
        const dy = siegeTargetPos.y - (bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT) + 0.5 * cfg.gravity * tHit * tHit;
        const dz = siegeTargetPos.z - bot.pos.z;
        desiredYaw = Math.atan2(-dx, -dz);
        desiredPitch = Math.max(-0.9, Math.min(0.9, Math.atan2(dy, Math.hypot(dx, dz) || 0.1)));

        const hasDirectLos = hasLineOfSightSegment(botEye, siegeTargetPos, colliders, map, bot.team, activeFF, siegeStructureId);
        let canIndirectMortar = false;
        if (!hasDirectLos && bot.weapon === 'mortar' && !botInsideBunker && sDist >= 32 && sDist <= 135) {
          const cosP = Math.cos(desiredPitch);
          const launchEnd: Vec3 = {
            x: botEye.x + -Math.sin(desiredYaw) * cosP * 12.0,
            y: botEye.y + Math.sin(desiredPitch) * 12.0,
            z: botEye.z + -Math.cos(desiredYaw) * cosP * 12.0,
          };
          canIndirectMortar = hasLineOfSightSegment(botEye, launchEnd, colliders, map, bot.team, activeFF);
        }

        if (
          (hasDirectLos || canIndirectMortar) &&
          Math.abs(wrapAngle(desiredYaw - bot.yaw)) < 0.22 &&
          hasMuzzleClearance(bot.yaw, bot.pitch, sDist, bot.weapon)
        ) {
          shouldFire = true;
        }
      }
    }
  }

  if (bot.pack === 'shield' && bot.packActive && (!bestTarget || bot.energy < 20)) {
    packToggle = true;
  }

  // Smooth yaw/pitch tracking: difficulty-tuned turn rate in combat, snappy steering when purely navigating
  const effectiveTurnRate = bestTarget ? diffTuning.turnRateRad : Math.max(5.2, diffTuning.turnRateRad);
  const turnRate = effectiveTurnRate * dt;
  const yawDiff = wrapAngle(desiredYaw - bot.yaw);
  const nextYaw = flagPassAimTarget ? desiredYaw : bot.yaw + Math.max(-turnRate, Math.min(turnRate, yawDiff));
  const nextPitch = flagPassAimTarget
    ? desiredPitch
    : bot.pitch + (desiredPitch - bot.pitch) * Math.min(1, effectiveTurnRate * 1.15 * dt);

  const relAngle = wrapAngle(steerYaw - nextYaw);
  const stopDist = repairTargetPos ? 8.5 : isPreciseObjective ? 0.6 : 4;
  let forward = moveDist > stopDist ? Math.cos(relAngle) : 0;
  let right = moveDist > stopDist ? -Math.sin(relAngle) : 0;

  const n = map.getNormal(bot.pos.x, bot.pos.z);
  const slopeDot = n.x * dirX + n.z * dirZ;

  const skiAggr = diffTuning.skiAggression;
  let wantsSki: boolean;
  if (botInsideBunker || (repairTargetPos && moveDist < 20)) {
    wantsSki = false;
  } else if (isPreciseObjective) {
    wantsSki =
      moveDist > 26 / Math.sqrt(skiAggr) &&
      perpSpeed < 9 * skiAggr &&
      (slopeDot > 0.02 / skiAggr || alongSpeed > 12 / skiAggr);
  } else {
    wantsSki =
      moveDist > 16 / Math.sqrt(skiAggr) &&
      perpSpeed < 28 * skiAggr &&
      (slopeDot > 0.015 / skiAggr || alongSpeed > 10 / skiAggr);
  }

  const checkOverheadClear = (): boolean =>
    !botInsideBunker &&
    segmentSolidHit(
      botEye,
      { x: botEye.x, y: botEye.y + 3.5, z: botEye.z },
      colliders,
      bot.team,
      activeFF
    ) === null;

  const needsPlatformClimb =
    !botInsideBunker && isElevatedStand && moveDist < 22 && bot.pos.y < navTarget.y + 0.35;
  const needsHillClimb =
    !botInsideBunker &&
    altitude < 11 &&
    ((bot.grounded && slopeDot < -0.15 && moveDist > 20) ||
      (!bot.grounded && bot.jetting && slopeDot < -0.10 && altitude < 9 && bot.vel.y < 10 && moveDist > 20) ||
      (!bot.grounded &&
        altitude < 5 &&
        moveDist > 30 &&
        (bot.vel.y < -20 || (bot.vel.y < -9 && (!wantsSki || slopeDot < 0.04)))));
  const needsEscapeJet = !botInsideBunker && escapeBurst && altitude < 9 && bot.energy > 22;
  const antiStuckJet =
    evadingObstacle &&
    horizSpeed < 2.2 &&
    moveDist > 8 &&
    altitude < 6 &&
    Math.sin(bot.botTimer * 3.2) > 0.55 &&
    checkOverheadClear();

  const hillJetReserve = Math.min(55, 30 / skiAggr);
  const jet = needsPlatformClimb
    ? bot.energy > 6
    : (needsHillClimb || needsEscapeJet || antiStuckJet) &&
      (bot.energy > hillJetReserve || (bot.jetting && bot.energy > 14));

  // T1 shared-pool jetpack awareness:
  // 1) Fire simultaneous Jump-Jet on grounded takeoff when overhead is clear.
  // 2) Release WASD during vertical platform / anti-stuck climbs below target ledge
  //    so Heavy & Medium bots channel 100% jetThrust into vertical lift instead of scraping walls.
  const wantJumpJet = jet && bot.grounded && checkOverheadClear();
  const verticalClimbHold =
    jet &&
    ((needsPlatformClimb && bot.pos.y < navTarget.y - 0.5) || antiStuckJet) &&
    horizSpeed < 6.0;
  if (verticalClimbHold) {
    forward = 0;
    right = 0;
  }

  const vRelNormal = bot.vel.x * n.x + bot.vel.y * n.y + bot.vel.z * n.z;
  const landingSoon =
    !bot.grounded && vRelNormal < -0.5 && altitude < Math.max(1.6, -vRelNormal * 0.16);
  const wantSkiTap =
    wantsSki &&
    !jet &&
    bot.jumpBufferTimer <= 0 &&
    ((bot.grounded && bot.skiPulseTimer <= 0.1) || (landingSoon && bot.skiPulseTimer <= 0.14));
  const wantObstacleHop =
    !wantsSki &&
    !jet &&
    bot.grounded &&
    moveDist > 6 &&
    horizSpeed < 2.5 &&
    Math.sin(bot.botTimer * 4.0) > 0.85 &&
    checkOverheadClear();

  return {
    forward,
    right,
    jumpPressed: wantSkiTap || wantObstacleHop || wantJumpJet,
    jet,
    yaw: nextYaw,
    pitch: nextPitch,
    fire: shouldFire,
    packToggle,
    throwGrenade,
    passFlag,
    useRepairKit,
    dropMine,
  };
}
