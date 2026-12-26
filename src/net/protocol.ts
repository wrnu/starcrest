import {
  ARMOR_CLASSES,
  createDefaultAmmo,
  getActorMaxEnergy,
} from '../game/config';
import type { SimEvent } from '../game/sim';
import type {
  ActorController,
  ArmorClassId,
  BotRole,
  FlagStatus,
  PackId,
  PlayerCommand,
  QuickCommKey,
  RoomPrivacy,
  RoomSummary,
  RosterEntry,
  Team,
  Vec3,
  WeaponId,
} from '../game/types';

export const PROTOCOL_VERSION = 2;

export const PACKET_CLIENT_INPUT = 0x01;
export const PACKET_SERVER_SNAPSHOT = 0x02;

export const INPUT_HEADER_BYTES = 2;
export const INPUT_CMD_BYTES = 20;
export const MAX_REDUNDANT_INPUTS = 3;

export const SNAPSHOT_HEADER_BYTES = 24;
export const SNAPSHOT_FLAG_BYTES = 28;
export const SNAPSHOT_BASE_SYSTEM_BYTES = 28;
export const SNAPSHOT_ACTOR_BYTES = 44;
export const SNAPSHOT_PROJ_BYTES = 28;

export const MAX_SNAPSHOT_ACTORS = 32;
export const MAX_SNAPSHOT_PROJECTILES = 128;

const WEAPONS_BY_INDEX: readonly WeaponId[] = [
  'discus',
  'chaingun',
  'grenade',
  'laser',
  'mortar',
  'plasma',
];
const ROLES_BY_INDEX: readonly BotRole[] = ['capper', 'chaser', 'defender', 'raider'];
const CLASSES_BY_INDEX: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];
const PACKS_BY_INDEX: readonly PackId[] = ['energy', 'shield', 'repair'];
const FLAG_STATUS_BY_INDEX: readonly FlagStatus[] = ['AT_BASE', 'CARRIED', 'DROPPED'];

export interface SnapshotFlag {
  team: Team;
  status: FlagStatus;
  carrierSlotId: number; // -1 if none
  dropTimer: number;
  pos: Vec3;
  vel: Vec3;
}

export interface SnapshotTeamBaseSystems {
  generatorHp: number;
  generatorOnline: boolean;
  radarHp: number;
  radarOnline: boolean;
  turrets: [
    { hp: number; online: boolean; yaw: number; pitch: number },
    { hp: number; online: boolean; yaw: number; pitch: number },
  ];
}

export interface SnapshotActor {
  slotId: number;
  team: Team;
  controller: ActorController;
  weapon: WeaponId;
  role: BotRole;
  armorClass: ArmorClassId;
  pack: PackId;
  packActive: boolean;
  packCooldown: number;
  beltGrenades: number;
  maxHealth: number;
  maxEnergy: number;
  alive: boolean;
  grounded: boolean;
  skiing: boolean;
  jetting: boolean;
  outOfBounds: boolean;
  skiChain: number;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  health: number;
  energy: number;
  ammo: Record<WeaponId, number>;
  weaponCooldown: number;
  jumpBufferTimer: number;
  skiPulseTimer: number;
  coyoteTimer: number;
  respawnTimer: number;
  kills: number;
  deaths: number;
  caps: number;
  pingMs: number;
}

export interface SnapshotProjectile {
  id: number;
  weapon: WeaponId;
  ownerSlotId: number;
  team: Team;
  bouncesLeft: number;
  pos: Vec3;
  vel: Vec3;
  age: number;
}

export interface ServerSnapshot {
  serverTick: number;
  ackInputSeq: number;
  matchTimeRemaining: number;
  matchEnded: boolean;
  winner: Team | 'draw' | null;
  score: Record<Team, number>;
  rematchCountdownSec: number;
  flags: Record<Team, SnapshotFlag>;
  baseSystems?: Record<Team, SnapshotTeamBaseSystems>;
  actors: SnapshotActor[];
  projectiles: SnapshotProjectile[];
}

