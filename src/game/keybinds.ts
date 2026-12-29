export type KeyAction =
  | 'moveForward'
  | 'moveBackward'
  | 'moveLeft'
  | 'moveRight'
  | 'jumpSki'
  | 'jetpack'
  | 'pack'
  | 'grenade'
  | 'mine'
  | 'beacon'
  | 'repairKit'
  | 'passFlag'
  | 'interact'
  | 'scope'
  | 'cameraToggle'
  | 'weaponInspect'
  | 'commandCircuit'
  | 'quickComms'
  | 'chatAll'
  | 'chatTeam'
  | 'pushToTalk'
  | 'voiceMute'
  | 'respawn'
  | 'scoreboard'
  | 'mute'
  | 'weapon1'
  | 'weapon2'
  | 'weapon3'
  | 'weapon4'
  | 'weapon5';

export type KeybindMap = Record<KeyAction, string>;

export const KEYBINDS_STORAGE_KEY = 'starcrest_keybinds_v1';

export const RESERVED_KEY_CODES = new Set<string>([
  'Escape',
  'F3',
  'F5',
  'F11',
  'F12',
]);

export const DEFAULT_KEYBINDS: Readonly<KeybindMap> = {
  moveForward: 'KeyW',
  moveBackward: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
  jumpSki: 'Space',
  jetpack: 'ShiftLeft',
  pack: 'KeyQ',
  grenade: 'KeyG',
  mine: 'KeyX',
  beacon: 'KeyB',
  repairKit: 'KeyH',
  passFlag: 'KeyF',
  interact: 'KeyE',
  scope: 'KeyZ',
  cameraToggle: 'KeyC',
  weaponInspect: 'KeyI',
  commandCircuit: 'KeyO',
  quickComms: 'KeyV',
  chatAll: 'KeyT',
  chatTeam: 'KeyY',
  pushToTalk: 'AltLeft',
  voiceMute: 'KeyN',
  respawn: 'KeyK',
  scoreboard: 'Tab',
  mute: 'KeyM',
  weapon1: 'Digit1',
  weapon2: 'Digit2',
  weapon3: 'Digit3',
  weapon4: 'Digit4',
  weapon5: 'Digit5',
};

export const KEYBIND_ORDER: readonly KeyAction[] = [
  'moveForward',
  'moveBackward',
  'moveLeft',
  'moveRight',
  'jumpSki',
  'jetpack',
  'pack',
  'grenade',
  'mine',
  'beacon',
  'repairKit',
  'passFlag',
  'interact',
  'scope',
  'cameraToggle',
  'weaponInspect',
  'commandCircuit',
  'quickComms',
  'chatAll',
  'chatTeam',
  'pushToTalk',
  'voiceMute',
  'respawn',
  'scoreboard',
  'mute',
  'weapon1',
  'weapon2',
  'weapon3',
  'weapon4',
  'weapon5',
];

export const KEYBIND_LABELS: Record<KeyAction, string> = {
  moveForward: 'Move Forward',
  moveBackward: 'Move Backward',
  moveLeft: 'Strafe / Carve Left',
  moveRight: 'Strafe / Carve Right',
  jumpSki: 'Jump / Tap-to-Ski',
  jetpack: 'Jetpack (Alt: RMB)',
  pack: 'Activate Pack',
  grenade: 'Throw Belt Grenade',
  mine: 'Throw Mine',
  beacon: 'Place Beacon',
  repairKit: 'Field Repair Kit',
  passFlag: 'Pass / Toss Flag',
  interact: 'Use Inventory Terminal',
  scope: 'Optical Scope',
  cameraToggle: 'Toggle 1P / 3P Camera',
  weaponInspect: 'Inspect Weapon',
  commandCircuit: 'Command Circuit / Radar',
  quickComms: 'Quick Comms (VGS)',
  chatAll: 'All Chat',
  chatTeam: 'Team Chat',
  pushToTalk: 'Push-to-Talk (Voice)',
  voiceMute: 'Toggle Mic Mute',
  respawn: 'Respawn / Restart Run',
  scoreboard: 'Scoreboard',
  mute: 'Mute Audio',
  weapon1: 'Weapon Slot 1',
  weapon2: 'Weapon Slot 2',
  weapon3: 'Weapon Slot 3',
  weapon4: 'Weapon Slot 4',
  weapon5: 'Weapon Slot 5',
};

function isValidKeyCode(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    code.length >= 1 &&
    code.length <= 32 &&
    !RESERVED_KEY_CODES.has(code) &&
    /^[A-Za-z0-9_]+$/.test(code)
  );
}

export function sanitizeKeybinds(raw: unknown): KeybindMap {
  const result: KeybindMap = { ...DEFAULT_KEYBINDS };
  if (!raw || typeof raw !== 'object') return result;
  const obj = raw as Record<string, unknown>;
  const used = new Set<string>();
  for (const action of KEYBIND_ORDER) {
    const candidate = obj[action];
    if (isValidKeyCode(candidate) && !used.has(candidate)) {
      result[action] = candidate;
      used.add(candidate);
    } else {
      const def = DEFAULT_KEYBINDS[action];
      if (!used.has(def)) {
        result[action] = def;
        used.add(def);
      }
    }
  }
  return result;
}

export function loadStoredKeybinds(): KeybindMap {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_KEYBINDS };
    }
    const raw = window.localStorage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_KEYBINDS };
    return sanitizeKeybinds(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_KEYBINDS };
  }
}

export function saveKeybinds(binds: KeybindMap): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(binds));
  } catch {
    // ignore quota / private-mode storage errors
  }
}

/**
 * Pure conflict-swapping rebind helper.
 * Rejects reserved system keys (Escape, F3, F5, F11, F12) by returning an unchanged copy.
 */
export function rebindAction(
  binds: Readonly<KeybindMap>,
  action: KeyAction,
  newCode: string
): KeybindMap {
  const next: KeybindMap = { ...binds };
  if (!isValidKeyCode(newCode)) return next;
  const prevCode = next[action];
  if (prevCode === newCode) return next;

  for (const other of KEYBIND_ORDER) {
    if (other !== action && next[other] === newCode) {
      next[other] = prevCode;
      break;
    }
  }
  next[action] = newCode;
  return next;
}

export function formatKeyCode(code: string): string {
  if (!code) return '?';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad')) return `NUM ${code.slice(6)}`;
  switch (code) {
    case 'Space':
      return 'SPACE';
    case 'ShiftLeft':
      return 'L-SHIFT';
    case 'ShiftRight':
      return 'R-SHIFT';
    case 'ControlLeft':
      return 'L-CTRL';
    case 'ControlRight':
      return 'R-CTRL';
    case 'AltLeft':
      return 'L-ALT';
    case 'AltRight':
      return 'R-ALT';
    case 'Tab':
      return 'TAB';
    case 'Enter':
      return 'ENTER';
    case 'Backspace':
      return 'BKSP';
    case 'Backquote':
      return '`';
    case 'BracketLeft':
      return '[';
    case 'BracketRight':
      return ']';
    case 'ArrowUp':
      return 'UP';
    case 'ArrowDown':
      return 'DOWN';
    case 'ArrowLeft':
      return 'LEFT';
    case 'ArrowRight':
      return 'RIGHT';
    case 'MouseLeft':
      return 'LMB';
    case 'MouseRight':
      return 'RMB';
    case 'MouseMiddle':
      return 'MMB';
    default:
      return code.toUpperCase();
  }
}
