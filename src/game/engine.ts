import * as THREE from 'three';
import type { GameAssets } from './assets';
import { SoundEngine } from './audio';
import {
  CombatStreakTracker,
  evaluateCombatStreak,
  FLAG_SAVIOR_RADIUS_M,
} from './combatStreaks';
export { evaluateCombatStreak, CombatStreakTracker };
import {
  clearCachedWrGhost,
  computeSplitDelta,
  finalizeTimeTrialGhostRun,
  sampleGhostRun,
  saveCachedWrGhost,
  selectActiveGhostRun,
  TimeTrialGhostRecorder,
  type GhostSourceId,
  type SplitDeltaFeedback,
  type TimeTrialGhostRun,
} from './timeTrialGhost';
import {
  createBaseSystemsState,
  findActorTerminal,
  getActiveForceFields,
  getLocalRepairPadState,
  getTeamRadarRange,
  REPAIR_PAD_TROOPER_DY,
  REPAIR_PAD_TROOPER_RADIUS,
  REPAIR_PAD_VEHICLE_DY,
  REPAIR_PAD_VEHICLE_RADIUS,
  isActorNearMidfieldSwitch,
  isActorSensorJammed,
  isEnemyVisibleOnRadar,
  raycastAllBaseStructures,
  syncBasePowerFlags,
  syncOutpostOwner,
  TURRET_SPECS,
  type BaseSystemEvent,
  type BaseSystemsState,
  type ScopeStructureHit,
} from './baseSystems';
import {
  findNearestBoardableVehicle,
  getVehicleById,
  getVehicleForward,
  getVehicleSeatWorldPos,
  isActorNearVehiclePad,
  isPadClearOfVehicles,
  MAX_VEHICLES_PER_TEAM,
  VEHICLE_CONFIGS,
  type VehicleState,
} from './vehicles';
import {
  ARMOR_CLASSES,
  createDefaultAmmo,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  isEnergyOnlyWeapon,
  MAP,
  PACKS,
  PHYSICS,
  REPAIR_KIT,
  sanitizeLoadoutWeapons,
  WEAPON_ORDER,
  WEAPONS,
} from './config';
import { DEPLOYABLES, packToDeployableKind, syncDeployableColliders } from './deployables';
import {
  createCtfState,
  getEnemyTeam,
  type CtfEvent,
  type CtfState,
} from './ctf';
import { clampDelta, estimateAerodynamicDragDecel, getAerodynamicPostureMult, getLookDirection, isColliderSolidForTeam } from './physics';
import { MatchSimulation, QUICK_COMMS, type SimEvent } from './sim';
import { forEachNearbyCylinder } from './spatialGrid';
import { getSurfaceType } from './surface';
import { DEFAULT_MAP, getMapDefinition, type MapDefinition } from './maps';
import {
  buildMatchSummary,
  createModeRuntimeState,
  DEFAULT_MATCH_SETTINGS,
  MODE_META,
  sanitizeMatchSettings,
} from './modes';
import {
  formatKeyCode,
  loadStoredKeybinds,
  type KeybindMap,
} from './keybinds';
import type {
  AccoladeState,
  ActorState,
  ArmorClassId,
  AudioSettings,
  BeaconState,
  ChatMessage,
  CommandCircuitSnapshot,
  CommandCircuitTurretEntry,
  ControllerSettings,
  DeployableState,
  DroppedPackState,
  FeedEvent,
  GameModeId,
  GraphicsQuality,
  HudSnapshot,
  IffMarker,
  InputMethod,
  KillcamHudState,
  LeadCaretState,
  MapId,
  MapVoteState,
  MatchSettings,
  MatchSummaryPayload,
  MinimapBlip,
  MineState,
  ModeRuntimeState,
  MortarArcHint,
  MoveInput,
  NetConnectionState,
  NetHudStatus,
  PackId,
  PaintedTargetState,
  PlayerCommand,
  ProjectileState,
  QuickCommKey,
  RoomAdminRole,
  RoomMemberInfo,
  RoomSummary,
  RoomUpdatePatch,
  RosterEntry,
  ScopeTelemetry,
  SpectatorCameraMode,
  Team,
  TeamOrderKind,
  TeamOrderState,
  Vec3,
  VehicleKind,
  VoiceHudState,
  VoiceMicState,
  VoiceSettings,
  WeaponId,
} from './types';
import {
  clearTelemetryHistory,
  exportTelemetryJson,
  saveTelemetryReport,
  submitTelemetryReport,
  TelemetryCollector,
  type TelemetrySessionReport,
} from './telemetry';
import {
  resolveActorVoicePersona,
  sanitizeVoicePersona,
  VoiceCommsEngine,
  type VoicePersona,
  type VoiceRequest,
} from './voice';
import {
  classifyMidairAccolade,
  computeMortarBallisticAim,
  isActorInScopeReticle,
  raycastTerrain,
  resolveScopeZoomForState,
  segmentSolidHit,
  solveBallisticIntercept,
  type WeaponEvent,
  detectMissileLockWarning,
  didCrossTeamForceField,
} from './weapons';
import {
  GameWorld,
  type CameraFxOffsets,
  type NetDebugTelemetry,
  type TestFxKind,
} from './world';
import type { NetClient, RoomJoinedPayload } from '../net/client';
import { VoiceChatManager } from '../net/voiceChat';
import { SnapshotInterpolator } from '../net/interpolation';
import { ClientPredictor } from '../net/prediction';
import { sanitizeChatText, type ServerSnapshot, type SnapshotActor } from '../net/protocol';
import { HudRenderer } from '../ui/hud';
import { GamepadMenuNavigator } from '../ui/gamepadMenuNav';
import {
  resolveTouchControlsEnabled,
  TouchControlsOverlay,
} from '../ui/touchControls';
import {
  DEFAULT_CONTROLLER_SETTINGS,
  GamepadController,
  sanitizeControllerSettings,
  type GamepadStatus,
} from './gamepad';

export interface EngineCallbacks {
  onPauseChange: (paused: boolean) => void;
  onMatchEnd: (winner: string, summary: string, rematchCountdownSec?: number, payload?: MatchSummaryPayload, authoritative?: boolean) => void;
  onMatchCountdown?: (rematchCountdownSec: number, summaryText: string) => void;
  onMatchResume?: () => void;
  onMapVoteState?: (vote: MapVoteState | null) => void;
  onMultiplayerMatchRestarted?: (payload: RoomJoinedPayload) => void;
  onNetStateChange?: (state: NetConnectionState, reason?: string) => void;
  onNetError?: (message: string) => void;
  onLeaveMultiplayer?: () => void;
  onGamepadStatusChange?: (status: GamepadStatus) => void;
  onToggleFullscreen?: () => void;
  onRoomAdminChange?: (role: RoomAdminRole | null, members: RoomMemberInfo[]) => void;
  onRoomUpdated?: (room: RoomSummary, restarted: boolean, settings?: MatchSettings) => void;
  onRoomClosed?: (code: string, reason: string) => void;
  onTimeTrialFinish?: (result: {
    mapId: MapId;
    elapsedSec: number;
    medal: 'gold' | 'silver' | 'bronze' | 'none';
    peakSpeedMs: number;
    avgSpeedMs: number;
    splitTimes: number[];
    ghost: TimeTrialGhostRun;
  }) => void;
}

