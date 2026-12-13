# NEXVISION AI — Phase 4 Initial Repository Audit

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-13  
**Audit Gate:** Stage 0 (Pre-Implementation Baseline)

---

## 1. Existing Architecture

NEXVISION AI is organized as an npm workspaces TypeScript monorepo (`package.json`, `tsconfig.base.json`, `vitest.config.ts`) following strict inward dependency boundaries (`AGENTS.md`):

- **Applications:**
  - `apps/api` (`@nexvision/api`): Express 5 HTTP + SSE modular monolith, Prisma ORM 7.10.1 (`apps/api/src/generated/prisma`), `ioredis` 6, Helmet CSP, CORS (`credentials: true`), cookie-based + Bearer auth, RBAC (`resolveWorkspaceAccess`, `resolveOrganizationAccess`, `resolveProjectAccess`), `ProviderVaultService`, `ConversationOrchestrator`, `PrismaMeteringRepository`.
  - `apps/web` (`@nexvision/web`): React 19 (`19.3.1`), Vite (`8.4.2`), Tailwind CSS v4 (`4.3.5`), React Router (`7.18.7`), TanStack Query (`5.108.7`), React Hook Form + Zod, Framer Motion, React Markdown + `remark-gfm`, Radix UI primitives. Proxies `/api` to `apps/api` in development.
- **Domain Packages:**
  - `packages/shared` (`@nexvision/shared`): `Result`/`AppError`, `scrypt` password hashing, `EnvelopeVault` (AES-256-GCM DEK/KEK + `LocalMasterKeyKmsProvider`), SSRF validator & IP-pinned `safeFetchWithSsrf`.
  - `packages/observability` (`@nexvision/observability`): Pino structured logger with redaction paths, correlation ID resolution, error normalization, and health probe runner (`/api/v1/health/live`, `/ready`).
  - `packages/providers` (`@nexvision/providers`): Canonical `AIProviderAdapter`, SSRF-safe streaming fetch, adapters for OpenAI, Anthropic, Gemini, OpenRouter, and Ollama (`streamChat`, `listModels`, `detectCapabilities`, `healthCheck` — no embedding interface yet).
  - `packages/routing` (`@nexvision/routing`): `ModelRegistry`, manual/auto strategy selection (`balanced`/`cost`/`latency`), org policy + privacy-class boundary checks, `RedisCircuitBreaker`, bounded pre-stream retries.
  - `packages/conversations` (`@nexvision/conversations`): `ConversationOrchestrator`, branching (`buildThreadPath`), `InProcessStreamBroker` / Redis stream pub-sub, exact `BigInt` pico-USD metering.
  - `packages/artifacts` (`@nexvision/artifacts`): `<nvArtifact>` / Markdown extractor, XSS markup sanitizer, strict CSP + opaque `sandbox="allow-scripts"` HTML/React (`sucrase`) builder.

---

## 2. Existing Completed Functionality (Verified Baseline)

1. **Identity, Sessions & Security:** Registration, login, HTTP-only cookie (`nv_access`/`nv_refresh`) auth, refresh-token rotation + reuse detection, logout / logout-all, Redis brute-force lockout, scrypt password hashing, AES-256-GCM provider credential vault, and SSRF validation.
2. **Multi-Tenancy & RBAC:** Personal vs. Organization workspaces (`workspaces_tenancy_xor_chk`), role/permission seeding (`OWNER`/`ADMIN`/`MEMBER`/`VIEWER`), project-level `ProjectMember` (`OWNER`/`EDITOR`/`VIEWER`) enforcement.
3. **AI Execution & Streaming:** All 5 chat provider adapters with independent contract tests, Redis circuit breakers, SSE event persistence & `Last-Event-ID` reconnection, cancellation (`/stop`), idempotency deduplication, branching, and immutable `billing_usage_records`.
4. **Phase 3 UI & Domain Extensions:** Projects CRUD, UTF-8 text/code multipart upload & naive chunking, basic substring search, side-by-side versioned Artifact workspace (`Preview | Source & Edit | History`), Model Hub, Usage ledger, and Light/Dark responsive UI.

---