export type ClientControlMessage =
  | { type: 'hello'; protocolVersion: number; callsign: string }
  | { type: 'room_list' }
  | { type: 'room_create'; name?: string; privacy: RoomPrivacy; botBackfill: boolean }
  | { type: 'room_join'; code?: string; quickPlay?: boolean; preferredTeam?: Team }
  | { type: 'room_leave' }
  | { type: 'team_switch'; team: Team }
  | { type: 'quick_comms'; key: QuickCommKey }
  | { type: 'select_loadout'; armorClass: ArmorClassId; pack: PackId }
  | { type: 'k_out' }
  | { type: 'ping'; clientTimeMs: number };

export type ServerControlMessage =
  | { type: 'welcome'; protocolVersion: number; clientId: string; serverTimeMs: number }
  | { type: 'room_list'; rooms: RoomSummary[] }
  | {
      type: 'room_joined';
      room: RoomSummary;
      localActorId: string;
      localSlotId: number;
      roster: RosterEntry[];
      seed: number;
    }
  | { type: 'roster_update'; roster: RosterEntry[]; room?: RoomSummary }
  | { type: 'sim_events'; events: SimEvent[] }
  | { type: 'pong'; clientTimeMs: number; serverTimeMs: number }
  | { type: 'error'; code: string; message: string };

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrapAnglePi(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let out = a % (Math.PI * 2);
  if (out > Math.PI) out -= Math.PI * 2;
  if (out < -Math.PI) out += Math.PI * 2;
  return out;
}

function weaponToIndex(w: WeaponId): number {
  const idx = WEAPONS_BY_INDEX.indexOf(w);
  return idx >= 0 ? idx : 0;
}

function roleToIndex(r: BotRole): number {
  const idx = ROLES_BY_INDEX.indexOf(r);
  return idx >= 0 ? idx : 0;
}

function classToIndex(c: ArmorClassId | undefined): number {
  if (c === 'light') return 0;
  if (c === 'heavy') return 2;
  return 1;
}

function packToIndex(p: PackId | undefined): number {
  if (p === 'energy') return 0;
  if (p === 'repair') return 2;
  return 1;
}

function flagStatusToIndex(s: FlagStatus): number {
  if (s === 'CARRIED') return 1;
  if (s === 'DROPPED') return 2;
  return 0;
}

