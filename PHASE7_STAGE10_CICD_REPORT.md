# PHASE 7 / STAGE 10 — CI/CD Pipeline Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Workflows Implemented

1. **Pull Request & Main CI (`.github/workflows/ci.yml`):**
   - Least-privilege `permissions: { contents: read }` and ephemeral CI-only Postgres 16 + Redis 7 services (no production secrets).
   - Gates: `npm ci`, `prisma generate`, `prisma migrate deploy`, `prisma migrate status`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm test`, `npm audit --omit=dev --audit-level=critical`, and secret-pattern grep scan.
2. **Release & Container Scan (`.github/workflows/deploy.yml`):**
   - Triggered only on `workflow_dispatch` or `v*` tags.
   - Builds immutable `api`, `worker`, and `web` Docker targets and scans `api` and `web` images with `aquasecurity/trivy-action@0.28.0`.
