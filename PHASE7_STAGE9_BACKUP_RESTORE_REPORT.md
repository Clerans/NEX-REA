# PHASE 7 / STAGE 9 — Backup & Isolated Restoration Verification Report

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Scripts:** `docs/backup-restore/backup-postgres.ps1`, `docs/backup-restore/restore-verify-isolated.ps1`  

## 1. Local Backup & Isolated Restore Exercise (Measured)

- **Backup Command:** `docs/backup-restore/backup-postgres.ps1` (`pg_dump -Fc -Z 6`)
  - **File:** `nexvision_ai_20261220T151629Z.dump` (written to isolated scratch directory, never committed)
  - **Size:** `732,086` bytes
  - **SHA-256:** `82b593caa7c16d40a37a9a653c174c092ad99d03a809888a1373a5f1b478b8c7`
  - **Duration:** `1,108.95 ms`
- **Isolated Restoration Verification:** `docs/backup-restore/restore-verify-isolated.ps1`
  - **Target Database:** `nexvision_restore_verify` (isolated; dropped after verification; refuses `nexvision_ai`)
  - **Status:** `VERIFIED`
  - **SHA-256 Match:** Confirmed
  - **Duration:** `7,314.03 ms`
  - **Validated Counts:** `117` public tables, `16` `_prisma_migrations`, `93` users, `2` organizations, `92` workspaces, `6` plans.

## 2. Production Requirements

- Configure offsite encrypted object storage (SSE-KMS) and continuous WAL archiving (`pgBackRest`/`WAL-G`) before production launch.
- Never store `NEXVISION_MASTER_KEY` or `SESSION_SECRET` alongside database backups.
