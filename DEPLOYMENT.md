# Starcrest Production Deployment Guide

Starcrest runs as a **single-origin Node 20 service** that serves the compiled Vite client (`dist/`), authoritative WebSocket multiplayer (`/ws`, Protocol v5), JSON APIs (`/api/rooms`, `/api/telemetry`), and health/readiness probes (`/health`, `/ready`) on a single port (`8080` by default).

---

## 1. One-Command Local Production Build & Smoke Test

```bash
npm ci
npm run build && npm run server:build
npm run server:start
```

Verify in another terminal:

```bash
curl -s http://127.0.0.1:8080/health
curl -s http://127.0.0.1:8080/ready
curl -sI -H "Accept-Encoding: br, gzip" http://127.0.0.1:8080/
```

Open `http://127.0.0.1:8080/` in Chrome/Safari/Firefox to play Solo or Multiplayer over the single-origin `/ws` endpoint.

---

## 2. Docker & Docker Compose

### Run with Docker Compose

```bash
docker compose up -d --build
docker compose logs -f starcrest
```

### Build & Run Manually

```bash
docker build -t starcrest:latest .
docker run -d --name starcrest \
  -p 8080:8080 \
  -e TRUST_PROXY=true \
  -e ALLOWED_ORIGINS=https://starcrest.example.com \
  -v starcrest_data:/app/data \
  --restart unless-stopped \
  starcrest:latest
```

The production image runs as non-root `USER node` with a built-in `/ready` container `HEALTHCHECK`.

---

## 3. Reverse Proxy WebSocket Configs

Always set `TRUST_PROXY=true` (1 trusted reverse-proxy hop) or `TRUST_PROXY=<N>` (for multi-hop CDN + load balancer chains) when running behind a reverse proxy so per-IP WebSocket and telemetry rate limits read the rightmost untrusted `X-Forwarded-For` address (preventing client header spoofing).

### Caddy (`Caddyfile`)

```caddyfile
starcrest.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name starcrest.example.com;

    location /ws {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

---

## 4. Cloud Platform Deploys

### Fly.io
1. Copy `fly.toml.example` to `fly.toml` and choose your unique `app` name and `primary_region`.
2. Deploy:
   ```bash
   fly launch --copy-config --no-deploy
   fly secrets set ALLOWED_ORIGINS="https://<your-app>.fly.dev"
   fly deploy
   ```
3. Scale memory from `512mb` to `1gb` if hosting >12 concurrent full rooms (`fly scale memory 1024`).

### Render (Blueprint)
1. Push this repo to GitHub/GitLab.
2. In Render Dashboard → **New → Blueprint**, select the repository; Render automatically reads [`render.yaml`](./render.yaml) (`Dockerfile`, `/ready` health check, `PORT=8080`, `TRUST_PROXY=true`).
3. Set `ALLOWED_ORIGINS=https://<your-service>.onrender.com` in the Render Environment tab.

### Railway
1. Create a new project from the GitHub repo — Railway detects [`Dockerfile`](./Dockerfile) automatically.
2. Set `TRUST_PROXY=true`, `PORT=8080`, and optionally `ALLOWED_ORIGINS=https://<your-domain>`.
3. Configure Healthcheck Path to `/ready`.

---

## 5. Environment Variable Reference

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP + WebSocket listen port |
| `HOST` | `0.0.0.0` | Network bind address |
| `TRUST_PROXY` | `false` | Set `true` (`1` hop) or integer `N` behind reverse proxies/CDNs to extract the rightmost untrusted `X-Forwarded-For` hop |
| `ALLOWED_ORIGINS` | *(unset — allow all)* | Comma-separated exact `Origin` allowlist for `/ws` upgrades (e.g. `https://starcrest.example.com`) |
| `MAX_ROOMS` | `24` | Maximum concurrent match rooms |
| `MAX_TOTAL_CLIENTS` | `256` | Hard cap on concurrent WebSocket connections (excess rejected with HTTP `503`) |
| `MAX_WS_PER_IP` | `16` | Max concurrent WebSocket connections per client IP (excess rejected with HTTP `429`) |
| `TELEMETRY_DIR` | `./data` (`/app/data` in Docker) | Directory for rotated `telemetry.ndjson` logs |
| `DISABLE_TELEMETRY` | `false` | Set `true` to keep telemetry in-memory only with zero disk I/O |

---

## 6. Production Security Checklist

- [ ] Serve behind HTTPS/TLS (`wss://` WebSockets) via Fly.io, Render, Railway, Caddy, or Nginx.
- [ ] Set `TRUST_PROXY=true` whenever a reverse proxy terminates TLS so per-IP rate limits see real client IPs.
- [ ] Set `ALLOWED_ORIGINS` to your production origin(s) on public deployments to block cross-site WebSocket hijacking.
- [ ] Monitor `/health` (`ok`, `rooms`, `players`, `totalClients`, `memoryRssMb`) and configure load-balancer readiness probes to `/ready` (returns `503` during graceful shutdown drain).
