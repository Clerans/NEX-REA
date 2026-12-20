# PHASE 7 / STAGE 10 — Production Deployment Guide

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Script:** `docs/deployment/deploy-production.ps1`  

## 1. Deployment Sequence

1. Inject production secrets (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `NEXVISION_MASTER_KEY`, `SESSION_SECRET`, `APP_ORIGIN=https://...`) via your secrets manager (never commit `.env`).
2. Run `docs/deployment/deploy-production.ps1`:
   - Validates mandatory environment variables.
   - Builds immutable Docker images (`docker compose -f docker-compose.prod.yml build`).
   - Starts `postgres` & `redis` and executes `migrate` (`npx prisma migrate deploy`).
   - Starts `worker`, `api`, and `web`, then verifies `/api/v1/health/ready` returns HTTP `200`.

## 2. Rollback Policy

- **Application Rollback:** Redeploy the previous immutable image tag.
- **Database Rollback:** Never automatically drop columns/tables after production writes; consult `docs/MIGRATIONS.md` and restore from verified backup if data-destructive recovery is required.
