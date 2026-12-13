# NEXVISION AI — Phase 5 Production Deployment Guide

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** December 13, 2026

---

## 1. Topology & Non-Root Services (`docker-compose.prod.yml`)

| Service | Image / Target | Non-Root User | Responsibility |
|---|---|---|---|
| `postgres` | `pgvector/pgvector:pg16` | `postgres` | PostgreSQL 16 + `pgvector` HNSW vector indexes (`nexvision_prod_pg_data`). |
| `redis` | `redis:7-alpine` | `redis` | Append-only Redis 7 (`appendonly yes`) for sessions, rate limits, circuit breakers, BullMQ queues, and worker heartbeats. |
| `migrate` | `apps/api/Dockerfile` (`migrator`) | `node` (`1000`) | Runs `prisma migrate deploy` across all 7 migrations and exits before `worker`/`api` start. |
| `worker` | `apps/api/Dockerfile` (`worker`) | `node` (`1000`) | BullMQ ingestion/embedding background worker publishing `worker:documents:heartbeat` to Redis. |
| `api` | `apps/api/Dockerfile` (`api`) | `node` (`1000`) | Express 5 HTTP + SSE server hosting tool registry, MCP host manager, approval workflows, and bounded agent runs (`ENABLE_INLINE_WORKER=false`, `REQUIRE_WORKER_HEALTH=true`). |
| `web` | `apps/web/Dockerfile` | `nginx` (`101`) | `nginxinc/nginx-unprivileged` serving code-split SPA assets and proxying `/api/` with `proxy_buffering off` for SSE replay. |

---

## 2. Phase 5 Production Environment Variables

Validated strictly on startup by `apps/api/src/config/env.ts` (`loadConfig`):

| Variable | Required | Production Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | PostgreSQL 16 connection URI. |
| `REDIS_URL` | Yes | — | Redis 7 connection URI. |
| `NEXVISION_MASTER_KEY` | Yes | — | 64-char hex (`32`-byte AES-256-GCM key). Startup aborts in `production` if left at development placeholder. |
| `NEXVISION_MASTER_KEY_VERSION` | No | `1` | Active key version for provider & MCP credentials. |
| `NEXVISION_PREVIOUS_MASTER_KEYS` | No | `""` | Comma-separated `"1:<64hex>,..."` rotated decryption keys. |
| `SESSION_SECRET` | Yes | — | >= 32 chars. Startup aborts in `production` if placeholder strings are detected. |
| `APP_ORIGIN` | Yes | `http://localhost:8080` | Exact HTTPS public origin used for CORS & cookie origin checks. |
| `ALLOW_LOCAL_PROVIDER_URLS` | No | `false` | Must remain `false` in public SaaS deployments to block SSRF to loopback/private networks. |
| `ENABLE_STDIO_MCP` | No | `false` | **Security gate:** disabled by default in `docker-compose.prod.yml`. Do not enable unless running isolated single-tenant agent workers. |
| `ALLOWED_STDIO_COMMANDS` | No | `""` | Optional comma-separated explicit executable allowlist when `ENABLE_STDIO_MCP=true`. |
| `ALLOWED_MCP_HTTP_HOSTS` | No | `""` | Optional comma-separated HTTPS hostname allowlist constraining outbound MCP Streamable HTTP targets. |
| `AGENT_DEFAULT_MAX_STEPS` | No | `8` | Bounded agent planning/execution steps (`1..30`). |
| `AGENT_DEFAULT_MAX_TOOL_CALLS` | No | `12` | Bounded tool invocations per run (`1..50`). |
| `AGENT_DEFAULT_MAX_RUNTIME_MS` | No | `120000` | Max run wall-clock timeout in ms (`5000..600000`). |
| `AGENT_MAX_CONCURRENT_RUNS` | No | `5` | Max concurrent active runs per user/workspace (`1..20`). |
| `VITE_ARTIFACT_SANDBOX_ORIGIN` | No | `""` | Build-time arg on `web` image for cross-origin sandbox deployment isolation. |

---

## 3. Deploying & Verifying Locally (`docker-compose.prod.yml`)

```powershell
# Generate CSPRNG secrets first — never reuse development placeholders
$env:POSTGRES_PASSWORD = "<strong-db-password>"
$env:NEXVISION_MASTER_KEY = "<64-hex-chars>"
$env:SESSION_SECRET = "<min-32-chars-random>"
$env:WEB_PORT = "8088"
$env:APP_ORIGIN = "http://localhost:8088"
$env:ENABLE_STDIO_MCP = "false"

docker compose -p nexvision-prod -f docker-compose.prod.yml up -d --build --wait
```

Verify health endpoints:
- `GET /api/v1/health/live` -> `200 OK`
- `GET /api/v1/health/worker` -> `200 OK`
- `GET /api/v1/health/ready` -> `200 OK` with `checks.postgres.status === "up"`, `checks.redis.status === "up"`, `checks.worker.status === "up"`, and `X-Accel-Buffering: no`.

---

## 4. Production Hardening Checklist

1. Terminate TLS (`https://`) in front of `web` (`8080`) or ingress controller and update `APP_ORIGIN` to `https://...`.
2. Ensure external cloud object storage replaces local container volume (`nexvision_prod_storage`) prior to multi-replica API/worker horizontal scaling.
3. Keep PostgreSQL (`5432`) and Redis (`6379`) unexposed on public interfaces; `docker-compose.prod.yml` only binds `WEB_PORT`.
4. Rotate `NEXVISION_MASTER_KEY` cleanly by incrementing `NEXVISION_MASTER_KEY_VERSION` and appending the prior version to `NEXVISION_PREVIOUS_MASTER_KEYS`.
