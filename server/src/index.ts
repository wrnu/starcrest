import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import {
  decodeClientInput,
  parseClientControlMessage,
  PROTOCOL_VERSION,
  sanitizeCallsign,
  type ServerControlMessage,
} from '../../src/net/protocol';
import type { MatchRoom, RoomClientSocket } from './room';
import { RoomManager } from './roomManager';
import { MAX_TELEMETRY_BODY_BYTES, TelemetryStore } from './telemetryStore';

const HEARTBEAT_MS = 15_000;
const MAX_WS_PAYLOAD_BYTES = 16 * 1024;
const ROOM_CREATE_COOLDOWN_MS = 3_000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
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

interface ClientSession extends RoomClientSocket {
  ws: WebSocket;
  isAlive: boolean;
  lastPingSentMs: number;
  lastRoomCreateMs: number;
  room: MatchRoom | null;
}

export interface StarcrestServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
  maxRooms?: number;
  roomCreateCooldownMs?: number;
  telemetryFilePath?: string;
}

export interface StarcrestServerHandle {
  readonly server: http.Server;
  readonly wss: WebSocketServer;
  readonly rooms: RoomManager;
  readonly telemetry: TelemetryStore;
  readonly port: number;
  close(): Promise<void>;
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
  const telemetry = new TelemetryStore(options.telemetryFilePath);
  const rooms = new RoomManager(options.maxRooms, telemetry);
  const roomCreateCooldownMs = options.roomCreateCooldownMs ?? ROOM_CREATE_COOLDOWN_MS;
  const distDir = resolveDistDir(options.distDir);
  let nextClientNum = 1;

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0] || '/';

    if (method === 'GET' && urlPath === '/health') {
      const body = JSON.stringify({
        ok: true,
        rooms: rooms.getRoomCount(),
        players: rooms.getTotalHumans(),
        uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (method === 'GET' && urlPath === '/api/rooms') {
      const body = JSON.stringify({ rooms: rooms.listPublicRooms() });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (method === 'GET' && urlPath === '/api/telemetry/summary') {
      const ip = req.socket.remoteAddress ?? 'unknown';
      if (!telemetry.checkSummaryRateLimit(ip)) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Telemetry summary rate limit exceeded.' }));
        return;
      }
      const body = JSON.stringify(telemetry.getSummary());
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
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
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Telemetry payload exceeds 64 KiB limit.' }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const ip = req.socket.remoteAddress ?? 'unknown';
        const result = telemetry.ingestClientJson(rawBody, ip);
        if (!result.ok) {
          res.writeHead(result.status, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: result.error }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: true, id: result.id }));
      });
      req.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Request stream error.' }));
        }
      });
      return;
    }

    if ((method === 'GET' || method === 'HEAD') && distDir) {
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(urlPath);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      const rel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
      let targetPath = path.resolve(distDir, rel);

      // Guard against directory traversal
      if (!targetPath.startsWith(distDir + path.sep) && targetPath !== distDir) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
        // SPA fallback for client routes (e.g. /?room=K7MP) when request has no file extension
        if (!path.extname(rel)) {
          targetPath = path.join(distDir, 'index.html');
        } else {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
      }

      const ext = path.extname(targetPath).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const isImmutableAsset =
        rel.startsWith('assets/') || ext === '.glb' || ext === '.ktx2' || ext === '.hdr';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': isImmutableAsset
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(targetPath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const sessions = new Set<ClientSession>();

  server.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0];
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws: WebSocket) => {
    const clientId = `c${nextClientNum++}`;
    const session: ClientSession = {
      ws,
      clientId,
      callsign: 'Pilot',
      pingMs: 0,
      isAlive: true,
      lastPingSentMs: 0,
      lastRoomCreateMs: 0,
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

    ws.on('pong', () => {
      session.isAlive = true;
      if (session.lastPingSentMs > 0) {
        const sample = Math.max(0, Math.min(500, Date.now() - session.lastPingSentMs));
        session.pingMs =
          session.pingMs === 0 ? sample : Math.round(session.pingMs * 0.7 + sample * 0.3);
        session.lastPingSentMs = 0;
      }
    });

    // Kick off an initial WS ping shortly after connect so server knows RTT quickly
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
          session.sendJson({
            type: 'welcome',
            protocolVersion: PROTOCOL_VERSION,
            clientId: session.clientId,
            serverTimeMs: Date.now(),
          });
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
            mapId: msg.mapId,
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
          const joined = created.room.addClient(session);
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
            const found = rooms.findOrCreateQuickPlayRoom();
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
          const joined = target.addClient(session, msg.preferredTeam, Boolean(msg.spectator));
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

    ws.on('close', () => {
      leaveCurrentRoom();
      sessions.delete(session);
    });

    ws.on('error', () => {
      leaveCurrentRoom();
      sessions.delete(session);
    });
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
      resolve({
        server,
        wss,
        rooms,
        telemetry,
        port: boundPort,
        close: async () => {
          clearInterval(heartbeat);
          for (const s of sessions) {
            try {
              s.ws.close(1001, 'Server shutting down');
            } catch {
              // ignore
            }
          }
          sessions.clear();
          rooms.dispose();
          await telemetry.flush();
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
        `[Starcrest] Authoritative server listening on http://0.0.0.0:${handle.port} (WS /ws, health /health)`
      );
      const shutdown = () => {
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
