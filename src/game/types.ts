export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Team = 'crimson_talon' | 'azure_spire';

export type WeaponId = 'discus' | 'chaingun' | 'grenade' | 'laser' | 'mortar' | 'plasma';

export type ArmorClassId = 'light' | 'medium' | 'heavy';

export type PackId = 'energy' | 'shield' | 'repair';

export type BeltGrenadeKind = 'impulse' | 'frag';

export type BotRole = 'capper' | 'chaser' | 'defender' | 'raider';

export type ActorController = 'human' | 'bot';

export type FlagStatus = 'AT_BASE' | 'CARRIED' | 'DROPPED';

export type SurfaceType = 'snow' | 'rock' | 'grass' | 'metal';

export type SpatialAudioMode = 'hrtf' | 'stereo';

export type QuickCommKey = 'S' | 'C' | 'D' | 'G' | 'A' | 'F' | 'T' | 'H';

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
  packToggle?: boolean;
  throwGrenade?: boolean;
  passFlag?: boolean;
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
  armorClass: ArmorClassId;
  pack: PackId;
  packActive: boolean;
  packCooldown: number;
  maxEnergy: number;
  beltGrenades: number;
  beltGrenadeCooldown: number;
  loadoutSlots: [WeaponId, WeaponId, WeaponId];
  atTerminal?: boolean;
  atTerminalPowered?: boolean;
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
  beltKind?: BeltGrenadeKind;
  fromTurret?: boolean;
  originPos?: Vec3;
}

export interface FlagState {
  team: Team;
  status: FlagStatus;
  pos: Vec3;
  vel: Vec3;
  basePos: Vec3;
  carrierId: string | null;
  dropTimer: number;
  pickupLockoutId?: string | null;
  pickupLockoutTimer?: number;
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
  armorClass?: ArmorClassId;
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
  armorClass?: ArmorClassId;
  pack?: PackId;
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

export interface MinimapBlip {
  x: number;
  z: number;
  kind: 'ally' | 'enemy' | 'flag_crimson' | 'flag_azure' | 'gen_crimson' | 'gen_azure' | 'terminal';
  online?: boolean;
}

export interface MinimapSnapshot {
  playerX: number;
  playerZ: number;
  playerYaw: number;
  radarRange: number;
  radarOnline: boolean;
  blips: MinimapBlip[];
}

export interface BasePowerHudState {
  crimsonGeneratorOnline: boolean;
  crimsonGeneratorHpPct: number;
  azureGeneratorOnline: boolean;
  azureGeneratorHpPct: number;
}

export interface AccoladeState {
  label: string;
  subtext: string;
  tier: 'blue_plate' | 'air_mail' | 'midair' | 'sky_sniper';
  timeLeft: number;
}

export interface LeadCaretState {
  visible: boolean;
  screenX: number;
  screenY: number;
  distance: number;
  timeOfFlight: number;
  confidence: number;
}

export interface ScopeTelemetry {
  zoomLevel: 2.5 | 5;
  targetKind: 'actor' | 'structure' | 'terrain' | 'sky';
  distance: number | null;
  elevationDelta: number | null;
  targetSpeed: number | null;
  targetName: string | null;
  targetTeam: Team | null;
  targetHealthPct: number | null;
  headingDeg: number;
  pitchDeg: number;
  laserChargePct: number;
  laserEstDamage: number;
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
  armorClass: ArmorClassId;
  pack: PackId;
  packActive: boolean;
  packCooldown: number;
  beltGrenades: number;
  beltGrenadeKind: BeltGrenadeKind;
  loadoutSlots: [WeaponId, WeaponId, WeaponId];
  weapon: WeaponId;
  ammo: Record<WeaponId, number>;
  zoomLevel: 1 | 2.5 | 5;
  zoomTargetDist?: number | null;
  zoomTargetSpeed?: number | null;
  scopeTelemetry?: ScopeTelemetry | null;
  accolade?: AccoladeState | null;
  leadCaret?: LeadCaretState | null;
  cameraMode: '1p' | '3p';
  terminalPrompt?: { visible: boolean; powered: boolean; menuOpen: boolean };
  basePower?: BasePowerHudState;
  minimap?: MinimapSnapshot;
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
  telemetryOverlay?: {
    fps: number;
    frameTimeMsP95: number;
    drawCalls: number;
    triangles: number;
    pingMs: number;
    accuracyPct: number;
    peakSpeedMs: number;
    armorClass: ArmorClassId;
    weapon: string;
    stutters33ms: number;
    voicePlayed: number;
    voiceSuppressed: number;
  } | null;
}

export type GraphicsQuality = 'high' | 'balanced';
