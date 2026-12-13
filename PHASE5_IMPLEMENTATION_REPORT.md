# NEXVISION AI — Phase 5 Final Implementation Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Phase:** Phase 5 — Secure Tool Permissions, MCP Host & Bounded Agent Platform  
**Date:** December 13, 2026  
**Baseline Commit:** `dd9923f` (`chore: establish verified Phase 0-4 baseline before Phase 5`)

---

## 1. Executive Summary

Phase 5 introduces bounded agentic execution, standards-compliant Model Context Protocol (MCP) connectivity, deny-by-default multi-tier tool authorization, and cryptographic human-in-the-loop approvals while preserving all Phase 0–4 workspaces, security controls, migrations, and APIs.

Every check across all **13** monorepo packages was executed against the final codebase alongside real Docker PostgreSQL 16 (`pgvector`), Redis 7, and non-root production containers. Zero code changes occurred after the verification runs; live cloud provider API tests remain explicitly marked **SKIPPED** because no external API keys or Ollama daemon are active in this environment.

---

## 2. Baseline Verification & Git Preparation

- Preserved Phase 0–4 work under an initial reviewed commit `dd9923f` (`chore: establish verified Phase 0-4 baseline before Phase 5`) on branch `main`.
- Added `storage/` and `apps/api/storage/` to `.gitignore`.
- Recorded architectural baseline, dependency review, and schema design in `PHASE5_INITIAL_AUDIT.md`, `PHASE5_ARCHITECTURE.md`, and `docs/PHASE5_DATABASE_DESIGN.md`.

---

## 3. Architecture Overview & Package Structure

Three modular domain packages were added cleanly within the existing dependency direction (`shared` / `observability` → domain packages → `apps/api` composition root → `apps/web` client):

- **`packages/shared`:** Consolidated `createSsrfSafeFetch` into `packages/shared/src/security/ssrfFetch.ts` and added `TOOL_TIMEOUT`, `BUDGET_EXCEEDED`, and `MCP_ERROR` normalized errors in `packages/shared/src/result.ts`.
- **`packages/tools`:** Tool definitions, Zod/JSON validation, 4 immutable risk tiers, multi-tier deny-by-default permissions, canonical SHA-256 request hashes, secret-redacting output sanitization, finite-state execution engine, and 8 read-only built-in tools.
- **`packages/mcp`:** MCP host manager powered by `@modelcontextprotocol/sdk@1.32.2`, supporting Streamable HTTP and hardened `stdio` transports, SSRF/DNS validation, untrusted schema hygiene, and default-deny tool registration.
- **`packages/agents`:** Finite-state `AgentOrchestrator`, `AgentBudgetTracker` (`BigInt` pico-USD arithmetic), `wrapUntrustedKnowledge` / `wrapUntrustedToolOutput` prompt-injection delimiter boundaries, identical-call loop breaker (`>= 3`), and pause/resume around `WAITING_FOR_APPROVAL`.

---

## 4. Database Schema & Additive Migration

- Applied additive Prisma migration `prisma/migrations/20261213084146_add_phase5_tools_mcp_agents/migration.sql` (**7 total migrations** verified with `npx prisma migrate status`).
- Created **16** PostgreSQL tables and **10** enum types (`mcp_servers`, `mcp_server_credentials`, `mcp_connections`, `mcp_tools`, `tool_definitions`, `workspace_tool_policies`, `organization_tool_policies`, `tool_permissions`, `agent_runs`, `agent_execution_budgets`, `agent_steps`, `agent_run_events`, `tool_executions`, `tool_execution_events`, `tool_approvals`, `approval_decisions`).
- Added deterministic reverse rollback SQL to `docs/MIGRATIONS.md`. Zero Phase 1–4 tables or records were dropped or reset.

---

## 5. Tool Registry, Risk Levels & Permission Engine

- Standardized `ToolDefinition` contract in `packages/tools/src/types.ts` with 4 non-downgradable `ToolRiskLevel` floors: `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`.
- Multi-tier `evaluateToolPermission` (`packages/tools/src/policy.ts`) enforces strict organizational precedence (`DENY` > `REQUIRE_APPROVAL` > `ALLOW` over workspace and user overrides). Models cannot lower tool risk classification or bypass deny policies.
- Built-in read-only tools (`packages/tools/src/builtins.ts`) provide tenant-scoped workspace, project, document, memory, and conversation access without exposing external side effects.