function toDataView(data: ArrayBuffer | Uint8Array): DataView | null {
  if (data instanceof ArrayBuffer) {
    return new DataView(data);
  }
  if (data instanceof Uint8Array) {
    return new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function defaultBaseSys(): SnapshotTeamBaseSystems {
  return {
    generatorHp: 500,
    generatorOnline: true,
    radarHp: 180,
    radarOnline: true,
    turrets: [
      { hp: 220, online: true, yaw: 0, pitch: 0 },
      { hp: 220, online: true, yaw: 0, pitch: 0 },
    ],
  };
}

export function encodeClientInput(
  commands: readonly PlayerCommand[],
  scratch?: ArrayBuffer
): Uint8Array {
  const slice =
    commands.length > MAX_REDUNDANT_INPUTS
      ? commands.slice(commands.length - MAX_REDUNDANT_INPUTS)
      : commands;
  const count = Math.max(1, Math.min(MAX_REDUNDANT_INPUTS, slice.length));
  const totalBytes = INPUT_HEADER_BYTES + count * INPUT_CMD_BYTES;
  const buf = scratch && scratch.byteLength >= totalBytes ? scratch : new ArrayBuffer(totalBytes);
  const view = new DataView(buf, 0, totalBytes);

  view.setUint8(0, PACKET_CLIENT_INPUT);
  view.setUint8(1, count);

  let off = INPUT_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const cmd = slice[i] ?? slice[slice.length - 1];
    view.setUint32(off, cmd.seq >>> 0, true);
    view.setUint32(off + 4, cmd.tick >>> 0, true);
    view.setInt8(off + 8, Math.round(clamp(cmd.forward, -1, 1) * 127));
    view.setInt8(off + 9, Math.round(clamp(cmd.right, -1, 1) * 127));

    const wIdx = weaponToIndex(cmd.weapon);
    const flags =
      (cmd.jumpPressed ? 1 : 0) |
      (cmd.jet ? 2 : 0) |
      (cmd.fire ? 4 : 0) |
      ((wIdx & 0x7) << 3);
    const auxFlags =
      (cmd.packToggle ? 1 : 0) |
      (cmd.throwGrenade ? 2 : 0) |
      (cmd.passFlag ? 4 : 0);
    view.setUint8(off + 10, flags);
    view.setUint8(off + 11, auxFlags);

    const yawI16 = Math.round(clamp(wrapAnglePi(cmd.yaw), -Math.PI, Math.PI) * 10000);
    const pitchI16 = Math.round(clamp(cmd.pitch, -1.55, 1.55) * 10000);
    view.setInt16(off + 12, clamp(yawI16, -32767, 32767), true);
    view.setInt16(off + 14, clamp(pitchI16, -32767, 32767), true);
    view.setUint32(off + 16, (cmd.clientTimeMs ?? 0) >>> 0, true);
    off += INPUT_CMD_BYTES;
  }

  return new Uint8Array(buf, 0, totalBytes);
}

export function decodeClientInput(data: ArrayBuffer | Uint8Array): PlayerCommand[] | null {
  const view = toDataView(data);
  if (!view || view.byteLength < INPUT_HEADER_BYTES) return null;
  if (view.getUint8(0) !== PACKET_CLIENT_INPUT) return null;

  const count = view.getUint8(1);
  if (count < 1 || count > MAX_REDUNDANT_INPUTS) return null;
  if (view.byteLength !== INPUT_HEADER_BYTES + count * INPUT_CMD_BYTES) return null;

  const out: PlayerCommand[] = [];
  let off = INPUT_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const seq = view.getUint32(off, true);
    const tick = view.getUint32(off + 4, true);
    const forward = clamp(view.getInt8(off + 8) / 127, -1, 1);
    const right = clamp(view.getInt8(off + 9) / 127, -1, 1);
    const flags = view.getUint8(off + 10);
    const auxFlags = view.getUint8(off + 11);
    const wIdx = (flags >> 3) & 0x7;
    if (wIdx >= WEAPONS_BY_INDEX.length) return null;

    const yaw = wrapAnglePi(view.getInt16(off + 12, true) / 10000);
    const pitch = clamp(view.getInt16(off + 14, true) / 10000, -1.55, 1.55);
    const clientTimeMs = view.getUint32(off + 16, true);

    out.push({
      seq,
      tick,
      forward,
      right,
      jumpPressed: (flags & 1) !== 0,
      jet: (flags & 2) !== 0,
      fire: (flags & 4) !== 0,
      packToggle: (auxFlags & 1) !== 0,
      throwGrenade: (auxFlags & 2) !== 0,
      passFlag: (auxFlags & 4) !== 0,
      weapon: WEAPONS_BY_INDEX[wIdx],
      yaw,
      pitch,
      clientTimeMs,
    });
    off += INPUT_CMD_BYTES;
  }

  return out;
}

