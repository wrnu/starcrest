import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BACKEND_PATHS,
  buildContainerEnvVars,
  buildForwardedContainerRequest,
  DEFAULT_CONTAINER_ENV_VARS,
  isBackendPath,
  isLeaderboardPath,
  LEADERBOARD_PATHS,
  shouldKeepContainerAlive,
  SINGLETON_CONTAINER_NAME,
} from '../../../cloudflare/helpers';
import { SECURITY_HEADERS } from '../../../server/src/index';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function parseCloudflareHeadersFile(raw: string): Map<string, Record<string, string>> {
  const blocks = new Map<string, Record<string, string>>();
  let currentPath: string | null = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(rawLine)) {
      currentPath = trimmed;
      if (!blocks.has(currentPath)) {
        blocks.set(currentPath, {});
      }
      continue;
    }
    if (!currentPath) {
      throw new Error(`Header rule without route block: ${rawLine}`);
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`Malformed header line: ${rawLine}`);
    }
    const name = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    blocks.get(currentPath)![name] = value;
  }
  return blocks;
}

function stripJsoncComments(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

describe('Cloudflare Worker helpers (v18.4)', () => {
  it('routes strictly allowlisted backend endpoints and rejects static/unknown/traversal paths', () => {
    const expectedBackend = [
      '/ws',
      '/health',
      '/ready',
      '/api/rooms',
      '/api/voice/ice',
      '/api/telemetry',
      '/api/telemetry/summary',
    ];
    expect(BACKEND_PATHS.size).toBe(expectedBackend.length);
    for (const p of expectedBackend) {
      expect(isBackendPath(p)).toBe(true);
    }

    // Strict 4-char room preview routes (STARCREST-166)
    expect(isBackendPath('/api/rooms/K7MP')).toBe(true);
    expect(isBackendPath('/api/rooms/ab12')).toBe(true);
    expect(isBackendPath('/api/rooms/INVALID_LONG')).toBe(false);
    expect(isBackendPath('/api/rooms/A12')).toBe(false);

    // URL.pathname strips query strings cleanly
    expect(isBackendPath(new URL('https://starcrest.wrnu.dev/ws?room=ABCD').pathname)).toBe(true);
    expect(isBackendPath(new URL('https://starcrest.wrnu.dev/api/rooms?t=1').pathname)).toBe(true);

    const rejected = [
      '/',
      '/index.html',
      '/assets/index-abc.js',
      '/models/trooper.glb',
      '/textures/terrain.ktx2',
      '/audio/voices/manifest.json',
      '/ws2',
      '/ws/',
      '/ws?room=ABCD',
      '/healthz',
      '/ready/now',
      '/api',
      '/api/',
      '/api/unknown',
      '/api/rooms/',
      '/api/rooms/extra',
      '/api/rooms/../secret',
      '/api/telemetry/raw',
    ];
    for (const p of rejected) {
      expect(isBackendPath(p)).toBe(false);
    }
  });

  it('sanitizes X-Forwarded-For using CF-Connecting-IP while preserving WS upgrade, Origin, and POST body', async () => {
    // 1. Spoofed X-Forwarded-For overwritten by CF-Connecting-IP on WS upgrade
    const wsReq = new Request('https://starcrest.wrnu.dev/ws', {
      method: 'GET',
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        Origin: 'https://starcrest.wrnu.dev',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        'X-Forwarded-For': '10.0.0.99, 198.51.100.4',
        'CF-Connecting-IP': ' 203.0.113.42 ',
      },
    });
    const forwardedWs = buildForwardedContainerRequest(wsReq);
    expect(forwardedWs.url).toBe('https://starcrest.wrnu.dev/ws');
    expect(forwardedWs.method).toBe('GET');
    expect(forwardedWs.headers.get('x-forwarded-for')).toBe('203.0.113.42');
    expect(forwardedWs.headers.get('upgrade')).toBe('websocket');
    expect(forwardedWs.headers.get('origin')).toBe('https://starcrest.wrnu.dev');
    expect(forwardedWs.headers.get('sec-websocket-key')).toBe('dGhlIHNhbXBsZSBub25jZQ==');

    // 2. Spoofed X-Forwarded-For stripped cleanly when CF-Connecting-IP is absent or blank
    const noCfIpReq = new Request('https://starcrest.wrnu.dev/api/rooms', {
      method: 'GET',
      headers: {
        'X-Forwarded-For': '127.0.0.1',
        'CF-Connecting-IP': '   ',
      },
    });
    const forwardedNoIp = buildForwardedContainerRequest(noCfIpReq);
    expect(forwardedNoIp.headers.get('x-forwarded-for')).toBeNull();

    // 3. Preserves POST JSON body & Content-Type for /api/telemetry
    const telemetryBody = JSON.stringify({ event: 'match_end', map: 'mistfall', durationSec: 180 });
    const postReq = new Request('https://starcrest.wrnu.dev/api/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '1.1.1.1',
        'CF-Connecting-IP': '198.51.100.77',
      },
      body: telemetryBody,
    });
    const forwardedPost = buildForwardedContainerRequest(postReq);
    expect(forwardedPost.method).toBe('POST');
    expect(forwardedPost.headers.get('content-type')).toBe('application/json');
    expect(forwardedPost.headers.get('x-forwarded-for')).toBe('198.51.100.77');
    expect(await forwardedPost.text()).toBe(telemetryBody);

    // 4. P1-REV-V18.4-1: spoofed cf-container-target-port (numeric & non-numeric) is always stripped
    const numericPortSpoof = buildForwardedContainerRequest(
      new Request('https://starcrest.wrnu.dev/ws', {
        headers: {
          'cf-container-target-port': '9999',
          'CF-Connecting-IP': '203.0.113.55',
        },
      })
    );
    expect(numericPortSpoof.headers.get('cf-container-target-port')).toBeNull();
    expect(numericPortSpoof.headers.get('x-forwarded-for')).toBe('203.0.113.55');

    const invalidPortSpoof = buildForwardedContainerRequest(
      new Request('https://starcrest.wrnu.dev/health', {
        headers: {
          'CF-Container-Target-Port': 'not-a-number',
        },
      })
    );
    expect(invalidPortSpoof.headers.get('cf-container-target-port')).toBeNull();
  });

  it('evaluates shouldKeepContainerAlive truth table accurately', () => {
    expect(shouldKeepContainerAlive({ ok: true, totalClients: 1, rooms: 0 })).toBe(true);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: 0, rooms: 1 })).toBe(true);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: 6, rooms: 2 })).toBe(true);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: 0, rooms: 0 })).toBe(false);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: -1, rooms: 0 })).toBe(false);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: Number.NaN, rooms: 0 })).toBe(false);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: Number.POSITIVE_INFINITY, rooms: 0 })).toBe(false);
    expect(shouldKeepContainerAlive({ ok: true, totalClients: '3', rooms: '1' })).toBe(false);
    expect(shouldKeepContainerAlive({})).toBe(false);
    expect(shouldKeepContainerAlive(null)).toBe(false);
    expect(shouldKeepContainerAlive(undefined)).toBe(false);
    expect(shouldKeepContainerAlive('healthy')).toBe(false);
  });

  it('merges optional Worker env vars and TURN secrets cleanly without mutating defaults', () => {
    const defaults = buildContainerEnvVars();
    expect(defaults).toEqual(DEFAULT_CONTAINER_ENV_VARS);
    expect(defaults.PORT).toBe('8080');
    expect(defaults.TRUST_PROXY).toBe('true');
    expect(defaults.ALLOWED_ORIGINS).toBe('https://starcrest.wrnu.dev');

    const withSecrets = buildContainerEnvVars({
      TURN_URL: ' turns:turn.wrnu.dev:5349 ',
      TURN_USERNAME: 'starcrest',
      TURN_CREDENTIAL: 'secret-token',
      CF_TURN_KEY_ID: ' cf-key-999 ',
      CF_TURN_API_TOKEN: ' cf-secret-token ',
      CF_TURN_TTL_SEC: ' 1800 ',
      ALLOWED_ORIGINS: 'https://starcrest.wrnu.dev',
      MAX_ROOMS: '16',
      EMPTY_BLANK: '   ',
      UNLISTED_BINDING: 'ignored',
    });
    expect(withSecrets.TURN_URL).toBe('turns:turn.wrnu.dev:5349');
    expect(withSecrets.TURN_USERNAME).toBe('starcrest');
    expect(withSecrets.TURN_CREDENTIAL).toBe('secret-token');
    expect(withSecrets.CF_TURN_KEY_ID).toBe('cf-key-999');
    expect(withSecrets.CF_TURN_API_TOKEN).toBe('cf-secret-token');
    expect(withSecrets.CF_TURN_TTL_SEC).toBe('1800');
    expect(withSecrets.MAX_ROOMS).toBe('16');
    expect(withSecrets.UNLISTED_BINDING).toBeUndefined();
    expect(DEFAULT_CONTAINER_ENV_VARS.TURN_URL).toBeUndefined();
  });
});

