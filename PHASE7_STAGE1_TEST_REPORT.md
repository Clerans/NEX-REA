# PHASE 7 — STAGE 1 TEST REPORT

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-18  

---

## 1. Stage 1 Unit Tests (`apps/api/src/tenancy/tenancy.test.ts`)
- **Result:** `3 passed (3)`
- Covered: CSPRNG invitation token generation + SHA-256 hashing + `timingSafeEqual` verification, `BILLING_ADMIN` permission isolation, `computeEffectiveWorkspacePermissions` (org+workspace intersection + archived workspace write stripping).

## 2. Stage 1 Integration & Security Tests (`apps/api/src/integration/phase7-stage1-tenancy.integration.test.ts`)
- **Result:** `1 passed (1)` (`2008ms` against real PostgreSQL 16 + Redis 7 + Express 5)
- Covered:
  - Token-based invitation creation (raw token never stored in DB), duplicate active invitation (`409`), email mismatch (`403`), concurrent double-accept race (`[200, 409]`), token replay (`409`), revoked invitation rejection (`409`).
  - `BILLING_ADMIN` blocked from conversation writes (`403`) and member invitations (`403`).
  - Role escalation (`ADMIN` -> `OWNER` blocked `403`) and last-`OWNER` deletion blocked (`409`).
  - Cross-org workspace member assignment blocked (`403`) and Workspace `VIEWER` blocked from project writes (`403`).
  - Workspace archival (`403` on writes) & restoration; Organization suspension (`403` on workspace access) & reactivation.
  - Atomic ownership transfer (`fromUserId` downgraded to `ADMIN`, `toUserId` promoted to `OWNER`).
  - AuditLog verification across all 10 lifecycle/membership actions.

## 3. Full Monorepo Regression & Build Verification
- `npm run typecheck`: **Passed (0 errors across 18 workspaces)**
- `npm run build`: **Passed (0 errors across 18 workspaces)**
- `npm test` (`vitest run`): **37 test files passed | 1 skipped (38)**; **95 tests passed | 5 skipped (100)**.
  - *Skipped:* `apps/api/src/integration/real-providers.test.ts` (5 opt-in live-provider tests skipped due to absent live cloud API keys in `.env`).