---

## 6. MCP Host & Transport Security

- Built `McpHostManager` (`packages/mcp/src/clientManager.ts`) against `@modelcontextprotocol/sdk` (`Client`, `StreamableHTTPClientTransport`, `StdioClientTransport`).
- **Streamable HTTP hardening:** Enforces `createSsrfSafeFetch`, DNS IP blocking, metadata endpoint denial, redirect protection, response caps, and optional `ALLOWED_MCP_HTTP_HOSTS` allowlisting (`packages/mcp/src/security.ts`).
- **Stdio hardening:** Disabled by default in production (`ENABLE_STDIO_MCP=false`), rejects shell metacharacters (`SHELL_METACHAR_RE`) and shell interpreters (`sh`, `bash`, `cmd`, `powershell`, `pwsh`), supports allowlisted executable paths (including Windows paths with spaces when safe), restricts `env`, and enforces `shell: false`.
- **Default-deny discovery:** Newly discovered MCP tools are persisted with `DENY` default policy; destructive keywords (`delete`, `destroy`, `drop`, `exec`, `shell`, `sudo`, `transfer`, `pay`, `shutdown` or `destructiveHint: true`) automatically enforce `CRITICAL` risk classification.
- **Vault integration:** Encrypted MCP auth credentials reside in `mcp_server_credentials` via `EnvelopeVault` (`AES-256-GCM`); DTO responses return only masked `keyMask`.

---

## 7. Secure Tool Execution Engine

