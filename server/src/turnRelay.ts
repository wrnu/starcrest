import type { VoiceIceServerConfig } from '../../src/game/types';

export type VoiceIceProvider = 'cloudflare_turn' | 'custom_turn' | 'stun_only';

export interface ResolvedVoiceIce {
  iceServers: VoiceIceServerConfig[];
  relayEnabled: boolean;
  provider: VoiceIceProvider;
  ttlSec: number;
  expiresAtMs: number | null;
}

export interface VoiceIceResolverOptions {
  env?: NodeJS.ProcessEnv;
  explicitIceServers?: VoiceIceServerConfig[];
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  requestTimeoutMs?: number;
}

export const DEFAULT_VOICE_ICE_SERVERS: readonly VoiceIceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const DEFAULT_CF_TURN_TTL_SEC = 3600;
const MIN_CF_TURN_TTL_SEC = 60;
const MAX_CF_TURN_TTL_SEC = 86_400;
const DEFAULT_REQUEST_TIMEOUT_MS = 3500;
const MAX_ICE_ENTRIES = 12;

const ICE_URL_RE = /^(stuns?|turns?):[^\s]+$/i;
const TURN_SCHEME_RE = /^turns?:/i;
const STUN_SCHEME_RE = /^stuns?:/i;

export function isValidIceUrl(u: unknown): u is string {
  return typeof u === 'string' && u.length > 5 && u.length <= 512 && ICE_URL_RE.test(u.trim());
}

export function sanitizeIceServerEntry(raw: unknown): VoiceIceServerConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  let urls: string | string[];
  if (typeof rec.urls === 'string') {
    if (!isValidIceUrl(rec.urls)) return null;
    urls = rec.urls.trim();
  } else if (Array.isArray(rec.urls) && rec.urls.length > 0 && rec.urls.length <= 16) {
    const cleaned: string[] = [];
    for (const u of rec.urls) {
      if (!isValidIceUrl(u)) return null;
      cleaned.push(u.trim());
    }
    urls = cleaned;
  } else {
    return null;
  }
  const out: VoiceIceServerConfig = { urls };
  if (typeof rec.username === 'string' && rec.username.length > 0 && rec.username.length <= 256) {
    out.username = rec.username;
  }
  if (typeof rec.credential === 'string' && rec.credential.length > 0 && rec.credential.length <= 256) {
    out.credential = rec.credential;
  }
  return out;
}

export function hasTurnRelayServer(servers: readonly VoiceIceServerConfig[]): boolean {
  for (let i = 0; i < servers.length; i++) {
    const urls = servers[i].urls;
    if (typeof urls === 'string') {
      if (TURN_SCHEME_RE.test(urls.trim())) return true;
    } else if (Array.isArray(urls)) {
      for (let j = 0; j < urls.length; j++) {
        if (TURN_SCHEME_RE.test(urls[j].trim())) return true;
      }
    }
  }
  return false;
}

function hasStunServer(servers: readonly VoiceIceServerConfig[]): boolean {
  for (let i = 0; i < servers.length; i++) {
    const urls = servers[i].urls;
    if (typeof urls === 'string') {
      if (STUN_SCHEME_RE.test(urls.trim())) return true;
    } else if (Array.isArray(urls)) {
      for (let j = 0; j < urls.length; j++) {
        if (STUN_SCHEME_RE.test(urls[j].trim())) return true;
      }
    }
  }
  return false;
}

function cloneIceServers(servers: readonly VoiceIceServerConfig[]): VoiceIceServerConfig[] {
  return servers.map((s) => ({
    urls: Array.isArray(s.urls) ? [...s.urls] : s.urls,
    ...(s.username ? { username: s.username } : {}),
    ...(s.credential ? { credential: s.credential } : {}),
  }));
}

