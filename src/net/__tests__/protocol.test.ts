import { describe, expect, it } from 'vitest';
import type { PlayerCommand } from '../../game/types';
import {
  decodeClientInput,
  decodeServerSnapshot,
  encodeClientInput,
  encodeServerSnapshot,
  PACKET_CLIENT_INPUT,
  PACKET_SERVER_SNAPSHOT,
  deduplicateCallsign,
  isServerControlMessage,
  parseClientControlMessage,
  PROTOCOL_VERSION,
  sanitizeAdminToken,
  sanitizeCallsign,
  sanitizeMapPool,
  SNAPSHOT_BASE_SYSTEM_BYTES,
  SNAPSHOT_FLAG_BYTES,
  SNAPSHOT_HEADER_BYTES,
  type ServerSnapshot,
  type SnapshotActor,
  type SnapshotProjectile,
} from '../protocol';

function makeActorSnap(slotId: number): SnapshotActor {
  return {
    slotId,
    team: slotId % 2 === 0 ? 'crimson_talon' : 'azure_spire',
    controller: slotId < 2 ? 'human' : 'bot',
    weapon: slotId % 3 === 0 ? 'discus' : slotId % 3 === 1 ? 'chaingun' : 'grenade',
    role: slotId % 3 === 0 ? 'capper' : slotId % 3 === 1 ? 'chaser' : 'defender',
    armorClass: 'medium',
    pack: 'shield',
    packActive: false,
    packCooldown: 0,
    beltGrenades: 3,
    maxHealth: 120,
    maxEnergy: 100,
    alive: true,
    grounded: slotId % 2 === 0,
    skiing: slotId % 2 === 1,
    jetting: slotId === 0,
    outOfBounds: false,
    skiChain: slotId % 7,
    pos: { x: -120.5 + slotId * 24.25, y: 18.75 + slotId, z: 210.125 - slotId * 42.5 },
    vel: { x: 45.25 - slotId * 3, y: -4.8 + slotId * 0.5, z: -62.4 + slotId * 2 },
    yaw: -2.4 + slotId * 0.45,
    pitch: -0.35 + slotId * 0.08,
    health: 88,
    energy: 74,
    ammo: { discus: 20, chaingun: 112, grenade: 14, laser: 18, mortar: 14, plasma: 36, elf: 0, blaster: 0, targeter: 0 },
    weaponCooldown: 0.42,
    jumpBufferTimer: 0.14,
    skiPulseTimer: 0.28,
    coyoteTimer: 0.06,
    respawnTimer: 0,
    kills: 5,
    deaths: 2,
    caps: 1,
    pingMs: 36,
  };
}

function makeProjSnap(id: number): SnapshotProjectile {
  return {
    id,
    weapon: id % 2 === 0 ? 'discus' : 'grenade',
    ownerSlotId: id % 10,
    team: id % 2 === 0 ? 'crimson_talon' : 'azure_spire',
    bouncesLeft: id % 2,
    pos: { x: 10 + id * 3.5, y: 22.5, z: -40 + id * 5.25 },
    vel: { x: 12.5, y: 8.25, z: -85.5 },
    age: 0.45,
  };
}

