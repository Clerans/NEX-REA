# NEXVISION AI — Phase 6 Initial Repository Audit

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Date:** December 13, 2026  
**Phase:** Phase 6 Stage 0 — Repository Audit & Architecture Validation  
**Baseline Commit:** `d0ddfdd` (`feat: complete Phase 5 tool permissions, MCP host, and bounded agent platform`) on `main`

---

## 1. Existing Architecture & Monorepo Inventory

Verified directly against the workspace at `c:\Users\micha\Music\REA\NEXVISION AI`:

- **Runtime & Toolchain:** Node.js `>=22.22.0`, TypeScript `^5.9.3`, Express `^5.3.0`, Prisma ORM `7.10.1` (`PostgreSQL 16` + `pgvector`), Redis `7`, BullMQ `^6.7.14`, React `^19.3.1`, Vite `^8.4.2`, Tailwind CSS `^4.3.5`, Vitest `^5.1.2`, Playwright `^1.66.0`.
- **Existing 13 Workspace Packages:**
  1. `packages/shared`: `Result`/`AppError` algebra, `scrypt` password hashing, `AES-256-GCM` two-tier `EnvelopeVault`, `createSsrfSafeFetch` & IP/DNS SSRF defense.
  2. `packages/observability`: Pino structured logger with secret redaction, correlation IDs, normalized HTTP errors, dependency health probes.
  3. `packages/providers`: Canonical `AIProviderAdapter` and adapters for OpenAI, Anthropic, Google Gemini, OpenRouter, and Ollama.
  4. `packages/routing`: `ModelRegistry`, `ModelRouter`, capability matching, org model policies, privacy-boundary fallback rules, Redis circuit breakers.
  5. `packages/conversations`: Tree-structured branching conversations, SSE framing, `BigInt` pico-USD `MeteringService`.
  6. `packages/artifacts`: `<nvArtifact>` parser, XSS sanitizer, strict opaque-origin CSP sandbox, `sucrase` offline TSX transpiler, watchdog & render-loop bounds.
  7. `packages/knowledge`: Page-aware PDF (`unpdf`), DOCX (`jszip`+`mammoth`), OOXML/magic-byte security validator, `LocalObjectStorage`, `OpenAI`/`Gemini`/`Ollama` `EmbeddingProvider`, Reciprocal Rank Fusion ranker.
  8. `packages/memory`: Project-scoped `ProjectMemory` lifecycle, secret pattern guard (`assertSafeMemoryContent`), token-bounded context assembler.
  9. `packages/tools`: `ToolDefinition`, 4 immutable `ToolRiskLevel` tiers (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`), deny-by-default multi-tier `evaluateToolPermission`, canonical SHA-256 `computeApprovalRequestHash` / `verifyApprovalRequestHash`, `ToolExecutionEngine` FSM, output secret redaction & bounds, 8 read-only built-in tools.
  10. `packages/mcp`: `@modelcontextprotocol/sdk@1.32.2` host (`McpHostManager`), Streamable HTTP (with SSRF defense) + hardened `stdio` transports, untrusted schema hygiene, default-deny (`DENY`) tool discovery.
  11. `packages/agents`: Bounded `AgentOrchestrator` FSM, `AgentBudgetTracker` (`BigInt` pico-USD), `wrapUntrustedKnowledge` / `wrapUntrustedToolOutput` prompt boundaries, infinite-loop breaker (`>= 3`), pause/resume around `WAITING_FOR_APPROVAL`.
  12. `apps/api`: Express 5 HTTP/SSE server + BullMQ document worker (`apps/api/src/worker.ts`).
  13. `apps/web`: React 19 + Vite code-split client (`67.13 kB` entry chunk).

---

## 2. Existing Capabilities vs. Phase 6 Gaps

| Capability Area | Current Phase 5 State | Phase 6 Gap |
|---|---|---|
| **Agent Profiles** | Single generic `AgentOrchestrator` loop; no reusable role profiles or profile versioning. | Need `@nexvision/agent-profiles` with 6 built-in specialist profiles, profile versioning/cloning, and intersection-only permission enforcement. |
| **Multi-Agent Collaboration** | Single-run loop (`AgentRun`); no supervisor delegation, child runs, subtask dependencies, or shared parent-child budget deduction. | Need `SupervisorOrchestrator`, `DELEGATING` / `WAITING_FOR_AGENT` / `REVIEWING` / `REPLANNING` FSM states, shared budget accounting, and recursive cancellation. |
| **Browser Research** | No browser automation package; only static HTTP fetch for providers/MCP. | Need isolated `@nexvision/browser` worker using Playwright with DNS/SSRF interception, ephemeral contexts, page/size budgets, and `ResearchSource`/`ResearchEvidence` citations. |
| **Coding Agent** | No repository inspection, isolated worktree/copy, allowlisted command runner, or patch/diff approval workflow. | Need `@nexvision/coding` with path-traversal guards, `shell: false` allowlisted command runner, diff generation, test/build verification, and `ToolApproval`-gated change approval. |
| **Long-Running Tasks** | Agent runs execute asynchronously in-process inside API memory (`activeExecutions` Set). | Need BullMQ-backed persistent agent/workflow queues in `worker.ts`, lease/heartbeat recovery, pause/resume, and stale-task recovery without duplicate side effects. |
| **Workflow Automation** | No visual DAG/workflow engine. | Need `@nexvision/workflows` with cycle-validated DAG + bounded loop nodes, immutable `WorkflowVersion`, permission-checked node execution, and visual editor UI. |
| **Scheduled Automation** | No recurring scheduler. | Need cron/timezone scheduler with Redis distributed trigger locks, per-user/workspace caps, pause/resume, and runtime permission/approval revalidation. |
| **Cross-Run Memory** | `ProjectMemory` supports 5 Phase 4 categories (`USER_FACT`, `PROJECT_INSTRUCTION`, `DOCUMENT_KNOWLEDGE`, `CONVERSATION_SUMMARY`, `PROJECT_PREFERENCE`). | Extend `MemoryType` additively for `AGENT_PROFILE_MEMORY`, `TASK_SUMMARY`, `WORKFLOW_SUMMARY`, `RESEARCH_EVIDENCE` + `AgentCollaborationEvent`. |

---

## 3. Verification of Outstanding Phase 4/5 Release Gates

Checked directly against current repository configuration:
1. **Dedicated cross-origin artifact sandbox (`VITE_ARTIFACT_SANDBOX_ORIGIN`):** Remains optional build-time arg in `docker-compose.prod.yml` (empty by default for single-origin local dev). Still requires a dedicated domain in multi-tenant internet deployment.
2. **Production `NEXVISION_MASTER_KEY` & `SESSION_SECRET`:** Fail-closed guard verified active in `apps/api/src/config/env.ts`; supplied per deployment.
3. **TLS Termination:** Assumed at external reverse proxy / ingress controller in front of Nginx (`8080`).
4. **Live Provider Verification:** No cloud provider keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) or Ollama daemon are active locally; `real-providers.test.ts` remains opt-in & skipped.
5. **Cloud Object Storage:** `LocalObjectStorage` backed by shared Docker volume (`nexvision_prod_storage`); S3/GCS driver remains a multi-host deployment gate.
6. **Prisma Dependency Advisories:** `npm audit` shows 3 pre-existing high advisories on `effect <=3.22.0` (`@prisma/config` / `prisma@7.10.1`, `GHSA-7589-6fvf-x4pw`), 0 critical advisories, and 0 advisories from `@modelcontextprotocol/sdk`.
7. **MCP `stdio` Process Isolation:** `ENABLE_STDIO_MCP=false` enforced by default in `docker-compose.prod.yml`.

---

## 4. Baseline Verification Status (Pre-Phase 6)

Verified on commit `d0ddfdd`:
- `npm run typecheck`: 13/13 workspaces passed.
- `npm run build`: 13/13 workspaces passed (`vite v8.4.2`).
- `npm test`: 29 passed | 1 skipped (`30` files), 72 passed | 5 skipped (`77` tests).
- `npx prisma migrate status`: 7 migrations applied, schema up to date.
- Docker PostgreSQL 16 (`pgvector`, `:5434`) and Redis 7 (`:6380`) healthy.

---

## 5. Proposed Phase 6 Implementation Sequence

1. **Stage 0 (Current):** `PHASE6_INITIAL_AUDIT.md`, `PHASE6_ARCHITECTURE.md`, `docs/PHASE6_DATABASE_DESIGN.md`.
2. **Stages 1–2:** `packages/agent-profiles` + multi-agent `SupervisorOrchestrator`, shared budgets & unit tests.
3. **Stages 3–4:** `packages/browser` (isolated Playwright research + SSRF guard) + `packages/coding` (isolated repo + allowlisted runner + patch approvals).
4. **Stages 5–7:** `packages/workflows` (DAG + bounded loop + immutable versions) + BullMQ long-running task/workflow/schedule workers + cron/timezone scheduler.
5. **Stages 8–10:** Memory extensions, additive Prisma migration `add_phase6_multiagent_workflows_schedules`, Express API routes (`/agent-profiles`, `/agent-runs`, `/research`, `/coding`, `/workflows`, `/schedules`, metrics).
6. **Stage 9 (Frontend):** Lazy-loaded pages in `apps/web` (`AgentStudioPage`, `AgentProfilesPage`, `ResearchPage`, `CodingWorkspacePage`, `WorkflowBuilderPage`, `SchedulesPage`) + navigation.
7. **Stages 11–14:** Security integration suite, 11 Playwright Chromium E2E journeys, production Docker worker updates & smoke verification, reports & doc updates.
