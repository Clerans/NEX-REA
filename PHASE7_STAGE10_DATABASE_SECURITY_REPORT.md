# PHASE 7 / STAGE 10 — Database & Redis Security Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. PostgreSQL Deployment Requirements

- Dedicated non-superuser application role (`nexvision` or least-privilege app role) with TLS (`?sslmode=require`) in managed production environments.
- Bounded `pg.Pool` (`DB_POOL_MAX=20`, `DB_CONNECT_TIMEOUT_MS=5000`, `DB_STATEMENT_TIMEOUT_MS=30000`) and `pool.on("error")` handler.
- Migrations execute via isolated `migrate` service (`npx prisma migrate deploy`), never concurrently from multiple API replicas.
- All `16` Prisma migrations are additive and verified via `npx prisma migrate status`.

## 2. Redis & Worker Security

- `docker-compose.prod.yml` enforces `--requirepass ${REDIS_PASSWORD:?REDIS_PASSWORD must be set}` and `--appendonly yes`.
- Redis is unexposed outside the internal Docker/VPC network (no host port binding in `docker-compose.prod.yml`).
- BullMQ jobs use deterministic `jobKey`s, Zod-validated payloads, bounded `DOCUMENT_JOB_TIMEOUT_MS`, and non-root `worker` execution.
