export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Team = 'crimson_talon' | 'azure_spire';

export type MapId = 'mistfall_valley' | 'skybridge_canyon' | 'sunscorch_basin' | 'starfall_caldera';
export type MapBiome = 'alpine' | 'canyon' | 'mesa' | 'caldera';

export interface MapVoteCandidate {
  mapId: MapId;
  mode: GameModeId;
  mapName: string;
  modeShortName: string;
}

export interface MapVoteState {
  candidates: MapVoteCandidate[];
  tallies: number[];
  endsAtMs: number;
  winningIndex: number;
  yourVoteIndex?: number | null;
}
export type GameModeId = 'ctf' | 'rabbit' | 'cnh' | 'dnd' | 'dm' | 'time_trial';
export type BotDifficulty = 'rookie' | 'veteran' | 'ace';
export type SpectatorCameraMode = 'follow' | 'freecam';

export interface BaseLayoutConfig {
  name: string;
  shortName: string;
  colorHex: number;
  accentHex: number;
  cssColor: string;
  center: Vec3;
  flagStand: Vec3;
  repairPad: Vec3;
  vehiclePad: Vec3;
  inventoryStations: [Vec3, Vec3];
  generator: Vec3;
  turrets: [Vec3, Vec3, Vec3];
  radarSensor: Vec3;
  spawns: Vec3[];
}

export interface MatchSettings {
  mapId: MapId;
  mode: GameModeId;
  teamSize: number; // 1..8 (default 5; clamped to 1 in time_trial)
  botDifficulty: BotDifficulty; // default 'veteran'
  scoreLimit: number;
  timeLimitSec: number;
  friendlyFire: boolean; // default false
}

export interface ControlPointState {
  id: string;
  label: string;
  pos: Vec3;
  owner: Team | null;
  flipCooldown: number;
  captureRadius: number;
}

export interface TimeTrialState {
  active: boolean;
  started: boolean;
  finished: boolean;
  nextGateIndex: number;
  totalGates: number;
  elapsedSec: number;
  splitTimes: number[];
  peakSpeedMs: number;
  speedSumMs: number;
  speedSamples: number;
  medal: 'gold' | 'silver' | 'bronze' | 'none';
}

export interface ModeRuntimeState {
  mode: GameModeId;
  rabbitCarrierId: string | null;
  rabbitScoreAccumSec: number;
  controlPoints: ControlPointState[];
  cnhAccum: Record<Team, number>;
  dndStructureCooldowns: Record<string, number>;
  dndBleedAccum: Record<Team, number>;
  timeTrial: TimeTrialState;
  winnerActorId: string | null;
  winnerActorName: string | null;
}

export interface ChatMessage {
  id: number;
  senderId: string;
  senderName: string;
  senderTeam: Team | 'spectator';
  scope: 'all' | 'team';
  text: string;
  timeLeft: number;
  serverTimeMs?: number;
}

export interface MatchAccoladeAward {
  id: 'mvp' | 'blue_plate' | 'flag_runner' | 'speed_demon' | 'saboteur';
  title: string;
  winnerName: string;
  winnerTeam: Team;
  valueText: string;
}

export interface MatchPlayerStatRow {
  id: string;
  name: string;
  team: Team;
  score: number;
  kills: number;
  deaths: number;
  caps: number;
  flagReturns: number;
  bluePlates: number;
  midairHits: number;
  genKills: number;
  topSpeedMs: number;
  isPlayer?: boolean;
}

export interface MatchSummaryPayload {
  mapId: MapId;
  mapName: string;
  mode: GameModeId;
  modeName: string;
  winnerTeam: Team | 'draw' | null;
  winnerActorId: string | null;
  winnerActorName: string | null;
  score: Record<Team, number>;
  durationSec: number;
  accolades: MatchAccoladeAward[];
  rows: MatchPlayerStatRow[];
  timeTrial?: {
    elapsedSec: number;
    medal: 'gold' | 'silver' | 'bronze' | 'none';
    splitTimes: number[];
    peakSpeedMs: number;
    avgSpeedMs: number;
    personalBestSec: number | null;
  } | null;
}

