import { describe, expect, it, vi } from 'vitest';
import {
  applyLookCurve,
  applyRadialDeadzone,
  DEFAULT_CONTROLLER_SETTINGS,
  detectGamepadGlyphStyle,
  GamepadController,
  sanitizeControllerSettings,
  type GamepadButtonLike,
  type GamepadLike,
} from '../gamepad';
import type { ControllerSettings } from '../types';

function makeButtons(overrides: Record<number, boolean | number> = {}): GamepadButtonLike[] {
  const arr: GamepadButtonLike[] = [];
  for (let i = 0; i < 16; i++) {
    const ov = overrides[i];
    if (typeof ov === 'number') {
      arr.push({ pressed: ov > 0.5, value: ov });
    } else if (typeof ov === 'boolean') {
      arr.push({ pressed: ov, value: ov ? 1 : 0 });
    } else {
      arr.push({ pressed: false, value: 0 });
    }
  }
  return arr;
}

function makePad(opts: {
  id?: string;
  index?: number;
  connected?: boolean;
  mapping?: string;
  axes?: number[];
  buttons?: Record<number, boolean | number>;
  playEffect?: ReturnType<typeof vi.fn>;
} = {}): GamepadLike {
  return {
    id: opts.id ?? 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e)',
    index: opts.index ?? 0,
    connected: opts.connected ?? true,
    mapping: opts.mapping ?? 'standard',
    axes: opts.axes ?? [0, 0, 0, 0],
    buttons: makeButtons(opts.buttons),
    vibrationActuator: opts.playEffect ? { playEffect: opts.playEffect } : null,
  };
}

