import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { BASES } from '../../game/config';
import type { PlayerCommand } from '../../game/types';
import {
  decodeServerSnapshot,
  PROTOCOL_VERSION,
  type ServerControlMessage,
  type ServerSnapshot,
} from '../protocol';
import { MatchRoom, type RoomClientSocket } from '../../../server/src/room';
import {
  EMPTY_GC_MS,
  MAX_PERSISTENT_ROOMS_PER_IP,
  PERSISTENT_EMPTY_GC_MS,
  RoomManager,
} from '../../../server/src/roomManager';
import { createStarcrestServer, type StarcrestServerHandle } from '../../../server/src/index';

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

function connectWs(url: string): Promise<{
  ws: WebSocket;
  nextJson: (predicate?: (m: ServerControlMessage) => boolean) => Promise<ServerControlMessage>;
  sendJson: (m: unknown) => void;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue: ServerControlMessage[] = [];
    const waiters: Array<{
      pred?: (m: ServerControlMessage) => boolean;
      res: (m: ServerControlMessage) => void;
    }> = [];

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const parsed = JSON.parse(data.toString('utf8')) as ServerControlMessage;
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i];
        if (!w.pred || w.pred(parsed)) {
          waiters.splice(i, 1);
          w.res(parsed);
          return;
        }
      }
      queue.push(parsed);
    });

    ws.once('error', reject);
    ws.once('open', () => {
      resolve({
        ws,
        sendJson(m: unknown) {
          ws.send(JSON.stringify(m));
        },
        nextJson(pred?: (m: ServerControlMessage) => boolean) {
          for (let i = 0; i < queue.length; i++) {
            if (!pred || pred(queue[i])) {
              return Promise.resolve(queue.splice(i, 1)[0]);
            }
          }
          return new Promise<ServerControlMessage>((res, rej) => {
            const timer = setTimeout(
              () => rej(new Error('Timed out waiting for WS JSON message')),
              3000
            );
            waiters.push({
              pred,
              res(msg) {
                clearTimeout(timer);
                res(msg);
              },
            });
          });
        },
      });
    });
  });
}

