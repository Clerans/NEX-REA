# NEXVISION AI — Phase 7 / Stage 5: Initial Authentication Security Audit

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `ae83dd2`  
**Audit Date:** 2026-12-20  

## 1. Existing Authentication & Session Architecture
- **Password Hashing (`@nexvision/shared`):** Node.js `crypto.scrypt` with random 16-byte salts (`hashPassword` / `verifyPassword`).
- **Access & Refresh Tokens (`apps/api/src/auth/tokens.ts`):** HMAC-SHA256 signed JWT-style access tokens (`nv_access` HTTP-only cookie + Bearer header support) and opaque 256-bit refresh tokens (`nv_refresh` HTTP-only cookie scoped to `/api/v1/auth`) stored only as SHA-256 hashes (`refreshTokenHash`) in `sessions`.
- **Stateful Session Verification (`apps/api/src/middleware/authenticate.ts`):** Queries `prisma.session` by `sid` on every authenticated request, checking `revokedAt === null`, `expiresAt > now`, and `user.isActive === true`.
- **Refresh-Token Rotation & Reuse Detection (`apps/api/src/auth/authService.ts`):**
  - Atomically revokes the old session (`where: { id, revokedAt: null, replacedBySessionId: null }`) and issues a new session sharing `familyId`.
  - Presenting an already-rotated or revoked refresh token revokes the entire `familyId` (`revokedReason: "refresh_token_reuse_detected"`).
- **Brute-Force & Rate Limiting:** Redis-backed `LoginBruteForceGuard` + `authRateLimiter`.

## 2. Refresh-Token & Session Security Review Findings (Stage 5H)
1. **Revocation Integrity:** `refresh()` checks `existing.revokedAt !== null` before rotating, so `logoutSession()` and `revokeAllSessions()` cannot be bypassed by presenting a previously issued refresh token.
2. **Gap — Assurance & Org Policy Enforcement Across Refresh:** `Session` currently lacks `assuranceLevel` (`PASSWORD_ONLY`, `MFA_VERIFIED`, `STEP_UP_VERIFIED`, `FEDERATED_AUTHENTICATED`) and `mfaVerifiedAt`. When an organization enables `MFA_REQUIRED_FOR_ADMINS` or `MFA_REQUIRED_FOR_ALL_MEMBERS`, existing `PASSWORD_ONLY` sessions could otherwise continue refreshing indefinitely without MFA enforcement.
3. **Gap — Individual Session Listing & Selective Revocation:** `AuthService` supports `logoutSession` and `revokeAllSessions`, but lacks `GET /auth/sessions`, `DELETE /auth/sessions/:sessionId`, `POST /auth/sessions/revoke-others`, and parsed device/browser metadata.

## 3. Identified Enterprise Identity Gaps
- **No TOTP MFA or Recovery Codes:** No `UserMfaConfiguration`, encrypted TOTP secret storage, single-use challenge flow, or hashed single-use recovery codes.
- **No Email Verification or Password Reset/Recovery:** `User` lacks `emailVerifiedAt`; no hashed single-use email verification or password reset tokens.
- **No Step-Up Authentication:** Sensitive operations (disabling MFA, regenerating recovery codes, changing password/email, revoking all sessions, modifying org MFA policy) do not verify recent authentication / MFA step-up.
- **No Organization Security Policies:** No `OrganizationSecurityPolicy` (`MFA_OPTIONAL`, `MFA_REQUIRED_FOR_ADMINS`, `MFA_REQUIRED_FOR_ALL_MEMBERS`).
- **No Dedicated Login Security Event Ledger:** Auth events go to `AuditLog`, lacking structured `LoginSecurityEvent` tracking for user-facing login activity.
- **No OIDC / SAML Enterprise Boundary:** No PKCE/state/nonce OIDC flow or documented SAML SP/IdP contract.
