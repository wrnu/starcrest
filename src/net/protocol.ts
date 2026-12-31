import {
  ARMOR_CLASSES,
  createDefaultAmmo,
  getActorMaxEnergy,
  sanitizeLoadoutWeapons,
} from '../game/config';
import type { SimEvent } from '../game/sim';
import { isMapId, MAP_ORDER } from '../game/maps';
import { GAME_MODE_ORDER, isBotDifficulty, isGameModeId } from '../game/modes';
import { isVoicePersona } from '../game/types';
import type {
  ActorController,
  ArmorClassId,
  BotDifficulty,
  BotRole,
  DeployableKind,
  FlagStatus,
  GameModeId,
  MapId,
  MapRotationMode,
  MapVoteState,
  MatchSettings,
  MatchSummaryPayload,
  PackId,
  PlayerCommand,
  QuickCommKey,
  RoomAdminRole,
  RoomMemberInfo,
  RoomPrivacy,
  RoomSummary,
  RoomUpdatePatch,
  RosterEntry,
  Team,
  TeamOrderKind,
  TurretKind,
  Vec3,
  VehicleKind,
  VoiceChannelMode,
  VoiceIceServerConfig,
  VoicePeerInfo,
  VoicePersona,
  VoiceSignalPayload,
  WeaponId,
} from '../game/types';

export const PROTOCOL_VERSION = 5;

export const VOICE_SDP_MAX_CHARS = 16384;
export const VOICE_ICE_MAX_CHARS = 2048;
export const VOICE_CLIENT_ID_MAX_CHARS = 64;

export interface VoiceAccessPeer {
  clientId: string;
  team: Team | 'spectator';
  enabled: boolean;
  channel: VoiceChannelMode;
}

export function isVoiceChannelMode(v: unknown): v is VoiceChannelMode {
  return v === 'team' || v === 'all' || v === 'proximity';
}

export function canPeerHearVoice(
  speaker: VoiceAccessPeer,
  listener: VoiceAccessPeer,
  mode: GameModeId
): boolean {
  if (!speaker.enabled || !listener.enabled) return false;
  if (speaker.clientId === listener.clientId) return false;
  const isFfa = mode === 'dm' || mode === 'rabbit';
  if (isFfa || speaker.channel === 'all' || speaker.channel === 'proximity') {
    return true;
  }
  return speaker.team === listener.team;
}

export const PACKET_CLIENT_INPUT = 0x01;
export const PACKET_SERVER_SNAPSHOT = 0x02;

export const INPUT_HEADER_BYTES = 2;
export const INPUT_CMD_BYTES = 20;
export const MAX_REDUNDANT_INPUTS = 3;

export const SNAPSHOT_HEADER_BYTES = 32;
export const SNAPSHOT_FLAG_BYTES = 28;
export const SNAPSHOT_BASE_SYSTEM_BYTES = 32;
export const SNAPSHOT_OUTPOST_BYTES = 16;
export const SNAPSHOT_VEHICLE_BYTES = 40;
export const SNAPSHOT_ACTOR_BYTES = 60;
export const SNAPSHOT_PROJ_BYTES = 30;
export const SNAPSHOT_MINE_BYTES = 16;
export const SNAPSHOT_BEACON_BYTES = 16;
export const SNAPSHOT_DEPLOYABLE_BYTES = 20;
export const SNAPSHOT_DROP_BYTES = 16;
export const SNAPSHOT_PAINTED_BYTES = 16;
export const SNAPSHOT_MODE_HEADER_BYTES = 6;
export const SNAPSHOT_CP_BYTES = 2;
export const MAX_SNAPSHOT_CONTROL_POINTS = 8;

export const MAX_SNAPSHOT_ACTORS = 32;
export const MAX_SNAPSHOT_VEHICLES = 8;
export const MAX_SNAPSHOT_PROJECTILES = 128;
export const MAX_SNAPSHOT_MINES = 24;
export const MAX_SNAPSHOT_BEACONS = 12;
export const MAX_SNAPSHOT_DEPLOYABLES = 24;
export const MAX_SNAPSHOT_DROPS = 16;

const WEAPONS_BY_INDEX: readonly WeaponId[] = [
  'discus',
  'chaingun',
  'grenade',
  'laser',
  'mortar',
  'plasma',
  'elf',
  'blaster',
  'targeter',
];
const ROLES_BY_INDEX: readonly BotRole[] = ['capper', 'chaser', 'defender', 'raider'];
const CLASSES_BY_INDEX: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];
const PACKS_BY_INDEX: readonly PackId[] = [
  'energy',
  'shield',
  'repair',
  'ammo_pack',
  'deploy_turret',
  'deploy_inv',
  'deploy_sensor',
  'sensor_jammer',
];
const VEHICLE_KINDS_BY_INDEX: readonly VehicleKind[] = ['scout', 'lpc', 'hpc'];
const TURRET_KINDS_BY_INDEX: readonly (TurretKind | undefined)[] = [
  undefined,
  'rocket',
  'plasma',
  'blaster',
  'mortar',
];
const DEPLOYABLE_KINDS_BY_INDEX: readonly DeployableKind[] = [
  'turret',
  'inv',
  'sensor',
  'ammo_crate',
];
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
    { hp: number; online: boolean; yaw: number; pitch: number }?,
  ];
  terminals?: [
    { hp: number; destroyed: boolean },
    { hp: number; destroyed: boolean },
  ];
  vehiclePad?: {
    hp: number;
    online: boolean;
    destroyed: boolean;
    spawnCooldown: number;
  };
}

export interface SnapshotMidfieldOutpost {
  owner: Team | null;
  flipCooldown: number;
  turretHp: number;
  turretOnline: boolean;
  turretDestroyed: boolean;
  turretYaw: number;
  turretPitch: number;
}

export interface SnapshotVehicle {
  id: number;
  kind: VehicleKind;
  team: Team;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  health: number;
  energy: number;
  weaponCooldown: number;
  pilotSlotId: number;
  passengerSlotIds: number[];
}

export interface SnapshotMine {
  id: number;
  team: Team;
  ownerSlotId: number;
  grounded: boolean;
  armed: boolean;
  pos: Vec3;
}

export interface SnapshotBeacon {
  id: number;
  team: Team;
  health: number;
  pos: Vec3;
}

export interface SnapshotDeployable {
  numId: number;
  kind: DeployableKind;
  team: Team;
  online: boolean;
  powered: boolean;
  usesLeft: number;
  health: number;
  pos: Vec3;
  yaw: number;
  pitch: number;
}

export interface SnapshotDroppedPack {
  id: number;
  weapon: WeaponId;
  ammoAmount: number;
  repairKit: boolean;
  pos: Vec3;
}

export interface SnapshotPaintedTarget {
  team: Team;
  active: boolean;
  painterSlotId: number;
  timer: number;
  pos: Vec3;
}

export interface SnapshotControlPoint {
  owner: Team | null;
  flipCooldown: number;
}

export interface SnapshotModeState {
  mode: GameModeId;
  rabbitCarrierSlot: number; // -1 if none
  controlPoints: SnapshotControlPoint[];
  flagsBitfield?: number;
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
  mines?: number;
  beacons?: number;
  repairKits?: number;
  repairKitActive?: boolean;
  controlledTurretSlot?: number; // -1 none, 0..2 base turrets (2=indoor), 3..26 deployable index+3, 27=midfield_turret
  vehicleId?: number | null;
  vehicleSeat?: number;
  loadoutSlots?: WeaponId[];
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
  turretKind?: TurretKind;
  fromVehicle?: boolean;
  vehicleKind?: VehicleKind;
}

export interface ServerSnapshot {
  serverTick: number;
  ackInputSeq: number;
  matchTimeRemaining: number;
  matchEnded: boolean;
  overtime?: boolean;
  winner: Team | 'draw' | null;
  score: Record<Team, number>;
  rematchCountdownSec: number;
  flags: Record<Team, SnapshotFlag>;
  baseSystems?: Record<Team, SnapshotTeamBaseSystems>;
  midfieldOutpost?: SnapshotMidfieldOutpost;
  vehicles?: SnapshotVehicle[];
  actors: SnapshotActor[];
  projectiles: SnapshotProjectile[];
  mines?: SnapshotMine[];
  beacons?: SnapshotBeacon[];
  deployables?: SnapshotDeployable[];
  droppedPacks?: SnapshotDroppedPack[];
  paintedTargets?: Record<Team, SnapshotPaintedTarget>;
  modeState?: SnapshotModeState;
}

