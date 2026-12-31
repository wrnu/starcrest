import type { RoomAdminRole } from '../game/types';

export interface StoredRoomAdminEntry {
  code: string;
  token: string;
  role: RoomAdminRole;
  name: string;
  updatedAt: number;
}

const STORAGE_KEY = 'starcrest_room_admins_v1';
const MAX_STORED_ADMINS = 24;

type StoredMap = Record<string, { token: string; role: RoomAdminRole; name: string; updatedAt: number }>;

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function readMap(): StoredMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: StoredMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const code = normalizeCode(k);
      if (!code || !v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      if (
        typeof rec.token === 'string' &&
        rec.token.length >= 16 &&
        rec.token.length <= 128 &&
        (rec.role === 'creator' || rec.role === 'admin')
      ) {
        out[code] = {
          token: rec.token,
          role: rec.role,
          name: typeof rec.name === 'string' ? rec.name.slice(0, 24) : code,
          updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeMap(map: StoredMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_STORED_ADMINS) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      const trimmed: StoredMap = {};
      for (const [code, val] of entries.slice(0, MAX_STORED_ADMINS)) {
        trimmed[code] = val;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors in private browsing
  }
}

export function getStoredAdminToken(code: string): string | undefined {
  const clean = normalizeCode(code);
  if (!clean) return undefined;
  return readMap()[clean]?.token;
}

export function getStoredAdminEntry(code: string): StoredRoomAdminEntry | undefined {
  const clean = normalizeCode(code);
  if (!clean) return undefined;
  const item = readMap()[clean];
  if (!item) return undefined;
  return { code: clean, ...item };
}

export function saveStoredAdminToken(
  code: string,
  token: string,
  role: RoomAdminRole,
  name: string
): void {
  const clean = normalizeCode(code);
  if (!clean || !token || token.length < 16 || token.length > 128) return;
  const map = readMap();
  map[clean] = {
    token,
    role,
    name: (name || clean).slice(0, 24),
    updatedAt: Date.now(),
  };
  writeMap(map);
}

export function removeStoredAdminToken(code: string): void {
  const clean = normalizeCode(code);
  if (!clean) return;
  const map = readMap();
  if (clean in map) {
    delete map[clean];
    writeMap(map);
  }
}

export function listStoredAdminEntries(): StoredRoomAdminEntry[] {
  const map = readMap();
  return Object.entries(map)
    .map(([code, val]) => ({ code, ...val }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
