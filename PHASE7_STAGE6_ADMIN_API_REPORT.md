# NEXVISION AI — Phase 7 / Stage 6: Admin API Inventory

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Base Path:** `/api/v1/admin`  

| Method & Path | Permission | Step-Up | Purpose |
|---|---|---|---|
| `GET /me` | Active Platform Admin + MFA | No | Operator role & permission set |
| `GET /dashboard` | `platform.dashboard.read` | No | Real server-side platform aggregations |
| `GET /organizations` | `platform.organizations.read` | No | Paginated org search & status filter |
| `GET /organizations/:orgId` | `platform.organizations.read` | No | Org metadata, members, workspaces, usage, security events |
| `POST /organizations/:orgId/suspend` | `platform.organizations.manage` | Yes | Suspend organization with required reason |
| `POST /organizations/:orgId/reactivate` | `platform.organizations.manage` | Yes | Reactivate organization with required reason |
| `GET /users` | `platform.users.read` | No | Paginated user directory (no secrets) |
| `GET /users/:userId` | `platform.users.read` | No | User identity, MFA status, sessions, org memberships |
| `POST /users/:userId/{suspend,reactivate,revoke-sessions}` | `platform.users.manage` | Yes | Account governance & session revocation |
| `GET /billing` | `platform.billing.read` | No | Plans, subscriptions, invoices |
| `POST /billing/organizations/:orgId/adjustments` | `platform.billing.manage` | Yes | Audited `BigInt` billing adjustment |
| `GET /usage` | `platform.usage.read` | No | Platform usage by resource type, top orgs, reconciliations |
| `GET /providers` | `platform.providers.read` | No | Provider health, normalized capabilities, credential counts |
| `GET /agents` | `platform.agents.read` | No | Operational agent runs & workflow execution metadata |
| `GET /jobs` | `platform.jobs.read` | No | BullMQ queue counts, jobs, worker heartbeat |
| `POST /jobs/:jobId/retry` | `platform.jobs.manage` | No | Retry failed BullMQ job (audited) |
| `GET /security/events` | `platform.security.read` | No | Paginated `LoginSecurityEvent` view |
| `GET /audit-logs` | `platform.audit.read` | No | Paginated read-only `AuditLog` view |
| `GET / PATCH /config` | `platform.config.{read,manage}` | PATCH: Yes | Typed `PlatformConfiguration` settings |
| `GET /platform-roles`, `POST /platform-roles/{assign,revoke}` | `platform.admins.manage` | POST: Yes | Platform role assignment & revocation |
| `GET /support-access`, `POST /support-access/*`, `GET /support-access/:id/verify` | `platform.{organizations.read,security.read,security.manage}` | Approve: Yes | Time-limited, approval-gated support access |
