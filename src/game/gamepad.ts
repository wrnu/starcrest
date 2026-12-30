import type { ControllerSettings, GamepadGlyphStyle } from './types';

export const DEFAULT_CONTROLLER_SETTINGS: ControllerSettings = {
  gamepadSensitivity: 1.2,
  gamepadDeadzone: 0.15,
  invertY: false,
  rumbleEnabled: true,
  touchControlsMode: 'auto',
  touchSensitivity: 1.2,
  touchMoveSensitivity: 1.45,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function sanitizeControllerSettings(
  raw: Partial<ControllerSettings> | null | undefined
): ControllerSettings {
  const src = raw ?? {};
  return {
    gamepadSensitivity:
      typeof src.gamepadSensitivity === 'number' && Number.isFinite(src.gamepadSensitivity)
        ? clamp(src.gamepadSensitivity, 0.4, 2.5)
        : DEFAULT_CONTROLLER_SETTINGS.gamepadSensitivity,
    gamepadDeadzone:
      typeof src.gamepadDeadzone === 'number' && Number.isFinite(src.gamepadDeadzone)
        ? clamp(src.gamepadDeadzone, 0.05, 0.3)
        : DEFAULT_CONTROLLER_SETTINGS.gamepadDeadzone,
    invertY: typeof src.invertY === 'boolean' ? src.invertY : DEFAULT_CONTROLLER_SETTINGS.invertY,
    rumbleEnabled:
      typeof src.rumbleEnabled === 'boolean'
        ? src.rumbleEnabled
        : DEFAULT_CONTROLLER_SETTINGS.rumbleEnabled,
    touchControlsMode:
      src.touchControlsMode === 'on' || src.touchControlsMode === 'off' || src.touchControlsMode === 'auto'
        ? src.touchControlsMode
        : DEFAULT_CONTROLLER_SETTINGS.touchControlsMode,
    touchSensitivity:
      typeof src.touchSensitivity === 'number' && Number.isFinite(src.touchSensitivity)
        ? clamp(src.touchSensitivity, 0.4, 2.5)
        : DEFAULT_CONTROLLER_SETTINGS.touchSensitivity,
    touchMoveSensitivity:
      typeof src.touchMoveSensitivity === 'number' && Number.isFinite(src.touchMoveSensitivity)
        ? clamp(src.touchMoveSensitivity, 0.6, 2.5)
        : DEFAULT_CONTROLLER_SETTINGS.touchMoveSensitivity,
  };
}

export interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value?: number;
}

export interface GamepadActuatorLike {
  playEffect?: (
    type: 'dual-rumble',
    params: {
      startDelay?: number;
      duration: number;
      weakMagnitude: number;
      strongMagnitude: number;
    }
  ) => Promise<unknown> | unknown;
}

export interface GamepadLike {
  readonly id: string;
  readonly index: number;
  readonly connected: boolean;
  readonly mapping?: string;
  readonly axes: ArrayLike<number>;
  readonly buttons: ArrayLike<GamepadButtonLike>;
  readonly vibrationActuator?: GamepadActuatorLike | null;
}

export interface GamepadFrame {
  connected: boolean;
  activeThisFrame: boolean;
  gamepadName: string;
  glyphStyle: GamepadGlyphStyle;
  justConnectedName: string | null;
  justDisconnected: boolean;
  moveForward: number;
  moveRight: number;
  lookDeltaYaw: number;
  lookDeltaPitch: number;
  fire: boolean;
  jet: boolean;
  scoreboardHeld: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;
  packPressed: boolean;
  grenadePressed: boolean;
  interactOrPassPressed: boolean;
  nextWeaponPressed: boolean;
  scopePressed: boolean;
  cameraPressed: boolean;
  repairKitPressed: boolean;
  minePressed: boolean;
  beaconPressed: boolean;
  commsPressed: boolean;
  commandCircuitPressed: boolean;
  pausePressed: boolean;
  uiConfirm: boolean;
  uiBack: boolean;
  uiNavX: -1 | 0 | 1;
  uiNavY: -1 | 0 | 1;
}

export interface GamepadStatus {
  connected: boolean;
  name: string;
  glyphStyle: GamepadGlyphStyle;
}

const TRIGGER_ON_THRESHOLD = 0.25;
const TRIGGER_OFF_THRESHOLD = 0.18;
const VIEW_HOLD_SCOREBOARD_SEC = 0.25;
const UI_NAV_REPEAT_SEC = 0.22;
const BASE_LOOK_RAD_PER_SEC = 2.65;

