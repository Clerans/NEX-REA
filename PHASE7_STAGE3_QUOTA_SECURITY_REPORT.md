# NEXVISION AI — Phase 7 / Stage 3: Quota Security Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Pre-Execution Quota Enforcement, Concurrency Safety, Tenant Isolation & Secret Protection  

## 1. Pre-Execution Quota & Entitlement Enforcement
- **Deny-by-Default Feature Gates:** Before executing protected operations (`documents.upload`, `browser.research`, `workflows.execute`, `agents.execute`, `tools.execute`), `UsageQuotaService.reserveQuota` invokes `BillingService.assertOrganizationEntitlement`, throwing `403 FORBIDDEN` when the organization's active plan does not entitle the capability (e.g., `FREE` plan attempting `POST /api/v1/research` or `POST /api/v1/workflows/:id/run`).
- **Pre-Operation Capacity Reservation:** Numeric limits (such as `storage.max_bytes`) are enforced *before* writing to object storage or starting execution, throwing `429 RATE_LIMITED` when `used + reserved + requested > hardLimit`.

## 2. Concurrency & Race-Condition Protection
- Inside `UsageQuotaService.reserveQuota`, PostgreSQL acquires a row-level exclusive lock on the organization record via:
  ```sql
  SELECT id FROM organizations WHERE id = $1::uuid FOR UPDATE
  ```
  within a database transaction before summing `UsageEvent` (`isBillable: true`), `UsageAdjustment`, and active `UsageReservation` (`status = 'RESERVED' AND expiresAt > now()`).
- Verified with 3 concurrent `20,000,000n`-byte `DOCUMENT_STORAGE` reservation requests against a `FREE` plan limit (`50 MiB`): exactly 2 succeeded and 1 was rejected, proving zero concurrent overspend.
- **Leak & Failure Recovery:** Failed operations call `releaseQuota(reservationId)` (`RESERVED -> RELEASED`), and `apps/api/src/worker.ts` runs `expireStaleReservations()` every 30 seconds (`RESERVED -> EXPIRED` where `expiresAt < now()`).

## 3. Tenant Isolation & RBAC Enforcement
- Organization usage endpoints (`/api/v1/organizations/:orgId/usage*`) enforce `requireOrganizationPermission(prisma, "usage:read")` (and `"billing:manage"` on `POST .../reconcile`).
- Workspace usage endpoints (`/api/v1/workspaces/:workspaceId/usage*`) enforce `requireWorkspacePermission(prisma, "usage:read")`.
- User usage endpoint (`/api/v1/users/me/usage`) strictly scopes queries to `req.principal!.userId`.
- Verified in `phase7-stage3-usage.integration.test.ts`: an authenticated outsider receives `403 FORBIDDEN` across all organization usage and reconciliation endpoints.

## 4. Secret & Credential Hygiene
- `UsageEvent.metadataJson` stores only structured operational context (e.g., `conversationId`, `filename`, `pagesVisited`, `profileSlug`). No provider API keys, session tokens, cookies, or authorization headers are ever passed to `UsageQuotaService`.
