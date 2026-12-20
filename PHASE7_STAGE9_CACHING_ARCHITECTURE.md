# PHASE 7 / STAGE 9 — Caching Architecture & Consistency Guarantees

**Project:** NEXVISION AI (`NEXVISION TECHNOLOGIES (PVT) LTD`)  
**Implementation:** `apps/api/src/resilience/safeCache.ts` (`SafeTtlCache`)  

## 1. Cache Inventory

| Cache | Key Scope | Max Entries | TTL | Eviction / Coalescing | Consistency Rule |
|---|---|---|---|---|---|
| Subscription Plan Catalog (`routes/onboarding.ts`) | `public:plans` | `8` | `60s` | LRU + single-flight `getOrSet` | Public catalog only; entitlement checks always hit PostgreSQL |
| Provider Registry (`routes/providers.ts`) | `public:providers:registry` | `4` | `60s` | LRU + single-flight `getOrSet` | Static provider metadata only; workspace credentials never cached |

## 2. Explicitly Excluded from Caching

- Session validity, MFA assurance level, step-up timestamps, RBAC memberships, organization suspension, workspace archival, and decrypted provider API keys are **never cached** so revocations take effect immediately.