describe('MatchRoom & Server Lifecycle (STARCREST-033)', () => {
  const handles: StarcrestServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
  });

  it('preserves fire clicks and 1:1 ackInputSeq physics steps during catch-up ticks', () => {
    const room = new MatchRoom({
      code: 'TEST',
      name: 'Test Room',
      privacy: 'private',
      botBackfill: false,
      seed: 1337,
      autoStart: false,
    });
    const sock = createFakeSocket('c1', 'Vanguard');
    expect(room.addClient(sock, 'crimson_talon').ok).toBe(true);

    // Enqueue 3 commands (>= CATCHUP_QUEUE_THRESHOLD) with cmd1 firing and cmd2 not firing
    room.handleClientInputs('c1', [
      makeCmd(1, { forward: 1, jumpPressed: true, fire: true, weapon: 'discus' }),
      makeCmd(2, { forward: 1, jumpPressed: false, fire: false, weapon: 'discus' }),
      makeCmd(3, { forward: 1, jumpPressed: false, fire: false, weapon: 'discus' }),
    ]);

    // Tick 1 pops cmd1 + cmd2 and executes BOTH sequentially (2 FIXED_DT physics steps + discus fire)
    room.stepOneTick();
    expect(room.sim.projectiles.length).toBe(1);

    // Compare immediately against a 1-cmd-per-tick reference room after 2 ticks (seq 1 + seq 2)
    const refRoom = new MatchRoom({
      code: 'REF1',
      name: 'Ref Room',
      privacy: 'private',
      botBackfill: false,
      seed: 1337,
      autoStart: false,
    });
    const refSock = createFakeSocket('c1', 'Vanguard');
    refRoom.addClient(refSock, 'crimson_talon');
    refRoom.handleClientInputs('c1', [
      makeCmd(1, { forward: 1, jumpPressed: true, fire: true, weapon: 'discus' }),
    ]);
    refRoom.stepOneTick();
    refRoom.handleClientInputs('c1', [
      makeCmd(2, { forward: 1, jumpPressed: false, fire: false, weapon: 'discus' }),
    ]);
    refRoom.stepOneTick();

    const aCatchup = room.sim.getActorById('human_c1')!;
    const aRef = refRoom.sim.getActorById('human_c1')!;
    expect(aCatchup.pos.x).toBeCloseTo(aRef.pos.x, 5);
    expect(aCatchup.pos.y).toBeCloseTo(aRef.pos.y, 5);
    expect(aCatchup.pos.z).toBeCloseTo(aRef.pos.z, 5);
    expect(aCatchup.vel.y).toBeCloseTo(aRef.vel.y, 5);
    expect(aCatchup.ammo.discus).toBe(aRef.ammo.discus);

    // Tick 2 executes cmd3; Tick 3 broadcasts snapshot with ackInputSeq = 3
    room.stepOneTick();
    room.stepOneTick();
    const lastSnap = sock.snapshots[sock.snapshots.length - 1];
    expect(lastSnap.ackInputSeq).toBe(3);

    room.dispose();
    refRoom.dispose();
  });

  it('evicts the oldest 0-human empty room at MAX_ROOMS capacity but preserves active rooms', () => {
    const mgr = new RoomManager(2);
    const r1 = mgr.createRoom({ name: 'Empty1', privacy: 'public', botBackfill: true });
    const r2 = mgr.createRoom({ name: 'Active2', privacy: 'public', botBackfill: true });
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    // Occupy r2 so only r1 is empty
    r2.room.addClient(createFakeSocket('c1', 'Keeper'));

    // Creating a 3rd room should evict empty r1 and succeed
    const r3 = mgr.createRoom({ name: 'Fresh3', privacy: 'public', botBackfill: true });
    expect(r3.ok).toBe(true);
    expect(mgr.getRoom(r1.room.code)).toBeUndefined();
    expect(mgr.getRoom(r2.room.code)).toBeDefined();

    if (r3.ok) {
      r3.room.addClient(createFakeSocket('c2', 'Keeper2'));
    }
    // Now both rooms are occupied -> 4th room must fail with MAX_ROOMS
    const r4 = mgr.createRoom({ name: 'Blocked4', privacy: 'public', botBackfill: true });
    expect(r4.ok).toBe(false);
    if (!r4.ok) {
      expect(r4.code).toBe('MAX_ROOMS');
    }
    mgr.dispose();
  });

  it('validates room_join/room_create before evicting live players and enforces room_create cooldown', async () => {
    const srv = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      maxRooms: 2,
      roomCreateCooldownMs: 3000,
    });
    handles.push(srv);

    const clientA = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
    const clientB = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
    try {
      clientA.sendJson({ type: 'hello', protocolVersion: PROTOCOL_VERSION, callsign: 'Carrier' });
      await clientA.nextJson((m) => m.type === 'welcome');
      clientB.sendJson({ type: 'hello', protocolVersion: PROTOCOL_VERSION, callsign: 'Rival' });
      await clientB.nextJson((m) => m.type === 'welcome');

      clientA.sendJson({
        type: 'room_create',
        name: 'BaseRoom',
        privacy: 'private',
        botBackfill: false,
      });
      const joinedA = await clientA.nextJson((m) => m.type === 'room_joined');
      expect(joinedA.type).toBe('room_joined');
      if (joinedA.type !== 'room_joined') return;

      const roomCode = joinedA.room.code;
      const room = srv.rooms.getRoom(roomCode)!;
      const actor = room.sim.getActorById(joinedA.localActorId!)!;

      // Give Carrier the enemy flag
      const enemyFlagStand =
        actor.team === 'crimson_talon'
          ? BASES.azure_spire.flagStand
          : BASES.crimson_talon.flagStand;
      const enemyTeam = actor.team === 'crimson_talon' ? 'azure_spire' : 'crimson_talon';
      actor.pos = { ...enemyFlagStand };
      room.stepOneTick();
      expect(room.sim.ctf.flags[enemyTeam].carrierId).toBe(actor.id);

      // 1. Invalid room_join code must return ROOM_NOT_FOUND without evicting or dropping flag
      clientA.sendJson({ type: 'room_join', code: 'ZZZZ' });
      const notFound = await clientA.nextJson((m) => m.type === 'error');
      expect(notFound.type === 'error' && notFound.code).toBe('ROOM_NOT_FOUND');
      expect(room.humanCount).toBe(1);
      expect(room.sim.ctf.flags[enemyTeam].carrierId).toBe(actor.id);

      // 2. Joining the room you are already in must short-circuit without evicting or dropping flag
      clientA.sendJson({ type: 'room_join', code: roomCode });
      const rejoined = await clientA.nextJson((m) => m.type === 'room_joined');
      expect(rejoined.type === 'room_joined' && rejoined.room.code).toBe(roomCode);
      expect(room.humanCount).toBe(1);
      expect(room.sim.ctf.flags[enemyTeam].carrierId).toBe(actor.id);

      // 3. Spamming room_create within 3s cooldown must return RATE_LIMITED without evicting
      clientA.sendJson({
        type: 'room_create',
        name: 'SpamRoom',
        privacy: 'public',
        botBackfill: true,
      });
      const rateLimited = await clientA.nextJson((m) => m.type === 'error');
      expect(rateLimited.type === 'error' && rateLimited.code).toBe('RATE_LIMITED');
      expect(srv.rooms.getRoomCount()).toBe(1);
      expect(room.humanCount).toBe(1);
      expect(room.sim.ctf.flags[enemyTeam].carrierId).toBe(actor.id);

      // 4. Fill second room to maxRooms=2 and verify MAX_ROOMS error does not evict Client B
      clientB.sendJson({
        type: 'room_create',
        name: 'SecondRoom',
        privacy: 'private',
        botBackfill: false,
      });
      const joinedB = await clientB.nextJson((m) => m.type === 'room_joined');
      expect(joinedB.type).toBe('room_joined');
      if (joinedB.type !== 'room_joined') return;
      const roomB = srv.rooms.getRoom(joinedB.room.code)!;

      // Fill roomB to 10/10 capacity using fake sockets, then verify Client A joining full roomB is NOT evicted
      for (let i = 0; i < 9; i++) {
        roomB.addClient(createFakeSocket(`fill_${i}`, `Filler${i}`));
      }
      expect(roomB.isFull()).toBe(true);

      clientA.sendJson({ type: 'room_join', code: joinedB.room.code });
      const fullErr = await clientA.nextJson((m) => m.type === 'error');
      expect(fullErr.type === 'error' && fullErr.code).toBe('ROOM_FULL');
      expect(room.humanCount).toBe(1);
      expect(room.sim.ctf.flags[enemyTeam].carrierId).toBe(actor.id);
    } finally {
      clientA.ws.close();
      clientB.ws.close();
    }
  });

  it('STARCREST-067 2-client MatchRoom integration: custom 5-slot loadout swap, Deployable Turret, Remote Turret Piloting & Mine-Discing across network', () => {
    const room = new MatchRoom({
      code: 'V12A',
      name: 'Tribes Parity Arena',
      privacy: 'private',
      botBackfill: false,
      seed: 12001,
      teamSize: 2,
      autoStart: false,
    });
    const sockA = createFakeSocket('pA', 'Commander');
    const sockB = createFakeSocket('pB', 'Target');
    const joinA = room.addClient(sockA, 'crimson_talon');
    const joinB = room.addClient(sockB, 'azure_spire');
    expect(joinA.ok && joinB.ok).toBe(true);
    if (!joinA.ok || !joinB.ok) return;

    const actorA = room.sim.getActorById(joinA.actorId!)!;
    const actorB = room.sim.getActorById(joinB.actorId!)!;

    // 1. Custom 5-slot Heavy + Deploy Turret loadout at powered base terminal
    const term = BASES.crimson_talon.inventoryStations[0];
    actorA.pos = { x: term.x, y: term.y, z: term.z };
    room.handleSelectLoadout(sockA.clientId, 'heavy', 'deploy_turret', [
      'discus',
      'mortar',
      'elf',
      'blaster',
      'targeter',
    ]);
    expect(actorA.armorClass).toBe('heavy');
    expect(actorA.pack).toBe('deploy_turret');
    expect(actorA.loadoutSlots).toEqual(['discus', 'mortar', 'elf', 'blaster', 'targeter']);

    // 2. Deploy a Deployable Turret over input stream, then pilot it via handleTurretControl!
    actorA.pos = { x: 10, y: BASES.crimson_talon.center.y, z: BASES.crimson_talon.center.z - 16 };
    room.handleClientInputs(sockA.clientId, [
      {
        seq: 1,
        tick: 1,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: 0,
        pitch: -0.5,
        fire: false,
        deployPack: true,
        weapon: 'discus',
      },
    ]);
    room.stepOneTick();
    expect(room.sim.deployables.some((d) => d.kind === 'turret')).toBe(true);
    const depTurret = room.sim.deployables.find((d) => d.kind === 'turret')!;

    room.handleTurretControl(sockA.clientId, depTurret.id);
    expect(actorA.controlledTurretId).toBe(depTurret.id);
    room.handleClientInputs(sockA.clientId, [
      {
        seq: 2,
        tick: 2,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: 0.6,
        pitch: 0.15,
        fire: true,
        weapon: 'discus',
      },
    ]);
    room.stepOneTick();
    expect(depTurret.yaw).toBeCloseTo(0.6, 2);

    // Exit turret control & verify Mine-Discing across network hits client B!
    room.handleTurretControl(sockA.clientId, null);
    expect(actorA.controlledTurretId).toBeNull();
    actorA.pos = { x: 0, y: 18, z: 430 };
    actorB.pos = { x: 0, y: 18, z: 422 };
    actorB.health = 120;

    // Throw mine straight toward actorB then shoot it mid-air with Discus
    room.handleClientInputs(sockA.clientId, [
      {
        seq: 3,
        tick: 3,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: 0,
        pitch: 0,
        fire: false,
        dropMine: true,
        weapon: 'discus',
      },
    ]);
    room.stepOneTick();
    expect(room.sim.mines.length).toBe(1);
    room.sim.mines[0].pos = { x: 0, y: 19.6, z: 424 };

    room.handleClientInputs(sockA.clientId, [
      {
        seq: 4,
        tick: 4,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: 0,
        pitch: 0,
        fire: true,
        weapon: 'discus',
      },
    ]);
    for (let i = 0; i < 8; i++) room.stepOneTick();

    expect(room.sim.mines.length).toBe(0);
    expect(actorB.health).toBeLessThan(120);

    // Verify latest binary snapshot sent to Client B decoded cleanly with Protocol v3
    expect(sockB.snapshots.length).toBeGreaterThan(0);
    const decoded = sockB.snapshots[sockB.snapshots.length - 1];
    expect(decoded.deployables?.some((d) => d.kind === 'turret')).toBe(true);
    room.dispose();
  });

  it('P1-REV-4: scopes team_order events to issuer team and rate-limits team_order & turret_control spam', () => {
    const room = new MatchRoom({
      code: 'SEC4',
      name: 'Security Test',
      privacy: 'public',
      botBackfill: false,
      seed: 1205,
      teamSize: 4,
      autoStart: false,
    });

    const sockCrimson1 = createFakeSocket('c1', 'CrimsonLead');
    const sockAzure = createFakeSocket('a1', 'AzureSpy');
    const sockCrimson2 = createFakeSocket('c2', 'CrimsonWing');
    room.addClient(sockCrimson1); // crimson_talon
    room.addClient(sockAzure); // azure_spire
    room.addClient(sockCrimson2); // crimson_talon

    sockCrimson1.jsonOut.length = 0;
    sockAzure.jsonOut.length = 0;
    sockCrimson2.jsonOut.length = 0;

    // Issue team order with secret waypoint from CrimsonLead
    room.handleTeamOrder(sockCrimson1.clientId, 'waypoint', { x: 42, y: 20, z: -120 });

    const countOrders = (sock: ReturnType<typeof createFakeSocket>) =>
      sock.jsonOut
        .filter((m) => m.type === 'sim_events')
        .flatMap((m) => (m.type === 'sim_events' ? m.events : []))
        .filter((e) => e.kind === 'team_order').length;

    // Both Crimson teammates receive the team_order; Azure enemy MUST NOT receive it
    expect(countOrders(sockCrimson1)).toBe(1);
    expect(countOrders(sockCrimson2)).toBe(1);
    expect(countOrders(sockAzure)).toBe(0);

    // Immediate spam call within 500ms cooldown is dropped (still 1 order total)
    room.handleTeamOrder(sockCrimson1.clientId, 'attack_base', null);
    expect(countOrders(sockCrimson1)).toBe(1);
    expect(room.sim.teamOrders.crimson_talon?.kind).toBe('waypoint');

    // Turret control engage spam within 250ms cooldown is throttled; exit from piloted turret works cleanly
    const t0 = room.sim.baseSystems.teams.crimson_talon.turrets[0].id;
    const t1 = room.sim.baseSystems.teams.crimson_talon.turrets[1].id;
    sockCrimson1.snapshots.length = 0;
    room.handleTurretControl(sockCrimson1.clientId, t0);
    expect(room.sim.getActorById(room.getRoster().find((r) => r.name === 'CrimsonLead')!.actorId)?.controlledTurretId).toBe(t0);
    expect(sockCrimson1.snapshots.length).toBe(1);

    // Immediate switch attempt within 250ms is dropped without broadcasting
    room.handleTurretControl(sockCrimson1.clientId, t1);
    expect(sockCrimson1.snapshots.length).toBe(1);

    // Disengaging from currently piloted turret succeeds immediately, and redundant null spam does not broadcast
    room.handleTurretControl(sockCrimson1.clientId, null);
    expect(sockCrimson1.snapshots.length).toBe(2);
    room.handleTurretControl(sockCrimson1.clientId, null);
    expect(sockCrimson1.snapshots.length).toBe(2);

    room.dispose();
  });

  it('STARCREST-078/080: runs concurrent rooms on different maps & modes with zero cross-talk', () => {
    const roomA = new MatchRoom({
      code: 'SKYA',
      name: 'Skybridge CNH',
      privacy: 'public',
      botBackfill: true,
      seed: 1301,
      mapId: 'skybridge_canyon',
      mode: 'cnh',
      teamSize: 2,
      botDifficulty: 'ace',
      friendlyFire: true,
      autoStart: false,
    });
    const roomB = new MatchRoom({
      code: 'SUNB',
      name: 'Sunscorch Rabbit',
      privacy: 'public',
      botBackfill: true,
      seed: 1302,
      mapId: 'sunscorch_basin',
      mode: 'rabbit',
      teamSize: 2,
      botDifficulty: 'rookie',
      friendlyFire: false,
      autoStart: false,
    });

    const sockA = createFakeSocket('ra1', 'SkyPilot');
    const sockB = createFakeSocket('rb1', 'SunRunner');
    roomA.addClient(sockA);
    roomB.addClient(sockB);

    expect(roomA.sim.map.id).toBe('skybridge_canyon');
    expect(roomB.sim.map.id).toBe('sunscorch_basin');
    expect(roomA.sim.settings.mode).toBe('cnh');
    expect(roomB.sim.settings.mode).toBe('rabbit');
    expect(roomA.sim.map.getHeight(0, 0)).not.toBeCloseTo(roomB.sim.map.getHeight(0, 0), 1);

    for (let i = 0; i < 15; i++) {
      roomA.stepOneTick();
      roomB.stepOneTick();
    }
    expect(roomA.sim.map.id).toBe('skybridge_canyon');
    expect(roomB.sim.map.id).toBe('sunscorch_basin');
    expect(sockA.snapshots[sockA.snapshots.length - 1]?.modeState?.mode).toBe('cnh');
    expect(sockB.snapshots[sockB.snapshots.length - 1]?.modeState?.mode).toBe('rabbit');

    roomA.dispose();
    roomB.dispose();
  });

  it('STARCREST-080: scopes team/all chat, strips control chars, rate-limits bursts, supports spectator join/toggle, and broadcasts match_summary', () => {
    const room = new MatchRoom({
      code: 'CHAT',
      name: 'Chat & Spec Room',
      privacy: 'public',
      botBackfill: true,
      seed: 1303,
      mapId: 'mistfall_valley',
      mode: 'ctf',
      teamSize: 2,
      scoreLimit: 1,
      autoStart: false,
    });

    const sockC1 = createFakeSocket('c1', 'CrimsonOne');
    const sockA1 = createFakeSocket('a1', 'AzureOne');
    const sockSpec = createFakeSocket('s1', 'Observer');

    const jC1 = room.addClient(sockC1);
    room.addClient(sockA1);
    const jSpec = room.addClient(sockSpec, undefined, true);
    expect(jSpec.ok).toBe(true);
    if (jSpec.ok) {
      expect(jSpec.actorId).toBeNull();
    }
    expect(room.getSummary().spectatorCount).toBe(1);

    sockC1.jsonOut.length = 0;
    sockA1.jsonOut.length = 0;
    sockSpec.jsonOut.length = 0;

    // 1. All-chat reaches players and spectators with control chars stripped
    room.handleChat(sockC1.clientId, 'all', 'Hello\u0000 <script>alert(1)</script>');
    const getChats = (s: ReturnType<typeof createFakeSocket>) =>
      s.jsonOut.filter((m) => m.type === 'chat');
    expect(getChats(sockC1).length).toBe(1);
    expect(getChats(sockA1).length).toBe(1);
    expect(getChats(sockSpec).length).toBe(1);
    const msg0 = getChats(sockA1)[0];
    expect(msg0.type === 'chat' && !msg0.text.includes('\u0000')).toBe(true);

    // 2. Team-chat only reaches sender's team (not enemy or spectator)
    room.handleChat(sockC1.clientId, 'team', 'Attacking east conduit');
    expect(getChats(sockC1).length).toBe(2);
    expect(getChats(sockA1).length).toBe(1);
    expect(getChats(sockSpec).length).toBe(1);

    // 3. Rate limit caps burst at 4 messages
    for (let i = 0; i < 6; i++) {
      room.handleChat(sockC1.clientId, 'all', `spam-${i}`);
    }
    expect(getChats(sockC1).length).toBeLessThanOrEqual(4);

    // 4. Switching combat player -> spectator drops carried flag cleanly & backfills bot
    expect(jC1.ok).toBe(true);
    const actorC1 = room.sim.getActorById((jC1.ok ? jC1.actorId : null)!)!;
    room.sim.ctf.flags.azure_spire.status = 'CARRIED';
    room.sim.ctf.flags.azure_spire.carrierId = actorC1.id;
    room.handleSpectateToggle(sockC1.clientId, true);
    expect(room.sim.ctf.flags.azure_spire.status).toBe('DROPPED');
    expect(room.getSummary().spectatorCount).toBe(2);

    // Switching back to combat player succeeds
    room.handleSpectateToggle(sockC1.clientId, false);
    expect(room.getSummary().spectatorCount).toBe(1);

    // 5. Match end broadcasts match_summary to players and spectators
    sockA1.jsonOut.length = 0;
    sockSpec.jsonOut.length = 0;
    room.sim.ctf.score.crimson_talon = 1;
    room.sim.ctf.matchTimeRemaining = 0.001;
    room.stepOneTick();
    expect(room.sim.ctf.winner).not.toBeNull();
    expect(sockA1.jsonOut.some((m) => m.type === 'match_summary')).toBe(true);
    expect(sockSpec.jsonOut.some((m) => m.type === 'match_summary')).toBe(true);

    room.dispose();
  });

  it('QuickPlay excludes public time_trial rooms and selects/creates a combat room instead', () => {
    const mgr = new RoomManager();
    const ttRes = mgr.createRoom({
      name: 'Solo Trial',
      privacy: 'public',
      botBackfill: false,
      mode: 'time_trial',
      mapId: 'mistfall_valley',
    });
    expect(ttRes.ok).toBe(true);

    const qp = mgr.findOrCreateQuickPlayRoom();
    expect(qp.ok).toBe(true);
    if (qp.ok && ttRes.ok) {
      expect(qp.room.code).not.toBe(ttRes.room.code);
      expect(qp.room.sim.settings.mode).not.toBe('time_trial');
    }
    mgr.dispose();
  });

  it('STARCREST-090 Protocol v5 syncs 2-client LPC pilot + passenger boarding/firing/eject, outpost flip, sensor_jammer & spectator vehicle eject guard', () => {
    const room = new MatchRoom({
      code: 'V14M',
      name: 'Starcrest v14 MP Test',
      privacy: 'public',
      botBackfill: false,
      seed: 1401,
      mapId: 'mistfall_valley',
      mode: 'ctf',
      teamSize: 3,
      autoStart: false,
    });

    const sockA = createFakeSocket('pilotA', 'PilotA');
    const sockB = createFakeSocket('gunnerB', 'GunnerB');
    const joinA = room.addClient(sockA, 'crimson_talon');
    const joinB = room.addClient(sockB, 'crimson_talon');
    expect(joinA.ok && joinB.ok).toBe(true);
    if (!joinA.ok || !joinB.ok || !joinA.actorId || !joinB.actorId) throw new Error('join failed');

    const actorA = room.sim.getActorById(joinA.actorId)!;
    const actorB = room.sim.getActorById(joinB.actorId)!;
    const pad = room.sim.baseSystems.teams.crimson_talon.vehiclePad;

    // 1. Client A spawns an LPC from Crimson Vehicle Pad
    actorA.pos = { x: pad.pos.x, y: pad.pos.y, z: pad.pos.z };
    sockB.snapshots.length = 0;
    room.handleVehicleSpawn(sockA.clientId, 'lpc');
    expect(actorA.vehicleId).not.toBeNull();
    expect(actorA.vehicleSeat).toBe(0);
    const snapAfterSpawn = sockB.snapshots[sockB.snapshots.length - 1];
    expect(snapAfterSpawn?.vehicles?.length).toBe(1);
    expect(snapAfterSpawn?.vehicles?.[0].kind).toBe('lpc');
    expect(snapAfterSpawn?.vehicles?.[0].pilotSlotId).toBe(joinA.slotId);

    // 2. Client B boards LPC as passenger seat 1
    const lpc = room.sim.vehicles[0];
    actorB.pos = { x: lpc.pos.x + 1.5, y: lpc.pos.y, z: lpc.pos.z };
    sockA.snapshots.length = 0;
    room.handleVehicleInteract(sockB.clientId);
    expect(actorB.vehicleId).toBe(lpc.id);
    expect(actorB.vehicleSeat).toBe(1);
    const snapAfterBoard = sockA.snapshots[sockA.snapshots.length - 1];
    expect(snapAfterBoard?.vehicles?.[0].passengerSlotIds[0]).toBe(joinB.slotId);

    // 3. Client B ejects cleanly
    room.handleVehicleInteract(sockB.clientId);
    expect(actorB.vehicleId).toBeNull();

    // 4. Spectator toggle while piloting immediately ejects Client A & blocks spectator vehicle/outpost calls
    room.handleSpectateToggle(sockA.clientId, true);
    expect(lpc.pilotId).toBeNull();
    room.handleVehicleSpawn(sockA.clientId, 'scout');
    room.handleVehicleInteract(sockA.clientId);
    room.handleOutpostInteract(sockA.clientId);
    expect(room.sim.vehicles.length).toBe(1); // Spectator could not spawn another vehicle

    // 5. Client B flips Midfield Outpost & activates Sensor Jammer -> synced in Protocol v5 snapshot
    const sw = room.sim.baseSystems.midfieldOutpost.switchPos;
    actorB.pos = { x: sw.x, y: sw.y, z: sw.z };
    room.handleOutpostInteract(sockB.clientId);
    expect(room.sim.baseSystems.midfieldOutpost.owner).toBe('crimson_talon');

    actorB.pack = 'sensor_jammer';
    actorB.packActive = true;
    sockB.snapshots.length = 0;
    for (let i = 0; i < 4; i++) room.stepOneTick();
    const finalSnap = sockB.snapshots[sockB.snapshots.length - 1];
    expect(finalSnap?.midfieldOutpost?.owner).toBe('crimson_talon');
    const bSnap = finalSnap?.actors.find((a) => a.slotId === joinB.slotId);
    expect(bSnap?.pack).toBe('sensor_jammer');
    expect(bSnap?.packActive).toBe(true);

    room.dispose();
  });

  it('STARCREST-144 syncs voicePersona via hello + rate-limited set_voice_persona across roster, spectate toggle & rematch, and emits lethal crater events', async () => {
    const srv = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      maxRooms: 2,
      roomCreateCooldownMs: 500,
    });
    handles.push(srv);

    const clientA = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
    const clientB = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
    try {
      clientA.sendJson({
        type: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        callsign: 'CmdAlpha',
        voicePersona: 'command_m',
      });
      await clientA.nextJson((m) => m.type === 'welcome');

      clientB.sendJson({
        type: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        callsign: 'HeavyBravo',
        voicePersona: 'heavy_m',
      });
      await clientB.nextJson((m) => m.type === 'welcome');

      clientA.sendJson({
        type: 'room_create',
        name: 'VoiceSyncArena',
        privacy: 'private',
        botBackfill: false,
        scoreLimit: 1,
      });
      const joinedA = await clientA.nextJson((m) => m.type === 'room_joined');
      expect(joinedA.type).toBe('room_joined');
      if (joinedA.type !== 'room_joined') return;

      const entryA = joinedA.roster.find((r) => r.name === 'CmdAlpha');
      expect(entryA?.voicePersona).toBe('command_m');

      clientB.sendJson({ type: 'room_join', code: joinedA.room.code });
      const joinedB = await clientB.nextJson((m) => m.type === 'room_joined');
      expect(joinedB.type).toBe('room_joined');
      if (joinedB.type !== 'room_joined') return;
      expect(joinedB.roster.find((r) => r.name === 'CmdAlpha')?.voicePersona).toBe('command_m');
      expect(joinedB.roster.find((r) => r.name === 'HeavyBravo')?.voicePersona).toBe('heavy_m');

      // Live mid-match persona update broadcasts roster_update to peer
      clientB.sendJson({ type: 'set_voice_persona', voicePersona: 'recon_f' });
      const rosterUpdate = await clientA.nextJson(
        (m) =>
          m.type === 'roster_update' &&
          m.roster.some((r) => r.name === 'HeavyBravo' && r.voicePersona === 'recon_f')
      );
      expect(rosterUpdate.type).toBe('roster_update');

      // Immediate second set_voice_persona within 500ms is rate-limited on the server
      clientB.sendJson({ type: 'set_voice_persona', voicePersona: 'vanguard_f' });
      await new Promise((r) => setTimeout(r, 60));
      const room = srv.rooms.getRoom(joinedA.room.code)!;
      expect(room.getRoster().find((r) => r.name === 'HeavyBravo')?.voicePersona).toBe('recon_f');

      // Spectate toggle (combat -> spectator -> combat) preserves voicePersona
      const cidB = [...room.getRoster()].find((r) => r.name === 'HeavyBravo')!.actorId.replace(/^human_/, '');
      room.handleSpectateToggle(cidB, true);
      room.handleSpectateToggle(cidB, false);
      expect(room.getRoster().find((r) => r.name === 'HeavyBravo')?.voicePersona).toBe('recon_f');

      // Rematch reset preserves human voicePersona
      room.sim.resetForRematch();
      expect(room.getRoster().find((r) => r.name === 'CmdAlpha')?.voicePersona).toBe('command_m');
      expect(room.getRoster().find((r) => r.name === 'HeavyBravo')?.voicePersona).toBe('recon_f');

      // Lethal cratering in MatchSimulation emits crater(lethal: true) & kills actor; kOutActor emits kill with victimPos
      const actorA = room.sim.getActorById(joinedA.localActorId!)!;
      const gy = room.sim.map.getHeight(60, 0);
      actorA.health = 5;
      actorA.grounded = false;
      actorA.skiing = false;
      actorA.pos = { x: 60, y: gy + 0.2, z: 0 };
      actorA.vel = { x: 0, y: -55, z: 0 };
      const stepEvs = room.sim.step(1 / 60, new Map([[actorA.id, makeCmd(1)]]));
      const craterEvs = stepEvs.filter((e) => e.kind === 'weapon' && e.event.type === 'crater');
      expect(
        craterEvs.some((e) => e.kind === 'weapon' && e.event.type === 'crater' && e.event.lethal)
      ).toBe(true);
      expect(actorA.alive).toBe(false);

      const actorB = room.sim.getActorById(joinedB.localActorId!)!;
      expect(room.sim.kOutActor(actorB.id)).toBe(true);
      const kOutEvs = room.sim
        .drainPendingEvents()
        .filter((e) => e.kind === 'weapon' && e.event.type === 'kill' && e.event.victimId === actorB.id);
      expect(kOutEvs.length).toBe(1);
    } finally {
      clientA.ws.close();
      clientB.ws.close();
    }
  });

  it('auto-numbers duplicate callsigns per room across roster, chat, voice, spectate toggle, rematch & leave (STARCREST-164)', () => {
    const room = new MatchRoom({
      code: 'DDUP',
      name: 'Dedup Arena',
      privacy: 'private',
      botBackfill: true,
      teamSize: 4,
      autoStart: false,
      seed: 42,
    });
    const msgsA: ServerControlMessage[] = [];
    const msgsB: ServerControlMessage[] = [];
    const msgsC: ServerControlMessage[] = [];
    const msgsSpec: ServerControlMessage[] = [];
    const mkSock = (clientId: string, callsign: string, sink: ServerControlMessage[]): RoomClientSocket => ({
      clientId,
      callsign,
      pingMs: 12,
      sendBinary: () => {},
      sendJson: (m) => sink.push(m),
    });

    const sockA = mkSock('c1', 'Pilot', msgsA);
    const sockB = mkSock('c2', 'pilot', msgsB);
    const sockC = mkSock('c3', 'Pilot', msgsC);
    const sockSpec = mkSock('c4', 'Pilot', msgsSpec);

    const jA = room.addClient(sockA);
    const jB = room.addClient(sockB);
    const jC = room.addClient(sockC);
    const jS = room.addClient(sockSpec, undefined, true);
    expect(jA.ok && jB.ok && jC.ok && jS.ok).toBe(true);

    // Original socket.callsign is NEVER mutated
    expect(sockA.callsign).toBe('Pilot');
    expect(sockB.callsign).toBe('pilot');
    expect(sockC.callsign).toBe('Pilot');
    expect(sockSpec.callsign).toBe('Pilot');

    const roster = room.getRoster();
    expect(roster.find((r) => r.actorId === 'human_c1')?.name).toBe('Pilot');
    expect(roster.find((r) => r.actorId === 'human_c2')?.name).toBe('pilot 2');
    expect(roster.find((r) => r.actorId === 'human_c3')?.name).toBe('Pilot 3');

    // Voice peers & spectator displayCallsign match
    const peers = room.getVoicePeers();
    expect(peers.find((p) => p.clientId === 'c2')?.callsign).toBe('pilot 2');
    expect(peers.find((p) => p.clientId === 'c4')?.callsign).toBe('Pilot 4');

    // Chat senderName uses assigned displayCallsign
    room.handleChat('c2', 'all', 'Inbound!');
    const chatMsg = msgsA.find((m) => m.type === 'chat' && m.text === 'Inbound!');
    expect(chatMsg?.type === 'chat' && chatMsg.senderName).toBe('pilot 2');

    // Player <-> Spectator toggle preserves assigned displayCallsign
    room.handleSpectateToggle('c2', true);
    expect(room.getVoicePeers().find((p) => p.clientId === 'c2')?.callsign).toBe('pilot 2');
    room.handleSpectateToggle('c2', false);
    expect(room.getRoster().find((r) => r.actorId === 'human_c2')?.name).toBe('pilot 2');

    // Leaving releases the number for reuse, and joining a fresh room restores unnumbered callsign
    room.removeClient('c2');
    const sockD = mkSock('c5', 'Pilot', []);
    room.addClient(sockD);
    expect(room.getRoster().find((r) => r.actorId === 'human_c5')?.name).toBe('Pilot 2');

    const freshRoom = new MatchRoom({
      code: 'FRSH',
      name: 'Fresh Arena',
      privacy: 'public',
      botBackfill: true,
      autoStart: false,
      seed: 99,
    });
    freshRoom.addClient(sockB);
    expect(freshRoom.getRoster().find((r) => r.actorId === 'human_c2')?.name).toBe('pilot');

    room.dispose();
    freshRoom.dispose();
  });

  it('enforces Room Admin roles, co-admin grant/revoke, creator protection, live/restart updates, explicit delete & persistent room lifecycle (STARCREST-165)', async () => {
    const srv = await createStarcrestServer({ port: 0, host: '127.0.0.1', roomCreateCooldownMs: 0 });
    handles.push(srv);
    const url = `ws://127.0.0.1:${srv.port}/ws`;
    const connectHello = async (callsign: string) => {
      const c = await connectWs(url);
      c.sendJson({ type: 'hello', protocolVersion: PROTOCOL_VERSION, callsign });
      await c.nextJson((m) => m.type === 'welcome');
      return c;
    };
    const c1 = await connectHello('CreatorOne');
    const c2 = await connectHello('CoAdminTwo');
    const c3 = await connectHello('GuestThree');

    try {
      // 1. Creator creates persistent room -> receives creator role + adminToken (not leaked in room summary/roster/members)
      c1.sendJson({
        type: 'room_create',
        name: 'Admin HQ',
        privacy: 'public',
        botBackfill: true,
        mapId: 'mistfall_valley',
        mapRotation: 'rotate',
        mapPool: ['mistfall_valley', 'skybridge_canyon'],
        teamSize: 2,
      });
      const joined1 = await c1.nextJson((m) => m.type === 'room_joined');
      expect(joined1.type).toBe('room_joined');
      if (joined1.type !== 'room_joined') throw new Error('expected room_joined');
      const code = joined1.room.code;
      const creatorToken = joined1.adminToken!;
      expect(joined1.adminRole).toBe('creator');
      expect(typeof creatorToken).toBe('string');
      expect(creatorToken.length).toBeGreaterThanOrEqual(24);
      expect(joined1.room.persistent).toBe(true);
      expect(joined1.room.mapPool).toEqual(['mistfall_valley', 'skybridge_canyon']);
      // Token must NEVER appear in summary, roster, members, or /api/rooms
      expect(JSON.stringify(joined1.room)).not.toContain(creatorToken);
      expect(JSON.stringify(joined1.roster)).not.toContain(creatorToken);
      expect(JSON.stringify(joined1.members)).not.toContain(creatorToken);

      // c2 and c3 join
      c2.sendJson({ type: 'room_join', code });
      const joined2 = await c2.nextJson((m) => m.type === 'room_joined');
      expect(joined2.type === 'room_joined' && joined2.adminRole).toBeNull();
      expect(joined2.type === 'room_joined' && joined2.adminToken).toBeUndefined();

      c3.sendJson({ type: 'room_join', code });
      await c3.nextJson((m) => m.type === 'room_joined');

      // Non-admin room_update & room_delete rejected with NOT_ADMIN
      c3.sendJson({ type: 'room_update', code, patch: { name: 'Hacked' } });
      const errNotAdmin = await c3.nextJson((m) => m.type === 'error' && m.code === 'NOT_ADMIN');
      expect(errNotAdmin.type).toBe('error');
      await new Promise((r) => setTimeout(r, 420));
      c3.sendJson({ type: 'room_delete', code });
      const errDelNotAdmin = await c3.nextJson((m) => m.type === 'error' && m.code === 'NOT_ADMIN');
      expect(errDelNotAdmin.type).toBe('error');

      // 2. Promote c2 to Co-Admin -> receives room_admin_grant with fresh token & ADMIN badge in roster
      const c2Id = srv.rooms.getRoom(code)!.getMembers().find((m) => m.callsign === 'CoAdminTwo')!.clientId;
      const c1Id = srv.rooms.getRoom(code)!.getMembers().find((m) => m.callsign === 'CreatorOne')!.clientId;
      c1.sendJson({ type: 'room_admin_set', code, targetClientId: c2Id, isAdmin: true });
      const grant2 = await c2.nextJson((m) => m.type === 'room_admin_grant');
      if (grant2.type !== 'room_admin_grant') throw new Error('expected grant');
      const coToken = grant2.adminToken;
      expect(grant2.role).toBe('admin');
      expect(coToken).not.toBe(creatorToken);
      expect(srv.rooms.getRoom(code)!.getRoster().find((r) => r.clientId === c2Id)?.adminRole).toBe('admin');

      // Co-admin CANNOT demote original Creator
      c2.sendJson({ type: 'room_admin_set', code, targetClientId: c1Id, isAdmin: false });
      const errCreator = await c2.nextJson((m) => m.type === 'error' && m.code === 'CANNOT_DEMOTE_CREATOR');
      expect(errCreator.type).toBe('error');

      // 3. Co-admin live-safe room_update applies without restarting scores
      await new Promise((r) => setTimeout(r, 420));
      const roomObj = srv.rooms.getRoom(code)!;
      roomObj.sim.ctf.score.crimson_talon = 2;
      c2.sendJson({
        type: 'room_update',
        code,
        patch: { name: 'Admin HQ Live', friendlyFire: true, scoreLimit: 8 },
      });
      const updLive = await c1.nextJson((m) => m.type === 'room_updated');
      if (updLive.type !== 'room_updated') throw new Error('expected room_updated');
      expect(updLive.restarted).toBe(false);
      expect(updLive.room.name).toBe('Admin HQ Live');
      expect(updLive.room.friendlyFire).toBe(true);
      expect(roomObj.sim.ctf.score.crimson_talon).toBe(2);

      // 4. Shrinking teamSize below active humans (3 humans > 1v1 max 2) rejected with TEAM_SIZE_TOO_SMALL
      await new Promise((r) => setTimeout(r, 420));
      c1.sendJson({ type: 'room_update', code, patch: { teamSize: 1 } });
      const errShrink = await c1.nextJson((m) => m.type === 'error' && m.code === 'TEAM_SIZE_TOO_SMALL');
      expect(errShrink.type).toBe('error');

      // 5. Restart-requiring update (mapId change) resets match cleanly & resends room_joined
      await new Promise((r) => setTimeout(r, 420));
      c1.sendJson({ type: 'room_update', code, patch: { mapId: 'skybridge_canyon', mapRotation: 'static' } });
      const updRestart = await c1.nextJson((m) => m.type === 'room_updated');
      if (updRestart.type !== 'room_updated') throw new Error('expected restart update');
      expect(updRestart.restarted).toBe(true);
      expect(updRestart.room.mapId).toBe('skybridge_canyon');
      expect(updRestart.room.mapRotation).toBe('static');

      // 6. Creator revokes co-admin -> immediate room_admin_revoked & old coToken rejected with NOT_ADMIN
      await new Promise((r) => setTimeout(r, 420));
      c1.sendJson({ type: 'room_admin_set', code, targetClientId: c2Id, isAdmin: false });
      const revoked2 = await c2.nextJson((m) => m.type === 'room_admin_revoked');
      expect(revoked2.type).toBe('room_admin_revoked');
      await new Promise((r) => setTimeout(r, 420));
      c2.sendJson({ type: 'room_update', code, adminToken: coToken, patch: { name: 'Replay' } });
      const errReplay = await c2.nextJson((m) => m.type === 'error' && m.code === 'NOT_ADMIN');
      expect(errReplay.type).toBe('error');

      // 7. Creator leaves room -> room persists & creatorToken still verifies in room_admin_check, then deletes from Lobby!
      c1.sendJson({ type: 'room_leave' });
      await new Promise((r) => setTimeout(r, 80));
      expect(srv.rooms.getRoom(code)).toBeDefined();
      c1.sendJson({ type: 'room_admin_check', tokens: [{ code, adminToken: creatorToken }] });
      const checkBefore = await c1.nextJson((m) => m.type === 'room_admin_rooms');
      if (checkBefore.type !== 'room_admin_rooms') throw new Error('expected room_admin_rooms');
      expect(checkBefore.rooms.map((r) => r.code)).toEqual([code]);
      expect(checkBefore.staleCodes).toEqual([]);

      await new Promise((r) => setTimeout(r, 420));
      c1.sendJson({ type: 'room_delete', code, adminToken: creatorToken });
      const closed2 = await c2.nextJson((m) => m.type === 'room_closed');
      const deleted1 = await c1.nextJson((m) => m.type === 'room_deleted');
      expect(closed2.type === 'room_closed' && closed2.code).toBe(code);
      expect(deleted1.type === 'room_deleted' && deleted1.code).toBe(code);
      expect(srv.rooms.getRoom(code)).toBeUndefined();

      c1.sendJson({ type: 'room_admin_check', tokens: [{ code, adminToken: creatorToken }] });
      const checkAfter = await c1.nextJson((m) => m.type === 'room_admin_rooms');
      if (checkAfter.type !== 'room_admin_rooms') throw new Error('expected room_admin_rooms');
      expect(checkAfter.rooms).toEqual([]);
      expect(checkAfter.staleCodes).toEqual([code]);
    } finally {
      c1.ws.close();
      c2.ws.close();
      c3.ws.close();
    }

    // 8. RoomManager persistent TTL, per-IP quota & two-pass eviction order
    const mgr = new RoomManager(3, undefined, {
      persistentEmptyGcMs: PERSISTENT_EMPTY_GC_MS,
      maxPersistentRoomsPerIp: 2,
    });
    try {
      const p1 = mgr.createRoom({ privacy: 'public', botBackfill: true, persistent: true, creatorIp: '10.0.0.1' });
      const p2 = mgr.createRoom({ privacy: 'public', botBackfill: true, persistent: true, creatorIp: '10.0.0.1' });
      const p3 = mgr.createRoom({ privacy: 'public', botBackfill: true, persistent: true, creatorIp: '10.0.0.1' });
      expect(p1.ok && p2.ok).toBe(true);
      expect(p3.ok).toBe(false);
      if (!p3.ok) expect(p3.code).toBe('MAX_ROOMS_PER_IP');
      expect(MAX_PERSISTENT_ROOMS_PER_IP).toBe(4);

      const eph = mgr.createRoom({ privacy: 'public', botBackfill: true, persistent: false });
      expect(eph.ok).toBe(true);
      // Room capacity = 3 (2 persistent + 1 ephemeral). Adding a 4th evicts ephemeral FIRST!
      const pOther = mgr.createRoom({ privacy: 'public', botBackfill: true, persistent: true, creatorIp: '10.0.0.2' });
      expect(pOther.ok).toBe(true);
      if (eph.ok) expect(mgr.getRoom(eph.room.code)).toBeUndefined();
      if (p1.ok) expect(mgr.getRoom(p1.room.code)).toBeDefined();
      if (p2.ok) expect(mgr.getRoom(p2.room.code)).toBeDefined();

      // Persistent rooms survive EMPTY_GC_MS (60s) and expire after PERSISTENT_EMPTY_GC_MS (24h)
      const now = Date.now();
      mgr.sweepEmptyRooms(now + EMPTY_GC_MS + 5000);
      expect(mgr.getRoomCount()).toBe(3);
      mgr.sweepEmptyRooms(now + PERSISTENT_EMPTY_GC_MS + 5000);
      expect(mgr.getRoomCount()).toBe(0);
    } finally {
      mgr.dispose();
    }
  });
});
