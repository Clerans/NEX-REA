# PHASE 7 / STAGE 9 — Load, Stress & Resilience Test Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Test Suite:** `apps/api/src/integration/phase7-stage9-resilience.integration.test.ts`  

## 1. Measured Local Benchmark Results

- **Workload:** 60 concurrent authenticated requests across `/api/v1/health/ready`, `/api/v1/onboarding/plans`, `/api/v1/providers/registry`, `/api/v1/workspaces`, and `/api/v1/onboarding/status` (4 rounds x 15 concurrent requests).
- **Results:**
  - `requests`: `60`
  - `failures`: `0` (`0.0%` error rate)
  - `p50`: `119.82 ms`
  - `p95`: `456.60 ms`
  - `p99`: `474.11 ms`
- **Single-Flight Cache Coalescing:** 20 concurrent `getOrSet` misses executed the loader `1` time (`19` coalesced).
- **Concurrent Idempotency:** 5 simultaneous `POST /api/v1/onboarding/organization` calls with identical `idempotencyKey` created **1** organization (resolved TOCTOU race discovered during initial Stage 9 load run).
- **Note:** Local Docker measurements reflect single-host Windows/Docker performance and are not claimed as multi-region production capacity.
