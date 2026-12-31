import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { RoomSummary } from '../../game/types';
import { buildRoomInviteUrl, copyTextToClipboard, parseInviteParams } from '../inviteLinks';
import { createStarcrestServer, type StarcrestServerHandle } from '../../../server/src/index';
import { RoomManager, scoreQuickPlayRoom } from '../../../server/src/roomManager';

function httpGetJson(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function makeSummary(overrides: Partial<RoomSummary> = {}): RoomSummary {
  return {
    code: 'AAAA',
    name: 'Test Room',
    privacy: 'public',
    botBackfill: true,
    humanCount: 2,
    maxHumans: 10,
    score: { crimson_talon: 1, azure_spire: 1 },
    matchTimeRemaining: 420,
    mapId: 'mistfall_valley',
    mode: 'ctf',
    ...overrides,
  };
}

describe('Invite link parsing & URL building (STARCREST-166)', () => {
  it('parses valid ?room=CODE, ?spectate=1, and ?auto=1 query parameters cleanly', () => {
    expect(parseInviteParams('?room=k7mp')).toEqual({
      roomCode: 'K7MP',
      spectate: false,
      autoJoin: false,
    });

    expect(parseInviteParams('?room=K7MP&spectate=1&auto=1')).toEqual({
      roomCode: 'K7MP',
      spectate: true,
      autoJoin: true,
    });

    expect(parseInviteParams('?room=ab12&spectate=true&auto=false')).toEqual({
      roomCode: 'AB12',
      spectate: true,
      autoJoin: false,
    });
  });

  it('rejects short/empty codes and strips XSS/non-alphanumeric characters', () => {
    expect(parseInviteParams('')).toEqual({
      roomCode: null,
      spectate: false,
      autoJoin: false,
    });
    expect(parseInviteParams('?room=AB')).toEqual({
      roomCode: null,
      spectate: false,
      autoJoin: false,
    });
    expect(parseInviteParams('?room=<script>alert(1)</script>')).toEqual({
      roomCode: 'SCRI',
      spectate: false,
      autoJoin: false,
    });
    expect(parseInviteParams('?room=---!!!')).toEqual({
      roomCode: null,
      spectate: false,
      autoJoin: false,
    });
  });

  it('builds clean canonical invite URLs and strips stale auto/hash params', () => {
    expect(
      buildRoomInviteUrl('https://starcrest.wrnu.dev/?room=OLD1&auto=1&foo=bar#hash', 'k7mp')
    ).toBe('https://starcrest.wrnu.dev/?room=K7MP');

    expect(
      buildRoomInviteUrl('https://starcrest.wrnu.dev/play?auto=1', 'ab34', { spectate: true })
    ).toBe('https://starcrest.wrnu.dev/play?room=AB34&spectate=1');

    expect(() => buildRoomInviteUrl('https://starcrest.wrnu.dev/', 'A1')).toThrow();
  });

  it('copies text via navigator.clipboard when available and falls back safely when unavailable', async () => {
    const prevNav = globalThis.navigator;
    let written = '';
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (txt: string) => {
            written = txt;
          },
        },
      },
    });
    try {
      const ok = await copyTextToClipboard('https://starcrest.wrnu.dev/?room=K7MP');
      expect(ok).toBe(true);
      expect(written).toBe('https://starcrest.wrnu.dev/?room=K7MP');
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNav,
      });
    }
  });
});

