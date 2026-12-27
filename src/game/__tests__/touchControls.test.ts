import { describe, expect, it } from 'vitest';
import {
  computeTouchLookDelta,
  computeVirtualStickAxes,
  resolveTouchControlsEnabled,
  TouchControlsOverlay,
} from '../../ui/touchControls';
import { DEFAULT_CONTROLLER_SETTINGS } from '../gamepad';

describe('mobile virtual controller helpers (STARCREST-070)', () => {
  it('resolves touch control visibility across auto, on, and off modes', () => {
    // Explicit overrides
    expect(
      resolveTouchControlsEnabled('on', {
        maxTouchPoints: 0,
        coarsePointer: false,
        gamepadConnected: true,
        sawTouch: false,
      })
    ).toBe(true);
    expect(
      resolveTouchControlsEnabled('off', {
        maxTouchPoints: 5,
        coarsePointer: true,
        gamepadConnected: false,
        sawTouch: true,
      })
    ).toBe(false);

    // Auto mode: desktop non-touch -> false
    expect(
      resolveTouchControlsEnabled('auto', {
        maxTouchPoints: 0,
        coarsePointer: false,
        gamepadConnected: false,
        sawTouch: false,
      })
    ).toBe(false);

    // Auto mode: mobile touch -> true
    expect(
      resolveTouchControlsEnabled('auto', {
        maxTouchPoints: 5,
        coarsePointer: true,
        gamepadConnected: false,
        sawTouch: false,
      })
    ).toBe(true);

    // Auto mode: Backbone / DualSense connected on phone -> hides virtual pad
    expect(
      resolveTouchControlsEnabled('auto', {
        maxTouchPoints: 5,
        coarsePointer: true,
        gamepadConnected: true,
        sawTouch: true,
      })
    ).toBe(false);

    // Auto mode: Windows/Chromebook touchscreen laptop (fine mouse pointer + maxTouchPoints > 0)
    // stays off until an actual touch event is seen, then flips back off when mouse clears sawTouch
    expect(
      resolveTouchControlsEnabled('auto', {
        maxTouchPoints: 10,
        coarsePointer: false,
        finePointer: true,
        gamepadConnected: false,
        sawTouch: false,
      })
    ).toBe(false);
    expect(
      resolveTouchControlsEnabled('auto', {
        maxTouchPoints: 10,
        coarsePointer: false,
        finePointer: true,
        gamepadConnected: false,
        sawTouch: true,
      })
    ).toBe(true);
  });

  it('computes virtual stick axes with deadzone, radius clamping, and diagonal normalization', () => {
    // Inside deadzone
    const dead = computeVirtualStickAxes(2, -2, 46, 0.1);
    expect(dead.forward).toBe(0);
    expect(dead.right).toBe(0);

    // Full upward drag (-dy) -> forward = +1, clampedY = -46
    const up = computeVirtualStickAxes(0, -120, 46, 0.1);
    expect(up.forward).toBeCloseTo(1, 5);
    expect(up.right).toBeCloseTo(0, 5);
    expect(up.clampedY).toBeCloseTo(-46, 5);

    // Diagonal outside radius -> clamped to radius & unit magnitude
    const diag = computeVirtualStickAxes(80, -80, 46, 0.1);
    expect(Math.hypot(diag.clampedX, diag.clampedY)).toBeCloseTo(46, 4);
    expect(Math.hypot(diag.forward, diag.right)).toBeCloseTo(1, 5);
    expect(diag.forward).toBeGreaterThan(0.7);
    expect(diag.right).toBeGreaterThan(0.7);
  });

  it('computes touch look deltas with sensitivity, zoom scaling, invertY, and spike clamping', () => {
    const base = computeTouchLookDelta(20, -10, 1.0, 1, false);
    // Dragging right (+dx) turns right (negative yaw); dragging up (-dy) pitches up (+pitch)
    expect(base.dYaw).toBeLessThan(0);
    expect(base.dPitch).toBeGreaterThan(0);

    // Zooming to 5x reduces look delta by 5x
    const zoomed = computeTouchLookDelta(20, -10, 1.0, 5, false);
    expect(zoomed.dYaw).toBeCloseTo(base.dYaw / 5, 6);
    expect(zoomed.dPitch).toBeCloseTo(base.dPitch / 5, 6);

    // Invert Y flips pitch sign
    const inv = computeTouchLookDelta(20, -10, 1.0, 1, true);
    expect(inv.dPitch).toBeCloseTo(-base.dPitch, 6);

    // Multi-touch spike clamp (<= 140px)
    const spike = computeTouchLookDelta(999, -999, 1.0, 1, false);
    const maxAllowed = computeTouchLookDelta(140, -140, 1.0, 1, false);
    expect(spike.dYaw).toBeCloseTo(maxAllowed.dYaw, 6);
    expect(spike.dPitch).toBeCloseTo(maxAllowed.dPitch, 6);
  });

  it('enforces edge-triggered SKI tap and clears held fire/jet/stick on hide or pointercancel', () => {
    // Minimal DOM shim for headless Node Vitest environment
    class MockClassList {
      private set = new Set<string>();
      add(...cls: string[]) { cls.forEach((c) => this.set.add(c)); }
      remove(...cls: string[]) { cls.forEach((c) => this.set.delete(c)); }
      toggle(c: string, force?: boolean) {
        if (force === undefined) {
          if (this.set.has(c)) this.set.delete(c); else this.set.add(c);
        } else if (force) {
          this.set.add(c);
        } else {
          this.set.delete(c);
        }
      }
      contains(c: string) { return this.set.has(c); }
    }
    class MockEl {
      tagName: string;
      className = '';
      classList = new MockClassList();
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      textContent = '';
      children: MockEl[] = [];
      offsetWidth = 60;
      private listeners = new Map<string, Array<(e: unknown) => void>>();
      constructor(tag: string) { this.tagName = tag; }
      setAttribute() {}
      appendChild(c: MockEl) { this.children.push(c); return c; }
      append(...cs: MockEl[]) { cs.forEach((c) => this.children.push(c)); }
      replaceChildren(...cs: MockEl[]) { this.children = [...cs]; }
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      capturedPointers: number[] = [];
      dispatch(type: string, ev: Record<string, unknown>) {
        const list = this.listeners.get(type) ?? [];
        let prevented = false;
        let stopped = false;
        const payload = {
          preventDefault() { prevented = true; },
          stopPropagation() { stopped = true; },
          ...ev,
        };
        list.forEach((fn) => fn(payload));
        return { prevented, stopped };
      }
      getBoundingClientRect() { return { left: 0, top: 0, width: 164, height: 164 }; }
      setPointerCapture(id: number) { this.capturedPointers.push(id); }
      hasPointerCapture() { return false; }
      releasePointerCapture() {}
      findByControl(id: string): MockEl | null {
        if (this.dataset.tcControl === id) return this;
        for (const c of this.children) {
          const hit = c.findByControl(id);
          if (hit) return hit;
        }
        return null;
      }
      findByClass(cls: string): MockEl | null {
        if (this.className.split(/\s+/).includes(cls)) return this;
        for (const c of this.children) {
          const hit = c.findByClass(cls);
          if (hit) return hit;
        }
        return null;
      }
    }

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => new MockEl(tag),
    };

    try {
      const root = new MockEl('div');
      const overlay = new TouchControlsOverlay(root as unknown as HTMLElement);
      overlay.setVisible(true);

      const skiBtn = root.findByControl('ski')!;
      const fireBtn = root.findByControl('fire')!;
      const jetBtn = root.findByControl('jet')!;

      // Tap SKI -> single edge on first consume, false on second consume even while still held
      skiBtn.dispatch('pointerdown', { pointerId: 1 });
      const f1 = overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1);
      const f2 = overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1);
      expect(f1.jumpPressed).toBe(true);
      expect(f2.jumpPressed).toBe(false);

      // Hold FIRE + drag to aim simultaneously + hold JET
      fireBtn.dispatch('pointerdown', { pointerId: 2, clientX: 500, clientY: 300 });
      fireBtn.dispatch('pointermove', { pointerId: 2, clientX: 530, clientY: 290 });
      jetBtn.dispatch('pointerdown', { pointerId: 3 });

      const f3 = overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1);
      expect(f3.fire).toBe(true);
      expect(f3.jet).toBe(true);
      expect(f3.lookDeltaYaw).toBeLessThan(0);
      expect(f3.lookDeltaPitch).toBeGreaterThan(0);

      // Hiding overlay (e.g. Pause/Terminal opens) immediately clears held fire & jet
      overlay.setVisible(false);
      const f4 = overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1);
      expect(f4.fire).toBe(false);
      expect(f4.jet).toBe(false);

      // Re-show, hold FIRE, then pointercancel clears fire immediately
      overlay.setVisible(true);
      fireBtn.dispatch('pointerdown', { pointerId: 4, clientX: 500, clientY: 300 });
      expect(overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1).fire).toBe(true);
      fireBtn.dispatch('pointercancel', { pointerId: 4 });
      expect(overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1).fire).toBe(false);

      // P1-V121-R2-1 regression: when capture-phase mouse pointerdown hides the overlay before
      // target handlers run, no touch zone/button consumes, stops, or captures that pointerdown
      const lookZone = root.findByClass('tc-look-zone')!;
      const stickZone = root.findByClass('tc-stick-zone')!;
      const hintClose = root.findByClass('tc-portrait-dismiss')!;
      overlay.setVisible(false);
      for (const el of [lookZone, stickZone, fireBtn, jetBtn, skiBtn, hintClose]) {
        const beforeCap = el.capturedPointers.length;
        const res = el.dispatch('pointerdown', { pointerId: 99, clientX: 640, clientY: 400 });
        expect(res.prevented).toBe(false);
        expect(res.stopped).toBe(false);
        expect(el.capturedPointers.length).toBe(beforeCap);
      }
      const afterHidden = overlay.consumeFrame(DEFAULT_CONTROLLER_SETTINGS, 1);
      expect(afterHidden.activeThisFrame).toBe(false);
      expect(afterHidden.fire).toBe(false);
      expect(afterHidden.jet).toBe(false);
      expect(afterHidden.jumpPressed).toBe(false);

      overlay.dispose();
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
