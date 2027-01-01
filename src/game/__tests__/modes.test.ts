import { describe, expect, it } from 'vitest';
import { PHYSICS } from '../config';
import { MAPS } from '../maps';
import {
  areActorsHostile,
  BOT_DIFFICULTY_TUNING,
  buildMatchSummary,
  canDamageActor,
  DND_SCORING,
  GAME_MODE_ORDER,
  getBotDifficultyTuning,
  RABBIT_SCORING,
  sanitizeMatchSettings,
} from '../modes';
import { checkMineShotDetonation, stepMines } from '../deployables';
import { MatchSimulation } from '../sim';
import type { PlayerCommand } from '../types';
import { applyDamageToActor, tryFireWeapon, type WeaponEvent } from '../weapons';

function makeCmd(seq: number, overrides: Partial<PlayerCommand> = {}): PlayerCommand {
  return {
    seq,
    tick: seq,
    forward: 0,
    right: 0,
    jumpPressed: false,
    jet: false,
    yaw: 0,
    pitch: 0,
    fire: false,
    weapon: 'discus',
    ...overrides,
  };
}

describe('Classic Game Modes, Difficulty, Friendly Fire & Accolades (STARCREST-079)', () => {
  it('sanitizes match settings and exposes distinct Rookie / Veteran / Ace bot difficulty tuning', () => {
    expect(GAME_MODE_ORDER).toEqual(['ctf', 'rabbit', 'cnh', 'dnd', 'dm', 'time_trial']);
    const s = sanitizeMatchSettings({
      mapId: 'skybridge_canyon',
      mode: 'cnh',
      teamSize: 99,
      botDifficulty: 'ace',
      scoreLimit: 9999,
      timeLimitSec: 10,
      friendlyFire: true,
    });
    expect(s.mapId).toBe('skybridge_canyon');
    expect(s.mode).toBe('cnh');
    expect(s.teamSize).toBeLessThanOrEqual(8);
    expect(s.botDifficulty).toBe('ace');
    expect(s.friendlyFire).toBe(true);

    const rookie = getBotDifficultyTuning('rookie');
    const vet = getBotDifficultyTuning('veteran');
    const ace = getBotDifficultyTuning('ace');
    // Monotonic progression across all 8 BotDifficultyTuning parameters (STARCREST-172)
    expect(rookie.aimJitterRad).toBeGreaterThan(vet.aimJitterRad);
    expect(vet.aimJitterRad).toBeGreaterThan(ace.aimJitterRad);
    expect(rookie.leadFactor).toBeLessThan(vet.leadFactor);
    expect(vet.leadFactor).toBeLessThan(ace.leadFactor);
    expect(rookie.fireCooldownMult).toBeGreaterThan(vet.fireCooldownMult);
    expect(vet.fireCooldownMult).toBeGreaterThan(ace.fireCooldownMult);
    expect(rookie.skiAggression).toBeLessThan(vet.skiAggression);
    expect(vet.skiAggression).toBeLessThan(ace.skiAggression);
    expect(rookie.turnRateRad).toBeLessThan(vet.turnRateRad);
    expect(vet.turnRateRad).toBeLessThan(ace.turnRateRad);
    expect(rookie.reactionDelaySec).toBeGreaterThan(vet.reactionDelaySec);
    expect(vet.reactionDelaySec).toBeGreaterThan(ace.reactionDelaySec);
    expect(rookie.engageRangeScale).toBeLessThan(vet.engageRangeScale);
    expect(vet.engageRangeScale).toBeLessThan(ace.engageRangeScale);
    expect(rookie.burstDuty).toBeLessThan(vet.burstDuty);
    expect(vet.burstDuty).toBeLessThan(ace.burstDuty);
    expect(BOT_DIFFICULTY_TUNING.ace.fireCooldownMult).toBeLessThan(
      BOT_DIFFICULTY_TUNING.rookie.fireCooldownMult
    );
  });

  it('scales real bot fire cadence across rookie < veteran < ace on Discus and Chaingun in MatchSimulation (STARCREST-172)', () => {
    const measureShots = (difficulty: 'rookie' | 'veteran' | 'ace', weapon: 'discus' | 'chaingun'): number => {
      const sim = new MatchSimulation({
        seed: 172,
        mapId: 'mistfall_valley',
        mode: 'dm',
        teamSize: 1,
        botDifficulty: difficulty,
        botBackfill: true,
        scoreLimit: 50,
      });
      const target = sim.addHumanPlayer('human-target', 'Target', 'crimson_talon');
      const bot = sim.actors.find((a) => !a.isPlayer && a.team !== target.team)!;
      expect(bot).toBeDefined();

      // Open valley, 40m apart with clear LOS
      const bx = 30;
      const bz = 40;
      const tx = 30;
      const tz = 0;
      bot.pos = { x: bx, y: sim.map.getHeight(bx, bz), z: bz };
      bot.vel = { x: 0, y: 0, z: 0 };
      bot.yaw = 0;
      bot.pitch = 0;
      bot.loadoutSlots = [weapon];
      bot.weapon = weapon;
      bot.ammo[weapon] = 999;

      target.pos = { x: tx, y: sim.map.getHeight(tx, tz), z: tz };
      target.vel = { x: 0, y: 0, z: 0 };
      target.health = 10000;
      target.maxHealth = 10000;

      let shots = 0;
      const steps = 360; // 6.0 seconds at 60Hz
      for (let i = 0; i < steps; i++) {
        // Keep actors pinned in clear 40m lane & alive so we isolate pure fire cadence
        bot.pos.x = bx;
        bot.pos.z = bz;
        bot.pos.y = sim.map.getHeight(bx, bz);
        bot.vel.x = 0;
        bot.vel.y = 0;
        bot.vel.z = 0;
        bot.ammo[weapon] = 999;
        target.pos.x = tx;
        target.pos.z = tz;
        target.pos.y = sim.map.getHeight(tx, tz);
        target.vel.x = 0;
        target.vel.y = 0;
        target.vel.z = 0;
        target.health = 10000;
        target.alive = true;

        const out = sim.step(PHYSICS.FIXED_DT, new Map([[target.id, makeCmd(i + 1)]]));
        for (const ev of out) {
          if (ev.kind === 'weapon' && ev.event.type === 'fire' && ev.event.shooterId === bot.id) {
            shots++;
          }
        }
      }
      return shots;
    };

    const discusRookie = measureShots('rookie', 'discus');
    const discusVet = measureShots('veteran', 'discus');
    const discusAce = measureShots('ace', 'discus');
    expect(discusRookie).toBeGreaterThan(0);
    expect(discusRookie).toBeLessThan(discusVet);
    expect(discusVet).toBeLessThan(discusAce);

    const cgRookie = measureShots('rookie', 'chaingun');
    const cgVet = measureShots('veteran', 'chaingun');
    const cgAce = measureShots('ace', 'chaingun');
    expect(cgRookie).toBeGreaterThan(0);
    expect(cgRookie).toBeLessThan(cgVet);
    expect(cgVet).toBeLessThan(cgAce);
  });

  it('Rabbit mode spawns single midfield flag, awards +2/s hold points & +5 kill-the-Rabbit bonus, and ends at scoreLimit', () => {
    const sim = new MatchSimulation({
      seed: 901,
      mapId: 'mistfall_valley',
      mode: 'rabbit',
      teamSize: 2,
      scoreLimit: 12,
      botBackfill: false,
    });
    const p1 = sim.addHumanPlayer('p1', 'Bunny', 'crimson_talon');
    const p2 = sim.addHumanPlayer('p2', 'Hunter', 'azure_spire');

    // Move p1 onto the midfield Rabbit flag
    const flag = sim.ctf.flags.crimson_talon;
    expect(flag.status).toBe('AT_BASE');
    expect(Math.hypot(flag.pos.x - sim.map.midfieldStation.x, flag.pos.z - sim.map.midfieldStation.z)).toBeLessThan(1.0);
    p1.pos = { x: flag.pos.x, y: flag.pos.y, z: flag.pos.z };
    const empty = new Map<string, PlayerCommand>();
    sim.step(PHYSICS.FIXED_DT, empty);
    expect(sim.modeState.rabbitCarrierId).toBe(p1.id);

    // Hold for 1.1s -> awards +2 points (+1 every 0.5s)
    for (let i = 0; i < 66; i++) {
      sim.step(PHYSICS.FIXED_DT, empty);
    }
    expect(p1.score ?? 0).toBeGreaterThanOrEqual(2);
    expect(areActorsHostile(p2, p1, 'rabbit', p1.id)).toBe(true);

    // Second sim: Slayer kills Rabbit carrier -> +5 kill-the-Rabbit bonus & instant win at scoreLimit=5
    const sim2 = new MatchSimulation({
      seed: 902,
      mode: 'rabbit',
      teamSize: 1,
      scoreLimit: 5,
      botBackfill: false,
    });
    const rCarrier = sim2.addHumanPlayer('rc', 'Carrier', 'crimson_talon');
    const rHunter = sim2.addHumanPlayer('rh', 'Slayer', 'azure_spire');
    const f2 = sim2.ctf.flags.crimson_talon;
    rCarrier.pos = { x: f2.pos.x, y: f2.pos.y, z: f2.pos.z };
    sim2.step(PHYSICS.FIXED_DT, empty);
    expect(sim2.modeState.rabbitCarrierId).toBe(rCarrier.id);

    rCarrier.health = 10;
    rCarrier.vel = { x: 0, y: 0, z: 0 };
    rHunter.pos = { x: rCarrier.pos.x, y: rCarrier.pos.y, z: rCarrier.pos.z + 3 };
    rHunter.vel = { x: 0, y: 0, z: 0 };
    rHunter.yaw = 0;
    rHunter.pitch = 0;
    for (let i = 1; i <= 15; i++) {
      sim2.step(
        PHYSICS.FIXED_DT,
        new Map<string, PlayerCommand>([
          ['rh', makeCmd(i, { fire: i === 1, yaw: 0, pitch: 0, weapon: 'discus' })],
        ])
      );
    }
    expect(rHunter.score ?? 0).toBeGreaterThanOrEqual(5);
    expect(sim2.ctf.winner).not.toBeNull();
    expect(sim2.modeState.winnerActorId).toBe(rHunter.id);
  });

  it('Capture & Hold (C&H) flips control nodes, enforces 2s cooldown, ticks +1/s, and wins at scoreLimit', () => {
    const sim = new MatchSimulation({
      seed: 903,
      mapId: 'skybridge_canyon',
      mode: 'cnh',
      teamSize: 1,
      scoreLimit: 3,
      botBackfill: false,
    });
    const capper = sim.addHumanPlayer('c1', 'NodeCap', 'crimson_talon');
    const cp0 = sim.modeState.controlPoints[0];
    expect(cp0.owner).toBeNull();
    const empty = new Map<string, PlayerCommand>();

    capper.pos = { x: cp0.pos.x, y: cp0.pos.y, z: cp0.pos.z };
    sim.step(PHYSICS.FIXED_DT, empty);
    expect(cp0.owner).toBe('crimson_talon');
    expect(cp0.flipCooldown).toBeGreaterThan(1.5);

    // Enemy touching during cooldown cannot flip immediately
    const enemy = sim.addHumanPlayer('e1', 'Breaker', 'azure_spire');
    capper.pos = { x: 0, y: 40, z: 250 };
    enemy.pos = { x: cp0.pos.x, y: cp0.pos.y, z: cp0.pos.z };
    sim.step(PHYSICS.FIXED_DT, empty);
    expect(cp0.owner).toBe('crimson_talon');

    // Step ~3.4s with Crimson holding node
    enemy.pos = { x: 0, y: 40, z: -250 };
    for (let i = 0; i < 205; i++) sim.step(PHYSICS.FIXED_DT, empty);
    expect(sim.ctf.score.crimson_talon).toBeGreaterThanOrEqual(3);
    expect(sim.ctf.winner).not.toBeNull();
    expect(sim.ctf.winner).toBe('crimson_talon');
  });

  it('Destroy & Defend (D&D) awards objective points for enemy Generator destruction and enforces 20s anti-farm cooldown', () => {
    const sim = new MatchSimulation({
      seed: 904,
      mapId: 'mistfall_valley',
      mode: 'dnd',
      teamSize: 1,
      scoreLimit: 100,
      botBackfill: false,
    });
    const sab = sim.addHumanPlayer('s1', 'Saboteur', 'crimson_talon');
    const azGen = sim.baseSystems.teams.azure_spire.generator;
    azGen.health = 20;

    sab.pos = { x: azGen.pos.x, y: azGen.pos.y - 0.5, z: azGen.pos.z + 3.0 };
    sab.yaw = 0;
    sab.pitch = 0;
    for (let i = 1; i <= 15; i++) {
      sim.step(
        PHYSICS.FIXED_DT,
        new Map<string, PlayerCommand>([
          ['s1', makeCmd(i, { fire: i === 1, yaw: 0, pitch: 0, weapon: 'discus' })],
        ])
      );
    }
    expect(azGen.online).toBe(false);
    expect(sim.ctf.score.crimson_talon).toBeGreaterThanOrEqual(DND_SCORING.GENERATOR);
    expect(sab.genKills ?? 0).toBeGreaterThanOrEqual(1);
    expect(sim.modeState.dndStructureCooldowns['azure_spire_gen']).toBeGreaterThan(15);
  });

  it('Deathmatch (DM) treats all players as FFA hostiles, scores kills, and wins at scoreLimit', () => {
    const sim = new MatchSimulation({
      seed: 905,
      mapId: 'sunscorch_basin',
      mode: 'dm',
      teamSize: 2,
      scoreLimit: 1,
      botBackfill: false,
    });
    const a = sim.addHumanPlayer('da', 'DuelA', 'crimson_talon');
    const b = sim.addHumanPlayer('db', 'DuelB', 'crimson_talon');
    expect(areActorsHostile(a, b, 'dm', null)).toBe(true);

    b.health = 10;
    b.pos = { x: 0, y: sim.map.getHeight(0, 0), z: 0 };
    b.vel = { x: 0, y: 0, z: 0 };
    a.pos = { x: 0, y: b.pos.y, z: 3 };
    a.vel = { x: 0, y: 0, z: 0 };
    a.yaw = 0;
    a.pitch = 0;
    for (let i = 1; i <= 15; i++) {
      sim.step(
        PHYSICS.FIXED_DT,
        new Map<string, PlayerCommand>([
          ['da', makeCmd(i, { fire: i === 1, yaw: 0, pitch: 0, weapon: 'discus' })],
        ])
      );
    }
    expect(a.kills).toBe(1);
    expect(sim.ctf.winner).not.toBeNull();
    expect(sim.modeState.winnerActorId).toBe(a.id);
  });

  it('Ski Time-Trial spawns zero bots, advances sequential gates to Gold medal, and supports instant restart', () => {
    const sim = new MatchSimulation({
      seed: 906,
      mapId: 'sunscorch_basin',
      mode: 'time_trial',
      botBackfill: true,
    });
    const racer = sim.addHumanPlayer('r1', 'Racer', 'crimson_talon');
    expect(sim.actors.length).toBe(1);
    expect(sim.modeState.timeTrial?.totalGates).toBe(10);
    const empty = new Map<string, PlayerCommand>();

    for (let i = 0; i < sim.map.skiGates.length; i++) {
      const g = sim.map.skiGates[i];
      racer.pos = { x: g.pos.x, y: g.pos.y, z: g.pos.z };
      sim.step(PHYSICS.FIXED_DT, empty);
    }
    expect(sim.modeState.timeTrial?.finished).toBe(true);
    expect(sim.modeState.timeTrial?.medal).toBe('gold');
    expect(sim.ctf.winner).not.toBeNull();

    sim.restartTimeTrial(racer);
    expect(sim.ctf.winner).toBeNull();
    expect(sim.modeState.timeTrial?.finished).toBe(false);
    expect(sim.modeState.timeTrial?.nextGateIndex).toBe(0);
    expect(sim.modeState.timeTrial?.elapsedSec).toBe(0);
  });

  it('Friendly Fire toggle blocks teammate damage when false and allows + flags teamkill when true', () => {
    const simOff = new MatchSimulation({
      seed: 907,
      mode: 'ctf',
      teamSize: 2,
      botBackfill: false,
      friendlyFire: false,
    });
    const f1 = simOff.addHumanPlayer('f1', 'Ally1', 'crimson_talon');
    const f2 = simOff.addHumanPlayer('f2', 'Ally2', 'crimson_talon');
    expect(canDamageActor(f1, f2, 'ctf', null, false)).toBe(false);
    expect(canDamageActor(f1, f2, 'ctf', null, true)).toBe(true);

    const evOff: WeaponEvent[] = [];
    const hpBefore = f2.health;
    applyDamageToActor(
      f2,
      f1.id,
      f1.team,
      'discus',
      60,
      true,
      false,
      evOff,
      f1.pos,
      f1.pos,
      false,
      false,
      { mode: 'ctf', rabbitCarrierId: null, friendlyFire: false }
    );
    expect(f2.health).toBe(hpBefore);

    const evOn: WeaponEvent[] = [];
    f2.health = 20;
    applyDamageToActor(
      f2,
      f1.id,
      f1.team,
      'discus',
      60,
      true,
      false,
      evOn,
      f1.pos,
      f1.pos,
      false,
      false,
      { mode: 'ctf', rabbitCarrierId: null, friendlyFire: true }
    );
    expect(f2.alive).toBe(false);
    const killEv = evOn.find((e) => e.type === 'kill');
    expect(killEv && killEv.type === 'kill' && killEv.teamkill).toBe(true);
  });

  it('buildMatchSummary computes all 5 accolades and sorted stat rows', () => {
    const sim = new MatchSimulation({ seed: 908, mode: 'ctf', teamSize: 2, botBackfill: true });
    const p1 = sim.addHumanPlayer('p1', 'AcePlayer', 'crimson_talon');
    const p2 = sim.addHumanPlayer('p2', 'Speedster', 'azure_spire');
    p1.kills = 9;
    p1.score = 180;
    p1.bluePlates = 4;
    p1.flagCaps = 2;
    p1.genKills = 2;
    p2.topSpeedMs = 74.2;
    p2.kills = 4;
    p2.score = 60;

    const summary = buildMatchSummary({
      map: MAPS.mistfall_valley,
      mode: 'ctf',
      winnerTeam: 'crimson_talon',
      winnerActorId: null,
      winnerActorName: null,
      score: { crimson_talon: 5, azure_spire: 2 },
      actors: sim.actors,
      durationSec: 240,
    });
    expect(summary.accolades.find((a) => a.id === 'mvp')?.winnerName).toBe('AcePlayer');
    expect(summary.accolades.find((a) => a.id === 'blue_plate')?.winnerName).toBe('AcePlayer');
    expect(summary.accolades.find((a) => a.id === 'flag_runner')?.winnerName).toBe('AcePlayer');
    expect(summary.accolades.find((a) => a.id === 'speed_demon')?.winnerName).toBe('Speedster');
    expect(summary.accolades.find((a) => a.id === 'saboteur')?.winnerName).toBe('AcePlayer');
    expect(summary.rows[0].name).toBe('AcePlayer');
  });

  it('P1-REV-1: proximity mines and mine-discs forward combatRules in DM (FFA) and Friendly Fire', () => {
    // 1. Proximity mine in DM damages an opponent sharing the owner's team slot
    const dmSim = new MatchSimulation({
      seed: 910,
      mode: 'dm',
      teamSize: 2,
      botBackfill: false,
    });
    const owner = dmSim.addHumanPlayer('m1', 'Miner', 'crimson_talon');
    const foeSameSlot = dmSim.addHumanPlayer('m2', 'SameTeamFoe', 'crimson_talon');
    const gy = dmSim.map.getHeight(10, 10);
    owner.pos = { x: 100, y: dmSim.map.getHeight(100, 100), z: 100 };
    foeSameSlot.pos = { x: 10, y: gy, z: 10 };
    const hpBefore = foeSameSlot.health;
    dmSim.mines.push({
      id: 1,
      ownerId: owner.id,
      team: owner.team,
      pos: { x: 10.5, y: gy + 0.12, z: 10 },
      vel: { x: 0, y: 0, z: 0 },
      age: 2.0,
      maxAge: 45,
      armed: true,
      grounded: true,
      active: true,
    });
    const dmEvents: WeaponEvent[] = [];
    stepMines(dmSim.mines, dmSim.actors, dmSim.colliders, PHYSICS.FIXED_DT, undefined, dmEvents, undefined, dmSim.map, {
      mode: 'dm',
      rabbitCarrierId: null,
      friendlyFire: false,
    });
    expect(foeSameSlot.health).toBeLessThan(hpBefore);

    // 2. Mine-disc respects friendlyFire: false (0 team dmg) vs true (>0 team dmg)
    const testMineDisc = (friendlyFire: boolean): number => {
      const ctfSim = new MatchSimulation({
        seed: 911,
        mode: 'ctf',
        teamSize: 2,
        friendlyFire,
        botBackfill: false,
      });
      const shooter = ctfSim.addHumanPlayer('s1', 'Shooter', 'crimson_talon');
      const ally = ctfSim.addHumanPlayer('s2', 'Ally', 'crimson_talon');
      const y = ctfSim.map.getHeight(24, 0);
      shooter.pos = { x: 24, y, z: 25 };
      ally.pos = { x: 24, y, z: 0 };
      const startHp = ally.health;
      ctfSim.mines.push({
        id: 2,
        ownerId: shooter.id,
        team: shooter.team,
        pos: { x: 24, y: y + 1.0, z: 1.0 },
        vel: { x: 0, y: 0, z: 0 },
        age: 1.0,
        maxAge: 45,
        armed: true,
        grounded: false,
        active: true,
      });
      const evs: WeaponEvent[] = [];
      const hit = checkMineShotDetonation(
        { x: 24, y: y + 1.0, z: 15 },
        { x: 24, y: y + 1.0, z: -5 },
        shooter.id,
        shooter.team,
        'discus',
        ctfSim.mines,
        ctfSim.actors,
        ctfSim.colliders,
        undefined,
        evs,
        undefined,
        { mode: 'ctf', rabbitCarrierId: null, friendlyFire }
      );
      expect(hit).not.toBeNull();
      return startHp - ally.health;
    };
    expect(testMineDisc(false)).toBe(0);
    expect(testMineDisc(true)).toBeGreaterThan(0);

    // 3. Hitscan laser airshot on airborne teammate under friendlyFire: true does not award midairHits
    const ffSim = new MatchSimulation({
      seed: 912,
      mode: 'ctf',
      teamSize: 2,
      friendlyFire: true,
      botBackfill: false,
    });
    const sniper = ffSim.addHumanPlayer('sn1', 'Sniper', 'crimson_talon');
    const airborneAlly = ffSim.addHumanPlayer('sn2', 'Flyer', 'crimson_talon');
    const y0 = ffSim.map.getHeight(0, 0);
    sniper.pack = 'energy';
    sniper.weapon = 'laser';
    sniper.energy = 100;
    sniper.pos = { x: 0, y: y0 + 20, z: 10 };
    airborneAlly.pos = { x: 0, y: y0 + 20, z: 0 };
    airborneAlly.grounded = false;
    const hitEvents: WeaponEvent[] = [];
    tryFireWeapon(
      sniper,
      { x: 0, y: 0, z: -1 },
      ffSim.projectiles,
      { value: 1 },
      hitEvents,
      undefined,
      ffSim.actors,
      ffSim.colliders,
      undefined,
      undefined,
      undefined,
      ffSim.map,
      { mode: 'ctf', rabbitCarrierId: null, friendlyFire: true }
    );
    const hitEv = hitEvents.find((e) => e.type === 'hit');
    expect(hitEv && hitEv.type === 'hit' && hitEv.airshot).toBe(false);
    expect(sniper.midairHits ?? 0).toBe(0);
  });

  it('P1-REV-3: concussion grenade strips the Rabbit flag from both crimson_talon and azure_spire carriers', () => {
    const verifyRabbitConcuss = (carrierTeam: 'crimson_talon' | 'azure_spire') => {
      const sim = new MatchSimulation({
        seed: 913,
        mode: 'rabbit',
        teamSize: 2,
        botBackfill: false,
      });
      const carrier = sim.addHumanPlayer('rc', 'Bunny', carrierTeam);
      const hunter = sim.addHumanPlayer('rh', 'Chaser', carrierTeam === 'crimson_talon' ? 'azure_spire' : 'crimson_talon');
      const rf = sim.ctf.flags.crimson_talon;
      const empty = new Map<string, PlayerCommand>();

      carrier.pos = { x: rf.pos.x, y: rf.pos.y, z: rf.pos.z };
      hunter.pos = { x: rf.pos.x + 80, y: sim.map.getHeight(rf.pos.x + 80, rf.pos.z), z: rf.pos.z };
      sim.step(PHYSICS.FIXED_DT, empty);
      expect(sim.modeState.rabbitCarrierId).toBe(carrier.id);
      expect(rf.status).toBe('CARRIED');

      // Place a concussion belt grenade right next to carrier about to expire
      carrier.vel = { x: 0, y: 0, z: 0 };
      const gPos = { x: carrier.pos.x + 0.5, y: carrier.pos.y + 1.0, z: carrier.pos.z };
      sim.projectiles.push({
        id: 99,
        ownerId: hunter.id,
        team: hunter.team,
        weapon: 'grenade',
        beltKind: 'impulse',
        pos: { ...gPos },
        prevPos: { ...gPos },
        vel: { x: 0, y: 0, z: 0 },
        age: 1.99,
        maxAge: 2.0,
        bouncesLeft: 0,
        active: true,
      });

      const events = [
        ...sim.step(PHYSICS.FIXED_DT, empty),
        ...sim.step(PHYSICS.FIXED_DT, empty),
      ];
      expect(sim.modeState.rabbitCarrierId).toBeNull();
      expect(rf.status).toBe('DROPPED');
      expect(rf.dropTimer).toBeGreaterThan(RABBIT_SCORING.DROP_RETURN_SEC - 1.0);
      expect(rf.dropTimer).toBeLessThanOrEqual(RABBIT_SCORING.DROP_RETURN_SEC);
      expect(rf.pickupLockoutId).toBe(carrier.id);
      expect(rf.pickupLockoutTimer ?? 0).toBeGreaterThan(1.0);
      expect(
        events.some((e) => e.kind === 'mode' && e.event.type === 'rabbit_drop' && e.event.actorId === carrier.id)
      ).toBe(true);
    };

    verifyRabbitConcuss('crimson_talon');
    verifyRabbitConcuss('azure_spire');
  });

  it('P1-REV-5: base turret piloting and base structure destruction are disabled in DM, Rabbit, and Time-Trial', () => {
    for (const mode of ['dm', 'rabbit', 'time_trial'] as const) {
      const sim = new MatchSimulation({
        seed: 914,
        mode,
        teamSize: 1,
        botBackfill: false,
      });
      const p1 = sim.addHumanPlayer('p1', 'Tester', 'crimson_talon');
      const baseTurret = sim.baseSystems.teams.crimson_talon.turrets[0];
      expect(baseTurret).toBeDefined();
      expect(sim.setTurretControl(p1.id, baseTurret.id)).toBe(false);
      expect(p1.controlledTurretId).toBeNull();
    }

    // Detonating a mortar right next to enemy base generator in DM deals 0 structure damage
    const dmSim = new MatchSimulation({
      seed: 915,
      mode: 'dm',
      teamSize: 1,
      botBackfill: false,
    });
    const attacker = dmSim.addHumanPlayer('a1', 'Bomber', 'crimson_talon');
    const enemyGen = dmSim.baseSystems.teams.azure_spire.generator;
    const hpBefore = enemyGen.health;
    const mPos = { x: enemyGen.pos.x, y: enemyGen.pos.y + 2.2, z: enemyGen.pos.z + 0.5 };
    dmSim.projectiles.push({
      id: 101,
      ownerId: attacker.id,
      team: attacker.team,
      weapon: 'mortar',
      pos: { ...mPos },
      prevPos: { ...mPos },
      vel: { x: 0, y: 0, z: 0 },
      age: 4.99,
      maxAge: 5.0,
      bouncesLeft: 0,
      active: true,
    });
    dmSim.step(PHYSICS.FIXED_DT, new Map());
    expect(enemyGen.health).toBe(hpBefore);
    expect(enemyGen.online).toBe(true);
  });
});
