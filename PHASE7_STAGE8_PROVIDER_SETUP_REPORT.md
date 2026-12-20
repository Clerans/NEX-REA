# PHASE 7 / STAGE 8 — AI Provider Setup & Connection Verification Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Stage:** Phase 7 / Stage 8 — Enterprise Onboarding, Customer Activation & Product Adoption  

## 1. Encrypted Provider Credential Storage

- Onboarding reuses the existing workspace vault endpoints (`POST /api/v1/workspaces/:workspaceId/providers`) backed by `ProviderVaultService` (`AES-256-GCM` envelope encryption).
- Plaintext API keys are never returned in API responses or persisted in `UserOnboardingProgress` or `OnboardingStepEvent` metadata.
- `GET /api/v1/onboarding/providers` returns only masked metadata (`id`, `workspaceId`, `label`, `keyMask`, `lastVerifiedAt`, `provider`).

## 2. Non-Destructive Connection Test (`POST /api/v1/onboarding/workspaces/:workspaceId/providers/:credentialId/test`)

- Protected by `requireWorkspacePermission("providers.manage")`.
- Decrypts the credential strictly in memory via `vaultService.decryptCredentialForDispatch` and calls `adapter.listModels(...)` using the SSRF-protected provider adapter.
- On success: updates `ProviderCredential.lastVerifiedAt`, records an idempotent `OnboardingStepEvent` (`onboarding.provider.configured`), and returns `{ ok: true, providerSlug, modelCount }`.
- On failure: returns HTTP `422` (`{ ok: false, providerSlug, error }`) without falsely marking `provider_setup` complete.

## 3. Verification

- Verified in `apps/api/src/integration/phase7-stage8-onboarding.integration.test.ts`:
  - Secret API key is absent from `POST /api/v1/workspaces/:workspaceId/providers` response JSON.
  - Invalid/unreachable credential connection test returns `422` with `ok: false`.
