import type { ControllerSettings, PackId, TouchControlsMode } from '../game/types';

export interface TouchEnvironmentInfo {
  maxTouchPoints: number;
  coarsePointer: boolean;
  finePointer?: boolean;
  gamepadConnected: boolean;
  sawTouch: boolean;
}

export interface VirtualStickResult {
  forward: number;
  right: number;
  clampedX: number;
  clampedY: number;
}

export interface TouchLookDelta {
  dYaw: number;
  dPitch: number;
}

export interface TouchInputFrame {
  activeThisFrame: boolean;
  moveForward: number;
  moveRight: number;
  lookDeltaYaw: number;
  lookDeltaPitch: number;
  fire: boolean;
  jet: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;
  packPressed: boolean;
  grenadePressed: boolean;
  scopePressed: boolean;
  nextWeaponPressed: boolean;
  repairKitPressed: boolean;
  minePressed: boolean;
  beaconPressed: boolean;
  commandCircuitPressed: boolean;
  commsPressed: boolean;
  cameraPressed: boolean;
  pausePressed: boolean;
  terminalPressed: boolean;
  passFlagPressed: boolean;
  voicePttHeld: boolean;
}

export interface TouchHudState {
  pack: PackId;
  packActive: boolean;
  beltGrenades: number;
  repairKits: number;
  repairKitActive: boolean;
  mines: number;
  beacons: number;
  zoomLevel: 1 | 2.5 | 5;
  cameraMode: '1p' | '3p';
  pilotingTurret: boolean;
  showTerminalPill: boolean;
  carryingEnemyFlag: boolean;
  commsOpen: boolean;
  showVoicePtt?: boolean;
  voiceTransmitting?: boolean;
}

const STICK_MAX_RADIUS = 46;
const STICK_DEADZONE = 0.1;
const MAX_LOOK_DELTA_PX = 140;
const TOUCH_LOOK_RAD_PER_PX = 0.0052;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function resolveTouchControlsEnabled(
  mode: TouchControlsMode,
  env: TouchEnvironmentInfo
): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  const isTouchPrimary =
    env.coarsePointer || env.sawTouch || (env.maxTouchPoints > 0 && !env.finePointer);
  return isTouchPrimary && !env.gamepadConnected;
}

export function computeVirtualStickAxes(
  dx: number,
  dy: number,
  maxRadius: number,
  deadzone = STICK_DEADZONE
): VirtualStickResult {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const rMax = Number.isFinite(maxRadius) && maxRadius > 1 ? maxRadius : STICK_MAX_RADIUS;
  const dz = clamp(Number.isFinite(deadzone) ? deadzone : STICK_DEADZONE, 0, 0.9);

  const rawDist = Math.hypot(safeDx, safeDy);
  let clampedX = safeDx;
  let clampedY = safeDy;
  if (rawDist > rMax && rawDist > 1e-6) {
    const scale = rMax / rawDist;
    clampedX = safeDx * scale;
    clampedY = safeDy * scale;
  }

  const normX = clampedX / rMax;
  const normY = clampedY / rMax;
  const mag = Math.hypot(normX, normY);
  if (mag <= dz) {
    return { forward: 0, right: 0, clampedX, clampedY };
  }

  const scaled = clamp((mag - dz) / Math.max(0.01, 1 - dz), 0, 1);
  const inv = 1 / mag;
  return {
    forward: -normY * inv * scaled,
    right: normX * inv * scaled,
    clampedX,
    clampedY,
  };
}

export function computeTouchLookDelta(
  dxPx: number,
  dyPx: number,
  sensitivity: number,
  zoomLevel: number,
  invertY: boolean
): TouchLookDelta {
  const sx = Number.isFinite(dxPx) ? clamp(dxPx, -MAX_LOOK_DELTA_PX, MAX_LOOK_DELTA_PX) : 0;
  const sy = Number.isFinite(dyPx) ? clamp(dyPx, -MAX_LOOK_DELTA_PX, MAX_LOOK_DELTA_PX) : 0;
  const sens = Number.isFinite(sensitivity) ? clamp(sensitivity, 0.2, 4.0) : 1.0;
  const zoom = Number.isFinite(zoomLevel) && zoomLevel >= 1 ? zoomLevel : 1;
  const scale = (TOUCH_LOOK_RAD_PER_PX * sens) / zoom;
  const ySign = invertY ? 1 : -1;
  return {
    dYaw: -sx * scale,
    dPitch: sy * ySign * scale,
  };
}

