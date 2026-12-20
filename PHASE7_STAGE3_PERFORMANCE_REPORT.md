# NEXVISION AI — Phase 7 / Stage 3: Performance Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Target Environment:** Local Docker PostgreSQL 16 (`pgvector/pgvector:pg16`, port `5434`) & Redis 7 (`redis:7-alpine`, port `6380`)  

## 1. Concurrent Usage Ingestion Benchmark
Executed as part of `apps/api/src/integration/phase7-stage3-usage.integration.test.ts` against real PostgreSQL 16:
- **Workload:** 30 concurrent `UsageQuotaService.recordUsageEvent` calls (`Promise.all`) consisting of 25 unique idempotency keys and 5 duplicate replay keys.
- **Measured Elapsed Time:** `269.7 ms` (including transactional `UsageEvent` insertion, `UsageAggregateDaily` upsert, `UsageAggregateMonthly` upsert, and `P2002` duplicate replay resolution).
- **Correctness:** Exactly `25` `UsageEvent` rows persisted; `0` duplicate charges; `0` lost events.

## 2. Database Indexing & Query Design
- `usage_events`: Indexed on `[organizationId, resourceType, occurredAt]`, `[workspaceId, occurredAt]`, `[userId, occurredAt]`, `[rootExecutionId]`, and unique `[idempotencyKey]`.
- `usage_reservations`: Indexed on `[organizationId, resourceType, status, expiresAt]` and unique `[idempotencyKey]` to keep pre-execution active-reservation sums fast.
- `usage_aggregate_daily` & `usage_aggregate_monthly`: Pre-aggregated rollup tables updated inside the same transaction as billable `UsageEvent` writes, allowing `/summary`, `/breakdown`, and `/quotas` endpoints to read rollups rather than scanning historical events on every request.

## 3. Background Worker Housekeeping
- `apps/api/src/worker.ts` invokes `usageQuotaService.expireStaleReservations()` on a 30-second interval (`phase6Timer`) so abandoned `RESERVED` rows expire promptly without blocking request paths.
