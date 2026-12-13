# NEXVISION AI — Phase 5 Initial Repository Audit

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** 2026-12-13  
**Phase:** Phase 5 Stage 0 — Repository Audit & Architecture Validation  
**Git Baseline Commit:** `dd9923f` on branch `main` (`chore: establish verified Phase 0-4 baseline before Phase 5`)

---

## 1. Existing Monorepo & Package Inventory (Verified Against Disk)

### Root Workspace (`package.json`)
- Engine: Node.js `>=22.22.0`, TypeScript `^5.9.3`, Prisma ORM `7.10.1`, Vitest `^5.1.2`.
- Workspaces (`apps/*`, `packages/*`):
  1. `packages/shared`: `Result`/`AppError` algebra, `scrypt` password hashing, `AES-256-GCM` two-tier envelope encryption (`EnvelopeVault`, `LocalMasterKeyKmsProvider`), SSRF protection (`validateExternalUrl`, `safeFetchWithSsrf`, `isBlockedIpAddress`).
  2. `packages/observability`: Pino logger with sensitive-key redaction, correlation ID middleware, normalized error mapper, dependency health check runner.
  3. `packages/providers`: Canonical `AIProviderAdapter`, `ProviderStreamEvent` (already includes structured `tool_call.start`/`delta`/`done` & `tool_result` block types!), adapters for **OpenAI**, **Anthropic**, **Google Gemini**, **OpenRouter**, **Ollama**, and SSRF-pinned fetch (`createSsrfSafeFetch`).
  4. `packages/routing`: `ModelRegistry`, `ModelRouter`, capability matching (`tools`, `vision`, `reasoning`, `jsonMode`), org model policy checks, privacy-boundary enforcement, Redis circuit breakers.
  5. `packages/conversations`: Tree-structured branching chat, `ConversationOrchestrator` (`ephemeralSystemContext`), SSE emitter, immutable `BigInt` pico-USD `MeteringService`.
  6. `packages/artifacts`: `<nvArtifact>` parser, XSS sanitizer, strict CSP opaque-origin sandbox, `sucrase` offline TSX preview compiler, watchdog & render-loop bounds.
  7. `packages/knowledge`: PDF (`unpdf`), DOCX (`jszip`+`mammoth`), TXT/MD extractors, OOXML/magic-byte validator, `LocalObjectStorage`, `OpenAI`/`Gemini`/`Ollama` `EmbeddingProvider`, Reciprocal Rank Fusion ranker.
  8. `packages/memory`: Project-scoped memory policy (`assertSafeMemoryContent`), lifecycle metadata, and token-bounded assembler.
  9. `apps/api`: Express 5 composition root + Prisma/PostgreSQL + Redis + BullMQ (`nexvision-document-ingestion` worker in `documentQueue.ts` & `worker.ts`).
  10. `apps/web`: React 19 + Vite 8 + Tailwind v4 + Radix UI + TanStack Query client with route/component code splitting and `AppShell` navigation.

---

## 2. Security Model, RBAC & Tenancy Baseline

- **Authentication (`apps/api/src/middleware/authenticate.ts`, `auth/authService.ts`):** `scrypt` password hashing, HTTP-only `nv_access`/`nv_refresh` cookies (`SameSite=Lax`, `Secure` in production), opaque SHA-256 refresh tokens with rotation reuse detection, Redis brute-force lockouts, and active session revocation checks (`session.revokedAt`, `user.isActive`).
- **RBAC (`apps/api/src/rbac/policy.ts`, `apps/api/src/db/seed.ts`):**
  - Personal workspace owner has full personal permissions.
  - Organization workspaces enforce `OWNER`, `ADMIN`, `MEMBER`, `VIEWER` roles mapped via `role_permissions` in PostgreSQL.
  - Projects further layer `ProjectMember` ACLs (`OWNER`, `EDITOR`, `VIEWER`) over organization membership.
  - **Gap for Phase 5:** `PERMISSIONS` in `seed.ts` currently covers `workspace`, `provider`, `org`, `audit`, `conversation`, `usage`, `project`, and `artifact`. Phase 5 must add idempotent seeded permissions (`tool:read`, `tool:execute`, `tool:manage`, `mcp:read`, `mcp:manage`, `agent:read`, `agent:run`, `approval:decide`) and server-side tool/org policy hierarchy so org admins can restrict or lock tools across all members.
