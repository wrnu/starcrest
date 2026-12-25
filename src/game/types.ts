export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Team = 'crimson_talon' | 'azure_spire';

export type WeaponId = 'discus' | 'chaingun' | 'grenade';

export type BotRole = 'capper' | 'chaser' | 'defender';

export type ActorController = 'human' | 'bot';

export type FlagStatus = 'AT_BASE' | 'CARRIED' | 'DROPPED';

export type SurfaceType = 'snow' | 'rock' | 'grass' | 'metal';

export type SpatialAudioMode = 'hrtf' | 'stereo';

export type QuickCommKey = 'S' | 'C' | 'D' | 'T' | 'A' | 'H';

export type RoomPrivacy = 'public' | 'private';

export type NetConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface AudioSettings {
  masterVolume: number; // 0..1
  sfxVolume: number; // 0..1
  ambientVolume: number; // 0..1
  spatialMode: SpatialAudioMode;
}

export interface AABBCollider {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface RampCollider {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Height at minZ (if axis === 'z') or minX (if axis === 'x') */
  yStart: number;
  /** Height at maxZ (if axis === 'z') or maxX (if axis === 'x') */
  yEnd: number;
  axis: 'x' | 'z';
}

export interface WorldColliders {
  boxes: AABBCollider[];
  ramps: RampCollider[];
}

export interface MoveInput {
  forward: number; // -1..1
  right: number; // -1..1
  jumpPressed: boolean;
  jet: boolean;
  yaw: number; // radians
  pitch: number; // radians
  fire: boolean;
}

export interface PlayerCommand extends MoveInput {
  seq: number; // monotonic uint32 per client
  tick: number; // client local tick
  weapon: WeaponId; // requested active weapon
  clientTimeMs?: number; // optional low 32-bit monotonic ms
}

export interface ActorState {
  id: string;
  name: string;
  team: Team;
  controller: ActorController;
  isPlayer: boolean;
  role: BotRole;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  grounded: boolean;
  skiing: boolean;
  jetting: boolean;
  jumpBufferTimer: number;
  coyoteTimer: number;
  skiPulseTimer: number;
  skiChainTimer: number;
  skiChain: number;
  energy: number;
  jetRechargeTimer: number;
  health: number;
  maxHealth: number;
  alive: boolean;
  respawnTimer: number;
  weapon: WeaponId;
  weaponCooldown: number;
  chaingunSpin: number;
  ammo: Record<WeaponId, number>;
  kills: number;
  deaths: number;
  caps: number;
  outOfBounds: boolean;
  botTimer: number;
  botWaypointIndex: number;
}

export interface ProjectileState {
  id: number;
  weapon: WeaponId;
  ownerId: string;
  team: Team;
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  age: number;
  maxAge: number;
  bouncesLeft: number;
  active: boolean;
}

export interface FlagState {
  team: Team;
  status: FlagStatus;
  pos: Vec3;
  vel: Vec3;
  basePos: Vec3;
  carrierId: string | null;
  dropTimer: number;
}

export interface FeedEvent {
  id: number;
  text: string;
  kind: 'normal' | 'alert' | 'airshot' | 'comms';
  timeLeft: number;
}

export interface IffMarker {
  id: string;
  label: string;
  distance: number;
  screenX: number;
  screenY: number;
  kind: 'crimson' | 'azure' | 'flag-crimson' | 'flag-azure';
}

export interface ScoreRow {
  id: string;
  name: string;
  team: Team;
  kills: number;
  deaths: number;
  caps: number;
  isPlayer: boolean;
  controller?: ActorController;
  pingMs?: number;
}

export interface RoomSummary {
  code: string;
  name: string;
  privacy: RoomPrivacy;
  botBackfill: boolean;
  humanCount: number;
  maxHumans: number;
  score: Record<Team, number>;
  matchTimeRemaining: number;
}

export interface RosterEntry {
  slotId: number;
  actorId: string;
  name: string;
  team: Team;
  controller: ActorController;
  role: BotRole;
}

export interface NetHudStatus {
  mode: 'offline' | 'multiplayer';
  state: NetConnectionState;
  pingMs: number;
  roomCode: string;
  roomName?: string;
  botBackfill: boolean;
  humanCount: number;
  maxHumans: number;
  disconnectReason?: string;
}

export interface ActiveCommState {
  speakerId: string;
  speakerName: string;
  team: Team;
  role: BotRole | 'player';
  text: string;
  envelope: number; // 0..1 live speech waveform amplitude
  timeLeft: number;
}

export interface HudSnapshot {
  speedMs: number;
  speedKmh: number;
  skiing: boolean;
  jetting: boolean;
  airborne: boolean;
  health: number;
  maxHealth: number;
  energy: number;
  maxEnergy: number;
  weapon: WeaponId;
  ammo: Record<WeaponId, number>;
  outOfBounds: boolean;
  alive: boolean;
  respawnTimer: number;
  score: Record<Team, number>;
  flagStatus: Record<Team, FlagStatus>;
  matchTimeRemaining: number;
  hitmarkerTimer: number;
  hitmarkerAirshot: boolean;
  killConfirmTimer: number;
  damageIndicatorAngle: number;
  damageIndicatorTimer: number;
  lowHealthAlpha: number;
  speedLinesAlpha: number;
  bannerText: string;
  bannerTimer: number;
  feed: FeedEvent[];
  iffMarkers: IffMarker[];
  scoreboardVisible: boolean;
  scoreboard: ScoreRow[];
  commsOpen: boolean;
  muted: boolean;
  carryingEnemyFlag: boolean;
  activeComm: ActiveCommState | null;
  net?: NetHudStatus;
}

export type GraphicsQuality = 'high' | 'balanced';