function shortPackLabel(pack: PackId): string {
  switch (pack) {
    case 'energy':
      return 'ENRG';
    case 'shield':
      return 'SHLD';
    case 'repair':
      return 'REPR';
    case 'ammo_pack':
      return 'AMMO';
    case 'deploy_turret':
      return 'TURR';
    case 'deploy_inv':
      return 'INV';
    case 'deploy_sensor':
      return 'SENS';
    default:
      return 'PACK';
  }
}

export class TouchControlsOverlay {
  private readonly root: HTMLElement;
  private readonly container: HTMLElement;
  private readonly lookZone: HTMLElement;
  private readonly stickZone: HTMLElement;
  private readonly stickBase: HTMLElement;
  private readonly stickPuck: HTMLElement;
  private readonly fireBtn: HTMLButtonElement;
  private readonly skiBtn: HTMLButtonElement;
  private readonly jetBtn: HTMLButtonElement;
  private readonly packBtn: HTMLButtonElement;
  private readonly packSubEl: HTMLSpanElement;
  private readonly grenBtn: HTMLButtonElement;
  private readonly grenBadgeEl: HTMLSpanElement;
  private readonly scopeBtn: HTMLButtonElement;
  private readonly scopeBadgeEl: HTMLSpanElement;
  private readonly wepBtn: HTMLButtonElement;
  private readonly kitBtn: HTMLButtonElement;
  private readonly kitBadgeEl: HTMLSpanElement;
  private readonly mineBtn: HTMLButtonElement;
  private readonly mineBadgeEl: HTMLSpanElement;
  private readonly bcnBtn: HTMLButtonElement;
  private readonly bcnBadgeEl: HTMLSpanElement;
  private readonly cmdBtn: HTMLButtonElement;
  private readonly cmdLabelEl: HTMLSpanElement;
  private readonly radioBtn: HTMLButtonElement;
  private readonly camBtn: HTMLButtonElement;
  private readonly camLabelEl: HTMLSpanElement;
  private readonly micBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly termPillBtn: HTMLButtonElement;
  private readonly passFlagPillBtn: HTMLButtonElement;
  private readonly portraitHintEl: HTMLElement;

  private visible = false;
  private portraitDismissed = false;
  private lastPortraitHintVisible: boolean | null = null;
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private firePointerId: number | null = null;
  private fireLastX = 0;
  private fireLastY = 0;
  private jetPointerId: number | null = null;
  private micPointerId: number | null = null;

  private moveForward = 0;
  private moveRight = 0;
  private pendingLookDx = 0;
  private pendingLookDy = 0;
  private fireHeld = false;
  private jetHeld = false;
  private voicePttHeld = false;
  private activeSinceLastConsume = false;

  private jumpPressed = false;
  private skiHeld = false;
  private packPressed = false;
  private grenadePressed = false;
  private scopePressed = false;
  private nextWeaponPressed = false;
  private repairKitPressed = false;
  private minePressed = false;
  private beaconPressed = false;
  private commandCircuitPressed = false;
  private commsPressed = false;
  private cameraPressed = false;
  private pausePressed = false;
  private terminalPressed = false;
  private passFlagPressed = false;

  private lastStateSig = '';