export type ClientControlMessage =
  | { type: 'hello'; protocolVersion: number; callsign: string; voicePersona?: VoicePersona }
  | { type: 'set_voice_persona'; voicePersona: VoicePersona }
  | { type: 'room_list' }
  | {
      type: 'room_create';
      name?: string;
      privacy: RoomPrivacy;
      botBackfill: boolean;
      mapId?: MapId;
      mapRotation?: MapRotationMode;
      mapPool?: MapId[];
      mode?: GameModeId;
      teamSize?: number;
      botDifficulty?: BotDifficulty;
      scoreLimit?: number;
      timeLimitSec?: number;
      friendlyFire?: boolean;
    }
  | {
      type: 'room_join';
      code?: string;
      quickPlay?: boolean;
      preferredTeam?: Team;
      preferredMode?: GameModeId;
      spectator?: boolean;
      adminToken?: string;
    }
  | {
      type: 'room_update';
      code: string;
      adminToken?: string;
      patch: RoomUpdatePatch;
    }
  | {
      type: 'room_delete';
      code: string;
      adminToken?: string;
    }
  | {
      type: 'room_admin_set';
      code?: string;
      targetClientId: string;
      isAdmin: boolean;
      adminToken?: string;
    }
  | {
      type: 'room_admin_check';
      tokens: Array<{ code: string; adminToken: string }>;
    }
  | { type: 'map_vote'; candidateIndex: number }
  | { type: 'room_leave' }
  | { type: 'team_switch'; team: Team }
  | { type: 'quick_comms'; key: QuickCommKey }
  | { type: 'select_loadout'; armorClass: ArmorClassId; pack: PackId; weapons?: WeaponId[] }
  | { type: 'turret_control'; turretId: string | null }
  | { type: 'vehicle_spawn'; kind: VehicleKind }
  | { type: 'vehicle_interact' }
  | { type: 'outpost_interact' }
  | { type: 'team_order'; kind: TeamOrderKind | null; waypoint?: Vec3 | null }
  | { type: 'k_out' }
  | { type: 'chat'; scope: 'all' | 'team'; text: string }
  | { type: 'spectate_toggle'; spectate: boolean }
  | { type: 'voice_state'; enabled: boolean; channel: VoiceChannelMode; speaking: boolean; muted: boolean }
  | { type: 'voice_signal'; targetClientId: string; signal: VoiceSignalPayload }
  | { type: 'ping'; clientTimeMs: number };

export type ServerControlMessage =
  | { type: 'welcome'; protocolVersion: number; clientId: string; serverTimeMs: number; iceServers?: VoiceIceServerConfig[] }
  | { type: 'room_list'; rooms: RoomSummary[] }
  | {
      type: 'room_joined';
      room: RoomSummary;
      localActorId: string | null;
      localSlotId: number;
      isSpectator?: boolean;
      settings?: MatchSettings;
      roster: RosterEntry[];
      seed: number;
      adminRole?: RoomAdminRole | null;
      adminToken?: string;
      members?: RoomMemberInfo[];
    }
  | { type: 'roster_update'; roster: RosterEntry[]; room?: RoomSummary; members?: RoomMemberInfo[] }
  | { type: 'room_updated'; room: RoomSummary; restarted: boolean; settings?: MatchSettings }
  | { type: 'room_closed'; code: string; reason: string }
  | { type: 'room_deleted'; code: string }
  | { type: 'room_admin_grant'; code: string; role: RoomAdminRole; adminToken: string }
  | { type: 'room_admin_revoked'; code: string }
  | { type: 'room_admin_rooms'; rooms: RoomSummary[]; staleCodes: string[] }
  | { type: 'sim_events'; events: SimEvent[] }
  | {
      type: 'chat';
      senderId: string;
      senderName: string;
      senderTeam: Team | 'spectator';
      scope: 'all' | 'team';
      text: string;
      serverTimeMs: number;
    }
  | { type: 'match_summary'; summary: MatchSummaryPayload }
  | { type: 'map_vote_state'; vote: MapVoteState }
  | { type: 'voice_peers'; peers: VoicePeerInfo[] }
  | { type: 'voice_signal'; fromClientId: string; signal: VoiceSignalPayload }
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
  if (!p) return 1;
  const idx = PACKS_BY_INDEX.indexOf(p);
  return idx >= 0 ? idx : 1;
}

function deployKindToIndex(k: DeployableKind): number {
  const idx = DEPLOYABLE_KINDS_BY_INDEX.indexOf(k);
  return idx >= 0 ? idx : 0;
}

function flagStatusToIndex(s: FlagStatus): number {
  if (s === 'CARRIED') return 1;
  if (s === 'DROPPED') return 2;
  return 0;
}

function modeToIndex(m: GameModeId | undefined): number {
  if (!m) return 0;
  const idx = GAME_MODE_ORDER.indexOf(m);
  return idx >= 0 ? idx : 0;
}

function vehicleKindToIndex(k: VehicleKind | undefined): number {
  if (!k) return 0;
  const idx = VEHICLE_KINDS_BY_INDEX.indexOf(k);
  return idx >= 0 ? idx : 0;
}

function turretKindToIndex(k: TurretKind | undefined): number {
  if (!k) return 0;
  const idx = TURRET_KINDS_BY_INDEX.indexOf(k);
  return idx >= 0 ? idx : 0;
}

function defaultOutpost(): SnapshotMidfieldOutpost {
  return {
    owner: null,
    flipCooldown: 0,
    turretHp: 220,
    turretOnline: false,
    turretDestroyed: false,
    turretYaw: 0,
    turretPitch: 0.25,
  };
}

function ownerToByte(owner: Team | null): number {
  if (owner === 'crimson_talon') return 1;
  if (owner === 'azure_spire') return 2;
  return 0;
}

function byteToOwner(b: number): Team | null {
  if (b === 1) return 'crimson_talon';
  if (b === 2) return 'azure_spire';
  return null;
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
      { hp: 220, online: true, yaw: 0, pitch: 0 },
    ],
    terminals: [
      { hp: 220, destroyed: false },
      { hp: 220, destroyed: false },
    ],
    vehiclePad: { hp: 260, online: true, destroyed: false, spawnCooldown: 0 },
  };
}