describe('Binary Wire Protocol & Defensive Parsing (STARCREST-033)', () => {
  it('encodes/decodes 1..3 redundant ClientInputPacket commands with exact 62-byte size for 3 commands', () => {
    const cmds: PlayerCommand[] = [
      {
        seq: 101,
        tick: 500,
        forward: 1,
        right: -0.5,
        jumpPressed: true,
        jet: false,
        fire: false,
        weapon: 'discus',
        yaw: 2.75,
        pitch: -0.45,
        clientTimeMs: 123456,
      },
      {
        seq: 102,
        tick: 501,
        forward: 0.5,
        right: 1,
        jumpPressed: false,
        jet: true,
        fire: true,
        weapon: 'chaingun',
        yaw: -3.05,
        pitch: 0.85,
        clientTimeMs: 123473,
      },
      {
        seq: 103,
        tick: 502,
        forward: -1,
        right: 0,
        jumpPressed: true,
        jet: true,
        fire: true,
        weapon: 'grenade',
        yaw: 0.1234,
        pitch: 1.45,
        clientTimeMs: 123490,
      },
    ];

    const encoded = encodeClientInput(cmds);
    expect(encoded.byteLength).toBe(62);
    expect(encoded[0]).toBe(PACKET_CLIENT_INPUT);

    const decoded = decodeClientInput(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.length).toBe(3);

    for (let i = 0; i < cmds.length; i++) {
      expect(decoded![i].seq).toBe(cmds[i].seq);
      expect(decoded![i].tick).toBe(cmds[i].tick);
      expect(decoded![i].forward).toBeCloseTo(cmds[i].forward, 2);
      expect(decoded![i].right).toBeCloseTo(cmds[i].right, 2);
      expect(decoded![i].jumpPressed).toBe(cmds[i].jumpPressed);
      expect(decoded![i].jet).toBe(cmds[i].jet);
      expect(decoded![i].fire).toBe(cmds[i].fire);
      expect(decoded![i].weapon).toBe(cmds[i].weapon);
      expect(decoded![i].yaw).toBeCloseTo(cmds[i].yaw, 3);
      expect(decoded![i].pitch).toBeCloseTo(cmds[i].pitch, 3);
    }
  });

  it('round-trips ServerSnapshotPacket (10 actors + 16 projectiles) well under 1,750 bytes (<= 35 KB/s @ 20 Hz)', () => {
    const snap: ServerSnapshot = {
      serverTick: 3600,
      ackInputSeq: 777,
      matchTimeRemaining: 512.5,
      matchEnded: false,
      winner: null,
      score: { crimson_talon: 3, azure_spire: 2 },
      rematchCountdownSec: 0,
      flags: {
        crimson_talon: {
          team: 'crimson_talon',
          status: 'CARRIED',
          carrierSlotId: 1,
          dropTimer: 0,
          pos: { x: 12.5, y: 18.25, z: -44.5 },
          vel: { x: 20.5, y: 1.5, z: -38.25 },
        },
        azure_spire: {
          team: 'azure_spire',
          status: 'DROPPED',
          carrierSlotId: -1,
          dropTimer: 24.35,
          pos: { x: -55.25, y: 11.75, z: 80.5 },
          vel: { x: 0, y: 0, z: 0 },
        },
      },
      actors: Array.from({ length: 10 }, (_, i) => makeActorSnap(i)),
      projectiles: Array.from({ length: 16 }, (_, i) => makeProjSnap(i + 1)),
    };

    const bytes = encodeServerSnapshot(snap);
    expect(bytes[0]).toBe(PACKET_SERVER_SNAPSHOT);
    // <= 1,750 bytes guarantees <= 35 KB/s @ 20 Hz
    expect(bytes.byteLength).toBeLessThanOrEqual(1750);
    // Protocol v5: 32B hdr + 56B flags + 64B baseSys + 16B outpost + 10*60B actors + 16*30B proj + 32B painted + 6B mode = 1286B
    expect(bytes.byteLength).toBe(32 + 56 + 64 + 16 + 10 * 60 + 16 * 30 + 32 + 6);

    const decoded = decodeServerSnapshot(bytes);
    expect(decoded).not.toBeNull();
    expect(decoded!.serverTick).toBe(3600);
    expect(decoded!.ackInputSeq).toBe(777);
    expect(decoded!.score.crimson_talon).toBe(3);
    expect(decoded!.score.azure_spire).toBe(2);
    expect(decoded!.flags.crimson_talon.status).toBe('CARRIED');
    expect(decoded!.flags.crimson_talon.carrierSlotId).toBe(1);
    expect(decoded!.flags.azure_spire.dropTimer).toBeCloseTo(24.35, 2);
    expect(decoded!.actors.length).toBe(10);
    expect(decoded!.projectiles.length).toBe(16);

    const a0 = decoded!.actors[0];
    expect(a0.pos.x).toBeCloseTo(snap.actors[0].pos.x, 3);
    expect(a0.vel.z).toBeCloseTo(snap.actors[0].vel.z, 2);
    expect(a0.jumpBufferTimer).toBeCloseTo(0.14, 2);
    expect(a0.skiPulseTimer).toBeCloseTo(0.28, 2);
    expect(a0.coyoteTimer).toBeCloseTo(0.06, 2);
    expect(a0.pingMs).toBe(36);
  });

  it('rejects malformed, truncated, NaN, and invalid-enum buffers without throwing', () => {
    expect(decodeClientInput(new Uint8Array(0))).toBeNull();
    expect(decodeClientInput(new Uint8Array([0x99, 1]))).toBeNull();
    expect(decodeClientInput(new Uint8Array([PACKET_CLIENT_INPUT, 0]))).toBeNull();
    expect(decodeClientInput(new Uint8Array([PACKET_CLIENT_INPUT, 4, ...new Array(80).fill(0)]))).toBeNull();
    expect(decodeClientInput(new Uint8Array([PACKET_CLIENT_INPUT, 1, 0, 0]))).toBeNull();

    // Invalid weapon index 3
    const badWeapon = encodeClientInput([
      {
        seq: 1,
        tick: 1,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        fire: false,
        weapon: 'discus',
        yaw: 0,
        pitch: 0,
      },
    ]);
    badWeapon[2 + 10] = 15 << 3;
    expect(decodeClientInput(badWeapon)).toBeNull();

    // Truncated / bogus snapshot
    expect(decodeServerSnapshot(new Uint8Array(10))).toBeNull();
    const validSnap = encodeServerSnapshot({
      serverTick: 1,
      ackInputSeq: 1,
      matchTimeRemaining: 600,
      matchEnded: false,
      winner: null,
      score: { crimson_talon: 0, azure_spire: 0 },
      rematchCountdownSec: 0,
      flags: {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 } },
      },
      actors: [],
      projectiles: [],
    });
    expect(decodeServerSnapshot(validSnap.slice(0, validSnap.byteLength - 4))).toBeNull();

    // Inject NaN into matchTimeRemaining
    const nanSnap = validSnap.slice();
    new DataView(nanSnap.buffer).setFloat32(16, Number.NaN, true);
    expect(decodeServerSnapshot(nanSnap)).toBeNull();
  });

  it('validates JSON control envelopes and enforces public botBackfill & XSS-safe callsigns', () => {
    expect(sanitizeCallsign('<script>alert(1)</script>')).toBe('scriptalert1scri');
    expect(sanitizeCallsign('   ')).toBe('Pilot');

    // Public room cannot disable botBackfill
    const pubCreate = parseClientControlMessage(
      JSON.stringify({ type: 'room_create', privacy: 'public', botBackfill: false, name: '<b>Arena</b>' })
    );
    expect(pubCreate).not.toBeNull();
    expect(pubCreate!.type === 'room_create' && pubCreate!.botBackfill).toBe(true);

    // Private room honors botBackfill: false
    const privCreate = parseClientControlMessage(
      JSON.stringify({ type: 'room_create', privacy: 'private', botBackfill: false })
    );
    expect(privCreate).not.toBeNull();
    expect(privCreate!.type === 'room_create' && privCreate!.botBackfill).toBe(false);

    // Reject unknown quick_comms key & broken JSON
    expect(parseClientControlMessage(JSON.stringify({ type: 'quick_comms', key: 'Z' }))).toBeNull();
    expect(parseClientControlMessage('{not json')).toBeNull();
  });

  it('STARCREST-066 Protocol v3 round-trips all 9 weapons, auxFlags, 5-slot loadouts, Mines, Beacons, Deployables, Drops, PaintedTargets & turret control', () => {
    const cmds = [
      {
        seq: 42,
        tick: 100,
        forward: 1,
        right: -0.5,
        jumpPressed: true,
        jet: false,
        fire: true,
        packToggle: true,
        throwGrenade: false,
        passFlag: false,
        useRepairKit: true,
        dropMine: true,
        placeBeacon: true,
        deployPack: true,
        weapon: 'targeter' as const,
        yaw: 0.75,
        pitch: -0.3,
        clientTimeMs: 9999,
      },
      {
        seq: 43,
        tick: 101,
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: true,
        fire: true,
        weapon: 'elf' as const,
        yaw: -1.1,
        pitch: 0.4,
      },
      {
        seq: 44,
        tick: 102,
        forward: 0.5,
        right: 0.5,
        jumpPressed: false,
        jet: false,
        fire: true,
        weapon: 'blaster' as const,
        yaw: 2.1,
        pitch: 0.1,
      },
    ];
    const encodedIn = encodeClientInput(cmds);
    const decodedIn = decodeClientInput(encodedIn);
    expect(decodedIn).not.toBeNull();
    expect(decodedIn!.length).toBe(3);
    expect(decodedIn![0].weapon).toBe('targeter');
    expect(decodedIn![0].useRepairKit).toBe(true);
    expect(decodedIn![0].dropMine).toBe(true);
    expect(decodedIn![0].placeBeacon).toBe(true);
    expect(decodedIn![0].deployPack).toBe(true);
    expect(decodedIn![1].weapon).toBe('elf');
    expect(decodedIn![2].weapon).toBe('blaster');

    const snapBytes = encodeServerSnapshot({
      serverTick: 500,
      ackInputSeq: 44,
      matchTimeRemaining: 420,
      matchEnded: false,
      winner: null,
      score: { crimson_talon: 2, azure_spire: 1 },
      rematchCountdownSec: 0,
      flags: {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 22, z: 460 }, vel: { x: 0, y: 0, z: 0 } },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 22, z: -460 }, vel: { x: 0, y: 0, z: 0 } },
      },
      actors: [
        {
          slotId: 0,
          team: 'crimson_talon',
          controller: 'human',
          weapon: 'mortar',
          role: 'raider',
          armorClass: 'heavy',
          pack: 'deploy_turret',
          packActive: false,
          packCooldown: 4.5,
          beltGrenades: 3,
          mines: 2,
          beacons: 1,
          repairKits: 0,
          repairKitActive: true,
          controlledTurretSlot: 2,
          loadoutSlots: ['discus', 'plasma', 'mortar', 'elf', 'blaster'],
          maxHealth: 195,
          maxEnergy: 95,
          alive: true,
          grounded: true,
          skiing: false,
          jetting: false,
          outOfBounds: false,
          skiChain: 0,
          pos: { x: 10, y: 18, z: 430 },
          vel: { x: 1, y: 0, z: -2 },
          yaw: 0.5,
          pitch: -0.1,
          health: 150,
          energy: 80,
          ammo: { discus: 20, chaingun: 120, grenade: 16, laser: 18, mortar: 11, plasma: 30, elf: 0, blaster: 0, targeter: 0 },
          weaponCooldown: 0.4,
          jumpBufferTimer: 0,
          skiPulseTimer: 0,
          coyoteTimer: 0,
          respawnTimer: 0,
          kills: 4,
          deaths: 1,
          caps: 0,
          pingMs: 24,
        },
      ],
      projectiles: [],
      mines: [{ id: 7, team: 'crimson_talon', ownerSlotId: 0, grounded: true, armed: true, pos: { x: 1, y: 22, z: 458 } }],
      beacons: [{ id: 3, team: 'azure_spire', health: 35, pos: { x: -12, y: 18, z: 0 } }],
      deployables: [
        { numId: 9, kind: 'turret', team: 'crimson_talon', online: true, powered: true, usesLeft: 0, health: 140, pos: { x: 14, y: 18, z: 430 }, yaw: 0.8, pitch: 0.2 },
        { numId: 10, kind: 'inv', team: 'crimson_talon', online: true, powered: true, usesLeft: 0, health: 180, pos: { x: -14, y: 18, z: 430 }, yaw: 0, pitch: 0 },
      ],
      droppedPacks: [{ id: 12, weapon: 'discus', ammoAmount: 8, repairKit: true, pos: { x: 0, y: 16, z: 5 } }],
      paintedTargets: {
        crimson_talon: { team: 'crimson_talon', active: true, painterSlotId: 0, timer: 1.3, pos: { x: 0, y: 20, z: -450 } },
        azure_spire: { team: 'azure_spire', active: false, painterSlotId: 255, timer: 0, pos: { x: 0, y: 0, z: 0 } },
      },
    });

    const dec = decodeServerSnapshot(snapBytes);
    expect(dec).not.toBeNull();
    const a = dec!.actors[0];
    expect(a.armorClass).toBe('heavy');
    expect(a.pack).toBe('deploy_turret');
    expect(a.loadoutSlots).toEqual(['discus', 'plasma', 'mortar', 'elf', 'blaster']);
    expect(a.mines).toBe(2);
    expect(a.beacons).toBe(1);
    expect(a.repairKits).toBe(0);
    expect(a.repairKitActive).toBe(true);
    expect(a.controlledTurretSlot).toBe(2);
    expect(dec!.mines?.length).toBe(1);
    expect(dec!.mines![0].armed).toBe(true);
    expect(dec!.beacons?.length).toBe(1);
    expect(dec!.deployables?.length).toBe(2);
    expect(dec!.deployables![1].kind).toBe('inv');
    expect(dec!.droppedPacks?.length).toBe(1);
    expect(dec!.droppedPacks![0].repairKit).toBe(true);
    expect(dec!.paintedTargets?.crimson_talon.active).toBe(true);

    // Control messages for v3
    const loadoutMsg = parseClientControlMessage(JSON.stringify({
      type: 'select_loadout',
      armorClass: 'heavy',
      pack: 'deploy_inv',
      weapons: ['discus', 'mortar', 'elf', 'blaster', 'targeter'],
    }));
    expect(loadoutMsg?.type).toBe('select_loadout');
    const turMsg = parseClientControlMessage(JSON.stringify({ type: 'turret_control', turretId: 'crimson_talon_turret_0' }));
    expect(turMsg?.type).toBe('turret_control');
    const ordMsg = parseClientControlMessage(JSON.stringify({ type: 'team_order', kind: 'waypoint', waypoint: { x: 10, y: 18, z: -20 } }));
    expect(ordMsg?.type).toBe('team_order');
  });

  it('preserves 32-byte base-system struct under PROTOCOL_VERSION=5 while syncing turrets[2], terminals[0..1] & vehiclePad with backwards-compatible extFlag=0 decode (STARCREST-074/090)', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    expect(SNAPSHOT_BASE_SYSTEM_BYTES).toBe(32);

    const bytes = encodeServerSnapshot({
      serverTick: 77,
      ackInputSeq: 19,
      matchTimeRemaining: 520,
      matchEnded: false,
      rematchCountdownSec: 0,
      winner: null,
      score: { crimson_talon: 2, azure_spire: 1 },
      flags: {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: 255, dropTimer: 0, pos: { x: 0, y: 21, z: 460 }, vel: { x: 0, y: 0, z: 0 } },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: 255, dropTimer: 0, pos: { x: 0, y: 21, z: -460 }, vel: { x: 0, y: 0, z: 0 } },
      },
      baseSystems: {
        crimson_talon: {
          generatorHp: 400,
          generatorOnline: true,
          radarHp: 180,
          radarOnline: true,
          turrets: [
            { hp: 220, online: true, yaw: 0.5, pitch: -0.1 },
            { hp: 140, online: true, yaw: -0.4, pitch: 0.2 },
            { hp: 165, online: true, yaw: 1.25, pitch: -0.22 },
          ],
          terminals: [
            { hp: 0, destroyed: true },
            { hp: 175, destroyed: false },
          ],
        },
        azure_spire: {
          generatorHp: 0,
          generatorOnline: false,
          radarHp: 200,
          radarOnline: false,
          turrets: [
            { hp: 250, online: false, yaw: 0, pitch: 0 },
            { hp: 250, online: false, yaw: 0, pitch: 0 },
            { hp: 90, online: false, yaw: -2.1, pitch: 0.15 },
          ],
          terminals: [
            { hp: 220, destroyed: false },
            { hp: 80, destroyed: true },
          ],
        },
      },
      actors: [],
      projectiles: [],
    });

    const dec = decodeServerSnapshot(bytes);
    expect(dec?.baseSystems).toBeDefined();
    const ct = dec!.baseSystems!.crimson_talon;
    expect(ct.turrets.length).toBe(3);
    expect(ct.turrets[2]!.hp).toBe(165);
    expect(ct.turrets[2]!.online).toBe(true);
    expect(ct.turrets[2]!.yaw).toBeCloseTo(1.25, 1);
    expect(ct.turrets[2]!.pitch).toBeCloseTo(-0.22, 1);
    expect(ct.terminals?.[0]).toEqual({ hp: 0, destroyed: true });
    expect(ct.terminals?.[1]).toEqual({ hp: 175, destroyed: false });

    const az = dec!.baseSystems!.azure_spire;
    expect(az.turrets[2]!.hp).toBe(90);
    expect(az.turrets[2]!.online).toBe(false);
    expect(az.terminals?.[0]).toEqual({ hp: 220, destroyed: false });
    expect(az.terminals?.[1]).toEqual({ hp: 80, destroyed: true });

    // Legacy backwards-compatible decode when extFlag byte (off+5) === 0
    const legacy = new Uint8Array(bytes);
    legacy[SNAPSHOT_HEADER_BYTES + 2 * SNAPSHOT_FLAG_BYTES + 5] = 0;
    const decLegacy = decodeServerSnapshot(legacy);
    expect(decLegacy!.baseSystems!.crimson_talon.turrets.length).toBe(3);
    expect(decLegacy!.baseSystems!.crimson_talon.turrets[2]!.hp).toBe(220);
    expect(decLegacy!.baseSystems!.crimson_talon.terminals?.[0]).toEqual({ hp: 220, destroyed: false });
  });

  it('STARCREST-080 Protocol v4/v5 round-trips 16-bit team scores, modeState (C&H control points / Rabbit carrier), room settings, sanitized chat, and spectate_toggle', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    const bytes = encodeServerSnapshot({
      serverTick: 999,
      ackInputSeq: 42,
      matchTimeRemaining: 315.5,
      matchEnded: false,
      rematchCountdownSec: 0,
      winner: null,
      score: { crimson_talon: 400, azure_spire: 312 },
      flags: {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 18, z: 300 }, vel: { x: 0, y: 0, z: 0 } },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 18, z: -300 }, vel: { x: 0, y: 0, z: 0 } },
      },
      actors: [],
      projectiles: [],
      modeState: {
        mode: 'cnh',
        rabbitCarrierSlot: 3,
        flagsBitfield: 1,
        controlPoints: [
          { owner: 'crimson_talon', flipCooldown: 1.8 },
          { owner: 'azure_spire', flipCooldown: 0 },
          { owner: null, flipCooldown: 0.5 },
        ],
      },
    });
    // Base empty v5 snapshot (32 hdr + 56 flags + 64 baseSys + 16 outpost + 32 painted) + 6B mode header + 3 * 2B control points
    expect(bytes.byteLength).toBe(32 + 56 + 64 + 16 + 32 + 6 + 6);
    const dec = decodeServerSnapshot(bytes);
    expect(dec).not.toBeNull();
    expect(dec!.score.crimson_talon).toBe(400);
    expect(dec!.score.azure_spire).toBe(312);
    expect(dec!.modeState?.mode).toBe('cnh');
    expect(dec!.modeState?.rabbitCarrierSlot).toBe(3);
    expect(dec!.modeState?.controlPoints.length).toBe(3);
    expect(dec!.modeState?.controlPoints[0].owner).toBe('crimson_talon');
    expect(dec!.modeState?.controlPoints[0].flipCooldown).toBeCloseTo(1.8, 1);
    expect(dec!.modeState?.controlPoints[1].owner).toBe('azure_spire');
    expect(dec!.modeState?.controlPoints[2].owner).toBeNull();

    // room_create settings parsing
    const createMsg = parseClientControlMessage(JSON.stringify({
      type: 'room_create',
      name: 'Skybridge CNH',
      privacy: 'public',
      botBackfill: true,
      mapId: 'skybridge_canyon',
      mode: 'cnh',
      teamSize: 5,
      botDifficulty: 'ace',
      scoreLimit: 300,
      timeLimitSec: 480,
      friendlyFire: true,
    }));
    expect(createMsg?.type).toBe('room_create');
    if (createMsg?.type === 'room_create') {
      expect(createMsg.mapId).toBe('skybridge_canyon');
      expect(createMsg.mode).toBe('cnh');
      expect(createMsg.botDifficulty).toBe('ace');
      expect(createMsg.friendlyFire).toBe(true);
    }

    // chat control-char stripping & 160-char clamp
    const longRaw = 'Hello\u0000\u0007World ' + 'x'.repeat(200);
    const chatMsg = parseClientControlMessage(JSON.stringify({
      type: 'chat',
      scope: 'team',
      text: longRaw,
    }));
    expect(chatMsg?.type).toBe('chat');
    if (chatMsg?.type === 'chat') {
      expect(chatMsg.scope).toBe('team');
      expect(chatMsg.text.includes('\u0000')).toBe(false);
      expect(chatMsg.text.length).toBeLessThanOrEqual(160);
    }
    expect(parseClientControlMessage(JSON.stringify({ type: 'chat', scope: 'all', text: '   \u0000  ' }))).toBeNull();

    // spectate_toggle & room_join spectator flag
    const specMsg = parseClientControlMessage(JSON.stringify({ type: 'spectate_toggle', spectate: true }));
    expect(specMsg).toEqual({ type: 'spectate_toggle', spectate: true });
    const joinSpec = parseClientControlMessage(JSON.stringify({ type: 'room_join', code: 'ABCD', spectator: true }));
    expect(joinSpec?.type).toBe('room_join');
    if (joinSpec?.type === 'room_join') {
      expect(joinSpec.spectator).toBe(true);
    }
  });

  it('STARCREST-090 Protocol v5 round-trips vehicles, midfield outpost, vehicle pads, sensor_jammer pack, turretKind/vehicleKind projectiles & vehicle/outpost control messages', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    const bytes = encodeServerSnapshot({
      serverTick: 1414,
      ackInputSeq: 88,
      matchTimeRemaining: 410.25,
      matchEnded: false,
      rematchCountdownSec: 0,
      winner: null,
      score: { crimson_talon: 2, azure_spire: 1 },
      flags: {
        crimson_talon: { team: 'crimson_talon', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 20, z: 320 }, vel: { x: 0, y: 0, z: 0 } },
        azure_spire: { team: 'azure_spire', status: 'AT_BASE', carrierSlotId: -1, dropTimer: 0, pos: { x: 0, y: 20, z: -320 }, vel: { x: 0, y: 0, z: 0 } },
      },
      baseSystems: {
        crimson_talon: {
          generatorHp: 400,
          generatorOnline: true,
          radarHp: 200,
          radarOnline: true,
          turrets: [
            { hp: 250, online: true, yaw: 0.2, pitch: 0.1 },
            { hp: 250, online: true, yaw: -0.2, pitch: 0.05 },
            { hp: 220, online: true, yaw: 1.0, pitch: -0.2 },
          ],
          terminals: [
            { hp: 220, destroyed: false },
            { hp: 220, destroyed: false },
          ],
          vehiclePad: { hp: 215, online: true, destroyed: false, spawnCooldown: 14.5 },
        },
        azure_spire: {
          generatorHp: 0,
          generatorOnline: false,
          radarHp: 120,
          radarOnline: false,
          turrets: [
            { hp: 250, online: false, yaw: 0, pitch: 0 },
            { hp: 250, online: false, yaw: 0, pitch: 0 },
            { hp: 220, online: false, yaw: 0, pitch: 0 },
          ],
          terminals: [
            { hp: 220, destroyed: false },
            { hp: 220, destroyed: false },
          ],
          vehiclePad: { hp: 0, online: false, destroyed: true, spawnCooldown: 0 },
        },
      },
      midfieldOutpost: {
        owner: 'crimson_talon',
        flipCooldown: 2.35,
        turretHp: 265,
        turretOnline: true,
        turretDestroyed: false,
        turretYaw: 1.42,
        turretPitch: 0.31,
      },
      vehicles: [
        {
          id: 7,
          kind: 'lpc',
          team: 'crimson_talon',
          pos: { x: 42.5, y: 55.25, z: -18.75 },
          vel: { x: 18.2, y: 3.4, z: -34.6 },
          yaw: 0.65,
          pitch: -0.18,
          roll: 0.24,
          health: 410,
          energy: 74,
          weaponCooldown: 0.22,
          pilotSlotId: 0,
          passengerSlotIds: [1, 2, -1, -1],
        },
        {
          id: 12,
          kind: 'hpc',
          team: 'azure_spire',
          pos: { x: -80, y: 40, z: 12 },
          vel: { x: -12, y: 0, z: 15 },
          yaw: -1.2,
          pitch: 0.1,
          roll: -0.15,
          health: 700,
          energy: 100,
          weaponCooldown: 0,
          pilotSlotId: -1,
          passengerSlotIds: [-1, -1, -1, -1],
        },
      ],
      actors: [
        {
          ...makeActorSnap(0),
          pack: 'sensor_jammer',
          packActive: true,
          vehicleId: 7,
          vehicleSeat: 0,
        },
        {
          ...makeActorSnap(1),
          controlledTurretSlot: 27,
          vehicleId: null,
          vehicleSeat: -1,
        },
      ],
      projectiles: [
        { ...makeProjSnap(101), weapon: 'discus', turretKind: 'rocket' },
        { ...makeProjSnap(102), weapon: 'mortar', turretKind: 'mortar' },
        { ...makeProjSnap(103), weapon: 'blaster', turretKind: 'blaster' },
        { ...makeProjSnap(104), weapon: 'plasma', fromVehicle: true, vehicleKind: 'lpc' },
      ],
    });

    const dec = decodeServerSnapshot(bytes);
    expect(dec).not.toBeNull();
    expect(dec!.baseSystems!.crimson_talon.vehiclePad?.hp).toBe(215);
    expect(dec!.baseSystems!.crimson_talon.vehiclePad?.online).toBe(true);
    expect(dec!.baseSystems!.crimson_talon.vehiclePad?.spawnCooldown).toBeCloseTo(14.5, 1);
    expect(dec!.baseSystems!.azure_spire.vehiclePad?.online).toBe(false);
    expect(dec!.baseSystems!.azure_spire.vehiclePad?.destroyed).toBe(true);

    expect(dec!.midfieldOutpost?.owner).toBe('crimson_talon');
    expect(dec!.midfieldOutpost?.flipCooldown).toBeCloseTo(2.35, 1);
    expect(dec!.midfieldOutpost?.turretHp).toBe(265);
    expect(dec!.midfieldOutpost?.turretOnline).toBe(true);
    expect(dec!.midfieldOutpost?.turretYaw).toBeCloseTo(1.42, 2);
    expect(dec!.midfieldOutpost?.turretPitch).toBeCloseTo(0.31, 2);

    expect(dec!.vehicles?.length).toBe(2);
    const v0 = dec!.vehicles![0];
    expect(v0.id).toBe(7);
    expect(v0.kind).toBe('lpc');
    expect(v0.team).toBe('crimson_talon');
    expect(v0.pos.x).toBeCloseTo(42.5, 2);
    expect(v0.vel.z).toBeCloseTo(-34.6, 1);
    expect(v0.roll).toBeCloseTo(0.24, 2);
    expect(v0.health).toBe(410);
    expect(v0.energy).toBe(74);
    expect(v0.pilotSlotId).toBe(0);
    expect(v0.passengerSlotIds).toEqual([1, 2, -1, -1]);

    expect(dec!.actors[0].pack).toBe('sensor_jammer');
    expect(dec!.actors[0].packActive).toBe(true);
    expect(dec!.actors[0].vehicleId).toBe(7);
    expect(dec!.actors[0].vehicleSeat).toBe(0);
    expect(dec!.actors[1].controlledTurretSlot).toBe(27);
    expect(dec!.actors[1].vehicleId).toBeNull();

    expect(dec!.projectiles[0].turretKind).toBe('rocket');
    expect(dec!.projectiles[1].turretKind).toBe('mortar');
    expect(dec!.projectiles[2].turretKind).toBe('blaster');
    expect(dec!.projectiles[3].fromVehicle).toBe(true);
    expect(dec!.projectiles[3].vehicleKind).toBe('lpc');

    // Protocol v5 JSON control messages
    expect(parseClientControlMessage(JSON.stringify({ type: 'vehicle_spawn', kind: 'lpc' }))).toEqual({
      type: 'vehicle_spawn',
      kind: 'lpc',
    });
    expect(parseClientControlMessage(JSON.stringify({ type: 'vehicle_spawn', kind: 'tank' }))).toBeNull();
    expect(parseClientControlMessage(JSON.stringify({ type: 'vehicle_interact' }))).toEqual({
      type: 'vehicle_interact',
    });
    expect(parseClientControlMessage(JSON.stringify({ type: 'outpost_interact' }))).toEqual({
      type: 'outpost_interact',
    });
  });

  it('STARCREST-144 keeps Protocol v5 binary schema unchanged while parsing additive hello.voicePersona & set_voice_persona', () => {
    expect(PROTOCOL_VERSION).toBe(5);

    // Valid hello with voicePersona
    const helloHeavy = parseClientControlMessage(
      JSON.stringify({
        type: 'hello',
        protocolVersion: 5,
        callsign: 'Juggernaut',
        voicePersona: 'heavy_m',
      })
    );
    expect(helloHeavy).toEqual({
      type: 'hello',
      protocolVersion: 5,
      callsign: 'Juggernaut',
      voicePersona: 'heavy_m',
    });

    // Backward-compatible hello without voicePersona or with hostile/invalid voicePersona omits field safely
    const helloInvalid = parseClientControlMessage(
      JSON.stringify({
        type: 'hello',
        protocolVersion: 5,
        callsign: 'Pilot',
        voicePersona: '<img src=x onerror=alert(1)>',
      })
    );
    expect(helloInvalid).toEqual({
      type: 'hello',
      protocolVersion: 5,
      callsign: 'Pilot',
    });

    // set_voice_persona accepts all 4 canonical personas and rejects invalid values
    for (const p of ['vanguard_f', 'recon_f', 'command_m', 'heavy_m'] as const) {
      expect(
        parseClientControlMessage(JSON.stringify({ type: 'set_voice_persona', voicePersona: p }))
      ).toEqual({ type: 'set_voice_persona', voicePersona: p });
    }
    expect(
      parseClientControlMessage(JSON.stringify({ type: 'set_voice_persona', voicePersona: 'evil_bot' }))
    ).toBeNull();
    expect(
      parseClientControlMessage(JSON.stringify({ type: 'set_voice_persona', voicePersona: 42 }))
    ).toBeNull();
  });

  it('deduplicates duplicate callsigns cleanly (STARCREST-164)', () => {
    expect(deduplicateCallsign('Pilot', [])).toBe('Pilot');
    expect(deduplicateCallsign('Pilot', ['Pilot'])).toBe('Pilot 2');
    expect(deduplicateCallsign('pilot', ['PILOT', 'Pilot 2'])).toBe('pilot 3');
    expect(deduplicateCallsign('Warren', ['warren'])).toBe('Warren 2');
    // Reclaims gap when Pilot 2 leaves
    expect(deduplicateCallsign('Pilot', ['Pilot', 'Pilot 3'])).toBe('Pilot 2');
    // 16-char boundary truncation stays <= 16 chars
    const maxName = 'StarcrestAce1234';
    expect(maxName.length).toBe(16);
    const dedup = deduplicateCallsign(maxName, [maxName]);
    expect(dedup.length).toBeLessThanOrEqual(16);
    expect(dedup).toBe('StarcrestAce12 2');
    // Trailing whitespace trimmed cleanly before suffix
    expect(deduplicateCallsign('AlphaBetaGamma  ', ['AlphaBetaGamma'])).toBe('AlphaBetaGamma 2');
  });

  it('validates additive v19.6 room admin, rotation & mapPool control messages on PROTOCOL_VERSION=5 (STARCREST-165)', () => {
    expect(PROTOCOL_VERSION).toBe(5);
    const goodTok = 'AbCdEfGhIjKlMnOpQrStUvWx';
    expect(sanitizeAdminToken(goodTok)).toBe(goodTok);
    expect(sanitizeAdminToken('short')).toBeUndefined();
    expect(sanitizeAdminToken('bad token with spaces!!')).toBeUndefined();

    expect(sanitizeMapPool(['skybridge_canyon', 'skybridge_canyon', 'sunscorch_basin'])).toEqual([
      'skybridge_canyon',
      'sunscorch_basin',
    ]);

    // room_create with mapRotation & mapPool
    const rc = parseClientControlMessage(
      JSON.stringify({
        type: 'room_create',
        privacy: 'public',
        botBackfill: true,
        mapId: 'skybridge_canyon',
        mapRotation: 'rotate',
        mapPool: ['skybridge_canyon', 'starfall_caldera'],
      })
    );
    expect(rc).toMatchObject({
      type: 'room_create',
      mapRotation: 'rotate',
      mapPool: ['skybridge_canyon', 'starfall_caldera'],
    });
    // Reject empty or invalid mapPool on room_create
    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'room_create', privacy: 'public', botBackfill: true, mapPool: [] })
      )
    ).toBeNull();
    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'room_create', privacy: 'public', botBackfill: true, mapPool: ['invalid_map'] })
      )
    ).toBeNull();

    // room_join with valid vs malformed adminToken
    const rj = parseClientControlMessage(
      JSON.stringify({ type: 'room_join', code: 'K7MP', adminToken: goodTok })
    );
    expect(rj).toEqual({
      type: 'room_join',
      code: 'K7MP',
      quickPlay: false,
      preferredTeam: undefined,
      preferredMode: undefined,
      spectator: false,
      adminToken: goodTok,
    });
    expect(
      parseClientControlMessage(JSON.stringify({ type: 'room_join', code: 'K7MP', adminToken: 'bad!' }))
    ).toBeNull();

    // room_update validation
    const ru = parseClientControlMessage(
      JSON.stringify({
        type: 'room_update',
        code: 'k7mp',
        adminToken: goodTok,
        patch: { name: 'Night Ops', mapRotation: 'static', scoreLimit: 7, friendlyFire: true },
      })
    );
    expect(ru).toEqual({
      type: 'room_update',
      code: 'K7MP',
      adminToken: goodTok,
      patch: { name: 'Night Ops', mapRotation: 'static', scoreLimit: 7, friendlyFire: true },
    });
    // Reject empty patch or time_trial in room_update
    expect(parseClientControlMessage(JSON.stringify({ type: 'room_update', code: 'K7MP', patch: {} }))).toBeNull();
    expect(
      parseClientControlMessage(JSON.stringify({ type: 'room_update', code: 'K7MP', patch: { mode: 'time_trial' } }))
    ).toBeNull();

    // room_delete & room_admin_set & room_admin_check
    expect(
      parseClientControlMessage(JSON.stringify({ type: 'room_delete', code: 'K7MP', adminToken: goodTok }))
    ).toEqual({ type: 'room_delete', code: 'K7MP', adminToken: goodTok });
    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'room_admin_set', code: 'K7MP', targetClientId: 'c2', isAdmin: true })
      )
    ).toEqual({ type: 'room_admin_set', code: 'K7MP', targetClientId: 'c2', isAdmin: true });
    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'room_admin_check', tokens: [{ code: 'K7MP', adminToken: goodTok }] })
      )
    ).toEqual({ type: 'room_admin_check', tokens: [{ code: 'K7MP', adminToken: goodTok }] });
    // Reject >24 entries in room_admin_check
    const tooMany = Array.from({ length: 25 }, () => ({ code: 'K7MP', adminToken: goodTok }));
    expect(parseClientControlMessage(JSON.stringify({ type: 'room_admin_check', tokens: tooMany }))).toBeNull();

    for (const t of [
      'room_updated',
      'room_closed',
      'room_deleted',
      'room_admin_grant',
      'room_admin_revoked',
      'room_admin_rooms',
    ]) {
      expect(isServerControlMessage({ type: t })).toBe(true);
    }
  });
});
