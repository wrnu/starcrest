import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { VoiceIceServerConfig } from '../../src/game/types';
import {
  decodeClientInput,
  parseClientControlMessage,
  PROTOCOL_VERSION,
  sanitizeCallsign,
  sanitizeRoomCode,
  type ServerControlMessage,
} from '../../src/net/protocol';
import type { MatchRoom, RoomClientSocket } from './room';
import { RoomManager } from './roomManager';
import { LEADERBOARD_LIMITS } from '../../src/net/leaderboard';
import { LeaderboardStore } from './leaderboardStore';
import { MAX_TELEMETRY_BODY_BYTES, TelemetryStore } from './telemetryStore';
import {
  DEFAULT_VOICE_ICE_SERVERS,
  hasTurnRelayServer,
  resolveVoiceIceServers,
  sanitizeIceServerEntry,
  VoiceIceResolver,
} from './turnRelay';

export {
  DEFAULT_VOICE_ICE_SERVERS,
  hasTurnRelayServer,
  resolveVoiceIceServers,
  sanitizeIceServerEntry,
  VoiceIceResolver,
  LeaderboardStore,
};

const HEARTBEAT_MS = 15_000;
const MAX_WS_PAYLOAD_BYTES = 32 * 1024;
const ROOM_CREATE_COOLDOWN_MS = 3_000;
const ADMIN_OP_COOLDOWN_MS = 400;
const ADMIN_CHECK_COOLDOWN_MS = 250;
const DEFAULT_MAX_TOTAL_CLIENTS = 256;
const DEFAULT_MAX_WS_PER_IP = 16;
const ROOM_PREVIEW_PATH_RE = /^\/api\/rooms\/([A-Za-z0-9]{4})$/;
const ROOM_PREVIEW_RATE_WINDOW_MS = 60_000;
const ROOM_PREVIEW_RATE_MAX = 60;
const VOICE_ICE_RATE_WINDOW_MS = 60_000;
const VOICE_ICE_RATE_MAX = 12;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.hdr': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.webmanifest',
  '.svg',
  '.wasm',
  '.hdr',
  '.glb',
  '.ktx2',
  '.txt',
]);

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  // Note: Three.js r172 basis_transcoder.js Emscripten embind blob workers require 'unsafe-eval' + blob:,
  // and GLTFLoader embedded KTX2 textures fetch object URLs via connect-src blob:/data:.
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss: blob: data:; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
};

interface ClientSession extends RoomClientSocket {
  ws: WebSocket;
  clientIp: string;
  isAlive: boolean;
  lastPingSentMs: number;
  lastRoomCreateMs: number;
  lastAdminOpMs: number;
  lastAdminCheckMs: number;
  lastVoicePersonaMs: number;
  room: MatchRoom | null;
}

export interface StarcrestServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
  maxRooms?: number;
  maxTotalClients?: number;
  maxWsPerIp?: number;
  allowedOrigins?: string[];
  trustProxy?: boolean | number;
  roomCreateCooldownMs?: number;
  telemetryFilePath?: string;
  disableTelemetry?: boolean;
  iceServers?: VoiceIceServerConfig[];
  voiceIceResolver?: VoiceIceResolver;
  roomPreviewRateMax?: number;
  voiceIceRateMax?: number;
  leaderboardFilePath?: string | null;
  leaderboardReadRateMax?: number;
  leaderboardWriteRateMax?: number;
}

class SlidingWindowRateLimiter {
  private readonly hitsByIp = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxHits: number;

  constructor(windowMs: number, maxHits: number) {
    this.windowMs = windowMs;
    this.maxHits = maxHits;
  }

  allow(ip: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const prev = this.hitsByIp.get(ip);
    const active = prev ? prev.filter((t) => t > cutoff) : [];
    if (active.length >= this.maxHits) {
      this.hitsByIp.set(ip, active);
      return false;
    }
    active.push(nowMs);
    this.hitsByIp.set(ip, active);
    if (this.hitsByIp.size > 4096) {
      for (const [k, list] of this.hitsByIp) {
        const kept = list.filter((t) => t > cutoff);
        if (kept.length === 0) this.hitsByIp.delete(k);
        else this.hitsByIp.set(k, kept);
      }
    }
    return true;
  }
}

export interface StarcrestServerHandle {
  readonly server: http.Server;
  readonly wss: WebSocketServer;
  readonly rooms: RoomManager;
  readonly telemetry: TelemetryStore;
  readonly leaderboards: LeaderboardStore;
  readonly port: number;
  beginDrain(): void;
  close(): Promise<void>;
}

function resolveTrustProxyHops(trustProxy: boolean | number): number {
  if (typeof trustProxy === 'number') {
    return Number.isFinite(trustProxy) && trustProxy > 0 ? Math.floor(trustProxy) : 0;
  }
  return trustProxy ? 1 : 0;
}