export interface KillcamHudState {
  active: boolean;
  killerName: string;
  killerTeam: Team;
  weaponName: string;
  distanceM: number;
  timeLeft: number;
}

export interface SpectatorHudState {
  active: boolean;
  camMode: SpectatorCameraMode;
  targetName: string | null;
  targetTeam: Team | null;
  targetClass: ArmorClassId | null;
  targetSpeedMs: number;
}


export type WeaponId =
  | 'discus'
  | 'chaingun'
  | 'grenade'
  | 'laser'
  | 'mortar'
  | 'plasma'
  | 'elf'
  | 'blaster'
  | 'targeter';

export type VoicePersona = 'vanguard_f' | 'recon_f' | 'command_m' | 'heavy_m';

export const VOICE_PERSONA_ORDER: readonly VoicePersona[] = [
  'vanguard_f',
  'recon_f',
  'command_m',
  'heavy_m',
];

const VALID_VOICE_PERSONA_SET = new Set<string>(VOICE_PERSONA_ORDER);

export function isVoicePersona(v: unknown): v is VoicePersona {
  return typeof v === 'string' && VALID_VOICE_PERSONA_SET.has(v);
}

export function sanitizeVoicePersona(
  v: unknown,
  fallback: VoicePersona = 'vanguard_f'
): VoicePersona {
  return isVoicePersona(v) ? v : fallback;
}

export type ArmorClassId = 'light' | 'medium' | 'heavy';

export type PackId =
  | 'energy'
  | 'shield'
  | 'repair'
  | 'ammo_pack'
  | 'deploy_turret'
  | 'deploy_inv'
  | 'deploy_sensor'
  | 'sensor_jammer';

export type VehicleKind = 'scout' | 'lpc' | 'hpc';
export type VehicleWeaponKind = 'scout_laser' | 'lpc_plasma' | 'hpc_mortar';
export type TurretKind = 'rocket' | 'plasma' | 'blaster' | 'mortar';

export type DeployableKind = 'turret' | 'inv' | 'sensor' | 'ammo_crate';

export type BeltGrenadeKind = 'impulse' | 'frag';

export type BotRole = 'capper' | 'chaser' | 'defender' | 'raider';

export type ActorController = 'human' | 'bot';

export type FlagStatus = 'AT_BASE' | 'CARRIED' | 'DROPPED';

export type SurfaceType = 'snow' | 'rock' | 'grass' | 'metal';

export type SpatialAudioMode = 'hrtf' | 'stereo';

export type InputMethod = 'kbm' | 'gamepad' | 'touch';
export type TouchControlsMode = 'auto' | 'on' | 'off';
export type GamepadGlyphStyle = 'xbox' | 'playstation' | 'generic';

export interface ControllerSettings {
  gamepadSensitivity: number; // 0.4..2.5, default 1.2
  gamepadDeadzone: number; // 0.05..0.30, default 0.15
  invertY: boolean; // default false (applies to gamepad right stick & touch look)
  rumbleEnabled: boolean; // default true
  touchControlsMode: TouchControlsMode; // default 'auto'
  touchSensitivity: number; // 0.4..2.5, default 1.2 (touch drag + right look stick)
  touchMoveSensitivity: number; // 0.6..2.5, default 1.45 (left move stick response gain)
}

export type QuickCommKey = 'S' | 'C' | 'D' | 'G' | 'A' | 'F' | 'T' | 'H' | 'R' | 'E';

export type TeamOrderKind =
  | 'defend_flag'
  | 'repair_gen'
  | 'attack_base'
  | 'attack_gen'
  | 'retrieve_flag'
  | 'escort_player'
  | 'waypoint';

