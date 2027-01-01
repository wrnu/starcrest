import { CTF } from './config';
import { DEFAULT_MAP, DEFAULT_MAP_ID, isMapId, type MapDefinition } from './maps';
import type {
  ActorState,
  BotDifficulty,
  ControlPointState,
  GameModeId,
  MatchAccoladeAward,
  MatchPlayerStatRow,
  MatchSettings,
  MatchSummaryPayload,
  ModeRuntimeState,
  Team,
  TimeTrialState,
} from './types';

export interface CombatRulesContext {
  mode?: GameModeId;
  rabbitCarrierId?: string | null;
  friendlyFire?: boolean;
}

export const GAME_MODE_ORDER: readonly GameModeId[] = [
  'ctf',
  'rabbit',
  'cnh',
  'dnd',
  'dm',
  'time_trial',
];

export const BOT_DIFFICULTY_ORDER: readonly BotDifficulty[] = ['rookie', 'veteran', 'ace'];

export interface ModeMeta {
  id: GameModeId;
  name: string;
  shortName: string;
  description: string;
  defaultScoreLimit: number;
  defaultTimeLimitSec: number;
  isTeamMode: boolean;
  usesCtfFlags: boolean;
  usesBaseSystems: boolean;
  allowsBots: boolean;
}

export const MODE_META: Record<GameModeId, ModeMeta> = {
  ctf: {
    id: 'ctf',
    name: 'Capture the Flag',
    shortName: 'CTF',
    description: 'Classic 5-cap team CTF with fortified bases & indoor Generators.',
    defaultScoreLimit: CTF.WIN_SCORE,
    defaultTimeLimitSec: CTF.MATCH_DURATION_SEC,
    isTeamMode: true,
    usesCtfFlags: true,
    usesBaseSystems: true,
    allowsBots: true,
  },
  rabbit: {
    id: 'rabbit',
    name: 'Rabbit',
    shortName: 'RABBIT',
    description: 'Grab the golden midfield flag and out-ski the entire arena to score.',
    defaultScoreLimit: 100,
    defaultTimeLimitSec: 420,
    isTeamMode: false,
    usesCtfFlags: false,
    usesBaseSystems: false,
    allowsBots: true,
  },
  cnh: {
    id: 'cnh',
    name: 'Capture & Hold',
    shortName: 'C&H',
    description: 'Capture and defend 3 tactical relays across the valley to rack up points.',
    defaultScoreLimit: 250,
    defaultTimeLimitSec: 600,
    isTeamMode: true,
    usesCtfFlags: false,
    usesBaseSystems: true,
    allowsBots: true,
  },
  dnd: {
    id: 'dnd',
    name: 'Defend & Destroy',
    shortName: 'D&D',
    description: 'Raid enemy Generators, Radars, Turrets & Terminals while protecting yours.',
    defaultScoreLimit: 100,
    defaultTimeLimitSec: 600,
    isTeamMode: true,
    usesCtfFlags: false,
    usesBaseSystems: true,
    allowsBots: true,
  },
  dm: {
    id: 'dm',
    name: 'Deathmatch (FFA)',
    shortName: 'DM',
    description: 'Free-for-all high-speed aerial dueling. First to the frag limit wins.',
    defaultScoreLimit: 25,
    defaultTimeLimitSec: 420,
    isTeamMode: false,
    usesCtfFlags: false,
    usesBaseSystems: false,
    allowsBots: true,
  },
  time_trial: {
    id: 'time_trial',
    name: 'Ski Time-Trial',
    shortName: 'TRIAL',
    description: 'Solo 10-gate high-speed ski course. Press [K] anytime for instant restart.',
    defaultScoreLimit: 10,
    defaultTimeLimitSec: 600,
    isTeamMode: false,
    usesCtfFlags: false,
    usesBaseSystems: false,
    allowsBots: false,
  },
};

export interface BotDifficultyTuning {
  aimJitterRad: number;
  leadFactor: number;
  fireCooldownMult: number;
  skiAggression: number;
  turnRateRad: number;
  reactionDelaySec: number;
  engageRangeScale: number;
  burstDuty: number;
}

