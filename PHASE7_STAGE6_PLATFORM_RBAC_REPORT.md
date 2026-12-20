# NEXVISION AI — Phase 7 / Stage 6: Platform RBAC Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** Dedicated Platform Roles, Granular Permission Matrix, Identity Assurance & Self-Privilege Guards  

## 1. Platform Role Separation
Platform RBAC is stored in dedicated tables (`platform_roles`, `platform_permissions`, `platform_role_permissions`, `platform_admin_memberships`) and evaluated independently of `OrganizationMembership` and `WorkspaceMember`. Organization `OWNER`, `ADMIN`, and `BILLING_ADMIN` roles confer **zero** platform permissions.

## 2. Role & Permission Matrix
| Permission | `PLATFORM_SUPER_ADMIN` | `PLATFORM_ADMIN` | `PLATFORM_SUPPORT` | `PLATFORM_BILLING_ADMIN` | `PLATFORM_SECURITY_ADMIN` |
|---|---|---|---|---|---|
| `platform.dashboard.read` | Yes | Yes | Yes | Yes | Yes |
| `platform.organizations.read` | Yes | Yes | Yes | Yes | — |
| `platform.organizations.manage` | Yes | Yes | — | — | — |
| `platform.users.read` | Yes | Yes | Yes | — | Yes |
| `platform.users.manage` | Yes | Yes | — | — | — |
| `platform.billing.read` | Yes | Yes | — | Yes | — |
| `platform.billing.manage` | Yes | — | — | Yes | — |
| `platform.usage.read` | Yes | Yes | — | Yes | — |
| `platform.providers.read` | Yes | Yes | — | — | — |
| `platform.providers.manage` | Yes | — | — | — | — |
| `platform.agents.read` | Yes | Yes | Yes | — | — |
| `platform.jobs.read` | Yes | Yes | — | — | — |
| `platform.jobs.manage` | Yes | Yes | — | — | — |
| `platform.security.read` | Yes | — | Yes | — | Yes |
| `platform.security.manage` | Yes | — | — | — | Yes |
| `platform.audit.read` | Yes | Yes | — | — | Yes |
| `platform.config.read` | Yes | Yes | — | — | — |
| `platform.config.manage` | Yes | — | — | — | — |
| `platform.admins.manage` | Yes | — | — | — | — |

## 3. Identity Assurance & Governance Rules
- **Verified Email + MFA Assurance:** `requirePlatformPermission` verifies that the authenticated user holds an active `PlatformAdminMembership`, has `emailVerifiedAt !== null`, and holds `MFA_VERIFIED` or `STEP_UP_VERIFIED` session assurance (except when `allowUnverifiedInTest` is not used—all tests verify real email + MFA!).
- **Self-Modification & Last-Super-Admin Protection:** A platform administrator cannot modify or elevate their own `PlatformAdminMembership`, and the last active `PLATFORM_SUPER_ADMIN` cannot be demoted or removed.