export function detectGamepadGlyphStyle(id: string): GamepadGlyphStyle {
  const s = id || '';
  if (/dualsense|dualshock|playstation|sony|054c/i.test(s)) {
    return 'playstation';
  }
  if (/xbox|xinput|microsoft|045e/i.test(s)) {
    return 'xbox';
  }
  return 'generic';
}

export function applyRadialDeadzone(
  x: number,
  y: number,
  deadzone: number,
  outer = 0.95
): { x: number; y: number; mag: number } {
  const sx = Number.isFinite(x) ? x : 0;
  const sy = Number.isFinite(y) ? y : 0;
  const rawMag = Math.hypot(sx, sy);
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : 0.15, 0, 0.9);
  const out = clamp(Number.isFinite(outer) ? outer : 0.95, dz + 0.01, 1.0);
  if (rawMag <= dz) {
    return { x: 0, y: 0, mag: 0 };
  }
  const scaled = clamp((rawMag - dz) / (out - dz), 0, 1);
  const inv = 1 / rawMag;
  return {
    x: sx * inv * scaled,
    y: sy * inv * scaled,
    mag: scaled,
  };
}

export function applyLookCurve(
  x: number,
  y: number,
  deadzone: number,
  exponent = 1.8
): { x: number; y: number } {
  const r = applyRadialDeadzone(x, y, deadzone);
  if (r.mag <= 0) {
    return { x: 0, y: 0 };
  }
  const exp = Number.isFinite(exponent) && exponent > 0 ? exponent : 1.8;
  const curvedMag = Math.pow(r.mag, exp);
  const ratio = curvedMag / r.mag;
  return {
    x: r.x * ratio,
    y: r.y * ratio,
  };
}

function readAxis(pad: GamepadLike, idx: number): number {
  if (!pad.axes || idx < 0 || idx >= pad.axes.length) return 0;
  const v = pad.axes[idx];
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, -1, 1) : 0;
}

function readButtonPressed(pad: GamepadLike, idx: number): boolean {
  if (!pad.buttons || idx < 0 || idx >= pad.buttons.length) return false;
  const b = pad.buttons[idx];
  if (!b) return false;
  if (typeof b.pressed === 'boolean') return b.pressed;
  return typeof b.value === 'number' && b.value > 0.5;
}

function readButtonValue(pad: GamepadLike, idx: number): number {
  if (!pad.buttons || idx < 0 || idx >= pad.buttons.length) return 0;
  const b = pad.buttons[idx];
  if (!b) return 0;
  if (typeof b.value === 'number' && Number.isFinite(b.value)) {
    return clamp(b.value, 0, 1);
  }
  return b.pressed ? 1 : 0;
}

function createEmptyFrame(): GamepadFrame {
  return {
    connected: false,
    activeThisFrame: false,
    gamepadName: '',
    glyphStyle: 'generic',
    justConnectedName: null,
    justDisconnected: false,
    moveForward: 0,
    moveRight: 0,
    lookDeltaYaw: 0,
    lookDeltaPitch: 0,
    fire: false,
    jet: false,
    scoreboardHeld: false,
    jumpPressed: false,
    jumpHeld: false,
    packPressed: false,
    grenadePressed: false,
    interactOrPassPressed: false,
    nextWeaponPressed: false,
    scopePressed: false,
    cameraPressed: false,
    repairKitPressed: false,
    minePressed: false,
    beaconPressed: false,
    commsPressed: false,
    commandCircuitPressed: false,
    pausePressed: false,
    uiConfirm: false,
    uiBack: false,
    uiNavX: 0,
    uiNavY: 0,
  };
}

export class GamepadController {
  private readonly reader: () => ArrayLike<GamepadLike | null>;
  private activeIndex: number | null = null;
  private wasConnected = false;
  private lastGamepadName = '';
  private lastGlyphStyle: GamepadGlyphStyle = 'generic';
  private prevButtons: boolean[] = new Array(20).fill(false);
  private fireHeld = false;
  private jetHeld = false;
  private viewHoldSec = 0;
  private viewHeldAsScoreboard = false;
  private prevNavX: -1 | 0 | 1 = 0;
  private prevNavY: -1 | 0 | 1 = 0;
  private navRepeatXTimer = 0;
  private navRepeatYTimer = 0;
  private lastRumbleEndMs = 0;
  private lastRumbleStrength = 0;
  private activePadRef: GamepadLike | null = null;