export interface TeamOrderState {
  kind: TeamOrderKind;
  issuerId: string;
  waypoint: Vec3 | null;
  expiresAtSec: number;
}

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
  musicVolume: number; // 0..1
  voiceVolume?: number; // 0..1, default 0.90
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
  /** When set, acts as an energy force field that blocks enemy actors/projectiles ONLY while that team's generator is online. */
  teamGate?: Team;
  /** Optional owning structure/deployable ID so blast LOS & direct-hit raycasts do not self-occlude damage. */
  structureId?: string;
  /** True for runtime-managed deployable colliders so syncDeployableInvColliders never strips static/custom boxes. */
  dynamicDeployable?: boolean;
  /** Optional audio/VFX surface material override (defaults to 'metal' for boxes). */
  surface?: SurfaceType;
}

export interface CylinderCollider {
  id: string;
  x: number;
  z: number;
  radius: number;
  minY: number;
  maxY: number;
  /** Audio/VFX surface material (defaults to 'rock' for organic props). */
  surface?: SurfaceType;
  /** Prop category tag for telemetry & regression testing. */
  kind?: 'rock' | 'tree_trunk' | 'tree_canopy' | 'beacon' | 'structure';
}

export interface ActiveForceFields {
  crimson_talon: boolean;
  azure_spire: boolean;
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
  /**
   * Optional vertical thickness (m) for elevated/hollow sloped steel beams
   * (e.g. Skybridge overhead arches & under-deck Warren truss diagonals).
   * When > 0, the beam spans [rampY - thickness, rampY] with open air below.
   */
  thickness?: number;
  /** Audio/VFX surface material (defaults to 'metal'). */
  surface?: SurfaceType;
}

export interface WorldColliders {
  boxes: AABBCollider[];
  ramps: RampCollider[];
  /** Vertical solid cylinders for rocks, boulders, mesas, tree trunks/crowns, and beacons. */
  cylinders?: CylinderCollider[];
  /** Monotonic revision bumped when dynamic colliders (e.g. deployable Remote Inv) mutate. */
  version?: number;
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
  useRepairKit?: boolean;
  dropMine?: boolean;
  placeBeacon?: boolean;
  deployPack?: boolean;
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
  voicePersona?: VoicePersona;
  armorClass: ArmorClassId;
  pack: PackId;
  packActive: boolean;
  packCooldown: number;
  maxEnergy: number;
  beltGrenades: number;
  beltGrenadeCooldown: number;
  repairKits: number;
  repairKitTimer: number;
  mines: number;
  mineCooldown: number;
  beacons: number;
  beaconCooldown: number;
  controlledTurretId?: string | null;
  vehicleId?: number | null;
  vehicleSeat?: number;
  loadoutSlots: WeaponId[];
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
  /** Optional progressive ground-traction contact timer (0..GROUND_TRACTION_RAMP_SEC) for T1 touchdown recovery. */
  groundContactTimer?: number;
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
  chaingunBloom?: number; // [0..1] progressive full-auto spread bloom (runtime-only, not serialized)
  ammo: Record<WeaponId, number>;
  kills: number;
  deaths: number;
  caps: number;
  outOfBounds: boolean;
  botTimer: number;
  botWaypointIndex: number;
  score?: number;
  flagCaps?: number;
  flagReturns?: number;
  bluePlates?: number;
  midairHits?: number;
  genKills?: number;
  topSpeedMs?: number;
  lastAttackerId?: string | null;
  lastAttackerWeapon?: WeaponId | null;
  lastAttackerDistM?: number;
}

export type ProjectileFuseMode = 'impact' | 'bounce_fuse' | 'arm_then_impact' | 'timed_fuse';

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
  firstBounceAge?: number;      // latched on first world/structure/terrain contact (for bounce_fuse)
  rolling?: boolean;            // true while settled and rolling along ground/ramp/terrain
  lastBounceEventAge?: number;  // throttles bounce audio/spark events (>= 0.07s)
  beltKind?: BeltGrenadeKind;
  fromTurret?: boolean;
  sourceStructureId?: string;
  turretKind?: TurretKind;
  turretDamage?: number;
  turretSplashMin?: number;
  turretSplashRadius?: number;
  turretGravity?: number;
  turretRestitution?: number;
  turretArmTimeSec?: number;
  turretBounceFriction?: number;
  turretRollingFriction?: number;
  homingTargetId?: string | null;
  homingTargetVehicleId?: number | null;
  homingTurnRate?: number;
  fromVehicle?: boolean;
  vehicleKind?: VehicleKind;
  vehicleWeaponKind?: VehicleWeaponKind;
  vehicleDamage?: number;
  vehicleSplashMin?: number;
  vehicleSplashRadius?: number;
  vehicleGravity?: number;
  vehicleStructureMult?: number;
  originPos?: Vec3;
}

