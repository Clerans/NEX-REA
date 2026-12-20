# PHASE 7 / STAGE 10 — Secret & Configuration Management Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Environment Variable Classification

| Variable | Classification | Production Rule |
|---|---|---|
| `NODE_ENV`, `PORT`, `LOG_LEVEL`, `APP_ORIGIN` | Public / Operational | `APP_ORIGIN` must be `https://` in `NODE_ENV=production` unless `ALLOW_INSECURE_ORIGIN=true` |
| `NEXVISION_MASTER_KEY`, `NEXVISION_PREVIOUS_MASTER_KEYS` | **Secret** | 64-char hex (`32`-byte AES-256-GCM); dev placeholder `0123456789abcdef...` rejected in production |
| `SESSION_SECRET` | **Secret** | `>= 32` chars; `replace-with-*` and `dev-secret` rejected in production |
| `DATABASE_URL`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | **Secret** | Required in `docker-compose.prod.yml` (`:?` fail-fast) |
| `BILLING_WEBHOOK_SECRET` | **Secret (Optional Integration)** | Required before enabling live external payment gateway webhooks |
| `VITE_ARTIFACT_SANDBOX_ORIGIN` | Public Build Arg | Dedicated cross-origin domain for OS-level iframe isolation |

## 2. Rotation & Protection

- Zero-downtime master key rotation supported via `NEXVISION_MASTER_KEY_VERSION` + `NEXVISION_PREVIOUS_MASTER_KEYS`.
- `phase7-stage10-readiness.integration.test.ts` verified fail-closed startup rejection for placeholder secrets and HTTP origins, and confirmed zero secrets in `apps/web/dist/assets/*.js`.
