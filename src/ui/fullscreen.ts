export type FullscreenSupport = 'native' | 'ios-a2hs' | 'unsupported';

export interface FullscreenState {
  supported: boolean;
  support: FullscreenSupport;
  active: boolean;
  standalone: boolean;
}

const AUTO_FULLSCREEN_STORAGE_KEY = 'starcrest_auto_fullscreen_v1';

interface VendorFullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface VendorFullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean;
}

interface LockableScreenOrientation extends ScreenOrientation {
  lock?: (orientation: string) => Promise<void>;
}

function isIosSafariLike(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const isIphoneOrIpod = /iPhone|iPod/i.test(ua);
  const isIpad = /iPad/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  return isIphoneOrIpod || isIpad;
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof window.matchMedia === 'function') {
      if (
        window.matchMedia('(display-mode: fullscreen)').matches ||
        window.matchMedia('(display-mode: standalone)').matches
      ) {
        return true;
      }
    }
  } catch {
    // ignore matchMedia errors in partial environments
  }
  const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithStandalone) : undefined;
  return Boolean(nav?.standalone);
}

export function getFullscreenSupport(target?: Element | null): FullscreenSupport {
  if (typeof document === 'undefined') return 'unsupported';
  const doc = document as VendorFullscreenDocument;
  const el = (target ?? document.getElementById('app') ?? document.documentElement) as
    | VendorFullscreenElement
    | null;
  const hasRequest = Boolean(
    el && (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function')
  );
  const enabledFlag = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled;
  if (hasRequest && enabledFlag !== false) {
    return 'native';
  }
  if (isIosSafariLike()) {
    return 'ios-a2hs';
  }
  return 'unsupported';
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as VendorFullscreenDocument;
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}

export function getFullscreenState(target?: Element | null): FullscreenState {
  const support = getFullscreenSupport(target);
  const standalone = isStandaloneDisplayMode();
  const active = isFullscreenActive();
  return {
    supported: support === 'native',
    support,
    active,
    standalone,
  };
}

export async function enterFullscreen(
  target: HTMLElement,
  lockLandscape = false
): Promise<{ ok: boolean; reason?: string }> {
  const support = getFullscreenSupport(target);
  if (support === 'ios-a2hs') {
    if (isStandaloneDisplayMode()) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: 'On iPhone/iPad Safari, tap Share → Add to Home Screen for true fullscreen.',
    };
  }
  if (support === 'unsupported') {
    return { ok: false, reason: 'Fullscreen mode is not supported by this browser.' };
  }

  const el = target as VendorFullscreenElement;
  try {
    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' });
      } catch (err) {
        // Retry without options for browsers that reject FullscreenOptions
        if (err instanceof TypeError) {
          await el.requestFullscreen();
        } else {
          throw err;
        }
      }
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      await Promise.resolve(el.webkitRequestFullscreen());
    } else {
      return { ok: false, reason: 'Fullscreen mode is not supported by this browser.' };
    }
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message : 'Fullscreen request was blocked.';
    return { ok: false, reason: msg };
  }

  if (lockLandscape && typeof screen !== 'undefined' && screen.orientation) {
    const orient = screen.orientation as LockableScreenOrientation;
    if (typeof orient.lock === 'function') {
      try {
        await orient.lock('landscape');
      } catch {
        // Silently ignore NotSupportedError / SecurityError on desktop or unsupported devices
      }
    }
  }

  return { ok: true };
}

export async function exitFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  const doc = document as VendorFullscreenDocument;
  if (!isFullscreenActive()) {
    return true;
  }
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
    } else if (typeof doc.webkitExitFullscreen === 'function') {
      await Promise.resolve(doc.webkitExitFullscreen());
    } else {
      return false;
    }
  } catch {
    return false;
  }

  if (typeof screen !== 'undefined' && screen.orientation) {
    const orient = screen.orientation as LockableScreenOrientation;
    try {
      orient.unlock?.();
    } catch {
      // ignore unlock errors
    }
  }
  return true;
}

export async function toggleFullscreen(
  target: HTMLElement,
  lockLandscape = false
): Promise<{ active: boolean; ok: boolean; reason?: string }> {
  if (isFullscreenActive()) {
    const ok = await exitFullscreen();
    return { active: isFullscreenActive(), ok };
  }
  const res = await enterFullscreen(target, lockLandscape);
  return {
    active: isFullscreenActive() || res.ok,
    ok: res.ok,
    reason: res.reason,
  };
}

export function subscribeFullscreenChange(cb: (active: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const handler = (): void => {
    cb(isFullscreenActive());
  };
  document.addEventListener('fullscreenchange', handler);
  document.addEventListener('webkitfullscreenchange', handler);
  return () => {
    document.removeEventListener('fullscreenchange', handler);
    document.removeEventListener('webkitfullscreenchange', handler);
  };
}

export function loadAutoFullscreenPref(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(AUTO_FULLSCREEN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveAutoFullscreenPref(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(AUTO_FULLSCREEN_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage quota/private mode errors
  }
}