## 3. Existing Incomplete Functionality & Implementation Gaps

| Area | Current State | Phase 4 Requirement / Gap |
|---|---|---|
| **Document Parsing (`apps/api/src/routes/documents.ts`)** | Synchronous inside Express route handler using `multer.memoryStorage()`; explicitly rejects `.pdf` and `.docx` with `400 VALIDATION_ERROR`. | Needs async background processing queue (**BullMQ** on Redis), `UPLOADED → QUEUED → PROCESSING → INDEXING → COMPLETED / FAILED` lifecycle, binary magic-byte verification, page-aware PDF extraction (with scanned/empty PDF detection), DOCX paragraph/heading/table extraction with ZIP-bomb guards, reprocessing endpoint, and clean worker resource bounds. |
| **Hybrid Retrieval & pgvector** | `postgres:16-alpine` image in `docker-compose.yml` does **not** include the `vector` extension (`pg_trgm` only). Search in `documents.ts` scans up to 250 `ProjectDocumentChunk` rows in Node with `.toLowerCase().includes(...)`. | Requires upgrading Postgres image to `pgvector/pgvector:pg16`, additive migration enabling `vector` extension + `tsvector` GIN index + embedding columns/tables, provider-independent `EmbeddingProvider` backed by `ProviderVaultService` (plus deterministic offline/local fallback or adapter routing when configured), Reciprocal Rank Fusion (RRF), strict citation metadata (`pageNumber`, `sectionTitle`, etc.), and an evaluation suite measuring Recall@K, Precision@K, MRR, and latency. |
| **Project Knowledge & Memory** | No `packages/memory` package or `ProjectMemory` table exists; chat conversations do not automatically pull project facts/summaries/approved memories. | Needs `packages/memory`, additive Prisma models for typed, attributable, expiring, deletable project memories, API routes enforcing project RBAC, and bounded token-budget injection into project conversation turns. |
| **Artifact Sandbox Hardening (`packages/artifacts`, `ArtifactWorkspace.tsx`)** | Uses `sandbox="allow-scripts"` + CSP `connect-src 'none'`, validated up to 512 KB source; lacks parent watchdog timeout monitoring, iframe teardown/recreation on unresponsive renders, rendered output size limits, postMessage rate throttling, and explicit architectural documentation of single-renderer-thread synchronous infinite-loop limits without a cross-origin isolated domain. | Needs bounded execution watchdog + safe iframe recreation, message throttling, rendered size limits, strict origin documentation/configuration option (`VITE_ARTIFACT_SANDBOX_ORIGIN`), and adversarial browser security tests. |
| **Frontend Performance (`apps/web`)** | Single bundled `dist/assets/index-*.js` measured at **1,148.23 kB** (**336.92 kB** gzip) — Vite emits chunk-size > 500 kB warning. | Needs `React.lazy` + `Suspense` route splitting (`ProjectsPage`, `ProjectDetailPage`, `ArtifactsLibraryPage`, `ArtifactWorkspace`, `ModelHubPage`, `UsagePage`, `AccountSettingsPage`), heavy markdown/code renderer splitting, ErrorBoundary wrappers, and before/after measurement report (`PHASE4_PERFORMANCE_REPORT.md`). |
| **Production Infrastructure** | No `Dockerfile`s (`api`, `worker`, `web`), no Nginx reverse proxy / SPA + SSE configuration, `apps/api` `/ready` checks Postgres & Redis only (no worker heartbeat check), `.env.example` lacks worker/embedding/production documentation. | Needs multi-stage non-root Dockerfiles (`api`, `worker`, `web` Nginx), production-ready Compose stack, SSE-safe Nginx config (`proxy_buffering off`), expanded `/health/ready`, and updated `.env.example`. |
| **Live Provider Verification** | `.env` currently has `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` **UNSET**; `OLLAMA_BASE_URL` is set (`http://127.0.0.1:11434`) but local Ollama service is currently unreachable (`Unable to connect`). | Must enhance `real-providers.test.ts` (text, streaming, timeout, cancellation, usage/cost, error handling) and document exact live vs. skipped verification status in `PHASE4_PROVIDER_VERIFICATION.md` without ever fabricating pass results. |

