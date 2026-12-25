import { BASES, CTF, MAP, PHYSICS, WEAPONS } from './config';
import { getEnemyTeam, type CtfState } from './ctf';
import { getAltitudeAboveTerrain } from './physics';
import { getHeight, getNormal } from './terrain';
import type { ActorState, BotRole, MoveInput, Team, Vec3, WeaponId } from './types';

export interface BotRosterEntry {
  name: string;
  role: BotRole;
}

export const BOT_ROSTERS: Record<Team, BotRosterEntry[]> = {
  crimson_talon: [
    { name: 'Valkyrie', role: 'capper' },
    { name: 'Kestrel', role: 'chaser' },
    { name: 'Corsair', role: 'defender' },
    { name: 'Warden', role: 'defender' },
    { name: 'Raptor', role: 'capper' },
  ],
  azure_spire: [
    { name: 'Iceman', role: 'capper' },
    { name: 'Phantom', role: 'capper' },
    { name: 'Striker', role: 'chaser' },
    { name: 'Aegis', role: 'defender' },
    { name: 'Bulwark', role: 'defender' },
  ],
};

export function createSingleBot(
  team: Team,
  slotIndex: number,
  existingIds?: Set<string>,
  spawnOffset = 0
): ActorState {
  const roster = BOT_ROSTERS[team];
  const idx = ((slotIndex % roster.length) + roster.length) % roster.length;
  const entry = roster[idx];
  const spawns = BASES[team].spawns;
  const spawn = spawns[(idx + spawnOffset) % spawns.length];
  const groundY = getHeight(spawn.x, spawn.z);

  let idNum = idx + 1;
  let id = `${team}_bot_${idNum}`;
  if (existingIds) {
    while (existingIds.has(id)) {
      idNum += 1;
      id = `${team}_bot_${idNum}`;
    }
  }

  return {
    id,
    name: entry.name,
    team,
    controller: 'bot',
    isPlayer: false,
    role: entry.role,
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
    energy: PHYSICS.MAX_ENERGY,
    jetRechargeTimer: 0,
    health: CTF.MAX_HEALTH,
    maxHealth: CTF.MAX_HEALTH,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: {
      discus: WEAPONS.discus.maxAmmo,
      chaingun: WEAPONS.chaingun.maxAmmo,
      grenade: WEAPONS.grenade.maxAmmo,
    },
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: idx * 1.3,
    botWaypointIndex: 0,
  };
}

export function createTeamBots(): ActorState[] {
  const bots: ActorState[] = [];
  // Player takes Crimson Talon spawn 0; 4 CT bots take spawns 1..4
  for (let i = 0; i < 4; i++) {
    bots.push(createSingleBot('crimson_talon', i, undefined, 1));
  }
  // 5 Azure Spire bots take spawns 0..4
  for (let i = 0; i < 5; i++) {
    bots.push(createSingleBot('azure_spire', i, undefined, 0));
  }
  return bots;
}

