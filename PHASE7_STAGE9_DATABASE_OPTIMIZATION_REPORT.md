# PHASE 7 / STAGE 9 — Database Optimization & Pooling Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Migration:** `20261220151439_add_phase7_stage9_performance_indexes`  

## 1. Additive Indexes Added

1. `audit_logs(created_at)` (`audit_logs_created_at_idx`) — eliminates full-table Seq Scan on Platform Admin audit feed.
2. `conversations(workspace_id, is_archived, updated_at)` (`conversations_workspace_id_is_archived_updated_at_idx`) — covers active workspace conversation listings.
3. `usage_events(organization_id, occurred_at)` (`usage_events_organization_id_occurred_at_idx`) — covers chronological organization usage queries.
4. `login_security_events(created_at)` (`login_security_events_created_at_idx`) — covers Platform Security Admin event timelines.

## 2. `EXPLAIN ANALYZE` Before & After

- Query: `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50;` (2,177 rows)
  - **Before:** `Seq Scan on audit_logs` + `top-N heapsort` — `1.774 ms`
  - **After:** `Index Scan Backward using audit_logs_created_at_idx` — `0.301 ms`

## 3. Connection Pool Hardening (`apps/api/src/db/prisma.ts`)

- Configured `pg.Pool` with `DB_POOL_MAX` (default `20`), `DB_POOL_IDLE_MS` (`30,000ms`), `DB_CONNECT_TIMEOUT_MS` (`5,000ms`), `DB_STATEMENT_TIMEOUT_MS` (`30,000ms`), `pool.on("error", ...)` listener, and `getPoolStats()`.
- Worker process (`apps/api/src/worker.ts`) uses `Math.max(4, Math.floor(dbPoolMax / 2))` connections to prevent API+Worker pool exhaustion.
- Production recommendation: place PgBouncer (transaction pooling) in front of PostgreSQL 16 when scaling beyond 4 API/worker replicas.
