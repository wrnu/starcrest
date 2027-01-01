export const SINGLETON_CONTAINER_NAME = 'global-hub';

export const BACKEND_PATHS: ReadonlySet<string> = new Set([
  '/ws',
  '/health',
  '/ready',
  '/api/rooms',
  '/api/voice/ice',
  '/api/telemetry',
  '/api/telemetry/summary',
]);

export const LEADERBOARD_PATHS: ReadonlySet<string> = new Set([
  '/api/leaderboards/time-trial',
  '/api/leaderboards/time-trial/ghost',
  '/api/leaderboards/career',
  '/api/leaderboards/stats',
  '/api/leaderboards/me',
]);

const ROOM_PREVIEW_PATH_RE = /^\/api\/rooms\/[A-Za-z0-9]{4}$/;

export const DEFAULT_CONTAINER_ENV_VARS: Readonly<Record<string, string>> = {
  NODE_ENV: 'production',
  PORT: '8080',
  TRUST_PROXY: 'true',
  ALLOWED_ORIGINS: 'https://starcrest.wrnu.dev',
  TELEMETRY_DIR: '/app/data',
};

export const FORWARDED_CONTAINER_ENV_KEYS = [
  'ALLOWED_ORIGINS',
  'VOICE_ICE_SERVERS_JSON',
  'TURN_URL',
  'TURN_USERNAME',
  'TURN_CREDENTIAL',
  'CF_TURN_KEY_ID',
  'CF_TURN_API_TOKEN',
  'CF_TURN_TTL_SEC',
  'MAX_ROOMS',
  'MAX_TOTAL_CLIENTS',
  'MAX_WS_PER_IP',
  'DISABLE_TELEMETRY',
] as const;

export function isBackendPath(pathname: string): boolean {
  return BACKEND_PATHS.has(pathname) || ROOM_PREVIEW_PATH_RE.test(pathname);
}

export function isLeaderboardPath(pathname: string): boolean {
  return LEADERBOARD_PATHS.has(pathname);
}

export function buildForwardedContainerRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete('x-forwarded-for');
  headers.delete('cf-container-target-port');
  const cfConnectingIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfConnectingIp) {
    headers.set('x-forwarded-for', cfConnectingIp);
  }
  return new Request(request, { headers });
}

export function shouldKeepContainerAlive(healthPayload: unknown): boolean {
  if (!healthPayload || typeof healthPayload !== 'object') {
    return false;
  }
  const payload = healthPayload as Record<string, unknown>;
  const totalClients = payload.totalClients;
  const rooms = payload.rooms;
  return (
    (typeof totalClients === 'number' && Number.isFinite(totalClients) && totalClients > 0) ||
    (typeof rooms === 'number' && Number.isFinite(rooms) && rooms > 0)
  );
}

export function buildContainerEnvVars(
  env?: Readonly<Record<string, unknown>>
): Record<string, string> {
  const merged: Record<string, string> = { ...DEFAULT_CONTAINER_ENV_VARS };
  if (!env) return merged;
  for (const key of FORWARDED_CONTAINER_ENV_KEYS) {
    const value = env[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      merged[key] = value.trim();
    }
  }
  return merged;
}
