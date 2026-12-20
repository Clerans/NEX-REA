# PHASE 7 / STAGE 9 — Disaster Recovery Runbook

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Dependency Failure & Graceful Degradation Matrix

| Dependency | Failure Behavior | User Impact | Recovery Action |
|---|---|---|---|
| **Single AI Provider Outage** | Circuit breaker opens; Stage 4 routing fails over to allowed healthy provider | Other providers remain available | Auto-recovers via Redis circuit breaker half-open probe |
| **Redis Outage** | `createRedisClient` retries with bounded backoff; `/health/ready` reports unhealthy | Rate-limited/queued endpoints fail safely without bypassing auth | Restore Redis; BullMQ resumes queued jobs |
| **PostgreSQL Outage** | Pool errors logged safely (`pool.on("error")`); `/health/ready` returns `503` | Controlled `5xx` errors; zero false writes | Failover/restore Postgres; verify `_prisma_migrations` |
| **Worker Outage** | Jobs remain durably queued in Redis/Postgres; `/health/workers` reports `unavailable` | Document ingestion paused; API chat remains up | Restart `nexvision-worker`; stale `AgentRun`s auto-timeout |
| **Object Storage Outage** | Upload/extraction fails explicitly; never returns false upload success | Existing DB records intact | Restore storage mount/bucket |

## 2. Database Restoration Procedure

1. Drain `nexvision-api` and `nexvision-worker` instances.
2. Verify backup checksum and test in isolated DB using `docs/backup-restore/restore-verify-isolated.ps1`.
3. Restore verified dump into target PostgreSQL instance, run `npx prisma migrate status`, and verify row counts.
4. Inject KMS master keys (`NEXVISION_MASTER_KEY`, `NEXVISION_PREVIOUS_MASTER_KEYS`) and `SESSION_SECRET` from secrets manager.
5. Start `nexvision-api` and `nexvision-worker`, then confirm `GET /api/v1/health/ready` returns `200`.