export const BOT_DIFFICULTY_TUNING: Record<BotDifficulty, BotDifficultyTuning> = {
  rookie: {
    aimJitterRad: 0.175,
    leadFactor: 0.28,
    fireCooldownMult: 1.85,
    skiAggression: 0.55,
    turnRateRad: 2.6,
    reactionDelaySec: 0.58,
    engageRangeScale: 0.65,
    burstDuty: 0.48,
  },
  veteran: {
    aimJitterRad: 0.085,
    leadFactor: 0.62,
    fireCooldownMult: 1.35,
    skiAggression: 0.85,
    turnRateRad: 3.7,
    reactionDelaySec: 0.32,
    engageRangeScale: 0.82,
    burstDuty: 0.72,
  },
  ace: {
    aimJitterRad: 0.024,
    leadFactor: 0.94,
    fireCooldownMult: 0.92,
    skiAggression: 1.15,
    turnRateRad: 5.6,
    reactionDelaySec: 0.10,
    engageRangeScale: 1.00,
    burstDuty: 0.95,
  },
};

export const DND_SCORING = {
  GENERATOR: 35,
  RADAR: 20,
  TURRET: 15,
  TERMINAL: 15,
  STRUCTURE_COOLDOWN_SEC: 20.0,
  GEN_DOWN_BLEED_INTERVAL_SEC: 2.0,
} as const;

export const RABBIT_SCORING = {
  HOLD_TICK_INTERVAL_SEC: 0.5, // +1 every 0.5s = +2/sec
  KILL_RABBIT_BONUS: 5,
  DROP_RETURN_SEC: 20.0,
} as const;

export function isGameModeId(v: unknown): v is GameModeId {
  return (
    v === 'ctf' ||
    v === 'rabbit' ||
    v === 'cnh' ||
    v === 'dnd' ||
    v === 'dm' ||
    v === 'time_trial'
  );
}

export function isBotDifficulty(v: unknown): v is BotDifficulty {
  return v === 'rookie' || v === 'veteran' || v === 'ace';
}

export function getModeDefaults(mode: GameModeId): { scoreLimit: number; timeLimitSec: number } {
  const meta = MODE_META[mode] ?? MODE_META.ctf;
  return {
    scoreLimit: meta.defaultScoreLimit,
    timeLimitSec: meta.defaultTimeLimitSec,
  };
}

export const DEFAULT_MATCH_SETTINGS: Readonly<MatchSettings> = {
  mapId: DEFAULT_MAP_ID,
  mode: 'ctf',
  teamSize: 5,
  botDifficulty: 'veteran',
  scoreLimit: CTF.WIN_SCORE,
  timeLimitSec: CTF.MATCH_DURATION_SEC,
  friendlyFire: false,
};

export function sanitizeMatchSettings(partial?: Partial<MatchSettings> | null): MatchSettings {
  const mapId = partial && isMapId(partial.mapId) ? partial.mapId : DEFAULT_MAP_ID;
  const mode = partial && isGameModeId(partial.mode) ? partial.mode : 'ctf';
  const defaults = getModeDefaults(mode);
  const rawTeamSize =
    typeof partial?.teamSize === 'number' && Number.isFinite(partial.teamSize)
      ? Math.floor(partial.teamSize)
      : DEFAULT_MATCH_SETTINGS.teamSize;
  const teamSize = mode === 'time_trial' ? 1 : Math.max(1, Math.min(8, rawTeamSize));
  const botDifficulty =
    partial && isBotDifficulty(partial.botDifficulty) ? partial.botDifficulty : 'veteran';
  const rawScore =
    typeof partial?.scoreLimit === 'number' && Number.isFinite(partial.scoreLimit)
      ? Math.floor(partial.scoreLimit)
      : defaults.scoreLimit;
  const scoreLimit = Math.max(1, Math.min(1000, rawScore));
  const rawTime =
    typeof partial?.timeLimitSec === 'number' && Number.isFinite(partial.timeLimitSec)
      ? Math.floor(partial.timeLimitSec)
      : defaults.timeLimitSec;
  const timeLimitSec = Math.max(60, Math.min(3600, rawTime));
  const friendlyFire = Boolean(partial?.friendlyFire);
  return {
    mapId,
    mode,
    teamSize,
    botDifficulty,
    scoreLimit,
    timeLimitSec,
    friendlyFire,
  };
}

export function getBotDifficultyTuning(difficulty: BotDifficulty): BotDifficultyTuning {
  return BOT_DIFFICULTY_TUNING[difficulty] ?? BOT_DIFFICULTY_TUNING.veteran;
}

/**
 * Single-source-of-truth hostility predicate across all 6 modes.
 */
export function areActorsHostile(
  attacker: Pick<ActorState, 'id' | 'team'>,
  target: Pick<ActorState, 'id' | 'team'>,
  mode: GameModeId = 'ctf',
  rabbitCarrierId: string | null = null
): boolean {
  if (attacker.id === target.id) return false;
  if (mode === 'time_trial') return false;
  if (mode === 'dm') return true;
  if (mode === 'rabbit') {
    if (rabbitCarrierId === null) return true; // duel/race while flag is loose
    return attacker.id === rabbitCarrierId || target.id === rabbitCarrierId;
  }
  return attacker.team !== target.team;
}

