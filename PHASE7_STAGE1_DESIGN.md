# PHASE 7 — STAGE 1 DESIGN: ENTERPRISE MULTI-TENANCY

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Baseline Commit:** `e292b9a`  
**Stage:** Phase 7 / Stage 1A — Architecture & Security Design  

---

## 1. Existing Architecture Review

Inspected files:
- `prisma/schema.prisma`: `Organization`, `OrganizationMembership`, `Workspace`, `Role`, `Permission`, `RolePermission`, `AuditLog`.
- `apps/api/src/db/seed.ts`: `PERMISSIONS` (36 permissions) and `SYSTEM_ROLE_PERMISSIONS` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).
- `apps/api/src/rbac/policy.ts`: `resolveWorkspaceAccess`, `resolveOrganizationAccess`, `resolveProjectAccess`, `assertPermission`.
- `apps/api/src/middleware/authorize.ts`: `requireWorkspacePermission`, `requireOrganizationPermission`.
- `apps/api/src/routes/organizations.ts` & `apps/api/src/routes/workspaces.ts`.
- `apps/web/src/pages/AccountSettingsPage.tsx`.

### Current Gaps
1. `Organization` has no `status` (`ACTIVE` / `SUSPENDED`), and `Workspace` has no `status` (`ACTIVE` / `ARCHIVED`).
2. `SYSTEM_ROLE_PERMISSIONS` lacks `BILLING_ADMIN`, `billing:read`, `billing:manage`, `org:invitations:manage`, `org:ownership:transfer`, `org:suspend`, `workspace:members:manage`, `workspace:archive`.
3. `WorkspaceMember` does not exist; all org members currently inherit org-wide permissions across every org workspace without per-workspace scoping (`OWNER`, `ADMIN`, `EDITOR`, `VIEWER`).
4. `POST /organizations/:orgId/members` adds existing users directly without an invitation token/acceptance handshake, and there is no `DELETE /:orgId/members/:memberId`, ownership transfer, suspension, or workspace archival.

---

## 2. Proposed Schema Modifications (Additive Migration)

1. **New Enums:**
   - `OrganizationStatus`: `ACTIVE | SUSPENDED`
   - `WorkspaceStatus`: `ACTIVE | ARCHIVED`
   - `WorkspaceRole`: `OWNER | ADMIN | EDITOR | VIEWER`
   - `InvitationStatus`: `PENDING | ACCEPTED | EXPIRED | REVOKED`
   - `OwnershipTransferStatus`: `PENDING | ACCEPTED | CANCELLED | EXPIRED`
2. **Extended Models:**
   - `Organization`: `status OrganizationStatus @default(ACTIVE)`, `suspendedAt DateTime?`, `suspendedReason String? @db.VarChar(500)`.
   - `Workspace`: `status WorkspaceStatus @default(ACTIVE)`, `archivedAt DateTime?`.
3. **New Models:**
   - `WorkspaceMember`: `id`, `workspaceId`, `organizationMembershipId` (nullable only for `PERSONAL`, required for `ORGANIZATION` workspaces — enforced in service + DB FK), `userId`, `role WorkspaceRole`, `createdAt`, `updatedAt`. Unique `(workspaceId, userId)`. Cascade delete on `Workspace`, `OrganizationMembership`, `User`.
   - `OrganizationInvitation`: `id`, `organizationId`, `email`, `roleKey` (`ADMIN | BILLING_ADMIN | MEMBER`), `tokenHash` (`@unique`, SHA-256 hex), `status` (`InvitationStatus`), `invitedById`, `acceptedByUserId?`, `expiresAt`, `acceptedAt?`, `revokedAt?`, `createdAt`. Index `(organizationId, email, status)`, `(expiresAt)`.
   - `OwnershipTransferRequest`: `id`, `organizationId`, `fromUserId`, `toUserId`, `status` (`OwnershipTransferStatus`), `expiresAt`, `acceptedAt?`, `cancelledAt?`, `createdAt`. Index `(organizationId, status)`.

---

## 3. Organization Role Hierarchy & Permission Matrix

**Roles:** `OWNER` > `ADMIN` > `BILLING_ADMIN` > `MEMBER` (keeping `VIEWER` system role for backward compatibility with existing tests).

