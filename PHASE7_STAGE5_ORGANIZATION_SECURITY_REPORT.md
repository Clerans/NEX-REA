# NEXVISION AI — Phase 7 / Stage 5: Organization Security Policy Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `OrganizationSecurityPolicy` (`organization_security_policies`)  

## 1. Policy Modes & Enforcement
- `MFA_OPTIONAL` (default for backward compatibility with existing organizations)
- `MFA_REQUIRED_FOR_ADMINS` (applies to `OWNER`, `ADMIN`, `BILLING_ADMIN`)
- `MFA_REQUIRED_FOR_ALL_MEMBERS` (applies to all `ACTIVE` members)

## 2. Enforcement & RBAC
- `GET /api/v1/organizations/:orgId/security/policy` requires `org:read`.
- `PATCH /api/v1/organizations/:orgId/security/policy` requires `org:manage` and logs `ORGANIZATION_MFA_POLICY_CHANGED` in `login_security_events`.
- Enforced server-side during `AuthService.login` (issuing `MFA_ENROLL_REQUIRED` challenge when unenrolled) and `AuthService.refresh` (blocking `PASSWORD_ONLY` refresh with `403`), and prevents MFA disablement (`POST /auth/mfa/disable`) while subject to an org MFA mandate.
