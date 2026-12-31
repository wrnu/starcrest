import { describe, expect, it } from 'vitest';
import { MAP_ORDER } from '../../game/maps';
import { MatchSimulation } from '../../game/sim';
import {
  decodeServerSnapshot,
  isServerControlMessage,
  parseClientControlMessage,
  PROTOCOL_VERSION,
  type ServerControlMessage,
  type ServerSnapshot,
} from '../protocol';
import {
  buildMapVoteCandidates,
  computeMapVoteTallies,
  MatchRoom,
  type RoomClientSocket,
} from '../../../server/src/room';
import { RoomManager } from '../../../server/src/roomManager';
import { NetClient } from '../client';
import type { INetTransport } from '../transport';

function createFakeSocket(clientId: string, callsign: string): RoomClientSocket & {
  jsonOut: ServerControlMessage[];
  snapshots: ServerSnapshot[];
} {
  const jsonOut: ServerControlMessage[] = [];
  const snapshots: ServerSnapshot[] = [];
  return {
    clientId,
    callsign,
    pingMs: 0,
    jsonOut,
    snapshots,
    sendBinary(data: Uint8Array) {
      const snap = decodeServerSnapshot(data);
      if (snap) snapshots.push(snap);
    },
    sendJson(msg: ServerControlMessage) {
      jsonOut.push(msg);
    },
  };
}

