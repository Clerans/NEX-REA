# PHASE 7 / STAGE 11 — Performance & Resilience Acceptance Report (Stage 11K)

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Measured Local Benchmark & Resilience Evidence

- `audit_logs` indexed query (`ORDER BY created_at DESC LIMIT 50`): `0.301 ms` (`Index Scan Backward using audit_logs_created_at_idx`, down from `1.774 ms` `Seq Scan`).
- `phase7-stage9-resilience.integration.test.ts`:
  - `60` concurrent requests across health, plans, provider registry, workspaces, and onboarding status: `0` failures, `p50=119.82 ms`, `p95=456.60 ms`, `p99=474.11 ms`.
  - `20` concurrent `SafeTtlCache.getOrSet` misses coalesced to `1` loader call.
  - `5` concurrent `POST /api/v1/onboarding/organization` calls with identical `idempotencyKey` created `1` organization.
  - `ProviderConcurrencyLimiter` enforced bounded concurrency & `429` backpressure.
- **Caveat:** Local Docker results on Windows are single-host benchmarks and do not represent multi-region production capacity.