export function resolveVoiceIceServers(env: NodeJS.ProcessEnv = process.env): VoiceIceServerConfig[] {
  const rawJson = env.VOICE_ICE_SERVERS_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        const valid: VoiceIceServerConfig[] = [];
        for (const item of parsed) {
          if (valid.length >= 8) break;
          const entry = sanitizeIceServerEntry(item);
          if (entry) valid.push(entry);
        }
        if (valid.length > 0) return valid;
      }
    } catch {
      // Fall back to default STUN servers on malformed env JSON
    }
  }
  const servers: VoiceIceServerConfig[] = DEFAULT_VOICE_ICE_SERVERS.map((s) => ({ ...s }));
  const turnUrl = env.TURN_URL?.trim();
  if (turnUrl && isValidIceUrl(turnUrl)) {
    const turnEntry: VoiceIceServerConfig = { urls: turnUrl };
    if (env.TURN_USERNAME) turnEntry.username = env.TURN_USERNAME;
    if (env.TURN_CREDENTIAL) turnEntry.credential = env.TURN_CREDENTIAL;
    servers.push(turnEntry);
  }
  return servers;
}

function parseCfTurnTtlSec(raw?: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_CF_TURN_TTL_SEC;
  return Math.max(MIN_CF_TURN_TTL_SEC, Math.min(MAX_CF_TURN_TTL_SEC, Math.floor(n)));
}

interface CachedCloudflareIce {
  iceServers: VoiceIceServerConfig[];
  ttlSec: number;
  expiresAtMs: number;
  refreshAfterMs: number;
}

export class VoiceIceResolver {
  private readonly cfKeyId: string | null;
  private readonly cfApiToken: string | null;
  private readonly cfTtlSec: number;
  private readonly explicitServers: VoiceIceServerConfig[] | null;
  private readonly staticFallbackServers: VoiceIceServerConfig[];
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly requestTimeoutMs: number;

  private cached: CachedCloudflareIce | null = null;
  private inFlight: Promise<ResolvedVoiceIce> | null = null;

  constructor(options: VoiceIceResolverOptions = {}) {
    const env = options.env ?? process.env;
    const keyId = env.CF_TURN_KEY_ID?.trim() ?? '';
    const apiToken = env.CF_TURN_API_TOKEN?.trim() ?? '';
    this.cfKeyId = keyId.length > 0 ? keyId : null;
    this.cfApiToken = apiToken.length > 0 ? apiToken : null;
    this.cfTtlSec = parseCfTurnTtlSec(env.CF_TURN_TTL_SEC);

    if (options.explicitIceServers) {
      this.explicitServers = options.explicitIceServers
        .map((s) => sanitizeIceServerEntry(s))
        .filter((s): s is VoiceIceServerConfig => s !== null);
    } else {
      this.explicitServers = null;
    }

    this.staticFallbackServers = resolveVoiceIceServers(env);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.requestTimeoutMs =
      typeof options.requestTimeoutMs === 'number' && options.requestTimeoutMs > 0
        ? options.requestTimeoutMs
        : DEFAULT_REQUEST_TIMEOUT_MS;
  }

  isCloudflareTurnConfigured(): boolean {
    return this.explicitServers === null && this.cfKeyId !== null && this.cfApiToken !== null;
  }

  isTurnConfigured(): boolean {
    if (this.explicitServers !== null) {
      return hasTurnRelayServer(this.explicitServers);
    }
    if (this.isCloudflareTurnConfigured()) return true;
    return hasTurnRelayServer(this.staticFallbackServers);
  }

  private buildStaticResult(servers: readonly VoiceIceServerConfig[]): ResolvedVoiceIce {
    const cloned = cloneIceServers(servers);
    const relayEnabled = hasTurnRelayServer(cloned);
    return {
      iceServers: cloned,
      relayEnabled,
      provider: relayEnabled ? 'custom_turn' : 'stun_only',
      ttlSec: 0,
      expiresAtMs: null,
    };
  }

  private buildCachedResult(entry: CachedCloudflareIce): ResolvedVoiceIce {
    const cloned = cloneIceServers(entry.iceServers);
    const relayEnabled = hasTurnRelayServer(cloned);
    return {
      iceServers: cloned,
      relayEnabled,
      provider: relayEnabled ? 'cloudflare_turn' : 'stun_only',
      ttlSec: entry.ttlSec,
      expiresAtMs: entry.expiresAtMs,
    };
  }

