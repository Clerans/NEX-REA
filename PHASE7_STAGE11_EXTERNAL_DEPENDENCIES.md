# PHASE 7 / STAGE 11 — External Production Dependency Checklist (Stage 11N)

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  

| External Dependency | Required | Configured Locally | Verified | Owner | Remaining Action for Live Cutover |
|---|---|---|---|---|---|
| External KMS (`NEXVISION_MASTER_KEY` injection) | Yes | Local dev key / env boundary | Boundary verified | Platform SecOps | Provision AWS KMS / GCP KMS / Vault secret injection |
| Live TLS Certificates & Domain DNS | Yes | Reverse proxy / `APP_ORIGIN=https://` enforced | Config enforced | DevOps / SRE | Provision ACME/ACM cert & DNS records |
| Offsite PostgreSQL WAL & S3 Backups | Yes | Local `pg_dump` + isolated restore scripts | Local drill verified | DevOps / SRE | Configure `pgBackRest`/WAL-G & encrypted S3 bucket |
| Cloud Object Storage (S3/GCS) | Yes (Multi-host) | `LocalObjectStorage` | Port interface verified | Platform Eng | Wire S3 `ObjectStoragePort` adapter & versioning |
| Production Payment Gateway & Webhook Secret | Yes (Paid SaaS) | `LocalTestPaymentAdapter` | FSM & webhook HMAC verified | Billing Eng | Integrate live Stripe/provider adapter & `BILLING_WEBHOOK_SECRET` |
| Live AI Provider API Keys | Yes (AI chat) | Opt-in env vars (empty locally) | Adapter contracts verified | Workspace Admins | Supply live keys or managed provider keys |
| External Alert Notification (Slack/PagerDuty) | Yes | In-memory `AlertEngine` + `/metrics` | Engine & dedup verified | SRE | Connect webhook/SMTP alert transport |
