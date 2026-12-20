# NEXVISION AI — Disaster Recovery & Backup Architecture

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** PostgreSQL 16 (`pgvector`), Redis 7 / BullMQ, Object Storage, and KMS / Secret Configuration  

## 1. Backup & Recovery Layers

### 1.1 PostgreSQL 16 (Authoritative System of Record)
- **Full Backups:** Custom-format compressed logical dumps (`pg_dump -Fc -Z 6`) via `docs/backup-restore/backup-postgres.ps1` with SHA-256 checksums and `.meta.json` manifests.
- **WAL / Point-in-Time Recovery (Production):** Managed PostgreSQL or `pgBackRest` / `WAL-G` continuous WAL archiving to encrypted offsite object storage (AES-256 / SSE-KMS) with 30-day retention.
- **Isolated Verification:** `docs/backup-restore/restore-verify-isolated.ps1` verifies SHA-256 integrity, restores into an isolated database (`nexvision_restore_verify`), enables `vector`, validates `_prisma_migrations` + table counts + tenant/billing tables, and drops the temporary DB.

### 1.2 Redis 7 & BullMQ
- **Production Persistence:** Enable `appendonly yes` (`appendfsync everysec`) and periodic RDB snapshots (`save 900 1`, `save 300 10`).
- **Memory Policy:** Configure `maxmemory` and `noeviction` for BullMQ queues (or separate rate-limit/cache Redis from BullMQ Redis if eviction is desired for caches).
- **Recovery Semantics:** BullMQ jobs are idempotent (`doc:<documentId>:v<attemptVersion>`, `usage_events.idempotency_key`); if Redis is restarted, stale `RUNNING` `AgentRun`s are recovered by `worker.ts` lease-expiry ticks (`LEASE_EXPIRED`), and `DocumentJob` rows in PostgreSQL allow safe re-enqueueing.

### 1.3 Object Storage (Documents & Artifacts)
- **Local Development:** `STORAGE_LOCAL_DIR` on persistent volume.
- **Production:** Multi-AZ S3-compatible object storage with bucket versioning enabled and cross-region replication. Metadata (`ProjectDocument`, `ArtifactVersion`) lives in PostgreSQL and references immutable object keys.

### 1.4 Secrets & Encryption Key Separation
- **Rule:** Never store `NEXVISION_MASTER_KEY`, `NEXVISION_PREVIOUS_MASTER_KEYS`, or `SESSION_SECRET` alongside encrypted database backups.
- **Key Rotation:** Supported natively via `NEXVISION_MASTER_KEY_VERSION` + `NEXVISION_PREVIOUS_MASTER_KEYS` (`<ver>:<64hex>`) in `EnvelopeVault`.
