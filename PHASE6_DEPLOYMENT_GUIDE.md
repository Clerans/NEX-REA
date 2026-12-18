# PHASE 6 DEPLOYMENT GUIDE — NEXVISION AI

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-18  

---

## 1. Architecture Overview

Production deployment via `docker-compose.prod.yml` runs five coordinated services:
1. `postgres` (`pgvector/pgvector:pg16`) — persistent PostgreSQL 16 + pgvector database.
2. `redis` (`redis:7-alpine`) — BullMQ queues, circuit breakers, rate limits, and worker heartbeats.
3. `migrate` (`apps/api/Dockerfile` target `migrator`) — applies Prisma migrations (`npx prisma migrate deploy`) before app startup.
4. `worker` (`apps/api/Dockerfile` target `worker`) — non-root (`node`) background worker for document ingestion, agent runs, stale-lease recovery, and 30s schedule ticks.
5. `api` (`apps/api/Dockerfile` target `api`) — non-root (`node`) Express 5 API with `ENABLE_INLINE_WORKER=false`.
6. `web` (`apps/web/Dockerfile` target `runtime`) — non-root `nginxinc/nginx-unprivileged:1.27-alpine` serving the code-split React 19 SPA and proxying `/api/` (SSE-unbuffered) to `api:4000`.

## 2. Required Production Environment Variables

In addition to Phase 1–5 secrets (`POSTGRES_PASSWORD`, `NEXVISION_MASTER_KEY`, `SESSION_SECRET`, `APP_ORIGIN`), Phase 6 introduces:

| Variable | Default | Description |
|---|---|---|
| `ENABLE_BROWSER_RESEARCH` | `false` | Enables Playwright browser research endpoints/workers |
| `ENABLE_CODING_AGENT` | `false` | Enables coding agent repository inspection & patch staging |
| `ALLOWED_CODING_REPO_ROOTS` | `""` | Comma-separated absolute root paths permitted for local repo connections |
| `MAX_SCHEDULES_PER_WORKSPACE` | `25` | Hard cap on active schedules per workspace |

## 3. Build & Startup Commands

```bash
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
```

## 4. Health & Readiness Verification

- API Liveness: `GET /api/v1/health/live`
- API Readiness (checks Postgres, Redis, and worker heartbeat): `GET /api/v1/health/ready`
- Web Nginx Health: `GET /nginx-health` on port `${WEB_PORT:-8080}`
- Worker Healthcheck: Redis key `worker:documents:heartbeat`

## 5. Security Hardening Checklist

- Keep `ALLOW_LOCAL_PROVIDER_URLS=false` and `ENABLE_STDIO_MCP=false` unless explicitly required.
- Keep `ENABLE_CODING_AGENT=false` in multi-tenant API deployments without dedicated container/sandbox mounts.
- Terminate TLS at a reverse proxy/load balancer in front of `web:8080` and set `APP_ORIGIN=https://<your-domain>`.
- Set `VITE_ARTIFACT_SANDBOX_ORIGIN` at web build time for cross-origin artifact CPU isolation.