  constructor(root: HTMLElement) {
    this.root = root;

    this.container = document.createElement('div');
    this.container.className = 'touch-controls';
    this.container.setAttribute('aria-label', 'Virtual Touch Controls');

    // Right look capture surface (sits behind action buttons)
    this.lookZone = document.createElement('div');
    this.lookZone.className = 'tc-look-zone';
    this.lookZone.dataset.tcControl = 'look';

    // Left virtual joystick zone
    this.stickZone = document.createElement('div');
    this.stickZone.className = 'tc-stick-zone';
    this.stickZone.dataset.tcControl = 'stick';

    this.stickBase = document.createElement('div');
    this.stickBase.className = 'tc-stick-base';
    this.stickPuck = document.createElement('div');
    this.stickPuck.className = 'tc-stick-puck';
    this.stickBase.appendChild(this.stickPuck);
    this.stickZone.appendChild(this.stickBase);

    // Right thumb action cluster
    const rightCluster = document.createElement('div');
    rightCluster.className = 'tc-actions-right';

    this.fireBtn = this.makeBtn('tc-btn tc-btn-fire', 'FIRE', 'fire');
    this.skiBtn = this.makeBtn('tc-btn tc-btn-ski', 'SKI', 'ski');
    this.jetBtn = this.makeBtn('tc-btn tc-btn-jet', 'JET', 'jet');

    this.packBtn = this.makeBtn('tc-btn tc-btn-pack', 'PACK', 'pack');
    this.packSubEl = document.createElement('span');
    this.packSubEl.className = 'tc-btn-sub';
    this.packSubEl.textContent = 'SHLD';
    this.packBtn.appendChild(this.packSubEl);

    this.grenBtn = this.makeBtn('tc-btn tc-btn-gren', 'GREN', 'gren');
    this.grenBadgeEl = this.makeBadge('3');
    this.grenBtn.appendChild(this.grenBadgeEl);

    this.scopeBtn = this.makeBtn('tc-btn tc-btn-scope', 'SCOPE', 'scope');
    this.scopeBadgeEl = this.makeBadge('1x');
    this.scopeBtn.appendChild(this.scopeBadgeEl);

    this.wepBtn = this.makeBtn('tc-btn tc-btn-wep', 'WEP', 'wep');

    rightCluster.append(
      this.fireBtn,
      this.skiBtn,
      this.jetBtn,
      this.packBtn,
      this.grenBtn,
      this.scopeBtn,
      this.wepBtn
    );

    // Upper-right tactical utility strip
    const utilStrip = document.createElement('div');
    utilStrip.className = 'tc-utility-top';

    this.kitBtn = this.makeBtn('tc-util-btn', 'KIT', 'kit');
    this.kitBadgeEl = this.makeBadge('1');
    this.kitBtn.appendChild(this.kitBadgeEl);

    this.mineBtn = this.makeBtn('tc-util-btn', 'MINE', 'mine');
    this.mineBadgeEl = this.makeBadge('3');
    this.mineBtn.appendChild(this.mineBadgeEl);

    this.bcnBtn = this.makeBtn('tc-util-btn', 'BCN', 'beacon');
    this.bcnBadgeEl = this.makeBadge('3');
    this.bcnBtn.appendChild(this.bcnBadgeEl);

    this.cmdBtn = this.makeBtn('tc-util-btn tc-util-cmd', '', 'cmd');
    this.cmdLabelEl = document.createElement('span');
    this.cmdLabelEl.textContent = 'CMD';
    this.cmdBtn.appendChild(this.cmdLabelEl);

    this.radioBtn = this.makeBtn('tc-util-btn', 'RADIO', 'radio');
    this.micBtn = this.makeBtn('tc-util-btn tc-util-mic hidden', 'MIC', 'mic');

    this.camBtn = this.makeBtn('tc-util-btn', '', 'cam');
    this.camLabelEl = document.createElement('span');
    this.camLabelEl.textContent = '1P';
    this.camBtn.appendChild(this.camLabelEl);

    this.pauseBtn = this.makeBtn('tc-util-btn tc-util-pause', '☰', 'pause');
    this.pauseBtn.setAttribute('aria-label', 'Pause');

    utilStrip.append(
      this.kitBtn,
      this.mineBtn,
      this.bcnBtn,
      this.cmdBtn,
      this.radioBtn,
      this.micBtn,
      this.camBtn,
      this.pauseBtn
    );

    // Contextual pills
    const contextPills = document.createElement('div');
    contextPills.className = 'tc-context-pills';

    this.termPillBtn = this.makeBtn('tc-pill tc-pill-term', 'TERMINAL [E]', 'terminal');
    this.passFlagPillBtn = this.makeBtn('tc-pill tc-pill-flag', 'PASS FLAG [F]', 'pass_flag');
    contextPills.append(this.termPillBtn, this.passFlagPillBtn);

    // Dismissible portrait orientation hint
    this.portraitHintEl = document.createElement('div');
    this.portraitHintEl.className = 'tc-portrait-hint';
    const hintText = document.createElement('span');
    hintText.textContent = 'Rotate to landscape for best ski-jet view';
    const hintClose = document.createElement('button');
    hintClose.type = 'button';
    hintClose.className = 'tc-portrait-dismiss';
    hintClose.textContent = '✕';
    hintClose.setAttribute('aria-label', 'Dismiss orientation hint');
    hintClose.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.portraitDismissed = true;
      this.lastPortraitHintVisible = false;
      this.portraitHintEl.classList.remove('visible');
    });
    this.portraitHintEl.append(hintText, hintClose);

    this.container.append(
      this.lookZone,
      this.stickZone,
      rightCluster,
      utilStrip,
      contextPills,
      this.portraitHintEl
    );
    this.root.replaceChildren(this.container);

    this.bindPointerEvents();
  }

  private makeBtn(className: string, label: string, id: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.dataset.tcControl = id;
    if (label) {
      const span = document.createElement('span');
      span.className = 'tc-btn-label';
      span.textContent = label;
      btn.appendChild(span);
    }
    return btn;
  }

  private makeBadge(initial: string): HTMLSpanElement {
    const el = document.createElement('span');
    el.className = 'tc-badge';
    el.textContent = initial;
    return el;
  }

  private safeCapture(el: Element, pointerId: number): void {
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic/headless capture errors
    }
  }

  private safeRelease(el: Element, pointerId: number): void {
    try {
      if (el.hasPointerCapture && el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore
    }
  }

  private bindTapButton(btn: HTMLButtonElement, onTap: () => void): void {
    btn.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.activeSinceLastConsume = true;
      onTap();
      btn.classList.add('pressed');
    });
    const release = (e: PointerEvent): void => {
      btn.classList.remove('pressed');
      if (!this.visible) return;
      e.stopPropagation();
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
  }

  private bindPointerEvents(): void {
    // 1. Virtual Stick (floating origin inside stickZone)
    this.stickZone.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.stickPointerId !== null) return;
      this.stickPointerId = e.pointerId;
      this.activeSinceLastConsume = true;
      this.safeCapture(this.stickZone, e.pointerId);

      const rect = this.stickZone.getBoundingClientRect();
      const pad = 60; // half of 120px base ring
      const relX = clamp(e.clientX - rect.left, pad, Math.max(pad, rect.width - pad));
      const relY = clamp(e.clientY - rect.top, pad, Math.max(pad, rect.height - pad));
      this.stickOriginX = rect.left + relX;
      this.stickOriginY = rect.top + relY;
      this.stickBase.style.left = `${relX}px`;
      this.stickBase.style.top = `${relY}px`;
      this.stickBase.classList.add('active');
      this.stickPuck.style.transform = 'translate3d(0px, 0px, 0px)';
      this.moveForward = 0;
      this.moveRight = 0;
    });

    this.stickZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const res = computeVirtualStickAxes(
        e.clientX - this.stickOriginX,
        e.clientY - this.stickOriginY,
        STICK_MAX_RADIUS,
        STICK_DEADZONE
      );
      this.moveForward = res.forward;
      this.moveRight = res.right;
      this.activeSinceLastConsume = true;
      this.stickPuck.style.transform = `translate3d(${res.clampedX.toFixed(1)}px, ${res.clampedY.toFixed(1)}px, 0px)`;
    });

    const endStick = (e: PointerEvent): void => {
      if (e.pointerId !== this.stickPointerId) return;
      e.stopPropagation();
      this.safeRelease(this.stickZone, e.pointerId);
      this.resetStickVisual();
    };
    this.stickZone.addEventListener('pointerup', endStick);
    this.stickZone.addEventListener('pointercancel', endStick);
    this.stickZone.addEventListener('lostpointercapture', endStick);

    // 2. Right Look Zone (drag to aim)
    this.lookZone.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.lookPointerId !== null) return;
      this.lookPointerId = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.activeSinceLastConsume = true;
      this.safeCapture(this.lookZone, e.pointerId);
    });

    this.lookZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.lookPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - this.lookLastX;
      const dy = e.clientY - this.lookLastY;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.pendingLookDx += dx;
      this.pendingLookDy += dy;
      this.activeSinceLastConsume = true;
    });

    const endLook = (e: PointerEvent): void => {
      if (e.pointerId !== this.lookPointerId) return;
      e.stopPropagation();
      this.safeRelease(this.lookZone, e.pointerId);
      this.lookPointerId = null;
    };
    this.lookZone.addEventListener('pointerup', endLook);
    this.lookZone.addEventListener('pointercancel', endLook);
    this.lookZone.addEventListener('lostpointercapture', endLook);

    // 3. FIRE button (hold to fire AND drag while held to aim simultaneously)
    this.fireBtn.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.firePointerId !== null) return;
      this.firePointerId = e.pointerId;
      this.fireLastX = e.clientX;
      this.fireLastY = e.clientY;
      this.fireHeld = true;
      this.activeSinceLastConsume = true;
      this.fireBtn.classList.add('pressed');
      this.safeCapture(this.fireBtn, e.pointerId);
    });

    this.fireBtn.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.firePointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - this.fireLastX;
      const dy = e.clientY - this.fireLastY;
      this.fireLastX = e.clientX;
      this.fireLastY = e.clientY;
      this.pendingLookDx += dx;
      this.pendingLookDy += dy;
      this.activeSinceLastConsume = true;
    });

    const endFire = (e: PointerEvent): void => {
      if (e.pointerId !== this.firePointerId) return;
      e.stopPropagation();
      this.safeRelease(this.fireBtn, e.pointerId);
      this.firePointerId = null;
      this.fireHeld = false;
      this.fireBtn.classList.remove('pressed');
    };
    this.fireBtn.addEventListener('pointerup', endFire);
    this.fireBtn.addEventListener('pointercancel', endFire);
    this.fireBtn.addEventListener('lostpointercapture', endFire);

    // 4. JET button (hold)
    this.jetBtn.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.jetPointerId !== null) return;
      this.jetPointerId = e.pointerId;
      this.jetHeld = true;
      this.activeSinceLastConsume = true;
      this.jetBtn.classList.add('pressed');
      this.safeCapture(this.jetBtn, e.pointerId);
    });

    const endJet = (e: PointerEvent): void => {
      if (e.pointerId !== this.jetPointerId) return;
      e.stopPropagation();
      this.safeRelease(this.jetBtn, e.pointerId);
      this.jetPointerId = null;
      this.jetHeld = false;
      this.jetBtn.classList.remove('pressed');
    };
    this.jetBtn.addEventListener('pointerup', endJet);
    this.jetBtn.addEventListener('pointercancel', endJet);
    this.jetBtn.addEventListener('lostpointercapture', endJet);

    // 5. SKI button — Tap-to-Ski canon: strictly edge-triggered on pointerdown ONLY;
    // also tracks skiHeld solely for continuous aerial vehicle hover-climb while piloting
    this.skiBtn.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.skiHeld = true;
      this.jumpPressed = true;
      this.skiBtn.classList.add('pressed');
      this.skiBtn.classList.remove('pulse');
      void this.skiBtn.offsetWidth;
      this.skiBtn.classList.add('pulse');
      try {
        this.skiBtn.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events
      }
    });
    const endSki = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.skiHeld = false;
      this.skiBtn.classList.remove('pressed');
    };
    this.skiBtn.addEventListener('pointerup', endSki);
    this.skiBtn.addEventListener('pointercancel', endSki);
    this.skiBtn.addEventListener('lostpointercapture', endSki);

    // 6. Action & utility tap buttons
    this.bindTapButton(this.packBtn, () => {
      this.packPressed = true;
    });
    this.bindTapButton(this.grenBtn, () => {
      this.grenadePressed = true;
    });
    this.bindTapButton(this.scopeBtn, () => {
      this.scopePressed = true;
    });
    this.bindTapButton(this.wepBtn, () => {
      this.nextWeaponPressed = true;
    });
    this.bindTapButton(this.kitBtn, () => {
      this.repairKitPressed = true;
    });
    this.bindTapButton(this.mineBtn, () => {
      this.minePressed = true;
    });
    this.bindTapButton(this.bcnBtn, () => {
      this.beaconPressed = true;
    });
    this.bindTapButton(this.cmdBtn, () => {
      this.commandCircuitPressed = true;
    });
    this.bindTapButton(this.radioBtn, () => {
      this.commsPressed = true;
    });
    this.bindTapButton(this.camBtn, () => {
      this.cameraPressed = true;
    });
    this.bindTapButton(this.pauseBtn, () => {
      this.pausePressed = true;
    });
    this.bindTapButton(this.termPillBtn, () => {
      this.terminalPressed = true;
    });
    this.bindTapButton(this.passFlagPillBtn, () => {
      this.passFlagPressed = true;
    });

    // 7. MP Hold-to-Talk MIC button (STARCREST-132)
    this.micBtn.addEventListener('pointerdown', (e) => {
      if (!this.visible) return;
      e.preventDefault();
      e.stopPropagation();
      this.micPointerId = e.pointerId;
      this.voicePttHeld = true;
      this.activeSinceLastConsume = true;
      this.micBtn.classList.add('pressed');
      try {
        this.micBtn.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events
      }
    });
    const endMic = (e: PointerEvent) => {
      if (this.micPointerId !== null && e.pointerId !== this.micPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.micPointerId = null;
      this.voicePttHeld = false;
      this.micBtn.classList.remove('pressed');
    };
    this.micBtn.addEventListener('pointerup', endMic);
    this.micBtn.addEventListener('pointercancel', endMic);
    this.micBtn.addEventListener('lostpointercapture', endMic);
  }

  private resetStickVisual(): void {
    this.stickPointerId = null;
    this.moveForward = 0;
    this.moveRight = 0;
    this.stickBase.classList.remove('active');
    this.stickBase.style.left = '50%';
    this.stickBase.style.top = '50%';
    this.stickPuck.style.transform = 'translate3d(0px, 0px, 0px)';
  }

  resetInputs(): void {
    if (this.stickPointerId !== null) this.safeRelease(this.stickZone, this.stickPointerId);
    if (this.lookPointerId !== null) this.safeRelease(this.lookZone, this.lookPointerId);
    if (this.firePointerId !== null) this.safeRelease(this.fireBtn, this.firePointerId);
    if (this.jetPointerId !== null) this.safeRelease(this.jetBtn, this.jetPointerId);
    if (this.micPointerId !== null) this.safeRelease(this.micBtn, this.micPointerId);

    this.resetStickVisual();
    this.lookPointerId = null;
    this.firePointerId = null;
    this.jetPointerId = null;
    this.micPointerId = null;
    this.pendingLookDx = 0;
    this.pendingLookDy = 0;
    this.fireHeld = false;
    this.jetHeld = false;
    this.skiHeld = false;
    this.voicePttHeld = false;
    this.activeSinceLastConsume = false;

    this.jumpPressed = false;
    this.packPressed = false;
    this.grenadePressed = false;
    this.scopePressed = false;
    this.nextWeaponPressed = false;
    this.repairKitPressed = false;
    this.minePressed = false;
    this.beaconPressed = false;
    this.commandCircuitPressed = false;
    this.commsPressed = false;
    this.cameraPressed = false;
    this.pausePressed = false;
    this.terminalPressed = false;
    this.passFlagPressed = false;

    this.fireBtn.classList.remove('pressed');
    this.jetBtn.classList.remove('pressed');
    this.skiBtn.classList.remove('pressed');
    this.micBtn.classList.remove('pressed');
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) {
      this.updatePortraitHint();
      return;
    }
    this.visible = visible;
    this.container.classList.toggle('visible', visible);
    if (!visible) {
      this.resetInputs();
    }
    this.updatePortraitHint();
  }

  isVisible(): boolean {
    return this.visible;
  }

  private updatePortraitHint(): void {
    const isPortraitPhone =
      typeof window !== 'undefined' &&
      window.innerHeight > window.innerWidth &&
      window.innerWidth <= 600;
    const show = this.visible && !this.portraitDismissed && isPortraitPhone;
    if (show === this.lastPortraitHintVisible) return;
    this.lastPortraitHintVisible = show;
    this.portraitHintEl.classList.toggle('visible', show);
  }

  updateState(state: TouchHudState): void {
    const sig = `${state.pack}|${state.packActive ? 1 : 0}|${state.beltGrenades}|${state.repairKits}|${state.repairKitActive ? 1 : 0}|${state.mines}|${state.beacons}|${state.zoomLevel}|${state.cameraMode}|${state.pilotingTurret ? 1 : 0}|${state.showTerminalPill ? 1 : 0}|${state.carryingEnemyFlag ? 1 : 0}|${state.commsOpen ? 1 : 0}|${state.showVoicePtt ? 1 : 0}|${state.voiceTransmitting ? 1 : 0}`;
    if (sig === this.lastStateSig) return;
    this.lastStateSig = sig;

    this.packSubEl.textContent = shortPackLabel(state.pack);
    this.packBtn.classList.toggle('active', state.packActive);
    this.grenBadgeEl.textContent = String(state.beltGrenades);
    this.scopeBadgeEl.textContent = `${state.zoomLevel}x`;
    this.scopeBtn.classList.toggle('active', state.zoomLevel > 1);
    this.kitBadgeEl.textContent = String(state.repairKits);
    this.kitBtn.classList.toggle('active', state.repairKitActive);
    this.mineBadgeEl.textContent = String(state.mines);
    this.bcnBadgeEl.textContent = String(state.beacons);
    this.cmdLabelEl.textContent = state.pilotingTurret ? 'EXIT' : 'CMD';
    this.cmdBtn.classList.toggle('active', state.pilotingTurret);
    this.radioBtn.classList.toggle('active', state.commsOpen);
    this.camLabelEl.textContent = state.cameraMode.toUpperCase();
    this.termPillBtn.classList.toggle('visible', state.showTerminalPill);
    this.passFlagPillBtn.classList.toggle('visible', state.carryingEnemyFlag);
    this.micBtn.classList.toggle('hidden', !state.showVoicePtt);
    this.micBtn.classList.toggle('active', Boolean(state.voiceTransmitting));
  }

  consumeFrame(settings: ControllerSettings, zoomLevel: number): TouchInputFrame {
    const look = computeTouchLookDelta(
      this.pendingLookDx,
      this.pendingLookDy,
      settings.touchSensitivity,
      zoomLevel,
      settings.invertY
    );
    this.pendingLookDx = 0;
    this.pendingLookDy = 0;

    const frame: TouchInputFrame = {
      activeThisFrame:
        this.activeSinceLastConsume ||
        this.fireHeld ||
        this.jetHeld ||
        Math.abs(this.moveForward) > 0.01 ||
        Math.abs(this.moveRight) > 0.01 ||
        Math.abs(look.dYaw) > 1e-6 ||
        Math.abs(look.dPitch) > 1e-6,
      moveForward: this.moveForward,
      moveRight: this.moveRight,
      lookDeltaYaw: look.dYaw,
      lookDeltaPitch: look.dPitch,
      fire: this.fireHeld,
      jet: this.jetHeld,
      jumpPressed: this.jumpPressed,
      jumpHeld: this.skiHeld,
      packPressed: this.packPressed,
      grenadePressed: this.grenadePressed,
      scopePressed: this.scopePressed,
      nextWeaponPressed: this.nextWeaponPressed,
      repairKitPressed: this.repairKitPressed,
      minePressed: this.minePressed,
      beaconPressed: this.beaconPressed,
      commandCircuitPressed: this.commandCircuitPressed,
      commsPressed: this.commsPressed,
      cameraPressed: this.cameraPressed,
      pausePressed: this.pausePressed,
      terminalPressed: this.terminalPressed,
      passFlagPressed: this.passFlagPressed,
      voicePttHeld: this.voicePttHeld,
    };

    this.activeSinceLastConsume = false;
    this.jumpPressed = false;
    this.packPressed = false;
    this.grenadePressed = false;
    this.scopePressed = false;
    this.nextWeaponPressed = false;
    this.repairKitPressed = false;
    this.minePressed = false;
    this.beaconPressed = false;
    this.commandCircuitPressed = false;
    this.commsPressed = false;
    this.cameraPressed = false;
    this.pausePressed = false;
    this.terminalPressed = false;
    this.passFlagPressed = false;

    return frame;
  }

  dispose(): void {
    this.resetInputs();
    this.root.replaceChildren();
  }
}
