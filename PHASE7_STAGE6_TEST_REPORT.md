# NEXVISION AI — Phase 7 / Stage 6: Test Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Test Runner:** Vitest v5.1.2  
**Execution Date:** 2026-12-20  

## 1. Verification Matrix
| Check | Scope | Result | Notes |
|---|---|---|---|
| `npm run typecheck` | All 19 workspaces | **Passed (0 errors)** | Strict TypeScript + `exactOptionalPropertyTypes: true` |
| `npm run build` | All 19 workspaces | **Passed (0 errors)** | `tsc` + `vite build` with lazy-loaded `/admin/*` chunks |
| `npm test` | Full monorepo suite | **46 files passed, 1 skipped (47 total); 116 tests passed, 5 skipped (121 total)** | Real PostgreSQL 16 + Redis 7 running; `real-providers.test.ts` (5 tests) skipped (opt-in live keys) |
| `npx prisma migrate status` | `prisma/migrations` | **Up to date (14 migrations)** | Includes `20261220132331_add_phase7_stage6_platform_admin_rbac` |

## 2. Stage 6 Integration & Security Suite (`phase7-stage6-admin.integration.test.ts`)
- Ordinary authenticated user & Organization `OWNER` denied (`403`) on `/api/v1/admin/*` and self-role-assignment.
- Unverified email or non-MFA (`PASSWORD_ONLY`) platform admin sessions denied (`403`).
- Least-privilege separation verified across `PLATFORM_SUPER_ADMIN`, `PLATFORM_SUPPORT`, `PLATFORM_BILLING_ADMIN`, and `PLATFORM_SECURITY_ADMIN`.
- Secret exclusion verified (`passwordHash`, `encryptedSecret`, `codeHash` absent from admin API JSON).
- Self-role-modification blocked (`403`); role assignment/revocation audited in `AuditLog`.
- Audited `BigInt` billing adjustment (`-500` minor units), pagination upper bound (`limit=500` -> `400`), org suspension/reactivation, and support-access governance (unapproved `403`, self-approve `403`, approved `200`, revoked `403`).
- Operational visibility verified on `/admin/providers`, `/admin/agents`, `/admin/jobs`, `/admin/config`, and `/admin/audit-logs`.
