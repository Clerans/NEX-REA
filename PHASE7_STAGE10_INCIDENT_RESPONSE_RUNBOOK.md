# PHASE 7 / STAGE 10 — Incident Response Runbook

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

## 1. Severity Classification

- **SEV-1 (Critical):** Data exposure, auth/RBAC bypass, master key compromise, total API/DB outage.
- **SEV-2 (High):** Redis/worker outage, billing reconciliation failure, single-provider total failure.
- **SEV-3 (Medium):** Elevated p95 latency, degraded non-critical feature, backup job warning.

## 2. Response Procedures

- **Database / Redis Outage:** Check `/api/v1/health/ready` & `/api/v1/health/dependencies`; fail over or restore via `docs/disaster-recovery/README.md`.
- **Compromised Provider Key:** Revoke credential via `/api/v1/workspaces/:wsId/providers/:id`, rotate key at upstream provider, inspect `AuditLog`.
- **Master Key Compromise:** Generate new `NEXVISION_MASTER_KEY` (`NEXVISION_MASTER_KEY_VERSION` + 1), retain old key in `NEXVISION_PREVIOUS_MASTER_KEYS` during re-encryption, then remove old version.
- **Account / Platform Admin Compromise:** Revoke all user sessions (`/api/v1/auth/sessions`), disable `PlatformAdminMembership`, rotate TOTP, review `LoginSecurityEvent` & `AuditLog`.
- **Note:** External alert delivery (Slack/PagerDuty/email) requires configuring an external webhook/SMTP notifier before production launch.
