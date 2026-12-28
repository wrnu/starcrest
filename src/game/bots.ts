import {
  ARMOR_CLASSES,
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
} from './types';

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

function getCapperRoute(
  team: Team,
  flankSign: number,
  returning: boolean,
  map: MapDefinition = DEFAULT_MAP
): Vec3[] {
  const zSign = team === 'crimson_talon' ? 1 : -1;
  const enemyStand = map.bases[getEnemyTeam(team)].flagStand;
  const homeStand = map.bases[team].flagStand;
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
  attackingStructure = false
): WeaponId {
  const slots = bot.loadoutSlots ?? ARMOR_CLASSES[bot.armorClass ?? 'medium'].defaultWeapons;
  const has = (w: WeaponId) => {
    if (!slots.includes(w) || w === 'targeter') return false;
    if (isEnergyOnlyWeapon(w)) return bot.energy >= (WEAPONS[w].minEnergy ?? 4) + 2;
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
  if (has('laser') && dist > 80 && dist < 240 && bot.energy > 36) {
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

  const leadX = tx + target.vel.x * tHit * leadFactor - shooter.vel.x * cfg.inheritance * tHit;
  const leadY =
    ty +
    target.vel.y * tHit * leadFactor -
    shooter.vel.y * cfg.inheritance * tHit +
    0.5 * cfg.gravity * tHit * tHit;
  const leadZ = tz + target.vel.z * tHit * leadFactor - shooter.vel.z * cfg.inheritance * tHit;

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
  const diffTuning = getBotDifficultyTuning(modeCtx?.difficulty ?? 'veteran');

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
  let flagPassAimTarget: Vec3 | null = null;

  // Use Field Repair Kit ([H]) when wounded below 45% HP
  if (bot.alive && bot.repairKits > 0 && bot.repairKitTimer <= 0 && bot.health < bot.maxHealth * 0.45) {
    useRepairKit = true;
  }

  const flankSign = bot.id.endsWith('1') || bot.id.endsWith('3') ? 1 : -1;
  const ownSys = baseSystems?.teams[ownTeam];
  const enemySys = baseSystems?.teams[enemyTeam];

  // Check if home inventory terminal is powered and nearby when wounded or low ammo
  const homeTerminal = map.bases[ownTeam].inventoryStations[0];
  const distToHomePad = Math.hypot(homeTerminal.x - bot.pos.x, homeTerminal.z - bot.pos.z);
  const homePowered = ownSys ? ownSys.generator.online : true;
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

  // Route bots cleanly through open bunker Front Airlocks (x = ±6.0, z_local 18.5->25.5)
  // or friendly Armory Force-Field Portals (x = ±17.4, z_local = 32) instead of hitting exterior walls.
  const routeIntoBunker = (targetTeam: Team, dest: Vec3): { wp: Vec3; inside: boolean } => {
    const tSign = targetTeam === 'crimson_talon' ? 1 : -1;
    const baseZ = map.bases[targetTeam].center.z;
    const botLocalZ = (bot.pos.z - baseZ) * tSign;
    const destLocalZ = (dest.z - baseZ) * tSign;
    const destIsIndoor = destLocalZ > 21.5 && destLocalZ < 42.5 && Math.abs(dest.x) < 17.5;
    if (!destIsIndoor) return { wp: dest, inside: true };

    const botIsIndoor = botLocalZ > 22.0 && botLocalZ < 42.0 && Math.abs(bot.pos.x) < 17.0;
    if (botIsIndoor) {
      const destInArmory = Math.abs(dest.x) > 9.6;
      const botInArmory = Math.abs(bot.pos.x) > 9.6;
      if (destInArmory !== botInArmory && (botLocalZ < 28.2 || botLocalZ > 35.8)) {
        return {
          wp: { x: bot.pos.x, y: map.basePlateauHeight, z: baseZ + tSign * 32.0 },
          inside: false,
        };
      }
      return { wp: dest, inside: true };
    }

    if (targetTeam === ownTeam && Math.abs(dest.x) > 9.6) {
      const sideSign = dest.x < 0 ? -1 : 1;
      const portalOuter: Vec3 = {
        x: sideSign * 20.5,
        y: map.basePlateauHeight,
        z: baseZ + tSign * 32.0,
      };
      if (Math.hypot(bot.pos.x - portalOuter.x, bot.pos.z - portalOuter.z) > 4.5 && bot.pos.x * sideSign > 17.2) {
        return { wp: portalOuter, inside: false };
      }
      if (bot.pos.x * sideSign >= 16.5 && Math.abs(botLocalZ - 32.0) < 3.0) {
        return { wp: dest, inside: false };
      }
    }

    const airlockX = bot.pos.x < 0 ? -6.0 : 6.0;
    const airlockOuter: Vec3 = { x: airlockX, y: map.basePlateauHeight, z: baseZ + tSign * 18.5 };
    const airlockInner: Vec3 = { x: airlockX, y: map.basePlateauHeight, z: baseZ + tSign * 25.5 };
    if (botLocalZ < 20.5 && Math.abs(bot.pos.x - airlockX) > 2.4) {
      return { wp: airlockOuter, inside: false };
    }
    return { wp: airlockInner, inside: false };
  };

  // Engineer defender prioritizes repairing damaged friendly Generator / Turrets / Indoor Terminals!
  const damagedOwnStructure: Vec3 | null =
    bot.pack === 'repair' && ownSys && !isCarryingFlag && (bot.role === 'defender' || teamOrder?.kind === 'repair_gen')
      ? ownSys.generator.health < ownSys.generator.maxHealth * (teamOrder?.kind === 'repair_gen' ? 0.99 : 0.92)
        ? ownSys.generator.pos
        : ownSys.turrets.find((t) => t.health < t.maxHealth * 0.85)?.pos ??
          ownSys.terminals.find((tm) => tm.health < tm.maxHealth * 0.85)?.pos ??
          null
      : null;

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
      const routed = routeIntoBunker(ownTeam, ownSys.generator.pos);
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
    const routed = routeIntoBunker(ownTeam, damagedOwnStructure);
    navTarget = routed.wp;
    isPreciseObjective = true;
    if (routed.inside) {
      repairTargetPos = damagedOwnStructure;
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

  // Engage occupied enemy vehicles as priority combat targets (Discus/Rail/Chaingun/Mortar)
  if (!siegeTargetPos && vehicles && vehicles.length > 0) {
    let bestVehDist = 165;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.active || v.team === ownTeam) continue;
      if (!v.pilotId && v.passengerIds.every((p) => p === null)) continue;
      const d = Math.hypot(v.pos.x - bot.pos.x, v.pos.y - bot.pos.y, v.pos.z - bot.pos.z);
      if (d < bestVehDist) {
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

  // Raiders target nearby enemy deployables blocking approach
  if (!siegeTargetPos && deployables && (bot.role === 'raider' || bot.role === 'chaser')) {
    for (let i = 0; i < deployables.length; i++) {
      const dep = deployables[i];
      if (!dep.active || dep.team === ownTeam) continue;
      const d = Math.hypot(dep.pos.x - bot.pos.x, dep.pos.y - bot.pos.y, dep.pos.z - bot.pos.z);
      if (d < 65) {
        siegeTargetPos = { x: dep.pos.x, y: dep.pos.y + 0.9, z: dep.pos.z };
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
      const routed = routeIntoBunker(ownTeam, ownSys.generator.pos);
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
        }
        isPreciseObjective = Math.hypot(navTarget.x - bot.pos.x, navTarget.z - bot.pos.z) < 55;
      } else {
        const targetStruct = enemySys.radar.online
          ? enemySys.radar.pos
          : enemySys.turrets.find((t) => t.online)?.pos ?? enemySys.generator.pos;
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
        moveDist > 42 ? 46 : moveDist > 16 ? 15 + (moveDist - 16) * 1.1 : 14;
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
  const steerYaw = Math.atan2(-steerX, -steerZ);

  // Find combat target within engagement range
  let bestTarget: ActorState | null = null;
  let bestScore = Infinity;
  const maxEngageRange = bot.loadoutSlots.includes('laser') ? 210 : 135;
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
    if (score < bestScore) {
      bestScore = score;
      bestTarget = other;
    }
  }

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
      bot.weapon = selectBotWeapon(bot, dist, !bestTarget.grounded || targetAlt > 3.5, false);
      const lead = computeLeadAim(bot, bestTarget, bot.weapon, diffTuning.leadFactor);
      const sway = diffTuning.aimJitterRad * Math.sin(bot.botTimer * 3.7 + (bot.id.charCodeAt(0) % 7));
      desiredYaw = lead.yaw + sway;
      desiredPitch = Math.max(-1.25, Math.min(1.25, lead.pitch + sway * 0.45));

      const yawErr = Math.abs(wrapAngle(desiredYaw - bot.yaw));
      const maxRange =
        bot.weapon === 'laser'
          ? 220
          : bot.weapon === 'mortar'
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
      if (dist < maxRange && yawErr < 0.24) {
        let clearShot = true;
        if (WEAPONS[bot.weapon].splashRadius > 0) {
          const cosP = Math.cos(bot.pitch);
          const dx = -Math.sin(bot.yaw) * cosP;
          const dy = Math.sin(bot.pitch);
          const dz = -Math.cos(bot.yaw) * cosP;
          const eyeY = bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16;
          for (const dCheck of [3.5, 7.5]) {
            const sx = bot.pos.x + dx * dCheck;
            const sy = eyeY + dy * dCheck;
            const sz = bot.pos.z + dz * dCheck;
            if (sy <= map.getHeight(sx, sz) + 0.35) {
              clearShot = false;
              break;
            }
          }
        }
        if (clearShot) {
          const cadenceGate = diffTuning.fireCooldownMult <= 1.0 || Math.sin(bot.botTimer * 4.1) > -0.25;
          shouldFire = cadenceGate;
        }
      }

      if (bot.pack === 'shield') {
        const shouldShield = dist < 75 && bot.health < bot.maxHealth * 0.85 && bot.energy > 35;
        if (shouldShield && !bot.packActive) packToggle = true;
        else if (!shouldShield && bot.packActive && bot.energy < 25) packToggle = true;
      }

      const isEnemyCarrier = ownFlag.status === 'CARRIED' && ownFlag.carrierId === bestTarget.id;
      if (isEnemyCarrier && dist < 34 && bot.beltGrenades > 0 && bot.beltGrenadeCooldown <= 0 && yawErr < 0.3) {
        throwGrenade = true;
      }
    } else if (siegeTargetPos) {
      const sDist = Math.hypot(
        siegeTargetPos.x - bot.pos.x,
        siegeTargetPos.y - bot.pos.y,
        siegeTargetPos.z - bot.pos.z
      );
      if (sDist < 130) {
        bot.weapon = selectBotWeapon(bot, sDist, false, true);
        const cfg = WEAPONS[bot.weapon];
        const tHit = cfg.muzzleSpeed > 0 ? Math.min(2.4, sDist / Math.max(1, cfg.muzzleSpeed)) : 0;
        const dx = siegeTargetPos.x - bot.pos.x;
        const dy = siegeTargetPos.y - (bot.pos.y + PHYSICS.PLAYER_EYE_HEIGHT) + 0.5 * cfg.gravity * tHit * tHit;
        const dz = siegeTargetPos.z - bot.pos.z;
        desiredYaw = Math.atan2(-dx, -dz);
        desiredPitch = Math.max(-0.9, Math.min(0.9, Math.atan2(dy, Math.hypot(dx, dz) || 0.1)));
        if (Math.abs(wrapAngle(desiredYaw - bot.yaw)) < 0.22) {
          shouldFire = true;
        }
      }
    }
  }

  if (bot.pack === 'energy' && bot.packCooldown <= 0 && bot.energy < 35 && (isCarryingFlag || bot.jetting)) {
    packToggle = true;
  }

  // Smooth yaw/pitch tracking (snap immediately if passing flag so toss vector is accurate)
  const turnRate = 5.2 * dt;
  const yawDiff = wrapAngle(desiredYaw - bot.yaw);
  const nextYaw = flagPassAimTarget ? desiredYaw : bot.yaw + Math.max(-turnRate, Math.min(turnRate, yawDiff));
  const nextPitch = flagPassAimTarget ? desiredPitch : bot.pitch + (desiredPitch - bot.pitch) * Math.min(1, 6 * dt);

  const relAngle = wrapAngle(steerYaw - nextYaw);
  const stopDist = repairTargetPos ? 8.5 : isPreciseObjective ? 0.6 : 4;
  const forward = moveDist > stopDist ? Math.cos(relAngle) : 0;
  const right = moveDist > stopDist ? -Math.sin(relAngle) : 0;

  const n = map.getNormal(bot.pos.x, bot.pos.z);
  const slopeDot = n.x * dirX + n.z * dirZ;

  let wantsSki: boolean;
  if (repairTargetPos && moveDist < 20) {
    wantsSki = false;
  } else if (isPreciseObjective) {
    wantsSki = moveDist > 26 && perpSpeed < 9 && (slopeDot > 0.02 || alongSpeed > 15);
  } else {
    wantsSki = moveDist > 16 && perpSpeed < 28 && (slopeDot > 0.015 || alongSpeed > 12);
  }

  const needsPlatformClimb =
    isElevatedStand && moveDist < 22 && bot.pos.y < navTarget.y + 0.35;
  const needsHillClimb =
    altitude < 11 &&
    ((bot.grounded && slopeDot < -0.15 && moveDist > 20) ||
      (!bot.grounded && altitude < 5 && bot.vel.y < -9 && moveDist > 30));
  const needsEscapeJet = escapeBurst && altitude < 9 && bot.energy > 22;
  const antiStuckJet =
    horizSpeed < 2.2 && moveDist > 8 && altitude < 6 && Math.sin(bot.botTimer * 3.2) > 0.45;

  const jet = needsPlatformClimb
    ? bot.energy > 6
    : (needsHillClimb || needsEscapeJet || antiStuckJet) &&
      (bot.energy > 30 || (bot.jetting && bot.energy > 14));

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
    Math.sin(bot.botTimer * 4.0) > 0.85;

  return {
    forward,
    right,
    jumpPressed: wantSkiTap || wantObstacleHop,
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