const KEY_CODE_TO_COMM: Record<string, QuickCommKey> = {
  KeyS: 'S',
  KeyC: 'C',
  KeyD: 'D',
  KeyG: 'G',
  KeyA: 'A',
  KeyF: 'F',
  KeyT: 'T',
  KeyH: 'H',
  KeyR: 'R',
  KeyE: 'E',
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly world: GameWorld;
  private readonly hud: HudRenderer;
  private readonly sound: SoundEngine;
  private readonly voice: VoiceCommsEngine;
  private readonly voiceChat: VoiceChatManager;
  readonly telemetry: TelemetryCollector;
  private readonly callbacks: EngineCallbacks;

  private readonly keys = new Set<string>();
  private jumpTapQueued = false;
  private packToggleQueued = false;
  private throwGrenadeQueued = false;
  private passFlagQueued = false;
  private useRepairKitQueued = false;
  private dropMineQueued = false;
  private placeBeaconQueued = false;
  private deployPackQueued = false;
  private zoomLevel: 1 | 2.5 | 5 = 1;
  private cameraMode: '1p' | '3p' = '1p';
  private leadIndicatorEnabled = true;
  private visorEnabled = true;
  private keybinds: KeybindMap = loadStoredKeybinds();
  private activeSettings: MatchSettings = { ...DEFAULT_MATCH_SETTINGS };
  private activeMap: MapDefinition = DEFAULT_MAP;
  private activeRepairPads: Vec3[] = [
    ...DEFAULT_MAP.bases.crimson_talon.inventoryStations,
    ...DEFAULT_MAP.bases.azure_spire.inventoryStations,
    DEFAULT_MAP.midfieldStation,
  ];
  private activeOutdoorRepairPads: Array<{ team: Team; pos: Vec3 }> = [
    { team: 'crimson_talon', pos: DEFAULT_MAP.bases.crimson_talon.repairPad },
    { team: 'azure_spire', pos: DEFAULT_MAP.bases.azure_spire.repairPad },
  ];
  private readonly audioRepairPadsScratch: Vec3[] = [];
  private outdoorRepairIdleMoteAccum = 0;
  private outdoorRepairActiveMoteAccum = 0;
  private readonly activeOutdoorRepairByTeam: Record<Team, boolean> = {
    crimson_talon: false,
    azure_spire: false,
  };
  private roomAdminRole: RoomAdminRole | null = null;
  private roomMembers: RoomMemberInfo[] = [];
  private readonly adminRoleByActorId = new Map<string, RoomAdminRole>();
  private resizeRafId = 0;
  private modeState: ModeRuntimeState = createModeRuntimeState('ctf', DEFAULT_MAP);
  private lastMatchSummary: MatchSummaryPayload | null = null;
  private lastSplitDeltaSec: number | null = null;
  private readonly ghostRecorder = new TimeTrialGhostRecorder();
  private ghostPreference: GhostSourceId = 'wr';
  private activeGhostRun: TimeTrialGhostRun | null = null;
  private lastSplitFeedback: SplitDeltaFeedback | null = null;
  private splitFeedbackTimer = 0;
  private readonly combatStreaks = new CombatStreakTracker();
  private matchClockSec = 0;
  private readonly lastSkiTrackPosByActor = new Map<string, { x: number; z: number }>();
  private lastMpRematchSec = -1;
  private missileLockWarning = false;
  private missileLockWarnCooldown = 0;
  private forceFieldPassCooldown = 0;
  private prevLocalForceFieldPos: Vec3 | null = null;
  private localSpectating = false;
  private offlineSpectatorSavedTeam: Team = 'crimson_talon';
  private spectatorCamMode: SpectatorCameraMode = 'follow';
  private spectatorTargetId: string | null = null;
  private spectatorOrbitYaw = 0;
  private spectatorOrbitPitch = -0.25;
  private readonly freeCamPos: Vec3 = { x: 0, y: 55, z: 160 };
  private freeCamYaw = 0;
  private freeCamPitch = -0.22;
  private killcamTimer = 0;
  private killcamKillerId: string | null = null;
  private killcamWeapon: WeaponId = 'discus';
  private killcamDistM = 0;
  private chatOpen = false;
  private chatScope: 'all' | 'team' = 'all';
  private readonly chatMessages: ChatMessage[] = [];
  private nextChatId = 1;
  private accolade: AccoladeState | null = null;
  private repairBeamActiveTimer = 0;
  private repairBeamIsLocal = false;
  private readonly repairBeamPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpScopeEye: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpScopeEnd: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpScopeStructHit: ScopeStructureHit = {
    t: 1,
    distance: 0,
    point: { x: 0, y: 0, z: 0 },
    targetKind: 'generator',
    team: 'crimson_talon',
    healthPct: 100,
  };
  private readonly tmpScopeActorCenter: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpScopeTelemetry: ScopeTelemetry = {
    zoomLevel: 2.5,
    targetKind: 'sky',
    distance: null,
    elevationDelta: null,
    targetSpeed: null,
    targetName: null,
    targetTeam: null,
    targetHealthPct: null,
    headingDeg: 0,
    pitchDeg: 0,
    laserChargePct: 100,
    laserEstDamage: 62,
  };
  private readonly tmpLeadEye: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpLeadTarget: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpLeadDir: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly tmpLeadCaret: LeadCaretState = {
    visible: false,
    screenX: 0,
    screenY: 0,
    distance: 0,
    timeOfFlight: 0,
    confidence: 0,
  };
  private terminalMenuOpen = false;
  private vehiclePadMenuOpen = false;
  private pendingMpLoadout: {
    armorClass: ArmorClassId;
    pack: PackId;
    weaponsKey: string;
    prevClass: ArmorClassId;
    prevPack: PackId;
    prevWeaponsKey: string;
    sentAtMs: number;
  } | null = null;
  private lastSyncedTacticalRefs: {
    mines?: unknown;
    beacons?: unknown;
    deployables?: unknown;
    droppedPacks?: unknown;
    paintedTargets?: unknown;
  } = {};
  private speedDemonAwarded = false;
  private baseAttackCheckAccum = 0;
  private mouseLeft = false;
  private mouseRight = false;
  private sensitivity = 1.0;

  // Hardware Gamepad & Mobile Virtual Controller state (STARCREST-069..071)
  private readonly gamepad = new GamepadController();
  private readonly touchControls: TouchControlsOverlay | null;
  private readonly menuNav = new GamepadMenuNavigator();
  private controllerSettings: ControllerSettings = { ...DEFAULT_CONTROLLER_SETTINGS };
  private activeInputMethod: InputMethod = 'kbm';
  private pointerLockOwned = false;
  private sawTouchInput = false;
  private touchControlsActive = false;
  private gamepadMoveForward = 0;
  private gamepadMoveRight = 0;
  private gamepadFire = false;
  private gamepadJet = false;
  private gamepadJumpHeld = false;
  private gamepadScoreboardHeld = false;
  private touchMoveForward = 0;
  private touchMoveRight = 0;
  private touchFire = false;
  private touchJet = false;
  private touchJumpHeld = false;
  private touchVoicePttHeld = false;
  private lastGamepadStatusSig = '';
  private menuGamepadRafId = 0;
  private menuGamepadLastMs = 0;

  private running = false;
  private paused = true;
  private matchOver = false;
  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;

  // Offline vs Multiplayer state
  private mode: 'offline' | 'multiplayer' = 'offline';
  private sim: MatchSimulation;
  private localPlayerId = 'player';
  private localVoicePersona: VoicePersona = 'vanguard_f';
  private localSlotId = -1;
  private player!: ActorState;
  private actors: ActorState[] = [];
  private vehicles: VehicleState[] = [];
  private projectiles: ProjectileState[] = [];
  private ctf: CtfState = createCtfState();
  private baseSystems: BaseSystemsState = createBaseSystemsState();

  // Multiplayer netcode components
  private netClient: NetClient | null = null;
  private netState: NetConnectionState = 'disconnected';
  private netDisconnectReason = '';
  private roomInfo: RoomSummary | null = null;
  private readonly predictor = new ClientPredictor();
  private readonly interpolator = new SnapshotInterpolator();
  private readonly rosterBySlot = new Map<number, RosterEntry>();
  private readonly pingByActorId = new Map<string, number>();
  private readonly actorPool = new Map<string, ActorState>();
  private mpMatchEndNotified = false;
  private lastServerTick = 0;

  private nextFeedId = 1;
  private offlineCmdSeq = 1;
  private feed: FeedEvent[] = [];
  private hitmarkerTimer = 0;
  private hitmarkerAirshot = false;
  private killConfirmTimer = 0;
  private damageIndicatorAngle = 0;
  private damageIndicatorTimer = 0;
  private bannerText = '';
  private bannerTimer = 0;
  private commsOpen = false;
  private vgsBranch: '' | 'root' | 'G' | 'F' | 'A' | 'R' = '';
  private commandCircuitOpen = false;
  private mines: MineState[] = [];
  private beacons: BeaconState[] = [];
  private deployables: DeployableState[] = [];
  private droppedPacks: DroppedPackState[] = [];
  private paintedTargets: Record<Team, PaintedTargetState> = {
    crimson_talon: { team: 'crimson_talon', painterId: '', pos: { x: 0, y: 0, z: 0 }, active: false, timer: 0 },
    azure_spire: { team: 'azure_spire', painterId: '', pos: { x: 0, y: 0, z: 0 }, active: false, timer: 0 },
  };
  private teamOrders: Record<Team, TeamOrderState | null> = {
    crimson_talon: null,
    azure_spire: null,
  };
  private readonly tmpMortarOrigin: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpMortarHint: MortarArcHint = {
    visible: false,
    screenX: 0,
    screenY: 0,
    distance: 0,
    inRange: true,
    timeOfFlight: 0,
  };
  private scoreboardVisible = false;
  private telemetryOverlayVisible = false;
  private telemetryPingTimer = 0;

  // Player foley / VFX edge trackers
  private prevYaw = 0;
  private footstepDist = 0;
  private dryFireTimer = 0;
  private playerSkiSprayAccum = 0;
  private playerJetEmberAccum = 0;
  private repairMoteAccum = 0;
  private playerHealing = false;

  private readonly resolveAudioSurface = (pos: Vec3) =>
    getSurfaceType(pos, this.world.colliders, this.activeMap);

  // Reusable camera basis scratch vectors for 3D AudioListener sync
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private readonly tmpListenerPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpListenerFwd: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly tmpListenerUp: Vec3 = { x: 0, y: 1, z: 0 };

  constructor(
    canvas: HTMLCanvasElement,
    renderer: THREE.WebGLRenderer,
    hudRoot: HTMLElement,
    assets: GameAssets,
    callbacks: EngineCallbacks
  ) {
    this.canvas = canvas;
    this.world = new GameWorld(renderer, assets);
    this.hud = new HudRenderer(hudRoot, {
      onSelectLoadout: (armorClass, pack, weapons) => this.selectPlayerLoadout(armorClass, pack, weapons),
      onCloseTerminal: () => this.closeTerminalMenu(),
      onCloseCommandCircuit: () => this.closeCommandCircuit(),
      onControlTurret: (turretId) => this.controlTurret(turretId),
      onIssueTeamOrder: (kind, waypoint) => this.issueTeamOrder(kind, waypoint),
      onSelectWeapon: (weapon) => this.switchPlayerWeapon(weapon),
      onSelectComm: (commKey) => {
        if (this.paused || this.matchOver || this.terminalMenuOpen || this.commandCircuitOpen) return;
        this.fireQuickComm(commKey);
      },
      onSelectVgsBranch: (branch) => {
        if (this.paused || this.matchOver || this.terminalMenuOpen || this.commandCircuitOpen) return;
        this.vgsBranch = branch;
        this.commsOpen = true;
      },
      onCloseComms: () => {
        this.commsOpen = false;
        this.vgsBranch = '';
      },
      onOpenTerminal: () => {
        if (this.paused || this.matchOver || this.commandCircuitOpen) return;
        this.handleInteract();
      },
      onSubmitChat: (text: string) => this.submitChat(text),
      onCloseChat: () => this.closeChat(),
      onSpawnVehicle: (kind: VehicleKind) => this.spawnVehicleAction(kind),
      onCloseVehiclePad: () => this.closeVehiclePadMenu(),
      onTerminalUiTick: () => this.sound.playDiscusReady(),
    });
    const touchRoot =
      typeof document !== 'undefined' ? document.getElementById('touch-controls-root') : null;
    this.touchControls = touchRoot
      ? new TouchControlsOverlay(touchRoot, {
          onToggleFullscreen: () => this.callbacks.onToggleFullscreen?.(),
        })
      : null;
    this.sound = new SoundEngine();
    this.sound.prefetchSfx();
    this.voice = new VoiceCommsEngine(this.sound);
    this.voice.prefetch();
    this.voiceChat = new VoiceChatManager(this.sound);
    this.callbacks = callbacks;
    this.telemetry = new TelemetryCollector({
      mode: 'offline',
      mapName: MAP.NAME,
      mapSize: MAP.SIZE,
      team: 'crimson_talon',
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
      gpuRenderer: this.world.getGpuRendererName(),
    });
    this.sim = new MatchSimulation({ seed: 1337, teamSize: 5, botBackfill: true });

    this.world.registerDebugHooks({
      getAudioTelemetry: () => this.sound.getTelemetry(),
      getNetTelemetry: () => this.getNetDebugTelemetry(),
      triggerTestFx: (kind) => this.handleDebugTriggerTestFx(kind),
      getTelemetry: () => this.getTelemetryReport(),
      getVoiceStats: () => this.voice.getLoadedStats(),
    });

    this.resetOfflineMatchState();
    this.syncCamera({ roll: 0, shakePitch: 0, shakeYaw: 0, shakeRoll: 0, dipY: 0 });
    this.world.updateSunShadowFocus(this.player.pos);
    this.world.syncActors(this.actors, 0, this.localPlayerId);
    this.world.syncFlags(this.ctf.flags, 0);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
    this.hud.setLobbyHidden(true);
    this.installV13DebugApi();
    this.bindEvents();
    this.refreshTouchControlsMode();
    this.startMenuGamepadLoop();
  }

  private resetTimeTrialGhostState(): void {
    this.ghostRecorder.reset();
    this.lastSplitFeedback = null;
    this.splitFeedbackTimer = 0;
    this.lastSplitDeltaSec = null;
    if (this.activeSettings.mode === 'time_trial') {
      this.activeGhostRun = selectActiveGhostRun(this.ghostPreference, this.activeMap);
    } else {
      this.activeGhostRun = null;
    }
    this.world.updateTimeTrialGhost(null, 'gold_par', 0);
  }

  private loadTimeTrialBest(mapId: MapId): number | null {
    try {
      const raw = window.localStorage.getItem(`starcrest_tt_pb_${mapId}`);
      if (!raw) return null;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  }

  private saveTimeTrialBest(mapId: MapId, elapsedSec: number): number {
    const prev = this.loadTimeTrialBest(mapId);
    const best = prev === null ? elapsedSec : Math.min(prev, elapsedSec);
    try {
      window.localStorage.setItem(`starcrest_tt_pb_${mapId}`, best.toFixed(2));
    } catch {
      // ignore
    }
    return best;
  }

  private applyActiveMap(map: MapDefinition): void {
    this.activeMap = map;
    this.activeRepairPads = [
      ...map.bases.crimson_talon.inventoryStations,
      ...map.bases.azure_spire.inventoryStations,
      map.midfieldStation,
    ];
    this.activeOutdoorRepairPads = [
      { team: 'crimson_talon', pos: map.bases.crimson_talon.repairPad },
      { team: 'azure_spire', pos: map.bases.azure_spire.repairPad },
    ];
    this.lastSkiTrackPosByActor.clear();
    this.world.rebuildForMap(map);
    this.predictor.setMap(map);
    this.voice.setActiveMap(map.id, map.name);
    const st = map.bases.crimson_talon.center;
    this.freeCamPos.x = st.x;
    this.freeCamPos.y = st.y + 42;
    this.freeCamPos.z = st.z * 0.45;
  }

  getMatchSettings(): MatchSettings {
    return { ...this.activeSettings };
  }

  setVisorEnabled(enabled: boolean): void {
    this.visorEnabled = Boolean(enabled);
  }

  getVisorEnabled(): boolean {
    return this.visorEnabled;
  }

  setKeybinds(binds: KeybindMap): void {
    this.keybinds = { ...binds };
    this.hud.setKeybinds(this.keybinds);
  }

  getKeybinds(): KeybindMap {
    return { ...this.keybinds };
  }

  isSpectating(): boolean {
    return this.localSpectating;
  }

  isLocalSpectating(): boolean {
    return this.localSpectating || this.localPlayerId === '__spectator__';
  }

  getLocalPlayerId(): string {
    return this.localPlayerId;
  }

  setTimeTrialGhostPreference(pref: GhostSourceId): void {
    this.ghostPreference = pref;
    if (this.activeSettings.mode === 'time_trial' && !this.modeState.timeTrial.started) {
      this.activeGhostRun = selectActiveGhostRun(this.ghostPreference, this.activeMap);
    }
  }

  setCachedWorldRecordGhost(mapId: MapId, ghost: TimeTrialGhostRun | null): void {
    if (ghost) {
      saveCachedWrGhost({ ...ghost, mapId, source: 'wr' });
    } else {
      clearCachedWrGhost(mapId);
    }
    if (
      this.activeSettings.mode === 'time_trial' &&
      this.activeMap.id === mapId &&
      !this.modeState.timeTrial.started
    ) {
      this.activeGhostRun = selectActiveGhostRun(this.ghostPreference, this.activeMap);
    }
  }

  setSpectatorMode(enabled: boolean, camMode?: SpectatorCameraMode): void {
    if (camMode) {
      this.spectatorCamMode = camMode;
    }
    if (this.mode === 'multiplayer' && this.netClient) {
      if (enabled !== this.localSpectating) {
        this.netClient.sendSpectateToggle(enabled);
      }
      if (enabled) {
        if (this.player.vehicleId != null) this.netClient.sendVehicleInteract();
        if (this.terminalMenuOpen) this.closeTerminalMenu();
        if (this.vehiclePadMenuOpen) this.closeVehiclePadMenu();
        this.world.setViewmodelVisible(false);
        this.ensureSpectatorTarget();
      }
      return;
    }
    if (enabled === this.localSpectating) {
      if (enabled && camMode === 'freecam') {
        const ref = this.spectatorTargetId ? this.findActorById(this.spectatorTargetId) : null;
        if (ref) {
          this.freeCamPos.x = ref.pos.x;
          this.freeCamPos.y = Math.max(this.activeMap.getHeight(ref.pos.x, ref.pos.z) + 12, ref.pos.y + 12);
          this.freeCamPos.z = ref.pos.z;
          this.freeCamYaw = ref.yaw;
        }
      }
      return;
    }
    this.localSpectating = enabled;
    this.world.setViewmodelVisible(!enabled);
    if (enabled) {
      if (this.player.vehicleId != null) this.sim.interactVehicle(this.player.id);
      if (this.vehiclePadMenuOpen) this.closeVehiclePadMenu();
      const prevPos = { ...this.player.pos };
      const prevYaw = this.player.yaw;
      this.offlineSpectatorSavedTeam = this.player.team;
      this.resetScopeZoom();
      if (this.terminalMenuOpen) this.closeTerminalMenu();
      this.commandCircuitOpen = false;
      this.killcamTimer = 0;
      this.killcamKillerId = null;
      this.sim.removeHumanPlayer(this.player.id);
      this.localPlayerId = '__spectator__';
      this.player = this.createActorShellFromRoster({
        slotId: -1,
        actorId: '__spectator__',
        name: 'Spectator',
        team: this.offlineSpectatorSavedTeam,
        controller: 'human',
        role: 'capper',
      });
      this.player.alive = false;
      this.actors = this.sim.actors;
      this.ensureSpectatorTarget();
      if (this.spectatorCamMode === 'freecam') {
        this.freeCamPos.x = prevPos.x;
        this.freeCamPos.y = Math.max(this.activeMap.getHeight(prevPos.x, prevPos.z) + 12, prevPos.y + 12);
        this.freeCamPos.z = prevPos.z;
        this.freeCamYaw = prevYaw;
      }
      this.bannerText = 'SPECTATOR MODE ENABLED';
      this.bannerTimer = 1.8;
    } else {
      this.localPlayerId = 'player';
      this.player = this.sim.addHumanPlayer('player', 'You', this.offlineSpectatorSavedTeam);
      this.player.isPlayer = true;
      this.player.voicePersona = this.localVoicePersona;
      this.actors = this.sim.actors;
      this.voice.setLocalTeam(this.player.team);
      this.world?.setViewmodelTeamAndClass(this.player.team, this.player.armorClass);
      this.bannerText = 'REJOINED MATCH';
      this.bannerTimer = 1.6;
    }
  }

  private ensureSpectatorTarget(): void {
    const cur = this.spectatorTargetId ? this.findActorById(this.spectatorTargetId) : null;
    if (cur && cur.alive && cur.id !== this.localPlayerId) return;
    const candidate =
      this.actors.find((a) => a.alive && a.id !== this.localPlayerId) ??
      this.actors.find((a) => a.alive) ??
      this.actors[0] ??
      null;
    this.spectatorTargetId = candidate ? candidate.id : null;
  }

  private cycleSpectatorTarget(delta: 1 | -1): void {
    const alive = this.actors.filter((a) => a.alive && (!this.localSpectating || a.id !== this.localPlayerId));
    if (alive.length === 0) return;
    const idx = alive.findIndex((a) => a.id === this.spectatorTargetId);
    const next = idx === -1 ? 0 : (idx + delta + alive.length) % alive.length;
    this.spectatorTargetId = alive[next].id;
    this.spectatorCamMode = 'follow';
  }

  private focusSpectatorOnFlagCarrier(): void {
    if (this.activeSettings.mode === 'rabbit' && this.modeState.rabbitCarrierId) {
      this.spectatorTargetId = this.modeState.rabbitCarrierId;
      this.spectatorCamMode = 'follow';
      return;
    }
    const ctCarrier = this.ctf.flags.crimson_talon.carrierId;
    const asCarrier = this.ctf.flags.azure_spire.carrierId;
    const targetId = ctCarrier ?? asCarrier;
    if (targetId) {
      this.spectatorTargetId = targetId;
      this.spectatorCamMode = 'follow';
    }
  }

  private openChat(scope: 'all' | 'team'): void {
    if (this.paused || this.matchOver || this.terminalMenuOpen || this.commandCircuitOpen) return;
    this.chatOpen = true;
    this.chatScope = scope;
    this.voiceChat.forceReleasePtt();
    this.keys.clear();
    this.mouseLeft = false;
    this.mouseRight = false;
    this.exitPointerLockSafe();
    this.hud.focusChatInput(scope);
  }

  private closeChat(): void {
    if (!this.chatOpen) return;
    this.chatOpen = false;
    this.keys.clear();
    this.hud.blurChatInput();
    if (!this.paused && !this.matchOver && !this.touchControlsActive) {
      this.requestPointerLockSafe();
    }
  }

  private pushChatMessage(
    senderId: string,
    senderName: string,
    senderTeam: Team | 'spectator',
    scope: 'all' | 'team',
    rawText: string
  ): void {
    const text = sanitizeChatText(rawText);
    if (!text) return;
    this.chatMessages.push({
      id: this.nextChatId++,
      senderId,
      senderName,
      senderTeam,
      scope,
      text,
      timeLeft: 8.0,
    });
    if (this.chatMessages.length > 16) {
      this.chatMessages.shift();
    }
  }

  private submitChat(rawText: string): void {
    const text = sanitizeChatText(rawText);
    this.closeChat();
    if (!text) return;
    if (this.mode === 'multiplayer' && this.netClient) {
      this.netClient.sendChat(this.chatScope, text);
    } else {
      this.pushChatMessage(
        this.localPlayerId || 'player',
        this.localSpectating ? 'Spectator' : this.player.name,
        this.localSpectating ? 'spectator' : this.player.team,
        this.chatScope,
        text
      );
    }
  }

  private formatMatchEndTitle(payload: MatchSummaryPayload, fallbackWinner: Team | 'draw'): string {
    if (payload.winnerActorName) {
      return this.activeSettings.mode === 'time_trial'
        ? `COURSE COMPLETE — ${payload.timeTrial?.medal.toUpperCase() ?? 'FINISH'}`
        : `${payload.winnerActorName.toUpperCase()} WINS!`;
    }
    const w = payload.winnerTeam ?? fallbackWinner;
    return w === 'draw' ? 'MATCH DRAW' : `${this.activeMap.bases[w].name.toUpperCase()} VICTORY`;
  }

  getMatchSummary(): MatchSummaryPayload {
    if (this.lastMatchSummary) return this.lastMatchSummary;
    if (this.mode === 'offline') {
      return this.sim.getMatchSummary(this.loadTimeTrialBest(this.activeMap.id));
    }
    return buildMatchSummary({
      map: this.activeMap,
      mode: this.activeSettings.mode,
      actors: this.actors,
      score: this.ctf.score,
      winnerTeam: this.ctf.winner,
      winnerActorId: this.modeState.winnerActorId,
      winnerActorName: this.modeState.winnerActorName,
      durationSec: Math.max(0, this.activeSettings.timeLimitSec - this.ctf.matchTimeRemaining),
      timeTrial: this.modeState.timeTrial,
      personalBestSec: this.loadTimeTrialBest(this.activeMap.id),
    });
  }

  private installV13DebugApi(): void {
    if (typeof window === 'undefined') return;
    (window as unknown as Record<string, unknown>).__starcrestDebug = {
      setMap: (mapId: MapId) => {
        this.startOffline({ ...this.activeSettings, mapId });
        return { mapId: this.activeMap.id, name: this.activeMap.name };
      },
      previewLobbyMap: (mapId: MapId) => {
        this.previewLobbyMap(mapId);
        return { mapId: this.activeMap.id, name: this.activeMap.name };
      },
      triggerWeaponInspect: () => {
        this.world.triggerWeaponInspect();
        return { inspecting: this.world.isInspectingWeapon() };
      },
      isInspectingWeapon: () => this.world.isInspectingWeapon(),
      returnToLobby: (mapId?: MapId) => {
        this.returnToLobby(mapId);
        return { running: this.running, mapId: this.activeMap.id };
      },
      isRunning: () => this.running,
      setMode: (mode: GameModeId, extra?: Partial<MatchSettings>) => {
        this.startOffline({ ...this.activeSettings, ...extra, mode });
        return { mode: this.activeSettings.mode, mapId: this.activeMap.id };
      },
      setSpectator: (enabled: boolean, camMode?: SpectatorCameraMode) => {
        this.setSpectatorMode(enabled, camMode);
        return { spectating: this.localSpectating, camMode: this.spectatorCamMode, targetId: this.spectatorTargetId };
      },
      setFreeCam: (x: number, y: number, z: number, targetX?: number, targetY?: number, targetZ?: number) => {
        this.setSpectatorMode(true, 'freecam');
        this.freeCamPos.x = x;
        this.freeCamPos.y = y;
        this.freeCamPos.z = z;
        if (targetX !== undefined && targetY !== undefined && targetZ !== undefined) {
          const dx = targetX - x;
          const dy = targetY - y;
          const dz = targetZ - z;
          this.freeCamYaw = Math.atan2(-dx, -dz);
          this.freeCamPitch = Math.atan2(dy, Math.hypot(dx, dz));
        }
        return { pos: { ...this.freeCamPos }, yaw: this.freeCamYaw, pitch: this.freeCamPitch };
      },
      getModeState: () => ({
        settings: this.getMatchSettings(),
        mapId: this.activeMap.id,
        modeState: this.modeState,
        score: this.ctf.score,
        spectating: this.localSpectating,
        visorEnabled: this.visorEnabled,
      }),
      getKeybinds: () => this.getKeybinds(),
      setKeybinds: (binds: KeybindMap) => this.setKeybinds(binds),
      setVisorEnabled: (enabled: boolean) => this.setVisorEnabled(enabled),
      sendTestChat: (text: string, scope: 'all' | 'team' = 'all') => {
        if (this.mode === 'multiplayer' && this.netClient) {
          this.netClient.sendChat(scope, text);
        } else {
          this.pushChatMessage(this.localPlayerId || 'player', this.player.name, this.player.team, scope, text);
        }
      },
      getMatchSummary: () => this.getMatchSummary(),
      getRenderStats: () => this.world.getLiveRenderStats(),
      triggerKillcamTest: () => {
        const killer = this.actors.find((a) => a.alive && a.id !== this.localPlayerId);
        if (!killer) return false;
        this.player.alive = false;
        this.player.respawnTimer = 3.0;
        this.killcamTimer = 2.5;
        this.killcamKillerId = killer.id;
        this.killcamWeapon = 'discus';
        this.killcamDistM = Math.round(Math.hypot(killer.pos.x - this.player.pos.x, killer.pos.z - this.player.pos.z));
        return true;
      },
      teleportLocal: (x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) => {
        this.player.pos.x = x;
        this.player.pos.y = y;
        this.player.pos.z = z;
        this.player.vel.x = vx;
        this.player.vel.y = vy;
        this.player.vel.z = vz;
        this.player.skiing = Math.hypot(vx, vz) > 25;
      },
      spawnVehicle: (kind: VehicleKind) => this.spawnVehicleAction(kind),
      interact: () => this.handleInteract(),
      flipOutpost: () => {
        if (this.mode === 'offline') {
          const sw = this.baseSystems.midfieldOutpost.switchPos;
          this.player.pos.x = sw.x;
          this.player.pos.y = sw.y - 1.1;
          this.player.pos.z = sw.z;
          const ok = this.sim.interactOutpost(this.player.id);
          this.handleSimEvents(this.sim.drainPendingEvents(), false);
          return ok;
        }
        this.netClient?.sendOutpostInteract();
        return true;
      },
      getVehicles: () => this.vehicles.map((v) => ({ id: v.id, kind: v.kind, team: v.team, pos: { ...v.pos }, vel: { ...v.vel }, health: v.health, energy: v.energy, pilotId: v.pilotId, passengerIds: [...v.passengerIds] })),
      getVehiclePadPos: (team?: Team) => ({ ...this.baseSystems.teams[team ?? this.player.team].vehiclePad.pos }),
      equipPack: (pack: PackId, active = false) => {
        if (this.mode === 'offline') {
          this.player.pack = pack;
          this.player.packActive = active;
          return true;
        }
        return false;
      },
      getOutpost: () => ({ owner: this.baseSystems.midfieldOutpost.owner, turretOnline: this.baseSystems.midfieldOutpost.turret.online, turretHp: this.baseSystems.midfieldOutpost.turret.health, switchPos: { ...this.baseSystems.midfieldOutpost.switchPos } }),
      getRagdollState: (actorId?: string) => this.world.getActorRagdollDebug(actorId ?? this.localPlayerId),
      triggerRagdollDeathTest: (vx = 60, vy = 8, vz = 0) => {
        const killer = this.actors.find((a) => a.alive && a.id !== this.localPlayerId);
        if (this.player.vehicleId != null) {
          this.sim.interactVehicle(this.player.id);
          this.player.vehicleId = null;
          this.player.vehicleSeat = undefined;
        }
        this.player.vel.x = vx;
        this.player.vel.y = vy;
        this.player.vel.z = vz;
        this.player.alive = false;
        this.player.health = 0;
        this.player.respawnTimer = 4.0;
        this.killcamTimer = 2.5;
        this.killcamKillerId = killer ? killer.id : null;
        this.killcamWeapon = 'discus';
        this.killcamDistM = killer ? Math.round(Math.hypot(killer.pos.x - this.player.pos.x, killer.pos.z - this.player.pos.z)) : 40;
        return true;
      },
      forceMatchEnd: () => {
        const summary = this.getMatchSummary();
        this.lastMatchSummary = summary;
        this.matchOver = true;
        this.paused = true;
        this.callbacks.onMatchEnd(
          `${this.activeMap.bases.crimson_talon.name.toUpperCase()} VICTORY`,
          `${MODE_META[this.activeSettings.mode].name} on ${this.activeMap.name}`,
          undefined,
          summary
        );
        return summary;
      },
    };
  }

  getMode(): 'offline' | 'multiplayer' {
    return this.mode;
  }

  getRoomInfo(): RoomSummary | null {
    return this.roomInfo;
  }

  getTelemetryReport(): TelemetrySessionReport {
    this.telemetry.setMatchState(
      this.player.team,
      this.ctf.score.crimson_talon,
      this.ctf.score.azure_spire,
      this.ctf.winner
    );
    return this.telemetry.buildReport();
  }

  flushTelemetry(useBeacon = false): TelemetrySessionReport {
    const report = this.getTelemetryReport();
    if (report.gameplay.durationSec >= 1.0) {
      saveTelemetryReport(report);
      submitTelemetryReport(report, '/api/telemetry', useBeacon);
    }
    return report;
  }

  exportTelemetry(): string {
    return exportTelemetryJson(this.getTelemetryReport());
  }

  clearTelemetry(): void {
    clearTelemetryHistory();
  }

  private getNetDebugTelemetry(): NetDebugTelemetry {
    const humanCount =
      this.mode === 'multiplayer'
        ? this.actors.filter((a) => a.controller === 'human').length
        : 1;
    return {
      netMode: this.mode,
      netState: this.mode === 'multiplayer' ? this.netState : 'disconnected',
      roomCode: this.roomInfo?.code ?? '',
      pingMs: this.netClient ? this.netClient.getPingMs() : 0,
      botBackfill: this.roomInfo ? this.roomInfo.botBackfill : true,
      humanCount,
      ackSeq: this.predictor.lastAckSeq,
      interpDelayMs: Math.round(this.interpolator.getDelayMs()),
      reconcileErrorM: Number(this.predictor.lastReconcileErrorM.toFixed(4)),
    };
  }

  private handleDebugTriggerTestFx(kind: TestFxKind): void {
    this.world.camera.getWorldDirection(this.tmpCamFwd);
    const camPos = this.world.camera.position;
    if (kind === 'discus_blast' || kind === 'grenade_blast') {
      const dist = kind === 'grenade_blast' ? 18 : 16;
      const x = camPos.x + this.tmpCamFwd.x * dist;
      const z = camPos.z + this.tmpCamFwd.z * dist;
      const y = this.activeMap.getHeight(x, z) + 0.15;
      const pos: Vec3 = { x, y, z };
      const weapon: WeaponId = kind === 'grenade_blast' ? 'grenade' : 'discus';
      const surface = getSurfaceType(pos, this.world.colliders);
      this.world.spawnExplosion(
        pos,
        weapon === 'grenade' ? 9.5 : 8.5,
        weapon,
        { x: 0, y: 1, z: 0 },
        surface
      );
      this.world.vfx.addTrauma(weapon === 'grenade' ? 0.55 : 0.38);
      this.sound.playExplosion(pos, this.player.pos, weapon === 'grenade' ? 'grenade' : 'discus');
    } else if (kind === 'voice_comm') {
      const speaker =
        this.actors.find((a) => a.id !== this.localPlayerId && a.alive) ?? this.player;
      const isLocal = speaker.id === this.localPlayerId;
      this.triggerVoice({
          actorId: speaker.id,
          actorName: speaker.name,
          team: speaker.team,
          role: isLocal ? 'player' : speaker.role,
          category: 'flag_grab',
          pos: speaker.pos,
          isPlayer: isLocal,
          voicePersona: isLocal ? this.localVoicePersona : resolveActorVoicePersona(speaker),
        });
    } else if (kind === 'chaingun_fire') {
      this.player.weapon = 'chaingun';
      this.player.chaingunSpin = WEAPONS.chaingun.spinUp;
      for (let k = 0; k < 7; k++) {
        this.world.spawnMuzzleFlashForPlayer('chaingun');
      }
      this.world.triggerWeaponRecoil(0.04, 'chaingun');
    } else if (kind === 'skyshot') {
      this.hitmarkerTimer = 0.45;
      this.hitmarkerAirshot = true;
      this.killConfirmTimer = 0.45;
      this.accolade = {
        label: 'BLUE PLATE SPECIAL!',
        subtext: '92m • 61 m/s',
        tier: 'blue_plate',
        timeLeft: 2.4,
      };
      this.sound.playAirshotChime(true);
      this.sound.playKillConfirm();
    } else if (kind === 'damage_left') {
      this.damageIndicatorAngle = -Math.PI / 2;
      this.damageIndicatorTimer = 0.85;
      this.world.vfx.addTrauma(0.36);
      this.sound.playDamageTaken(40);
    }
    this.world.updateVfx(1 / 60);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
  }

  setVoicePersona(persona: VoicePersona): void {
    const clean = sanitizeVoicePersona(persona);
    this.localVoicePersona = clean;
    if (this.player && this.player.id === this.localPlayerId) {
      this.player.voicePersona = clean;
    }
    if (this.mode === 'offline') {
      this.sim.setActorVoicePersona(this.localPlayerId, clean);
    } else if (this.netClient) {
      this.netClient.setVoicePersona(clean);
    }
  }

  getVoicePersona(): VoicePersona {
    return this.localVoicePersona;
  }

  previewVoicePersona(persona: VoicePersona, kind: 'callout' | 'scream' = 'callout'): Promise<boolean> {
    return this.voice.previewPersona(persona, kind);
  }

  private triggerActorDeathScream(victim: ActorState | undefined, pos: Vec3, isLocal: boolean): void {
    const persona = isLocal ? this.localVoicePersona : resolveActorVoicePersona(victim);
    const actorId = victim?.id ?? (isLocal ? this.localPlayerId : 'unknown');
    this.voice.triggerDeathScream(
      {
        actorId,
        persona,
        pos,
        vel: victim?.vel,
        isLocal,
      },
      this.player.pos
    );
  }

  private triggerVoice(req: VoiceRequest): boolean {
    const res = this.voice.trigger({ ...req, localTeam: this.player.team }, this.player.pos);
    this.telemetry.recordVoice(res !== null);
    return res !== null;
  }

  selectPlayerLoadout(armorClass: ArmorClassId, pack: PackId, weapons?: WeaponId[]): void {
    const prevClass = this.player.armorClass;
    const prevPack = this.player.pack;
    const sanitized = sanitizeLoadoutWeapons(armorClass, weapons, pack);
    if (this.mode === 'offline') {
      const res = this.sim.selectLoadout(this.player.id, armorClass, pack, sanitized);
      if (!res.ok) {
        this.bannerText = (res.reason ?? 'Cannot change loadout here.').toUpperCase();
        this.bannerTimer = 2.4;
        this.sound.playDryFire();
        this.closeTerminalMenu();
        return;
      }
      if (prevClass !== armorClass) {
        this.telemetry.recordClassSwitch();
      }
      this.sound.playPackCue('terminal');
      this.pushFeed(
        `Loadout Equipped: ${ARMOR_CLASSES[armorClass].name} + ${PACKS[pack].name}`,
        'alert'
      );
      this.closeTerminalMenu();
      return;
    }

    if (this.netClient) {
      const prevWeaponsKey = this.player.loadoutSlots.join(',');
      this.pendingMpLoadout = {
        armorClass,
        pack,
        weaponsKey: sanitized.join(','),
        prevClass,
        prevPack,
        prevWeaponsKey,
        sentAtMs: performance.now(),
      };
      this.netClient.sendSelectLoadout(armorClass, pack, sanitized);
    }
    this.closeTerminalMenu();
  }

  private closeCommandCircuit(): void {
    if (!this.commandCircuitOpen) return;
    this.commandCircuitOpen = false;
    this.refreshTouchControlsMode();
    if (!this.paused && !this.matchOver && !this.terminalMenuOpen) {
      this.requestPointerLockSafe();
    }
  }

  private seedAimFromTurret(turretId: string): void {
    const sys = this.baseSystems.teams[this.player.team];
    for (let i = 0; i < sys.turrets.length; i++) {
      const t = sys.turrets[i];
      if (t.id === turretId) {
        this.player.yaw = t.yaw;
        this.player.pitch = clamp(t.pitch, -0.85, 1.1);
        return;
      }
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (d.active && d.kind === 'turret' && d.id === turretId) {
        this.player.yaw = d.yaw;
        this.player.pitch = clamp(d.pitch, -0.85, 1.1);
        return;
      }
    }
  }

  private controlTurret(turretId: string | null): void {
    this.resetScopeZoom();
    if (this.mode === 'offline') {
      const ok = this.sim.setTurretControl(this.player.id, turretId);
      if (!ok && turretId !== null) {
        this.bannerText = 'TURRET UNAVAILABLE OR PILOTED';
        this.bannerTimer = 2.0;
        this.sound.playDryFire();
        return;
      }
      if (turretId !== null) {
        this.seedAimFromTurret(turretId);
        this.sound.playTacticalCue('turret_link', undefined, true);
        this.closeCommandCircuit();
      }
    } else if (this.netClient) {
      if (turretId !== null) {
        this.seedAimFromTurret(turretId);
      }
      this.netClient.sendTurretControl(turretId);
      if (turretId !== null) {
        this.sound.playTacticalCue('turret_link', undefined, true);
        this.closeCommandCircuit();
      }
    }
  }

  private issueTeamOrder(kind: TeamOrderKind | null, waypoint?: Vec3 | null): void {
    if (this.mode === 'offline') {
      this.sim.issueTeamOrder(this.player.id, kind, waypoint ?? null);
      this.teamOrders = this.sim.teamOrders;
      this.handleSimEvents(this.sim.drainPendingEvents(), false);
    } else if (this.netClient) {
      this.netClient.sendTeamOrder(kind, waypoint ?? null);
    }
  }

  private fireQuickComm(commKey: QuickCommKey): void {
    this.commsOpen = false;
    this.vgsBranch = '';
    this.sound.unlock();
    this.voice.ensureLoaded();
    if (this.mode === 'multiplayer' && this.netClient) {
      this.netClient.sendQuickComm(commKey);
    } else {
      const ev = this.sim.queueQuickComm(this.player.id, commKey);
      if (ev) {
        this.teamOrders = this.sim.teamOrders;
        this.handleSimEvents(this.sim.drainPendingEvents(), false);
      } else {
        const entry = QUICK_COMMS[commKey];
        this.pushFeed(`[COMMS] ${this.player.name}: "${entry.text}"`, 'comms');
        this.triggerVoice({
          actorId: this.player.id,
          actorName: this.player.name,
          team: this.player.team,
          role: 'player',
          category: 'quick_comms',
          pos: this.player.pos,
          isPlayer: true,
          preferredLineId: entry.lineId,
          voicePersona: this.localVoicePersona,
        });
      }
    }
  }

  private confirmPendingMpLoadout(armorClass: ArmorClassId, pack: PackId): void {
    const pending = this.pendingMpLoadout;
    if (!pending) return;
    if (pending.armorClass !== armorClass || pending.pack !== pack) return;
    this.pendingMpLoadout = null;
    if (pending.prevClass !== armorClass) {
      this.telemetry.recordClassSwitch();
    }
    this.sound.playPackCue('terminal');
    this.pushFeed(
      `Loadout Equipped: ${ARMOR_CLASSES[armorClass].name} + ${PACKS[pack].name}`,
      'alert'
    );
  }

  private closeTerminalMenu(): void {
    if (!this.terminalMenuOpen) return;
    this.terminalMenuOpen = false;
    this.refreshTouchControlsMode();
    if (!this.paused && !this.matchOver) {
      this.requestPointerLockSafe();
    }
  }

  private clearHudTransientState(): void {
    this.feed = [];
    this.hitmarkerTimer = 0;
    this.hitmarkerAirshot = false;
    this.killConfirmTimer = 0;
    this.damageIndicatorTimer = 0;
    this.damageIndicatorAngle = 0;
    this.bannerTimer = 0;
    this.bannerText = '';
    this.accolade = null;
    this.repairBeamActiveTimer = 0;
    this.repairBeamIsLocal = false;
    this.sound.updateRepairBeamAudio(false);
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.jumpTapQueued = false;
    this.packToggleQueued = false;
    this.throwGrenadeQueued = false;
    this.passFlagQueued = false;
    this.zoomLevel = 1;
    this.world.setZoomLevel(1);
    this.world.cancelWeaponInspect();
    this.terminalMenuOpen = false;
    this.pendingMpLoadout = null;
    this.lastSyncedTacticalRefs = {};
    this.deployables = [];
    syncDeployableColliders(this.world.colliders, this.world.staticColliderBoxCount, this.deployables);
    this.speedDemonAwarded = false;
    this.baseAttackCheckAccum = 0;
    this.accumulator = 0;
    this.footstepDist = 0;
    this.dryFireTimer = 0;
    this.playerHealing = false;
    this.missileLockWarning = false;
    this.missileLockWarnCooldown = 0;
    this.forceFieldPassCooldown = 0;
    this.prevLocalForceFieldPos = null;
    this.combatStreaks.reset();
    this.matchClockSec = 0;
    this.lastSkiTrackPosByActor.clear();
    this.world.vfx.clearAll();
    this.voice.reset();
  }

  private resetOfflineMatchState(settingsOverride?: Partial<MatchSettings>): void {
    if (settingsOverride) {
      this.activeSettings = sanitizeMatchSettings({ ...this.activeSettings, ...settingsOverride });
    }
    const nextMap = getMapDefinition(this.activeSettings.mapId);
    this.applyActiveMap(nextMap);

    this.mode = 'offline';
    this.roomInfo = null;
    this.netState = 'disconnected';
    this.netDisconnectReason = '';
    this.matchOver = false;
    this.mpMatchEndNotified = false;
    this.lastMpRematchSec = -1;
    this.lastMatchSummary = null;
    this.lastSplitDeltaSec = null;
    this.resetTimeTrialGhostState();
    this.localSpectating = false;
    this.world.setViewmodelVisible(true);
    this.killcamTimer = 0;
    this.killcamKillerId = null;
    this.chatOpen = false;
    this.localPlayerId = 'player';
    this.localSlotId = -1;
    this.offlineCmdSeq = 1;
    this.world.clearActors();

    this.sim = new MatchSimulation({
      seed: 1337,
      mapId: this.activeSettings.mapId,
      mode: this.activeSettings.mode,
      teamSize: this.activeSettings.teamSize,
      botDifficulty: this.activeSettings.botDifficulty,
      scoreLimit: this.activeSettings.scoreLimit,
      timeLimitSec: this.activeSettings.timeLimitSec,
      friendlyFire: this.activeSettings.friendlyFire,
      botBackfill: MODE_META[this.activeSettings.mode].allowsBots,
    });
    this.player = this.sim.addHumanPlayer('player', 'You', 'crimson_talon');
    this.player.isPlayer = true;
    this.player.voicePersona = this.localVoicePersona;
    this.sim.drainPendingEvents();

    this.world.clearVehicles();
    this.actors = this.sim.actors;
    this.vehicles = this.sim.vehicles;
    this.projectiles = this.sim.projectiles;
    this.vehiclePadMenuOpen = false;
    this.ctf = this.sim.ctf;
    this.baseSystems = this.sim.baseSystems;
    this.modeState = this.sim.modeState;
    this.voice.setLocalTeam(this.player.team);
      this.world?.setViewmodelTeamAndClass(this.player.team, this.player.armorClass);

    this.telemetry.reset({
      mode: this.mode,
      mapName: this.activeMap.name,
      mapSize: this.activeMap.size,
      team: this.player.team,
      quality: this.world.getLiveRenderStats().quality,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
      gpuRenderer: this.world.getGpuRendererName(),
    });
    this.clearHudTransientState();
    this.prevYaw = this.player.yaw;
    const meta = MODE_META[this.activeSettings.mode];
    const ffTag = this.activeSettings.friendlyFire ? ' • FRIENDLY FIRE ON' : '';
    this.pushFeed(`${meta.name} on ${this.activeMap.name}${ffTag}`, 'alert');
  }

  private createActorShellFromRoster(entry: RosterEntry): ActorState {
    const sp = this.activeMap.bases[entry.team].spawns[0];
    const gy = this.activeMap.getHeight(sp.x, sp.z);
    return {
      id: entry.actorId,
      name: entry.name,
      team: entry.team,
      controller: entry.controller,
      isPlayer: entry.actorId === this.localPlayerId,
      role: entry.role,
      voicePersona: entry.voicePersona,
      pos: { x: sp.x, y: Math.max(sp.y, gy), z: sp.z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: entry.team === 'crimson_talon' ? 0 : Math.PI,
      pitch: -0.05,
      grounded: true,
      skiing: false,
      jetting: false,
      jumpBufferTimer: 0,
      coyoteTimer: 0,
      skiPulseTimer: 0,
      skiChainTimer: 0,
      skiChain: 0,
      armorClass: entry.armorClass ?? 'medium',
      pack: entry.pack ?? 'shield',
      packActive: false,
      packCooldown: 0,
      maxEnergy: getActorMaxEnergy(entry.armorClass ?? 'medium', entry.pack ?? 'shield'),
      beltGrenades: getActorMaxBeltGrenades(entry.armorClass ?? 'medium', entry.pack ?? 'shield'),
      beltGrenadeCooldown: 0,
      repairKits: REPAIR_KIT.MAX_KITS,
      repairKitTimer: 0,
      mines: getActorMaxMines(entry.pack ?? 'shield'),
      mineCooldown: 0,
      beacons: 3,
      beaconCooldown: 0,
      controlledTurretId: null,
      loadoutSlots: sanitizeLoadoutWeapons(entry.armorClass ?? 'medium', entry.loadoutSlots, entry.pack ?? 'shield'),
      energy: getActorMaxEnergy(entry.armorClass ?? 'medium', entry.pack ?? 'shield'),
      jetRechargeTimer: 0,
      health: ARMOR_CLASSES[entry.armorClass ?? 'medium'].maxHealth,
      maxHealth: ARMOR_CLASSES[entry.armorClass ?? 'medium'].maxHealth,
      alive: true,
      respawnTimer: 0,
      weapon: ARMOR_CLASSES[entry.armorClass ?? 'medium'].defaultWeapons[0],
      weaponCooldown: 0,
      chaingunSpin: 0,
      chaingunBloom: 0,
      ammo: createDefaultAmmo(),
      kills: 0,
      deaths: 0,
      caps: 0,
      outOfBounds: false,
      botTimer: 0,
      botWaypointIndex: 0,
    };
  }

  private applyRoster(roster: RosterEntry[], room?: RoomSummary, members?: RoomMemberInfo[]): void {
    if (room) {
      this.roomInfo = room;
    }
    if (members) {
      this.roomMembers = members;
      const myCid = this.netClient?.getClientId();
      if (myCid) {
        const me = members.find((m) => m.clientId === myCid);
        if (me) {
          this.roomAdminRole = me.adminRole;
        }
      }
      this.callbacks.onRoomAdminChange?.(this.roomAdminRole, this.roomMembers);
    }
    this.rosterBySlot.clear();
    this.adminRoleByActorId.clear();
    const activeIds = new Set<string>();

    for (let i = 0; i < roster.length; i++) {
      const r = roster[i];
      this.rosterBySlot.set(r.slotId, r);
      if (r.adminRole) {
        this.adminRoleByActorId.set(r.actorId, r.adminRole);
      }
      activeIds.add(r.actorId);
      if (r.actorId === this.localPlayerId) {
        this.localSlotId = r.slotId;
      }
      const existing = this.actorPool.get(r.actorId);
      if (existing) {
        existing.name = r.name;
        existing.team = r.team;
        existing.controller = r.controller;
        existing.role = r.role;
        existing.voicePersona = r.voicePersona;
        existing.isPlayer = r.actorId === this.localPlayerId;
        if (r.score !== undefined) existing.score = r.score;
        if (r.flagCaps !== undefined) existing.flagCaps = r.flagCaps;
        if (r.flagReturns !== undefined) existing.flagReturns = r.flagReturns;
        if (r.bluePlates !== undefined) existing.bluePlates = r.bluePlates;
        if (r.midairHits !== undefined) existing.midairHits = r.midairHits;
        if (r.genKills !== undefined) existing.genKills = r.genKills;
        if (r.topSpeedMs !== undefined) existing.topSpeedMs = r.topSpeedMs;
      } else {
        this.actorPool.set(r.actorId, this.createActorShellFromRoster(r));
      }
    }

    for (const id of this.actorPool.keys()) {
      if (!activeIds.has(id)) {
        this.actorPool.delete(id);
        this.pingByActorId.delete(id);
      }
    }

    const local = this.actorPool.get(this.localPlayerId);
    if (local) {
      if (!local.voicePersona) local.voicePersona = this.localVoicePersona;
      this.player = local;
      this.voice.setLocalTeam(this.player.team);
      this.world?.setViewmodelTeamAndClass(this.player.team, this.player.armorClass);
      const localRoster = roster.find((r) => r.actorId === this.localPlayerId);
      if (localRoster?.armorClass && localRoster?.pack) {
        this.confirmPendingMpLoadout(localRoster.armorClass, localRoster.pack);
      }
    }
    this.actors = Array.from(this.actorPool.values());
  }

  startOffline(settings?: Partial<MatchSettings>): void {
    if (this.mode === 'multiplayer') {
      this.detachNetClient(true);
    }
    this.voiceChat.leaveRoom();
    this.resetOfflineMatchState(settings);
    this.start();
  }

  startMultiplayer(netClient: NetClient, joined: RoomJoinedPayload): void {
    this.detachNetClient(false);
    this.mode = 'multiplayer';
    this.netClient = netClient;
    this.netState = netClient.getState();
    this.netDisconnectReason = '';
    this.roomInfo = joined.room;
    this.activeSettings = sanitizeMatchSettings(
      joined.settings ?? {
        mapId: joined.room.mapId,
        mode: joined.room.mode,
        botDifficulty: joined.room.botDifficulty,
        scoreLimit: joined.room.scoreLimit,
        timeLimitSec: joined.room.timeLimitSec,
        friendlyFire: joined.room.friendlyFire,
      }
    );
    this.applyActiveMap(getMapDefinition(this.activeSettings.mapId));

    this.localSpectating = Boolean(joined.isSpectator || !joined.localActorId);
    this.localPlayerId = joined.localActorId ?? '__spectator__';
    this.localSlotId = joined.localSlotId;
    this.world.setViewmodelVisible(!this.localSpectating);
    this.matchOver = false;
    this.mpMatchEndNotified = false;
    this.lastMpRematchSec = -1;
    this.lastMatchSummary = null;
    this.killcamTimer = 0;
    this.killcamKillerId = null;
    this.chatOpen = false;
    this.lastServerTick = 0;

    this.voice.reset();
    this.predictor.reset();
    this.interpolator.reset();
    this.actorPool.clear();
    this.pingByActorId.clear();
    this.world.clearActors();
    this.world.clearVehicles();
    this.vehicles = [];
    this.vehiclePadMenuOpen = false;
    this.ctf = createCtfState(this.activeMap, this.activeSettings.timeLimitSec);
    this.baseSystems = createBaseSystemsState(this.activeMap);
    this.modeState = createModeRuntimeState(this.activeSettings.mode, this.activeMap);
    this.projectiles = [];

    this.roomAdminRole = joined.adminRole ?? null;
    this.roomMembers = joined.members ?? [];
    this.applyRoster(joined.roster, joined.room, joined.members);
    if (this.localSpectating) {
      this.player = this.createActorShellFromRoster({
        slotId: -1,
        actorId: '__spectator__',
        name: 'Spectator',
        team: 'crimson_talon',
        controller: 'human',
        role: 'capper',
      });
      this.player.alive = false;
      this.ensureSpectatorTarget();
    } else if (!this.player) {
      this.player = this.createActorShellFromRoster({
        slotId: joined.localSlotId,
        actorId: this.localPlayerId,
        name: 'Pilot',
        team: 'crimson_talon',
        controller: 'human',
        role: 'capper',
      });
      this.actorPool.set(this.player.id, this.player);
      this.actors = [this.player];
    }

    this.telemetry.reset({
      mode: this.mode,
      mapName: this.activeMap.name,
      mapSize: this.activeMap.size,
      team: this.player.team,
      quality: this.world.getLiveRenderStats().quality,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
      gpuRenderer: this.world.getGpuRendererName(),
    });
    this.clearHudTransientState();
    this.prevYaw = this.player.yaw;

    // Enter voice room BEFORE binding netClient callbacks so pendingVoicePeers/pendingVoiceSignals flush cleanly
    this.voiceChat.enterRoom({
      localClientId: netClient.getClientId(),
      mode: this.activeSettings.mode,
      iceServers: netClient.getIceServers(),
      localCallsign: this.player.name,
      localActorId: this.localSpectating ? null : this.localPlayerId,
      localTeam: this.localSpectating ? 'spectator' : this.player.team,
      sendState: (s) => netClient.sendVoiceState(s),
      sendSignal: (targetClientId, signal) => netClient.sendVoiceSignal(targetClientId, signal),
      refreshIceServers: () => this.fetchFreshVoiceIceServers(),
    });

    netClient.setCallbacks({
      onStateChange: (state, reason) => {
        this.netState = state;
        this.netDisconnectReason = reason ?? '';
        this.callbacks.onNetStateChange?.(state, reason);
      },
      onSnapshot: (snap, recvTimeMs) => {
        this.handleServerSnapshot(snap, recvTimeMs);
      },
      onSimEvents: (events) => {
        this.handleSimEvents(events, true);
      },
      onRosterUpdate: (roster, room, members) => {
        this.applyRoster(roster, room, members);
      },
      onRoomUpdated: (room, restarted, settings) => {
        this.roomInfo = room;
        if (settings) {
          this.activeSettings = sanitizeMatchSettings(settings);
        }
        this.pushFeed(
          restarted
            ? `Room updated by admin — restarting on ${getMapDefinition(this.activeSettings.mapId).name} (${MODE_META[this.activeSettings.mode].shortName})`
            : `Room settings updated by admin (${room.name})`,
          'alert'
        );
        this.callbacks.onRoomUpdated?.(room, restarted, settings);
      },
      onRoomClosed: (code, reason) => {
        this.pushFeed(reason || `Room [${code}] closed by admin.`, 'alert');
        this.callbacks.onRoomClosed?.(code, reason);
      },
      onRoomAdminGrant: (_code, role) => {
        this.roomAdminRole = role;
        this.pushFeed('You have been granted Room Admin privileges.', 'alert');
        this.callbacks.onRoomAdminChange?.(this.roomAdminRole, this.roomMembers);
      },
      onRoomAdminRevoked: () => {
        this.roomAdminRole = null;
        this.pushFeed('Your Room Admin privileges were revoked.', 'alert');
        this.callbacks.onRoomAdminChange?.(this.roomAdminRole, this.roomMembers);
      },
      onChat: (msg) => {
        this.pushChatMessage(msg.senderId, msg.senderName, msg.senderTeam, msg.scope, msg.text);
      },
      onMatchSummary: (summary) => {
        this.lastMatchSummary = summary;
        if (this.matchOver) {
          const title = this.formatMatchEndTitle(summary, summary.winnerTeam ?? 'draw');
          const subtitle =
            this.lastMpRematchSec >= 0
              ? `${summary.modeName} on ${summary.mapName} — Rematch in ${this.lastMpRematchSec}s`
              : `${summary.modeName} • ${summary.mapName}`;
          this.callbacks.onMatchEnd(
            title,
            subtitle,
            this.lastMpRematchSec >= 0 ? this.lastMpRematchSec : undefined,
            summary,
            true
          );
        }
      },
      onMapVoteState: (vote) => {
        this.callbacks.onMapVoteState?.(vote);
      },
      onVoicePeers: (peers) => {
        this.voiceChat.updatePeers(peers);
      },
      onVoiceSignal: (fromClientId, signal) => {
        void this.voiceChat.handleSignal(fromClientId, signal);
      },
      onRejoined: (payload) => {
        const prevMapId = this.activeMap.id;
        const prevMode = this.activeSettings.mode;
        if (payload.settings) {
          this.activeSettings = sanitizeMatchSettings(payload.settings);
        }
        const nextMap = getMapDefinition(this.activeSettings.mapId);
        const arenaChanged = nextMap.id !== prevMapId || this.activeSettings.mode !== prevMode;
        if (nextMap.id !== prevMapId) {
          this.applyActiveMap(nextMap);
        }
        if (arenaChanged || this.matchOver) {
          this.ctf = createCtfState(this.activeMap, this.activeSettings.timeLimitSec);
          this.baseSystems = createBaseSystemsState(this.activeMap);
          this.modeState = createModeRuntimeState(this.activeSettings.mode, this.activeMap);
          this.vehicles = [];
          this.projectiles = [];
          this.world.clearVehicles();
          this.world.vfx.clearAll();
          this.resetScopeZoom();
          this.world.cancelWeaponInspect();
          this.clearHudTransientState();
          this.matchOver = false;
          this.mpMatchEndNotified = false;
          this.lastMpRematchSec = -1;
          this.lastMatchSummary = null;
          this.killcamTimer = 0;
          this.killcamKillerId = null;
          this.paused = false;
          this.lastServerTick = 0;
        }
        // Unconditionally flush tactical deployables & dynamic colliders on every rejoin/rematch
        // (even same-map/same-mode reconnects where arenaChanged === false && !this.matchOver).
        this.deployables = [];
        this.mines = [];
        this.beacons = [];
        this.droppedPacks = [];
        this.lastSyncedTacticalRefs = {};
        syncDeployableColliders(this.world.colliders, this.world.staticColliderBoxCount, this.deployables);
        this.world.syncTacticalObjects(
          this.mines,
          this.beacons,
          this.deployables,
          this.droppedPacks,
          this.paintedTargets,
          0
        );
        this.localSpectating = Boolean(payload.isSpectator || !payload.localActorId);
        this.localPlayerId = payload.localActorId ?? '__spectator__';
        this.localSlotId = payload.localSlotId;
        this.roomInfo = payload.room;
        this.world.setViewmodelVisible(!this.localSpectating);
        this.predictor.reset();
        this.interpolator.reset();
        this.actorPool.clear();
        this.world.clearActors();
        if (payload.adminRole !== undefined) {
          this.roomAdminRole = payload.adminRole;
        }
        this.applyRoster(payload.roster, payload.room, payload.members);
        if (this.localSpectating) {
          if (this.terminalMenuOpen) this.closeTerminalMenu();
          if (this.vehiclePadMenuOpen) this.closeVehiclePadMenu();
          this.player = this.createActorShellFromRoster({
            slotId: -1,
            actorId: '__spectator__',
            name: 'Spectator',
            team: 'crimson_talon',
            controller: 'human',
            role: 'capper',
          });
          this.player.alive = false;
          this.ensureSpectatorTarget();
        }
        this.voiceChat.enterRoom({
          localClientId: netClient.getClientId(),
          mode: this.activeSettings.mode,
          iceServers: netClient.getIceServers(),
          localCallsign: this.player.name,
          localActorId: this.localSpectating ? null : this.localPlayerId,
          localTeam: this.localSpectating ? 'spectator' : this.player.team,
          sendState: (s) => netClient.sendVoiceState(s),
          sendSignal: (targetClientId, signal) => netClient.sendVoiceSignal(targetClientId, signal),
          refreshIceServers: () => this.fetchFreshVoiceIceServers(),
        });
        this.callbacks.onMapVoteState?.(null);
        this.callbacks.onMatchResume?.();
        this.callbacks.onMultiplayerMatchRestarted?.(payload);
        this.pushFeed(
          arenaChanged
            ? `Next Arena: ${this.activeMap.name} (${MODE_META[this.activeSettings.mode].shortName})`
            : this.localSpectating
              ? `Spectating ${payload.room.name} [${payload.room.code}]`
              : `Joined ${payload.room.name} [${payload.room.code}]`,
          'alert'
        );
      },
      onError: (code, message) => {
        if (code === 'LOADOUT_DENIED') {
          this.pendingMpLoadout = null;
          this.closeTerminalMenu();
          this.bannerText = message.toUpperCase();
          this.bannerTimer = 2.4;
          this.sound.playDryFire();
        }
        this.pushFeed(`[SERVER] ${message}`, 'alert');
        this.callbacks.onNetError?.(message);
      },
    });

    const modeMeta = MODE_META[this.activeSettings.mode];
    const teamTag = modeMeta.isTeamMode
      ? `${this.activeSettings.teamSize}v${this.activeSettings.teamSize} ${modeMeta.shortName}`
      : modeMeta.shortName;
    const modeTag = joined.room.botBackfill ? teamTag : `NO BOTS ${modeMeta.shortName}`;
    const asSuffix = !this.localSpectating && this.player.name ? ` as ${this.player.name}` : '';
    this.pushFeed(
      `Joined ${joined.room.name} [${joined.room.code}] (${modeTag})${asSuffix}`,
      'alert'
    );

    this.start();
  }

  leaveMultiplayer(): void {
    if (this.mode !== 'multiplayer') return;
    this.detachNetClient(true);
    this.paused = true;
    this.exitPointerLockSafe();
    this.refreshTouchControlsMode();
    this.sound.setPaused(true);
    this.resetOfflineMatchState();
    this.syncCamera({ roll: 0, shakePitch: 0, shakeYaw: 0, shakeRoll: 0, dipY: 0 });
    this.world.syncActors(this.actors, 0, this.localPlayerId);
    this.world.syncFlags(this.ctf.flags, 0);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
    this.callbacks.onLeaveMultiplayer?.();
  }

  castMapVote(candidateIndex: number): void {
    if (this.mode !== 'multiplayer' || !this.netClient) return;
    this.netClient.sendMapVote(candidateIndex);
  }

  switchTeam(): void {
    if (this.mode !== 'multiplayer' || !this.netClient) return;
    const target = getEnemyTeam(this.player.team);
    this.netClient.switchTeam(target);
  }

  isRoomAdmin(): boolean {
    return this.mode === 'multiplayer' && this.roomAdminRole !== null;
  }

  getRoomAdminRole(): RoomAdminRole | null {
    return this.roomAdminRole;
  }

  getRoomMembers(): RoomMemberInfo[] {
    return this.roomMembers.map((m) => ({ ...m }));
  }

  getNetClientId(): string {
    return this.netClient?.getClientId() ?? '';
  }

  updateRoomConfig(patch: RoomUpdatePatch): void {
    if (this.mode !== 'multiplayer' || !this.netClient || !this.roomInfo) return;
    this.netClient.updateRoom(this.roomInfo.code, patch);
  }

  deleteCurrentRoom(): void {
    if (this.mode !== 'multiplayer' || !this.netClient || !this.roomInfo) return;
    this.netClient.deleteRoom(this.roomInfo.code);
  }

  setRoomMemberAdmin(targetClientId: string, isAdmin: boolean): void {
    if (this.mode !== 'multiplayer' || !this.netClient || !this.roomInfo) return;
    this.netClient.setRoomAdmin(targetClientId, isAdmin, this.roomInfo.code);
  }

  setTouchFullscreenActive(active: boolean): void {
    this.touchControls?.setFullscreenActive(active);
  }

  setVoiceSettings(partial: Partial<VoiceSettings>): void {
    this.voiceChat.setSettings(partial);
  }

  getVoiceSettings(): VoiceSettings {
    return this.voiceChat.getSettings();
  }

  requestVoiceMic(): Promise<VoiceMicState> {
    this.sound.unlock();
    return this.voiceChat.requestMicrophone();
  }

  togglePeerVoiceMute(clientId: string): boolean {
    return this.voiceChat.togglePeerMute(clientId);
  }

  setPeerVoiceVolume(clientId: string, volume: number): void {
    this.voiceChat.setPeerVolume(clientId, volume);
  }

  enumerateVoiceDevices(): Promise<MediaDeviceInfo[]> {
    return this.voiceChat.enumerateInputDevices();
  }

  getVoiceHudState(): VoiceHudState | null {
    if (this.mode !== 'multiplayer') return null;
    return this.voiceChat.getHudSnapshot(
      formatKeyCode(this.keybinds.pushToTalk),
      formatKeyCode(this.keybinds.voiceMute)
    );
  }

  isVoiceTurnRelayActive(): boolean {
    return this.voiceChat.isRelayConfigured();
  }

  private async fetchFreshVoiceIceServers(): Promise<import('./types').VoiceIceServerConfig[] | null> {
    if (typeof fetch !== 'function') return null;
    try {
      const res = await fetch('/api/voice/ice', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = (await res.json()) as { iceServers?: import('./types').VoiceIceServerConfig[] };
      return Array.isArray(data.iceServers) && data.iceServers.length > 0 ? data.iceServers : null;
    } catch {
      return null;
    }
  }

  getVoicePeerDiagnostics() {
    return this.voiceChat.getPeerDiagnostics();
  }

  private detachNetClient(leaveAndDisconnect: boolean): void {
    this.pendingMpLoadout = null;
    this.lastSyncedTacticalRefs = {};
    this.touchVoicePttHeld = false;
    this.roomAdminRole = null;
    this.roomMembers = [];
    this.adminRoleByActorId.clear();
    if (this.netClient || leaveAndDisconnect) {
      this.voiceChat.leaveRoom();
    }
    if (!this.netClient) return;
    const client = this.netClient;
    this.netClient = null;
    client.setCallbacks({});
    if (leaveAndDisconnect) {
      client.leaveRoom();
      client.disconnect();
    }
  }

  private handleServerSnapshot(snap: ServerSnapshot, recvTimeMs: number): void {
    if (this.mode !== 'multiplayer') return;
    this.lastServerTick = snap.serverTick;
    this.interpolator.pushSnapshot(snap, recvTimeMs);

    // Update live pings for scoreboard
    for (let i = 0; i < snap.actors.length; i++) {
      const a = snap.actors[i];
      const entry = this.rosterBySlot.get(a.slotId);
      if (entry) {
        this.pingByActorId.set(entry.actorId, a.pingMs);
      }
    }

    // Sync authoritative v12A tactical entities & v13 mode state from snapshot
    this.syncTacticalFromSnapshot(snap);
    if (snap.modeState) {
      this.modeState.mode = snap.modeState.mode;
      if (snap.modeState.rabbitCarrierSlot >= 0) {
        const entry = this.rosterBySlot.get(snap.modeState.rabbitCarrierSlot);
        this.modeState.rabbitCarrierId = entry ? entry.actorId : null;
      } else {
        this.modeState.rabbitCarrierId = null;
      }
      for (let i = 0; i < snap.modeState.controlPoints.length && i < this.modeState.controlPoints.length; i++) {
        this.modeState.controlPoints[i].owner = snap.modeState.controlPoints[i].owner;
        this.modeState.controlPoints[i].flipCooldown = snap.modeState.controlPoints[i].flipCooldown;
      }
    }

    // Reconcile local player (and piloted vehicle) via ClientPredictor
    const authLocal = snap.actors.find((a) => a.slotId === this.localSlotId);
    if (authLocal) {
      const prevAlive = this.player.alive;
      const authVehicle =
        authLocal.vehicleId != null && authLocal.vehicleSeat === 0
          ? (snap.vehicles?.find((v) => v.id === authLocal.vehicleId) ?? null)
          : null;
      let pilotedVehicle =
        authLocal.vehicleId != null && authLocal.vehicleSeat === 0
          ? getVehicleById(this.vehicles, authLocal.vehicleId)
          : null;
      if (authVehicle && !pilotedVehicle) {
        const cfg = VEHICLE_CONFIGS[authVehicle.kind];
        pilotedVehicle = {
          id: authVehicle.id,
          kind: authVehicle.kind,
          team: authVehicle.team,
          pos: { ...authVehicle.pos },
          vel: { ...authVehicle.vel },
          yaw: authVehicle.yaw,
          pitch: authVehicle.pitch,
          roll: authVehicle.roll,
          health: authVehicle.health,
          maxHealth: cfg.maxHealth,
          energy: authVehicle.energy,
          maxEnergy: cfg.maxEnergy,
          weaponCooldown: authVehicle.weaponCooldown,
          pilotId: this.localPlayerId,
          passengerIds: Array.from({ length: Math.max(0, cfg.maxSeats - 1) }, () => null),
          abandonTimer: 0,
          active: true,
        };
        this.vehicles.push(pilotedVehicle);
      }
      this.predictor.reconcile(
        this.player,
        authLocal,
        snap.ackInputSeq,
        this.world.colliders,
        getActiveForceFields(this.baseSystems, this.activeSettings.mode),
        authVehicle,
        pilotedVehicle
      );
      this.player.controlledTurretId = this.resolveTurretIdFromSlot(
        this.player.team,
        authLocal.controlledTurretSlot ?? -1
      );
      if (this.predictor.lastReconcileErrorM > 0.05) {
        this.telemetry.recordReconcile(this.predictor.lastReconcileErrorM >= 3.0);
      }
      if (this.pendingMpLoadout) {
        if (performance.now() - this.pendingMpLoadout.sentAtMs > 2500) {
          this.pendingMpLoadout = null;
        } else {
          const authWeaponsKey = sanitizeLoadoutWeapons(
            authLocal.armorClass,
            authLocal.loadoutSlots,
            authLocal.pack
          ).join(',');
          if (
            authLocal.armorClass === this.pendingMpLoadout.armorClass &&
            authLocal.pack === this.pendingMpLoadout.pack &&
            authWeaponsKey === this.pendingMpLoadout.weaponsKey &&
            (this.pendingMpLoadout.prevClass !== authLocal.armorClass ||
              this.pendingMpLoadout.prevPack !== authLocal.pack ||
              this.pendingMpLoadout.prevWeaponsKey !== authWeaponsKey)
          ) {
            this.confirmPendingMpLoadout(authLocal.armorClass, authLocal.pack);
          }
        }
      }
      this.enforceScopeZoomInvariant();
      if (!prevAlive && this.player.alive) {
        this.damageIndicatorTimer = 0;
        if (this.terminalMenuOpen) {
          this.closeTerminalMenu();
        }
        this.sound.playRespawn();
      }
    }

    this.predictor.reconcileCosmeticProjectiles(snap.projectiles, this.localSlotId);

    // Handle multiplayer rematch reset when server clears matchEnded
    if (snap.matchEnded) {
      const countdownSec = Math.max(0, Math.ceil(snap.rematchCountdownSec));
      if (!this.mpMatchEndNotified) {
        this.mpMatchEndNotified = true;
        this.matchOver = true;
        this.lastMpRematchSec = countdownSec;
        this.sound.playMatchSting(snap.winner === this.player.team ? 'victory' : 'defeat');
        this.exitPointerLockSafe();
        this.flushTelemetry(false);
        const isAuthoritative = Boolean(this.lastMatchSummary);
        const payload = this.getMatchSummary();
        const title = this.formatMatchEndTitle(payload, snap.winner ?? 'draw');
        const summary = `${payload.modeName} on ${payload.mapName} — Rematch in ${countdownSec}s`;
        this.callbacks.onMatchEnd(title, summary, countdownSec, payload, isAuthoritative);
      } else if (countdownSec !== this.lastMpRematchSec) {
        this.lastMpRematchSec = countdownSec;
        const isAuthoritative = Boolean(this.lastMatchSummary);
        const payload = this.getMatchSummary();
        const summary = `${payload.modeName} on ${payload.mapName} — Rematch in ${countdownSec}s`;
        if (this.callbacks.onMatchCountdown) {
          this.callbacks.onMatchCountdown(countdownSec, summary);
        } else {
          const title = this.formatMatchEndTitle(payload, snap.winner ?? 'draw');
          this.callbacks.onMatchEnd(title, summary, countdownSec, payload, isAuthoritative);
        }
      }
    } else if (this.mpMatchEndNotified) {
      // Server started a new match automatically!
      this.mpMatchEndNotified = false;
      this.lastMpRematchSec = -1;
      this.matchOver = false;
      this.sound.setMusicState('gameplay');
      this.lastMatchSummary = null;
      this.world.vfx.clearAll();
      this.pushFeed(
        `Rematch Started — ${MODE_META[this.activeSettings.mode].name} on ${this.activeMap.name}!`,
        'alert'
      );
      this.callbacks.onMatchResume?.();
    }
  }

  private applyInterpolatedSnapshot(nowMs: number): void {
    const sample = this.interpolator.sample(nowMs);
    if (!sample) return;

    this.ctf.score.crimson_talon = sample.score.crimson_talon;
    this.ctf.score.azure_spire = sample.score.azure_spire;
    const wasOvertime = Boolean(this.ctf.overtime);
    this.ctf.matchTimeRemaining = sample.matchTimeRemaining;
    this.ctf.overtime = Boolean(sample.overtime);
    this.ctf.winner = sample.winner;
    if (!wasOvertime && this.ctf.overtime) {
      this.bannerText = 'OVERTIME — SUDDEN DEATH • NEXT SCORE WINS';
      this.bannerTimer = 4.0;
      this.pushFeed('OVERTIME — SUDDEN DEATH • NEXT SCORE WINS!', 'alert');
      this.sound.setMusicState('overtime');
    }
    if (sample.baseSystems) {
      const bTeams: Team[] = ['crimson_talon', 'azure_spire'];
      for (const bt of bTeams) {
        const src = sample.baseSystems[bt];
        const dst = this.baseSystems.teams[bt];
        dst.generator.health = src.generatorHp;
        dst.generator.online = src.generatorOnline;
        dst.radar.health = src.radarHp;
        dst.radar.online = src.radarOnline;
        dst.radar.destroyed = src.radarHp <= 0 || (src.generatorOnline && !src.radarOnline);
        for (let ti = 0; ti < dst.turrets.length; ti++) {
          const st = src.turrets[ti];
          if (!st) continue;
          dst.turrets[ti].health = st.hp;
          dst.turrets[ti].online = st.online;
          dst.turrets[ti].destroyed =
            st.hp <= 0 || (src.generatorOnline && !st.online);
          dst.turrets[ti].yaw = st.yaw;
          dst.turrets[ti].pitch = st.pitch;
        }
        if (src.terminals) {
          for (let tm = 0; tm < dst.terminals.length; tm++) {
            const termSrc = src.terminals[tm];
            if (!termSrc) continue;
            dst.terminals[tm].health = termSrc.hp;
            dst.terminals[tm].destroyed = termSrc.destroyed || termSrc.hp <= 0;
          }
        }
        if (src.vehiclePad) {
          dst.vehiclePad.health = src.vehiclePad.hp;
          dst.vehiclePad.online = src.vehiclePad.online;
          dst.vehiclePad.destroyed = src.vehiclePad.destroyed || src.vehiclePad.hp <= 0;
          dst.vehiclePad.spawnCooldown = src.vehiclePad.spawnCooldown;
        }
      }
      if (sample.midfieldOutpost) {
        const mo = sample.midfieldOutpost;
        syncOutpostOwner(this.baseSystems, mo.owner, false);
        this.baseSystems.midfieldOutpost.flipCooldown = mo.flipCooldown;
        this.baseSystems.midfieldOutpost.turret.health = mo.turretHp;
        this.baseSystems.midfieldOutpost.turret.online = mo.turretOnline;
        this.baseSystems.midfieldOutpost.turret.destroyed = mo.turretDestroyed;
        this.baseSystems.midfieldOutpost.turret.yaw = mo.turretYaw;
        this.baseSystems.midfieldOutpost.turret.pitch = mo.turretPitch;
      }
      syncBasePowerFlags(this.baseSystems);
    }

    // Sync interpolated remote vehicles (preserving local predicted piloted vehicle transform)
    if (sample.vehicles) {
      const localPilotedId =
        this.player.vehicleId != null && this.player.vehicleSeat === 0 ? this.player.vehicleId : null;
      const nextVehs: VehicleState[] = [];
      for (let i = 0; i < sample.vehicles.length; i++) {
        const sv = sample.vehicles[i];
        const cfg = VEHICLE_CONFIGS[sv.kind];
        const pilotId = sv.pilotSlotId >= 0 ? (this.rosterBySlot.get(sv.pilotSlotId)?.actorId ?? null) : null;
        const paxIds: (string | null)[] = [];
        for (let s = 0; s < Math.max(0, cfg.maxSeats - 1); s++) {
          const pSlot = sv.passengerSlotIds[s] ?? -1;
          paxIds.push(pSlot >= 0 ? (this.rosterBySlot.get(pSlot)?.actorId ?? null) : null);
        }
        const existing = getVehicleById(this.vehicles, sv.id);
        if (existing && localPilotedId === sv.id) {
          existing.team = sv.team;
          existing.health = sv.health;
          existing.pilotId = pilotId;
          existing.passengerIds = paxIds;
          nextVehs.push(existing);
        } else {
          nextVehs.push({
            id: sv.id,
            kind: sv.kind,
            team: sv.team,
            pos: { ...sv.pos },
            vel: { ...sv.vel },
            yaw: sv.yaw,
            pitch: sv.pitch,
            roll: sv.roll,
            health: sv.health,
            maxHealth: cfg.maxHealth,
            energy: sv.energy,
            maxEnergy: cfg.maxEnergy,
            weaponCooldown: sv.weaponCooldown,
            pilotId,
            passengerIds: paxIds,
            abandonTimer: 0,
            active: true,
          });
        }
      }
      this.vehicles = nextVehs;
    }

    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    for (const t of teams) {
      const sf = sample.flags[t];
      const cf = this.ctf.flags[t];
      cf.status = sf.status;
      cf.dropTimer = sf.dropTimer;
      cf.pos.x = sf.pos.x;
      cf.pos.y = sf.pos.y;
      cf.pos.z = sf.pos.z;
      cf.vel.x = sf.vel.x;
      cf.vel.y = sf.vel.y;
      cf.vel.z = sf.vel.z;
      cf.carrierId =
        sf.carrierSlotId >= 0 ? (this.rosterBySlot.get(sf.carrierSlotId)?.actorId ?? null) : null;
    }

    // Sync tactical deployables/mines/beacons first (reference-cached; zero churn when unchanged)
    // so resolveTurretIdFromSlot() inside copySnapshotIntoRemoteActor() sees current deployables.
    this.syncTacticalFromSnapshot(sample);

    const activeActors: ActorState[] = [];
    for (let i = 0; i < sample.actors.length; i++) {
      const sa = sample.actors[i];
      const meta = this.rosterBySlot.get(sa.slotId);
      const actorId = meta ? meta.actorId : `slot_${sa.slotId}`;

      if (actorId === this.localPlayerId) {
        activeActors.push(this.player);
        continue;
      }

      let actor = this.actorPool.get(actorId);
      if (!actor) {
        actor = this.createActorShellFromRoster(
          meta ?? {
            slotId: sa.slotId,
            actorId,
            name: sa.controller === 'human' ? 'Pilot' : 'Trooper',
            team: sa.team,
            controller: sa.controller,
            role: sa.role,
          }
        );
        this.actorPool.set(actorId, actor);
      }

      this.copySnapshotIntoRemoteActor(actor, sa, meta);
      activeActors.push(actor);
    }

    if (!activeActors.includes(this.player)) {
      activeActors.unshift(this.player);
    }
    for (let i = 0; i < activeActors.length; i++) {
      const a = activeActors[i];
      if (a.alive && a.vehicleId != null) {
        const v = getVehicleById(this.vehicles, a.vehicleId);
        if (v) {
          const sp = getVehicleSeatWorldPos(v, Math.max(0, a.vehicleSeat ?? 0));
          a.pos.x = sp.x;
          a.pos.y = sp.y;
          a.pos.z = sp.z;
          a.vel.x = v.vel.x;
          a.vel.y = v.vel.y;
          a.vel.z = v.vel.z;
        }
      }
    }
    this.actors = activeActors;

    // Combine interpolated authoritative projectiles + local cosmetic projectiles
    const combinedProj: ProjectileState[] = [];
    for (let i = 0; i < sample.projectiles.length; i++) {
      const sp = sample.projectiles[i];
      const ownerId = this.rosterBySlot.get(sp.ownerSlotId)?.actorId ?? `slot_${sp.ownerSlotId}`;
      const cfg = WEAPONS[sp.weapon];
      combinedProj.push({
        id: sp.id,
        weapon: sp.weapon,
        ownerId,
        team: sp.team,
        pos: sp.pos,
        prevPos: sp.pos,
        vel: sp.vel,
        age: sp.age,
        maxAge: cfg.maxAge,
        bouncesLeft: sp.bouncesLeft,
        active: true,
        ...(sp.turretKind ? { fromTurret: true, turretKind: sp.turretKind } : {}),
        ...(sp.fromVehicle ? { fromVehicle: true, vehicleKind: sp.vehicleKind } : {}),
      });
    }
    const cosmetics = this.predictor.getCosmeticProjectiles();
    for (let i = 0; i < cosmetics.length; i++) {
      combinedProj.push(cosmetics[i]);
    }
    this.projectiles = combinedProj;
  }

  private resolveTurretIdFromSlot(team: Team, slot: number): string | null {
    if (slot < 0) return null;
    if (slot === 0) return this.baseSystems.teams[team].turrets[0].id;
    if (slot === 1) return this.baseSystems.teams[team].turrets[1].id;
    if (slot === 2) return this.baseSystems.teams[team].turrets[2].id;
    if (slot === 27) return this.baseSystems.midfieldOutpost.turret.id;
    const dep = this.deployables[slot - 3];
    if (dep && dep.active && dep.kind === 'turret' && dep.team === team) {
      return dep.id;
    }
    return null;
  }

  private syncTacticalFromSnapshot(snap: {
    mines?: Array<{ id: number; team: Team; ownerSlotId: number; grounded: boolean; armed: boolean; pos: Vec3 }>;
    beacons?: Array<{ id: number; team: Team; health: number; pos: Vec3 }>;
    deployables?: Array<{ numId: number; kind: DeployableState['kind']; team: Team; online: boolean; powered: boolean; usesLeft: number; health: number; pos: Vec3; yaw: number; pitch: number }>;
    droppedPacks?: Array<{ id: number; weapon: WeaponId; ammoAmount: number; repairKit: boolean; pos: Vec3 }>;
    paintedTargets?: Record<Team, { team: Team; active: boolean; painterSlotId: number; timer: number; pos: Vec3 }>;
  }): void {
    if (snap.mines && snap.mines !== this.lastSyncedTacticalRefs.mines) {
      this.lastSyncedTacticalRefs.mines = snap.mines;
      this.mines = snap.mines.map((m) => ({
        id: m.id,
        ownerId: this.rosterBySlot.get(m.ownerSlotId)?.actorId ?? `slot_${m.ownerSlotId}`,
        team: m.team,
        pos: { ...m.pos },
        vel: { x: 0, y: 0, z: 0 },
        grounded: m.grounded,
        armed: m.armed,
        age: m.armed ? 1 : 0,
        maxAge: 180,
        active: true,
      }));
    }
    if (snap.beacons && snap.beacons !== this.lastSyncedTacticalRefs.beacons) {
      this.lastSyncedTacticalRefs.beacons = snap.beacons;
      this.beacons = snap.beacons.map((b) => ({
        id: b.id,
        ownerId: '',
        team: b.team,
        pos: { ...b.pos },
        normal: { x: 0, y: 1, z: 0 },
        health: b.health,
        maxHealth: 35,
        age: 0,
        maxAge: 240,
        active: b.health > 0,
      }));
    }
    if (snap.deployables && snap.deployables !== this.lastSyncedTacticalRefs.deployables) {
      this.lastSyncedTacticalRefs.deployables = snap.deployables;
      this.deployables = snap.deployables.map((d) => ({
        id: `${d.team}_dep_${d.kind}_${d.numId}`,
        numId: d.numId,
        kind: d.kind,
        ownerId: '',
        team: d.team,
        pos: { ...d.pos },
        yaw: d.yaw,
        pitch: d.pitch,
        health: d.health,
        maxHealth: DEPLOYABLES[d.kind].maxHealth,
        online: d.online,
        powered: d.powered,
        cooldown: 0,
        usesLeft: d.usesLeft,
        targetId: null,
        active: d.health > 0,
      }));
      syncDeployableColliders(this.world.colliders, this.world.staticColliderBoxCount, this.deployables);
    }
    if (snap.droppedPacks && snap.droppedPacks !== this.lastSyncedTacticalRefs.droppedPacks) {
      this.lastSyncedTacticalRefs.droppedPacks = snap.droppedPacks;
      this.droppedPacks = snap.droppedPacks.map((dp) => ({
        id: dp.id,
        pos: { ...dp.pos },
        weapon: dp.weapon,
        ammoAmount: dp.ammoAmount,
        grenades: 1,
        mines: 1,
        repairKit: dp.repairKit,
        age: 0,
        maxAge: 30,
        active: true,
      }));
    }
    if (snap.paintedTargets && snap.paintedTargets !== this.lastSyncedTacticalRefs.paintedTargets) {
      this.lastSyncedTacticalRefs.paintedTargets = snap.paintedTargets;
      const teams: Team[] = ['crimson_talon', 'azure_spire'];
      for (const t of teams) {
        const src = snap.paintedTargets[t];
        const dst = this.paintedTargets[t];
        dst.active = src.active;
        dst.timer = src.timer;
        dst.painterId = this.rosterBySlot.get(src.painterSlotId)?.actorId ?? '';
        dst.pos.x = src.pos.x;
        dst.pos.y = src.pos.y;
        dst.pos.z = src.pos.z;
      }
    }
  }

  private copySnapshotIntoRemoteActor(
    actor: ActorState,
    sa: SnapshotActor,
    meta?: RosterEntry
  ): void {
    if (meta) {
      actor.name = meta.name;
      if (meta.voicePersona) {
        actor.voicePersona = meta.voicePersona;
      }
    }
    actor.team = sa.team;
    actor.controller = sa.controller;
    actor.isPlayer = false;
    actor.role = sa.role;
    actor.alive = sa.alive;
    actor.grounded = sa.grounded;
    actor.skiing = sa.skiing;
    actor.jetting = sa.jetting;
    actor.outOfBounds = sa.outOfBounds;
    actor.skiChain = sa.skiChain;
    actor.pos.x = sa.pos.x;
    actor.pos.y = sa.pos.y;
    actor.pos.z = sa.pos.z;
    actor.vel.x = sa.vel.x;
    actor.vel.y = sa.vel.y;
    actor.vel.z = sa.vel.z;
    actor.yaw = sa.yaw;
    actor.pitch = sa.pitch;
    actor.armorClass = sa.armorClass ?? 'medium';
    actor.pack = sa.pack ?? 'shield';
    actor.packActive = Boolean(sa.packActive);
    actor.packCooldown = sa.packCooldown ?? 0;
    actor.beltGrenades = sa.beltGrenades ?? 3;
    actor.maxHealth = sa.maxHealth || ARMOR_CLASSES[actor.armorClass].maxHealth;
    actor.maxEnergy = sa.maxEnergy || getActorMaxEnergy(actor.armorClass, actor.pack);
    actor.loadoutSlots = sanitizeLoadoutWeapons(actor.armorClass, sa.loadoutSlots, actor.pack);
    actor.controlledTurretId = this.resolveTurretIdFromSlot(
      sa.team,
      sa.controlledTurretSlot ?? -1
    );
    actor.vehicleId = sa.vehicleId ?? null;
    actor.vehicleSeat = sa.vehicleSeat ?? -1;
    actor.health = sa.health;
    actor.energy = sa.energy;
    actor.weapon = sa.weapon;
    for (let w = 0; w < WEAPON_ORDER.length; w++) {
      const wid = WEAPON_ORDER[w];
      if (sa.ammo[wid] !== undefined) actor.ammo[wid] = sa.ammo[wid];
    }
    actor.weaponCooldown = sa.weaponCooldown;
    actor.respawnTimer = sa.respawnTimer;
    actor.kills = sa.kills;
    actor.deaths = sa.deaths;
    actor.caps = sa.caps;
  }

  private pushFeed(text: string, kind: FeedEvent['kind'] = 'normal'): void {
    this.feed.unshift({ id: this.nextFeedId++, text, kind, timeLeft: 6.0 });
    if (this.feed.length > 6) this.feed.length = 6;
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleViewportTransition);
    window.visualViewport?.addEventListener('resize', this.handleResize);
    document.addEventListener('fullscreenchange', this.handleViewportTransition);
    document.addEventListener('webkitfullscreenchange', this.handleViewportTransition);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('wheel', this.handleWheel, { passive: true });
    window.addEventListener('contextmenu', this.handleContextMenu);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('pointerdown', this.handleGlobalPointerDown, { passive: true, capture: true });
    window.addEventListener('gamepadconnected', this.handleGamepadConnectionChange);
    window.addEventListener('gamepaddisconnected', this.handleGamepadConnectionChange);
  }

  private readonly handleResize = (): void => {
    this.world.resize();
    this.telemetry.setEnvironment(
      this.world.getLiveRenderStats().quality,
      window.devicePixelRatio || 1,
      window.innerWidth,
      window.innerHeight
    );
    this.refreshTouchControlsMode();
  };

  private readonly handleViewportTransition = (): void => {
    this.handleResize();
    if (this.resizeRafId) {
      cancelAnimationFrame(this.resizeRafId);
    }
    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = 0;
      this.handleResize();
    });
  };

  private readonly handlePageHide = (): void => {
    this.flushTelemetry(true);
  };

  private readonly handleVisibilityChange = (): void => {
    this.sound.setDocumentHidden(document.hidden);
    if (document.hidden) {
      this.voiceChat.forceReleasePtt();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.scoreboardVisible = false;
    this.gamepad.reset();
    this.gamepadMoveForward = 0;
    this.gamepadMoveRight = 0;
    this.gamepadFire = false;
    this.gamepadJet = false;
    this.gamepadJumpHeld = false;
    this.gamepadScoreboardHeld = false;
    this.touchControls?.resetInputs();
    this.touchMoveForward = 0;
    this.touchMoveRight = 0;
    this.touchFire = false;
    this.touchJet = false;
    this.touchJumpHeld = false;
    this.touchVoicePttHeld = false;
    this.voiceChat.forceReleasePtt();
  };

  private readonly handleGlobalPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.sawTouchInput = true;
      this.activeInputMethod = 'touch';
      this.menuNav.clearFocus();
      this.refreshTouchControlsMode();
    } else if (e.pointerType === 'mouse') {
      this.menuNav.clearFocus();
      if (this.controllerSettings.touchControlsMode === 'auto' && this.sawTouchInput) {
        this.sawTouchInput = false;
        this.refreshTouchControlsMode();
      }
      if (!this.touchControlsActive) {
        this.activeInputMethod = 'kbm';
      }
    }
  };

  private readonly handleGamepadConnectionChange = (): void => {
    this.pollControllers(0);
  };

  private lobbyOrbitElapsed = 0;

  previewLobbyMap(mapId: MapId): void {
    if (this.running) return;
    const map = getMapDefinition(mapId);
    if (this.activeMap.id !== map.id) {
      this.applyActiveMap(map);
    }
    this.world.updateLobbyOrbitCamera(this.lobbyOrbitElapsed);
  }

  returnToLobby(mapId?: MapId): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.running = false;
    this.paused = true;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.vgsBranch = '';
    this.scoreboardVisible = false;
    this.terminalMenuOpen = false;
    this.commandCircuitOpen = false;
    this.vehiclePadMenuOpen = false;
    this.resetScopeZoom();
    this.repairBeamActiveTimer = 0;
    this.sound.updateRepairBeamAudio(false);
    this.world.cancelWeaponInspect();
    this.world.updateTimeTrialGhost(null, 'gold_par', 0);
    this.hud.clearTransientOverlays();
    this.hud.setLobbyHidden(true);
    this.exitPointerLockSafe();
    this.refreshTouchControlsMode();
    this.sound.setPaused(true);
    this.sound.setMusicState('menu');
    if (mapId) {
      this.previewLobbyMap(mapId);
    } else {
      this.world.updateLobbyOrbitCamera(this.lobbyOrbitElapsed);
    }
    this.startMenuGamepadLoop();
  }

  private readonly menuGamepadLoop = (now: number): void => {
    if (this.running) {
      this.menuGamepadRafId = 0;
      return;
    }
    this.menuGamepadRafId = requestAnimationFrame(this.menuGamepadLoop);
    const dt = this.menuGamepadLastMs > 0 ? clampDelta((now - this.menuGamepadLastMs) / 1000) : 1 / 60;
    this.menuGamepadLastMs = now;
    this.pollControllers(dt);
    // Live cinematic 3D orbiting background vista behind the Lobby overlay!
    this.lobbyOrbitElapsed += dt;
    this.world.updateLobbyOrbitCamera(this.lobbyOrbitElapsed);
  };

  private startMenuGamepadLoop(): void {
    if (this.running || this.menuGamepadRafId !== 0 || typeof requestAnimationFrame !== 'function') return;
    this.menuGamepadLastMs = performance.now();
    this.menuGamepadRafId = requestAnimationFrame(this.menuGamepadLoop);
  }

  private refreshTouchControlsMode(): void {
    const coarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    const finePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches;
    const maxTouchPoints =
      typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
        ? navigator.maxTouchPoints
        : 0;
    const gpConnected = this.gamepad.getStatus().connected;
    const active = resolveTouchControlsEnabled(this.controllerSettings.touchControlsMode, {
      maxTouchPoints,
      coarsePointer,
      finePointer,
      gamepadConnected: gpConnected,
      sawTouch: this.sawTouchInput,
    });
    this.touchControlsActive = active;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('touch-controls-active', active);
    }
    const showVirtualPad =
      active &&
      !this.paused &&
      !this.matchOver &&
      !this.terminalMenuOpen &&
      !this.vehiclePadMenuOpen &&
      !this.commandCircuitOpen;
    this.touchControls?.setVisible(showVirtualPad);
    if (!showVirtualPad) {
      this.touchMoveForward = 0;
      this.touchMoveRight = 0;
      this.touchFire = false;
      this.touchJet = false;
      this.touchJumpHeld = false;
    }
  }

  private rumbleIfGamepad(weak: number, strong: number, durationMs: number): void {
    if (this.activeInputMethod !== 'gamepad') return;
    this.gamepad.rumble(weak, strong, durationMs, this.controllerSettings.rumbleEnabled);
  }

  private triggerJumpTap(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen) return;
    this.jumpTapQueued = true;
  }

  private triggerPackAction(): void {
    const uiBlocked = this.terminalMenuOpen || this.commandCircuitOpen;
    if (uiBlocked || !this.player.alive || this.player.controlledTurretId) return;
    const depKind = packToDeployableKind(this.player.pack);
    if (depKind !== null) {
      this.deployPackQueued = true;
    } else if (this.player.pack === 'energy') {
      // Purely passive in 1998 T1 — [Q] is a clean no-op
      return;
    } else {
      this.packToggleQueued = true;
      const willActivatePack =
        this.player.pack === 'shield'
          ? !this.player.packActive && this.player.energy > 1
          : this.player.pack === 'sensor_jammer'
            ? !this.player.packActive && this.player.energy > PACKS.sensor_jammer.minEnergyToActivate
            : !this.player.packActive && this.player.energy > PACKS.repair.minEnergyToActivate;
      if (willActivatePack) {
        this.telemetry.recordPackActivation(this.player.pack);
        if (this.player.pack === 'shield' || this.player.pack === 'repair' || this.player.pack === 'sensor_jammer') {
          this.sound.playPackCue(this.player.pack);
        }
      }
    }
  }

  private triggerRepairKit(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || !this.player.alive) return;
    this.useRepairKitQueued = true;
  }

  private triggerDropMine(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || !this.player.alive || this.player.controlledTurretId) return;
    this.dropMineQueued = true;
  }

  private triggerPlaceBeacon(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || !this.player.alive || this.player.controlledTurretId) return;
    this.placeBeaconQueued = true;
  }

  private triggerThrowGrenade(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || this.player.controlledTurretId) return;
    this.throwGrenadeQueued = true;
  }

  private cycleScopeZoom(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || !this.player.alive || this.player.controlledTurretId) return;
    this.zoomLevel = this.zoomLevel === 1 ? 2.5 : this.zoomLevel === 2.5 ? 5 : 1;
    this.world.setZoomLevel(this.zoomLevel);
  }

  private triggerPassFlag(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || this.player.controlledTurretId) return;
    this.passFlagQueued = true;
  }

  private toggleCameraMode(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen || this.player.controlledTurretId) return;
    this.cameraMode = this.cameraMode === '1p' ? '3p' : '1p';
    this.resetScopeZoom();
  }


  private closeVehiclePadMenu(): void {
    this.vehiclePadMenuOpen = false;
    this.refreshTouchControlsMode();
  }

  private spawnVehicleAction(kind: VehicleKind): boolean {
    if (this.localSpectating || !this.player.alive) return false;
    if (this.mode === 'offline') {
      const res = this.sim.spawnVehicle(this.player.id, kind);
      this.handleSimEvents(this.sim.drainPendingEvents(), false);
      if (!res.ok) {
        this.bannerText = (res.reason ?? 'CANNOT SPAWN VEHICLE').toUpperCase();
        this.bannerTimer = 2.0;
        this.sound.playDryFire();
        return false;
      }
      this.vehiclePadMenuOpen = false;
      this.cameraMode = '3p';
      this.refreshTouchControlsMode();
      return true;
    }
    this.netClient?.sendVehicleSpawn(kind);
    this.vehiclePadMenuOpen = false;
    this.cameraMode = '3p';
    this.refreshTouchControlsMode();
    return true;
  }

  private handleInteract(): void {
    if (this.localSpectating || this.commandCircuitOpen) return;
    if (this.terminalMenuOpen) {
      this.closeTerminalMenu();
      return;
    }
    if (this.vehiclePadMenuOpen) {
      this.closeVehiclePadMenu();
      return;
    }
    // 1. Seated in vehicle -> Eject with momentum!
    if (this.player.alive && this.player.vehicleId != null) {
      if (this.mode === 'offline') {
        this.sim.interactVehicle(this.player.id);
        this.handleSimEvents(this.sim.drainPendingEvents(), false);
      } else {
        this.netClient?.sendVehicleInteract();
      }
      return;
    }
    // 2. Near boardable vehicle -> Board!
    if (this.player.alive && MODE_META[this.activeSettings.mode].usesBaseSystems) {
      const nearestVeh = findNearestBoardableVehicle(this.player, this.vehicles);
      if (nearestVeh) {
        if (this.mode === 'offline') {
          const res = this.sim.interactVehicle(this.player.id);
          this.handleSimEvents(this.sim.drainPendingEvents(), false);
          if (res.ok && this.player.vehicleSeat === 0) {
            this.cameraMode = '3p';
          }
        } else {
          this.netClient?.sendVehicleInteract();
        }
        return;
      }
      // 3. Near friendly Vehicle Pad -> Open 3-card Vehicle Pad modal!
      const pad = this.baseSystems.teams[this.player.team].vehiclePad;
      if (isActorNearVehiclePad(this.player, pad.pos)) {
        this.vehiclePadMenuOpen = true;
        this.resetScopeZoom();
        this.exitPointerLockSafe();
        this.refreshTouchControlsMode();
        return;
      }
      // 4. Near Midfield Outpost Control Switch -> Flip!
      if (
        this.activeSettings.mode !== 'cnh' &&
        this.baseSystems.midfieldOutpost.owner !== this.player.team &&
        isActorNearMidfieldSwitch(this.baseSystems, this.player)
      ) {
        if (this.mode === 'offline') {
          this.sim.interactOutpost(this.player.id);
          this.handleSimEvents(this.sim.drainPendingEvents(), false);
        } else {
          this.netClient?.sendOutpostInteract();
        }
        return;
      }
    }
    // 5. Fallback -> Inventory Terminal
    this.toggleTerminal();
  }

  private toggleTerminal(): void {
    if (this.localSpectating || this.commandCircuitOpen) return;
    if (this.terminalMenuOpen) {
      this.closeTerminalMenu();
    } else {
      const hit = findActorTerminal(this.baseSystems, this.player, this.deployables);
      if (!this.player.alive || (hit && hit.powered)) {
        this.terminalMenuOpen = true;
        this.resetScopeZoom();
        this.exitPointerLockSafe();
        this.refreshTouchControlsMode();
      } else if (hit && !hit.powered) {
        this.bannerText = 'TERMINAL OFFLINE — REPAIR BASE GENERATOR';
        this.bannerTimer = 2.2;
        this.sound.playDryFire();
      }
    }
  }

  private toggleCommandCircuit(): void {
    if (this.terminalMenuOpen) return;
    if (this.player.controlledTurretId) {
      this.controlTurret(null);
    } else if (this.commandCircuitOpen) {
      this.closeCommandCircuit();
    } else {
      this.commandCircuitOpen = true;
      this.commsOpen = false;
      this.vgsBranch = '';
      this.resetScopeZoom();
      this.exitPointerLockSafe();
      this.refreshTouchControlsMode();
    }
  }

  private toggleComms(): void {
    if (this.terminalMenuOpen || this.commandCircuitOpen) return;
    if (this.commsOpen) {
      this.commsOpen = false;
      this.vgsBranch = '';
      return;
    }
    this.sound.unlock();
    this.voice.ensureLoaded();
    this.commsOpen = true;
    this.vgsBranch = '';
  }

  private cycleWeapon(dir: 1 | -1): void {
    if (this.paused || this.terminalMenuOpen || this.commandCircuitOpen) return;
    const slots = this.player.loadoutSlots;
    if (slots.length === 0) return;
    const idx = Math.max(0, slots.indexOf(this.player.weapon));
    const next = (idx + dir + slots.length) % slots.length;
    this.switchPlayerWeapon(slots[next]);
  }

  private isCarryingEnemyFlag(): boolean {
    const enemyFlag = this.ctf.flags[getEnemyTeam(this.player.team)];
    return enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === this.localPlayerId;
  }

  private pollControllers(dt: number): void {
    const gp = this.gamepad.poll(dt, this.controllerSettings, this.zoomLevel);

    // Notify status badge listeners on connect/disconnect change
    const status = this.gamepad.getStatus();
    const statusSig = (status.connected ? '1' : '0') + '|' + status.name + '|' + status.glyphStyle;
    if (statusSig !== this.lastGamepadStatusSig) {
      this.lastGamepadStatusSig = statusSig;
      this.callbacks.onGamepadStatusChange?.(status);
      this.refreshTouchControlsMode();
    }
    if (gp.justConnectedName) {
      this.bannerText = 'CONTROLLER CONNECTED: ' + gp.justConnectedName.slice(0, 28).toUpperCase();
      this.bannerTimer = 2.4;
      this.activeInputMethod = 'gamepad';
    } else if (gp.justDisconnected) {
      this.bannerText = 'CONTROLLER DISCONNECTED';
      this.bannerTimer = 2.0;
      if (this.activeInputMethod === 'gamepad') {
        this.activeInputMethod = this.touchControlsActive ? 'touch' : 'kbm';
      }
    }

    if (gp.activeThisFrame) {
      this.activeInputMethod = 'gamepad';
    }

    // Consume touch controls frame
    const touch = this.touchControls
      ? this.touchControls.consumeFrame(this.controllerSettings, this.zoomLevel, dt)
      : null;
    if (touch && touch.activeThisFrame) {
      this.activeInputMethod = 'touch';
    }
    const nextTouchPtt = Boolean(touch?.voicePttHeld && this.mode === 'multiplayer');
    if (nextTouchPtt !== this.touchVoicePttHeld) {
      this.touchVoicePttHeld = nextTouchPtt;
      this.voiceChat.setPttHeld(nextTouchPtt);
    }

    const blockingOverlayOpen =
      this.paused ||
      this.matchOver ||
      this.terminalMenuOpen ||
      this.commandCircuitOpen;

    // Start / Menu button toggles Pause <-> Resume (or deploys from Solo Start Overlay)
    if (gp.pausePressed) {
      const startEl =
        typeof document !== 'undefined' ? document.getElementById('start-overlay') : null;
      if (startEl && startEl.classList.contains('visible')) {
        const soloPanel = document.getElementById('panel-solo');
        const soloVisible = !soloPanel || soloPanel.classList.contains('visible');
        if (soloVisible) {
          const playBtn = document.getElementById('play-btn') as HTMLButtonElement | null;
          if (playBtn && !playBtn.disabled) {
            playBtn.click();
          }
        }
        return;
      }
      if (this.matchOver) {
        const rematchBtn = document.getElementById('rematch-btn') as HTMLButtonElement | null;
        if (rematchBtn && !rematchBtn.classList.contains('hidden')) {
          rematchBtn.click();
        }
        return;
      }
      if (this.commsOpen) {
        this.commsOpen = false;
        this.vgsBranch = '';
        this.menuNav.clearFocus();
        return;
      }
      if (this.commandCircuitOpen) {
        this.closeCommandCircuit();
        this.menuNav.clearFocus();
        return;
      }
      if (this.terminalMenuOpen) {
        this.closeTerminalMenu();
        this.menuNav.clearFocus();
        return;
      }
      if (this.paused) {
        this.start();
      } else {
        this.pause();
      }
      return;
    }

    // Overlay / Menu Gamepad Focus Navigation
    if (blockingOverlayOpen) {
      this.gamepadMoveForward = 0;
      this.gamepadMoveRight = 0;
      this.gamepadFire = false;
      this.gamepadJet = false;
      this.gamepadJumpHeld = false;
      this.gamepadScoreboardHeld = false;
      this.touchMoveForward = 0;
      this.touchMoveRight = 0;
      this.touchFire = false;
      this.touchJet = false;
      this.touchJumpHeld = false;

      if (gp.uiBack) {
        if (this.commsOpen) {
          this.commsOpen = false;
          this.vgsBranch = '';
          this.menuNav.clearFocus();
        } else if (this.commandCircuitOpen) {
          this.closeCommandCircuit();
          this.menuNav.clearFocus();
        } else if (this.terminalMenuOpen) {
          this.closeTerminalMenu();
          this.menuNav.clearFocus();
        } else if (this.paused && !this.matchOver) {
          const startEl =
            typeof document !== 'undefined' ? document.getElementById('start-overlay') : null;
          if (!startEl || !startEl.classList.contains('visible')) {
            this.start();
            this.menuNav.clearFocus();
          }
        }
        return;
      }

      if (gp.commandCircuitPressed && this.commandCircuitOpen) {
        this.closeCommandCircuit();
        this.menuNav.clearFocus();
        return;
      }

      if (gp.commsPressed && this.commsOpen) {
        this.commsOpen = false;
        this.vgsBranch = '';
        this.menuNav.clearFocus();
        return;
      }

      if (gp.uiNavX !== 0 || gp.uiNavY !== 0 || gp.uiConfirm) {
        this.menuNav.handleInput(gp.uiNavX, gp.uiNavY, gp.uiConfirm);
      }
      return;
    }

    // When Quick-Comms is open, let Gamepad D-Pad/A/B navigate rows while keeping movement & touch fluid
    const gpConsumedByComms = this.commsOpen && gp.connected;
    if (gpConsumedByComms) {
      if (gp.uiBack || gp.commsPressed) {
        this.commsOpen = false;
        this.vgsBranch = '';
        this.menuNav.clearFocus();
      } else if (gp.uiNavX !== 0 || gp.uiNavY !== 0 || gp.uiConfirm) {
        this.menuNav.handleInput(gp.uiNavX, gp.uiNavY, gp.uiConfirm);
      }
    } else {
      this.menuNav.clearFocus();
    }

    // Active Gameplay: continuous analog move/look/fire/jet
    this.gamepadMoveForward = gp.moveForward;
    this.gamepadMoveRight = gp.moveRight;
    this.gamepadFire = gp.fire;
    this.gamepadJet = gp.jet;
    this.gamepadJumpHeld = gp.jumpHeld;
    this.gamepadScoreboardHeld = gp.scoreboardHeld;

    this.touchMoveForward = touch ? touch.moveForward : 0;
    this.touchMoveRight = touch ? touch.moveRight : 0;
    this.touchFire = touch ? touch.fire : false;
    this.touchJet = touch ? touch.jet : false;
    this.touchJumpHeld = touch ? touch.jumpHeld : false;

    const dYaw = gp.lookDeltaYaw + (touch ? touch.lookDeltaYaw : 0);
    const dPitch = gp.lookDeltaPitch + (touch ? touch.lookDeltaPitch : 0);
    if ((dYaw !== 0 || dPitch !== 0) && !this.chatOpen && !this.vehiclePadMenuOpen) {
      if (this.localSpectating) {
        if (this.spectatorCamMode === 'freecam') {
          this.freeCamYaw += dYaw;
          this.freeCamPitch = clamp(this.freeCamPitch + dPitch, -1.45, 1.45);
        } else {
          this.spectatorOrbitYaw += dYaw;
          this.spectatorOrbitPitch = clamp(this.spectatorOrbitPitch + dPitch, -1.2, 0.7);
        }
      } else {
        this.player.yaw += dYaw;
        this.player.pitch = clamp(
          this.player.pitch + dPitch,
          -Math.PI / 2 + 0.04,
          Math.PI / 2 - 0.04
        );
        this.world.addViewmodelLookSway(-dYaw, -dPitch);
      }
    }

    // Active Gameplay: edge-triggered actions from Gamepad (skip D-Pad/A/B while navigating Quick-Comms)
    if (!gpConsumedByComms) {
      if (gp.jumpPressed) this.triggerJumpTap();
      if (gp.grenadePressed) this.triggerThrowGrenade();
      if (gp.packPressed) {
        if (this.player.controlledTurretId) {
          this.controlTurret(null);
        } else {
          this.triggerPackAction();
        }
      }
      if (gp.interactOrPassPressed) {
        const termHit = findActorTerminal(this.baseSystems, this.player, this.deployables);
        const interactPrompt = this.buildInteractPrompt();
        if (
          this.player.vehicleId != null ||
          (interactPrompt?.visible && interactPrompt.kind !== 'repair_pad') ||
          !this.player.alive ||
          termHit
        ) {
          this.handleInteract();
        } else if (this.isCarryingEnemyFlag()) {
          this.triggerPassFlag();
        }
      }
      if (gp.nextWeaponPressed) this.cycleWeapon(1);
      if (gp.scopePressed) this.cycleScopeZoom();
      if (gp.cameraPressed) this.toggleCameraMode();
      if (gp.repairKitPressed) this.triggerRepairKit();
      if (gp.minePressed) this.triggerDropMine();
      if (gp.beaconPressed) this.triggerPlaceBeacon();
      if (gp.commsPressed) this.toggleComms();
      if (gp.commandCircuitPressed) this.toggleCommandCircuit();
    }

    // Active Gameplay: edge-triggered actions from Mobile Virtual Controller
    if (touch) {
      if (touch.pausePressed) {
        this.triggerPauseFromTouch();
        return;
      }
      if (touch.jumpPressed) this.triggerJumpTap();
      if (touch.packPressed) this.triggerPackAction();
      if (touch.grenadePressed) this.triggerThrowGrenade();
      if (touch.scopePressed) this.cycleScopeZoom();
      if (touch.nextWeaponPressed) this.cycleWeapon(1);
      if (touch.repairKitPressed) this.triggerRepairKit();
      if (touch.minePressed) this.triggerDropMine();
      if (touch.beaconPressed) this.triggerPlaceBeacon();
      if (touch.commandCircuitPressed) this.toggleCommandCircuit();
      if (touch.commsPressed) this.toggleComms();
      if (touch.cameraPressed) this.toggleCameraMode();
      if (touch.terminalPressed) this.handleInteract();
      if (touch.passFlagPressed) this.triggerPassFlag();
    }
  }

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (!this.paused) e.preventDefault();
  };

  private switchPlayerWeapon(nextWeapon: WeaponId): void {
    if (this.paused || this.matchOver || this.terminalMenuOpen || this.commandCircuitOpen) return;
    if (!this.player.loadoutSlots.includes(nextWeapon)) return;
    if (this.player.weapon === nextWeapon) return;
    this.player.weapon = nextWeapon;
    this.world.cancelWeaponInspect();
    if (this.repairBeamIsLocal) {
      this.repairBeamActiveTimer = 0;
      this.sound.updateRepairBeamAudio(false);
    }
    this.sound.playWeaponSwitch(nextWeapon);
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.chatOpen) {
      if (e.code === 'Escape') {
        e.preventDefault();
        this.closeChat();
      }
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')) {
      return;
    }
    if (!e.repeat && e.altKey && e.code === 'Enter') {
      e.preventDefault();
      this.callbacks.onToggleFullscreen?.();
      return;
    }
    if (!e.repeat && (e.code === 'F3' || e.code === 'Backquote')) {
      e.preventDefault();
      this.telemetryOverlayVisible = !this.telemetryOverlayVisible;
      return;
    }

    const kb = this.keybinds;
    // Live MP Voice PTT & Mic Mute stay active even while paused or voting on next arena!
    if (this.mode === 'multiplayer' && !this.terminalMenuOpen) {
      const kbModal =
        typeof document !== 'undefined' ? document.getElementById('keybinds-overlay') : null;
      if (!kbModal || !kbModal.classList.contains('visible')) {
        if (e.code === kb.pushToTalk) {
          e.preventDefault();
          if (!e.repeat) {
            this.sound.unlock();
            this.voiceChat.setPttHeld(true);
          }
          return;
        }
        if (!e.repeat && e.code === kb.voiceMute) {
          this.voiceChat.toggleSelfMute();
          return;
        }
      }
    }

    if (this.paused) return;
    if (e.code === kb.jumpSki || e.code === kb.scoreboard || e.code === 'Space' || e.code === 'Tab') {
      e.preventDefault();
    }

    if (e.code === 'Escape') {
      if (this.commsOpen) {
        this.commsOpen = false;
        this.vgsBranch = '';
        return;
      }
      if (this.vehiclePadMenuOpen) {
        this.closeVehiclePadMenu();
        return;
      }
      if (this.commandCircuitOpen) {
        this.closeCommandCircuit();
        return;
      }
      if (this.player.controlledTurretId) {
        this.controlTurret(null);
        return;
      }
      if (this.terminalMenuOpen) {
        this.closeTerminalMenu();
        return;
      }
      this.pause();
      return;
    }

    if (e.code === kb.scoreboard) {
      this.scoreboardVisible = true;
      return;
    }

    if (!e.repeat) {
      if (this.commsOpen) {
        if (e.code === 'KeyV') {
          if (this.vgsBranch === '') {
            this.vgsBranch = 'root';
          } else {
            this.commsOpen = false;
            this.vgsBranch = '';
          }
          return;
        }
        if (this.vgsBranch === 'root') {
          if (e.code === 'KeyG') { this.vgsBranch = 'G'; return; }
          if (e.code === 'KeyF') { this.vgsBranch = 'F'; return; }
          if (e.code === 'KeyA') { this.vgsBranch = 'A'; return; }
          if (e.code === 'KeyR') { this.vgsBranch = 'R'; return; }
        } else if (this.vgsBranch === 'G') {
          if (e.code === 'KeyS') { this.fireQuickComm('S'); return; }
          if (e.code === 'KeyT') { this.fireQuickComm('T'); return; }
        } else if (this.vgsBranch === 'F') {
          if (e.code === 'KeyD') { this.fireQuickComm('D'); return; }
          if (e.code === 'KeyF') { this.fireQuickComm('F'); return; }
          if (e.code === 'KeyC') { this.fireQuickComm('C'); return; }
          if (e.code === 'KeyE') { this.fireQuickComm('E'); return; }
        } else if (this.vgsBranch === 'A') {
          if (e.code === 'KeyA') { this.fireQuickComm('A'); return; }
          if (e.code === 'KeyG') { this.fireQuickComm('R'); return; }
        } else if (this.vgsBranch === 'R') {
          if (e.code === 'KeyG') { this.fireQuickComm('G'); return; }
          if (e.code === 'KeyH') { this.fireQuickComm('H'); return; }
        } else {
          const commKey = KEY_CODE_TO_COMM[e.code];
          if (commKey) {
            this.fireQuickComm(commKey);
            return;
          }
        }
      }
      if (this.controllerSettings.touchControlsMode === 'auto' && this.sawTouchInput) {
        this.sawTouchInput = false;
        this.refreshTouchControlsMode();
      }
      this.activeInputMethod = 'kbm';
      if ((e.code === kb.chatAll || e.code === kb.chatTeam) && !this.terminalMenuOpen && !this.commandCircuitOpen) {
        e.preventDefault();
        this.openChat(e.code === kb.chatTeam ? 'team' : 'all');
        return;
      }
      if (e.code === kb.mute) {
        this.sound.toggleMute();
        return;
      }
      // Spectator mode controls: Space toggles Follow <-> Free-Cam, F focuses Flag Carrier / Rabbit
      if (this.localSpectating) {
        if (e.code === kb.jumpSki) {
          this.spectatorCamMode = this.spectatorCamMode === 'follow' ? 'freecam' : 'follow';
          if (this.spectatorCamMode === 'freecam') {
            const target = this.spectatorTargetId ? this.findActorById(this.spectatorTargetId) : null;
            if (target) {
              this.freeCamPos.x = target.pos.x;
              this.freeCamPos.y = target.pos.y + 8;
              this.freeCamPos.z = target.pos.z + 10;
              this.freeCamYaw = target.yaw;
            }
          } else {
            this.ensureSpectatorTarget();
          }
          return;
        }
        if (e.code === kb.passFlag) {
          this.focusSpectatorOnFlagCarrier();
          return;
        }
        this.keys.add(e.code);
        return;
      }

      // Skip death killcam early with Jump/Ski key
      if (!this.player.alive && this.killcamTimer > 0 && e.code === kb.jumpSki) {
        this.killcamTimer = 0;
        return;
      }

      if (this.terminalMenuOpen) {
        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
          e.preventDefault();
          this.hud.applyTerminalLoadout();
          return;
        }
        if (
          e.code === 'Digit1' ||
          e.code === 'Digit2' ||
          e.code === 'Digit3' ||
          e.code === 'Digit4' ||
          e.code === 'Digit5'
        ) {
          e.preventDefault();
          this.hud.selectTerminalHardpoint(Number(e.code.slice(5)) - 1);
          return;
        }
        if (e.code === kb.interact) {
          this.closeTerminalMenu();
          return;
        }
        return;
      }

      if (e.code === kb.quickComms && !this.terminalMenuOpen && !this.commandCircuitOpen) {
        this.toggleComms();
        return;
      }
      if (e.code === kb.commandCircuit && !this.terminalMenuOpen) {
        this.toggleCommandCircuit();
        return;
      }
      if (e.code === kb.jumpSki) {
        this.triggerJumpTap();
      }
      if (this.vehiclePadMenuOpen) {
        if (e.code === 'Digit1') { this.spawnVehicleAction('scout'); return; }
        if (e.code === 'Digit2') { this.spawnVehicleAction('lpc'); return; }
        if (e.code === 'Digit3') { this.spawnVehicleAction('hpc'); return; }
        if (e.code === kb.interact) { this.closeVehiclePadMenu(); return; }
        return;
      }
      const uiBlocked = this.terminalMenuOpen || this.commandCircuitOpen || this.vehiclePadMenuOpen;
      if (e.code === kb.pack) {
        this.triggerPackAction();
      }
      if (e.code === kb.repairKit) {
        this.triggerRepairKit();
      }
      if (e.code === kb.mine) {
        this.triggerDropMine();
      }
      if (e.code === kb.beacon) {
        this.triggerPlaceBeacon();
      }
      if (e.code === kb.grenade) {
        this.triggerThrowGrenade();
      }
      if (e.code === kb.scope) {
        this.cycleScopeZoom();
      }
      if (e.code === kb.passFlag) {
        this.triggerPassFlag();
      }
      if (e.code === kb.cameraToggle) {
        this.toggleCameraMode();
      }
      if (e.code === kb.weaponInspect && !uiBlocked && this.player.alive && this.cameraMode === '1p' && this.player.vehicleId == null) {
        if (this.world.isInspectingWeapon()) {
          this.world.cancelWeaponInspect();
        } else {
          this.resetScopeZoom();
          this.world.triggerWeaponInspect();
        }
      }
      if (e.code === kb.respawn && !uiBlocked && (this.player.alive || this.activeSettings.mode === 'time_trial')) {
        this.resetScopeZoom();
        if (this.mode === 'offline') {
          this.sim.kOutActor(this.player.id);
          if (this.activeSettings.mode === 'time_trial') {
            this.resetTimeTrialGhostState();
            this.bannerText = 'RUN RESTARTED';
            this.bannerTimer = 1.2;
          }
        } else {
          this.netClient?.sendKOut();
        }
      }
      if (e.code === kb.interact && !this.commandCircuitOpen) {
        this.handleInteract();
      }
    }

    this.keys.add(e.code);

    const slots = this.player.loadoutSlots;
    if (e.code === kb.weapon1 && slots[0]) this.switchPlayerWeapon(slots[0]);
    if (e.code === kb.weapon2 && slots[1]) this.switchPlayerWeapon(slots[1]);
    if (e.code === kb.weapon3 && slots[2]) this.switchPlayerWeapon(slots[2]);
    if (e.code === kb.weapon4 && slots[3]) this.switchPlayerWeapon(slots[3]);
    if (e.code === kb.weapon5 && slots[4]) this.switchPlayerWeapon(slots[4]);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === this.keybinds.pushToTalk) {
      this.voiceChat.setPttHeld(false);
    }
    if (e.code === this.keybinds.scoreboard || e.code === 'Tab') {
      this.scoreboardVisible = false;
    }
    this.keys.delete(e.code);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.paused || this.chatOpen || this.terminalMenuOpen || this.commandCircuitOpen) return;
    if (this.touchControlsActive) return;
    if (e.target !== this.canvas && document.pointerLockElement !== this.canvas) return;
    this.activeInputMethod = 'kbm';
    if (document.pointerLockElement !== this.canvas && e.target === this.canvas) {
      this.requestPointerLockSafe();
    }
    if (this.localSpectating && this.spectatorCamMode === 'follow') {
      if (e.button === 0) this.cycleSpectatorTarget(1);
      if (e.button === 2) this.cycleSpectatorTarget(-1);
      return;
    }
    if (e.button === 0) this.mouseLeft = true;
    if (e.button === 2) this.mouseRight = true;
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.paused || this.chatOpen || document.pointerLockElement !== this.canvas) return;
    const scale = (0.0022 * this.sensitivity) / this.zoomLevel;
    if (this.localSpectating) {
      if (this.spectatorCamMode === 'freecam') {
        this.freeCamYaw -= e.movementX * scale;
        this.freeCamPitch = clamp(this.freeCamPitch - e.movementY * scale, -1.45, 1.45);
      } else {
        this.spectatorOrbitYaw -= e.movementX * scale;
        this.spectatorOrbitPitch = clamp(this.spectatorOrbitPitch - e.movementY * scale, -1.2, 0.7);
      }
      return;
    }
    const dYaw = e.movementX * scale;
    const dPitch = e.movementY * scale;
    this.player.yaw -= dYaw;
    this.player.pitch = Math.max(
      -Math.PI / 2 + 0.04,
      Math.min(Math.PI / 2 - 0.04, this.player.pitch - dPitch)
    );
    this.world.addViewmodelLookSway(dYaw, dPitch);
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    this.cycleWeapon(e.deltaY > 0 ? 1 : -1);
  };

  private readonly handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    const wasOwned = this.pointerLockOwned;
    this.pointerLockOwned = locked;
    if (
      wasOwned &&
      !locked &&
      !this.paused &&
      !this.matchOver &&
      !this.chatOpen &&
      !this.terminalMenuOpen &&
      !this.commandCircuitOpen
    ) {
      this.pause();
    }
  };

  setSensitivity(value: number): void {
    this.sensitivity = value;
  }

  setLeadIndicatorEnabled(enabled: boolean): void {
    this.leadIndicatorEnabled = Boolean(enabled);
  }

  getLeadIndicatorEnabled(): boolean {
    return this.leadIndicatorEnabled;
  }

  setFov(fov: number): void {
    this.world.setFov(fov);
  }

  setQuality(quality: GraphicsQuality): void {
    this.world.setQuality(quality);
    this.telemetry.setEnvironment(
      quality,
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      typeof window !== 'undefined' ? window.innerWidth : 1280,
      typeof window !== 'undefined' ? window.innerHeight : 720
    );
    if (this.paused) {
      this.world.render();
    }
  }

  setAudioSettings(partial: Partial<AudioSettings>): void {
    this.sound.setSettings(partial);
  }

  setMusicState(state: 'menu' | 'gameplay' | 'overtime' | 'none'): void {
    if (state === 'menu') {
      this.sound.unlock();
    }
    this.sound.setMusicState(state);
  }

  getAudioSettings(): AudioSettings {
    return this.sound.getSettings();
  }

  setControllerSettings(partial: Partial<ControllerSettings>): void {
    this.controllerSettings = sanitizeControllerSettings({
      ...this.controllerSettings,
      ...partial,
    });
    this.refreshTouchControlsMode();
  }

  getControllerSettings(): ControllerSettings {
    return { ...this.controllerSettings };
  }

  getGamepadStatus(): GamepadStatus {
    return this.gamepad.getStatus();
  }

  triggerPauseFromTouch(): void {
    if (!this.paused && !this.matchOver) {
      this.pause();
    }
  }

  start(): void {
    this.hud.setLobbyHidden(false);
    this.paused = false;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.sound.unlock();
    this.sound.setPaused(false);
    this.voice.setActiveMap(this.activeMap.id, this.activeMap.name);
    this.voice.ensureLoaded();
    const mapDeployPersonas = this.voice.director.getDeployPersonasForMap(this.activeMap.id);
    const aliveAllies = this.actors.filter(
      (a) => a.id !== this.localPlayerId && a.team === this.player.team && a.alive
    );
    const lead =
      aliveAllies.find((a) => mapDeployPersonas.includes(resolveActorVoicePersona(a))) ??
      aliveAllies[0] ??
      (this.player.alive ? this.player : undefined);
    if (lead) {
      const isLocal = lead.id === this.localPlayerId;
      this.triggerVoice({
        actorId: lead.id,
        actorName: lead.name,
        team: lead.team,
        role: lead.controller === 'human' ? 'player' : lead.role,
        category: 'deploy',
        pos: lead.pos,
        isPlayer: isLocal,
        voicePersona: isLocal ? this.localVoicePersona : resolveActorVoicePersona(lead),
      });
    }
    this.sound.setMusicState(this.ctf.overtime ? 'overtime' : 'gameplay');
    this.refreshTouchControlsMode();
    this.requestPointerLockSafe();
    this.callbacks.onPauseChange(false);

    this.lastTime = performance.now();
    if (!this.running) {
      this.running = true;
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  pause(): void {
    this.paused = true;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.vgsBranch = '';
    this.scoreboardVisible = false;
    // In multiplayer, Esc opens a non-blocking menu — keep match audio alive at lower focus or unpaused
    this.repairBeamActiveTimer = 0;
    this.sound.updateRepairBeamAudio(false);
    if (this.mode === 'offline') {
      this.sound.setPaused(true);
    }
    this.exitPointerLockSafe();
    this.refreshTouchControlsMode();
    this.callbacks.onPauseChange(true);
  }

  restart(): void {
    if (this.mode === 'multiplayer') {
      this.start();
      return;
    }
    this.accumulator = 0;
    this.resetOfflineMatchState();
    this.start();
  }

  dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.detachNetClient(true);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleViewportTransition);
    window.visualViewport?.removeEventListener('resize', this.handleResize);
    document.removeEventListener('fullscreenchange', this.handleViewportTransition);
    document.removeEventListener('webkitfullscreenchange', this.handleViewportTransition);
    if (this.resizeRafId) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = 0;
    }
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('contextmenu', this.handleContextMenu);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('pagehide', this.handlePageHide);
    window.removeEventListener('pointerdown', this.handleGlobalPointerDown, { capture: true });
    window.removeEventListener('gamepadconnected', this.handleGamepadConnectionChange);
    window.removeEventListener('gamepaddisconnected', this.handleGamepadConnectionChange);
    if (this.menuGamepadRafId) {
      cancelAnimationFrame(this.menuGamepadRafId);
      this.menuGamepadRafId = 0;
    }
    this.touchControls?.dispose();
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('touch-controls-active');
    }
    this.flushTelemetry(true);
    this.voiceChat.dispose();
    this.voice.dispose();
    this.sound.dispose();
    this.world.dispose();
  }

  private requestPointerLockSafe(): void {
    if (this.touchControlsActive || this.activeInputMethod !== 'kbm') return;
    try {
      if (document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
        const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      }
    } catch {
      // Ignore pointer lock errors
    }
  }

  private exitPointerLockSafe(): void {
    this.pointerLockOwned = false;
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      // Ignore pointer lock exit errors
    }
  }

  private getPlayerInput(): MoveInput {
    if (this.paused || this.matchOver) {
      this.jumpTapQueued = false;
      return {
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: this.player.yaw,
        pitch: this.player.pitch,
        fire: false,
      };
    }
    const kb = this.keybinds;
    const kbForward = (this.keys.has(kb.moveForward) ? 1 : 0) - (this.keys.has(kb.moveBackward) ? 1 : 0);
    const kbRight = (this.keys.has(kb.moveRight) ? 1 : 0) - (this.keys.has(kb.moveLeft) ? 1 : 0);
    const forward = clamp(kbForward + this.gamepadMoveForward + this.touchMoveForward, -1, 1);
    const right = clamp(kbRight + this.gamepadMoveRight + this.touchMoveRight, -1, 1);
    if (this.terminalMenuOpen || this.commandCircuitOpen) {
      this.jumpTapQueued = false;
      this.packToggleQueued = false;
      this.throwGrenadeQueued = false;
      this.passFlagQueued = false;
      this.useRepairKitQueued = false;
      this.dropMineQueued = false;
      this.placeBeaconQueued = false;
      this.deployPackQueued = false;
      return {
        forward: 0,
        right: 0,
        jumpPressed: false,
        jet: false,
        yaw: this.player.yaw,
        pitch: this.player.pitch,
        fire: false,
      };
    }
    const pilotingVehicle =
      this.player.alive &&
      this.player.vehicleId != null &&
      this.player.vehicleSeat === 0;
    // On-foot Tap-to-Ski stays strictly edge-triggered; piloting a dropship allows continuous [Space] hover-climb (P1-V14-1)
    const jumpPressed = pilotingVehicle
      ? this.jumpTapQueued ||
        this.keys.has(kb.jumpSki) ||
        this.gamepadJumpHeld ||
        this.touchJumpHeld
      : this.jumpTapQueued;
    const packToggle = this.packToggleQueued;
    const throwGrenade = this.throwGrenadeQueued;
    const passFlag = this.passFlagQueued;
    const useRepairKit = this.useRepairKitQueued;
    const dropMine = this.dropMineQueued;
    const placeBeacon = this.placeBeaconQueued;
    const deployPack = this.deployPackQueued;
    this.jumpTapQueued = false;
    this.packToggleQueued = false;
    this.throwGrenadeQueued = false;
    this.passFlagQueued = false;
    this.useRepairKitQueued = false;
    this.dropMineQueued = false;
    this.placeBeaconQueued = false;
    this.deployPackQueued = false;
    return {
      forward,
      right,
      jumpPressed,
      jet:
        this.mouseRight ||
        this.keys.has(kb.jetpack) ||
        (kb.jetpack === 'ShiftLeft' && this.keys.has('ShiftRight')) ||
        this.gamepadJet ||
        this.touchJet,
      yaw: this.player.yaw,
      pitch: this.player.pitch,
      fire: this.mouseLeft || this.gamepadFire || this.touchFire,
      packToggle,
      throwGrenade,
      passFlag,
      useRepairKit,
      dropMine,
      placeBeacon,
      deployPack,
    };
  }

  private findActorById(id: string): ActorState | undefined {
    for (let i = 0; i < this.actors.length; i++) {
      if (this.actors[i].id === id) return this.actors[i];
    }
    return this.actorPool.get(id);
  }

  private computeRelativeDamageAngle(sourcePos: Vec3): number {
    const dx = sourcePos.x - this.player.pos.x;
    const dz = sourcePos.z - this.player.pos.z;
    const fwdX = -Math.sin(this.player.yaw);
    const fwdZ = -Math.cos(this.player.yaw);
    const rightX = Math.cos(this.player.yaw);
    const rightZ = -Math.sin(this.player.yaw);
    const dotFwd = dx * fwdX + dz * fwdZ;
    const dotRight = dx * rightX + dz * rightZ;
    return Math.atan2(dotRight, dotFwd);
  }

  private triggerLocalFireFeedback(weapon: WeaponId, pos: Vec3): void {
    this.world.triggerWeaponRecoil(weapon === 'chaingun' ? 0.03 : 0.095, weapon);
    this.world.spawnMuzzleFlashForPlayer(weapon);
    const fireTrauma = weapon === 'grenade' ? 0.2 : weapon === 'discus' ? 0.16 : 0.045;
    this.world.vfx.addTrauma(fireTrauma);
    this.sound.playWeaponFire(weapon, pos, this.player.pos, true);
    this.rumbleIfGamepad(0.18, 0.08, 45);
  }

  private handleSimEvents(events: SimEvent[], fromNetwork: boolean): void {
    const weaponEvents: WeaponEvent[] = [];
    const ctfEvents: CtfEvent[] = [];
    const baseEvents: BaseSystemEvent[] = [];

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.kind === 'weapon') {
        weaponEvents.push(ev.event);
      } else if (ev.kind === 'ctf') {
        ctfEvents.push(ev.event);
      } else if (ev.kind === 'base') {
        baseEvents.push(ev.event);
      } else if (ev.kind === 'vehicle') {
        const vev = ev.event;
        const vName = VEHICLE_CONFIGS[vev.kind].name;
        if (vev.type === 'vehicle_spawn') {
          if (vev.pilotId === this.localPlayerId) {
            this.sound.playVehicleCue('spawn');
            this.bannerText = `LAUNCHING ${vName.toUpperCase()}`;
            this.bannerTimer = 1.8;
          }
        } else if (vev.type === 'vehicle_board') {
          if (vev.actorId === this.localPlayerId) {
            this.sound.playVehicleCue('board');
            this.bannerText = vev.hijacked
              ? `HIJACKED ${vName.toUpperCase()}!`
              : vev.seatIndex === 0
                ? `PILOTING ${vName.toUpperCase()}`
                : `BOARDED ${vName.toUpperCase()} (PAX ${vev.seatIndex})`;
            this.bannerTimer = 1.8;
          }
        } else if (vev.type === 'vehicle_eject') {
          if (vev.actorId === this.localPlayerId) {
            this.sound.playVehicleCue('eject');
          }
        } else if (vev.type === 'vehicle_impact') {
          this.sound.playVehicleCue('impact', vev.pos);
        } else if (vev.type === 'vehicle_destroyed') {
          this.sound.playVehicleCue('destroyed', vev.pos);
          this.world.spawnExplosion(vev.pos, 11.0, 'mortar');
          const teamName = this.activeMap.bases[vev.team].name;
          this.pushFeed(`${teamName} ${vName} DESTROYED!`, 'alert');
        }
      } else if (ev.kind === 'mode') {
        const mev = ev.event;
        if (mev.type === 'control_point_captured') {
          const teamName = this.activeMap.bases[mev.team].name;
          this.pushFeed(`${mev.actorName} captured ${mev.label} for ${teamName}!`, 'airshot');
          this.bannerText = `${mev.label} CAPTURED (${this.activeMap.bases[mev.team].shortName})`;
          this.bannerTimer = 2.0;
          this.sound.playFlagCue('capture');
        } else if (mev.type === 'overtime_start') {
          this.bannerText = 'OVERTIME — SUDDEN DEATH • NEXT SCORE WINS';
          this.bannerTimer = 4.0;
          this.pushFeed('OVERTIME — SUDDEN DEATH • NEXT SCORE WINS!', 'alert');
          this.sound.setMusicState('overtime');
        } else if (mev.type === 'rabbit_grab') {
          this.pushFeed(`${mev.actorName} IS THE RABBIT — HUNT THEM DOWN!`, 'alert');
          this.bannerText = `${mev.actorName.toUpperCase()} HAS THE RABBIT!`;
          this.bannerTimer = 2.0;
          this.sound.playFlagCue('grab_ally');
        } else if (mev.type === 'rabbit_drop') {
          this.pushFeed(`${mev.actorName} ${mev.passed ? 'tossed' : 'dropped'} the Rabbit flag!`, 'normal');
          this.sound.playFlagCue('drop');
        } else if (mev.type === 'rabbit_return') {
          this.pushFeed('Rabbit flag returned to midfield!', 'alert');
          this.sound.playFlagCue('return');
        } else if (mev.type === 'dnd_structure_scored') {
          const teamName = this.activeMap.bases[mev.scoringTeam].name;
          this.pushFeed(`${teamName} +${mev.points} (${mev.structureKind.toUpperCase()} DESTROYED)`, 'airshot');
        } else if (mev.type === 'time_trial_gate') {
          this.sound.playFlagCue('return');
          if (mev.gateIndex === 0) {
            this.ghostRecorder.reset();
            this.ghostRecorder.record(0, this.player.pos, this.player.yaw, this.player.skiing, this.player.jetting);
            this.lastSplitFeedback = null;
            this.splitFeedbackTimer = 0;
            this.lastSplitDeltaSec = null;
          } else {
            const fb = computeSplitDelta(mev.gateIndex, mev.totalGates, mev.elapsedSec, this.activeGhostRun);
            this.lastSplitFeedback = fb;
            this.splitFeedbackTimer = 2.6;
            this.lastSplitDeltaSec = fb.deltaSec;
          }
          this.bannerText =
            mev.gateIndex === 0
              ? 'TIMER STARTED — GO!'
              : `GATE ${mev.gateIndex + 1} / ${mev.totalGates} • ${mev.elapsedSec.toFixed(2)}s`;
          this.bannerTimer = 1.3;
        } else if (mev.type === 'time_trial_finish') {
          const prevGhostRef = this.activeGhostRun;
          const best = this.saveTimeTrialBest(this.activeMap.id, mev.elapsedSec);
          const finishedGhost = this.ghostRecorder.finalize(
            this.activeMap.id,
            mev.elapsedSec,
            this.modeState.timeTrial.splitTimes
          );
          const { savedNewGhost, nextActiveGhost, finalSplit: finalFb } = finalizeTimeTrialGhostRun(
            prevGhostRef,
            finishedGhost,
            this.modeState.timeTrial.totalGates
          );
          this.activeGhostRun = nextActiveGhost;
          this.lastSplitFeedback = finalFb;
          this.splitFeedbackTimer = 3.0;
          this.lastSplitDeltaSec = finalFb.deltaSec;
          this.sound.playFlagCue('capture');
          this.pushFeed(
            `Time-Trial Complete: ${mev.elapsedSec.toFixed(2)}s (${mev.medal.toUpperCase()}) • PB: ${best.toFixed(2)}s${savedNewGhost ? ' • NEW PB GHOST!' : ''}`,
            'airshot'
          );
          const ttState = this.modeState.timeTrial;
          const avgSpeedMs =
            ttState.speedSamples > 0 ? ttState.speedSumMs / ttState.speedSamples : ttState.peakSpeedMs;
          this.callbacks.onTimeTrialFinish?.({
            mapId: this.activeMap.id,
            elapsedSec: mev.elapsedSec,
            medal: mev.medal,
            peakSpeedMs: ttState.peakSpeedMs,
            avgSpeedMs,
            splitTimes: ttState.splitTimes.slice(),
            ghost: finishedGhost,
          });
        }
      } else if (ev.kind === 'comms') {
        const isLocal = ev.actorId === this.localPlayerId;
        const speakerActor = this.findActorById(ev.actorId);
        this.pushFeed(`[COMMS] ${ev.actorName}: "${ev.text}"`, 'comms');
        this.triggerVoice({
            actorId: ev.actorId,
            actorName: ev.actorName,
            team: ev.team,
            role: ev.role,
            category: 'quick_comms',
            pos: ev.pos,
            isPlayer: isLocal,
            preferredLineId: ev.lineId,
            voicePersona: isLocal
              ? this.localVoicePersona
              : resolveActorVoicePersona(speakerActor ?? { name: ev.actorName }),
          });
      } else if (ev.kind === 'team_order') {
        this.teamOrders[ev.team] = ev.order;
        if (ev.team === this.player.team) {
          const msg = ev.order
            ? `[CMD] ${ev.issuerName}: ${ev.order.kind.replace('_', ' ').toUpperCase()}`
            : `[CMD] ${ev.issuerName}: Squad orders cleared`;
          this.pushFeed(msg, 'comms');
        }
      } else if (ev.kind === 'roster') {
        const teamName = this.activeMap.bases[ev.team].name;
        if (ev.action === 'join') {
          this.pushFeed(`${ev.actorName} joined ${teamName}`, 'normal');
        } else if (ev.action === 'leave') {
          this.pushFeed(`${ev.actorName} left the match`, 'normal');
        } else if (ev.action === 'team_switch') {
          this.pushFeed(`${ev.actorName} switched to ${teamName}`, 'alert');
        }
      }
    }

    if (weaponEvents.length > 0) {
      this.handleWeaponEvents(weaponEvents, fromNetwork);
    }
    if (baseEvents.length > 0) {
      this.handleBaseEvents(baseEvents);
    }
    if (ctfEvents.length > 0) {
      this.handleCtfEvents(ctfEvents, fromNetwork);
    }
  }

  private pickFriendlySpeaker(preferRole?: 'defender' | 'chaser' | 'raider'): ActorState | undefined {
    if (preferRole) {
      const exact = this.actors.find(
        (a) => a.id !== this.localPlayerId && a.team === this.player.team && a.alive && a.role === preferRole
      );
      if (exact) return exact;
    }
    return (
      this.actors.find((a) => a.id !== this.localPlayerId && a.team === this.player.team && a.alive) ??
      this.actors.find((a) => a.id !== this.localPlayerId && a.team === this.player.team)
    );
  }

  private handleBaseEvents(events: BaseSystemEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'outpost_captured') {
        const teamName = this.activeMap.bases[ev.team].name;
        this.pushFeed(`${ev.actorName} captured the Midfield Outpost for ${teamName}!`, 'airshot');
        this.bannerText = `${teamName.toUpperCase()} CONTROLS MIDFIELD OUTPOST`;
        this.bannerTimer = 2.6;
        this.sound.playVehicleCue('outpost_flip');
      } else if (ev.type === 'vehicle_pad_down') {
        const teamName = this.activeMap.bases[ev.team].name;
        this.pushFeed(`${teamName} Vehicle Pad DESTROYED!`, 'alert');
      } else if (ev.type === 'vehicle_pad_up') {
        const teamName = this.activeMap.bases[ev.team].name;
        this.pushFeed(`${teamName} Vehicle Pad REPAIRED!`, 'normal');
      } else if (ev.type === 'generator_down') {
        const teamName = this.activeMap.bases[ev.team].name;
        const genPos = this.activeMap.bases[ev.team].generator;
        const isOwn = ev.team === this.player.team;
        this.pushFeed(
          isOwn
            ? `OUR GENERATOR IS DOWN! Terminals & Turrets Offline!`
            : `${teamName} Generator DESTROYED!`,
          'alert'
        );
        if (ev.attackerId === this.localPlayerId) {
          this.telemetry.recordBaseEvent('generator_kill');
          this.bannerText = 'GENERATOR DOWN!';
          this.bannerTimer = 2.3;
        }
        this.sound.playExplosion(genPos, this.player.pos, 'mortar');
        this.world.spawnExplosion(genPos, 12, 'mortar', { x: 0, y: 1, z: 0 }, 'metal');
        const speaker = this.pickFriendlySpeaker(isOwn ? 'defender' : 'raider');
        if (speaker) {
          this.triggerVoice({
            actorId: speaker.id,
            actorName: speaker.name,
            team: speaker.team,
            role: speaker.controller === 'human' ? 'player' : speaker.role,
            category: 'gen_down',
            preferredLineId: isOwn ? 'gen_down_01' : 'gen_down_02',
            pos: speaker.pos,
            voicePersona: resolveActorVoicePersona(speaker),
          });
        }
      } else if (ev.type === 'generator_up') {
        const isOwn = ev.team === this.player.team;
        if (ev.repairerId === this.localPlayerId) {
          this.telemetry.recordBaseEvent('generator_repair');
        }
        this.pushFeed(
          isOwn
            ? `Our Generator is BACK ONLINE — Base Defenses Restored!`
            : `${this.activeMap.bases[ev.team].name} Generator restored.`,
          'alert'
        );
        if (isOwn) {
          const speaker = this.pickFriendlySpeaker('defender');
          if (speaker) {
            this.triggerVoice({
              actorId: speaker.id,
              actorName: speaker.name,
              team: speaker.team,
              role: speaker.controller === 'human' ? 'player' : speaker.role,
              category: 'gen_up',
              pos: speaker.pos,
              voicePersona: resolveActorVoicePersona(speaker),
            });
          }
        }
      } else if (ev.type === 'turret_down') {
        const isIndoor = ev.turretId.endsWith('_turret_2');
        if (ev.attackerId === this.localPlayerId) {
          this.telemetry.recordBaseEvent('turret_kill');
          this.pushFeed(isIndoor ? 'Enemy Indoor Defense Turret destroyed!' : 'Enemy Defense Turret destroyed!', 'alert');
        } else if (ev.team === this.player.team) {
          this.telemetry.recordBaseEvent('turret_death');
          this.pushFeed(isIndoor ? 'Friendly Indoor Defense Turret destroyed!' : 'Friendly Watchtower Turret destroyed!', 'alert');
        }
      } else if (ev.type === 'turret_up') {
        const isIndoor = ev.turretId.endsWith('_turret_2');
        if (ev.team === this.player.team) {
          this.pushFeed(isIndoor ? 'Friendly Indoor Defense Turret restored!' : 'Friendly Watchtower Turret restored!', 'alert');
        }
      } else if (ev.type === 'radar_down') {
        if (ev.team === this.player.team) {
          this.pushFeed('WARNING: Friendly Base Radar offline (220m range)!', 'alert');
        } else if (ev.attackerId === this.localPlayerId) {
          this.pushFeed('Enemy Base Radar Sensor destroyed!', 'alert');
        }
      } else if (ev.type === 'radar_up') {
        if (ev.team === this.player.team) {
          this.pushFeed('Friendly Base Radar restored (520m range)!', 'alert');
        }
      } else if (ev.type === 'terminal_down') {
        if (ev.team === this.player.team) {
          this.pushFeed('WARNING: Friendly Armory Inventory Terminal destroyed!', 'alert');
        } else if (ev.attackerId === this.localPlayerId) {
          this.pushFeed('Enemy Armory Inventory Terminal destroyed!', 'alert');
        }
      } else if (ev.type === 'terminal_up') {
        if (ev.team === this.player.team) {
          this.pushFeed('Friendly Armory Inventory Terminal restored!', 'alert');
        }
      } else if (ev.type === 'terminal_resupply') {
        if (ev.actorId === this.localPlayerId) {
          // HP delta is tracked per-tick via recordTerminalHealDelta() so pass 0 here to prevent double counting
          this.telemetry.recordTerminalUse(0, ev.ammoRefilled);
          this.sound.playPackCue('terminal');
        }
      }
    }
  }

  private handleWeaponEvents(events: WeaponEvent[], fromNetwork: boolean): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'fire') {
        const isLocal = ev.shooterId === this.localPlayerId;
        if (isLocal) {
          if (ev.isBeltGrenade) {
            this.telemetry.recordBeltGrenadeThrown();
          } else {
            this.telemetry.recordShot(ev.weapon);
          }
          // In multiplayer, local fire VFX/SFX already played instantaneously on cosmetic prediction
          if (!fromNetwork) {
            this.triggerLocalFireFeedback(ev.weapon, ev.pos);
          }
        } else {
          const shooter = this.findActorById(ev.shooterId);
          const dir = shooter ? getLookDirection(shooter.yaw, shooter.pitch) : { x: 0, y: 0, z: -1 };
          this.world.triggerActorRecoil(ev.shooterId, ev.weapon === 'chaingun' ? 0.35 : 0.92);
          this.world.spawnMuzzleFlashForActor(ev.shooterId, ev.pos, dir, ev.weapon);

          this.sound.playWeaponFire(ev.weapon, ev.pos, this.player.pos, false);
        }
      } else if (ev.type === 'beam') {
        this.world.vfx.spawnLaserBeam(ev.from, ev.to, ev.team);
      } else if (ev.type === 'repair_beam') {
        this.world.vfx.spawnRepairBeam(ev.from, ev.to);
        if (ev.actorId === this.localPlayerId) {
          this.repairBeamActiveTimer = 0.14;
          this.repairBeamIsLocal = true;
        } else {
          const dBeam = Math.hypot(
            ev.to.x - this.player.pos.x,
            ev.to.y - this.player.pos.y,
            ev.to.z - this.player.pos.z
          );
          if (dBeam < 42 && !this.repairBeamIsLocal) {
            this.repairBeamActiveTimer = 0.14;
            this.repairBeamPos.x = ev.to.x;
            this.repairBeamPos.y = ev.to.y;
            this.repairBeamPos.z = ev.to.z;
          }
        }
        const repairer = this.findActorById(ev.actorId);
        if (repairer && repairer.controller === 'bot' && repairer.team === this.player.team) {
          const ownGen = this.baseSystems.teams[this.player.team].generator;
          if (ownGen.health < ownGen.maxHealth * 0.9 && Math.hypot(ev.to.x - ownGen.pos.x, ev.to.z - ownGen.pos.z) < 5) {
            this.triggerVoice({
              actorId: repairer.id,
              actorName: repairer.name,
              team: repairer.team,
              role: repairer.role,
              category: 'repair_gen',
              pos: repairer.pos,
              voicePersona: resolveActorVoicePersona(repairer),
            });
          }
        }
      } else if (ev.type === 'flag_concuss') {
        if (ev.attackerId === this.localPlayerId) {
          this.bannerText = 'FLAG CONCUSSED!';
          this.bannerTimer = 2.0;
        }
      } else if (ev.type === 'bounce') {
        if (ev.weapon === 'blaster') {
          this.world.spawnBlasterRicochet(ev.pos, ev.normal);
          this.sound.playTacticalCue('blaster_ricochet', ev.pos, false);
        } else {
          this.sound.playBounce(ev.pos, this.player.pos, ev.surface ?? 'rock');
        }
      } else if (ev.type === 'elf_beam') {
        this.world.spawnElfBeam(ev.from, ev.to, ev.team);
        this.sound.playTacticalCue('elf_zap', ev.to, ev.shooterId === this.localPlayerId);
      } else if (ev.type === 'target_paint') {
        this.world.spawnTargeterBeam(ev.from, ev.to, ev.team);
        if (ev.shooterId === this.localPlayerId) {
          this.sound.playTacticalCue('targeter_paint', undefined, true);
        }
      } else if (ev.type === 'crater') {
        const isLocal = ev.victimId === this.localPlayerId;
        this.sound.playTacticalCue('crater_thud', ev.pos, isLocal);
        if (isLocal) {
          this.rumbleIfGamepad(0.45, 0.85, 150);
        }
        if (isLocal) {
          this.world.vfx.addTrauma(clamp(ev.damage / 55, 0.2, 0.85));
          if (ev.lethal) {
            this.bannerText = 'CRATERED!';
            this.bannerTimer = 2.2;
          }
        }
        if (ev.lethal) {
          const victim = this.findActorById(ev.victimId);
          this.triggerActorDeathScream(victim, ev.pos, isLocal);
          if (isLocal) {
            this.combatStreaks.onDeath();
            this.telemetry.recordDeath(ev.pos.x, ev.pos.z);
            this.sound.playDeath(0.22);
            this.damageIndicatorTimer = 0;
            if (!this.localSpectating) {
              this.killcamTimer = 2.5;
              this.killcamKillerId = null;
              this.killcamWeapon = this.player.weapon;
              this.killcamDistM = 0;
            }
          }
          this.pushFeed(`${victim?.name ?? 'Trooper'} cratered!`, 'alert');
        }
      } else if (ev.type === 'repair_kit_use') {
        this.sound.playTacticalCue('repair_kit', ev.pos, ev.actorId === this.localPlayerId);
        if (ev.actorId === this.localPlayerId) {
          this.pushFeed('Field Repair Kit activated (+35% HP)', 'normal');
        }
      } else if (ev.type === 'drop_pickup') {
        if (ev.actorId === this.localPlayerId) {
          this.sound.playTacticalCue('drop_pickup', undefined, true);
          const parts: string[] = [];
          if (ev.ammoAdded > 0) parts.push(`+${ev.ammoAdded} ${WEAPONS[ev.weapon]?.name ?? ev.weapon}`);
          if (ev.grenadesAdded > 0) parts.push(`+${ev.grenadesAdded} Grenade`);
          if (ev.minesAdded > 0) parts.push(`+${ev.minesAdded} Mine`);
          if (ev.repairKitAdded) parts.push('+1 Repair Kit');
          if (parts.length > 0) this.pushFeed(`Scavenged: ${parts.join(', ')}`, 'normal');
        }
      } else if (ev.type === 'mine_throw') {
        this.sound.playTacticalCue('mine_throw', ev.pos, ev.actorId === this.localPlayerId);
      } else if (ev.type === 'mine_arm') {
        this.sound.playTacticalCue('mine_arm', ev.pos, false);
      } else if (ev.type === 'mine_explode') {
        this.sound.playTacticalCue('mine_disc_boom', ev.pos, false);
      } else if (ev.type === 'beacon_place') {
        this.sound.playTacticalCue('beacon_place', ev.pos, ev.actorId === this.localPlayerId);
        if (ev.actorId === this.localPlayerId) {
          this.pushFeed('Beacon deployed (18m spot +15% dmg)', 'normal');
        }
      } else if (ev.type === 'deploy_place') {
        this.sound.playTacticalCue('deploy_place', ev.pos, ev.actorId === this.localPlayerId);
        if (ev.actorId === this.localPlayerId) {
          this.bannerText = `DEPLOYED ${ev.kind.replace('_', ' ').toUpperCase()}`;
          this.bannerTimer = 1.8;
        }
      } else if (ev.type === 'deploy_fail') {
        if (ev.actorId === this.localPlayerId) {
          this.bannerText = ev.reason;
          this.bannerTimer = 1.8;
          this.sound.playDryFire();
        }
      } else if (ev.type === 'deploy_destroyed') {
        this.world.spawnExplosion(ev.pos, 5.5, 'plasma', { x: 0, y: 1, z: 0 }, 'metal');
        if (ev.attackerId === this.localPlayerId) {
          this.pushFeed(`Destroyed enemy ${ev.kind.replace('_', ' ')}`, 'alert');
        }
      } else if (ev.type === 'explode') {
        const normal = ev.normal ?? { x: 0, y: 1, z: 0 };
        const surface = ev.surface ?? getSurfaceType(ev.pos, this.world.colliders);
        this.world.spawnExplosion(ev.pos, ev.radius, ev.weapon, normal, surface);
        if (ev.radius > 0) {
          const heavy = ev.weapon === 'grenade' || ev.weapon === 'mortar';
          const expKind: 'discus' | 'grenade' | 'mortar' | 'plasma' =
            ev.weapon === 'mortar'
              ? 'mortar'
              : ev.weapon === 'plasma'
                ? 'plasma'
                : ev.weapon === 'grenade'
                  ? 'grenade'
                  : 'discus';
          this.sound.playExplosion(ev.pos, this.player.pos, expKind);
          const dist = Math.hypot(
            ev.pos.x - this.player.pos.x,
            ev.pos.y - this.player.pos.y,
            ev.pos.z - this.player.pos.z
          );
          if (dist < 36) {
            const norm = 1 - dist / 36;
            this.world.vfx.addTrauma(norm * norm * (heavy ? 0.65 : 0.42));
          }
        } else {
          this.sound.playBulletImpact(ev.pos, surface);
        }
      } else if (ev.type === 'hit') {
        if (ev.attackerId === this.localPlayerId) {
          const isSelfHit = ev.victimId === this.localPlayerId;
          this.telemetry.recordHit(ev.weapon, ev.damage, ev.direct, ev.airshot, isSelfHit);
          if (isSelfHit && ev.weapon === 'grenade' && this.player.armorClass === 'light' && ev.damage <= 8.5) {
            this.bannerText = 'NITRON BOOST!';
            this.bannerTimer = 1.6;
          }
        }
        const hitVictimActor = this.findActorById(ev.victimId);
        const weaponBypassesShield = !ev.mineDisc && Boolean(WEAPONS[ev.weapon]?.bypassesShield);
        if (
          ev.attackerId !== ev.victimId &&
          !weaponBypassesShield &&
          (ev.shieldAbsorbed ||
            (hitVictimActor && hitVictimActor.pack === 'shield' && hitVictimActor.packActive)) &&
          (ev.victimId === this.localPlayerId || Boolean(hitVictimActor?.pos))
        ) {
          this.sound.playPackCue(
            'shield_hit',
            ev.victimId === this.localPlayerId ? undefined : hitVictimActor?.pos
          );
        }
        if (ev.attackerId === this.localPlayerId && ev.victimId !== this.localPlayerId) {
          this.hitmarkerTimer = 0.24;
          this.hitmarkerAirshot = ev.airshot || Boolean(ev.mineDisc);
          this.rumbleIfGamepad(
            this.hitmarkerAirshot ? 0.55 : 0.45,
            this.hitmarkerAirshot ? 0.3 : 0.2,
            this.hitmarkerAirshot ? 85 : 70
          );
          if (ev.mineDisc) {
            this.accolade = {
              label: 'MINE-DISC!',
              subtext:
                ev.damage > 0
                  ? `${Math.round(ev.damage)} DMG • AIR/FIELD DETONATION`
                  : 'SHIELD ABSORBED • AIR/FIELD DETONATION',
              tier: 'mine_disc',
              timeLeft: 2.4,
            };
            this.sound.playAirshotChime(true);
            this.pushFeed('MINE-DISC! Direct mine detonation!', 'airshot');
          } else if (ev.airshot) {
            const info = classifyMidairAccolade(ev.weapon);
            const distM =
              ev.hitDistance !== undefined
                ? ev.hitDistance
                : hitVictimActor
                  ? Math.hypot(
                      hitVictimActor.pos.x - this.player.pos.x,
                      hitVictimActor.pos.y - this.player.pos.y,
                      hitVictimActor.pos.z - this.player.pos.z
                    )
                  : 0;
            const victimSpeedMs =
              ev.victimSpeed !== undefined
                ? ev.victimSpeed
                : hitVictimActor
                  ? Math.hypot(hitVictimActor.vel.x, hitVictimActor.vel.y, hitVictimActor.vel.z)
                  : 0;
            const roundedDist = Math.round(distM);
            const roundedSpeed = Math.round(victimSpeedMs);
            this.accolade = {
              label: info.label,
              subtext: `${roundedDist}m • ${roundedSpeed} m/s`,
              tier: info.tier,
              timeLeft: 2.4,
            };
            if (ev.weapon === 'discus' && ev.direct) {
              this.combatStreaks.recordSkillMedal('blue_plate', `${roundedDist}m • ${roundedSpeed} m/s`);
            }
            this.sound.playAirshotChime(info.isBluePlateChime);
            this.pushFeed(
              `${info.label} Mid-aired ${hitVictimActor?.name ?? 'enemy'} (${roundedDist}m @ ${roundedSpeed} m/s)`,
              'airshot'
            );
          } else {
            this.sound.playHitmarker(ev.direct);
          }
        }
        if (ev.victimId === this.localPlayerId) {
          if (ev.damage > 0) {
            this.sound.playDamageTaken(ev.damage);
            this.rumbleIfGamepad(0.35, 0.75, 130);
            this.world.vfx.addTrauma(clamp(ev.damage / 75, 0.12, 0.55));
          } else if (ev.shieldAbsorbed) {
            this.rumbleIfGamepad(0.18, 0.3, 85);
            this.world.vfx.addTrauma(0.08);
          }
          const src = ev.shooterPos ?? this.findActorById(ev.attackerId)?.pos;
          if (src && ev.attackerId !== this.localPlayerId) {
            this.damageIndicatorAngle = this.computeRelativeDamageAngle(src);
            this.damageIndicatorTimer = 0.85;
          }
        } else {
          const victim = this.findActorById(ev.victimId);
          const src = ev.shooterPos ?? this.findActorById(ev.attackerId)?.pos;
          if (victim) {
            const dx = src ? victim.pos.x - src.x : 0;
            const dz = src ? victim.pos.z - src.z : 1;
            this.world.triggerActorHitFlinch(victim.id, dx, dz, clamp(ev.damage / 55, 0.35, 1.0));

          }
        }
      } else if (ev.type === 'kill') {
        const attacker = this.findActorById(ev.attackerId);
        const victim = this.findActorById(ev.victimId);
        const isVictimLocal = victim ? victim.id === this.localPlayerId : ev.victimId === this.localPlayerId;
        this.triggerActorDeathScream(victim, ev.victimPos ?? victim?.pos ?? this.player.pos, isVictimLocal);
        if (attacker && victim && attacker.id !== victim.id) {
          const isAttackerLocal = attacker.id === this.localPlayerId;
          if (isAttackerLocal) {
            this.telemetry.recordKill(ev.weapon, victim.pos.x, victim.pos.z);
            this.killConfirmTimer = 0.45;
            this.hitmarkerTimer = Math.max(this.hitmarkerTimer, 0.35);
            this.sound.playKillConfirm();
          }
          const ownFlagNow = this.ctf.flags[this.player.team];
          const wasEnemyCarrier =
            victim.team !== this.player.team &&
            ownFlagNow.status === 'CARRIED' &&
            ownFlagNow.carrierId === victim.id;
          const enemyBaseCenter = this.activeMap.bases[victim.team].center;
          const distToEnemyBase = Math.hypot(
            victim.pos.x - enemyBaseCenter.x,
            victim.pos.z - enemyBaseCenter.z
          );
          const isFlagSavior = wasEnemyCarrier && distToEnemyBase <= FLAG_SAVIOR_RADIUS_M;
          if (isAttackerLocal) {
            const isBluePlateKill = Boolean(ev.airshot && ev.weapon === 'discus');
            const streak = this.combatStreaks.recordKill(this.matchClockSec, {
              isFlagSavior,
              isBluePlate: isBluePlateKill,
              subtext: isFlagSavior ? `${Math.round(distToEnemyBase)}m FROM ENEMY STAND` : undefined,
            });
            if (streak && !(isBluePlateKill && streak.label === 'BLUE PLATE SPECIAL!')) {
              this.sound.playAirshotChime(streak.accent === 'gold');
            }
          }
          if (wasEnemyCarrier && isAttackerLocal) {
            this.bannerText = isFlagSavior ? 'FLAG SAVIOR!' : 'FLAG DEFENDER!';
            this.bannerTimer = 2.2;
          }
          if (attacker.team === this.player.team && (ev.airshot || wasEnemyCarrier)) {
            this.triggerVoice({
              actorId: attacker.id,
              actorName: attacker.name,
              team: attacker.team,
              role: attacker.controller === 'human' ? 'player' : attacker.role,
              category: ev.airshot ? 'skyshot' : 'carrier_down',
              pos: attacker.pos,
              isPlayer: isAttackerLocal,
              voicePersona: isAttackerLocal ? this.localVoicePersona : resolveActorVoicePersona(attacker),
            });
          }
        }
        if (victim && victim.id === this.localPlayerId) {
          this.combatStreaks.onDeath();
          this.telemetry.recordDeath(victim.pos.x, victim.pos.z);
          this.sound.playDeath(0.22);
          this.damageIndicatorTimer = 0;
          if (!this.localSpectating) {
            this.killcamTimer = 2.5;
            if (attacker && attacker.id !== victim.id) {
              this.killcamKillerId = attacker.id;
              this.killcamWeapon = ev.weapon;
              this.killcamDistM = Math.round(
                Math.hypot(
                  attacker.pos.x - victim.pos.x,
                  attacker.pos.y - victim.pos.y,
                  attacker.pos.z - victim.pos.z
                )
              );
            } else {
              // Self-kill / cratering / K-out: still run 3P ragdoll body-watch camera
              this.killcamKillerId = null;
              this.killcamWeapon = ev.weapon;
              this.killcamDistM = 0;
            }
          }
        }
        const weaponName = WEAPONS[ev.weapon].name;
        if (attacker && victim) {
          if (attacker.id === victim.id) {
            this.pushFeed(`${victim.name} cratered (${weaponName})`, 'normal');
          } else if (ev.teamkill) {
            this.pushFeed(
              `[TK] ${attacker.name} teamkilled ${victim.name} [${weaponName}]`,
              'alert'
            );
          } else {
            this.pushFeed(
              `${attacker.name} eliminated ${victim.name} [${weaponName}]`,
              ev.airshot ? 'airshot' : 'normal'
            );
          }
        }
      }
    }
  }

  private handleCtfEvents(events: CtfEvent[], fromNetwork: boolean): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'flag_grab') {
        const flagName = this.activeMap.bases[ev.team].name;
        this.pushFeed(`${ev.actorName} took the ${flagName} flag!`, 'alert');
        this.sound.playFlagCue(ev.team === this.player.team ? 'grab_enemy' : 'grab_ally');
        this.world.vfx.spawnFlagBurst(this.ctf.flags[ev.team].pos, ev.team);
        const grabber = this.findActorById(ev.actorId);
        if (ev.team === this.player.team) {
          const ally =
            this.actors.find(
              (a) => a.id !== this.localPlayerId && a.team === this.player.team && a.alive
            ) ??
            this.actors.find((a) => a.id !== this.localPlayerId && a.team === this.player.team);
          if (ally) {
            const persona = resolveActorVoicePersona(ally);
            this.triggerVoice({
                actorId: ally.id,
                actorName: ally.name,
                team: ally.team,
                role: ally.controller === 'human' ? 'player' : ally.role,
                category: 'flag_grab',
                preferredLineId: persona === 'heavy_m' ? 'flag_grab_04' : 'flag_grab_03',
                pos: ally.pos,
                voicePersona: persona,
              });
          }
        } else if (grabber) {
          const isLocal = grabber.id === this.localPlayerId;
          const persona = isLocal ? this.localVoicePersona : resolveActorVoicePersona(grabber);
          this.triggerVoice({
              actorId: grabber.id,
              actorName: grabber.name,
              team: grabber.team,
              role: grabber.controller === 'human' ? 'player' : grabber.role,
              category: 'flag_grab',
              preferredLineId: persona === 'recon_f' ? 'flag_grab_02' : 'flag_grab_01',
              pos: grabber.pos,
              isPlayer: isLocal,
              voicePersona: persona,
            });
        }
        if (ev.actorId === this.localPlayerId) {
          this.telemetry.recordFlagEvent('grab');
          this.bannerText = 'YOU HAVE THE ENEMY FLAG!';
          this.bannerTimer = 2.0;
        }
      } else if (ev.type === 'flag_drop') {
        if (ev.actorId === this.localPlayerId) {
          this.telemetry.recordFlagEvent(ev.passed ? 'pass' : 'drop');
        }
        const flagName = this.activeMap.bases[ev.team].name;
        this.pushFeed(
          ev.passed
            ? `${ev.actorName} passed the ${flagName} flag!`
            : ev.concussed
              ? `${ev.actorName} was concussed and dropped the ${flagName} flag!`
              : `${ev.actorName} dropped the ${flagName} flag!`,
          'alert'
        );
        this.sound.playFlagCue('drop');
        if (!ev.autoReturned && !ev.passed) {
          const speaker = this.pickFriendlySpeaker('chaser');
          if (speaker) {
            this.triggerVoice({
              actorId: speaker.id,
              actorName: speaker.name,
              team: speaker.team,
              role: speaker.controller === 'human' ? 'player' : speaker.role,
              category: 'flag_drop',
              preferredLineId: ev.team === this.player.team ? 'flag_drop_02' : 'flag_drop_01',
              pos: speaker.pos,
              voicePersona: resolveActorVoicePersona(speaker),
            });
          }
        }
      } else if (ev.type === 'flag_return') {
        if (ev.byActorName === this.player.name) this.telemetry.recordFlagEvent('return');
        const flagName = this.activeMap.bases[ev.team].name;
        const msg = ev.byActorName
          ? `${ev.byActorName} returned the ${flagName} flag!`
          : `The ${flagName} flag returned to base.`;
        this.pushFeed(msg, 'alert');
        this.sound.playFlagCue('return');
        this.world.vfx.spawnFlagBurst(this.ctf.flags[ev.team].basePos, ev.team);
        if (ev.team === this.player.team) {
          const speaker = this.pickFriendlySpeaker('defender');
          if (speaker) {
            this.triggerVoice({
              actorId: speaker.id,
              actorName: speaker.name,
              team: speaker.team,
              role: speaker.controller === 'human' ? 'player' : speaker.role,
              category: 'flag_return',
              pos: speaker.pos,
              voicePersona: resolveActorVoicePersona(speaker),
            });
          }
        }
      } else if (ev.type === 'flag_capture') {
        const teamName = this.activeMap.bases[ev.scoringTeam].name;
        this.pushFeed(
          `${ev.actorName} CAPTURED the flag for ${teamName}! (${ev.newScore}/${this.activeSettings.scoreLimit})`,
          'airshot'
        );
        this.bannerText = `${teamName.toUpperCase()} SCORES!`;
        this.bannerTimer = 2.4;
        this.sound.playFlagCue('capture');
        this.world.vfx.spawnFlagBurst(this.activeMap.bases[ev.scoringTeam].flagStand, ev.scoringTeam);
        const capper = this.findActorById(ev.actorId);
        if (capper) {
          const isLocal = capper.id === this.localPlayerId;
          if (isLocal) this.telemetry.recordFlagEvent('capture');
          this.world.triggerActorCelebrate(capper.id);
          this.triggerVoice({
              actorId: capper.id,
              actorName: capper.name,
              team: capper.team,
              role: capper.controller === 'human' ? 'player' : capper.role,
              category: 'flag_capture',
              pos: capper.pos,
              isPlayer: isLocal,
              voicePersona: isLocal ? this.localVoicePersona : resolveActorVoicePersona(capper),
            });
        }
      } else if (ev.type === 'match_end' && !fromNetwork) {
        this.matchOver = true;
        this.paused = true;
        this.accumulator = 0;
        this.sound.setPaused(true);
        const localWon =
          ev.winner === this.player.team ||
          (this.activeSettings.mode === 'time_trial' && this.sim.getMatchSummary().timeTrial?.medal !== 'none');
        this.sound.playMatchSting(localWon ? 'victory' : 'defeat');
        this.exitPointerLockSafe();
        const payload = this.sim.getMatchSummary(this.loadTimeTrialBest(this.activeMap.id));
        this.lastMatchSummary = payload;
        const title = payload.winnerActorName
          ? this.activeSettings.mode === 'time_trial'
            ? `COURSE COMPLETE — ${payload.timeTrial?.medal.toUpperCase() ?? 'FINISH'}`
            : `${payload.winnerActorName.toUpperCase()} WINS!`
          : ev.winner === 'draw'
            ? 'MATCH DRAW'
            : `${this.activeMap.bases[ev.winner].name.toUpperCase()} VICTORY`;
        this.flushTelemetry(false);
        const summary =
          this.activeSettings.mode === 'time_trial' && payload.timeTrial
            ? `Time: ${payload.timeTrial.elapsedSec.toFixed(2)}s • Peak: ${payload.timeTrial.peakSpeedMs.toFixed(1)} m/s • Avg: ${payload.timeTrial.avgSpeedMs.toFixed(1)} m/s`
            : `${payload.modeName} on ${payload.mapName} — Crimson ${this.ctf.score.crimson_talon} : ${this.ctf.score.azure_spire} Azure`;
        this.callbacks.onMatchEnd(title, summary, undefined, payload);
      }
    }
  }

  private stepLocalFoleyAndTimers(
    dt: number,
    playerWasAlive: boolean,
    playerWasGrounded: boolean,
    playerPrevVy: number,
    playerWasJetting: boolean,
    playerPrevSkiChain: number,
    playerPrevDiscusCd: number,
    playerPrevHealth: number,
    playerPrevVehicleHealth = 0
  ): void {
    this.enforceScopeZoomInvariant();
    if (!playerWasAlive && this.player.alive) {
      this.damageIndicatorTimer = 0;
      if (this.terminalMenuOpen) {
        this.closeTerminalMenu();
      }
      this.sound.playRespawn();
    } else if (this.terminalMenuOpen && this.player.alive) {
      const termHit = findActorTerminal(this.baseSystems, this.player, this.deployables);
      if (!termHit || !termHit.powered) {
        this.closeTerminalMenu();
      }
    }

    // Homing Missile Lock warning detection & throttled cockpit chirp (STARCREST-097)
    // Evaluated outside `if (this.player.alive)` so death/spectate/match-end clears warning immediately.
    this.missileLockWarnCooldown = Math.max(0, this.missileLockWarnCooldown - dt);
    const activeVeh =
      this.player.vehicleId != null
        ? this.vehicles.find((vh) => vh.id === this.player.vehicleId && vh.active) ?? null
        : null;
    if (this.player.alive && !this.localSpectating && !this.matchOver) {
      this.missileLockWarning = detectMissileLockWarning(
        this.projectiles,
        this.player.id,
        this.player.team,
        this.player.pos,
        activeVeh ? activeVeh.id : null,
        activeVeh ? activeVeh.pos : null
      );
      if (this.missileLockWarning && this.missileLockWarnCooldown <= 0 && !(this.mode === 'offline' && this.paused)) {
        this.sound.playMissileLockWarn();
        this.missileLockWarnCooldown = 0.42;
      }
    } else {
      this.missileLockWarning = false;
    }

    // Friendly Armory Force-Field pass shimmer cue (STARCREST-097)
    // Evaluated outside `if (this.player.alive)` so death clears prevLocalForceFieldPos cleanly.
    this.forceFieldPassCooldown = Math.max(0, this.forceFieldPassCooldown - dt);
    if (this.player.alive && !this.localSpectating) {
      if (
        this.prevLocalForceFieldPos &&
        this.forceFieldPassCooldown <= 0 &&
        this.baseSystems.teams[this.player.team]?.generator.online &&
        didCrossTeamForceField(
          this.prevLocalForceFieldPos,
          this.player.pos,
          this.world.colliders.boxes,
          this.player.team
        )
      ) {
        this.sound.playForceFieldPass();
        this.forceFieldPassCooldown = 0.45;
      }
      if (!this.prevLocalForceFieldPos) {
        this.prevLocalForceFieldPos = { x: this.player.pos.x, y: this.player.pos.y, z: this.player.pos.z };
      } else {
        this.prevLocalForceFieldPos.x = this.player.pos.x;
        this.prevLocalForceFieldPos.y = this.player.pos.y;
        this.prevLocalForceFieldPos.z = this.player.pos.z;
      }
    } else {
      this.prevLocalForceFieldPos = null;
    }

    if (this.player.alive) {
      const surface = getSurfaceType(this.player.pos, this.world.colliders, this.activeMap);
      const horizSpeed = Math.hypot(this.player.vel.x, this.player.vel.z);

      if (
        playerWasGrounded &&
        !this.player.grounded &&
        this.player.vel.y > 4.0 &&
        !this.player.jetting
      ) {
        this.sound.playJump();
      }
      if (this.player.skiChain > playerPrevSkiChain) {
        this.sound.playSkiCatch(
          Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z)
        );
        this.rumbleIfGamepad(0.12, 0.0, 28);
      }
      if (!playerWasGrounded && this.player.grounded && playerPrevVy < -3.5) {
        const impact = -playerPrevVy;
        this.sound.playLanding(impact, surface, this.player.skiing);
        this.world.triggerLandingDip(impact);
      }
      if (!playerWasJetting && this.player.jetting) {
        this.sound.playJetIgnite();
      } else if (playerWasJetting && !this.player.jetting) {
        this.sound.playJetStop();
      }
      if (
        this.player.weapon === 'discus' &&
        playerPrevDiscusCd > 0 &&
        this.player.weaponCooldown === 0 &&
        this.player.ammo.discus > 0
      ) {
        this.sound.playDiscusReady();
      }
      if (this.player.grounded && !this.player.skiing && horizSpeed > 1.8) {
        this.footstepDist += horizSpeed * dt;
        if (this.footstepDist >= 2.45) {
          this.footstepDist = 0;
          this.sound.playFootstep(surface);
        }
      } else {
        this.footstepDist = Math.min(this.footstepDist, 1.4);
      }

      if (this.player.skiing && this.player.grounded && horizSpeed > 12) {
        this.playerSkiSprayAccum += dt;
        if (this.playerSkiSprayAccum >= 0.045) {
          this.playerSkiSprayAccum = 0;
          const yawRate = Math.abs(this.player.yaw - this.prevYaw) / Math.max(1e-4, dt);
          this.world.vfx.spawnSkiSpray(this.player.pos, this.player.vel, surface, yawRate * 0.5);
        }
      }
      if (this.player.jetting) {
        this.playerJetEmberAccum += dt;
        if (this.playerJetEmberAccum >= 0.06) {
          this.playerJetEmberAccum = 0;
          this.world.vfx.spawnJetEmber(this.player.pos, this.player.vel);
        }
      }

      const curLocalVeh =
        this.player.vehicleId != null
          ? getVehicleById(this.vehicles, this.player.vehicleId)
          : null;
      const vehRepaired = Boolean(
        curLocalVeh &&
          curLocalVeh.active &&
          curLocalVeh.team === this.player.team &&
          curLocalVeh.health > playerPrevVehicleHealth + 0.01
      );
      const localPadState = getLocalRepairPadState(
        this.player,
        this.activeMap,
        this.baseSystems,
        this.activeSettings.mode,
        this.vehicles
      );
      this.playerHealing =
        this.player.health > playerPrevHealth + 0.01 ||
        vehRepaired ||
        Boolean(localPadState?.repairing);
    } else {
      this.playerHealing = false;
    }

    this.repairMoteAccum += dt;
    if (this.repairMoteAccum >= 0.14) {
      this.repairMoteAccum = 0;
      for (let pIdx = 0; pIdx < this.activeRepairPads.length; pIdx++) {
        const pad = this.activeRepairPads[pIdx];
        for (let aIdx = 0; aIdx < this.actors.length; aIdx++) {
          const a = this.actors[aIdx];
          if (!a.alive) continue;
          const d = Math.hypot(a.pos.x - pad.x, a.pos.z - pad.z);
          if (d < 4.5 && Math.abs(a.pos.y - pad.y) < 3.5) {
            this.world.vfx.spawnRepairMote(pad);
            break;
          }
        }
      }
    }

    // Outdoor Nanite Repair Pads (STARCREST-163): generator-gated idle + active trooper/vehicle emerald nanite motes
    const usesBase = MODE_META[this.activeSettings.mode].usesBaseSystems;
    this.activeOutdoorRepairByTeam.crimson_talon = false;
    this.activeOutdoorRepairByTeam.azure_spire = false;
    if (usesBase) {
      this.outdoorRepairIdleMoteAccum += dt;
      this.outdoorRepairActiveMoteAccum += dt;
      const emitIdle = this.outdoorRepairIdleMoteAccum >= 0.55;
      const emitActive = this.outdoorRepairActiveMoteAccum >= 0.09;
      if (emitIdle) this.outdoorRepairIdleMoteAccum = 0;
      if (emitActive) this.outdoorRepairActiveMoteAccum = 0;

      const troopRSq = REPAIR_PAD_TROOPER_RADIUS * REPAIR_PAD_TROOPER_RADIUS;
      const vehRSq = REPAIR_PAD_VEHICLE_RADIUS * REPAIR_PAD_VEHICLE_RADIUS;

      for (let i = 0; i < this.activeOutdoorRepairPads.length; i++) {
        const entry = this.activeOutdoorRepairPads[i];
        if (!this.baseSystems.teams[entry.team].generator.online) continue;
        const pad = entry.pos;
        const camDistSq =
          (pad.x - this.player.pos.x) * (pad.x - this.player.pos.x) +
          (pad.z - this.player.pos.z) * (pad.z - this.player.pos.z);

        let repairingTrooper = false;
        let repairingVehPos: Vec3 | null = null;

        for (let aIdx = 0; aIdx < this.actors.length; aIdx++) {
          const a = this.actors[aIdx];
          if (!a.alive || a.team !== entry.team || a.vehicleId != null) continue;
          const dx = a.pos.x - pad.x;
          const dz = a.pos.z - pad.z;
          if (dx * dx + dz * dz <= troopRSq && Math.abs(a.pos.y - pad.y) <= REPAIR_PAD_TROOPER_DY) {
            const maxEn =
              a.maxEnergy > 0
                ? a.maxEnergy
                : getActorMaxEnergy(a.armorClass ?? 'medium', a.pack ?? 'shield');
            if (a.health < a.maxHealth - 0.01 || a.energy < maxEn - 0.01) {
              repairingTrooper = true;
              break;
            }
          }
        }
        for (let vIdx = 0; vIdx < this.vehicles.length; vIdx++) {
          const v = this.vehicles[vIdx];
          if (!v.active || v.health <= 0 || v.team !== entry.team) continue;
          const dx = v.pos.x - pad.x;
          const dz = v.pos.z - pad.z;
          if (dx * dx + dz * dz <= vehRSq && Math.abs(v.pos.y - pad.y) <= REPAIR_PAD_VEHICLE_DY) {
            let needs = v.health < v.maxHealth - 0.01;
            if (!needs) {
              const occIds: Array<string | null> = [v.pilotId, ...v.passengerIds];
              for (let o = 0; o < occIds.length && !needs; o++) {
                const oid = occIds[o];
                if (!oid) continue;
                const occ = this.actors.find((a) => a.id === oid);
                if (occ && occ.alive && occ.team === entry.team) {
                  const maxEn =
                    occ.maxEnergy > 0
                      ? occ.maxEnergy
                      : getActorMaxEnergy(occ.armorClass ?? 'medium', occ.pack ?? 'shield');
                  if (occ.health < occ.maxHealth - 0.01 || occ.energy < maxEn - 0.01) {
                    needs = true;
                  }
                }
              }
            }
            if (needs) {
              repairingVehPos = v.pos;
              break;
            }
          }
        }

        const isRepairing = repairingTrooper || repairingVehPos !== null;
        this.activeOutdoorRepairByTeam[entry.team] = isRepairing;

        if (isRepairing && emitActive && camDistSq <= 140 * 140) {
          if (repairingVehPos) {
            this.world.vfx.spawnRepairMote(repairingVehPos, 1.35);
            this.world.vfx.spawnRepairMote(pad, 1.25);
          } else {
            this.world.vfx.spawnRepairMote(pad, 1.0);
          }
        } else if (emitIdle && camDistSq <= 90 * 90) {
          this.world.vfx.spawnRepairMote(pad, 0.9);
        }
      }
    }

    if (this.dryFireTimer > 0) this.dryFireTimer = Math.max(0, this.dryFireTimer - dt);
    if (this.hitmarkerTimer > 0) this.hitmarkerTimer = Math.max(0, this.hitmarkerTimer - dt);
    if (this.killConfirmTimer > 0) this.killConfirmTimer = Math.max(0, this.killConfirmTimer - dt);
    if (this.damageIndicatorTimer > 0) {
      this.damageIndicatorTimer = Math.max(0, this.damageIndicatorTimer - dt);
    }
    if (this.bannerTimer > 0) this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    if (this.accolade) {
      this.accolade.timeLeft = Math.max(0, this.accolade.timeLeft - dt);
      if (this.accolade.timeLeft <= 0) {
        this.accolade = null;
      }
    }
    for (let i = this.feed.length - 1; i >= 0; i--) {
      this.feed[i].timeLeft -= dt;
      if (this.feed[i].timeLeft <= 0) {
        this.feed.splice(i, 1);
      }
    }
  }

  private stepSimulation(dt: number, nowMs: number): void {
    const playerWasAlive = this.player.alive;
    const playerWasGrounded = this.player.grounded;
    const playerPrevVy = this.player.vel.y;
    const playerWasJetting = this.player.jetting;
    const playerPrevSkiChain = this.player.skiChain;
    const playerPrevDiscusCd = this.player.weapon === 'discus' ? this.player.weaponCooldown : 0;
    const playerPrevHealth = this.player.health;
    const playerPrevMaxHealth = this.player.maxHealth;
    const playerPrevVeh =
      this.player.vehicleId != null ? getVehicleById(this.vehicles, this.player.vehicleId) : null;
    const playerPrevVehicleHealth = playerPrevVeh ? playerPrevVeh.health : 0;

    const input = this.getPlayerInput();
    if (input.fire && this.player.alive && !this.player.controlledTurretId) {
      this.world.cancelWeaponInspect();
    }
    if (input.fire && this.player.alive && !this.player.controlledTurretId && this.dryFireTimer <= 0) {
      const wCfg = WEAPONS[this.player.weapon];
      const packBlocked = Boolean(wCfg.requiresPack && this.player.pack !== wCfg.requiresPack);
      const energyOnly = isEnergyOnlyWeapon(this.player.weapon);
      const minEn = wCfg.minEnergy ?? wCfg.energyCost ?? 0;
      const readyToFire = this.player.weaponCooldown <= 0;
      const lowEnergy = readyToFire && energyOnly && !wCfg.isTargeter && this.player.energy < minEn;
      const outOfAmmo = readyToFire && !energyOnly && this.player.ammo[this.player.weapon] <= 0;
      if (packBlocked || lowEnergy || outOfAmmo) {
        this.dryFireTimer = 0.35;
        this.sound.playDryFire();
      }
    }

    if (this.mode === 'offline') {
      const inputs = new Map<string, PlayerCommand>();
      if (!this.localSpectating) {
        const cmd: PlayerCommand = {
          ...input,
          seq: this.offlineCmdSeq++,
          tick: this.sim.tick + 1,
          weapon: this.player.weapon,
        };
        inputs.set(this.player.id, cmd);
      }

      const events = this.sim.step(dt, inputs);
      this.actors = this.sim.actors;
      this.vehicles = this.sim.vehicles;
      this.projectiles = this.sim.projectiles;
      this.ctf = this.sim.ctf;
      this.baseSystems = this.sim.baseSystems;
      this.modeState = this.sim.modeState;
      this.mines = this.sim.mines;
      this.beacons = this.sim.beacons;
      this.deployables = this.sim.deployables;
      syncDeployableColliders(this.world.colliders, this.world.staticColliderBoxCount, this.deployables);
      this.droppedPacks = this.sim.droppedPacks;
      this.paintedTargets = this.sim.paintedTargets;
      this.teamOrders = this.sim.teamOrders;
    this.voice.setLocalTeam(this.player.team);
      this.world?.setViewmodelTeamAndClass(this.player.team, this.player.armorClass);
      this.handleSimEvents(events, false);
      if (
        this.activeSettings.mode === 'time_trial' &&
        this.modeState.timeTrial.started &&
        !this.modeState.timeTrial.finished
      ) {
        this.ghostRecorder.record(
          this.modeState.timeTrial.elapsedSec,
          this.player.pos,
          this.player.yaw,
          this.player.skiing,
          this.player.jetting
        );
      }
    } else if (!this.localSpectating) {
      const localPilotedVeh =
        this.player.vehicleId != null && this.player.vehicleSeat === 0
          ? getVehicleById(this.vehicles, this.player.vehicleId)
          : null;
      const { bundle, firedCosmetic } = this.predictor.recordAndPredict(
        this.player,
        input,
        dt,
        this.world.colliders,
        nowMs,
        getActiveForceFields(this.baseSystems, this.activeSettings.mode),
        localPilotedVeh
      );
      this.predictor.stepCosmeticProjectiles(dt);
      this.netClient?.sendInputPacket(bundle);

      if (firedCosmetic) {
        this.triggerLocalFireFeedback(firedCosmetic.weapon, firedCosmetic.pos);
      }
    }

    const enemyFlagForTel = this.ctf.flags[getEnemyTeam(this.player.team)];
    const carryingForTel =
      enemyFlagForTel.status === 'CARRIED' && enemyFlagForTel.carrierId === this.localPlayerId;
    const stepSpeedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    this.telemetry.recordPlayerStep(
      dt,
      this.player.pos.x,
      this.player.pos.y,
      this.player.pos.z,
      stepSpeedMs,
      this.player.alive,
      this.player.skiing,
      this.player.jetting,
      !this.player.grounded,
      this.player.skiChain,
      this.player.outOfBounds,
      carryingForTel,
      this.player.armorClass ?? 'medium'
    );
    const termNow = this.player.alive ? findActorTerminal(this.baseSystems, this.player, this.deployables) : null;
    const atPoweredTerm = Boolean(termNow && termNow.powered);
    if (
      playerWasAlive &&
      this.player.alive &&
      atPoweredTerm &&
      !(this.player.pack === 'repair' && this.player.packActive) &&
      this.player.maxHealth === playerPrevMaxHealth &&
      this.player.health > playerPrevHealth + 0.01
    ) {
      this.telemetry.recordTerminalHealDelta(this.player.health - playerPrevHealth);
    }
    this.stepLocalFoleyAndTimers(
      dt,
      playerWasAlive,
      playerWasGrounded,
      playerPrevVy,
      playerWasJetting,
      playerPrevSkiChain,
      playerPrevDiscusCd,
      playerPrevHealth,
      playerPrevVehicleHealth
    );
  }

  private readonly loop = (now: number): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawFrameMs = this.lastTime > 0 ? now - this.lastTime : 16.667;
    const dt = clampDelta(rawFrameMs / 1000);
    this.lastTime = now;

    this.pollControllers(dt);

    // In multiplayer, simulation & networking keep running even while Esc pause menu is open
    const shouldStep =
      this.mode === 'multiplayer' ? true : !this.paused && !this.matchOver;

    let simStepMs = 0;
    if (shouldStep) {
      const simT0 = performance.now();
      this.accumulator += dt;
      while (
        this.accumulator >= PHYSICS.FIXED_DT &&
        (this.mode === 'multiplayer' || (!this.paused && !this.matchOver))
      ) {
        this.stepSimulation(PHYSICS.FIXED_DT, now);
        this.accumulator -= PHYSICS.FIXED_DT;
      }
      simStepMs = performance.now() - simT0;
    }

    if (this.mode === 'multiplayer' && this.netClient) {
      this.telemetryPingTimer += dt;
      if (this.telemetryPingTimer >= 0.5) {
        this.telemetryPingTimer = 0;
        this.telemetry.recordPing(this.netClient.getPingMs());
      }
    }

    if (this.mode === 'multiplayer') {
      this.predictor.decayRenderOffset(dt);
      this.applyInterpolatedSnapshot(now);
    }

    // Step chat message fade & death killcam countdown
    for (let i = this.chatMessages.length - 1; i >= 0; i--) {
      this.chatMessages[i].timeLeft = Math.max(0, this.chatMessages[i].timeLeft - dt);
    }
    if (this.killcamTimer > 0) {
      this.killcamTimer = Math.max(0, this.killcamTimer - dt);
      if (this.player.alive) this.killcamTimer = 0;
    }
    if (this.vehiclePadMenuOpen) {
      const pad = this.baseSystems.teams[this.player.team].vehiclePad;
      if (!this.player.alive || this.localSpectating || this.player.vehicleId != null || !isActorNearVehiclePad(this.player, pad.pos)) {
        this.closeVehiclePadMenu();
      }
    }
    if (this.localSpectating && this.spectatorCamMode === 'freecam' && !this.paused && !this.chatOpen) {
      const kb = this.keybinds;
      const fwd = clamp(
        (this.keys.has(kb.moveForward) ? 1 : 0) -
          (this.keys.has(kb.moveBackward) ? 1 : 0) +
          this.gamepadMoveForward +
          this.touchMoveForward,
        -1,
        1
      );
      const rgt = clamp(
        (this.keys.has(kb.moveRight) ? 1 : 0) -
          (this.keys.has(kb.moveLeft) ? 1 : 0) +
          this.gamepadMoveRight +
          this.touchMoveRight,
        -1,
        1
      );
      const up =
        (this.keys.has('KeyE') || this.touchJet || this.gamepadJet ? 1 : 0) -
        (this.keys.has('KeyQ') ? 1 : 0);
      const turbo = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 3.0 : 1.0;
      const flySpeed = 48 * turbo * dt;
      const look = getLookDirection(this.freeCamYaw, this.freeCamPitch);
      const rx = Math.cos(this.freeCamYaw);
      const rz = -Math.sin(this.freeCamYaw);
      this.freeCamPos.x = clamp(this.freeCamPos.x + (look.x * fwd + rx * rgt) * flySpeed, -this.activeMap.hardBoundary, this.activeMap.hardBoundary);
      this.freeCamPos.z = clamp(this.freeCamPos.z + (look.z * fwd + rz * rgt) * flySpeed, -this.activeMap.hardBoundary, this.activeMap.hardBoundary);
      this.freeCamPos.y += (look.y * fwd + up) * flySpeed;
      const minY = this.activeMap.getHeight(this.freeCamPos.x, this.freeCamPos.z) + 1.2;
      if (this.freeCamPos.y < minY) this.freeCamPos.y = minY;
    }

    const speedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const carveRight = this.paused
      ? 0
      : clamp(
          (this.keys.has(this.keybinds.moveRight) ? 1 : 0) -
            (this.keys.has(this.keybinds.moveLeft) ? 1 : 0) +
            this.gamepadMoveRight +
            this.touchMoveRight,
          -1,
          1
        );
    const yawRate = dt > 1e-4 ? (this.player.yaw - this.prevYaw) / dt : 0;
    this.prevYaw = this.player.yaw;

    const camFx = this.world.updateCameraDynamics(
      speedMs,
      this.player.skiing && !this.paused,
      carveRight,
      dt
    );

    this.syncCamera(camFx);

    this.world.camera.getWorldDirection(this.tmpCamFwd);
    this.tmpCamUp.set(0, 1, 0).applyQuaternion(this.world.camera.quaternion).normalize();
    this.tmpListenerPos.x = this.world.camera.position.x;
    this.tmpListenerPos.y = this.world.camera.position.y;
    this.tmpListenerPos.z = this.world.camera.position.z;
    this.tmpListenerFwd.x = this.tmpCamFwd.x;
    this.tmpListenerFwd.y = this.tmpCamFwd.y;
    this.tmpListenerFwd.z = this.tmpCamFwd.z;
    this.tmpListenerUp.x = this.tmpCamUp.x;
    this.tmpListenerUp.y = this.tmpCamUp.y;
    this.tmpListenerUp.z = this.tmpCamUp.z;
    this.sound.updateListener(
      this.tmpListenerPos,
      this.tmpListenerFwd,
      this.tmpListenerUp,
      this.player.vel
    );

    const surface = getSurfaceType(this.player.pos, this.world.colliders, this.activeMap);
    const playerCls = ARMOR_CLASSES[this.player.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
    const playerDragDecel = estimateAerodynamicDragDecel(
      this.player.vel,
      playerCls.airDragCoeff,
      getAerodynamicPostureMult(this.player.skiing, this.player.jetting),
      playerCls.maxSkiSpeed,
      playerCls.airDragLinear
    );
    this.sound.updateLocalLoops({
      skiing: this.player.skiing,
      grounded: this.player.grounded,
      jetting: this.player.jetting,
      energy: this.player.energy,
      maxEnergy: this.player.maxEnergy > 0 ? this.player.maxEnergy : PHYSICS.MAX_ENERGY,
      speedMs,
      altitudeY: this.player.pos.y,
      carveRate: yawRate,
      dragIntensity: clamp(playerDragDecel / 5.5, 0, 1),
      surface,
      chaingunSpinNorm:
        this.player.weapon === 'chaingun'
          ? this.player.chaingunSpin / WEAPONS.chaingun.spinUp
          : 0,
      healing: this.playerHealing,
      alive: this.player.alive,
      paused: this.mode === 'offline' ? this.paused : false,
      dt,
      vehicleKind: (() => {
        const v = this.player.vehicleId != null
          ? this.vehicles.find((vh) => vh.id === this.player.vehicleId && vh.active)
          : undefined;
        return v ? v.kind : null;
      })(),
      vehicleSpeedMs: (() => {
        const v = this.player.vehicleId != null
          ? this.vehicles.find((vh) => vh.id === this.player.vehicleId && vh.active)
          : undefined;
        return v ? Math.hypot(v.vel.x, v.vel.y, v.vel.z) : 0;
      })(),
      vehicleBoosting: (() => {
        const v = this.player.vehicleId != null
          ? this.vehicles.find((vh) => vh.id === this.player.vehicleId && vh.active)
          : undefined;
        return Boolean(v && v.pilotId === this.player.id && (this.mouseRight || this.keys.has(this.keybinds.jetpack) || this.gamepadJet || this.touchJet));
      })(),
      mapId: this.activeMap.id,
    });

    if (this.repairBeamActiveTimer > 0) {
      this.repairBeamActiveTimer = Math.max(0, this.repairBeamActiveTimer - dt);
      if (this.repairBeamActiveTimer <= 0) {
        this.repairBeamIsLocal = false;
      }
    }
    const localRepairDeadOrOff =
      this.repairBeamIsLocal &&
      (!this.player.alive ||
        this.player.pack !== 'repair' ||
        !this.player.packActive ||
        this.player.energy <= 0.2);
    if (localRepairDeadOrOff || (this.mode === 'offline' && this.paused)) {
      this.repairBeamActiveTimer = 0;
      this.repairBeamIsLocal = false;
    }
    this.sound.updateRepairBeamAudio(
      this.repairBeamActiveTimer > 0 && this.player.alive,
      this.repairBeamIsLocal ? undefined : this.repairBeamPos
    );

    this.audioRepairPadsScratch.length = 0;
    for (let i = 0; i < this.activeRepairPads.length; i++) {
      this.audioRepairPadsScratch.push(this.activeRepairPads[i]);
    }
    if (MODE_META[this.activeSettings.mode].usesBaseSystems) {
      for (let i = 0; i < this.activeOutdoorRepairPads.length; i++) {
        const entry = this.activeOutdoorRepairPads[i];
        if (this.baseSystems.teams[entry.team].generator.online) {
          this.audioRepairPadsScratch.push(entry.pos);
        }
      }
    }
    this.sound.updateWorldEmitters(
      this.projectiles,
      this.actors,
      this.ctf.flags,
      this.audioRepairPadsScratch,
      this.localPlayerId,
      this.player.team,
      this.resolveAudioSurface
    );

    this.world.updateSunShadowFocus(this.player.pos);
    this.voice.step(dt);

    // Grounded base-perimeter breach detection (zero random chatter!)
    if (!this.paused && !this.matchOver) {
      if (this.player.alive && this.player.skiing && speedMs >= 70 && !this.speedDemonAwarded) {
        this.speedDemonAwarded = true;
        this.bannerText = 'SPEED DEMON!';
        this.bannerTimer = 1.8;
      } else if (speedMs < 30) {
        this.speedDemonAwarded = false;
      }
      this.baseAttackCheckAccum += dt;
      if (this.baseAttackCheckAccum >= 1.0) {
        this.baseAttackCheckAccum = 0;
        const ownBase = this.activeMap.bases[this.player.team].center;
        const intruder = this.actors.find(
          (a) =>
            a.alive &&
            a.team !== this.player.team &&
            Math.hypot(a.pos.x - ownBase.x, a.pos.z - ownBase.z) < 58
        );
        if (intruder) {
          const defender = this.actors.find(
            (a) =>
              a.id !== this.localPlayerId &&
              a.team === this.player.team &&
              a.alive &&
              (a.role === 'defender' || a.role === 'chaser')
          );
          if (defender) {
            this.triggerVoice({
              actorId: defender.id,
              actorName: defender.name,
              team: defender.team,
              role: defender.role,
              category: 'base_attack',
              pos: defender.pos,
              voicePersona: resolveActorVoicePersona(defender),
            });
          }
        }
      }
    }

    const effectiveThirdPerson = this.cameraMode === '3p' && this.zoomLevel === 1;
    // Always sync local actor while dead so 1P deaths render the 0.65s momentum ragdoll tumble (P1-V14-3)
    const showLocalActor = effectiveThirdPerson || !this.player.alive;
    this.world.syncActors(
      this.actors,
      dt,
      this.localPlayerId,
      (actorId) => this.voice.getActorVoicePulse(actorId),
      showLocalActor
    );
    this.world.syncFlags(this.ctf.flags, dt, this.activeSettings.mode);
    this.world.syncModeObjectives(this.activeSettings.mode, this.modeState, dt);
    if (this.splitFeedbackTimer > 0) {
      this.splitFeedbackTimer = Math.max(0, this.splitFeedbackTimer - dt);
    }
    if (this.activeSettings.mode === 'time_trial' && this.activeGhostRun) {
      const ttElapsed = this.modeState.timeTrial.started ? this.modeState.timeTrial.elapsedSec : 0;
      const gSample = sampleGhostRun(this.activeGhostRun, ttElapsed);
      this.world.updateTimeTrialGhost(gSample, this.activeGhostRun.source, dt);
    } else {
      this.world.updateTimeTrialGhost(null, 'gold_par', dt);
    }
    this.world.syncBaseSystems(
      this.baseSystems,
      dt,
      this.player.controlledTurretId,
      this.activeSettings.mode,
      this.activeOutdoorRepairByTeam
    );
    const hideVehId =
      this.player.alive && this.player.vehicleId != null && this.player.vehicleSeat === 0 && this.cameraMode === '1p'
        ? this.player.vehicleId
        : null;
    this.world.syncVehicles(this.vehicles, dt, hideVehId);
    this.world.syncProjectiles(this.projectiles);
    this.world.syncTacticalObjects(
      this.mines,
      this.beacons,
      this.deployables,
      this.droppedPacks,
      this.paintedTargets,
      dt
    );
    this.matchClockSec += dt;
    this.combatStreaks.step(dt);
    // Stamp biome-tinted terrain ski carve tracks for fast grounded skiing actors (STARCREST-113)
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.vehicleId != null || !a.grounded || !a.skiing) continue;
      const spd = Math.hypot(a.vel.x, a.vel.z);
      if (spd < 18) continue;
      const terrainY = this.activeMap.getHeight(a.pos.x, a.pos.z);
      if (Math.abs(a.pos.y - terrainY) >= 1.25) continue;
      const last = this.lastSkiTrackPosByActor.get(a.id);
      if (!last || Math.hypot(a.pos.x - last.x, a.pos.z - last.z) >= 2.4) {
        const n = this.activeMap.getNormal(a.pos.x, a.pos.z);
        this.world.vfx.spawnSkiTrack({ x: a.pos.x, y: terrainY, z: a.pos.z }, n, a.vel);
        if (last) {
          last.x = a.pos.x;
          last.z = a.pos.z;
        } else {
          this.lastSkiTrackPosByActor.set(a.id, { x: a.pos.x, z: a.pos.z });
        }
      }
    }
    this.world.updateVfx(dt);
    this.world.setViewmodelTeamAndClass(this.player.team, this.player.armorClass);
    this.world.updateViewmodel(
      this.player.weapon,
      dt,
      speedMs,
      this.player.alive,
      this.player.chaingunSpin,
      this.localSpectating || effectiveThirdPerson || this.zoomLevel > 1 || Boolean(this.player.controlledTurretId) || (this.player.vehicleId != null && this.player.vehicleSeat === 0),
      carveRight
    );

    const renT0 = performance.now();
    this.world.render();
    const renderMs = performance.now() - renT0;
    if (!this.paused || this.mode === 'multiplayer') {
      const rs = this.world.getLiveRenderStats();
      this.telemetry.recordFrame(
        rawFrameMs,
        simStepMs,
        renderMs,
        rs.calls,
        rs.triangles,
        rs.geometries,
        rs.textures
      );
    }
    if (this.mode === 'multiplayer') {
      this.voiceChat.tick(dt, (actorId) => this.actorPool.get(actorId)?.pos ?? null);
    }
    const hudSnap = this.buildHudSnapshot();
    this.hud.render(hudSnap);
    if (this.touchControls) {
      const showPad =
        this.touchControlsActive &&
        !this.paused &&
        !this.matchOver &&
        !this.terminalMenuOpen &&
        !this.commandCircuitOpen &&
        !this.vehiclePadMenuOpen &&
        !this.chatOpen;
      this.touchControls.setVisible(showPad);
      if (showPad) {
        this.touchControls.updateState({
          pack: hudSnap.pack,
          packActive: hudSnap.packActive,
          beltGrenades: hudSnap.beltGrenades,
          repairKits: hudSnap.repairKits,
          repairKitActive: hudSnap.repairKitActive,
          mines: hudSnap.mines,
          beacons: hudSnap.beacons,
          zoomLevel: hudSnap.zoomLevel,
          cameraMode: hudSnap.cameraMode,
          pilotingTurret: Boolean(hudSnap.controlledTurretLabel),
          showTerminalPill: Boolean(
            (hudSnap.interactPrompt?.visible &&
              hudSnap.interactPrompt.kind !== 'repair_pad' &&
              hudSnap.interactPrompt.powered &&
              !hudSnap.interactPrompt.menuOpen) ||
              Boolean(hudSnap.vehicleHud) ||
              (hudSnap.terminalPrompt?.visible && hudSnap.terminalPrompt.powered && !hudSnap.terminalPrompt.menuOpen) ||
              !hudSnap.alive
          ),
          carryingEnemyFlag: hudSnap.carryingEnemyFlag,
          commsOpen: hudSnap.commsOpen,
          showVoicePtt: this.mode === 'multiplayer' && Boolean(hudSnap.voice?.enabled),
          voiceTransmitting: Boolean(hudSnap.voice?.transmitting),
        });
      }
    }
  };

  private findActivePilotedTurret(): { pos: Vec3; label: string; yOff: number; fwdOff: number } | null {
    const tid = this.player.controlledTurretId;
    if (!tid || !this.player.alive) return null;
    const sys = this.baseSystems.teams[this.player.team];
    for (let i = 0; i < sys.turrets.length; i++) {
      const t = sys.turrets[i];
      if (t.id === tid && t.online && !t.destroyed) {
        const spec = TURRET_SPECS[t.turretKind ?? 'plasma'];
        if (t.indoor) {
          return { pos: t.pos, label: spec.label, yOff: -0.45, fwdOff: 0.45 };
        }
        const prefix = i === 0 ? 'WEST ' : i === 1 ? 'EAST ' : '';
        return { pos: t.pos, label: `${prefix}${spec.label}`, yOff: 2.95, fwdOff: 1.55 };
      }
    }
    const out = this.baseSystems.midfieldOutpost;
    if (out.owner === this.player.team && out.turret.id === tid && out.turret.online && !out.turret.destroyed) {
      return { pos: out.turret.pos, label: TURRET_SPECS.mortar.label, yOff: 2.85, fwdOff: 1.55 };
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (d.active && d.kind === 'turret' && d.id === tid && d.online) {
        // Offset cleanly above deployable turret head box (y+1.04..1.46) and forward of pivot
        return { pos: d.pos, label: `DEPLOY TURRET #${d.numId}`, yOff: 1.95, fwdOff: 0.72 };
      }
    }
    return null;
  }

  private syncCamera(fx: CameraFxOffsets): void {
    if (this.world.isShowcaseCameraActive()) return;

    // 1. Spectator Camera (Follow-Cam & 6-DOF Free-Cam)
    if (this.localSpectating) {
      if (this.spectatorCamMode === 'freecam') {
        this.world.camera.position.set(this.freeCamPos.x, this.freeCamPos.y, this.freeCamPos.z);
        this.world.camera.rotation.order = 'YXZ';
        this.world.camera.rotation.y = this.freeCamYaw;
        this.world.camera.rotation.x = this.freeCamPitch;
        this.world.camera.rotation.z = 0;
        this.world.camera.updateMatrixWorld();
        return;
      }
      this.ensureSpectatorTarget();
      const target = this.spectatorTargetId ? this.findActorById(this.spectatorTargetId) : null;
      if (target) {
        const orbitDist = 7.2;
        const look = getLookDirection(this.spectatorOrbitYaw, this.spectatorOrbitPitch);
        const tx = target.pos.x;
        const ty = target.pos.y + 1.8;
        const tz = target.pos.z;
        let cx = tx - look.x * orbitDist;
        let cy = ty - look.y * orbitDist + 1.0;
        let cz = tz - look.z * orbitDist;
        const minY = this.activeMap.getHeight(cx, cz) + 0.6;
        if (cy < minY) cy = minY;
        this.world.camera.position.set(cx, cy, cz);
        this.world.camera.lookAt(tx, ty, tz);
        this.world.camera.updateMatrixWorld();
        return;
      }
    }

    // 2. Death Killcam: 0.65s Ragdoll Body-Watch lead-in -> smooth Killer orbit (STARCREST-089)
    if (!this.player.alive && this.killcamTimer > 0) {
      const elapsedDeath = 2.5 - this.killcamTimer;
      const bodyPos =
        this.world.getActorDeathPos(this.localPlayerId) ??
        (elapsedDeath < 0.65 || !this.killcamKillerId ? this.player.pos : null);
      if (bodyPos && (elapsedDeath < 0.65 || !this.killcamKillerId)) {
        const look = getLookDirection(this.player.yaw, -0.15);
        let cx = bodyPos.x - look.x * 6.0;
        let cy = bodyPos.y + 2.8;
        let cz = bodyPos.z - look.z * 6.0;
        const minY = this.activeMap.getHeight(cx, cz) + 0.7;
        if (cy < minY) cy = minY;
        this.world.camera.position.set(cx, cy, cz);
        this.world.camera.lookAt(bodyPos.x, bodyPos.y + 0.7, bodyPos.z);
        this.world.camera.updateMatrixWorld();
        return;
      }
      const killer = this.killcamKillerId ? this.findActorById(this.killcamKillerId) : null;
      if (killer) {
        const angle = Math.max(0, elapsedDeath - 0.65) * 0.55;
        const dist = 6.5;
        let cx = killer.pos.x + Math.sin(angle) * dist;
        let cz = killer.pos.z + Math.cos(angle) * dist;
        let cy = killer.pos.y + 3.2;
        const minY = this.activeMap.getHeight(cx, cz) + 0.7;
        if (cy < minY) cy = minY;
        this.world.camera.position.set(cx, cy, cz);
        this.world.camera.lookAt(killer.pos.x, killer.pos.y + 1.4, killer.pos.z);
        this.world.camera.updateMatrixWorld();
        return;
      }
    }

    // 2b. Vehicle Pilot Camera (smooth 3P aerospace chase or crisp 1P nose cockpit)
    if (this.player.alive && this.player.vehicleId != null && this.player.vehicleSeat === 0) {
      const v = getVehicleById(this.vehicles, this.player.vehicleId);
      if (v) {
        const cfg = VEHICLE_CONFIGS[v.kind];
        const fwd = getVehicleForward(v);
        if (this.cameraMode === '1p') {
          this.world.camera.position.set(
            v.pos.x + fwd.x * (cfg.radius * 0.65),
            v.pos.y + cfg.halfHeight * 0.55,
            v.pos.z + fwd.z * (cfg.radius * 0.65)
          );
          this.world.camera.rotation.order = 'YXZ';
          this.world.camera.rotation.y = v.yaw;
          this.world.camera.rotation.x = v.pitch;
          this.world.camera.rotation.z = v.roll * 0.45;
        } else {
          const backDist = cfg.radius * 2.5 + 4.8;
          let cx = v.pos.x - fwd.x * backDist;
          let cy = v.pos.y - fwd.y * backDist + cfg.halfHeight + 2.2;
          let cz = v.pos.z - fwd.z * backDist;
          const minY = this.activeMap.getHeight(cx, cz) + 0.9;
          if (cy < minY) cy = minY;
          this.world.camera.position.set(cx, cy, cz);
          this.world.camera.lookAt(v.pos.x + fwd.x * 12, v.pos.y + fwd.y * 12 + 0.4, v.pos.z + fwd.z * 12);
        }
        this.world.camera.updateMatrixWorld();
        return;
      }
    }

    const piloted = this.findActivePilotedTurret();
    if (piloted) {
      const fwdX = -Math.sin(this.player.yaw);
      const fwdZ = -Math.cos(this.player.yaw);
      this.world.camera.position.set(
        piloted.pos.x + fwdX * piloted.fwdOff,
        piloted.pos.y + piloted.yOff,
        piloted.pos.z + fwdZ * piloted.fwdOff
      );
      this.world.camera.rotation.order = 'YXZ';
      this.world.camera.rotation.y = this.player.yaw;
      this.world.camera.rotation.x = clamp(this.player.pitch, -0.85, 1.1);
      this.world.camera.rotation.z = 0;
      this.world.camera.updateMatrixWorld();
      return;
    }

    const ox = this.mode === 'multiplayer' ? this.predictor.renderErrorOffset.x : 0;
    const oy = this.mode === 'multiplayer' ? this.predictor.renderErrorOffset.y : 0;
    const oz = this.mode === 'multiplayer' ? this.predictor.renderErrorOffset.z : 0;
    const eyeX = this.player.pos.x + ox;
    const eyeY = this.player.pos.y + oy + PHYSICS.PLAYER_EYE_HEIGHT + fx.dipY;
    const eyeZ = this.player.pos.z + oz;

    if (this.cameraMode === '3p' && this.zoomLevel === 1) {
      const look = getLookDirection(this.player.yaw, this.player.pitch);
      const rightX = Math.cos(this.player.yaw);
      const rightZ = -Math.sin(this.player.yaw);
      const backDist = 4.2;
      const shoulderOffset = 0.65;
      let camX = eyeX - look.x * backDist + rightX * shoulderOffset;
      let camY = eyeY - look.y * backDist + 0.55;
      let camZ = eyeZ - look.z * backDist + rightZ * shoulderOffset;

      // Swept raycast from eye -> desired 3P camera so walls, rocks, and trees never occlude trooper
      const activeFF = getActiveForceFields(this.baseSystems);
      const camWallHit = segmentSolidHit(
        { x: eyeX, y: eyeY, z: eyeZ },
        { x: camX, y: camY, z: camZ },
        this.world.colliders,
        this.player.team,
        activeFF
      );
      if (camWallHit) {
        const safeT = Math.max(0.18, camWallHit.t - 0.10);
        camX = eyeX + (camX - eyeX) * safeT;
        camY = eyeY + (camY - eyeY) * safeT;
        camZ = eyeZ + (camZ - eyeZ) * safeT;
      } else {
        let insideSolid = false;
        for (let i = 0; i < this.world.colliders.boxes.length; i++) {
          const b = this.world.colliders.boxes[i];
          if (!isColliderSolidForTeam(b, this.player.team, activeFF)) continue;
          if (
            camX >= b.minX - 0.35 &&
            camX <= b.maxX + 0.35 &&
            camY >= b.minY - 0.35 &&
            camY <= b.maxY + 0.35 &&
            camZ >= b.minZ - 0.35 &&
            camZ <= b.maxZ + 0.35
          ) {
            insideSolid = true;
            break;
          }
        }
        if (!insideSolid) {
          forEachNearbyCylinder(this.world.colliders, camX, camZ, 0.35, (c) => {
            if (insideSolid) return;
            if (camY < c.minY - 0.35 || camY > c.maxY + 0.35) return;
            const dx = camX - c.x;
            const dz = camZ - c.z;
            const lim = c.radius + 0.35;
            if (dx * dx + dz * dz < lim * lim) {
              insideSolid = true;
            }
          });
        }
        if (insideSolid) {
          camX = eyeX - look.x * 1.4;
          camY = eyeY + 0.35;
          camZ = eyeZ - look.z * 1.4;
        }
      }
      const minCamY = this.activeMap.getHeight(camX, camZ) + 0.45;
      if (camY < minCamY) camY = minCamY;
      this.world.camera.position.set(camX, camY, camZ);
    } else {
      this.world.camera.position.set(eyeX, eyeY, eyeZ);
    }

    this.world.camera.rotation.order = 'YXZ';
    this.world.camera.rotation.y = this.player.yaw + fx.shakeYaw;
    this.world.camera.rotation.x = clamp(
      this.player.pitch + fx.shakePitch,
      -Math.PI / 2 + 0.02,
      Math.PI / 2 - 0.02
    );
    this.world.camera.rotation.z = fx.roll + fx.shakeRoll;
    this.world.camera.updateMatrixWorld();
  }

  private buildIffMarkers(speakingActorIds?: ReadonlySet<string>): IffMarker[] {
    const markers: IffMarker[] = [];

    if (this.activeSettings.mode === 'ctf') {
      const teams: Team[] = ['crimson_talon', 'azure_spire'];
      for (let i = 0; i < teams.length; i++) {
        const t = teams[i];
        const f = this.ctf.flags[t];
        const flagPos = { x: f.pos.x, y: f.pos.y + 4.8, z: f.pos.z };
        const proj = this.world.projectToScreen(flagPos);
        if (proj.visible) {
          const dist = Math.hypot(
            f.pos.x - this.player.pos.x,
            f.pos.y - this.player.pos.y,
            f.pos.z - this.player.pos.z
          );
          markers.push({
            id: `flag_${t}`,
            label: t === 'crimson_talon' ? 'CT FLAG' : 'AS FLAG',
            distance: dist,
            screenX: proj.x,
            screenY: proj.y,
            kind: t === 'crimson_talon' ? 'flag-crimson' : 'flag-azure',
          });
        }
      }
    } else if (this.activeSettings.mode === 'rabbit') {
      const rf = this.ctf.flags.crimson_talon;
      const flagPos = { x: rf.pos.x, y: rf.pos.y + 4.8, z: rf.pos.z };
      const proj = this.world.projectToScreen(flagPos);
      if (proj.visible) {
        const dist = Math.hypot(
          rf.pos.x - this.player.pos.x,
          rf.pos.y - this.player.pos.y,
          rf.pos.z - this.player.pos.z
        );
        markers.push({
          id: 'flag_rabbit',
          label: 'RABBIT FLAG',
          distance: dist,
          screenX: proj.x,
          screenY: proj.y,
          kind: 'flag-rabbit',
        });
      }
    }

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (a.id === this.localPlayerId || !a.alive) continue;
      const dist = Math.hypot(
        a.pos.x - this.player.pos.x,
        a.pos.y - this.player.pos.y,
        a.pos.z - this.player.pos.z
      );
      const radarLimit = a.team === this.player.team ? 700 : getTeamRadarRange(this.baseSystems, this.player.team);
      if (dist > radarLimit) continue;
      if (
        a.team !== this.player.team &&
        dist > PACKS.sensor_jammer.jammedIffVisualRange &&
        isActorSensorJammed(a, this.actors, this.beacons, this.player.team)
      ) {
        continue;
      }
      const headPos = { x: a.pos.x, y: a.pos.y + 2.6, z: a.pos.z };
      const proj = this.world.projectToScreen(headPos);
      if (proj.visible) {
        markers.push({
          id: a.id,
          label: a.name,
          distance: dist,
          screenX: proj.x,
          screenY: proj.y,
          kind: a.team === 'crimson_talon' ? 'crimson' : 'azure',
          speaking: speakingActorIds ? speakingActorIds.has(a.id) : false,
        });
      }
    }

    return markers;
  }

  private buildNetHudStatus(): NetHudStatus | undefined {
    if (this.mode !== 'multiplayer') return undefined;
    const unstable = this.netClient?.isConnectionUnstable() ?? false;
    const reason =
      this.netState === 'disconnected'
        ? this.netDisconnectReason || 'Disconnected'
        : this.netState === 'reconnecting'
          ? this.netDisconnectReason || 'Reconnecting...'
          : unstable && this.lastServerTick > 0
            ? 'CONNECTION UNSTABLE'
            : undefined;
    const humanCount = this.actors.filter((a) => a.controller === 'human').length;
    return {
      mode: 'multiplayer',
      state: this.netState,
      pingMs: this.netClient ? this.netClient.getPingMs() : 0,
      roomCode: this.roomInfo?.code ?? '',
      roomName: this.roomInfo?.name,
      botBackfill: this.roomInfo?.botBackfill ?? true,
      humanCount,
      maxHumans: this.roomInfo?.maxHumans ?? 10,
      disconnectReason: reason,
    };
  }

  private resetScopeZoom(): void {
    if (this.zoomLevel !== 1) {
      this.zoomLevel = 1;
      this.world.setZoomLevel(1);
    }
  }

  private enforceScopeZoomInvariant(): void {
    const allowedZoom = resolveScopeZoomForState(
      this.zoomLevel,
      this.player.alive,
      this.terminalMenuOpen,
      this.commandCircuitOpen,
      Boolean(this.player.controlledTurretId)
    );
    if (allowedZoom !== this.zoomLevel) {
      this.zoomLevel = allowedZoom;
      this.world.setZoomLevel(allowedZoom);
    }
  }

  private computeScopeTelemetry(): ScopeTelemetry | null {
    this.enforceScopeZoomInvariant();
    if (this.zoomLevel === 1) return null;
    const MAX_RANGE = 900;
    const look = getLookDirection(this.player.yaw, this.player.pitch);
    const eye = this.tmpScopeEye;
    eye.x = this.player.pos.x;
    eye.y = this.player.pos.y + PHYSICS.PLAYER_EYE_HEIGHT;
    eye.z = this.player.pos.z;

    const end = this.tmpScopeEnd;
    end.x = eye.x + look.x * MAX_RANGE;
    end.y = eye.y + look.y * MAX_RANGE;
    end.z = eye.z + look.z * MAX_RANGE;

    let maxDist = MAX_RANGE;
    let hitY = 0;
    let targetKind: ScopeTelemetry['targetKind'] = 'sky';
    let targetName: string | null = null;
    let targetTeam: Team | null = null;
    let targetSpeed: number | null = null;
    let targetHealthPct: number | null = null;

    // Layer 1: Static colliders (boxes, ramps, rocks/trees/beacons) & terrain establish occlusion ceiling
    const solidHit = segmentSolidHit(eye, end, this.world.colliders);
    if (solidHit) {
      const d = solidHit.t * MAX_RANGE;
      if (d < maxDist) {
        maxDist = d;
        hitY = solidHit.point.y;
        targetKind = 'terrain';
      }
    }
    const terHit = raycastTerrain(eye, look, maxDist, this.activeMap);
    if (terHit && terHit.dist < maxDist) {
      maxDist = terHit.dist;
      hitY = terHit.point.y;
      targetKind = 'terrain';
    }

    // Layer 2: Base structures (both teams) closer than terrain/world occlusion
    const structHit = raycastAllBaseStructures(
      this.baseSystems,
      eye,
      end,
      this.tmpScopeStructHit
    );
    if (structHit && structHit.distance < maxDist) {
      maxDist = structHit.distance;
      hitY = structHit.point.y;
      targetKind = 'structure';
      targetName =
        structHit.targetKind === 'generator'
          ? 'GENERATOR'
          : structHit.targetKind === 'turret'
            ? 'TURRET'
            : structHit.targetKind === 'terminal'
              ? 'INV TERMINAL'
              : 'SENSOR';
      targetTeam = structHit.team;
      targetHealthPct = structHit.healthPct;
    }

    // Layer 3: Unoccluded alive actors tight on optical reticle (zoom-scaled cone + 1.35m ray-sphere)
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.id === this.localPlayerId) continue;
      const cx = a.pos.x;
      const cy = a.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55;
      const cz = a.pos.z;
      this.tmpScopeActorCenter.x = cx;
      this.tmpScopeActorCenter.y = cy;
      this.tmpScopeActorCenter.z = cz;
      if (isActorInScopeReticle(eye, look, this.tmpScopeActorCenter, this.zoomLevel, maxDist)) {
        const d = Math.hypot(cx - eye.x, cy - eye.y, cz - eye.z);
        maxDist = d;
        hitY = cy;
        targetKind = 'actor';
        targetName = a.name;
        targetTeam = a.team;
        targetSpeed = Math.hypot(a.vel.x, a.vel.y, a.vel.z);
        targetHealthPct = Math.round(clamp((a.health / Math.max(1, a.maxHealth)) * 100, 0, 100));
      }
    }

    const headingDeg = ((Math.round((-this.player.yaw * 180) / Math.PI) % 360) + 360) % 360;
    const pitchDeg = Math.round(clamp((this.player.pitch * 180) / Math.PI, -89, 89));

    const laserCfg = WEAPONS.laser;
    const fullEn = Math.max(1, this.player.maxEnergy);
    const minEn = laserCfg.minEnergy ?? 12;
    const hasRequiredPack = !laserCfg.requiresPack || this.player.pack === laserCfg.requiresPack;
    const energyFrac = clamp(this.player.energy / fullEn, 0, 1);
    const laserChargePct = Math.round(energyFrac * 100);
    const laserEstDamage =
      !hasRequiredPack || this.player.energy < minEn ? 0 : Math.round(laserCfg.directDamage * energyFrac);

    const out = this.tmpScopeTelemetry;
    out.zoomLevel = this.zoomLevel;
    out.targetKind = targetKind;
    out.distance = targetKind === 'sky' ? null : maxDist;
    out.elevationDelta = targetKind === 'sky' ? null : hitY - eye.y;
    out.targetSpeed = targetSpeed;
    out.targetName = targetName;
    out.targetTeam = targetTeam;
    out.targetHealthPct = targetHealthPct;
    out.headingDeg = headingDeg;
    out.pitchDeg = pitchDeg;
    out.laserChargePct = laserChargePct;
    out.laserEstDamage = laserEstDamage;
    return out;
  }

  private computeLeadCaret(): LeadCaretState | null {
    if (!this.leadIndicatorEnabled || !this.player.alive || this.player.controlledTurretId || this.player.weapon === 'laser') {
      return null;
    }
    const cfg = WEAPONS[this.player.weapon];
    if (!cfg || cfg.isHitscan || cfg.isContinuousBeam || cfg.isTargeter) return null;

    const maxRange = Math.min(260, getTeamRadarRange(this.baseSystems, this.player.team));
    const look = getLookDirection(this.player.yaw, this.player.pitch);
    const eye = this.tmpLeadEye;
    eye.x = this.player.pos.x;
    eye.y = this.player.pos.y + PHYSICS.PLAYER_EYE_HEIGHT;
    eye.z = this.player.pos.z;

    let bestActor: ActorState | null = null;
    let bestScore = -Infinity;
    let bestDot = 0;

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.team === this.player.team || a.id === this.localPlayerId) continue;
      const tx = a.pos.x - eye.x;
      const ty = a.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55 - eye.y;
      const tz = a.pos.z - eye.z;
      const dist = Math.hypot(tx, ty, tz);
      if (dist < 4 || dist > maxRange) continue;
      const invD = 1 / dist;
      const dot = (tx * look.x + ty * look.y + tz * look.z) * invD;
      if (dot <= 0.961) continue; // > 16 deg cone

      // Quick terrain LOS check so occluded enemies behind ridges don't steal lock
      const dir = this.tmpLeadDir;
      dir.x = tx * invD;
      dir.y = ty * invD;
      dir.z = tz * invD;
      const terBlock = raycastTerrain(eye, dir, Math.max(0, dist - 3));
      if (terBlock) continue;

      const score = dot - dist * 0.00018;
      if (score > bestScore) {
        bestScore = score;
        bestDot = dot;
        bestActor = a;
      }
    }

    if (!bestActor) return null;

    const target = this.tmpLeadTarget;
    target.x = bestActor.pos.x;
    target.y = bestActor.pos.y + PHYSICS.PLAYER_HEIGHT * 0.55;
    target.z = bestActor.pos.z;

    const solved = solveBallisticIntercept(
      eye,
      this.player.vel,
      target,
      bestActor.vel,
      cfg.muzzleSpeed,
      cfg.gravity,
      cfg.inheritance,
      3.5
    );
    if (!solved) return null;

    const proj = this.world.projectToScreen(solved.aimPoint);
    if (!proj.visible) return null;

    const out = this.tmpLeadCaret;
    out.visible = true;
    out.screenX = proj.x;
    out.screenY = proj.y;
    out.distance = solved.distance;
    out.timeOfFlight = solved.timeOfFlight;
    out.confidence = clamp((bestDot - 0.961) / (1 - 0.961), 0.25, 1);
    return out;
  }

  private computeMortarArcHint(): MortarArcHint | null {
    if (!this.player.alive || this.player.weapon !== 'mortar' || this.player.controlledTurretId) {
      return null;
    }
    const pt = this.paintedTargets[this.player.team];
    if (!pt || !pt.active) return null;
    this.tmpMortarOrigin.x = this.player.pos.x;
    this.tmpMortarOrigin.y = this.player.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16;
    this.tmpMortarOrigin.z = this.player.pos.z;
    const sol = computeMortarBallisticAim(
      this.tmpMortarOrigin,
      pt.pos,
      WEAPONS.mortar.muzzleSpeed,
      WEAPONS.mortar.gravity,
      280
    );
    if (!sol) return null;
    const proj = this.world.projectToScreen(sol.aimPoint);
    if (!proj.visible) return null;
    const dist = Math.hypot(
      pt.pos.x - this.tmpMortarOrigin.x,
      pt.pos.z - this.tmpMortarOrigin.z
    );
    this.tmpMortarHint.visible = true;
    this.tmpMortarHint.screenX = proj.x;
    this.tmpMortarHint.screenY = proj.y;
    this.tmpMortarHint.distance = dist;
    this.tmpMortarHint.inRange = sol.inRange;
    this.tmpMortarHint.timeOfFlight = sol.timeOfFlight;
    return this.tmpMortarHint;
  }

  private buildCommandCircuitSnapshot(blips: MinimapBlip[]): CommandCircuitSnapshot {
    const team = this.player.team;
    const ownSys = this.baseSystems.teams[team];
    const turrets: CommandCircuitTurretEntry[] = [];
    for (let i = 0; i < ownSys.turrets.length; i++) {
      const t = ownSys.turrets[i];
      const pilot = this.actors.find((a) => a.alive && a.controlledTurretId === t.id);
      const spec = TURRET_SPECS[t.turretKind ?? 'plasma'];
      const prefix = i === 0 ? 'WEST ' : i === 1 ? 'EAST ' : '';
      turrets.push({
        id: t.id,
        label: `${prefix}${spec.label}`,
        kind: 'base',
        turretKind: t.turretKind,
        online: t.online && !t.destroyed,
        hpPct: Math.round((t.health / Math.max(1, t.maxHealth)) * 100),
        pilotedBy: pilot ? pilot.name : null,
        pos: t.pos,
      });
    }
    const out = this.baseSystems.midfieldOutpost;
    if (MODE_META[this.activeSettings.mode].usesBaseSystems && out.owner === team) {
      const ot = out.turret;
      const pilot = this.actors.find((a) => a.alive && a.controlledTurretId === ot.id);
      turrets.push({
        id: ot.id,
        label: TURRET_SPECS.mortar.label,
        kind: 'outpost',
        turretKind: 'mortar',
        online: ot.online && !ot.destroyed,
        hpPct: Math.round((ot.health / Math.max(1, ot.maxHealth)) * 100),
        pilotedBy: pilot ? pilot.name : null,
        pos: ot.pos,
      });
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (!d.active || d.kind !== 'turret' || d.team !== team) continue;
      const pilot = this.actors.find((a) => a.alive && a.controlledTurretId === d.id);
      turrets.push({
        id: d.id,
        label: `DEPLOY TURRET #${d.numId}`,
        kind: 'deploy',
        online: d.online && d.health > 0,
        hpPct: Math.round((d.health / Math.max(1, d.maxHealth)) * 100),
        pilotedBy: pilot ? pilot.name : null,
        pos: d.pos,
      });
    }
    const sensorBubbles: Array<{ x: number; z: number; radius: number }> = [];
    if (MODE_META[this.activeSettings.mode].usesBaseSystems && out.owner === team) {
      sensorBubbles.push({
        x: this.activeMap.midfieldStation.x,
        z: this.activeMap.midfieldStation.z,
        radius: out.radarRadius,
      });
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (d.active && d.online && d.kind === 'sensor' && d.team === team) {
        sensorBubbles.push({ x: d.pos.x, z: d.pos.z, radius: DEPLOYABLES.sensor.radarRadius });
      }
    }
    return {
      open: this.commandCircuitOpen,
      playerTeam: team,
      playerPos: this.player.pos,
      playerYaw: this.player.yaw,
      radarOnline: ownSys.radar.online,
      turrets,
      controlledTurretId: this.player.controlledTurretId ?? null,
      activeOrder: this.teamOrders[team],
      paintedTarget: this.paintedTargets[team].active ? this.paintedTargets[team] : null,
      blips,
      sensorBubbles,
    };
  }

  private buildTerminalPrompt(): { visible: boolean; powered: boolean; menuOpen: boolean } {
    if (this.localSpectating) {
      return { visible: false, powered: false, menuOpen: false };
    }
    const hit = findActorTerminal(this.baseSystems, this.player, this.deployables);
    if (!this.player.alive) {
      // Death banner already prompts '([E] SWITCH LOADOUT)'; avoid duplicate bottom prompt over ragdoll view
      return { visible: false, powered: true, menuOpen: this.terminalMenuOpen };
    }
    if (this.player.vehicleId != null) {
      return { visible: false, powered: false, menuOpen: false };
    }
    if (!hit) {
      return { visible: false, powered: true, menuOpen: this.terminalMenuOpen };
    }
    return { visible: true, powered: hit.powered, menuOpen: this.terminalMenuOpen };
  }

  private buildMinimapSnapshot(): HudSnapshot['minimap'] {
    const ownSys = this.baseSystems.teams[this.player.team];
    const radarRange = getTeamRadarRange(this.baseSystems, this.player.team);
    const blips: MinimapBlip[] = [];

    if (this.activeSettings.mode === 'ctf') {
      blips.push({
        x: this.ctf.flags.crimson_talon.pos.x,
        z: this.ctf.flags.crimson_talon.pos.z,
        kind: 'flag_crimson',
      });
      blips.push({
        x: this.ctf.flags.azure_spire.pos.x,
        z: this.ctf.flags.azure_spire.pos.z,
        kind: 'flag_azure',
      });
    } else if (this.activeSettings.mode === 'rabbit') {
      blips.push({
        x: this.ctf.flags.crimson_talon.pos.x,
        z: this.ctf.flags.crimson_talon.pos.z,
        kind: 'flag_rabbit',
      });
    }
    blips.push({
      x: this.baseSystems.teams.crimson_talon.generator.pos.x,
      z: this.baseSystems.teams.crimson_talon.generator.pos.z,
      kind: 'gen_crimson',
      online: this.baseSystems.teams.crimson_talon.generator.online,
    });
    blips.push({
      x: this.baseSystems.teams.azure_spire.generator.pos.x,
      z: this.baseSystems.teams.azure_spire.generator.pos.z,
      kind: 'gen_azure',
      online: this.baseSystems.teams.azure_spire.generator.online,
    });

    blips.push({ x: this.activeMap.midfieldStation.x, z: this.activeMap.midfieldStation.z, kind: 'terminal', online: true });
    if (this.activeSettings.mode === 'cnh') {
      for (let i = 0; i < this.modeState.controlPoints.length; i++) {
        const cp = this.modeState.controlPoints[i];
        blips.push({ x: cp.pos.x, z: cp.pos.z, kind: 'control_point', team: cp.owner ?? undefined, label: cp.label });
      }
    }
    for (const t of ownSys.terminals) {
      blips.push({ x: t.pos.x, z: t.pos.z, kind: 'terminal', online: t.powered });
    }

    for (let ti = 0; ti < ownSys.turrets.length; ti++) {
      const t = ownSys.turrets[ti];
      blips.push({
        x: t.pos.x,
        z: t.pos.z,
        kind: this.player.team === 'crimson_talon' ? 'turret_crimson' : 'turret_azure',
        online: t.online,
      });
    }
    for (let i = 0; i < this.deployables.length; i++) {
      const d = this.deployables[i];
      if (!d.active || d.team !== this.player.team) continue;
      const kind =
        d.kind === 'turret'
          ? 'deploy_turret'
          : d.kind === 'inv'
            ? 'deploy_inv'
            : d.kind === 'sensor'
              ? 'deploy_sensor'
              : 'deploy_ammo';
      blips.push({ x: d.pos.x, z: d.pos.z, kind, online: d.online });
    }
    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (!b.active || b.team !== this.player.team) continue;
      blips.push({ x: b.pos.x, z: b.pos.z, kind: 'beacon' });
    }
    const pt = this.paintedTargets[this.player.team];
    if (pt && pt.active) {
      blips.push({ x: pt.pos.x, z: pt.pos.z, kind: 'painted' });
    }
    const ord = this.teamOrders[this.player.team];
    if (ord && ord.waypoint) {
      blips.push({ x: ord.waypoint.x, z: ord.waypoint.z, kind: 'waypoint' });
    }
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.id === this.localPlayerId) continue;
      if (a.team === this.player.team) {
        blips.push({ x: a.pos.x, z: a.pos.z, kind: 'ally' });
      } else if (
        isEnemyVisibleOnRadar(a, this.player.pos, this.player.team, this.baseSystems, this.actors, this.deployables, this.beacons)
      ) {
        blips.push({ x: a.pos.x, z: a.pos.z, kind: 'enemy' });
      }
    }

    if (MODE_META[this.activeSettings.mode].usesBaseSystems) {
      blips.push({
        x: ownSys.vehiclePad.pos.x,
        z: ownSys.vehiclePad.pos.z,
        kind: 'vehicle_pad',
        online: ownSys.vehiclePad.online,
      });
      blips.push({
        x: this.activeMap.bases[this.player.team].repairPad.x,
        z: this.activeMap.bases[this.player.team].repairPad.z,
        kind: 'repair_pad',
        online: ownSys.generator.online,
      });
      blips.push({
        x: this.baseSystems.midfieldOutpost.switchPos.x,
        z: this.baseSystems.midfieldOutpost.switchPos.z,
        kind: 'outpost_switch',
        team: this.baseSystems.midfieldOutpost.owner ?? undefined,
      });
      for (let vi = 0; vi < this.vehicles.length; vi++) {
        const v = this.vehicles[vi];
        if (!v.active) continue;
        const vKind =
          !v.pilotId && v.passengerIds.every((p) => p === null)
            ? 'vehicle_neutral'
            : v.team === 'crimson_talon'
              ? 'vehicle_crimson'
              : 'vehicle_azure';
        blips.push({ x: v.pos.x, z: v.pos.z, kind: vKind });
      }
    }
    return {
      playerX: this.player.pos.x,
      playerZ: this.player.pos.z,
      playerYaw: this.player.yaw,
      radarRange,
      radarOnline: ownSys.radar.online,
      blips,
    };
  }


  private buildInteractPrompt(): HudSnapshot['interactPrompt'] {
    if (this.localSpectating || this.commandCircuitOpen) return null;
    const usesBase = MODE_META[this.activeSettings.mode].usesBaseSystems;
    if (this.player.alive && usesBase) {
      if (this.player.vehicleId == null) {
        const nearestVeh = findNearestBoardableVehicle(this.player, this.vehicles);
        if (nearestVeh) {
          const cfg = VEHICLE_CONFIGS[nearestVeh.kind];
          const occ = (nearestVeh.pilotId ? 1 : 0) + nearestVeh.passengerIds.filter((p) => p !== null).length;
          return {
            visible: true,
            kind: 'vehicle_board',
            label: `[E] BOARD ${cfg.name.toUpperCase()} (${occ}/${cfg.maxSeats})`,
            powered: true,
            menuOpen: false,
          };
        }
        const pad = this.baseSystems.teams[this.player.team].vehiclePad;
        if (isActorNearVehiclePad(this.player, pad.pos)) {
          return {
            visible: true,
            kind: 'vehicle_pad',
            label: pad.online
              ? '[E] VEHICLE PAD — LAUNCH SCOUT / LPC / HPC'
              : 'VEHICLE PAD OFFLINE — REPAIR GENERATOR',
            powered: pad.online,
            menuOpen: this.vehiclePadMenuOpen,
          };
        }
        if (
          this.activeSettings.mode !== 'cnh' &&
          this.baseSystems.midfieldOutpost.owner !== this.player.team &&
          isActorNearMidfieldSwitch(this.baseSystems, this.player)
        ) {
          return {
            visible: true,
            kind: 'outpost_switch',
            label: '[E] CLAIM MIDFIELD OUTPOST (SPAWN + RADAR + MORTAR)',
            powered: true,
            menuOpen: false,
          };
        }
      }

      // Outdoor Nanite Repair Pad status pill (works BOTH on foot AND inside friendly vehicles)
      const repairState = getLocalRepairPadState(
        this.player,
        this.activeMap,
        this.baseSystems,
        this.activeSettings.mode,
        this.vehicles
      );
      if (repairState && repairState.visible) {
        if (!repairState.online) {
          return {
            visible: true,
            kind: 'repair_pad',
            label: 'NANITE REPAIR BAY OFFLINE — REPAIR BASE GENERATOR',
            powered: false,
            active: false,
            menuOpen: false,
          };
        }
        if (repairState.repairing && repairState.target === 'vehicle') {
          return {
            visible: true,
            kind: 'repair_pad',
            label: `NANITE REPAIR BAY — REPAIRING ${repairState.vehicleName ?? 'VEHICLE'} (+32 HP/S)`,
            powered: true,
            active: true,
            menuOpen: false,
          };
        }
        if (repairState.repairing && repairState.target === 'trooper') {
          return {
            visible: true,
            kind: 'repair_pad',
            label: 'NANITE REPAIR BAY — REPAIRING SUIT (+35 HP/S • +24 EN/S)',
            powered: true,
            active: true,
            menuOpen: false,
          };
        }
        return {
          visible: true,
          kind: 'repair_pad',
          label: 'NANITE REPAIR BAY — STAND OR PARK VEHICLE TO REPAIR (READY)',
          powered: true,
          active: false,
          menuOpen: false,
        };
      }
    }
    return null;
  }

  private buildVehicleHud(): HudSnapshot['vehicleHud'] {
    if (this.localSpectating || !this.player.alive || this.player.vehicleId == null) return null;
    const v = getVehicleById(this.vehicles, this.player.vehicleId);
    if (!v) return null;
    const cfg = VEHICLE_CONFIGS[v.kind];
    const seatIdx = Math.max(0, this.player.vehicleSeat ?? 0);
    const seats: Array<{ occupied: boolean; isLocal: boolean; name?: string }> = [
      { occupied: v.pilotId !== null, isLocal: seatIdx === 0 },
    ];
    for (let i = 0; i < v.passengerIds.length; i++) {
      seats.push({ occupied: v.passengerIds[i] !== null, isLocal: seatIdx === i + 1 });
    }
    return {
      id: v.id,
      kind: v.kind,
      name: cfg.name,
      seatLabel: seatIdx === 0 ? 'PILOT' : `PAX ${seatIdx}`,
      isPilot: seatIdx === 0,
      health: v.health,
      maxHealth: v.maxHealth,
      energy: v.energy,
      maxEnergy: v.maxEnergy,
      speedMs: Math.hypot(v.vel.x, v.vel.y, v.vel.z),
      seats,
    };
  }

  private buildVehiclePadHud(): HudSnapshot['vehiclePadHud'] {
    if (!this.vehiclePadMenuOpen || this.localSpectating) return null;
    const pad = this.baseSystems.teams[this.player.team].vehiclePad;
    const countsByKind: Record<VehicleKind, number> = { scout: 0, lpc: 0, hpc: 0 };
    let teamTotal = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v.active || v.team !== this.player.team) continue;
      teamTotal++;
      countsByKind[v.kind] += 1;
    }
    return {
      open: true,
      powered: pad.online && !pad.destroyed,
      cooldownSec: pad.spawnCooldown,
      armorClass: this.player.armorClass,
      teamTotal,
      maxPerTeam: MAX_VEHICLES_PER_TEAM,
      countsByKind,
      padBlocked: !isPadClearOfVehicles(pad.pos, this.vehicles),
    };
  }

  private buildHudSnapshot(): HudSnapshot {
    const speedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const enemyTeam = getEnemyTeam(this.player.team);
    const enemyFlag = this.ctf.flags[enemyTeam];
    const carryingEnemyFlag =
      enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === this.localPlayerId;

    const lowHealthAlpha =
      this.player.alive && this.player.health < 30
        ? clamp((30 - this.player.health) / 30, 0, 1) *
          (0.65 + 0.35 * Math.sin(performance.now() * 0.008))
        : 0;

    const speedLinesAlpha =
      !this.localSpectating && this.player.alive && speedMs > 42
        ? clamp((speedMs - 42) / 48, 0, 1)
        : 0;

    const localPing = this.netClient ? this.netClient.getPingMs() : 0;
    this.enforceScopeZoomInvariant();
    const scopeTelemetry = this.zoomLevel > 1 ? this.computeScopeTelemetry() : null;
    const leadCaret = this.computeLeadCaret();
    const mortarArcHint = this.computeMortarArcHint();
    const minimap = this.buildMinimapSnapshot();
    const piloted = this.findActivePilotedTurret();
    const voiceHud =
      this.mode === 'multiplayer'
        ? this.voiceChat.getHudSnapshot(
            formatKeyCode(this.keybinds.pushToTalk),
            formatKeyCode(this.keybinds.voiceMute)
          )
        : null;
    const speakingActorIds = new Set<string>();
    const voiceRosterByActor = new Map<
      string,
      { clientId: string; speaking: boolean; mutedByLocal: boolean }
    >();
    if (voiceHud) {
      for (let i = 0; i < voiceHud.activeSpeakers.length; i++) {
        const sp = voiceHud.activeSpeakers[i];
        if (sp.actorId) speakingActorIds.add(sp.actorId);
      }
      for (let i = 0; i < voiceHud.roster.length; i++) {
        const r = voiceHud.roster[i];
        if (r.actorId) {
          voiceRosterByActor.set(r.actorId, {
            clientId: r.clientId,
            speaking: r.speaking,
            mutedByLocal: r.mutedByLocal,
          });
        }
      }
    }

    return {
      speedMs,
      speedKmh: speedMs * 3.6,
      skiing: this.player.skiing,
      jetting: this.player.jetting,
      airborne: !this.player.grounded,
      health: this.player.health,
      maxHealth: this.player.maxHealth,
      energy: this.player.energy,
      maxEnergy: this.player.maxEnergy > 0 ? this.player.maxEnergy : PHYSICS.MAX_ENERGY,
      armorClass: this.player.armorClass ?? 'medium',
      pack: this.player.pack ?? 'shield',
      packActive: this.player.packActive,
      packCooldown: this.player.packCooldown,
      beltGrenades: this.player.beltGrenades,
      beltGrenadeKind: (ARMOR_CLASSES[this.player.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).beltGrenade,
      repairKits: this.player.repairKits,
      repairKitActive: this.player.repairKitTimer > 0,
      mines: this.player.mines,
      beacons: this.player.beacons,
      loadoutSlots: [...this.player.loadoutSlots],
      weapon: this.player.weapon,
      ammo: { ...this.player.ammo },
      zoomLevel: this.zoomLevel,
      zoomTargetDist: scopeTelemetry?.distance ?? null,
      zoomTargetSpeed: scopeTelemetry?.targetSpeed ?? null,
      scopeTelemetry,
      accolade: this.accolade,
      leadCaret,
      mortarArcHint,
      commandCircuitOpen: this.commandCircuitOpen,
      commandCircuit: this.commandCircuitOpen && minimap ? this.buildCommandCircuitSnapshot(minimap.blips) : null,
      controlledTurretLabel: piloted ? piloted.label : null,
      activeTeamOrder: this.teamOrders[this.player.team],
      vgsBranch: this.vgsBranch,
      cameraMode: this.cameraMode === '3p' && this.zoomLevel === 1 ? '3p' : '1p',
      terminalPrompt: this.buildTerminalPrompt(),
      interactPrompt: this.buildInteractPrompt(),
      vehicleHud: this.buildVehicleHud(),
      vehiclePadHud: this.buildVehiclePadHud(),
      outpostHud: MODE_META[this.activeSettings.mode].usesBaseSystems
        ? {
            owner: this.baseSystems.midfieldOutpost.owner,
            turretOnline: this.baseSystems.midfieldOutpost.turret.online,
          }
        : null,
      sensorJammed: !this.localSpectating && isActorSensorJammed(this.player, this.actors, this.beacons),
      overtime: Boolean(this.ctf.overtime),
      missileLockWarning: this.missileLockWarning,
      basePower: {
        crimsonGeneratorOnline: this.baseSystems.teams.crimson_talon.generator.online,
        crimsonGeneratorHpPct: Math.round((this.baseSystems.teams.crimson_talon.generator.health / this.baseSystems.teams.crimson_talon.generator.maxHealth) * 100),
        azureGeneratorOnline: this.baseSystems.teams.azure_spire.generator.online,
        azureGeneratorHpPct: Math.round((this.baseSystems.teams.azure_spire.generator.health / this.baseSystems.teams.azure_spire.generator.maxHealth) * 100),
      },
      minimap,
      outOfBounds: this.player.outOfBounds,
      alive: this.player.alive,
      respawnTimer: this.player.respawnTimer,
      score: { ...this.ctf.score },
      flagStatus: {
        crimson_talon: this.ctf.flags.crimson_talon.status,
        azure_spire: this.ctf.flags.azure_spire.status,
      },
      matchTimeRemaining: this.ctf.matchTimeRemaining,
      weaponCooldown: this.player.weaponCooldown,
      hitmarkerTimer: this.hitmarkerTimer,
      hitmarkerAirshot: this.hitmarkerAirshot,
      killConfirmTimer: this.killConfirmTimer,
      damageIndicatorAngle: this.damageIndicatorAngle,
      damageIndicatorTimer: this.damageIndicatorTimer,
      lowHealthAlpha,
      speedLinesAlpha,
      bannerText: this.bannerText,
      bannerTimer: this.bannerTimer,
      combatStreak: (() => {
        const active = this.combatStreaks.getActive();
        return active
          ? { label: active.label, subtext: active.subtext, accent: active.accent }
          : null;
      })(),
      feed: this.feed,
      iffMarkers: this.buildIffMarkers(speakingActorIds),
      scoreboardVisible: this.scoreboardVisible || this.gamepadScoreboardHeld,
      scoreboard: this.actors.map((a) => {
        const vRow = voiceRosterByActor.get(a.id);
        const isLocal = a.id === this.localPlayerId;
        return {
          id: a.id,
          name: a.name,
          team: a.team,
          score: Math.round(a.score ?? 0),
          kills: a.kills,
          deaths: a.deaths,
          caps: a.caps,
          bluePlates: a.bluePlates ?? 0,
          topSpeedMs: Math.round((a.topSpeedMs ?? 0) * 10) / 10,
          isPlayer: isLocal,
          controller: a.controller,
          pingMs:
            this.mode === 'multiplayer' && a.controller === 'human'
              ? isLocal
                ? localPing
                : (this.pingByActorId.get(a.id) ?? 0)
              : undefined,
          voiceClientId: vRow?.clientId,
          voiceSpeaking: isLocal ? Boolean(voiceHud?.transmitting) : Boolean(vRow?.speaking),
          voiceMutedByLocal: Boolean(vRow?.mutedByLocal),
          adminRole: this.adminRoleByActorId.get(a.id),
        };
      }),
      commsOpen: this.commsOpen,
      muted: this.sound.isMuted(),
      carryingEnemyFlag,
      inputMethod: this.activeInputMethod,
      gamepadConnected: this.gamepad.getStatus().connected,
      gamepadGlyphs: this.gamepad.getStatus().glyphStyle,
      touchControlsActive: this.touchControlsActive,
      activeComm: this.voice.getActiveCommState(),
      voice: voiceHud,
      mapId: this.activeMap.id,
      mapName: this.activeMap.name,
      mode: this.activeSettings.mode,
      scoreLimit: this.activeSettings.scoreLimit,
      friendlyFire: this.activeSettings.friendlyFire,
      visorEnabled: this.visorEnabled,
      rabbitCarrierName: this.modeState.rabbitCarrierId
        ? (this.findActorById(this.modeState.rabbitCarrierId)?.name ?? null)
        : null,
      rabbitCarrierTeam: this.modeState.rabbitCarrierId
        ? (this.findActorById(this.modeState.rabbitCarrierId)?.team ?? null)
        : null,
      rabbitLeaders:
        this.activeSettings.mode === 'rabbit'
          ? [...this.actors]
              .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
              .slice(0, 3)
              .map((a) => ({ name: a.name, score: Math.round(a.score ?? 0), isPlayer: a.id === this.localPlayerId }))
          : undefined,
      controlPoints:
        this.activeSettings.mode === 'cnh'
          ? this.modeState.controlPoints.map((cp) => ({ id: cp.id, label: cp.label, owner: cp.owner }))
          : undefined,
      dndEnemyStatus:
        this.activeSettings.mode === 'dnd'
          ? (() => {
              const es = this.baseSystems.teams[getEnemyTeam(this.player.team)];
              return {
                genOnline: es.generator.online,
                radarOnline: es.radar.online,
                turretsOnline: es.turrets.filter((t) => t.online).length,
                terminalsOnline: es.terminals.filter((t) => !t.destroyed && es.generator.online).length,
              };
            })()
          : null,
      dmLeaders:
        this.activeSettings.mode === 'dm'
          ? [...this.actors]
              .sort((a, b) => b.kills - a.kills)
              .slice(0, 3)
              .map((a) => ({ name: a.name, kills: a.kills, isPlayer: a.id === this.localPlayerId }))
          : undefined,
      playerKills: this.player.kills,
      timeTrial:
        this.activeSettings.mode === 'time_trial'
          ? {
              started: this.modeState.timeTrial.started,
              finished: this.modeState.timeTrial.finished,
              elapsedSec: this.modeState.timeTrial.elapsedSec,
              nextGateIndex: this.modeState.timeTrial.nextGateIndex,
              totalGates: this.modeState.timeTrial.totalGates,
              peakSpeedMs: this.modeState.timeTrial.peakSpeedMs,
              lastSplitDeltaSec: this.lastSplitDeltaSec,
              personalBestSec: this.loadTimeTrialBest(this.activeMap.id),
              medal: this.modeState.timeTrial.medal,
              ghostSource: this.activeGhostRun?.source ?? 'gold_par',
              ghostHolderCallsign: this.activeGhostRun?.holderCallsign,
              ghostTargetSec: this.activeGhostRun?.elapsedSec ?? this.activeMap.timeTrialParSec.gold,
              splitDelta: this.splitFeedbackTimer > 0 ? this.lastSplitFeedback : null,
            }
          : null,
      spectator: this.localSpectating
        ? (() => {
            const t = this.spectatorTargetId ? this.findActorById(this.spectatorTargetId) : null;
            return {
              active: true,
              camMode: this.spectatorCamMode,
              targetName: t?.name ?? null,
              targetTeam: t?.team ?? null,
              targetClass: t?.armorClass ?? null,
              targetSpeedMs: t ? Math.hypot(t.vel.x, t.vel.z) : 0,
            };
          })()
        : null,
      killcam:
        !this.localSpectating && !this.player.alive && this.killcamTimer > 0 && this.killcamKillerId
          ? (() => {
              const killer = this.findActorById(this.killcamKillerId!);
              if (!killer) return null;
              return {
                active: true,
                killerName: killer.name,
                killerTeam: killer.team,
                weaponName: WEAPONS[this.killcamWeapon]?.name ?? this.killcamWeapon,
                distanceM: this.killcamDistM,
                timeLeft: this.killcamTimer,
              } satisfies KillcamHudState;
            })()
          : null,
      chatMessages: this.chatMessages,
      chatOpen: this.chatOpen,
      chatScope: this.chatScope,
      net: this.buildNetHudStatus(),
      telemetryOverlay: this.telemetryOverlayVisible
        ? this.telemetry.getLiveOverlay(this.player.armorClass ?? 'medium', this.player.weapon, localPing)
        : null,
    };
  }
}