- **Credential Vault (`apps/api/src/vault/providerVaultService.ts`):** Uses `EnvelopeVault` + `AES-256-GCM` with `workspaceId` AAD. Must be reused directly for MCP authentication tokens/OAuth secrets (`McpServerCredential`), ensuring raw tokens never appear in `mcp_servers` JSON config, API responses, or logs.

---

## 3. Worker, Queue & Provider Readiness

- **BullMQ Architecture:** `apps/api/src/documents/documentQueue.ts` uses a dedicated `ioredis` connection (`maxRetriesPerRequest: null`) cleanly separated from `apps/api/src/redis/client.ts` (`maxRetriesPerRequest: 2`). Standalone production `apps/api/src/worker.ts` emits Redis heartbeats monitored by `/api/v1/health/worker`.
  - **Integration Path:** Agent loop steps and worker-mode tool executions can run cleanly via new dedicated BullMQ queues (`nexvision-tool-executions`, `nexvision-agent-runs`) orchestrated by `worker.ts` (and inline in dev/test when `enableInlineWorker` is active), reusing graceful shutdown (`SIGTERM`/`SIGINT`) and Redis heartbeats.
- **Provider Tool-Calling Support:** `ProviderChatRequest` and `ProviderStreamEvent` in `packages/providers/src/contracts.ts` already define `tools?: readonly ToolDefinition[]`, `tool_use`, and `tool_result` canonical blocks across adapters, avoiding breaking changes to Phase 2 provider contracts.
- **Database Schema (`prisma/schema.prisma`):** 6 migrations applied (`20261210185602` → `20261213065448`) on `pgvector/pgvector:pg16` with zero schema drift (`workspaces_tenancy_xor_chk`, `billing_usage_records_immutable_update_trg`). Phase 5 schema additions must be strictly additive.

---

## 4. Identified Risks & Mitigations for Phase 5

| Category | Identified Risk | Mitigation Built Into Phase 5 Design |
|---|---|---|
| **Git Hygiene** | `main` branch previously had 0 commits | Established clean baseline commit `dd9923f` (`206` files); `apps/api/storage/` added to `.gitignore`. |
| **MCP SSRF & Network** | External HTTP MCP servers could probe `169.254.169.254`, VPC RFC1918 hosts, or follow malicious redirects | Custom transport `fetch` delegating to `safeFetchWithSsrf` + `validateExternalUrl` with DNS resolution checks, private CIDR blocking, redirect rejection/revalidation, timeout & byte caps. |
| **`stdio` RCE Risk** | Allowing user/model-controlled shell commands exposes arbitrary host RCE | `ENABLE_STDIO_MCP=false` default; stdio requires explicit admin allowlisted binary (`allowedCommands`), `shell: false`, no model-supplied command/args/env overrides, strict timeouts, output truncation, non-root process kill. |
| **Approval Tampering / Replay** | Model or malicious caller could modify tool arguments after approval or reuse an approval ID | Canonical SHA-256 integrity hash over `{ toolId, mcpServerId, canonicalArgs, workspaceId, userId, agentRunId, policyVersion }` bound at creation and verified inside DB transaction immediately before execution; strict one-shot state transition `APPROVED → EXECUTED/consumed` & `expiresAt` check. |
| **Duplicate Side Effects on Restart** | Replaying worker jobs could invoke external mutating MCP tools twice | Idempotency keys (`idempotencyKey`) on `ToolExecution`, DB transaction state transitions, and recovery logic marking interrupted non-idempotent runs safely without auto-replaying side effects. |
| **Prompt Injection via RAG / MCP** | Document chunks or external MCP outputs can contain instructions attempting to bypass limits or invoke tools | Structural delimiter wrapping treating retrieved/MCP output as untrusted data; hard server-side enforcement of tool allowlists, risk policies, budgets, and approval gates (never prompt-only guardrails). |
| **Dependencies (`npm audit`)** | Existing `3 high` advisories in `effect <=3.22.0` (`@prisma/config` CLI dependency only) | Keep runtime images CLI-free (`--omit=dev`); pin current `@modelcontextprotocol/sdk` (`1.32.2`) directly from npm after Context7 API verification and audit again post-install. |

