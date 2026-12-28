import * as THREE from 'three';
import type { GameAssets } from './assets';
import { SoundEngine } from './audio';
import {
  createBaseSystemsState,
  findActorTerminal,
  getActiveForceFields,
  getTeamRadarRange,
  raycastAllBaseStructures,
  syncBasePowerFlags,
  type BaseSystemEvent,
  type BaseSystemsState,
  type ScopeStructureHit,
} from './baseSystems';
import {
  ARMOR_CLASSES,
  BASES,
  createDefaultAmmo,
  CTF,
  getActorMaxBeltGrenades,
  getActorMaxEnergy,
  getActorMaxMines,
  isEnergyOnlyWeapon,
  MAP,
  MIDFIELD_STATION,
  PACKS,
  PHYSICS,
  REPAIR_KIT,
  sanitizeLoadoutWeapons,
  WEAPON_ORDER,
  WEAPONS,
} from './config';
import { DEPLOYABLES, isEnemySpottedByTeam, packToDeployableKind } from './deployables';
import {
  createCtfState,
  getEnemyTeam,
  type CtfEvent,
  type CtfState,
} from './ctf';
import { clampDelta, estimateAerodynamicDragDecel, getAerodynamicPostureMult, getLookDirection, isColliderSolidForTeam } from './physics';
import { MatchSimulation, QUICK_COMMS, type SimEvent } from './sim';
import { getSurfaceType } from './surface';
import { getHeight } from './terrain';
import type {
  AccoladeState,
  ActorState,
  ArmorClassId,
  AudioSettings,
  BeaconState,
  CommandCircuitSnapshot,
  CommandCircuitTurretEntry,
  ControllerSettings,
  InputMethod,
  DeployableState,
  DroppedPackState,
  FeedEvent,
  GraphicsQuality,
  HudSnapshot,
  IffMarker,
  LeadCaretState,
  MineState,
  MinimapBlip,
  MortarArcHint,
  MoveInput,
  NetConnectionState,
  NetHudStatus,
  PackId,
  PaintedTargetState,
  PlayerCommand,
  ProjectileState,
  QuickCommKey,
  RoomSummary,
  RosterEntry,
  ScopeTelemetry,
  Team,
  TeamOrderKind,
  TeamOrderState,
  Vec3,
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
import { resolveVoicePersona, VoiceCommsEngine, type VoiceRequest } from './voice';
import {
  classifyMidairAccolade,
  computeMortarBallisticAim,
  isActorInScopeReticle,
  raycastTerrain,
  resolveScopeZoomForState,
  segmentBoxHit,
  segmentRampHit,
  solveBallisticIntercept,
  type WeaponEvent,
} from './weapons';
import {
  GameWorld,
  type CameraFxOffsets,
  type NetDebugTelemetry,
  type TestFxKind,
} from './world';
import type { NetClient, RoomJoinedPayload } from '../net/client';
import { SnapshotInterpolator } from '../net/interpolation';
import { ClientPredictor } from '../net/prediction';
import type { ServerSnapshot, SnapshotActor } from '../net/protocol';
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
  onMatchEnd: (winner: string, summary: string, rematchCountdownSec?: number) => void;
  onMatchResume?: () => void;
  onNetStateChange?: (state: NetConnectionState, reason?: string) => void;
  onNetError?: (message: string) => void;
  onLeaveMultiplayer?: () => void;
  onGamepadStatusChange?: (status: GamepadStatus) => void;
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

const REPAIR_PADS: Vec3[] = [
  ...BASES.crimson_talon.inventoryStations,
  ...BASES.azure_spire.inventoryStations,
  MIDFIELD_STATION,
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly world: GameWorld;
  private readonly hud: HudRenderer;
  private readonly sound: SoundEngine;
  private readonly voice: VoiceCommsEngine;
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
  private gamepadScoreboardHeld = false;
  private touchMoveForward = 0;
  private touchMoveRight = 0;
  private touchFire = false;
  private touchJet = false;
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
  private localSlotId = -1;
  private player!: ActorState;
  private actors: ActorState[] = [];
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
        this.toggleTerminal();
      },
    });
    const touchRoot =
      typeof document !== 'undefined' ? document.getElementById('touch-controls-root') : null;
    this.touchControls = touchRoot ? new TouchControlsOverlay(touchRoot) : null;
    this.sound = new SoundEngine();
    this.sound.prefetchSfx();
    this.voice = new VoiceCommsEngine(this.sound);
    this.voice.prefetch();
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
    this.bindEvents();
    this.refreshTouchControlsMode();
    this.startMenuGamepadLoop();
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
      const y = getHeight(x, z) + 0.15;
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

  private triggerVoice(req: VoiceRequest): boolean {
    const res = this.voice.trigger({ ...req, localTeam: this.player.team }, this.player.pos);
    this.telemetry.recordVoice(res !== null);
    return res !== null;
  }

  selectPlayerLoadout(armorClass: ArmorClassId, pack: PackId, weapons?: WeaponId[]): void {
    const prevClass = this.player.armorClass;
    const prevPack = this.player.pack;
    const sanitized = sanitizeLoadoutWeapons(armorClass, weapons);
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
    this.terminalMenuOpen = false;
    this.pendingMpLoadout = null;
    this.lastSyncedTacticalRefs = {};
    this.speedDemonAwarded = false;
    this.baseAttackCheckAccum = 0;
    this.accumulator = 0;
    this.footstepDist = 0;
    this.dryFireTimer = 0;
    this.playerHealing = false;
    this.world.vfx.clearAll();
    this.voice.reset();
  }

  private resetOfflineMatchState(): void {
    this.mode = 'offline';
    this.roomInfo = null;
    this.netState = 'disconnected';
    this.netDisconnectReason = '';
    this.matchOver = false;
    this.mpMatchEndNotified = false;
    this.localPlayerId = 'player';
    this.localSlotId = -1;
    this.offlineCmdSeq = 1;
    this.world.clearActors();

    this.sim = new MatchSimulation({ seed: 1337, teamSize: 5, botBackfill: true });
    this.player = this.sim.addHumanPlayer('player', 'You', 'crimson_talon');
    this.player.isPlayer = true;
    // Drain synthetic join roster event on fresh offline start
    this.sim.drainPendingEvents();

    this.actors = this.sim.actors;
    this.projectiles = this.sim.projectiles;
    this.ctf = this.sim.ctf;
    this.baseSystems = this.sim.baseSystems;
    this.voice.setLocalTeam(this.player.team);

    this.telemetry.reset({
      mode: this.mode,
      mapName: MAP.NAME,
      mapSize: MAP.SIZE,
      team: this.player.team,
      quality: this.world.getLiveRenderStats().quality,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
      gpuRenderer: this.world.getGpuRendererName(),
    });
    this.clearHudTransientState();
    this.prevYaw = this.player.yaw;
    this.pushFeed('CTF Match Started — First to 5 Captures!', 'alert');
  }

  private createActorShellFromRoster(entry: RosterEntry): ActorState {
    const sp = BASES[entry.team].spawns[0];
    const gy = getHeight(sp.x, sp.z);
    return {
      id: entry.actorId,
      name: entry.name,
      team: entry.team,
      controller: entry.controller,
      isPlayer: entry.actorId === this.localPlayerId,
      role: entry.role,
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
      loadoutSlots: sanitizeLoadoutWeapons(entry.armorClass ?? 'medium', entry.loadoutSlots),
      energy: getActorMaxEnergy(entry.armorClass ?? 'medium', entry.pack ?? 'shield'),
      jetRechargeTimer: 0,
      health: ARMOR_CLASSES[entry.armorClass ?? 'medium'].maxHealth,
      maxHealth: ARMOR_CLASSES[entry.armorClass ?? 'medium'].maxHealth,
      alive: true,
      respawnTimer: 0,
      weapon: ARMOR_CLASSES[entry.armorClass ?? 'medium'].defaultWeapons[0],
      weaponCooldown: 0,
      chaingunSpin: 0,
      ammo: createDefaultAmmo(),
      kills: 0,
      deaths: 0,
      caps: 0,
      outOfBounds: false,
      botTimer: 0,
      botWaypointIndex: 0,
    };
  }

  private applyRoster(roster: RosterEntry[], room?: RoomSummary): void {
    if (room) {
      this.roomInfo = room;
    }
    this.rosterBySlot.clear();
    const activeIds = new Set<string>();

    for (let i = 0; i < roster.length; i++) {
      const r = roster[i];
      this.rosterBySlot.set(r.slotId, r);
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
        existing.isPlayer = r.actorId === this.localPlayerId;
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
      this.player = local;
      this.voice.setLocalTeam(this.player.team);
      const localRoster = roster.find((r) => r.actorId === this.localPlayerId);
      if (localRoster?.armorClass && localRoster?.pack) {
        this.confirmPendingMpLoadout(localRoster.armorClass, localRoster.pack);
      }
    }
    this.actors = Array.from(this.actorPool.values());
  }

  startOffline(): void {
    if (this.mode === 'multiplayer') {
      this.detachNetClient(true);
    }
    this.resetOfflineMatchState();
    this.start();
  }

  startMultiplayer(netClient: NetClient, joined: RoomJoinedPayload): void {
    this.detachNetClient(false);
    this.mode = 'multiplayer';
    this.netClient = netClient;
    this.netState = netClient.getState();
    this.netDisconnectReason = '';
    this.roomInfo = joined.room;
    this.localPlayerId = joined.localActorId;
    this.localSlotId = joined.localSlotId;
    this.matchOver = false;
    this.mpMatchEndNotified = false;
    this.lastServerTick = 0;

    this.predictor.reset();
    this.interpolator.reset();
    this.actorPool.clear();
    this.pingByActorId.clear();
    this.world.clearActors();
    this.ctf = createCtfState();
    this.baseSystems = createBaseSystemsState();
    this.projectiles = [];

    this.applyRoster(joined.roster, joined.room);
    if (!this.player) {
      this.player = this.createActorShellFromRoster({
        slotId: joined.localSlotId,
        actorId: joined.localActorId,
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
      mapName: MAP.NAME,
      mapSize: MAP.SIZE,
      team: this.player.team,
      quality: this.world.getLiveRenderStats().quality,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
      gpuRenderer: this.world.getGpuRendererName(),
    });
    this.clearHudTransientState();
    this.prevYaw = this.player.yaw;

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
      onRosterUpdate: (roster, room) => {
        this.applyRoster(roster, room);
      },
      onRejoined: (payload) => {
        this.localPlayerId = payload.localActorId;
        this.localSlotId = payload.localSlotId;
        this.roomInfo = payload.room;
        this.predictor.reset();
        this.interpolator.reset();
        this.actorPool.clear();
        this.world.clearActors();
        this.applyRoster(payload.roster, payload.room);
        this.pushFeed(`Reconnected to ${payload.room.name} [${payload.room.code}]`, 'alert');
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

    const modeTag = joined.room.botBackfill ? '5v5 CTF' : 'NO BOTS DUEL';
    this.pushFeed(
      `Joined ${joined.room.name} [${joined.room.code}] (${modeTag})`,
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

  switchTeam(): void {
    if (this.mode !== 'multiplayer' || !this.netClient) return;
    const target = getEnemyTeam(this.player.team);
    this.netClient.switchTeam(target);
  }

  private detachNetClient(leaveAndDisconnect: boolean): void {
    this.pendingMpLoadout = null;
    this.lastSyncedTacticalRefs = {};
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

    // Sync authoritative v12A tactical entities from snapshot
    this.syncTacticalFromSnapshot(snap);

    // Reconcile local player via ClientPredictor
    const authLocal = snap.actors.find((a) => a.slotId === this.localSlotId);
    if (authLocal) {
      const prevAlive = this.player.alive;
      this.predictor.reconcile(this.player, authLocal, snap.ackInputSeq, this.world.colliders, getActiveForceFields(this.baseSystems));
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
            authLocal.loadoutSlots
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
      if (!this.mpMatchEndNotified) {
        this.mpMatchEndNotified = true;
        this.matchOver = true;
        this.exitPointerLockSafe();
        const winner = snap.winner ?? 'draw';
        const title =
          winner === 'draw'
            ? 'MATCH DRAW'
            : `${BASES[winner].name.toUpperCase()} VICTORY`;
        this.flushTelemetry(false);
        const summary = `Final Score — Crimson Talon ${snap.score.crimson_talon} : ${snap.score.azure_spire} Azure Spire | Your Stats: ${this.player.caps} Caps, ${this.player.kills} Kills, ${this.player.deaths} Deaths`;
        this.callbacks.onMatchEnd(title, summary, snap.rematchCountdownSec);
      } else {
        const winner = snap.winner ?? 'draw';
        const title =
          winner === 'draw'
            ? 'MATCH DRAW'
            : `${BASES[winner].name.toUpperCase()} VICTORY`;
        const summary = `Final Score — Crimson Talon ${snap.score.crimson_talon} : ${snap.score.azure_spire} Azure Spire | Rematch in ${Math.ceil(snap.rematchCountdownSec)}s`;
        this.callbacks.onMatchEnd(title, summary, snap.rematchCountdownSec);
      }
    } else if (this.mpMatchEndNotified) {
      // Server started a new match automatically!
      this.mpMatchEndNotified = false;
      this.matchOver = false;
        this.world.vfx.clearAll();
      this.pushFeed('Rematch Started — First to 5 Captures!', 'alert');
      this.callbacks.onMatchResume?.();
    }
  }

  private applyInterpolatedSnapshot(nowMs: number): void {
    const sample = this.interpolator.sample(nowMs);
    if (!sample) return;

    this.ctf.score.crimson_talon = sample.score.crimson_talon;
    this.ctf.score.azure_spire = sample.score.azure_spire;
    this.ctf.matchTimeRemaining = sample.matchTimeRemaining;
    this.ctf.winner = sample.winner;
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
      }
      syncBasePowerFlags(this.baseSystems);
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
    actor.loadoutSlots = sanitizeLoadoutWeapons(actor.armorClass, sa.loadoutSlots);
    actor.controlledTurretId = this.resolveTurretIdFromSlot(
      sa.team,
      sa.controlledTurretSlot ?? -1
    );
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

  private readonly handlePageHide = (): void => {
    this.flushTelemetry(true);
  };

  private readonly handleVisibilityChange = (): void => {
    this.sound.setDocumentHidden(document.hidden);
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
    this.gamepadScoreboardHeld = false;
    this.touchControls?.resetInputs();
    this.touchMoveForward = 0;
    this.touchMoveRight = 0;
    this.touchFire = false;
    this.touchJet = false;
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

  private readonly menuGamepadLoop = (now: number): void => {
    if (this.running) {
      this.menuGamepadRafId = 0;
      return;
    }
    this.menuGamepadRafId = requestAnimationFrame(this.menuGamepadLoop);
    const dt = this.menuGamepadLastMs > 0 ? clampDelta((now - this.menuGamepadLastMs) / 1000) : 1 / 60;
    this.menuGamepadLastMs = now;
    this.pollControllers(dt);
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
      !this.commandCircuitOpen;
    this.touchControls?.setVisible(showVirtualPad);
    if (!showVirtualPad) {
      this.touchMoveForward = 0;
      this.touchMoveRight = 0;
      this.touchFire = false;
      this.touchJet = false;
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
    } else {
      this.packToggleQueued = true;
      const willActivatePack =
        this.player.pack === 'energy'
          ? this.player.packCooldown <= 0
          : this.player.pack === 'shield'
            ? !this.player.packActive && this.player.energy > 1
            : !this.player.packActive && this.player.energy > PACKS.repair.minEnergyToActivate;
      if (willActivatePack) {
        this.telemetry.recordPackActivation(this.player.pack);
        this.sound.playPackCue(this.player.pack as 'energy' | 'shield' | 'repair');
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

  private toggleTerminal(): void {
    if (this.commandCircuitOpen) return;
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
      ? this.touchControls.consumeFrame(this.controllerSettings, this.zoomLevel)
      : null;
    if (touch && touch.activeThisFrame) {
      this.activeInputMethod = 'touch';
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
      this.gamepadScoreboardHeld = false;
      this.touchMoveForward = 0;
      this.touchMoveRight = 0;
      this.touchFire = false;
      this.touchJet = false;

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
    this.gamepadScoreboardHeld = gp.scoreboardHeld;

    this.touchMoveForward = touch ? touch.moveForward : 0;
    this.touchMoveRight = touch ? touch.moveRight : 0;
    this.touchFire = touch ? touch.fire : false;
    this.touchJet = touch ? touch.jet : false;

    const dYaw = gp.lookDeltaYaw + (touch ? touch.lookDeltaYaw : 0);
    const dPitch = gp.lookDeltaPitch + (touch ? touch.lookDeltaPitch : 0);
    if (dYaw !== 0 || dPitch !== 0) {
      this.player.yaw += dYaw;
      this.player.pitch = clamp(
        this.player.pitch + dPitch,
        -Math.PI / 2 + 0.04,
        Math.PI / 2 - 0.04
      );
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
        if (!this.player.alive || termHit) {
          this.toggleTerminal();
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
      if (touch.terminalPressed) this.toggleTerminal();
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
    if (this.repairBeamIsLocal) {
      this.repairBeamActiveTimer = 0;
      this.sound.updateRepairBeamAudio(false);
    }
    this.sound.playWeaponSwitch(nextWeapon);
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.repeat && (e.code === 'F3' || e.code === 'Backquote')) {
      e.preventDefault();
      this.telemetryOverlayVisible = !this.telemetryOverlayVisible;
      return;
    }
    if (this.paused) return;

    if (e.code === 'Space' || e.code === 'Tab') {
      e.preventDefault();
    }

    if (e.code === 'Escape') {
      if (this.commsOpen) {
        this.commsOpen = false;
        this.vgsBranch = '';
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

    if (e.code === 'Tab') {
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
      if (e.code === 'KeyV' && !this.terminalMenuOpen && !this.commandCircuitOpen) {
        this.toggleComms();
        return;
      }
      if (e.code === 'KeyM') {
        this.sound.toggleMute();
        return;
      }
      if (e.code === 'KeyO' && !this.terminalMenuOpen) {
        this.toggleCommandCircuit();
        return;
      }
      if (e.code === 'Space') {
        this.triggerJumpTap();
      }
      const uiBlocked = this.terminalMenuOpen || this.commandCircuitOpen;
      if (e.code === 'KeyQ') {
        this.triggerPackAction();
      }
      if (e.code === 'KeyH') {
        this.triggerRepairKit();
      }
      if (e.code === 'KeyX') {
        this.triggerDropMine();
      }
      if (e.code === 'KeyB') {
        this.triggerPlaceBeacon();
      }
      if (e.code === 'KeyG') {
        this.triggerThrowGrenade();
      }
      if (e.code === 'KeyZ') {
        this.cycleScopeZoom();
      }
      if (e.code === 'KeyF') {
        this.triggerPassFlag();
      }
      if (e.code === 'KeyC') {
        this.toggleCameraMode();
      }
      if (e.code === 'KeyK' && !uiBlocked && this.player.alive) {
        this.resetScopeZoom();
        if (this.mode === 'offline') {
          this.sim.kOutActor(this.player.id);
        } else {
          this.netClient?.sendKOut();
        }
      }
      if (e.code === 'KeyE' && !this.commandCircuitOpen) {
        this.toggleTerminal();
      }
    }

    this.keys.add(e.code);

    const slots = this.player.loadoutSlots;
    if (e.code === 'Digit1' && slots[0]) this.switchPlayerWeapon(slots[0]);
    if (e.code === 'Digit2' && slots[1]) this.switchPlayerWeapon(slots[1]);
    if (e.code === 'Digit3' && slots[2]) this.switchPlayerWeapon(slots[2]);
    if (e.code === 'Digit4' && slots[3]) this.switchPlayerWeapon(slots[3]);
    if (e.code === 'Digit5' && slots[4]) this.switchPlayerWeapon(slots[4]);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Tab') {
      this.scoreboardVisible = false;
    }
    this.keys.delete(e.code);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.paused || this.terminalMenuOpen || this.commandCircuitOpen) return;
    if (this.touchControlsActive) return;
    if (e.target !== this.canvas && document.pointerLockElement !== this.canvas) return;
    this.activeInputMethod = 'kbm';
    if (document.pointerLockElement !== this.canvas && e.target === this.canvas) {
      this.requestPointerLockSafe();
    }
    if (e.button === 0) this.mouseLeft = true;
    if (e.button === 2) this.mouseRight = true;
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.paused || document.pointerLockElement !== this.canvas) return;
    const scale = (0.0022 * this.sensitivity) / this.zoomLevel;
    this.player.yaw -= e.movementX * scale;
    this.player.pitch = Math.max(
      -Math.PI / 2 + 0.04,
      Math.min(Math.PI / 2 - 0.04, this.player.pitch - e.movementY * scale)
    );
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
    this.paused = false;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.sound.unlock();
    this.voice.ensureLoaded();
    const lead = this.actors.find(
      (a) => a.id !== this.localPlayerId && a.team === this.player.team && a.alive
    );
    if (lead) {
      this.triggerVoice({
          actorId: lead.id,
          actorName: lead.name,
          team: lead.team,
          role: lead.controller === 'human' ? 'player' : lead.role,
          category: 'deploy',
          pos: lead.pos,
        });
    }
    this.sound.setPaused(false);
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
    const kbForward = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const kbRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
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
    const jumpPressed = this.jumpTapQueued;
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
        this.keys.has('ShiftLeft') ||
        this.keys.has('ShiftRight') ||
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
      } else if (ev.kind === 'comms') {
        const isLocal = ev.actorId === this.localPlayerId;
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
        const teamName = BASES[ev.team].name;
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
      if (ev.type === 'generator_down') {
        const teamName = BASES[ev.team].name;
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
        this.sound.playExplosion(BASES[ev.team].generator, this.player.pos, 'mortar');
        this.world.spawnExplosion(BASES[ev.team].generator, 12, 'mortar', { x: 0, y: 1, z: 0 }, 'metal');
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
            : `${BASES[ev.team].name} Generator restored.`,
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
        if (
          ev.attackerId !== ev.victimId &&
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
              subtext: `${Math.round(ev.damage)} DMG • AIR/FIELD DETONATION`,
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
          this.sound.playDamageTaken(ev.damage);
          this.rumbleIfGamepad(0.35, 0.75, 130);
          this.world.vfx.addTrauma(clamp(ev.damage / 75, 0.12, 0.55));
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
          if (wasEnemyCarrier && isAttackerLocal) {
            this.bannerText = 'FLAG DEFENDER!';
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
            });
          }
        }
        if (victim && victim.id === this.localPlayerId) {
          this.telemetry.recordDeath(victim.pos.x, victim.pos.z);
          this.sound.playDeath();
          this.damageIndicatorTimer = 0;
        }
        const weaponName = WEAPONS[ev.weapon].name;
        if (attacker && victim) {
          if (attacker.id === victim.id) {
            this.pushFeed(`${victim.name} cratered (${weaponName})`, 'normal');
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
        const flagName = BASES[ev.team].name;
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
            const persona = resolveVoicePersona(ally.name);
            this.triggerVoice({
                actorId: ally.id,
                actorName: ally.name,
                team: ally.team,
                role: ally.controller === 'human' ? 'player' : ally.role,
                category: 'flag_grab',
                preferredLineId: persona === 'heavy_m' ? 'flag_grab_04' : 'flag_grab_03',
                pos: ally.pos,
              });
          }
        } else if (grabber) {
          const isLocal = grabber.id === this.localPlayerId;
          const persona = resolveVoicePersona(grabber.name);
          this.triggerVoice({
              actorId: grabber.id,
              actorName: grabber.name,
              team: grabber.team,
              role: grabber.controller === 'human' ? 'player' : grabber.role,
              category: 'flag_grab',
              preferredLineId: persona === 'recon_f' ? 'flag_grab_02' : 'flag_grab_01',
              pos: grabber.pos,
              isPlayer: isLocal,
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
        const flagName = BASES[ev.team].name;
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
            });
          }
        }
      } else if (ev.type === 'flag_return') {
        if (ev.byActorName === this.player.name) this.telemetry.recordFlagEvent('return');
        const flagName = BASES[ev.team].name;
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
            });
          }
        }
      } else if (ev.type === 'flag_capture') {
        const teamName = BASES[ev.scoringTeam].name;
        this.pushFeed(
          `${ev.actorName} CAPTURED the flag for ${teamName}! (${ev.newScore}/${CTF.WIN_SCORE})`,
          'airshot'
        );
        this.bannerText = `${teamName.toUpperCase()} SCORES!`;
        this.bannerTimer = 2.4;
        this.sound.playFlagCue('capture');
        this.world.vfx.spawnFlagBurst(BASES[ev.scoringTeam].flagStand, ev.scoringTeam);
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
            });
        }
      } else if (ev.type === 'match_end' && !fromNetwork) {
        this.matchOver = true;
        this.paused = true;
        this.accumulator = 0;
        this.sound.setPaused(true);
        this.exitPointerLockSafe();
        const title =
          ev.winner === 'draw'
            ? 'MATCH DRAW'
            : `${BASES[ev.winner].name.toUpperCase()} VICTORY`;
        this.flushTelemetry(false);
        const summary = `Final Score — Crimson Talon ${this.ctf.score.crimson_talon} : ${this.ctf.score.azure_spire} Azure Spire | Your Stats: ${this.player.caps} Caps, ${this.player.kills} Kills, ${this.player.deaths} Deaths`;
        this.callbacks.onMatchEnd(title, summary);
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
    playerPrevHealth: number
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

    if (this.player.alive) {
      const surface = getSurfaceType(this.player.pos, this.world.colliders);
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
        this.sound.playLanding(impact, surface);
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

      this.playerHealing = this.player.health > playerPrevHealth + 0.01;
    } else {
      this.playerHealing = false;
    }

    this.repairMoteAccum += dt;
    if (this.repairMoteAccum >= 0.14) {
      this.repairMoteAccum = 0;
      for (let pIdx = 0; pIdx < REPAIR_PADS.length; pIdx++) {
        const pad = REPAIR_PADS[pIdx];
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

    const input = this.getPlayerInput();
    if (input.fire && this.player.alive && !this.player.controlledTurretId && !isEnergyOnlyWeapon(this.player.weapon) && this.player.ammo[this.player.weapon] <= 0 && this.dryFireTimer <= 0) {
      this.dryFireTimer = 0.35;
      this.sound.playDryFire();
    }

    if (this.mode === 'offline') {
      const cmd: PlayerCommand = {
        ...input,
        seq: this.offlineCmdSeq++,
        tick: this.sim.tick + 1,
        weapon: this.player.weapon,
      };
      const inputs = new Map<string, PlayerCommand>();
      inputs.set(this.player.id, cmd);

      const events = this.sim.step(dt, inputs);
      this.actors = this.sim.actors;
      this.projectiles = this.sim.projectiles;
      this.ctf = this.sim.ctf;
      this.baseSystems = this.sim.baseSystems;
      this.mines = this.sim.mines;
      this.beacons = this.sim.beacons;
      this.deployables = this.sim.deployables;
      this.droppedPacks = this.sim.droppedPacks;
      this.paintedTargets = this.sim.paintedTargets;
      this.teamOrders = this.sim.teamOrders;
    this.voice.setLocalTeam(this.player.team);
      this.handleSimEvents(events, false);
    } else {
      const { bundle, firedCosmetic } = this.predictor.recordAndPredict(
        this.player,
        input,
        dt,
        this.world.colliders,
        nowMs,
        getActiveForceFields(this.baseSystems)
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
      playerPrevHealth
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

    const speedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const carveRight = this.paused
      ? 0
      : clamp(
          (this.keys.has('KeyD') ? 1 : 0) -
            (this.keys.has('KeyA') ? 1 : 0) +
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

    const surface = getSurfaceType(this.player.pos, this.world.colliders);
    const playerCls = ARMOR_CLASSES[this.player.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium;
    const playerDragDecel = estimateAerodynamicDragDecel(
      this.player.vel,
      playerCls.airDragCoeff,
      getAerodynamicPostureMult(this.player.skiing, this.player.jetting),
      playerCls.maxSkiSpeed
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
      dragIntensity: clamp(playerDragDecel / 12, 0, 1),
      surface,
      chaingunSpinNorm:
        this.player.weapon === 'chaingun'
          ? this.player.chaingunSpin / WEAPONS.chaingun.spinUp
          : 0,
      healing: this.playerHealing,
      alive: this.player.alive,
      paused: this.mode === 'offline' ? this.paused : false,
      dt,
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

    this.sound.updateWorldEmitters(
      this.projectiles,
      this.actors,
      this.ctf.flags,
      REPAIR_PADS,
      this.localPlayerId,
      this.player.team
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
        const ownBase = BASES[this.player.team].center;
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
            });
          }
        }
      }
    }

    const effectiveThirdPerson = this.cameraMode === '3p' && this.zoomLevel === 1;
    this.world.syncActors(
      this.actors,
      dt,
      this.localPlayerId,
      (actorId) => this.voice.getActorVoicePulse(actorId),
      effectiveThirdPerson
    );
    this.world.syncFlags(this.ctf.flags, dt);
    this.world.syncBaseSystems(this.baseSystems, dt, this.player.controlledTurretId);
    this.world.syncProjectiles(this.projectiles);
    this.world.syncTacticalObjects(
      this.mines,
      this.beacons,
      this.deployables,
      this.droppedPacks,
      this.paintedTargets,
      dt
    );
    this.world.updateVfx(dt);
    this.world.updateViewmodel(
      this.player.weapon,
      dt,
      speedMs,
      this.player.alive,
      this.player.chaingunSpin,
      effectiveThirdPerson || this.zoomLevel > 1 || Boolean(this.player.controlledTurretId)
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
    const hudSnap = this.buildHudSnapshot();
    this.hud.render(hudSnap);
    if (this.touchControls) {
      const showPad =
        this.touchControlsActive &&
        !this.paused &&
        !this.matchOver &&
        !this.terminalMenuOpen &&
        !this.commandCircuitOpen;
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
            (hudSnap.terminalPrompt?.visible && hudSnap.terminalPrompt.powered && !hudSnap.terminalPrompt.menuOpen) ||
              !hudSnap.alive
          ),
          carryingEnemyFlag: hudSnap.carryingEnemyFlag,
          commsOpen: hudSnap.commsOpen,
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
        if (t.indoor) {
          return { pos: t.pos, label: 'INDOOR TURRET', yOff: -0.45, fwdOff: 0.45 };
        }
        // Offset cleanly above watchtower radar dish (y+1.0..2.5) and turret head (y+1.05..1.72)
        return { pos: t.pos, label: `BASE TURRET ${i + 1}`, yOff: 2.95, fwdOff: 1.55 };
      }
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

      // Swept raycast from eye -> desired 3P camera so thin bunker blast walls never occlude trooper
      const activeFF = getActiveForceFields(this.baseSystems);
      const camWallHit = segmentBoxHit(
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
            camX = eyeX - look.x * 1.4;
            camY = eyeY + 0.35;
            camZ = eyeZ - look.z * 1.4;
            break;
          }
        }
      }
      const minCamY = getHeight(camX, camZ) + 0.45;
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

  private buildIffMarkers(): IffMarker[] {
    const markers: IffMarker[] = [];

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

    // Layer 1: Static colliders & terrain establish occlusion ceiling
    const boxHit = segmentBoxHit(eye, end, this.world.colliders);
    if (boxHit) {
      const d = boxHit.t * MAX_RANGE;
      if (d < maxDist) {
        maxDist = d;
        hitY = boxHit.point.y;
        targetKind = 'terrain';
      }
    }
    const rampHit = segmentRampHit(eye, end, this.world.colliders);
    if (rampHit) {
      const d = rampHit.t * MAX_RANGE;
      if (d < maxDist) {
        maxDist = d;
        hitY = rampHit.point.y;
        targetKind = 'terrain';
      }
    }
    const terHit = raycastTerrain(eye, look, maxDist);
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
    const fullEn = laserCfg.energyCost ?? 26;
    const minEn = laserCfg.minEnergy ?? 12;
    const energyFrac = clamp(this.player.energy / fullEn, 0, 1);
    const laserChargePct = Math.round(energyFrac * 100);
    const laserEstDamage =
      this.player.energy < minEn ? 0 : Math.round(laserCfg.directDamage * energyFrac);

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
      220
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
      turrets.push({
        id: t.id,
        label: t.indoor ? 'INDOOR TURRET' : `BASE TURRET ${i + 1}`,
        kind: 'base',
        online: t.online && !t.destroyed,
        hpPct: Math.round((t.health / Math.max(1, t.maxHealth)) * 100),
        pilotedBy: pilot ? pilot.name : null,
        pos: t.pos,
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
    const hit = findActorTerminal(this.baseSystems, this.player, this.deployables);
    if (!this.player.alive) {
      return { visible: true, powered: true, menuOpen: this.terminalMenuOpen };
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

    blips.push({ x: MIDFIELD_STATION.x, z: MIDFIELD_STATION.z, kind: 'terminal', online: true });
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
        isEnemySpottedByTeam(a, this.player.pos, this.player.team, radarRange, this.deployables, this.beacons)
      ) {
        blips.push({ x: a.pos.x, z: a.pos.z, kind: 'enemy' });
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
      this.player.alive && speedMs > 32
        ? clamp((speedMs - 32) / 28, 0, 1) * 0.65
        : 0;

    const localPing = this.netClient ? this.netClient.getPingMs() : 0;
    this.enforceScopeZoomInvariant();
    const scopeTelemetry = this.zoomLevel > 1 ? this.computeScopeTelemetry() : null;
    const leadCaret = this.computeLeadCaret();
    const mortarArcHint = this.computeMortarArcHint();
    const minimap = this.buildMinimapSnapshot();
    const piloted = this.findActivePilotedTurret();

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
      hitmarkerTimer: this.hitmarkerTimer,
      hitmarkerAirshot: this.hitmarkerAirshot,
      killConfirmTimer: this.killConfirmTimer,
      damageIndicatorAngle: this.damageIndicatorAngle,
      damageIndicatorTimer: this.damageIndicatorTimer,
      lowHealthAlpha,
      speedLinesAlpha,
      bannerText: this.bannerText,
      bannerTimer: this.bannerTimer,
      feed: this.feed,
      iffMarkers: this.buildIffMarkers(),
      scoreboardVisible: this.scoreboardVisible || this.gamepadScoreboardHeld,
      scoreboard: this.actors.map((a) => ({
        id: a.id,
        name: a.name,
        team: a.team,
        kills: a.kills,
        deaths: a.deaths,
        caps: a.caps,
        isPlayer: a.id === this.localPlayerId,
        controller: a.controller,
        pingMs:
          this.mode === 'multiplayer' && a.controller === 'human'
            ? a.id === this.localPlayerId
              ? localPing
              : (this.pingByActorId.get(a.id) ?? 0)
            : undefined,
      })),
      commsOpen: this.commsOpen,
      muted: this.sound.isMuted(),
      carryingEnemyFlag,
      inputMethod: this.activeInputMethod,
      gamepadConnected: this.gamepad.getStatus().connected,
      gamepadGlyphs: this.gamepad.getStatus().glyphStyle,
      touchControlsActive: this.touchControlsActive,
      activeComm: this.voice.getActiveCommState(),
      net: this.buildNetHudStatus(),
      telemetryOverlay: this.telemetryOverlayVisible
        ? this.telemetry.getLiveOverlay(this.player.armorClass ?? 'medium', this.player.weapon, localPing)
        : null,
    };
  }
}
