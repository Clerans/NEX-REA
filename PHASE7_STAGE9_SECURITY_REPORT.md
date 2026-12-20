# PHASE 7 / STAGE 9 — Security & Financial Integrity Regression Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Preserved Security & Financial Guarantees

- **Zero Auth/RBAC Caching:** `SafeTtlCache` is restricted strictly to public/static catalogs (`plans`, `providers/registry`). Session revocation, MFA checks, organization suspension, workspace archival, and provider key decryption remain authoritative against PostgreSQL.
- **Concurrent Idempotency Fix:** Resolved a TOCTOU race in `OnboardingService.createOnboardingOrganization` (`apps/api/src/onboarding/onboardingService.ts`) by claiming `OnboardingStepEvent` (`@@unique([userId, eventKey])`) inside the PostgreSQL transaction. Verified with 5 concurrent identical requests producing exactly 1 organization.
- **Financial & Usage Integrity:** Existing Stage 2 (`BigInt` minor-unit billing, webhook signature + deduplication) and Stage 3 (`FOR UPDATE` quota reservations, `idempotencyKey` usage deduplication, parent/child non-double-counting) tests continue to pass without relaxation.
- **Backup Security:** `backup-postgres.ps1` and `restore-verify-isolated.ps1` contain zero hardcoded credentials and never store encryption keys with database dumps.