---

## 5. Baseline Verification Results (Stage 0)

| Check | Command | Outcome | Notes |
|---|---|---|---|
| **Git Baseline Commit** | `git commit -m "chore: establish verified Phase 0-4 baseline before Phase 5"` | **Passed (`dd9923f`)** | 206 files committed cleanly on `main`. |
| **Docker Services** | `docker compose ps` | **Healthy** | `nexvisionai-postgres-1` (`pgvector/pgvector:pg16`), `nexvisionai-redis-1` (`redis:7-alpine`). |
| **Typecheck** | `npm run typecheck` | **Passed** | All 10 existing workspace packages exited `0`. |
| **Prior Baseline Test Suite** | Pre-Stage-0 `npm test` (`Phase 4 Gate`) | **25 passed \| 1 skipped (26 files), 61 passed \| 5 skipped (66 tests)** | Opt-in live providers remain skipped (keys unset). |
| **Dependency Audit** | `npm audit --omit=dev` | **3 high (0 critical)** | Build-time `@prisma/config -> effect` advisory documented in Stage 0 & Phase 4 security report. |

---

## 6. Approved Incremental Sequence for Phase 5

1. **Stage 0 (Current):** Complete `PHASE5_INITIAL_AUDIT.md`, `PHASE5_ARCHITECTURE.md`, and `docs/PHASE5_DATABASE_DESIGN.md`.
2. **Stage 1:** Build `packages/tools` (registry, Zod validation, risk tiers, deny-by-default permission engine, canonical approval hash utility, 8 built-in read-only tools) + unit tests.
3. **Stage 2:** Install `@modelcontextprotocol/sdk@1.32.2`, build `packages/mcp` (client manager, Streamable HTTP SSRF transport, hardened `stdio` adapter, schema sanitizer, discovery with default-deny registration) + controlled local MCP server tests.
4. **Stage 3–5:** Implement `ToolExecutionEngine`, fail-closed Approval service + cryptographic integrity check, and `packages/agents` (`AgentOrchestrator` finite state machine, `AgentBudgetTracker`, prompt-injection isolation, crash recovery) + unit suites.
5. **Stage 6–7:** Apply additive Prisma migration (`prisma/schema.prisma`), seed RBAC permissions (`seed.ts`), build `/api/v1/{mcp,tools,approvals,agents}/*` REST + SSE endpoints, and wire API worker queues (`worker.ts`, `app.ts`).
6. **Stage 8:** Build Frontend Agent Workspace (`Agents`, `MCP Servers`, `Tools`, `Approvals`, timeline, cancel/resume, toast/error states) lazy-loaded via `App.tsx` & `AppShell.tsx`.
7. **Stage 9–10:** Security regression tests (`phase5-security.integration.test.ts` covering auth/RBAC, MCP SSRF/process, approval tampering/replay, budgets, prompt injection, cross-tenant isolation), observability metrics/report (`PHASE5_OBSERVABILITY_REPORT.md`, `PHASE5_SECURITY_REPORT.md`).
8. **Stage 11–12:** Playwright E2E Journeys 1–10 (`apps/web/e2e/phase5-e2e.ts`), update `docker-compose.prod.yml` / worker resource limits / `.env.example` & verify production container smoke, update `PROGRESS.md`, `CHANGELOG.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/MIGRATIONS.md`, and finalize `PHASE5_DEPLOYMENT_GUIDE.md` + `PHASE5_IMPLEMENTATION_REPORT.md`.
