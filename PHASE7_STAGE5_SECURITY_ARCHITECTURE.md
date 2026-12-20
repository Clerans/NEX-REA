# NEXVISION AI — Phase 7 / Stage 5: Security Architecture

**Company:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Assurance Model, TOTP MFA, Recovery Codes, Session Governance, Step-Up Auth, Email/Password Recovery, and Federated Identity Boundary  

## 1. Centralized Authentication Assurance Model
Every `Session` tracks `assuranceLevel`:
- `PASSWORD_ONLY`: Password verified; MFA not yet satisfied.
- `MFA_VERIFIED`: Password + TOTP or single-use recovery code verified during login challenge.
- `STEP_UP_VERIFIED`: Recent MFA/password verification completed for a bound sensitive operation.
- `FEDERATED_AUTHENTICATED`: Verified via OIDC ID token signature, nonce, issuer, and audience checks.

`SecurityService.evaluateSessionAssurance` enforces:
1. If user belongs to any organization with `MFA_REQUIRED_FOR_ALL_MEMBERS`, or holds `OWNER`/`ADMIN`/`BILLING_ADMIN` in an organization with `MFA_REQUIRED_FOR_ADMINS`, a `PASSWORD_ONLY` session is denied (`403 MFA_REQUIRED`) on protected operations and blocked from refreshing into an unverified state.
2. Step-up operations (`MFA_DISABLE`, `RECOVERY_CODES_REGENERATE`, `PASSWORD_CHANGE`, `EMAIL_CHANGE`, `REVOKE_ALL_SESSIONS`, `ORG_SECURITY_POLICY_UPDATE`) require either a valid single-use `StepUpAuthorization` token or recent `mfaVerifiedAt` / `lastStepUpAt` within the configured step-up window (default 10 minutes), bound to the exact `userId` and `action`.

## 2. Cryptographic & Storage Boundaries
- **TOTP Secrets (RFC 6238):** Generated from 20 cryptographically random bytes (`crypto.randomBytes(20)`), Base32-encoded, and encrypted at rest using the existing `EnvelopeVault` (`AES-256-GCM` with `aad: "mfa:totp:<userId>"`). Plaintext TOTP secrets are returned **only** during `PENDING_ENROLLMENT` and never logged or returned after confirmation. Replay protection records `lastUsedTimeStep` to reject reuse of the same 30s TOTP code.
- **Recovery Codes:** 10 high-entropy codes (`XXXX-XXXX-XXXX`), displayed once upon enrollment/regeneration, stored exclusively as SHA-256 keyed hashes (`HMAC-SHA256(sessionSecret, code)`), and atomically consumed (`updateMany` where `usedAt: null`).
- **Challenges, Email Verification & Password Reset Tokens:** 32-byte CSPRNG tokens stored only as SHA-256 hashes with strict TTL (`10m` for MFA challenges, `24h` for email verification, `30m` for password reset) and single-use atomic consumption.
- **OIDC Boundary:** Authorization Code + PKCE (`S256`), signed `state` + `nonce`, JWKS RSA/ECDSA signature verification via `node:crypto`, strict `iss`/`aud`/`exp` checks, and explicit `FederatedIdentity` account linking (never auto-linking unverified email claims). SAML 2.0 architecture is documented as an explicit boundary without fake assertion acceptance.