function defaultPainted(team: Team): SnapshotPaintedTarget {
  return {
    team,
    active: false,
    painterSlotId: 255,
    timer: 0,
    pos: { x: 0, y: 0, z: 0 },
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
      ((wIdx & 0x0f) << 3);
    const auxFlags =
      (cmd.packToggle ? 1 : 0) |
      (cmd.throwGrenade ? 2 : 0) |
      (cmd.passFlag ? 4 : 0) |
      (cmd.useRepairKit ? 8 : 0) |
      (cmd.dropMine ? 16 : 0) |
      (cmd.placeBeacon ? 32 : 0) |
      (cmd.deployPack ? 64 : 0);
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
    const wIdx = (flags >> 3) & 0x0f;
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
      useRepairKit: (auxFlags & 8) !== 0,
      dropMine: (auxFlags & 16) !== 0,
      placeBeacon: (auxFlags & 32) !== 0,
      deployPack: (auxFlags & 64) !== 0,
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
  const vehicleCount = Math.min(MAX_SNAPSHOT_VEHICLES, snap.vehicles?.length ?? 0);
  const projCount = Math.min(MAX_SNAPSHOT_PROJECTILES, snap.projectiles.length);
  const mineCount = Math.min(MAX_SNAPSHOT_MINES, snap.mines?.length ?? 0);
  const beaconCount = Math.min(MAX_SNAPSHOT_BEACONS, snap.beacons?.length ?? 0);
  const deployCount = Math.min(MAX_SNAPSHOT_DEPLOYABLES, snap.deployables?.length ?? 0);
  const dropCount = Math.min(MAX_SNAPSHOT_DROPS, snap.droppedPacks?.length ?? 0);
  const cpList = snap.modeState?.controlPoints ?? [];
  const cpCount = Math.min(MAX_SNAPSHOT_CONTROL_POINTS, cpList.length);

  const totalBytes =
    SNAPSHOT_HEADER_BYTES +
    2 * SNAPSHOT_FLAG_BYTES +
    2 * SNAPSHOT_BASE_SYSTEM_BYTES +
    SNAPSHOT_OUTPOST_BYTES +
    vehicleCount * SNAPSHOT_VEHICLE_BYTES +
    actorCount * SNAPSHOT_ACTOR_BYTES +
    projCount * SNAPSHOT_PROJ_BYTES +
    mineCount * SNAPSHOT_MINE_BYTES +
    beaconCount * SNAPSHOT_BEACON_BYTES +
    deployCount * SNAPSHOT_DEPLOYABLE_BYTES +
    dropCount * SNAPSHOT_DROP_BYTES +
    2 * SNAPSHOT_PAINTED_BYTES +
    SNAPSHOT_MODE_HEADER_BYTES +
    cpCount * SNAPSHOT_CP_BYTES;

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
  const headerFlags = (snap.matchEnded ? 1 : 0) | ((winnerBits & 0x3) << 1) | (snap.overtime ? 8 : 0);

  view.setUint8(0, PACKET_SERVER_SNAPSHOT);
  view.setUint8(1, headerFlags);
  view.setUint16(2, actorCount, true);
  view.setUint16(4, projCount, true);
  view.setUint16(6, PROTOCOL_VERSION, true);
  view.setUint32(8, snap.serverTick >>> 0, true);
  view.setUint32(12, snap.ackInputSeq >>> 0, true);
  view.setFloat32(16, clamp(snap.matchTimeRemaining, 0, 86400), true);
  const scoreCrimson16 = Math.round(clamp(snap.score.crimson_talon, 0, 65535));
  const scoreAzure16 = Math.round(clamp(snap.score.azure_spire, 0, 65535));
  view.setUint8(20, scoreCrimson16 & 0xff);
  view.setUint8(21, scoreAzure16 & 0xff);
  view.setUint16(22, Math.round(clamp(snap.rematchCountdownSec, 0, 6000) * 10), true);
  view.setUint8(24, mineCount);
  view.setUint8(25, beaconCount);
  view.setUint8(26, deployCount);
  view.setUint8(27, dropCount);
  view.setUint8(28, vehicleCount);
  const outSnap = snap.midfieldOutpost ?? defaultOutpost();
  const ctPadOnline = snap.baseSystems?.crimson_talon?.vehiclePad?.online ?? true;
  const asPadOnline = snap.baseSystems?.azure_spire?.vehiclePad?.online ?? true;
  const outpostHeaderBits =
    (ownerToByte(outSnap.owner) & 0x3) |
    (outSnap.turretOnline ? 4 : 0) |
    (ctPadOnline ? 8 : 0) |
    (asPadOnline ? 16 : 0);
  view.setUint8(29, outpostHeaderBits);
  view.setUint16(30, 0, true);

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

  const baseList: SnapshotTeamBaseSystems[] = [
    snap.baseSystems?.crimson_talon ?? defaultBaseSys(),
    snap.baseSystems?.azure_spire ?? defaultBaseSys(),
  ];
  for (let i = 0; i < 2; i++) {
    const bs = baseList[i];
    const t2 = bs.turrets[2] ?? { hp: 220, online: bs.generatorOnline, yaw: 0, pitch: -0.18 };
    const term0 = bs.terminals?.[0] ?? { hp: 220, destroyed: false };
    const term1 = bs.terminals?.[1] ?? { hp: 220, destroyed: false };
    const vPad = bs.vehiclePad ?? { hp: 260, online: bs.generatorOnline, destroyed: false, spawnCooldown: 0 };
    view.setUint16(off, Math.round(clamp(bs.generatorHp, 0, 65535)), true);
    view.setUint16(off + 2, Math.round(clamp(bs.radarHp, 0, 65535)), true);
    const pBits =
      (bs.generatorOnline ? 1 : 0) |
      (bs.radarOnline ? 2 : 0) |
      (bs.turrets[0].online ? 4 : 0) |
      (bs.turrets[1].online ? 8 : 0) |
      (t2.online ? 16 : 0) |
      (term0.destroyed ? 32 : 0) |
      (term1.destroyed ? 64 : 0) |
      (vPad.destroyed ? 128 : 0);
    view.setUint8(off + 4, pBits);
    view.setUint8(off + 5, 0x01 | (vPad.online ? 0x02 : 0));
    view.setUint16(off + 6, Math.round(clamp(bs.turrets[0].hp, 0, 65535)), true);
    view.setInt16(off + 8, Math.round(clamp(wrapAnglePi(bs.turrets[0].yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 10, Math.round(clamp(bs.turrets[0].pitch, -1.55, 1.55) * 10000), true);
    view.setUint16(off + 12, Math.round(clamp(bs.turrets[1].hp, 0, 65535)), true);
    view.setInt16(off + 14, Math.round(clamp(wrapAnglePi(bs.turrets[1].yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 16, Math.round(clamp(bs.turrets[1].pitch, -1.55, 1.55) * 10000), true);
    view.setUint16(off + 18, Math.round(clamp(t2.hp, 0, 65535)), true);
    view.setInt16(off + 20, Math.round(clamp(wrapAnglePi(t2.yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 22, Math.round(clamp(t2.pitch, -1.55, 1.55) * 10000), true);
    view.setUint16(off + 24, Math.round(clamp(term0.hp, 0, 65535)), true);
    view.setUint16(off + 26, Math.round(clamp(term1.hp, 0, 65535)), true);
    view.setUint16(off + 28, Math.round(clamp(vPad.hp, 0, 65535)), true);
    view.setUint16(off + 30, Math.round(clamp(vPad.spawnCooldown, 0, 655) * 100), true);
    off += SNAPSHOT_BASE_SYSTEM_BYTES;
  }

  // Midfield Outpost Block (16B)
  view.setUint8(off, ownerToByte(outSnap.owner));
  view.setUint8(off + 1, (outSnap.turretOnline ? 1 : 0) | (outSnap.turretDestroyed ? 2 : 0));
  view.setUint16(off + 2, Math.round(clamp(outSnap.flipCooldown, 0, 655) * 100), true);
  view.setUint16(off + 4, Math.round(clamp(outSnap.turretHp, 0, 65535)), true);
  view.setInt16(off + 6, Math.round(clamp(wrapAnglePi(outSnap.turretYaw) * 10000, -32767, 32767)), true);
  view.setInt16(off + 8, Math.round(clamp(outSnap.turretPitch, -1.55, 1.55) * 10000), true);
  view.setUint16(off + 10, 0, true);
  view.setUint32(off + 12, 0, true);
  off += SNAPSHOT_OUTPOST_BYTES;

  // Vehicles Block (40B each)
  const vehicles = snap.vehicles ?? [];
  for (let i = 0; i < vehicleCount; i++) {
    const v = vehicles[i];
    view.setUint16(off, clamp(Math.round(v.id), 0, 65535), true);
    view.setUint8(off + 2, vehicleKindToIndex(v.kind));
    view.setUint8(off + 3, v.team === 'azure_spire' ? 1 : 0);
    view.setUint16(off + 4, Math.round(clamp(v.health, 0, 65535)), true);
    view.setUint8(off + 6, Math.round(clamp(v.energy, 0, 255)));
    view.setUint8(off + 7, 0);
    view.setFloat32(off + 8, Number.isFinite(v.pos.x) ? v.pos.x : 0, true);
    view.setFloat32(off + 12, Number.isFinite(v.pos.y) ? v.pos.y : 0, true);
    view.setFloat32(off + 16, Number.isFinite(v.pos.z) ? v.pos.z : 0, true);
    view.setInt16(off + 20, Math.round(clamp(v.vel.x * 100, -32767, 32767)), true);
    view.setInt16(off + 22, Math.round(clamp(v.vel.y * 100, -32767, 32767)), true);
    view.setInt16(off + 24, Math.round(clamp(v.vel.z * 100, -32767, 32767)), true);
    view.setInt16(off + 26, Math.round(clamp(wrapAnglePi(v.yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 28, Math.round(clamp(v.pitch, -1.55, 1.55) * 10000), true);
    view.setInt16(off + 30, Math.round(clamp(v.roll, -1.55, 1.55) * 10000), true);
    view.setInt8(off + 32, clamp(Math.round(v.pilotSlotId), -1, 127));
    for (let s = 0; s < 4; s++) {
      view.setInt8(off + 33 + s, clamp(Math.round(v.passengerSlotIds[s] ?? -1), -1, 127));
    }
    view.setUint16(off + 37, Math.round(clamp(v.weaponCooldown, 0, 65) * 1000), true);
    view.setUint8(off + 39, 0);
    off += SNAPSHOT_VEHICLE_BYTES;
  }

  for (let i = 0; i < actorCount; i++) {
    const a = snap.actors[i];
    const clsId = a.armorClass ?? 'medium';
    const clsCfg = ARMOR_CLASSES[clsId] ?? ARMOR_CLASSES.medium;
    const slots = sanitizeLoadoutWeapons(clsId, a.loadoutSlots, a.pack);

    view.setUint8(off, clamp(Math.round(a.slotId), 0, 254));
    const teamAndMeta =
      (a.team === 'azure_spire' ? 1 : 0) |
      (a.controller === 'human' ? 2 : 0) |
      ((weaponToIndex(a.weapon) & 0x0f) << 2) |
      ((roleToIndex(a.role) & 0x03) << 6);
    view.setUint8(off + 1, teamAndMeta);

    const skiChainBits = clamp(Math.round(a.skiChain), 0, 7) & 0x7;
    const clsBits = classToIndex(clsId) & 0x3;
    const packBits = packToIndex(a.pack) & 0x0f;
    const stateBits =
      (a.alive ? 1 : 0) |
      (a.grounded ? 2 : 0) |
      (a.skiing ? 4 : 0) |
      (a.jetting ? 8 : 0) |
      (a.outOfBounds ? 16 : 0) |
      (skiChainBits << 5) |
      (clsBits << 8) |
      (packBits << 10) |
      (a.packActive ? 1 << 14 : 0) |
      (a.repairKitActive ? 1 << 15 : 0);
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
    for (let s = 0; s < 5; s++) {
      const wid = slots[s];
      view.setUint8(off + 28 + s, wid ? Math.round(clamp(a.ammo[wid] ?? 0, 0, 255)) : 0);
    }
    view.setUint8(off + 33, Math.round(clamp(a.weaponCooldown * 100, 0, 255)));

    view.setUint8(off + 34, Math.round(clamp(a.jumpBufferTimer * 100, 0, 255)));
    view.setUint8(off + 35, Math.round(clamp(a.skiPulseTimer * 100, 0, 255)));
    view.setUint8(off + 36, Math.round(clamp(a.coyoteTimer * 100, 0, 255)));
    view.setUint8(off + 37, Math.round(clamp(a.respawnTimer * 10, 0, 255)));

    view.setUint8(off + 38, Math.round(clamp(a.kills, 0, 255)));
    view.setUint8(off + 39, Math.round(clamp(a.deaths, 0, 255)));
    view.setUint8(off + 40, Math.round(clamp(a.caps, 0, 255)));
    view.setUint8(off + 41, Math.round(clamp(a.pingMs / 2, 0, 255)));

    view.setUint16(off + 42, Math.round(clamp(a.maxHealth || clsCfg.maxHealth, 1, 65535)), true);
    view.setUint8(off + 44, Math.round(clamp(a.beltGrenades ?? 3, 0, 255)));
    view.setUint8(off + 45, Math.round(clamp((a.packCooldown ?? 0) * 10, 0, 255)));
    view.setUint8(off + 46, Math.round(clamp(a.mines ?? 3, 0, 255)));
    view.setUint8(off + 47, Math.round(clamp(a.beacons ?? 3, 0, 255)));
    view.setUint8(off + 48, Math.round(clamp(a.repairKits ?? 1, 0, 255)));
    view.setInt8(off + 49, clamp(Math.round(a.controlledTurretSlot ?? -1), -1, 127));

    const s0 = slots[0] ? weaponToIndex(slots[0]) : 0;
    const s1 = slots[1] ? weaponToIndex(slots[1]) : 0;
    const s2 = slots[2] ? weaponToIndex(slots[2]) : 0;
    const s3 = slots[3] ? weaponToIndex(slots[3]) : 0;
    const s4 = slots[4] ? weaponToIndex(slots[4]) : 0;
    view.setUint8(off + 50, (s0 & 0x0f) | ((s1 & 0x0f) << 4));
    view.setUint8(off + 51, (s2 & 0x0f) | ((s3 & 0x0f) << 4));
    view.setUint8(off + 52, (s4 & 0x0f) | ((slots.length & 0x0f) << 4));
    view.setUint8(off + 53, 0);
    view.setUint8(off + 54, 0);
    view.setUint8(off + 55, 0);
    view.setInt16(off + 56, a.vehicleId != null ? clamp(Math.round(a.vehicleId), -1, 32767) : -1, true);
    view.setInt8(off + 58, clamp(Math.round(a.vehicleSeat ?? -1), -1, 127));
    view.setUint8(off + 59, 0);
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
    const projMeta =
      (turretKindToIndex(p.turretKind) & 0x7) |
      (p.fromVehicle ? 8 : 0) |
      ((vehicleKindToIndex(p.vehicleKind) & 0x3) << 4);
    view.setUint8(off + 28, projMeta);
    view.setUint8(off + 29, 0);
    off += SNAPSHOT_PROJ_BYTES;
  }

  const mines = snap.mines ?? [];
  for (let i = 0; i < mineCount; i++) {
    const m = mines[i];
    view.setUint16(off, clamp(Math.round(m.id), 0, 65535), true);
    const mBits =
      (m.team === 'azure_spire' ? 1 : 0) |
      (m.grounded ? 2 : 0) |
      (m.armed ? 4 : 0);
    view.setUint8(off + 2, mBits);
    view.setUint8(off + 3, clamp(Math.round(m.ownerSlotId), 0, 255));
    view.setFloat32(off + 4, Number.isFinite(m.pos.x) ? m.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(m.pos.y) ? m.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(m.pos.z) ? m.pos.z : 0, true);
    off += SNAPSHOT_MINE_BYTES;
  }

  const beacons = snap.beacons ?? [];
  for (let i = 0; i < beaconCount; i++) {
    const b = beacons[i];
    view.setUint16(off, clamp(Math.round(b.id), 0, 65535), true);
    view.setUint8(off + 2, b.team === 'azure_spire' ? 1 : 0);
    view.setUint8(off + 3, Math.round(clamp(b.health, 0, 255)));
    view.setFloat32(off + 4, Number.isFinite(b.pos.x) ? b.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(b.pos.y) ? b.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(b.pos.z) ? b.pos.z : 0, true);
    off += SNAPSHOT_BEACON_BYTES;
  }

  const deployables = snap.deployables ?? [];
  for (let i = 0; i < deployCount; i++) {
    const d = deployables[i];
    view.setUint16(off, clamp(Math.round(d.numId), 0, 65535), true);
    const dBits =
      (d.team === 'azure_spire' ? 1 : 0) |
      ((deployKindToIndex(d.kind) & 0x3) << 1) |
      (d.online ? 8 : 0) |
      (d.powered ? 16 : 0) |
      ((clamp(Math.round(d.usesLeft), 0, 7) & 0x7) << 5);
    view.setUint8(off + 2, dBits);
    view.setUint8(off + 3, Math.round(clamp(d.health, 0, 255)));
    view.setFloat32(off + 4, Number.isFinite(d.pos.x) ? d.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(d.pos.y) ? d.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(d.pos.z) ? d.pos.z : 0, true);
    view.setInt16(off + 16, Math.round(clamp(wrapAnglePi(d.yaw) * 10000, -32767, 32767)), true);
    view.setInt16(off + 18, Math.round(clamp(d.pitch, -1.55, 1.55) * 10000), true);
    off += SNAPSHOT_DEPLOYABLE_BYTES;
  }

  const drops = snap.droppedPacks ?? [];
  for (let i = 0; i < dropCount; i++) {
    const dp = drops[i];
    view.setUint16(off, clamp(Math.round(dp.id), 0, 65535), true);
    view.setUint8(off + 2, (weaponToIndex(dp.weapon) & 0x0f) | (dp.repairKit ? 16 : 0));
    view.setUint8(off + 3, Math.round(clamp(dp.ammoAmount, 0, 255)));
    view.setFloat32(off + 4, Number.isFinite(dp.pos.x) ? dp.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(dp.pos.y) ? dp.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(dp.pos.z) ? dp.pos.z : 0, true);
    off += SNAPSHOT_DROP_BYTES;
  }

  const paintedList: SnapshotPaintedTarget[] = [
    snap.paintedTargets?.crimson_talon ?? defaultPainted('crimson_talon'),
    snap.paintedTargets?.azure_spire ?? defaultPainted('azure_spire'),
  ];
  for (let i = 0; i < 2; i++) {
    const pt = paintedList[i];
    view.setUint8(off, pt.active ? 1 : 0);
    view.setUint8(off + 1, clamp(Math.round(pt.painterSlotId), 0, 255));
    view.setUint16(off + 2, Math.round(clamp(pt.timer, 0, 60) * 100), true);
    view.setFloat32(off + 4, Number.isFinite(pt.pos.x) ? pt.pos.x : 0, true);
    view.setFloat32(off + 8, Number.isFinite(pt.pos.y) ? pt.pos.y : 0, true);
    view.setFloat32(off + 12, Number.isFinite(pt.pos.z) ? pt.pos.z : 0, true);
    off += SNAPSHOT_PAINTED_BYTES;
  }

  // Protocol v4 compact mode block (6B header incl. score high-bytes + 2B per control point)
  view.setUint8(off, modeToIndex(snap.modeState?.mode));
  view.setInt8(off + 1, clamp(Math.round(snap.modeState?.rabbitCarrierSlot ?? -1), -1, 127));
  view.setUint8(off + 2, cpCount);
  view.setUint8(off + 3, clamp(Math.round(snap.modeState?.flagsBitfield ?? 0), 0, 255));
  view.setUint8(off + 4, (scoreCrimson16 >> 8) & 0xff);
  view.setUint8(off + 5, (scoreAzure16 >> 8) & 0xff);
  off += SNAPSHOT_MODE_HEADER_BYTES;
  for (let i = 0; i < cpCount; i++) {
    const cp = cpList[i];
    view.setUint8(off, ownerToByte(cp.owner));
    view.setUint8(off + 1, Math.round(clamp(cp.flipCooldown * 10, 0, 255)));
    off += SNAPSHOT_CP_BYTES;
  }

  return new Uint8Array(buf, 0, totalBytes);
}

export function decodeServerSnapshot(data: ArrayBuffer | Uint8Array): ServerSnapshot | null {
  const view = toDataView(data);
  const minBytes =
    SNAPSHOT_HEADER_BYTES +
    2 * SNAPSHOT_FLAG_BYTES +
    2 * SNAPSHOT_BASE_SYSTEM_BYTES +
    SNAPSHOT_OUTPOST_BYTES +
    2 * SNAPSHOT_PAINTED_BYTES +
    SNAPSHOT_MODE_HEADER_BYTES;
  if (!view || view.byteLength < minBytes) return null;
  if (view.getUint8(0) !== PACKET_SERVER_SNAPSHOT) return null;

  const headerFlags = view.getUint8(1);
  const matchEnded = (headerFlags & 1) !== 0;
  const overtime = (headerFlags & 8) !== 0;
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
  const version = view.getUint16(6, true);
  if (version !== PROTOCOL_VERSION) return null;
  if (actorCount > MAX_SNAPSHOT_ACTORS || projCount > MAX_SNAPSHOT_PROJECTILES) return null;

  const mineCount = view.getUint8(24);
  const beaconCount = view.getUint8(25);
  const deployCount = view.getUint8(26);
  const dropCount = view.getUint8(27);
  const vehicleCount = view.getUint8(28);
  if (
    mineCount > MAX_SNAPSHOT_MINES ||
    beaconCount > MAX_SNAPSHOT_BEACONS ||
    deployCount > MAX_SNAPSHOT_DEPLOYABLES ||
    dropCount > MAX_SNAPSHOT_DROPS ||
    vehicleCount > MAX_SNAPSHOT_VEHICLES
  ) {
    return null;
  }

  const baseBytes =
    minBytes +
    vehicleCount * SNAPSHOT_VEHICLE_BYTES +
    actorCount * SNAPSHOT_ACTOR_BYTES +
    projCount * SNAPSHOT_PROJ_BYTES +
    mineCount * SNAPSHOT_MINE_BYTES +
    beaconCount * SNAPSHOT_BEACON_BYTES +
    deployCount * SNAPSHOT_DEPLOYABLE_BYTES +
    dropCount * SNAPSHOT_DROP_BYTES;
  if (view.byteLength < baseBytes) return null;
  const modeHeaderOff = baseBytes - SNAPSHOT_MODE_HEADER_BYTES;
  const cpCount = view.getUint8(modeHeaderOff + 2);
  if (cpCount > MAX_SNAPSHOT_CONTROL_POINTS) return null;
  if (view.byteLength !== baseBytes + cpCount * SNAPSHOT_CP_BYTES) return null;

  const serverTick = view.getUint32(8, true);
  const ackInputSeq = view.getUint32(12, true);
  const matchTimeRemaining = view.getFloat32(16, true);
  if (!Number.isFinite(matchTimeRemaining) || matchTimeRemaining < 0) return null;

  const scoreCrimsonLo = view.getUint8(20);
  const scoreAzureLo = view.getUint8(21);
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
    const extFlag = view.getUint8(off + 5);
    const hasExt = (extFlag & 0x01) !== 0;
    const genOnline = (pBits & 1) !== 0;
    const t0Hp = view.getUint16(off + 6, true);
    const t0Yaw = wrapAnglePi(view.getInt16(off + 8, true) / 10000);
    const t0Pitch = clamp(view.getInt16(off + 10, true) / 10000, -1.55, 1.55);
    const t1Hp = view.getUint16(off + 12, true);
    const t1Yaw = wrapAnglePi(view.getInt16(off + 14, true) / 10000);
    const t1Pitch = clamp(view.getInt16(off + 16, true) / 10000, -1.55, 1.55);
    const t2Hp = hasExt ? view.getUint16(off + 18, true) : 220;
    const t2Yaw = hasExt ? wrapAnglePi(view.getInt16(off + 20, true) / 10000) : 0;
    const t2Pitch = hasExt ? clamp(view.getInt16(off + 22, true) / 10000, -1.55, 1.55) : -0.18;
    const term0Hp = hasExt ? view.getUint16(off + 24, true) : 220;
    const term1Hp = hasExt ? view.getUint16(off + 26, true) : 220;
    const vPadHp = view.getUint16(off + 28, true);
    const vPadCd = view.getUint16(off + 30, true) / 100;
    decodedBase[teams[i]] = {
      generatorHp,
      generatorOnline: genOnline,
      radarHp,
      radarOnline: (pBits & 2) !== 0,
      turrets: [
        { hp: t0Hp, online: (pBits & 4) !== 0, yaw: t0Yaw, pitch: t0Pitch },
        { hp: t1Hp, online: (pBits & 8) !== 0, yaw: t1Yaw, pitch: t1Pitch },
        { hp: t2Hp, online: hasExt ? (pBits & 16) !== 0 : genOnline, yaw: t2Yaw, pitch: t2Pitch },
      ],
      terminals: [
        { hp: term0Hp, destroyed: hasExt ? (pBits & 32) !== 0 : false },
        { hp: term1Hp, destroyed: hasExt ? (pBits & 64) !== 0 : false },
      ],
      vehiclePad: {
        hp: vPadHp,
        online: (extFlag & 0x02) !== 0,
        destroyed: (pBits & 128) !== 0,
        spawnCooldown: vPadCd,
      },
    };
    off += SNAPSHOT_BASE_SYSTEM_BYTES;
  }

  // Decode Midfield Outpost Block (16B)
  const outOwner = byteToOwner(view.getUint8(off));
  const outFlags = view.getUint8(off + 1);
  const midfieldOutpost: SnapshotMidfieldOutpost = {
    owner: outOwner,
    flipCooldown: view.getUint16(off + 2, true) / 100,
    turretHp: view.getUint16(off + 4, true),
    turretOnline: (outFlags & 1) !== 0,
    turretDestroyed: (outFlags & 2) !== 0,
    turretYaw: wrapAnglePi(view.getInt16(off + 6, true) / 10000),
    turretPitch: clamp(view.getInt16(off + 8, true) / 10000, -1.55, 1.55),
  };
  off += SNAPSHOT_OUTPOST_BYTES;

  // Decode Vehicles Block (40B each)
  const vehicles: SnapshotVehicle[] = [];
  for (let i = 0; i < vehicleCount; i++) {
    const id = view.getUint16(off, true);
    const kindIdx = view.getUint8(off + 2);
    if (kindIdx >= VEHICLE_KINDS_BY_INDEX.length) return null;
    const teamByte = view.getUint8(off + 3);
    if (teamByte > 1) return null;
    const health = view.getUint16(off + 4, true);
    const energy = view.getUint8(off + 6);
    const px = view.getFloat32(off + 8, true);
    const py = view.getFloat32(off + 12, true);
    const pz = view.getFloat32(off + 16, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    const vx = view.getInt16(off + 20, true) / 100;
    const vy = view.getInt16(off + 22, true) / 100;
    const vz = view.getInt16(off + 24, true) / 100;
    const yaw = wrapAnglePi(view.getInt16(off + 26, true) / 10000);
    const pitch = clamp(view.getInt16(off + 28, true) / 10000, -1.55, 1.55);
    const roll = clamp(view.getInt16(off + 30, true) / 10000, -1.55, 1.55);
    const pilotSlotId = view.getInt8(off + 32);
    const passengerSlotIds = [
      view.getInt8(off + 33),
      view.getInt8(off + 34),
      view.getInt8(off + 35),
      view.getInt8(off + 36),
    ];
    const weaponCooldown = view.getUint16(off + 37, true) / 1000;
    vehicles.push({
      id,
      kind: VEHICLE_KINDS_BY_INDEX[kindIdx],
      team: teamByte === 1 ? 'azure_spire' : 'crimson_talon',
      pos: { x: px, y: py, z: pz },
      vel: { x: vx, y: vy, z: vz },
      yaw,
      pitch,
      roll,
      health,
      energy,
      weaponCooldown,
      pilotSlotId,
      passengerSlotIds,
    });
    off += SNAPSHOT_VEHICLE_BYTES;
  }

  const actors: SnapshotActor[] = [];
  for (let i = 0; i < actorCount; i++) {
    const slotId = view.getUint8(off);
    const teamAndMeta = view.getUint8(off + 1);
    const team: Team = (teamAndMeta & 1) !== 0 ? 'azure_spire' : 'crimson_talon';
    const controller: ActorController = (teamAndMeta & 2) !== 0 ? 'human' : 'bot';
    const wIdx = (teamAndMeta >> 2) & 0x0f;
    const rIdx = (teamAndMeta >> 6) & 0x03;
    if (wIdx >= WEAPONS_BY_INDEX.length || rIdx >= ROLES_BY_INDEX.length) return null;

    const stateBits = view.getUint16(off + 2, true);
    const clsIdx = (stateBits >> 8) & 0x3;
    const packIdx = (stateBits >> 10) & 0x0f;
    if (clsIdx >= CLASSES_BY_INDEX.length || packIdx >= PACKS_BY_INDEX.length) return null;

    const armorClass = CLASSES_BY_INDEX[clsIdx];
    const pack = PACKS_BY_INDEX[packIdx];
    const clsCfg = ARMOR_CLASSES[armorClass];

    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;

    const vx = view.getInt16(off + 16, true) / 100;
    const vy = view.getInt16(off + 18, true) / 100;
    const vz = view.getInt16(off + 20, true) / 100;
    const yaw = wrapAnglePi(view.getInt16(off + 22, true) / 10000);
    const pitch = clamp(view.getInt16(off + 24, true) / 10000, -1.55, 1.55);

    const b50 = view.getUint8(off + 50);
    const b51 = view.getUint8(off + 51);
    const b52 = view.getUint8(off + 52);
    const slotCount = Math.min(5, (b52 >> 4) & 0x0f);
    const rawSlotIdxs = [b50 & 0x0f, (b50 >> 4) & 0x0f, b51 & 0x0f, (b51 >> 4) & 0x0f, b52 & 0x0f];
    const rawSlots: WeaponId[] = [];
    for (let s = 0; s < slotCount; s++) {
      const idx = rawSlotIdxs[s];
      if (idx < WEAPONS_BY_INDEX.length) rawSlots.push(WEAPONS_BY_INDEX[idx]);
    }
    const loadoutSlots = sanitizeLoadoutWeapons(armorClass, rawSlots, pack);

    const ammo = createDefaultAmmo(pack);
    for (let s = 0; s < loadoutSlots.length && s < 5; s++) {
      ammo[loadoutSlots[s]] = view.getUint8(off + 28 + s);
    }

    actors.push({
      slotId,
      team,
      controller,
      weapon: WEAPONS_BY_INDEX[wIdx],
      role: ROLES_BY_INDEX[rIdx],
      armorClass,
      pack,
      packActive: (stateBits & (1 << 14)) !== 0,
      packCooldown: view.getUint8(off + 45) / 10,
      beltGrenades: view.getUint8(off + 44),
      mines: view.getUint8(off + 46),
      beacons: view.getUint8(off + 47),
      repairKits: view.getUint8(off + 48),
      repairKitActive: (stateBits & (1 << 15)) !== 0,
      controlledTurretSlot: view.getInt8(off + 49),
      vehicleId: (() => { const vid = view.getInt16(off + 56, true); return vid >= 0 ? vid : null; })(),
      vehicleSeat: view.getInt8(off + 58),
      loadoutSlots,
      maxHealth: view.getUint16(off + 42, true) || clsCfg.maxHealth,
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
      weaponCooldown: view.getUint8(off + 33) / 100,
      jumpBufferTimer: view.getUint8(off + 34) / 100,
      skiPulseTimer: view.getUint8(off + 35) / 100,
      coyoteTimer: view.getUint8(off + 36) / 100,
      respawnTimer: view.getUint8(off + 37) / 10,
      kills: view.getUint8(off + 38),
      deaths: view.getUint8(off + 39),
      caps: view.getUint8(off + 40),
      pingMs: view.getUint8(off + 41) * 2,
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
    const projMeta = view.getUint8(off + 28);
    const tkIdx = projMeta & 0x7;
    const fromVehicle = (projMeta & 8) !== 0;
    const vkIdx = (projMeta >> 4) & 0x3;
    const turretKind = tkIdx < TURRET_KINDS_BY_INDEX.length ? TURRET_KINDS_BY_INDEX[tkIdx] : undefined;
    const vehicleKind = fromVehicle && vkIdx < VEHICLE_KINDS_BY_INDEX.length ? VEHICLE_KINDS_BY_INDEX[vkIdx] : undefined;

    projectiles.push({
      id,
      weapon: WEAPONS_BY_INDEX[wIdx],
      ownerSlotId,
      team: teamByte === 1 ? 'azure_spire' : 'crimson_talon',
      bouncesLeft,
      pos: { x: px, y: py, z: pz },
      vel: { x: vx, y: vy, z: vz },
      age,
      ...(turretKind ? { turretKind } : {}),
      ...(fromVehicle ? { fromVehicle: true, vehicleKind } : {}),
    });
    off += SNAPSHOT_PROJ_BYTES;
  }

  const mines: SnapshotMine[] = [];
  for (let i = 0; i < mineCount; i++) {
    const id = view.getUint16(off, true);
    const mBits = view.getUint8(off + 2);
    const ownerSlotId = view.getUint8(off + 3);
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    mines.push({
      id,
      team: (mBits & 1) !== 0 ? 'azure_spire' : 'crimson_talon',
      ownerSlotId,
      grounded: (mBits & 2) !== 0,
      armed: (mBits & 4) !== 0,
      pos: { x: px, y: py, z: pz },
    });
    off += SNAPSHOT_MINE_BYTES;
  }

  const beacons: SnapshotBeacon[] = [];
  for (let i = 0; i < beaconCount; i++) {
    const id = view.getUint16(off, true);
    const teamByte = view.getUint8(off + 2);
    if (teamByte > 1) return null;
    const health = view.getUint8(off + 3);
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    beacons.push({
      id,
      team: teamByte === 1 ? 'azure_spire' : 'crimson_talon',
      health,
      pos: { x: px, y: py, z: pz },
    });
    off += SNAPSHOT_BEACON_BYTES;
  }

  const deployables: SnapshotDeployable[] = [];
  for (let i = 0; i < deployCount; i++) {
    const numId = view.getUint16(off, true);
    const dBits = view.getUint8(off + 2);
    const kindIdx = (dBits >> 1) & 0x3;
    const health = view.getUint8(off + 3);
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    const yaw = wrapAnglePi(view.getInt16(off + 16, true) / 10000);
    const pitch = clamp(view.getInt16(off + 18, true) / 10000, -1.55, 1.55);
    deployables.push({
      numId,
      team: (dBits & 1) !== 0 ? 'azure_spire' : 'crimson_talon',
      kind: DEPLOYABLE_KINDS_BY_INDEX[kindIdx] ?? 'turret',
      online: (dBits & 8) !== 0,
      powered: (dBits & 16) !== 0,
      usesLeft: (dBits >> 5) & 0x7,
      health,
      pos: { x: px, y: py, z: pz },
      yaw,
      pitch,
    });
    off += SNAPSHOT_DEPLOYABLE_BYTES;
  }

  const droppedPacks: SnapshotDroppedPack[] = [];
  for (let i = 0; i < dropCount; i++) {
    const id = view.getUint16(off, true);
    const meta = view.getUint8(off + 2);
    const wIdx = meta & 0x0f;
    if (wIdx >= WEAPONS_BY_INDEX.length) return null;
    const ammoAmount = view.getUint8(off + 3);
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    droppedPacks.push({
      id,
      weapon: WEAPONS_BY_INDEX[wIdx],
      repairKit: (meta & 16) !== 0,
      ammoAmount,
      pos: { x: px, y: py, z: pz },
    });
    off += SNAPSHOT_DROP_BYTES;
  }

  const decodedPainted: Partial<Record<Team, SnapshotPaintedTarget>> = {};
  for (let i = 0; i < 2; i++) {
    const active = view.getUint8(off) !== 0;
    const painterSlotId = view.getUint8(off + 1);
    const timer = view.getUint16(off + 2, true) / 100;
    const px = view.getFloat32(off + 4, true);
    const py = view.getFloat32(off + 8, true);
    const pz = view.getFloat32(off + 12, true);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    decodedPainted[teams[i]] = {
      team: teams[i],
      active,
      painterSlotId,
      timer,
      pos: { x: px, y: py, z: pz },
    };
    off += SNAPSHOT_PAINTED_BYTES;
  }

  const modeIdx = view.getUint8(off);
  if (modeIdx >= GAME_MODE_ORDER.length) return null;
  const mode: GameModeId = GAME_MODE_ORDER[modeIdx];
  const rabbitCarrierSlot = view.getInt8(off + 1);
  const decodedCpCount = view.getUint8(off + 2);
  const flagsBitfield = view.getUint8(off + 3);
  const scoreCrimson = scoreCrimsonLo | (view.getUint8(off + 4) << 8);
  const scoreAzure = scoreAzureLo | (view.getUint8(off + 5) << 8);
  off += SNAPSHOT_MODE_HEADER_BYTES;
  const controlPoints: SnapshotControlPoint[] = [];
  for (let i = 0; i < decodedCpCount; i++) {
    const owner = byteToOwner(view.getUint8(off));
    const flipCooldown = view.getUint8(off + 1) / 10;
    controlPoints.push({ owner, flipCooldown });
    off += SNAPSHOT_CP_BYTES;
  }

  return {
    serverTick,
    ackInputSeq,
    matchTimeRemaining,
    matchEnded,
    overtime,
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
    midfieldOutpost,
    vehicles,
    actors,
    projectiles,
    mines,
    beacons,
    deployables,
    droppedPacks,
    paintedTargets: {
      crimson_talon: decodedPainted.crimson_talon!,
      azure_spire: decodedPainted.azure_spire!,
    },
    modeState: {
      mode,
      rabbitCarrierSlot,
      controlPoints,
      flagsBitfield,
    },
  };
}

export function sanitizeCallsign(raw: unknown): string {
  if (typeof raw !== 'string') return 'Pilot';
  const cleaned = raw.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Pilot';
}

export function deduplicateCallsign(
  requested: string,
  existingNames: Iterable<string>,
  maxLen = 16
): string {
  const safeMax = Math.max(2, Math.floor(maxLen));
  const base = sanitizeCallsign(requested).slice(0, safeMax).trim() || 'Pilot';
  const taken = new Set<string>();
  for (const name of existingNames) {
    const norm = typeof name === 'string' ? name.trim().toLowerCase() : '';
    if (norm) taken.add(norm);
  }
  if (!taken.has(base.toLowerCase())) {
    return base;
  }
  for (let n = 2; n < 10_000; n++) {
    const suffix = ` ${n}`;
    const maxBaseLen = Math.max(1, safeMax - suffix.length);
    const prefix = base.slice(0, maxBaseLen).trimEnd() || 'P';
    const candidate = `${prefix}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return base;
}

const ADMIN_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function isMapRotationMode(raw: unknown): raw is MapRotationMode {
  return raw === 'static' || raw === 'rotate';
}

export function sanitizeAdminToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return ADMIN_TOKEN_RE.test(raw) ? raw : undefined;
}

export function sanitizeMapPool(raw: unknown, fallbackMapId?: MapId): MapId[] {
  if (Array.isArray(raw)) {
    const seen = new Set<MapId>();
    const out: MapId[] = [];
    for (let i = 0; i < raw.length; i++) {
      const m = raw[i];
      if (isMapId(m) && !seen.has(m)) {
        seen.add(m);
        out.push(m);
        if (out.length >= MAP_ORDER.length) break;
      }
    }
    if (out.length > 0) return out;
  }
  return fallbackMapId ? [fallbackMapId] : [...MAP_ORDER];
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

export function sanitizeChatText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160);
}

const VALID_COMM_KEYS = new Set<string>(['S', 'C', 'D', 'G', 'A', 'F', 'T', 'H', 'R', 'E']);
const VALID_PACKS = new Set<string>(PACKS_BY_INDEX);
const VALID_WEAPONS = new Set<string>(WEAPONS_BY_INDEX);
const VALID_ORDERS = new Set<string>([
  'defend_flag',
  'repair_gen',
  'attack_base',
  'attack_gen',
  'retrieve_flag',
  'escort_player',
  'waypoint',
]);

const VOICE_CLIENT_ID_RE = /^[A-Za-z0-9_-]+$/;

export function parseClientControlMessage(raw: string): ClientControlMessage | null {
  if (raw.length > 32768) return null;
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
  if (type !== 'voice_signal' && raw.length > 4096) return null;

  switch (type) {
    case 'hello': {
      const pv = typeof rec.protocolVersion === 'number' ? rec.protocolVersion : -1;
      const voicePersona = isVoicePersona(rec.voicePersona) ? rec.voicePersona : undefined;
      return {
        type: 'hello',
        protocolVersion: pv,
        callsign: sanitizeCallsign(rec.callsign),
        ...(voicePersona ? { voicePersona } : {}),
      };
    }
    case 'set_voice_persona': {
      if (!isVoicePersona(rec.voicePersona)) return null;
      return {
        type: 'set_voice_persona',
        voicePersona: rec.voicePersona,
      };
    }
    case 'room_list':
      return { type: 'room_list' };
    case 'room_create': {
      const privacy: RoomPrivacy = rec.privacy === 'private' ? 'private' : 'public';
      const botBackfill = privacy === 'private' ? Boolean(rec.botBackfill) : true;
      const name = typeof rec.name === 'string' ? sanitizeRoomName(rec.name) : undefined;
      const mapId = isMapId(rec.mapId) ? rec.mapId : undefined;
      const mapRotation = isMapRotationMode(rec.mapRotation) ? rec.mapRotation : undefined;
      let mapPool: MapId[] | undefined;
      if (rec.mapPool !== undefined) {
        if (!Array.isArray(rec.mapPool) || rec.mapPool.length === 0) return null;
        const valid = rec.mapPool.filter((m): m is MapId => isMapId(m));
        if (valid.length !== rec.mapPool.length) return null;
        mapPool = sanitizeMapPool(valid);
      }
      const mode = isGameModeId(rec.mode) ? rec.mode : undefined;
      const teamSize =
        typeof rec.teamSize === 'number' && Number.isFinite(rec.teamSize)
          ? Math.max(1, Math.min(8, Math.floor(rec.teamSize)))
          : undefined;
      const botDifficulty = isBotDifficulty(rec.botDifficulty) ? rec.botDifficulty : undefined;
      const scoreLimit =
        typeof rec.scoreLimit === 'number' && Number.isFinite(rec.scoreLimit)
          ? Math.max(1, Math.min(1000, Math.floor(rec.scoreLimit)))
          : undefined;
      const timeLimitSec =
        typeof rec.timeLimitSec === 'number' && Number.isFinite(rec.timeLimitSec)
          ? Math.max(60, Math.min(3600, Math.floor(rec.timeLimitSec)))
          : undefined;
      const friendlyFire =
        typeof rec.friendlyFire === 'boolean' ? rec.friendlyFire : undefined;
      return {
        type: 'room_create',
        name,
        privacy,
        botBackfill,
        mapId,
        ...(mapRotation !== undefined ? { mapRotation } : {}),
        ...(mapPool !== undefined ? { mapPool } : {}),
        mode,
        teamSize,
        botDifficulty,
        scoreLimit,
        timeLimitSec,
        friendlyFire,
      };
    }
    case 'room_join': {
      const preferredTeam: Team | undefined =
        rec.preferredTeam === 'crimson_talon' || rec.preferredTeam === 'azure_spire'
          ? rec.preferredTeam
          : undefined;
      const preferredMode = isGameModeId(rec.preferredMode) ? rec.preferredMode : undefined;
      let adminToken: string | undefined;
      if (rec.adminToken !== undefined) {
        adminToken = sanitizeAdminToken(rec.adminToken);
        if (!adminToken) return null;
      }
      return {
        type: 'room_join',
        code: typeof rec.code === 'string' ? sanitizeRoomCode(rec.code) : undefined,
        quickPlay: Boolean(rec.quickPlay),
        preferredTeam,
        preferredMode,
        spectator: Boolean(rec.spectator),
        ...(adminToken !== undefined ? { adminToken } : {}),
      };
    }
    case 'room_update': {
      const code = sanitizeRoomCode(rec.code);
      if (!code || code.length < 4) return null;
      let adminToken: string | undefined;
      if (rec.adminToken !== undefined) {
        adminToken = sanitizeAdminToken(rec.adminToken);
        if (!adminToken) return null;
      }
      if (!rec.patch || typeof rec.patch !== 'object' || Array.isArray(rec.patch)) return null;
      const rawPatch = rec.patch as Record<string, unknown>;
      const patch: RoomUpdatePatch = {};
      if (rawPatch.name !== undefined) {
        if (typeof rawPatch.name !== 'string') return null;
        patch.name = sanitizeRoomName(rawPatch.name);
      }
      if (rawPatch.privacy !== undefined) {
        if (rawPatch.privacy !== 'public' && rawPatch.privacy !== 'private') return null;
        patch.privacy = rawPatch.privacy;
      }
      if (rawPatch.botBackfill !== undefined) {
        if (typeof rawPatch.botBackfill !== 'boolean') return null;
        patch.botBackfill = rawPatch.botBackfill;
      }
      if (rawPatch.mapId !== undefined) {
        if (!isMapId(rawPatch.mapId)) return null;
        patch.mapId = rawPatch.mapId;
      }
      if (rawPatch.mapRotation !== undefined) {
        if (!isMapRotationMode(rawPatch.mapRotation)) return null;
        patch.mapRotation = rawPatch.mapRotation;
      }
      if (rawPatch.mapPool !== undefined) {
        if (!Array.isArray(rawPatch.mapPool) || rawPatch.mapPool.length === 0) return null;
        const valid = rawPatch.mapPool.filter((m): m is MapId => isMapId(m));
        if (valid.length !== rawPatch.mapPool.length) return null;
        patch.mapPool = sanitizeMapPool(valid);
      }
      if (rawPatch.mode !== undefined) {
        if (!isGameModeId(rawPatch.mode) || rawPatch.mode === 'time_trial') return null;
        patch.mode = rawPatch.mode;
      }
      if (rawPatch.teamSize !== undefined) {
        if (typeof rawPatch.teamSize !== 'number' || !Number.isFinite(rawPatch.teamSize)) return null;
        patch.teamSize = Math.max(1, Math.min(8, Math.floor(rawPatch.teamSize)));
      }
      if (rawPatch.botDifficulty !== undefined) {
        if (!isBotDifficulty(rawPatch.botDifficulty)) return null;
        patch.botDifficulty = rawPatch.botDifficulty;
      }
      if (rawPatch.scoreLimit !== undefined) {
        if (typeof rawPatch.scoreLimit !== 'number' || !Number.isFinite(rawPatch.scoreLimit)) return null;
        patch.scoreLimit = Math.max(1, Math.min(1000, Math.floor(rawPatch.scoreLimit)));
      }
      if (rawPatch.timeLimitSec !== undefined) {
        if (typeof rawPatch.timeLimitSec !== 'number' || !Number.isFinite(rawPatch.timeLimitSec)) return null;
        patch.timeLimitSec = Math.max(60, Math.min(3600, Math.floor(rawPatch.timeLimitSec)));
      }
      if (rawPatch.friendlyFire !== undefined) {
        if (typeof rawPatch.friendlyFire !== 'boolean') return null;
        patch.friendlyFire = rawPatch.friendlyFire;
      }
      if (Object.keys(patch).length === 0) return null;
      return {
        type: 'room_update',
        code,
        ...(adminToken !== undefined ? { adminToken } : {}),
        patch,
      };
    }
    case 'room_delete': {
      const code = sanitizeRoomCode(rec.code);
      if (!code || code.length < 4) return null;
      let adminToken: string | undefined;
      if (rec.adminToken !== undefined) {
        adminToken = sanitizeAdminToken(rec.adminToken);
        if (!adminToken) return null;
      }
      return {
        type: 'room_delete',
        code,
        ...(adminToken !== undefined ? { adminToken } : {}),
      };
    }
    case 'room_admin_set': {
      let code: string | undefined;
      if (rec.code !== undefined) {
        code = sanitizeRoomCode(rec.code);
        if (!code || code.length < 4) return null;
      }
      if (
        typeof rec.targetClientId !== 'string' ||
        rec.targetClientId.length === 0 ||
        rec.targetClientId.length > VOICE_CLIENT_ID_MAX_CHARS ||
        !VOICE_CLIENT_ID_RE.test(rec.targetClientId)
      ) {
        return null;
      }
      if (typeof rec.isAdmin !== 'boolean') return null;
      let adminToken: string | undefined;
      if (rec.adminToken !== undefined) {
        adminToken = sanitizeAdminToken(rec.adminToken);
        if (!adminToken) return null;
      }
      return {
        type: 'room_admin_set',
        ...(code !== undefined ? { code } : {}),
        targetClientId: rec.targetClientId,
        isAdmin: rec.isAdmin,
        ...(adminToken !== undefined ? { adminToken } : {}),
      };
    }
    case 'room_admin_check': {
      if (!Array.isArray(rec.tokens) || rec.tokens.length > 24) return null;
      const tokens: Array<{ code: string; adminToken: string }> = [];
      for (let i = 0; i < rec.tokens.length; i++) {
        const entry = rec.tokens[i];
        if (!entry || typeof entry !== 'object') return null;
        const e = entry as Record<string, unknown>;
        const code = sanitizeRoomCode(e.code);
        const adminToken = sanitizeAdminToken(e.adminToken);
        if (!code || code.length < 4 || !adminToken) return null;
        tokens.push({ code, adminToken });
      }
      return { type: 'room_admin_check', tokens };
    }
    case 'map_vote': {
      if (
        typeof rec.candidateIndex !== 'number' ||
        !Number.isInteger(rec.candidateIndex) ||
        rec.candidateIndex < 0 ||
        rec.candidateIndex >= 8
      ) {
        return null;
      }
      return { type: 'map_vote', candidateIndex: rec.candidateIndex };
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
      if (typeof rec.pack !== 'string' || !VALID_PACKS.has(rec.pack)) {
        return null;
      }
      let weapons: WeaponId[] | undefined;
      if (Array.isArray(rec.weapons)) {
        weapons = rec.weapons
          .filter((w): w is WeaponId => typeof w === 'string' && VALID_WEAPONS.has(w))
          .slice(0, 5);
      }
      return {
        type: 'select_loadout',
        armorClass: rec.armorClass,
        pack: rec.pack as PackId,
        weapons,
      };
    }
    case 'turret_control': {
      if (rec.turretId !== null && typeof rec.turretId !== 'string') return null;
      const tid = typeof rec.turretId === 'string' ? rec.turretId.slice(0, 64) : null;
      return { type: 'turret_control', turretId: tid };
    }
    case 'vehicle_spawn': {
      if (rec.kind !== 'scout' && rec.kind !== 'lpc' && rec.kind !== 'hpc') return null;
      return { type: 'vehicle_spawn', kind: rec.kind };
    }
    case 'vehicle_interact':
      return { type: 'vehicle_interact' };
    case 'outpost_interact':
      return { type: 'outpost_interact' };
    case 'team_order': {
      if (rec.kind !== null && (typeof rec.kind !== 'string' || !VALID_ORDERS.has(rec.kind))) {
        return null;
      }
      let waypoint: Vec3 | null | undefined = null;
      if (rec.waypoint && typeof rec.waypoint === 'object') {
        const w = rec.waypoint as Record<string, unknown>;
        if (
          typeof w.x === 'number' &&
          Number.isFinite(w.x) &&
          typeof w.y === 'number' &&
          Number.isFinite(w.y) &&
          typeof w.z === 'number' &&
          Number.isFinite(w.z)
        ) {
          waypoint = { x: w.x, y: w.y, z: w.z };
        }
      }
      return {
        type: 'team_order',
        kind: rec.kind as TeamOrderKind | null,
        waypoint,
      };
    }
    case 'k_out':
      return { type: 'k_out' };
    case 'chat': {
      const scope = rec.scope === 'team' ? 'team' : 'all';
      const text = sanitizeChatText(rec.text);
      if (!text) return null;
      return { type: 'chat', scope, text };
    }
    case 'spectate_toggle':
      return { type: 'spectate_toggle', spectate: Boolean(rec.spectate) };
    case 'voice_state': {
      if (!isVoiceChannelMode(rec.channel)) return null;
      return {
        type: 'voice_state',
        enabled: Boolean(rec.enabled),
        channel: rec.channel,
        speaking: Boolean(rec.speaking),
        muted: Boolean(rec.muted),
      };
    }
    case 'voice_signal': {
      if (
        typeof rec.targetClientId !== 'string' ||
        rec.targetClientId.length === 0 ||
        rec.targetClientId.length > VOICE_CLIENT_ID_MAX_CHARS ||
        !VOICE_CLIENT_ID_RE.test(rec.targetClientId)
      ) {
        return null;
      }
      if (!rec.signal || typeof rec.signal !== 'object') return null;
      const sig = rec.signal as Record<string, unknown>;
      if (sig.kind === 'offer' || sig.kind === 'answer') {
        if (
          typeof sig.sdp !== 'string' ||
          sig.sdp.length < 4 ||
          sig.sdp.length > VOICE_SDP_MAX_CHARS ||
          !sig.sdp.startsWith('v=0')
        ) {
          return null;
        }
        return {
          type: 'voice_signal',
          targetClientId: rec.targetClientId,
          signal: { kind: sig.kind, sdp: sig.sdp },
        };
      }
      if (sig.kind === 'ice') {
        if (typeof sig.candidate !== 'string' || sig.candidate.length > VOICE_ICE_MAX_CHARS) {
          return null;
        }
        let sdpMid: string | null | undefined = undefined;
        if (sig.sdpMid !== undefined) {
          if (sig.sdpMid === null) {
            sdpMid = null;
          } else if (typeof sig.sdpMid === 'string' && sig.sdpMid.length <= 64) {
            sdpMid = sig.sdpMid;
          } else {
            return null;
          }
        }
        let sdpMLineIndex: number | null | undefined = undefined;
        if (sig.sdpMLineIndex !== undefined) {
          if (sig.sdpMLineIndex === null) {
            sdpMLineIndex = null;
          } else if (
            typeof sig.sdpMLineIndex === 'number' &&
            Number.isInteger(sig.sdpMLineIndex) &&
            sig.sdpMLineIndex >= 0 &&
            sig.sdpMLineIndex <= 16
          ) {
            sdpMLineIndex = sig.sdpMLineIndex;
          } else {
            return null;
          }
        }
        return {
          type: 'voice_signal',
          targetClientId: rec.targetClientId,
          signal: {
            kind: 'ice',
            candidate: sig.candidate,
            ...(sdpMid !== undefined ? { sdpMid } : {}),
            ...(sdpMLineIndex !== undefined ? { sdpMLineIndex } : {}),
          },
        };
      }
      return null;
    }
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

export function isServerControlMessage(raw: unknown): raw is ServerControlMessage {
  if (!raw || typeof raw !== 'object') return false;
  const t = (raw as { type?: unknown }).type;
  return (
    t === 'welcome' ||
    t === 'room_list' ||
    t === 'room_joined' ||
    t === 'roster_update' ||
    t === 'room_updated' ||
    t === 'room_closed' ||
    t === 'room_deleted' ||
    t === 'room_admin_grant' ||
    t === 'room_admin_revoked' ||
    t === 'room_admin_rooms' ||
    t === 'sim_events' ||
    t === 'chat' ||
    t === 'match_summary' ||
    t === 'map_vote_state' ||
    t === 'voice_peers' ||
    t === 'voice_signal' ||
    t === 'pong' ||
    t === 'error'
  );
}
