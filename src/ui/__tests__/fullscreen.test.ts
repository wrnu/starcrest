import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enterFullscreen,
  exitFullscreen,
  getFullscreenState,
  getFullscreenSupport,
  isFullscreenActive,
  isStandaloneDisplayMode,
  loadAutoFullscreenPref,
  saveAutoFullscreenPref,
  subscribeFullscreenChange,
  toggleFullscreen,
} from '../fullscreen';

describe('Fullscreen helper (STARCREST-162)', () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origNavigator = globalThis.navigator;
  const origScreen = globalThis.screen;
  const origLocalStorage = globalThis.localStorage;

  function installMockEnv(opts: {
    hasRequest?: boolean;
    hasWebkitRequest?: boolean;
    fullscreenEnabled?: boolean;
    ua?: string;
    platform?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
    matchMediaStandalone?: boolean;
    requestImpl?: (options?: FullscreenOptions) => Promise<void>;
    exitImpl?: () => Promise<void>;
    lockImpl?: (o: string) => Promise<void>;
  } = {}) {
    const listeners = new Map<string, Set<() => void>>();
    let fsEl: Element | null = null;
    let webkitFsEl: Element | null = null;

    const appEl: Record<string, unknown> = { id: 'app' };
    if (opts.hasRequest !== false) {
      appEl.requestFullscreen = vi.fn(async (options?: FullscreenOptions) => {
        if (opts.requestImpl) {
          await opts.requestImpl(options);
        }
        fsEl = appEl as unknown as Element;
      });
    }
    if (opts.hasWebkitRequest) {
      appEl.webkitRequestFullscreen = vi.fn(() => {
        webkitFsEl = appEl as unknown as Element;
      });
    }

    const mockDoc = {
      get fullscreenElement() {
        return fsEl;
      },
      get webkitFullscreenElement() {
        return webkitFsEl;
      },
      fullscreenEnabled: opts.fullscreenEnabled ?? true,
      getElementById: (id: string) => (id === 'app' ? (appEl as unknown as HTMLElement) : null),
      documentElement: appEl,
      exitFullscreen: vi.fn(async () => {
        if (opts.exitImpl) await opts.exitImpl();
        fsEl = null;
      }),
      webkitExitFullscreen: vi.fn(() => {
        webkitFsEl = null;
      }),
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      }),
      removeEventListener: vi.fn((ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      }),
      dispatch(ev: string) {
        for (const fn of listeners.get(ev) ?? []) fn();
      },
    };

    const mockWin = {
      matchMedia: vi.fn((query: string) => ({
        matches: Boolean(
          opts.matchMediaStandalone &&
            (query.includes('standalone') || query.includes('fullscreen'))
        ),
      })),
    };

    const mockNav = {
      userAgent: opts.ua ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/130.0',
      platform: opts.platform ?? 'MacIntel',
      maxTouchPoints: opts.maxTouchPoints ?? 0,
      standalone: Boolean(opts.standalone),
    };

    const unlockSpy = vi.fn();
    const lockSpy = vi.fn(opts.lockImpl ?? (async () => {}));
    const mockScreen = {
      orientation: {
        lock: lockSpy,
        unlock: unlockSpy,
      },
    };

    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    Object.defineProperty(globalThis, 'document', { value: mockDoc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: mockWin, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: mockNav, configurable: true });
    Object.defineProperty(globalThis, 'screen', { value: mockScreen, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, configurable: true });

    return {
      appEl: appEl as unknown as HTMLElement,
      mockDoc,
      lockSpy,
      unlockSpy,
      setFsEl(el: Element | null) {
        fsEl = el;
      },
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true });
    Object.defineProperty(globalThis, 'screen', { value: origScreen, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: origLocalStorage, configurable: true });
  });

  it('detects native, webkit, iOS A2HS, standalone, and unsupported environments', () => {
    const native = installMockEnv({ hasRequest: true });
    expect(getFullscreenSupport(native.appEl)).toBe('native');
    expect(getFullscreenState(native.appEl)).toEqual({
      supported: true,
      support: 'native',
      active: false,
      standalone: false,
    });

    const webkit = installMockEnv({ hasRequest: false, hasWebkitRequest: true });
    expect(getFullscreenSupport(webkit.appEl)).toBe('native');

    const ios = installMockEnv({
      hasRequest: false,
      hasWebkitRequest: false,
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });
    expect(getFullscreenSupport(ios.appEl)).toBe('ios-a2hs');
    expect(isStandaloneDisplayMode()).toBe(false);

    const iosStandalone = installMockEnv({
      hasRequest: false,
      hasWebkitRequest: false,
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      standalone: true,
    });
    expect(isStandaloneDisplayMode()).toBe(true);
    expect(getFullscreenState(iosStandalone.appEl).standalone).toBe(true);

    const unsup = installMockEnv({ hasRequest: false, hasWebkitRequest: false });
    expect(getFullscreenSupport(unsup.appEl)).toBe('unsupported');
  });

  it('enters and exits fullscreen targeting #app, retries without options on TypeError, and locks/unlocks landscape safely', async () => {
    let calls = 0;
    const env = installMockEnv({
      requestImpl: async (options) => {
        calls++;
        if (options !== undefined) {
          throw new TypeError('FullscreenOptions not supported');
        }
      },
      lockImpl: async () => {
        throw new Error('NotSupportedError');
      },
    });

    const enterRes = await enterFullscreen(env.appEl, true);
    expect(enterRes).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(isFullscreenActive()).toBe(true);
    expect(env.lockSpy).toHaveBeenCalledWith('landscape');

    const toggleExit = await toggleFullscreen(env.appEl, true);
    expect(toggleExit.ok).toBe(true);
    expect(toggleExit.active).toBe(false);
    expect(env.unlockSpy).toHaveBeenCalledTimes(1);

    const toggleEnter = await toggleFullscreen(env.appEl, false);
    expect(toggleEnter.ok).toBe(true);
    expect(toggleEnter.active).toBe(true);

    const exitRes = await exitFullscreen();
    expect(exitRes).toBe(true);
    expect(isFullscreenActive()).toBe(false);
  });

  it('returns iOS A2HS guidance without throwing on iPhone Safari', async () => {
    const env = installMockEnv({
      hasRequest: false,
      hasWebkitRequest: false,
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });
    const res = await enterFullscreen(env.appEl, true);
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('Add to Home Screen');
  });

  it('subscribes and cleans up fullscreenchange + webkitfullscreenchange listeners and persists auto-fullscreen pref', () => {
    const env = installMockEnv();
    const seen: boolean[] = [];
    const unsub = subscribeFullscreenChange((active) => seen.push(active));

    env.setFsEl(env.appEl);
    env.mockDoc.dispatch('fullscreenchange');
    env.setFsEl(null);
    env.mockDoc.dispatch('webkitfullscreenchange');
    expect(seen).toEqual([true, false]);

    unsub();
    env.setFsEl(env.appEl);
    env.mockDoc.dispatch('fullscreenchange');
    expect(seen).toEqual([true, false]);

    expect(loadAutoFullscreenPref()).toBe(false);
    saveAutoFullscreenPref(true);
    expect(loadAutoFullscreenPref()).toBe(true);
    saveAutoFullscreenPref(false);
    expect(loadAutoFullscreenPref()).toBe(false);
  });
});