describe('hardware gamepad controller (STARCREST-069)', () => {
  it('detects Xbox, PlayStation, and generic gamepad glyph styles', () => {
    expect(detectGamepadGlyphStyle('DualSense Wireless Controller (Vendor: 054c)')).toBe('playstation');
    expect(detectGamepadGlyphStyle('Sony Interactive Entertainment DualShock 4')).toBe('playstation');
    expect(detectGamepadGlyphStyle('Xbox Series X Controller (XINPUT Vendor: 045e)')).toBe('xbox');
    expect(detectGamepadGlyphStyle('Microsoft Controller')).toBe('xbox');
    expect(detectGamepadGlyphStyle('8BitDo Pro 2 Bluetooth')).toBe('generic');
  });

  it('applies radial deadzone, smooth rescaling, and unit-circle clamping', () => {
    // Inside deadzone -> zero
    expect(applyRadialDeadzone(0.08, -0.09, 0.15)).toEqual({ x: 0, y: 0, mag: 0 });
    // Halfway between deadzone (0.15) and outer (0.95) -> mag ~ 0.5
    const mid = applyRadialDeadzone(0.55, 0, 0.15, 0.95);
    expect(mid.x).toBeCloseTo(0.5, 4);
    expect(mid.y).toBeCloseTo(0, 4);
    expect(mid.mag).toBeCloseTo(0.5, 4);
    // Diagonal beyond outer (1, 1) -> clamped to unit circle (mag === 1)
    const diag = applyRadialDeadzone(1, 1, 0.15, 0.95);
    expect(diag.mag).toBeCloseTo(1, 5);
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1, 5);
  });

  it('applies non-linear precision look curve', () => {
    const low = applyLookCurve(0.55, 0, 0.15, 1.8);
    // Linear mag = 0.5 -> curved = 0.5^1.8 ~= 0.287
    expect(low.x).toBeCloseTo(Math.pow(0.5, 1.8), 3);
    expect(low.y).toBeCloseTo(0, 5);
    const full = applyLookCurve(1, 0, 0.15, 1.8);
    expect(full.x).toBeCloseTo(1, 5);
  });

  it('scales look delta by sensitivity, zoom level, and invertY', () => {
    let pad: GamepadLike | null = makePad({ axes: [0, 0, 1.0, -1.0] });
    const ctrl = new GamepadController(() => [pad]);
    const settings: ControllerSettings = {
      ...DEFAULT_CONTROLLER_SETTINGS,
      gamepadSensitivity: 1.5,
      invertY: false,
    };

    const f1 = ctrl.poll(0.1, settings, 1);
    // Right stick pushed right (+x) -> negative yaw; pushed up (-y) with invertY=false -> positive pitch
    expect(f1.lookDeltaYaw).toBeLessThan(0);
    expect(f1.lookDeltaPitch).toBeGreaterThan(0);

    const fZoom = ctrl.poll(0.1, settings, 5);
    expect(fZoom.lookDeltaYaw).toBeCloseTo(f1.lookDeltaYaw / 5, 5);
    expect(fZoom.lookDeltaPitch).toBeCloseTo(f1.lookDeltaPitch / 5, 5);

    const fInv = ctrl.poll(0.1, { ...settings, invertY: true }, 1);
    expect(fInv.lookDeltaPitch).toBeCloseTo(-f1.lookDeltaPitch, 5);
  });

  it('enforces Tap-to-Ski canon: holding LB or A emits jumpPressed on rising edge ONLY', () => {
    let pad: GamepadLike | null = makePad({ buttons: { 4: true } }); // LB held
    const ctrl = new GamepadController(() => [pad]);
    const s = DEFAULT_CONTROLLER_SETTINGS;

    const frame1 = ctrl.poll(1 / 60, s, 1);
    const frame2 = ctrl.poll(1 / 60, s, 1);
    const frame3 = ctrl.poll(1 / 60, s, 1);
    expect(frame1.jumpPressed).toBe(true);
    expect(frame2.jumpPressed).toBe(false);
    expect(frame3.jumpPressed).toBe(false);

    // Release and re-press A (btn 0) -> single rising edge again
    pad = makePad({ buttons: {} });
    expect(ctrl.poll(1 / 60, s, 1).jumpPressed).toBe(false);

    pad = makePad({ buttons: { 0: true } });
    expect(ctrl.poll(1 / 60, s, 1).jumpPressed).toBe(true);
    expect(ctrl.poll(1 / 60, s, 1).jumpPressed).toBe(false);
  });

  it('applies trigger hysteresis on RT (fire) and LT (jet)', () => {
    let pad: GamepadLike | null = makePad({ buttons: { 7: 0.2, 6: 0.2 } });
    const ctrl = new GamepadController(() => [pad]);
    const s = DEFAULT_CONTROLLER_SETTINGS;

    // Below 0.25 on-threshold -> off
    let f = ctrl.poll(1 / 60, s, 1);
    expect(f.fire).toBe(false);
    expect(f.jet).toBe(false);

    // Above 0.25 -> turns on
    pad = makePad({ buttons: { 7: 0.3, 6: 0.3 } });
    f = ctrl.poll(1 / 60, s, 1);
    expect(f.fire).toBe(true);
    expect(f.jet).toBe(true);

    // Drops to 0.20 (above 0.18 off-threshold) -> stays on via hysteresis
    pad = makePad({ buttons: { 7: 0.2, 6: 0.2 } });
    f = ctrl.poll(1 / 60, s, 1);
    expect(f.fire).toBe(true);
    expect(f.jet).toBe(true);

    // Drops below 0.18 -> turns off
    pad = makePad({ buttons: { 7: 0.15, 6: 0.15 } });
    f = ctrl.poll(1 / 60, s, 1);
    expect(f.fire).toBe(false);
    expect(f.jet).toBe(false);
  });

  it('maps all v12A edge actions and View short-tap Command Circuit vs hold Scoreboard', () => {
    let pad: GamepadLike | null = makePad({
      buttons: { 1: true, 2: true, 3: true, 5: true, 9: true, 10: true, 11: true, 12: true, 13: true, 14: true, 15: true },
    });
    const ctrl = new GamepadController(() => [pad]);
    const s = DEFAULT_CONTROLLER_SETTINGS;

    const f1 = ctrl.poll(1 / 60, s, 1);
    expect(f1.packPressed).toBe(true);
    expect(f1.interactOrPassPressed).toBe(true);
    expect(f1.nextWeaponPressed).toBe(true);
    expect(f1.grenadePressed).toBe(true);
    expect(f1.pausePressed).toBe(true);
    expect(f1.cameraPressed).toBe(true);
    expect(f1.scopePressed).toBe(true);
    expect(f1.repairKitPressed).toBe(true);
    expect(f1.minePressed).toBe(true);
    expect(f1.beaconPressed).toBe(true);
    expect(f1.commsPressed).toBe(true);

    // View short tap (<0.25s) -> commandCircuitPressed on release
    pad = makePad({ buttons: { 8: true } });
    const tapHold = ctrl.poll(0.08, s, 1);
    expect(tapHold.scoreboardHeld).toBe(false);
    expect(tapHold.commandCircuitPressed).toBe(false);

    pad = makePad({ buttons: {} });
    const tapRel = ctrl.poll(0.02, s, 1);
    expect(tapRel.commandCircuitPressed).toBe(true);
    expect(tapRel.scoreboardHeld).toBe(false);

    // View long hold (>=0.25s) -> scoreboardHeld, NO commandCircuitPressed on release
    pad = makePad({ buttons: { 8: true } });
    ctrl.poll(0.1, s, 1);
    ctrl.poll(0.1, s, 1);
    const longHold = ctrl.poll(0.1, s, 1);
    expect(longHold.scoreboardHeld).toBe(true);

    pad = makePad({ buttons: {} });
    const longRel = ctrl.poll(0.02, s, 1);
    expect(longRel.commandCircuitPressed).toBe(false);
    expect(longRel.scoreboardHeld).toBe(false);
  });

  it('clears all state cleanly on disconnect and guards rumble errors', () => {
    const playEffect = vi.fn().mockRejectedValue(new Error('not supported'));
    let pad: GamepadLike | null = makePad({
      axes: [0.8, -0.9, 0, 0],
      buttons: { 7: 1, 6: 1 },
      playEffect,
    });
    const ctrl = new GamepadController(() => (pad ? [pad] : []));
    const s = DEFAULT_CONTROLLER_SETTINGS;

    const active = ctrl.poll(1 / 60, s, 1);
    expect(active.connected).toBe(true);
    expect(active.justConnectedName).toContain('Xbox');
    expect(active.fire).toBe(true);
    expect(active.jet).toBe(true);
    expect(active.moveForward).toBeGreaterThan(0.5);

    // Rumble calls playEffect and swallows rejection without throwing
    expect(() => ctrl.rumble(0.4, 0.2, 60, true)).not.toThrow();
    expect(playEffect).toHaveBeenCalledTimes(1);

    // Disconnect clears everything cleanly
    pad = null;
    const disc = ctrl.poll(1 / 60, s, 1);
    expect(disc.connected).toBe(false);
    expect(disc.justDisconnected).toBe(true);
    expect(disc.fire).toBe(false);
    expect(disc.jet).toBe(false);
    expect(disc.moveForward).toBe(0);
    expect(disc.moveRight).toBe(0);
  });

  it('upgrades from a non-standard HID device in slot 0 when a standard gamepad connects in slot 1', () => {
    const hidPad = makePad({
      index: 0,
      id: '3Dconnexion SpaceMouse HID',
      mapping: '',
    });
    const xboxPad = makePad({
      index: 1,
      id: 'Xbox Wireless Controller (STANDARD GAMEPAD)',
      mapping: 'standard',
      buttons: { 0: true },
    });
    let pads: Array<GamepadLike | null> = [hidPad];
    const ctrl = new GamepadController(() => pads);
    const s = DEFAULT_CONTROLLER_SETTINGS;

    const first = ctrl.poll(1 / 60, s, 1);
    expect(first.connected).toBe(true);
    expect(ctrl.getStatus().name).toContain('SpaceMouse');

    pads = [hidPad, xboxPad];
    const upgraded = ctrl.poll(1 / 60, s, 1);
    expect(upgraded.connected).toBe(true);
    expect(ctrl.getStatus().name).toContain('Xbox');
    expect(upgraded.jumpPressed).toBe(true);
  });

  it('sanitizes out-of-range controller settings safely', () => {
    const clean = sanitizeControllerSettings({
      gamepadSensitivity: 99,
      gamepadDeadzone: -5,
      touchSensitivity: NaN,
      touchMoveSensitivity: NaN,
      touchControlsMode: 'invalid' as unknown as ControllerSettings['touchControlsMode'],
      invertY: true,
      rumbleEnabled: false,
    });
    expect(clean.gamepadSensitivity).toBe(2.5);
    expect(clean.gamepadDeadzone).toBe(0.05);
    expect(clean.touchSensitivity).toBe(DEFAULT_CONTROLLER_SETTINGS.touchSensitivity);
    expect(clean.touchSensitivity).toBe(1.2);
    expect(clean.touchMoveSensitivity).toBe(DEFAULT_CONTROLLER_SETTINGS.touchMoveSensitivity);
    expect(clean.touchMoveSensitivity).toBe(1.45);
    expect(clean.touchControlsMode).toBe('auto');
    expect(clean.invertY).toBe(true);
    expect(clean.rumbleEnabled).toBe(false);

    expect(sanitizeControllerSettings({ touchMoveSensitivity: 0.1 }).touchMoveSensitivity).toBe(0.6);
    expect(sanitizeControllerSettings({ touchMoveSensitivity: 9.9 }).touchMoveSensitivity).toBe(2.5);
    expect(sanitizeControllerSettings({}).touchMoveSensitivity).toBe(1.45);
  });
});
