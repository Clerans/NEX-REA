# PHASE 7 / STAGE 10 — Release Governance & Sign-Off

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Release Candidate:** Phase 7 Complete (Stages 1–10)  

## 1. Release Gate Checklist

| Gate | Status | Evidence |
|---|---|---|
| Typecheck & Lint (`19` workspaces) | **Passed** | `npm run typecheck` & `npm run lint` (`0` errors) |
| Production Build (`api`, `web`, `17` packages) | **Passed** | `npm run build` |
| Automated Test Suite | **Passed** | `51` test files passed (`127` tests), `1` opt-in live-provider file skipped (`5` tests) |
| Prisma Migrations (`16` migrations) | **Up to date** | `npx prisma migrate status` |
| Production SBOM & Dependency Triage | **Complete** | `docs/sbom.cdx.json` (`591` components); `GHSA-7589-6fvf-x4pw` triaged |
| Backup & Isolated Restore Drill | **Passed** | `VERIFIED` (`7,314.03ms`, `117` tables) |

## 2. Release Decision & External Infrastructure Prerequisites

- **Code & Architecture Status:** **Approved for Staging / Pre-Production Deployment** (zero P0 or P1 code blockers).
- **External Cloud Prerequisites Before Live Customer Cutover:**
  1. Provision external KMS (`NEXVISION_MASTER_KEY`) and secrets manager injection.
  2. Configure live TLS certificates & HTTPS ingress.
  3. Enable continuous PostgreSQL WAL archiving & S3 offsite backup/storage.
  4. Configure live payment gateway adapter + `BILLING_WEBHOOK_SECRET` and external alert webhooks.
