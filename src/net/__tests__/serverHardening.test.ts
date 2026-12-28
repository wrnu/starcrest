import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  createStarcrestServer,
  getClientIp,
  SECURITY_HEADERS,
  type StarcrestServerHandle,
} from '../../../server/src/index';
import { PROTOCOL_VERSION } from '../protocol';

function httpRequest(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {},
  method = 'GET'
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function connectWs(
  port: number,
  headers: Record<string, string> = {}
): Promise<{ ok: true; ws: WebSocket } | { ok: false; statusCode: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    let settled = false;
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, ws });
    });
    ws.once('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, statusCode: res.statusCode ?? 0 });
    });
    ws.once('error', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, statusCode: 0 });
    });
  });
}

describe('Starcrest v15 Production Server Hardening (STARCREST-098)', () => {
  const handles: StarcrestServerHandle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()!.close();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeFakeDist(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-dist-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'audio', 'sfx'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>Starcrest</body></html>'.repeat(20));
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log("starcrest");\n'.repeat(100));
    fs.writeFileSync(path.join(dir, 'models', 'test.glb'), Buffer.from('glTF'.repeat(200)));
    fs.writeFileSync(path.join(dir, 'audio', 'sfx', 'clip.mp3'), Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x11, 0x22, 0x33]));
    return dir;
  }

  it('negotiates br & gzip compression with Vary: Accept-Encoding on HTML/JS/JSON/GLB and skips compression on MP3', async () => {
    const distDir = makeFakeDist();
    const srv = await createStarcrestServer({ port: 0, distDir, disableTelemetry: true });
    handles.push(srv);

    // Brotli on index.html
    const rBr = await httpRequest(srv.port, '/', { 'Accept-Encoding': 'br, gzip' });
    expect(rBr.status).toBe(200);
    expect(rBr.headers['content-encoding']).toBe('br');
    expect(rBr.headers['vary']).toContain('Accept-Encoding');
    expect(rBr.headers['cache-control']).toBe('no-cache');
    expect(zlib.brotliDecompressSync(rBr.body).toString('utf8')).toContain('Starcrest');

    // Gzip on immutable JS bundle
    const rGz = await httpRequest(srv.port, '/assets/app-abc123.js', { 'Accept-Encoding': 'gzip' });
    expect(rGz.status).toBe(200);
    expect(rGz.headers['content-encoding']).toBe('gzip');
    expect(rGz.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(zlib.gunzipSync(rGz.body).toString('utf8')).toContain('console.log');

    // Gzip on GLB with 86400 cache
    const rGlb = await httpRequest(srv.port, '/models/test.glb', { 'Accept-Encoding': 'gzip' });
    expect(rGlb.status).toBe(200);
    expect(rGlb.headers['content-encoding']).toBe('gzip');
    expect(rGlb.headers['cache-control']).toBe('public, max-age=86400');

    // MP3 must NOT be re-compressed
    const rMp3 = await httpRequest(srv.port, '/audio/sfx/clip.mp3', { 'Accept-Encoding': 'br, gzip' });
    expect(rMp3.status).toBe(200);
    expect(rMp3.headers['content-encoding']).toBeUndefined();
    expect(rMp3.headers['cache-control']).toBe('public, max-age=86400');

    // q=0 exclusion (P2-REV-V15-2): br;q=0 must fall back to gzip
    const rQ0 = await httpRequest(srv.port, '/', { 'Accept-Encoding': 'br;q=0, gzip;q=0.5' });
    expect(rQ0.status).toBe(200);
    expect(rQ0.headers['content-encoding']).toBe('gzip');

    // Canonical Cache-Control (P2-REV-V15-2): /assets/../index.html must NOT get immutable caching
    const rDotDot = await httpRequest(srv.port, '/assets/../index.html', { 'Accept-Encoding': 'identity' });
    expect(rDotDot.status).toBe(200);
    expect(rDotDot.headers['cache-control']).toBe('no-cache');

    // Aborted mid-stream compressed download must tear down cleanly without crashing server (P1-REV-V15-5)
    await new Promise<void>((resolve) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: srv.port, path: '/models/test.glb', headers: { 'Accept-Encoding': 'br' } },
        (res) => {
          res.destroy();
          resolve();
        }
      );
      req.on('error', () => resolve());
      req.end();
    });
    const rAfterAbort = await httpRequest(srv.port, '/health');
    expect(rAfterAbort.status).toBe(200);
  });

  it('sets full HTTP security headers, WebGL/WASM-compatible CSP, and conditional ETag 304 Not Modified', async () => {
    const distDir = makeFakeDist();
    const srv = await createStarcrestServer({ port: 0, distDir, disableTelemetry: true });
    handles.push(srv);

    const r1 = await httpRequest(srv.port, '/', { 'Accept-Encoding': 'identity' });
    expect(r1.status).toBe(200);
    expect(r1.headers['x-content-type-options']).toBe(SECURITY_HEADERS['X-Content-Type-Options']);
    expect(r1.headers['x-frame-options']).toBe(SECURITY_HEADERS['X-Frame-Options']);
    expect(r1.headers['referrer-policy']).toBe(SECURITY_HEADERS['Referrer-Policy']);
    expect(r1.headers['permissions-policy']).toBe(SECURITY_HEADERS['Permissions-Policy']);
    const csp = String(r1.headers['content-security-policy'] ?? '');
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain('connect-src \'self\' ws: wss:');

    const etag = String(r1.headers['etag'] ?? '');
    expect(etag.startsWith('W/"')).toBe(true);

    const r304 = await httpRequest(srv.port, '/', { 'If-None-Match': etag });
    expect(r304.status).toBe(304);
    expect(r304.body.byteLength).toBe(0);
    expect(r304.headers['x-content-type-options']).toBe('nosniff');
  });

  it('exposes /health diagnostics and /ready 200 active -> 503 during graceful drain', async () => {
    const srv = await createStarcrestServer({ port: 0, maxRooms: 12, disableTelemetry: true });
    handles.push(srv);

    const rHealth = await httpRequest(srv.port, '/health', { 'Accept-Encoding': 'gzip' });
    expect(rHealth.status).toBe(200);
    expect(rHealth.headers['content-encoding']).toBe('gzip');
    const health = JSON.parse(zlib.gunzipSync(rHealth.body).toString('utf8'));
    expect(health.ok).toBe(true);
    expect(health.shuttingDown).toBe(false);
    expect(health.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(health.maxRooms).toBe(12);
    expect(typeof health.totalClients).toBe('number');
    expect(health.memoryRssMb).toBeGreaterThan(0);

    const rReady1 = await httpRequest(srv.port, '/ready');
    expect(rReady1.status).toBe(200);
    expect(JSON.parse(rReady1.body.toString('utf8'))).toEqual({ ready: true });

    // Begin graceful drain -> /ready returns 503 and new /ws upgrades are rejected with 503
    srv.beginDrain();
    const rReady2 = await httpRequest(srv.port, '/ready');
    expect(rReady2.status).toBe(503);
    expect(JSON.parse(rReady2.body.toString('utf8'))).toEqual({
      ready: false,
      reason: 'shutting_down',
    });

    const wsRes = await connectWs(srv.port);
    expect(wsRes.ok).toBe(false);
    if (!wsRes.ok) expect(wsRes.statusCode).toBe(503);
  });

  it('enforces MAX_WS_PER_IP (429 + clean release), MAX_TOTAL_CLIENTS (503), ALLOWED_ORIGINS (403), and TRUST_PROXY', async () => {
    // Unit-check getClientIp helper directly (rightmost untrusted hop prevents XFF spoofing — P1-REV-V15-4)
    const spoofedReq = {
      headers: { 'x-forwarded-for': ' 1.2.3.4 , 203.0.113.42 ' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as http.IncomingMessage;
    expect(getClientIp(spoofedReq, false)).toBe('127.0.0.1');
    expect(getClientIp(spoofedReq, true)).toBe('203.0.113.42');

    const multiHopReq = {
      headers: { 'x-forwarded-for': ' 1.2.3.4 , 203.0.113.42 , 10.0.0.1 ' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as http.IncomingMessage;
    expect(getClientIp(multiHopReq, 2)).toBe('203.0.113.42');

    const srv = await createStarcrestServer({
      port: 0,
      trustProxy: true,
      maxWsPerIp: 2,
      maxTotalClients: 3,
      allowedOrigins: ['https://starcrest.example.com'],
      disableTelemetry: true,
    });
    handles.push(srv);

    // Disallowed origin -> 403
    const badOrigin = await connectWs(srv.port, { Origin: 'https://evil.example.net' });
    expect(badOrigin.ok).toBe(false);
    if (!badOrigin.ok) expect(badOrigin.statusCode).toBe(403);

    // Allowed origin, 2 connections from IP A succeed; rotating spoofed leftmost XFF still resolves to IP A and hits 429
    const c1 = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '1.1.1.1, 198.51.100.10',
    });
    const c2 = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '2.2.2.2, 198.51.100.10',
    });
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(true);

    const c3OverIp = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '3.3.3.3, 198.51.100.10',
    });
    expect(c3OverIp.ok).toBe(false);
    if (!c3OverIp.ok) expect(c3OverIp.statusCode).toBe(429);

    // Different IP B succeeds (total clients = 3), then 4th from IP C hits MAX_TOTAL_CLIENTS (503)
    const c3IpB = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '198.51.100.20',
    });
    expect(c3IpB.ok).toBe(true);

    const c4OverTotal = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '198.51.100.30',
    });
    expect(c4OverTotal.ok).toBe(false);
    if (!c4OverTotal.ok) expect(c4OverTotal.statusCode).toBe(503);

    // Close one socket from IP A -> releases per-IP & total slot cleanly so a new IP A socket connects!
    if (c1.ok) {
      await new Promise<void>((res) => {
        c1.ws.once('close', () => res());
        c1.ws.close();
      });
    }
    await new Promise((r) => setTimeout(r, 30));
    const cReopen = await connectWs(srv.port, {
      Origin: 'https://starcrest.example.com',
      'X-Forwarded-For': '198.51.100.10',
    });
    expect(cReopen.ok).toBe(true);

    if (c2.ok) c2.ws.close();
    if (c3IpB.ok) c3IpB.ws.close();
    if (cReopen.ok) cReopen.ws.close();
  });
});