function getCapperRoute(team: Team, flankSign: number, returning: boolean): Vec3[] {
  const zSign = team === 'crimson_talon' ? 1 : -1;
  const enemyStand = BASES[getEnemyTeam(team)].flagStand;
  const homeStand = BASES[team].flagStand;
  const xFlank = flankSign * 102;

  if (!returning) {
    return [
      { x: xFlank * 0.6, y: MAP.BASE_PLATEAU_HEIGHT, z: zSign * 120 },
      { x: xFlank * 0.85, y: 6, z: 0 },
      // Align dead-center with the enemy base's valley-facing ski ramp
      { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: enemyStand.z + zSign * 22 },
      enemyStand,
    ];
  }
  return [
    { x: -xFlank * 0.55, y: MAP.BASE_PLATEAU_HEIGHT, z: -zSign * 120 },
    { x: -xFlank * 0.85, y: 6, z: 0 },
    // Align dead-center with home base's valley-facing ski ramp
    { x: 0, y: MAP.BASE_PLATEAU_HEIGHT, z: homeStand.z - zSign * 22 },
    homeStand,
  ];
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function selectBotWeapon(bot: ActorState, dist: number, targetAirborne: boolean): WeaponId {
  if (targetAirborne && dist < 85 && bot.ammo.chaingun > 10) {
    return 'chaingun';
  }
  if (dist < 42 && !targetAirborne && bot.ammo.grenade > 0 && Math.sin(bot.botTimer * 2) > 0.5) {
    return 'grenade';
  }
  if (bot.ammo.discus > 0) return 'discus';
  if (bot.ammo.chaingun > 0) return 'chaingun';
  if (bot.ammo.grenade > 0) return 'grenade';
  return 'discus';
}

/**
 * Predictive lead aiming accounting for target velocity and the bot's own 50%
 * velocity inheritance.
 */
export function computeLeadAim(
  shooter: ActorState,
  target: ActorState,
  weapon: WeaponId
): { yaw: number; pitch: number; dist: number } {
  const cfg = WEAPONS[weapon];
  const sx = shooter.pos.x;
  const sy = shooter.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16;
  const sz = shooter.pos.z;

  const tx = target.pos.x;
  const ty = target.pos.y + 1.1;
  const tz = target.pos.z;

  const dist = Math.hypot(tx - sx, ty - sy, tz - sz);
  const tHit = Math.min(2.2, dist / Math.max(1, cfg.muzzleSpeed));

  // Lead target velocity and compensate for shooter's 50% velocity inheritance
  const leadX = tx + target.vel.x * tHit * 0.85 - shooter.vel.x * cfg.inheritance * tHit;
  const leadY =
    ty +
    target.vel.y * tHit * 0.85 -
    shooter.vel.y * cfg.inheritance * tHit +
    0.5 * cfg.gravity * tHit * tHit;
  const leadZ = tz + target.vel.z * tHit * 0.85 - shooter.vel.z * cfg.inheritance * tHit;

  const dx = leadX - sx;
  const dy = leadY - sy;
  const dz = leadZ - sz;
  const horiz = Math.hypot(dx, dz) || 0.001;

  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.max(-1.25, Math.min(1.25, Math.atan2(dy, horiz)));
  return { yaw, pitch, dist };
}

export function computeBotInput(
  bot: ActorState,
  actors: ActorState[],
  ctf: CtfState,
  dt: number
): MoveInput {
  bot.botTimer += dt;
  const ownTeam = bot.team;
  const enemyTeam = getEnemyTeam(ownTeam);
  const ownFlag = ctf.flags[ownTeam];
  const enemyFlag = ctf.flags[enemyTeam];
  const isCarryingFlag = enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === bot.id;
  const zSign = ownTeam === 'crimson_talon' ? 1 : -1;
  const altitude = getAltitudeAboveTerrain(bot.pos);

  // Choose primary navigation target by role + live flag state
  let navTarget: Vec3;
  let isPreciseObjective = false;
  let isElevatedStand = false;
  let escapeBurst = false;
  const flankSign = bot.id.endsWith('1') || bot.id.endsWith('3') ? 1 : -1;

  if (bot.health < 34 && !isCarryingFlag) {
    // Detour to home repair pad when low HP
    navTarget = BASES[ownTeam].repairPad;
    isPreciseObjective = true;
  } else if (isCarryingFlag) {
    // Carrying enemy flag -> race home along ski route
    const route = getCapperRoute(ownTeam, flankSign, true);

    // If carrier picked up a dropped flag already on the home half, skip stale waypoints
    if (bot.botWaypointIndex < 2 && bot.pos.z * zSign > 20) {
      bot.botWaypointIndex = 2;
    }

    const idx = Math.min(bot.botWaypointIndex, route.length - 1);
    const wp = route[idx];
    const advanceRadius = idx === 2 ? 14 : 38;
    const lowEnough = idx !== 2 || altitude < 12;
    if (lowEnough && Math.hypot(wp.x - bot.pos.x, wp.z - bot.pos.z) < advanceRadius && idx < route.length - 1) {
      bot.botWaypointIndex = idx + 1;
    }

    const activeIdx = Math.min(bot.botWaypointIndex, route.length - 1);
    // Boost cleanly away from enemy base right after grabbing the flag
    const distFromEnemyBase = Math.hypot(
      bot.pos.x - BASES[enemyTeam].center.x,
      bot.pos.z - BASES[enemyTeam].center.z
    );
    if (activeIdx === 0 && distFromEnemyBase < 45) {
      escapeBurst = true;
    }

    if (activeIdx === route.length - 1 && ownFlag.status === 'DROPPED') {
      const dropDist = Math.hypot(ownFlag.pos.x - bot.pos.x, ownFlag.pos.z - bot.pos.z);
      if (dropDist < 100) {
        navTarget = ownFlag.pos;
        isPreciseObjective = true;
      } else {
        navTarget = route[activeIdx];
        isPreciseObjective = true;
        isElevatedStand = true;
      }
    } else if (activeIdx === route.length - 1 && ownFlag.status === 'CARRIED') {
      // Circle safely on home base plateau until teammates recover our flag
      const base = BASES[ownTeam].center;
      const angle = bot.botTimer * 0.7;
      navTarget = {
        x: base.x + Math.cos(angle) * 20,
        y: base.y + 1,
        z: base.z - zSign * 18 + Math.sin(angle) * 10,
      };
      isPreciseObjective = true;
    } else {
      navTarget = route[activeIdx];
      isPreciseObjective = activeIdx >= 2;
      isElevatedStand = activeIdx === route.length - 1;
    }
  } else if (ownFlag.status === 'DROPPED' && (bot.role === 'defender' || bot.role === 'chaser')) {
    // Rush to return dropped friendly flag
    navTarget = ownFlag.pos;
    isPreciseObjective = true;
  } else if (ownFlag.status === 'CARRIED' && bot.role === 'chaser') {
    // Chase enemy flag carrier
    navTarget = ownFlag.pos;
    isPreciseObjective = Math.hypot(ownFlag.pos.x - bot.pos.x, ownFlag.pos.z - bot.pos.z) < 40;
  } else if (bot.role === 'capper') {
    if (enemyFlag.status === 'DROPPED') {
      navTarget = enemyFlag.pos;
      isPreciseObjective = true;
    } else if (enemyFlag.status === 'AT_BASE') {
      const route = getCapperRoute(ownTeam, flankSign, false);
      const idx = Math.min(bot.botWaypointIndex, route.length - 1);
      const wp = route[idx];
      const advanceRadius = idx === 2 ? 14 : 38;
      const lowEnough = idx !== 2 || altitude < 12;
      if (lowEnough && Math.hypot(wp.x - bot.pos.x, wp.z - bot.pos.z) < advanceRadius && idx < route.length - 1) {
        bot.botWaypointIndex = idx + 1;
      }
      const activeIdx = Math.min(bot.botWaypointIndex, route.length - 1);
      navTarget = route[activeIdx];
      isPreciseObjective = activeIdx >= 2;
      isElevatedStand = activeIdx === route.length - 1;
    } else {
      // Escort friendly carrier
      navTarget = enemyFlag.pos;
    }
  } else if (bot.role === 'defender') {
    // Patrol outer perimeter of home base stand
    const base = BASES[ownTeam].center;
    const angle = bot.botTimer * 0.45 + (bot.id.endsWith('4') ? Math.PI : 0);
    navTarget = {
      x: base.x + Math.cos(angle) * 28,
      y: base.y + 1,
      z: base.z + Math.sin(angle) * 28,
    };
  } else {
    // Chaser midfield patrol
    const angle = bot.botTimer * 0.35;
    navTarget = {
      x: Math.cos(angle) * 95,
      y: 12,
      z: Math.sin(angle) * 70,
    };
  }

  // Desired travel vector & velocity-compensated steering (cancels lateral ski drift)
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
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.team === ownTeam) continue;
    const d = Math.hypot(
      other.pos.x - bot.pos.x,
      other.pos.y - bot.pos.y,
      other.pos.z - bot.pos.z
    );
    if (d > 125) continue;
    const isCarrier = ownFlag.status === 'CARRIED' && ownFlag.carrierId === other.id;
    const score = isCarrier ? d * 0.45 : d;
    if (score < bestScore) {
      bestScore = score;
      bestTarget = other;
    }
  }

  // Determine aim yaw/pitch and fire decision
  let desiredYaw = steerYaw;
  let desiredPitch = 0;
  let shouldFire = false;

  if (bestTarget) {
    const targetAlt = getAltitudeAboveTerrain(bestTarget.pos);
    const dist = Math.hypot(
      bestTarget.pos.x - bot.pos.x,
      bestTarget.pos.y - bot.pos.y,
      bestTarget.pos.z - bot.pos.z
    );
    bot.weapon = selectBotWeapon(bot, dist, !bestTarget.grounded || targetAlt > 3.5);
    const lead = computeLeadAim(bot, bestTarget, bot.weapon);
    // Subtle natural aim sway so duels feel human rather than aimbot-perfect
    const sway = 0.055 * Math.sin(bot.botTimer * 3.7 + (bot.id.charCodeAt(0) % 7));
    desiredYaw = lead.yaw + sway;
    desiredPitch = Math.max(-1.25, Math.min(1.25, lead.pitch + sway * 0.45));

    const yawErr = Math.abs(wrapAngle(desiredYaw - bot.yaw));
    const maxRange = bot.weapon === 'grenade' ? 68 : bot.weapon === 'chaingun' ? 92 : 112;
    if (dist < maxRange && yawErr < 0.24) {
      shouldFire = true;
    }
  }

  // Smooth yaw/pitch tracking
  const turnRate = 5.2 * dt;
  const yawDiff = wrapAngle(desiredYaw - bot.yaw);
  const nextYaw = bot.yaw + Math.max(-turnRate, Math.min(turnRate, yawDiff));
  const nextPitch = bot.pitch + (desiredPitch - bot.pitch) * Math.min(1, 6 * dt);

  // Convert desired steering direction into local forward/right relative to facing yaw
  const relAngle = wrapAngle(steerYaw - nextYaw);
  const stopDist = isPreciseObjective ? 0.6 : 4;
  const forward = moveDist > stopDist ? Math.cos(relAngle) : 0;
  const right = moveDist > stopDist ? -Math.sin(relAngle) : 0;

  // Alpine Ski + Jet decision logic (bounded altitude so bots carve valleys instead of sky-orbiting)
  const n = getNormal(bot.pos.x, bot.pos.z);
  const slopeDot = n.x * dirX + n.z * dirZ;

  let wantsSki: boolean;
  if (isPreciseObjective) {
    // Release ski on final approach or when drifting sideways so traction locks onto the ramp/flag
    wantsSki = moveDist > 26 && perpSpeed < 9 && (slopeDot > 0.02 || alongSpeed > 15);
  } else {
    wantsSki = moveDist > 16 && perpSpeed < 24 && (slopeDot > 0.02 || alongSpeed > 13);
  }

  // Jet directly onto elevated flag stands on final approach, or crest valley hills at low altitude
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

  // Emit rhythmic landing-timed Space taps using the exact same jump-tap ski physics as humans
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
    horizSpeed < 2.2 &&
    moveDist > 8 &&
    Math.sin(bot.botTimer * 4.0) > 0.78;
  const jumpPressed = wantSkiTap || wantObstacleHop;

  return {
    forward,
    right,
    jumpPressed,
    jet,
    yaw: nextYaw,
    pitch: nextPitch,
    fire: shouldFire,
  };
}
