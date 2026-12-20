# NEXVISION AI — Phase 7 / Stage 8: Initial Onboarding Audit

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `00cebbe`  
**Audit Date:** 2026-12-20  

## 1. Existing Onboarding Touchpoints
- **Registration & Personal Workspace (`AuthService.register`):** Automatically creates `User`, a default `PERSONAL` `Workspace`, `Session`, and `AuditLog`.
- **Security & Identity (`SecurityService`):** Email verification (`POST /auth/email/verification/{request,confirm}`), TOTP MFA enrollment/confirmation (`POST /auth/mfa/{enroll,confirm}`), recovery codes, and `OrganizationSecurityPolicy` (`MFA_OPTIONAL | MFA_REQUIRED_FOR_ADMINS | MFA_REQUIRED_FOR_ALL_MEMBERS`).
- **Tenancy & Invitations (`TenancyService`):** Organization creation (`POST /organizations`), workspace creation (`POST /workspaces`), and hashed single-use invitations (`POST /organizations/:orgId/invitations`, `POST /invitations/accept`).
- **Billing & Usage (`BillingService`, `UsageQuotaService`):** 6 configurable plan tiers (`FREE`..`ENTERPRISE`), authoritative entitlements, and `UsageEvent` metering.
- **Provider Vault (`ProviderVaultService`):** `POST /workspaces/:workspaceId/providers` encrypting API keys via `EnvelopeVault` (`AES-256-GCM`).
- **AI Interaction (`ConversationOrchestrator`):** Real SSE streaming + `Generation` (`COMPLETED`) + `BillingUsageRecord`/`UsageEvent` persistence.

## 2. Gaps Addressed in Stage 8
1. **No Persistent Onboarding Lifecycle:** Users have no `UserOnboardingProgress` record, resume state, step validation, or activation milestone tracking (`FIRST_INTERACTION_REQUIRED` -> `COMPLETED`).
2. **No Server-Validated Step Orchestration:** Need `/api/v1/onboarding/*` endpoints that derive/verify completion from actual domain tables (`emailVerifiedAt`, `UserMfaConfiguration`, `OrganizationMembership`, `Workspace`, `ProviderCredential`, `Generation { status: "COMPLETED" }`)—never trusting client-supplied completion claims.
3. **No Non-Destructive Provider Connection Test:** `ProviderVaultService` stores credentials but has no onboarding connection-test endpoint validating adapter connectivity without returning plaintext secrets.
4. **No Onboarding Analytics / Notifications Boundary:** Need idempotent `OnboardingStepEvent` & `OnboardingNotification` tracking + safe `/admin` activation funnel metrics.
5. **No Guided Frontend `/onboarding` Flow or Contextual Tour:** Need responsive `/onboarding` wizard, checklist, and skippable feature discovery tour.