export interface DroppedPackState {
  id: number;
  pos: Vec3;
  weapon: WeaponId;
  ammoAmount: number;
  grenades: number;
  mines: number;
  repairKit: boolean;
  age: number;
  maxAge: number; // 30s
  active: boolean;
}

export interface MineState {
  id: number;
  ownerId: string;
  team: Team;
  pos: Vec3;
  vel: Vec3;
  grounded: boolean;
  armed: boolean;
  age: number;
  maxAge: number; // 180s
  active: boolean;
}

export interface BeaconState {
  id: number;
  ownerId: string;
  team: Team;
  pos: Vec3;
  normal: Vec3;
  health: number;
  maxHealth: number;
  age: number;
  maxAge: number; // 240s
  active: boolean;
}

export interface DeployableState {
  id: string;
  numId: number;
  kind: DeployableKind;
  ownerId: string;
  team: Team;
  pos: Vec3;
  yaw: number;
  pitch: number;
  health: number;
  maxHealth: number;
  online: boolean;
  powered: boolean;
  cooldown: number;
  usesLeft: number;
  targetId: string | null;
  active: boolean;
}

export interface PaintedTargetState {
  team: Team;
  painterId: string;
  pos: Vec3;
  active: boolean;
  timer: number;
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
  kind: 'crimson' | 'azure' | 'flag-crimson' | 'flag-azure' | 'flag-rabbit';
  speaking?: boolean;
}

export type MapRotationMode = 'static' | 'rotate';
export type RoomAdminRole = 'creator' | 'admin';

export interface RoomMemberInfo {
  clientId: string;
  actorId: string | null;
  callsign: string;
  team: Team | 'spectator';
  adminRole: RoomAdminRole | null;
}

