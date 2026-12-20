# NEXVISION AI — Phase 7 / Stage 5: Session & Refresh-Token Security Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Modules:** `apps/api/src/auth/{authService.ts,securityService.ts}`, `apps/api/src/middleware/authenticate.ts`  

## 1. Refresh-Token Review & Remediation
- **Revocation Enforcement:** `AuthService.refresh` checks `existing.revokedAt !== null || existing.replacedBySessionId !== null` and revokes the entire `familyId` on replay (`refresh_token_reuse_detected`).
- **Assurance & Org Policy Preservation:** `Session` now tracks `assuranceLevel` (`PASSWORD_ONLY`, `MFA_VERIFIED`, `STEP_UP_VERIFIED`, `FEDERATED_AUTHENTICATED`), `mfaVerifiedAt`, `lastStepUpAt`, `deviceBrowser`, `deviceOs`, and `deviceType`. `refresh()` preserves assurance across rotation and **blocks** `PASSWORD_ONLY` refresh (`403`) if an organization now enforces MFA for that user.

## 2. Session Visibility & Revocation
- `GET /api/v1/auth/sessions`: Lists active, non-revoked, non-expired sessions with `isCurrent`, parsed device/browser/OS, IP, `assuranceLevel`, and `lastUsedAt`.
- `DELETE /api/v1/auth/sessions/:sessionId`, `POST /api/v1/auth/sessions/revoke-others`, and `POST /api/v1/auth/sessions/revoke-all`: Server-side `revokedAt` updates immediately checked by `authenticate.ts` and `refresh()`, plus `LoginSecurityEvent` logging.
- Password resets (`confirmPasswordReset`) revoke all active sessions; password changes (`changePassword`) revoke all other sessions.