/**
 * Single-source-of-truth damage permission predicate.
 * Self-damage (disc jumps/impulse) is always allowed; hostile actors are always allowed;
 * same-team non-hostile actors are ONLY allowed when friendlyFire === true.
 */
export function canDamageActor(
  attacker: Pick<ActorState, 'id' | 'team'>,
  victim: Pick<ActorState, 'id' | 'team'>,
  mode: GameModeId = 'ctf',
  rabbitCarrierId: string | null = null,
  friendlyFire = false
): boolean {
  if (attacker.id === victim.id) return true;
  if (mode === 'time_trial') return false;
  if (areActorsHostile(attacker, victim, mode, rabbitCarrierId)) return true;
  return friendlyFire;
}

export function createTimeTrialState(map: MapDefinition = DEFAULT_MAP): TimeTrialState {
  return {
    active: false,
    started: false,
    finished: false,
    nextGateIndex: 0,
    totalGates: map.skiGates.length,
    elapsedSec: 0,
    splitTimes: [],
    peakSpeedMs: 0,
    speedSumMs: 0,
    speedSamples: 0,
    medal: 'none',
  };
}

export function createModeRuntimeState(
  mode: GameModeId = 'ctf',
  map: MapDefinition = DEFAULT_MAP
): ModeRuntimeState {
  const controlPoints: ControlPointState[] = map.controlPoints.map((cp) => ({
    id: cp.id,
    label: cp.label,
    pos: { x: cp.pos.x, y: cp.pos.y, z: cp.pos.z },
    owner: null,
    flipCooldown: 0,
    captureRadius: cp.captureRadius,
  }));
  const tt = createTimeTrialState(map);
  tt.active = mode === 'time_trial';
  return {
    mode,
    rabbitCarrierId: null,
    rabbitScoreAccumSec: 0,
    controlPoints,
    cnhAccum: { crimson_talon: 0, azure_spire: 0 },
    dndStructureCooldowns: {},
    dndBleedAccum: { crimson_talon: 0, azure_spire: 0 },
    timeTrial: tt,
    winnerActorId: null,
    winnerActorName: null,
  };
}

export type ModeEvent =
  | {
      type: 'control_point_captured';
      cpId: string;
      label: string;
      team: Team;
      actorId: string;
      actorName: string;
    }
  | {
      type: 'rabbit_grab';
      actorId: string;
      actorName: string;
      team: Team;
    }
  | {
      type: 'rabbit_drop';
      actorId: string;
      actorName: string;
      passed?: boolean;
    }
  | {
      type: 'rabbit_return';
    }
  | {
      type: 'overtime_start';
      durationSec: number;
    }
  | {
      type: 'dnd_structure_scored';
      scoringTeam: Team;
      structureKind: 'generator' | 'radar' | 'turret' | 'terminal';
      points: number;
      newScore: number;
    }
  | {
      type: 'time_trial_gate';
      gateIndex: number;
      totalGates: number;
      elapsedSec: number;
    }
  | {
      type: 'time_trial_finish';
      elapsedSec: number;
      medal: 'gold' | 'silver' | 'bronze' | 'none';
      peakSpeedMs: number;
    }
  | {
      type: 'mode_match_end';
      mode: GameModeId;
      winnerTeam: Team | 'draw' | null;
      winnerActorId: string | null;
      winnerActorName: string | null;
    };

export function computeTimeTrialMedal(
  elapsedSec: number,
  par: { gold: number; silver: number; bronze: number }
): 'gold' | 'silver' | 'bronze' | 'none' {
  if (elapsedSec <= par.gold) return 'gold';
  if (elapsedSec <= par.silver) return 'silver';
  if (elapsedSec <= par.bronze) return 'bronze';
  return 'none';
}

