import { BASES, CTF, MAP, PHYSICS, WEAPONS } from './config';
import { getHeight } from './terrain';
import type { ActorState, FlagState, Team, Vec3 } from './types';

export type CtfEvent =
  | { type: 'flag_grab'; team: Team; actorId: string; actorName: string; fromBase: boolean }
  | { type: 'flag_drop'; team: Team; actorId: string; actorName: string; autoReturned: boolean }
  | { type: 'flag_return'; team: Team; byActorName: string | null }
  | { type: 'flag_capture'; scoringTeam: Team; actorId: string; actorName: string; newScore: number }
  | { type: 'match_end'; winner: Team | 'draw' };

export interface CtfState {
  flags: Record<Team, FlagState>;
  score: Record<Team, number>;
  matchTimeRemaining: number;
  winner: Team | 'draw' | null;
}

export function getEnemyTeam(team: Team): Team {
  return team === 'crimson_talon' ? 'azure_spire' : 'crimson_talon';
}

function cloneVec(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function createCtfState(): CtfState {
  return {
    flags: {
      crimson_talon: {
        team: 'crimson_talon',
        status: 'AT_BASE',
        pos: cloneVec(BASES.crimson_talon.flagStand),
        vel: { x: 0, y: 0, z: 0 },
        basePos: cloneVec(BASES.crimson_talon.flagStand),
        carrierId: null,
        dropTimer: 0,
      },
      azure_spire: {
        team: 'azure_spire',
        status: 'AT_BASE',
        pos: cloneVec(BASES.azure_spire.flagStand),
        vel: { x: 0, y: 0, z: 0 },
        basePos: cloneVec(BASES.azure_spire.flagStand),
        carrierId: null,
        dropTimer: 0,
      },
    },
    score: {
      crimson_talon: 0,
      azure_spire: 0,
    },
    matchTimeRemaining: CTF.MATCH_DURATION_SEC,
    winner: null,
  };
}

export function returnFlagToBase(flag: FlagState): void {
  flag.status = 'AT_BASE';
  flag.carrierId = null;
  flag.dropTimer = 0;
  flag.pos.x = flag.basePos.x;
  flag.pos.y = flag.basePos.y;
  flag.pos.z = flag.basePos.z;
  flag.vel.x = 0;
  flag.vel.y = 0;
  flag.vel.z = 0;
}

function isOutOfBoundsPos(pos: Vec3): boolean {
  return Math.abs(pos.x) > MAP.SOFT_BOUNDARY || Math.abs(pos.z) > MAP.SOFT_BOUNDARY;
}

export function dropFlagForActor(
  ctf: CtfState,
  actor: ActorState,
  events: CtfEvent[]
): void {
  const enemyTeam = getEnemyTeam(actor.team);
  const flag = ctf.flags[enemyTeam];
  if (flag.status !== 'CARRIED' || flag.carrierId !== actor.id) return;

  if (isOutOfBoundsPos(actor.pos)) {
    returnFlagToBase(flag);
    events.push({
      type: 'flag_drop',
      team: enemyTeam,
      actorId: actor.id,
      actorName: actor.name,
      autoReturned: true,
    });
    events.push({ type: 'flag_return', team: enemyTeam, byActorName: null });
    return;
  }

  flag.status = 'DROPPED';
  flag.carrierId = null;
  flag.dropTimer = CTF.FLAG_DROP_RETURN_SEC;
  flag.pos.x = actor.pos.x;
  flag.pos.y = Math.max(actor.pos.y + 1.2, getHeight(actor.pos.x, actor.pos.z) + 0.5);
  flag.pos.z = actor.pos.z;
  flag.vel.x = actor.vel.x * 0.45;
  flag.vel.y = Math.max(4.5, actor.vel.y * 0.35 + 4.0);
  flag.vel.z = actor.vel.z * 0.45;

  events.push({
    type: 'flag_drop',
    team: enemyTeam,
    actorId: actor.id,
    actorName: actor.name,
    autoReturned: false,
  });
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function stepCtf(
  ctf: CtfState,
  actors: ActorState[],
  dt: number
): CtfEvent[] {
  const events: CtfEvent[] = [];
  if (ctf.winner !== null) return events;

  // Match countdown
  ctf.matchTimeRemaining = Math.max(0, ctf.matchTimeRemaining - dt);
  if (ctf.matchTimeRemaining <= 0) {
    if (ctf.score.crimson_talon > ctf.score.azure_spire) {
      ctf.winner = 'crimson_talon';
    } else if (ctf.score.azure_spire > ctf.score.crimson_talon) {
      ctf.winner = 'azure_spire';
    } else {
      ctf.winner = 'draw';
    }
    events.push({ type: 'match_end', winner: ctf.winner });
    return events;
  }

  const actorById = new Map<string, ActorState>();
  for (let i = 0; i < actors.length; i++) {
    actorById.set(actors[i].id, actors[i]);
  }

  // Update both flags
  const teams: Team[] = ['crimson_talon', 'azure_spire'];
  for (let t = 0; t < teams.length; t++) {
    const team = teams[t];
    const flag = ctf.flags[team];

    if (flag.status === 'CARRIED') {
      const carrier = flag.carrierId ? actorById.get(flag.carrierId) : undefined;
      if (!carrier || !carrier.alive) {
        if (carrier) {
          dropFlagForActor(ctf, carrier, events);
        } else {
          returnFlagToBase(flag);
          events.push({ type: 'flag_return', team, byActorName: null });
        }
      } else {
        flag.pos.x = carrier.pos.x;
        flag.pos.y = carrier.pos.y + 2.3;
        flag.pos.z = carrier.pos.z;
      }
    } else if (flag.status === 'DROPPED') {
      // Simulate dropped flag physics
      flag.vel.y -= PHYSICS.GRAVITY * dt;
      flag.pos.x += flag.vel.x * dt;
      flag.pos.y += flag.vel.y * dt;
      flag.pos.z += flag.vel.z * dt;

      const groundY = getHeight(flag.pos.x, flag.pos.z);
      if (flag.pos.y <= groundY + 0.1) {
        flag.pos.y = groundY + 0.1;
        flag.vel.y = 0;
        flag.vel.x *= Math.max(0, 1 - 6 * dt);
        flag.vel.z *= Math.max(0, 1 - 6 * dt);
      }

      flag.dropTimer -= dt;
      if (flag.dropTimer <= 0 || isOutOfBoundsPos(flag.pos)) {
        returnFlagToBase(flag);
        events.push({ type: 'flag_return', team, byActorName: null });
      }
    }
  }

  // Actor interactions: repair pads, flag grabs, flag returns, flag captures
  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    if (!actor.alive) continue;

    // 1. Friendly repair / inventory pad
    const pad = BASES[actor.team].repairPad;
    const padDist = Math.hypot(actor.pos.x - pad.x, actor.pos.z - pad.z);
    if (padDist <= CTF.REPAIR_PAD_RADIUS && Math.abs(actor.pos.y - pad.y) <= 3.0) {
      actor.health = Math.min(actor.maxHealth, actor.health + CTF.REPAIR_HP_PER_SEC * dt);
      actor.ammo.discus = WEAPONS.discus.maxAmmo;
      actor.ammo.chaingun = WEAPONS.chaingun.maxAmmo;
      actor.ammo.grenade = WEAPONS.grenade.maxAmmo;
      actor.energy = Math.min(PHYSICS.MAX_ENERGY, actor.energy + 30 * dt);
    }

    const ownFlag = ctf.flags[actor.team];
    const enemyTeam = getEnemyTeam(actor.team);
    const enemyFlag = ctf.flags[enemyTeam];
    const actorCenter: Vec3 = { x: actor.pos.x, y: actor.pos.y + 1.0, z: actor.pos.z };

    // 2. Touching friendly dropped flag -> instant return
    if (ownFlag.status === 'DROPPED' && dist3(actorCenter, ownFlag.pos) <= CTF.FLAG_TOUCH_RADIUS) {
      returnFlagToBase(ownFlag);
      events.push({ type: 'flag_return', team: actor.team, byActorName: actor.name });
    }

    // 3. Touching enemy flag (AT_BASE or DROPPED) -> grab
    if (
      (enemyFlag.status === 'AT_BASE' || enemyFlag.status === 'DROPPED') &&
      dist3(actorCenter, enemyFlag.pos) <= CTF.FLAG_TOUCH_RADIUS
    ) {
      const fromBase = enemyFlag.status === 'AT_BASE';
      enemyFlag.status = 'CARRIED';
      enemyFlag.carrierId = actor.id;
      enemyFlag.dropTimer = 0;
      actor.botWaypointIndex = 0;
      events.push({
        type: 'flag_grab',
        team: enemyTeam,
        actorId: actor.id,
        actorName: actor.name,
        fromBase,
      });
    }

    // 4. Carrying enemy flag across home flag stand while home flag is AT_BASE -> CAPTURE!
    if (
      enemyFlag.status === 'CARRIED' &&
      enemyFlag.carrierId === actor.id &&
      ownFlag.status === 'AT_BASE' &&
      dist3(actorCenter, ownFlag.basePos) <= CTF.FLAG_TOUCH_RADIUS + 0.8
    ) {
      ctf.score[actor.team] += 1;
      actor.caps += 1;
      actor.botWaypointIndex = 0;
      returnFlagToBase(enemyFlag);
      const newScore = ctf.score[actor.team];
      events.push({
        type: 'flag_capture',
        scoringTeam: actor.team,
        actorId: actor.id,
        actorName: actor.name,
        newScore,
      });

      if (newScore >= CTF.WIN_SCORE) {
        ctf.winner = actor.team;
        events.push({ type: 'match_end', winner: actor.team });
      }
    }
  }

  return events;
}
