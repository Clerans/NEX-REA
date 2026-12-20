# PHASE 7 / STAGE 9 — Capacity Planning Model

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Scaling Assumptions & Projections

| Tier | Concurrent Users | API Instances | Worker Instances | PostgreSQL Pool (Total) | Redis Memory | Notes |
|---|---|---|---|---|---|---|
| **Single-Host / Dev** | 1–25 | 1 (`DB_POOL_MAX=20`) | 1 (`max=10`, `concurrency=4`) | <= 35 connections | 256 MB | Verified locally (`p95=456.6ms`) |
| **Small Production** | 25–250 | 2 (`DB_POOL_MAX=20`) | 2 (`concurrency=4`) | ~60 connections | 1 GB (`noeviction` for BullMQ) | Managed Postgres 16 + S3 storage |
| **Growth Production** | 250–2,000 | 4–8 (behind Nginx/ALB) | 3–6 (`concurrency=6`) | PgBouncer transaction pool (`max_client_conn=500`, `default_pool_size=80`) | 2–4 GB (split BullMQ vs cache) | Read replica for heavy admin analytics |

## 2. Scaling Thresholds & Bottlenecks

- **Database Connections:** Direct `pg.Pool` per replica scales linearly; PgBouncer is required before exceeding `max_connections` (typically 100–200 on managed Postgres).
- **Document Processing:** PDF/DOCX extraction is CPU-bound; scale `nexvision-worker` horizontally independently of `nexvision-api`.
- **AI Streaming:** SSE connections are long-lived; keep `PROVIDER_MAX_CONCURRENCY` bounded and terminate TLS/HTTP2 at Nginx/load balancer.