| Permission Key | `OWNER` | `ADMIN` | `BILLING_ADMIN` | `MEMBER` |
|---|---|---|---|---|
| `org:read`, `workspace:read` | Yes | Yes | Yes | Yes |
| `org:manage`, `org:members:manage`, `org:invitations:manage` | Yes | Yes (cannot touch `OWNER`) | No | No |
| `org:ownership:transfer`, `org:suspend` | Yes | No | No | No |
| `billing:read`, `billing:manage` | Yes | No | Yes | No |
| `workspace:manage`, `workspace:members:manage`, `workspace:archive` | Yes | Yes | No | No |
| `audit:read` | Yes | Yes | Yes (billing-scoped) | No |
| AI/Project/Tool/Agent/Workflow work (`conversation:*`, `project:*`, `agent:*`, etc.) | Yes | Yes | No (`read` only) | Yes |

- **Non-escalation:** `ADMIN` cannot invite/promote to `OWNER` or demote/remove `OWNER`.
- **Last-owner invariant:** `OWNER` cannot leave, be removed, or be demoted; ownership changes only via atomic `OwnershipTransferRequest`.

---

## 4. Workspace Role Hierarchy & Effective Permission Resolution

**Workspace Roles:** `OWNER`, `ADMIN`, `EDITOR`, `VIEWER`.

### Effective Permission Calculation
For `ORGANIZATION` workspaces in `resolveWorkspaceAccess(prisma, userId, workspaceId)`:
1. Verify `Organization.status === "ACTIVE"` (unless `allowSuspendedRead` is explicitly passed by org recovery endpoints; otherwise throw `403 ORG_SUSPENDED`).
2. Verify active `OrganizationMembership` (`status === "ACTIVE"`).
3. Check `WorkspaceMember` rows for `(workspaceId, userId)`:
   - If `WorkspaceMember` rows exist for that workspace (or an explicit `WorkspaceMember` row exists for `userId`):
     - `org.role === "OWNER"` retains administrative access; otherwise `userId` **must** have a `WorkspaceMember` row (`403` if absent).
     - Effective permissions = **intersection** of `OrganizationMembership` role permissions and `WorkspaceMember` role permissions (`OWNER` full ws, `ADMIN` ws + members + settings, `EDITOR` create/modify resources, `VIEWER` read-only).
   - If no `WorkspaceMember` rows exist yet on a legacy org workspace (backward compatibility), org role permissions apply until workspace membership is configured, while `Workspace.status === "ARCHIVED"` blocks all mutating/execution permissions.
4. **Archival enforcement:** When `Workspace.status === "ARCHIVED"`, `resolveWorkspaceAccess` strips all write/execute permissions (`*:write`, `*:manage`, `*:delete`, `agent:run`, `tool:execute`, `research:run`, `coding:*`, `workflow:run`, `schedule:manage`), permitting only read/audit and `workspace:archive` (restore) for authorized workspace `OWNER`/`ADMIN` or org `OWNER`/`ADMIN`.

---

## 5. Invitation Lifecycle & Security

1. **Creation (`POST /api/v1/organizations/:orgId/invitations`):**
   - Rejects if org is `SUSPENDED`.
   - Rejects if `roleKey === "OWNER"` (ownership only via transfer) or `email` already has an active member or `PENDING` non-expired invitation (`409`).
   - Generates `32`-byte CSPRNG token (`base64url`), stores only `sha256(token)` in `tokenHash`, returns raw token once in the API response (for caller/notification adapter) and never logs or persists it.
   - Notification delivery boundary: `InvitationNotificationPort` interface (defaults to structured no-op logger without fake email claims).
2. **Validation & Acceptance (`GET /api/v1/invitations/:token`, `POST /api/v1/invitations/:token/accept`):**
   - Looks up by `sha256(token)` + constant-time `timingSafeEqual` verification.
   - Checks `status === "PENDING"`, `expiresAt > now`, `organization.status === "ACTIVE"`, and authenticated `user.email.toLowerCase() === invitation.email.toLowerCase()` (`403` on mismatch).
   - **Race-safe atomic transaction:** `updateMany({ where: { id, status: "PENDING" }, data: { status: "ACCEPTED", acceptedAt: now, acceptedByUserId: userId } })` — if `count !== 1`, abort with `409`; otherwise upsert/create `OrganizationMembership` and `AuditLog`.

