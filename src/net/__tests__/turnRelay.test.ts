import http from 'node:http';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '../protocol';
import { hasTurnRelayConfig } from '../voiceChat';
import { createStarcrestServer, type StarcrestServerHandle } from '../../../server/src/index';
import { hasTurnRelayServer, VoiceIceResolver } from '../../../server/src/turnRelay';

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

describe('Cloudflare Calls TURN VoiceIceResolver (STARCREST-167)', () => {
  it('detects TURN relay servers across string and array url shapes', () => {
    expect(hasTurnRelayServer([{ urls: 'stun:stun.l.google.com:19302' }])).toBe(false);
    expect(hasTurnRelayServer([{ urls: 'turn:turn.cloudflare.com:3478?transport=udp' }])).toBe(true);
    expect(
      hasTurnRelayServer([
        { urls: ['stun:stun.cloudflare.com:3478', 'turns:turn.cloudflare.com:5349?transport=tcp'] },
      ])
    ).toBe(true);
    expect(hasTurnRelayConfig([{ urls: 'stun:stun.l.google.com:19302' }])).toBe(false);
    expect(hasTurnRelayConfig([{ urls: ['turns:turn.cloudflare.com:5349'] }])).toBe(true);
  });

  it('supports object & array Cloudflare Calls response shapes, caches within 80% TTL, and refreshes proactively', async () => {
    let now = 1_000_000;
    let calls = 0;

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls++;
      expect(String(url)).toBe(
        'https://rtc.live.cloudflare.com/v1/turn/keys/cf-key-123/credentials/generate-ice-servers'
      );
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer super-secret-cf-token');

      // Alternate object shape on call 1 and array shape (TURN-only) on call 2
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            iceServers: {
              urls: [
                'stun:stun.cloudflare.com:3478',
                'turn:turn.cloudflare.com:3478?transport=udp',
                'turns:turn.cloudflare.com:5349?transport=tcp',
              ],
              username: 'cf-user-1',
              credential: 'cf-cred-1',
            },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          iceServers: [
            {
              urls: 'turns:turn.cloudflare.com:5349?transport=tcp',
              username: 'cf-user-2',
              credential: 'cf-cred-2',
            },
          ],
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const resolver = new VoiceIceResolver({
      env: {
        CF_TURN_KEY_ID: 'cf-key-123',
        CF_TURN_API_TOKEN: 'super-secret-cf-token',
        CF_TURN_TTL_SEC: '100',
      },
      fetchFn: fetchMock,
      nowMs: () => now,
    });

    expect(resolver.isCloudflareTurnConfigured()).toBe(true);
    expect(resolver.isTurnConfigured()).toBe(true);

    // 1. Cold fetch -> calls Cloudflare API (object shape)
    const first = await resolver.resolve();
    expect(calls).toBe(1);
    expect(first.provider).toBe('cloudflare_turn');
    expect(first.relayEnabled).toBe(true);
    expect(first.ttlSec).toBe(100);
    expect(first.iceServers).toHaveLength(1);
    expect(first.iceServers[0].username).toBe('cf-user-1');

    // 2. Warm cache hit within 80% TTL -> 0 additional fetches, resolveFast returns synchronously
    now += 50_000;
    const fast = resolver.resolveFast();
    expect(fast instanceof Promise).toBe(false);
    const second = await resolver.resolve();
    expect(calls).toBe(1);
    expect(second.iceServers[0].username).toBe('cf-user-1');

    // 3. Past 80% TTL (80s of 100s) -> proactive refresh (array TURN-only shape -> prepends STUN)
    now += 31_000; // total +81s >= 80s
    const third = await resolver.resolve();
    expect(calls).toBe(2);
    expect(third.provider).toBe('cloudflare_turn');
    expect(third.relayEnabled).toBe(true);
    expect(third.iceServers).toHaveLength(2);
    expect(String(third.iceServers[0].urls)).toMatch(/^stun:/);
    expect(third.iceServers[1].username).toBe('cf-user-2');
  });

  it('deduplicates 5 concurrent cold calls into exactly 1 outbound Cloudflare fetch', async () => {
    let fetchCalls = 0;
    let releaseFetch!: () => void;
    const gate = new Promise<void>((res) => {
      releaseFetch = res;
    });

    const fetchMock = vi.fn(async () => {
      fetchCalls++;
      await gate;
      return new Response(
        JSON.stringify({
          iceServers: {
            urls: ['stun:stun.cloudflare.com:3478', 'turns:turn.cloudflare.com:5349?transport=tcp'],
            username: 'dedup-user',
            credential: 'dedup-cred',
          },
        }),
        { status: 201 }
      );
    }) as unknown as typeof fetch;

    const resolver = new VoiceIceResolver({
      env: {
        CF_TURN_KEY_ID: 'key-dedup',
        CF_TURN_API_TOKEN: 'tok-dedup',
      },
      fetchFn: fetchMock,
    });

    const pending = [
      resolver.resolve(),
      resolver.resolve(),
      resolver.resolve(),
      resolver.resolve(),
      resolver.resolve(),
    ];
    releaseFetch();
    const results = await Promise.all(pending);

    expect(fetchCalls).toBe(1);
    for (const r of results) {
      expect(r.provider).toBe('cloudflare_turn');
      expect(r.relayEnabled).toBe(true);
      expect(r.iceServers[0].username).toBe('dedup-user');
    }
    // Verify callers receive independent clones
    results[0].iceServers.push({ urls: 'stun:mutated.example:3478' });
    expect(results[1].iceServers).toHaveLength(1);
  });

  it('falls back gracefully on HTTP 500, timeout/network errors, and rejects malformed ICE URLs', async () => {
    let now = 5_000_000;
    let mode: 'ok' | 'http500' | 'throw' | 'malformed' = 'http500';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fetchMock = vi.fn(async () => {
      if (mode === 'throw') {
        throw new Error('AbortError: timeout');
      }
      if (mode === 'http500') {
        return new Response('Internal Error', { status: 500 });
      }
      if (mode === 'malformed') {
        return new Response(
          JSON.stringify({
            iceServers: [
              { urls: 'http://evil.example/script', username: 'x', credential: 'y' },
              { urls: 'javascript:alert(1)' },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          iceServers: {
            urls: ['stun:stun.cloudflare.com:3478', 'turns:turn.cloudflare.com:5349'],
            username: 'cached-user',
            credential: 'cached-cred',
          },
        }),
        { status: 201 }
      );
    }) as unknown as typeof fetch;

    try {
      const resolver = new VoiceIceResolver({
        env: {
          CF_TURN_KEY_ID: 'key-err',
          CF_TURN_API_TOKEN: 'SECRET_TOKEN_NEVER_LOGGED',
          CF_TURN_TTL_SEC: '120',
        },
        fetchFn: fetchMock,
        nowMs: () => now,
      });

      // Cold HTTP 500 -> STUN fallback
      const r500 = await resolver.resolve();
      expect(r500.provider).toBe('stun_only');
      expect(r500.relayEnabled).toBe(false);

      // Cold malformed URLs -> rejected & STUN fallback
      mode = 'malformed';
      const rMal = await resolver.resolve();
      expect(rMal.provider).toBe('stun_only');
      expect(rMal.relayEnabled).toBe(false);

      // Succeed once -> caches valid credentials
      mode = 'ok';
      const rOk = await resolver.resolve();
      expect(rOk.provider).toBe('cloudflare_turn');
      expect(rOk.relayEnabled).toBe(true);

      // Advance past 80% refresh threshold (96s) but before expiry (120s), then fail -> serves unexpired cache
      now += 100_000;
      mode = 'throw';
      const rStaleOk = await resolver.resolve();
      expect(rStaleOk.provider).toBe('cloudflare_turn');
      expect(rStaleOk.iceServers[0].username).toBe('cached-user');

      // Advance past expiry (120s) and fail -> falls back to static/STUN
      now += 30_000;
      const rExpired = await resolver.resolve();
      expect(rExpired.provider).toBe('stun_only');
      expect(rExpired.relayEnabled).toBe(false);

      // Verify secret token was NEVER logged
      for (const call of warnSpy.mock.calls) {
        expect(call.join(' ')).not.toContain('SECRET_TOKEN_NEVER_LOGGED');
      }
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('HTTP /api/voice/ice, /health voiceTurnConfigured & WS welcome (STARCREST-167)', () => {
  const servers: StarcrestServerHandle[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  it('serves GET /api/voice/ice with Cache-Control: no-store, origin enforcement, rate limiting, and WS welcome ICE servers', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          iceServers: {
            urls: [
              'stun:stun.cloudflare.com:3478',
              'turn:turn.cloudflare.com:3478?transport=udp',
              'turns:turn.cloudflare.com:5349?transport=tcp',
            ],
            username: 'live-cf-user',
            credential: 'live-cf-cred',
          },
        }),
        { status: 201 }
      );
    }) as unknown as typeof fetch;

    const resolver = new VoiceIceResolver({
      env: {
        CF_TURN_KEY_ID: 'cf-live-key',
        CF_TURN_API_TOKEN: 'TOP_SECRET_CF_API_TOKEN',
        CF_TURN_TTL_SEC: '1800',
      },
      fetchFn: mockFetch,
    });

    const srv = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      disableTelemetry: true,
      allowedOrigins: ['https://starcrest.wrnu.dev'],
      voiceIceResolver: resolver,
      voiceIceRateMax: 2,
    });
    servers.push(srv);

    // 1. /health reports voiceTurnConfigured: true and leaks ZERO secrets
    const health = await httpGetJson(srv.port, '/health');
    expect(health.status).toBe(200);
    expect(health.body.voiceTurnConfigured).toBe(true);
    expect(JSON.stringify(health.body)).not.toContain('TOP_SECRET_CF_API_TOKEN');
    expect(JSON.stringify(health.body)).not.toContain('cf-live-key');

    // 2. Disallowed Origin rejected with 403
    const badOrigin = await httpGetJson(srv.port, '/api/voice/ice', {
      Origin: 'https://evil.example',
    });
    expect(badOrigin.status).toBe(403);

    // 3. Valid request returns ephemeral Cloudflare TURN servers + Cache-Control: no-store
    const r1 = await httpGetJson(srv.port, '/api/voice/ice', {
      Origin: 'https://starcrest.wrnu.dev',
    });
    expect(r1.status).toBe(200);
    expect(r1.headers['cache-control']).toBe('no-store');
    expect(r1.body.relayEnabled).toBe(true);
    expect(r1.body.provider).toBe('cloudflare_turn');
    expect(r1.body.ttlSec).toBe(1800);
    expect(JSON.stringify(r1.body)).not.toContain('TOP_SECRET_CF_API_TOKEN');

    // 4. Rate limit enforced after voiceIceRateMax (2)
    const r2 = await httpGetJson(srv.port, '/api/voice/ice', {
      Origin: 'https://starcrest.wrnu.dev',
    });
    expect(r2.status).toBe(200);
    const r3 = await httpGetJson(srv.port, '/api/voice/ice', {
      Origin: 'https://starcrest.wrnu.dev',
    });
    expect(r3.status).toBe(429);

    // 5. WebSocket hello -> welcome delivers resolved Cloudflare TURN ICE servers
    const welcome = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
        headers: { Origin: 'https://starcrest.wrnu.dev' },
      });
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            callsign: 'TurnPilot',
          })
        );
      });
      ws.on('message', (data) => {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        if (parsed.type === 'welcome') {
          ws.close();
          resolve(parsed);
        }
      });
    });

    expect(welcome.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(hasTurnRelayServer(welcome.iceServers as Array<{ urls: string | string[] }>)).toBe(true);
  });
});