export interface RoomUpdatePatch {
  name?: string;
  privacy?: RoomPrivacy;
  botBackfill?: boolean;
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

export interface ScoreRow {
  id: string;
  name: string;
  team: Team;
  score?: number;
  kills: number;
  deaths: number;
  caps: number;
  bluePlates?: number;
  topSpeedMs?: number;
  isPlayer: boolean;
  controller?: ActorController;
  pingMs?: number;
  armorClass?: ArmorClassId;
  voiceClientId?: string;
  voiceSpeaking?: boolean;
  voiceMutedByLocal?: boolean;
  adminRole?: RoomAdminRole;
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
  mapId?: MapId;
  mapRotation?: MapRotationMode;
  mapPool?: MapId[];
  persistent?: boolean;
  teamSize?: number;
  mode?: GameModeId;
  botDifficulty?: BotDifficulty;
  scoreLimit?: number;
  timeLimitSec?: number;
  friendlyFire?: boolean;
  spectatorCount?: number;
  maxSpectators?: number;
}

export interface RosterEntry {
  slotId: number;
  actorId: string;
  name: string;
  team: Team;
  controller: ActorController;
  role: BotRole;
  voicePersona?: VoicePersona;
  armorClass?: ArmorClassId;
  pack?: PackId;
  loadoutSlots?: WeaponId[];
  score?: number;
  flagCaps?: number;
  flagReturns?: number;
  bluePlates?: number;
  midairHits?: number;
  genKills?: number;
  topSpeedMs?: number;
  clientId?: string;
  adminRole?: RoomAdminRole;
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
  kind:
    | 'ally'
    | 'enemy'
    | 'flag_crimson'
    | 'flag_azure'
    | 'flag_rabbit'
    | 'gen_crimson'
    | 'gen_azure'
    | 'terminal'
    | 'turret_crimson'
    | 'turret_azure'
    | 'deploy_turret'
    | 'deploy_inv'
    | 'deploy_sensor'
    | 'deploy_ammo'
    | 'beacon'
    | 'painted'
    | 'waypoint'
    | 'control_point'
    | 'rabbit_flag'
    | 'vehicle_crimson'
    | 'vehicle_azure'
    | 'vehicle_neutral'
    | 'vehicle_pad'
    | 'repair_pad'
    | 'outpost_switch';
  online?: boolean;
  team?: Team;
  label?: string;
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
  tier: 'blue_plate' | 'air_mail' | 'midair' | 'sky_sniper' | 'mine_disc';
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

export interface MortarArcHint {
  visible: boolean;
  screenX: number;
  screenY: number;
  distance: number;
  inRange: boolean;
  timeOfFlight: number;
}

export interface CommandCircuitTurretEntry {
  id: string;
  label: string;
  kind: 'base' | 'deploy' | 'outpost';
  turretKind?: TurretKind;
  online: boolean;
  hpPct: number;
  pilotedBy: string | null;
  pos: Vec3;
}

export interface CommandCircuitSnapshot {
  open: boolean;
  playerTeam: Team;
  playerPos: Vec3;
  playerYaw: number;
  radarOnline: boolean;
  turrets: CommandCircuitTurretEntry[];
  controlledTurretId: string | null;
  activeOrder: TeamOrderState | null;
  paintedTarget: PaintedTargetState | null;
  blips: MinimapBlip[];
  sensorBubbles: Array<{ x: number; z: number; radius: number }>;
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
  repairKits: number;
  repairKitActive: boolean;
  mines: number;
  beacons: number;
  loadoutSlots: WeaponId[];
  weapon: WeaponId;
  weaponCooldown?: number;
  ammo: Record<WeaponId, number>;
  zoomLevel: 1 | 2.5 | 5;
  zoomTargetDist?: number | null;
  zoomTargetSpeed?: number | null;
  scopeTelemetry?: ScopeTelemetry | null;
  accolade?: AccoladeState | null;
  leadCaret?: LeadCaretState | null;
  mortarArcHint?: MortarArcHint | null;
  commandCircuitOpen?: boolean;
  commandCircuit?: CommandCircuitSnapshot | null;
  controlledTurretLabel?: string | null;
  activeTeamOrder?: TeamOrderState | null;
  vgsBranch?: '' | 'root' | 'G' | 'F' | 'A' | 'R';
  cameraMode: '1p' | '3p';
  terminalPrompt?: { visible: boolean; powered: boolean; menuOpen: boolean };
  interactPrompt?: {
    visible: boolean;
    kind: 'terminal' | 'vehicle_pad' | 'vehicle_board' | 'outpost_switch' | 'repair_pad';
    label: string;
    powered: boolean;
    active?: boolean;
    menuOpen: boolean;
  } | null;
  vehicleHud?: {
    id: number;
    kind: VehicleKind;
    name: string;
    seatLabel: string;
    isPilot: boolean;
    health: number;
    maxHealth: number;
    energy: number;
    maxEnergy: number;
    speedMs: number;
    seats: Array<{ occupied: boolean; isLocal: boolean; name?: string }>;
  } | null;
  vehiclePadHud?: {
    open: boolean;
    powered: boolean;
    cooldownSec: number;
    armorClass: ArmorClassId;
    teamTotal: number;
    maxPerTeam: number;
    countsByKind: Record<VehicleKind, number>;
    padBlocked: boolean;
  } | null;
  outpostHud?: {
    owner: Team | null;
    turretOnline: boolean;
  } | null;
  sensorJammed?: boolean;
  overtime?: boolean;
  missileLockWarning?: boolean;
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
  combatStreak?: {
    label: string;
    subtext?: string;
    accent: 'gold' | 'cyan' | 'crimson';
  } | null;
  feed: FeedEvent[];
  iffMarkers: IffMarker[];
  scoreboardVisible: boolean;
  scoreboard: ScoreRow[];
  commsOpen: boolean;
  muted: boolean;
  carryingEnemyFlag: boolean;
  inputMethod?: InputMethod;
  gamepadConnected?: boolean;
  gamepadGlyphs?: GamepadGlyphStyle;
  touchControlsActive?: boolean;
  activeComm: ActiveCommState | null;
  voice?: VoiceHudState | null;
  mapId?: MapId;
  mapName?: string;
  mode?: GameModeId;
  scoreLimit?: number;
  friendlyFire?: boolean;
  visorEnabled?: boolean;
  rabbitCarrierName?: string | null;
  rabbitCarrierTeam?: Team | null;
  rabbitLeaders?: Array<{ name: string; score: number; isPlayer: boolean }>;
  controlPoints?: Array<{ id: string; label: string; owner: Team | null }>;
  dndEnemyStatus?: { genOnline: boolean; radarOnline: boolean; turretsOnline: number; terminalsOnline: number } | null;
  dmLeaders?: Array<{ name: string; kills: number; isPlayer: boolean }>;
  playerKills?: number;
  timeTrial?: {
    started: boolean;
    finished: boolean;
    elapsedSec: number;
    nextGateIndex: number;
    totalGates: number;
    peakSpeedMs: number;
    lastSplitDeltaSec: number | null;
    personalBestSec: number | null;
    medal: 'gold' | 'silver' | 'bronze' | 'none';
    ghostSource?: 'wr' | 'pb' | 'gold_par';
    ghostHolderCallsign?: string;
    ghostTargetSec?: number;
    splitDelta?: {
      gateIndex: number;
      totalGates: number;
      elapsedSec: number;
      deltaSec: number | null;
      source: 'wr' | 'pb' | 'gold_par';
      holderCallsign?: string;
      formatted: string;
    } | null;
  } | null;
  spectator?: SpectatorHudState | null;
  killcam?: KillcamHudState | null;
  chatMessages?: ChatMessage[];
  chatOpen?: boolean;
  chatScope?: 'all' | 'team';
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

export type VoiceChannelMode = 'team' | 'all' | 'proximity';
export type VoiceInputMode = 'ptt' | 'vad';
export type VoiceMicState =
  | 'idle'
  | 'requesting'
  | 'ready'
  | 'denied'
  | 'no_device'
  | 'insecure_context'
  | 'unsupported';

export interface VoiceIceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface VoicePeerInfo {
  clientId: string;
  actorId: string | null;
  callsign: string;
  team: Team | 'spectator';
  enabled: boolean;
  channel: VoiceChannelMode;
  speaking: boolean;
  muted: boolean;
}

export type VoiceSignalPayload =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null };

export interface VoiceSettings {
  enabled: boolean;
  inputMode: VoiceInputMode;
  channel: VoiceChannelMode;
  deafened: boolean;
  radioFilter: boolean;
  vadThresholdDb: number;
  inputDeviceId: string;
}

export interface VoiceSpeakerHudEntry {
  clientId: string;
  actorId: string | null;
  callsign: string;
  team: Team | 'spectator';
  channel: VoiceChannelMode;
  level: number;
  isLocal: boolean;
  mutedByLocal: boolean;
}

export interface VoiceRosterHudEntry {
  clientId: string;
  actorId: string | null;
  callsign: string;
  team: Team | 'spectator';
  enabled: boolean;
  channel: VoiceChannelMode;
  speaking: boolean;
  mutedSelf: boolean;
  mutedByLocal: boolean;
  connected: boolean;
  level: number;
}

export interface VoiceHudState {
  enabled: boolean;
  micState: VoiceMicState;
  inputMode: VoiceInputMode;
  channel: VoiceChannelMode;
  transmitting: boolean;
  mutedSelf: boolean;
  deafened: boolean;
  localLevel: number;
  connectedPeers: number;
  eligiblePeers: number;
  pttKeyLabel: string;
  muteKeyLabel: string;
  activeSpeakers: VoiceSpeakerHudEntry[];
  roster: VoiceRosterHudEntry[];
}
