# PHASE 7 / STAGE 8 — Organization & Workspace Onboarding Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Stage:** Phase 7 / Stage 8 — Enterprise Onboarding, Customer Activation & Product Adoption  

## 1. Organization Creation (`POST /api/v1/onboarding/organization`)

- Validates `name`, optional `industry`, `companySize`, `country`, `intendedUsage`, and `idempotencyKey` via Zod (`apps/api/src/routes/onboarding.ts`).
- `OnboardingService.createOnboardingOrganization`:
  - Deduplicates via `OnboardingStepEvent` (`eventKey: org.created.<idempotencyKey>`) so retries return HTTP `200` with `deduplicated: true` instead of creating duplicate organizations.
  - Creates `Organization`, assigns the creator `OWNER` membership in `OrganizationMembership`, initializes `OrganizationSecurityPolicy`, and emits an `AuditLog` entry.
  - Stores safe metadata on `UserOnboardingProgress` without exposing secrets.

## 2. Workspace Creation (`POST /api/v1/onboarding/workspace`)

- `OnboardingService.createOnboardingWorkspace`:
  - For organization workspaces (`organizationId` provided), enforces `resolveOrganizationAccess` and `assertPermission(..., "workspaces.write")` server-side.
  - Unauthorized users attempting to create a workspace in another user's organization receive HTTP `403`.
  - Creates `Workspace` + `WorkspaceMember` (`OWNER`) inside a database transaction.

## 3. Verification

- Verified in `apps/api/src/integration/phase7-stage8-onboarding.integration.test.ts`:
  - Idempotent organization creation returns `201` then `200` (`deduplicated: true`) with identical `organization.id`.
  - Cross-tenant workspace creation by User B in User A's organization returns `403`.
