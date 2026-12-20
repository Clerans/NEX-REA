# PHASE 7 / STAGE 10 — Network & TLS Architecture Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Production Network Topology

- **Public Ingress:** Cloud Load Balancer / TLS-terminating Reverse Proxy (`443` HTTPS -> `web:8080`, HTTP `80` -> HTTPS `301` redirect, HSTS enabled at TLS edge).
- **Internal Service Network:** `web` proxies `/api/*` to `http://api:4000` with `proxy_buffering off`, `X-Accel-Buffering: no`, `proxy_read_timeout 3600s` for SSE streaming, and `X-Forwarded-Proto` / `X-Forwarded-For` consumed by Express `trust proxy = 1`.
- **Private Data Tier:** `postgres` (`5432`) and `redis` (`6379`) have **no public host port bindings** in `docker-compose.prod.yml`.

## 2. TLS Verification Status

- TLS certificate provisioning (ACME / managed ACM) and live HTTPS termination must be configured and verified in the target staging/production cloud ingress before public launch.