  constructor(getGamepads?: () => ArrayLike<GamepadLike | null>) {
    this.reader =
      getGamepads ??
      (() => {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
            return navigator.getGamepads();
          }
        } catch {
          // Ignore browser restrictions
        }
        return [];
      });
  }

  getStatus(): GamepadStatus {
    return {
      connected: this.wasConnected,
      name: this.lastGamepadName,
      glyphStyle: this.lastGlyphStyle,
    };
  }

  reset(): void {
    this.prevButtons.fill(false);
    this.fireHeld = false;
    this.jetHeld = false;
    this.viewHoldSec = 0;
    this.viewHeldAsScoreboard = false;
    this.prevNavX = 0;
    this.prevNavY = 0;
    this.navRepeatXTimer = 0;
    this.navRepeatYTimer = 0;
  }

  private pickActiveGamepad(): GamepadLike | null {
    const pads = this.reader();
    if (!pads || pads.length === 0) return null;

    let active: GamepadLike | null = null;
    let preferred: GamepadLike | null = null;
    let fallback: GamepadLike | null = null;

    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      if (this.activeIndex !== null && p.index === this.activeIndex) {
        active = p;
      }
      if (p.mapping === 'standard' && !preferred) {
        preferred = p;
      } else if (!fallback) {
        fallback = p;
      }
    }
    if (active) {
      if (active.mapping !== 'standard' && preferred) {
        return preferred;
      }
      return active;
    }
    return preferred ?? fallback;
  }

  poll(dt: number, settings: ControllerSettings, zoomLevel: number): GamepadFrame {
    const frame = createEmptyFrame();
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const pad = this.pickActiveGamepad();
    this.activePadRef = pad;

    if (!pad) {
      if (this.wasConnected) {
        frame.justDisconnected = true;
      }
      this.wasConnected = false;
      this.activeIndex = null;
      this.lastGamepadName = '';
      this.lastGlyphStyle = 'generic';
      this.reset();
      return frame;
    }

    const name = pad.id || `Gamepad ${pad.index + 1}`;
    const glyphStyle = detectGamepadGlyphStyle(name);
    if (!this.wasConnected || this.activeIndex !== pad.index) {
      frame.justConnectedName = name;
      this.reset();
    }
    this.wasConnected = true;
    this.activeIndex = pad.index;
    this.lastGamepadName = name;
    this.lastGlyphStyle = glyphStyle;

    frame.connected = true;
    frame.gamepadName = name;
    frame.glyphStyle = glyphStyle;

    // Sticks
    const leftStick = applyRadialDeadzone(
      readAxis(pad, 0),
      readAxis(pad, 1),
      settings.gamepadDeadzone
    );
    frame.moveForward = -leftStick.y;
    frame.moveRight = leftStick.x;

    const rightStick = applyLookCurve(
      readAxis(pad, 2),
      readAxis(pad, 3),
      settings.gamepadDeadzone,
      1.8
    );
    const lookRate = (BASE_LOOK_RAD_PER_SEC * settings.gamepadSensitivity) / Math.max(1, zoomLevel);
    frame.lookDeltaYaw = -rightStick.x * lookRate * safeDt;
    const ySign = settings.invertY ? 1 : -1;
    frame.lookDeltaPitch = rightStick.y * ySign * lookRate * safeDt;

    // Analog triggers with hysteresis (RT = 7 fire, LT = 6 jet)
    const rtVal = readButtonValue(pad, 7);
    const ltVal = readButtonValue(pad, 6);
    this.fireHeld = this.fireHeld ? rtVal >= TRIGGER_OFF_THRESHOLD : rtVal > TRIGGER_ON_THRESHOLD;
    this.jetHeld = this.jetHeld ? ltVal >= TRIGGER_OFF_THRESHOLD : ltVal > TRIGGER_ON_THRESHOLD;
    frame.fire = this.fireHeld;
    frame.jet = this.jetHeld;

    // Read digital button states & compute rising edges
    const btnCount = Math.min(20, pad.buttons ? pad.buttons.length : 0);
    const curButtons: boolean[] = new Array(20).fill(false);
    let anyButtonPressed = false;
    for (let i = 0; i < btnCount; i++) {
      const pressed = readButtonPressed(pad, i);
      curButtons[i] = pressed;
      if (pressed) anyButtonPressed = true;
    }

    const rising = (idx: number): boolean => curButtons[idx] && !this.prevButtons[idx];

    // Tap-to-Ski canon: strictly rising edge ONLY on LB (4) or A/Cross (0)
    frame.jumpPressed = rising(4) || rising(0);
    // Held state exposed solely for continuous aerial vehicle hover-climb when piloting
    frame.jumpHeld = Boolean(curButtons[4] || curButtons[0]);
    frame.packPressed = rising(1); // B / Circle
    frame.interactOrPassPressed = rising(2); // X / Square
    frame.nextWeaponPressed = rising(3); // Y / Triangle
    frame.grenadePressed = rising(5); // RB / R1
    frame.pausePressed = rising(9); // Menu / Start
    frame.cameraPressed = rising(10); // LS / L3
    frame.scopePressed = rising(11); // RS / R3
    frame.repairKitPressed = rising(12); // D-Pad Up
    frame.minePressed = rising(13); // D-Pad Down
    frame.beaconPressed = rising(14); // D-Pad Left
    frame.commsPressed = rising(15); // D-Pad Right

    // View / Select (8): short tap (<0.25s) -> Command Circuit, hold (>=0.25s) -> Scoreboard
    const viewDown = curButtons[8];
    const viewWasDown = this.prevButtons[8];
    if (viewDown) {
      this.viewHoldSec += safeDt;
      if (this.viewHoldSec >= VIEW_HOLD_SCOREBOARD_SEC) {
        this.viewHeldAsScoreboard = true;
        frame.scoreboardHeld = true;
      }
    } else if (viewWasDown) {
      if (!this.viewHeldAsScoreboard) {
        frame.commandCircuitPressed = true;
      }
      this.viewHoldSec = 0;
      this.viewHeldAsScoreboard = false;
    }

    // Overlay / UI Navigation
    frame.uiConfirm = rising(0);
    frame.uiBack = rising(1);

    const rawNavX: -1 | 0 | 1 = curButtons[14]
      ? -1
      : curButtons[15]
        ? 1
        : frame.moveRight < -0.55
          ? -1
          : frame.moveRight > 0.55
            ? 1
            : 0;
    const rawNavY: -1 | 0 | 1 = curButtons[12]
      ? -1
      : curButtons[13]
        ? 1
        : frame.moveForward > 0.55
          ? -1
          : frame.moveForward < -0.55
            ? 1
            : 0;

    if (rawNavX === 0) {
      this.navRepeatXTimer = 0;
    } else if (rawNavX !== this.prevNavX) {
      frame.uiNavX = rawNavX;
      this.navRepeatXTimer = UI_NAV_REPEAT_SEC;
    } else {
      this.navRepeatXTimer -= safeDt;
      if (this.navRepeatXTimer <= 0) {
        frame.uiNavX = rawNavX;
        this.navRepeatXTimer = UI_NAV_REPEAT_SEC;
      }
    }
    this.prevNavX = rawNavX;

    if (rawNavY === 0) {
      this.navRepeatYTimer = 0;
    } else if (rawNavY !== this.prevNavY) {
      frame.uiNavY = rawNavY;
      this.navRepeatYTimer = UI_NAV_REPEAT_SEC;
    } else {
      this.navRepeatYTimer -= safeDt;
      if (this.navRepeatYTimer <= 0) {
        frame.uiNavY = rawNavY;
        this.navRepeatYTimer = UI_NAV_REPEAT_SEC;
      }
    }
    this.prevNavY = rawNavY;

    for (let i = 0; i < 20; i++) {
      this.prevButtons[i] = curButtons[i];
    }

    frame.activeThisFrame =
      anyButtonPressed ||
      frame.fire ||
      frame.jet ||
      frame.commandCircuitPressed ||
      Math.abs(frame.moveForward) > 0.01 ||
      Math.abs(frame.moveRight) > 0.01 ||
      Math.abs(frame.lookDeltaYaw) > 1e-5 ||
      Math.abs(frame.lookDeltaPitch) > 1e-5;

    return frame;
  }

  rumble(
    intensityWeak: number,
    intensityStrong: number,
    durationMs: number,
    enabled: boolean
  ): void {
    if (!enabled) return;
    const pad = this.activePadRef;
    if (!pad || !pad.connected) return;
    const actuator = pad.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== 'function') return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const weak = clamp(intensityWeak, 0, 1);
    const strong = clamp(intensityStrong, 0, 1);
    const strength = Math.max(weak, strong);
    const dur = clamp(Math.round(durationMs), 10, 400);

    // Rate-limit overlapping rumbles unless the new cue is meaningfully stronger
    if (now < this.lastRumbleEndMs && strength <= this.lastRumbleStrength + 0.1) {
      return;
    }

    this.lastRumbleEndMs = now + dur * 0.8;
    this.lastRumbleStrength = strength;

    try {
      const res = actuator.playEffect('dual-rumble', {
        startDelay: 0,
        duration: dur,
        weakMagnitude: weak,
        strongMagnitude: strong,
      });
      if (res && typeof (res as Promise<unknown>).catch === 'function') {
        (res as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Unsupported browser or disconnected actuator — safely ignore
    }
  }
}
