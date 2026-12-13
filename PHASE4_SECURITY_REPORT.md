# NEXVISION AI — Phase 4 Security & Production Readiness Audit Report

**Date:** 2026-12-13  
**Workspace:** NEXVISION AI  
**Auditor Verification Suite:** `apps/api/src/integration/phase4-security.integration.test.ts`, `packages/knowledge/src/extractors/extractors.test.ts`, `packages/artifacts/src/sandbox.test.ts`, `apps/web/src/web.test.tsx`, `apps/web/e2e/phase4-prod-smoke.ts`

---

## 1. Security Control Assessment Matrix

| Domain | Control Verified | Enforcement Layer | Automated Verification |
|---|---|---|---|
| **Authentication & Sessions** | `scrypt` password hashing, random salts, HTTP-only `SameSite=Lax` cookies (`Secure` in prod), opaque SHA-256 refresh tokens, rotation with reuse family revocation, immediate `/logout` access revocation, brute-force lock | `apps/api/src/auth/*`, `routes/auth.ts`, Redis | Verified in `phase4-security.integration.test.ts` + `auth` unit/integration tests |
| **Multi-Tenant & Project RBAC** | Server-side workspace & project ACL enforcement across projects, documents, memories, artifacts, conversations, and credentials; org admin vs private project boundaries | `apps/api/src/rbac/policy.ts`, `authorize.ts` | Cross-tenant `403` denial verified across all Phase 1–4 resource routes in `phase4-security.integration.test.ts` |
| **Document Upload & Parsing** | 10 MB limit, magic-byte & ZIP-entry inspection (`validates %PDF-`, PK ZIP header, `[Content_Types].xml`, `word/document.xml`), rejection of PE `MZ`, macro `.bin` (`vbaProject.bin`), XXE (`<!DOCTYPE`/`<!ENTITY`), ZIP bombs (`MAX_DOCX_UNCOMPRESSED_BYTES`), path traversal sanitization, BullMQ worker isolation | `packages/knowledge/src/extractors/validation.ts`, `apps/api/src/documents/documentQueue.ts` | Verified in `extractors.test.ts` & `phase4-security.integration.test.ts` (`400` rejections for spoofed PDF/DOCX & `.exe`) |
| **Hybrid Retrieval Isolation** | PostgreSQL queries (`tsvector` + `pgvector` HNSW cosine) strictly parameterized via `Prisma.sql` and pre-scoped to validated `workspaceId` & authorized `projectId`s; cross-workspace search denied (`403`/`404`) and isolated workspace queries return `0` cross-tenant hits | `apps/api/src/knowledge/hybridRetrievalService.ts` | Verified in `phase4-retrieval.integration.test.ts` & `phase4-security.integration.test.ts` |
| **Project Memory Privacy & Secret Guard** | Explicit `ProjectMemory` schema + `APPROVED`/`PENDING_APPROVAL`/`ARCHIVED` states, source doc cascade cleanup (`onDelete: Cascade`), pattern guard rejecting raw `sk-...` / `AIza...` / Bearer / PEM blocks | `packages/memory/src/policy.ts`, `apps/api/src/routes/memories.ts` | Verified in `memory.test.ts`, `phase4-memory.integration.test.ts`, and `phase4-security.integration.test.ts` |
| **Provider Key Vault & SSRF** | AES-256-GCM DEK/KEK envelope encryption, unique 96-bit IV, authenticated AAD, key versioning; SSRF blocks `127.0.0.1`, `localhost`, `169.254.169.254`, private CIDRs, DNS rebinding, redirects, & production `ALLOW_LOCAL_PROVIDER_URLS=false` enforcement; masked API keys only | `packages/shared`, `apps/api/src/vault/providerVaultService.ts` | Verified in `phase4-security.integration.test.ts` & `phase4-prod-smoke.ts` (`400 SSRF_BLOCKED` inside Docker prod stack) |
| **Artifact Sandbox Hardening** | `sandbox="allow-scripts"` opaque origin (`allow-same-origin` omitted), strict frame CSP (`connect-src 'none'`, `form-action 'none'`), `<meta http-equiv="refresh">` stripped, parent watchdog (`4500ms`), flood throttling (`30 msg/s`), React render-loop breaker (`60/sec`), `512 KB` source / `1 MB` rendered output bounds, explicit teardown/recreation UI | `packages/artifacts/src/sandbox.ts`, `sanitizer.ts`, `apps/web/src/components/ArtifactWorkspace.tsx` | Verified in `sandbox.test.ts` & `web.test.tsx` (`6/6` + `6/6`) |
| **API Abuse & Proxy Hardening** | Redis Lua sliding-window rate limiter returning `429 RATE_LIMITED` + `Retry-After`, Helmet CSP, CORS strict origin, Nginx non-root (`nginxinc/nginx-unprivileged`), API/worker non-root `node` UID, `server_tokens off`, fail-closed production startup check if dev placeholder secrets remain | `apps/api/src/middleware/rateLimit.ts`, `config/env.ts`, `apps/web/nginx.conf`, `apps/api/Dockerfile` | Verified in `phase4-security.integration.test.ts` & `phase4-prod-smoke.ts` |

