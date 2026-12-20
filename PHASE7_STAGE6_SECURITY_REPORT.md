# NEXVISION AI — Phase 7 / Stage 6: Security Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Platform RBAC Isolation, Identity Assurance, Secret Redaction & Support Access Governance  

## 1. Verified Security Controls
1. **Strict Tenant-vs-Platform Isolation:** Verified in `phase7-stage6-admin.integration.test.ts` that an ordinary user and an organization `OWNER` (even with verified email & MFA) receive `403 FORBIDDEN` on `/api/v1/admin/*` and cannot assign platform roles.
2. **Identity Assurance Enforcement (`requirePlatformPermission`):** Platform administrators without `emailVerifiedAt` or without an `MFA_VERIFIED`/`STEP_UP_VERIFIED` session are denied (`403 FORBIDDEN`).
3. **Least-Privilege Separation:** `PLATFORM_SUPPORT` cannot access `/admin/billing` or `/admin/config`; `PLATFORM_BILLING_ADMIN` cannot access `/admin/security/events` or `/admin/config`; `PLATFORM_ADMIN` cannot modify self or last `PLATFORM_SUPER_ADMIN`.
4. **Zero Secret Exposure:** Explicit Prisma `select` projections exclude `passwordHash`, `encryptedSecret`, `codeHash`, `tokenHash`, and `encryptedDek` across all `/api/v1/admin/*` responses (verified via JSON assertions in `phase7-stage6-admin.integration.test.ts`).
5. **Support Access Governance:** Unapproved, self-approved, expired, and revoked `SupportAccessRequest` records are rejected (`403`), and every request/approval/revocation writes an immutable `AuditLog`.
6. **Append-Only Audit Trail:** No update or delete routes exist for `AuditLog` or `LoginSecurityEvent`.
