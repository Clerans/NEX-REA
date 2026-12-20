# NEXVISION AI — Phase 7 / Stage 3: Test Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Test Runner:** Vitest v5.1.2  
**Execution Date:** 2026-12-20  

## 1. Verification Commands & Results
| Check | Scope | Result | Notes |
|---|---|---|---|
| `npm run typecheck` | All 19 workspaces | **Passed (0 errors)** | Includes `@nexvision/usage`, `@nexvision/api`, `@nexvision/web` |
| `npm run build` | All 19 workspaces | **Passed (0 errors)** | `tsc` + `vite build` clean |
| `npm test` | Full monorepo suite | **41 files passed, 1 skipped (42 total); 105 tests passed, 5 skipped (110 total)** | Real PostgreSQL 16 + Redis 7 running; `real-providers.test.ts` (5 tests) skipped (opt-in live credentials) |
| `npx prisma migrate status` | `prisma/migrations` | **Up to date (11 migrations)** | Includes `20261220080441_add_phase7_stage3_usage_metering_quotas` |
| `npm audit --omit=dev` | Registry advisories | **Network error (`ECONNRESET`)** | Could not reach `registry.npmjs.org` in this run |

## 2. Stage 3 Dedicated Test Suites
- **`packages/usage/src/usage.test.ts` (3 unit tests):**
  - Exact `BigInt` pico-USD and minor-unit cent pricing calculations + unknown model fallback (`costKnown: false`).
  - Quota evaluation policy (hard limit denial, soft warning >= 80%, unlimited plans).
  - Usage aggregate reconciliation discrepancy detection.
- **`apps/api/src/integration/phase7-stage3-usage.integration.test.ts` (1 comprehensive end-to-end integration test against PostgreSQL 16 + Redis 7):**
  - Idempotent AI token metering & replay deduplication (`ai:gen:<generationId>`).
  - `FREE` plan pre-execution feature denial (`403 Forbidden`) on `POST /api/v1/research` and `POST /api/v1/workflows/:id/run`.
  - Concurrent storage reservation lock (`SELECT ... FOR UPDATE` preventing overspend across 3 concurrent 20 MB requests against 50 MiB limit: 2 fulfilled, 1 rejected).
  - Reservation `releaseQuota` and TTL `expireStaleReservations` recovery.
  - Document upload (`DOCUMENT_STORAGE`) + deletion negative `UsageAdjustment`.
  - Plan upgrade via checkout + HMAC-SHA256 signed webhook unlocking `PRO` workflow & multi-agent delegation.
  - Parent/child multi-agent non-double-counting (`1` non-billable parent summary + `2` billable child events).
  - Organization/workspace/user usage endpoints + `POST .../reconcile` (`matched: true`, `discrepancies: []`).
  - Cross-tenant isolation (`403 Forbidden` for outsider across all organization usage & reconcile endpoints).
  - 30 concurrent usage ingestions (25 unique + 5 replays) completing in `269.7 ms`.
