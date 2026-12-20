# NEXVISION AI — Phase 7 / Stage 6: Admin Architecture

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**API Namespace:** `/api/v1/admin/*`  
**Frontend Namespace:** `/admin/*`  

## 1. Backend Modularity
- **`apps/api/src/admin/platformRbac.ts`:**
  - Defines the 5 platform roles and 19 granular `platform.*` permissions, idempotent `ensurePlatformRbacSeedData(prisma)` seeding, `requirePlatformPermission(prisma, permission, opts?)` middleware (checking `PlatformAdminMembership`, `emailVerifiedAt`, `Session.assuranceLevel`, and optional step-up freshness), and `PlatformGovernanceService` (role assignment/revocation, last-super-admin guard, support-access request/approval/revocation, typed `PlatformConfiguration` updates).
- **`apps/api/src/routes/admin.ts`:**
  - Mounts `/api/v1/admin/*` routes reusing `TenancyService`, `BillingService`, `UsageQuotaService`, `RoutingIntelligenceService`, `SecurityService`, and BullMQ `Queue<DocumentJobPayload>` (`nexvision-document-ingestion`), enforcing pagination limits (`limit <= 100`), never returning password hashes, TOTP secrets, recovery hashes, tokens, or provider API keys.
  - Read-only / append-only `AuditLog` and `LoginSecurityEvent` views (no edit/delete routes exposed).

## 2. Support Access Governance Boundary
- `SupportAccessRequest` models `operatorUserId`, `targetOrganizationId`, `scope` (`READ_ONLY_METADATA`), `reason`, `status` (`PENDING`, `APPROVED`, `REJECTED`, `REVOKED`, `EXPIRED`), `approvedByUserId`, `expiresAt`, and `revokedAt`.
- Unapproved, expired, or revoked requests are strictly rejected. Direct customer prompt/conversation content impersonation is **explicitly deferred** to preserve tenant confidentiality.

## 3. Frontend Administration Console (`/admin/*`)
- Dedicated `AdminLayout` with permission-filtered sidebar navigation and lazy-loaded views under `/admin`, `/admin/organizations`, `/admin/organizations/:orgId`, `/admin/users`, `/admin/users/:userId`, `/admin/billing`, `/admin/usage`, `/admin/providers`, `/admin/agents`, `/admin/jobs`, `/admin/security`, `/admin/audit`, `/admin/config`, `/admin/roles`, and `/admin/support-access` (built as cohesive, data-driven console views powered by real `/api/v1/admin/*` queries and mutations).
