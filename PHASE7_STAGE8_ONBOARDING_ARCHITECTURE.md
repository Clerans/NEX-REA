# NEXVISION AI — Phase 7 / Stage 8: Onboarding Architecture

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Persistent Onboarding Lifecycle, Server-Validated Activation, Provider Connection Testing, Notifications & Analytics  

## 1. Onboarding Lifecycle & States
`OnboardingStatus` enum:
- `NOT_STARTED`
- `IN_PROGRESS`
- `EMAIL_VERIFICATION_REQUIRED`
- `SECURITY_SETUP_REQUIRED`
- `ORGANIZATION_SETUP_REQUIRED`
- `WORKSPACE_SETUP_REQUIRED`
- `PROVIDER_SETUP_REQUIRED`
- `FIRST_INTERACTION_REQUIRED`
- `COMPLETED`
- `SKIPPED`

Step IDs:
1. `account_security` (mandatory if unverified email or org mandates MFA)
2. `organization_setup` (optional for individual users with personal workspace; supports create or join; tracks optional business profile metadata)
3. `workspace_setup` (verified against actual `Workspace` / `WorkspaceMember` ownership)
4. `plan_review` (reads real `BillingService.listPlans()` & org entitlements)
5. `provider_setup` (verified against `ProviderCredential` in vault; includes non-destructive connection test)
6. `first_interaction` (verified ONLY when a real `Generation` with `status === "COMPLETED"` exists for the user—never from page visits or fake responses!)
7. `team_invitations` (optional, uses `TenancyService` hashed single-use invitations)
8. `feature_tour` (optional, skippable, persisted in `UserOnboardingProgress`)

## 2. Server-Side Validation & Idempotency
- Every `POST /api/v1/onboarding/steps/:stepId/complete` verifies domain state in PostgreSQL before recording `OnboardingStepEvent` (`@@unique([userId, eventKey])` for idempotent analytics).
- Mandatory security steps (`account_security` when org MFA is required or email is unverified when policy requires) cannot be skipped (`403` / `400`).
- `UserOnboardingProgress` stores zero secrets, recovery codes, or raw prompts.