---

## 4. Security Risks & Technical Debt

1. **Pgvector Container Gap (Infra Blocker):** Current `docker-compose.yml` uses `postgres:16-alpine` which lacks `vector.control`. Switching to `pgvector/pgvector:pg16` while mounting existing `nexvision_pg_data` (both PostgreSQL 16) enables `pgvector` safely without data loss.
2. **Untrusted Binary Upload Risks:** Parsing binary PDF and DOCX introduces Zip-bomb / XXE / malformed-stream DoS risks unless validated with magic bytes, ZIP entry-count + uncompressed-size ratios + stream caps before extraction, and bounded worker memory/timeouts.
3. **Artifact Main-Renderer Infinite Loop Risk:** Even with opaque `sandbox="allow-scripts"`, synchronous infinite loops (`while(true){}`) inside `srcdoc` freeze the parent same-process renderer unless hosted on a dedicated isolated subdomain origin (browser site isolation). Adding parent heartbeats + teardown improves recovery for async loops/hangs, while full synchronous CPU preemption requires a cross-origin preview host (explicitly documented).
4. **Synchronous File Upload & Citation Injection:** Currently uploading large files chunks synchronously in the Express event loop, and `conversations.ts` hard-slices top 4 chunks of attached docs rather than hybrid retrieval with token budgets.
5. **Audit Findings (`npm audit --omit=dev`):**
   - **3 High** severity advisories in `effect <= 3.22.0` (`ReDoS in Schema.TemplateLiteral` via transitive `@prisma/config` → `prisma` CLI 7.10.1). **No Critical vulnerabilities.**
   - Note: `prisma` is a migration/build-time CLI tool rather than an untrusted HTTP request path, and `npm audit fix --force` proposes downgrading to `prisma@6.12.0` (breaking schema/driver-adapter incompatibility). Track and verify overrides/patches carefully without breaking Prisma 7.10.1.
6. **Git Hygiene Debt:** Repository files are all currently untracked (`git status --short` shows initial workspace tree staged/untracked with no commits created yet on `main`). Clean staging/commits or clean status tracking is needed at final verification.

---

## 5. Dependencies & Migration Considerations

- **New Phase 4 Packages Evaluated:**
  - `bullmq` (`6.7.14` verified on npm) using existing Redis 7 connection for background document extraction & embedding jobs.
  - `pdf-parse` (`2.4.5`) / `pdfjs` / `mammoth` (`1.13.1`) / `jszip` (with bounded archive inflation checks before XML/DOCX extraction).
  - `packages/memory` (`@nexvision/memory`) internal workspace package depending only on `@nexvision/shared` and `@nexvision/observability`.
- **Database Migration Policy:**
  - Preserve existing 3 migrations (`20261210185602_init_phase1`, `20261212163359_add_phase2_conversations_metering`, `20261212170611_add_phase3_projects_documents_artifacts`).
  - Phase 4 migrations must be strictly additive:
    1. Upgrade Postgres container to `pgvector/pgvector:pg16`.
    2. Enable `CREATE EXTENSION IF NOT EXISTS vector;`.
    3. Add columns/tables for document extraction jobs & lifecycle metadata (`UPLOADED`/`QUEUED`/`PROCESSING`/`INDEXING`/`COMPLETED`/`FAILED`, `pageCount`, `metadataJson`, `isScanned`), chunk `pageNumber`/`sectionTitle`/`tsv` (`tsvector` + GIN index), `document_chunk_embeddings` (storing `modelId`, `dimensions`, `vector`, tenant IDs, and compatibility checks), `document_jobs`, and `project_memories` (+ history/audit metadata).

---

## 6. Baseline Verification Results (Stage 0)

Executed directly on 2026-12-13 before Phase 4 edits:

| Check | Exact Command | Outcome | Counts / Measurements |
|---|---|---|---|
| Typecheck | `npm run typecheck` | **Passed** (exit `0`) | All 8 workspace packages (`api`, `web`, `artifacts`, `conversations`, `observability`, `providers`, `routing`, `shared`) |
| Production Build | `npm run build` | **Passed** (exit `0`) | All 8 packages compiled; `apps/web/dist/assets/index-g2DpF1i0.js` = **1,148.23 kB** (**336.92 kB** gzip) |
| Unit & Integration Tests | `npm test` (`vitest run`) | **Passed** (exit `0`) | **20 passed (20 files)**; **48 passed \| 4 skipped (52 tests)** (`4` skipped are cloud keys unset in `.env`) |
| Migrations | `npx prisma migrate status` | **Up to date** (exit `0`) | `3` applied migrations on `localhost:5434/nexvision_ai` |
| Prod Dependencies Audit | `npm audit --omit=dev` | **3 high, 0 critical** | `effect <= 3.22.0` under `@prisma/config` / `prisma` |
| External Providers | `.env` inspection + Ollama HTTP check | **Unset / Unreachable** | Cloud API keys unset; `http://127.0.0.1:11434/api/tags` connection refused |

---

## 7. Proposed Stage 1–8 Implementation Sequence

1. **Stage 1 — Document Intelligence (Workstream A):** Upgrade `docker-compose.yml` Postgres to `pgvector/pgvector:pg16`, verify existing data persists intact, add additive Prisma migration for document lifecycle/page metadata/job tracking, implement secure PDF + DOCX parsers (magic-byte checks, ZIP-bomb guards, corrupted/scanned-PDF handling, timeouts), wire BullMQ queue + dedicated worker (`apps/api/src/worker.ts` + worker health heartbeat), preserve & extend `/documents` endpoints (status, content, reprocess, delete), add unit + integration security tests.
2. **Stage 2 — Hybrid Retrieval & pgvector (Workstream B):** Implement `EmbeddingProvider` contract (`@nexvision/providers`), OpenAI/Gemini/Ollama embedding adapters + SSRF-safe vault key lookup, pgvector migration + HNSW/GIN indexes + dimension guardrails, PostgreSQL FTS + pgvector cosine similarity + Reciprocal Rank Fusion (RRF), workspace/project/permission-filtered citation search, retrieval evaluation dataset & metrics (`Recall@K`, `Precision@K`, `MRR`, latency).
3. **Stage 3 — Project Knowledge & Memory (Workstream C):** Create `packages/memory`, additive Prisma `project_memories` schema, memory CRUD + expiration + deletion + attribution APIs, bounded context integration into `conversations.ts` / `ConversationOrchestrator`, tenant/project isolation & deletion tests.
4. **Stage 4 — Artifact Sandbox Hardening (Workstream D):** Add execution watchdog heartbeat, teardown/recreate cycle, output byte caps, `postMessage` rate throttling, optional `VITE_ARTIFACT_SANDBOX_ORIGIN` cross-origin isolation support, security tests, and transparent CPU-isolation boundary documentation.
5. **Stage 5 — Frontend Performance & Code Splitting (Workstream E):** Split routes & heavy Markdown/Artifact/Chart components with `React.lazy`, `Suspense`, and ErrorBoundaries; measure before/after Vite build chunks and publish `PHASE4_PERFORMANCE_REPORT.md`.
6. **Stage 6 — Production Deployment Infrastructure (Workstream F):** Create multi-stage non-root Dockerfiles (`api`, `worker`, `web`), Nginx SPA + SSE reverse proxy config, production Compose file + `.env.example` hardening, expanded `/api/v1/health/ready` (DB + Redis + Worker check), and live Docker deployment smoke test.
7. **Stage 7 — Live Provider Verification & Security Audit (Workstreams G & H):** Expand live-provider tests (auth, discovery, generation, streaming, timeout, cancellation, usage), run against any configured providers/Ollama, audit dependencies & all OWASP/tenant security regressions, and produce `PHASE4_PROVIDER_VERIFICATION.md` & `PHASE4_SECURITY_REPORT.md`.
8. **Stage 8 — Final Regression & Documentation:** Execute full Vitest suite, Playwright E2E Journeys 1–7, update `PROGRESS.md`, `CHANGELOG.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/MIGRATIONS.md`, and produce `PHASE4_IMPLEMENTATION_REPORT.md`.