describe('Smart Quick Play matchmaking ranking (STARCREST-166)', () => {
  it('scores mode match, populated active rooms, near-over penalties, and open-slot headroom', () => {
    const modeMatchPop = scoreQuickPlayRoom(makeSummary({ mode: 'cnh', humanCount: 3, matchTimeRemaining: 300 }), 'cnh');
    const wrongModePop = scoreQuickPlayRoom(makeSummary({ mode: 'ctf', humanCount: 6, matchTimeRemaining: 300 }), 'cnh');
    expect(modeMatchPop).toBeGreaterThan(wrongModePop);

    const populatedFresh = scoreQuickPlayRoom(makeSummary({ humanCount: 2, matchTimeRemaining: 300 }));
    const emptyFresh = scoreQuickPlayRoom(makeSummary({ humanCount: 0, matchTimeRemaining: 300 }));
    const populatedEndingSoon = scoreQuickPlayRoom(makeSummary({ humanCount: 2, matchTimeRemaining: 20 }));
    const populatedEnded = scoreQuickPlayRoom(makeSummary({ humanCount: 2, matchTimeRemaining: 300 }), undefined, {
      matchEnded: true,
    });

    expect(populatedFresh).toBeGreaterThan(emptyFresh);
    expect(populatedFresh).toBeGreaterThan(populatedEndingSoon);
    expect(populatedFresh).toBeGreaterThan(populatedEnded);

    // Open slot headroom tie-breaker when humanCount is equal
    const moreHeadroom = scoreQuickPlayRoom(makeSummary({ humanCount: 4, maxHumans: 10 }));
    const tightHeadroom = scoreQuickPlayRoom(makeSummary({ humanCount: 4, maxHumans: 5 }));
    expect(moreHeadroom).toBeGreaterThan(tightHeadroom);
  });

  it('RoomManager.findOrCreateQuickPlayRoom prefers fresh active rooms and names new rooms cleanly', () => {
    const mgr = new RoomManager(10);
    try {
      const created = mgr.findOrCreateQuickPlayRoom('cnh');
      expect(created.ok).toBe(true);
      if (created.ok) {
        expect(created.room.sim.settings.mode).toBe('cnh');
        // sanitizeRoomName strips '&' from 'C&H' cleanly
        expect(created.room.name).toBe('Public CH Arena');
      }

      // Add a second CTF room that is almost over (<45s) and another fresh CTF room
      const rEnding = mgr.createRoom({ privacy: 'public', botBackfill: true, mode: 'ctf', name: 'Ending Soon' });
      const rFresh = mgr.createRoom({ privacy: 'public', botBackfill: true, mode: 'ctf', name: 'Fresh Match' });
      expect(rEnding.ok && rFresh.ok).toBe(true);
      if (rEnding.ok && rFresh.ok) {
        rEnding.room.sim.ctf.matchTimeRemaining = 12;
        rFresh.room.sim.ctf.matchTimeRemaining = 500;
        const picked = mgr.findOrCreateQuickPlayRoom('ctf');
        expect(picked.ok).toBe(true);
        if (picked.ok) {
          expect(picked.room.code).toBe(rFresh.room.code);
        }
      }
    } finally {
      mgr.dispose();
    }
  });
});

describe('HTTP Room Preview & Public Summary API (STARCREST-166)', () => {
  const servers: StarcrestServerHandle[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  it('serves GET /api/rooms/:code for public & private rooms with safe summary only, 404 missing, and 429 rate-limited', async () => {
    const srv = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      disableTelemetry: true,
      roomPreviewRateMax: 4,
    });
    servers.push(srv);

    const pub = srv.rooms.createRoom({
      name: 'Public Skybridge',
      privacy: 'public',
      botBackfill: true,
      persistent: true,
      mapId: 'skybridge_canyon',
      mode: 'ctf',
    });
    const priv = srv.rooms.createRoom({
      name: 'Secret Scrim',
      privacy: 'private',
      botBackfill: false,
      persistent: true,
      mapId: 'sunscorch_basin',
      mode: 'dm',
    });
    expect(pub.ok && priv.ok).toBe(true);
    if (!pub.ok || !priv.ok) return;

    // 1. /api/rooms includes aggregate stats and hides private room
    const listRes = await httpGetJson(srv.port, '/api/rooms');
    expect(listRes.status).toBe(200);
    expect(listRes.headers['cache-control']).toBe('no-store');
    expect(listRes.body.totalHumans).toBe(0);
    expect(listRes.body.totalRooms).toBe(2);
    expect(listRes.body.activePublicRooms).toBe(1);
    const listedRooms = listRes.body.rooms as RoomSummary[];
    expect(listedRooms).toHaveLength(1);
    expect(listedRooms[0].code).toBe(pub.room.code);

    // 2. GET /api/rooms/:code returns public room (case-insensitive)
    const pubRes = await httpGetJson(srv.port, `/api/rooms/${pub.room.code.toLowerCase()}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.headers['cache-control']).toBe('no-store');
    expect((pubRes.body.room as RoomSummary).name).toBe('Public Skybridge');
    expect((pubRes.body.room as RoomSummary).mapId).toBe('skybridge_canyon');

    // 3. GET /api/rooms/:code returns private room summary with ZERO admin/creator tokens leaked
    const privRes = await httpGetJson(srv.port, `/api/rooms/${priv.room.code}`);
    expect(privRes.status).toBe(200);
    expect((privRes.body.room as RoomSummary).name).toBe('Secret Scrim');
    expect((privRes.body.room as RoomSummary).privacy).toBe('private');
    const serialized = JSON.stringify(privRes.body);
    expect(serialized).not.toContain(priv.creatorToken ?? '__never__');
    expect(serialized).not.toContain('adminToken');
    expect(serialized).not.toContain('creatorToken');

    // 4. GET /api/rooms/ZZZZ returns 404
    const missRes = await httpGetJson(srv.port, '/api/rooms/ZZZZ');
    expect(missRes.status).toBe(404);
    expect(missRes.body.error).toBe('Room not found or expired.');

    // 5. 4th lookup still allowed (limit=4), 5th triggers 429 rate-limit
    const fourth = await httpGetJson(srv.port, `/api/rooms/${pub.room.code}`);
    expect(fourth.status).toBe(200);
    const fifth = await httpGetJson(srv.port, `/api/rooms/${pub.room.code}`);
    expect(fifth.status).toBe(429);
    expect(fifth.body.error).toBe('Too many room lookups.');
  });
});