function parseTrustProxyEnv(raw?: string): number {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'false' || s === '0') return 0;
  if (s === 'true') return 1;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function getClientIp(req: http.IncomingMessage, trustProxy: boolean | number): string {
  const hops = resolveTrustProxyHops(trustProxy);
  if (hops > 0) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff.join(',') : xff;
    if (typeof raw === 'string' && raw.trim().length > 0) {
      const parts = raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        return parts[Math.max(0, parts.length - hops)];
      }
    }
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

function parseAllowedOrigins(explicit?: string[]): Set<string> | null {
  const list =
    explicit ??
    (process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : []);
  if (list.length === 0) return null;
  return new Set(list.map((o) => o.toLowerCase()));
}

function negotiateEncoding(req: http.IncomingMessage): 'br' | 'gzip' | null {
  const header = req.headers['accept-encoding'];
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  if (!raw) return null;
  let brQ = 0;
  let gzipQ = 0;
  for (const part of raw.toLowerCase().split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [tokenRaw, ...params] = trimmed.split(';');
    const token = tokenRaw.trim();
    if (token !== 'br' && token !== 'gzip') continue;
    let q = 1;
    for (const p of params) {
      const [k, v] = p.split('=');
      if (k && k.trim() === 'q' && v !== undefined) {
        const parsed = Number(v.trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (q <= 0) continue;
    if (token === 'br') brQ = Math.max(brQ, q);
    if (token === 'gzip') gzipQ = Math.max(gzipQ, q);
  }
  if (brQ > 0 && brQ >= gzipQ) return 'br';
  if (gzipQ > 0) return 'gzip';
  return null;
}

function sendJsonResponse(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const encoding = negotiateEncoding(req);
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...extraHeaders,
  };

  if (encoding === 'br') {
    const compressed = zlib.brotliCompressSync(jsonBuf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
    headers['Content-Encoding'] = 'br';
    res.writeHead(status, headers);
    res.end(compressed);
    return;
  }
  if (encoding === 'gzip') {
    const compressed = zlib.gzipSync(jsonBuf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(status, headers);
    res.end(compressed);
    return;
  }
  res.writeHead(status, headers);
  res.end(jsonBuf);
}

function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const raw = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch;
  const parts = raw.split(',').map((s) => s.trim());
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '*' || parts[i] === etag || parts[i] === etag.replace(/^W\//, '')) {
      return true;
    }
  }
  return false;
}

function getCacheControlForRel(rel: string): string {
  if (rel.startsWith('assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  if (
    rel.startsWith('models/') ||
    rel.startsWith('textures/') ||
    rel.startsWith('env/') ||
    rel.startsWith('decoders/') ||
    rel.startsWith('audio/')
  ) {
    return 'public, max-age=86400';
  }
  return 'no-cache';
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data);
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  }
  return new Uint8Array(data);
}

function sendJsonSafe(ws: WebSocket, msg: ServerControlMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function resolveDistDir(explicit?: string): string | null {
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [path.resolve(process.cwd(), 'dist')];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export function createStarcrestServer(
  options: StarcrestServerOptions = {}
): Promise<StarcrestServerHandle> {
  const startedAtMs = Date.now();
  const telemetry = new TelemetryStore(options.telemetryFilePath, options.disableTelemetry);
  const rooms = new RoomManager(options.maxRooms, telemetry);
  const roomCreateCooldownMs = options.roomCreateCooldownMs ?? ROOM_CREATE_COOLDOWN_MS;
  const distDir = resolveDistDir(options.distDir);
  const trustProxy = options.trustProxy ?? parseTrustProxyEnv(process.env.TRUST_PROXY);
  const maxTotalClients =
    options.maxTotalClients ??
    parsePositiveIntEnv('MAX_TOTAL_CLIENTS', DEFAULT_MAX_TOTAL_CLIENTS);
  const maxWsPerIp =
    options.maxWsPerIp ?? parsePositiveIntEnv('MAX_WS_PER_IP', DEFAULT_MAX_WS_PER_IP);
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins);
  const voiceIceResolver =
    options.voiceIceResolver ??
    new VoiceIceResolver({
      env: process.env,
      explicitIceServers: options.iceServers,
    });
  const roomPreviewLimiter = new SlidingWindowRateLimiter(
    ROOM_PREVIEW_RATE_WINDOW_MS,
    options.roomPreviewRateMax ?? ROOM_PREVIEW_RATE_MAX
  );
  const voiceIceLimiter = new SlidingWindowRateLimiter(
    VOICE_ICE_RATE_WINDOW_MS,
    options.voiceIceRateMax ?? VOICE_ICE_RATE_MAX
  );
  const defaultLeaderboardDir =
    process.env.TELEMETRY_DIR || process.env.STARCREST_TELEMETRY_DIR || 'data';
  const resolvedLeaderboardPath =
    options.leaderboardFilePath !== undefined
      ? options.leaderboardFilePath
      : path.resolve(defaultLeaderboardDir, 'leaderboards.json');
  const leaderboards = new LeaderboardStore(resolvedLeaderboardPath);
  const leaderboardReadLimiter = new SlidingWindowRateLimiter(
    LEADERBOARD_LIMITS.readRateWindowMs,
    options.leaderboardReadRateMax ?? LEADERBOARD_LIMITS.readRateMax
  );
  const leaderboardWriteLimiter = new SlidingWindowRateLimiter(
    LEADERBOARD_LIMITS.writeRateWindowMs,
    options.leaderboardWriteRateMax ?? LEADERBOARD_LIMITS.writeRateMax
  );

  const readJsonBodyWithLimit = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    maxBytes: number,
    onParsed: (body: unknown) => void
  ): void => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        sendJsonResponse(req, res, 413, {
          error: `Payload exceeds ${maxBytes} byte limit.`,
        });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendJsonResponse(req, res, 400, { error: 'Invalid JSON payload.' });
        return;
      }
      onParsed(parsed);
    });
    req.on('error', () => {
      if (!res.headersSent) {
        sendJsonResponse(req, res, 400, { error: 'Request stream error.' });
      }
    });
  };

  let nextClientNum = 1;
  let shuttingDown = false;
  const sessions = new Set<ClientSession>();
  const wsCountByIp = new Map<string, number>();

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0] || '/';

    if (method === 'GET' && urlPath === '/health') {
      const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
      sendJsonResponse(req, res, 200, {
        ok: !shuttingDown,
        shuttingDown,
        protocolVersion: PROTOCOL_VERSION,
        rooms: rooms.getRoomCount(),
        maxRooms: rooms.getMaxRooms(),
        players: rooms.getTotalHumans(),
        totalClients: sessions.size,
        voiceTurnConfigured: voiceIceResolver.isTurnConfigured(),
        uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
        memoryRssMb: rssMb,
      });
      return;
    }

    if (method === 'GET' && urlPath === '/ready') {
      if (shuttingDown) {
        sendJsonResponse(req, res, 503, { ready: false, reason: 'shutting_down' });
      } else {
        sendJsonResponse(req, res, 200, { ready: true });
      }
      return;
    }

    if (method === 'GET' && urlPath === '/api/rooms') {
      const stats = rooms.getPublicSummaryStats();
      sendJsonResponse(req, res, 200, {
        rooms: rooms.listPublicRooms(),
        totalHumans: rooms.getTotalHumans(),
        totalRooms: rooms.getRoomCount(),
        onlinePlayers: stats.onlinePlayers,
        activePublicRooms: stats.activePublicRooms,
      });
      return;
    }

    if (method === 'GET') {
      const roomMatch = ROOM_PREVIEW_PATH_RE.exec(urlPath);
      if (roomMatch) {
        const ip = getClientIp(req, trustProxy);
        if (!roomPreviewLimiter.allow(ip)) {
          sendJsonResponse(req, res, 429, { error: 'Too many room lookups.' });
          return;
        }
        const code = sanitizeRoomCode(roomMatch[1]);
        const target = code.length === 4 ? rooms.getRoom(code) : undefined;
        if (!target) {
          sendJsonResponse(req, res, 404, { error: 'Room not found or expired.' });
          return;
        }
        sendJsonResponse(req, res, 200, { room: target.getSummary() });
        return;
      }
    }

    if (method === 'GET' && urlPath === '/api/voice/ice') {
      if (allowedOrigins) {
        const originHeader =
          typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
        if (originHeader && !allowedOrigins.has(originHeader)) {
          sendJsonResponse(req, res, 403, { error: 'Forbidden origin.' });
          return;
        }
      }
      const ip = getClientIp(req, trustProxy);
      if (!voiceIceLimiter.allow(ip)) {
        sendJsonResponse(req, res, 429, { error: 'Rate limit exceeded' });
        return;
      }
      void voiceIceResolver
        .resolve()
        .then((resolved) => {
          if (res.writableEnded) return;
          sendJsonResponse(req, res, 200, {
            iceServers: resolved.iceServers,
            relayEnabled: resolved.relayEnabled,
            provider: resolved.provider,
            ttlSec: resolved.ttlSec,
          });
        })
        .catch(() => {
          if (res.writableEnded) return;
          sendJsonResponse(req, res, 500, { error: 'Unable to resolve ICE servers.' });
        });
      return;
    }

    if (urlPath.startsWith('/api/leaderboards/')) {
      const parsedUrl = new URL(rawUrl, 'http://localhost');
      const ip = getClientIp(req, trustProxy);

      if (method === 'GET') {
        if (!leaderboardReadLimiter.allow(ip)) {
          sendJsonResponse(req, res, 429, { error: 'Leaderboard rate limit exceeded.' });
          return;
        }
        if (urlPath === '/api/leaderboards/time-trial') {
          const result = leaderboards.getTimeTrialLeaderboard(
            parsedUrl.searchParams.get('map'),
            parsedUrl.searchParams.get('limit')
          );
          if (!result.ok) {
            sendJsonResponse(req, res, result.status, { error: result.error });
          } else {
            sendJsonResponse(req, res, 200, result.data);
          }
          return;
        }
        if (urlPath === '/api/leaderboards/time-trial/ghost') {
          const result = leaderboards.getTimeTrialGhost(
            parsedUrl.searchParams.get('map'),
            parsedUrl.searchParams.get('playerId')
          );
          if (!result.ok) {
            sendJsonResponse(req, res, result.status, { error: result.error });
          } else {
            sendJsonResponse(req, res, 200, result.data);
          }
          return;
        }
        if (urlPath === '/api/leaderboards/career') {
          const result = leaderboards.getCareerLeaderboard(
            parsedUrl.searchParams.get('sort'),
            parsedUrl.searchParams.get('limit')
          );
          if (!result.ok) {
            sendJsonResponse(req, res, result.status, { error: result.error });
          } else {
            sendJsonResponse(req, res, 200, result.data);
          }
          return;
        }
        if (urlPath === '/api/leaderboards/me') {
          const result = leaderboards.getMyProfile(parsedUrl.searchParams.get('playerId'));
          if (!result.ok) {
            sendJsonResponse(req, res, result.status, { error: result.error });
          } else {
            sendJsonResponse(req, res, 200, result.data);
          }
          return;
        }
        sendJsonResponse(req, res, 404, { error: 'Not found' });
        return;
      }

      if (method === 'POST') {
        if (allowedOrigins) {
          const originHeader =
            typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
          if (originHeader && !allowedOrigins.has(originHeader)) {
            sendJsonResponse(req, res, 403, { error: 'Forbidden origin.' });
            return;
          }
        }
        if (!leaderboardWriteLimiter.allow(ip)) {
          sendJsonResponse(req, res, 429, { error: 'Leaderboard submission rate limit exceeded.' });
          return;
        }
        if (urlPath === '/api/leaderboards/time-trial') {
          readJsonBodyWithLimit(req, res, LEADERBOARD_LIMITS.maxTimeTrialBodyBytes, (body) => {
            void leaderboards
              .submitTimeTrial(body)
              .then((result) => {
                if (!result.ok) {
                  sendJsonResponse(req, res, result.status, { error: result.error });
                } else {
                  sendJsonResponse(req, res, 200, result.data);
                }
              })
              .catch(() => {
                sendJsonResponse(req, res, 500, { error: 'Leaderboard storage error.' });
              });
          });
          return;
        }
        if (urlPath === '/api/leaderboards/stats') {
          readJsonBodyWithLimit(req, res, LEADERBOARD_LIMITS.maxStatsBodyBytes, (body) => {
            void leaderboards
              .submitCareerStats(body)
              .then((result) => {
                if (!result.ok) {
                  sendJsonResponse(req, res, result.status, { error: result.error });
                } else {
                  sendJsonResponse(req, res, 200, result.data);
                }
              })
              .catch(() => {
                sendJsonResponse(req, res, 500, { error: 'Leaderboard storage error.' });
              });
          });
          return;
        }
        sendJsonResponse(req, res, 404, { error: 'Not found' });
        return;
      }

      sendJsonResponse(req, res, 405, { error: 'Method not allowed.' });
      return;
    }

    if (method === 'GET' && urlPath === '/api/telemetry/summary') {
      const ip = getClientIp(req, trustProxy);
      if (!telemetry.checkSummaryRateLimit(ip)) {
        sendJsonResponse(req, res, 429, {
          ok: false,
          error: 'Telemetry summary rate limit exceeded.',
        });
        return;
      }
      sendJsonResponse(req, res, 200, telemetry.getSummary());
      return;
    }

    if (method === 'POST' && urlPath === '/api/telemetry') {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let aborted = false;
      req.on('data', (chunk: Buffer) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_TELEMETRY_BODY_BYTES) {
          aborted = true;
          sendJsonResponse(req, res, 413, {
            ok: false,
            error: 'Telemetry payload exceeds 64 KiB limit.',
          });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const ip = getClientIp(req, trustProxy);
        const result = telemetry.ingestClientJson(rawBody, ip);
        if (!result.ok) {
          sendJsonResponse(req, res, result.status, { ok: false, error: result.error });
          return;
        }
        sendJsonResponse(req, res, 200, { ok: true, id: result.id });
      });
      req.on('error', () => {
        if (!res.headersSent) {
          sendJsonResponse(req, res, 400, { ok: false, error: 'Request stream error.' });
        }
      });
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && distDir) {
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(urlPath);
      } catch {
        res.writeHead(400, SECURITY_HEADERS);
        res.end('Bad Request');
        return;
      }

      const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      let targetPath = path.resolve(distDir, rel);

      // Guard against directory traversal
      if (!targetPath.startsWith(distDir + path.sep) && targetPath !== distDir) {
        res.writeHead(403, SECURITY_HEADERS);
        res.end('Forbidden');
        return;
      }

      let stat: fs.Stats | null = null;
      try {
        stat = fs.statSync(targetPath);
      } catch {
        stat = null;
      }

      if (!stat || stat.isDirectory()) {
        // SPA fallback for client routes (e.g. /?room=K7MP) when request has no file extension
        if (!path.extname(rel)) {
          targetPath = path.join(distDir, 'index.html');
          try {
            stat = fs.statSync(targetPath);
          } catch {
            stat = null;
          }
        }
      }

      if (!stat || stat.isDirectory()) {
        res.writeHead(404, SECURITY_HEADERS);
        res.end('Not Found');
        return;
      }

      const effectiveRel = path.relative(distDir, targetPath).replace(/\\/g, '/');
      const ext = path.extname(targetPath).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const cacheControl = getCacheControlForRel(effectiveRel);
      const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
      const compressible = COMPRESSIBLE_EXTS.has(ext);
      const encoding = compressible ? negotiateEncoding(req) : null;

      if (etagMatches(req.headers['if-none-match'], etag)) {
        const headers304: Record<string, string> = {
          ...SECURITY_HEADERS,
          ETag: etag,
          'Cache-Control': cacheControl,
        };
        if (compressible) headers304.Vary = 'Accept-Encoding';
        res.writeHead(304, headers304);
        res.end();
        return;
      }

      const respHeaders: Record<string, string> = {
        ...SECURITY_HEADERS,
        'Content-Type': mime,
        'Cache-Control': cacheControl,
        ETag: etag,
      };
      if (compressible) {
        respHeaders.Vary = 'Accept-Encoding';
      }
      if (encoding) {
        respHeaders['Content-Encoding'] = encoding;
      } else {
        respHeaders['Content-Length'] = String(stat.size);
      }

      res.writeHead(200, respHeaders);
      if (method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(targetPath);
      const onPipelineDone = (err: NodeJS.ErrnoException | null): void => {
        if (err && !res.headersSent) {
          res.writeHead(500, SECURITY_HEADERS);
          res.end();
        }
      };

      if (encoding === 'br') {
        const br = zlib.createBrotliCompress({
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
        });
        pipeline(stream, br, res, onPipelineDone);
      } else if (encoding === 'gzip') {
        const gz = zlib.createGzip({ level: 6 });
        pipeline(stream, gz, res, onPipelineDone);
      } else {
        pipeline(stream, res, onPipelineDone);
      }
      return;
    }

    sendJsonResponse(req, res, 404, { error: 'Not Found' });
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0];
    if (urlPath !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (shuttingDown || sessions.size >= maxTotalClients) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (allowedOrigins) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
      if (!origin || !allowedOrigins.has(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const clientIp = getClientIp(req, trustProxy);
    const activeForIp = wsCountByIp.get(clientIp) ?? 0;
    if (activeForIp >= maxWsPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const clientId = `c${nextClientNum++}`;
    const clientIp = getClientIp(req, trustProxy);
    wsCountByIp.set(clientIp, (wsCountByIp.get(clientIp) ?? 0) + 1);

    const session: ClientSession = {
      ws,
      clientId,
      clientIp,
      callsign: 'Pilot',
      voicePersona: undefined,
      lastVoicePersonaMs: 0,
      pingMs: 0,
      isAlive: true,
      lastPingSentMs: 0,
      lastRoomCreateMs: 0,
      lastAdminOpMs: 0,
      lastAdminCheckMs: 0,
      room: null,
      sendBinary(data: Uint8Array) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: true });
        }
      },
      sendJson(msg: ServerControlMessage) {
        sendJsonSafe(ws, msg);
      },
    };
    sessions.add(session);

    const leaveCurrentRoom = (): void => {
      if (session.room) {
        session.room.removeClient(session.clientId);
        session.room = null;
      }
    };

    let cleanedUp = false;
    const cleanupSession = (): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      leaveCurrentRoom();
      sessions.delete(session);
      const nextCount = (wsCountByIp.get(clientIp) ?? 1) - 1;
      if (nextCount <= 0) {
        wsCountByIp.delete(clientIp);
      } else {
        wsCountByIp.set(clientIp, nextCount);
      }
    };

    ws.on('pong', () => {
      session.isAlive = true;
      if (session.lastPingSentMs > 0) {
        const sample = Math.max(0, Math.min(500, Date.now() - session.lastPingSentMs));
        session.pingMs =
          session.pingMs === 0 ? sample : Math.round(session.pingMs * 0.7 + sample * 0.3);
        session.lastPingSentMs = 0;
      }
    });

    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) {
        session.lastPingSentMs = Date.now();
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, 300);

    ws.on('message', (data: RawData, isBinary: boolean) => {
      session.isAlive = true;

      if (isBinary) {
        if (!session.room) return;
        const bytes = rawDataToUint8Array(data);
        const cmds = decodeClientInput(bytes);
        if (!cmds) return;
        session.room.handleClientInputs(session.clientId, cmds);
        return;
      }

      const raw = data.toString('utf8');
      const msg = parseClientControlMessage(raw);
      if (!msg) {
        session.sendJson({
          type: 'error',
          code: 'BAD_MESSAGE',
          message: 'Malformed control message.',
        });
        return;
      }

      switch (msg.type) {
        case 'hello': {
          if (msg.protocolVersion !== PROTOCOL_VERSION) {
            session.sendJson({
              type: 'error',
              code: 'VERSION_MISMATCH',
              message: `Protocol version ${msg.protocolVersion} unsupported (expected ${PROTOCOL_VERSION}).`,
            });
            return;
          }
          session.callsign = sanitizeCallsign(msg.callsign);
          if (msg.voicePersona) {
            session.voicePersona = msg.voicePersona;
            if (session.room) {
              session.room.setClientVoicePersona(session.clientId, msg.voicePersona);
            }
          }
          const sendWelcome = (iceServers: VoiceIceServerConfig[]): void => {
            if (ws.readyState !== WebSocket.OPEN) return;
            session.sendJson({
              type: 'welcome',
              protocolVersion: PROTOCOL_VERSION,
              clientId: session.clientId,
              serverTimeMs: Date.now(),
              iceServers,
            });
          };
          const fastIce = voiceIceResolver.resolveFast();
          if (fastIce instanceof Promise) {
            void fastIce.then((resolved) => sendWelcome(resolved.iceServers));
          } else {
            sendWelcome(fastIce.iceServers);
          }
          break;
        }
        case 'room_list': {
          session.sendJson({
            type: 'room_list',
            rooms: rooms.listPublicRooms(),
          });
          break;
        }
        case 'room_create': {
          const nowMs = Date.now();
          if (
            roomCreateCooldownMs > 0 &&
            session.lastRoomCreateMs > 0 &&
            nowMs - session.lastRoomCreateMs < roomCreateCooldownMs
          ) {
            session.sendJson({
              type: 'error',
              code: 'RATE_LIMITED',
              message: 'Please wait a few seconds before creating another room.',
            });
            return;
          }
          const created = rooms.createRoom({
            name: msg.name,
            privacy: msg.privacy,
            botBackfill: msg.botBackfill,
            persistent: true,
            creatorIp: session.clientIp,
            mapId: msg.mapId,
            mapRotation: msg.mapRotation,
            mapPool: msg.mapPool,
            mode: msg.mode,
            teamSize: msg.teamSize,
            botDifficulty: msg.botDifficulty,
            scoreLimit: msg.scoreLimit,
            timeLimitSec: msg.timeLimitSec,
            friendlyFire: msg.friendlyFire,
          });
          if (!created.ok) {
            session.sendJson({
              type: 'error',
              code: created.code,
              message: created.message,
            });
            return;
          }
          session.lastRoomCreateMs = nowMs;
          leaveCurrentRoom();
          const joined = created.room.addClient(session, undefined, false, undefined, {
            adminToken: created.creatorToken,
            isInitialCreator: true,
          });
          if (!joined.ok) {
            rooms.removeRoom(created.room.code);
            session.sendJson({
              type: 'error',
              code: joined.code,
              message: joined.message,
            });
            return;
          }
          session.room = created.room;
          break;
        }
        case 'room_join': {
          let target: MatchRoom | undefined;
          if (msg.quickPlay || !msg.code) {
            const found = rooms.findOrCreateQuickPlayRoom(msg.preferredMode);
            if (!found.ok) {
              session.sendJson({
                type: 'error',
                code: found.code,
                message: found.message,
              });
              return;
            }
            target = found.room;
          } else {
            target = rooms.getRoom(msg.code);
            if (!target) {
              session.sendJson({
                type: 'error',
                code: 'ROOM_NOT_FOUND',
                message: `Room "${msg.code}" was not found.`,
              });
              return;
            }
          }

          if (target === session.room) {
            target.resendRoomJoined(session.clientId);
            return;
          }

          if (!msg.spectator && target.isFull()) {
            session.sendJson({
              type: 'error',
              code: 'ROOM_FULL',
              message: 'Room is full.',
            });
            return;
          }
          if (msg.spectator && target.isSpectatorsFull()) {
            session.sendJson({
              type: 'error',
              code: 'SPECTATORS_FULL',
              message: 'Spectator slots are full (8/8).',
            });
            return;
          }

          leaveCurrentRoom();
          const joined = target.addClient(session, msg.preferredTeam, Boolean(msg.spectator), undefined, {
            adminToken: msg.adminToken,
          });
          if (!joined.ok) {
            session.sendJson({
              type: 'error',
              code: joined.code,
              message: joined.message,
            });
            return;
          }
          session.room = target;
          break;
        }
        case 'room_leave': {
          leaveCurrentRoom();
          break;
        }
        case 'room_update': {
          const nowMs = Date.now();
          if (session.lastAdminOpMs > 0 && nowMs - session.lastAdminOpMs < ADMIN_OP_COOLDOWN_MS) {
            session.sendJson({ type: 'error', code: 'RATE_LIMITED', message: 'Please wait a moment before updating room settings again.' });
            return;
          }
          session.lastAdminOpMs = nowMs;
          const target = rooms.getRoom(msg.code);
          if (!target) {
            session.sendJson({ type: 'error', code: 'ROOM_NOT_FOUND', message: `Room "${msg.code}" was not found.` });
            return;
          }
          const isInTarget = session.room === target;
          const hasAuth = (isInTarget && target.isClientAdmin(session.clientId)) || target.verifyAdminToken(msg.adminToken) !== null;
          if (!hasAuth) {
            session.sendJson({ type: 'error', code: 'NOT_ADMIN', message: 'Admin privileges required to update this room.' });
            return;
          }
          const updated = target.applyAdminUpdate(msg.patch);
          if (!updated.ok) {
            session.sendJson({ type: 'error', code: updated.code, message: updated.message });
            return;
          }
          if (!isInTarget) {
            session.sendJson({
              type: 'room_updated',
              room: updated.summary,
              restarted: updated.restarted,
              settings: updated.settings,
            });
          }
          break;
        }
        case 'room_delete': {
          const nowMs = Date.now();
          if (session.lastAdminOpMs > 0 && nowMs - session.lastAdminOpMs < ADMIN_OP_COOLDOWN_MS) {
            session.sendJson({ type: 'error', code: 'RATE_LIMITED', message: 'Please wait a moment before deleting another room.' });
            return;
          }
          session.lastAdminOpMs = nowMs;
          const target = rooms.getRoom(msg.code);
          if (!target) {
            session.sendJson({ type: 'error', code: 'ROOM_NOT_FOUND', message: `Room "${msg.code}" was not found.` });
            return;
          }
          const isInTarget = session.room === target;
          const hasAuth = (isInTarget && target.isClientAdmin(session.clientId)) || target.verifyAdminToken(msg.adminToken) !== null;
          if (!hasAuth) {
            session.sendJson({ type: 'error', code: 'NOT_ADMIN', message: 'Admin privileges required to delete this room.' });
            return;
          }
          const code = target.code;
          target.closeByAdmin(`Room [${code}] closed by admin.`);
          for (const s of sessions) {
            if (s.room === target) {
              s.room = null;
            }
          }
          rooms.removeRoom(code);
          session.sendJson({ type: 'room_deleted', code });
          break;
        }
        case 'room_admin_set': {
          const nowMs = Date.now();
          if (session.lastAdminOpMs > 0 && nowMs - session.lastAdminOpMs < ADMIN_OP_COOLDOWN_MS) {
            session.sendJson({ type: 'error', code: 'RATE_LIMITED', message: 'Please wait a moment before changing admin roles.' });
            return;
          }
          session.lastAdminOpMs = nowMs;
          const target = msg.code ? rooms.getRoom(msg.code) : session.room ?? undefined;
          if (!target) {
            session.sendJson({ type: 'error', code: 'ROOM_NOT_FOUND', message: 'Room not found.' });
            return;
          }
          const res = target.setAdminRole(session.clientId, msg.adminToken, msg.targetClientId, msg.isAdmin);
          if (!res.ok) {
            session.sendJson({ type: 'error', code: res.code, message: res.message });
          }
          break;
        }
        case 'room_admin_check': {
          const nowMs = Date.now();
          if (session.lastAdminCheckMs > 0 && nowMs - session.lastAdminCheckMs < ADMIN_CHECK_COOLDOWN_MS) {
            session.sendJson({ type: 'error', code: 'RATE_LIMITED', message: 'Please wait a moment before refreshing admin rooms.' });
            return;
          }
          session.lastAdminCheckMs = nowMs;
          const foundRooms = [];
          const staleCodes = [];
          for (let i = 0; i < msg.tokens.length; i++) {
            const entry = msg.tokens[i];
            const r = rooms.getRoom(entry.code);
            if (!r || r.verifyAdminToken(entry.adminToken) === null) {
              staleCodes.push(entry.code);
            } else {
              foundRooms.push(r.getSummary());
            }
          }
          session.sendJson({
            type: 'room_admin_rooms',
            rooms: foundRooms,
            staleCodes,
          });
          break;
        }
        case 'team_switch': {
          if (!session.room) return;
          session.room.handleTeamSwitch(session.clientId, msg.team);
          break;
        }
        case 'quick_comms': {
          if (!session.room) return;
          session.room.handleQuickComm(session.clientId, msg.key);
          break;
        }
        case 'select_loadout': {
          if (!session.room) return;
          session.room.handleSelectLoadout(session.clientId, msg.armorClass, msg.pack, msg.weapons);
          break;
        }
        case 'turret_control': {
          if (!session.room) return;
          session.room.handleTurretControl(session.clientId, msg.turretId);
          break;
        }
        case 'vehicle_spawn': {
          if (!session.room) return;
          session.room.handleVehicleSpawn(session.clientId, msg.kind);
          break;
        }
        case 'vehicle_interact': {
          if (!session.room) return;
          session.room.handleVehicleInteract(session.clientId);
          break;
        }
        case 'outpost_interact': {
          if (!session.room) return;
          session.room.handleOutpostInteract(session.clientId);
          break;
        }
        case 'team_order': {
          if (!session.room) return;
          session.room.handleTeamOrder(session.clientId, msg.kind, msg.waypoint);
          break;
        }
        case 'k_out': {
          if (!session.room) return;
          session.room.handleKOut(session.clientId);
          break;
        }
        case 'chat': {
          if (!session.room) return;
          session.room.handleChat(session.clientId, msg.scope, msg.text);
          break;
        }
        case 'spectate_toggle': {
          if (!session.room) return;
          session.room.handleSpectateToggle(session.clientId, msg.spectate);
          break;
        }
        case 'map_vote': {
          if (!session.room) return;
          session.room.castMapVote(session.clientId, msg.candidateIndex);
          break;
        }
        case 'set_voice_persona': {
          const nowMs = Date.now();
          if (session.lastVoicePersonaMs > 0 && nowMs - session.lastVoicePersonaMs < 500) {
            break;
          }
          session.lastVoicePersonaMs = nowMs;
          session.voicePersona = msg.voicePersona;
          if (session.room) {
            session.room.setClientVoicePersona(session.clientId, msg.voicePersona);
          }
          break;
        }
        case 'voice_state': {
          if (!session.room) return;
          session.room.handleVoiceState(session.clientId, msg);
          break;
        }
        case 'voice_signal': {
          if (!session.room) return;
          session.room.handleVoiceSignal(session.clientId, msg.targetClientId, msg.signal);
          break;
        }
        case 'ping': {
          session.sendJson({
            type: 'pong',
            clientTimeMs: msg.clientTimeMs,
            serverTimeMs: Date.now(),
          });
          break;
        }
      }
    });

    ws.on('close', cleanupSession);
    ws.on('error', cleanupSession);
  });

  const heartbeat = setInterval(() => {
    for (const s of sessions) {
      if (!s.isAlive) {
        s.ws.terminate();
        continue;
      }
      s.isAlive = false;
      try {
        s.lastPingSentMs = Date.now();
        s.ws.ping();
      } catch {
        s.ws.terminate();
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  const port = options.port ?? (Number(process.env.PORT) || 8080);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const beginDrain = () => {
        shuttingDown = true;
      };
      resolve({
        server,
        wss,
        rooms,
        telemetry,
        leaderboards,
        port: boundPort,
        beginDrain,
        close: async () => {
          beginDrain();
          clearInterval(heartbeat);
          for (const s of sessions) {
            try {
              s.ws.close(1001, 'Server shutting down');
            } catch {
              // ignore
            }
          }
          sessions.clear();
          wsCountByIp.clear();
          rooms.dispose();
          await telemetry.flush();
          await leaderboards.flush();
          await new Promise<void>((res) => wss.close(() => res()));
          await new Promise<void>((res) => server.close(() => res()));
        },
      });
    });
  });
}

// Direct entrypoint when launched via `node server/dist/server/src/index.js` or `tsx server/src/index.ts`
const isDirectMain =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');

if (isDirectMain) {
  createStarcrestServer()
    .then((handle) => {
      console.log(
        `[Starcrest] Authoritative server listening on http://0.0.0.0:${handle.port} (WS /ws, health /health, ready /ready)`
      );
      let exiting = false;
      const shutdown = () => {
        if (exiting) return;
        exiting = true;
        handle.beginDrain();
        void handle.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[Starcrest] Failed to start server:', err);
      process.exit(1);
    });
}
