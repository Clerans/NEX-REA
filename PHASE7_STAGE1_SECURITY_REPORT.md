# PHASE 7 — STAGE 1 SECURITY REPORT

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Enterprise Multi-Tenancy (Roles, Invitations, Ownership Transfer, Suspension, Archival)  

---

## 1. Verified Security Controls

1. **Cryptographic Invitation Tokens (`tenancyService.ts`):**
   - 32-byte CSPRNG `base64url` tokens; only SHA-256 hashes stored in `organization_invitations.token_hash`.
   - Verified with `crypto.timingSafeEqual`; raw tokens are never logged or persisted.
   - Single-use atomic claim via conditional `updateMany({ where: { id, status: "PENDING", expiresAt: { gt: now } } })` inside `$transaction` prevents concurrent double-acceptance races.
   - Email-bound acceptance (`user.email === invitation.email`) and suspension block (`403` if org `SUSPENDED`).
2. **Role Separation & Non-Escalation (`seed.ts`, `policy.ts`, `organizations.ts`):**
   - `BILLING_ADMIN` is isolated to `billing:read`, `billing:manage`, `usage:read`, `audit:read`, `org:read`, `workspace:read` — blocked (`403`) from `org:members:manage`, `conversation:write`, and `agent:run`.
   - `ADMIN` cannot invite or promote to `OWNER`; last active `OWNER` cannot be demoted or deleted (`409`).
3. **Workspace Access Intersection (`computeEffectiveWorkspacePermissions`):**
   - Effective permissions intersect organization membership permissions with `WorkspaceMember.role` (`OWNER` / `ADMIN` / `EDITOR` / `VIEWER`).
   - Cross-organization user assignment to a workspace is rejected (`403`).
4. **Atomic Ownership Transfer:**
   - Initiated only by active `OWNER` on an `ACTIVE` org; accepted only by designated `toUserId` inside a `$transaction` downgrading `fromUserId` to `ADMIN` and promoting `toUserId` to `OWNER`.
5. **Organization Suspension & Workspace Archival:**
   - Enforced centrally in `resolveOrganizationAccess` and `resolveWorkspaceAccess` (and therefore automatically enforced in API routes and background `tickDueSchedules` worker runs).
   - Archived workspaces strip all write/execute/run permissions while preserving read/audit and `workspace:archive` (restore).
6. **Audit Trail:**
   - All 14 lifecycle/membership operations emit structured `AuditLog` rows without logging secrets or raw tokens.

## 2. Unresolved / Future Stage Items
- Outbound email delivery uses `createNoopInvitationNotifier` (`InvitationNotificationPort` boundary) until an SMTP/email provider is configured in Stage 8/10.
- Platform-level admin (`PLATFORM_ADMIN`) is scoped to Stage 6.