  /**
   * Returns synchronously when no outbound Cloudflare TURN fetch is needed
   * (explicit override, non-Cloudflare mode, or warm cache).
   */
  resolveFast(): ResolvedVoiceIce | Promise<ResolvedVoiceIce> {
    if (this.explicitServers !== null) {
      return this.buildStaticResult(this.explicitServers);
    }
    if (!this.isCloudflareTurnConfigured()) {
      return this.buildStaticResult(this.staticFallbackServers);
    }
    const now = this.nowMs();
    if (this.cached && now < this.cached.refreshAfterMs) {
      return this.buildCachedResult(this.cached);
    }
    return this.resolve();
  }

  async resolve(): Promise<ResolvedVoiceIce> {
    if (this.explicitServers !== null) {
      return this.buildStaticResult(this.explicitServers);
    }
    if (!this.isCloudflareTurnConfigured()) {
      return this.buildStaticResult(this.staticFallbackServers);
    }
    const now = this.nowMs();
    if (this.cached && now < this.cached.refreshAfterMs) {
      return this.buildCachedResult(this.cached);
    }
    if (this.inFlight) {
      return this.inFlight.then((res) => ({
        ...res,
        iceServers: cloneIceServers(res.iceServers),
      }));
    }

    const req = this.fetchCloudflareTurn().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = req;
    return req;
  }

  private parseCloudflareResponse(payload: unknown): VoiceIceServerConfig[] {
    if (!payload || typeof payload !== 'object') return [];
    const rec = payload as Record<string, unknown>;
    const rawIce = rec.iceServers;
    const rawList: unknown[] = Array.isArray(rawIce)
      ? rawIce
      : rawIce && typeof rawIce === 'object'
        ? [rawIce]
        : [];
    const valid: VoiceIceServerConfig[] = [];
    for (let i = 0; i < rawList.length; i++) {
      if (valid.length >= MAX_ICE_ENTRIES) break;
      const sanitized = sanitizeIceServerEntry(rawList[i]);
      if (sanitized) valid.push(sanitized);
    }
    if (valid.length === 0) return [];
    if (!hasStunServer(valid) && valid.length < MAX_ICE_ENTRIES) {
      valid.unshift({ urls: DEFAULT_VOICE_ICE_SERVERS[0].urls });
    }
    return valid;
  }

  private async fetchCloudflareTurn(): Promise<ResolvedVoiceIce> {
    const keyId = this.cfKeyId!;
    const apiToken = this.cfApiToken!;
    const ttlSec = this.cfTtlSec;
    const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;

    try {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: ttlSec }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        console.warn(`[Starcrest] Cloudflare TURN credential request failed (HTTP ${response.status}).`);
        return this.fallbackOnFailure();
      }

      const payload: unknown = await response.json();
      const parsed = this.parseCloudflareResponse(payload);
      if (parsed.length === 0) {
        console.warn('[Starcrest] Cloudflare TURN credential response contained no valid ICE servers.');
        return this.fallbackOnFailure();
      }

      const now = this.nowMs();
      const expiresAtMs = now + ttlSec * 1000;
      const refreshLeadMs = Math.max(15_000, Math.floor(ttlSec * 0.2 * 1000));
      const refreshAfterMs = Math.max(now + 1000, expiresAtMs - refreshLeadMs);

      this.cached = {
        iceServers: parsed,
        ttlSec,
        expiresAtMs,
        refreshAfterMs,
      };
      return this.buildCachedResult(this.cached);
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'UnknownError';
      console.warn(`[Starcrest] Cloudflare TURN credential fetch error (${errName}).`);
      return this.fallbackOnFailure();
    }
  }

  private fallbackOnFailure(): ResolvedVoiceIce {
    const now = this.nowMs();
    if (this.cached && now < this.cached.expiresAtMs) {
      return this.buildCachedResult(this.cached);
    }
    return this.buildStaticResult(this.staticFallbackServers);
  }
}
