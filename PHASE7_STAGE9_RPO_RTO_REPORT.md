# PHASE 7 / STAGE 9 — Recovery Objectives (RPO & RTO) Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

> [!NOTE]
> Initial RPO/RTO values below are engineering objectives. Production compliance guarantees require continuous WAL archiving and offsite S3 replication verification in the target cloud environment.

## 1. Recovery Point Objective (RPO)

| Component | Target RPO | Mechanism |
|---|---|---|
| **PostgreSQL 16 (Core & Tenancy)** | `<= 5 minutes` (with WAL archiving) / `<= 24 hours` (daily `pg_dump` only) | Continuous WAL archiving + scheduled `pg_dump` |
| **Usage & Billing Records** | `<= 5 minutes` (zero silent loss on committed transactions) | PostgreSQL ACID transactions + idempotency keys |
| **Object Storage (Documents/Artifacts)** | `<= 15 minutes` | S3 bucket versioning + cross-region replication |
| **Redis 7 (Queues & Ephemeral State)** | `<= 1 second` (AOF `appendfsync everysec`) | Redis AOF + PostgreSQL `DocumentJob`/`AgentRun` recovery |

## 2. Recovery Time Objective (RTO)

| Component | Target RTO | Evidence / Procedure |
|---|---|---|
| **API (`nexvision-api`)** | `<= 5 minutes` | Stateless container restart + `/api/v1/health/ready` |
| **Worker (`nexvision-worker`)** | `<= 5 minutes` | Container restart + `recoverStaleRuns()` lease recovery |
| **Redis 7** | `<= 5 minutes` | Container/managed failover + bounded `retryStrategy` |
| **PostgreSQL 16** | `<= 30 minutes` | Isolated restore verified locally in `7.3s` for dev dataset |
| **Full Platform** | `<= 45 minutes` | Ordered bring-up: Secrets -> Postgres -> Redis -> Object Storage -> API/Worker |
