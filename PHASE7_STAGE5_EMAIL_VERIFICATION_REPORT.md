# NEXVISION AI — Phase 7 / Stage 5: Email Verification & Account Recovery Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `apps/api/src/auth/securityService.ts`, `apps/api/src/routes/auth.ts`  

## 1. Email Verification
- `POST /api/v1/auth/email/verification/request`: Generates a 32-byte CSPRNG token, invalidates prior unconsumed tokens, stores only SHA-256 `tokenHash` in `email_verification_tokens` (24h TTL), and dispatches through `SecurityEmailNotifier` (no-op logger when SMTP is not configured; `testVerificationToken` returned only when `NODE_ENV === "test"`).
- `POST /api/v1/auth/email/verification/confirm`: Binds verification to `req.principal!.userId` and current `user.email`, atomically consuming the token (`updateMany` where `consumedAt: null`) and setting `user.emailVerifiedAt`.

## 2. Password Reset & Step-Up Password Change
- `POST /api/v1/auth/password/reset/request`: Returns an identical generic response regardless of whether the email exists (preventing account enumeration), storing SHA-256 hashed 30m tokens in `password_reset_tokens`.
- `POST /api/v1/auth/password/reset/confirm`: Atomically consumes the reset token, re-hashes password with `scrypt`, revokes **all** active sessions (`revokedReason: "password_reset"`), and logs `PASSWORD_RESET`.
- `POST /api/v1/auth/password/change`: Requires step-up verification (current password + TOTP if MFA enabled) and revokes all other active sessions.
- **Production Note:** No external SMTP provider is configured in this repository; production deployments must wire a real `SecurityEmailNotifier` implementation before enabling public self-service email/password delivery.
