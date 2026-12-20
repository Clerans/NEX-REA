# PHASE 7 / STAGE 10 — Docker & Container Hardening Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Hardening Controls Implemented

- **Multi-Stage Builds (`apps/api/Dockerfile`, `apps/web/Dockerfile`):** Separate `deps-dev`, `builder`, `prod-deps` (`npm ci --omit=dev --ignore-scripts`), and minimal `runtime-base` / `nginx-unprivileged:1.27-alpine` runtime images.
- **Non-Root Execution:** `api`, `worker`, and `migrator` run as `USER node`; `web` runs as unprivileged Nginx on port `8080`.
- **Runtime Isolation (`docker-compose.prod.yml`):** `api`, `worker`, and `web` enforce `security_opt: ["no-new-privileges:true"]` and `cap_drop: ["ALL"]`, with `init: true` for PID 1 signal handling.
- **Healthchecks:** Defined on `postgres`, `redis`, `worker` (Redis heartbeat), `api` (`/api/v1/health/ready`), and `web` (`/nginx-health`).
- **Note:** Automated Trivy scanning is configured in `.github/workflows/deploy.yml` (`aquasecurity/trivy-action@0.28.0`); local Windows Docker container image scan was not executed in this environment.