describe('MP Post-Match Map & Mode Voting + Seamless Rotation (STARCREST-112)', () => {
  it('keeps PROTOCOL_VERSION = 5 and validates additive map_vote / map_vote_state / preferredMode strictly', () => {
    expect(PROTOCOL_VERSION).toBe(5);

    const parseObj = (obj: unknown) => parseClientControlMessage(JSON.stringify(obj));
    expect(parseObj({ type: 'map_vote', candidateIndex: 0 })).toEqual({
      type: 'map_vote',
      candidateIndex: 0,
    });
    expect(parseObj({ type: 'map_vote', candidateIndex: 2 })).toEqual({
      type: 'map_vote',
      candidateIndex: 2,
    });
    // Reject out-of-bounds, negative, non-integer, null/NaN, and string payloads
    expect(parseObj({ type: 'map_vote', candidateIndex: -1 })).toBeNull();
    expect(parseObj({ type: 'map_vote', candidateIndex: 8 })).toBeNull();
    expect(parseObj({ type: 'map_vote', candidateIndex: 99 })).toBeNull();
    expect(parseObj({ type: 'map_vote', candidateIndex: 1.5 })).toBeNull();
    expect(parseObj({ type: 'map_vote', candidateIndex: null })).toBeNull();
    expect(parseObj({ type: 'map_vote', candidateIndex: '1' })).toBeNull();

    expect(
      parseObj({ type: 'room_join', quickPlay: true, preferredMode: 'cnh' })
    ).toEqual({
      type: 'room_join',
      code: undefined,
      quickPlay: true,
      preferredTeam: undefined,
      preferredMode: 'cnh',
      spectator: false,
    });

    expect(
      isServerControlMessage({
        type: 'map_vote_state',
        vote: { candidates: [], tallies: [], endsAtMs: 0, winningIndex: 0 },
      })
    ).toBe(true);
  });

  it('generates 3 distinct rotated candidates covering all 3 other arenas + wildcard mode rotation', () => {
    for (const mapId of MAP_ORDER) {
      const cands = buildMapVoteCandidates(mapId, 'ctf');
      expect(cands).toHaveLength(3);
      const maps = new Set(cands.map((c) => c.mapId));
      expect(maps.size).toBe(3);
      expect(maps.has(mapId)).toBe(false);
      // Candidates 0 and 1 keep current mode; candidate 2 rotates to an alternate MP mode
      expect(cands[0].mode).toBe('ctf');
      expect(cands[1].mode).toBe('ctf');
      expect(cands[2].mode).not.toBe('ctf');
    }
  });

  it('tallies votes accurately, breaks ties by lowest index, and falls back to Candidate 0 with 0 votes', () => {
    expect(computeMapVoteTallies(3, [])).toEqual({ tallies: [0, 0, 0], winningIndex: 0 });
    expect(computeMapVoteTallies(3, [2, 2, 1])).toEqual({ tallies: [0, 1, 2], winningIndex: 2 });
    // Tie between 1 and 2 -> lowest index (1) wins
    expect(computeMapVoteTallies(3, [2, 1])).toEqual({ tallies: [0, 1, 1], winningIndex: 1 });
    // Invalid indices ignored safely
    expect(computeMapVoteTallies(3, [-1, 99, 1])).toEqual({ tallies: [0, 1, 0], winningIndex: 1 });
  });

  it('transitions MatchSimulation.resetForRematch onto a new map & mode while preserving human loadouts', () => {
    const sim = new MatchSimulation({ seed: 42, mapId: 'mistfall_valley', mode: 'ctf', teamSize: 3 });
    const h1 = sim.addHumanPlayer('p1', 'Alpha', 'crimson_talon');
    const h2 = sim.addHumanPlayer('p2', 'Bravo', 'azure_spire');
    h1.armorClass = 'heavy';
    h2.armorClass = 'light';

    sim.resetForRematch(999, { mapId: 'starfall_caldera', mode: 'cnh' });
    expect(sim.map.id).toBe('starfall_caldera');
    expect(sim.settings.mapId).toBe('starfall_caldera');
    expect(sim.settings.mode).toBe('cnh');
    expect(sim.modeState.mode).toBe('cnh');
    expect(sim.modeState.controlPoints.map((c) => c.id)).toContain('caldera_core');

    const p1After = sim.actors.find((a) => a.id === 'p1');
    const p2After = sim.actors.find((a) => a.id === 'p2');
    expect(p1After?.controller).toBe('human');
    expect(p1After?.armorClass).toBe('heavy');
    expect(p2After?.controller).toBe('human');
    expect(p2After?.armorClass).toBe('light');
  });

  it('runs full server MatchRoom post-match vote -> rejects spectator/invalid votes -> transitions room seamlessly on expiry', () => {
    const room = new MatchRoom({
      code: 'VOTE',
      name: 'Vote Test Arena',
      privacy: 'public',
      botBackfill: true,
      mapId: 'mistfall_valley',
      mode: 'ctf',
      teamSize: 2,
    });

    const p1 = createFakeSocket('c1', 'HostPilot');
    const p2 = createFakeSocket('c2', 'Wingman');
    const spec = createFakeSocket('s1', 'Observer');

    expect(room.addClient(p1, 'crimson_talon', false).ok).toBe(true);
    expect(room.addClient(p2, 'azure_spire', false).ok).toBe(true);
    expect(room.addClient(spec, undefined, true).ok).toBe(true);

    // Before match end, voting must be rejected
    expect(room.castMapVote('c1', 0)).toBe(false);

    // Trigger match end and step once to initiate the 12s post-match vote countdown
    room.sim.ctf.winner = 'crimson_talon';
    room.stepOneTick();

    const voteMsgsP1 = p1.jsonOut.filter((m) => m.type === 'map_vote_state');
    expect(voteMsgsP1.length).toBeGreaterThanOrEqual(1);
    const initialVote = (voteMsgsP1[voteMsgsP1.length - 1] as Extract<ServerControlMessage, { type: 'map_vote_state' }>).vote;
    expect(initialVote.candidates).toHaveLength(3);

    // Find Starfall Caldera candidate index
    const calderaIdx = initialVote.candidates.findIndex((c) => c.mapId === 'starfall_caldera');
    expect(calderaIdx).toBeGreaterThanOrEqual(0);

    // Spectator & out-of-bounds votes must be rejected
    expect(room.castMapVote('s1', calderaIdx)).toBe(false);
    expect(room.castMapVote('c1', 99)).toBe(false);
    expect(room.castMapVote('c1', -1)).toBe(false);

    // Both human players vote for Starfall Caldera
    expect(room.castMapVote('c1', calderaIdx)).toBe(true);
    expect(room.castMapVote('c2', calderaIdx)).toBe(true);

    const latestState = room.getMapVoteState('c1');
    expect(latestState?.tallies[calderaIdx]).toBe(2);
    expect(latestState?.winningIndex).toBe(calderaIdx);
    expect(latestState?.yourVoteIndex).toBe(calderaIdx);

    const joinedCountBefore = p1.jsonOut.filter((m) => m.type === 'room_joined').length;
    const specJoinedBefore = spec.jsonOut.filter((m) => m.type === 'room_joined').length;

    // Advance 12.2 seconds of fixed 60 Hz ticks so podium countdown completes
    for (let i = 0; i < 735; i++) {
      room.stepOneTick();
    }

    // Room seamlessly rotated to Starfall Caldera with zero disconnects & preserved players/spectators
    expect(room.sim.map.id).toBe('starfall_caldera');
    expect(room.sim.settings.mapId).toBe('starfall_caldera');
    expect(room.sim.ctf.winner).toBeNull();
    expect(room.humanCount).toBe(2);
    expect(room.spectatorCount).toBe(1);

    const joinedAfter = p1.jsonOut.filter((m) => m.type === 'room_joined');
    const specJoinedAfter = spec.jsonOut.filter((m) => m.type === 'room_joined');
    expect(joinedAfter.length).toBe(joinedCountBefore + 1);
    expect(specJoinedAfter.length).toBe(specJoinedBefore + 1);
    const lastJoin = joinedAfter[joinedAfter.length - 1] as Extract<ServerControlMessage, { type: 'room_joined' }>;
    expect(lastJoin.settings?.mapId).toBe('starfall_caldera');

    room.dispose();
  });

  it('prefers matching preferredMode in RoomManager.findOrCreateQuickPlayRoom', () => {
    const mgr = new RoomManager();
    const ctf = mgr.createRoom({ name: 'Public CTF', privacy: 'public', botBackfill: true, mode: 'ctf' });
    const cnh = mgr.createRoom({ name: 'Public CNH', privacy: 'public', botBackfill: true, mode: 'cnh' });
    expect(ctf.ok && cnh.ok).toBe(true);

    const foundCnh = mgr.findOrCreateQuickPlayRoom('cnh');
    expect(foundCnh.ok).toBe(true);
    if (foundCnh.ok && cnh.ok) {
      expect(foundCnh.room.code).toBe(cnh.room.code);
    }

    const foundDm = mgr.findOrCreateQuickPlayRoom('dm');
    expect(foundDm.ok).toBe(true); // falls back cleanly to an existing public room

    mgr.dispose();
  });

  it('delivers match_summary + map_vote_state to late-joining players & spectators and retracts vote on spectate toggle (P1-REV-V17-1 / P1-V17-1)', () => {
    const room = new MatchRoom({
      code: 'LATE',
      name: 'Late Join Vote Test',
      privacy: 'public',
      botBackfill: true,
      mapId: 'skybridge_canyon',
      mode: 'dm',
      teamSize: 2,
    });

    const host = createFakeSocket('h1', 'HostAlpha');
    expect(room.addClient(host, 'crimson_talon', false).ok).toBe(true);

    // End match and enter 12s post-match voting countdown
    room.sim.ctf.winner = 'crimson_talon';
    room.stepOneTick();
    expect(room.castMapVote('h1', 1, 1000)).toBe(true);

    // Late-joining active player during post-match countdown
    const latePlayer = createFakeSocket('p2', 'GunnerBravo');
    expect(room.addClient(latePlayer, 'azure_spire', false).ok).toBe(true);
    const latePlayerSummary = latePlayer.jsonOut.filter((m) => m.type === 'match_summary');
    const latePlayerVotes = latePlayer.jsonOut.filter((m) => m.type === 'map_vote_state');
    expect(latePlayerSummary.length).toBe(1);
    expect(latePlayerVotes.length).toBe(1);
    const lpVote = (latePlayerVotes[0] as Extract<ServerControlMessage, { type: 'map_vote_state' }>).vote;
    expect(lpVote.candidates).toHaveLength(3);
    expect(lpVote.tallies[1]).toBe(1);
    expect(lpVote.yourVoteIndex).toBeNull();

    // Late-joining spectator during post-match countdown
    const lateSpec = createFakeSocket('s2', 'LateObserver');
    expect(room.addClient(lateSpec, undefined, true).ok).toBe(true);
    expect(lateSpec.jsonOut.filter((m) => m.type === 'match_summary').length).toBe(1);
    const lateSpecVotes = lateSpec.jsonOut.filter((m) => m.type === 'map_vote_state');
    expect(lateSpecVotes.length).toBe(1);
    const lsVote = (lateSpecVotes[0] as Extract<ServerControlMessage, { type: 'map_vote_state' }>).vote;
    expect(lsVote.candidates).toHaveLength(3);
    expect(lsVote.tallies[1]).toBe(1);
    expect(lsVote.yourVoteIndex).toBeNull();

    // Late player votes for candidate 2, then switches to spectator -> vote must be retracted immediately
    expect(room.castMapVote('p2', 2, 1000)).toBe(true);
    expect(room.getMapVoteState('h1')?.tallies).toEqual([0, 1, 1]);

    const hostVoteMsgsBefore = host.jsonOut.filter((m) => m.type === 'map_vote_state').length;
    room.handleSpectateToggle('p2', true);
    expect(room.getMapVoteState('h1')?.tallies).toEqual([0, 1, 0]);
    expect(host.jsonOut.filter((m) => m.type === 'map_vote_state').length).toBeGreaterThan(hostVoteMsgsBefore);
    // Now a spectator, p2 can no longer cast votes
    expect(room.castMapVote('p2', 0, 2000)).toBe(false);

    room.dispose();
  });

  it('deduplicates repeated identical votes and enforces 250ms per-client vote cooldown (P1-REV-V17-3)', () => {
    const room = new MatchRoom({
      code: 'THRT',
      name: 'Vote Throttle Test',
      privacy: 'public',
      botBackfill: true,
      mapId: 'mistfall_valley',
      mode: 'ctf',
      teamSize: 2,
    });

    const p1 = createFakeSocket('c1', 'HostPilot');
    const p2 = createFakeSocket('c2', 'Wingman');
    expect(room.addClient(p1, 'crimson_talon', false).ok).toBe(true);
    expect(room.addClient(p2, 'azure_spire', false).ok).toBe(true);

    room.sim.ctf.winner = 'crimson_talon';
    room.stepOneTick();

    const p2MsgsAfterStart = p2.jsonOut.filter((m) => m.type === 'map_vote_state').length;

    // Initial vote at t=1000ms broadcasts once
    expect(room.castMapVote('c1', 0, 1000)).toBe(true);
    expect(p2.jsonOut.filter((m) => m.type === 'map_vote_state').length).toBe(p2MsgsAfterStart + 1);

    // Identical vote short-circuits without rebroadcasting
    expect(room.castMapVote('c1', 0, 1010)).toBe(true);
    expect(p2.jsonOut.filter((m) => m.type === 'map_vote_state').length).toBe(p2MsgsAfterStart + 1);

    // Rapid vote change inside 250ms cooldown is rejected with no broadcast
    expect(room.castMapVote('c1', 1, 1100)).toBe(false);
    expect(room.getMapVoteState('c1')?.yourVoteIndex).toBe(0);
    expect(p2.jsonOut.filter((m) => m.type === 'map_vote_state').length).toBe(p2MsgsAfterStart + 1);

    // Vote change at >= 250ms succeeds and broadcasts once
    expect(room.castMapVote('c1', 1, 1250)).toBe(true);
    expect(room.getMapVoteState('c1')?.yourVoteIndex).toBe(1);
    expect(p2.jsonOut.filter((m) => m.type === 'map_vote_state').length).toBe(p2MsgsAfterStart + 2);

    room.dispose();
  });

  it('buffers early match_summary & map_vote_state in NetClient until setCallbacks attaches (P1-REV-V17-1)', async () => {
    const handlers: { onJson?: (msg: unknown) => void } = {};
    const fakeTransport: INetTransport = {
      readyState: 'open',
      sendBinary: () => {},
      sendJson: () => {},
      onBinary: () => {},
      onJson: (cb) => {
        handlers.onJson = cb;
      },
      onError: () => {},
      onClose: () => {},
      close: () => {},
    };

    const client = new NetClient({}, 'ws://127.0.0.1:8080/ws', (_url, onOpen) => {
      queueMicrotask(onOpen);
      return fakeTransport;
    });

    const connectP = client.connect('LateJoiner');
    await Promise.resolve();
    handlers.onJson?.({ type: 'welcome', protocolVersion: 5, clientId: 'c-late', serverTimeMs: 1000 });
    await connectP;

    const joinP = client.joinRoom({ code: 'LATE' });
    // Server sends room_joined + match_summary + map_vote_state in one burst BEFORE engine calls setCallbacks
    handlers.onJson?.({
      type: 'room_joined',
      room: {
        code: 'LATE',
        name: 'Late',
        privacy: 'public',
        mapId: 'skybridge_canyon',
        mode: 'dm',
        humanCount: 2,
        maxHumans: 8,
        spectatorCount: 0,
        botCount: 6,
        botBackfill: true,
        scoreCrimson: 1,
        scoreAzure: 0,
        inProgress: false,
      },
      localActorId: 'human_c-late',
      localSlotId: 1,
      isSpectator: false,
      roster: [],
      seed: 1,
    });
    const summaryPayload = {
      mode: 'dm',
      modeName: 'Deathmatch (FFA)',
      mapId: 'skybridge_canyon',
      mapName: 'Skybridge Canyon',
      winnerTeam: 'crimson_talon',
      scoreCrimson: 1,
      scoreAzure: 0,
      durationSec: 12,
      rows: [],
      awards: [],
    };
    const votePayload = {
      candidates: buildMapVoteCandidates('skybridge_canyon', 'dm'),
      tallies: [1, 0, 0],
      endsAtMs: Date.now() + 9000,
      winningIndex: 0,
      yourVoteIndex: null,
    };
    handlers.onJson?.({ type: 'match_summary', summary: summaryPayload });
    handlers.onJson?.({ type: 'map_vote_state', vote: votePayload });
    await joinP;

    let gotSummary: unknown = null;
    let gotVote: unknown = null;
    client.setCallbacks({
      onMatchSummary: (s) => {
        gotSummary = s;
      },
      onMapVoteState: (v) => {
        gotVote = v;
      },
    });
    expect(gotSummary).toEqual(summaryPayload);
    expect(gotVote).toEqual(votePayload);
    client.disconnect();
  });

  it('supports static mapRotation and custom mapPool subsets in buildMapVoteCandidates & MatchRoom rematch (STARCREST-165)', () => {
    // Static rotation returns empty candidate list
    expect(buildMapVoteCandidates('skybridge_canyon', 'ctf', ['skybridge_canyon', 'mistfall_valley'], 'static')).toEqual([]);
    // 1-map pool returns empty candidate list
    expect(buildMapVoteCandidates('skybridge_canyon', 'ctf', ['skybridge_canyon'], 'rotate')).toEqual([]);
    // 2-map pool constrains vote strictly to those 2 maps in the current mode
    const twoPool = buildMapVoteCandidates('skybridge_canyon', 'ctf', ['skybridge_canyon', 'sunscorch_basin'], 'rotate');
    expect(twoPool.map((c) => c.mapId)).toEqual(['sunscorch_basin', 'skybridge_canyon']);
    expect(twoPool.every((c) => c.mode === 'ctf')).toBe(true);
    // 3-map pool constrains vote strictly to those 3 maps
    const threePool = buildMapVoteCandidates(
      'mistfall_valley',
      'cnh',
      ['mistfall_valley', 'skybridge_canyon', 'starfall_caldera'],
      'rotate'
    );
    expect(threePool.map((c) => c.mapId)).toEqual(['skybridge_canyon', 'starfall_caldera', 'mistfall_valley']);
    expect(threePool.every((c) => c.mode === 'cnh')).toBe(true);

    // MatchRoom with static rotation skips map vote and rematches on locked map+mode preserving custom scoreLimit/timeLimitSec
    const staticRoom = new MatchRoom({
      code: 'STAT',
      name: 'Locked Skybridge',
      privacy: 'public',
      botBackfill: true,
      mapId: 'skybridge_canyon',
      mapRotation: 'static',
      mode: 'ctf',
      scoreLimit: 9,
      timeLimitSec: 420,
      autoStart: false,
      seed: 101,
    });
    const received: ServerControlMessage[] = [];
    const sock: RoomClientSocket = {
      clientId: 's1',
      callsign: 'LockHost',
      pingMs: 10,
      sendBinary: () => {},
      sendJson: (m) => received.push(m),
    };
    staticRoom.addClient(sock);
    staticRoom.sim.ctf.winner = 'crimson_talon';
    staticRoom.stepOneTick();
    expect(staticRoom.getMapVoteState('s1')).toBeNull();
    expect(received.some((m) => m.type === 'map_vote_state')).toBe(false);
    // Advance full 12s rematch countdown (720 ticks + margin)
    for (let i = 0; i < 725; i++) {
      staticRoom.stepOneTick();
    }
    expect(staticRoom.sim.settings.mapId).toBe('skybridge_canyon');
    expect(staticRoom.sim.settings.mode).toBe('ctf');
    expect(staticRoom.sim.settings.scoreLimit).toBe(9);
    expect(staticRoom.sim.settings.timeLimitSec).toBe(420);
    staticRoom.dispose();

    // MatchRoom with 2-map rotate pool only votes within those 2 maps
    const poolRoom = new MatchRoom({
      code: 'POOL',
      name: 'Two Map Pool',
      privacy: 'public',
      botBackfill: true,
      mapId: 'skybridge_canyon',
      mapRotation: 'rotate',
      mapPool: ['skybridge_canyon', 'starfall_caldera'],
      mode: 'ctf',
      autoStart: false,
      seed: 202,
    });
    poolRoom.addClient(sock);
    poolRoom.sim.ctf.winner = 'crimson_talon';
    poolRoom.stepOneTick();
    const voteState = poolRoom.getMapVoteState('s1');
    expect(voteState).not.toBeNull();
    expect(voteState!.candidates.map((c) => c.mapId)).toEqual(['starfall_caldera', 'skybridge_canyon']);
    poolRoom.dispose();
  });
});