describe('Cloudflare Worker runtime contract (StarcrestServerContainer & fetch)', () => {
  it('routes backend paths to singleton global-hub container and static paths to ASSETS, and enforces onActivityExpired keep-alive', async () => {
    const superExpiredCalls: number[] = [];
    const renewCalls: number[] = [];
    const healthProbeRequests: Request[] = [];
    let mockHealthResponse: () => Promise<Response> = async () =>
      new Response(JSON.stringify({ ok: true, totalClients: 2, rooms: 1 }), { status: 200 });

    class MockContainerBase<Env = unknown> {
      defaultPort?: number;
      sleepAfter: string | number = '10m';
      enableInternet = true;
      pingEndpoint = 'ping';
      envVars: Record<string, string> = {};
      ctx: unknown;
      env: Env;

      constructor(ctx: unknown, env: Env) {
        this.ctx = ctx;
        this.env = env;
      }

      async containerFetch(req: Request, _port?: number): Promise<Response> {
        healthProbeRequests.push(req);
        return mockHealthResponse();
      }

      renewActivityTimeout(): void {
        renewCalls.push(1);
      }

      async onActivityExpired(): Promise<void> {
        superExpiredCalls.push(1);
      }
    }

    vi.resetModules();
    vi.doMock('@cloudflare/containers', () => ({
      Container: MockContainerBase,
      getContainer: (
        binding: { idFromName(name: string): string; get(id: string): unknown },
        name: string
      ) => binding.get(binding.idFromName(name)),
    }));

    try {
      const workerPath = '../../../cloudflare/worker.ts';
      const workerMod = (await import(/* @vite-ignore */ workerPath)) as {
        StarcrestServerContainer: new (ctx: unknown, env: unknown) => {
          defaultPort: number;
          sleepAfter: string;
          enableInternet: boolean;
          envVars: Record<string, string>;
          onActivityExpired(): Promise<void>;
        };
        default: {
          fetch(req: Request, env: unknown): Promise<Response>;
        };
      };

      const instance = new workerMod.StarcrestServerContainer({}, {
        TURN_URL: 'turns:turn.example.com:5349',
      });
      expect(instance.defaultPort).toBe(8080);
      expect(instance.sleepAfter).toBe('15m');
      expect(instance.enableInternet).toBe(true);
      expect(instance.envVars.ALLOWED_ORIGINS).toBe('https://starcrest.wrnu.dev');
      expect(instance.envVars.TURN_URL).toBe('turns:turn.example.com:5349');

      // Active match -> renews timeout and does NOT stop
      await instance.onActivityExpired();
      expect(renewCalls.length).toBe(1);
      expect(superExpiredCalls.length).toBe(0);
      expect(healthProbeRequests[0]?.signal).toBeInstanceOf(AbortSignal);

      // Empty server -> proceeds to super.onActivityExpired() (clean sleep)
      mockHealthResponse = async () =>
        new Response(JSON.stringify({ ok: true, totalClients: 0, rooms: 0 }), { status: 200 });
      await instance.onActivityExpired();
      expect(renewCalls.length).toBe(1);
      expect(superExpiredCalls.length).toBe(1);

      // Non-OK health response -> cancels body stream and sleeps cleanly
      let bodyCancelled = false;
      mockHealthResponse = async () => {
        const res = new Response('service unavailable', { status: 503 });
        const origCancel = res.body!.cancel.bind(res.body);
        res.body!.cancel = async () => {
          bodyCancelled = true;
          return origCancel();
        };
        return res;
      };
      await instance.onActivityExpired();
      expect(bodyCancelled).toBe(true);
      expect(superExpiredCalls.length).toBe(2);

      // Worker fetch routing
      const containerRequests: { name: string; req: Request }[] = [];
      const assetRequests: Request[] = [];
      const mockEnv = {
        STARCREST_SERVER: {
          idFromName: (name: string) => `id:${name}`,
          get: (id: string) => ({
            fetch: async (req: Request) => {
              containerRequests.push({ name: id, req });
              return new Response('container-ok', { status: 200 });
            },
          }),
        },
        ASSETS: {
          fetch: async (req: Request) => {
            assetRequests.push(req);
            return new Response('asset-ok', { status: 200 });
          },
        },
      };

      const apiRes = await workerMod.default.fetch(
        new Request('https://starcrest.wrnu.dev/api/rooms', {
          headers: {
            'X-Forwarded-For': '9.9.9.9',
            'CF-Connecting-IP': '203.0.113.88',
            'cf-container-target-port': '9999',
          },
        }),
        mockEnv
      );
      expect(await apiRes.text()).toBe('container-ok');
      expect(containerRequests.length).toBe(1);
      expect(containerRequests[0].name).toBe(`id:${SINGLETON_CONTAINER_NAME}`);
      expect(containerRequests[0].req.headers.get('x-forwarded-for')).toBe('203.0.113.88');
      expect(containerRequests[0].req.headers.get('cf-container-target-port')).toBeNull();
      expect(assetRequests.length).toBe(0);

      const unknownApiRes = await workerMod.default.fetch(
        new Request('https://starcrest.wrnu.dev/api/unknown'),
        mockEnv
      );
      expect(unknownApiRes.status).toBe(404);
      expect(unknownApiRes.headers.get('content-type')).toContain('application/json');
      expect(await unknownApiRes.json()).toEqual({ error: 'Not found' });
      expect(containerRequests.length).toBe(1);
      expect(assetRequests.length).toBe(0);

      const lbRes = await workerMod.default.fetch(
        new Request('https://starcrest.wrnu.dev/api/leaderboards/time-trial?map=mistfall_valley'),
        mockEnv
      );
      expect(lbRes.status).toBe(503);
      expect(containerRequests.length).toBe(1);
      expect(assetRequests.length).toBe(0);

      const staticRes = await workerMod.default.fetch(
        new Request('https://starcrest.wrnu.dev/assets/main.js'),
        mockEnv
      );
      expect(await staticRes.text()).toBe('asset-ok');
      expect(assetRequests.length).toBe(1);
      expect(containerRequests.length).toBe(1);
    } finally {
      vi.doUnmock('@cloudflare/containers');
    }
  });

  it('routes /api/leaderboards/* directly at the Worker edge without waking StarcrestServerContainer (STARCREST-168)', () => {
    const allowed = [
      '/api/leaderboards/time-trial',
      '/api/leaderboards/time-trial/ghost',
      '/api/leaderboards/career',
      '/api/leaderboards/stats',
      '/api/leaderboards/me',
    ];
    expect(LEADERBOARD_PATHS.size).toBe(5);
    for (const p of allowed) {
      expect(isLeaderboardPath(p)).toBe(true);
      expect(isBackendPath(p)).toBe(false);
    }
    expect(isLeaderboardPath('/api/leaderboards/unknown')).toBe(false);
    expect(isLeaderboardPath('/api/rooms')).toBe(false);
  });
});