export function buildMatchSummary(opts: {
  map: MapDefinition;
  mode: GameModeId;
  actors: readonly ActorState[];
  score: Record<Team, number>;
  winnerTeam: Team | 'draw' | null;
  winnerActorId: string | null;
  winnerActorName: string | null;
  durationSec: number;
  timeTrial?: TimeTrialState | null;
  personalBestSec?: number | null;
}): MatchSummaryPayload {
  const { map, mode, actors, score, winnerTeam, winnerActorId, winnerActorName, durationSec } = opts;
  const rows: MatchPlayerStatRow[] = actors.map((a) => {
    const caps = a.flagCaps ?? a.caps ?? 0;
    const returns = a.flagReturns ?? 0;
    const bp = a.bluePlates ?? 0;
    const genKills = a.genKills ?? 0;
    const computedScore =
      a.score !== undefined && a.score > 0
        ? Math.round(a.score)
        : Math.max(0, a.kills * 10 + caps * 50 + returns * 15 + bp * 20 + genKills * 35);
    return {
      id: a.id,
      name: a.name,
      team: a.team,
      score: computedScore,
      kills: a.kills,
      deaths: a.deaths,
      caps,
      flagReturns: returns,
      bluePlates: bp,
      midairHits: a.midairHits ?? 0,
      genKills,
      topSpeedMs: Math.round((a.topSpeedMs ?? 0) * 10) / 10,
      isPlayer: a.isPlayer,
    };
  });

  rows.sort((a, b) => b.score - a.score || b.kills - a.kills || a.deaths - b.deaths);

  const accolades: MatchAccoladeAward[] = [];
  if (rows.length > 0) {
    const mvp = rows[0];
    accolades.push({
      id: 'mvp',
      title: 'MVP',
      winnerName: mvp.name,
      winnerTeam: mvp.team,
      valueText: `${mvp.score} PTS`,
    });

    const bpWinner = [...rows].sort((a, b) => b.bluePlates - a.bluePlates || b.midairHits - a.midairHits)[0];
    if (bpWinner && (bpWinner.bluePlates > 0 || bpWinner.midairHits > 0)) {
      accolades.push({
        id: 'blue_plate',
        title: 'BLUE PLATE ACE',
        winnerName: bpWinner.name,
        winnerTeam: bpWinner.team,
        valueText:
          bpWinner.bluePlates > 0
            ? `${bpWinner.bluePlates} BLUE PLATE${bpWinner.bluePlates === 1 ? '' : 'S'}`
            : `${bpWinner.midairHits} MIDAIR${bpWinner.midairHits === 1 ? '' : 'S'}`,
      });
    }

    const flagWinner = [...rows].sort(
      (a, b) => b.caps * 3 + b.flagReturns - (a.caps * 3 + a.flagReturns)
    )[0];
    if (flagWinner && (flagWinner.caps > 0 || flagWinner.flagReturns > 0)) {
      accolades.push({
        id: 'flag_runner',
        title: 'FLAG RUNNER',
        winnerName: flagWinner.name,
        winnerTeam: flagWinner.team,
        valueText: `${flagWinner.caps} CAP${flagWinner.caps === 1 ? '' : 'S'} • ${flagWinner.flagReturns} RET`,
      });
    }

    const speedWinner = [...rows].sort((a, b) => b.topSpeedMs - a.topSpeedMs)[0];
    if (speedWinner && speedWinner.topSpeedMs > 0) {
      accolades.push({
        id: 'speed_demon',
        title: 'SPEED DEMON',
        winnerName: speedWinner.name,
        winnerTeam: speedWinner.team,
        valueText: `${speedWinner.topSpeedMs.toFixed(1)} M/S`,
      });
    }

    const sabWinner = [...rows].sort((a, b) => b.genKills - a.genKills)[0];
    if (sabWinner && sabWinner.genKills > 0) {
      accolades.push({
        id: 'saboteur',
        title: 'SABOTEUR',
        winnerName: sabWinner.name,
        winnerTeam: sabWinner.team,
        valueText: `${sabWinner.genKills} BASE KILL${sabWinner.genKills === 1 ? '' : 'S'}`,
      });
    }
  }

  let ttPayload: MatchSummaryPayload['timeTrial'] = null;
  if (mode === 'time_trial' && opts.timeTrial) {
    const tt = opts.timeTrial;
    ttPayload = {
      elapsedSec: Math.round(tt.elapsedSec * 100) / 100,
      medal: tt.medal,
      splitTimes: tt.splitTimes.map((s) => Math.round(s * 100) / 100),
      peakSpeedMs: Math.round(tt.peakSpeedMs * 10) / 10,
      avgSpeedMs:
        tt.speedSamples > 0 ? Math.round((tt.speedSumMs / tt.speedSamples) * 10) / 10 : 0,
      personalBestSec: opts.personalBestSec ?? null,
    };
  }

  return {
    mapId: map.id,
    mapName: map.name,
    mode,
    modeName: MODE_META[mode].name,
    winnerTeam,
    winnerActorId,
    winnerActorName,
    score: { ...score },
    durationSec: Math.max(0, Math.round(durationSec)),
    accolades,
    rows,
    timeTrial: ttPayload,
  };
}
