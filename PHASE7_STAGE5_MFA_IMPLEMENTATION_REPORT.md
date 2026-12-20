# NEXVISION AI — Phase 7 / Stage 5: MFA Implementation Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `apps/api/src/auth/{securityPrimitives.ts,securityService.ts}`, `apps/api/src/routes/auth.ts`  

## 1. TOTP (RFC 6238)
- Generates 20-byte CSPRNG secrets (`crypto.randomBytes(20)`), Base32-encoded, and encrypted at rest using `EnvelopeVault.encrypt` (`AES-256-GCM` with `workspaceId: userId, providerId: "mfa-totp"` AAD binding).
- Lifecycle: `DISABLED -> PENDING_ENROLLMENT -> ENABLED`. Plaintext secrets are returned **only** during `POST /api/v1/auth/mfa/enroll` and never logged or returned after `POST /api/v1/auth/mfa/confirm`.
- Replay & Drift: `verifyTotpCode` uses `timingSafeEqual` across a `±1` 30-second window and rejects any `step <= lastUsedTimeStep`.
- Disablement (`POST /api/v1/auth/mfa/disable`) requires step-up authentication (current password + TOTP) and is blocked if an organization requires MFA for the user.

## 2. Single-Use Recovery Codes & Challenge Flow
- Generates 10 high-entropy codes (`XXXX-XXXX-XXXX`), displayed once, stored exclusively as `HMAC-SHA256(sessionSecret, normalizedCode)` hashes in `mfa_recovery_codes`.
- Atomically consumed via `updateMany({ where: { userId, codeHash, usedAt: null }, data: { usedAt: now } })`—verified under concurrent `Promise.all` requests in `phase7-stage5-security.integration.test.ts` (1 succeeded, 1 rejected).
- Login with MFA enabled issues a single-use `AuthenticationChallenge` (`10m` TTL, max 5 attempts) without setting session cookies until `POST /api/v1/auth/mfa/verify` succeeds.