describe('Cloudflare deployment config & header parity (v18.4)', () => {
  it('public/_headers matches SECURITY_HEADERS in server/src/index.ts character-for-character', () => {
    const headersPath = path.join(REPO_ROOT, 'public', '_headers');
    const raw = fs.readFileSync(headersPath, 'utf8');
    const parsed = parseCloudflareHeadersFile(raw);

    const globalBlock = parsed.get('/*');
    expect(globalBlock).toBeDefined();

    for (const [headerName, expectedValue] of Object.entries(SECURITY_HEADERS)) {
      expect(globalBlock![headerName]).toBe(expectedValue);
    }
    expect(globalBlock!['Permissions-Policy']).toBe(
      'camera=(), microphone=(self), geolocation=()'
    );

    // Caching rules
    expect(parsed.get('/')?.['Cache-Control']).toBe('no-cache');
    expect(parsed.get('/index.html')?.['Cache-Control']).toBe('no-cache');
    expect(parsed.get('/assets/*')?.['Cache-Control']).toBe('public, max-age=31536000, immutable');
    for (const dir of ['/models/*', '/textures/*', '/env/*', '/decoders/*', '/audio/*']) {
      expect(parsed.get(dir)?.['Cache-Control']).toBe('public, max-age=86400');
    }
  });

  it('wrangler.jsonc enforces singleton container, custom domain, run_worker_first, and zero hardcoded account_id', () => {
    const wranglerPath = path.join(REPO_ROOT, 'wrangler.jsonc');
    const raw = fs.readFileSync(wranglerPath, 'utf8');
    const cfg = JSON.parse(stripJsoncComments(raw)) as Record<string, unknown>;

    expect(cfg.name).toBe('starcrest');
    expect(cfg.main).toBe('cloudflare/worker.ts');
    expect(cfg.workers_dev).toBe(false);
    expect(cfg.account_id).toBeUndefined();

    const routes = cfg.routes as Array<{ pattern: string; custom_domain?: boolean }>;
    expect(routes).toEqual([{ pattern: 'starcrest.wrnu.dev', custom_domain: true }]);

    const assets = cfg.assets as {
      directory: string;
      binding: string;
      not_found_handling: string;
      run_worker_first: string[];
    };
    expect(assets.directory).toBe('./dist');
    expect(assets.binding).toBe('ASSETS');
    expect(assets.not_found_handling).toBe('single-page-application');
    expect(assets.run_worker_first).toEqual(['/ws', '/api/*', '/health', '/ready']);

    const containers = cfg.containers as Array<{
      class_name: string;
      image: string;
      instance_type: string;
      max_instances: number;
    }>;
    expect(containers).toHaveLength(1);
    expect(containers[0]).toMatchObject({
      class_name: 'StarcrestServerContainer',
      image: './Dockerfile.cf',
      instance_type: 'standard-1',
      max_instances: 1,
    });

    const durableObjects = cfg.durable_objects as {
      bindings: Array<{ name: string; class_name: string }>;
    };
    expect(durableObjects.bindings).toEqual([
      { name: 'STARCREST_SERVER', class_name: 'StarcrestServerContainer' },
    ]);

    const migrations = cfg.migrations as Array<{ tag: string; new_sqlite_classes: string[] }>;
    expect(migrations).toEqual([
      { tag: 'v1', new_sqlite_classes: ['StarcrestServerContainer'] },
    ]);

    const d1 = cfg.d1_databases as Array<{
      binding: string;
      database_name: string;
      database_id: string;
      migrations_dir: string;
    }>;
    expect(d1).toHaveLength(1);
    expect(d1[0]).toMatchObject({
      binding: 'STARCREST_DB',
      database_name: 'starcrest-db',
      migrations_dir: 'cloudflare/migrations',
    });
    expect(d1[0].database_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
