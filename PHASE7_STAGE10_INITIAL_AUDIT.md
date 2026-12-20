# PHASE 7 / STAGE 10 — Initial Production-Readiness Audit (Stage 10A)

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Product:** NEXVISION AI  
**Baseline Commit:** `f133c4c`  

## 1. Audit Scope

Inspected `apps/api/src/config/env.ts`, `apps/api/src/app.ts`, `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/web/nginx.conf`, `docker-compose.prod.yml`, `.env.example`, `package.json`, `package-lock.json`, `npm audit --omit=dev`, and `prisma/migrations`.

## 2. Finding Register (P0–P3)

| ID | Severity | Area | Finding & Evidence | Remediation |
|---|---|---|---|---|
| `AUD-01` | **P1** | Production Config (`apps/api/src/config/env.ts`) | `NODE_ENV=production` rejects placeholder `NEXVISION_MASTER_KEY` and `SESSION_SECRET`, but allows `http://` `APP_ORIGIN` (insecure cookies/CORS) unless explicitly overridden. | Enforce `https://` `APP_ORIGIN` in `NODE_ENV=production` (with explicit `ALLOW_INSECURE_ORIGIN=true` escape hatch for local Docker smoke tests) + `app.set("trust proxy", 1)`. |
| `AUD-02` | **P1** | CI/CD Release Gates | No `.github/workflows/ci.yml` or `.github/workflows/deploy.yml` exists in repository. | Implement least-privilege CI workflow (`npm ci`, `prisma generate`, `typecheck`, `lint`, `build`, `test`, `audit`, Docker build) and gated deploy workflow + `docs/deployment/deploy-production.ps1`. |
| `AUD-03` | **P1** | Container & Redis Hardening (`docker-compose.prod.yml`) | `redis` service runs without `--requirepass` and `api`/`worker` lack `no-new-privileges:true` / `cap_drop: [ALL]`. | Add `no-new-privileges:true` and `cap_drop: [ALL]` on runtime containers and document/support `REDIS_PASSWORD` in production Compose. |
| `AUD-04` | **P2** | Dependencies (`GHSA-7589-6fvf-x4pw`) | `npm audit --omit=dev` reports 3 high advisories (`prisma` -> `@prisma/config` -> `effect@3.20.0`). | Assess exploitability (`Schema.TemplateLiteral` not exposed to untrusted input), generate `docs/sbom.cdx.json`, and document risk acceptance (do not downgrade Prisma 7 -> 6). |
| `AUD-05` | **P2** | Root Scripts (`package.json`) | Root `package.json` lacks a `lint` script (`npm run lint`). | Add `lint` script across workspaces (`tsc --noEmit` / static checks) for CI gate parity. |
| `AUD-06` | **P3** | External KMS & Offsite WAL | `LocalMasterKeyKmsProvider` and `LocalObjectStorage` are active for single-host deployments. | Documented in `PHASE7_STAGE10_SECRET_MANAGEMENT_REPORT.md` & `PHASE7_STAGE10_BACKUP_PRODUCTION_READINESS.md` as external infrastructure prerequisites. |

- **P0 (Critical) Findings:** `0` found (zero committed secrets, zero auth/RBAC bypasses, zero plaintext vault keys).
