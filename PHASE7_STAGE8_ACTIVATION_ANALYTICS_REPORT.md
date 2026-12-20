# PHASE 7 / STAGE 8 — Activation Milestones & Funnel Analytics Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Stage:** Phase 7 / Stage 8 — Enterprise Onboarding, Customer Activation & Product Adoption  

## 1. First AI Interaction Milestone

- Step `first_interaction` (`POST /api/v1/onboarding/first-interaction/complete` or `POST /api/v1/onboarding/steps/first_interaction/complete`) is mandatory and cannot be skipped (`403`).
- `OnboardingService` queries PostgreSQL for a real `Generation` record owned by `userId` with `status: "COMPLETED"`.
- If none exists, returns HTTP `409`. Once a completed generation exists, records `firstInteractionAt`, deduplicates `OnboardingStepEvent` (`step.completed.first_interaction`), and advances onboarding.

## 2. Funnel Event Ledger & Notifications

- `OnboardingStepEvent` enforces `@@unique([userId, eventKey])` so repeated step completions or milestone triggers never inflate funnel counts.
- `OnboardingNotification` records idempotent lifecycle notifications (`@@unique([userId, notificationKey])`, e.g., `DEFERRED_NO_PROVIDER` when no outbound email provider is configured).

## 3. Platform Activation Analytics (`GET /api/v1/admin/onboarding/analytics`)

- Protected by `requirePlatformPermission("platform.dashboard.read")` (requires verified email + MFA + platform role).
- Aggregates real PostgreSQL counts: `totalJourneys`, `completedJourneys`, `firstInteractionCount`, `verifiedUsers`, `completionRate`, `firstInteractionRate`, and grouped `eventCounts`.

## 4. Verification

- Verified in `apps/api/src/integration/phase7-stage8-onboarding.integration.test.ts`:
  - `first_interaction` rejects (`409`) until a `COMPLETED` `Generation` exists, then deduplicates `OnboardingStepEvent` to `1` row across repeated calls.
  - `GET /api/v1/admin/onboarding/analytics` returns `403` for normal users and `200` with live counts for MFA-verified `PLATFORM_SUPER_ADMIN`.