- `ToolExecutionEngine` (`packages/tools/src/engine.ts`) transitions invocations strictly across `REQUESTED`, `VALIDATING`, `AWAITING_APPROVAL`, `AUTHORIZED`, `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `TIMED_OUT`, `DENIED`, and `EXPIRED`.
- Validates input schemas against prototype pollution, enforces timeout thresholds, truncates oversized payloads, redacts secret/token patterns before saving or returning outputs, and guarantees terminal states are immutable.

---

## 8. Human-in-the-Loop Approval System

- Sensitive operations pause the run in `WAITING_FOR_APPROVAL` and persist a `ToolApproval` record bound via canonical SHA-256 `computeApprovalRequestHash` (`packages/tools/src/policy.ts`) covering workspace, agent run, user, tool identity, MCP server identity, canonical validated arguments, and policy version.
- Execution re-verifies `verifyApprovalRequestHash`, non-expiration (`expiresAt`), non-replay, `APPROVED` status, and current user RBAC (`approval:decide`) before execution proceeds (`apps/api/src/routes/approvals.ts`, `apps/api/src/agents/agentPlatformService.ts`).

---

## 9. Bounded Agent Orchestrator

- `AgentOrchestrator` (`packages/agents/src/orchestrator.ts`) manages a strict finite-state loop (`CREATED` → `PLANNING` → `RUNNING` → `WAITING_FOR_APPROVAL` / `WAITING_FOR_TOOL` → `COMPLETED` / `FAILED` / `CANCELLED` / `TIMED_OUT` / `BUDGET_EXCEEDED`).
- `AgentBudgetTracker` (`packages/agents/src/budget.ts`) tracks steps, tool calls, model calls, input/output tokens, elapsed runtime, and `BigInt` pico-USD limits configured per run or via `AGENT_DEFAULT_MAX_*` environment defaults.
- `wrapUntrustedKnowledge` and `wrapUntrustedToolOutput` (`packages/agents/src/promptBoundary.ts`) escape untrusted tags/data boundaries.
- Identical consecutive tool-call repetition (`>= 3`) triggers loop termination; workspace idempotency keys (`workspaceId_idempotencyKey`) prevent duplicate runs.

---

## 10. API Endpoints & SSE Streaming

Mounted under `/api/v1` in `apps/api/src/app.ts` with Zod validation, cookie/Bearer auth, and `resolveWorkspaceAccess` / `assertPermission` RBAC:
- **MCP:** `/mcp/servers` (`GET`, `POST`, `GET /:id`, `PATCH /:id`, `DELETE /:id`, `POST /:id/connect`, `POST /:id/disconnect`, `POST /:id/refresh-tools`, `GET /:id/tools`)
- **Tools & Policies:** `/tools`, `/workspaces/:workspaceId/tool-policies`, `/organizations/:organizationId/tool-policies`
- **Approvals:** `/approvals`, `/workspaces/:workspaceId/approvals`, `/approvals/:id`, `/approvals/:id/approve`, `/approvals/:id/reject`
- **Agents & SSE:** `/agents/runs` (`POST`, `GET`), `/workspaces/:workspaceId/agents/runs`, `/agents/runs/:id`, `/agents/runs/:id/cancel`, `/agents/runs/:id/resume`, `/agents/runs/:id/events` (SSE replay with `Last-Event-ID`, `X-Accel-Buffering: no`), `/workspaces/:workspaceId/agents/metrics`

---

## 11. Frontend Agentic Workspace

Added 4 lazy-loaded routes and sidebar navigation entries in `apps/web`:
- `/agents` (`AgentsPage.tsx`): Task prompt submission, budget controls, step/tool/approval chronological execution timeline, live SSE streaming updates, inline approval action triggers, and cancellation.
- `/mcp` (`McpServersPage.tsx`): External MCP server registration, connect/disconnect lifecycle, refresh tools, connection health status, and encrypted auth token submission.
- `/tools` (`ToolsPage.tsx`): Workspace catalog displaying risk badges (`LOW`–`CRITICAL`), source (`BUILTIN` / `MCP`), effective permission decisions, and workspace policy override buttons (`AUTO`, `ASK`, `DENY`).
- `/approvals` (`ApprovalsPage.tsx`): Pending approval queue presenting exact JSON arguments, risk classification, expiration, and approve/reject actions.

---

## 12. Security Verification & Dependency Audit

- Detailed findings documented in `PHASE5_SECURITY_REPORT.md`.
- **`npm audit --omit=dev` & `npm audit`:** `@modelcontextprotocol/sdk@1.32.2` introduced **0** vulnerabilities. The only remaining findings are the pre-existing **3 high** advisories on `effect <=3.22.0` via `@prisma/config` / `prisma` (`GHSA-7589-6fvf-x4pw`), intentionally not force-downgraded (`prisma@6.12.0`). Critical vulnerabilities: **0**.

---

## 13. Observability & Auditability

- Structured Pino redaction, immutable `audit_logs` (`approval.integrity_mismatch`, `tool.policy_denied`), persisted `agent_run_events` / `tool_execution_events`, and live PostgreSQL metrics via `GET /api/v1/workspaces/:workspaceId/agents/metrics`.
- Full metrics schema and SSE reconnection guarantees documented in `PHASE5_OBSERVABILITY_REPORT.md`.

---

## 14. Production Deployment & Docker Smoke Verification

- Updated `apps/api/Dockerfile`, `apps/web/Dockerfile`, `docker-compose.prod.yml`, and `.env.example` to include `@nexvision/tools`, `@nexvision/mcp`, `@nexvision/agents`, `ENABLE_STDIO_MCP=false`, `ALLOWED_STDIO_COMMANDS`, `ALLOWED_MCP_HTTP_HOSTS`, and `AGENT_DEFAULT_MAX_*` limits.
- **Verified Docker Smoke Run (`nexvision-prod-smoke`):**
  1. Verified production fail-closed guard rejects development placeholder `NEXVISION_MASTER_KEY` on worker startup.
  2. With ephemeral non-placeholder credentials, all containers (`postgres`, `redis`, `migrate`, `worker`, `api`, `web`) reached Healthy / Exited `0`.
  3. Verified non-root container UIDs (`uid=1000(node)` in `api`/`worker`, `uid=101(nginx)` in `web`).
  4. `phase4-prod-smoke.ts` passed cleanly (`PROD_SMOKE_PASSED`: `/api/v1/health/ready` `"ok"`, `X-Accel-Buffering: no`, `prodSsrfBlockedStatus: 400`, BullMQ document ingestion).
  5. Verified Phase 5 SPA routes (`/agents`, `/mcp`, `/tools`, `/approvals` → HTTP `200`) and unauthenticated API routes (`/api/v1/tools`, `/api/v1/mcp/servers`, `/api/v1/approvals`, `/api/v1/agents/runs` → HTTP `401`) behind Nginx before `docker compose down -v` cleanup.
- Operational topology documented in `PHASE5_DEPLOYMENT_GUIDE.md`.

---

## 15. Build, Typecheck & Vite Bundle Measurements

| Command | Scope | Result |
|---|---|---|
| `npm run typecheck` | All 13 workspace packages | **Passed** (`0` TypeScript errors) |
| `npm run build` | All 13 workspace packages (`tsc` + `vite v8.4.2`) | **Passed** (`1.96s` Vite build) |

Observed production client chunks (Phase 5 additions remain code-split):
- `dist/assets/index-BpCdi_Qp.js`: `67.13 kB` (`20.71 kB` gzip)
- `dist/assets/ToolsPage-NOpEq-97.js`: `3.34 kB` (`1.38 kB` gzip)
- `dist/assets/ApprovalsPage-ZXw8X8w3.js`: `4.45 kB` (`1.80 kB` gzip)
- `dist/assets/McpServersPage-oBmhZ6w7.js`: `10.57 kB` (`3.32 kB` gzip)
- `dist/assets/AgentsPage-GqKZ4LPa.js`: `13.36 kB` (`4.24 kB` gzip)

---

## 16. Vitest Unit & Integration Results

Executed after all code and documentation edits (`npm test`, Vitest `v5.1.2`, sequential execution against real PostgreSQL `:5434` and Redis `:6380`):

- **Test Files:** **29 passed | 1 skipped** (`30` total)
- **Tests:** **72 passed | 5 skipped** (`77` total)
- **Duration:** `99.76s`
- **Skipped File (explicitly reported):** `apps/api/src/integration/real-providers.test.ts` (`5` tests skipped because cloud provider API keys and local Ollama are unconfigured).
- **Phase 5 New Test Suites Included in Passed Count:**
  - `packages/tools/src/tools.test.ts` (`5` tests passed)
  - `packages/mcp/src/mcp.test.ts` (`3` tests passed — Streamable HTTP & hardened `stdio` MCP servers)
  - `packages/agents/src/agents.test.ts` (`2` tests passed)
  - `apps/api/src/integration/phase5-security.integration.test.ts` (`1` comprehensive multi-scenario PostgreSQL/Redis security suite passed in `3969ms`)

---

## 17. Playwright Full-Stack E2E Results

Executed in headless Chromium against live API, PostgreSQL `pgvector`, Redis, and BullMQ worker:

| Suite | Command | Outcome |
|---|---|---|
| Phase 3 Regression | `npx tsx apps/web/e2e/phase3-e2e.ts` | **Passed** (`PLAYWRIGHT_E2E_SUCCESS: All 6 full-stack journeys + browser sandbox proofs passed.`) |
| Phase 4 Regression | `npx tsx apps/web/e2e/phase4-e2e.ts` | **Passed** (`PHASE4_E2E_SUCCESS: Journeys 1-6 verified cleanly in Chromium against live Express/PGVector/Redis/BullMQ.`) |
| Phase 5 Full Suite | `npx tsx apps/web/e2e/phase5-e2e.ts` | **Passed** (`PHASE5_E2E_SUCCESS: All 10 Phase 5 Playwright journeys passed in Chromium!`) |

---

## 18. Files Created & Modified Inventory

Recorded from `git status --short` against baseline `dd9923f`:

**Modified (22 files):**
- `.env.example`, `CHANGELOG.md`, `PROGRESS.md`, `README.md`
- `apps/api/Dockerfile`, `apps/api/package.json`, `apps/api/src/app.ts`, `apps/api/src/config/env.ts`, `apps/api/src/db/seed.ts`, `apps/api/src/rbac/policy.ts`
- `apps/web/Dockerfile`, `apps/web/src/App.tsx`, `apps/web/src/components/AppShell.tsx`, `apps/web/src/lib/types.ts`
- `docker-compose.prod.yml`, `docs/ARCHITECTURE.md`, `docs/MIGRATIONS.md`, `package-lock.json`
- `packages/providers/src/security/ssrfFetch.ts`, `packages/shared/src/index.ts`, `packages/shared/src/result.ts`, `prisma/schema.prisma`

**Created (Packages, Routes, Migrations, Tests & Reports):**
- `packages/tools/` (`package.json`, `tsconfig.json`, `src/{types,validation,policy,engine,builtins,registry,index,tools.test}.ts`)
- `packages/mcp/` (`package.json`, `tsconfig.json`, `src/{types,security,clientManager,index,mcp.test}.ts`, `src/testStdioServer.mjs`)
- `packages/agents/` (`package.json`, `tsconfig.json`, `src/{types,fsm,budget,promptBoundary,orchestrator,index,agents.test}.ts`)
- `packages/shared/src/security/ssrfFetch.ts`
- `prisma/migrations/20261213084146_add_phase5_tools_mcp_agents/`
- `apps/api/src/agents/` (`prismaAgentPersistence.ts`, `agentPlatformService.ts`)
- `apps/api/src/routes/` (`agents.ts`, `approvals.ts`, `mcp.ts`, `tools.ts`)
- `apps/api/src/integration/phase5-security.integration.test.ts`
- `apps/web/src/pages/` (`AgentsPage.tsx`, `ApprovalsPage.tsx`, `McpServersPage.tsx`, `ToolsPage.tsx`)
- `apps/web/e2e/phase5-e2e.ts`
- Documentation: `PHASE5_INITIAL_AUDIT.md`, `PHASE5_ARCHITECTURE.md`, `docs/PHASE5_DATABASE_DESIGN.md`, `PHASE5_SECURITY_REPORT.md`, `PHASE5_OBSERVABILITY_REPORT.md`, `PHASE5_DEPLOYMENT_GUIDE.md`, `PHASE5_IMPLEMENTATION_REPORT.md`

---

## 19. Known Limitations & Release Blockers

1. **Multi-tenant `stdio` MCP restriction:** Shared multi-tenant API containers must keep `ENABLE_STDIO_MCP=false` (enforced by `docker-compose.prod.yml` default). Arbitrary OS-level multi-tenant stdio isolation requires per-tenant ephemeral worker sandboxes in Phase 6.
2. **Live external AI providers untested here:** Cloud API keys and local Ollama are unavailable in this local environment; live provider tests stayed skipped (`5` tests in `real-providers.test.ts`).
3. **Production infrastructure configuration required prior to public deploy:** Dedicated `VITE_ARTIFACT_SANDBOX_ORIGIN` domain for cross-origin iframe OS process isolation, TLS termination, production CSPRNG secrets, and distributed S3/GCS object storage replacing container-local storage for multi-replica horizontal scaling.
4. **Prisma tooling advisory:** Pre-existing `GHSA-7589-6fvf-x4pw` (`effect <=3.22.0` under `@prisma/config` / `prisma@7.10.1`) remains until upstream Prisma updates past the vulnerable transitive range without downgrading to `prisma@6.12.0`.

---

## 20. Documentation Deliverables Cross-Reference

- `PHASE5_INITIAL_AUDIT.md` — Stage 0 baseline repository audit & gap inventory
- `PHASE5_ARCHITECTURE.md` — Phase 5 modular architecture & lifecycle specifications
- `docs/PHASE5_DATABASE_DESIGN.md` — Additive PostgreSQL tables, indexes & constraints
- `PHASE5_SECURITY_REPORT.md` — Security architecture, SSRF/approval integrity controls & dependency audit
- `PHASE5_OBSERVABILITY_REPORT.md` — Audit logs, workspace metrics API & SSE reconnection design
- `PHASE5_DEPLOYMENT_GUIDE.md` — Production container topology, environment variables & operational hardening
- `PHASE5_IMPLEMENTATION_REPORT.md` — Final Phase 5 verification & engineering summary
- `PROGRESS.md`, `CHANGELOG.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/MIGRATIONS.md` — Updated project docs

---

## 21. Phase 6 Recommendations

1. **Isolated Per-Tenant Sandbox Runners:** Move `stdio` MCP execution and stateful agent tool sandboxes into ephemeral rootless containers/microVMs outside the Express API process.
2. **Distributed Cloud Storage & KMS Drivers:** Implement S3/GCS storage drivers and AWS KMS / GCP KMS envelope key wrapping behind the existing `ObjectStorage` and `KmsProvider` abstractions.
3. **OAuth 2.1 + PKCE MCP Broker Flow:** Add UI-driven OAuth PKCE callback flows for external hosted MCP servers alongside bearer token vaulting.
4. **Credentialed Staging Verification:** Execute `real-providers.test.ts` and multi-node BullMQ soak tests in staging with real OpenAI, Anthropic, Gemini, and OpenRouter credentials plus `VITE_ARTIFACT_SANDBOX_ORIGIN` configured.