---

## 2. Dependency Audit (`npm audit`)

Executed both `npm audit --omit=dev` and `npm audit`:

| Advisory | Package | Dependency Path | Severity | Exploitation Context | Remediation Status |
|---|---|---|---|---|---|
| [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) | `effect <=3.22.0` | `prisma@7.10.1` → `@prisma/config` → `effect` | **High** (`3` findings reported across workspace links) | ReDoS in `Schema.TemplateLiteral` compiled regex | **Unavoidable Dev/CLI Advisory without breaking downgrade:** `npm audit fix --force` proposes downgrading to `prisma@6.12.0` (breaking ORM schema/driver regression). Only `@prisma/config` (CLI build/migration-time, static `prisma.config.ts`) consumes `effect`; production `api` and `worker` runtime containers (`--omit=dev`) do **not** run `prisma` CLI or `@prisma/config`, nor pass user input to `Schema.TemplateLiteral`. Zero critical vulnerabilities found. |

---

## 3. Security Limitations & Explicit Release Blockers

1. **Same-Renderer-Thread Artifact CPU Isolation (`about:srcdoc`):**
   - Although the parent watchdog detects unresponsive iframes after `4500ms` and unmounts/tears down the frame, browser architecture prevents a parent window script from preempting a pure synchronous `while(true){}` loop running on the same Chromium renderer process thread.
   - **Production Requirement:** Configure `VITE_ARTIFACT_SANDBOX_ORIGIN` at web build time to serve artifact previews from a distinct registrable origin (e.g., `https://sandbox.nexvision.example`) so Chromium Site Isolation allocates a separate OS renderer process. Until configured on a dedicated origin, single-origin `srcdoc` mode remains unsuitable for untrusted arbitrary third-party script execution at multi-tenant scale.
2. **In-Container Local Storage vs Shared Distributed Object Store:**
   - Default `LocalObjectStorage` stores uploaded raw files inside container volume `nexvision_prod_storage`. Single-node Compose deployments share this cleanly between `api` and `worker`, whereas multi-host Kubernetes/ECS scaling requires configuring an S3/GCS implementation of `ObjectStoragePort`.
3. **Production TLS Termination:**
   - `docker-compose.prod.yml` exposes plain HTTP Nginx on `${WEB_PORT:-8080}`. Public internet deployment must sit behind HTTPS TLS termination (reverse load balancer/Ingress) forwarding `X-Forwarded-Proto: https`, paired with real `APP_ORIGIN=https://...`, rotated CSPRNG `NEXVISION_MASTER_KEY`, and `SESSION_SECRET`.
