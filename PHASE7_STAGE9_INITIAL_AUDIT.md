# PHASE 7 / STAGE 9 — Initial Performance & Resilience Audit (Stage 9A)

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Product:** NEXVISION AI  
**Baseline Commit:** `cdb237b`  
**Environment:** Windows host + Docker PostgreSQL 16 (`localhost:5434`) & Redis 7 (`localhost:6380`)  

## 1. Baseline Measurements

### 1.1 PostgreSQL Indexes & Query Plans (`EXPLAIN ANALYZE`)
- `audit_logs` (2,177 rows): `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50` executed a **Seq Scan + top-N heapsort** (`1.774 ms`) due to missing global `created_at` index for platform admin audit queries.
- `usage_events`: Missing `(organization_id, occurred_at)` composite index for organization-level chronological usage queries.
- `conversations`: Has separate `(workspace_id, is_archived)` and `(workspace_id, updated_at)` indexes, missing `(workspace_id, is_archived, updated_at)` for active-conversation listing.
- `login_security_events`: Missing global `created_at` index for platform security event feeds.

### 1.2 Frontend Production Bundle (`apps/web/dist/assets`)
- `react-vendor`: `243.78 KB`
- `artifact-sandbox`: `208.50 KB` (lazy-loaded)
- `markdown-vendor`: `168.50 KB` (lazy-loaded)
- `motion-vendor`: `144.51 KB`
- `schemas`: `115.35 KB`
- `index` (main entry): `75.68 KB`
- `OnboardingPage`: `23.13 KB` (lazy-loaded)

### 1.3 Connection Pooling, Redis, & Worker Configuration Gaps
1. **PostgreSQL Pool (`apps/api/src/db/prisma.ts`):** Uses default `pg.Pool` (`max: 10`, `connectionTimeoutMillis: 0` infinite wait, no `statement_timeout`, no `pool.on("error")` handler).
2. **Redis Client (`apps/api/src/redis/client.ts`):** Missing bounded `retryStrategy`, `connectTimeout`, and `reconnecting` telemetry.
3. **BullMQ Worker (`apps/api/src/documents/documentQueue.ts`):** Hardcoded `concurrency: 2` instead of configurable `DOCUMENT_WORKER_CONCURRENCY`, no explicit `lockDuration` or per-job processing timeout.
4. **API Middleware (`apps/api/src/app.ts`):** No non-SSE request timeout guard (`API_REQUEST_TIMEOUT_MS`), no response compression for JSON payloads, and no bounded read-through cache for static plan/model catalogs.
5. **AI Provider Concurrency:** No per-provider in-flight concurrency limiter/backpressure guard.
6. **Backup & Disaster Recovery:** No automated PostgreSQL backup/verification script, no `docs/backup-restore/` or `docs/disaster-recovery/` runbooks, and no RPO/RTO targets.

## 2. Optimization Plan (Stages 9B–9T)
1. **9B/9I:** Add non-SSE request timeout guard, safe bounded `SafeTtlCache` for static/public catalogs (`plans`, `models`, `providers/registry`) with explicit TTLs and no auth/tenant leakage, and pagination bounds verification.
2. **9C/9D:** Additive Prisma migration `add_phase7_stage9_performance_indexes` adding the 4 missing composite/global indexes; harden `createPrismaDatabase` with configurable `DB_POOL_MAX`, `DB_POOL_IDLE_MS`, `DB_CONNECT_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`, and `pool.on("error")`.
3. **9E/9F:** Harden `createRedisClient` with bounded exponential backoff, `connectTimeout`, and reconnect logging; make `DOCUMENT_WORKER_CONCURRENCY` and `DOCUMENT_JOB_TIMEOUT_MS` configurable in `documentQueue.ts` + `worker.ts`.
4. **9G/9H/9O:** Implement `ProviderConcurrencyLimiter` (per-provider bounded semaphore + backpressure `429`/`503`) and graceful degradation behavior for Redis/telemetry/provider outages.
5. **9L/9M/9N:** Create `docs/backup-restore/` & `docs/disaster-recovery/` with executable PowerShell/Bash backup & isolated restore verification scripts, run a real PostgreSQL backup + isolated DB restore verification, and document RPO/RTO targets.
6. **9P–9T:** Write and run `phase7-stage9-resilience.integration.test.ts` (concurrency, load/latency p50/p95/p99, quota/usage race safety, Redis/DB resilience, backup/restore verification), run full `typecheck`/`build`/`test`, and publish all Stage 9 reports.
