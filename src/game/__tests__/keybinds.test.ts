import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBINDS,
  formatKeyCode,
  KEYBIND_LABELS,
  KEYBIND_ORDER,
  KEYBINDS_STORAGE_KEY,
  loadStoredKeybinds,
  rebindAction,
  RESERVED_KEY_CODES,
  sanitizeKeybinds,
  saveKeybinds,
} from '../keybinds';

describe('Keybind Remapping & Persistence (STARCREST-081)', () => {
  it('defines all 30 keybind actions with default bindings and labels', () => {
    expect(KEYBIND_ORDER.length).toBe(30);
    for (const action of KEYBIND_ORDER) {
      expect(typeof DEFAULT_KEYBINDS[action]).toBe('string');
      expect(DEFAULT_KEYBINDS[action].length).toBeGreaterThan(0);
      expect(typeof KEYBIND_LABELS[action]).toBe('string');
    }
    // Tap-to-Ski canon default: Space for jumpSki
    expect(DEFAULT_KEYBINDS.jumpSki).toBe('Space');
    // Live Voice Comms defaults (STARCREST-132)
    expect(DEFAULT_KEYBINDS.pushToTalk).toBe('AltLeft');
    expect(DEFAULT_KEYBINDS.voiceMute).toBe('KeyN');
    expect(new Set(Object.values(DEFAULT_KEYBINDS)).size).toBe(30);
  });

  it('conflict-swaps bindings cleanly without leaving any action unbound and rejects reserved keys', () => {
    const start = { ...DEFAULT_KEYBINDS };
    // Rebind passFlag (KeyF) -> KeyX (currently mine) -> swaps cleanly!
    const swapped = rebindAction(start, 'passFlag', 'KeyX');
    expect(swapped.passFlag).toBe('KeyX');
    expect(swapped.mine).toBe('KeyF');
    // Every action stays uniquely bound
    expect(new Set(Object.values(swapped)).size).toBe(KEYBIND_ORDER.length);

    // Reserved keys rejected cleanly
    for (const code of ['Escape', 'F3', 'F5', 'F11', 'F12']) {
      expect(RESERVED_KEY_CODES.has(code)).toBe(true);
      const blocked = rebindAction(start, 'moveForward', code);
      expect(blocked.moveForward).toBe('KeyW');
    }
  });

  it('formats key codes readably and recovers gracefully from corrupt storage', () => {
    expect(formatKeyCode('KeyW')).toBe('W');
    expect(formatKeyCode('Digit4')).toBe('4');
    expect(formatKeyCode('Space')).toBe('SPACE');
    expect(formatKeyCode('ShiftLeft')).toBe('L-SHIFT');
    expect(formatKeyCode('AltLeft')).toBe('L-ALT');

    const recovered = sanitizeKeybinds({ moveForward: 'Escape', passFlag: 12345, jetpack: 'KeyU' });
    expect(recovered.moveForward).toBe('KeyW');
    expect(recovered.passFlag).toBe('KeyF');
    expect(recovered.jetpack).toBe('KeyU');

    // Round-trip through mock window.localStorage
    const store = new Map<string, string>();
    const origWin = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
        },
      },
    });
    try {
      const custom = rebindAction(DEFAULT_KEYBINDS, 'chatAll', 'KeyU');
      saveKeybinds(custom);
      expect(store.has(KEYBINDS_STORAGE_KEY)).toBe(true);
      const loaded = loadStoredKeybinds();
      expect(loaded.chatAll).toBe('KeyU');
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWin });
    }
  });
});
