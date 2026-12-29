import type { BotDifficulty, GameModeId, MapId, RoomPrivacy, RoomSummary } from '../../src/game/types';
import { sanitizeRoomCode, sanitizeRoomName } from '../../src/net/protocol';
import { MatchRoom } from './room';
import type { TelemetryStore } from './telemetryStore';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMPTY_GC_MS = 60_000;

export class RoomManager {
  private readonly rooms = new Map<string, MatchRoom>();
  private readonly maxRooms: number;
  private readonly telemetryStore?: TelemetryStore;
  private gcTimer: ReturnType<typeof setInterval> | null = null;

  constructor(maxRooms?: number, telemetryStore?: TelemetryStore) {
    this.telemetryStore = telemetryStore;
    const envMax = Number(process.env.MAX_ROOMS);
    this.maxRooms =
      maxRooms ?? (Number.isFinite(envMax) && envMax > 0 ? Math.floor(envMax) : 24);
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
    mapId?: MapId;
    mode?: GameModeId;
    teamSize?: number;
    botDifficulty?: BotDifficulty;
    scoreLimit?: number;
    timeLimitSec?: number;
    friendlyFire?: boolean;
  }): { ok: true; room: MatchRoom } | { ok: false; code: string; message: string } {
    this.sweepEmptyRooms();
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
      mapId: opts.mapId,
      mode: opts.mode,
      teamSize: opts.teamSize,
      botDifficulty: opts.botDifficulty,
      scoreLimit: opts.scoreLimit,
      timeLimitSec: opts.timeLimitSec,
      friendlyFire: opts.friendlyFire,
      telemetryStore: this.telemetryStore,
    });
    this.rooms.set(code, room);
    return { ok: true, room };
  }

  findOrCreateQuickPlayRoom(preferredMode?: GameModeId):
    | { ok: true; room: MatchRoom }
    | { ok: false; code: string; message: string } {
    const wantMode = preferredMode && preferredMode !== 'time_trial' ? preferredMode : undefined;
    let bestMatching: MatchRoom | null = null;
    let bestAny: MatchRoom | null = null;
    for (const room of this.rooms.values()) {
      if (room.privacy !== 'public' || room.sim.settings.mode === 'time_trial' || room.isFull()) continue;
      if (wantMode && room.sim.settings.mode === wantMode) {
        if (!bestMatching || room.humanCount > bestMatching.humanCount) {
          bestMatching = room;
        }
      }
      if (!bestAny || room.humanCount > bestAny.humanCount) {
        bestAny = room;
      }
    }
    if (bestMatching) return { ok: true, room: bestMatching };
    if (bestAny) return { ok: true, room: bestAny };
    return this.createRoom({
      name: wantMode ? `Public ${wantMode.toUpperCase()} Arena` : 'Public Mistfall 5v5',
      privacy: 'public',
      botBackfill: true,
      mode: wantMode ?? 'ctf',
    });
  }

  evictOldestEmptyRoom(): boolean {
    let oldestCode: string | null = null;
    let oldestEmptySince = Infinity;
    for (const [code, room] of this.rooms) {
      if (room.humanCount > 0 || room.spectatorCount > 0) continue;
      const emptySince = room.getEmptySinceMs() ?? 0;
      if (emptySince < oldestEmptySince) {
        oldestEmptySince = emptySince;
        oldestCode = code;
      }
    }
    if (oldestCode === null) return false;
    const victim = this.rooms.get(oldestCode);
    if (victim) {
      victim.dispose();
      this.rooms.delete(oldestCode);
      return true;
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
      if (room.getEmptyDurationMs(nowMs) >= EMPTY_GC_MS) {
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