---

## 6. Ownership Transfer Workflow

1. **Initiate (`POST /api/v1/organizations/:orgId/ownership-transfers`):**
   - Caller must be active `OWNER`; org must be `ACTIVE`.
   - Target must be an existing `ACTIVE` `OrganizationMembership` (not self).
   - Cancels/rejects conflicting `PENDING` transfers (unique active transfer guard).
2. **Accept (`POST /api/v1/organizations/:orgId/ownership-transfers/:transferId/accept`):**
   - Authenticated user must equal `toUserId` and hold active membership; org must be `ACTIVE`; `expiresAt > now`.
   - Atomic `$transaction`: conditional `updateMany` (`status: "PENDING"` -> `"ACCEPTED"`), promote `toUserId` membership to `OWNER`, downgrade `fromUserId` membership to `ADMIN`, and write `AuditLog` (`organization.ownership_transfer_accepted`).
   - **Recovery:** If interrupted before commit, PostgreSQL rolls back cleanly leaving `fromUserId` as sole `OWNER` and request `PENDING`.

---

## 7. Suspension & Archival Enforcement

- **Organization Suspension (`POST /organizations/:orgId/suspend` & `/reactivate`):**
  - Only `OWNER` (with `org:suspend`). Sets `Organization.status = "SUSPENDED"`.
  - `resolveOrganizationAccess` and `resolveWorkspaceAccess` reject suspended orgs with `403` (`ORG_SUSPENDED`), blocking AI generations, tools, agents, workflows, schedules, and invitations, while preserving all data.
  - Background workers (`worker.ts` schedules & agent runs) check `organization.status === "ACTIVE"` and `workspace.status === "ACTIVE"` before executing.
- **Workspace Archival (`POST /workspaces/:workspaceId/archive` & `/restore`):**
  - Requires `workspace:archive`. Sets `Workspace.status = "ARCHIVED"`, `archivedAt = now`.
  - All write/AI/tool/agent/workflow/schedule endpoints fail closed (`403 WORKSPACE_ARCHIVED`) on archived workspaces; historical artifacts/conversations/audit logs remain readable.

---

## 8. API Design (`/api/v1`)

- `GET /api/v1/organizations/:orgId`
- `GET /api/v1/organizations/:orgId/members`
- `POST /api/v1/organizations/:orgId/members` (existing)
- `PATCH /api/v1/organizations/:orgId/members/:memberId` (existing, hardened)
- `DELETE /api/v1/organizations/:orgId/members/:memberId` (new)
- `POST /api/v1/organizations/:orgId/invitations`
- `GET /api/v1/organizations/:orgId/invitations`
- `POST /api/v1/organizations/:orgId/invitations/:invitationId/revoke`
- `GET /api/v1/invitations/:token`
- `POST /api/v1/invitations/:token/accept`
- `POST /api/v1/organizations/:orgId/ownership-transfers`
- `POST /api/v1/organizations/:orgId/ownership-transfers/:transferId/accept`
- `POST /api/v1/organizations/:orgId/suspend`
- `POST /api/v1/organizations/:orgId/reactivate`
- `GET /api/v1/workspaces/:workspaceId/members`
- `POST /api/v1/workspaces/:workspaceId/members`
- `PATCH /api/v1/workspaces/:workspaceId/members/:memberId`
- `DELETE /api/v1/workspaces/:workspaceId/members/:memberId`
- `POST /api/v1/workspaces/:workspaceId/archive`
- `POST /api/v1/workspaces/:workspaceId/restore`

---

## 9. Security Test Plan

- Unit tests: role hierarchy, effective org+workspace permission intersection, invitation token hashing & expiry, suspension/archival permission stripping.
- Integration & security tests (real Postgres + Redis + Express): cross-tenant org/workspace IDOR denial, role escalation (`ADMIN` -> `OWNER`, `BILLING_ADMIN` -> `org:members:manage`), duplicate/expired/revoked/email-mismatched/concurrent invitation acceptance, concurrent ownership transfer, last-owner removal block, suspended org blocking AI/agents/invitations, archived workspace blocking writes/workflows, and audit log verification.
