import { Container, getContainer } from '@cloudflare/containers';
import {
  BACKEND_PATHS,
  buildContainerEnvVars,
  buildForwardedContainerRequest,
  DEFAULT_CONTAINER_ENV_VARS,
  FORWARDED_CONTAINER_ENV_KEYS,
  isBackendPath,
  isLeaderboardPath,
  LEADERBOARD_PATHS,
  shouldKeepContainerAlive,
  SINGLETON_CONTAINER_NAME,
} from './helpers';
import { handleLeaderboardRequest } from './leaderboard';

export {
  BACKEND_PATHS,
  buildContainerEnvVars,
  buildForwardedContainerRequest,
  DEFAULT_CONTAINER_ENV_VARS,
  FORWARDED_CONTAINER_ENV_KEYS,
  isBackendPath,
  isLeaderboardPath,
  LEADERBOARD_PATHS,
  shouldKeepContainerAlive,
  SINGLETON_CONTAINER_NAME,
};

export interface StarcrestWorkerEnv {
  ASSETS: Fetcher;
  STARCREST_SERVER: DurableObjectNamespace<StarcrestServerContainer>;
  STARCREST_DB?: D1Database;
  ALLOWED_ORIGINS?: string;
  VOICE_ICE_SERVERS_JSON?: string;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  CF_TURN_KEY_ID?: string;
  CF_TURN_API_TOKEN?: string;
  CF_TURN_TTL_SEC?: string;
  MAX_ROOMS?: string;
  MAX_TOTAL_CLIENTS?: string;
  MAX_WS_PER_IP?: string;
  DISABLE_TELEMETRY?: string;
}

export class StarcrestServerContainer extends Container<StarcrestWorkerEnv> {
  override defaultPort = 8080;
  override sleepAfter = '15m';
  override enableInternet = true;
  override pingEndpoint = 'container/ready';
  override envVars: Record<string, string> = { ...DEFAULT_CONTAINER_ENV_VARS };

  constructor(ctx: ConstructorParameters<typeof Container<StarcrestWorkerEnv>>[0], env: StarcrestWorkerEnv) {
    super(ctx, env);
    this.envVars = buildContainerEnvVars(env as unknown as Record<string, unknown>);
  }

  override async onActivityExpired(): Promise<void> {
    try {
      const res = await this.containerFetch(
        new Request('http://container/health', { signal: AbortSignal.timeout(5_000) }),
        this.defaultPort
      );
      if (res.ok) {
        const payload: unknown = await res.json();
        if (shouldKeepContainerAlive(payload)) {
          this.renewActivityTimeout();
          return;
        }
      } else {
        await res.body?.cancel();
      }
    } catch {
      // Container unreachable or already exiting — proceed with clean sleep
    }
    await super.onActivityExpired();
  }
}

export default {
  async fetch(request: Request, env: StarcrestWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (isLeaderboardPath(url.pathname)) {
      return handleLeaderboardRequest(request, env);
    }
    if (isBackendPath(url.pathname)) {
      const container = getContainer(env.STARCREST_SERVER, SINGLETON_CONTAINER_NAME);
      return container.fetch(buildForwardedContainerRequest(request));
    }
    if (url.pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<StarcrestWorkerEnv>;
