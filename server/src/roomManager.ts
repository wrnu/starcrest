import { MODE_META } from '../../src/game/modes';
import type { BotDifficulty, GameModeId, MapId, MapRotationMode, RoomPrivacy, RoomSummary } from '../../src/game/types';
import { sanitizeRoomCode, sanitizeRoomName } from '../../src/net/protocol';
import { MatchRoom } from './room';
import type { TelemetryStore } from './telemetryStore';

export function scoreQuickPlayRoom(
  summary: RoomSummary,
  preferredMode?: GameModeId,
  opts?: { matchEnded?: boolean }
): number {
  let score = 0;
  const mode = summary.mode ?? 'ctf';
  if (preferredMode && mode === preferredMode) {
    score += 10_000;
  }
  if (summary.humanCount > 0) {
    score += 1_000 + summary.humanCount * 100;
  }
  const timeRemaining = summary.matchTimeRemaining;
  const isEndingSoon =
    Boolean(opts?.matchEnded) ||
    (typeof timeRemaining === 'number' && Number.isFinite(timeRemaining) && timeRemaining < 45);
  if (isEndingSoon) {
    score -= 400;
  }
  const openSlots = Math.max(0, summary.maxHumans - summary.humanCount);
  score += Math.min(10, openSlots);
  return score;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const EMPTY_GC_MS = 60_000;
export const PERSISTENT_EMPTY_GC_MS = 24 * 60 * 60 * 1000;
export const MAX_PERSISTENT_ROOMS_PER_IP = 4;

export interface RoomManagerOptions {
  persistentEmptyGcMs?: number;
  maxPersistentRoomsPerIp?: number;
}

export class RoomManager {
  private readonly rooms = new Map<string, MatchRoom>();
  private readonly maxRooms: number;
  private readonly persistentEmptyGcMs: number;
  private readonly maxPersistentRoomsPerIp: number;
  private readonly telemetryStore?: TelemetryStore;
  private gcTimer: ReturnType<typeof setInterval> | null = null;

  constructor(maxRooms?: number, telemetryStore?: TelemetryStore, opts?: RoomManagerOptions) {
    this.telemetryStore = telemetryStore;
    const envMax = Number(process.env.MAX_ROOMS);
    this.maxRooms =
      maxRooms ?? (Number.isFinite(envMax) && envMax > 0 ? Math.floor(envMax) : 24);
    const envPersistTtl = Number(process.env.PERSISTENT_ROOM_TTL_MS);
    this.persistentEmptyGcMs =
      opts?.persistentEmptyGcMs ??
      (Number.isFinite(envPersistTtl) && envPersistTtl > 0
        ? Math.floor(envPersistTtl)
        : PERSISTENT_EMPTY_GC_MS);
    const envPerIp = Number(process.env.MAX_PERSISTENT_ROOMS_PER_IP);
    this.maxPersistentRoomsPerIp =
      opts?.maxPersistentRoomsPerIp ??
      (Number.isFinite(envPerIp) && envPerIp > 0
        ? Math.floor(envPerIp)
        : MAX_PERSISTENT_ROOMS_PER_IP);
    this.gcTimer = setInterval(() => this.sweepEmptyRooms(), 5000);
    this.gcTimer.unref?.();
  }

  private generateCode(): string {
    for (let attempt = 0; attempt < 64; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    // Fallback deterministic 4-char search
    for (let i = 0; i < 10000; i++) {
      const code = `R${String(i).padStart(3, '0')}`;
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('Unable to allocate room code');
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getMaxRooms(): number {
    return this.maxRooms;
  }

  getTotalHumans(): number {
    let total = 0;
    for (const r of this.rooms.values()) {
      total += r.humanCount;
    }
    return total;
  }

  getRoom(rawCode: string): MatchRoom | undefined {
    const code = sanitizeRoomCode(rawCode);
    if (!code) return undefined;
    return this.rooms.get(code);
  }

  getPublicSummaryStats(): { onlinePlayers: number; activePublicRooms: number } {
    let onlinePlayers = 0;
    let activePublicRooms = 0;
    for (const room of this.rooms.values()) {
      if (room.privacy !== 'public') continue;
      onlinePlayers += room.humanCount;
      if (!room.isFull()) {
        activePublicRooms += 1;
      }
    }
    return { onlinePlayers, activePublicRooms };
  }

  listPublicRooms(): RoomSummary[] {
    const list: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      if (room.privacy !== 'public') continue;
      list.push(room.getSummary());
    }
    list.sort((a, b) => b.humanCount - a.humanCount || a.code.localeCompare(b.code));
    return list;
  }

  createRoom(opts: {
    name?: string;
    privacy: RoomPrivacy;
    botBackfill: boolean;
    persistent?: boolean;
    creatorIp?: string;
    mapId?: MapId;
    mapRotation?: MapRotationMode;
    mapPool?: MapId[];
    mode?: GameModeId;
    teamSize?: number;
    botDifficulty?: BotDifficulty;
    scoreLimit?: number;
    timeLimitSec?: number;
    friendlyFire?: boolean;
  }): { ok: true; room: MatchRoom; creatorToken?: string } | { ok: false; code: string; message: string } {
    this.sweepEmptyRooms();
    if (opts.persistent && opts.creatorIp) {
      let existingForIp = 0;
      for (const r of this.rooms.values()) {
        if (r.persistent && r.creatorIp === opts.creatorIp) existingForIp++;
      }
      if (existingForIp >= this.maxPersistentRoomsPerIp) {
        return {
          ok: false,
          code: 'MAX_ROOMS_PER_IP',
          message: `You already have ${this.maxPersistentRoomsPerIp} active rooms. Delete an existing room before creating another.`,
        };
      }
    }
    if (this.rooms.size >= this.maxRooms) {
      this.evictOldestEmptyRoom();
    }
    if (this.rooms.size >= this.maxRooms) {
      return {
        ok: false,
        code: 'MAX_ROOMS',
        message: 'Server room capacity reached. Try Quick Play or join an existing room.',
      };
    }

    const code = this.generateCode();
    const privacy: RoomPrivacy = opts.privacy === 'private' ? 'private' : 'public';
    const botBackfill = privacy === 'private' ? Boolean(opts.botBackfill) : true;
    const name = opts.name ? sanitizeRoomName(opts.name) : `Mistfall ${code}`;

    const room = new MatchRoom({
      code,
      name,
      privacy,
      botBackfill,
      persistent: Boolean(opts.persistent),
      creatorIp: opts.creatorIp,
      mapId: opts.mapId,
      mapRotation: opts.mapRotation,
      mapPool: opts.mapPool,
      mode: opts.mode,
      teamSize: opts.teamSize,
      botDifficulty: opts.botDifficulty,
      scoreLimit: opts.scoreLimit,
      timeLimitSec: opts.timeLimitSec,
      friendlyFire: opts.friendlyFire,
      telemetryStore: this.telemetryStore,
    });
    const creatorToken = opts.persistent ? room.issueCreatorToken() : undefined;
    this.rooms.set(code, room);
    return { ok: true, room, creatorToken };
  }

  findOrCreateQuickPlayRoom(preferredMode?: GameModeId):
    | { ok: true; room: MatchRoom }
    | { ok: false; code: string; message: string } {
    const wantMode = preferredMode && preferredMode !== 'time_trial' ? preferredMode : undefined;
    let bestRoom: MatchRoom | null = null;
    let bestScore = -Infinity;
    for (const room of this.rooms.values()) {
      if (room.privacy !== 'public' || room.sim.settings.mode === 'time_trial' || room.isFull()) continue;
      const summary = room.getSummary();
      const score = scoreQuickPlayRoom(summary, wantMode, {
        matchEnded: room.sim.ctf.winner !== null,
      });
      if (
        !bestRoom ||
        score > bestScore ||
        (score === bestScore && room.code.localeCompare(bestRoom.code) < 0)
      ) {
        bestRoom = room;
        bestScore = score;
      }
    }
    if (bestRoom) return { ok: true, room: bestRoom };
    const mode = wantMode ?? 'ctf';
    return this.createRoom({
      name: `Public ${MODE_META[mode].shortName} Arena`,
      privacy: 'public',
      botBackfill: true,
      mode,
    });
  }

  evictOldestEmptyRoom(): boolean {
    // Two-pass eviction: ALWAYS evict ephemeral Quick Play empty rooms before persistent admin rooms
    for (const allowPersistent of [false, true]) {
      let oldestCode: string | null = null;
      let oldestEmptySince = Infinity;
      for (const [code, room] of this.rooms) {
        if (room.humanCount > 0 || room.spectatorCount > 0) continue;
        if (room.persistent !== allowPersistent) continue;
        const emptySince = room.getEmptySinceMs() ?? 0;
        if (emptySince < oldestEmptySince) {
          oldestEmptySince = emptySince;
          oldestCode = code;
        }
      }
      if (oldestCode !== null) {
        const victim = this.rooms.get(oldestCode);
        if (victim) {
          victim.dispose();
          this.rooms.delete(oldestCode);
          return true;
        }
      }
    }
    return false;
  }

  removeRoom(code: string): boolean {
    const room = this.rooms.get(code);
    if (!room) return false;
    room.dispose();
    this.rooms.delete(code);
    return true;
  }

  sweepEmptyRooms(nowMs = Date.now()): void {
    for (const [code, room] of this.rooms) {
      const ttl = room.persistent ? this.persistentEmptyGcMs : EMPTY_GC_MS;
      if (room.getEmptyDurationMs(nowMs) >= ttl) {
        room.dispose();
        this.rooms.delete(code);
      }
    }
  }

  dispose(): void {
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
    for (const room of this.rooms.values()) {
      room.dispose();
    }
    this.rooms.clear();
  }
}
