import { describe, expect, it } from 'vitest';
import type { PlayerCommand } from '../../game/types';
import {
  decodeClientInput,
  decodeServerSnapshot,
  encodeClientInput,
  encodeServerSnapshot,
  PACKET_CLIENT_INPUT,
  PACKET_SERVER_SNAPSHOT,
  parseClientControlMessage,
  sanitizeCallsign,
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
    ammo: { discus: 20, chaingun: 112, grenade: 14, laser: 18, mortar: 14, plasma: 36 },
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
    expect(bytes.byteLength).toBe(24 + 56 + 56 + 10 * 44 + 16 * 28);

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
    badWeapon[2 + 10] = 7 << 3;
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
});
