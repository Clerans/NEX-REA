# NEXVISION AI — Phase 7 / Stage 7: Deployment & Local Development Guide

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  

## 1. Local Development (Zero External Paid Services Required)
- `docker compose up -d --wait postgres redis` starts PostgreSQL 16 and Redis 7.
- In-process `MetricsRegistry`, `TraceManager` (bounded 500-span ring buffer), `ErrorTracker`, `AlertEngine`, and Pino structured logging work out of the box with zero external SaaS dependencies.
- Prometheus scraping can target `GET /api/v1/admin/observability/metrics` using a dedicated `PLATFORM_SUPPORT` / `PLATFORM_ADMIN` service credential.

## 2. Optional Production Integrations (Not Pre-Configured)
- **External OTLP Collector (Grafana Tempo / Jaeger / Datadog):** Implement `SpanExporter` (`exportSpans`, `shutdown`) and pass it to `TraceManager` in `apps/api/src/observability/telemetry.ts`.
- **Alert Notification Delivery (Slack / PagerDuty / Email):** Implement `AlertNotificationAdapter.notify(alert)` and pass it to `AlertEngine`.
- **Retention:** In-memory spans (`maxSpans = 500`) and error groups (`maxGroups = 200`) are bounded in memory; long-term retention requires forwarding Pino stdout logs to a log aggregator (e.g., Loki/CloudWatch) and scraping Prometheus metrics.