export function encodeServerSnapshot(
  snap: ServerSnapshot,
  scratch?: ArrayBuffer
): Uint8Array {
  const actorCount = Math.min(MAX_SNAPSHOT_ACTORS, snap.actors.length);
  const projCount = Math.min(MAX_SNAPSHOT_PROJECTILES, snap.projectiles.length);
  const totalBytes =
    SNAPSHOT_HEADER_BYTES +
    2 * SNAPSHOT_FLAG_BYTES +
    2 * SNAPSHOT_BASE_SYSTEM_BYTES +
    actorCount * SNAPSHOT_ACTOR_BYTES +
    projCount * SNAPSHOT_PROJ_BYTES;

  const buf = scratch && scratch.byteLength >= totalBytes ? scratch : new ArrayBuffer(totalBytes);
  const view = new DataView(buf, 0, totalBytes);

  const winnerBits =
    snap.winner === 'crimson_talon'
      ? 1
      : snap.winner === 'azure_spire'
        ? 2
        : snap.winner === 'draw'
          ? 3
          : 0;
  const headerFlags = (snap.matchEnded ? 1 : 0) | ((winnerBits & 0x3) << 1);

  view.setUint8(0, PACKET_SERVER_SNAPSHOT);
  view.setUint8(1, headerFlags);
  view.setUint16(2, actorCount, true);
  view.setUint16(4, projCount, true);
  view.setUint16(6, PROTOCOL_VERSION, true);
  view.setUint32(8, snap.serverTick >>> 0, true);
  view.setUint32(12, snap.ackInputSeq >>> 0, true);
  view.setFloat32(16, clamp(snap.matchTimeRemaining, 0, 86400), true);
  view.setUint8(20, Math.round(clamp(snap.score.crimson_talon, 0, 255)));
  view.setUint8(21, Math.round(clamp(snap.score.azure_spire, 0, 255)));
  view.setUint16(22, Math.round(clamp(snap.rematchCountdownSec, 0, 6000) * 10), true);

  let off = SNAPSHOT_HEADER_BYTES;
  const flagList: SnapshotFlag[] = [snap.flags.crimson_talon, snap.flags.azure_spire];
  for (let i = 0; i < 2; i++) {
    const f = flagList[i];
    view.setUint8(off, flagStatusToIndex(f.status));
    view.setInt8(off + 1, clamp(Math.round(f.carrierSlotId), -1, 127));
    view.setUint16(off + 2, Math.round(clamp(f.dropTimer, 0, 655) * 100), true);
    view.setFloat32(off + 4, Number.isFinite(f.pos.x) ? f.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(f.pos.y) ? f.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(f.pos.z) ? f.pos.z : 0, true);
    view.setInt16(off + 16, Math.round(clamp(f.vel.x * 100, -32767, 32767)), true);
    view.setInt16(off + 18, Math.round(clamp(f.vel.y * 100, -32767, 32767)), true);
    view.setInt16(off + 20, Math.round(clamp(f.vel.z * 100, -32767, 32767)), true);
    view.setUint16(off + 22, 0, true);
    view.setUint32(off + 24, 0, true);
    off += SNAPSHOT_FLAG_BYTES;
  }

  // Base Systems block (2 x 28 = 56 bytes)
  const baseList: SnapshotTeamBaseSystems[] = [
    snap.baseSystems?.crimson_talon ?? defaultBaseSys(),
    snap.baseSystems?.azure_spire ?? defaultBaseSys(),
  ];
  for (let i = 0; i < 2; i++) {
    const bs = baseList[i];
    view.setUint16(off, Math.round(clamp(bs.generatorHp, 0, 65535)), true);
    view.setUint16(off + 2, Math.round(clamp(bs.radarHp, 0, 65535)), true);
    const pBits =
      (bs.generatorOnline ? 1 : 0) |
      (bs.radarOnline ? 2 : 0) |
      (bs.turrets[0].online ? 4 : 0) |
      (bs.turrets[1].online ? 8 : 0);
    view.setUint8(off + 4, pBits);
    view.setUint8(off + 5, 0);
    view.setUint16(off + 6, Math.round(clamp(bs.turrets[0].hp, 0, 65535)), true);
    view.setInt16(off + 8, Math.round(clamp(wrapAnglePi(bs.turrets[0].yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 10, Math.round(clamp(bs.turrets[0].pitch, -1.55, 1.55) * 10000), true);
    view.setUint16(off + 12, Math.round(clamp(bs.turrets[1].hp, 0, 65535)), true);
    view.setInt16(off + 14, Math.round(clamp(wrapAnglePi(bs.turrets[1].yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 16, Math.round(clamp(bs.turrets[1].pitch, -1.55, 1.55) * 10000), true);
    for (let z = 18; z < SNAPSHOT_BASE_SYSTEM_BYTES; z++) view.setUint8(off + z, 0);
    off += SNAPSHOT_BASE_SYSTEM_BYTES;
  }

  for (let i = 0; i < actorCount; i++) {
    const a = snap.actors[i];
    const clsId = a.armorClass ?? 'medium';
    const clsCfg = ARMOR_CLASSES[clsId] ?? ARMOR_CLASSES.medium;
    const slots = clsCfg.defaultWeapons;

    view.setUint8(off, clamp(Math.round(a.slotId), 0, 254));
    const teamAndMeta =
      (a.team === 'azure_spire' ? 1 : 0) |
      (a.controller === 'human' ? 2 : 0) |
      ((weaponToIndex(a.weapon) & 0x7) << 2) |
      ((roleToIndex(a.role) & 0x3) << 5);
    view.setUint8(off + 1, teamAndMeta);

    const skiChainBits = clamp(Math.round(a.skiChain), 0, 7) & 0x7;
    const clsBits = classToIndex(clsId) & 0x3;
    const packBits = packToIndex(a.pack) & 0x3;
    const stateBits =
      (a.alive ? 1 : 0) |
      (a.grounded ? 2 : 0) |
      (a.skiing ? 4 : 0) |
      (a.jetting ? 8 : 0) |
      (a.outOfBounds ? 16 : 0) |
      (skiChainBits << 5) |
      (clsBits << 8) |
      (packBits << 10) |
      (a.packActive ? 1 << 12 : 0);
    view.setUint16(off + 2, stateBits, true);

    view.setFloat32(off + 4, Number.isFinite(a.pos.x) ? a.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(a.pos.y) ? a.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(a.pos.z) ? a.pos.z : 0, true);

    view.setInt16(off + 16, Math.round(clamp(a.vel.x * 100, -32767, 32767)), true);
    view.setInt16(off + 18, Math.round(clamp(a.vel.y * 100, -32767, 32767)), true);
    view.setInt16(off + 20, Math.round(clamp(a.vel.z * 100, -32767, 32767)), true);

    view.setInt16(off + 22, Math.round(clamp(wrapAnglePi(a.yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 24, Math.round(clamp(a.pitch, -1.55, 1.55) * 10000), true);

    view.setUint8(off + 26, Math.round(clamp(a.health, 0, 255)));
    view.setUint8(off + 27, Math.round(clamp(a.energy, 0, 255)));
    view.setUint8(off + 28, Math.round(clamp(a.ammo[slots[0]] ?? 0, 0, 255)));
    view.setUint8(off + 29, Math.round(clamp(a.ammo[slots[1]] ?? 0, 0, 255)));
    view.setUint8(off + 30, Math.round(clamp(a.ammo[slots[2]] ?? 0, 0, 255)));
    view.setUint8(off + 31, Math.round(clamp(a.weaponCooldown * 100, 0, 255)));

    view.setUint8(off + 32, Math.round(clamp(a.jumpBufferTimer * 100, 0, 255)));
    view.setUint8(off + 33, Math.round(clamp(a.skiPulseTimer * 100, 0, 255)));
    view.setUint8(off + 34, Math.round(clamp(a.coyoteTimer * 100, 0, 255)));
    view.setUint8(off + 35, Math.round(clamp(a.respawnTimer * 10, 0, 255)));

    view.setUint8(off + 36, Math.round(clamp(a.kills, 0, 255)));
    view.setUint8(off + 37, Math.round(clamp(a.deaths, 0, 255)));
    view.setUint8(off + 38, Math.round(clamp(a.caps, 0, 255)));
    view.setUint8(off + 39, Math.round(clamp(a.pingMs / 2, 0, 255)));

    view.setUint16(off + 40, Math.round(clamp(a.maxHealth || clsCfg.maxHealth, 1, 65535)), true);
    view.setUint8(off + 42, Math.round(clamp(a.beltGrenades ?? 3, 0, 255)));
    view.setUint8(off + 43, Math.round(clamp((a.packCooldown ?? 0) * 10, 0, 255)));
    off += SNAPSHOT_ACTOR_BYTES;
  }

  for (let i = 0; i < projCount; i++) {
    const p = snap.projectiles[i];
    view.setUint32(off, p.id >>> 0, true);
    view.setUint8(off + 4, weaponToIndex(p.weapon));
    view.setUint8(off + 5, clamp(Math.round(p.ownerSlotId), 0, 255));
    view.setUint8(off + 6, p.team === 'azure_spire' ? 1 : 0);
    view.setUint8(off + 7, clamp(Math.round(p.bouncesLeft), 0, 255));
    view.setFloat32(off + 8, Number.isFinite(p.pos.x) ? p.pos.x : 0, true);
    view.setFloat32(off + 12, Number.isFinite(p.pos.y) ? p.pos.y : 0, true);
    view.setFloat32(off + 16, Number.isFinite(p.pos.z) ? p.pos.z : 0, true);
    view.setInt16(off + 20, Math.round(clamp(p.vel.x * 100, -32767, 32767)), true);
    view.setInt16(off + 22, Math.round(clamp(p.vel.y * 100, -32767, 32767)), true);
    view.setInt16(off + 24, Math.round(clamp(p.vel.z * 100, -32767, 32767)), true);
    view.setUint16(off + 26, Math.round(clamp(p.age * 100, 0, 65535)), true);
    off += SNAPSHOT_PROJ_BYTES;
  }

  return new Uint8Array(buf, 0, totalBytes);
}

export function decodeServerSnapshot(data: ArrayBuffer | Uint8Array): ServerSnapshot | null {
  const view = toDataView(data);
  const minBytes =
    SNAPSHOT_HEADER_BYTES + 2 * SNAPSHOT_FLAG_BYTES + 2 * SNAPSHOT_BASE_SYSTEM_BYTES;
  if (!view || view.byteLength < minBytes) return null;
  if (view.getUint8(0) !== PACKET_SERVER_SNAPSHOT) return null;

  const headerFlags = view.getUint8(1);
  const matchEnded = (headerFlags & 1) !== 0;
  const winnerBits = (headerFlags >> 1) & 0x3;
  const winner: Team | 'draw' | null =
    winnerBits === 1
      ? 'crimson_talon'
      : winnerBits === 2
        ? 'azure_spire'
        : winnerBits === 3
          ? 'draw'
          : null;

  const actorCount = view.getUint16(2, true);
  const projCount = view.getUint16(4, true);
  if (actorCount > MAX_SNAPSHOT_ACTORS || projCount > MAX_SNAPSHOT_PROJECTILES) return null;

  const expectedBytes =
    minBytes + actorCount * SNAPSHOT_ACTOR_BYTES + projCount * SNAPSHOT_PROJ_BYTES;
  if (view.byteLength !== expectedBytes) return null;

  const serverTick = view.getUint32(8, true);
  const ackInputSeq = view.getUint32(12, true);
  const matchTimeRemaining = view.getFloat32(16, true);
  if (!Number.isFinite(matchTimeRemaining) || matchTimeRemaining < 0) return null;

  const scoreCrimson = view.getUint8(20);
  const scoreAzure = view.getUint8(21);
  const rematchCountdownSec = view.getUint16(22, true) / 10;

  let off = SNAPSHOT_HEADER_BYTES;
  const teams: Team[] = ['crimson_talon', 'azure_spire'];
  const decodedFlags: Partial<Record<Team, SnapshotFlag>> = {};

  for (let i = 0; i < 2; i++) {
    const statusIdx = view.getUint8(off);
    if (statusIdx >= FLAG_STATUS_BY_INDEX.length) return null;
    const carrierSlotId = view.getInt8(off + 1);
    const dropTimer = view.getUint16(off + 2, true) / 100;
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    const vx = view.getInt16(off + 16, true) / 100;
    const vy = view.getInt16(off + 18, true) / 100;
    const vz = view.getInt16(off + 20, true) / 100;
    decodedFlags[teams[i]] = {
      team: teams[i],
      status: FLAG_STATUS_BY_INDEX[statusIdx],
      carrierSlotId,
      dropTimer,
      pos: { x: px, y: py, z: pz },
      vel: { x: vx, y: vy, z: vz },
    };
    off += SNAPSHOT_FLAG_BYTES;
  }

  const decodedBase: Partial<Record<Team, SnapshotTeamBaseSystems>> = {};
  for (let i = 0; i < 2; i++) {
    const generatorHp = view.getUint16(off, true);
    const radarHp = view.getUint16(off + 2, true);
    const pBits = view.getUint8(off + 4);
    const t0Hp = view.getUint16(off + 6, true);
    const t0Yaw = wrapAnglePi(view.getInt16(off + 8, true) / 10000);
    const t0Pitch = clamp(view.getInt16(off + 10, true) / 10000, -1.55, 1.55);
    const t1Hp = view.getUint16(off + 12, true);
    const t1Yaw = wrapAnglePi(view.getInt16(off + 14, true) / 10000);
    const t1Pitch = clamp(view.getInt16(off + 16, true) / 10000, -1.55, 1.55);
    decodedBase[teams[i]] = {
      generatorHp,
      generatorOnline: (pBits & 1) !== 0,
      radarHp,
      radarOnline: (pBits & 2) !== 0,
      turrets: [
        { hp: t0Hp, online: (pBits & 4) !== 0, yaw: t0Yaw, pitch: t0Pitch },
        { hp: t1Hp, online: (pBits & 8) !== 0, yaw: t1Yaw, pitch: t1Pitch },
      ],
    };
    off += SNAPSHOT_BASE_SYSTEM_BYTES;
  }

  const actors: SnapshotActor[] = [];
  for (let i = 0; i < actorCount; i++) {
    const slotId = view.getUint8(off);
    const teamAndMeta = view.getUint8(off + 1);
    const team: Team = (teamAndMeta & 1) !== 0 ? 'azure_spire' : 'crimson_talon';
    const controller: ActorController = (teamAndMeta & 2) !== 0 ? 'human' : 'bot';
    const wIdx = (teamAndMeta >> 2) & 0x7;
    const rIdx = (teamAndMeta >> 5) & 0x3;
    if (wIdx >= WEAPONS_BY_INDEX.length || rIdx >= ROLES_BY_INDEX.length) return null;

    const stateBits = view.getUint16(off + 2, true);
    const clsIdx = (stateBits >> 8) & 0x3;
    const packIdx = (stateBits >> 10) & 0x3;
    if (clsIdx >= CLASSES_BY_INDEX.length || packIdx >= PACKS_BY_INDEX.length) return null;

    const armorClass = CLASSES_BY_INDEX[clsIdx];
    const pack = PACKS_BY_INDEX[packIdx];
    const clsCfg = ARMOR_CLASSES[armorClass];
    const slots = clsCfg.defaultWeapons;

    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;

    const vx = view.getInt16(off + 16, true) / 100;
    const vy = view.getInt16(off + 18, true) / 100;
    const vz = view.getInt16(off + 20, true) / 100;
    const yaw = wrapAnglePi(view.getInt16(off + 22, true) / 10000);
    const pitch = clamp(view.getInt16(off + 24, true) / 10000, -1.55, 1.55);

    const ammo = createDefaultAmmo();
    ammo[slots[0]] = view.getUint8(off + 28);
    ammo[slots[1]] = view.getUint8(off + 29);
    ammo[slots[2]] = view.getUint8(off + 30);

    actors.push({
      slotId,
      team,
      controller,
      weapon: WEAPONS_BY_INDEX[wIdx],
      role: ROLES_BY_INDEX[rIdx],
      armorClass,
      pack,
      packActive: (stateBits & (1 << 12)) !== 0,
      packCooldown: view.getUint8(off + 43) / 10,
      beltGrenades: view.getUint8(off + 42),
      maxHealth: view.getUint16(off + 40, true) || clsCfg.maxHealth,
      maxEnergy: getActorMaxEnergy(armorClass, pack),
      alive: (stateBits & 1) !== 0,
      grounded: (stateBits & 2) !== 0,
      skiing: (stateBits & 4) !== 0,
      jetting: (stateBits & 8) !== 0,
      outOfBounds: (stateBits & 16) !== 0,
      skiChain: (stateBits >> 5) & 0x7,
      pos: { x: px, y: py, z: pz },
      vel: { x: vx, y: vy, z: vz },
      yaw,
      pitch,
      health: view.getUint8(off + 26),
      energy: view.getUint8(off + 27),
      ammo,
      weaponCooldown: view.getUint8(off + 31) / 100,
      jumpBufferTimer: view.getUint8(off + 32) / 100,
      skiPulseTimer: view.getUint8(off + 33) / 100,
      coyoteTimer: view.getUint8(off + 34) / 100,
      respawnTimer: view.getUint8(off + 35) / 10,
      kills: view.getUint8(off + 36),
      deaths: view.getUint8(off + 37),
      caps: view.getUint8(off + 38),
      pingMs: view.getUint8(off + 39) * 2,
    });
    off += SNAPSHOT_ACTOR_BYTES;
  }

  const projectiles: SnapshotProjectile[] = [];
  for (let i = 0; i < projCount; i++) {
    const id = view.getUint32(off, true);
    const wIdx = view.getUint8(off + 4);
    if (wIdx >= WEAPONS_BY_INDEX.length) return null;
    const ownerSlotId = view.getUint8(off + 5);
    const teamByte = view.getUint8(off + 6);
    if (teamByte > 1) return null;
    const bouncesLeft = view.getUint8(off + 7);
    const px = view.getFloat32(off + 8, true);
    const py = view.getFloat32(off + 12, true);
    const pz = view.getFloat32(off + 16, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    const vx = view.getInt16(off + 20, true) / 100;
    const vy = view.getInt16(off + 22, true) / 100;
    const vz = view.getInt16(off + 24, true) / 100;
    const age = view.getUint16(off + 26, true) / 100;

    projectiles.push({
      id,
      weapon: WEAPONS_BY_INDEX[wIdx],
      ownerSlotId,
      team: teamByte === 1 ? 'azure_spire' : 'crimson_talon',
      bouncesLeft,
      pos: { x: px, y: py, z: pz },
      vel: { x: vx, y: vy, z: vz },
      age,
    });
    off += SNAPSHOT_PROJ_BYTES;
  }

  return {
    serverTick,
    ackInputSeq,
    matchTimeRemaining,
    matchEnded,
    winner,
    score: {
      crimson_talon: scoreCrimson,
      azure_spire: scoreAzure,
    },
    rematchCountdownSec,
    flags: {
      crimson_talon: decodedFlags.crimson_talon!,
      azure_spire: decodedFlags.azure_spire!,
    },
    baseSystems: {
      crimson_talon: decodedBase.crimson_talon!,
      azure_spire: decodedBase.azure_spire!,
    },
    actors,
    projectiles,
  };
}

export function sanitizeCallsign(raw: unknown): string {
  if (typeof raw !== 'string') return 'Pilot';
  const cleaned = raw.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Pilot';
}

export function sanitizeRoomName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Mistfall Arena';
  const cleaned = raw.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 24);
  return cleaned.length > 0 ? cleaned : 'Mistfall Arena';
}

export function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

const VALID_COMM_KEYS = new Set<string>(['S', 'C', 'D', 'G', 'A', 'F', 'T', 'H']);

export function parseClientControlMessage(raw: string): ClientControlMessage | null {
  if (raw.length > 4096) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const type = rec.type;
  if (typeof type !== 'string') return null;

  switch (type) {
    case 'hello': {
      const pv = typeof rec.protocolVersion === 'number' ? rec.protocolVersion : -1;
      return {
        type: 'hello',
        protocolVersion: pv,
        callsign: sanitizeCallsign(rec.callsign),
      };
    }
    case 'room_list':
      return { type: 'room_list' };
    case 'room_create': {
      const privacy: RoomPrivacy = rec.privacy === 'private' ? 'private' : 'public';
      const botBackfill = privacy === 'private' ? Boolean(rec.botBackfill) : true;
      const name = typeof rec.name === 'string' ? sanitizeRoomName(rec.name) : undefined;
      return { type: 'room_create', name, privacy, botBackfill };
    }
    case 'room_join': {
      const preferredTeam: Team | undefined =
        rec.preferredTeam === 'crimson_talon' || rec.preferredTeam === 'azure_spire'
          ? rec.preferredTeam
          : undefined;
      return {
        type: 'room_join',
        code: typeof rec.code === 'string' ? sanitizeRoomCode(rec.code) : undefined,
        quickPlay: Boolean(rec.quickPlay),
        preferredTeam,
      };
    }
    case 'room_leave':
      return { type: 'room_leave' };
    case 'team_switch': {
      if (rec.team !== 'crimson_talon' && rec.team !== 'azure_spire') return null;
      return { type: 'team_switch', team: rec.team };
    }
    case 'quick_comms': {
      if (typeof rec.key !== 'string' || !VALID_COMM_KEYS.has(rec.key)) return null;
      return { type: 'quick_comms', key: rec.key as QuickCommKey };
    }
    case 'select_loadout': {
      if (
        rec.armorClass !== 'light' &&
        rec.armorClass !== 'medium' &&
        rec.armorClass !== 'heavy'
      ) {
        return null;
      }
      if (rec.pack !== 'energy' && rec.pack !== 'shield' && rec.pack !== 'repair') {
        return null;
      }
      return { type: 'select_loadout', armorClass: rec.armorClass, pack: rec.pack };
    }
    case 'k_out':
      return { type: 'k_out' };
    case 'ping': {
      const t =
        typeof rec.clientTimeMs === 'number' && Number.isFinite(rec.clientTimeMs)
          ? rec.clientTimeMs
          : 0;
      return { type: 'ping', clientTimeMs: t };
    }
    default:
      return null;
  }
}

export function isServerControlMessage(msg: unknown): msg is ServerControlMessage {
  if (!msg || typeof msg !== 'object') return false;
  const type = (msg as Record<string, unknown>).type;
  return (
    type === 'welcome' ||
    type === 'room_list' ||
    type === 'room_joined' ||
    type === 'roster_update' ||
    type === 'sim_events' ||
    type === 'pong' ||
    type === 'error'
  );
}
