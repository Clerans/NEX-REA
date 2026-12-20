# NEXVISION AI — Phase 7 / Stage 5: Identity & Authentication Threat Model

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  

| Threat | Mitigation | Verification |
|---|---|---|
| TOTP Secret Theft from DB | Encrypted at rest via `EnvelopeVault` (`AES-256-GCM`) with per-user AAD | Verified in `phase7-stage5-security.integration.test.ts` |
| TOTP Replay within 90s Window | `lastUsedTimeStep` persisted & checked with `step <= lastUsedTimeStep` | Verified in `securityPrimitives.test.ts` |
| Recovery Code Brute Force / Reuse | High-entropy codes, `HMAC-SHA256` stored, atomic `updateMany(..., usedAt: null)` | Concurrent race verified in `phase7-stage5-security.integration.test.ts` |
| Challenge Replay / Brute Force | Single-use `consumedAt`, 10m TTL, `attemptCount >= 5` lockout | Verified in `phase7-stage5-security.integration.test.ts` |
| Bypassing Session Revocation via Refresh | `refresh()` checks `revokedAt !== null` and revokes entire family on reuse | Verified in `phase7-stage5-security.integration.test.ts` |
| Bypassing Org MFA Policy via Old Session | `refresh()` blocks `PASSWORD_ONLY` tokens when org policy requires MFA | Verified in `phase7-stage5-security.integration.test.ts` |
| Account Enumeration on Reset | Generic `200` response for both existing and nonexistent emails | Verified in `phase7-stage5-security.integration.test.ts` |
| OIDC Login CSRF / Token Forgery / Auto-Link Takeover | Single-use Redis `state`+`nonce`, PKCE `S256`, JWKS RS256/ES256 verification, `allowAutoLink: false` default | Verified in `securityPrimitives.test.ts` & `phase7-stage5-security.integration.test.ts` |
