# PHASE 7 / STAGE 8 — Account & Security Onboarding Lifecycle Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Stage:** Phase 7 / Stage 8 — Enterprise Onboarding, Customer Activation & Product Adoption  

## 1. Account & Security Verification Gate

- Implemented inside `OnboardingService.completeStep` (`apps/api/src/onboarding/onboardingService.ts`) for step `account_security`.
- Mandatory step: `skipStep("account_security")` is blocked with HTTP `403` (`FORBIDDEN`).
- Server-validated completion: checks `User.emailVerifiedAt !== null` and `SecurityService.evaluateOrganizationMfaRequirement(userId)`.
  - If email is not verified or an organization requires MFA (`OrganizationMfaPolicy`) and `UserMfaConfiguration.status !== "ENABLED"`, completion is rejected with HTTP `409` (`CONFLICT`).
  - Client-supplied claims cannot bypass `account_security`.

## 2. Persistence & Session Resume

- `UserOnboardingProgress` stores `journeyType` (`INDIVIDUAL`, `TEAM`, `ENTERPRISE`), `status` (`OnboardingStatus`), `currentStep`, `completedStepsJson`, `skippedStepsJson`, `startedAt`, `firstInteractionAt`, `completedAt`, and `lastActivityAt`.
- `ensureProgressRow` handles concurrent `POST /api/v1/onboarding/start` calls via `P2002` idempotent fallback.
- Logout + re-login preserves progress and resumes from PostgreSQL state via `GET /api/v1/onboarding/status`.

## 3. Verification

- Verified in `apps/api/src/integration/phase7-stage8-onboarding.integration.test.ts`:
  - Concurrent `/start` requests create exactly one `UserOnboardingProgress` row.
  - Skipping `account_security` returns `403`; completing before email verification returns `409`.
  - After email verification + `account_security` completion, logout + login preserves `completedSteps`.
