# PHASE 7 / STAGE 9 — Redis & BullMQ Worker Scalability Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Redis Client Resilience (`apps/api/src/redis/client.ts`)

- Added `connectTimeout: 5000`, `keepAlive: 10000`, bounded `retryStrategy: (times) => Math.min(times * 150, 5000)`, and `reconnecting`/`ready` structured logging.
- Rate limiting and brute-force guards continue to fail safely without crashing Express on transient Redis hiccups.

## 2. BullMQ Worker Scalability (`apps/api/src/documents/documentQueue.ts`, `apps/api/src/worker.ts`)

- Configurable concurrency via `DOCUMENT_WORKER_CONCURRENCY` (default `4`).
- Bounded per-job processing timeout via `DOCUMENT_JOB_TIMEOUT_MS` (default `120,000ms`) rejecting with `UnrecoverableError` to prevent poison-document worker starvation.
- Explicit BullMQ `lockDuration: 60_000`, `stalledInterval: 30_000`, `maxStalledCount: 2`, exponential backoff (`attempts: 3`, `1000ms` base), and `removeOnComplete`/`removeOnFail` bounds.
- Horizontal scaling: `nexvision-document-ingestion` is safe for multi-worker horizontal scaling via deterministic `jobKey: doc:<documentId>:v<attemptVersion>`. Periodic `tickDueSchedules` and `runBackgroundBillingTick` use Redis distributed locks / transactional `FOR UPDATE` guards.
